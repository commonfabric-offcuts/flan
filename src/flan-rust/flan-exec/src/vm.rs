//! Unified iterative continuation-stack virtual machine for executing compiled
//! [`CodeUnit`]s.
//!
//! Runs a single heap-allocated continuation stack (`Vec<Cont>`) and call
//! frame stack (`Vec<CallFrame>`) inside one `loop`, using O(1) Rust stack
//! space for function calls, nested calls, guard checks, and arbitrarily long
//! flat blocks or expression chains.

use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;
use std::sync::Arc;

use flan_ast::{BinaryOp, CompoundOp, UnaryOp};
use flan_data_model::{Problem, RuntimeError, Value};
use flan_util::{Span, Wtf8Buf, Wtf8String};
use num_bigint::{BigInt, Sign};

use crate::compile::{
    AssignGuardMode, AssignTarget, CaptureSpec, ClassCodeId, CodeUnit, CompiledArrayItem,
    CompiledBlockResult, CompiledCallArg, CompiledDef, CompiledExpr, CompiledGuardRef,
    CompiledMessageName, CompiledPickleTag, CompiledRecordEntry, CompiledRecordKey,
    CompiledRecordValue, CompiledStmt, ExprId, FuncCodeId, MemberGuardMode, MemberVarKind,
    RecordStep, RecordStepKind, StaticRefContext, StmtId, TopLevelEntry, TopLevelSlot, VarLoc,
};
use crate::heap::{
    BreakerId, CaptureSlot, CellId, CheckpointLog, ClassResolvedGuards, DeferredFnGuards,
    FuncEntry, FuncId, GcMarker, GuardHandle, GuardKind, ObjectLevel, ResolvedFnGuards,
    SessionHeap, StaticLevel, UserClassEntry, UserClassHandle, UserClassId, UserObjectHandle,
    UserObjectId,
};
use crate::higher_order::{CollectionIterState, IterStep};
use crate::methods::{
    array_get, array_len, array_size, check_allowed_keywords, check_dense_array_args,
    check_no_keywords, check_positional_count, eval_as, eval_binary, eval_getter, eval_index,
    eval_method_call, eval_unary, extract_dense_array_args, missing_method_error,
    record_contains_key, record_map,
};
use crate::problem_err;
use crate::runtime_value::{
    BuiltinClass, BuiltinFn, ClassObject, ErrorObject, ErrorStack, RawStackFrame,
    RuntimeArrayBuilder, RuntimeValue, validate_stack_array,
};
use crate::session::{EvalError, InterruptSource};
use crate::source::{SourceEntry, stamp_span};
use crate::system_iotas;
use crate::templates::{
    MAX_STRING_UTF16_LEN, ParsedHole, apply_widths, cook_literal_pieces, cook_pieces,
    extract_template_array_elements, parse_hole, push_checked_utf16, render_value_by_directive,
    sep_before, utf16_len, validate_hole_parts,
};

/// Maximum nested function call depth (`Problem::EngineFailure { kind: "stackOverflow" }`).
pub(crate) const MAX_CALL_DEPTH: usize = 512;

/// One local variable slot in a [`CallFrame`].
#[derive(Clone, Debug)]
pub(crate) enum LocalSlot {
    /// Immutable value or uncaptured unguarded `let` value (`None` = `void`).
    Val(Option<RuntimeValue>),
    /// Heap-allocated mutable `let` cell handle.
    Cell(CellId),
}

/// Active class-level environment bound on a class constructor, method, or
/// static constructor/method frame.
#[derive(Clone, Copy, Debug)]
pub(crate) enum ClassEnv {
    Instance {
        definer_cls_id: UserClassId,
        obj_id: UserObjectId,
        level_idx: u16,
    },
    Static {
        definer_cls_id: UserClassId,
        receiver_cls_id: UserClassId,
        level_idx: u16,
    },
}

impl ClassEnv {
    fn definer_cls_id(self) -> UserClassId {
        match self {
            Self::Instance { definer_cls_id, .. } | Self::Static { definer_cls_id, .. } => {
                definer_cls_id
            }
        }
    }

    fn trace_gc(self, marker: &mut GcMarker<'_>) {
        match self {
            Self::Instance {
                definer_cls_id,
                obj_id,
                ..
            } => {
                marker.mark_user_class(definer_cls_id);
                marker.mark_user_object(obj_id);
            }
            Self::Static {
                definer_cls_id,
                receiver_cls_id,
                ..
            } => {
                marker.mark_user_class(definer_cls_id);
                marker.mark_user_class(receiver_cls_id);
            }
        }
    }
}

/// One pending static constructor `(definer_cls_id, level_idx, static_ctor_id)`.
type PendingStaticCtor = (UserClassId, u16, FuncCodeId);

/// One class and its queued static constructors `(receiver_cls_id, ctors)`.
type PendingStaticClass = (UserClassId, Vec<PendingStaticCtor>);

/// Pending static-constructor execution queue for one standalone class
/// expression or all classes in a `DefRun`.
struct StaticInitBatch {
    classes: Vec<PendingStaticClass>,
    cls_idx: usize,
    ctor_idx: usize,
    return_class: Option<UserClassHandle>,
    err_span: Span,
}

impl StaticInitBatch {
    fn trace_gc(&self, marker: &mut GcMarker<'_>) {
        for (recv_id, ctors) in &self.classes {
            marker.mark_user_class(*recv_id);
            for &(def_id, _, _) in ctors {
                marker.mark_user_class(def_id);
            }
        }
        if let Some(ref ret) = self.return_class {
            marker.mark_user_class(ret.id);
        }
    }
}

/// Built-in stack frames propagated into a call made by a built-in (Rules 3 & 4).
#[derive(Clone, Default)]
struct CallBuiltIns {
    /// Whether this call is being made by a built-in (rather than directly by
    /// user Flan code).
    is_callback: bool,
    /// Built-in frames to attach to errors about making this call (arity,
    /// keywords, missing method, or a called `BuiltinFn`'s own error).
    for_call: Vec<RawStackFrame>,
    /// Built-in frames to attach to the callee's activation frame (and its
    /// argument-guard checks) once the call enters a Flan function or method.
    for_callee: Vec<RawStackFrame>,
}

impl CallBuiltIns {
    fn none() -> Self {
        Self::default()
    }

    fn same(frames: Vec<RawStackFrame>) -> Self {
        Self {
            is_callback: true,
            for_call: frames.clone(),
            for_callee: frames,
        }
    }

    fn single(name: impl Into<Wtf8String>, source: &str) -> Self {
        Self::same(vec![RawStackFrame::built_in(name, source)])
    }

    fn implicit_guard(outer: &[RawStackFrame]) -> Self {
        let mut for_callee = Vec::with_capacity(outer.len() + 1);
        for_callee.push(RawStackFrame::built_in("assertAccepts", "core:base"));
        for_callee.extend_from_slice(outer);
        Self {
            is_callback: true,
            for_call: outer.to_vec(),
            for_callee,
        }
    }
}

/// Active activation frame on the VM call stack.
pub(crate) struct CallFrame {
    pub(crate) code: Rc<CodeUnit>,
    pub(crate) func_id: Option<FuncId>,
    pub(crate) class_env: Option<ClassEnv>,
    pub(crate) method_name: Option<Wtf8String>,
    pub(crate) call_site: Option<Span>,
    pub(crate) built_ins: Vec<RawStackFrame>,
    pub(crate) ctor_call_span: Option<Span>,
    pub(crate) locals: Vec<LocalSlot>,
}

/// Active non-local control-flow transfer being unwound across continuations.
enum UnwindReason {
    /// Same-frame `return [val]` targeting the nearest `Cont::FnReturn`.
    Return(Option<RuntimeValue>),
    /// Same-frame `break`/`continue` targeting `target_block`'s `Cont::BlockExit`.
    LocalBreak {
        target_block: ExprId,
        val: Option<RuntimeValue>,
    },
    /// Heap `Breaker.break([val])` targeting the matching `BlockExit` or `FnReturn`.
    Breaker {
        id: BreakerId,
        val: Option<RuntimeValue>,
    },
    /// `intrinsics.exit.break([code])`: runs enclosing `finally`, bypasses `catch`.
    Exit(u8),
    /// Catchable `Error` (`try`/`catch` intercepts; `finally` runs on the way out).
    Error(Arc<ErrorObject>),
}

impl UnwindReason {
    fn trace_gc(&self, marker: &mut GcMarker<'_>) {
        match self {
            Self::Return(v) | Self::LocalBreak { val: v, .. } => marker.mark_opt_value(v),
            Self::Breaker { id, val } => {
                marker.mark_breaker(*id);
                marker.mark_opt_value(val);
            }
            Self::Error(err) => {
                let mut cur: Option<&ErrorObject> = Some(err.as_ref());
                while let Some(e) = cur {
                    marker.mark_value(&e.problem);
                    cur = e.cause.as_deref();
                }
            }
            Self::Exit(_) => {}
        }
    }
}

/// Outcome saved while a `finally` block executes.
enum FinallyPending {
    Normal(Option<RuntimeValue>),
    Unwind(UnwindReason),
}

impl FinallyPending {
    fn trace_gc(&self, marker: &mut GcMarker<'_>) {
        match self {
            Self::Normal(v) => marker.mark_opt_value(v),
            Self::Unwind(reason) => reason.trace_gc(marker),
        }
    }
}

/// Result of running a root [`CodeUnit`].
pub(crate) struct RootRunResult {
    pub(crate) value: Option<RuntimeValue>,
    pub(crate) root_locals: Vec<LocalSlot>,
}

enum VmAction {
    Eval(ExprId),
    Value(Option<RuntimeValue>),
}

enum CallKind {
    Direct,
    Method {
        name: Wtf8String,
        is_escape_call: bool,
    },
    SuperConstruct,
    SuperMethod {
        class_handle: UserClassHandle,
        name: Wtf8String,
    },
    MessageLiteral {
        msg_name: Wtf8String,
    },
    MessageLiteralComputed {
        name_val: RuntimeValue,
    },
}

enum PendingAssignGuard {
    UseCellGuard,
    SkipCellGuard,
    CheckedConst {
        guard: RuntimeValue,
        check_span: Span,
    },
    InitCell {
        guard: RuntimeValue,
        guard_span: Span,
        check_span: Span,
    },
}

impl PendingAssignGuard {
    fn trace_gc(&self, marker: &mut GcMarker<'_>) {
        match self {
            Self::UseCellGuard | Self::SkipCellGuard => {}
            Self::CheckedConst { guard, .. } | Self::InitCell { guard, .. } => {
                marker.mark_value(guard);
            }
        }
    }
}

struct ArgGuardState {
    code: Rc<CodeUnit>,
    func_code_id: FuncCodeId,
    func_id: Option<FuncId>,
    class_env: Option<ClassEnv>,
    method_name: Option<Wtf8String>,
    call_site: Option<Span>,
    built_ins: Vec<RawStackFrame>,
    check_span: Span,
    locals: Vec<LocalSlot>,
    arg_guards: Vec<Option<(RuntimeValue, Span)>>,
    result_guard: Option<(RuntimeValue, Span, bool)>,
    next_check: usize,
}

impl ArgGuardState {
    fn trace_gc(&self, marker: &mut GcMarker<'_>) {
        marker.mark_code_unit(&self.code);
        if let Some(fid) = self.func_id {
            marker.mark_func(fid);
        }
        if let Some(env) = self.class_env {
            env.trace_gc(marker);
        }
        for slot in &self.locals {
            match slot {
                LocalSlot::Val(v) => marker.mark_opt_value(v),
                LocalSlot::Cell(cid) => marker.mark_cell(*cid),
            }
        }
        for (gv, _) in self.arg_guards.iter().flatten() {
            marker.mark_value(gv);
        }
        if let Some((gv, _, _)) = &self.result_guard {
            marker.mark_value(gv);
        }
    }
}

enum GuardAfter {
    ConstStore {
        slot: u32,
        val: Option<RuntimeValue>,
    },
    LetStore {
        slot: u32,
        boxed: bool,
        guard: Option<(RuntimeValue, Span)>,
        val: Option<RuntimeValue>,
    },
    CellWrite {
        cid: CellId,
        val: Option<RuntimeValue>,
    },
    InitCellWrite {
        cid: CellId,
        guard: RuntimeValue,
        guard_span: Span,
        val: Option<RuntimeValue>,
    },
    InitCellOnly {
        cid: CellId,
        guard: RuntimeValue,
        guard_span: Span,
    },
    MemberGuardDone,
    FnReturnDone {
        val: Option<RuntimeValue>,
    },
    ArgGuardContinue(Box<ArgGuardState>),
}

impl GuardAfter {
    fn trace_gc(&self, marker: &mut GcMarker<'_>) {
        match self {
            Self::ConstStore { val, .. } | Self::FnReturnDone { val } => {
                marker.mark_opt_value(val);
            }
            Self::LetStore { guard, val, .. } => {
                if let Some((gv, _)) = guard {
                    marker.mark_value(gv);
                }
                marker.mark_opt_value(val);
            }
            Self::CellWrite { cid, val } => {
                marker.mark_cell(*cid);
                marker.mark_opt_value(val);
            }
            Self::InitCellWrite {
                cid, guard, val, ..
            } => {
                marker.mark_cell(*cid);
                marker.mark_value(guard);
                marker.mark_opt_value(val);
            }
            Self::InitCellOnly { cid, guard, .. } => {
                marker.mark_cell(*cid);
                marker.mark_value(guard);
            }
            Self::MemberGuardDone => {}
            Self::ArgGuardContinue(st) => st.trace_gc(marker),
        }
    }
}

enum CoercionAfter {
    Return,
    CallPosSpread {
        expr_id: ExprId,
        receiver: Option<RuntimeValue>,
        kind: CallKind,
        next_arg: usize,
        expr_span: Span,
        acc: Box<CallArgsAcc>,
        span: Span,
    },
    CallKwSpread {
        expr_id: ExprId,
        receiver: Option<RuntimeValue>,
        kind: CallKind,
        next_arg: usize,
        acc: Box<CallArgsAcc>,
        span: Span,
    },
    ArraySpread {
        expr_id: ExprId,
        step_idx: usize,
        item_idx: usize,
        pending: Vec<ArrayPendingPart>,
        builder: RuntimeArrayBuilder,
        span: Span,
    },
    RecordSpread {
        expr_id: ExprId,
        acc: Box<RecordAcc>,
        span: Span,
    },
    TemplateKwSpread {
        state: Box<TemplateEvalState>,
    },
}

enum DefRunCreated {
    Fn(FuncId),
    Class(UserClassId),
}

struct DefRunState {
    stmt_id: StmtId,
    cells: Vec<CellId>,
    next_idx: usize,
    created: Vec<DefRunCreated>,
    span: Span,
}

impl DefRunState {
    fn trace_gc(&self, marker: &mut GcMarker<'_>) {
        for &cid in &self.cells {
            marker.mark_cell(cid);
        }
        for item in &self.created {
            match item {
                DefRunCreated::Fn(fid) => marker.mark_func(*fid),
                DefRunCreated::Class(cid) => marker.mark_user_class(*cid),
            }
        }
    }
}

enum MakeClassAfter {
    Standalone,
    DefRun(Box<DefRunState>),
}

enum CallArgWait {
    Positional(Span),
    OptionalPositional,
    Spread {
        expr_span: Span,
    },
    KeywordComputedKey {
        key_span: Span,
        val_expr: ExprId,
        val_span: Span,
        optional: bool,
    },
    KeywordVal {
        key: PendingRecordKey,
        val_span: Span,
        optional: bool,
    },
    KeywordSpread {
        expr_span: Span,
    },
}

/// The record which a record literal, or a call's keyword arguments, makes, as
/// its entries are added to it.
struct RecordBuilder {
    /// The record itself, while just one of those laid over the empty one has
    /// entries, and it is a spread's.
    passthrough: Option<RuntimeValue>,
    /// The entries, otherwise.
    map: BTreeMap<Wtf8String, RuntimeValue>,
}

impl RecordBuilder {
    fn new() -> Self {
        Self {
            passthrough: None,
            map: BTreeMap::new(),
        }
    }

    fn trace_gc(&self, marker: &mut GcMarker<'_>) {
        marker.mark_opt_value(&self.passthrough);
        for v in self.map.values() {
            marker.mark_value(v);
        }
    }

    fn materialize_passthrough(&mut self) {
        if let Some(rec) = self.passthrough.take() {
            self.map = record_map(&rec);
        }
    }

    fn insert(
        &mut self,
        k: Wtf8String,
        v: RuntimeValue,
        call_span: &Span,
    ) -> Result<(), EvalError> {
        if k.code_point_len() > flan_data_model::MAX_SYMBOL_LENGTH {
            return Err(EvalError::Runtime(
                RuntimeError::symbol_too_long().with_span(call_span.clone()),
            ));
        }
        self.materialize_passthrough();
        self.map.insert(k, v);
        Ok(())
    }

    /// Adds the record which `intrinsics.record` makes of keys and values,
    /// which are drained: checks each key's class, and then its length.
    fn add_pairs(
        &mut self,
        pairs: &mut Vec<(PendingRecordKey, RuntimeValue)>,
        call_span: &Span,
    ) -> Result<(), EvalError> {
        let resolved = pairs
            .drain(..)
            .enumerate()
            .map(|(i, (key, val))| Ok((key.resolve("record", 2 * i + 1, call_span)?, val)))
            .collect::<Result<Vec<_>, EvalError>>()?;
        for (k, v) in resolved {
            self.insert(k, v, call_span)?;
        }
        Ok(())
    }

    /// Adds the record which `with`, on the empty one, makes of a key and an
    /// optional value.
    fn add_optional(
        &mut self,
        key: PendingRecordKey,
        val: Option<RuntimeValue>,
        call_span: &Span,
    ) -> Result<(), EvalError> {
        let k = key.resolve("with", 1, call_span)?;
        match val {
            Some(v) => self.insert(k, v, call_span),
            None => Ok(()),
        }
    }

    /// Removes the entries of the given keys, which are drained, as `without`
    /// does.
    fn remove_keys(
        &mut self,
        keys: &mut Vec<PendingRecordKey>,
        call_span: &Span,
    ) -> Result<(), EvalError> {
        let resolved = keys
            .drain(..)
            .enumerate()
            .map(|(i, key)| key.resolve("without", i + 1, call_span))
            .collect::<Result<Vec<_>, EvalError>>()?;
        if let Some(rec) = &self.passthrough
            && !resolved.iter().any(|k| record_contains_key(rec, k))
        {
            return Ok(());
        }
        self.materialize_passthrough();
        for k in resolved {
            self.map.remove(&k);
        }
        Ok(())
    }

    fn overlay_record(&mut self, rec: RuntimeValue, preserve_empty: bool) {
        let rec_len = match &rec {
            RuntimeValue::Data(Value::Record(r)) => r.len(),
            RuntimeValue::RuntimeRecord(r) => r.len(),
            _ => unreachable!("overlay_record expects Record"),
        };
        if self.passthrough.is_none() && self.map.is_empty() {
            if rec_len > 0 || preserve_empty {
                self.passthrough = Some(rec);
            }
            return;
        }
        if rec_len == 0 {
            return;
        }
        self.materialize_passthrough();
        match &rec {
            RuntimeValue::Data(Value::Record(r)) => {
                for (k, v) in r.iter() {
                    self.map.insert(k.clone(), RuntimeValue::Data(v.clone()));
                }
            }
            RuntimeValue::RuntimeRecord(r) => {
                for (k, v) in r.iter() {
                    self.map.insert(k.clone(), v.clone());
                }
            }
            _ => unreachable!("overlay_record expects Record"),
        }
    }

    fn finish_record(self) -> Result<RuntimeValue, RuntimeError> {
        if let Some(rec) = self.passthrough {
            Ok(rec)
        } else {
            RuntimeValue::from_record_map(self.map)
        }
    }

    fn finish_map(self) -> BTreeMap<Wtf8String, RuntimeValue> {
        if let Some(rec) = self.passthrough {
            record_map(&rec)
        } else {
            self.map
        }
    }
}

struct CallArgsAcc {
    /// Index in `args` where keyword arguments begin (`args.len()` if none).
    kw_start: usize,
    /// True when any argument makes the call's message dynamic (optional,
    /// spread, keyword spread, or computed keyword).
    is_dynamic: bool,
    /// True when the AST has exactly one positional item and it is a `Spread`
    /// (e.g. `f(...a)`, `#.m(...a)`, `#.m(...a, k: 1)`).
    single_pos_spread: bool,
    /// Single spread's `(Array, expr_span)` when `single_pos_spread` is true.
    pos_spread: Option<(RuntimeValue, Span)>,
    /// Positional argument builder for general argument lists (sparse-safe).
    pos_builder: RuntimeArrayBuilder,
    /// True when the AST has any keyword arguments at all.
    has_keywords: bool,
    /// True when the AST has exactly one keyword item and it is a
    /// `KeywordSpread` (`#.m(...: k)`), preserving `k` itself.
    single_kw_spread: bool,
    /// Index of the current step in `kw_steps`.
    kw_step_idx: usize,
    /// The keyword arguments of the current `Pairs` step evaluated so far.
    kw_pending_pairs: Vec<(PendingRecordKey, RuntimeValue)>,
    /// The record of the keyword arguments so far.
    kw_builder: RecordBuilder,
}

impl CallArgsAcc {
    fn for_args(args: &[CompiledCallArg]) -> Self {
        let mut pos_items = 0usize;
        let mut pos_spreads = 0usize;
        let mut kw_items = 0usize;
        let mut kw_spreads = 0usize;
        let mut kw_start = args.len();
        let mut is_dynamic = false;
        for (i, arg) in args.iter().enumerate() {
            match arg {
                CompiledCallArg::Positional { .. } => {
                    pos_items += 1;
                }
                CompiledCallArg::OptionalPositional { .. } => {
                    pos_items += 1;
                    is_dynamic = true;
                }
                CompiledCallArg::Spread { .. } => {
                    pos_items += 1;
                    pos_spreads += 1;
                    is_dynamic = true;
                }
                CompiledCallArg::Keyword { key, optional, .. } => {
                    if kw_start == args.len() {
                        kw_start = i;
                    }
                    if *optional || !matches!(key, CompiledRecordKey::Static(_)) {
                        is_dynamic = true;
                    }
                    kw_items += 1;
                }
                CompiledCallArg::KeywordSpread { .. } => {
                    if kw_start == args.len() {
                        kw_start = i;
                    }
                    is_dynamic = true;
                    kw_items += 1;
                    kw_spreads += 1;
                }
            }
        }
        let has_keywords = kw_items > 0;
        let single_kw_spread = kw_items == 1 && kw_spreads == 1;
        Self {
            kw_start,
            is_dynamic,
            single_pos_spread: pos_items == 1 && pos_spreads == 1,
            pos_spread: None,
            pos_builder: RuntimeArrayBuilder::new(),
            has_keywords,
            single_kw_spread,
            kw_step_idx: 0,
            kw_pending_pairs: Vec::new(),
            kw_builder: RecordBuilder::new(),
        }
    }

    fn trace_gc(&self, marker: &mut GcMarker<'_>) {
        if let Some((ref arr, _)) = self.pos_spread {
            marker.mark_value(arr);
        }
        for v in self.pos_builder.values_iter() {
            marker.mark_value(v);
        }
        for (k, v) in &self.kw_pending_pairs {
            k.trace_gc(marker);
            marker.mark_value(v);
        }
        self.kw_builder.trace_gc(marker);
    }
}

enum ArrayPendingPart {
    Elem(RuntimeValue),
    Holes(usize),
    Spread(RuntimeValue),
    IndexedPair {
        index: RuntimeValue,
        val: RuntimeValue,
    },
    IndexedHole {
        index: RuntimeValue,
    },
    IndexedOpt {
        index: RuntimeValue,
        val: Option<RuntimeValue>,
    },
}

enum ArrayCurKind {
    Element(Span),
    Optional,
    HoleCount {
        count_span: Span,
        hole_span: Span,
    },
    Spread {
        expr_span: Span,
    },
    IndexedPairIdx {
        index_span: Span,
        val_expr: ExprId,
        val_span: Span,
    },
    IndexedPairVal {
        index: RuntimeValue,
        val_span: Span,
    },
    IndexedOptIdx {
        index_span: Span,
        val_expr: ExprId,
    },
    IndexedOptVal {
        index: RuntimeValue,
    },
    IndexedHoleIdx {
        index_span: Span,
    },
}

enum PendingRecordKey {
    Static(Wtf8String),
    Computed(RuntimeValue),
}

impl PendingRecordKey {
    /// Gets the key, checking the class of a computed one, which is the
    /// argument at `index` (from 1) of a call of the method `method_name`.
    fn resolve(
        self,
        method_name: &str,
        index: usize,
        call_span: &Span,
    ) -> Result<Wtf8String, EvalError> {
        match self {
            Self::Static(s) => Ok(s),
            Self::Computed(val) => expect_record_key_val(&val, method_name, index, call_span),
        }
    }

    fn trace_gc(&self, marker: &mut GcMarker<'_>) {
        if let Self::Computed(val) = self {
            marker.mark_value(val);
        }
    }
}

/// A record literal as its entries are evaluated.
struct RecordAcc {
    /// Index of the current step in the literal's `steps`.
    step_idx: usize,
    /// Index of the next entry to evaluate.
    entry_idx: usize,
    /// The entries of the current `Pairs` step evaluated so far.
    pending_pairs: Vec<(PendingRecordKey, RuntimeValue)>,
    /// The keys of the current `Removals` step evaluated so far.
    pending_keys: Vec<PendingRecordKey>,
    /// The record so far.
    builder: RecordBuilder,
}

impl RecordAcc {
    fn new() -> Self {
        Self {
            step_idx: 0,
            entry_idx: 0,
            pending_pairs: Vec::new(),
            pending_keys: Vec::new(),
            builder: RecordBuilder::new(),
        }
    }

    fn trace_gc(&self, marker: &mut GcMarker<'_>) {
        for (k, v) in &self.pending_pairs {
            k.trace_gc(marker);
            marker.mark_value(v);
        }
        for k in &self.pending_keys {
            k.trace_gc(marker);
        }
        self.builder.trace_gc(marker);
    }
}

enum RecordCurState {
    PairKey {
        key_span: Span,
        val_expr: ExprId,
        val_span: Span,
    },
    PairVal {
        key: PendingRecordKey,
        val_span: Span,
    },
    RemovalKey {
        key_span: Span,
    },
    OptKey {
        key_span: Span,
        val_expr: ExprId,
    },
    OptVal {
        key: PendingRecordKey,
    },
    Spread {
        expr_span: Span,
    },
}

enum PendingPickleTag {
    Static(Wtf8String),
    Computed(RuntimeValue),
}

/// How a built-in `Guard` check was entered: either directly via
/// `guard.accepts(...)` / `guard.assertAccepts(...)`, or implicitly by the
/// runtime (`const`/`let`/assignment/parameter/result guard).
#[derive(Clone)]
enum GuardCallMode {
    /// Explicit call `guard.accepts(v)` or `guard.assertAccepts(v)`.
    Direct { method_name: Wtf8String },
    /// Implicit runtime check carrying any enclosing callback built-ins (empty
    /// except for parameter guards of a function called by a built-in).
    Implicit { outer_built_ins: Vec<RawStackFrame> },
}

impl GuardCallMode {
    /// Built-in frames for an error raised directly by the guard check itself
    /// (`NotAccepted`, `GivenFunctionResult`, `MethodResult`, `ComparedTooDeep`).
    fn own_error_frames(&self) -> Vec<RawStackFrame> {
        match self {
            Self::Direct { method_name } => {
                vec![RawStackFrame::built_in(method_name.clone(), "core:base")]
            }
            Self::Implicit { outer_built_ins } => outer_built_ins.clone(),
        }
    }

    /// Built-in frames to pass when the built-in `Guard` invokes a program
    /// predicate (`from`) or user guard's `.accepts()`.
    fn callback_built_ins(&self) -> CallBuiltIns {
        match self {
            Self::Direct { method_name } => CallBuiltIns::single(method_name.clone(), "core:base"),
            Self::Implicit { outer_built_ins } => CallBuiltIns::implicit_guard(outer_built_ins),
        }
    }
}

/// Active continuation state for iterative built-in `Guard` checking.
enum GuardEvalCont {
    /// Finishes `.assertAccepts(item)` on a built-in `Guard`: returns `void`
    /// on `true`, throws `NotAccepted` at `call_span` on `false`.
    AssertAccepts {
        guard: GuardHandle,
        item_class: Wtf8String,
        call_span: Span,
        mode: GuardCallMode,
    },
    /// Validates the `Boolean` result of a `from(predicate)` call.
    FromResult {
        call_span: Span,
        mode: GuardCallMode,
    },
    /// Validates the `Boolean` result of a user-object member's `.accepts()`.
    UserAcceptsResult {
        call_span: Span,
        mode: GuardCallMode,
    },
    /// Advances a `union(...)` check across remaining members.
    Union {
        members: Vec<RuntimeValue>,
        next_idx: usize,
        item: RuntimeValue,
        call_span: Span,
        mode: GuardCallMode,
    },
    /// Advances an `arrayOf(...)` check across remaining array elements.
    ArrayOf {
        element_guard: RuntimeValue,
        array: RuntimeValue,
        next_idx: usize,
        len: usize,
        call_span: Span,
        mode: GuardCallMode,
    },
}

impl GuardEvalCont {
    fn trace_gc(&self, marker: &mut GcMarker<'_>) {
        match self {
            Self::AssertAccepts { guard, .. } => marker.mark_guard(guard.id),
            Self::FromResult { .. } | Self::UserAcceptsResult { .. } => {}
            Self::Union { members, item, .. } => {
                for m in members {
                    marker.mark_value(m);
                }
                marker.mark_value(item);
            }
            Self::ArrayOf {
                element_guard,
                array,
                ..
            } => {
                marker.mark_value(element_guard);
                marker.mark_value(array);
            }
        }
    }
}

/// Explicit heap-allocated continuation frames.
enum Cont {
    /// Executing a statement slice inside a block or top-level program.
    Block {
        stmts_expr: Option<ExprId>, // None => root_stmts / root_result
        next_stmt: usize,
    },
    /// Block exit boundary: finishes the block's heap breaker (if any) and
    /// catches breaks targeting this block.
    BlockExit {
        block_expr_id: ExprId,
        breaker_id: Option<BreakerId>,
    },
    /// Infinite loop driver (`while` desugars to a named block wrapping `Loop`).
    Loop { body: ExprId },
    /// `try` catch handler boundary.
    TryCatch {
        catch_slot: Option<u32>,
        handler: ExprId,
    },
    /// `try` finally handler boundary.
    TryFinally { finally_block: ExprId },
    /// Resumes a `try`'s pending normal value or unwind after `finally` ends.
    FinallyResume { pending: FinallyPending },
    /// Problem expression of `throw` evaluated.
    ThrowProblem {
        expr_id: ExprId,
        problem_span: Span,
        span: Span,
    },
    /// Evaluating keyword arguments of a braced `throw { problem, k: v, ... }`.
    ThrowKeywords {
        expr_id: ExprId,
        problem: RuntimeValue,
        next_kw: usize,
        cur_key: Wtf8String,
        cur_optional: bool,
        cur_val_span: Span,
        collected: BTreeMap<Wtf8String, RuntimeValue>,
        span: Span,
    },
    /// Evaluating expression of a same-frame `break` / `continue`.
    LocalBreak {
        target_block: ExprId,
        optional: bool,
        expr_span: Span,
        span: Span,
    },
    /// Checking a block's `=>` result expression.
    BlockResult { optional: bool, expr_span: Span },
    /// Finishing `const name [:: G] = expr`.
    Const {
        slot: u32,
        optional: bool,
        guard: Option<(RuntimeValue, Span)>,
        value_span: Span,
        stmt_span: Span,
    },
    /// Finishing `let name [:: G] = expr`.
    Let {
        slot: u32,
        optional: bool,
        boxed: bool,
        guard: Option<(RuntimeValue, Span)>,
        value_span: Span,
        stmt_span: Span,
    },
    /// Finishing `name = expr` or `name op= expr`.
    Assign {
        target: AssignTarget,
        name: Wtf8String,
        name_span: Span,
        optional: bool,
        op: Option<CompoundOp>,
        lhs_val: Option<RuntimeValue>,
        value_span: Span,
        stmt_span: Span,
        member_kind: MemberVarKind,
        guard_mode: PendingAssignGuard,
    },
    /// Finishing a compound assignment (`x op= rhs`) whose binary operator
    /// dispatched to a user-defined object or class method.
    AssignCompoundResult {
        target: AssignTarget,
        name: Wtf8String,
        name_span: Span,
        stmt_span: Span,
        member_kind: MemberVarKind,
        guard_mode: PendingAssignGuard,
    },
    /// Continuation after an iterative custom-guard `.assertAccepts(val)` call.
    GuardCheckAfter { after: GuardAfter },
    /// Continuation driving iterative built-in `Guard` checking (`.accepts`,
    /// `.assertAccepts`, `union`, `arrayOf`, `from`, user-object members).
    GuardEval(Box<GuardEvalCont>),
    /// Continuation after a user-defined `val."op as"(target_cls)` coercion call.
    CoercionAfterOpAs {
        val: RuntimeValue,
        target_cls: ClassObject,
        err_span: Span,
        after: Box<CoercionAfter>,
    },
    /// Continuation after a user-defined `target_cls."op as from"(val)` coercion call.
    CoercionAfterOpAsFrom {
        from_class_name: Wtf8String,
        target_cls: ClassObject,
        err_span: Span,
        after: Box<CoercionAfter>,
    },
    /// Continuation after evaluating a class's superclass expression.
    MakeClassSuper {
        class_code_id: ClassCodeId,
        super_span: Span,
        after: MakeClassAfter,
    },
    /// Continuation driving Pass 3 static constructor execution for one
    /// standalone class or all classes in a `DefRun`.
    RunStaticCtors(Box<StaticInitBatch>),
    /// Continuation after evaluating the target of a `CompiledExpr::StaticRef`.
    StaticRefTarget {
        name: Wtf8String,
        stands_in: StaticRefContext,
        this_val: Option<RuntimeValue>,
    },
    /// Continuation marking a newly constructed user object as ready.
    FinishConstruct { obj: UserObjectHandle },
    /// Finishing a unary prefix operator.
    Unary { op: UnaryOp, span: Span },
    /// Left operand of binary op evaluated; now evaluate right operand.
    BinaryLeft {
        op: BinaryOp,
        left_span: Span,
        right: ExprId,
        right_span: Span,
        span: Span,
    },
    /// Right operand of binary op evaluated; compute result.
    BinaryRight {
        op: BinaryOp,
        left_val: RuntimeValue,
        right_span: Span,
        span: Span,
    },
    /// Left operand of `&&` or `||` evaluated.
    LogicalLeft {
        is_and: bool,
        left_span: Span,
        right: ExprId,
        right_span: Span,
    },
    /// Right operand of `&&` or `||` evaluated.
    LogicalRight { right_span: Span },
    /// Short-circuiting `a ?? b ?? ...`.
    VoidWrangler { expr_id: ExprId, next_idx: usize },
    /// Presence test `expr?`.
    IsPresent,
    /// Condition of `if` / ternary evaluated.
    IfTest {
        test_span: Span,
        then_branch: ExprId,
        else_branch: Option<ExprId>,
        span: Span,
    },
    /// Receiver of `target.name` evaluated.
    Get { name: Wtf8String, span: Span },
    /// Receiver of `target(...)` or `target.name(...)` evaluated.
    CallTarget {
        expr_id: ExprId,
        method_name: Option<Wtf8String>,
        is_escape_call: bool,
        span: Span,
    },
    /// Computed name of `#.(expr)(args...)` evaluated.
    MessageNameComputed {
        expr_id: ExprId,
        name_span: Span,
        span: Span,
    },
    /// Evaluating arguments of a call, method call, or message literal.
    CallArgs {
        expr_id: ExprId,
        receiver: Option<RuntimeValue>,
        kind: CallKind,
        next_arg: usize,
        wait: CallArgWait,
        acc: Box<CallArgsAcc>,
        span: Span,
    },
    /// Receiver of `target(*msg)` evaluated.
    ApplyMessageTarget {
        message: ExprId,
        message_span: Span,
        span: Span,
    },
    /// Message of `target(*msg)` evaluated.
    ApplyMessageMsg {
        receiver: RuntimeValue,
        message_span: Span,
        span: Span,
    },
    /// Receiver of `target[key]` evaluated.
    IndexTarget {
        key: ExprId,
        key_span: Span,
        span: Span,
    },
    /// Key of `target[key]` evaluated.
    IndexKey {
        receiver: RuntimeValue,
        key_span: Span,
        span: Span,
    },
    /// Evaluating items of a compiled array literal.
    Array {
        expr_id: ExprId,
        step_idx: usize,
        item_idx: usize,
        cur_kind: ArrayCurKind,
        pending: Vec<ArrayPendingPart>,
        builder: RuntimeArrayBuilder,
        span: Span,
    },
    /// Evaluating entries of a compiled record literal.
    Record {
        expr_id: ExprId,
        state: RecordCurState,
        acc: Box<RecordAcc>,
        span: Span,
    },
    /// Evaluating computed tag of `Expr::Pickle`.
    PickleTag {
        tag_span: Span,
        payload: ExprId,
        payload_span: Span,
        span: Span,
    },
    /// Evaluating payload of `Expr::Pickle`.
    PicklePayload {
        tag: PendingPickleTag,
        payload_span: Span,
        span: Span,
    },
    /// Evaluating expression of `return expr` / `return ?expr`.
    Return {
        optional: bool,
        expr_span: Span,
        span: Span,
    },
    /// Function call return boundary (finishes any return breaker, enforces
    /// result guard / `result_opt`, and pops the active [`CallFrame`]).
    FnReturn {
        func_code_id: FuncCodeId,
        result_guard: Option<(RuntimeValue, Span, bool)>,
        return_breaker: Option<BreakerId>,
    },
    /// Iterative higher-order collection method (`forEach`, `map`, `filter` on
    /// `Array`, `Record`, `String`, `Blob`).
    CollectionIter(Box<CollectionIterState>),
    /// Evaluating hole values and keywords of a compiled template expression.
    TemplateEval(Box<TemplateEvalState>),
    /// Running template interpolation (including iterative `array: { map: fn }`
    /// callbacks on the VM continuation stack).
    Interpolate(Box<InterpolateState>),
}

struct EvaluatedTemplateHole {
    value: Option<RuntimeValue>,
    name: Option<Wtf8String>,
    keywords: BTreeMap<Wtf8String, RuntimeValue>,
}

enum TemplateEvalWait {
    HoleValue {
        optional: bool,
        val_span: Span,
    },
    KeywordComputedKey {
        key_span: Span,
        val_expr: ExprId,
        val_span: Span,
        optional: bool,
    },
    KeywordVal {
        key: PendingRecordKey,
        val_span: Span,
        optional: bool,
    },
    KeywordSpread {
        expr_span: Span,
    },
}

struct TemplateEvalState {
    expr_id: ExprId,
    hole_idx: usize,
    kw_step_idx: usize,
    kw_idx: usize,
    cur_value: Option<RuntimeValue>,
    kw_pending_pairs: Vec<(PendingRecordKey, RuntimeValue)>,
    kw_builder: RecordBuilder,
    wait: TemplateEvalWait,
    evaluated: Vec<EvaluatedTemplateHole>,
    span: Span,
}

enum InterpolateHoles {
    FromTemplate(Vec<EvaluatedTemplateHole>),
    FromCall(Vec<RuntimeValue>),
}

struct ActiveArrayMap {
    parsed: ParsedHole,
    elements: Vec<RuntimeValue>,
    elem_idx: usize,
    buf: Wtf8Buf,
    buf_u16_len: usize,
}

struct InterpolateState {
    cooked_pieces: Vec<Wtf8String>,
    holes: InterpolateHoles,
    hole_idx: usize,
    result: Wtf8Buf,
    result_u16_len: usize,
    call_span: Span,
    active_array: Option<ActiveArrayMap>,
}

impl Cont {
    fn trace_gc(&self, marker: &mut GcMarker<'_>) {
        match self {
            Self::Const { guard, .. } | Self::Let { guard, .. } => {
                if let Some((gv, _)) = guard {
                    marker.mark_value(gv);
                }
            }
            Self::Assign {
                lhs_val,
                guard_mode,
                ..
            } => {
                marker.mark_opt_value(lhs_val);
                guard_mode.trace_gc(marker);
            }
            Self::AssignCompoundResult { guard_mode, .. } => {
                guard_mode.trace_gc(marker);
            }
            Self::GuardCheckAfter { after } => {
                after.trace_gc(marker);
            }
            Self::GuardEval(ge) => {
                ge.trace_gc(marker);
            }
            Self::CoercionAfterOpAs {
                val,
                target_cls,
                after,
                ..
            } => {
                marker.mark_value(val);
                if let ClassObject::UserClass(uh) | ClassObject::UserMetaclass(uh) = target_cls {
                    marker.mark_user_class(uh.id);
                }
                trace_coercion_after(after, marker);
            }
            Self::CoercionAfterOpAsFrom {
                target_cls, after, ..
            } => {
                if let ClassObject::UserClass(uh) | ClassObject::UserMetaclass(uh) = target_cls {
                    marker.mark_user_class(uh.id);
                }
                trace_coercion_after(after, marker);
            }
            Self::MakeClassSuper { after, .. } => {
                if let MakeClassAfter::DefRun(st) = after {
                    st.trace_gc(marker);
                }
            }
            Self::RunStaticCtors(batch) => {
                batch.trace_gc(marker);
            }
            Self::StaticRefTarget { this_val, .. } => {
                marker.mark_opt_value(this_val);
            }
            Self::FinishConstruct { obj, .. } => {
                marker.mark_user_object(obj.id);
                marker.mark_user_class(obj.class.id);
            }
            Self::BinaryRight { left_val, .. } => marker.mark_value(left_val),
            Self::CallArgs {
                receiver,
                kind,
                wait,
                acc,
                ..
            } => {
                marker.mark_opt_value(receiver);
                match kind {
                    CallKind::MessageLiteralComputed { name_val } => {
                        marker.mark_value(name_val);
                    }
                    CallKind::SuperMethod { class_handle, .. } => {
                        marker.mark_user_class(class_handle.id);
                    }
                    _ => {}
                }
                if let CallArgWait::KeywordVal { key, .. } = wait {
                    key.trace_gc(marker);
                }
                acc.trace_gc(marker);
            }
            Self::ApplyMessageMsg { receiver, .. } | Self::IndexKey { receiver, .. } => {
                marker.mark_value(receiver);
            }
            Self::Array {
                cur_kind,
                pending,
                builder,
                ..
            } => {
                match cur_kind {
                    ArrayCurKind::IndexedPairVal { index, .. }
                    | ArrayCurKind::IndexedOptVal { index, .. } => marker.mark_value(index),
                    _ => {}
                }
                for p in pending {
                    match p {
                        ArrayPendingPart::Elem(v) | ArrayPendingPart::Spread(v) => {
                            marker.mark_value(v);
                        }
                        ArrayPendingPart::IndexedPair { index, val, .. } => {
                            marker.mark_value(index);
                            marker.mark_value(val);
                        }
                        ArrayPendingPart::IndexedHole { index, .. } => marker.mark_value(index),
                        ArrayPendingPart::IndexedOpt { index, val, .. } => {
                            marker.mark_value(index);
                            marker.mark_opt_value(val);
                        }
                        ArrayPendingPart::Holes(_) => {}
                    }
                }
                for v in builder.values_iter() {
                    marker.mark_value(v);
                }
            }
            Self::Record { state, acc, .. } => {
                match state {
                    RecordCurState::PairVal { key, .. } | RecordCurState::OptVal { key } => {
                        key.trace_gc(marker);
                    }
                    _ => {}
                }
                acc.trace_gc(marker);
            }
            Self::PicklePayload {
                tag: PendingPickleTag::Computed(v),
                ..
            } => marker.mark_value(v),
            Self::PicklePayload {
                tag: PendingPickleTag::Static(_),
                ..
            } => {}
            Self::BlockExit { breaker_id, .. } => {
                if let Some(bid) = breaker_id {
                    marker.mark_breaker(*bid);
                }
            }
            Self::FinallyResume { pending } => pending.trace_gc(marker),
            Self::ThrowKeywords {
                problem, collected, ..
            } => {
                marker.mark_value(problem);
                for v in collected.values() {
                    marker.mark_value(v);
                }
            }
            Self::FnReturn {
                result_guard,
                return_breaker,
                ..
            } => {
                if let Some((gv, _, _)) = result_guard {
                    marker.mark_value(gv);
                }
                if let Some(bid) = return_breaker {
                    marker.mark_breaker(*bid);
                }
            }
            Self::CollectionIter(state) => state.mark_gc(marker),
            Self::TemplateEval(state) => {
                marker.mark_opt_value(&state.cur_value);
                for (k, v) in &state.kw_pending_pairs {
                    k.trace_gc(marker);
                    marker.mark_value(v);
                }
                state.kw_builder.trace_gc(marker);
                if let TemplateEvalWait::KeywordVal { key, .. } = &state.wait {
                    key.trace_gc(marker);
                }
                for hole in &state.evaluated {
                    marker.mark_opt_value(&hole.value);
                    for v in hole.keywords.values() {
                        marker.mark_value(v);
                    }
                }
            }
            Self::Interpolate(state) => {
                match &state.holes {
                    InterpolateHoles::FromTemplate(holes) => {
                        for hole in holes {
                            marker.mark_opt_value(&hole.value);
                            for v in hole.keywords.values() {
                                marker.mark_value(v);
                            }
                        }
                    }
                    InterpolateHoles::FromCall(holes) => {
                        for v in holes {
                            marker.mark_value(v);
                        }
                    }
                }
                if let Some(arr) = &state.active_array {
                    marker.mark_opt_value(&arr.parsed.value);
                    for v in arr.parsed.format_options.values() {
                        marker.mark_value(v);
                    }
                    if let Some(spec) = &arr.parsed.array_spec {
                        marker.mark_opt_value(&spec.map);
                    }
                    for v in &arr.elements {
                        marker.mark_value(v);
                    }
                }
            }
            Self::Block { .. }
            | Self::Loop { .. }
            | Self::TryCatch { .. }
            | Self::TryFinally { .. }
            | Self::ThrowProblem { .. }
            | Self::LocalBreak { .. }
            | Self::BlockResult { .. }
            | Self::Unary { .. }
            | Self::BinaryLeft { .. }
            | Self::LogicalLeft { .. }
            | Self::LogicalRight { .. }
            | Self::VoidWrangler { .. }
            | Self::IsPresent
            | Self::IfTest { .. }
            | Self::Get { .. }
            | Self::CallTarget { .. }
            | Self::MessageNameComputed { .. }
            | Self::ApplyMessageTarget { .. }
            | Self::IndexTarget { .. }
            | Self::PickleTag { .. }
            | Self::Return { .. } => {}
        }
    }
}

/// Iterative continuation-stack VM executing one compiled [`CodeUnit`].
pub(crate) struct Vm<'a> {
    heap: &'a mut SessionHeap,
    next_iota_id: &'a mut i64,
    exit_breaker_id: BreakerId,
    top_level: &'a HashMap<Wtf8String, TopLevelEntry>,
    last_value: &'a Option<RuntimeValue>,
    extra_gc_roots: &'a [RuntimeValue],
    checkpoint: Option<&'a mut CheckpointLog>,
    interrupt: Option<&'a InterruptSource>,
    call_stack: Vec<CallFrame>,
    cont_stack: Vec<Cont>,
    /// Built-in stack frames settled for an error currently returning out of
    /// `step_expr` / `step_cont` (innermost call settles first, matching JS
    /// `FlanRuntimeError.withSpan`).
    pending_built_ins: Option<Vec<RawStackFrame>>,
}

impl<'a> Vm<'a> {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn run_root(
        code: Rc<CodeUnit>,
        heap: &'a mut SessionHeap,
        next_iota_id: &'a mut i64,
        exit_breaker_id: BreakerId,
        top_level: &'a HashMap<Wtf8String, TopLevelEntry>,
        last_value: &'a Option<RuntimeValue>,
        extra_gc_roots: &'a [RuntimeValue],
        checkpoint: Option<&'a mut CheckpointLog>,
        interrupt: Option<&'a InterruptSource>,
    ) -> Result<RootRunResult, EvalError> {
        let root_locals = vec![LocalSlot::Val(None); code.root_frame_size as usize];
        let is_single = code.root_is_single_expr;
        let root_expr = code.root_expr;

        let mut vm = Self {
            heap,
            next_iota_id,
            exit_breaker_id,
            top_level,
            last_value,
            extra_gc_roots,
            checkpoint,
            interrupt,
            call_stack: vec![CallFrame {
                code,
                func_id: None,
                class_env: None,
                method_name: None,
                call_site: None,
                built_ins: Vec::new(),
                ctor_call_span: None,
                locals: root_locals,
            }],
            cont_stack: Vec::new(),
            pending_built_ins: None,
        };

        let run_res = if is_single {
            if let Some(eid) = root_expr {
                vm.run_loop(VmAction::Eval(eid))
            } else {
                Ok(None)
            }
        } else {
            vm.cont_stack.push(Cont::Block {
                stmts_expr: None,
                next_stmt: 0,
            });
            vm.run_loop(VmAction::Value(None))
        };

        let value = match run_res {
            Ok(v) => v,
            Err(err) => {
                for cont in vm.cont_stack.drain(..) {
                    if let Cont::FnReturn {
                        return_breaker: Some(bid),
                        ..
                    } = cont
                    {
                        vm.heap.finish_breaker(bid);
                    }
                }
                return Err(err);
            }
        };

        let root_frame = vm.call_stack.pop().expect("root call frame present");
        Ok(RootRunResult {
            value,
            root_locals: root_frame.locals,
        })
    }

    /// Settles built-in frames for the error currently unwinding out of a VM
    /// step, keeping the innermost frames if already settled.
    fn settle_err_built_ins(&mut self, built_ins: Vec<RawStackFrame>) {
        if self.pending_built_ins.is_none() {
            self.pending_built_ins = Some(built_ins);
        }
    }

    /// Attaches a single built-in method frame to an error in flight.
    fn with_builtin_frame(
        &mut self,
        err: EvalError,
        name: impl Into<Wtf8String>,
        source: &str,
    ) -> EvalError {
        if matches!(err, EvalError::Runtime(_)) {
            self.settle_err_built_ins(vec![RawStackFrame::built_in(name, source)]);
        }
        err
    }

    /// Attaches `span` and settles the built-in frame(s) for an error returned
    /// by a built-in method or function call (applying Rules 1, 2, and 4).
    fn finish_builtin_call_err(
        &mut self,
        err: EvalError,
        span: &Span,
        name: &Wtf8String,
        source: &str,
        is_intrinsics: bool,
        built_ins: &CallBuiltIns,
    ) -> EvalError {
        let err = attach_span_stamped(err, span);
        if let EvalError::Runtime(ref re) = err {
            if re.is_of_call()
                || is_missing_method_problem(re, is_intrinsics)
                || built_ins.is_callback
            {
                self.settle_err_built_ins(built_ins.for_call.clone());
            } else {
                self.settle_err_built_ins(vec![RawStackFrame::built_in(name.clone(), source)]);
            }
        }
        err
    }

    /// Relocates an uncaught runtime error arising inside system Flan (called
    /// from user code) to the first non-built-in frame's span, matching JS
    /// `ErrorValues.carrierOf` / `FlanRuntimeError.relocated`.
    fn relocate_if_system_error(
        &self,
        re: RuntimeError,
        built_ins: Vec<RawStackFrame>,
    ) -> RuntimeError {
        if !re.is_self_located()
            && re.span().is_some()
            && self.is_internal_frame()
            && self.call_stack.first().is_some_and(|f| !f.code.is_internal)
        {
            let frames = self.capture_stack(re.span().cloned(), built_ins);
            let report_span = frames
                .iter()
                .find(|f| !f.built_in)
                .and_then(|f| f.span.clone());
            re.with_replaced_span(report_span)
        } else {
            re
        }
    }

    #[inline]
    fn frame(&self) -> &CallFrame {
        self.call_stack
            .last()
            .expect("VM always has an active call frame")
    }

    #[inline]
    fn frame_mut(&mut self) -> &mut CallFrame {
        self.call_stack
            .last_mut()
            .expect("VM always has an active call frame")
    }

    #[inline]
    fn cur_source(&self) -> &SourceEntry {
        &self.frame().code.source
    }

    #[inline]
    fn stamp(&self, span: &Span) -> Span {
        stamp_span(span, self.cur_source())
    }

    #[inline]
    fn is_internal_frame(&self) -> bool {
        self.call_stack.last().is_some_and(|f| f.code.is_internal)
    }

    #[inline]
    fn alloc_iota_id(&mut self) -> i64 {
        if self.is_internal_frame() {
            system_iotas::INTERNAL_ID
        } else {
            let id = *self.next_iota_id;
            *self.next_iota_id += 1;
            id
        }
    }

    /// Renumbers an `Error` (and any prefix of its `cause` chain) whose `iota`
    /// is [`system_iotas::INTERNAL_ID`] when entering a non-internal vat frame,
    /// numbering outer errors before their causes (matching JS
    /// `ErrorValues.#numbered`).
    fn renumber_internal_error(&mut self, err: Arc<ErrorObject>) -> Arc<ErrorObject> {
        if self.is_internal_frame() || err.iota != system_iotas::INTERNAL_ID {
            return err;
        }
        let mut chain: Vec<(i64, Arc<ErrorObject>)> = Vec::new();
        let mut cur: Option<Arc<ErrorObject>> = Some(err);
        while let Some(e) = cur {
            if e.iota != system_iotas::INTERNAL_ID {
                cur = Some(e);
                break;
            }
            let new_iota = *self.next_iota_id;
            *self.next_iota_id += 1;
            let next = e.cause.clone();
            chain.push((new_iota, e));
            cur = next;
        }
        let mut rebuilt = cur;
        for (new_iota, orig) in chain.into_iter().rev() {
            rebuilt = Some(orig.with_iota(new_iota, rebuilt));
        }
        rebuilt.expect("chain had at least one error")
    }

    fn maybe_collect_gc(&mut self, current_val: Option<&RuntimeValue>) {
        if !self.heap.should_gc() {
            return;
        }
        let top_level = self.top_level;
        let last_value = self.last_value;
        let extra_gc_roots = self.extra_gc_roots;
        let exit_breaker_id = self.exit_breaker_id;
        let call_stack = &self.call_stack;
        let cont_stack = &self.cont_stack;
        let checkpoint = self.checkpoint.as_deref();

        self.heap.collect_garbage(|marker| {
            marker.mark_breaker(exit_breaker_id);
            for entry in top_level.values() {
                match &entry.slot {
                    TopLevelSlot::Val(v) => marker.mark_opt_value(v),
                    TopLevelSlot::Cell(cid) => marker.mark_cell(*cid),
                }
            }
            marker.mark_opt_value(last_value);
            for root in extra_gc_roots {
                marker.mark_value(root);
            }
            for frame in call_stack {
                marker.mark_code_unit(&frame.code);
                if let Some(fid) = frame.func_id {
                    marker.mark_func(fid);
                }
                if let Some(env) = frame.class_env {
                    env.trace_gc(marker);
                }
                for slot in &frame.locals {
                    match slot {
                        LocalSlot::Val(v) => marker.mark_opt_value(v),
                        LocalSlot::Cell(cid) => marker.mark_cell(*cid),
                    }
                }
            }
            for cont in cont_stack {
                cont.trace_gc(marker);
            }
            if let Some(v) = current_val {
                marker.mark_value(v);
            }
            if let Some(cp) = checkpoint {
                marker.mark_checkpoint(cp);
            }
        });
    }

    fn read_cell_val(
        &self,
        cid: CellId,
        span: &Span,
        source: &SourceEntry,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        let cell = self.heap.cell(cid);
        if let Some(ref pending_name) = cell.pending_name {
            let sp = stamp_span(span, source);
            return Err(EvalError::Runtime(
                problem_err(Problem::DefinitionNotEvaluated {
                    reference: Wtf8String::from(flan_parse::reference_text_of(pending_name)),
                })
                .with_span(sp),
            ));
        }
        Ok(cell.value.clone())
    }

    fn read_var_loc(
        &self,
        loc: VarLoc,
        name: &Wtf8String,
        span: &Span,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        let frame = self.frame();
        let src = &frame.code.source;
        match loc {
            VarLoc::ConstVal(Some(idx)) => Ok(Some(frame.code.const_pool[idx.0 as usize].clone())),
            VarLoc::ConstVal(None) => Ok(None),
            VarLoc::TopLevelCell(cid) => self.read_cell_val(cid, span, src),
            VarLoc::LocalVal(slot) => match &frame.locals[slot as usize] {
                LocalSlot::Val(v) => Ok(v.clone()),
                LocalSlot::Cell(cid) => self.read_cell_val(*cid, span, src),
            },
            VarLoc::LocalCell(slot) => match &frame.locals[slot as usize] {
                LocalSlot::Cell(cid) => self.read_cell_val(*cid, span, src),
                LocalSlot::Val(v) => Ok(v.clone()),
            },
            VarLoc::CaptureVal(idx) => {
                let fid = frame.func_id.expect("CaptureVal inside function frame");
                match &self.heap.func(fid).captures[idx as usize] {
                    CaptureSlot::Value(v) => Ok(v.clone()),
                    CaptureSlot::Cell(cid) => self.read_cell_val(*cid, span, src),
                }
            }
            VarLoc::CaptureCell(idx) => {
                let fid = frame.func_id.expect("CaptureCell inside function frame");
                match &self.heap.func(fid).captures[idx as usize] {
                    CaptureSlot::Cell(cid) => self.read_cell_val(*cid, span, src),
                    CaptureSlot::Value(v) => Ok(v.clone()),
                }
            }
            VarLoc::ClassCaptureVal(idx) | VarLoc::ClassCaptureCell(idx) => {
                let cls_id = frame
                    .class_env
                    .expect("ClassCapture inside class member frame")
                    .definer_cls_id();
                match &self.heap.user_class(cls_id).captures[idx as usize] {
                    CaptureSlot::Value(v) => Ok(v.clone()),
                    CaptureSlot::Cell(cid) => self.read_cell_val(*cid, span, src),
                }
            }
            VarLoc::LevelVal(slot) | VarLoc::LevelCell(slot) => {
                let env = frame.class_env.expect("Level inside class member frame");
                let cap_slot = self.read_level_slot(env, slot);
                match cap_slot {
                    CaptureSlot::Value(v) => Ok(v.clone()),
                    CaptureSlot::Cell(cid) => self.read_cell_val(*cid, span, src),
                }
            }
            VarLoc::Unbound => {
                let sp = self.stamp(span);
                Err(EvalError::Runtime(
                    problem_err(Problem::UnboundVariable {
                        reference: Wtf8String::from(flan_parse::reference_text_of(name)),
                        span: Some(sp.clone()),
                    })
                    .with_span(sp),
                ))
            }
        }
    }

    fn eval_guard_ref(&self, g: &CompiledGuardRef) -> Result<(RuntimeValue, Span), EvalError> {
        let gspan = self.stamp(&g.span);
        let val = self.read_var_loc(g.loc, &g.name, &g.span)?;
        let gv = require_val(val, "the receiver of a method call", &gspan)?;
        Ok((gv, gspan))
    }

    fn snapshot_var_loc(&self, loc: VarLoc) -> Option<CaptureSlot> {
        let frame = self.frame();
        match loc {
            VarLoc::ConstVal(Some(idx)) => Some(CaptureSlot::Value(Some(
                frame.code.const_pool[idx.0 as usize].clone(),
            ))),
            VarLoc::ConstVal(None) => Some(CaptureSlot::Value(None)),
            VarLoc::TopLevelCell(cid) => Some(CaptureSlot::Cell(cid)),
            VarLoc::LocalVal(slot) | VarLoc::LocalCell(slot) => {
                match &frame.locals[slot as usize] {
                    LocalSlot::Val(v) => Some(CaptureSlot::Value(v.clone())),
                    LocalSlot::Cell(cid) => Some(CaptureSlot::Cell(*cid)),
                }
            }
            VarLoc::CaptureVal(idx) | VarLoc::CaptureCell(idx) => {
                let fid = frame.func_id.expect("Capture inside function frame");
                Some(self.heap.func(fid).captures[idx as usize].clone())
            }
            VarLoc::ClassCaptureVal(idx) | VarLoc::ClassCaptureCell(idx) => {
                let cls_id = frame
                    .class_env
                    .expect("ClassCapture inside class member frame")
                    .definer_cls_id();
                Some(self.heap.user_class(cls_id).captures[idx as usize].clone())
            }
            VarLoc::LevelVal(slot) | VarLoc::LevelCell(slot) => {
                let env = frame.class_env.expect("Level inside class member frame");
                Some(self.read_level_slot(env, slot).clone())
            }
            VarLoc::Unbound => None,
        }
    }

    fn eval_deferred_guard_slot(
        &self,
        slot: &Option<CaptureSlot>,
        g: &CompiledGuardRef,
        src: &Rc<SourceEntry>,
    ) -> Result<(RuntimeValue, Span), EvalError> {
        let gspan = stamp_span(&g.span, src);
        let val = match slot {
            Some(CaptureSlot::Value(v)) => v.clone(),
            Some(CaptureSlot::Cell(cid)) => self.read_cell_val(*cid, &g.span, src)?,
            None => {
                return Err(EvalError::Runtime(
                    problem_err(Problem::UnboundVariable {
                        reference: Wtf8String::from(flan_parse::reference_text_of(&g.name)),
                        span: Some(gspan.clone()),
                    })
                    .with_span(gspan),
                ));
            }
        };
        let gv = require_val(val, "the receiver of a method call", &gspan)?;
        Ok((gv, gspan))
    }

    fn resolve_deferred_func_guards(&mut self, fid: FuncId) -> Result<(), EvalError> {
        if self.heap.func(fid).deferred_guards.is_none() {
            return Ok(());
        }
        let (code, func_idx) = {
            let f = self.heap.func(fid);
            (Rc::clone(&f.code), f.func_idx)
        };
        let fc = &code.funcs[func_idx.0 as usize];
        let mut arg_guards = Vec::with_capacity(fc.arg_guards.len());
        for (i, g) in fc.arg_guards.iter().enumerate() {
            let slot = self
                .heap
                .func(fid)
                .deferred_guards
                .as_ref()
                .expect("deferred_guards present")
                .arg_sources[i]
                .clone();
            arg_guards.push(Some(self.eval_deferred_guard_slot(
                &slot,
                g,
                &code.source,
            )?));
        }
        let result_guard = if let Some(ref rg) = fc.result_guard {
            let slot = self
                .heap
                .func(fid)
                .deferred_guards
                .as_ref()
                .expect("deferred_guards present")
                .result_source
                .as_ref()
                .expect("result_source present")
                .clone();
            let (gv, gspan) = self.eval_deferred_guard_slot(&slot, &rg.guard, &code.source)?;
            Some((gv, gspan, rg.optional))
        } else {
            None
        };
        let f = self.heap.func_mut(fid);
        f.arg_guards = arg_guards;
        f.result_guard = result_guard;
        f.deferred_guards = None;
        Ok(())
    }

    fn eval_guard_in_class(
        &self,
        cls_id: UserClassId,
        g: &CompiledGuardRef,
    ) -> Result<(RuntimeValue, Span), EvalError> {
        let cls = self.heap.user_class(cls_id);
        let src = &cls.code.source;
        let gspan = stamp_span(&g.span, src);
        let val = match g.loc {
            VarLoc::ConstVal(Some(idx)) => Some(cls.code.const_pool[idx.0 as usize].clone()),
            VarLoc::ConstVal(None) => None,
            VarLoc::TopLevelCell(cid) => self.read_cell_val(cid, &g.span, src)?,
            VarLoc::ClassCaptureVal(idx) | VarLoc::ClassCaptureCell(idx) => {
                match &cls.captures[idx as usize] {
                    CaptureSlot::Value(v) => v.clone(),
                    CaptureSlot::Cell(cid) => self.read_cell_val(*cid, &g.span, src)?,
                }
            }
            VarLoc::Unbound => {
                return Err(EvalError::Runtime(
                    problem_err(Problem::UnboundVariable {
                        reference: Wtf8String::from(flan_parse::reference_text_of(&g.name)),
                        span: Some(gspan.clone()),
                    })
                    .with_span(gspan),
                ));
            }
            other => unreachable!("unexpected VarLoc {other:?} in class-level guard"),
        };
        let gv = require_val(val, "the receiver of a method call", &gspan)?;
        Ok((gv, gspan))
    }

    fn begin_guard_check(
        &mut self,
        guard: RuntimeValue,
        value: RuntimeValue,
        check_span: Span,
        after: GuardAfter,
    ) -> Result<VmAction, EvalError> {
        self.begin_guard_check_with_built_ins(guard, value, check_span, after, Vec::new())
    }

    fn begin_guard_check_with_built_ins(
        &mut self,
        guard: RuntimeValue,
        value: RuntimeValue,
        check_span: Span,
        after: GuardAfter,
        outer_built_ins: Vec<RawStackFrame>,
    ) -> Result<VmAction, EvalError> {
        // Fast path for Class guards (`Class.assertAccepts` cannot be overridden).
        if let RuntimeValue::Class(ref cls) = guard {
            if !cls.is_instance(&value) {
                self.settle_err_built_ins(outer_built_ins);
                return Err(EvalError::Runtime(
                    problem_err(Problem::NotAccepted {
                        guard_name: Some(cls.name_wtf8()),
                        class_name: value.class_name_wtf8(),
                        span: None,
                    })
                    .with_span(check_span),
                ));
            }
            return self.finish_guard_after(after);
        }
        // Fast path for built-in `Guard`: `Guard` is final, so its
        // `assertAccepts` cannot be overridden, and an implicit guard check
        // only pushes `*assertAccepts` when it invokes program code.
        if let RuntimeValue::Guard(ref gh) = guard {
            let mode = GuardCallMode::Implicit { outer_built_ins };
            let item_class = value.class_name_wtf8();
            self.cont_stack.push(Cont::GuardCheckAfter { after });
            self.cont_stack
                .push(Cont::GuardEval(Box::new(GuardEvalCont::AssertAccepts {
                    guard: gh.clone(),
                    item_class,
                    call_span: check_span.clone(),
                    mode: mode.clone(),
                })));
            return self.begin_guard_accepts(guard, value, check_span, mode);
        }
        // Any other value: invoke `.assertAccepts(value)` iteratively on the VM stack.
        let call_built_ins = if outer_built_ins.is_empty() {
            CallBuiltIns::none()
        } else {
            CallBuiltIns::same(outer_built_ins)
        };
        self.cont_stack.push(Cont::GuardCheckAfter { after });
        self.dispatch_call_with_built_ins(
            guard,
            Some(Wtf8String::from("assertAccepts")),
            vec![value],
            BTreeMap::new(),
            check_span,
            call_built_ins,
        )
    }

    fn finish_guard_after(&mut self, after: GuardAfter) -> Result<VmAction, EvalError> {
        match after {
            GuardAfter::ConstStore { slot, val } => {
                self.frame_mut().locals[slot as usize] = LocalSlot::Val(val);
                Ok(VmAction::Value(None))
            }
            GuardAfter::LetStore {
                slot,
                boxed,
                guard,
                val,
            } => {
                if boxed {
                    let cid = self.heap.alloc_cell(val, guard);
                    self.frame_mut().locals[slot as usize] = LocalSlot::Cell(cid);
                } else {
                    self.frame_mut().locals[slot as usize] = LocalSlot::Val(val);
                }
                Ok(VmAction::Value(None))
            }
            GuardAfter::CellWrite { cid, val } => {
                self.heap
                    .write_cell(cid, val, self.checkpoint.as_deref_mut());
                Ok(VmAction::Value(None))
            }
            GuardAfter::InitCellWrite {
                cid,
                guard,
                guard_span,
                val,
            } => {
                self.heap.init_cell_guard(cid, guard, guard_span);
                self.heap
                    .write_cell(cid, val, self.checkpoint.as_deref_mut());
                Ok(VmAction::Value(None))
            }
            GuardAfter::InitCellOnly {
                cid,
                guard,
                guard_span,
            } => {
                self.heap.init_cell_guard(cid, guard, guard_span);
                Ok(VmAction::Value(None))
            }
            GuardAfter::MemberGuardDone => Ok(VmAction::Value(None)),
            GuardAfter::FnReturnDone { val } => {
                let _ = self.call_stack.pop().expect("callee call frame present");
                self.maybe_collect_gc(val.as_ref());
                Ok(VmAction::Value(val))
            }
            GuardAfter::ArgGuardContinue(st) => self.advance_arg_guard_loop(st),
        }
    }

    fn begin_guard_accepts(
        &mut self,
        mut guard: RuntimeValue,
        mut item: RuntimeValue,
        call_span: Span,
        mode: GuardCallMode,
    ) -> Result<VmAction, EvalError> {
        loop {
            match &guard {
                RuntimeValue::Class(cls) => {
                    return Ok(VmAction::Value(Some(RuntimeValue::Data(Value::Boolean(
                        cls.is_instance(&item),
                    )))));
                }
                RuntimeValue::Guard(gh) => {
                    let pred = match &self.heap.guard(gh.id).kind {
                        GuardKind::Exact(expected) => {
                            let eq = item.data_equals(expected).map_err(|e| {
                                self.settle_err_built_ins(mode.own_error_frames());
                                EvalError::Runtime(e.with_span(call_span.clone()))
                            })?;
                            return Ok(VmAction::Value(Some(RuntimeValue::Data(Value::Boolean(
                                eq,
                            )))));
                        }
                        GuardKind::Union(members) => {
                            if members.is_empty() {
                                return Ok(VmAction::Value(Some(RuntimeValue::Data(
                                    Value::Boolean(false),
                                ))));
                            }
                            let members = members.clone();
                            let first = members[0].clone();
                            if members.len() > 1 {
                                self.cont_stack.push(Cont::GuardEval(Box::new(
                                    GuardEvalCont::Union {
                                        members,
                                        next_idx: 1,
                                        item: item.clone(),
                                        call_span: call_span.clone(),
                                        mode: mode.clone(),
                                    },
                                )));
                            }
                            guard = first;
                            continue;
                        }
                        GuardKind::ArrayOf(elem_guard) => {
                            if !matches!(
                                item,
                                RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)
                            ) {
                                return Ok(VmAction::Value(Some(RuntimeValue::Data(
                                    Value::Boolean(false),
                                ))));
                            }
                            let len = array_len(&item);
                            if array_size(&item) != len {
                                return Ok(VmAction::Value(Some(RuntimeValue::Data(
                                    Value::Boolean(false),
                                ))));
                            }
                            if len == 0 {
                                return Ok(VmAction::Value(Some(RuntimeValue::Data(
                                    Value::Boolean(true),
                                ))));
                            }
                            let elem_guard = elem_guard.clone();
                            let first_elem =
                                array_get(&item, 0).expect("dense array element 0 exists");
                            if len > 1 {
                                self.cont_stack.push(Cont::GuardEval(Box::new(
                                    GuardEvalCont::ArrayOf {
                                        element_guard: elem_guard.clone(),
                                        array: item,
                                        next_idx: 1,
                                        len,
                                        call_span: call_span.clone(),
                                        mode: mode.clone(),
                                    },
                                )));
                            }
                            guard = elem_guard;
                            item = first_elem;
                            continue;
                        }
                        GuardKind::From(pred) => pred.clone(),
                    };
                    let cb = mode.callback_built_ins();
                    self.cont_stack
                        .push(Cont::GuardEval(Box::new(GuardEvalCont::FromResult {
                            call_span: call_span.clone(),
                            mode,
                        })));
                    return self.dispatch_call_with_built_ins(
                        pred,
                        None,
                        vec![item],
                        BTreeMap::new(),
                        call_span,
                        cb,
                    );
                }
                RuntimeValue::UserObject(_) => {
                    let cb = mode.callback_built_ins();
                    self.cont_stack.push(Cont::GuardEval(Box::new(
                        GuardEvalCont::UserAcceptsResult {
                            call_span: call_span.clone(),
                            mode,
                        },
                    )));
                    return self.dispatch_call_with_built_ins(
                        guard,
                        Some(Wtf8String::from("accepts")),
                        vec![item],
                        BTreeMap::new(),
                        call_span,
                        cb,
                    );
                }
                other => {
                    self.settle_err_built_ins(mode.own_error_frames());
                    return Err(EvalError::Runtime(
                        missing_method_error(other, &Wtf8String::from("accepts"))
                            .with_span(call_span),
                    ));
                }
            }
        }
    }

    fn resume_guard_eval(
        &mut self,
        cont: GuardEvalCont,
        val: Option<RuntimeValue>,
    ) -> Result<VmAction, EvalError> {
        match cont {
            GuardEvalCont::AssertAccepts {
                guard,
                item_class,
                call_span,
                mode,
            } => {
                let accepted = matches!(val, Some(RuntimeValue::Data(Value::Boolean(true))));
                if accepted {
                    Ok(VmAction::Value(None))
                } else {
                    let problem = if let Some(sp) = guard.span {
                        Problem::NotAccepted {
                            guard_name: None,
                            class_name: item_class,
                            span: Some(sp),
                        }
                    } else {
                        Problem::NotAccepted {
                            guard_name: Some(guard.name),
                            class_name: item_class,
                            span: None,
                        }
                    };
                    self.settle_err_built_ins(mode.own_error_frames());
                    Err(EvalError::Runtime(
                        problem_err(problem).with_span(call_span),
                    ))
                }
            }
            GuardEvalCont::FromResult { call_span, mode } => match val {
                Some(RuntimeValue::Data(Value::Boolean(b))) => {
                    Ok(VmAction::Value(Some(RuntimeValue::Data(Value::Boolean(b)))))
                }
                other => {
                    let got = match other {
                        None => "`void`".to_string(),
                        Some(v) => format!(
                            "a value of class `{}`",
                            flan_util::content_of_wtf8(&v.class_name_wtf8())
                        ),
                    };
                    self.settle_err_built_ins(mode.own_error_frames());
                    Err(EvalError::Runtime(
                        problem_err(Problem::GivenFunctionResult {
                            callee: Wtf8String::from("function"),
                            name: Wtf8String::from("from"),
                            expected: Wtf8String::from("a `Boolean`"),
                            actual: Wtf8String::from(got),
                        })
                        .with_span(call_span),
                    ))
                }
            },
            GuardEvalCont::UserAcceptsResult { call_span, mode } => match val {
                Some(RuntimeValue::Data(Value::Boolean(b))) => {
                    Ok(VmAction::Value(Some(RuntimeValue::Data(Value::Boolean(b)))))
                }
                other => {
                    let got = match other {
                        None => "`void`".to_string(),
                        Some(v) => format!(
                            "a value of class `{}`",
                            flan_util::content_of_wtf8(&v.class_name_wtf8())
                        ),
                    };
                    self.settle_err_built_ins(mode.own_error_frames());
                    Err(EvalError::Runtime(
                        problem_err(Problem::MethodResult {
                            method_name: Wtf8String::from("accepts"),
                            expected: Wtf8String::from("a `Boolean`"),
                            actual: Wtf8String::from(got),
                        })
                        .with_span(call_span),
                    ))
                }
            },
            GuardEvalCont::Union {
                members,
                next_idx,
                item,
                call_span,
                mode,
            } => {
                let accepted = matches!(val, Some(RuntimeValue::Data(Value::Boolean(true))));
                if accepted {
                    return Ok(VmAction::Value(Some(RuntimeValue::Data(Value::Boolean(
                        true,
                    )))));
                }
                let next_member = members[next_idx].clone();
                if next_idx + 1 < members.len() {
                    self.cont_stack
                        .push(Cont::GuardEval(Box::new(GuardEvalCont::Union {
                            members,
                            next_idx: next_idx + 1,
                            item: item.clone(),
                            call_span: call_span.clone(),
                            mode: mode.clone(),
                        })));
                }
                self.begin_guard_accepts(next_member, item, call_span, mode)
            }
            GuardEvalCont::ArrayOf {
                element_guard,
                array,
                next_idx,
                len,
                call_span,
                mode,
            } => {
                let accepted = matches!(val, Some(RuntimeValue::Data(Value::Boolean(true))));
                if !accepted {
                    return Ok(VmAction::Value(Some(RuntimeValue::Data(Value::Boolean(
                        false,
                    )))));
                }
                let next_elem = array_get(&array, next_idx).expect("dense array element exists");
                if next_idx + 1 < len {
                    self.cont_stack
                        .push(Cont::GuardEval(Box::new(GuardEvalCont::ArrayOf {
                            element_guard: element_guard.clone(),
                            array,
                            next_idx: next_idx + 1,
                            len,
                            call_span: call_span.clone(),
                            mode: mode.clone(),
                        })));
                }
                self.begin_guard_accepts(element_guard, next_elem, call_span, mode)
            }
        }
    }

    fn advance_arg_guard_loop(
        &mut self,
        mut st: Box<ArgGuardState>,
    ) -> Result<VmAction, EvalError> {
        let checks_len = st.code.funcs[st.func_code_id.0 as usize]
            .arg_guard_checks
            .len();
        while st.next_check < checks_len {
            let check = st.code.funcs[st.func_code_id.0 as usize].arg_guard_checks[st.next_check];
            st.next_check += 1;
            let LocalSlot::Val(Some(arg_val)) = &st.locals[check.slot as usize] else {
                continue;
            };
            let arg_val = arg_val.clone();
            if let Some((gv, _)) = st.arg_guards[check.guard_idx as usize].clone() {
                let check_span = st.check_span.clone();
                if let RuntimeValue::Class(ref cls) = gv {
                    if !cls.is_instance(&arg_val) {
                        self.settle_err_built_ins(st.built_ins);
                        return Err(EvalError::Runtime(
                            problem_err(Problem::NotAccepted {
                                guard_name: Some(cls.name_wtf8()),
                                class_name: arg_val.class_name_wtf8(),
                                span: None,
                            })
                            .with_span(check_span),
                        ));
                    }
                    continue;
                }
                let outer_built_ins = st.built_ins.clone();
                return self.begin_guard_check_with_built_ins(
                    gv,
                    arg_val,
                    check_span,
                    GuardAfter::ArgGuardContinue(st),
                    outer_built_ins,
                );
            }
        }

        // All argument guards passed: allocate optional return breaker and enter body.
        let fc = &st.code.funcs[st.func_code_id.0 as usize];
        let return_breaker = if let Some(rb_slot) = fc.return_breaker_slot {
            let id = self.breaker_iota_id(fc.is_return_breaker_reachable);
            let bh = self
                .heap
                .alloc_breaker(id, Some(Wtf8String::from("break return")));
            let bid = bh.id;
            st.locals[rb_slot as usize] = LocalSlot::Val(Some(RuntimeValue::Breaker(bh)));
            Some(bid)
        } else {
            None
        };
        let body = fc.body;
        self.cont_stack.push(Cont::FnReturn {
            func_code_id: st.func_code_id,
            result_guard: st.result_guard,
            return_breaker,
        });
        self.call_stack.push(CallFrame {
            code: st.code,
            func_id: st.func_id,
            class_env: st.class_env,
            method_name: st.method_name,
            call_site: st.call_site,
            built_ins: st.built_ins,
            ctor_call_span: Some(st.check_span),
            locals: st.locals,
        });
        Ok(VmAction::Eval(body))
    }

    fn read_level_slot(&self, env: ClassEnv, slot: u32) -> &CaptureSlot {
        match env {
            ClassEnv::Instance {
                obj_id, level_idx, ..
            } => &self.heap.user_object(obj_id).levels[level_idx as usize].slots[slot as usize],
            ClassEnv::Static {
                receiver_cls_id,
                level_idx,
                ..
            } => {
                &self.heap.user_class(receiver_cls_id).static_levels[level_idx as usize].slots
                    [slot as usize]
            }
        }
    }

    fn populate_captures(&self, specs: &[CaptureSpec]) -> Vec<CaptureSlot> {
        self.populate_captures_with_env(specs, None)
    }

    fn populate_captures_with_env(
        &self,
        specs: &[CaptureSpec],
        class_env_override: Option<ClassEnv>,
    ) -> Vec<CaptureSlot> {
        let frame = self.frame();
        let class_env = class_env_override.or(frame.class_env);
        let mut caps = Vec::with_capacity(specs.len());
        for &spec in specs {
            match spec {
                CaptureSpec::FromLocal(slot) => match &frame.locals[slot as usize] {
                    LocalSlot::Val(v) => caps.push(CaptureSlot::Value(v.clone())),
                    LocalSlot::Cell(cid) => caps.push(CaptureSlot::Cell(*cid)),
                },
                CaptureSpec::FromCapture(idx) => {
                    let fid = frame.func_id.expect("FromCapture inside function frame");
                    caps.push(self.heap.func(fid).captures[idx as usize].clone());
                }
                CaptureSpec::FromClassCapture(idx) => {
                    let cls_id = class_env
                        .expect("FromClassCapture inside class env")
                        .definer_cls_id();
                    caps.push(self.heap.user_class(cls_id).captures[idx as usize].clone());
                }
                CaptureSpec::FromLevelSlot(slot) => {
                    let env = class_env.expect("FromLevelSlot inside class env");
                    caps.push(self.read_level_slot(env, slot).clone());
                }
                CaptureSpec::SelfRef => {
                    caps.push(CaptureSlot::Value(None));
                }
            }
        }
        caps
    }

    fn capture_stack(
        &self,
        span: Option<Span>,
        built_ins: Vec<RawStackFrame>,
    ) -> Vec<RawStackFrame> {
        // Simple constructors (which carry `call_site: None` at `idx > 0`) are
        // transparent in stack traces, matching JS `ClassExec` (which runs them
        // without pushing an activation frame onto `Frames`).
        let visible: Vec<&CallFrame> = self
            .call_stack
            .iter()
            .enumerate()
            .filter(|(i, f)| *i == 0 || f.call_site.is_some())
            .map(|(_, f)| f)
            .collect();
        let Some(top_idx) = visible.len().checked_sub(1) else {
            let mut frames = built_ins;
            frames.push(RawStackFrame {
                span,
                name: None,
                built_in: false,
            });
            return frames;
        };
        let frame_name = |frame: &CallFrame| -> Option<Wtf8String> {
            frame
                .func_id
                .and_then(|fid| self.heap.func(fid).name.clone())
                .or_else(|| frame.method_name.clone())
        };
        let mut frames = Vec::with_capacity(built_ins.len() + visible.len());
        frames.extend(built_ins);
        frames.push(RawStackFrame {
            span,
            name: frame_name(visible[top_idx]),
            built_in: visible[top_idx].code.is_internal,
        });
        for idx in (1..=top_idx).rev() {
            frames.extend(visible[idx].built_ins.iter().cloned());
            frames.push(RawStackFrame {
                span: visible[idx].call_site.clone(),
                name: frame_name(visible[idx - 1]),
                built_in: visible[idx - 1].code.is_internal,
            });
        }
        frames
    }

    fn make_error_object(
        &mut self,
        problem: RuntimeValue,
        cause: Option<Arc<ErrorObject>>,
        stack: ErrorStack,
    ) -> Arc<ErrorObject> {
        let iota = self.alloc_iota_id();
        Arc::new(ErrorObject::new(iota, problem, cause, stack))
    }

    fn has_try_handler(&self) -> bool {
        self.cont_stack
            .iter()
            .any(|c| matches!(c, Cont::TryCatch { .. } | Cont::TryFinally { .. }))
    }

    fn finish_all_active_breakers(&mut self) {
        for cont in self.cont_stack.drain(..) {
            match cont {
                Cont::BlockExit {
                    breaker_id: Some(bid),
                    ..
                }
                | Cont::FnReturn {
                    return_breaker: Some(bid),
                    ..
                } => self.heap.finish_breaker(bid),
                Cont::MakeClassSuper {
                    after: MakeClassAfter::DefRun(st),
                    ..
                } => {
                    for cid in st.cells {
                        self.heap.settle_cell(cid);
                    }
                }
                _ => {}
            }
        }
    }

    #[inline]
    fn is_interrupted(&self) -> bool {
        self.interrupt.is_some_and(InterruptSource::is_set)
    }

    fn run_loop(&mut self, mut action: VmAction) -> Result<Option<RuntimeValue>, EvalError> {
        let mut steps: u32 = 0;
        loop {
            if (steps & 1023) == 0 && self.is_interrupted() {
                self.finish_all_active_breakers();
                return Err(EvalError::Interrupted);
            }
            steps = steps.wrapping_add(1);
            let step_res = match action {
                VmAction::Eval(expr_id) => self.step_expr(expr_id),
                VmAction::Value(val) => {
                    let Some(cont) = self.cont_stack.pop() else {
                        return Ok(val);
                    };
                    self.step_cont(cont, val)
                }
            };
            match step_res {
                Ok(next) => action = next,
                Err(EvalError::Runtime(re)) if !re.ends_run() && self.has_try_handler() => {
                    let built_ins = self.pending_built_ins.take().unwrap_or_default();
                    let stack = ErrorStack::Raw(self.capture_stack(re.span().cloned(), built_ins));
                    let problem = RuntimeValue::Data(Value::Pickle(re.problem().clone()));
                    let err_obj = self.make_error_object(problem, None, stack);
                    match self.unwind(UnwindReason::Error(err_obj)) {
                        Ok(next) => action = next,
                        Err(e) => {
                            self.finish_all_active_breakers();
                            return Err(e);
                        }
                    }
                }
                Err(EvalError::Runtime(re)) => {
                    let built_ins = self.pending_built_ins.take().unwrap_or_default();
                    let re = self.relocate_if_system_error(re, built_ins);
                    self.finish_all_active_breakers();
                    return Err(EvalError::Runtime(re));
                }
                Err(e) => {
                    self.pending_built_ins = None;
                    self.finish_all_active_breakers();
                    return Err(e);
                }
            }
        }
    }

    fn step_expr(&mut self, expr_id: ExprId) -> Result<VmAction, EvalError> {
        let code = Rc::clone(&self.frame().code);
        match &code.exprs[expr_id.0 as usize] {
            CompiledExpr::Placeholder => unreachable!("placeholder expr never evaluated"),
            CompiledExpr::Literal(idx) => Ok(VmAction::Value(Some(
                code.const_pool[idx.0 as usize].clone(),
            ))),
            CompiledExpr::Void => Ok(VmAction::Value(None)),
            CompiledExpr::Var { loc, name, span } => {
                let v = self.read_var_loc(*loc, name, span)?;
                Ok(VmAction::Value(v))
            }
            CompiledExpr::Unary { op, operand, span } => {
                self.cont_stack.push(Cont::Unary {
                    op: *op,
                    span: self.stamp(span),
                });
                Ok(VmAction::Eval(*operand))
            }
            CompiledExpr::Binary {
                op,
                left,
                left_span,
                right,
                right_span,
                span,
            } => {
                self.cont_stack.push(Cont::BinaryLeft {
                    op: *op,
                    left_span: self.stamp(left_span),
                    right: *right,
                    right_span: self.stamp(right_span),
                    span: self.stamp(span),
                });
                Ok(VmAction::Eval(*left))
            }
            CompiledExpr::Logical {
                is_and,
                left,
                left_span,
                right,
                right_span,
            } => {
                self.cont_stack.push(Cont::LogicalLeft {
                    is_and: *is_and,
                    left_span: self.stamp(left_span),
                    right: *right,
                    right_span: self.stamp(right_span),
                });
                Ok(VmAction::Eval(*left))
            }
            CompiledExpr::VoidWrangler { operands } => {
                let first = operands[0];
                if operands.len() > 1 {
                    self.cont_stack.push(Cont::VoidWrangler {
                        expr_id,
                        next_idx: 1,
                    });
                }
                Ok(VmAction::Eval(first))
            }
            CompiledExpr::IsPresent { expr } => {
                self.cont_stack.push(Cont::IsPresent);
                Ok(VmAction::Eval(*expr))
            }
            CompiledExpr::If {
                test,
                test_span,
                then_branch,
                else_branch,
                span,
            } => {
                self.cont_stack.push(Cont::IfTest {
                    test_span: self.stamp(test_span),
                    then_branch: *then_branch,
                    else_branch: *else_branch,
                    span: self.stamp(span),
                });
                Ok(VmAction::Eval(*test))
            }
            CompiledExpr::Block {
                breaker,
                is_breaker_reachable,
                is_break_target,
                result,
                ..
            } => {
                if let Some(res) = result
                    && !res.optional
                {
                    self.cont_stack.push(Cont::BlockResult {
                        optional: false,
                        expr_span: self.stamp(&res.expr_span),
                    });
                }
                let breaker_id = if let Some((slot, ref name)) = *breaker {
                    let iota_id = self.breaker_iota_id(*is_breaker_reachable);
                    let bh = self.heap.alloc_breaker(iota_id, Some(name.clone()));
                    let bid = bh.id;
                    self.frame_mut().locals[slot as usize] =
                        LocalSlot::Val(Some(RuntimeValue::Breaker(bh)));
                    Some(bid)
                } else {
                    None
                };
                if breaker_id.is_some() || *is_break_target {
                    self.cont_stack.push(Cont::BlockExit {
                        block_expr_id: expr_id,
                        breaker_id,
                    });
                }
                self.cont_stack.push(Cont::Block {
                    stmts_expr: Some(expr_id),
                    next_stmt: 0,
                });
                Ok(VmAction::Value(None))
            }
            CompiledExpr::Loop { body } => {
                self.cont_stack.push(Cont::Loop { body: *body });
                Ok(VmAction::Eval(*body))
            }
            CompiledExpr::Try {
                body,
                catch_slot,
                handler,
                finally_block,
            } => {
                if let Some(fb) = finally_block {
                    self.cont_stack
                        .push(Cont::TryFinally { finally_block: *fb });
                }
                if let Some(h) = handler {
                    self.cont_stack.push(Cont::TryCatch {
                        catch_slot: *catch_slot,
                        handler: *h,
                    });
                }
                Ok(VmAction::Eval(*body))
            }
            CompiledExpr::Throw {
                problem,
                problem_span,
                span,
                ..
            } => {
                self.cont_stack.push(Cont::ThrowProblem {
                    expr_id,
                    problem_span: self.stamp(problem_span),
                    span: self.stamp(span),
                });
                Ok(VmAction::Eval(*problem))
            }
            CompiledExpr::Get { target, name, span } => {
                self.cont_stack.push(Cont::Get {
                    name: name.clone(),
                    span: self.stamp(span),
                });
                Ok(VmAction::Eval(*target))
            }
            CompiledExpr::MethodCall {
                target,
                name,
                is_escape_call,
                span,
                ..
            } => {
                self.cont_stack.push(Cont::CallTarget {
                    expr_id,
                    method_name: Some(name.clone()),
                    is_escape_call: *is_escape_call,
                    span: self.stamp(span),
                });
                Ok(VmAction::Eval(*target))
            }
            CompiledExpr::Call { target, span, .. } => {
                self.cont_stack.push(Cont::CallTarget {
                    expr_id,
                    method_name: None,
                    is_escape_call: false,
                    span: self.stamp(span),
                });
                Ok(VmAction::Eval(*target))
            }
            CompiledExpr::ApplyMessage {
                target,
                message,
                message_span,
                span,
            } => {
                self.cont_stack.push(Cont::ApplyMessageTarget {
                    message: *message,
                    message_span: self.stamp(message_span),
                    span: self.stamp(span),
                });
                Ok(VmAction::Eval(*target))
            }
            CompiledExpr::Index {
                target,
                key,
                key_span,
                span,
            } => {
                self.cont_stack.push(Cont::IndexTarget {
                    key: *key,
                    key_span: self.stamp(key_span),
                    span: self.stamp(span),
                });
                Ok(VmAction::Eval(*target))
            }
            CompiledExpr::Array { span, .. } => {
                let stamped = self.stamp(span);
                self.advance_array(
                    expr_id,
                    0,
                    0,
                    Vec::new(),
                    RuntimeArrayBuilder::new(),
                    stamped,
                )
            }
            CompiledExpr::Record { span, .. } => {
                let stamped = self.stamp(span);
                self.advance_record(expr_id, Box::new(RecordAcc::new()), stamped)
            }
            CompiledExpr::Pickle {
                tag,
                payload,
                payload_span,
                span,
            } => match tag {
                CompiledPickleTag::Static(t) => {
                    self.cont_stack.push(Cont::PicklePayload {
                        tag: PendingPickleTag::Static(t.clone()),
                        payload_span: self.stamp(payload_span),
                        span: self.stamp(span),
                    });
                    Ok(VmAction::Eval(*payload))
                }
                CompiledPickleTag::Computed {
                    expr: te,
                    span: tspan,
                } => {
                    self.cont_stack.push(Cont::PickleTag {
                        tag_span: self.stamp(tspan),
                        payload: *payload,
                        payload_span: self.stamp(payload_span),
                        span: self.stamp(span),
                    });
                    Ok(VmAction::Eval(*te))
                }
            },
            CompiledExpr::MessageLiteral { name, span, .. } => {
                let stamped = self.stamp(span);
                match name {
                    CompiledMessageName::Static(n) => self.start_call_args(
                        expr_id,
                        None,
                        CallKind::MessageLiteral {
                            msg_name: n.clone(),
                        },
                        stamped,
                    ),
                    CompiledMessageName::Computed {
                        expr: ne,
                        span: nspan,
                    } => {
                        self.cont_stack.push(Cont::MessageNameComputed {
                            expr_id,
                            name_span: self.stamp(nspan),
                            span: stamped,
                        });
                        Ok(VmAction::Eval(*ne))
                    }
                }
            }
            CompiledExpr::MakeFn(func_code_id) => self.eval_make_fn(*func_code_id),
            CompiledExpr::MakeClass(class_code_id) => {
                self.start_make_class(*class_code_id, MakeClassAfter::Standalone)
            }
            CompiledExpr::SuperConstruct { span, .. } => {
                let stamped = self.stamp(span);
                self.start_call_args(expr_id, None, CallKind::SuperConstruct, stamped)
            }
            CompiledExpr::SuperGet {
                this_loc,
                class_loc,
                name,
                span,
            } => {
                let stamped = self.stamp(span);
                let this_name = Wtf8String::from("this");
                let class_name = Wtf8String::from("class");
                let this_val = self
                    .read_var_loc(*this_loc, &this_name, &stamped)?
                    .expect("`this` in class scope");
                let class_val = self
                    .read_var_loc(*class_loc, &class_name, &stamped)?
                    .expect("`class` in class scope");
                let RuntimeValue::Class(ClassObject::UserClass(ref class_handle)) = class_val
                else {
                    unreachable!("`class` in super call is a UserClass");
                };
                let class_handle = class_handle.clone();
                let mut get_buf = Wtf8Buf::new();
                get_buf.push_str("get ");
                get_buf.push_wtf8(name);
                let get_name = get_buf.into_string();
                self.dispatch_super_method(
                    this_val,
                    class_handle,
                    get_name,
                    Vec::new(),
                    BTreeMap::new(),
                    stamped,
                )
            }
            CompiledExpr::SuperMethodCall {
                this_loc,
                class_loc,
                name,
                span,
                ..
            } => {
                let stamped = self.stamp(span);
                let this_name = Wtf8String::from("this");
                let class_name = Wtf8String::from("class");
                let this_val = self
                    .read_var_loc(*this_loc, &this_name, &stamped)?
                    .expect("`this` in class scope");
                let class_val = self
                    .read_var_loc(*class_loc, &class_name, &stamped)?
                    .expect("`class` in class scope");
                let RuntimeValue::Class(ClassObject::UserClass(ref class_handle)) = class_val
                else {
                    unreachable!("`class` in super call is a UserClass");
                };
                let class_handle = class_handle.clone();
                self.start_call_args(
                    expr_id,
                    Some(this_val),
                    CallKind::SuperMethod {
                        class_handle,
                        name: name.clone(),
                    },
                    stamped,
                )
            }
            CompiledExpr::StaticRef {
                target,
                name,
                stands_in,
                this_loc,
                span,
            } => {
                let this_val = if let Some(loc) = this_loc {
                    let stamped = self.stamp(span);
                    let this_name = Wtf8String::from("this");
                    self.read_var_loc(*loc, &this_name, &stamped)?
                } else {
                    None
                };
                self.cont_stack.push(Cont::StaticRefTarget {
                    name: name.clone(),
                    stands_in: *stands_in,
                    this_val,
                });
                Ok(VmAction::Eval(*target))
            }
            CompiledExpr::Return {
                expr,
                optional,
                expr_span,
                span,
            } => {
                if let Some(eid) = expr {
                    self.cont_stack.push(Cont::Return {
                        optional: *optional,
                        expr_span: self.stamp(expr_span.as_ref().expect("return expr span")),
                        span: self.stamp(span),
                    });
                    Ok(VmAction::Eval(*eid))
                } else if self.is_tail_void_escape(None) {
                    Ok(VmAction::Value(None))
                } else {
                    self.unwind(UnwindReason::Return(None))
                }
            }
            CompiledExpr::LocalBreak {
                target_block,
                expr,
                optional,
                expr_span,
                span,
            } => {
                if let Some(eid) = expr {
                    self.cont_stack.push(Cont::LocalBreak {
                        target_block: *target_block,
                        optional: *optional,
                        expr_span: self.stamp(expr_span.as_ref().expect("local break expr span")),
                        span: self.stamp(span),
                    });
                    Ok(VmAction::Eval(*eid))
                } else if self.is_tail_void_escape(Some(*target_block)) {
                    Ok(VmAction::Value(None))
                } else {
                    self.unwind(UnwindReason::LocalBreak {
                        target_block: *target_block,
                        val: None,
                    })
                }
            }
            CompiledExpr::Template {
                pieces,
                holes,
                span,
            } => {
                let stamped = self.stamp(span);
                if holes.is_empty() {
                    let cooked = cook_literal_pieces(pieces, &stamped)?;
                    let single = cooked.into_iter().next().unwrap_or_default();
                    return Ok(VmAction::Value(Some(RuntimeValue::Data(Value::String(
                        single,
                    )))));
                }
                self.advance_template_eval(expr_id, 0, Vec::new(), stamped)
            }
        }
    }

    fn eval_make_fn(&mut self, func_code_id: FuncCodeId) -> Result<VmAction, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let fc = &code.funcs[func_code_id.0 as usize];

        let mut arg_guards = Vec::with_capacity(fc.arg_guards.len());
        for g in &fc.arg_guards {
            arg_guards.push(Some(self.eval_guard_ref(g)?));
        }
        let result_guard = if let Some(ref rg) = fc.result_guard {
            let (gv, gspan) = self.eval_guard_ref(&rg.guard)?;
            Some((gv, gspan, rg.optional))
        } else {
            None
        };

        let captures = self.populate_captures(&fc.capture_specs);
        let iota_id = fc.iota_override.unwrap_or_else(|| self.alloc_iota_id());

        let handle = self.heap.alloc_func(FuncEntry {
            code: Rc::clone(&code),
            func_idx: func_code_id,
            iota_id,
            name: fc.name.clone(),
            captures,
            arg_guards,
            result_guard,
            deferred_guards: None,
        });
        if let Some(self_slot) = fc.self_capture_slot {
            self.heap.func_mut(handle.id).captures[self_slot as usize] =
                CaptureSlot::Value(Some(RuntimeValue::Function(handle.clone())));
        }
        Ok(VmAction::Value(Some(RuntimeValue::Function(handle))))
    }

    /// Returns the number of a new breaker: the vat's next one, if the program
    /// can reach it.
    fn breaker_iota_id(&mut self, is_reachable: bool) -> i64 {
        if !is_reachable {
            return system_iotas::INTERNAL_ID;
        }
        self.alloc_iota_id()
    }

    fn eval_funcs_run(&mut self, entries: &[(u32, FuncCodeId)]) -> Result<(), EvalError> {
        let code = Rc::clone(&self.frame().code);

        // Pass 1: allocate every FuncEntry and bind its FuncHandle into its local slot.
        let mut func_ids = Vec::with_capacity(entries.len());
        for &(slot, func_code_id) in entries {
            let fc = &code.funcs[func_code_id.0 as usize];
            let iota_id = fc.iota_override.unwrap_or_else(|| self.alloc_iota_id());
            let handle = self.heap.alloc_func(FuncEntry {
                code: Rc::clone(&code),
                func_idx: func_code_id,
                iota_id,
                name: fc.name.clone(),
                captures: Vec::new(),
                arg_guards: Vec::new(),
                result_guard: None,
                deferred_guards: None,
            });
            func_ids.push((handle.id, func_code_id));
            self.frame_mut().locals[slot as usize] =
                LocalSlot::Val(Some(RuntimeValue::Function(handle)));
        }

        // Pass 2: populate every function's flat capture array from the now-complete frame.
        for &(fid, func_code_id) in &func_ids {
            let fc = &code.funcs[func_code_id.0 as usize];
            let caps = self.populate_captures(&fc.capture_specs);
            self.heap.func_mut(fid).captures = caps;
        }

        // Pass 3: evaluate dynamic argument and result guards in source order.
        for &(fid, func_code_id) in &func_ids {
            let fc = &code.funcs[func_code_id.0 as usize];
            let mut arg_guards = Vec::with_capacity(fc.arg_guards.len());
            for g in &fc.arg_guards {
                arg_guards.push(Some(self.eval_guard_ref(g)?));
            }
            let result_guard = if let Some(ref rg) = fc.result_guard {
                let (gv, gspan) = self.eval_guard_ref(&rg.guard)?;
                Some((gv, gspan, rg.optional))
            } else {
                None
            };
            let f = self.heap.func_mut(fid);
            f.arg_guards = arg_guards;
            f.result_guard = result_guard;
        }

        Ok(())
    }

    /// Returns `true` when a value-less same-frame `break`/`return` is in tail
    /// position of its target block (or enclosing function), matching JS
    /// `TailBreaks`: every continuation strictly between the current expression
    /// and the target's `BlockExit` (or `FnReturn`) is an unnamed-block
    /// `BlockResult`, `TryCatch`, `TryFinally`, or an unnamed `Cont::Block`
    /// whose final statement just completed with no `=>` result.
    fn is_tail_void_escape(&self, target_block: Option<ExprId>) -> bool {
        let code = &self.frame().code;
        for cont in self.cont_stack.iter().rev() {
            match cont {
                Cont::BlockExit { block_expr_id, .. } => {
                    return target_block == Some(*block_expr_id);
                }
                Cont::FnReturn { .. } => {
                    return target_block.is_none();
                }
                Cont::BlockResult { .. } | Cont::TryCatch { .. } | Cont::TryFinally { .. } => {}
                Cont::Block {
                    stmts_expr: Some(blk_id),
                    next_stmt,
                } => {
                    if let CompiledExpr::Block {
                        stmts,
                        result: None,
                        breaker: None,
                        is_breaker_reachable: false,
                        is_break_target: false,
                        ..
                    } = &code.exprs[blk_id.0 as usize]
                        && *next_stmt == stmts.len()
                    {
                        continue;
                    }
                    return false;
                }
                _ => return false,
            }
        }
        false
    }

    fn unwind(&mut self, mut reason: UnwindReason) -> Result<VmAction, EvalError> {
        while let Some(cont) = self.cont_stack.pop() {
            match cont {
                Cont::BlockExit {
                    block_expr_id,
                    breaker_id,
                } => {
                    if let Some(bid) = breaker_id {
                        self.heap.finish_breaker(bid);
                    }
                    match reason {
                        UnwindReason::LocalBreak { target_block, val }
                            if target_block == block_expr_id =>
                        {
                            return Ok(VmAction::Value(val));
                        }
                        UnwindReason::Breaker { id, val } if breaker_id == Some(id) => {
                            return Ok(VmAction::Value(val));
                        }
                        other => reason = other,
                    }
                }
                Cont::FnReturn {
                    func_code_id,
                    result_guard,
                    return_breaker,
                } => match reason {
                    UnwindReason::Return(val) => {
                        return self.finish_fn_return(
                            func_code_id,
                            result_guard,
                            return_breaker,
                            val,
                        );
                    }
                    UnwindReason::Breaker { id, val } if return_breaker == Some(id) => {
                        return self.finish_fn_return(
                            func_code_id,
                            result_guard,
                            return_breaker,
                            val,
                        );
                    }
                    other => {
                        if let Some(bid) = return_breaker {
                            self.heap.finish_breaker(bid);
                        }
                        let popped = self.call_stack.pop().expect("callee call frame present");
                        reason = match other {
                            UnwindReason::Error(err_obj) if !popped.code.is_internal => {
                                UnwindReason::Error(self.renumber_internal_error(err_obj))
                            }
                            other => other,
                        };
                    }
                },
                Cont::GuardCheckAfter {
                    after: GuardAfter::FnReturnDone { .. },
                } => {
                    let popped = self.call_stack.pop().expect("callee call frame present");
                    if !popped.code.is_internal
                        && let UnwindReason::Error(err_obj) = reason
                    {
                        reason = UnwindReason::Error(self.renumber_internal_error(err_obj));
                    }
                }
                Cont::MakeClassSuper {
                    after: MakeClassAfter::DefRun(st),
                    ..
                } => {
                    for cid in st.cells {
                        self.heap.settle_cell(cid);
                    }
                }
                Cont::TryCatch {
                    catch_slot,
                    handler,
                } => match reason {
                    UnwindReason::Error(err_obj) => {
                        let err_obj = self.renumber_internal_error(err_obj);
                        if let Some(slot) = catch_slot {
                            self.frame_mut().locals[slot as usize] =
                                LocalSlot::Val(Some(RuntimeValue::Error(err_obj)));
                        }
                        return Ok(VmAction::Eval(handler));
                    }
                    other => reason = other,
                },
                Cont::TryFinally { finally_block } => {
                    self.cont_stack.push(Cont::FinallyResume {
                        pending: FinallyPending::Unwind(reason),
                    });
                    return Ok(VmAction::Eval(finally_block));
                }
                _ => {}
            }
        }

        match reason {
            UnwindReason::Exit(code) => Err(EvalError::Exit(code)),
            UnwindReason::Error(err_obj) => match err_obj.to_runtime_error() {
                Some(re) => Err(EvalError::Runtime(re)),
                None => Err(EvalError::Thrown(err_obj)),
            },
            UnwindReason::Return(val)
            | UnwindReason::LocalBreak { val, .. }
            | UnwindReason::Breaker { val, .. } => Ok(VmAction::Value(val)),
        }
    }

    fn finish_fn_return(
        &mut self,
        func_code_id: FuncCodeId,
        result_guard: Option<(RuntimeValue, Span, bool)>,
        return_breaker: Option<BreakerId>,
        val: Option<RuntimeValue>,
    ) -> Result<VmAction, EvalError> {
        if let Some(bid) = return_breaker {
            self.heap.finish_breaker(bid);
        }

        // Check result guard / `result_opt` while the callee frame is still
        // innermost on `call_stack` so any raised error captures this
        // activation in its stack trace (matching JS `FunctionExec`).
        let (result_opt, body_span) = {
            let f = self.frame();
            (
                f.code.funcs[func_code_id.0 as usize].result_opt,
                stamp_span(
                    &f.code.funcs[func_code_id.0 as usize].body_span,
                    &f.code.source,
                ),
            )
        };

        if let Some((guard_val, guard_span, guard_opt)) = result_guard {
            match val {
                None => {
                    if guard_opt {
                        let _ = self.call_stack.pop().expect("callee call frame present");
                        self.maybe_collect_gc(None);
                        return Ok(VmAction::Value(None));
                    }
                    // Keep the callee frame on `call_stack` until `unwind()`
                    // pops it via `GuardCheckAfter { FnReturnDone }` so the
                    // captured error stack includes this activation.
                    self.cont_stack.push(Cont::GuardCheckAfter {
                        after: GuardAfter::FnReturnDone { val: None },
                    });
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidResult {}).with_span(guard_span),
                    ));
                }
                Some(v) => {
                    if let RuntimeValue::Class(ref cls) = guard_val {
                        if !cls.is_instance(&v) {
                            self.cont_stack.push(Cont::GuardCheckAfter {
                                after: GuardAfter::FnReturnDone { val: None },
                            });
                            return Err(EvalError::Runtime(
                                problem_err(Problem::NotAccepted {
                                    guard_name: Some(cls.name_wtf8()),
                                    class_name: v.class_name_wtf8(),
                                    span: None,
                                })
                                .with_span(guard_span),
                            ));
                        }
                        let _ = self.call_stack.pop().expect("callee call frame present");
                        self.maybe_collect_gc(Some(&v));
                        return Ok(VmAction::Value(Some(v)));
                    }
                    // `begin_guard_check` pushes `Cont::GuardCheckAfter { after: FnReturnDone }`
                    // before invoking `.assertAccepts()`, so whether the call
                    // succeeds, fails synchronously, or throws later, `unwind()`
                    // pops the callee frame exactly once.
                    return self.begin_guard_check(
                        guard_val,
                        v.clone(),
                        guard_span,
                        GuardAfter::FnReturnDone { val: Some(v) },
                    );
                }
            }
        } else if val.is_none() && !result_opt {
            self.cont_stack.push(Cont::GuardCheckAfter {
                after: GuardAfter::FnReturnDone { val: None },
            });
            return Err(EvalError::Runtime(
                problem_err(Problem::VoidUsed {
                    use_desc: Wtf8String::from("the result of this function"),
                })
                .with_span(body_span),
            ));
        }

        let _ = self.call_stack.pop().expect("callee call frame present");
        self.maybe_collect_gc(val.as_ref());
        Ok(VmAction::Value(val))
    }

    fn step_cont(&mut self, cont: Cont, val: Option<RuntimeValue>) -> Result<VmAction, EvalError> {
        match cont {
            Cont::Block {
                stmts_expr,
                mut next_stmt,
            } => {
                // Safe point for cycle-collecting GC at statement boundaries.
                self.maybe_collect_gc(None);

                let code = Rc::clone(&self.frame().code);
                let (stmts, result): (&[StmtId], Option<&CompiledBlockResult>) = match stmts_expr {
                    None => (&code.root_stmts, code.root_result.as_ref()),
                    Some(eid) => match &code.exprs[eid.0 as usize] {
                        CompiledExpr::Block { stmts, result, .. } => (stmts, result.as_ref()),
                        _ => unreachable!("Cont::Block points to CompiledExpr::Block"),
                    },
                };

                while next_stmt < stmts.len() {
                    let sid = stmts[next_stmt];
                    next_stmt += 1;
                    match &code.stmts[sid.0 as usize] {
                        CompiledStmt::Placeholder => unreachable!("placeholder stmt"),
                        CompiledStmt::FuncsRun { entries } => {
                            self.eval_funcs_run(entries)?;
                            if self.heap.should_gc() {
                                self.cont_stack.push(Cont::Block {
                                    stmts_expr,
                                    next_stmt,
                                });
                                self.maybe_collect_gc(None);
                                self.cont_stack.pop();
                            }
                            continue;
                        }
                        CompiledStmt::DefRun { entries, span } => {
                            let run_span = self.stamp(span);
                            self.cont_stack.push(Cont::Block {
                                stmts_expr,
                                next_stmt,
                            });
                            return self.start_def_run(sid, entries.len(), run_span);
                        }
                        CompiledStmt::MemberGuard { guard, mode } => {
                            let (gv, gspan) = self.eval_guard_ref(guard)?;
                            match mode {
                                MemberGuardMode::StoreLocal(slot) => {
                                    self.frame_mut().locals[*slot as usize] =
                                        LocalSlot::Val(Some(gv));
                                    continue;
                                }
                                MemberGuardMode::CheckCell {
                                    level_slot,
                                    check_span,
                                } => {
                                    let env = self
                                        .frame()
                                        .class_env
                                        .expect("MemberGuard inside constructor");
                                    let CaptureSlot::Cell(cid) =
                                        *self.read_level_slot(env, *level_slot)
                                    else {
                                        unreachable!("member level slot holds CellId");
                                    };
                                    if let Some(cur_val) = self.heap.cell(cid).value.clone() {
                                        let csp = self.stamp(check_span);
                                        self.cont_stack.push(Cont::Block {
                                            stmts_expr,
                                            next_stmt,
                                        });
                                        return self.begin_guard_check(
                                            gv,
                                            cur_val,
                                            csp,
                                            GuardAfter::MemberGuardDone,
                                        );
                                    }
                                    continue;
                                }
                                MemberGuardMode::InitCell {
                                    level_slot,
                                    check_span,
                                } => {
                                    let env = self
                                        .frame()
                                        .class_env
                                        .expect("MemberGuard inside constructor");
                                    let CaptureSlot::Cell(cid) =
                                        *self.read_level_slot(env, *level_slot)
                                    else {
                                        unreachable!("member level slot holds CellId");
                                    };
                                    let cur_val = self.heap.cell(cid).value.clone();
                                    if let (Some(v), Some(csp)) = (cur_val, check_span) {
                                        let stamped_csp = self.stamp(csp);
                                        self.cont_stack.push(Cont::Block {
                                            stmts_expr,
                                            next_stmt,
                                        });
                                        return self.begin_guard_check(
                                            gv.clone(),
                                            v,
                                            stamped_csp,
                                            GuardAfter::InitCellOnly {
                                                cid,
                                                guard: gv,
                                                guard_span: gspan,
                                            },
                                        );
                                    }
                                    self.heap.init_cell_guard(cid, gv, gspan);
                                    continue;
                                }
                                MemberGuardMode::StoreStaticGuard {
                                    is_helper,
                                    fn_idx,
                                    arg_idx,
                                    optional,
                                } => {
                                    let Some(ClassEnv::Static {
                                        receiver_cls_id,
                                        level_idx,
                                        ..
                                    }) = self.frame().class_env
                                    else {
                                        unreachable!("StoreStaticGuard inside static constructor");
                                    };
                                    if *is_helper {
                                        let fid =
                                            self.heap.user_class(receiver_cls_id).static_levels
                                                [level_idx as usize]
                                                .static_helper_ids
                                                [*fn_idx as usize];
                                        let f = self.heap.func_mut(fid);
                                        if let Some(aidx) = *arg_idx {
                                            f.arg_guards[aidx as usize] = Some((gv, gspan));
                                        } else {
                                            f.result_guard = Some((gv, gspan, *optional));
                                        }
                                    } else {
                                        let smg = &mut self
                                            .heap
                                            .user_class_mut(receiver_cls_id)
                                            .static_levels
                                            [level_idx as usize]
                                            .static_method_guards
                                            [*fn_idx as usize];
                                        if let Some(aidx) = *arg_idx {
                                            smg.arg_guards[aidx as usize] = Some((gv, gspan));
                                        } else {
                                            smg.result_guard = Some((gv, gspan, *optional));
                                        }
                                    }
                                    continue;
                                }
                            }
                        }
                        CompiledStmt::Const {
                            slot,
                            optional,
                            guard,
                            value,
                            value_span,
                            stmt_span,
                        } => {
                            let eval_guard = match guard {
                                Some(g) => Some(self.eval_guard_ref(g)?),
                                None => None,
                            };
                            self.cont_stack.push(Cont::Block {
                                stmts_expr,
                                next_stmt,
                            });
                            self.cont_stack.push(Cont::Const {
                                slot: *slot,
                                optional: *optional,
                                guard: eval_guard,
                                value_span: self.stamp(value_span),
                                stmt_span: self.stamp(stmt_span),
                            });
                            return Ok(VmAction::Eval(*value));
                        }
                        CompiledStmt::Let {
                            slot,
                            boxed,
                            guard,
                            value: None,
                            ..
                        } => {
                            let eval_guard = match guard {
                                Some(g) => Some(self.eval_guard_ref(g)?),
                                None => None,
                            };
                            if *boxed {
                                let cid = self.heap.alloc_cell(None, eval_guard);
                                self.frame_mut().locals[*slot as usize] = LocalSlot::Cell(cid);
                            } else {
                                self.frame_mut().locals[*slot as usize] = LocalSlot::Val(None);
                            }
                            continue;
                        }
                        CompiledStmt::Let {
                            slot,
                            optional,
                            boxed,
                            guard,
                            value: Some(init),
                            value_span,
                            stmt_span,
                        } => {
                            let eval_guard = match guard {
                                Some(g) => Some(self.eval_guard_ref(g)?),
                                None => None,
                            };
                            self.cont_stack.push(Cont::Block {
                                stmts_expr,
                                next_stmt,
                            });
                            self.cont_stack.push(Cont::Let {
                                slot: *slot,
                                optional: *optional,
                                boxed: *boxed,
                                guard: eval_guard,
                                value_span: self
                                    .stamp(value_span.as_ref().expect("let init value_span")),
                                stmt_span: self.stamp(stmt_span),
                            });
                            return Ok(VmAction::Eval(*init));
                        }
                        CompiledStmt::Assign {
                            target,
                            name,
                            name_span,
                            optional,
                            op,
                            value,
                            value_span,
                            span,
                            member_kind,
                            guard_mode,
                        } => {
                            let pending_guard = match guard_mode {
                                AssignGuardMode::Normal => PendingAssignGuard::UseCellGuard,
                                AssignGuardMode::PendingGuardedArg => {
                                    PendingAssignGuard::SkipCellGuard
                                }
                                AssignGuardMode::CheckedConstInit { guard, check_span } => {
                                    let (gv, _) = self.eval_guard_ref(guard)?;
                                    PendingAssignGuard::CheckedConst {
                                        guard: gv,
                                        check_span: self.stamp(check_span),
                                    }
                                }
                                AssignGuardMode::InitGuardedCell { guard, check_span } => {
                                    let (gv, gspan) = self.eval_guard_ref(guard)?;
                                    PendingAssignGuard::InitCell {
                                        guard: gv,
                                        guard_span: gspan,
                                        check_span: self.stamp(check_span),
                                    }
                                }
                                AssignGuardMode::SlotChecked {
                                    guard_slot,
                                    check_span,
                                } => {
                                    let LocalSlot::Val(Some(gv)) =
                                        &self.frame().locals[*guard_slot as usize]
                                    else {
                                        unreachable!("pre-evaluated const member guard present");
                                    };
                                    PendingAssignGuard::CheckedConst {
                                        guard: gv.clone(),
                                        check_span: self.stamp(check_span),
                                    }
                                }
                            };
                            let lhs_val = if op.is_some() {
                                let loc = match *target {
                                    AssignTarget::TopLevelCell(cid) => VarLoc::TopLevelCell(cid),
                                    AssignTarget::LocalVal(s) => VarLoc::LocalVal(s),
                                    AssignTarget::LocalCell(s) => VarLoc::LocalCell(s),
                                    AssignTarget::CaptureCell(i) => VarLoc::CaptureCell(i),
                                    AssignTarget::ClassCaptureCell(i) => {
                                        VarLoc::ClassCaptureCell(i)
                                    }
                                    AssignTarget::LevelCell(s) => VarLoc::LevelCell(s),
                                    AssignTarget::Unbound => VarLoc::Unbound,
                                };
                                let cur = self.read_var_loc(loc, name, name_span)?;
                                let v =
                                    require_val(cur, "a method argument", &self.stamp(name_span))?;
                                Some(v)
                            } else {
                                None
                            };
                            self.cont_stack.push(Cont::Block {
                                stmts_expr,
                                next_stmt,
                            });
                            self.cont_stack.push(Cont::Assign {
                                target: *target,
                                name: name.clone(),
                                name_span: self.stamp(name_span),
                                optional: *optional,
                                op: *op,
                                lhs_val,
                                value_span: self.stamp(value_span),
                                stmt_span: self.stamp(span),
                                member_kind: *member_kind,
                                guard_mode: pending_guard,
                            });
                            return Ok(VmAction::Eval(*value));
                        }
                        CompiledStmt::Expr(eid) => {
                            self.cont_stack.push(Cont::Block {
                                stmts_expr,
                                next_stmt,
                            });
                            return Ok(VmAction::Eval(*eid));
                        }
                    }
                }

                if let Some(res) = result {
                    // For `CompiledExpr::Block`, any non-optional `Cont::BlockResult`
                    // was already pushed outside `Cont::BlockExit` so breaking out
                    // with `void` is checked with `"the result of this block"`.
                    if stmts_expr.is_none() && !res.optional {
                        self.cont_stack.push(Cont::BlockResult {
                            optional: false,
                            expr_span: self.stamp(&res.expr_span),
                        });
                    }
                    Ok(VmAction::Eval(res.expr))
                } else {
                    Ok(VmAction::Value(None))
                }
            }
            Cont::BlockExit { breaker_id, .. } => {
                if let Some(bid) = breaker_id {
                    self.heap.finish_breaker(bid);
                }
                Ok(VmAction::Value(val))
            }
            Cont::Loop { body } => {
                self.maybe_collect_gc(None);
                self.cont_stack.push(Cont::Loop { body });
                Ok(VmAction::Eval(body))
            }
            Cont::TryCatch { .. } => Ok(VmAction::Value(val)),
            Cont::TryFinally { finally_block } => {
                self.cont_stack.push(Cont::FinallyResume {
                    pending: FinallyPending::Normal(val),
                });
                Ok(VmAction::Eval(finally_block))
            }
            Cont::FinallyResume { pending } => match pending {
                FinallyPending::Normal(v) => Ok(VmAction::Value(v)),
                FinallyPending::Unwind(reason) => self.unwind(reason),
            },
            Cont::ThrowProblem {
                expr_id,
                problem_span,
                span,
            } => {
                let pv = require_val(val, "the problem of a `throw`", &problem_span)?;
                let code = Rc::clone(&self.frame().code);
                let CompiledExpr::Throw { keywords, .. } = &code.exprs[expr_id.0 as usize] else {
                    unreachable!("Cont::ThrowProblem points to CompiledExpr::Throw");
                };
                let braced = keywords.is_some();
                if !braced && let RuntimeValue::Error(ref err_obj) = pv {
                    return self.unwind(UnwindReason::Error(Arc::clone(err_obj)));
                }
                if !matches!(
                    pv,
                    RuntimeValue::Data(Value::Pickle(_)) | RuntimeValue::RuntimePickle(_)
                ) {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::ThrowWrongValue {
                            class_name: Wtf8String::from(pv.class_name().as_ref()),
                            braced,
                        })
                        .with_span(problem_span),
                    ));
                }
                if let Some(kws) = keywords
                    && !kws.is_empty()
                {
                    let first = &kws[0];
                    let val_span = self.stamp(&first.value_span);
                    self.cont_stack.push(Cont::ThrowKeywords {
                        expr_id,
                        problem: pv,
                        next_kw: 1,
                        cur_key: first.key.clone(),
                        cur_optional: first.optional,
                        cur_val_span: val_span,
                        collected: BTreeMap::new(),
                        span,
                    });
                    return Ok(VmAction::Eval(first.value));
                }
                let stack = ErrorStack::Raw(self.capture_stack(Some(span), Vec::new()));
                let err_obj = self.make_error_object(pv, None, stack);
                self.unwind(UnwindReason::Error(err_obj))
            }
            Cont::ThrowKeywords {
                expr_id,
                problem,
                next_kw,
                cur_key,
                cur_optional,
                cur_val_span,
                mut collected,
                span,
            } => {
                if cur_optional {
                    if let Some(v) = val {
                        collected.insert(cur_key, v);
                    }
                } else {
                    let v = require_val(val, "a method argument", &cur_val_span)?;
                    collected.insert(cur_key, v);
                }
                let code = Rc::clone(&self.frame().code);
                let CompiledExpr::Throw {
                    keywords: Some(kws),
                    ..
                } = &code.exprs[expr_id.0 as usize]
                else {
                    unreachable!("Cont::ThrowKeywords points to braced CompiledExpr::Throw");
                };
                if next_kw < kws.len() {
                    let kw = &kws[next_kw];
                    let val_span = self.stamp(&kw.value_span);
                    self.cont_stack.push(Cont::ThrowKeywords {
                        expr_id,
                        problem,
                        next_kw: next_kw + 1,
                        cur_key: kw.key.clone(),
                        cur_optional: kw.optional,
                        cur_val_span: val_span,
                        collected,
                        span,
                    });
                    return Ok(VmAction::Eval(kw.value));
                }
                let unknown: Vec<Wtf8String> = collected
                    .keys()
                    .filter(|k| !matches!(k.as_str(), Some("cause" | "stack")))
                    .cloned()
                    .collect();
                if !unknown.is_empty() {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::ThrowKeywordUnknown { keys: unknown }).with_span(span),
                    ));
                }
                let mut cause: Option<Arc<ErrorObject>> = None;
                let mut stack: Option<ErrorStack> = None;
                for (key, kw_val) in &collected {
                    match key.as_str() {
                        Some("cause") => {
                            let RuntimeValue::Error(e) = kw_val else {
                                return Err(EvalError::Runtime(
                                    problem_err(Problem::ThrowCauseNotError {
                                        class_name: Wtf8String::from(kw_val.class_name().as_ref()),
                                    })
                                    .with_span(span),
                                ));
                            };
                            cause = Some(Arc::clone(e));
                        }
                        Some("stack") => {
                            if !matches!(
                                kw_val,
                                RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)
                            ) {
                                return Err(EvalError::Runtime(
                                    problem_err(Problem::ThrowStackNotArray {
                                        class_name: Wtf8String::from(kw_val.class_name().as_ref()),
                                    })
                                    .with_span(span),
                                ));
                            }
                            match validate_stack_array(kw_val) {
                                Ok(arr) => stack = Some(ErrorStack::Value(arr)),
                                Err(why) => {
                                    return Err(EvalError::Runtime(
                                        problem_err(Problem::ThrowStackNotWellFormed {
                                            why: Wtf8String::from(why),
                                        })
                                        .with_span(span),
                                    ));
                                }
                            }
                        }
                        _ => unreachable!("every keyword was checked above"),
                    }
                }
                let final_stack = stack
                    .unwrap_or_else(|| ErrorStack::Raw(self.capture_stack(Some(span), Vec::new())));
                let err_obj = self.make_error_object(problem, cause, final_stack);
                self.unwind(UnwindReason::Error(err_obj))
            }
            Cont::LocalBreak {
                target_block,
                optional,
                expr_span,
                ..
            } => {
                if val.is_none() && !optional {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the value of a `break` or `return`"),
                        })
                        .with_span(expr_span),
                    ));
                }
                self.unwind(UnwindReason::LocalBreak { target_block, val })
            }
            Cont::BlockResult {
                optional,
                expr_span,
            } => {
                if val.is_none() && !optional {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the result of this block"),
                        })
                        .with_span(expr_span),
                    ));
                }
                Ok(VmAction::Value(val))
            }
            Cont::Const {
                slot,
                optional,
                guard,
                value_span,
                ..
            } => {
                if val.is_none() && !optional {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the value of a `const`"),
                        })
                        .with_span(value_span),
                    ));
                }
                if let (Some((gv, gspan)), Some(v)) = (guard, val.clone()) {
                    return self.begin_guard_check(
                        gv,
                        v,
                        gspan,
                        GuardAfter::ConstStore { slot, val },
                    );
                }
                self.frame_mut().locals[slot as usize] = LocalSlot::Val(val);
                Ok(VmAction::Value(None))
            }
            Cont::Let {
                slot,
                optional,
                boxed,
                guard,
                value_span,
                ..
            } => {
                if val.is_none() && !optional {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the value of a `let`"),
                        })
                        .with_span(value_span),
                    ));
                }
                if let (Some((gv, gspan)), Some(v)) = (guard.clone(), val.clone()) {
                    return self.begin_guard_check(
                        gv,
                        v,
                        gspan,
                        GuardAfter::LetStore {
                            slot,
                            boxed,
                            guard,
                            val,
                        },
                    );
                }
                if boxed {
                    let cid = self.heap.alloc_cell(val, guard);
                    self.frame_mut().locals[slot as usize] = LocalSlot::Cell(cid);
                } else {
                    self.frame_mut().locals[slot as usize] = LocalSlot::Val(val);
                }
                Ok(VmAction::Value(None))
            }
            Cont::Assign {
                target,
                name,
                name_span,
                optional,
                op,
                lhs_val,
                value_span,
                stmt_span,
                member_kind,
                guard_mode,
            } => {
                let void_desc = match member_kind {
                    MemberVarKind::Instance => "the value of an instance variable",
                    MemberVarKind::Static => "the value of a static variable",
                    MemberVarKind::Local => "the value of an assignment",
                };
                let new_val = if let Some(compound) = op {
                    let rhs = require_val(val, "a method argument", &value_span)?;
                    let cur = lhs_val.expect("compound lhs saved");
                    let bin_op = compound.to_binary_op();
                    let infix_name = binary_op_infix_name(bin_op);
                    if let RuntimeValue::UserObject(ref oh) = cur {
                        self.cont_stack.push(Cont::AssignCompoundResult {
                            target,
                            name,
                            name_span,
                            stmt_span: stmt_span.clone(),
                            member_kind,
                            guard_mode,
                        });
                        let op_name = binary_op_method_name(bin_op)
                            .expect("compound op is user-definable binary op");
                        return self.dispatch_user_object_binary_op(
                            oh.clone(),
                            infix_name,
                            op_name,
                            rhs,
                            stmt_span,
                        );
                    }
                    if let RuntimeValue::Class(ClassObject::UserClass(ref uh)) = cur {
                        self.cont_stack.push(Cont::AssignCompoundResult {
                            target,
                            name,
                            name_span,
                            stmt_span: stmt_span.clone(),
                            member_kind,
                            guard_mode,
                        });
                        let op_name = binary_op_method_name(bin_op)
                            .expect("compound op is user-definable binary op");
                        return self.dispatch_user_class_binary_op(
                            uh.clone(),
                            infix_name,
                            op_name,
                            rhs,
                            stmt_span,
                        );
                    }
                    let res = eval_binary(bin_op, &cur, &rhs).map_err(|e| {
                        self.with_builtin_frame(
                            EvalError::Runtime(e.with_span(stmt_span.clone())),
                            infix_name,
                            "core:base",
                        )
                    })?;
                    let v = res.ok_or_else(|| {
                        EvalError::Runtime(
                            problem_err(Problem::VoidUsed {
                                use_desc: Wtf8String::from(void_desc),
                            })
                            .with_span(stmt_span.clone()),
                        )
                    })?;
                    Some(v)
                } else {
                    if val.is_none() && !optional {
                        return Err(EvalError::Runtime(
                            problem_err(Problem::VoidUsed {
                                use_desc: Wtf8String::from(void_desc),
                            })
                            .with_span(value_span),
                        ));
                    }
                    val
                };

                self.finish_assign_store(target, name, name_span, new_val, stmt_span, guard_mode)
            }
            Cont::AssignCompoundResult {
                target,
                name,
                name_span,
                stmt_span,
                member_kind,
                guard_mode,
            } => {
                let void_desc = match member_kind {
                    MemberVarKind::Instance => "the value of an instance variable",
                    MemberVarKind::Static => "the value of a static variable",
                    MemberVarKind::Local => "the value of an assignment",
                };
                let v = require_val(val, void_desc, &stmt_span)?;
                self.finish_assign_store(target, name, name_span, Some(v), stmt_span, guard_mode)
            }
            Cont::GuardCheckAfter { after } => self.finish_guard_after(after),
            Cont::GuardEval(ge) => self.resume_guard_eval(*ge, val),
            Cont::CoercionAfterOpAs {
                val: orig_val,
                target_cls,
                err_span,
                after,
            } => match val {
                None => self.start_coercion_from(orig_val, target_cls, err_span, *after),
                Some(res) => {
                    if !target_cls.is_instance(&res) {
                        return Err(self.with_builtin_frame(
                            EvalError::Runtime(
                                problem_err(Problem::AsWrongResult {
                                    method_name: Wtf8String::from("op as"),
                                    to_class_name: target_cls.name_wtf8(),
                                    class_name: res.class_name_wtf8(),
                                })
                                .with_span(err_span),
                            ),
                            "infix as",
                            "core:base",
                        ));
                    }
                    self.finish_coercion_after(res, *after)
                }
            },
            Cont::CoercionAfterOpAsFrom {
                from_class_name,
                target_cls,
                err_span,
                after,
            } => match val {
                None => Err(self.with_builtin_frame(
                    EvalError::Runtime(
                        problem_err(Problem::NotConvertible {
                            class_name: from_class_name,
                            to_class_name: target_cls.name_wtf8(),
                        })
                        .with_span(err_span),
                    ),
                    "infix as",
                    "core:base",
                )),
                Some(res) => {
                    if !target_cls.is_instance(&res) {
                        return Err(self.with_builtin_frame(
                            EvalError::Runtime(
                                problem_err(Problem::AsWrongResult {
                                    method_name: Wtf8String::from("op as from"),
                                    to_class_name: target_cls.name_wtf8(),
                                    class_name: res.class_name_wtf8(),
                                })
                                .with_span(err_span),
                            ),
                            "infix as",
                            "core:base",
                        ));
                    }
                    self.finish_coercion_after(res, *after)
                }
            },
            Cont::MakeClassSuper {
                class_code_id,
                super_span,
                after,
            } => self.finish_make_class(class_code_id, val, super_span, after),
            Cont::RunStaticCtors(batch) => self.advance_static_ctors(batch),
            Cont::StaticRefTarget {
                name,
                stands_in,
                this_val,
            } => self.eval_static_ref_target(val, &name, stands_in, this_val),
            Cont::FinishConstruct { obj, .. } => {
                self.heap.user_object_mut(obj.id).ready = true;
                Ok(VmAction::Value(Some(RuntimeValue::UserObject(obj))))
            }
            Cont::Unary { op, span } => {
                let v = require_val(val, "the receiver of a method call", &span)?;
                let op_name = match op {
                    UnaryOp::Pos => "op +",
                    UnaryOp::Neg => "op -",
                    UnaryOp::Not => "op !",
                    UnaryOp::BitNot => "op ~",
                };
                if let RuntimeValue::UserObject(ref oh) = v {
                    return self.dispatch_user_object_op(oh.clone(), op_name, Vec::new(), span);
                }
                if let RuntimeValue::Class(ClassObject::UserClass(ref uh)) = v {
                    return self.dispatch_user_class_op(uh.clone(), op_name, Vec::new(), span);
                }
                let out = eval_unary(op, &v).map_err(|e| {
                    let is_missing = is_missing_method_problem(&e, false);
                    let err = EvalError::Runtime(e.with_span(span));
                    if is_missing {
                        err
                    } else {
                        self.with_builtin_frame(err, op_name, "core:base")
                    }
                })?;
                Ok(VmAction::Value(Some(out)))
            }
            Cont::BinaryLeft {
                op,
                left_span,
                right,
                right_span,
                span,
            } => {
                let lv = require_val(val, "a method argument", &left_span)?;
                self.cont_stack.push(Cont::BinaryRight {
                    op,
                    left_val: lv,
                    right_span,
                    span,
                });
                Ok(VmAction::Eval(right))
            }
            Cont::BinaryRight {
                op,
                left_val,
                right_span,
                span,
            } => {
                let rv = require_val(val, "a method argument", &right_span)?;
                let infix_name = binary_op_infix_name(op);
                if op == BinaryOp::As {
                    let RuntimeValue::Class(ref target_cls) = rv else {
                        let out = eval_as(&left_val, &rv).map_err(|e| {
                            self.with_builtin_frame(
                                EvalError::Runtime(e.with_span(span)),
                                "infix as",
                                "core:base",
                            )
                        })?;
                        return Ok(VmAction::Value(Some(out)));
                    };
                    return self.start_coercion(
                        left_val,
                        target_cls.clone(),
                        span,
                        CoercionAfter::Return,
                    );
                }
                if let RuntimeValue::UserObject(ref oh) = left_val
                    && let Some(op_name) = binary_op_method_name(op)
                {
                    return self.dispatch_user_object_binary_op(
                        oh.clone(),
                        infix_name,
                        op_name,
                        rv,
                        span,
                    );
                }
                if let RuntimeValue::Class(ClassObject::UserClass(ref uh)) = left_val
                    && let Some(op_name) = binary_op_method_name(op)
                {
                    return self.dispatch_user_class_binary_op(
                        uh.clone(),
                        infix_name,
                        op_name,
                        rv,
                        span,
                    );
                }
                let out = eval_binary(op, &left_val, &rv).map_err(|e| {
                    self.with_builtin_frame(
                        EvalError::Runtime(e.with_span(span)),
                        infix_name,
                        "core:base",
                    )
                })?;
                Ok(VmAction::Value(out))
            }
            Cont::LogicalLeft {
                is_and,
                left_span,
                right,
                right_span,
            } => {
                let b = require_bool(val, "if test", "an if test", &left_span)?;
                if is_and && !b {
                    return Ok(VmAction::Value(Some(RuntimeValue::Data(Value::Boolean(
                        false,
                    )))));
                }
                if !is_and && b {
                    return Ok(VmAction::Value(Some(RuntimeValue::Data(Value::Boolean(
                        true,
                    )))));
                }
                self.cont_stack.push(Cont::LogicalRight { right_span });
                Ok(VmAction::Eval(right))
            }
            Cont::LogicalRight { right_span } => {
                let b = require_bool(val, "if test", "an if test", &right_span)?;
                Ok(VmAction::Value(Some(RuntimeValue::Data(Value::Boolean(b)))))
            }
            Cont::VoidWrangler { expr_id, next_idx } => {
                if val.is_some() {
                    return Ok(VmAction::Value(val));
                }
                let code = Rc::clone(&self.frame().code);
                let CompiledExpr::VoidWrangler { operands } = &code.exprs[expr_id.0 as usize]
                else {
                    unreachable!();
                };
                let next_expr = operands[next_idx];
                if next_idx + 1 < operands.len() {
                    self.cont_stack.push(Cont::VoidWrangler {
                        expr_id,
                        next_idx: next_idx + 1,
                    });
                }
                Ok(VmAction::Eval(next_expr))
            }
            Cont::IsPresent => Ok(VmAction::Value(Some(RuntimeValue::Data(Value::Boolean(
                val.is_some(),
            ))))),
            Cont::IfTest {
                test_span,
                then_branch,
                else_branch,
                ..
            } => {
                let cond = require_bool(val, "if test", "an if test", &test_span)?;
                if cond {
                    Ok(VmAction::Eval(then_branch))
                } else if let Some(eb) = else_branch {
                    Ok(VmAction::Eval(eb))
                } else {
                    Ok(VmAction::Value(None))
                }
            }
            Cont::Get { name, span } => {
                let recv = require_val(val, "the receiver of a getter call", &span)?;
                if let RuntimeValue::UserObject(ref oh) = recv
                    && !matches!(name.as_str(), Some("class" | "iota"))
                {
                    let mut get_buf = Wtf8Buf::new();
                    get_buf.push_str("get ");
                    get_buf.push_wtf8(&name);
                    let get_name = get_buf.into_string();
                    return self.dispatch_user_object_method(
                        oh.clone(),
                        get_name,
                        Vec::new(),
                        BTreeMap::new(),
                        span,
                    );
                }
                if let RuntimeValue::Class(ClassObject::UserClass(ref uh)) = recv
                    && !matches!(
                        name.as_str(),
                        Some("class" | "iota" | "name" | "superclass")
                    )
                {
                    let mut get_buf = Wtf8Buf::new();
                    get_buf.push_str("get ");
                    get_buf.push_wtf8(&name);
                    let get_name = get_buf.into_string();
                    return self.dispatch_user_class_method(
                        uh.clone(),
                        get_name,
                        Vec::new(),
                        BTreeMap::new(),
                        span,
                    );
                }
                let out = eval_getter(&recv, &name).map_err(|e| attach_span_stamped(e, &span))?;
                Ok(VmAction::Value(out))
            }
            Cont::CallTarget {
                expr_id,
                method_name,
                is_escape_call,
                span,
            } => {
                let use_desc = receiver_use_desc(method_name.as_ref());
                let recv = require_val(val, use_desc, &span)?;
                let kind = match method_name {
                    Some(name) => CallKind::Method {
                        name,
                        is_escape_call,
                    },
                    None => CallKind::Direct,
                };
                self.start_call_args(expr_id, Some(recv), kind, span)
            }
            Cont::MessageNameComputed {
                expr_id,
                name_span,
                span,
            } => {
                let name_val = require_val(val, "a method argument", &name_span)?;
                self.start_call_args(
                    expr_id,
                    None,
                    CallKind::MessageLiteralComputed { name_val },
                    span,
                )
            }
            Cont::CallArgs {
                expr_id,
                receiver,
                kind,
                next_arg,
                wait,
                mut acc,
                span,
            } => {
                let code = Rc::clone(&self.frame().code);
                let args_span = self.stamp(call_args_span_of(&code, expr_id));
                let is_dynamic =
                    acc.is_dynamic || matches!(kind, CallKind::MessageLiteralComputed { .. });
                let arg_use = if is_dynamic {
                    "a method argument"
                } else {
                    match &kind {
                        CallKind::Direct | CallKind::SuperConstruct => "a call argument",
                        CallKind::Method {
                            is_escape_call: true,
                            ..
                        } => "the value of a `break` or `return`",
                        CallKind::Method {
                            name: m,
                            is_escape_call: false,
                        }
                        | CallKind::SuperMethod { name: m, .. } => arg_use_desc(Some(m)),
                        CallKind::MessageLiteral { .. }
                        | CallKind::MessageLiteralComputed { .. } => "a message argument",
                    }
                };
                let kw_use = if is_dynamic {
                    "a method argument"
                } else {
                    "a keyword argument"
                };
                match wait {
                    CallArgWait::Positional(arg_span) => {
                        let v = require_val(val, arg_use, &arg_span)?;
                        acc.pos_builder.push(v).map_err(|e| {
                            self.with_builtin_frame(
                                EvalError::Runtime(e.with_span(args_span)),
                                "concat",
                                "core:base",
                            )
                        })?;
                    }
                    CallArgWait::OptionalPositional => {
                        if let Some(v) = val {
                            acc.pos_builder.push(v).map_err(|e| {
                                self.with_builtin_frame(
                                    EvalError::Runtime(e.with_span(args_span)),
                                    "concat",
                                    "core:base",
                                )
                            })?;
                        }
                    }
                    CallArgWait::Spread { expr_span } => {
                        let v = require_val(val, arg_use, &expr_span)?;
                        return self.start_coercion(
                            v,
                            ClassObject::Class(BuiltinClass::Array),
                            expr_span.clone(),
                            CoercionAfter::CallPosSpread {
                                expr_id,
                                receiver,
                                kind,
                                next_arg,
                                expr_span,
                                acc,
                                span,
                            },
                        );
                    }
                    CallArgWait::KeywordComputedKey {
                        key_span,
                        val_expr,
                        val_span,
                        optional,
                    } => {
                        let kv = require_val(val, arg_use, &key_span)?;
                        self.cont_stack.push(Cont::CallArgs {
                            expr_id,
                            receiver,
                            kind,
                            next_arg,
                            wait: CallArgWait::KeywordVal {
                                key: PendingRecordKey::Computed(kv),
                                val_span,
                                optional,
                            },
                            acc,
                            span,
                        });
                        return Ok(VmAction::Eval(val_expr));
                    }
                    CallArgWait::KeywordVal {
                        key,
                        val_span,
                        optional,
                    } => {
                        if optional {
                            let call_span = self.stamp(
                                &call_kw_steps_of(&code, expr_id)[acc.kw_step_idx].call_span,
                            );
                            acc.kw_builder
                                .add_optional(key, val, &call_span)
                                .map_err(|e| self.with_builtin_frame(e, "with", "core:base"))?;
                            acc.kw_step_idx += 1;
                        } else {
                            let v = require_val(val, kw_use, &val_span)?;
                            acc.kw_pending_pairs.push((key, v));
                        }
                    }
                    CallArgWait::KeywordSpread { expr_span } => {
                        let v = require_val(val, arg_use, &expr_span)?;
                        return self.start_coercion(
                            v,
                            ClassObject::Class(BuiltinClass::Record),
                            expr_span,
                            CoercionAfter::CallKwSpread {
                                expr_id,
                                receiver,
                                kind,
                                next_arg,
                                acc,
                                span,
                            },
                        );
                    }
                }
                self.advance_call_args(expr_id, receiver, kind, next_arg, acc, span)
            }
            Cont::ApplyMessageTarget {
                message,
                message_span,
                span,
            } => {
                let recv = require_val(val, "the receiver of an applied message", &span)?;
                self.cont_stack.push(Cont::ApplyMessageMsg {
                    receiver: recv,
                    message_span,
                    span,
                });
                Ok(VmAction::Eval(message))
            }
            Cont::ApplyMessageMsg {
                receiver,
                message_span,
                span,
            } => {
                let msg_val = require_val(val, "a message to apply", &message_span)?;
                let (msg_name, pos_args, keywords) = match &msg_val {
                    RuntimeValue::Data(Value::Message(m)) => {
                        let args = m
                            .args()
                            .items()
                            .filter_map(|it| match it {
                                flan_data_model::ArrayItem::Value { value, .. } => {
                                    Some(RuntimeValue::Data(value.clone()))
                                }
                                _ => None,
                            })
                            .collect();
                        let kw = m
                            .keywords()
                            .iter()
                            .map(|(k, v)| (k.clone(), RuntimeValue::Data(v.clone())))
                            .collect();
                        (m.name().clone(), args, kw)
                    }
                    RuntimeValue::RuntimeMessage(m) => {
                        (m.name.clone(), m.args_vec(), m.keywords_map())
                    }
                    other => {
                        return Err(EvalError::Runtime(
                            problem_err(Problem::PartWrongClass {
                                part: Wtf8String::from("message to apply"),
                                expected: vec![Wtf8String::from("Message")],
                                class_name: Wtf8String::from(other.class_name().as_ref()),
                            })
                            .with_span(message_span),
                        ));
                    }
                };
                self.dispatch_call(receiver, Some(msg_name), pos_args, keywords, span)
            }
            Cont::IndexTarget {
                key,
                key_span,
                span,
            } => {
                let recv = require_val(val, "the receiver of a bracket form", &span)?;
                self.cont_stack.push(Cont::IndexKey {
                    receiver: recv,
                    key_span,
                    span,
                });
                Ok(VmAction::Eval(key))
            }
            Cont::IndexKey {
                receiver,
                key_span,
                span,
            } => {
                let kv = require_val(val, "a bracket key", &key_span)?;
                if let RuntimeValue::UserObject(ref oh) = receiver {
                    return self.dispatch_user_object_op(oh.clone(), "op []", vec![kv], span);
                }
                if let RuntimeValue::Class(ClassObject::UserClass(ref uh)) = receiver {
                    return self.dispatch_user_class_op(uh.clone(), "op []", vec![kv], span);
                }
                let out = eval_index(&receiver, &kv).map_err(|e| {
                    let is_missing = is_missing_method_problem(&e, false);
                    let err = EvalError::Runtime(e.with_span(span));
                    if is_missing {
                        err
                    } else {
                        self.with_builtin_frame(err, "op []", "core:base")
                    }
                })?;
                Ok(VmAction::Value(out))
            }
            Cont::Array {
                expr_id,
                step_idx,
                item_idx,
                cur_kind,
                mut pending,
                builder,
                span,
            } => {
                match cur_kind {
                    ArrayCurKind::Element(e_span) => {
                        let v = require_val(val, "a method argument", &e_span)?;
                        pending.push(ArrayPendingPart::Elem(v));
                    }
                    ArrayCurKind::Optional => {
                        if let Some(v) = val {
                            pending.push(ArrayPendingPart::Elem(v));
                        }
                    }
                    ArrayCurKind::HoleCount {
                        count_span,
                        hole_span,
                    } => {
                        let cv = require_val(val, "a method argument", &count_span)?;
                        let n = match cv {
                            RuntimeValue::Data(Value::Int(ref k)) => {
                                if k.sign() == Sign::Minus {
                                    return Err(self.with_builtin_frame(
                                        EvalError::Runtime(
                                            problem_err(Problem::ArgNegative {
                                                callee: Wtf8String::from("method"),
                                                name: Wtf8String::from("emptyArray"),
                                                index: BigInt::from(1),
                                                value: k.as_bigint().clone(),
                                            })
                                            .with_span(hole_span),
                                        ),
                                        "emptyArray",
                                        "core:base",
                                    ));
                                }
                                let max_len = BigInt::from(flan_data_model::MAX_ARRAY_LENGTH);
                                if k.as_bigint() > &max_len {
                                    return Err(self.with_builtin_frame(
                                        EvalError::Runtime(
                                            RuntimeError::array_too_long().with_span(hole_span),
                                        ),
                                        "emptyArray",
                                        "core:base",
                                    ));
                                }
                                usize::try_from(k.as_bigint()).expect("fits in MAX_ARRAY_LENGTH")
                            }
                            other => {
                                return Err(self.with_builtin_frame(
                                    EvalError::Runtime(
                                        problem_err(Problem::ArgWrongClass {
                                            callee: Wtf8String::from("method"),
                                            name: Wtf8String::from("emptyArray"),
                                            index: BigInt::from(1),
                                            expected: vec![Wtf8String::from("Int")],
                                            class_name: Wtf8String::from(
                                                other.class_name().as_ref(),
                                            ),
                                        })
                                        .with_span(hole_span),
                                    ),
                                    "emptyArray",
                                    "core:base",
                                ));
                            }
                        };
                        pending.push(ArrayPendingPart::Holes(n));
                    }
                    ArrayCurKind::Spread { expr_span } => {
                        let v = require_val(val, "a method argument", &expr_span)?;
                        return self.start_coercion(
                            v,
                            ClassObject::Class(BuiltinClass::Array),
                            expr_span,
                            CoercionAfter::ArraySpread {
                                expr_id,
                                step_idx,
                                item_idx,
                                pending,
                                builder,
                                span,
                            },
                        );
                    }
                    ArrayCurKind::IndexedPairIdx {
                        index_span,
                        val_expr,
                        val_span,
                    } => {
                        let iv = require_val(val, "a method argument", &index_span)?;
                        self.cont_stack.push(Cont::Array {
                            expr_id,
                            step_idx,
                            item_idx,
                            cur_kind: ArrayCurKind::IndexedPairVal {
                                index: iv,
                                val_span,
                            },
                            pending,
                            builder,
                            span,
                        });
                        return Ok(VmAction::Eval(val_expr));
                    }
                    ArrayCurKind::IndexedPairVal { index, val_span } => {
                        let v = require_val(val, "a method argument", &val_span)?;
                        pending.push(ArrayPendingPart::IndexedPair { index, val: v });
                    }
                    ArrayCurKind::IndexedOptIdx {
                        index_span,
                        val_expr,
                    } => {
                        let iv = require_val(val, "a method argument", &index_span)?;
                        self.cont_stack.push(Cont::Array {
                            expr_id,
                            step_idx,
                            item_idx,
                            cur_kind: ArrayCurKind::IndexedOptVal { index: iv },
                            pending,
                            builder,
                            span,
                        });
                        return Ok(VmAction::Eval(val_expr));
                    }
                    ArrayCurKind::IndexedOptVal { index } => {
                        pending.push(ArrayPendingPart::IndexedOpt { index, val });
                    }
                    ArrayCurKind::IndexedHoleIdx { index_span } => {
                        let iv = require_val(val, "a method argument", &index_span)?;
                        pending.push(ArrayPendingPart::IndexedHole { index: iv });
                    }
                }
                self.advance_array(expr_id, step_idx, item_idx, pending, builder, span)
            }
            Cont::Record {
                expr_id,
                state,
                mut acc,
                span,
            } => match state {
                RecordCurState::PairKey {
                    key_span,
                    val_expr,
                    val_span,
                } => {
                    let kv = require_val(val, "a method argument", &key_span)?;
                    self.cont_stack.push(Cont::Record {
                        expr_id,
                        state: RecordCurState::PairVal {
                            key: PendingRecordKey::Computed(kv),
                            val_span,
                        },
                        acc,
                        span,
                    });
                    Ok(VmAction::Eval(val_expr))
                }
                RecordCurState::PairVal { key, val_span } => {
                    let v = require_val(val, "a method argument", &val_span)?;
                    acc.pending_pairs.push((key, v));
                    self.advance_record(expr_id, acc, span)
                }
                RecordCurState::RemovalKey { key_span } => {
                    let kv = require_val(val, "a method argument", &key_span)?;
                    acc.pending_keys.push(PendingRecordKey::Computed(kv));
                    self.advance_record(expr_id, acc, span)
                }
                RecordCurState::OptKey { key_span, val_expr } => {
                    let kv = require_val(val, "a method argument", &key_span)?;
                    self.cont_stack.push(Cont::Record {
                        expr_id,
                        state: RecordCurState::OptVal {
                            key: PendingRecordKey::Computed(kv),
                        },
                        acc,
                        span,
                    });
                    Ok(VmAction::Eval(val_expr))
                }
                RecordCurState::OptVal { key } => {
                    let code = Rc::clone(&self.frame().code);
                    let CompiledExpr::Record { steps, .. } = &code.exprs[expr_id.0 as usize] else {
                        unreachable!();
                    };
                    let call_span = self.stamp(&steps[acc.step_idx].call_span);
                    acc.builder
                        .add_optional(key, val, &call_span)
                        .map_err(|e| self.with_builtin_frame(e, "with", "core:base"))?;
                    acc.step_idx += 1;
                    self.advance_record(expr_id, acc, span)
                }
                RecordCurState::Spread { expr_span } => {
                    let v = require_val(val, "a method argument", &expr_span)?;
                    self.start_coercion(
                        v,
                        ClassObject::Class(BuiltinClass::Record),
                        expr_span,
                        CoercionAfter::RecordSpread { expr_id, acc, span },
                    )
                }
            },
            Cont::PickleTag {
                tag_span,
                payload,
                payload_span,
                span,
            } => {
                let tv = require_val(val, "a method argument", &tag_span)?;
                self.cont_stack.push(Cont::PicklePayload {
                    tag: PendingPickleTag::Computed(tv),
                    payload_span,
                    span,
                });
                Ok(VmAction::Eval(payload))
            }
            Cont::PicklePayload {
                tag,
                payload_span,
                span,
            } => {
                let pv = require_val(val, "a method argument", &payload_span)?;
                let tag_str = match tag {
                    PendingPickleTag::Static(t) => t,
                    PendingPickleTag::Computed(tv) => match tv {
                        RuntimeValue::Data(Value::Symbol(ref s)) => s.as_wtf8().clone(),
                        other => {
                            return Err(self.with_builtin_frame(
                                EvalError::Runtime(
                                    problem_err(Problem::PartWrongClass {
                                        part: Wtf8String::from("pickle tag"),
                                        expected: vec![Wtf8String::from("Symbol")],
                                        class_name: Wtf8String::from(other.class_name().as_ref()),
                                    })
                                    .with_span(span),
                                ),
                                "pickle",
                                "core:base",
                            ));
                        }
                    },
                };
                let p = RuntimeValue::from_pickle(tag_str, pv).map_err(|e| {
                    self.with_builtin_frame(
                        EvalError::Runtime(e.with_span(span)),
                        "pickle",
                        "core:base",
                    )
                })?;
                Ok(VmAction::Value(Some(p)))
            }
            Cont::Return {
                optional,
                expr_span,
                ..
            } => {
                if val.is_none() && !optional {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the value of a `break` or `return`"),
                        })
                        .with_span(expr_span),
                    ));
                }
                self.unwind(UnwindReason::Return(val))
            }
            Cont::CollectionIter(state) => {
                let method_name = state.method_name();
                let step = state
                    .resume(val)
                    .map_err(|e| self.with_builtin_frame(e, method_name, "core:base"))?;
                self.run_collection_iter_step(step)
            }
            Cont::TemplateEval(state) => self.resume_template_eval(state, val),
            Cont::Interpolate(state) => self.resume_interpolate(state, val),
            Cont::FnReturn {
                func_code_id,
                result_guard,
                return_breaker,
            } => self.finish_fn_return(func_code_id, result_guard, return_breaker, val),
        }
    }

    fn finish_assign_store(
        &mut self,
        target: AssignTarget,
        name: Wtf8String,
        name_span: Span,
        new_val: Option<RuntimeValue>,
        stmt_span: Span,
        guard_mode: PendingAssignGuard,
    ) -> Result<VmAction, EvalError> {
        let cid = match target {
            AssignTarget::LocalVal(slot) => {
                self.frame_mut().locals[slot as usize] = LocalSlot::Val(new_val);
                return Ok(VmAction::Value(None));
            }
            AssignTarget::LocalCell(slot) => {
                let LocalSlot::Cell(cid) = self.frame().locals[slot as usize] else {
                    unreachable!("LocalCell slot holds CellId");
                };
                cid
            }
            AssignTarget::CaptureCell(cap_idx) => {
                let fid = self
                    .frame()
                    .func_id
                    .expect("CaptureCell inside function frame");
                let CaptureSlot::Cell(cid) = self.heap.func(fid).captures[cap_idx as usize] else {
                    unreachable!("CaptureCell holds CellId");
                };
                cid
            }
            AssignTarget::ClassCaptureCell(cap_idx) => {
                let cls_id = self
                    .frame()
                    .class_env
                    .expect("ClassCaptureCell inside class member frame")
                    .definer_cls_id();
                let CaptureSlot::Cell(cid) =
                    self.heap.user_class(cls_id).captures[cap_idx as usize]
                else {
                    unreachable!("ClassCaptureCell holds CellId");
                };
                cid
            }
            AssignTarget::LevelCell(slot) => {
                let env = self
                    .frame()
                    .class_env
                    .expect("LevelCell inside class member frame");
                let CaptureSlot::Cell(cid) = *self.read_level_slot(env, slot) else {
                    unreachable!("LevelCell holds CellId");
                };
                cid
            }
            AssignTarget::TopLevelCell(cid) => cid,
            AssignTarget::Unbound => {
                return Err(EvalError::Runtime(
                    problem_err(Problem::UnboundVariable {
                        reference: Wtf8String::from(flan_parse::reference_text_of(&name)),
                        span: Some(name_span.clone()),
                    })
                    .with_span(name_span),
                ));
            }
        };

        match guard_mode {
            PendingAssignGuard::SkipCellGuard => {
                self.heap
                    .write_cell(cid, new_val, self.checkpoint.as_deref_mut());
                Ok(VmAction::Value(None))
            }
            PendingAssignGuard::UseCellGuard => {
                if let (Some((gv, _)), Some(v)) = (self.heap.cell(cid).guard.clone(), &new_val) {
                    return self.begin_guard_check(
                        gv,
                        v.clone(),
                        stmt_span,
                        GuardAfter::CellWrite { cid, val: new_val },
                    );
                }
                self.heap
                    .write_cell(cid, new_val, self.checkpoint.as_deref_mut());
                Ok(VmAction::Value(None))
            }
            PendingAssignGuard::CheckedConst { guard, check_span } => {
                if let Some(ref v) = new_val {
                    return self.begin_guard_check(
                        guard,
                        v.clone(),
                        check_span,
                        GuardAfter::CellWrite { cid, val: new_val },
                    );
                }
                self.heap
                    .write_cell(cid, new_val, self.checkpoint.as_deref_mut());
                Ok(VmAction::Value(None))
            }
            PendingAssignGuard::InitCell {
                guard,
                guard_span,
                check_span,
            } => {
                if let Some(ref v) = new_val {
                    return self.begin_guard_check(
                        guard.clone(),
                        v.clone(),
                        check_span,
                        GuardAfter::InitCellWrite {
                            cid,
                            guard,
                            guard_span,
                            val: new_val,
                        },
                    );
                }
                self.heap.init_cell_guard(cid, guard, guard_span);
                self.heap
                    .write_cell(cid, new_val, self.checkpoint.as_deref_mut());
                Ok(VmAction::Value(None))
            }
        }
    }

    fn start_call_args(
        &mut self,
        expr_id: ExprId,
        receiver: Option<RuntimeValue>,
        kind: CallKind,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        let acc = {
            let code = &self.frame().code;
            Box::new(CallArgsAcc::for_args(call_args_of(code, expr_id)))
        };
        self.advance_call_args(expr_id, receiver, kind, 0, acc, span)
    }

    fn advance_call_args(
        &mut self,
        expr_id: ExprId,
        receiver: Option<RuntimeValue>,
        kind: CallKind,
        mut next_arg: usize,
        mut acc: Box<CallArgsAcc>,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let args = call_args_of(&code, expr_id);
        if next_arg < acc.kw_start {
            let arg = &args[next_arg];
            let next_idx = next_arg + 1;
            match arg {
                CompiledCallArg::Positional {
                    expr,
                    span: arg_span,
                } => {
                    let sp = self.stamp(arg_span);
                    self.cont_stack.push(Cont::CallArgs {
                        expr_id,
                        receiver,
                        kind,
                        next_arg: next_idx,
                        wait: CallArgWait::Positional(sp),
                        acc,
                        span,
                    });
                    return Ok(VmAction::Eval(*expr));
                }
                CompiledCallArg::OptionalPositional { expr, .. } => {
                    self.cont_stack.push(Cont::CallArgs {
                        expr_id,
                        receiver,
                        kind,
                        next_arg: next_idx,
                        wait: CallArgWait::OptionalPositional,
                        acc,
                        span,
                    });
                    return Ok(VmAction::Eval(*expr));
                }
                CompiledCallArg::Spread {
                    expr, expr_span, ..
                } => {
                    let esp = self.stamp(expr_span);
                    self.cont_stack.push(Cont::CallArgs {
                        expr_id,
                        receiver,
                        kind,
                        next_arg: next_idx,
                        wait: CallArgWait::Spread { expr_span: esp },
                        acc,
                        span,
                    });
                    return Ok(VmAction::Eval(*expr));
                }
                CompiledCallArg::Keyword { .. } | CompiledCallArg::KeywordSpread { .. } => {
                    unreachable!("keyword arguments start at kw_start")
                }
            }
        }

        let kw_steps = call_kw_steps_of(&code, expr_id);
        while acc.kw_step_idx < kw_steps.len() {
            let step = &kw_steps[acc.kw_step_idx];
            match step.kind {
                RecordStepKind::Pairs => {
                    while next_arg < step.end {
                        let CompiledCallArg::Keyword {
                            key,
                            value_expr,
                            value_span,
                            ..
                        } = &args[next_arg]
                        else {
                            unreachable!("a `Pairs` step has keyword arguments");
                        };
                        next_arg += 1;
                        let wait = match key {
                            CompiledRecordKey::Static(k) => {
                                if let CompiledExpr::Literal(cidx) =
                                    code.exprs[value_expr.0 as usize]
                                {
                                    acc.kw_pending_pairs.push((
                                        PendingRecordKey::Static(k.clone()),
                                        code.const_pool[cidx.0 as usize].clone(),
                                    ));
                                    continue;
                                }
                                CallArgWait::KeywordVal {
                                    key: PendingRecordKey::Static(k.clone()),
                                    val_span: self.stamp(value_span),
                                    optional: false,
                                }
                            }
                            CompiledRecordKey::Computed { span: ksp, .. } => {
                                CallArgWait::KeywordComputedKey {
                                    key_span: self.stamp(ksp),
                                    val_expr: *value_expr,
                                    val_span: self.stamp(value_span),
                                    optional: false,
                                }
                            }
                        };
                        let first = match key {
                            CompiledRecordKey::Static(_) => *value_expr,
                            CompiledRecordKey::Computed { expr, .. } => *expr,
                        };
                        self.cont_stack.push(Cont::CallArgs {
                            expr_id,
                            receiver,
                            kind,
                            next_arg,
                            wait,
                            acc,
                            span,
                        });
                        return Ok(VmAction::Eval(first));
                    }

                    let call_span = self.stamp(&step.call_span);
                    acc.kw_builder
                        .add_pairs(&mut acc.kw_pending_pairs, &call_span)
                        .map_err(|e| self.with_builtin_frame(e, "record", "core:base"))?;
                    acc.kw_step_idx += 1;
                }
                RecordStepKind::Opt => {
                    let CompiledCallArg::Keyword {
                        key,
                        value_expr,
                        value_span,
                        ..
                    } = &args[step.start]
                    else {
                        unreachable!("an `Opt` step has a keyword argument");
                    };
                    let val_span = self.stamp(value_span);
                    let (wait, first) = match key {
                        CompiledRecordKey::Static(k) => (
                            CallArgWait::KeywordVal {
                                key: PendingRecordKey::Static(k.clone()),
                                val_span,
                                optional: true,
                            },
                            *value_expr,
                        ),
                        CompiledRecordKey::Computed { expr, span: ksp } => (
                            CallArgWait::KeywordComputedKey {
                                key_span: self.stamp(ksp),
                                val_expr: *value_expr,
                                val_span,
                                optional: true,
                            },
                            *expr,
                        ),
                    };
                    self.cont_stack.push(Cont::CallArgs {
                        expr_id,
                        receiver,
                        kind,
                        next_arg: step.end,
                        wait,
                        acc,
                        span,
                    });
                    return Ok(VmAction::Eval(first));
                }
                RecordStepKind::Spread => {
                    let CompiledCallArg::KeywordSpread { expr, expr_span } = &args[step.start]
                    else {
                        unreachable!("a `Spread` step has a keyword spread");
                    };
                    let expr_span = self.stamp(expr_span);
                    self.cont_stack.push(Cont::CallArgs {
                        expr_id,
                        receiver,
                        kind,
                        next_arg: step.end,
                        wait: CallArgWait::KeywordSpread { expr_span },
                        acc,
                        span,
                    });
                    return Ok(VmAction::Eval(*expr));
                }
                RecordStepKind::Removals => {
                    unreachable!("keyword arguments have no `delete`");
                }
            }
        }

        let args_span = self.stamp(call_args_span_of(&code, expr_id));
        let CallArgsAcc {
            single_pos_spread,
            pos_spread,
            pos_builder,
            has_keywords,
            kw_builder,
            ..
        } = *acc;

        // Resolve computed message name before validating argument holes,
        // matching `intrinsics.message(name, args, keywords)` argument order.
        // Message literal hole errors locate at the whole literal (`span`), as
        // a call of `intrinsics.message(...)`.
        match kind {
            CallKind::MessageLiteral { msg_name } => {
                let args_val = if single_pos_spread {
                    pos_spread.expect("single positional spread evaluated").0
                } else {
                    pos_builder.finish().map_err(|e| {
                        self.with_builtin_frame(
                            EvalError::Runtime(e.with_span(args_span.clone())),
                            "concat",
                            "core:base",
                        )
                    })?
                };
                check_dense_array_args(&args_val).map_err(|e| {
                    self.with_builtin_frame(
                        EvalError::Runtime(e.with_span(span.clone())),
                        "message",
                        "core:base",
                    )
                })?;
                let kw_opt = if has_keywords {
                    Some(
                        kw_builder
                            .finish_record()
                            .map_err(|e| EvalError::Runtime(e.with_span(args_span)))?,
                    )
                } else {
                    None
                };
                let msg = RuntimeValue::from_message_containers(msg_name, args_val, kw_opt)
                    .map_err(|e| {
                        self.with_builtin_frame(
                            EvalError::Runtime(e.with_span(span)),
                            "message",
                            "core:base",
                        )
                    })?;
                Ok(VmAction::Value(Some(msg)))
            }
            CallKind::MessageLiteralComputed { name_val } => {
                let RuntimeValue::Data(Value::Symbol(ref sym)) = name_val else {
                    return Err(self.with_builtin_frame(
                        EvalError::Runtime(
                            problem_err(Problem::PartWrongClass {
                                part: Wtf8String::from("message name"),
                                expected: vec![Wtf8String::from("Symbol")],
                                class_name: Wtf8String::from(name_val.class_name().as_ref()),
                            })
                            .with_span(span),
                        ),
                        "message",
                        "core:base",
                    ));
                };
                let args_val = if single_pos_spread {
                    pos_spread.expect("single positional spread evaluated").0
                } else {
                    pos_builder.finish().map_err(|e| {
                        self.with_builtin_frame(
                            EvalError::Runtime(e.with_span(args_span.clone())),
                            "concat",
                            "core:base",
                        )
                    })?
                };
                check_dense_array_args(&args_val).map_err(|e| {
                    self.with_builtin_frame(
                        EvalError::Runtime(e.with_span(span.clone())),
                        "message",
                        "core:base",
                    )
                })?;
                let kw_opt = if has_keywords {
                    Some(
                        kw_builder
                            .finish_record()
                            .map_err(|e| EvalError::Runtime(e.with_span(args_span)))?,
                    )
                } else {
                    None
                };
                let msg =
                    RuntimeValue::from_message_containers(sym.as_wtf8().clone(), args_val, kw_opt)
                        .map_err(|e| {
                            self.with_builtin_frame(
                                EvalError::Runtime(e.with_span(span)),
                                "message",
                                "core:base",
                            )
                        })?;
                Ok(VmAction::Value(Some(msg)))
            }
            CallKind::Direct
            | CallKind::Method { .. }
            | CallKind::SuperConstruct
            | CallKind::SuperMethod { .. } => {
                let pos_args = if single_pos_spread {
                    let (arr, expr_span) = pos_spread.expect("single positional spread evaluated");
                    extract_dense_array_args(&arr)
                        .map_err(|e| EvalError::Runtime(e.with_span(expr_span)))?
                } else {
                    let arr = pos_builder.finish().map_err(|e| {
                        self.with_builtin_frame(
                            EvalError::Runtime(e.with_span(args_span.clone())),
                            "concat",
                            "core:base",
                        )
                    })?;
                    extract_dense_array_args(&arr)
                        .map_err(|e| EvalError::Runtime(e.with_span(args_span)))?
                };
                let keywords = if has_keywords {
                    kw_builder.finish_map()
                } else {
                    BTreeMap::new()
                };
                if matches!(kind, CallKind::SuperConstruct) {
                    return self.eval_super_construct(pos_args, keywords, span);
                }
                if let CallKind::SuperMethod { class_handle, name } = kind {
                    return self.dispatch_super_method(
                        receiver.expect("SuperMethod receiver"),
                        class_handle,
                        name,
                        pos_args,
                        keywords,
                        span,
                    );
                }
                let method_name = match kind {
                    CallKind::Direct => None,
                    CallKind::Method { name, .. } => Some(name),
                    _ => unreachable!(),
                };
                self.dispatch_call(
                    receiver.expect("call receiver"),
                    method_name,
                    pos_args,
                    keywords,
                    span,
                )
            }
        }
    }

    fn dispatch_call(
        &mut self,
        recv: RuntimeValue,
        method_name: Option<Wtf8String>,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        self.dispatch_call_with_built_ins(
            recv,
            method_name,
            pos_args,
            keywords,
            span,
            CallBuiltIns::none(),
        )
    }

    fn dispatch_call_with_built_ins(
        &mut self,
        recv: RuntimeValue,
        method_name: Option<Wtf8String>,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        span: Span,
        built_ins: CallBuiltIns,
    ) -> Result<VmAction, EvalError> {
        let is_function_call = match &method_name {
            None => true,
            Some(m) => m.as_str() == Some("op ()"),
        };
        if is_function_call && let RuntimeValue::UserObject(ref oh) = recv {
            return self.dispatch_user_object_method_with_built_ins(
                oh.clone(),
                Wtf8String::from("op ()"),
                pos_args,
                keywords,
                span,
                built_ins,
            );
        }
        if is_function_call && let RuntimeValue::Class(ClassObject::UserClass(ref uh)) = recv {
            return self.dispatch_user_class_method_with_built_ins(
                uh.clone(),
                Wtf8String::from("op ()"),
                pos_args,
                keywords,
                span,
                built_ins,
            );
        }
        if is_function_call && let RuntimeValue::Function(ref fh) = recv {
            return self
                .invoke_user_function_with_built_ins(fh.id, pos_args, keywords, span, built_ins);
        }
        if is_function_call && let RuntimeValue::BuiltinFn(bf) = recv {
            let res = if matches!(
                bf,
                BuiltinFn::GuardsArrayOf
                    | BuiltinFn::GuardsExact
                    | BuiltinFn::GuardsFrom
                    | BuiltinFn::GuardsOneOf
                    | BuiltinFn::GuardsUnion
            ) {
                let is_internal = self.is_internal_frame();
                let next_iota_id = &mut self.next_iota_id;
                crate::guards::call_guard_constructor(
                    bf,
                    &pos_args,
                    &keywords,
                    self.heap,
                    &mut || {
                        if is_internal {
                            system_iotas::INTERNAL_ID
                        } else {
                            let id = **next_iota_id;
                            **next_iota_id += 1;
                            id
                        }
                    },
                )
                .map(Some)
            } else {
                crate::builtins::call_builtin_fn(bf, &pos_args, &keywords)
            };
            return match res {
                Ok(val) => Ok(VmAction::Value(val)),
                Err(EvalError::Runtime(re)) => {
                    let err_with_span = if re.is_self_located() {
                        re
                    } else {
                        re.with_span(span.clone())
                    };
                    let fn_name = Wtf8String::from(bf.name());
                    Err(self.finish_builtin_call_err(
                        EvalError::Runtime(err_with_span),
                        &span,
                        &fn_name,
                        bf.source(),
                        false,
                        &built_ins,
                    ))
                }
                Err(other) => Err(other),
            };
        }

        if let RuntimeValue::Breaker(ref bh) = recv
            && method_name.as_ref().and_then(|n| n.as_str()) == Some("break")
        {
            let break_name = Wtf8String::from("break");
            check_positional_count(&break_name, 0, Some(1), pos_args.len()).map_err(|e| {
                self.settle_err_built_ins(built_ins.for_call.clone());
                EvalError::Runtime(e.with_span(span.clone()))
            })?;
            check_no_keywords(&break_name, &keywords).map_err(|e| {
                self.settle_err_built_ins(built_ins.for_call.clone());
                EvalError::Runtime(e.with_span(span.clone()))
            })?;
            let entry = self.heap.breaker(bh.id);
            if !entry.active {
                let err = EvalError::Runtime(
                    problem_err(Problem::BreakerFinished {
                        breaker_name: entry.binding_name.clone(),
                    })
                    .with_span(span.clone()),
                );
                return Err(self.finish_builtin_call_err(
                    err,
                    &span,
                    &break_name,
                    "core:base",
                    false,
                    &built_ins,
                ));
            }
            if entry.is_exit {
                let code: u8 = if let Some(arg) = pos_args.first() {
                    match arg {
                        RuntimeValue::Data(Value::Int(n)) => {
                            let v = n.as_bigint();
                            if v.sign() == Sign::Minus || v > &BigInt::from(255u8) {
                                let err = EvalError::Runtime(
                                    problem_err(Problem::ArgOutOfRange {
                                        callee: Wtf8String::from("method"),
                                        name: break_name.clone(),
                                        index: BigInt::from(1),
                                        min: BigInt::from(0),
                                        max: BigInt::from(255),
                                        value: v.clone(),
                                    })
                                    .with_span(span.clone()),
                                );
                                return Err(self.finish_builtin_call_err(
                                    err,
                                    &span,
                                    &break_name,
                                    "core:base",
                                    false,
                                    &built_ins,
                                ));
                            }
                            u8::try_from(v).expect("exit status 0..=255 fits in u8")
                        }
                        other => {
                            let err = EvalError::Runtime(
                                problem_err(Problem::ArgWrongClass {
                                    callee: Wtf8String::from("method"),
                                    name: break_name.clone(),
                                    index: BigInt::from(1),
                                    expected: vec![Wtf8String::from("Int")],
                                    class_name: Wtf8String::from(other.class_name().as_ref()),
                                })
                                .with_span(span.clone()),
                            );
                            return Err(self.finish_builtin_call_err(
                                err,
                                &span,
                                &break_name,
                                "core:base",
                                false,
                                &built_ins,
                            ));
                        }
                    }
                } else {
                    0
                };
                return self.unwind(UnwindReason::Exit(code));
            }
            let val = pos_args.into_iter().next();
            return self.unwind(UnwindReason::Breaker { id: bh.id, val });
        }

        if let Some(name) = method_name {
            // Iterative higher-order collection methods on the VM stack.
            if let Some(step) =
                CollectionIterState::try_start(&recv, &name, &pos_args, &keywords, &span, self.heap)
                    .map_err(|e| {
                        self.finish_builtin_call_err(
                            e,
                            &span,
                            &name,
                            "core:base",
                            false,
                            &built_ins,
                        )
                    })?
            {
                return self.run_collection_iter_step(step);
            }

            // User-defined class static method dispatch (universal `Class`
            // methods fall through to `eval_method_call` even before the class
            // is ready).
            if let RuntimeValue::Class(ClassObject::UserClass(ref uh)) = recv {
                if name.as_str() == Some("op new") {
                    return self.construct_user_object(uh.clone(), pos_args, keywords, span);
                }
                if !is_universal_class_method(&name) {
                    let cls = self.heap.user_class(uh.id);
                    if !cls.ready {
                        self.settle_err_built_ins(built_ins.for_call);
                        return Err(EvalError::Runtime(
                            problem_err(Problem::ObjectNotReady {
                                class_name: uh.name.clone(),
                                is_static: Some(true),
                            })
                            .ending_run()
                            .with_span(span),
                        ));
                    }
                    if cls.static_method_table.contains_key(&name) {
                        return self.dispatch_user_class_method_with_built_ins(
                            uh.clone(),
                            name,
                            pos_args,
                            keywords,
                            span,
                            built_ins,
                        );
                    }
                    if !matches!(name.as_str(), Some("op as" | "op as from")) {
                        self.settle_err_built_ins(built_ins.for_call);
                        return Err(EvalError::Runtime(
                            missing_method_error(&recv, &name).with_span(span),
                        ));
                    }
                }
            }

            // User-defined object method dispatch (universal `Object` methods
            // fall through to `eval_method_call` even before the object is ready).
            if let RuntimeValue::UserObject(ref oh) = recv
                && !matches!(
                    name.as_str(),
                    Some(
                        "get class"
                            | "class"
                            | "get iota"
                            | "iota"
                            | "hash"
                            | "op :==:"
                            | "op :<=>:"
                            | "op =="
                            | "op <=>"
                    )
                )
            {
                let obj = self.heap.user_object(oh.id);
                if !obj.ready {
                    self.settle_err_built_ins(built_ins.for_call);
                    return Err(EvalError::Runtime(
                        problem_err(Problem::ObjectNotReady {
                            class_name: oh.class.name.clone(),
                            is_static: None,
                        })
                        .ending_run()
                        .with_span(span),
                    ));
                }
                if self
                    .heap
                    .user_class(oh.class.id)
                    .method_table
                    .contains_key(&name)
                {
                    return self.dispatch_user_object_method_with_built_ins(
                        oh.clone(),
                        name,
                        pos_args,
                        keywords,
                        span,
                        built_ins,
                    );
                }
                if name.as_str() != Some("op as") {
                    self.settle_err_built_ins(built_ins.for_call);
                    return Err(EvalError::Runtime(
                        missing_method_error(&recv, &name).with_span(span),
                    ));
                }
            }

            // Built-in `Guard` protocol methods (`.accepts()` and `.assertAccepts()`),
            // evaluated iteratively on the VM continuation stack.
            if let RuntimeValue::Guard(ref gh) = recv
                && matches!(name.as_str(), Some("accepts" | "assertAccepts"))
            {
                check_positional_count(&name, 1, Some(1), pos_args.len()).map_err(|e| {
                    self.settle_err_built_ins(built_ins.for_call.clone());
                    EvalError::Runtime(e.with_span(span.clone()))
                })?;
                check_no_keywords(&name, &keywords).map_err(|e| {
                    self.settle_err_built_ins(built_ins.for_call.clone());
                    EvalError::Runtime(e.with_span(span.clone()))
                })?;
                let item = pos_args.into_iter().next().expect("checked len == 1");
                let mode = GuardCallMode::Direct {
                    method_name: name.clone(),
                };
                if name.as_str() == Some("assertAccepts") {
                    let item_class = item.class_name_wtf8();
                    self.cont_stack
                        .push(Cont::GuardEval(Box::new(GuardEvalCont::AssertAccepts {
                            guard: gh.clone(),
                            item_class,
                            call_span: span.clone(),
                            mode: mode.clone(),
                        })));
                }
                return self.begin_guard_accepts(recv, item, span, mode);
            }

            // Built-in `Error."op new"(problem, cause: ?, stack: ?)`.
            if matches!(
                recv,
                RuntimeValue::Class(ClassObject::Class(BuiltinClass::Error))
            ) && name.as_str() == Some("op new")
            {
                let err_obj = self
                    .construct_error(pos_args, &keywords, &span, &built_ins.for_call)
                    .map_err(|e| {
                        self.finish_builtin_call_err(
                            e,
                            &span,
                            &name,
                            "core:base",
                            false,
                            &built_ins,
                        )
                    })?;
                return Ok(VmAction::Value(Some(RuntimeValue::Error(err_obj))));
            }

            // Built-in `intrinsics."infix ..."(a, b)` for user objects:
            // binary operators dispatch to the receiver's `op <sym>` method
            // (and report `ClassLacksMethod` if missing); `infix as` runs
            // user `op as` coercion.
            if matches!(recv, RuntimeValue::Intrinsics { .. })
                && let Some(op_str) = name.as_str()
                && let Some(rest) = op_str.strip_prefix("infix ")
                && pos_args.len() == 2
                && keywords.is_empty()
            {
                if rest == "as"
                    && let RuntimeValue::Class(ref target_cls) = pos_args[1]
                {
                    return self.start_coercion(
                        pos_args[0].clone(),
                        target_cls.clone(),
                        span,
                        CoercionAfter::Return,
                    );
                }
                if let Some((infix_name, op_name)) = match rest {
                    "+" => Some(("infix +", "op +")),
                    "-" => Some(("infix -", "op -")),
                    "*" => Some(("infix *", "op *")),
                    "/" => Some(("infix /", "op /")),
                    "%" => Some(("infix %", "op %")),
                    "**" => Some(("infix **", "op **")),
                    "&" => Some(("infix &", "op &")),
                    "|" => Some(("infix |", "op |")),
                    "^" => Some(("infix ^", "op ^")),
                    "<<" => Some(("infix <<", "op <<")),
                    ">>" => Some(("infix >>", "op >>")),
                    _ => None,
                } {
                    if let RuntimeValue::UserObject(ref oh) = pos_args[0] {
                        return self.dispatch_user_object_binary_op(
                            oh.clone(),
                            infix_name,
                            op_name,
                            pos_args[1].clone(),
                            span,
                        );
                    }
                    if let RuntimeValue::Class(ClassObject::UserClass(ref uh)) = pos_args[0] {
                        return self.dispatch_user_class_binary_op(
                            uh.clone(),
                            infix_name,
                            op_name,
                            pos_args[1].clone(),
                            span,
                        );
                    }
                }
            }

            // Built-in `intrinsics.interpolate(pieces, ...holes)` (iterative
            // for `array: { map: fn }` callbacks).
            if matches!(recv, RuntimeValue::Intrinsics { .. })
                && name.as_str() == Some("interpolate")
            {
                return self.start_interpolate_call(&name, pos_args, &keywords, span, &built_ins);
            }

            let is_intrinsics = matches!(recv, RuntimeValue::Intrinsics { .. });
            let out = eval_method_call(
                &recv,
                &name,
                &pos_args,
                &keywords,
                self.next_iota_id,
                self.heap,
                self.interrupt,
            )
            .map_err(|e| {
                self.finish_builtin_call_err(
                    e,
                    &span,
                    &name,
                    "core:base",
                    is_intrinsics,
                    &built_ins,
                )
            })?;
            Ok(VmAction::Value(out))
        } else {
            self.settle_err_built_ins(built_ins.for_call);
            Err(EvalError::Runtime(
                missing_method_error(&recv, &Wtf8String::from("op ()")).with_span(span),
            ))
        }
    }

    /// Constructs an `Error` via `Error."op new"(problem, cause: ?, stack: ?)`,
    /// mirroring JS `ErrorValues.#constructError` check order line-for-line.
    fn construct_error(
        &mut self,
        pos_args: Vec<RuntimeValue>,
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        call_span: &Span,
        caller_built_ins: &[RawStackFrame],
    ) -> Result<Arc<ErrorObject>, EvalError> {
        let method = Wtf8String::from("op new");
        check_positional_count(&method, 1, Some(1), pos_args.len()).map_err(EvalError::Runtime)?;

        let problem = pos_args.into_iter().next().expect("checked len == 1");
        if !matches!(
            problem,
            RuntimeValue::Data(Value::Pickle(_)) | RuntimeValue::RuntimePickle(_)
        ) {
            return Err(EvalError::Runtime(problem_err(Problem::ArgWrongClass {
                callee: Wtf8String::from("method"),
                name: method,
                index: BigInt::from(1),
                expected: vec![Wtf8String::from("Pickle")],
                class_name: Wtf8String::from(problem.class_name().as_ref()),
            })));
        }

        check_allowed_keywords(&method, keywords, &["cause", "stack"])
            .map_err(EvalError::Runtime)?;

        let mut cause: Option<Arc<ErrorObject>> = None;
        let mut stack: Option<ErrorStack> = None;

        // The map is in key order, so a wrong `cause` is reported before a
        // wrong `stack`.
        for (key, value) in keywords {
            match key.as_str() {
                Some("cause") => match value {
                    RuntimeValue::Error(err_obj) => cause = Some(Arc::clone(err_obj)),
                    other => {
                        let actual = format!(
                            "a value of class `{}`",
                            flan_util::content_of_wtf8(&Wtf8String::from(
                                other.class_name().as_ref()
                            ))
                        );
                        return Err(EvalError::Runtime(problem_err(Problem::OptionWrongValue {
                            subject: Wtf8String::from("keyword"),
                            key: key.clone(),
                            expected: Wtf8String::from("an `Error`"),
                            actual: Wtf8String::from(actual),
                        })));
                    }
                },
                Some("stack") => {
                    if !matches!(
                        value,
                        RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)
                    ) {
                        return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                            subject: Wtf8String::from("keyword"),
                            key: key.clone(),
                            expected: vec![Wtf8String::from("Array")],
                            class_name: Wtf8String::from(value.class_name().as_ref()),
                        })));
                    }
                    match validate_stack_array(value) {
                        Ok(arr) => stack = Some(ErrorStack::Value(arr)),
                        Err(why) => {
                            return Err(EvalError::Runtime(problem_err(
                                Problem::OptionNotWellFormed {
                                    subject: Wtf8String::from("keyword"),
                                    key: key.clone(),
                                    expected: Wtf8String::from("an `array` of stack frames"),
                                    why: Wtf8String::from(why),
                                },
                            )));
                        }
                    }
                }
                _ => unreachable!("every keyword was checked above"),
            }
        }

        let error_stack = stack.unwrap_or_else(|| {
            ErrorStack::Raw(self.capture_stack(Some(call_span.clone()), caller_built_ins.to_vec()))
        });
        Ok(self.make_error_object(problem, cause, error_stack))
    }

    fn run_collection_iter_step(&mut self, step: IterStep) -> Result<VmAction, EvalError> {
        match step {
            IterStep::Done(val) => Ok(VmAction::Value(val)),
            IterStep::Call {
                method_name,
                callback,
                args,
                call_span,
                state,
            } => {
                self.cont_stack.push(Cont::CollectionIter(state));
                self.dispatch_call_with_built_ins(
                    callback,
                    None,
                    args,
                    BTreeMap::new(),
                    call_span,
                    CallBuiltIns::single(method_name, "core:base"),
                )
            }
        }
    }

    // -----------------------------------------------------------------------
    // Templates (`CompiledExpr::Template` + `intrinsics.interpolate`)
    // -----------------------------------------------------------------------

    fn advance_template_eval(
        &mut self,
        expr_id: ExprId,
        hole_idx: usize,
        evaluated: Vec<EvaluatedTemplateHole>,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let CompiledExpr::Template { pieces, holes, .. } = &code.exprs[expr_id.0 as usize] else {
            unreachable!();
        };
        if hole_idx >= holes.len() {
            let cooked = cook_literal_pieces(pieces, &span)
                .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?;
            return self.start_interpolate(cooked, InterpolateHoles::FromTemplate(evaluated), span);
        }
        let hole = &holes[hole_idx];
        let val_expr = hole.value;
        let optional = hole.optional;
        let val_span = self.stamp(&hole.value_span);
        self.cont_stack
            .push(Cont::TemplateEval(Box::new(TemplateEvalState {
                expr_id,
                hole_idx,
                kw_step_idx: 0,
                kw_idx: 0,
                cur_value: None,
                kw_pending_pairs: Vec::new(),
                kw_builder: RecordBuilder::new(),
                wait: TemplateEvalWait::HoleValue { optional, val_span },
                evaluated,
                span,
            })));
        Ok(VmAction::Eval(val_expr))
    }

    fn advance_template_hole_keywords(
        &mut self,
        mut state: Box<TemplateEvalState>,
    ) -> Result<VmAction, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let CompiledExpr::Template { holes, .. } = &code.exprs[state.expr_id.0 as usize] else {
            unreachable!();
        };
        let hole = &holes[state.hole_idx];
        while state.kw_step_idx < hole.kw_steps.len() {
            let step = &hole.kw_steps[state.kw_step_idx];
            match step.kind {
                RecordStepKind::Pairs => {
                    if state.kw_idx < step.end {
                        let CompiledCallArg::Keyword {
                            key,
                            value_expr,
                            value_span,
                            ..
                        } = &hole.keywords[state.kw_idx]
                        else {
                            unreachable!("a `Pairs` step has keyword arguments");
                        };
                        state.kw_idx += 1;
                        let first = match key {
                            CompiledRecordKey::Static(k) => {
                                state.wait = TemplateEvalWait::KeywordVal {
                                    key: PendingRecordKey::Static(k.clone()),
                                    val_span: self.stamp(value_span),
                                    optional: false,
                                };
                                *value_expr
                            }
                            CompiledRecordKey::Computed { expr, span: ksp } => {
                                state.wait = TemplateEvalWait::KeywordComputedKey {
                                    key_span: self.stamp(ksp),
                                    val_expr: *value_expr,
                                    val_span: self.stamp(value_span),
                                    optional: false,
                                };
                                *expr
                            }
                        };
                        self.cont_stack.push(Cont::TemplateEval(state));
                        return Ok(VmAction::Eval(first));
                    }
                    let call_span = self.stamp(&step.call_span);
                    state
                        .kw_builder
                        .add_pairs(&mut state.kw_pending_pairs, &call_span)
                        .map_err(|e| self.with_builtin_frame(e, "record", "core:base"))?;
                    state.kw_step_idx += 1;
                }
                RecordStepKind::Opt => {
                    let CompiledCallArg::Keyword {
                        key,
                        value_expr,
                        value_span,
                        ..
                    } = &hole.keywords[step.start]
                    else {
                        unreachable!("an `Opt` step has a keyword argument");
                    };
                    state.kw_idx = step.end;
                    let val_span = self.stamp(value_span);
                    let first = match key {
                        CompiledRecordKey::Static(k) => {
                            state.wait = TemplateEvalWait::KeywordVal {
                                key: PendingRecordKey::Static(k.clone()),
                                val_span,
                                optional: true,
                            };
                            *value_expr
                        }
                        CompiledRecordKey::Computed { expr, span: ksp } => {
                            state.wait = TemplateEvalWait::KeywordComputedKey {
                                key_span: self.stamp(ksp),
                                val_expr: *value_expr,
                                val_span,
                                optional: true,
                            };
                            *expr
                        }
                    };
                    self.cont_stack.push(Cont::TemplateEval(state));
                    return Ok(VmAction::Eval(first));
                }
                RecordStepKind::Spread => {
                    let CompiledCallArg::KeywordSpread { expr, expr_span } =
                        &hole.keywords[step.start]
                    else {
                        unreachable!("a `Spread` step has a keyword spread");
                    };
                    state.kw_idx = step.end;
                    let esp = self.stamp(expr_span);
                    let eid = *expr;
                    state.wait = TemplateEvalWait::KeywordSpread { expr_span: esp };
                    self.cont_stack.push(Cont::TemplateEval(state));
                    return Ok(VmAction::Eval(eid));
                }
                RecordStepKind::Removals => {
                    unreachable!("template hole keywords have no `delete`");
                }
            }
        }

        let hole_name = hole.name.clone();
        let next_hole = state.hole_idx + 1;
        let mut evaluated = state.evaluated;
        evaluated.push(EvaluatedTemplateHole {
            value: state.cur_value,
            name: hole_name,
            keywords: state.kw_builder.finish_map(),
        });
        self.advance_template_eval(state.expr_id, next_hole, evaluated, state.span)
    }

    fn resume_template_eval(
        &mut self,
        mut state: Box<TemplateEvalState>,
        val: Option<RuntimeValue>,
    ) -> Result<VmAction, EvalError> {
        let wait = std::mem::replace(
            &mut state.wait,
            TemplateEvalWait::HoleValue {
                optional: true,
                val_span: Span::default(),
            },
        );
        match wait {
            TemplateEvalWait::HoleValue { optional, val_span } => {
                state.cur_value = if optional {
                    val
                } else {
                    Some(require_val(val, "a method argument", &val_span)?)
                };
            }
            TemplateEvalWait::KeywordComputedKey {
                key_span,
                val_expr,
                val_span,
                optional,
            } => {
                let kv = require_val(val, "a method argument", &key_span)?;
                state.wait = TemplateEvalWait::KeywordVal {
                    key: PendingRecordKey::Computed(kv),
                    val_span,
                    optional,
                };
                self.cont_stack.push(Cont::TemplateEval(state));
                return Ok(VmAction::Eval(val_expr));
            }
            TemplateEvalWait::KeywordVal {
                key,
                val_span,
                optional,
            } => {
                if optional {
                    let code = Rc::clone(&self.frame().code);
                    let CompiledExpr::Template { holes, .. } =
                        &code.exprs[state.expr_id.0 as usize]
                    else {
                        unreachable!();
                    };
                    let call_span =
                        self.stamp(&holes[state.hole_idx].kw_steps[state.kw_step_idx].call_span);
                    state
                        .kw_builder
                        .add_optional(key, val, &call_span)
                        .map_err(|e| self.with_builtin_frame(e, "with", "core:base"))?;
                    state.kw_step_idx += 1;
                } else {
                    let v = require_val(val, "a method argument", &val_span)?;
                    state.kw_pending_pairs.push((key, v));
                }
            }
            TemplateEvalWait::KeywordSpread { expr_span } => {
                let v = require_val(val, "a method argument", &expr_span)?;
                return self.start_coercion(
                    v,
                    ClassObject::Class(BuiltinClass::Record),
                    expr_span,
                    CoercionAfter::TemplateKwSpread { state },
                );
            }
        }
        self.advance_template_hole_keywords(state)
    }

    fn start_interpolate_call(
        &mut self,
        name: &Wtf8String,
        pos_args: Vec<RuntimeValue>,
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        call_span: Span,
        built_ins: &CallBuiltIns,
    ) -> Result<VmAction, EvalError> {
        check_no_keywords(name, keywords).map_err(|e| {
            self.settle_err_built_ins(built_ins.for_call.clone());
            EvalError::Runtime(e.with_span(call_span.clone()))
        })?;
        check_positional_count(name, 1, None, pos_args.len()).map_err(|e| {
            self.settle_err_built_ins(built_ins.for_call.clone());
            EvalError::Runtime(e.with_span(call_span.clone()))
        })?;

        let mut iter = pos_args.into_iter();
        let pieces_val = iter.next().expect("checked min 1 arg");
        let cooked = cook_pieces(&pieces_val, &call_span)
            .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?;
        let holes: Vec<RuntimeValue> = iter.collect();

        if cooked.len() != holes.len() + 1 {
            return Err(self.with_builtin_frame(
                EvalError::Runtime(
                    problem_err(Problem::TemplateHoleCount {
                        pieces: BigInt::from(cooked.len()),
                        holes: BigInt::from(holes.len()),
                    })
                    .with_span(call_span),
                ),
                "interpolate",
                "core:base",
            ));
        }

        self.start_interpolate(cooked, InterpolateHoles::FromCall(holes), call_span)
    }

    fn start_interpolate(
        &mut self,
        cooked_pieces: Vec<Wtf8String>,
        holes: InterpolateHoles,
        call_span: Span,
    ) -> Result<VmAction, EvalError> {
        let mut result = Wtf8Buf::new();
        let mut result_u16_len = 0usize;
        if let Some(first) = cooked_pieces.first() {
            push_checked_utf16(&mut result, &mut result_u16_len, first, &call_span)
                .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?;
        }
        let state = Box::new(InterpolateState {
            cooked_pieces,
            holes,
            hole_idx: 0,
            result,
            result_u16_len,
            call_span,
            active_array: None,
        });
        self.advance_interpolate(state)
    }

    fn advance_interpolate(
        &mut self,
        mut state: Box<InterpolateState>,
    ) -> Result<VmAction, EvalError> {
        loop {
            if let Some(ref mut arr) = state.active_array {
                if arr.elem_idx < arr.elements.len() {
                    let idx = arr.elem_idx;
                    let elem = arr.elements[idx].clone();
                    let map_fn = arr
                        .parsed
                        .array_spec
                        .as_ref()
                        .expect("active_array has array_spec")
                        .map
                        .as_ref()
                        .expect("active_array has map")
                        .clone();
                    let call_span = state.call_span.clone();
                    self.cont_stack.push(Cont::Interpolate(state));
                    return self.dispatch_call_with_built_ins(
                        map_fn,
                        None,
                        vec![RuntimeValue::Data(Value::int(idx)), elem],
                        BTreeMap::new(),
                        call_span,
                        CallBuiltIns::single("interpolate", "core:base"),
                    );
                }

                // Active array finished: close, apply widths, append to result.
                let arr = state.active_array.take().expect("checked Some");
                let spec = arr
                    .parsed
                    .array_spec
                    .as_ref()
                    .expect("active_array has array_spec");
                let call_span = state.call_span.clone();
                let mut buf = arr.buf;
                let mut buf_u16_len = arr.buf_u16_len;
                push_checked_utf16(&mut buf, &mut buf_u16_len, &spec.close, &call_span)
                    .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?;
                let rendered = apply_widths(
                    buf.into_string(),
                    arr.parsed.min_width.as_ref(),
                    arr.parsed.max_width.as_ref(),
                    &call_span,
                )
                .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?;
                push_checked_utf16(
                    &mut state.result,
                    &mut state.result_u16_len,
                    &rendered,
                    &call_span,
                )
                .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?;
                let next_piece = &state.cooked_pieces[state.hole_idx + 1];
                push_checked_utf16(
                    &mut state.result,
                    &mut state.result_u16_len,
                    next_piece,
                    &call_span,
                )
                .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?;
                state.hole_idx += 1;
                continue;
            }

            let num_holes = match &state.holes {
                InterpolateHoles::FromTemplate(h) => h.len(),
                InterpolateHoles::FromCall(h) => h.len(),
            };
            if state.hole_idx >= num_holes {
                return Ok(VmAction::Value(Some(RuntimeValue::Data(Value::String(
                    state.result.into_string(),
                )))));
            }

            let hole_number = state.hole_idx + 1;
            let call_span = state.call_span.clone();
            let parsed = match &state.holes {
                InterpolateHoles::FromTemplate(holes) => {
                    let h = &holes[state.hole_idx];
                    validate_hole_parts(
                        h.value.clone(),
                        h.name.clone(),
                        h.keywords.clone(),
                        hole_number,
                        &call_span,
                        self.heap,
                    )
                    .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?
                }
                InterpolateHoles::FromCall(holes) => {
                    let hv = &holes[state.hole_idx];
                    parse_hole(hv, hole_number, &call_span, self.heap)
                        .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?
                }
            };

            let raw_text = if let Some(ref spec) = parsed.array_spec {
                match &parsed.value {
                    None => Wtf8String::empty(),
                    Some(val) => {
                        let elements =
                            extract_template_array_elements(val, hole_number, &call_span).map_err(
                                |e| self.with_builtin_frame(e, "interpolate", "core:base"),
                            )?;
                        if elements.is_empty() {
                            spec.empty.clone()
                        } else if spec.map.is_some() {
                            let mut buf = Wtf8Buf::new();
                            let mut buf_u16_len = 0usize;
                            push_checked_utf16(&mut buf, &mut buf_u16_len, &spec.open, &call_span)
                                .map_err(|e| {
                                    self.with_builtin_frame(e, "interpolate", "core:base")
                                })?;
                            state.active_array = Some(ActiveArrayMap {
                                parsed,
                                elements,
                                elem_idx: 0,
                                buf,
                                buf_u16_len,
                            });
                            continue;
                        } else {
                            let mut buf = Wtf8Buf::new();
                            let mut buf_u16_len = 0usize;
                            push_checked_utf16(&mut buf, &mut buf_u16_len, &spec.open, &call_span)
                                .map_err(|e| {
                                    self.with_builtin_frame(e, "interpolate", "core:base")
                                })?;
                            let count = elements.len();
                            for (i, elem) in elements.iter().enumerate() {
                                let sep = sep_before(i, count, spec);
                                let item_text = render_value_by_directive(
                                    Some(elem),
                                    parsed.directive.as_ref(),
                                    &parsed.format_options,
                                    hole_number,
                                    &call_span,
                                )
                                .map_err(|e| {
                                    self.with_builtin_frame(e, "interpolate", "core:base")
                                })?;
                                push_checked_utf16(&mut buf, &mut buf_u16_len, sep, &call_span)
                                    .map_err(|e| {
                                        self.with_builtin_frame(e, "interpolate", "core:base")
                                    })?;
                                push_checked_utf16(
                                    &mut buf,
                                    &mut buf_u16_len,
                                    &item_text,
                                    &call_span,
                                )
                                .map_err(|e| {
                                    self.with_builtin_frame(e, "interpolate", "core:base")
                                })?;
                            }
                            push_checked_utf16(&mut buf, &mut buf_u16_len, &spec.close, &call_span)
                                .map_err(|e| {
                                    self.with_builtin_frame(e, "interpolate", "core:base")
                                })?;
                            buf.into_string()
                        }
                    }
                }
            } else {
                render_value_by_directive(
                    parsed.value.as_ref(),
                    parsed.directive.as_ref(),
                    &parsed.format_options,
                    hole_number,
                    &call_span,
                )
                .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?
            };

            let rendered = apply_widths(
                raw_text,
                parsed.min_width.as_ref(),
                parsed.max_width.as_ref(),
                &call_span,
            )
            .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?;
            push_checked_utf16(
                &mut state.result,
                &mut state.result_u16_len,
                &rendered,
                &call_span,
            )
            .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?;
            let next_piece = &state.cooked_pieces[state.hole_idx + 1];
            push_checked_utf16(
                &mut state.result,
                &mut state.result_u16_len,
                next_piece,
                &call_span,
            )
            .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?;
            state.hole_idx += 1;
        }
    }

    fn resume_interpolate(
        &mut self,
        mut state: Box<InterpolateState>,
        val: Option<RuntimeValue>,
    ) -> Result<VmAction, EvalError> {
        let hole_number = state.hole_idx + 1;
        let call_span = state.call_span.clone();
        let arr = state
            .active_array
            .as_mut()
            .expect("resume_interpolate called with active_array");
        let idx = arr.elem_idx;
        let Some(mapped) = val else {
            return Err(self.with_builtin_frame(
                EvalError::Runtime(
                    problem_err(Problem::TemplateArrayMapVoid {
                        template_hole: BigInt::from(hole_number),
                        index: BigInt::from(idx),
                    })
                    .with_span(call_span),
                ),
                "interpolate",
                "core:base",
            ));
        };
        let count = arr.elements.len();
        let spec = arr
            .parsed
            .array_spec
            .as_ref()
            .expect("active_array has array_spec");
        let sep = sep_before(idx, count, spec);
        let item_text = render_value_by_directive(
            Some(&mapped),
            arr.parsed.directive.as_ref(),
            &arr.parsed.format_options,
            hole_number,
            &call_span,
        )
        .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?;
        if arr
            .buf_u16_len
            .saturating_add(utf16_len(sep))
            .saturating_add(utf16_len(&item_text))
            > MAX_STRING_UTF16_LEN
        {
            return Err(self.with_builtin_frame(
                EvalError::Runtime(
                    problem_err(Problem::TextTooLong {
                        max: BigInt::from(MAX_STRING_UTF16_LEN),
                    })
                    .ending_run()
                    .with_span(call_span),
                ),
                "interpolate",
                "core:base",
            ));
        }
        push_checked_utf16(&mut arr.buf, &mut arr.buf_u16_len, sep, &call_span)
            .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?;
        push_checked_utf16(&mut arr.buf, &mut arr.buf_u16_len, &item_text, &call_span)
            .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?;
        arr.elem_idx += 1;
        self.advance_interpolate(state)
    }

    fn invoke_user_function_with_built_ins(
        &mut self,
        func_id: FuncId,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_span: Span,
        built_ins: CallBuiltIns,
    ) -> Result<VmAction, EvalError> {
        let f = self.heap.func(func_id);
        let callee_code = Rc::clone(&f.code);
        let fc_idx = f.func_idx;
        let arg_guards = f.arg_guards.clone();
        let result_guard = f.result_guard.clone();
        self.invoke_func_code_with_built_ins(
            callee_code,
            fc_idx,
            Some(func_id),
            None,
            None,
            arg_guards,
            result_guard,
            pos_args,
            keywords,
            Some(call_span.clone()),
            call_span,
            built_ins,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn invoke_func_code(
        &mut self,
        callee_code: Rc<CodeUnit>,
        fc_idx: FuncCodeId,
        func_id: Option<FuncId>,
        class_env: Option<ClassEnv>,
        method_name: Option<Wtf8String>,
        arg_guards: Vec<Option<(RuntimeValue, Span)>>,
        result_guard: Option<(RuntimeValue, Span, bool)>,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_site: Option<Span>,
        call_span: Span,
    ) -> Result<VmAction, EvalError> {
        self.invoke_func_code_with_built_ins(
            callee_code,
            fc_idx,
            func_id,
            class_env,
            method_name,
            arg_guards,
            result_guard,
            pos_args,
            keywords,
            call_site,
            call_span,
            CallBuiltIns::none(),
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn invoke_func_code_with_built_ins(
        &mut self,
        callee_code: Rc<CodeUnit>,
        fc_idx: FuncCodeId,
        func_id: Option<FuncId>,
        class_env: Option<ClassEnv>,
        method_name: Option<Wtf8String>,
        arg_guards: Vec<Option<(RuntimeValue, Span)>>,
        result_guard: Option<(RuntimeValue, Span, bool)>,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_site: Option<Span>,
        call_span: Span,
        built_ins: CallBuiltIns,
    ) -> Result<VmAction, EvalError> {
        let fc = &callee_code.funcs[fc_idx.0 as usize];

        // 1. Positional arity check.
        let min = fc.required_slots.len();
        let max = if fc.has_rest {
            None
        } else {
            Some(min + fc.opt_slots.len())
        };
        if pos_args.len() < min || max.is_some_and(|mx| pos_args.len() > mx) {
            self.settle_err_built_ins(built_ins.for_call);
            return Err(EvalError::Runtime(
                problem_err(Problem::ArgCount {
                    callee: Wtf8String::from("function"),
                    name: fc.name.clone(),
                    min: BigInt::from(min),
                    max: max.map(BigInt::from),
                    actual: BigInt::from(pos_args.len()),
                })
                .with_span(call_span),
            ));
        }

        // 2. Keyword checks: unknown keywords first, then missing required keywords.
        if !fc.has_keyword_rest
            && keywords
                .keys()
                .any(|k| !fc.keywords.iter().any(|dk| &dk.key == k))
        {
            let keys: Vec<Wtf8String> = keywords
                .keys()
                .filter(|k| !fc.keywords.iter().any(|dk| &dk.key == *k))
                .cloned()
                .collect();
            self.settle_err_built_ins(built_ins.for_call);
            return Err(EvalError::Runtime(
                problem_err(Problem::KeywordUnknown {
                    callee: Wtf8String::from("function"),
                    name: fc.name.clone(),
                    keys,
                })
                .with_span(call_span),
            ));
        }
        for dk in &fc.keywords {
            if !dk.optional && !keywords.contains_key(&dk.key) {
                self.settle_err_built_ins(built_ins.for_call);
                return Err(EvalError::Runtime(
                    problem_err(Problem::KeywordMissing {
                        callee: Wtf8String::from("function"),
                        name: fc.name.clone(),
                        key: dk.key.clone(),
                    })
                    .with_span(call_span),
                ));
            }
        }

        // 3. Resolve deferred guards (if a `DefRun` function was called before
        //    Pass 2 completed) and check call stack depth (`MAX_CALL_DEPTH = 512`).
        let (arg_guards, result_guard) = if let Some(fid) = func_id
            && self.heap.func(fid).deferred_guards.is_some()
        {
            self.resolve_deferred_func_guards(fid)?;
            let f = self.heap.func(fid);
            (f.arg_guards.clone(), f.result_guard.clone())
        } else {
            (arg_guards, result_guard)
        };
        if self.call_stack.len() >= MAX_CALL_DEPTH {
            return Err(EvalError::Runtime(
                problem_err(Problem::EngineFailure {
                    kind: Wtf8String::from("stackOverflow"),
                    message: None,
                })
                .ending_run(),
            ));
        }

        // 4. Bind parameters into flat `locals`.
        let mut locals = vec![LocalSlot::Val(None); fc.frame_size as usize];
        let req_count = fc.required_slots.len();
        let opt_count = fc.opt_slots.len();

        for (i, slot_opt) in fc.required_slots.iter().enumerate() {
            if let Some(slot) = *slot_opt {
                locals[slot as usize] = LocalSlot::Val(Some(pos_args[i].clone()));
            }
        }
        for (i, slot_opt) in fc.opt_slots.iter().enumerate() {
            if let Some(slot) = *slot_opt {
                let at = req_count + i;
                locals[slot as usize] = LocalSlot::Val(pos_args.get(at).cloned());
            }
        }
        if let Some(rest_slot) = fc.rest_slot {
            let mut builder = RuntimeArrayBuilder::new();
            for v in pos_args.iter().skip(req_count + opt_count) {
                builder
                    .push(v.clone())
                    .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
            }
            let arr = builder
                .finish()
                .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
            locals[rest_slot as usize] = LocalSlot::Val(Some(arr));
        }
        for dk in &fc.keywords {
            if let Some(slot) = dk.slot {
                locals[slot as usize] = LocalSlot::Val(keywords.get(&dk.key).cloned());
            }
        }
        if let Some(kw_rest_slot) = fc.keyword_rest_slot {
            let mut rest_map = BTreeMap::new();
            for (k, v) in keywords {
                if !fc.keywords.iter().any(|dk| dk.key == k) {
                    rest_map.insert(k, v);
                }
            }
            let rec = RuntimeValue::from_record_map(rest_map)
                .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
            locals[kw_rest_slot as usize] = LocalSlot::Val(Some(rec));
        }

        // 5. Check argument guards iteratively before pushing callee frame
        //    (errors locate at `call_span`).
        if !fc.arg_guard_checks.is_empty() {
            return self.advance_arg_guard_loop(Box::new(ArgGuardState {
                code: callee_code,
                func_code_id: fc_idx,
                func_id,
                class_env,
                method_name,
                call_site,
                built_ins: built_ins.for_callee,
                check_span: call_span,
                locals,
                arg_guards,
                result_guard,
                next_check: 0,
            }));
        }

        // 5b. Allocate the function's return breaker if its body observes
        //     `#ident("break return")` as a value or captures it in a closure.
        let return_breaker = if let Some(rb_slot) = fc.return_breaker_slot {
            let id = self.breaker_iota_id(fc.is_return_breaker_reachable);
            let bh = self
                .heap
                .alloc_breaker(id, Some(Wtf8String::from("break return")));
            let bid = bh.id;
            locals[rb_slot as usize] = LocalSlot::Val(Some(RuntimeValue::Breaker(bh)));
            Some(bid)
        } else {
            None
        };

        // 6. Push callee frame and `Cont::FnReturn`, then evaluate body.
        let body = fc.body;
        self.cont_stack.push(Cont::FnReturn {
            func_code_id: fc_idx,
            result_guard,
            return_breaker,
        });
        self.call_stack.push(CallFrame {
            code: callee_code,
            func_id,
            class_env,
            method_name,
            call_site,
            built_ins: built_ins.for_callee,
            ctor_call_span: Some(call_span),
            locals,
        });
        Ok(VmAction::Eval(body))
    }

    // -----------------------------------------------------------------------
    // User-defined classes, object construction, method dispatch, coercion
    // -----------------------------------------------------------------------

    fn start_coercion(
        &mut self,
        val: RuntimeValue,
        target_cls: ClassObject,
        err_span: Span,
        after: CoercionAfter,
    ) -> Result<VmAction, EvalError> {
        if target_cls.is_instance(&val) {
            return self.finish_coercion_after(val, after);
        }
        let op_as = Wtf8String::from("op as");
        if let RuntimeValue::UserObject(ref oh) = val {
            let obj = self.heap.user_object(oh.id);
            if !obj.ready {
                return Err(self.with_builtin_frame(
                    EvalError::Runtime(
                        problem_err(Problem::ObjectNotReady {
                            class_name: oh.class.name.clone(),
                            is_static: None,
                        })
                        .ending_run()
                        .with_span(err_span),
                    ),
                    "infix as",
                    "core:base",
                ));
            }
            if self
                .heap
                .user_class(oh.class.id)
                .method_table
                .contains_key(&op_as)
            {
                let target_arg = RuntimeValue::Class(target_cls.clone());
                let oh_cloned = oh.clone();
                self.cont_stack.push(Cont::CoercionAfterOpAs {
                    val,
                    target_cls,
                    err_span: err_span.clone(),
                    after: Box::new(after),
                });
                return self.dispatch_user_object_method_with_built_ins(
                    oh_cloned,
                    op_as,
                    vec![target_arg],
                    BTreeMap::new(),
                    err_span,
                    CallBuiltIns::single("infix as", "core:base"),
                );
            }
            return self.start_coercion_from(val, target_cls, err_span, after);
        }
        if let RuntimeValue::Class(ClassObject::UserClass(ref uh)) = val {
            let cls = self.heap.user_class(uh.id);
            if !cls.ready {
                return Err(self.with_builtin_frame(
                    EvalError::Runtime(
                        problem_err(Problem::ObjectNotReady {
                            class_name: uh.name.clone(),
                            is_static: Some(true),
                        })
                        .ending_run()
                        .with_span(err_span),
                    ),
                    "infix as",
                    "core:base",
                ));
            }
            if cls.static_method_table.contains_key(&op_as) {
                let target_arg = RuntimeValue::Class(target_cls.clone());
                let uh_cloned = uh.clone();
                self.cont_stack.push(Cont::CoercionAfterOpAs {
                    val,
                    target_cls,
                    err_span: err_span.clone(),
                    after: Box::new(after),
                });
                return self.dispatch_user_class_method_with_built_ins(
                    uh_cloned,
                    op_as,
                    vec![target_arg],
                    BTreeMap::new(),
                    err_span,
                    CallBuiltIns::single("infix as", "core:base"),
                );
            }
            return self.start_coercion_from(val, target_cls, err_span, after);
        }
        if matches!(target_cls, ClassObject::UserClass(_)) {
            return self.start_coercion_from(val, target_cls, err_span, after);
        }
        let target_val = RuntimeValue::Class(target_cls);
        let converted = eval_as(&val, &target_val).map_err(|e| {
            self.with_builtin_frame(
                EvalError::Runtime(e.with_span(err_span)),
                "infix as",
                "core:base",
            )
        })?;
        self.finish_coercion_after(converted, after)
    }

    fn start_coercion_from(
        &mut self,
        val: RuntimeValue,
        target_cls: ClassObject,
        err_span: Span,
        after: CoercionAfter,
    ) -> Result<VmAction, EvalError> {
        if let ClassObject::UserClass(ref target_uh) = target_cls {
            let cls = self.heap.user_class(target_uh.id);
            if !cls.ready {
                return Err(self.with_builtin_frame(
                    EvalError::Runtime(
                        problem_err(Problem::ObjectNotReady {
                            class_name: target_uh.name.clone(),
                            is_static: Some(true),
                        })
                        .ending_run()
                        .with_span(err_span),
                    ),
                    "infix as",
                    "core:base",
                ));
            }
            let op_as_from = Wtf8String::from("op as from");
            if cls.static_method_table.contains_key(&op_as_from) {
                let from_class_name = val.class_name_wtf8();
                let target_uh_cloned = target_uh.clone();
                self.cont_stack.push(Cont::CoercionAfterOpAsFrom {
                    from_class_name,
                    target_cls,
                    err_span: err_span.clone(),
                    after: Box::new(after),
                });
                return self.dispatch_user_class_method_with_built_ins(
                    target_uh_cloned,
                    op_as_from,
                    vec![val],
                    BTreeMap::new(),
                    err_span,
                    CallBuiltIns::single("infix as", "core:base"),
                );
            }
        }
        Err(self.with_builtin_frame(
            EvalError::Runtime(
                problem_err(Problem::NotConvertible {
                    class_name: val.class_name_wtf8(),
                    to_class_name: target_cls.name_wtf8(),
                })
                .with_span(err_span),
            ),
            "infix as",
            "core:base",
        ))
    }

    fn finish_coercion_after(
        &mut self,
        converted: RuntimeValue,
        after: CoercionAfter,
    ) -> Result<VmAction, EvalError> {
        match after {
            CoercionAfter::Return => Ok(VmAction::Value(Some(converted))),
            CoercionAfter::CallPosSpread {
                expr_id,
                receiver,
                kind,
                next_arg,
                expr_span,
                mut acc,
                span,
            } => {
                let code = Rc::clone(&self.frame().code);
                let args_span = self.stamp(call_args_span_of(&code, expr_id));
                if acc.single_pos_spread {
                    acc.pos_spread = Some((converted, expr_span));
                } else {
                    acc.pos_builder
                        .extend_from_runtime(&converted)
                        .map_err(|e| {
                            self.with_builtin_frame(
                                EvalError::Runtime(e.with_span(args_span)),
                                "concat",
                                "core:base",
                            )
                        })?;
                }
                self.advance_call_args(expr_id, receiver, kind, next_arg, acc, span)
            }
            CoercionAfter::CallKwSpread {
                expr_id,
                receiver,
                kind,
                next_arg,
                mut acc,
                span,
            } => {
                acc.kw_builder
                    .overlay_record(converted, acc.single_kw_spread);
                acc.kw_step_idx += 1;
                self.advance_call_args(expr_id, receiver, kind, next_arg, acc, span)
            }
            CoercionAfter::ArraySpread {
                expr_id,
                step_idx,
                item_idx,
                mut pending,
                builder,
                span,
            } => {
                pending.push(ArrayPendingPart::Spread(converted));
                self.advance_array(expr_id, step_idx, item_idx, pending, builder, span)
            }
            CoercionAfter::RecordSpread {
                expr_id,
                mut acc,
                span,
            } => {
                acc.builder.overlay_record(converted, false);
                acc.step_idx += 1;
                self.advance_record(expr_id, acc, span)
            }
            CoercionAfter::TemplateKwSpread { mut state } => {
                state.kw_builder.overlay_record(converted, false);
                state.kw_step_idx += 1;
                self.advance_template_hole_keywords(state)
            }
        }
    }

    fn start_make_class(
        &mut self,
        class_code_id: ClassCodeId,
        after: MakeClassAfter,
    ) -> Result<VmAction, EvalError> {
        let (super_expr, super_span) = {
            let cc = &self.frame().code.classes[class_code_id.0 as usize];
            (cc.superclass, self.stamp(&cc.superclass_span))
        };
        self.cont_stack.push(Cont::MakeClassSuper {
            class_code_id,
            super_span,
            after,
        });
        Ok(VmAction::Eval(super_expr))
    }

    fn finish_make_class(
        &mut self,
        class_code_id: ClassCodeId,
        super_val: Option<RuntimeValue>,
        super_span: Span,
        after: MakeClassAfter,
    ) -> Result<VmAction, EvalError> {
        let made = self.build_user_class(class_code_id, super_val, super_span);
        let allocated = match made {
            Ok(allocated) => allocated,
            Err(e) => {
                if let MakeClassAfter::DefRun(st) = after {
                    for cid in st.cells {
                        self.heap.settle_cell(cid);
                    }
                }
                return Err(e);
            }
        };

        match after {
            MakeClassAfter::Standalone => {
                self.resolve_class_guards(allocated.id)?;
                let ctors = self.set_up_static_levels(allocated.id)?;
                if ctors.is_empty() {
                    self.heap.user_class_mut(allocated.id).ready = true;
                    return Ok(VmAction::Value(Some(RuntimeValue::Class(
                        ClassObject::UserClass(allocated),
                    ))));
                }
                let class_span = {
                    let entry = self.heap.user_class(allocated.id);
                    stamp_span(
                        &entry.code.classes[entry.class_idx.0 as usize].span,
                        &entry.code.source,
                    )
                };
                self.advance_static_ctors(Box::new(StaticInitBatch {
                    classes: vec![(allocated.id, ctors)],
                    cls_idx: 0,
                    ctor_idx: 0,
                    return_class: Some(allocated),
                    err_span: class_span,
                }))
            }
            MakeClassAfter::DefRun(mut st) => {
                let cur_idx = st.next_idx;
                let cid = st.cells[cur_idx];
                self.heap.settle_cell(cid);
                self.heap.write_cell(
                    cid,
                    Some(RuntimeValue::Class(ClassObject::UserClass(
                        allocated.clone(),
                    ))),
                    self.checkpoint.as_deref_mut(),
                );
                st.created.push(DefRunCreated::Class(allocated.id));
                st.next_idx += 1;
                self.advance_def_run(st)
            }
        }
    }

    fn build_user_class(
        &mut self,
        class_code_id: ClassCodeId,
        super_val: Option<RuntimeValue>,
        super_span: Span,
    ) -> Result<UserClassHandle, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let cc = &code.classes[class_code_id.0 as usize];
        let class_span = self.stamp(&cc.span);

        let sv = require_val(super_val, "a class's superclass", &super_span)?;
        let RuntimeValue::Class(ref super_cls) = sv else {
            return Err(EvalError::Runtime(
                problem_err(Problem::NotAClass {
                    class_name: sv.class_name_wtf8(),
                    operator: Wtf8String::from("extends"),
                })
                .with_span(super_span),
            ));
        };
        let super_cls = super_cls.clone();

        let mut method_table: HashMap<Wtf8String, (UserClassId, u32)> = HashMap::new();
        let mut static_method_table: HashMap<Wtf8String, (UserClassId, u32)> = HashMap::new();
        match &super_cls {
            ClassObject::Class(BuiltinClass::Object) => {}
            ClassObject::UserClass(uh) => {
                if uh.is_final {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::NotExtendable {
                            class_name: uh.name.clone(),
                            sealed: None,
                        })
                        .with_span(super_span),
                    ));
                }
                let super_entry = self.heap.user_class(uh.id);
                method_table = super_entry.method_table.clone();
                static_method_table = super_entry.static_method_table.clone();
                let own_name = cc
                    .name
                    .clone()
                    .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
                // Check final instance method overrides first, then final static
                // method overrides (matching `FabricUserClass` constructor order).
                let mut cur_super = Some(uh.clone());
                while let Some(sc) = cur_super {
                    let se = self.heap.user_class(sc.id);
                    let scc = &se.code.classes[se.class_idx.0 as usize];
                    for (mname, _) in &cc.methods {
                        if scc.final_method_names.contains(mname) {
                            return Err(EvalError::Runtime(
                                problem_err(Problem::MethodNotOverridable {
                                    class_name: own_name,
                                    name: mname.clone(),
                                    superclass_name: sc.name.clone(),
                                    is_static: None,
                                })
                                .with_span(class_span),
                            ));
                        }
                    }
                    cur_super = match sc.superclass.as_ref() {
                        ClassObject::UserClass(parent) => Some(parent.clone()),
                        _ => None,
                    };
                }
                let mut cur_super = Some(uh.clone());
                while let Some(sc) = cur_super {
                    let se = self.heap.user_class(sc.id);
                    let scc = &se.code.classes[se.class_idx.0 as usize];
                    for (mname, _) in &cc.static_methods {
                        if scc.static_final_method_names.contains(mname) {
                            return Err(EvalError::Runtime(
                                problem_err(Problem::MethodNotOverridable {
                                    class_name: own_name,
                                    name: mname.clone(),
                                    superclass_name: sc.name.clone(),
                                    is_static: Some(true),
                                })
                                .with_span(class_span),
                            ));
                        }
                    }
                    cur_super = match sc.superclass.as_ref() {
                        ClassObject::UserClass(parent) => Some(parent.clone()),
                        _ => None,
                    };
                }
            }
            ClassObject::Class(bc) => {
                let is_sealed = matches!(
                    bc,
                    BuiltinClass::Any
                        | BuiltinClass::Value
                        | BuiltinClass::DataFormat
                        | BuiltinClass::InputStream
                );
                return Err(EvalError::Runtime(
                    problem_err(Problem::NotExtendable {
                        class_name: super_cls.name_wtf8(),
                        sealed: is_sealed.then_some(true),
                    })
                    .with_span(super_span),
                ));
            }
            ClassObject::Metaclass(_) | ClassObject::UserMetaclass(_) => {
                return Err(EvalError::Runtime(
                    problem_err(Problem::NotExtendable {
                        class_name: super_cls.name_wtf8(),
                        sealed: None,
                    })
                    .with_span(super_span),
                ));
            }
        }

        let captures = self.populate_captures(&cc.capture_specs);

        let (class_iota, meta_iota) = cc
            .iota_override
            .unwrap_or_else(|| (self.alloc_iota_id(), self.alloc_iota_id()));

        let name = cc
            .name
            .clone()
            .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
        let iota_name = cc.name.clone();
        let mut meta_buf = Wtf8Buf::new();
        meta_buf.push_str("metaclass ");
        meta_buf.push_wtf8(&name);
        let meta_name = meta_buf.into_string();
        let meta_iota_name = iota_name.as_ref().map(|n| {
            let mut mb = Wtf8Buf::new();
            mb.push_str("metaclass ");
            mb.push_wtf8(n);
            mb.into_string()
        });

        let handle = UserClassHandle {
            id: UserClassId(0),
            iota: class_iota,
            meta_iota,
            name,
            iota_name,
            meta_name,
            meta_iota_name,
            is_final: cc.is_final,
            superclass: Arc::new(super_cls),
        };
        let allocated = self.heap.alloc_user_class(UserClassEntry {
            code: Rc::clone(&code),
            class_idx: class_code_id,
            handle,
            captures,
            guards: ClassResolvedGuards {
                resolved: false,
                ctor: ResolvedFnGuards::default(),
                methods: vec![ResolvedFnGuards::default(); cc.methods.len()],
                helpers: vec![ResolvedFnGuards::default(); cc.helpers.len()],
                static_methods: vec![ResolvedFnGuards::default(); cc.static_methods.len()],
                static_helpers: vec![ResolvedFnGuards::default(); cc.static_helpers.len()],
            },
            method_table,
            static_method_table,
            static_levels: Vec::new(),
            ready: false,
        });

        {
            let entry = self.heap.user_class_mut(allocated.id);
            for (i, (mname, _)) in cc.methods.iter().enumerate() {
                entry
                    .method_table
                    .insert(mname.clone(), (allocated.id, i as u32));
            }
            for (i, (mname, _)) in cc.static_methods.iter().enumerate() {
                entry
                    .static_method_table
                    .insert(mname.clone(), (allocated.id, i as u32));
            }
            if let Some(self_slot) = cc.self_capture_slot {
                entry.captures[self_slot as usize] = CaptureSlot::Value(Some(RuntimeValue::Class(
                    ClassObject::UserClass(allocated.clone()),
                )));
            }
        }

        Ok(allocated)
    }

    fn start_def_run(
        &mut self,
        stmt_id: StmtId,
        count: usize,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let CompiledStmt::DefRun { entries, .. } = &code.stmts[stmt_id.0 as usize] else {
            unreachable!("start_def_run points to CompiledStmt::DefRun");
        };
        let mut cells = Vec::with_capacity(count);
        for (slot, name, _) in entries {
            let cid = self.heap.alloc_pending_cell(name.clone());
            self.frame_mut().locals[*slot as usize] = LocalSlot::Cell(cid);
            cells.push(cid);
        }
        let st = Box::new(DefRunState {
            stmt_id,
            cells,
            next_idx: 0,
            created: Vec::with_capacity(count),
            span,
        });
        self.advance_def_run(st)
    }

    fn advance_def_run(&mut self, mut st: Box<DefRunState>) -> Result<VmAction, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let CompiledStmt::DefRun { entries, .. } = &code.stmts[st.stmt_id.0 as usize] else {
            unreachable!("advance_def_run points to CompiledStmt::DefRun");
        };
        while st.next_idx < entries.len() {
            let (_, _, def) = entries[st.next_idx];
            match def {
                CompiledDef::Fn(func_code_id) => {
                    let fc = &code.funcs[func_code_id.0 as usize];
                    let captures = self.populate_captures(&fc.capture_specs);
                    let deferred_guards = if !fc.arg_guards.is_empty() || fc.result_guard.is_some()
                    {
                        let arg_sources = fc
                            .arg_guards
                            .iter()
                            .map(|g| self.snapshot_var_loc(g.loc))
                            .collect();
                        let result_source = fc
                            .result_guard
                            .as_ref()
                            .map(|rg| self.snapshot_var_loc(rg.guard.loc));
                        Some(DeferredFnGuards {
                            arg_sources,
                            result_source,
                        })
                    } else {
                        None
                    };
                    let iota_id = fc.iota_override.unwrap_or_else(|| self.alloc_iota_id());
                    let handle = self.heap.alloc_func(FuncEntry {
                        code: Rc::clone(&code),
                        func_idx: func_code_id,
                        iota_id,
                        name: fc.name.clone(),
                        captures,
                        arg_guards: Vec::new(),
                        result_guard: None,
                        deferred_guards,
                    });
                    let cid = st.cells[st.next_idx];
                    self.heap.settle_cell(cid);
                    self.heap.write_cell(
                        cid,
                        Some(RuntimeValue::Function(handle.clone())),
                        self.checkpoint.as_deref_mut(),
                    );
                    st.created.push(DefRunCreated::Fn(handle.id));
                    st.next_idx += 1;
                }
                CompiledDef::Class(class_code_id) => {
                    return self.start_make_class(class_code_id, MakeClassAfter::DefRun(st));
                }
            }
        }

        // Pass 2: resolve all run-level guards in text order.
        let pass2_res = (|| -> Result<Vec<PendingStaticClass>, EvalError> {
            for item in &st.created {
                match *item {
                    DefRunCreated::Fn(fid) => {
                        self.resolve_deferred_func_guards(fid)?;
                    }
                    DefRunCreated::Class(cls_id) => {
                        self.resolve_class_guards(cls_id)?;
                    }
                }
            }
            // Pass 3a: set up every class's static side (allocating static
            // helpers in run order, marking classes with no static constructors
            // ready immediately) before running any static constructor.
            let mut pending = Vec::new();
            for item in &st.created {
                if let DefRunCreated::Class(cls_id) = *item {
                    let ctors = self.set_up_static_levels(cls_id)?;
                    if ctors.is_empty() {
                        self.heap.user_class_mut(cls_id).ready = true;
                    } else {
                        pending.push((cls_id, ctors));
                    }
                }
            }
            Ok(pending)
        })();

        for cid in &st.cells {
            self.heap.settle_cell(*cid);
        }
        let pending = pass2_res.map_err(|e| attach_span_stamped(e, &st.span))?;
        if pending.is_empty() {
            return Ok(VmAction::Value(None));
        }
        self.advance_static_ctors(Box::new(StaticInitBatch {
            classes: pending,
            cls_idx: 0,
            ctor_idx: 0,
            return_class: None,
            err_span: st.span,
        }))
    }

    fn set_up_static_levels(
        &mut self,
        cls_id: UserClassId,
    ) -> Result<Vec<(UserClassId, u16, FuncCodeId)>, EvalError> {
        let receiver_handle = self.heap.user_class(cls_id).handle.clone();
        let mut chain: Vec<UserClassHandle> = Vec::new();
        let mut cur = Some(receiver_handle.clone());
        while let Some(ch) = cur {
            let next = match ch.superclass.as_ref() {
                ClassObject::UserClass(parent) => Some(parent.clone()),
                _ => None,
            };
            chain.push(ch);
            cur = next;
        }
        chain.reverse();

        let mut pending_ctors = Vec::new();
        for (lvl_idx, lvl_ch) in chain.iter().enumerate() {
            self.resolve_class_guards(lvl_ch.id)?;
            let (lvl_code, lvl_cidx, lvl_sm_guards, lvl_sh_guards) = {
                let entry = self.heap.user_class(lvl_ch.id);
                (
                    Rc::clone(&entry.code),
                    entry.class_idx,
                    entry.guards.static_methods.clone(),
                    entry.guards.static_helpers.clone(),
                )
            };
            let lcc = &lvl_code.classes[lvl_cidx.0 as usize];
            if !lcc.has_statics {
                self.heap
                    .user_class_mut(cls_id)
                    .static_levels
                    .push(StaticLevel {
                        class_id: lvl_ch.id,
                        slots: Vec::new(),
                        var_cells: Vec::new(),
                        named_slots: HashMap::new(),
                        static_method_guards: Vec::new(),
                        static_helper_ids: Vec::new(),
                    });
                continue;
            }

            let mut slots = vec![CaptureSlot::Value(None); lcc.static_level_slot_count as usize];
            slots[lcc.static_this_slot as usize] = CaptureSlot::Value(Some(RuntimeValue::Class(
                ClassObject::UserClass(receiver_handle.clone()),
            )));
            slots[lcc.static_class_slot as usize] = CaptureSlot::Value(Some(RuntimeValue::Class(
                ClassObject::UserClass(lvl_ch.clone()),
            )));
            let mut var_cells = Vec::new();
            let mut named_slots = HashMap::new();
            for v in &lcc.static_vars {
                let cid = self.heap.alloc_cell(None, None);
                slots[v.level_slot as usize] = CaptureSlot::Cell(cid);
                named_slots.insert(v.name.clone(), v.level_slot);
                if !v.member_class {
                    var_cells.push((v.name.clone(), cid));
                }
            }

            let mut static_helper_ids = Vec::with_capacity(lcc.static_helpers.len());
            let mut helper_pairs = Vec::with_capacity(lcc.static_helpers.len());
            for (i, (hname, hfid, hslot)) in lcc.static_helpers.iter().enumerate() {
                let iota_id = self.alloc_iota_id();
                let hg = &lvl_sh_guards[i];
                let fh = self.heap.alloc_func(FuncEntry {
                    code: Rc::clone(&lvl_code),
                    func_idx: *hfid,
                    iota_id,
                    name: Some(hname.clone()),
                    captures: Vec::new(),
                    arg_guards: hg.arg_guards.clone(),
                    result_guard: hg.result_guard.clone(),
                    deferred_guards: None,
                });
                static_helper_ids.push(fh.id);
                helper_pairs.push((fh.id, *hfid));
                slots[*hslot as usize] = CaptureSlot::Value(Some(RuntimeValue::Function(fh)));
                named_slots.insert(hname.clone(), *hslot);
            }

            self.heap
                .user_class_mut(cls_id)
                .static_levels
                .push(StaticLevel {
                    class_id: lvl_ch.id,
                    slots,
                    var_cells,
                    named_slots,
                    static_method_guards: lvl_sm_guards,
                    static_helper_ids,
                });

            if !helper_pairs.is_empty() {
                let env = Some(ClassEnv::Static {
                    definer_cls_id: lvl_ch.id,
                    receiver_cls_id: cls_id,
                    level_idx: lvl_idx as u16,
                });
                for (fid, hfid) in helper_pairs {
                    let hfc = &lvl_code.funcs[hfid.0 as usize];
                    let caps = self.populate_captures_with_env(&hfc.capture_specs, env);
                    self.heap.func_mut(fid).captures = caps;
                }
            }

            if let Some(sc_id) = lcc.static_ctor {
                pending_ctors.push((lvl_ch.id, lvl_idx as u16, sc_id));
            }
        }
        Ok(pending_ctors)
    }

    fn advance_static_ctors(
        &mut self,
        mut batch: Box<StaticInitBatch>,
    ) -> Result<VmAction, EvalError> {
        loop {
            if batch.cls_idx >= batch.classes.len() {
                return Ok(VmAction::Value(
                    batch
                        .return_class
                        .map(|h| RuntimeValue::Class(ClassObject::UserClass(h))),
                ));
            }
            let receiver_cls_id = batch.classes[batch.cls_idx].0;
            if batch.ctor_idx >= batch.classes[batch.cls_idx].1.len() {
                self.heap.user_class_mut(receiver_cls_id).ready = true;
                batch.cls_idx += 1;
                batch.ctor_idx = 0;
                continue;
            }
            let (definer_cls_id, lvl_idx, sc_id) = batch.classes[batch.cls_idx].1[batch.ctor_idx];
            batch.ctor_idx += 1;
            let def_code = Rc::clone(&self.heap.user_class(definer_cls_id).code);
            let call_span = {
                let rec = self.heap.user_class(receiver_cls_id);
                let rec_span = &rec.code.classes[rec.class_idx.0 as usize].span;
                if rec_span.start.is_some() {
                    stamp_span(rec_span, &rec.code.source)
                } else {
                    batch.err_span.clone()
                }
            };
            self.cont_stack.push(Cont::RunStaticCtors(batch));
            return self.invoke_func_code(
                def_code,
                sc_id,
                None,
                Some(ClassEnv::Static {
                    definer_cls_id,
                    receiver_cls_id,
                    level_idx: lvl_idx,
                }),
                None,
                Vec::new(),
                None,
                Vec::new(),
                BTreeMap::new(),
                Some(call_span.clone()),
                call_span,
            );
        }
    }

    fn eval_static_ref_target(
        &mut self,
        target_val: Option<RuntimeValue>,
        member_name: &Wtf8String,
        stands_in: StaticRefContext,
        this_val: Option<RuntimeValue>,
    ) -> Result<VmAction, EvalError> {
        let Some(RuntimeValue::Class(ClassObject::UserClass(ref level_uh))) = target_val else {
            unreachable!("StaticRef target evaluates to a UserClass");
        };
        let (receiver_cls_id, guarded) = match stands_in {
            StaticRefContext::Static => {
                let Some(RuntimeValue::Class(ClassObject::UserClass(ref recv_uh))) = this_val
                else {
                    unreachable!("StaticRef(Static) `this` is a UserClass");
                };
                (recv_uh.id, false)
            }
            StaticRefContext::Instance => {
                let Some(RuntimeValue::UserObject(ref oh)) = this_val else {
                    unreachable!("StaticRef(Instance) `this` is a UserObject");
                };
                (oh.class.id, true)
            }
            StaticRefContext::Nested => (level_uh.id, true),
        };
        let recv_entry = self.heap.user_class(receiver_cls_id);
        if guarded && !recv_entry.ready {
            // Match JS `ClassStateExec`: unspanned `ObjectNotReady` inherits
            // the innermost enclosing expression, statement, or call span.
            let class_name = recv_entry.handle.name.clone();
            let mut err = problem_err(Problem::ObjectNotReady {
                class_name,
                is_static: Some(true),
            })
            .ending_run();
            if let Some(span) = self.enclosing_eval_span() {
                err = err.with_span(span);
            }
            return Err(EvalError::Runtime(err));
        }
        let lvl = recv_entry
            .static_levels
            .iter()
            .find(|l| l.class_id == level_uh.id)
            .expect("StaticRef level present on receiver class");
        let &slot_idx = lvl
            .named_slots
            .get(member_name)
            .expect("StaticRef member present in static level");
        let val = match &lvl.slots[slot_idx as usize] {
            CaptureSlot::Value(v) => v.clone(),
            CaptureSlot::Cell(cid) => self.heap.cell(*cid).value.clone(),
        };
        Ok(VmAction::Value(val))
    }

    /// Walks `cont_stack` and `call_stack` from innermost to outermost to find
    /// the span an unspanned `ClassStateExec` `ObjectNotReady` error inherits
    /// from its innermost enclosing expression, statement, or call site.
    fn enclosing_eval_span(&self) -> Option<Span> {
        let mut frame_idx = self.call_stack.len().checked_sub(1)?;
        for cont in self.cont_stack.iter().rev() {
            let candidate = match cont {
                Cont::Block {
                    stmts_expr: Some(eid),
                    ..
                } => {
                    let frame = &self.call_stack[frame_idx];
                    if let CompiledExpr::Block { span, .. } = &frame.code.exprs[eid.0 as usize] {
                        span.start.map(|_| stamp_span(span, &frame.code.source))
                    } else {
                        None
                    }
                }
                Cont::FnReturn { .. } => {
                    let cs = self.call_stack[frame_idx].call_site.clone();
                    frame_idx = frame_idx.saturating_sub(1);
                    cs.filter(|s| s.start.is_some())
                }
                Cont::ThrowProblem { span, .. }
                | Cont::ThrowKeywords { span, .. }
                | Cont::LocalBreak { span, .. }
                | Cont::Return { span, .. }
                | Cont::Unary { span, .. }
                | Cont::BinaryLeft { span, .. }
                | Cont::BinaryRight { span, .. }
                | Cont::IfTest { span, .. }
                | Cont::Get { span, .. }
                | Cont::CallTarget { span, .. }
                | Cont::MessageNameComputed { span, .. }
                | Cont::CallArgs { span, .. }
                | Cont::ApplyMessageTarget { span, .. }
                | Cont::ApplyMessageMsg { span, .. }
                | Cont::IndexTarget { span, .. }
                | Cont::IndexKey { span, .. }
                | Cont::Array { span, .. }
                | Cont::Record { span, .. }
                | Cont::PickleTag { span, .. }
                | Cont::PicklePayload { span, .. } => span.start.map(|_| span.clone()),
                Cont::Const { stmt_span, .. }
                | Cont::Let { stmt_span, .. }
                | Cont::Assign { stmt_span, .. }
                | Cont::AssignCompoundResult { stmt_span, .. } => {
                    stmt_span.start.map(|_| stmt_span.clone())
                }
                Cont::MakeClassSuper { super_span, .. } => {
                    super_span.start.map(|_| super_span.clone())
                }
                Cont::TemplateEval(st) => st.span.start.map(|_| st.span.clone()),
                Cont::Interpolate(st) => st.call_span.start.map(|_| st.call_span.clone()),
                Cont::RunStaticCtors(batch) => {
                    if batch.cls_idx < batch.classes.len() {
                        let rec = self.heap.user_class(batch.classes[batch.cls_idx].0);
                        let sp = &rec.code.classes[rec.class_idx.0 as usize].span;
                        sp.start.map(|_| stamp_span(sp, &rec.code.source))
                    } else {
                        None
                    }
                }
                Cont::Block {
                    stmts_expr: None, ..
                }
                | Cont::BlockExit { .. }
                | Cont::Loop { .. }
                | Cont::TryCatch { .. }
                | Cont::TryFinally { .. }
                | Cont::FinallyResume { .. }
                | Cont::BlockResult { .. }
                | Cont::GuardCheckAfter { .. }
                | Cont::GuardEval(_)
                | Cont::CoercionAfterOpAs { .. }
                | Cont::CoercionAfterOpAsFrom { .. }
                | Cont::StaticRefTarget { .. }
                | Cont::FinishConstruct { .. }
                | Cont::LogicalLeft { .. }
                | Cont::LogicalRight { .. }
                | Cont::VoidWrangler { .. }
                | Cont::IsPresent
                | Cont::CollectionIter(_) => None,
            };
            if candidate.is_some() {
                return candidate;
            }
        }
        None
    }

    fn resolve_class_guards(&mut self, cls_id: UserClassId) -> Result<(), EvalError> {
        if self.heap.user_class(cls_id).guards.resolved {
            return Ok(());
        }
        let (code, class_idx) = {
            let entry = self.heap.user_class(cls_id);
            (Rc::clone(&entry.code), entry.class_idx)
        };
        let cc = &code.classes[class_idx.0 as usize];

        let eval_fn_guards = |fc_id: FuncCodeId| -> Result<ResolvedFnGuards, EvalError> {
            let fc = &code.funcs[fc_id.0 as usize];
            let mut arg_guards = Vec::with_capacity(fc.arg_guards.len());
            for g in &fc.arg_guards {
                if g.is_static_member {
                    arg_guards.push(None);
                } else {
                    arg_guards.push(Some(self.eval_guard_in_class(cls_id, g)?));
                }
            }
            let result_guard = if let Some(ref rg) = fc.result_guard {
                if rg.guard.is_static_member {
                    None
                } else {
                    let (gv, gspan) = self.eval_guard_in_class(cls_id, &rg.guard)?;
                    Some((gv, gspan, rg.optional))
                }
            } else {
                None
            };
            Ok(ResolvedFnGuards {
                arg_guards,
                result_guard,
            })
        };

        let ctor_guards = eval_fn_guards(cc.ctor)?;
        let mut method_guards = Vec::with_capacity(cc.methods.len());
        for &(_, mid) in &cc.methods {
            method_guards.push(eval_fn_guards(mid)?);
        }
        let mut helper_guards = Vec::with_capacity(cc.helpers.len());
        for &(_, hid, _) in &cc.helpers {
            helper_guards.push(eval_fn_guards(hid)?);
        }
        let mut static_method_guards = Vec::with_capacity(cc.static_methods.len());
        for &(_, smid) in &cc.static_methods {
            static_method_guards.push(eval_fn_guards(smid)?);
        }
        let mut static_helper_guards = Vec::with_capacity(cc.static_helpers.len());
        for &(_, shid, _) in &cc.static_helpers {
            static_helper_guards.push(eval_fn_guards(shid)?);
        }

        let guards = &mut self.heap.user_class_mut(cls_id).guards;
        guards.ctor = ctor_guards;
        guards.methods = method_guards;
        guards.helpers = helper_guards;
        guards.static_methods = static_method_guards;
        guards.static_helpers = static_helper_guards;
        guards.resolved = true;
        Ok(())
    }

    fn construct_user_object(
        &mut self,
        cls_handle: UserClassHandle,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_span: Span,
    ) -> Result<VmAction, EvalError> {
        self.resolve_class_guards(cls_handle.id)?;

        // Collect class levels from topmost user superclass down to `cls_handle`.
        let mut chain: Vec<UserClassHandle> = Vec::new();
        let mut cur = Some(cls_handle.clone());
        while let Some(ch) = cur {
            let next = match ch.superclass.as_ref() {
                ClassObject::UserClass(parent) => Some(parent.clone()),
                _ => None,
            };
            chain.push(ch);
            cur = next;
        }
        chain.reverse();

        // Validate simple zero-arg constructor arity before allocating the object.
        let (own_code, own_class_idx, ctor_id, ctor_is_simple_zero_arg) = {
            let entry = self.heap.user_class(cls_handle.id);
            let cc = &entry.code.classes[entry.class_idx.0 as usize];
            (
                Rc::clone(&entry.code),
                entry.class_idx,
                cc.ctor,
                cc.ctor_is_simple_zero_arg,
            )
        };
        let _ = own_class_idx;

        if ctor_is_simple_zero_arg {
            let new_name = Wtf8String::from("op new");
            check_no_keywords(&new_name, &keywords)
                .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
            check_positional_count(&new_name, 0, Some(0), pos_args.len())
                .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
        }

        let obj_iota = self.alloc_iota_id();

        let mut levels = Vec::with_capacity(chain.len());
        for lvl_ch in &chain {
            self.resolve_class_guards(lvl_ch.id)?;
            let (lvl_code, lvl_cidx) = {
                let entry = self.heap.user_class(lvl_ch.id);
                (Rc::clone(&entry.code), entry.class_idx)
            };
            let lcc = &lvl_code.classes[lvl_cidx.0 as usize];
            let mut slots = vec![CaptureSlot::Value(None); lcc.level_slot_count as usize];
            slots[lcc.class_slot as usize] = CaptureSlot::Value(Some(RuntimeValue::Class(
                ClassObject::UserClass(lvl_ch.clone()),
            )));
            let mut var_cells = Vec::with_capacity(lcc.vars.len());
            for v in &lcc.vars {
                let cid = self.heap.alloc_cell(None, None);
                slots[v.level_slot as usize] = CaptureSlot::Cell(cid);
                if !v.member_class {
                    var_cells.push((v.name.clone(), cid));
                }
            }
            levels.push(ObjectLevel {
                class_id: lvl_ch.id,
                slots,
                var_cells,
            });
        }

        let obj_handle = self
            .heap
            .alloc_user_object(cls_handle.clone(), obj_iota, levels);

        // Bind `this` and allocate helper closures on each level.
        for (lvl_idx, lvl_ch) in chain.iter().enumerate() {
            let (lvl_code, lvl_cidx, helper_guards) = {
                let entry = self.heap.user_class(lvl_ch.id);
                (
                    Rc::clone(&entry.code),
                    entry.class_idx,
                    entry.guards.helpers.clone(),
                )
            };
            let lcc = &lvl_code.classes[lvl_cidx.0 as usize];
            self.heap.user_object_mut(obj_handle.id).levels[lvl_idx].slots
                [lcc.this_slot as usize] =
                CaptureSlot::Value(Some(RuntimeValue::UserObject(obj_handle.clone())));

            if !lcc.helpers.is_empty() {
                let mut helper_ids = Vec::with_capacity(lcc.helpers.len());
                for (i, (hname, hfid, hslot)) in lcc.helpers.iter().enumerate() {
                    let iota_id = self.alloc_iota_id();
                    let hg = &helper_guards[i];
                    let fh = self.heap.alloc_func(FuncEntry {
                        code: Rc::clone(&lvl_code),
                        func_idx: *hfid,
                        iota_id,
                        name: Some(hname.clone()),
                        captures: Vec::new(),
                        arg_guards: hg.arg_guards.clone(),
                        result_guard: hg.result_guard.clone(),
                        deferred_guards: None,
                    });
                    helper_ids.push((fh.id, *hfid));
                    self.heap.user_object_mut(obj_handle.id).levels[lvl_idx].slots
                        [*hslot as usize] = CaptureSlot::Value(Some(RuntimeValue::Function(fh)));
                }
                let env = Some(ClassEnv::Instance {
                    definer_cls_id: lvl_ch.id,
                    obj_id: obj_handle.id,
                    level_idx: lvl_idx as u16,
                });
                for (fid, hfid) in helper_ids {
                    let hfc = &lvl_code.funcs[hfid.0 as usize];
                    let caps = self.populate_captures_with_env(&hfc.capture_specs, env);
                    self.heap.func_mut(fid).captures = caps;
                }
            }
        }

        let own_lvl_idx = (chain.len() - 1) as u16;
        let ctor_guards = self.heap.user_class(cls_handle.id).guards.ctor.clone();

        self.cont_stack.push(Cont::FinishConstruct {
            obj: obj_handle.clone(),
        });
        self.invoke_func_code(
            own_code,
            ctor_id,
            None,
            Some(ClassEnv::Instance {
                definer_cls_id: cls_handle.id,
                obj_id: obj_handle.id,
                level_idx: own_lvl_idx,
            }),
            None,
            ctor_guards.arg_guards,
            ctor_guards.result_guard,
            pos_args,
            keywords,
            Some(call_span.clone()),
            call_span,
        )
    }

    fn eval_super_construct(
        &mut self,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        let Some(ClassEnv::Instance {
            definer_cls_id: cls_id,
            obj_id,
            level_idx: lvl_idx,
        }) = self.frame().class_env
        else {
            unreachable!("SuperConstruct inside instance class constructor");
        };
        let (super_cls, is_default_pass, ctor_span, code_source) = {
            let entry = self.heap.user_class(cls_id);
            let cc = &entry.code.classes[entry.class_idx.0 as usize];
            (
                Arc::clone(&entry.handle.superclass),
                cc.ctor_is_default_pass,
                cc.ctor_span.clone(),
                Rc::clone(&entry.code.source),
            )
        };
        let err_span = if is_default_pass {
            // A class with no written constructor has a frame for its own
            // initializers, which have now finished, and none for passing the
            // arguments on to its superclass's constructor.
            self.frame_mut().call_site = None;
            self.frame().ctor_call_span.clone().unwrap_or(span)
        } else if span.start.is_some() {
            span
        } else if ctor_span.start.is_some() {
            stamp_span(&ctor_span, &code_source)
        } else {
            self.frame().ctor_call_span.clone().unwrap_or(span)
        };
        match super_cls.as_ref() {
            ClassObject::Class(BuiltinClass::Object) => {
                let new_name = Wtf8String::from("op new");
                check_no_keywords(&new_name, &keywords)
                    .map_err(|e| EvalError::Runtime(e.with_span(err_span.clone())))?;
                check_positional_count(&new_name, 0, Some(0), pos_args.len())
                    .map_err(|e| EvalError::Runtime(e.with_span(err_span)))?;
                Ok(VmAction::Value(None))
            }
            ClassObject::UserClass(super_uh) => {
                self.resolve_class_guards(super_uh.id)?;
                let (super_code, ctor_id, ctor_is_simple_zero_arg, ctor_guards) = {
                    let entry = self.heap.user_class(super_uh.id);
                    let cc = &entry.code.classes[entry.class_idx.0 as usize];
                    (
                        Rc::clone(&entry.code),
                        cc.ctor,
                        cc.ctor_is_simple_zero_arg,
                        entry.guards.ctor.clone(),
                    )
                };
                if ctor_is_simple_zero_arg {
                    let new_name = Wtf8String::from("op new");
                    check_no_keywords(&new_name, &keywords)
                        .map_err(|e| EvalError::Runtime(e.with_span(err_span.clone())))?;
                    check_positional_count(&new_name, 0, Some(0), pos_args.len())
                        .map_err(|e| EvalError::Runtime(e.with_span(err_span.clone())))?;
                }
                self.invoke_func_code(
                    super_code,
                    ctor_id,
                    None,
                    Some(ClassEnv::Instance {
                        definer_cls_id: super_uh.id,
                        obj_id,
                        level_idx: lvl_idx - 1,
                    }),
                    None,
                    ctor_guards.arg_guards,
                    ctor_guards.result_guard,
                    pos_args,
                    keywords,
                    Some(err_span.clone()),
                    err_span,
                )
            }
            _ => unreachable!("validated superclass is Object or UserClass"),
        }
    }

    /// Dispatches a binary operator (`+`, `-`, `*`, `/`, `%`, `**`, `<<`, `>>`,
    /// `&`, `^`, `|`) on a user-defined object, matching JS
    /// `FabricIntrinsics.#callBinary`: checks readiness, invokes the class's
    /// `op <sym>` method if defined, and otherwise reports `ClassLacksMethod`.
    fn dispatch_user_object_binary_op(
        &mut self,
        oh: UserObjectHandle,
        infix_name: &'static str,
        op_name: &str,
        rhs: RuntimeValue,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        let obj = self.heap.user_object(oh.id);
        if !obj.ready {
            return Err(self.with_builtin_frame(
                EvalError::Runtime(
                    problem_err(Problem::ObjectNotReady {
                        class_name: oh.class.name.clone(),
                        is_static: None,
                    })
                    .ending_run()
                    .with_span(span),
                ),
                infix_name,
                "core:base",
            ));
        }
        let method_name = Wtf8String::from(op_name);
        if !self
            .heap
            .user_class(oh.class.id)
            .method_table
            .contains_key(&method_name)
        {
            return Err(self.with_builtin_frame(
                EvalError::Runtime(
                    problem_err(Problem::ClassLacksMethod {
                        name: method_name,
                        class_name: oh.class.name.clone(),
                    })
                    .with_span(span),
                ),
                infix_name,
                "core:base",
            ));
        }
        self.dispatch_user_object_method_with_built_ins(
            oh,
            method_name,
            vec![rhs],
            BTreeMap::new(),
            span,
            CallBuiltIns::single(infix_name, "core:base"),
        )
    }

    fn dispatch_user_object_op(
        &mut self,
        oh: UserObjectHandle,
        op_name: &str,
        pos_args: Vec<RuntimeValue>,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        self.dispatch_user_object_method(
            oh,
            Wtf8String::from(op_name),
            pos_args,
            BTreeMap::new(),
            span,
        )
    }

    fn dispatch_user_object_method(
        &mut self,
        oh: UserObjectHandle,
        method_name: Wtf8String,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_span: Span,
    ) -> Result<VmAction, EvalError> {
        self.dispatch_user_object_method_with_built_ins(
            oh,
            method_name,
            pos_args,
            keywords,
            call_span,
            CallBuiltIns::none(),
        )
    }

    fn dispatch_user_object_method_with_built_ins(
        &mut self,
        oh: UserObjectHandle,
        method_name: Wtf8String,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_span: Span,
        built_ins: CallBuiltIns,
    ) -> Result<VmAction, EvalError> {
        let obj = self.heap.user_object(oh.id);
        if !obj.ready {
            self.settle_err_built_ins(built_ins.for_call);
            return Err(EvalError::Runtime(
                problem_err(Problem::ObjectNotReady {
                    class_name: oh.class.name.clone(),
                    is_static: None,
                })
                .ending_run()
                .with_span(call_span),
            ));
        }
        let Some(&(def_cls_id, method_idx)) = self
            .heap
            .user_class(oh.class.id)
            .method_table
            .get(&method_name)
        else {
            self.settle_err_built_ins(built_ins.for_call);
            return Err(EvalError::Runtime(
                missing_method_error(&RuntimeValue::UserObject(oh), &method_name)
                    .with_span(call_span),
            ));
        };
        self.resolve_class_guards(def_cls_id)?;
        let lvl_idx = self
            .heap
            .user_object(oh.id)
            .levels
            .iter()
            .position(|l| l.class_id == def_cls_id)
            .expect("definer class level present on object") as u16;
        let (code, func_code_id, guards) = {
            let def_entry = self.heap.user_class(def_cls_id);
            let cc = &def_entry.code.classes[def_entry.class_idx.0 as usize];
            (
                Rc::clone(&def_entry.code),
                cc.methods[method_idx as usize].1,
                def_entry.guards.methods[method_idx as usize].clone(),
            )
        };
        self.invoke_func_code_with_built_ins(
            code,
            func_code_id,
            None,
            Some(ClassEnv::Instance {
                definer_cls_id: def_cls_id,
                obj_id: oh.id,
                level_idx: lvl_idx,
            }),
            Some(method_name),
            guards.arg_guards,
            guards.result_guard,
            pos_args,
            keywords,
            Some(call_span.clone()),
            call_span,
            built_ins,
        )
    }

    fn dispatch_user_class_binary_op(
        &mut self,
        uh: UserClassHandle,
        infix_name: &'static str,
        op_name: &str,
        rhs: RuntimeValue,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        let cls = self.heap.user_class(uh.id);
        if !cls.ready {
            return Err(self.with_builtin_frame(
                EvalError::Runtime(
                    problem_err(Problem::ObjectNotReady {
                        class_name: uh.name.clone(),
                        is_static: Some(true),
                    })
                    .ending_run()
                    .with_span(span),
                ),
                infix_name,
                "core:base",
            ));
        }
        let method_name = Wtf8String::from(op_name);
        if !cls.static_method_table.contains_key(&method_name) {
            return Err(self.with_builtin_frame(
                EvalError::Runtime(
                    problem_err(Problem::ClassLacksMethod {
                        class_name: uh.meta_name.clone(),
                        name: method_name,
                    })
                    .with_span(span),
                ),
                infix_name,
                "core:base",
            ));
        }
        self.dispatch_user_class_method_with_built_ins(
            uh,
            method_name,
            vec![rhs],
            BTreeMap::new(),
            span,
            CallBuiltIns::single(infix_name, "core:base"),
        )
    }

    fn dispatch_user_class_op(
        &mut self,
        uh: UserClassHandle,
        op_name: &str,
        pos_args: Vec<RuntimeValue>,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        self.dispatch_user_class_method(
            uh,
            Wtf8String::from(op_name),
            pos_args,
            BTreeMap::new(),
            span,
        )
    }

    fn dispatch_user_class_method(
        &mut self,
        uh: UserClassHandle,
        method_name: Wtf8String,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_span: Span,
    ) -> Result<VmAction, EvalError> {
        self.dispatch_user_class_method_with_built_ins(
            uh,
            method_name,
            pos_args,
            keywords,
            call_span,
            CallBuiltIns::none(),
        )
    }

    fn dispatch_user_class_method_with_built_ins(
        &mut self,
        uh: UserClassHandle,
        method_name: Wtf8String,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_span: Span,
        built_ins: CallBuiltIns,
    ) -> Result<VmAction, EvalError> {
        let cls = self.heap.user_class(uh.id);
        if !cls.ready {
            self.settle_err_built_ins(built_ins.for_call);
            return Err(EvalError::Runtime(
                problem_err(Problem::ObjectNotReady {
                    class_name: uh.name.clone(),
                    is_static: Some(true),
                })
                .ending_run()
                .with_span(call_span),
            ));
        }
        let Some(&(def_cls_id, method_idx)) = cls.static_method_table.get(&method_name) else {
            self.settle_err_built_ins(built_ins.for_call);
            return Err(EvalError::Runtime(
                missing_method_error(
                    &RuntimeValue::Class(ClassObject::UserClass(uh)),
                    &method_name,
                )
                .with_span(call_span),
            ));
        };
        let lvl_idx = cls
            .static_levels
            .iter()
            .position(|l| l.class_id == def_cls_id)
            .expect("definer static level present on class") as u16;
        let guards =
            cls.static_levels[lvl_idx as usize].static_method_guards[method_idx as usize].clone();
        let (code, func_code_id) = {
            let def_entry = self.heap.user_class(def_cls_id);
            let cc = &def_entry.code.classes[def_entry.class_idx.0 as usize];
            (
                Rc::clone(&def_entry.code),
                cc.static_methods[method_idx as usize].1,
            )
        };
        self.invoke_func_code_with_built_ins(
            code,
            func_code_id,
            None,
            Some(ClassEnv::Static {
                definer_cls_id: def_cls_id,
                receiver_cls_id: uh.id,
                level_idx: lvl_idx,
            }),
            Some(method_name),
            guards.arg_guards,
            guards.result_guard,
            pos_args,
            keywords,
            Some(call_span.clone()),
            call_span,
            built_ins,
        )
    }

    fn dispatch_super_method(
        &mut self,
        recv: RuntimeValue,
        definer_cls: UserClassHandle,
        method_name: Wtf8String,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_span: Span,
    ) -> Result<VmAction, EvalError> {
        match &recv {
            RuntimeValue::UserObject(oh) => {
                let oh = oh.clone();
                let obj = self.heap.user_object(oh.id);
                if !obj.ready {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::ObjectNotReady {
                            class_name: oh.class.name.clone(),
                            is_static: None,
                        })
                        .ending_run()
                        .with_span(call_span),
                    ));
                }

                if let ClassObject::UserClass(ref super_uh) = *definer_cls.superclass
                    && let Some(&(method_def_cls_id, method_idx)) = self
                        .heap
                        .user_class(super_uh.id)
                        .method_table
                        .get(&method_name)
                {
                    self.resolve_class_guards(method_def_cls_id)?;
                    let lvl_idx = self
                        .heap
                        .user_object(oh.id)
                        .levels
                        .iter()
                        .position(|l| l.class_id == method_def_cls_id)
                        .expect("superclass definer level present on object")
                        as u16;
                    let (code, func_code_id, guards) = {
                        let def_entry = self.heap.user_class(method_def_cls_id);
                        let cc = &def_entry.code.classes[def_entry.class_idx.0 as usize];
                        (
                            Rc::clone(&def_entry.code),
                            cc.methods[method_idx as usize].1,
                            def_entry.guards.methods[method_idx as usize].clone(),
                        )
                    };
                    return self.invoke_func_code(
                        code,
                        func_code_id,
                        None,
                        Some(ClassEnv::Instance {
                            definer_cls_id: method_def_cls_id,
                            obj_id: oh.id,
                            level_idx: lvl_idx,
                        }),
                        Some(method_name),
                        guards.arg_guards,
                        guards.result_guard,
                        pos_args,
                        keywords,
                        Some(call_span.clone()),
                        call_span,
                    );
                }

                if matches!(
                    method_name.as_str(),
                    Some(
                        "get class"
                            | "class"
                            | "get iota"
                            | "iota"
                            | "hash"
                            | "op :==:"
                            | "op :<=>:"
                            | "op =="
                            | "op <=>"
                            | "op as"
                    )
                ) {
                    let recv = RuntimeValue::UserObject(oh);
                    let out = eval_method_call(
                        &recv,
                        &method_name,
                        &pos_args,
                        &keywords,
                        self.next_iota_id,
                        self.heap,
                        self.interrupt,
                    )
                    .map_err(|e| {
                        self.finish_builtin_call_err(
                            e,
                            &call_span,
                            &method_name,
                            "core:base",
                            false,
                            &CallBuiltIns::none(),
                        )
                    })?;
                    return Ok(VmAction::Value(out));
                }

                Err(EvalError::Runtime(
                    problem_err(Problem::SuperLacksMethod {
                        class_name: definer_cls.superclass.name_wtf8(),
                        name: method_name,
                    })
                    .with_span(call_span),
                ))
            }
            RuntimeValue::Class(ClassObject::UserClass(receiver_uh)) => {
                let receiver_uh = receiver_uh.clone();
                let recv_entry = self.heap.user_class(receiver_uh.id);
                if !recv_entry.ready {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::ObjectNotReady {
                            class_name: receiver_uh.name.clone(),
                            is_static: Some(true),
                        })
                        .ending_run()
                        .with_span(call_span),
                    ));
                }

                if let ClassObject::UserClass(ref super_uh) = *definer_cls.superclass
                    && let Some(&(method_def_cls_id, method_idx)) = self
                        .heap
                        .user_class(super_uh.id)
                        .static_method_table
                        .get(&method_name)
                {
                    let lvl_idx = recv_entry
                        .static_levels
                        .iter()
                        .position(|l| l.class_id == method_def_cls_id)
                        .expect("superclass definer static level present on class")
                        as u16;
                    let guards = recv_entry.static_levels[lvl_idx as usize].static_method_guards
                        [method_idx as usize]
                        .clone();
                    let (code, func_code_id) = {
                        let def_entry = self.heap.user_class(method_def_cls_id);
                        let cc = &def_entry.code.classes[def_entry.class_idx.0 as usize];
                        (
                            Rc::clone(&def_entry.code),
                            cc.static_methods[method_idx as usize].1,
                        )
                    };
                    return self.invoke_func_code(
                        code,
                        func_code_id,
                        None,
                        Some(ClassEnv::Static {
                            definer_cls_id: method_def_cls_id,
                            receiver_cls_id: receiver_uh.id,
                            level_idx: lvl_idx,
                        }),
                        Some(method_name),
                        guards.arg_guards,
                        guards.result_guard,
                        pos_args,
                        keywords,
                        Some(call_span.clone()),
                        call_span,
                    );
                }

                if method_name.as_str() == Some("op new") {
                    return self.construct_user_object(receiver_uh, pos_args, keywords, call_span);
                }
                if is_universal_class_method(&method_name)
                    || matches!(method_name.as_str(), Some("op as" | "op as from"))
                {
                    let recv = RuntimeValue::Class(ClassObject::UserClass(receiver_uh));
                    let out = eval_method_call(
                        &recv,
                        &method_name,
                        &pos_args,
                        &keywords,
                        self.next_iota_id,
                        self.heap,
                        self.interrupt,
                    )
                    .map_err(|e| {
                        self.finish_builtin_call_err(
                            e,
                            &call_span,
                            &method_name,
                            "core:base",
                            false,
                            &CallBuiltIns::none(),
                        )
                    })?;
                    return Ok(VmAction::Value(out));
                }

                Err(EvalError::Runtime(
                    problem_err(Problem::SuperLacksMethod {
                        class_name: definer_cls.superclass.name_wtf8(),
                        name: method_name,
                    })
                    .with_span(call_span),
                ))
            }
            _ => unreachable!("SuperMethod receiver is a UserObject or UserClass"),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn advance_array(
        &mut self,
        expr_id: ExprId,
        mut step_idx: usize,
        mut item_idx: usize,
        mut pending: Vec<ArrayPendingPart>,
        mut builder: RuntimeArrayBuilder,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let CompiledExpr::Array { items, steps, .. } = &code.exprs[expr_id.0 as usize] else {
            unreachable!();
        };

        while step_idx < steps.len() {
            let step = &steps[step_idx];
            while item_idx < step.end {
                let item = &items[item_idx];
                item_idx += 1;
                match item {
                    CompiledArrayItem::LitHoles(count) => {
                        pending.push(ArrayPendingPart::Holes(*count));
                    }
                    CompiledArrayItem::LitVal(v) => {
                        pending.push(ArrayPendingPart::Elem(v.clone()));
                    }
                    CompiledArrayItem::Expr {
                        expr: eid,
                        span: espan,
                    } => {
                        let stamped = self.stamp(espan);
                        self.cont_stack.push(Cont::Array {
                            expr_id,
                            step_idx,
                            item_idx,
                            cur_kind: ArrayCurKind::Element(stamped),
                            pending,
                            builder,
                            span,
                        });
                        return Ok(VmAction::Eval(*eid));
                    }
                    CompiledArrayItem::Optional { expr: eid } => {
                        self.cont_stack.push(Cont::Array {
                            expr_id,
                            step_idx,
                            item_idx,
                            cur_kind: ArrayCurKind::Optional,
                            pending,
                            builder,
                            span,
                        });
                        return Ok(VmAction::Eval(*eid));
                    }
                    CompiledArrayItem::HoleRun {
                        count: cid,
                        count_span,
                        span: hspan,
                    } => {
                        let hole_span = self.stamp(hspan);
                        let cspan = self.stamp(count_span);
                        self.cont_stack.push(Cont::Array {
                            expr_id,
                            step_idx,
                            item_idx,
                            cur_kind: ArrayCurKind::HoleCount {
                                count_span: cspan,
                                hole_span,
                            },
                            pending,
                            builder,
                            span,
                        });
                        return Ok(VmAction::Eval(*cid));
                    }
                    CompiledArrayItem::Spread {
                        expr: eid,
                        expr_span,
                    } => {
                        let esp = self.stamp(expr_span);
                        self.cont_stack.push(Cont::Array {
                            expr_id,
                            step_idx,
                            item_idx,
                            cur_kind: ArrayCurKind::Spread { expr_span: esp },
                            pending,
                            builder,
                            span,
                        });
                        return Ok(VmAction::Eval(*eid));
                    }
                    CompiledArrayItem::IndexedPair {
                        index: iid,
                        index_span,
                        value: vid,
                        value_span,
                        ..
                    } => {
                        let isp = self.stamp(index_span);
                        let vsp = self.stamp(value_span);
                        self.cont_stack.push(Cont::Array {
                            expr_id,
                            step_idx,
                            item_idx,
                            cur_kind: ArrayCurKind::IndexedPairIdx {
                                index_span: isp,
                                val_expr: *vid,
                                val_span: vsp,
                            },
                            pending,
                            builder,
                            span,
                        });
                        return Ok(VmAction::Eval(*iid));
                    }
                    CompiledArrayItem::IndexedOpt {
                        index: iid,
                        index_span,
                        value: vid,
                        ..
                    } => {
                        let isp = self.stamp(index_span);
                        self.cont_stack.push(Cont::Array {
                            expr_id,
                            step_idx,
                            item_idx,
                            cur_kind: ArrayCurKind::IndexedOptIdx {
                                index_span: isp,
                                val_expr: *vid,
                            },
                            pending,
                            builder,
                            span,
                        });
                        return Ok(VmAction::Eval(*iid));
                    }
                    CompiledArrayItem::IndexedHole {
                        index: iid,
                        index_span,
                        ..
                    } => {
                        let isp = self.stamp(index_span);
                        self.cont_stack.push(Cont::Array {
                            expr_id,
                            step_idx,
                            item_idx,
                            cur_kind: ArrayCurKind::IndexedHoleIdx { index_span: isp },
                            pending,
                            builder,
                            span,
                        });
                        return Ok(VmAction::Eval(*iid));
                    }
                }
            }

            let call_span = self.stamp(&step.call_span);
            let mut pair_idx = 0usize;
            let mut hole_idx = 0usize;
            for part in pending.drain(..) {
                match part {
                    ArrayPendingPart::Elem(v) => {
                        builder.push(v).map_err(|e| {
                            self.with_builtin_frame(
                                EvalError::Runtime(e.with_span(call_span.clone())),
                                "concat",
                                "core:base",
                            )
                        })?;
                    }
                    ArrayPendingPart::Holes(n) => {
                        builder.push_holes(n).map_err(|e| {
                            self.with_builtin_frame(
                                EvalError::Runtime(e.with_span(call_span.clone())),
                                "concat",
                                "core:base",
                            )
                        })?;
                    }
                    ArrayPendingPart::Spread(arr) => {
                        builder.extend_from_runtime(&arr).map_err(|e| {
                            self.with_builtin_frame(
                                EvalError::Runtime(e.with_span(call_span.clone())),
                                "concat",
                                "core:base",
                            )
                        })?;
                    }
                    ArrayPendingPart::IndexedPair { index, val } => {
                        let pos = pair_idx * 2 + 1;
                        pair_idx += 1;
                        let i = expect_array_index_val("with", pos, &index, &call_span)
                            .map_err(|e| self.with_builtin_frame(e, "with", "core:base"))?;
                        builder.set_at(i, Some(val)).map_err(|e| {
                            self.with_builtin_frame(
                                EvalError::Runtime(e.with_span(call_span.clone())),
                                "with",
                                "core:base",
                            )
                        })?;
                    }
                    ArrayPendingPart::IndexedHole { index } => {
                        let pos = hole_idx + 1;
                        hole_idx += 1;
                        let i = expect_array_index_val("without", pos, &index, &call_span)
                            .map_err(|e| self.with_builtin_frame(e, "without", "core:base"))?;
                        builder.set_at(i, None).map_err(|e| {
                            self.with_builtin_frame(
                                EvalError::Runtime(e.with_span(call_span.clone())),
                                "without",
                                "core:base",
                            )
                        })?;
                    }
                    ArrayPendingPart::IndexedOpt { index, val } => {
                        let i = expect_array_index_val("with", 1, &index, &call_span)
                            .map_err(|e| self.with_builtin_frame(e, "with", "core:base"))?;
                        if let Some(v) = val {
                            builder.set_at(i, Some(v)).map_err(|e| {
                                self.with_builtin_frame(
                                    EvalError::Runtime(e.with_span(call_span.clone())),
                                    "with",
                                    "core:base",
                                )
                            })?;
                        }
                    }
                }
            }

            step_idx += 1;
        }

        let arr = builder.finish().map_err(|e| {
            self.with_builtin_frame(EvalError::Runtime(e.with_span(span)), "concat", "core:base")
        })?;
        Ok(VmAction::Value(Some(arr)))
    }

    fn advance_record(
        &mut self,
        expr_id: ExprId,
        mut acc: Box<RecordAcc>,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let CompiledExpr::Record { entries, steps, .. } = &code.exprs[expr_id.0 as usize] else {
            unreachable!();
        };

        while let Some(step) = steps.get(acc.step_idx) {
            while acc.entry_idx < step.end {
                let entry = &entries[acc.entry_idx];
                acc.entry_idx += 1;
                let (state, expr) = match entry {
                    CompiledRecordEntry::Pair { key, value } => match (key, value) {
                        (CompiledRecordKey::Static(k), CompiledRecordValue::Lit(v)) => {
                            acc.pending_pairs
                                .push((PendingRecordKey::Static(k.clone()), v.clone()));
                            continue;
                        }
                        (CompiledRecordKey::Computed { .. }, CompiledRecordValue::Lit(_)) => {
                            unreachable!("only an entry of a static key has its literal value");
                        }
                        (
                            CompiledRecordKey::Static(k),
                            CompiledRecordValue::Expr { expr, span: vspan },
                        ) => (
                            RecordCurState::PairVal {
                                key: PendingRecordKey::Static(k.clone()),
                                val_span: self.stamp(vspan),
                            },
                            *expr,
                        ),
                        (
                            CompiledRecordKey::Computed {
                                expr: ke,
                                span: kspan,
                            },
                            CompiledRecordValue::Expr { expr, span: vspan },
                        ) => (
                            RecordCurState::PairKey {
                                key_span: self.stamp(kspan),
                                val_expr: *expr,
                                val_span: self.stamp(vspan),
                            },
                            *ke,
                        ),
                        (CompiledRecordKey::Static(k), CompiledRecordValue::Optional { expr }) => (
                            RecordCurState::OptVal {
                                key: PendingRecordKey::Static(k.clone()),
                            },
                            *expr,
                        ),
                        (
                            CompiledRecordKey::Computed {
                                expr: ke,
                                span: kspan,
                            },
                            CompiledRecordValue::Optional { expr },
                        ) => (
                            RecordCurState::OptKey {
                                key_span: self.stamp(kspan),
                                val_expr: *expr,
                            },
                            *ke,
                        ),
                        (CompiledRecordKey::Static(k), CompiledRecordValue::Delete) => {
                            acc.pending_keys.push(PendingRecordKey::Static(k.clone()));
                            continue;
                        }
                        (
                            CompiledRecordKey::Computed {
                                expr: ke,
                                span: kspan,
                            },
                            CompiledRecordValue::Delete,
                        ) => (
                            RecordCurState::RemovalKey {
                                key_span: self.stamp(kspan),
                            },
                            *ke,
                        ),
                    },
                    CompiledRecordEntry::Spread { expr, expr_span } => (
                        RecordCurState::Spread {
                            expr_span: self.stamp(expr_span),
                        },
                        *expr,
                    ),
                };
                self.cont_stack.push(Cont::Record {
                    expr_id,
                    state,
                    acc,
                    span,
                });
                return Ok(VmAction::Eval(expr));
            }

            let RecordAcc {
                pending_pairs,
                pending_keys,
                builder,
                ..
            } = acc.as_mut();
            match step.kind {
                RecordStepKind::Pairs => {
                    builder
                        .add_pairs(pending_pairs, &self.stamp(&step.call_span))
                        .map_err(|e| self.with_builtin_frame(e, "record", "core:base"))?;
                }
                RecordStepKind::Removals => {
                    builder
                        .remove_keys(pending_keys, &self.stamp(&step.call_span))
                        .map_err(|e| self.with_builtin_frame(e, "without", "core:base"))?;
                }
                RecordStepKind::Opt | RecordStepKind::Spread => {
                    unreachable!("an entry of its own ends its step as its value is added");
                }
            }
            acc.step_idx += 1;
        }

        let record = acc
            .builder
            .finish_record()
            .map_err(|e| EvalError::Runtime(e.with_span(span)))?;
        Ok(VmAction::Value(Some(record)))
    }
}

fn binary_op_infix_name(op: BinaryOp) -> &'static str {
    match op {
        BinaryOp::Add => "infix +",
        BinaryOp::Sub => "infix -",
        BinaryOp::Mul => "infix *",
        BinaryOp::Div => "infix /",
        BinaryOp::Rem => "infix %",
        BinaryOp::Pow => "infix **",
        BinaryOp::Shl => "infix <<",
        BinaryOp::Shr => "infix >>",
        BinaryOp::BitAnd => "infix &",
        BinaryOp::BitXor => "infix ^",
        BinaryOp::BitOr => "infix |",
        BinaryOp::As => "infix as",
        BinaryOp::InstanceOf => "infix instanceof",
        BinaryOp::DataEq => "infix :==:",
        BinaryOp::DataNe => "infix :!=:",
        BinaryOp::DataLt => "infix :<:",
        BinaryOp::DataLe => "infix :<=:",
        BinaryOp::DataGt => "infix :>:",
        BinaryOp::DataGe => "infix :>=:",
        BinaryOp::DataCmp => "infix :<=>:",
        BinaryOp::Eq => "infix ==",
        BinaryOp::Ne => "infix !=",
        BinaryOp::Lt => "infix <",
        BinaryOp::Le => "infix <=",
        BinaryOp::Gt => "infix >",
        BinaryOp::Ge => "infix >=",
        BinaryOp::Cmp => "infix <=>",
        BinaryOp::And => "infix &&",
        BinaryOp::Or => "infix ||",
    }
}

/// Returns whether `re` is a missing-method / non-class-`new` lookup failure
/// raised before entering a method (Rule 2: belongs to the caller, not to the
/// missing method). On `intrinsics`, `ClassLacksMethod` and
/// `NotAClass(instanceof)` arise *inside* an `infix ...` method rather than
/// before it.
fn is_missing_method_problem(re: &RuntimeError, is_intrinsics: bool) -> bool {
    let tag = re.problem().tag().as_str();
    match tag {
        Some(
            "core.problem.ObjectLacksMethod@1"
            | "core.problem.ClassLacksGetter@1"
            | "core.problem.NotIndexable@1"
            | "core.problem.NotCallable@1"
            | "core.problem.NotSliceable@1",
        ) => true,
        Some("core.problem.ClassLacksMethod@1") => !is_intrinsics,
        Some("core.problem.NotAClass@1") => {
            if let Value::Record(rec) = re.problem().payload()
                && let Some(Value::Symbol(op)) = rec.get(&Wtf8String::from("operator"))
            {
                op.as_str() == Some("new")
            } else {
                false
            }
        }
        _ => false,
    }
}

fn binary_op_method_name(op: BinaryOp) -> Option<&'static str> {
    match op {
        BinaryOp::Add => Some("op +"),
        BinaryOp::Sub => Some("op -"),
        BinaryOp::Mul => Some("op *"),
        BinaryOp::Div => Some("op /"),
        BinaryOp::Rem => Some("op %"),
        BinaryOp::Pow => Some("op **"),
        BinaryOp::Shl => Some("op <<"),
        BinaryOp::Shr => Some("op >>"),
        BinaryOp::BitAnd => Some("op &"),
        BinaryOp::BitXor => Some("op ^"),
        BinaryOp::BitOr => Some("op |"),
        _ => None,
    }
}

fn call_args_of(code: &CodeUnit, expr_id: ExprId) -> &[CompiledCallArg] {
    match &code.exprs[expr_id.0 as usize] {
        CompiledExpr::Call { args, .. }
        | CompiledExpr::MethodCall { args, .. }
        | CompiledExpr::MessageLiteral { args, .. }
        | CompiledExpr::SuperConstruct { args, .. }
        | CompiledExpr::SuperMethodCall { args, .. } => args,
        _ => unreachable!("expected call/message expr"),
    }
}

fn call_kw_steps_of(code: &CodeUnit, expr_id: ExprId) -> &[RecordStep] {
    match &code.exprs[expr_id.0 as usize] {
        CompiledExpr::Call { kw_steps, .. }
        | CompiledExpr::MethodCall { kw_steps, .. }
        | CompiledExpr::MessageLiteral { kw_steps, .. }
        | CompiledExpr::SuperConstruct { kw_steps, .. }
        | CompiledExpr::SuperMethodCall { kw_steps, .. } => kw_steps,
        _ => unreachable!("expected call/message expr"),
    }
}

fn call_args_span_of(code: &CodeUnit, expr_id: ExprId) -> &Span {
    match &code.exprs[expr_id.0 as usize] {
        CompiledExpr::Call { args_span, .. }
        | CompiledExpr::MethodCall { args_span, .. }
        | CompiledExpr::MessageLiteral { args_span, .. }
        | CompiledExpr::SuperConstruct { args_span, .. }
        | CompiledExpr::SuperMethodCall { args_span, .. } => args_span,
        _ => unreachable!("expected call/message expr"),
    }
}

fn receiver_use_desc(method_name: Option<&Wtf8String>) -> &'static str {
    match method_name.and_then(|n| n.as_str()) {
        None | Some("op ()") => "the receiver of a call",
        Some("op []") => "the receiver of a bracket form",
        Some("op [..]" | "op [..!]") => "the receiver of a slice form",
        Some(name) if name.starts_with("get ") => "the receiver of a getter call",
        _ => "the receiver of a method call",
    }
}

fn arg_use_desc(method_name: Option<&Wtf8String>) -> &'static str {
    match method_name.and_then(|n| n.as_str()) {
        None | Some("op ()") => "a call argument",
        Some("op []") => "a bracket key",
        Some("op [..]" | "op [..!]") => "a slice bound",
        _ => "a method argument",
    }
}

fn attach_span_stamped(err: EvalError, fallback: &Span) -> EvalError {
    match err {
        EvalError::Runtime(e)
            if e.span().is_none()
                && !(e.ends_run()
                    && e.problem().tag().as_str() == Some("core.problem.EngineFailure@1")) =>
        {
            EvalError::Runtime(e.with_span(fallback.clone()))
        }
        other => other,
    }
}

fn require_val(
    val: Option<RuntimeValue>,
    use_desc: &str,
    span: &Span,
) -> Result<RuntimeValue, EvalError> {
    val.ok_or_else(|| {
        EvalError::Runtime(
            problem_err(Problem::VoidUsed {
                use_desc: Wtf8String::from(use_desc),
            })
            .with_span(span.clone()),
        )
    })
}

fn require_bool(
    val: Option<RuntimeValue>,
    part: &'static str,
    use_desc: &'static str,
    span: &Span,
) -> Result<bool, EvalError> {
    let v = require_val(val, use_desc, span)?;
    match v {
        RuntimeValue::Data(Value::Boolean(b)) => Ok(b),
        other => Err(EvalError::Runtime(
            problem_err(Problem::PartWrongClass {
                part: Wtf8String::from(part),
                expected: vec![Wtf8String::from("Boolean")],
                class_name: Wtf8String::from(other.class_name().as_ref()),
            })
            .with_span(span.clone()),
        )),
    }
}

fn expect_array_index_val(
    method_name: &str,
    pos: usize,
    iv: &RuntimeValue,
    call_span: &Span,
) -> Result<usize, EvalError> {
    match iv {
        RuntimeValue::Data(Value::Int(n)) => {
            if n.sign() == Sign::Minus {
                return Err(EvalError::Runtime(
                    problem_err(Problem::ArgNegative {
                        callee: Wtf8String::from("method"),
                        name: Wtf8String::from(method_name),
                        index: BigInt::from(pos),
                        value: n.as_bigint().clone(),
                    })
                    .with_span(call_span.clone()),
                ));
            }
            let max_len = BigInt::from(flan_data_model::MAX_ARRAY_LENGTH);
            if n.as_bigint() >= &max_len {
                return Err(EvalError::Runtime(
                    RuntimeError::array_too_long().with_span(call_span.clone()),
                ));
            }
            Ok(usize::try_from(n.as_bigint()).expect("fits in MAX_ARRAY_LENGTH"))
        }
        other => Err(EvalError::Runtime(
            problem_err(Problem::ArgWrongClass {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from(method_name),
                index: BigInt::from(pos),
                expected: vec![Wtf8String::from("Int")],
                class_name: Wtf8String::from(other.class_name().as_ref()),
            })
            .with_span(call_span.clone()),
        )),
    }
}

fn expect_record_key_val(
    kv: &RuntimeValue,
    method_name: &str,
    index: usize,
    call_span: &Span,
) -> Result<Wtf8String, EvalError> {
    match kv {
        RuntimeValue::Data(Value::Symbol(s)) => Ok(s.as_wtf8().clone()),
        RuntimeValue::Data(Value::String(s)) => Ok(s.clone()),
        other => Err(EvalError::Runtime(
            problem_err(Problem::ArgWrongClass {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from(method_name),
                index: BigInt::from(index),
                expected: vec![Wtf8String::from("Symbol"), Wtf8String::from("String")],
                class_name: Wtf8String::from(other.class_name().as_ref()),
            })
            .with_span(call_span.clone()),
        )),
    }
}

fn is_universal_class_method(name: &Wtf8String) -> bool {
    matches!(
        name.as_str(),
        Some(
            "get class"
                | "class"
                | "get iota"
                | "iota"
                | "get name"
                | "name"
                | "get superclass"
                | "superclass"
                | "hash"
                | "op :==:"
                | "op :<=>:"
                | "op =="
                | "op <=>"
                | "accepts"
                | "assertAccepts"
                | "op instanceof from"
                | "op new"
        )
    )
}

fn trace_coercion_after(after: &CoercionAfter, marker: &mut GcMarker<'_>) {
    match after {
        CoercionAfter::Return => {}
        CoercionAfter::CallPosSpread {
            receiver,
            kind,
            acc,
            ..
        }
        | CoercionAfter::CallKwSpread {
            receiver,
            kind,
            acc,
            ..
        } => {
            marker.mark_opt_value(receiver);
            match kind {
                CallKind::MessageLiteralComputed { name_val } => {
                    marker.mark_value(name_val);
                }
                CallKind::SuperMethod { class_handle, .. } => {
                    marker.mark_user_class(class_handle.id);
                }
                _ => {}
            }
            acc.trace_gc(marker);
        }
        CoercionAfter::ArraySpread {
            pending, builder, ..
        } => {
            for p in pending {
                match p {
                    ArrayPendingPart::Elem(v) | ArrayPendingPart::Spread(v) => {
                        marker.mark_value(v);
                    }
                    ArrayPendingPart::IndexedPair { index, val, .. } => {
                        marker.mark_value(index);
                        marker.mark_value(val);
                    }
                    ArrayPendingPart::IndexedHole { index, .. } => {
                        marker.mark_value(index);
                    }
                    ArrayPendingPart::IndexedOpt { index, val, .. } => {
                        marker.mark_value(index);
                        marker.mark_opt_value(val);
                    }
                    ArrayPendingPart::Holes(_) => {}
                }
            }
            for v in builder.values_iter() {
                marker.mark_value(v);
            }
        }
        CoercionAfter::RecordSpread { acc, .. } => acc.trace_gc(marker),
        CoercionAfter::TemplateKwSpread { state } => {
            marker.mark_opt_value(&state.cur_value);
            for (k, v) in &state.kw_pending_pairs {
                k.trace_gc(marker);
                marker.mark_value(v);
            }
            state.kw_builder.trace_gc(marker);
            for hole in &state.evaluated {
                marker.mark_opt_value(&hole.value);
                for v in hole.keywords.values() {
                    marker.mark_value(v);
                }
            }
        }
    }
}
