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

use flan_util::{FlanStringAtom, Span};

use crate::compile::{ClassCodeId, CodeUnit, FuncCodeId};
use crate::runtime_value::{ClassObject, RuntimeValue};
use crate::vats::{GcWeakState, IdentityKey, VatId, VatTable};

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

/// Arena handle for a heap-allocated user-defined class.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub(crate) struct UserClassId(pub(crate) u32);

/// Arena handle for a heap-allocated user-defined object.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub(crate) struct UserObjectId(pub(crate) u32);

/// Arena handle for a heap-allocated built-in `Guard`.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub(crate) struct GuardId(pub(crate) u32);

/// Immutable metadata of a built-in `Guard` stored behind [`GuardHandle`].
#[derive(Debug)]
pub struct GuardHandleInfo {
    /// Arena slot in the session heap.
    pub(crate) id: GuardId,
    /// Unique monotonic `iota` sequence number (or `system_iotas::INTERNAL_ID`
    /// for unreachable internal exact guards inside `oneOf`).
    pub iota: i64,
    /// Vat that owns this guard.
    pub vat_id: VatId,
    /// Display name returned by `.name` (a `Symbol`).
    pub name: FlanStringAtom,
    /// Optional `iota` name (`Some` for named, span-named, or inherited-name
    /// guards; `None` for unnamed neutral guards).
    pub iota_name: Option<FlanStringAtom>,
    /// Span identifying this guard when named by `span:` (no `name:`), or
    /// `None` otherwise.
    pub span: Option<Span>,
}

/// Lightweight value-level handle to a built-in `Guard` stored in the session
/// heap (`core:guards`).
#[derive(Clone, Debug)]
pub struct GuardHandle {
    inner: Arc<GuardHandleInfo>,
}

impl std::ops::Deref for GuardHandle {
    type Target = GuardHandleInfo;

    #[inline]
    fn deref(&self) -> &Self::Target {
        &self.inner
    }
}

impl PartialEq for GuardHandle {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id && self.iota == other.iota
    }
}

impl Eq for GuardHandle {}

/// Underlying check definition of a built-in `Guard`.
#[derive(Clone)]
pub(crate) enum GuardKind {
    /// `exact(value)`: accepts only values equal to `value` by `:==:`.
    Exact(RuntimeValue),
    /// `union(...members)`: accepts what any member guard accepts.
    Union(Vec<RuntimeValue>),
    /// `arrayOf(element)`: accepts dense arrays whose elements all pass `element`.
    ArrayOf(RuntimeValue),
    /// `from(predicate)`: accepts values for which calling `predicate(v)` returns `true`.
    From(RuntimeValue),
}

/// Heap-allocated built-in `Guard` entry.
pub(crate) struct GuardEntry {
    pub(crate) iota: i64,
    pub(crate) vat_id: VatId,
    pub(crate) kind: GuardKind,
}

/// Immutable metadata of a user-defined `Class` (and its metaclass) stored
/// behind [`UserClassHandle`].
#[derive(Debug)]
pub struct UserClassHandleInfo {
    /// Arena slot in the session heap.
    pub(crate) id: UserClassId,
    /// Unique monotonic `iota` sequence number for this class.
    pub iota: i64,
    /// Unique monotonic `iota` sequence number for this class's metaclass.
    pub meta_iota: i64,
    /// Vat that owns this user-defined class.
    pub vat_id: VatId,
    /// Display name (`"Point"`, or `"(anonymous)"` for an anonymous class).
    pub name: FlanStringAtom,
    /// `iota` name (`Some("Point")` for a named class, `None` for anonymous).
    pub iota_name: Option<FlanStringAtom>,
    /// Metaclass display name (`"metaclass Point"` or `"metaclass (anonymous)"`).
    pub meta_name: FlanStringAtom,
    /// Metaclass `iota` name (`Some("metaclass Point")` or `None` for anonymous).
    pub meta_iota_name: Option<FlanStringAtom>,
    /// Whether declared `final`.
    pub is_final: bool,
    /// Direct superclass (`Object` or another user-defined class).
    pub superclass: Arc<ClassObject>,
}

/// Lightweight value-level handle to a user-defined `Class` (and its metaclass)
/// stored in the session heap.
///
/// Wraps [`UserClassHandleInfo`] in an `Arc` so cloning handles and embedding
/// them in [`UserObjectHandle`] stays O(1) and keeps [`RuntimeValue`] compact.
#[derive(Clone, Debug)]
pub struct UserClassHandle {
    inner: Arc<UserClassHandleInfo>,
}

impl UserClassHandle {
    pub(crate) fn new(info: UserClassHandleInfo) -> Self {
        Self {
            inner: Arc::new(info),
        }
    }

    pub(crate) fn set_id(&mut self, id: UserClassId) {
        Arc::get_mut(&mut self.inner)
            .expect("UserClassHandle uniquely owned during allocation")
            .id = id;
    }

    pub(crate) fn take_superclass_if_unique(&mut self) -> Option<ClassObject> {
        let info = Arc::get_mut(&mut self.inner)?;
        let sup = Arc::get_mut(&mut info.superclass)?;
        Some(std::mem::replace(
            sup,
            ClassObject::Class(crate::runtime_value::BuiltinClass::Any),
        ))
    }
}

impl std::ops::Deref for UserClassHandle {
    type Target = UserClassHandleInfo;

    #[inline]
    fn deref(&self) -> &Self::Target {
        &self.inner
    }
}

impl PartialEq for UserClassHandle {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id && self.iota == other.iota
    }
}

impl Eq for UserClassHandle {}

/// Lightweight value-level handle to an instance of a user-defined class
/// stored in the session heap.
#[derive(Clone, Debug)]
pub struct UserObjectHandle {
    /// Arena slot in the session heap.
    pub(crate) id: UserObjectId,
    /// The object's class handle.
    pub class: UserClassHandle,
    /// Unique monotonic `iota` sequence number.
    pub iota: i64,
    /// Vat that owns this user-defined object.
    pub vat_id: VatId,
}

impl PartialEq for UserObjectHandle {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id && self.iota == other.iota
    }
}

impl Eq for UserObjectHandle {}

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
    /// Vat that owns this function.
    pub vat_id: VatId,
    /// Declared function name, or `None` for an anonymous function.
    pub name: Option<FlanStringAtom>,
}

/// Lightweight value-level handle to a `Breaker` stored in the session heap.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BreakerHandle {
    /// Arena slot in the session heap.
    pub(crate) id: BreakerId,
    /// Unique monotonic `iota` sequence number.
    pub iota: i64,
    /// Vat that owns this breaker.
    pub vat_id: VatId,
    /// Optional `iota` name (`Some("exit")` for `intrinsics.exit`, `None` for
    /// block/loop/function breakers).
    pub iota_name: Option<FlanStringAtom>,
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

/// Why a cell which has no value is an error to read, and doesn't hold `void`.
pub(crate) enum NotYet {
    /// A definition of the name, in a `fn`/`class` run, which isn't evaluated yet.
    Defined(FlanStringAtom),
    /// A variable of a class, which isn't assigned yet.
    Assigned {
        is_static: bool,
        is_member_class: bool,
    },
}

/// Heap-allocated mutable `let` cell (guarded or captured/top-level unguarded),
/// or a pending definition cell during `fn`/`class` run initialization.
pub(crate) struct CellEntry {
    pub(crate) value: Option<RuntimeValue>,
    pub(crate) guard: Option<RuntimeValue>,
    /// What has not happened to the cell yet. It is not used once the cell has a value, so
    /// assigning a value doesn't change it, and assigning `void` clears it.
    pub(crate) not_yet: Option<NotYet>,
    pub(crate) created_epoch: u64,
}

/// The guards of a function (which may be a class's constructor, method, or helper), once
/// they're evaluated. Its calls share them.
#[derive(Clone, Debug, Default)]
pub(crate) struct ResolvedFnGuards {
    /// The arguments' guards, aligned with `func_code.arg_guards`.
    pub(crate) arg_guards: Vec<Option<RuntimeValue>>,
    /// The guard of the result, for `func_code.result_guard`.
    pub(crate) result_guard: Option<RuntimeValue>,
}

impl ResolvedFnGuards {
    /// Iterates over all of the guards.
    pub(crate) fn iter(&self) -> impl Iterator<Item = &RuntimeValue> {
        self.arg_guards.iter().flatten().chain(&self.result_guard)
    }
}

/// Per-class resolved guard holders for outer/run-scoped guards on the class's
/// constructor, methods, helper functions, static methods, and static helper
/// functions.
#[derive(Default)]
pub(crate) struct ClassResolvedGuards {
    pub(crate) resolved: bool,
    pub(crate) ctor: Rc<ResolvedFnGuards>,
    pub(crate) methods: Vec<Rc<ResolvedFnGuards>>,
    pub(crate) helpers: Vec<Rc<ResolvedFnGuards>>,
    pub(crate) static_methods: Vec<Rc<ResolvedFnGuards>>,
    pub(crate) static_helpers: Vec<Rc<ResolvedFnGuards>>,
}

/// One class level's static slots and per-subclass static-member guards inside
/// a [`UserClassEntry`].
pub(crate) struct StaticLevel {
    pub(crate) class_id: UserClassId,
    /// Static level slots holding `this`, `class`, static-variable `CellId`s
    /// (including static member classes), and static helper `FuncHandle`s.
    pub(crate) slots: Vec<CaptureSlot>,
    /// Non-member-class static variable `(name, cell_id)` pairs in declaration
    /// order for host `debug` state rendering.
    pub(crate) var_cells: Vec<(FlanStringAtom, CellId)>,
    /// Lookup from private static variable / member class / helper name to its
    /// index in `slots` (for `CompiledExpr::StaticRef`).
    pub(crate) named_slots: HashMap<FlanStringAtom, u32>,
    /// Per-subclass resolved static method guards (clones `definer.guards.static_methods`
    /// and receives `StoreStaticGuard` updates during static initialization).
    pub(crate) static_method_guards: Vec<Rc<ResolvedFnGuards>>,
    /// Static helper `FuncId`s allocated for this level (aligned with
    /// `definer.static_helpers`, updated by `StoreStaticGuard`).
    pub(crate) static_helper_ids: Vec<FuncId>,
}

/// Heap-allocated user-defined class metadata, flat outer captures, resolved
/// class-level guards, flattened instance & static method dispatch tables, and
/// per-class static levels.
pub(crate) struct UserClassEntry {
    pub(crate) code: Rc<CodeUnit>,
    pub(crate) class_idx: ClassCodeId,
    pub(crate) handle: UserClassHandle,
    pub(crate) captures: Vec<CaptureSlot>,
    pub(crate) guards: ClassResolvedGuards,
    /// Flattened instance method table: method name -> `(defining_class_id, method_idx)`.
    pub(crate) method_table: HashMap<FlanStringAtom, (UserClassId, u32)>,
    /// Flattened static method table: method name -> `(defining_class_id, static_method_idx)`.
    pub(crate) static_method_table: HashMap<FlanStringAtom, (UserClassId, u32)>,
    /// Static levels from topmost user superclass down to this class.
    pub(crate) static_levels: Vec<StaticLevel>,
    pub(crate) ready: bool,
}

/// One class level's slots inside a [`UserObjectEntry`].
pub(crate) struct ObjectLevel {
    pub(crate) class_id: UserClassId,
    /// Level slots holding `this`, optional `class`, instance-variable `CellId`s,
    /// and helper `FuncHandle`s.
    pub(crate) slots: Vec<CaptureSlot>,
    /// Instance variable `(name, cell_id)` pairs in declaration order for
    /// host `debug` state rendering.
    pub(crate) var_cells: Vec<(FlanStringAtom, CellId)>,
}

/// Heap-allocated user-defined object instance.
pub(crate) struct UserObjectEntry {
    pub(crate) class_id: UserClassId,
    pub(crate) iota: i64,
    pub(crate) vat_id: VatId,
    pub(crate) ready: bool,
    pub(crate) levels: Vec<ObjectLevel>,
}

/// Deferred guard source slots for a function created in Pass 1 of a `DefRun`,
/// resolved in Pass 2 or on demand if called before Pass 2 succeeds.
pub(crate) struct DeferredFnGuards {
    pub(crate) arg_sources: Vec<Option<CaptureSlot>>,
    pub(crate) result_source: Option<Option<CaptureSlot>>,
}

/// Heap-allocated function closure referencing its shared immutable
/// [`CodeUnit`].
pub(crate) struct FuncEntry {
    pub(crate) code: Rc<CodeUnit>,
    pub(crate) func_idx: FuncCodeId,
    pub(crate) iota_id: i64,
    pub(crate) vat_id: VatId,
    pub(crate) name: Option<FlanStringAtom>,
    pub(crate) captures: Vec<CaptureSlot>,
    pub(crate) guards: Rc<ResolvedFnGuards>,
    /// Unresolved guard sources for a function created in Pass 1 of a `DefRun`.
    pub(crate) deferred_guards: Option<DeferredFnGuards>,
}

/// Heap-allocated breaker entry.
pub(crate) struct BreakerEntry {
    /// The name of the `block` whose breaker this is, if it's one's.
    pub(crate) block_name: Option<FlanStringAtom>,
    pub(crate) active: bool,
    pub(crate) is_exit: bool,
    #[allow(dead_code)]
    pub(crate) owner_vat: VatId,
    pub(crate) iota_id: i64,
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
///
/// Each kind of entry has an arena of slots, a mark for each slot, a list of the
/// free slots, and a list of the live ones: those which hold an entry, including
/// any which has become garbage since the last collection.
pub(crate) struct SessionHeap {
    cells: Vec<Option<CellEntry>>,
    cell_marks: Vec<u32>,
    free_cells: Vec<u32>,
    live_cells: Vec<u32>,

    funcs: Vec<Option<FuncEntry>>,
    func_marks: Vec<u32>,
    free_funcs: Vec<u32>,
    live_funcs: Vec<u32>,

    breakers: Vec<Option<BreakerEntry>>,
    breaker_marks: Vec<u32>,
    free_breakers: Vec<u32>,
    live_breakers: Vec<u32>,

    user_classes: Vec<Option<UserClassEntry>>,
    user_class_marks: Vec<u32>,
    free_user_classes: Vec<u32>,
    live_user_classes: Vec<u32>,

    user_objects: Vec<Option<UserObjectEntry>>,
    user_object_marks: Vec<u32>,
    free_user_objects: Vec<u32>,
    live_user_objects: Vec<u32>,

    guards: Vec<Option<GuardEntry>>,
    guard_marks: Vec<u32>,
    free_guards: Vec<u32>,
    live_guards: Vec<u32>,

    current_epoch: u64,
    mark_gen: u32,
    allocs_since_gc: usize,
    gc_threshold: usize,
    gc_count: u64,
    #[cfg(test)]
    last_gc_trace_steps: usize,
    #[cfg(test)]
    last_gc_ephemeron_ops: usize,
    #[cfg(test)]
    gc_mode: TestGcMode,
}

#[cfg(test)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum TestGcMode {
    Normal,
    /// As a build with the `gc-stress` feature always does: see
    /// [`SessionHeap::is_stressed`].
    ForceEveryAlloc,
    Disabled,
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
            live_cells: Vec::new(),
            funcs: Vec::new(),
            func_marks: Vec::new(),
            free_funcs: Vec::new(),
            live_funcs: Vec::new(),
            breakers: Vec::new(),
            breaker_marks: Vec::new(),
            free_breakers: Vec::new(),
            live_breakers: Vec::new(),
            user_classes: Vec::new(),
            user_class_marks: Vec::new(),
            free_user_classes: Vec::new(),
            live_user_classes: Vec::new(),
            user_objects: Vec::new(),
            user_object_marks: Vec::new(),
            free_user_objects: Vec::new(),
            live_user_objects: Vec::new(),
            guards: Vec::new(),
            guard_marks: Vec::new(),
            free_guards: Vec::new(),
            live_guards: Vec::new(),
            current_epoch: 0,
            mark_gen: 0,
            allocs_since_gc: 0,
            gc_threshold: GC_MIN_THRESHOLD,
            gc_count: 0,
            #[cfg(test)]
            last_gc_trace_steps: 0,
            #[cfg(test)]
            last_gc_ephemeron_ops: 0,
            #[cfg(test)]
            gc_mode: TestGcMode::Normal,
        }
    }

    #[cfg(test)]
    pub(crate) fn set_gc_mode(&mut self, mode: TestGcMode) {
        self.gc_mode = mode;
    }

    /// Whether to collect at each safe point which follows an allocation, and never to use
    /// a freed slot again. This is for finding an entry which is still to be used but was not
    /// marked. Such an entry is collected at once, and code which then refers to it finds an empty
    /// slot, and panics. Otherwise, that code could find another entry which had taken the slot.
    #[inline]
    fn is_stressed(&self) -> bool {
        #[cfg(test)]
        if self.gc_mode == TestGcMode::ForceEveryAlloc {
            return true;
        }
        cfg!(feature = "gc-stress")
    }

    /// Advances the allocation epoch at the start of a new REPL entry.
    pub(crate) fn advance_epoch(&mut self) -> u64 {
        self.current_epoch = self.current_epoch.wrapping_add(1);
        self.current_epoch
    }

    /// Returns `(live_funcs, live_cells)`.
    #[cfg(test)]
    pub(crate) fn live_counts(&self) -> (usize, usize) {
        (self.live_funcs.len(), self.live_cells.len())
    }

    /// Returns `(live_user_classes, live_user_objects)`.
    #[cfg(test)]
    pub(crate) fn live_user_counts(&self) -> (usize, usize) {
        (self.live_user_classes.len(), self.live_user_objects.len())
    }

    /// Returns the number of `RuntimeValue` tracing steps taken by the most
    /// recent GC cycle (used by DAG traversal tests).
    #[cfg(test)]
    pub(crate) fn last_gc_trace_steps(&self) -> usize {
        self.last_gc_trace_steps
    }

    /// Returns `true` when enough allocations (arena or cross-vat weak-table
    /// insertions) have occurred since the last GC to trigger a collection at
    /// the next safe point.
    #[inline]
    pub(crate) fn should_gc_with_vats(&self, vats: &VatTable) -> bool {
        let total_allocs = self
            .allocs_since_gc
            .saturating_add(vats.weak_allocs_since_gc());
        #[cfg(test)]
        if self.gc_mode == TestGcMode::Disabled {
            return false;
        }
        total_allocs >= self.gc_threshold || (self.is_stressed() && total_allocs > 0)
    }

    #[cfg(test)]
    pub(crate) fn last_gc_ephemeron_ops(&self) -> usize {
        self.last_gc_ephemeron_ops
    }

    #[cfg(test)]
    pub(crate) fn live_breaker_count(&self) -> usize {
        self.live_breakers.len()
    }

    /// Returns the total number of garbage collection cycles run so far.
    pub(crate) fn gc_count(&self) -> u64 {
        self.gc_count
    }

    /// Allocates a new mutable `let` cell at the current epoch.
    pub(crate) fn alloc_cell(
        &mut self,
        value: Option<RuntimeValue>,
        guard: Option<RuntimeValue>,
    ) -> CellId {
        self.alloc_cell_inner(value, guard, None)
    }

    /// Allocates a pending definition cell for a `fn`/`class` run whose reads
    /// fail with `DefinitionNotEvaluated` until settled.
    pub(crate) fn alloc_pending_cell(&mut self, name: FlanStringAtom) -> CellId {
        self.alloc_cell_inner(None, None, Some(NotYet::Defined(name)))
    }

    /// Allocates the cell of a class's variable, whose reads fail with
    /// `VariableNotAssigned` until it's assigned.
    pub(crate) fn alloc_class_var_cell(
        &mut self,
        is_static: bool,
        is_member_class: bool,
    ) -> CellId {
        let not_yet = NotYet::Assigned {
            is_static,
            is_member_class,
        };
        self.alloc_cell_inner(None, None, Some(not_yet))
    }

    fn alloc_cell_inner(
        &mut self,
        value: Option<RuntimeValue>,
        guard: Option<RuntimeValue>,
        not_yet: Option<NotYet>,
    ) -> CellId {
        let entry = CellEntry {
            value,
            guard,
            not_yet,
            created_epoch: self.current_epoch,
        };
        self.allocs_since_gc += 1;
        let id = if let Some(idx) = self.free_cells.pop() {
            self.cells[idx as usize] = Some(entry);
            self.cell_marks[idx as usize] = 0;
            CellId(idx)
        } else {
            let idx = u32::try_from(self.cells.len()).expect("heap cell arena fits in u32");
            self.cells.push(Some(entry));
            self.cell_marks.push(0);
            CellId(idx)
        };
        self.live_cells.push(id.0);
        id
    }

    /// Marks a pending definition cell as settled.
    pub(crate) fn settle_cell(&mut self, id: CellId) {
        if let Some(Some(cell)) = self.cells.get_mut(id.0 as usize) {
            cell.not_yet = None;
        }
    }

    /// Installs the guard on a deferred guarded `let` member cell.
    pub(crate) fn init_cell_guard(&mut self, id: CellId, guard: RuntimeValue) {
        let cell = self.cells[id.0 as usize]
            .as_mut()
            .expect("live CellId points to occupied slot");
        cell.guard = Some(guard);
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
        if value.is_none() {
            cell.not_yet = None;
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
        let vat_id = entry.vat_id;
        let name = entry.name.clone();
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
        self.live_funcs.push(id.0);
        FuncHandle {
            id,
            iota,
            vat_id,
            name,
        }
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
        vat_id: VatId,
        block_name: Option<FlanStringAtom>,
    ) -> BreakerHandle {
        self.alloc_breaker_inner(iota_id, vat_id, block_name, None, false)
    }

    /// Allocates the vat's `intrinsics.exit` breaker entry in the arena.
    pub(crate) fn alloc_exit_breaker(&mut self, iota_id: i64, vat_id: VatId) -> BreakerHandle {
        let exit_name = Some(FlanStringAtom::from("exit"));
        self.alloc_breaker_inner(iota_id, vat_id, None, exit_name, true)
    }

    fn alloc_breaker_inner(
        &mut self,
        iota_id: i64,
        vat_id: VatId,
        block_name: Option<FlanStringAtom>,
        iota_name: Option<FlanStringAtom>,
        is_exit: bool,
    ) -> BreakerHandle {
        let entry = BreakerEntry {
            block_name,
            active: true,
            is_exit,
            owner_vat: vat_id,
            iota_id,
        };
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
        self.live_breakers.push(id.0);
        BreakerHandle {
            id,
            iota: iota_id,
            vat_id,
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

    /// Allocates a new user-defined class in the arena and sets its `id` on
    /// the returned [`UserClassHandle`].
    pub(crate) fn alloc_user_class(&mut self, mut entry: UserClassEntry) -> UserClassHandle {
        self.allocs_since_gc += 1;
        let id = if let Some(idx) = self.free_user_classes.pop() {
            let id = UserClassId(idx);
            entry.handle.set_id(id);
            let handle = entry.handle.clone();
            self.user_classes[idx as usize] = Some(entry);
            self.user_class_marks[idx as usize] = 0;
            self.live_user_classes.push(idx);
            return handle;
        } else {
            let idx =
                u32::try_from(self.user_classes.len()).expect("heap user_class arena fits in u32");
            UserClassId(idx)
        };
        entry.handle.set_id(id);
        let handle = entry.handle.clone();
        self.user_classes.push(Some(entry));
        self.user_class_marks.push(0);
        self.live_user_classes.push(id.0);
        handle
    }

    /// Reads a user-defined class entry immutably.
    #[inline]
    pub(crate) fn user_class(&self, id: UserClassId) -> &UserClassEntry {
        self.user_classes[id.0 as usize]
            .as_ref()
            .expect("live UserClassId points to occupied slot")
    }

    /// Reads a user-defined class entry mutably.
    #[inline]
    pub(crate) fn user_class_mut(&mut self, id: UserClassId) -> &mut UserClassEntry {
        self.user_classes[id.0 as usize]
            .as_mut()
            .expect("live UserClassId points to occupied slot")
    }

    /// Allocates a new user-defined object in the arena.
    pub(crate) fn alloc_user_object(
        &mut self,
        class: UserClassHandle,
        iota: i64,
        vat_id: VatId,
        levels: Vec<ObjectLevel>,
    ) -> UserObjectHandle {
        let entry = UserObjectEntry {
            class_id: class.id,
            iota,
            vat_id,
            ready: false,
            levels,
        };
        self.allocs_since_gc += 1;
        let id = if let Some(idx) = self.free_user_objects.pop() {
            self.user_objects[idx as usize] = Some(entry);
            self.user_object_marks[idx as usize] = 0;
            UserObjectId(idx)
        } else {
            let idx =
                u32::try_from(self.user_objects.len()).expect("heap user_object arena fits in u32");
            self.user_objects.push(Some(entry));
            self.user_object_marks.push(0);
            UserObjectId(idx)
        };
        self.live_user_objects.push(id.0);
        UserObjectHandle {
            id,
            class,
            iota,
            vat_id,
        }
    }

    /// Reads a user-defined object entry immutably.
    #[inline]
    pub(crate) fn user_object(&self, id: UserObjectId) -> &UserObjectEntry {
        self.user_objects[id.0 as usize]
            .as_ref()
            .expect("live UserObjectId points to occupied slot")
    }

    /// Reads a user-defined object entry mutably.
    #[inline]
    pub(crate) fn user_object_mut(&mut self, id: UserObjectId) -> &mut UserObjectEntry {
        self.user_objects[id.0 as usize]
            .as_mut()
            .expect("live UserObjectId points to occupied slot")
    }

    /// Allocates a new built-in `Guard` entry in the arena.
    pub(crate) fn alloc_guard(
        &mut self,
        iota: i64,
        vat_id: VatId,
        name: FlanStringAtom,
        iota_name: Option<FlanStringAtom>,
        span: Option<Span>,
        kind: GuardKind,
    ) -> GuardHandle {
        self.allocs_since_gc += 1;
        let id = if let Some(idx) = self.free_guards.pop() {
            let id = GuardId(idx);
            let handle = GuardHandle {
                inner: Arc::new(GuardHandleInfo {
                    id,
                    iota,
                    vat_id,
                    name,
                    iota_name,
                    span,
                }),
            };
            self.guards[idx as usize] = Some(GuardEntry { iota, vat_id, kind });
            self.guard_marks[idx as usize] = 0;
            self.live_guards.push(idx);
            return handle;
        } else {
            let idx = u32::try_from(self.guards.len()).expect("heap guard arena fits in u32");
            GuardId(idx)
        };
        let handle = GuardHandle {
            inner: Arc::new(GuardHandleInfo {
                id,
                iota,
                vat_id,
                name,
                iota_name,
                span,
            }),
        };
        self.guards.push(Some(GuardEntry { iota, vat_id, kind }));
        self.guard_marks.push(0);
        self.live_guards.push(id.0);
        handle
    }

    /// Reads a built-in `Guard` entry immutably.
    #[inline]
    pub(crate) fn guard(&self, id: GuardId) -> &GuardEntry {
        self.guards[id.0 as usize]
            .as_ref()
            .expect("live GuardId points to occupied slot")
    }

    /// Runs a full iterative mark-and-sweep cycle collection starting from the
    /// roots visited by `seed_roots` plus all live vats' cached system module
    /// roots and exit breakers, with linear-time O(V + E) ephemeron firing
    /// across `vats`' weak crossing tables.
    ///
    /// Tracks only keys present in live weak tables (using existing arena mark
    /// arrays and compact per-kind bitsets/Bloom filters) so programs with no
    /// vats or small crossing tables avoid per-object hashing overhead.
    pub(crate) fn collect_garbage_with_vats(
        &mut self,
        vats: &mut VatTable,
        seed_roots: impl FnOnce(&mut GcMarker<'_, '_>),
    ) {
        self.mark_gen = self.mark_gen.wrapping_add(1);
        if self.mark_gen == 0 {
            self.cell_marks.fill(0);
            self.func_marks.fill(0);
            self.breaker_marks.fill(0);
            self.user_class_marks.fill(0);
            self.user_object_marks.fill(0);
            self.guard_marks.fill(0);
            self.mark_gen = 1;
        }
        let mark_gen = self.mark_gen;

        let mut trace_steps: usize = 0;
        let track_live_vats = vats.ended_vat_count() > 0;
        let (had_weak_entries, pending_non_arena, mut ephemeron_ops, live_vats) = {
            let vats_ref: &VatTable = &*vats;
            let supervision_roots = vats_ref.supervision_roots();
            let mut weak = vats_ref.build_gc_weak_state();
            let mut id_worklist: Vec<GcId> = Vec::new();
            let mut seen_codes: HashSet<*const CodeUnit> = HashSet::new();
            let mut seen_containers: HashSet<usize> = HashSet::new();
            let mut ephemeron_stack: Vec<&RuntimeValue> = Vec::new();
            let mut live_vats: HashSet<VatId> = HashSet::new();

            {
                let mut marker = GcMarker {
                    mark_gen,
                    cell_marks: &mut self.cell_marks,
                    func_marks: &mut self.func_marks,
                    breaker_marks: &mut self.breaker_marks,
                    user_class_marks: &mut self.user_class_marks,
                    user_object_marks: &mut self.user_object_marks,
                    guard_marks: &mut self.guard_marks,
                    id_worklist: &mut id_worklist,
                    seen_codes: &mut seen_codes,
                    seen_containers: &mut seen_containers,
                    weak: &mut weak,
                    ephemeron_stack: &mut ephemeron_stack,
                    track_live_vats,
                    live_vats: &mut live_vats,
                    trace_steps: &mut trace_steps,
                };
                for root in vats_ref.iter_module_roots() {
                    marker.mark_value(root);
                }
                for root in vats_ref.iter_code_roots() {
                    marker.mark_value(root);
                }
                for root in &supervision_roots {
                    marker.mark_value(root);
                }
                for exit_bid in vats_ref.iter_live_exit_breakers() {
                    marker.mark_breaker(exit_bid);
                }
                seed_roots(&mut marker);
            }

            // Iterative transitive mark phase draining arena worklist, value
            // stack, and fired ephemeron values until all three are empty.
            let mut val_stack: Vec<&RuntimeValue> = Vec::new();
            while !id_worklist.is_empty() || !val_stack.is_empty() || !ephemeron_stack.is_empty() {
                while let Some(val) = ephemeron_stack.pop().or_else(|| val_stack.pop()) {
                    trace_steps += 1;
                    trace_runtime_value(
                        val,
                        mark_gen,
                        &mut self.func_marks,
                        &mut self.breaker_marks,
                        &mut self.user_class_marks,
                        &mut self.user_object_marks,
                        &mut self.guard_marks,
                        &mut id_worklist,
                        &mut seen_containers,
                        &mut weak,
                        &mut val_stack,
                        &mut ephemeron_stack,
                        track_live_vats,
                        &mut live_vats,
                    );
                }
                let Some(item) = id_worklist.pop() else {
                    continue;
                };
                match item {
                    GcId::Cell(cid) => {
                        if let Some(cell) = &self.cells[cid.0 as usize] {
                            if let Some(ref v) = cell.value {
                                val_stack.push(v);
                            }
                            if let Some(ref gv) = cell.guard {
                                val_stack.push(gv);
                            }
                        }
                    }
                    GcId::Func(fid) => {
                        if let Some(func) = &self.funcs[fid.0 as usize] {
                            if weak.active {
                                weak.maybe_fire_func(fid, &mut ephemeron_stack);
                                weak.mark_iota(func.vat_id, func.iota_id, &mut ephemeron_stack);
                            }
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
                            val_stack.extend(func.guards.iter());
                            if let Some(ref dg) = func.deferred_guards {
                                for slot in dg
                                    .arg_sources
                                    .iter()
                                    .flatten()
                                    .chain(dg.result_source.iter().flatten())
                                {
                                    match slot {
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
                            }
                        }
                    }
                    GcId::Breaker(bid) => {
                        if weak.active
                            && let Some(entry) = &self.breakers[bid.0 as usize]
                        {
                            weak.maybe_fire_breaker(bid, &mut ephemeron_stack);
                            weak.mark_iota(entry.owner_vat, entry.iota_id, &mut ephemeron_stack);
                        }
                    }
                    GcId::UserClass(cid) => {
                        if let Some(cls) = &self.user_classes[cid.0 as usize] {
                            if weak.active {
                                weak.maybe_fire_user_class(cid, &mut ephemeron_stack);
                                weak.mark_iota(
                                    cls.handle.vat_id,
                                    cls.handle.iota,
                                    &mut ephemeron_stack,
                                );
                                weak.mark_iota(
                                    cls.handle.vat_id,
                                    cls.handle.meta_iota,
                                    &mut ephemeron_stack,
                                );
                            }
                            let code_ptr = Rc::as_ptr(&cls.code);
                            if seen_codes.insert(code_ptr) {
                                for &idx in &cls.code.gc_const_indices {
                                    val_stack.push(&cls.code.const_pool[idx as usize]);
                                }
                            }
                            for cap in &cls.captures {
                                match cap {
                                    CaptureSlot::Value(Some(v)) => val_stack.push(v),
                                    CaptureSlot::Value(None) => {}
                                    CaptureSlot::Cell(cell_id) => {
                                        mark_cell_id(
                                            *cell_id,
                                            mark_gen,
                                            &mut self.cell_marks,
                                            &mut id_worklist,
                                        );
                                    }
                                }
                            }
                            for rg in std::iter::once(&cls.guards.ctor)
                                .chain(cls.guards.methods.iter())
                                .chain(cls.guards.helpers.iter())
                                .chain(cls.guards.static_methods.iter())
                                .chain(cls.guards.static_helpers.iter())
                            {
                                val_stack.extend(rg.iter());
                            }
                            for &(def_id, _) in cls
                                .method_table
                                .values()
                                .chain(cls.static_method_table.values())
                            {
                                mark_user_class_id(
                                    def_id,
                                    mark_gen,
                                    &mut self.user_class_marks,
                                    &mut id_worklist,
                                );
                            }
                            for slvl in &cls.static_levels {
                                mark_user_class_id(
                                    slvl.class_id,
                                    mark_gen,
                                    &mut self.user_class_marks,
                                    &mut id_worklist,
                                );
                                for slot in &slvl.slots {
                                    match slot {
                                        CaptureSlot::Value(Some(v)) => val_stack.push(v),
                                        CaptureSlot::Value(None) => {}
                                        CaptureSlot::Cell(cell_id) => {
                                            mark_cell_id(
                                                *cell_id,
                                                mark_gen,
                                                &mut self.cell_marks,
                                                &mut id_worklist,
                                            );
                                        }
                                    }
                                }
                                for (_, cell_id) in &slvl.var_cells {
                                    mark_cell_id(
                                        *cell_id,
                                        mark_gen,
                                        &mut self.cell_marks,
                                        &mut id_worklist,
                                    );
                                }
                                for rg in &slvl.static_method_guards {
                                    val_stack.extend(rg.iter());
                                }
                                for &fid in &slvl.static_helper_ids {
                                    mark_func_id(
                                        fid,
                                        mark_gen,
                                        &mut self.func_marks,
                                        &mut id_worklist,
                                    );
                                }
                            }
                            mark_class_chain(
                                &cls.handle.superclass,
                                mark_gen,
                                &mut self.user_class_marks,
                                &mut id_worklist,
                            );
                        }
                    }
                    GcId::UserObject(oid) => {
                        if let Some(obj) = &self.user_objects[oid.0 as usize] {
                            if weak.active {
                                weak.maybe_fire_user_object(oid, &mut ephemeron_stack);
                                weak.mark_iota(obj.vat_id, obj.iota, &mut ephemeron_stack);
                            }
                            mark_user_class_id(
                                obj.class_id,
                                mark_gen,
                                &mut self.user_class_marks,
                                &mut id_worklist,
                            );
                            for lvl in &obj.levels {
                                mark_user_class_id(
                                    lvl.class_id,
                                    mark_gen,
                                    &mut self.user_class_marks,
                                    &mut id_worklist,
                                );
                                for slot in &lvl.slots {
                                    match slot {
                                        CaptureSlot::Value(Some(v)) => val_stack.push(v),
                                        CaptureSlot::Value(None) => {}
                                        CaptureSlot::Cell(cell_id) => {
                                            mark_cell_id(
                                                *cell_id,
                                                mark_gen,
                                                &mut self.cell_marks,
                                                &mut id_worklist,
                                            );
                                        }
                                    }
                                }
                                for (_, cell_id) in &lvl.var_cells {
                                    mark_cell_id(
                                        *cell_id,
                                        mark_gen,
                                        &mut self.cell_marks,
                                        &mut id_worklist,
                                    );
                                }
                            }
                        }
                    }
                    GcId::Guard(gid) => {
                        if let Some(entry) = &self.guards[gid.0 as usize] {
                            if weak.active {
                                weak.maybe_fire_guard(gid, &mut ephemeron_stack);
                                weak.mark_iota(entry.vat_id, entry.iota, &mut ephemeron_stack);
                            }
                            match &entry.kind {
                                GuardKind::Exact(v)
                                | GuardKind::ArrayOf(v)
                                | GuardKind::From(v) => val_stack.push(v),
                                GuardKind::Union(members) => {
                                    for m in members {
                                        val_stack.push(m);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            (
                weak.had_entries,
                weak.pending_non_arena,
                weak.ephemeron_ops,
                live_vats,
            )
        };

        // Sweep unmarked slots back onto free lists.
        sweep_arena(
            &mut self.cells,
            &self.cell_marks,
            mark_gen,
            &mut self.live_cells,
            &mut self.free_cells,
        );
        sweep_arena(
            &mut self.funcs,
            &self.func_marks,
            mark_gen,
            &mut self.live_funcs,
            &mut self.free_funcs,
        );
        sweep_arena(
            &mut self.breakers,
            &self.breaker_marks,
            mark_gen,
            &mut self.live_breakers,
            &mut self.free_breakers,
        );
        sweep_arena(
            &mut self.user_classes,
            &self.user_class_marks,
            mark_gen,
            &mut self.live_user_classes,
            &mut self.free_user_classes,
        );
        sweep_arena(
            &mut self.user_objects,
            &self.user_object_marks,
            mark_gen,
            &mut self.live_user_objects,
            &mut self.free_user_objects,
        );
        sweep_arena(
            &mut self.guards,
            &self.guard_marks,
            mark_gen,
            &mut self.live_guards,
            &mut self.free_guards,
        );
        if self.is_stressed() {
            for free in [
                &mut self.free_cells,
                &mut self.free_funcs,
                &mut self.free_breakers,
                &mut self.free_user_classes,
                &mut self.free_user_objects,
                &mut self.free_guards,
            ] {
                free.clear();
            }
        }

        // Sweep unmarked weak crossing entries (releasing `key_holder` handles
        // only after marking has completed) using the arena mark arrays directly.
        let func_marks = &self.func_marks;
        let breaker_marks = &self.breaker_marks;
        let user_class_marks = &self.user_class_marks;
        let user_object_marks = &self.user_object_marks;
        let guard_marks = &self.guard_marks;
        ephemeron_ops +=
            vats.sweep_with_arena_marks(had_weak_entries, &pending_non_arena, |key| match key {
                IdentityKey::Func(id) => func_marks
                    .get(id.0 as usize)
                    .is_some_and(|&m| m == mark_gen),
                IdentityKey::Breaker(id) => breaker_marks
                    .get(id.0 as usize)
                    .is_some_and(|&m| m == mark_gen),
                IdentityKey::UserClass(id) | IdentityKey::UserMetaclass(id) => user_class_marks
                    .get(id.0 as usize)
                    .is_some_and(|&m| m == mark_gen),
                IdentityKey::UserObject(id) => user_object_marks
                    .get(id.0 as usize)
                    .is_some_and(|&m| m == mark_gen),
                IdentityKey::Guard(id) => guard_marks
                    .get(id.0 as usize)
                    .is_some_and(|&m| m == mark_gen),
                _ => false,
            });

        if track_live_vats {
            vats.sweep_unreachable_ended_vats(&live_vats);
        }

        #[cfg(test)]
        {
            self.last_gc_trace_steps = trace_steps;
            self.last_gc_ephemeron_ops = ephemeron_ops;
        }
        #[cfg(not(test))]
        let _ = (trace_steps, ephemeron_ops);

        self.allocs_since_gc = 0;
        self.gc_count = self.gc_count.wrapping_add(1);
        let total_live = self.live_cells.len()
            + self.live_funcs.len()
            + self.live_breakers.len()
            + self.live_user_classes.len()
            + self.live_user_objects.len()
            + self.live_guards.len()
            + vats.total_weak_entries()
            + vats.vat_count().saturating_mul(4);
        self.gc_threshold = (total_live.saturating_mul(2)).max(GC_MIN_THRESHOLD);
    }
}

/// Frees the slots of one arena whose entries were not marked in the collection
/// `mark_gen`. Goes through the live slots and not every slot, so that it takes
/// time in proportion to what is live and what was allocated since the last
/// collection, however many slots the arena once grew to.
fn sweep_arena<E>(
    slots: &mut [Option<E>],
    marks: &[u32],
    mark_gen: u32,
    live: &mut Vec<u32>,
    free: &mut Vec<u32>,
) {
    live.retain(|&idx| {
        let is_marked = marks[idx as usize] == mark_gen;
        if !is_marked {
            slots[idx as usize] = None;
            free.push(idx);
        }
        is_marked
    });
}

#[derive(Clone, Copy)]
enum GcId {
    Cell(CellId),
    Func(FuncId),
    Breaker(BreakerId),
    UserClass(UserClassId),
    UserObject(UserObjectId),
    Guard(GuardId),
}

/// Root-marking handle passed to callers during
/// [`SessionHeap::collect_garbage_with_vats`].
pub(crate) struct GcMarker<'a, 'v> {
    mark_gen: u32,
    cell_marks: &'a mut [u32],
    func_marks: &'a mut [u32],
    breaker_marks: &'a mut [u32],
    user_class_marks: &'a mut [u32],
    user_object_marks: &'a mut [u32],
    guard_marks: &'a mut [u32],
    id_worklist: &'a mut Vec<GcId>,
    seen_codes: &'a mut HashSet<*const CodeUnit>,
    seen_containers: &'a mut HashSet<usize>,
    weak: &'a mut GcWeakState<'v>,
    ephemeron_stack: &'a mut Vec<&'v RuntimeValue>,
    track_live_vats: bool,
    live_vats: &'a mut HashSet<VatId>,
    trace_steps: &'a mut usize,
}

impl GcMarker<'_, '_> {
    pub(crate) fn mark_vat_id(&mut self, vid: VatId) {
        if self.track_live_vats {
            self.live_vats.insert(vid);
        }
    }

    pub(crate) fn mark_cell(&mut self, id: CellId) {
        mark_cell_id(id, self.mark_gen, self.cell_marks, self.id_worklist);
    }

    pub(crate) fn mark_func(&mut self, id: FuncId) {
        mark_func_id(id, self.mark_gen, self.func_marks, self.id_worklist);
    }

    pub(crate) fn mark_breaker(&mut self, id: BreakerId) {
        mark_breaker_id(id, self.mark_gen, self.breaker_marks, self.id_worklist);
    }

    pub(crate) fn mark_user_class(&mut self, id: UserClassId) {
        mark_user_class_id(id, self.mark_gen, self.user_class_marks, self.id_worklist);
    }

    pub(crate) fn mark_user_object(&mut self, id: UserObjectId) {
        mark_user_object_id(id, self.mark_gen, self.user_object_marks, self.id_worklist);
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
                self.user_class_marks,
                self.user_object_marks,
                self.guard_marks,
                self.id_worklist,
                self.seen_containers,
                self.weak,
                &mut stack,
                self.ephemeron_stack,
                self.track_live_vats,
                self.live_vats,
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
fn mark_breaker_id(id: BreakerId, mark_gen: u32, marks: &mut [u32], worklist: &mut Vec<GcId>) {
    let idx = id.0 as usize;
    if idx < marks.len() && marks[idx] != mark_gen {
        marks[idx] = mark_gen;
        worklist.push(GcId::Breaker(id));
    }
}

#[inline]
fn mark_user_class_id(id: UserClassId, mark_gen: u32, marks: &mut [u32], worklist: &mut Vec<GcId>) {
    let idx = id.0 as usize;
    if idx < marks.len() && marks[idx] != mark_gen {
        marks[idx] = mark_gen;
        worklist.push(GcId::UserClass(id));
    }
}

#[inline]
fn mark_user_object_id(
    id: UserObjectId,
    mark_gen: u32,
    marks: &mut [u32],
    worklist: &mut Vec<GcId>,
) {
    let idx = id.0 as usize;
    if idx < marks.len() && marks[idx] != mark_gen {
        marks[idx] = mark_gen;
        worklist.push(GcId::UserObject(id));
    }
}

#[inline]
fn mark_guard_id(id: GuardId, mark_gen: u32, marks: &mut [u32], worklist: &mut Vec<GcId>) {
    let idx = id.0 as usize;
    if idx < marks.len() && marks[idx] != mark_gen {
        marks[idx] = mark_gen;
        worklist.push(GcId::Guard(id));
    }
}

fn mark_class_chain(
    cls: &ClassObject,
    mark_gen: u32,
    user_class_marks: &mut [u32],
    worklist: &mut Vec<GcId>,
) {
    let mut cur = cls;
    while let ClassObject::UserClass(h) | ClassObject::UserMetaclass(h) = cur {
        mark_user_class_id(h.id, mark_gen, user_class_marks, worklist);
        cur = &h.superclass;
    }
}

#[allow(clippy::too_many_arguments)]
fn trace_runtime_value<'a, 'v>(
    val: &'a RuntimeValue,
    mark_gen: u32,
    func_marks: &mut [u32],
    breaker_marks: &mut [u32],
    user_class_marks: &mut [u32],
    user_object_marks: &mut [u32],
    guard_marks: &mut [u32],
    worklist: &mut Vec<GcId>,
    seen_containers: &mut HashSet<usize>,
    weak: &mut GcWeakState<'v>,
    val_stack: &mut Vec<&'a RuntimeValue>,
    ephemeron_stack: &mut Vec<&'v RuntimeValue>,
    track_live_vats: bool,
    live_vats: &mut HashSet<VatId>,
) {
    match val {
        RuntimeValue::Function(fh) => {
            mark_func_id(fh.id, mark_gen, func_marks, worklist);
        }
        RuntimeValue::Breaker(bh) => {
            mark_breaker_id(bh.id, mark_gen, breaker_marks, worklist);
        }
        RuntimeValue::Guard(gh) => {
            mark_guard_id(gh.id, mark_gen, guard_marks, worklist);
        }
        RuntimeValue::Class(cls) => {
            mark_class_chain(cls, mark_gen, user_class_marks, worklist);
        }
        RuntimeValue::UserObject(oh) => {
            mark_user_object_id(oh.id, mark_gen, user_object_marks, worklist);
            mark_user_class_id(oh.class.id, mark_gen, user_class_marks, worklist);
            mark_class_chain(&oh.class.superclass, mark_gen, user_class_marks, worklist);
        }
        RuntimeValue::Error(err) => {
            let mut cur: Option<&Arc<crate::runtime_value::ErrorObject>> = Some(err);
            while let Some(arc) = cur {
                let addr = Arc::as_ptr(arc) as usize;
                if !seen_containers.insert(addr) {
                    break;
                }
                if weak.active {
                    weak.mark_error(addr, ephemeron_stack);
                    weak.mark_iota(arc.vat_id, arc.iota, ephemeron_stack);
                }
                if arc.problem.needs_gc_trace() {
                    val_stack.push(&arc.problem);
                }
                cur = arc.cause.as_ref();
            }
        }
        RuntimeValue::Iota(io) => {
            if weak.has_iota_keys && !io.is_shared() {
                weak.mark_iota(io.vat_id, io.id, ephemeron_stack);
                if let Some((orig_vat, orig_id)) = io.origin() {
                    weak.mark_iota(orig_vat, orig_id, ephemeron_stack);
                }
            }
        }
        RuntimeValue::Debugger(d) => {
            if weak.active {
                weak.mark_capability(d.vat_id(), d.id(), d.uid(), ephemeron_stack);
                weak.mark_iota(d.vat_id(), d.id(), ephemeron_stack);
                // `debugger.format` is always reachable from `debugger`.
                let fmt = d.format();
                weak.mark_capability(fmt.vat_id(), fmt.id(), fmt.uid(), ephemeron_stack);
                weak.mark_iota(fmt.vat_id(), fmt.id(), ephemeron_stack);
            }
        }
        RuntimeValue::OutputStream(s) => {
            if weak.active {
                weak.mark_capability(s.vat_id(), s.id(), s.uid(), ephemeron_stack);
                weak.mark_iota(s.vat_id(), s.id(), ephemeron_stack);
            }
        }
        RuntimeValue::InputStream(s) => {
            if weak.active {
                weak.mark_capability(s.vat_id(), s.id(), s.uid(), ephemeron_stack);
                weak.mark_iota(s.vat_id(), s.id(), ephemeron_stack);
            }
        }
        RuntimeValue::RewindableInputStream(s) => {
            if weak.active {
                weak.mark_capability(s.vat_id(), s.id(), 0, ephemeron_stack);
                weak.mark_iota(s.vat_id(), s.id(), ephemeron_stack);
            }
        }
        RuntimeValue::StreamMark(m) => {
            if weak.active {
                weak.mark_capability(m.vat_id(), m.id(), 0, ephemeron_stack);
                weak.mark_iota(m.vat_id(), m.id(), ephemeron_stack);
            }
        }
        RuntimeValue::FileSystem(fs) => {
            if weak.active {
                weak.mark_capability(fs.vat_id(), fs.id(), fs.uid(), ephemeron_stack);
                weak.mark_iota(fs.vat_id(), fs.id(), ephemeron_stack);
            }
        }
        RuntimeValue::DebuggerFormat(df) => {
            if weak.active {
                weak.mark_capability(df.vat_id(), df.id(), df.uid(), ephemeron_stack);
                weak.mark_iota(df.vat_id(), df.id(), ephemeron_stack);
            }
        }
        RuntimeValue::Terminal(t) => {
            if weak.active {
                weak.mark_capability(t.vat_id(), t.id(), t.uid(), ephemeron_stack);
                weak.mark_iota(t.vat_id(), t.id(), ephemeron_stack);
            }
        }
        RuntimeValue::FormatReader(r) => {
            if weak.active {
                weak.mark_capability(r.vat_id(), r.id(), 0, ephemeron_stack);
                weak.mark_iota(r.vat_id(), r.id(), ephemeron_stack);
            }
            match r.stream_ref() {
                crate::formats::reader::ReaderStream::Rewindable(s) => {
                    if weak.active {
                        weak.mark_capability(s.vat_id(), s.id(), 0, ephemeron_stack);
                        weak.mark_iota(s.vat_id(), s.id(), ephemeron_stack);
                    }
                }
                crate::formats::reader::ReaderStream::Forwarder(f) => {
                    if track_live_vats {
                        live_vats.insert(f.origin_vat());
                    }
                    if weak.active {
                        weak.mark_capability(f.vat_id(), f.id(), f.uid(), ephemeron_stack);
                        weak.mark_iota(f.vat_id(), f.id(), ephemeron_stack);
                        weak.mark_forwarder(f.uid(), ephemeron_stack);
                    }
                }
            }
        }
        RuntimeValue::Vats(v) => {
            if track_live_vats {
                live_vats.insert(v.vat_id());
            }
            if weak.active {
                weak.mark_capability(v.vat_id(), v.id(), v.uid(), ephemeron_stack);
                weak.mark_iota(v.vat_id(), v.id(), ephemeron_stack);
            }
        }
        RuntimeValue::Vat(v) => {
            let mut vat_stack = vec![v.clone()];
            while let Some(cur) = vat_stack.pop() {
                if !seen_containers.insert(cur.cache_ptr()) {
                    continue;
                }
                if track_live_vats {
                    live_vats.insert(cur.target_vat());
                }
                if weak.active {
                    weak.mark_capability(cur.vat_id(), cur.id(), cur.uid(), ephemeron_stack);
                    weak.mark_iota(cur.vat_id(), cur.id(), ephemeron_stack);
                }
                if weak.active
                    && let Some(loader) = cur.made_loader()
                {
                    weak.mark_capability(
                        loader.vat_id(),
                        loader.id(),
                        loader.uid(),
                        ephemeron_stack,
                    );
                    weak.mark_iota(loader.vat_id(), loader.id(), ephemeron_stack);
                }
                for ch in cur.cached_children() {
                    vat_stack.push(ch);
                }
            }
        }
        RuntimeValue::Loader(loader) => {
            if track_live_vats {
                live_vats.insert(loader.target_vat());
            }
            if weak.active {
                weak.mark_capability(loader.vat_id(), loader.id(), loader.uid(), ephemeron_stack);
                weak.mark_iota(loader.vat_id(), loader.id(), ephemeron_stack);
            }
        }
        RuntimeValue::Forwarder(f) => {
            if track_live_vats {
                live_vats.insert(f.origin_vat());
            }
            if weak.active {
                weak.mark_forwarder(f.uid(), ephemeron_stack);
                weak.mark_iota(f.vat_id(), f.id(), ephemeron_stack);
            }
        }
        RuntimeValue::Intrinsics {
            id,
            vat_id,
            exit: Some(exit),
        } => {
            mark_breaker_id(exit.id, mark_gen, breaker_marks, worklist);
            if weak.active {
                weak.mark_capability(*vat_id, *id, 0, ephemeron_stack);
                weak.mark_iota(*vat_id, *id, ephemeron_stack);
            }
        }
        RuntimeValue::Intrinsics { exit: None, .. } => {}
        RuntimeValue::RuntimeArray(arr) => {
            arr.trace(seen_containers, val_stack);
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
                val_stack.push(&p.payload);
            }
        }
        RuntimeValue::RuntimeMessage(m) => {
            if seen_containers.insert(Arc::as_ptr(m) as usize) {
                val_stack.push(&m.args);
                val_stack.push(&m.keywords);
            }
        }
        RuntimeValue::HostFn(h) => {
            if track_live_vats {
                live_vats.insert(h.vat_id());
            }
            if weak.active {
                weak.mark_capability(h.vat_id(), h.id(), 0, ephemeron_stack);
                weak.mark_iota(h.vat_id(), h.id(), ephemeron_stack);
            }
        }
        RuntimeValue::Data(_) | RuntimeValue::DataFormat(_) | RuntimeValue::BuiltinFn(_) => {}
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use flan_data_model::Value;

    use super::*;
    use crate::streams::{FileSystemHandle, NoFileOpener};

    /// Allocates cells which hold the numbers of a range.
    fn alloc_cells(heap: &mut SessionHeap, range: std::ops::Range<i64>) -> Vec<CellId> {
        range
            .map(|n| heap.alloc_cell(Some(RuntimeValue::Data(Value::int(n))), None))
            .collect()
    }

    /// Checks that each slot of the cells is in just one of the lists of live
    /// and free slots, the one which it belongs in.
    fn check_cell_lists(heap: &SessionHeap) {
        let mut listed = vec![None; heap.cells.len()];
        for (list, is_live) in [(&heap.live_cells, true), (&heap.free_cells, false)] {
            for &idx in list {
                assert_eq!(listed[idx as usize].replace(is_live), None, "slot {idx}");
            }
        }
        for (slot, is_live) in heap.cells.iter().zip(listed) {
            assert_eq!(Some(slot.is_some()), is_live);
        }
    }

    #[test]
    fn collections_after_a_peak_have_only_the_live_slots_to_sweep() {
        let mut heap = SessionHeap::new();
        let exit = heap.alloc_exit_breaker(1, VatId::ROOT);
        let fs = FileSystemHandle::new(4, Arc::new(NoFileOpener));
        let mut vats = VatTable::new_with_root(10, exit.id, fs, None);

        // Of the peak, every 1000th cell stays.
        let peak = alloc_cells(&mut heap, 0..10_000);
        let kept: Vec<CellId> = peak.into_iter().step_by(1000).collect();

        for round in 0..5 {
            heap.collect_garbage_with_vats(&mut vats, |marker| {
                for &id in &kept {
                    marker.mark_cell(id);
                }
            });
            check_cell_lists(&heap);
            assert_eq!(heap.live_cells.len(), kept.len(), "round {round}");

            // Garbage, which goes into the slots that the peak left.
            alloc_cells(&mut heap, 0..100);
            check_cell_lists(&heap);
            assert_eq!(heap.cells.len(), 10_000);
        }

        for (n, &id) in kept.iter().enumerate() {
            let Some(RuntimeValue::Data(value)) = &heap.cell(id).value else {
                panic!("cell {n} has no value");
            };
            assert!(value.data_equals(&Value::int(n * 1000)).unwrap());
        }
    }
}
