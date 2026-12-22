//! Arena-allocated runtime heap (`SessionHeap`) with iterative mark-and-sweep
//! cycle collection and checkpoint undo by cell identity.
//!
//! All mutable `let` cells, closures (`FuncEntry`), and breakers live in flat
//! indexed arenas referenced by integer handles (`CellId`, `FuncId`,
//! `BreakerId`). Dropping the heap is a flat `Vec` drop with zero recursion,
//! and cyclic closures (`fn a() => b(); fn b() => a()`, mutable `let` cycles)
//! are reclaimed iteratively without leaking.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::Arc;

use flan_util::{Span, Wtf8String};

use crate::compile::{CodeUnit, FuncCodeId};
use crate::runtime_value::RuntimeValue;

/// Floor for allocations between automatic GC cycles.
const GC_MIN_THRESHOLD: usize = 1024;

/// Arena handle for a heap-allocated mutable `let` cell.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub(crate) struct CellId(pub(crate) u32);

/// Arena handle for a heap-allocated function closure.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub(crate) struct FuncId(pub(crate) u32);

/// Arena handle for a heap-allocated breaker.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub(crate) struct BreakerId(pub(crate) u32);

/// Lightweight value-level handle to a user-defined `Function` stored in the
/// session heap.
///
/// Carries its unique `iota` sequence number and optional display name so
/// standalone debug formatting, identity comparisons, and `.iota`/`.name`
/// lookups work without needing a reference to the heap.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FuncHandle {
    /// Arena slot in the session heap.
    pub(crate) id: FuncId,
    /// Unique monotonic `iota` sequence number.
    pub iota: i64,
    /// Declared function name, or `None` for an anonymous function.
    pub name: Option<Wtf8String>,
}

/// Lightweight value-level handle to a `Breaker` stored in the session heap.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BreakerHandle {
    /// Arena slot in the session heap.
    pub(crate) id: BreakerId,
    /// Unique monotonic `iota` sequence number.
    pub iota: i64,
    /// Optional `iota` name (`Some("exit")` for `intrinsics.exit`, `None` for
    /// block/loop/function breakers).
    pub iota_name: Option<Wtf8String>,
}

/// One flat capture slot stored inside a [`FuncEntry`].
#[derive(Clone, Debug)]
pub(crate) enum CaptureSlot {
    /// Immutable captured value (`const`, parameter, sibling function, breaker,
    /// or `void`).
    Value(Option<RuntimeValue>),
    /// Captured mutable `let` cell (unguarded or guarded).
    Cell(CellId),
}

/// Heap-allocated mutable `let` cell (guarded or captured/top-level unguarded).
pub(crate) struct CellEntry {
    pub(crate) value: Option<RuntimeValue>,
    pub(crate) guard: Option<(RuntimeValue, Span)>,
    pub(crate) created_epoch: u64,
}

/// Heap-allocated function closure referencing its shared immutable
/// [`CodeUnit`].
pub(crate) struct FuncEntry {
    pub(crate) code: Rc<CodeUnit>,
    pub(crate) func_idx: FuncCodeId,
    pub(crate) iota_id: i64,
    pub(crate) name: Option<Wtf8String>,
    pub(crate) captures: Vec<CaptureSlot>,
    /// Pre-evaluated argument guards aligned with `func_code.arg_guards`.
    pub(crate) arg_guards: Vec<Option<(RuntimeValue, Span)>>,
    /// Pre-evaluated result guard `(guard_val, stamped_guard_span, optional)`.
    pub(crate) result_guard: Option<(RuntimeValue, Span, bool)>,
}

/// Heap-allocated breaker entry.
pub(crate) struct BreakerEntry {
    pub(crate) binding_name: Option<Wtf8String>,
    pub(crate) active: bool,
    pub(crate) is_exit: bool,
}

/// Per-entry undo log recording the first pre-entry value of every pre-existing
/// cell mutated during a REPL entry.
#[derive(Default)]
pub(crate) struct CheckpointLog {
    pub(crate) entry_epoch: u64,
    pub(crate) saved_cells: HashMap<CellId, Option<RuntimeValue>>,
}

impl CheckpointLog {
    pub(crate) fn new(entry_epoch: u64) -> Self {
        Self {
            entry_epoch,
            saved_cells: HashMap::new(),
        }
    }
}

/// Flat arena heap with iterative mark-and-sweep cycle collection.
pub(crate) struct SessionHeap {
    cells: Vec<Option<CellEntry>>,
    cell_marks: Vec<u32>,
    free_cells: Vec<u32>,
    live_cells: usize,

    funcs: Vec<Option<FuncEntry>>,
    func_marks: Vec<u32>,
    free_funcs: Vec<u32>,
    live_funcs: usize,

    breakers: Vec<Option<BreakerEntry>>,
    breaker_marks: Vec<u32>,
    free_breakers: Vec<u32>,
    live_breakers: usize,

    current_epoch: u64,
    mark_gen: u32,
    allocs_since_gc: usize,
    gc_threshold: usize,
    gc_count: u64,
    #[cfg(test)]
    last_gc_trace_steps: usize,
}

impl Default for SessionHeap {
    fn default() -> Self {
        Self::new()
    }
}

impl SessionHeap {
    pub(crate) fn new() -> Self {
        Self {
            cells: Vec::new(),
            cell_marks: Vec::new(),
            free_cells: Vec::new(),
            live_cells: 0,
            funcs: Vec::new(),
            func_marks: Vec::new(),
            free_funcs: Vec::new(),
            live_funcs: 0,
            breakers: Vec::new(),
            breaker_marks: Vec::new(),
            free_breakers: Vec::new(),
            live_breakers: 0,
            current_epoch: 0,
            mark_gen: 0,
            allocs_since_gc: 0,
            gc_threshold: GC_MIN_THRESHOLD,
            gc_count: 0,
            #[cfg(test)]
            last_gc_trace_steps: 0,
        }
    }

    /// Advances the allocation epoch at the start of a new REPL entry.
    pub(crate) fn advance_epoch(&mut self) -> u64 {
        self.current_epoch = self.current_epoch.wrapping_add(1);
        self.current_epoch
    }

    /// Returns `(live_funcs, live_cells)`.
    #[cfg(test)]
    pub(crate) fn live_counts(&self) -> (usize, usize) {
        (self.live_funcs, self.live_cells)
    }

    /// Returns the number of `RuntimeValue` tracing steps taken by the most
    /// recent GC cycle (used by DAG traversal tests).
    #[cfg(test)]
    pub(crate) fn last_gc_trace_steps(&self) -> usize {
        self.last_gc_trace_steps
    }

    /// Returns `true` when enough allocations have occurred since the last GC
    /// to trigger a collection at the next safe point.
    pub(crate) fn should_gc(&self) -> bool {
        self.allocs_since_gc >= self.gc_threshold
    }

    /// Returns the total number of garbage collection cycles run so far.
    pub(crate) fn gc_count(&self) -> u64 {
        self.gc_count
    }

    /// Allocates a new mutable `let` cell at the current epoch.
    pub(crate) fn alloc_cell(
        &mut self,
        value: Option<RuntimeValue>,
        guard: Option<(RuntimeValue, Span)>,
    ) -> CellId {
        let entry = CellEntry {
            value,
            guard,
            created_epoch: self.current_epoch,
        };
        self.live_cells += 1;
        self.allocs_since_gc += 1;
        if let Some(idx) = self.free_cells.pop() {
            self.cells[idx as usize] = Some(entry);
            self.cell_marks[idx as usize] = 0;
            CellId(idx)
        } else {
            let idx = u32::try_from(self.cells.len()).expect("heap cell arena fits in u32");
            self.cells.push(Some(entry));
            self.cell_marks.push(0);
            CellId(idx)
        }
    }

    /// Reads a cell's entry immutably.
    #[inline]
    pub(crate) fn cell(&self, id: CellId) -> &CellEntry {
        self.cells[id.0 as usize]
            .as_ref()
            .expect("live CellId points to occupied slot")
    }

    /// Writes `value` into `id`, logging its first pre-entry value in
    /// `checkpoint` whenever the cell predates `checkpoint.entry_epoch`.
    pub(crate) fn write_cell(
        &mut self,
        id: CellId,
        value: Option<RuntimeValue>,
        checkpoint: Option<&mut CheckpointLog>,
    ) {
        let cell = self.cells[id.0 as usize]
            .as_mut()
            .expect("live CellId points to occupied slot");
        if let Some(cp) = checkpoint
            && cell.created_epoch < cp.entry_epoch
        {
            cp.saved_cells
                .entry(id)
                .or_insert_with(|| cell.value.clone());
        }
        cell.value = value;
    }

    /// Restores every cell recorded in `checkpoint` to its pre-entry value.
    pub(crate) fn rollback(&mut self, checkpoint: CheckpointLog) {
        for (id, old_val) in checkpoint.saved_cells {
            if let Some(Some(cell)) = self.cells.get_mut(id.0 as usize) {
                cell.value = old_val;
            }
        }
    }

    /// Allocates a new function closure in the arena.
    pub(crate) fn alloc_func(&mut self, entry: FuncEntry) -> FuncHandle {
        let iota = entry.iota_id;
        let name = entry.name.clone();
        self.live_funcs += 1;
        self.allocs_since_gc += 1;
        let id = if let Some(idx) = self.free_funcs.pop() {
            self.funcs[idx as usize] = Some(entry);
            self.func_marks[idx as usize] = 0;
            FuncId(idx)
        } else {
            let idx = u32::try_from(self.funcs.len()).expect("heap func arena fits in u32");
            self.funcs.push(Some(entry));
            self.func_marks.push(0);
            FuncId(idx)
        };
        FuncHandle { id, iota, name }
    }

    /// Reads a function closure immutably.
    #[inline]
    pub(crate) fn func(&self, id: FuncId) -> &FuncEntry {
        self.funcs[id.0 as usize]
            .as_ref()
            .expect("live FuncId points to occupied slot")
    }

    /// Reads a function closure mutably.
    #[inline]
    pub(crate) fn func_mut(&mut self, id: FuncId) -> &mut FuncEntry {
        self.funcs[id.0 as usize]
            .as_mut()
            .expect("live FuncId points to occupied slot")
    }

    /// Allocates a new block/loop/function breaker entry in the arena.
    pub(crate) fn alloc_breaker(
        &mut self,
        iota_id: i64,
        binding_name: Option<Wtf8String>,
    ) -> BreakerHandle {
        self.alloc_breaker_inner(iota_id, binding_name, None, false)
    }

    /// Allocates the vat's `intrinsics.exit` breaker entry in the arena.
    pub(crate) fn alloc_exit_breaker(&mut self, iota_id: i64) -> BreakerHandle {
        let exit_name = Some(Wtf8String::from("exit"));
        self.alloc_breaker_inner(iota_id, exit_name.clone(), exit_name, true)
    }

    fn alloc_breaker_inner(
        &mut self,
        iota_id: i64,
        binding_name: Option<Wtf8String>,
        iota_name: Option<Wtf8String>,
        is_exit: bool,
    ) -> BreakerHandle {
        let entry = BreakerEntry {
            binding_name,
            active: true,
            is_exit,
        };
        self.live_breakers += 1;
        self.allocs_since_gc += 1;
        let id = if let Some(idx) = self.free_breakers.pop() {
            self.breakers[idx as usize] = Some(entry);
            self.breaker_marks[idx as usize] = 0;
            BreakerId(idx)
        } else {
            let idx = u32::try_from(self.breakers.len()).expect("heap breaker arena fits in u32");
            self.breakers.push(Some(entry));
            self.breaker_marks.push(0);
            BreakerId(idx)
        };
        BreakerHandle {
            id,
            iota: iota_id,
            iota_name,
        }
    }

    /// Reads a breaker entry immutably.
    #[inline]
    pub(crate) fn breaker(&self, id: BreakerId) -> &BreakerEntry {
        self.breakers[id.0 as usize]
            .as_ref()
            .expect("live BreakerId points to occupied slot")
    }

    /// Marks a breaker as finished so subsequent `.break()` calls raise
    /// `BreakerFinished`.
    #[inline]
    pub(crate) fn finish_breaker(&mut self, id: BreakerId) {
        if let Some(Some(entry)) = self.breakers.get_mut(id.0 as usize) {
            entry.active = false;
        }
    }

    /// Runs a full iterative mark-and-sweep cycle collection starting from the
    /// roots visited by `seed_roots`.
    ///
    /// Uses explicit heap worklists (`Vec`) with zero recursion so deep
    /// runtime containers and cyclic closures never overflow a 1 MiB stack.
    pub(crate) fn collect_garbage(&mut self, seed_roots: impl FnOnce(&mut GcMarker<'_>)) {
        self.mark_gen = self.mark_gen.wrapping_add(1);
        if self.mark_gen == 0 {
            self.cell_marks.fill(0);
            self.func_marks.fill(0);
            self.breaker_marks.fill(0);
            self.mark_gen = 1;
        }
        let mark_gen = self.mark_gen;

        let mut id_worklist: Vec<GcId> = Vec::new();
        let mut seen_codes: HashSet<*const CodeUnit> = HashSet::new();
        let mut seen_containers: HashSet<usize> = HashSet::new();
        let mut trace_steps: usize = 0;
        {
            let mut marker = GcMarker {
                mark_gen,
                cell_marks: &mut self.cell_marks,
                func_marks: &mut self.func_marks,
                breaker_marks: &mut self.breaker_marks,
                id_worklist: &mut id_worklist,
                seen_codes: &mut seen_codes,
                seen_containers: &mut seen_containers,
                trace_steps: &mut trace_steps,
            };
            seed_roots(&mut marker);
        }

        // Iterative transitive mark phase.
        let mut val_stack: Vec<&RuntimeValue> = Vec::new();
        while let Some(item) = id_worklist.pop() {
            match item {
                GcId::Cell(cid) => {
                    if let Some(cell) = &self.cells[cid.0 as usize] {
                        if let Some(ref v) = cell.value {
                            val_stack.push(v);
                        }
                        if let Some((ref gv, _)) = cell.guard {
                            val_stack.push(gv);
                        }
                    }
                }
                GcId::Func(fid) => {
                    if let Some(func) = &self.funcs[fid.0 as usize] {
                        let code_ptr = Rc::as_ptr(&func.code);
                        if seen_codes.insert(code_ptr) {
                            for &idx in &func.code.gc_const_indices {
                                val_stack.push(&func.code.const_pool[idx as usize]);
                            }
                        }
                        for cap in &func.captures {
                            match cap {
                                CaptureSlot::Value(Some(v)) => val_stack.push(v),
                                CaptureSlot::Value(None) => {}
                                CaptureSlot::Cell(cid) => {
                                    mark_cell_id(
                                        *cid,
                                        mark_gen,
                                        &mut self.cell_marks,
                                        &mut id_worklist,
                                    );
                                }
                            }
                        }
                        for (gv, _) in func.arg_guards.iter().flatten() {
                            val_stack.push(gv);
                        }
                        if let Some((ref gv, _, _)) = func.result_guard {
                            val_stack.push(gv);
                        }
                    }
                }
            }

            while let Some(val) = val_stack.pop() {
                trace_steps += 1;
                trace_runtime_value(
                    val,
                    mark_gen,
                    &mut self.func_marks,
                    &mut self.breaker_marks,
                    &mut id_worklist,
                    &mut seen_containers,
                    &mut val_stack,
                );
            }
        }

        #[cfg(test)]
        {
            self.last_gc_trace_steps = trace_steps;
        }
        #[cfg(not(test))]
        let _ = trace_steps;

        // Sweep unmarked slots back onto free lists.
        for i in 0..self.cells.len() {
            if self.cells[i].is_some() && self.cell_marks[i] != mark_gen {
                self.cells[i] = None;
                self.free_cells.push(i as u32);
                self.live_cells -= 1;
            }
        }
        for i in 0..self.funcs.len() {
            if self.funcs[i].is_some() && self.func_marks[i] != mark_gen {
                self.funcs[i] = None;
                self.free_funcs.push(i as u32);
                self.live_funcs -= 1;
            }
        }
        for i in 0..self.breakers.len() {
            if self.breakers[i].is_some() && self.breaker_marks[i] != mark_gen {
                self.breakers[i] = None;
                self.free_breakers.push(i as u32);
                self.live_breakers -= 1;
            }
        }

        self.allocs_since_gc = 0;
        self.gc_count = self.gc_count.wrapping_add(1);
        let total_live = self.live_cells + self.live_funcs + self.live_breakers;
        self.gc_threshold = (total_live.saturating_mul(2)).max(GC_MIN_THRESHOLD);
    }
}

#[derive(Clone, Copy)]
enum GcId {
    Cell(CellId),
    Func(FuncId),
}

/// Root-marking handle passed to callers during [`SessionHeap::collect_garbage`].
pub(crate) struct GcMarker<'a> {
    mark_gen: u32,
    cell_marks: &'a mut [u32],
    func_marks: &'a mut [u32],
    breaker_marks: &'a mut [u32],
    id_worklist: &'a mut Vec<GcId>,
    seen_codes: &'a mut HashSet<*const CodeUnit>,
    seen_containers: &'a mut HashSet<usize>,
    trace_steps: &'a mut usize,
}

impl GcMarker<'_> {
    pub(crate) fn mark_cell(&mut self, id: CellId) {
        mark_cell_id(id, self.mark_gen, self.cell_marks, self.id_worklist);
    }

    pub(crate) fn mark_func(&mut self, id: FuncId) {
        mark_func_id(id, self.mark_gen, self.func_marks, self.id_worklist);
    }

    pub(crate) fn mark_breaker(&mut self, id: BreakerId) {
        mark_breaker_id(id, self.mark_gen, self.breaker_marks);
    }

    pub(crate) fn mark_value(&mut self, val: &RuntimeValue) {
        let mut stack = vec![val];
        while let Some(v) = stack.pop() {
            *self.trace_steps += 1;
            trace_runtime_value(
                v,
                self.mark_gen,
                self.func_marks,
                self.breaker_marks,
                self.id_worklist,
                self.seen_containers,
                &mut stack,
            );
        }
    }

    pub(crate) fn mark_opt_value(&mut self, val: &Option<RuntimeValue>) {
        if let Some(v) = val {
            self.mark_value(v);
        }
    }

    pub(crate) fn mark_code_unit(&mut self, code: &Rc<CodeUnit>) {
        let ptr = Rc::as_ptr(code);
        if self.seen_codes.insert(ptr) {
            for &idx in &code.gc_const_indices {
                self.mark_value(&code.const_pool[idx as usize]);
            }
        }
    }

    pub(crate) fn mark_checkpoint(&mut self, checkpoint: &CheckpointLog) {
        for (&cid, saved_val) in &checkpoint.saved_cells {
            self.mark_cell(cid);
            self.mark_opt_value(saved_val);
        }
    }
}

#[inline]
fn mark_cell_id(id: CellId, mark_gen: u32, marks: &mut [u32], worklist: &mut Vec<GcId>) {
    let idx = id.0 as usize;
    if idx < marks.len() && marks[idx] != mark_gen {
        marks[idx] = mark_gen;
        worklist.push(GcId::Cell(id));
    }
}

#[inline]
fn mark_func_id(id: FuncId, mark_gen: u32, marks: &mut [u32], worklist: &mut Vec<GcId>) {
    let idx = id.0 as usize;
    if idx < marks.len() && marks[idx] != mark_gen {
        marks[idx] = mark_gen;
        worklist.push(GcId::Func(id));
    }
}

#[inline]
fn mark_breaker_id(id: BreakerId, mark_gen: u32, marks: &mut [u32]) {
    let idx = id.0 as usize;
    if idx < marks.len() {
        marks[idx] = mark_gen;
    }
}

fn trace_runtime_value<'a>(
    val: &'a RuntimeValue,
    mark_gen: u32,
    func_marks: &mut [u32],
    breaker_marks: &mut [u32],
    worklist: &mut Vec<GcId>,
    seen_containers: &mut HashSet<usize>,
    val_stack: &mut Vec<&'a RuntimeValue>,
) {
    match val {
        RuntimeValue::Function(fh) => {
            mark_func_id(fh.id, mark_gen, func_marks, worklist);
        }
        RuntimeValue::Breaker(bh) => {
            mark_breaker_id(bh.id, mark_gen, breaker_marks);
        }
        RuntimeValue::Error(err) => {
            let mut cur: Option<&Arc<crate::runtime_value::ErrorObject>> = Some(err);
            while let Some(arc) = cur {
                if !seen_containers.insert(Arc::as_ptr(arc) as usize) {
                    break;
                }
                if arc.problem.needs_gc_trace() {
                    val_stack.push(&arc.problem);
                }
                cur = arc.cause.as_ref();
            }
        }
        RuntimeValue::Intrinsics {
            exit: Some(exit), ..
        } => {
            mark_breaker_id(exit.id, mark_gen, breaker_marks);
        }
        RuntimeValue::Intrinsics { exit: None, .. } => {}
        RuntimeValue::RuntimeArray(arr) => {
            if seen_containers.insert(Arc::as_ptr(arr) as usize) {
                for (_, elem) in arr.entries() {
                    val_stack.push(elem);
                }
            }
        }
        RuntimeValue::RuntimeRecord(map) => {
            if seen_containers.insert(Arc::as_ptr(map) as usize) {
                for elem in map.values() {
                    val_stack.push(elem);
                }
            }
        }
        RuntimeValue::RuntimePickle(p) => {
            if seen_containers.insert(Arc::as_ptr(p) as usize) {
                val_stack.push(&p.1);
            }
        }
        RuntimeValue::RuntimeMessage(m) => {
            if seen_containers.insert(Arc::as_ptr(m) as usize) {
                val_stack.push(&m.args);
                val_stack.push(&m.keywords);
            }
        }
        RuntimeValue::Data(_)
        | RuntimeValue::Iota(_)
        | RuntimeValue::Class(_)
        | RuntimeValue::OutputStream(_)
        | RuntimeValue::DataFormat(_)
        | RuntimeValue::BuiltinFn(_) => {}
    }
}
