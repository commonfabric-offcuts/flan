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

use flan_ast::{BinaryOp, UnaryOp};
use flan_data_model::{Problem, RuntimeError, Value};
use flan_util::{Span, Wtf8Buf, Wtf8String};
use num_bigint::{BigInt, Sign};

use crate::compile::{
    AssignGuardMode, AssignTarget, CallTargetSpec, CaptureSpec, ClassCodeId, CodeUnit,
    CompiledBlockResult, CompiledDef, CompiledExpr, CompiledGuardRef, CompiledStmt, ExprId,
    FuncCodeId, KwArg, MemberGuardMode, MemberVarKind, PosArg, RecordChainStep, StaticRefContext,
    StmtId, TopLevelEntry, TopLevelSlot, VarLoc,
};
use crate::formats::forwarder_stream::{
    ForwarderHost, MAX_FORWARDER_READ_DEPTH, PendingFailure, SubcallOutcome,
    is_lack_of_location_problem, read_format_reader, read_to_end,
};
use crate::formats::reader::FormatReaderHandle;
use crate::heap::{
    BreakerId, CaptureSlot, CellId, CheckpointLog, ClassResolvedGuards, DeferredFnGuards,
    FuncEntry, FuncId, GcMarker, GuardHandle, GuardKind, ObjectLevel, ResolvedFnGuards,
    SessionHeap, StaticLevel, UserClassEntry, UserClassHandle, UserClassHandleInfo, UserClassId,
    UserObjectHandle, UserObjectId,
};
use crate::higher_order::{CollectionIterState, IterStep};
use crate::methods::{
    arg_wrong_class, array_get, array_len, array_size, check_allowed_keywords, check_no_keywords,
    check_positional_count, eval_as, eval_binary, eval_getter, eval_index, eval_method_call,
    eval_unary, expect_key_class, extract_dense_array_args, is_record, missing_method_error,
    record_contains_key, record_extend_into, record_len, record_map,
};
use crate::problem_err;
use crate::runtime_value::{
    BuiltinClass, BuiltinFn, ClassObject, DataFormatKind, ErrorObject, ErrorStack, RawStackFrame,
    RuntimeArrayBuilder, RuntimeValue, validate_stack_array,
};
use crate::session::{EvalError, InterruptSource};
use crate::source::{SourceEntry, stamp_span};
use crate::system_iotas;
use crate::system_modules::{
    PendingModuleEval, finish_system_module_eval, format_module_eval_error,
};
use crate::templates::{
    MAX_STRING_UTF16_LEN, ParsedHole, apply_widths, cook_pieces, extract_template_array_elements,
    parse_hole, push_checked_utf16, render_value_by_directive, sep_before, utf16_len,
};
use crate::vat_crossing::{
    InternalCrossing, PendingVatMake, VatMakeStep, abort_vat_make, advance_vat_make,
    begin_vat_make, cross_args, cross_value, end_all_children_of, end_vat_tree,
    finish_vat_make_init, make_vat_ended_error,
};
use crate::vats::{
    ForwarderHandle, IdentityKey, VatEnding, VatId, VatInitState, VatObjHandle, VatTable,
    VatsHandle,
};

/// Maximum nested function call depth within a single vat
/// (`Problem::EngineFailure { kind: "stackOverflow" }`).
pub(crate) const MAX_CALL_DEPTH: usize = 512;

/// Maximum total nested call frames across all vats on the shared VM stack
/// (`Problem::EngineFailure { kind: "stackOverflow" }`).
pub(crate) const MAX_TOTAL_CALL_DEPTH: usize = 4096;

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

    fn trace_gc(self, marker: &mut GcMarker<'_, '_>) {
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
    fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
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
    /// Whether this call is the program's outermost call made by a vat
    /// desugaring (`CallSite.isOutermost` in JS): what makes it is none of the
    /// program's text and ends stack traces.
    is_outermost: bool,
    /// Whether this call is an implicit guard check on a `Forwarder` (`const`,
    /// `let`, assignment, member, function result, or argument): errors raised
    /// by the guard itself (such as `NotAccepted` from a forwarded built-in
    /// `Guard`) carry no `*assertAccepts` frame, while a dead forwarder still
    /// gets `*assertAccepts` unless `is_checking_arg` is also set.
    is_implicit_guard: bool,
    /// Whether this call is an implicit argument-guard check on a `Forwarder`
    /// (`(fn (x :: g) => x)(1)`): errors raised by the guard itself or a dead
    /// forwarder carry no guard/method built-in frame.
    is_checking_arg: bool,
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

    fn outermost() -> Self {
        Self {
            is_outermost: true,
            ..Self::default()
        }
    }

    fn same(frames: Vec<RawStackFrame>) -> Self {
        Self {
            is_callback: true,
            is_outermost: false,
            is_implicit_guard: false,
            is_checking_arg: false,
            for_call: frames.clone(),
            for_callee: frames,
        }
    }

    fn single(name: impl Into<Wtf8String>, source: &str) -> Self {
        Self::same(vec![RawStackFrame::built_in(name, source)])
    }

    fn implicit_guard(outer: &[RawStackFrame], is_outermost: bool) -> Self {
        let mut for_callee = Vec::with_capacity(outer.len() + 1);
        for_callee.push(RawStackFrame::built_in("assertAccepts", "core:base"));
        for_callee.extend_from_slice(outer);
        Self {
            is_callback: true,
            is_outermost,
            is_implicit_guard: false,
            is_checking_arg: false,
            for_call: outer.to_vec(),
            for_callee,
        }
    }
}

/// Active activation frame on the VM call stack.
pub(crate) struct CallFrame {
    pub(crate) vat_id: VatId,
    pub(crate) code: Rc<CodeUnit>,
    pub(crate) func_id: Option<FuncId>,
    pub(crate) class_env: Option<ClassEnv>,
    pub(crate) method_name: Option<Wtf8String>,
    pub(crate) call_site: Option<Span>,
    pub(crate) is_outermost: bool,
    pub(crate) built_ins: Vec<RawStackFrame>,
    pub(crate) ctor_call_span: Option<Span>,
    pub(crate) locals: Vec<LocalSlot>,
}

/// Target of a coercion (`x as T`): either a local `Class` or a `Forwarder`
/// standing for a remote class.
#[derive(Clone)]
enum CoercionTarget {
    Class(ClassObject),
    Forwarder(ForwarderHandle),
}

impl CoercionTarget {
    fn to_value(&self) -> RuntimeValue {
        match self {
            Self::Class(c) => RuntimeValue::Class(c.clone()),
            Self::Forwarder(f) => RuntimeValue::Forwarder(f.clone()),
        }
    }

    fn target_name(&self) -> Wtf8String {
        match self {
            Self::Class(c) => c.name_wtf8(),
            Self::Forwarder(f) => f
                .iota_name()
                .cloned()
                .unwrap_or_else(|| Wtf8String::from("Forwarder")),
        }
    }

    fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
        match self {
            Self::Class(ClassObject::UserClass(uh) | ClassObject::UserMetaclass(uh)) => {
                marker.mark_user_class(uh.id);
            }
            Self::Class(_) => {}
            Self::Forwarder(f) => {
                marker.mark_value(&RuntimeValue::Forwarder(f.clone()));
            }
        }
    }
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
    /// Catchable `Error` (`try`/`catch` intercepts; `finally` runs on the way out).
    Error(Arc<ErrorObject>),
    /// Unwinding out of an ended vat without running any `catch`/`finally`
    /// inside ended vats until reaching a live caller vat (or returning
    /// `host_err` to the host).
    EndedVat(Option<EvalError>),
}

impl UnwindReason {
    fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
        match self {
            Self::Return(v) | Self::LocalBreak { val: v, .. } => marker.mark_opt_value(v),
            Self::Breaker { id, val } => {
                marker.mark_breaker(*id);
                marker.mark_opt_value(val);
            }
            Self::Error(err) => {
                marker.mark_value(&RuntimeValue::Error(Arc::clone(err)));
            }
            Self::EndedVat(_) => {}
        }
    }
}

/// Outcome saved while a `finally` block executes.
enum FinallyPending {
    Normal(Option<RuntimeValue>),
    Unwind(UnwindReason),
}

impl FinallyPending {
    fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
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

/// Deferred `Forwarder` stream read bounced back to `Vm::drive_result` so
/// `step_cont` and `dispatch_call_with_built_ins` pop their stack frames before
/// entering the parser.
enum ForwarderReadReq {
    ReadToEnd {
        df: DataFormatKind,
        fwd: ForwarderHandle,
        method_name: Wtf8String,
        span: Span,
        built_ins: CallBuiltIns,
    },
    FormatReaderRead {
        reader: FormatReaderHandle,
        method_name: Wtf8String,
        span: Span,
        built_ins: CallBuiltIns,
    },
}

enum VmAction {
    Eval(ExprId),
    Value(Option<RuntimeValue>),
    /// Execute a `Forwarder` stream read from `drive_result` with a shallow stack.
    ForwarderRead(Box<ForwarderReadReq>),
    /// An already-constructed `Error` that unwound past every `try` handler
    /// with its stack and location already settled.
    Uncaught(EvalError),
    /// Normal completion of a re-entrant forwarder subcall.
    SubcallReturn(Option<RuntimeValue>),
    /// Unwind stopping at a re-entrant forwarder subcall sentinel.
    SubcallUnwind(UnwindReason),
}

enum DriveStop {
    Done(Option<RuntimeValue>),
    SubcallReturn(Option<RuntimeValue>),
    SubcallUnwind(UnwindReason),
    SubcallBoundaryErr(RuntimeError, Vec<RawStackFrame>),
    RootFatal(EvalError),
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
}

enum ApplyReceiver {
    Value(RuntimeValue),
    Super {
        this_val: RuntimeValue,
        class_handle: UserClassHandle,
    },
    SuperConstruct,
}

impl ApplyReceiver {
    fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
        match self {
            Self::Value(v) => marker.mark_value(v),
            Self::Super {
                this_val,
                class_handle,
            } => {
                marker.mark_value(this_val);
                marker.mark_user_class(class_handle.id);
            }
            Self::SuperConstruct => {}
        }
    }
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
    fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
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
    is_outermost: bool,
    built_ins: Vec<RawStackFrame>,
    check_span: Span,
    locals: Vec<LocalSlot>,
    arg_guards: Vec<Option<(RuntimeValue, Span)>>,
    result_guard: Option<(RuntimeValue, Span, bool)>,
    next_check: usize,
}

impl ArgGuardState {
    fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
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
        func_code_id: FuncCodeId,
        val: Option<RuntimeValue>,
    },
    ArgGuardContinue(Box<ArgGuardState>),
}

impl GuardAfter {
    fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
        match self {
            Self::ConstStore { val, .. } | Self::FnReturnDone { val, .. } => {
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
    fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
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
    Pos(Span),
    Kw { key: Wtf8String, val_span: Span },
}

struct CallArgsAcc {
    pos_vals: Vec<RuntimeValue>,
    kw_vals: BTreeMap<Wtf8String, RuntimeValue>,
}

impl CallArgsAcc {
    fn new(pos_cap: usize) -> Self {
        Self {
            pos_vals: Vec::with_capacity(pos_cap),
            kw_vals: BTreeMap::new(),
        }
    }

    fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
        for v in &self.pos_vals {
            marker.mark_value(v);
        }
        for v in self.kw_vals.values() {
            marker.mark_value(v);
        }
    }
}

/// How a built-in `Guard` check was entered: either directly via
/// `guard.accepts(...)` / `guard.assertAccepts(...)`, or implicitly by the
/// runtime (`const`/`let`/assignment/parameter/result guard).
#[derive(Clone)]
enum GuardCallMode {
    /// Explicit call `guard.accepts(v)` or `guard.assertAccepts(v)`.
    Direct {
        method_name: Wtf8String,
        at_vat_boundary: bool,
    },
    /// Implicit runtime check carrying any enclosing callback built-ins (empty
    /// except for parameter guards of a function called by a built-in).
    Implicit {
        outer_built_ins: Vec<RawStackFrame>,
        is_outermost: bool,
    },
}

impl GuardCallMode {
    /// Built-in frames for an error raised directly by the guard check itself
    /// (`NotAccepted`, `GivenFunctionResult`, `MethodResult`, `ComparedTooDeep`).
    fn own_error_frames(&self) -> Vec<RawStackFrame> {
        match self {
            Self::Direct { method_name, .. } => {
                vec![RawStackFrame::built_in(method_name.clone(), "core:base")]
            }
            Self::Implicit {
                outer_built_ins, ..
            } => outer_built_ins.clone(),
        }
    }

    /// Built-in frames to pass when the built-in `Guard` invokes a program
    /// predicate (`from`) or user guard's `.accepts()` on `target`.
    ///
    /// A `Forwarder` target crosses a vat boundary after `noteCallback()` in JS
    /// has already pushed `*assertAccepts` onto the active call site, so call
    /// errors on the forwarder (dead vat, missing method, arity) carry the
    /// callback's `for_callee` frames (`*assertAccepts`, then any outer
    /// built-ins). Same-vat targets leave `for_call` at the outer built-ins.
    fn callback_built_ins_for(&self, target: &RuntimeValue) -> CallBuiltIns {
        let mut cb = match self {
            Self::Direct {
                at_vat_boundary: true,
                ..
            } => CallBuiltIns::same(Vec::new()),
            Self::Direct { method_name, .. } => {
                CallBuiltIns::single(method_name.clone(), "core:base")
            }
            Self::Implicit {
                outer_built_ins,
                is_outermost,
            } => CallBuiltIns::implicit_guard(outer_built_ins, *is_outermost),
        };
        if matches!(target, RuntimeValue::Forwarder(_)) {
            cb.for_call = cb.for_callee.clone();
        }
        cb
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
    fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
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
struct VatMakeModuleCont {
    state: PendingVatMake,
    pending: PendingModuleEval,
    saved_call_base: usize,
    call_span: Span,
    call_built_ins: CallBuiltIns,
}

struct VatMakeInitCont {
    state: PendingVatMake,
    extra_roots: Vec<RuntimeValue>,
    saved_call_base: usize,
}

enum Cont {
    /// Executing a statement slice inside a block.
    Block {
        stmts_expr: ExprId,
        next_stmt: usize,
    },
    /// Block exit boundary: finishes the block's heap breaker (if any) and
    /// catches breaks targeting this block.
    BlockExit {
        block_expr_id: ExprId,
        breaker_id: Option<BreakerId>,
    },
    /// Infinite loop driver (`while` desugars to a named block wrapping `Loop`).
    Loop { expr_id: ExprId, body: ExprId },
    /// `try` catch handler boundary.
    TryCatch {
        try_expr_id: ExprId,
        catch_slot: Option<u32>,
        handler: ExprId,
    },
    /// `try` finally handler boundary.
    TryFinally {
        try_expr_id: ExprId,
        finally_block: ExprId,
    },
    /// Preserves a `try`'s enclosing span while its catch handler evaluates.
    TrySpan { try_expr_id: ExprId },
    /// Preserves a fused AST wrapper's span while its inner expression evaluates.
    SpanWrap(Span),
    /// Resumes a `try`'s pending normal value or unwind after `finally` ends.
    FinallyResume {
        try_expr_id: ExprId,
        pending: FinallyPending,
    },
    /// Problem expression of `throw` evaluated.
    ThrowProblem {
        keywords: Option<(ExprId, Span)>,
        problem_span: Span,
        span: Span,
    },
    /// Keywords record expression of a braced `throw { problem, ... }` evaluated.
    ThrowKeywords {
        problem: RuntimeValue,
        kw_span: Span,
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
    BlockResult {
        block_expr_id: ExprId,
        optional: bool,
        expr_span: Span,
    },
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
    /// Finishing `name = expr`.
    Assign {
        target: AssignTarget,
        name: Wtf8String,
        optional: bool,
        target_opt: bool,
        value_span: Span,
        stmt_span: Span,
        member_kind: MemberVarKind,
        guard_mode: PendingAssignGuard,
    },
    /// Continuation after an iterative custom-guard `.assertAccepts(val)` call.
    GuardCheckAfter { after: GuardAfter },
    /// Continuation driving iterative built-in `Guard` checking (`.accepts`,
    /// `.assertAccepts`, `union`, `arrayOf`, `from`, user-object members).
    GuardEval(Box<GuardEvalCont>),
    /// Continuation after checking `target_fwd."op instanceof from"(val)` at
    /// step 1 of `val as target_fwd`.
    CoercionAfterTargetInstanceOf {
        val: RuntimeValue,
        target_fwd: ForwarderHandle,
        err_span: Span,
    },
    /// Continuation after a user-defined or forwarded `val."op as"(target)`
    /// coercion call.
    CoercionAfterOpAs {
        val: RuntimeValue,
        target: CoercionTarget,
        err_span: Span,
    },
    /// Continuation after a user-defined or forwarded `target."op as from"(val)`
    /// coercion call.
    CoercionAfterOpAsFrom {
        from_class_name: Wtf8String,
        target: CoercionTarget,
        err_span: Span,
    },
    /// Continuation verifying `target_fwd."op instanceof from"(ans)` after a
    /// coercion side returned `ans`.
    CoercionVerifyInstanceOf {
        ans: RuntimeValue,
        method_name: &'static str,
        target_name: Wtf8String,
        err_span: Span,
    },
    /// Boundary for a cross-vat call (`vat.init(...)` or `forwarder.m(...)`).
    VatCall {
        caller_vat: VatId,
        callee_vat: VatId,
        is_init: bool,
        callee_call_base: usize,
        call_span: Span,
        call_built_ins: Vec<RawStackFrame>,
        /// Caller-side built-in frames for errors about making the call itself
        /// (`CallBuiltIns::for_call`), used when a forwarder call fails before
        /// any Flan code of `callee_vat` runs.
        caller_for_call_built_ins: Vec<RawStackFrame>,
        /// Whether the caller invoked this forwarder from a built-in callback
        /// (such as `[1].map(f)` or `fval1.readToEnd(s)`).
        caller_is_callback: bool,
        /// Whether the caller invoked this forwarder as an implicit guard check
        /// (`const`, `let`, assignment, member, function result, or argument).
        caller_is_implicit_guard: bool,
    },
    /// Continuation after evaluating an uncached system Flan module during
    /// `vats.make()` on the active VM.
    VatMakeModule(Box<VatMakeModuleCont>),
    /// Continuation after evaluating a desugared vat program to its `init`
    /// closure during `vats.make()` on the active VM.
    VatMakeInit(Box<VatMakeInitCont>),
    /// Sentinel bounding a re-entrant `Forwarder` stream read subcall on the
    /// active VM.
    SubcallSentinel { saved_call_base: usize },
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
        span: Span,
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
        span: Span,
    },
    /// Right operand of `&&` or `||` evaluated.
    LogicalRight { right_span: Span, span: Span },
    /// Short-circuiting `a ?? b ?? ...`.
    VoidWrangler { expr_id: ExprId, next_idx: usize },
    /// Presence test `expr?`.
    IsPresent { expr_id: ExprId },
    /// Void test `IsVoid(expr)`.
    IsVoid { expr_id: ExprId },
    /// Condition of `if` / ternary evaluated.
    IfTest {
        if_expr_id: ExprId,
        test_span: Span,
        then_branch: ExprId,
        else_branch: Option<ExprId>,
        span: Span,
    },
    /// Preserves an `if`'s enclosing span while its chosen branch evaluates.
    IfBranch { if_expr_id: ExprId },
    /// Receiver of `target.name` evaluated.
    Get { name: Wtf8String, span: Span },
    /// Receiver of `target(...)` or `target.name(...)` evaluated.
    CallTarget {
        expr_id: ExprId,
        method_name: Option<Wtf8String>,
        is_escape_call: bool,
        span: Span,
    },
    /// Evaluating static positional and keyword arguments of a call, method
    /// call, or message literal.
    CallArgs {
        expr_id: ExprId,
        receiver: Option<RuntimeValue>,
        kind: CallKind,
        next_idx: usize,
        wait: CallArgWait,
        acc: Box<CallArgsAcc>,
        span: Span,
    },
    /// Receiver of `ApplyParts` evaluated.
    ApplyPartsTarget {
        name: Wtf8String,
        args: ExprId,
        args_span: Span,
        keywords: Option<(ExprId, Span)>,
        is_outermost: bool,
        span: Span,
    },
    /// Arguments array of `ApplyParts` evaluated.
    ApplyPartsArgs {
        receiver: ApplyReceiver,
        name: Wtf8String,
        args_span: Span,
        keywords: Option<(ExprId, Span)>,
        is_outermost: bool,
        span: Span,
    },
    /// Keywords record of `ApplyParts` evaluated.
    ApplyPartsKeywords {
        receiver: ApplyReceiver,
        name: Wtf8String,
        args_val: RuntimeValue,
        args_span: Span,
        kw_span: Span,
        is_outermost: bool,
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
        receiver: ApplyReceiver,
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
    /// Running template interpolation (including iterative `array: { map: fn }`
    /// callbacks on the VM continuation stack).
    Interpolate(Box<InterpolateState>),
    /// Evaluating a [`CompiledExpr::RecordChain`] step by step.
    RecordChain(Box<RecordChainState>),
}

enum RecordChainAcc {
    Borrowed(RuntimeValue),
    Owned(BTreeMap<Wtf8String, RuntimeValue>),
}

impl RecordChainAcc {
    fn len(&self) -> usize {
        match self {
            Self::Borrowed(v) => record_len(v),
            Self::Owned(m) => m.len(),
        }
    }

    fn contains_key(&self, key: &Wtf8String) -> bool {
        match self {
            Self::Borrowed(v) => record_contains_key(v, key),
            Self::Owned(m) => m.contains_key(key),
        }
    }

    fn make_owned(&mut self) -> &mut BTreeMap<Wtf8String, RuntimeValue> {
        if let Self::Borrowed(v) = self {
            let map = record_map(v);
            *self = Self::Owned(map);
        }
        let Self::Owned(map) = self else {
            unreachable!()
        };
        map
    }

    fn into_value(self) -> Result<RuntimeValue, EvalError> {
        match self {
            Self::Borrowed(v) => Ok(v),
            Self::Owned(map) => Ok(RuntimeValue::from_record_map(map)?),
        }
    }

    fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
        match self {
            Self::Borrowed(v) => marker.mark_value(v),
            Self::Owned(map) => {
                for v in map.values() {
                    marker.mark_value(v);
                }
            }
        }
    }
}

struct RecordChainState {
    expr_id: ExprId,
    step_idx: usize,
    arg_idx: usize,
    arg_span: Span,
    call_span: Span,
    acc: RecordChainAcc,
    cur_args: Vec<RuntimeValue>,
}

impl RecordChainState {
    fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
        self.acc.trace_gc(marker);
        for v in &self.cur_args {
            marker.mark_value(v);
        }
    }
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
    holes: Vec<RuntimeValue>,
    hole_idx: usize,
    result: Wtf8Buf,
    result_u16_len: usize,
    call_span: Span,
    active_array: Option<ActiveArrayMap>,
}

impl Cont {
    fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
        match self {
            Self::Const { guard, .. } | Self::Let { guard, .. } => {
                if let Some((gv, _)) = guard {
                    marker.mark_value(gv);
                }
            }
            Self::Assign { guard_mode, .. } => {
                guard_mode.trace_gc(marker);
            }
            Self::GuardCheckAfter { after } => {
                after.trace_gc(marker);
            }
            Self::GuardEval(ge) => {
                ge.trace_gc(marker);
            }
            Self::CoercionAfterTargetInstanceOf {
                val, target_fwd, ..
            } => {
                marker.mark_value(val);
                marker.mark_value(&RuntimeValue::Forwarder(target_fwd.clone()));
            }
            Self::CoercionAfterOpAs { val, target, .. } => {
                marker.mark_value(val);
                target.trace_gc(marker);
            }
            Self::CoercionAfterOpAsFrom { target, .. } => {
                target.trace_gc(marker);
            }
            Self::CoercionVerifyInstanceOf { ans, .. } => {
                marker.mark_value(ans);
            }
            Self::VatCall {
                caller_vat,
                callee_vat,
                ..
            } => {
                marker.mark_vat_id(*caller_vat);
                marker.mark_vat_id(*callee_vat);
            }
            Self::VatMakeModule(st) => {
                st.state.trace_gc(marker);
                for r in &st.pending.extra_roots {
                    marker.mark_value(r);
                }
            }
            Self::VatMakeInit(st) => {
                st.state.trace_gc(marker);
                for r in &st.extra_roots {
                    marker.mark_value(r);
                }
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
                acc,
                ..
            } => {
                marker.mark_opt_value(receiver);
                if let CallKind::SuperMethod { class_handle, .. } = kind {
                    marker.mark_user_class(class_handle.id);
                }
                acc.trace_gc(marker);
            }
            Self::ApplyPartsArgs { receiver, .. } | Self::ApplyMessageMsg { receiver, .. } => {
                receiver.trace_gc(marker);
            }
            Self::ApplyPartsKeywords {
                receiver, args_val, ..
            } => {
                receiver.trace_gc(marker);
                marker.mark_value(args_val);
            }
            Self::IndexKey { receiver, .. } => {
                marker.mark_value(receiver);
            }
            Self::BlockExit { breaker_id, .. } => {
                if let Some(bid) = breaker_id {
                    marker.mark_breaker(*bid);
                }
            }
            Self::FinallyResume { pending, .. } => pending.trace_gc(marker),
            Self::ThrowKeywords { problem, .. } => {
                marker.mark_value(problem);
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
            Self::Interpolate(state) => {
                for v in &state.holes {
                    marker.mark_value(v);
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
            Self::RecordChain(state) => state.trace_gc(marker),
            Self::Block { .. }
            | Self::Loop { .. }
            | Self::TryCatch { .. }
            | Self::TryFinally { .. }
            | Self::TrySpan { .. }
            | Self::SpanWrap(_)
            | Self::ThrowProblem { .. }
            | Self::LocalBreak { .. }
            | Self::BlockResult { .. }
            | Self::Unary { .. }
            | Self::BinaryLeft { .. }
            | Self::LogicalLeft { .. }
            | Self::LogicalRight { .. }
            | Self::VoidWrangler { .. }
            | Self::IsPresent { .. }
            | Self::IsVoid { .. }
            | Self::IfTest { .. }
            | Self::IfBranch { .. }
            | Self::Get { .. }
            | Self::CallTarget { .. }
            | Self::ApplyPartsTarget { .. }
            | Self::ApplyMessageTarget { .. }
            | Self::IndexTarget { .. }
            | Self::Return { .. }
            | Self::SubcallSentinel { .. } => {}
        }
    }
}

/// Iterative continuation-stack VM executing one compiled [`CodeUnit`].
pub(crate) struct Vm<'a> {
    heap: &'a mut SessionHeap,
    vats: &'a mut VatTable,
    current_vat: VatId,
    is_repl: bool,
    top_level: &'a HashMap<Wtf8String, TopLevelEntry>,
    last_value: &'a Option<RuntimeValue>,
    extra_gc_roots: &'a [RuntimeValue],
    checkpoint: Option<&'a mut CheckpointLog>,
    interrupt: Option<&'a InterruptSource>,
    call_stack: Vec<CallFrame>,
    cont_stack: Vec<Cont>,
    /// Extra GC roots held by in-flight re-entrant `Forwarder` stream reads.
    subcall_roots: Vec<RuntimeValue>,
    /// Active `Forwarder` stream reads (used to mark readers/streams stopped on
    /// `Ctrl-C` and bound nested `Forwarder` read depth).
    active_forwarder_reads: Vec<(Option<FormatReaderHandle>, ForwarderHandle)>,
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
        vats: &'a mut VatTable,
        current_vat: VatId,
        is_repl: bool,
        top_level: &'a HashMap<Wtf8String, TopLevelEntry>,
        last_value: &'a Option<RuntimeValue>,
        extra_gc_roots: &'a [RuntimeValue],
        checkpoint: Option<&'a mut CheckpointLog>,
        interrupt: Option<&'a InterruptSource>,
    ) -> Result<RootRunResult, EvalError> {
        let root_locals = vec![LocalSlot::Val(None); code.root_frame_size as usize];
        let root_expr = code.root_expr;

        let mut vm = Self {
            heap,
            vats,
            current_vat,
            is_repl,
            top_level,
            last_value,
            extra_gc_roots,
            checkpoint,
            interrupt,
            call_stack: vec![CallFrame {
                vat_id: current_vat,
                code,
                func_id: None,
                class_env: None,
                method_name: None,
                call_site: None,
                is_outermost: false,
                built_ins: Vec::new(),
                ctor_call_span: None,
                locals: root_locals,
            }],
            cont_stack: Vec::new(),
            subcall_roots: Vec::new(),
            active_forwarder_reads: Vec::new(),
            pending_built_ins: None,
        };

        let run_res = vm.run_loop(VmAction::Eval(root_expr));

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
                || is_missing_method_problem(re, is_intrinsics, name.as_str())
                || built_ins.is_callback
            {
                self.settle_err_built_ins(built_ins.for_call.clone());
            } else {
                self.settle_err_built_ins(vec![RawStackFrame::built_in(name.clone(), source)]);
            }
        }
        err
    }

    /// Returns the `call_stack` base index of the currently active vat call
    /// (`0` when running at the root).
    fn active_vat_call_base(&self) -> usize {
        for cont in self.cont_stack.iter().rev() {
            match cont {
                Cont::VatCall {
                    callee_call_base, ..
                } => return *callee_call_base,
                Cont::VatMakeModule(st) => return st.saved_call_base,
                Cont::VatMakeInit(st) => return st.saved_call_base,
                _ => {}
            }
        }
        0
    }

    /// Relocates an uncaught runtime error arising inside system Flan (called
    /// from user code) to the first non-built-in frame's span, matching JS
    /// `ErrorValues.carrierOf` / `FlanRuntimeError.relocated`.
    fn relocate_if_system_error(
        &self,
        re: RuntimeError,
        built_ins: Vec<RawStackFrame>,
    ) -> RuntimeError {
        let base = self.active_vat_call_base();
        if !re.is_self_located()
            && re.span().is_some()
            && self.is_internal_frame()
            && self
                .call_stack
                .get(base)
                .is_some_and(|f| !f.code.is_internal)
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
            self.vats
                .get_mut(self.current_vat)
                .expect("active vat present")
                .alloc_iota_id()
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
        let vat = self
            .vats
            .get_mut(self.current_vat)
            .expect("active vat present");
        let mut chain: Vec<(i64, Arc<ErrorObject>)> = Vec::new();
        let mut cur: Option<Arc<ErrorObject>> = Some(err);
        while let Some(e) = cur {
            if e.iota != system_iotas::INTERNAL_ID {
                cur = Some(e);
                break;
            }
            let new_iota = vat.alloc_iota_id();
            let next = e.cause.clone();
            chain.push((new_iota, e));
            cur = next;
        }
        let mut rebuilt = cur;
        let current_vat = self.current_vat;
        for (new_iota, orig) in chain.into_iter().rev() {
            rebuilt = Some(orig.with_iota_in_vat(new_iota, current_vat, rebuilt));
        }
        rebuilt.expect("chain had at least one error")
    }

    fn maybe_collect_gc(&mut self, current_val: Option<&RuntimeValue>) {
        if !self.heap.should_gc_with_vats(self.vats) {
            return;
        }
        let top_level = self.top_level;
        let last_value = self.last_value;
        let extra_gc_roots = self.extra_gc_roots;
        let call_stack = &self.call_stack;
        let cont_stack = &self.cont_stack;
        let subcall_roots = &self.subcall_roots;
        let active_forwarder_reads = &self.active_forwarder_reads;
        let checkpoint = self.checkpoint.as_deref();
        let current_vat = self.current_vat;

        self.heap.collect_garbage_with_vats(self.vats, |marker| {
            marker.mark_vat_id(current_vat);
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
            for root in subcall_roots {
                marker.mark_value(root);
            }
            for (reader, fwd) in active_forwarder_reads {
                if let Some(r) = reader {
                    marker.mark_value(&RuntimeValue::FormatReader(r.clone()));
                }
                marker.mark_value(&RuntimeValue::Forwarder(fwd.clone()));
            }
            for frame in call_stack {
                marker.mark_vat_id(frame.vat_id);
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
        let fn_span = stamp_span(&fc.enclosing_span, &code.source);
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
            arg_guards.push(Some(
                self.eval_deferred_guard_slot(&slot, g, &code.source)
                    .map_err(|e| attach_span_stamped(e, &fn_span))?,
            ));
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
            let (gv, gspan) = self
                .eval_deferred_guard_slot(&slot, &rg.guard, &code.source)
                .map_err(|e| attach_span_stamped(e, &fn_span))?;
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
        self.begin_guard_check_with_built_ins(guard, value, check_span, after, Vec::new(), false)
    }

    fn begin_guard_check_with_built_ins(
        &mut self,
        guard: RuntimeValue,
        value: RuntimeValue,
        check_span: Span,
        after: GuardAfter,
        outer_built_ins: Vec<RawStackFrame>,
        is_outermost: bool,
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
            let mode = GuardCallMode::Implicit {
                outer_built_ins,
                is_outermost,
            };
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
        let mut call_built_ins = if outer_built_ins.is_empty() {
            CallBuiltIns::none()
        } else {
            CallBuiltIns::same(outer_built_ins)
        };
        call_built_ins.is_outermost = is_outermost;
        if matches!(guard, RuntimeValue::Forwarder(_)) {
            call_built_ins.is_implicit_guard = true;
            if matches!(after, GuardAfter::ArgGuardContinue(_)) {
                call_built_ins.is_checking_arg = true;
            }
        }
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
            GuardAfter::FnReturnDone { val, .. } => {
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
                    let cb = mode.callback_built_ins_for(&pred);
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
                RuntimeValue::UserObject(_) | RuntimeValue::Forwarder(_) => {
                    let cb = mode.callback_built_ins_for(&guard);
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
                    let problem = if let Some(ref sp) = guard.span {
                        Problem::NotAccepted {
                            guard_name: None,
                            class_name: item_class,
                            span: Some(sp.clone()),
                        }
                    } else {
                        Problem::NotAccepted {
                            guard_name: Some(guard.name.clone()),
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
                let is_outermost = st.is_outermost;
                return self.begin_guard_check_with_built_ins(
                    gv,
                    arg_val,
                    check_span,
                    GuardAfter::ArgGuardContinue(st),
                    outer_built_ins,
                    is_outermost,
                );
            }
        }

        // All argument guards passed: allocate optional return breaker and enter body.
        let fc = &st.code.funcs[st.func_code_id.0 as usize];
        let return_breaker = if let Some(rb_slot) = fc.return_breaker_slot {
            let id = self.breaker_iota_id(fc.is_return_breaker_reachable);
            let bh = self.heap.alloc_breaker(
                id,
                self.current_vat,
                Some(Wtf8String::from("break return")),
            );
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
            vat_id: self.current_vat,
            code: st.code,
            func_id: st.func_id,
            class_env: st.class_env,
            method_name: st.method_name,
            call_site: st.call_site,
            is_outermost: st.is_outermost,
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
        let base = self.active_vat_call_base();
        // Simple constructors (which carry `call_site: None` at `idx > 0`) are
        // transparent in stack traces, matching JS `ClassExec` (which runs them
        // without pushing an activation frame onto `Frames`).
        let visible: Vec<&CallFrame> = self.call_stack[base..]
            .iter()
            .enumerate()
            .filter(|(i, f)| *i == 0 || f.call_site.is_some())
            .map(|(_, f)| f)
            .collect();
        let Some(top_idx) = visible.len().checked_sub(1) else {
            let mut frames = built_ins;
            if base == 0 || span.as_ref().is_some_and(span_non_empty) {
                frames.push(RawStackFrame {
                    span,
                    name: None,
                    built_in: false,
                });
            }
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
            if visible[idx].is_outermost {
                break;
            }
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
        Arc::new(ErrorObject::in_vat(
            iota,
            self.current_vat,
            problem,
            cause,
            stack,
        ))
    }

    fn has_try_or_vat_handler(&self) -> bool {
        self.cont_stack.iter().any(|c| {
            matches!(
                c,
                Cont::TryCatch { .. }
                    | Cont::TryFinally { .. }
                    | Cont::VatCall { .. }
                    | Cont::VatMakeModule(_)
                    | Cont::VatMakeInit(_)
                    | Cont::SubcallSentinel { .. }
            )
        })
    }

    fn end_interrupted_vats(&mut self) {
        let mut interrupted: Vec<VatId> = Vec::new();
        for cont in self.cont_stack.iter().rev() {
            if let Cont::VatCall { callee_vat, .. } = cont
                && *callee_vat != VatId::ROOT
                && !interrupted.contains(callee_vat)
            {
                interrupted.push(*callee_vat);
            }
        }
        // Pass 1: mark every interrupted call-chain vat `EndedByInterrupt`
        // before releasing any children so nested call-chain vats do not get
        // overwritten with `EndedByController`.
        for &vid in &interrupted {
            self.vats.mark_interrupted(vid);
        }
        // Pass 2: release each marked vat and end its idle descendants with
        // `EndedByController`.
        for &vid in &interrupted {
            end_vat_tree(
                self.vats,
                self.heap,
                vid,
                VatEnding::new(Problem::EndedByInterrupt {}, Vec::new()),
            );
        }
    }

    fn end_active_child_vats_on_repl_failure(&mut self) {
        let mut active: Vec<VatId> = Vec::new();
        for cont in self.cont_stack.iter().rev() {
            if let Cont::VatCall { callee_vat, .. } = cont
                && *callee_vat != VatId::ROOT
                && !active.contains(callee_vat)
            {
                active.push(*callee_vat);
            }
        }
        for vid in active {
            end_vat_tree(
                self.vats,
                self.heap,
                vid,
                VatEnding::new(Problem::EndedByController {}, Vec::new()),
            );
        }
    }

    /// Drops continuations across ended vats without running any of their code
    /// (`catch` or `finally`) until reaching the nearest `Cont::VatCall` whose
    /// `caller_vat` is still live, raising `VatEnded` for that call's
    /// `callee_vat` in `caller_vat`. If no live caller vat remains, propagates
    /// `host_err` to the host.
    fn unwind_ended_vat(&mut self, host_err: Option<EvalError>) -> Result<VmAction, EvalError> {
        self.unwind(UnwindReason::EndedVat(host_err))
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
                Cont::VatMakeModule(st) => {
                    abort_vat_make(st.state.child_id, self.vats, self.heap);
                }
                Cont::VatMakeInit(st) => {
                    abort_vat_make(st.state.child_id, self.vats, self.heap);
                }
                _ => {}
            }
        }
    }

    #[inline]
    fn is_interrupted(&self) -> bool {
        self.interrupt.is_some_and(InterruptSource::is_set)
    }

    /// Handles an error raised during a cross-vat forwarder call before any
    /// Flan code of the target vat has run (missing method, wrong arity or
    /// keywords, argument guard rejection, `instanceof` on a non-class, or a
    /// built-in method on the target failing on its own).
    ///
    /// Such an error belongs to the call in the calling vat: this pops the
    /// forwarder `Cont::VatCall` (and any in-flight guard continuations above
    /// it), restores `self.current_vat` to the caller, appends the caller's
    /// call-site built-in frames after any callee built-in frames, and attaches
    /// the caller's `call_span`. Normal error handling then captures the
    /// caller's stack (and allocates the `Error` in the caller vat).
    fn unwind_forwarder_boundary_error(
        &mut self,
        re: &mut RuntimeError,
        built_ins: &mut Vec<RawStackFrame>,
    ) {
        if re.ends_run() || re.span().is_some() {
            return;
        }
        loop {
            let Some(vat_pos) = self.cont_stack.iter().rposition(|c| {
                matches!(
                    c,
                    Cont::VatCall { .. }
                        | Cont::VatMakeModule(_)
                        | Cont::VatMakeInit(_)
                        | Cont::SubcallSentinel { .. }
                )
            }) else {
                return;
            };
            let Cont::VatCall {
                caller_vat,
                callee_vat,
                is_init,
                callee_call_base,
                ..
            } = self.cont_stack[vat_pos]
            else {
                return;
            };
            if is_init || self.call_stack.len() != callee_call_base {
                return;
            }
            if self.vats.is_ended(caller_vat) || self.vats.is_ended(callee_vat) {
                return;
            }
            self.cont_stack.truncate(vat_pos + 1);
            let Some(Cont::VatCall {
                caller_vat,
                call_span,
                caller_for_call_built_ins,
                caller_is_callback,
                caller_is_implicit_guard,
                ..
            }) = self.cont_stack.pop()
            else {
                unreachable!();
            };
            self.current_vat = caller_vat;
            if caller_is_callback || caller_is_implicit_guard {
                *built_ins = caller_for_call_built_ins;
            } else {
                built_ins.extend(caller_for_call_built_ins);
            }
            if span_non_empty(&call_span) {
                *re = re.clone().with_span(call_span);
                return;
            }
        }
    }

    fn finish_subcall_frames_down_to(
        &mut self,
        saved_cont_len: usize,
        saved_call_base: usize,
        caller_vat: VatId,
    ) {
        while self.cont_stack.len() > saved_cont_len {
            let cont = self
                .cont_stack
                .pop()
                .expect("cont_stack above saved_cont_len");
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
                Cont::VatMakeModule(st) => {
                    abort_vat_make(st.state.child_id, self.vats, self.heap);
                }
                Cont::VatMakeInit(st) => {
                    abort_vat_make(st.state.child_id, self.vats, self.heap);
                }
                _ => {}
            }
        }
        self.call_stack.truncate(saved_call_base);
        self.current_vat = caller_vat;
    }

    fn run_loop(&mut self, action: VmAction) -> Result<Option<RuntimeValue>, EvalError> {
        match self.drive_result(Ok(action), false) {
            DriveStop::Done(val) => Ok(val),
            DriveStop::RootFatal(err) => {
                self.finish_all_active_breakers();
                Err(err)
            }
            DriveStop::SubcallReturn(_)
            | DriveStop::SubcallUnwind(_)
            | DriveStop::SubcallBoundaryErr(_, _) => {
                unreachable!("SubcallSentinel is never pushed at top level")
            }
        }
    }

    fn drive_result(
        &mut self,
        mut step_res: Result<VmAction, EvalError>,
        is_subcall: bool,
    ) -> DriveStop {
        let mut steps: u32 = 0;
        loop {
            match step_res {
                Ok(VmAction::SubcallReturn(val)) => return DriveStop::SubcallReturn(val),
                Ok(VmAction::SubcallUnwind(reason)) => return DriveStop::SubcallUnwind(reason),
                Ok(VmAction::Uncaught(err)) => return DriveStop::RootFatal(err),
                Ok(action) => {
                    if (steps & 1023) == 0 && self.is_interrupted() {
                        self.abort_active_forwarder_reads();
                        if self.is_repl {
                            self.end_interrupted_vats();
                        } else {
                            end_all_children_of(self.vats, self.heap, VatId::ROOT);
                        }
                        return DriveStop::RootFatal(EvalError::Interrupted);
                    }
                    steps = steps.wrapping_add(1);
                    step_res = match action {
                        VmAction::Eval(expr_id) => self.step_expr(expr_id),
                        VmAction::Value(val) => {
                            let Some(cont) = self.cont_stack.pop() else {
                                return DriveStop::Done(val);
                            };
                            self.step_cont(cont, val)
                        }
                        VmAction::ForwarderRead(req) => self.run_forwarder_read_req(*req),
                        VmAction::Uncaught(_)
                        | VmAction::SubcallReturn(_)
                        | VmAction::SubcallUnwind(_) => unreachable!(),
                    };
                }
                Err(EvalError::Runtime(mut re)) => {
                    let mut built_ins = self.pending_built_ins.take().unwrap_or_default();
                    self.unwind_forwarder_boundary_error(&mut re, &mut built_ins);
                    if is_subcall
                        && !re.ends_run()
                        && matches!(self.cont_stack.last(), Some(Cont::SubcallSentinel { .. }))
                    {
                        let Some(Cont::SubcallSentinel { saved_call_base }) = self.cont_stack.pop()
                        else {
                            unreachable!();
                        };
                        self.call_stack.truncate(saved_call_base);
                        return DriveStop::SubcallBoundaryErr(re, built_ins);
                    }
                    if !re.ends_run() && self.has_try_or_vat_handler() {
                        if re.span().is_none()
                            && let Some(sp) = self.enclosing_span_in_current_frame()
                        {
                            re = re.with_span(sp);
                        }
                        let stack =
                            ErrorStack::Raw(self.capture_stack(re.span().cloned(), built_ins));
                        let problem = RuntimeValue::Data(Value::Pickle(re.problem().clone()));
                        let err_obj = self.make_error_object(problem, None, stack);
                        match self.unwind(UnwindReason::Error(err_obj)) {
                            Ok(next) => step_res = Ok(next),
                            Err(e) => return DriveStop::RootFatal(e),
                        }
                    } else {
                        let is_engine_failure =
                            re.problem().tag().as_str() == Some("core.problem.EngineFailure@1");
                        if re.span().is_none()
                            && !(re.ends_run() && is_engine_failure)
                            && let Some(sp) = self.enclosing_span_in_current_frame()
                        {
                            re = re.with_span(sp);
                        }
                        if re.ends_run() && self.current_vat != VatId::ROOT {
                            let stack = if is_engine_failure {
                                Vec::new()
                            } else {
                                self.capture_stack(re.span().cloned(), built_ins)
                            };
                            let ending = VatEnding::from_runtime_error(&re, stack);
                            end_vat_tree(self.vats, self.heap, self.current_vat, ending);
                            match self.unwind_ended_vat(Some(EvalError::Runtime(re))) {
                                Ok(next) => {
                                    step_res = Ok(next);
                                    continue;
                                }
                                Err(e) => return DriveStop::RootFatal(e),
                            }
                        }
                        if re.ends_run() && self.current_vat == VatId::ROOT {
                            if self.is_repl {
                                self.end_active_child_vats_on_repl_failure();
                            } else {
                                end_all_children_of(self.vats, self.heap, VatId::ROOT);
                            }
                        }
                        let re = self.relocate_if_system_error(re, built_ins);
                        let _ = is_subcall;
                        return DriveStop::RootFatal(EvalError::Runtime(re));
                    }
                }
                Err(EvalError::Exit(code)) => {
                    self.pending_built_ins = None;
                    if self.current_vat != VatId::ROOT {
                        let ending = VatEnding::new(
                            Problem::Exited {
                                status: BigInt::from(code),
                            },
                            Vec::new(),
                        );
                        end_vat_tree(self.vats, self.heap, self.current_vat, ending);
                        match self.unwind_ended_vat(Some(EvalError::Exit(code))) {
                            Ok(next) => {
                                step_res = Ok(next);
                                continue;
                            }
                            Err(e) => return DriveStop::RootFatal(e),
                        }
                    }
                    end_all_children_of(self.vats, self.heap, VatId::ROOT);
                    return DriveStop::RootFatal(EvalError::Exit(code));
                }
                Err(EvalError::Interrupted) => {
                    self.pending_built_ins = None;
                    self.abort_active_forwarder_reads();
                    if self.is_repl {
                        self.end_interrupted_vats();
                    } else {
                        end_all_children_of(self.vats, self.heap, VatId::ROOT);
                    }
                    return DriveStop::RootFatal(EvalError::Interrupted);
                }
                Err(e) => {
                    self.pending_built_ins = None;
                    return DriveStop::RootFatal(e);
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
                span,
            } => {
                self.cont_stack.push(Cont::LogicalLeft {
                    is_and: *is_and,
                    left_span: self.stamp(left_span),
                    right: *right,
                    right_span: self.stamp(right_span),
                    span: self.stamp(span),
                });
                Ok(VmAction::Eval(*left))
            }
            CompiledExpr::VoidWrangler { operands, span } => {
                let first = operands[0];
                if operands.len() > 1 || span_non_empty(span) {
                    self.cont_stack.push(Cont::VoidWrangler {
                        expr_id,
                        next_idx: 1,
                    });
                }
                Ok(VmAction::Eval(first))
            }
            CompiledExpr::IsPresent { expr, .. } => {
                self.cont_stack.push(Cont::IsPresent { expr_id });
                Ok(VmAction::Eval(*expr))
            }
            CompiledExpr::IsVoid { expr, .. } => {
                self.cont_stack.push(Cont::IsVoid { expr_id });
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
                    if_expr_id: expr_id,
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
                span,
                ..
            } => {
                if let Some(res) = result
                    && (!res.optional || span_non_empty(span))
                {
                    self.cont_stack.push(Cont::BlockResult {
                        block_expr_id: expr_id,
                        optional: res.optional,
                        expr_span: if res.optional {
                            Span::default()
                        } else {
                            self.stamp(&res.expr_span)
                        },
                    });
                }
                let breaker_id = if let Some((slot, ref name)) = *breaker {
                    let iota_id = self.breaker_iota_id(*is_breaker_reachable);
                    let bh = self
                        .heap
                        .alloc_breaker(iota_id, self.current_vat, Some(name.clone()));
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
                    stmts_expr: expr_id,
                    next_stmt: 0,
                });
                Ok(VmAction::Value(None))
            }
            CompiledExpr::Loop { body, .. } => {
                self.cont_stack.push(Cont::Loop {
                    expr_id,
                    body: *body,
                });
                Ok(VmAction::Eval(*body))
            }
            CompiledExpr::Try {
                body,
                catch_slot,
                handler,
                finally_block,
                ..
            } => {
                if let Some(fb) = finally_block {
                    self.cont_stack.push(Cont::TryFinally {
                        try_expr_id: expr_id,
                        finally_block: *fb,
                    });
                }
                if let Some(h) = handler {
                    self.cont_stack.push(Cont::TryCatch {
                        try_expr_id: expr_id,
                        catch_slot: *catch_slot,
                        handler: *h,
                    });
                }
                Ok(VmAction::Eval(*body))
            }
            CompiledExpr::Throw {
                problem,
                problem_span,
                keywords,
                span,
            } => {
                self.cont_stack.push(Cont::ThrowProblem {
                    keywords: keywords.as_ref().map(|(e, s)| (*e, self.stamp(s))),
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
            CompiledExpr::MessageLiteral { name, span, .. } => {
                let stamped = self.stamp(span);
                self.start_call_args(
                    expr_id,
                    None,
                    CallKind::MessageLiteral {
                        msg_name: name.clone(),
                    },
                    stamped,
                )
            }
            CompiledExpr::ApplyParts {
                target,
                name,
                args,
                args_span,
                keywords,
                span,
            } => {
                let is_outermost = self.frame().code.outermost_call == Some(expr_id);
                let stamped = self.stamp(span);
                let stamped_args = self.stamp(args_span);
                let stamped_kw = keywords.as_ref().map(|(e, s)| (*e, self.stamp(s)));
                match *target {
                    CallTargetSpec::Expr(tid) => {
                        self.cont_stack.push(Cont::ApplyPartsTarget {
                            name: name.clone(),
                            args: *args,
                            args_span: stamped_args,
                            keywords: stamped_kw,
                            is_outermost,
                            span: stamped,
                        });
                        Ok(VmAction::Eval(tid))
                    }
                    CallTargetSpec::Super {
                        this_loc,
                        class_loc,
                    } => {
                        let (this_val, class_handle) =
                            self.read_super_locs(this_loc, class_loc, &stamped)?;
                        self.cont_stack.push(Cont::ApplyPartsArgs {
                            receiver: ApplyReceiver::Super {
                                this_val,
                                class_handle,
                            },
                            name: name.clone(),
                            args_span: stamped_args,
                            keywords: stamped_kw,
                            is_outermost,
                            span: stamped,
                        });
                        Ok(VmAction::Eval(*args))
                    }
                    CallTargetSpec::SuperConstruct => {
                        self.cont_stack.push(Cont::ApplyPartsArgs {
                            receiver: ApplyReceiver::SuperConstruct,
                            name: name.clone(),
                            args_span: stamped_args,
                            keywords: stamped_kw,
                            is_outermost,
                            span: stamped,
                        });
                        Ok(VmAction::Eval(*args))
                    }
                }
            }
            CompiledExpr::ApplyMessage {
                target,
                message,
                message_span,
                span,
            } => {
                let stamped = self.stamp(span);
                let stamped_msg = self.stamp(message_span);
                match *target {
                    CallTargetSpec::Expr(tid) => {
                        self.cont_stack.push(Cont::ApplyMessageTarget {
                            message: *message,
                            message_span: stamped_msg,
                            span: stamped,
                        });
                        Ok(VmAction::Eval(tid))
                    }
                    CallTargetSpec::Super {
                        this_loc,
                        class_loc,
                    } => {
                        let (this_val, class_handle) =
                            self.read_super_locs(this_loc, class_loc, &stamped)?;
                        self.cont_stack.push(Cont::ApplyMessageMsg {
                            receiver: ApplyReceiver::Super {
                                this_val,
                                class_handle,
                            },
                            message_span: stamped_msg,
                            span: stamped,
                        });
                        Ok(VmAction::Eval(*message))
                    }
                    CallTargetSpec::SuperConstruct => {
                        unreachable!("ApplyMessage never targets SuperConstruct");
                    }
                }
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
                let (this_val, class_handle) =
                    self.read_super_locs(*this_loc, *class_loc, &stamped)?;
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
                let (this_val, class_handle) =
                    self.read_super_locs(*this_loc, *class_loc, &stamped)?;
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
                let stamped = self.stamp(span);
                let this_val = if let Some(loc) = this_loc {
                    let this_name = Wtf8String::from("this");
                    self.read_var_loc(*loc, &this_name, &stamped)?
                } else {
                    None
                };
                self.cont_stack.push(Cont::StaticRefTarget {
                    name: name.clone(),
                    stands_in: *stands_in,
                    this_val,
                    span: stamped,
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
            CompiledExpr::RecordChain { base, .. } => {
                let base_val = code.const_pool[base.0 as usize].clone();
                let st = Box::new(RecordChainState {
                    expr_id,
                    step_idx: 0,
                    arg_idx: 0,
                    arg_span: Span::default(),
                    call_span: Span::default(),
                    acc: RecordChainAcc::Borrowed(base_val),
                    cur_args: Vec::new(),
                });
                self.advance_record_chain(st)
            }
            CompiledExpr::SpanWrap { expr, span } => {
                let stamped = self.stamp(span);
                self.cont_stack.push(Cont::SpanWrap(stamped));
                Ok(VmAction::Eval(*expr))
            }
        }
    }

    fn read_super_locs(
        &mut self,
        this_loc: VarLoc,
        class_loc: VarLoc,
        stamped: &Span,
    ) -> Result<(RuntimeValue, UserClassHandle), EvalError> {
        let this_name = Wtf8String::from("this");
        let class_name = Wtf8String::from("class");
        let this_val = self
            .read_var_loc(this_loc, &this_name, stamped)?
            .expect("`this` in class scope");
        let class_val = self
            .read_var_loc(class_loc, &class_name, stamped)?
            .expect("`class` in class scope");
        let RuntimeValue::Class(ClassObject::UserClass(ref class_handle)) = class_val else {
            unreachable!("`class` in super call is a UserClass");
        };
        Ok((this_val, class_handle.clone()))
    }

    fn eval_make_fn(&mut self, func_code_id: FuncCodeId) -> Result<VmAction, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let fc = &code.funcs[func_code_id.0 as usize];
        let fn_span = self.stamp(&fc.enclosing_span);

        let mut arg_guards = Vec::with_capacity(fc.arg_guards.len());
        for g in &fc.arg_guards {
            arg_guards.push(Some(
                self.eval_guard_ref(g)
                    .map_err(|e| attach_span_stamped(e, &fn_span))?,
            ));
        }
        let result_guard = if let Some(ref rg) = fc.result_guard {
            let (gv, gspan) = self
                .eval_guard_ref(&rg.guard)
                .map_err(|e| attach_span_stamped(e, &fn_span))?;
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
            vat_id: self.current_vat,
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
                vat_id: self.current_vat,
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
            let fn_span = self.stamp(&fc.enclosing_span);
            let mut arg_guards = Vec::with_capacity(fc.arg_guards.len());
            for g in &fc.arg_guards {
                arg_guards.push(Some(
                    self.eval_guard_ref(g)
                        .map_err(|e| attach_span_stamped(e, &fn_span))?,
                ));
            }
            let result_guard = if let Some(ref rg) = fc.result_guard {
                let (gv, gspan) = self
                    .eval_guard_ref(&rg.guard)
                    .map_err(|e| attach_span_stamped(e, &fn_span))?;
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
                Cont::BlockResult { .. }
                | Cont::IfBranch { .. }
                | Cont::TryCatch { .. }
                | Cont::TryFinally { .. }
                | Cont::TrySpan { .. } => {}
                Cont::Block {
                    stmts_expr: blk_id,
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
                    try_expr_id,
                    catch_slot,
                    handler,
                } => match reason {
                    UnwindReason::Error(err_obj) => {
                        let err_obj = self.renumber_internal_error(err_obj);
                        if let Some(slot) = catch_slot {
                            self.frame_mut().locals[slot as usize] =
                                LocalSlot::Val(Some(RuntimeValue::Error(err_obj)));
                        }
                        if let CompiledExpr::Try { span, .. } =
                            &self.frame().code.exprs[try_expr_id.0 as usize]
                            && span_non_empty(span)
                        {
                            self.cont_stack.push(Cont::TrySpan { try_expr_id });
                        }
                        return Ok(VmAction::Eval(handler));
                    }
                    other => reason = other,
                },
                Cont::TryFinally {
                    try_expr_id,
                    finally_block,
                } => {
                    if matches!(reason, UnwindReason::EndedVat(_))
                        || self.vats.is_ended(self.current_vat)
                    {
                        continue;
                    }
                    self.cont_stack.push(Cont::FinallyResume {
                        try_expr_id,
                        pending: FinallyPending::Unwind(reason),
                    });
                    return Ok(VmAction::Eval(finally_block));
                }
                Cont::VatCall {
                    caller_vat,
                    callee_vat,
                    is_init,
                    callee_call_base,
                    call_span,
                    call_built_ins,
                    caller_for_call_built_ins,
                    ..
                } => {
                    self.call_stack.truncate(callee_call_base);
                    self.current_vat = caller_vat;
                    match reason {
                        UnwindReason::EndedVat(host_err) => {
                            if is_init && !self.vats.is_ended(callee_vat) {
                                end_vat_tree(
                                    self.vats,
                                    self.heap,
                                    callee_vat,
                                    VatEnding::new(Problem::VatInitFailed {}, Vec::new()),
                                );
                            }
                            if !self.vats.is_ended(caller_vat) {
                                let caller_stack =
                                    self.capture_stack(Some(call_span), call_built_ins);
                                let err_obj = make_vat_ended_error(
                                    caller_vat,
                                    callee_vat,
                                    self.vats,
                                    caller_stack,
                                );
                                reason = UnwindReason::Error(err_obj);
                            } else {
                                reason = UnwindReason::EndedVat(host_err);
                            }
                        }
                        UnwindReason::Error(err_obj) => {
                            if self.vats.is_ended(caller_vat) {
                                if is_init && !self.vats.is_ended(callee_vat) {
                                    end_vat_tree(
                                        self.vats,
                                        self.heap,
                                        callee_vat,
                                        VatEnding::new(Problem::VatInitFailed {}, Vec::new()),
                                    );
                                }
                                reason = UnwindReason::EndedVat(None);
                                continue;
                            }
                            if !is_init && err_obj.iota == system_iotas::INTERNAL_ID {
                                // An error with an internal `iota` has left none
                                // of `callee_vat`'s own program code (a dead
                                // forwarder, a passed-on `Vat`, or a `core:`
                                // function written in Flan). Rebuild it with the
                                // calling vat's stack at this call, matching JS
                                // `VatSides.#builtInErrorOfCall`.
                                let inner = err_obj.built_in_frames();
                                let at_vat_boundary = !span_non_empty(&call_span)
                                    && self.call_stack.len() == self.active_vat_call_base();
                                let stack =
                                    if at_vat_boundary {
                                        ErrorStack::Raw(inner.to_vec())
                                    } else if inner.is_empty() {
                                        ErrorStack::Raw(
                                            self.capture_stack(Some(call_span), call_built_ins),
                                        )
                                    } else {
                                        let mut frames = inner.to_vec();
                                        frames.extend(self.capture_stack(
                                            Some(call_span),
                                            caller_for_call_built_ins,
                                        ));
                                        ErrorStack::Raw(frames)
                                    };
                                let crossed_problem = cross_value(
                                    &err_obj.problem,
                                    callee_vat,
                                    caller_vat,
                                    self.vats,
                                    None,
                                );
                                let crossed_cause = err_obj.cause.as_ref().map(|c| {
                                    if c.iota == system_iotas::INTERNAL_ID {
                                        Arc::clone(c)
                                    } else {
                                        let crossed = cross_value(
                                            &RuntimeValue::Error(Arc::clone(c)),
                                            callee_vat,
                                            caller_vat,
                                            self.vats,
                                            None,
                                        );
                                        let RuntimeValue::Error(ref arc) = crossed else {
                                            unreachable!("crossing Error always returns Error");
                                        };
                                        Arc::clone(arc)
                                    }
                                });
                                let rebuilt = Arc::new(ErrorObject::in_vat(
                                    system_iotas::INTERNAL_ID,
                                    caller_vat,
                                    crossed_problem,
                                    crossed_cause,
                                    stack,
                                ));
                                reason = UnwindReason::Error(rebuilt);
                                continue;
                            }
                            let crossed = cross_value(
                                &RuntimeValue::Error(err_obj),
                                callee_vat,
                                caller_vat,
                                self.vats,
                                None,
                            );
                            let RuntimeValue::Error(ref crossed_arc) = crossed else {
                                unreachable!("crossing Error always returns Error");
                            };
                            let crossed_arc = Arc::clone(crossed_arc);
                            if is_init && !self.vats.is_ended(callee_vat) {
                                end_vat_tree(
                                    self.vats,
                                    self.heap,
                                    callee_vat,
                                    VatEnding::new(Problem::VatInitFailed {}, Vec::new()),
                                );
                            }
                            reason = UnwindReason::Error(crossed_arc);
                        }
                        UnwindReason::Breaker { id, val } => {
                            if is_init && !self.vats.is_ended(callee_vat) {
                                end_vat_tree(
                                    self.vats,
                                    self.heap,
                                    callee_vat,
                                    VatEnding::new(Problem::VatInitFailed {}, Vec::new()),
                                );
                            }
                            let entry = self.heap.breaker(id);
                            let owner_vat = entry.owner_vat;
                            if self.vats.is_ended(owner_vat) || !entry.active {
                                if !self.vats.is_ended(caller_vat) {
                                    let caller_stack =
                                        self.capture_stack(Some(call_span), call_built_ins);
                                    let err_obj = make_vat_ended_error(
                                        caller_vat,
                                        callee_vat,
                                        self.vats,
                                        caller_stack,
                                    );
                                    reason = UnwindReason::Error(err_obj);
                                } else {
                                    reason = UnwindReason::EndedVat(None);
                                }
                            } else {
                                reason = UnwindReason::Breaker { id, val };
                            }
                        }
                        other => reason = other,
                    }
                }
                Cont::VatMakeModule(st) => {
                    self.call_stack.truncate(st.saved_call_base);
                    self.current_vat = st.state.caller_vat;
                    abort_vat_make(st.state.child_id, self.vats, self.heap);
                    if let UnwindReason::Error(err_obj) = reason {
                        let inner_err = match err_obj.to_runtime_error() {
                            Some(re) => EvalError::Runtime(re),
                            None => EvalError::Thrown(err_obj),
                        };
                        return Err(format_module_eval_error(&st.pending, inner_err));
                    }
                }
                Cont::VatMakeInit(st) => {
                    self.call_stack.truncate(st.saved_call_base);
                    self.current_vat = st.state.caller_vat;
                    abort_vat_make(st.state.child_id, self.vats, self.heap);
                }
                Cont::SubcallSentinel { saved_call_base } => {
                    self.call_stack.truncate(saved_call_base);
                    return Ok(VmAction::SubcallUnwind(reason));
                }
                _ => {}
            }
        }

        match reason {
            UnwindReason::Error(err_obj) => {
                let err = match err_obj.to_runtime_error() {
                    Some(re) => EvalError::Runtime(re),
                    None => EvalError::Thrown(err_obj),
                };
                Ok(VmAction::Uncaught(err))
            }
            UnwindReason::EndedVat(host_err) => Err(host_err.unwrap_or(EvalError::Interrupted)),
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
            let check_span = span_or(&guard_span, &body_span).clone();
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
                        after: GuardAfter::FnReturnDone {
                            func_code_id,
                            val: None,
                        },
                    });
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidResult {}).with_span(check_span),
                    ));
                }
                Some(v) => {
                    if let RuntimeValue::Class(ref cls) = guard_val {
                        if !cls.is_instance(&v) {
                            self.cont_stack.push(Cont::GuardCheckAfter {
                                after: GuardAfter::FnReturnDone {
                                    func_code_id,
                                    val: None,
                                },
                            });
                            return Err(EvalError::Runtime(
                                problem_err(Problem::NotAccepted {
                                    guard_name: Some(cls.name_wtf8()),
                                    class_name: v.class_name_wtf8(),
                                    span: None,
                                })
                                .with_span(check_span),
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
                        check_span,
                        GuardAfter::FnReturnDone {
                            func_code_id,
                            val: Some(v),
                        },
                    );
                }
            }
        } else if val.is_none() && !result_opt {
            self.cont_stack.push(Cont::GuardCheckAfter {
                after: GuardAfter::FnReturnDone {
                    func_code_id,
                    val: None,
                },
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
                let (stmts, result): (&[StmtId], Option<&CompiledBlockResult>) =
                    match &code.exprs[stmts_expr.0 as usize] {
                        CompiledExpr::Block { stmts, result, .. } => (stmts, result.as_ref()),
                        _ => unreachable!("Cont::Block points to CompiledExpr::Block"),
                    };

                while next_stmt < stmts.len() {
                    let sid = stmts[next_stmt];
                    next_stmt += 1;
                    match &code.stmts[sid.0 as usize] {
                        CompiledStmt::Placeholder => unreachable!("placeholder stmt"),
                        CompiledStmt::FuncsRun { entries } => {
                            self.eval_funcs_run(entries)?;
                            if self.heap.should_gc_with_vats(self.vats) {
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
                            let stamped_stmt = self.stamp(stmt_span);
                            let eval_guard = match guard {
                                Some(g) => {
                                    let (gv, gspan) = self
                                        .eval_guard_ref(g)
                                        .map_err(|e| attach_span_stamped(e, &stamped_stmt))?;
                                    Some((gv, span_or(&gspan, &stamped_stmt).clone()))
                                }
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
                                stmt_span: stamped_stmt,
                            });
                            return Ok(VmAction::Eval(*value));
                        }
                        CompiledStmt::Let {
                            slot,
                            boxed,
                            guard,
                            value: None,
                            stmt_span,
                            ..
                        } => {
                            let stamped_stmt = self.stamp(stmt_span);
                            let eval_guard = match guard {
                                Some(g) => {
                                    let (gv, gspan) = self
                                        .eval_guard_ref(g)
                                        .map_err(|e| attach_span_stamped(e, &stamped_stmt))?;
                                    Some((gv, span_or(&gspan, &stamped_stmt).clone()))
                                }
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
                            let stamped_stmt = self.stamp(stmt_span);
                            let eval_guard = match guard {
                                Some(g) => {
                                    let (gv, gspan) = self
                                        .eval_guard_ref(g)
                                        .map_err(|e| attach_span_stamped(e, &stamped_stmt))?;
                                    Some((gv, span_or(&gspan, &stamped_stmt).clone()))
                                }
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
                                stmt_span: stamped_stmt,
                            });
                            return Ok(VmAction::Eval(*init));
                        }
                        CompiledStmt::Assign {
                            target,
                            name,
                            optional,
                            target_opt,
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
                            self.cont_stack.push(Cont::Block {
                                stmts_expr,
                                next_stmt,
                            });
                            self.cont_stack.push(Cont::Assign {
                                target: *target,
                                name: name.clone(),
                                optional: *optional,
                                target_opt: *target_opt,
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
            Cont::Loop { expr_id, body } => {
                self.maybe_collect_gc(None);
                self.cont_stack.push(Cont::Loop { expr_id, body });
                Ok(VmAction::Eval(body))
            }
            Cont::TryCatch { .. } | Cont::TrySpan { .. } | Cont::SpanWrap(_) => {
                Ok(VmAction::Value(val))
            }
            Cont::TryFinally {
                try_expr_id,
                finally_block,
            } => {
                self.cont_stack.push(Cont::FinallyResume {
                    try_expr_id,
                    pending: FinallyPending::Normal(val),
                });
                Ok(VmAction::Eval(finally_block))
            }
            Cont::FinallyResume { pending, .. } => match pending {
                FinallyPending::Normal(v) => Ok(VmAction::Value(v)),
                FinallyPending::Unwind(reason) => self.unwind(reason),
            },
            Cont::ThrowProblem {
                keywords,
                problem_span,
                span,
            } => {
                let pv = require_val(
                    val,
                    "the problem of a `throw`",
                    span_or(&problem_span, &span),
                )?;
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
                        .with_span(problem_span)
                        .with_span(span),
                    ));
                }
                if let Some((kw_expr, kw_span)) = keywords {
                    self.cont_stack.push(Cont::ThrowKeywords {
                        problem: pv,
                        kw_span,
                        span,
                    });
                    return Ok(VmAction::Eval(kw_expr));
                }
                let stack = ErrorStack::Raw(self.capture_stack(Some(span), Vec::new()));
                let err_obj = self.make_error_object(pv, None, stack);
                self.unwind(UnwindReason::Error(err_obj))
            }
            Cont::ThrowKeywords {
                problem,
                kw_span,
                span,
            } => {
                let kw_val = require_val(
                    val,
                    "the keyword arguments of a `throw`",
                    span_or(&kw_span, &span),
                )?;
                if !matches!(
                    kw_val,
                    RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_)
                ) {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::PartWrongClass {
                            part: Wtf8String::from("keyword arguments"),
                            expected: vec![Wtf8String::from("Record")],
                            class_name: Wtf8String::from(kw_val.class_name().as_ref()),
                        })
                        .with_span(kw_span)
                        .with_span(span),
                    ));
                }
                let collected = record_map(&kw_val);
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
                span,
            } => {
                if val.is_none() && !optional {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the value of a `break` or `return`"),
                        })
                        .with_span(expr_span)
                        .with_span(span),
                    ));
                }
                self.unwind(UnwindReason::LocalBreak { target_block, val })
            }
            Cont::BlockResult {
                block_expr_id,
                optional,
                expr_span,
            } => {
                if val.is_none() && !optional {
                    let block_span = match &self.frame().code.exprs[block_expr_id.0 as usize] {
                        CompiledExpr::Block { span, .. } => self.stamp(span),
                        _ => Span::default(),
                    };
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the result of this block"),
                        })
                        .with_span(expr_span)
                        .with_span(block_span),
                    ));
                }
                Ok(VmAction::Value(val))
            }
            Cont::Const {
                slot,
                optional,
                guard,
                value_span,
                stmt_span,
            } => {
                if val.is_none() && !optional {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the value of a `const`"),
                        })
                        .with_span(value_span)
                        .with_span(stmt_span),
                    ));
                }
                if let (Some((gv, gspan)), Some(v)) = (guard, val.clone()) {
                    return self.begin_guard_check(
                        gv,
                        v,
                        span_or(&gspan, &stmt_span).clone(),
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
                stmt_span,
            } => {
                if val.is_none() && !optional {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the value of a `let`"),
                        })
                        .with_span(value_span)
                        .with_span(stmt_span),
                    ));
                }
                if let (Some((gv, gspan)), Some(v)) = (guard.clone(), val.clone()) {
                    return self.begin_guard_check(
                        gv,
                        v,
                        span_or(&gspan, &stmt_span).clone(),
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
                optional,
                target_opt,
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
                if val.is_none() {
                    if !optional {
                        return Err(EvalError::Runtime(
                            problem_err(Problem::VoidUsed {
                                use_desc: Wtf8String::from(void_desc),
                            })
                            .with_span(value_span)
                            .with_span(stmt_span),
                        ));
                    }
                    if !target_opt {
                        return Err(EvalError::Runtime(
                            problem_err(Problem::VoidUsed {
                                use_desc: Wtf8String::from(
                                    "the value of a variable not declared with `?`",
                                ),
                            })
                            .with_span(value_span)
                            .with_span(stmt_span),
                        ));
                    }
                }
                self.finish_assign_store(target, name, val, stmt_span, guard_mode)
            }
            Cont::GuardCheckAfter { after } => self.finish_guard_after(after),
            Cont::GuardEval(ge) => self.resume_guard_eval(*ge, val),
            Cont::CoercionAfterTargetInstanceOf {
                val: orig_val,
                target_fwd,
                err_span,
            } => {
                if matches!(val, Some(RuntimeValue::Data(Value::Boolean(true)))) {
                    return Ok(VmAction::Value(Some(orig_val)));
                }
                self.start_coercion_after_instanceof(
                    orig_val,
                    CoercionTarget::Forwarder(target_fwd),
                    err_span,
                )
            }
            Cont::CoercionAfterOpAs {
                val: orig_val,
                target,
                err_span,
            } => match val {
                None => self.start_coercion_from(orig_val, target, err_span),
                Some(res) => self.verify_coercion_result(res, "op as", target, err_span),
            },
            Cont::CoercionAfterOpAsFrom {
                from_class_name,
                target,
                err_span,
            } => match val {
                None => Err(self.with_builtin_frame(
                    EvalError::Runtime(
                        problem_err(Problem::NotConvertible {
                            class_name: from_class_name,
                            to_class_name: target.target_name(),
                        })
                        .with_span(err_span),
                    ),
                    "infix as",
                    "core:base",
                )),
                Some(res) => self.verify_coercion_result(res, "op as from", target, err_span),
            },
            Cont::CoercionVerifyInstanceOf {
                ans,
                method_name,
                target_name,
                err_span,
            } => {
                if matches!(val, Some(RuntimeValue::Data(Value::Boolean(true)))) {
                    return Ok(VmAction::Value(Some(ans)));
                }
                Err(self.with_builtin_frame(
                    EvalError::Runtime(
                        problem_err(Problem::AsWrongResult {
                            method_name: Wtf8String::from(method_name),
                            to_class_name: target_name,
                            class_name: ans.class_name_wtf8(),
                        })
                        .with_span(err_span),
                    ),
                    "infix as",
                    "core:base",
                ))
            }
            Cont::VatCall {
                caller_vat,
                callee_vat,
                callee_call_base,
                ..
            } => {
                self.call_stack.truncate(callee_call_base);
                self.current_vat = caller_vat;
                if self.vats.is_ended(caller_vat) {
                    return self.unwind_ended_vat(None);
                }
                let crossed = val.map(|v| cross_value(&v, callee_vat, caller_vat, self.vats, None));
                Ok(VmAction::Value(crossed))
            }
            Cont::VatMakeModule(st) => {
                self.call_stack.truncate(st.saved_call_base);
                let rec = val.expect("module exports record result is never void");
                if let Err(err) =
                    finish_system_module_eval(&st.pending, rec, self.vats, st.state.child_id)
                {
                    abort_vat_make(st.state.child_id, self.vats, self.heap);
                    self.current_vat = st.state.caller_vat;
                    let make_name = Wtf8String::from("make");
                    return Err(self.finish_builtin_call_err(
                        err,
                        &st.call_span,
                        &make_name,
                        "core:base",
                        false,
                        &st.call_built_ins,
                    ));
                }
                self.continue_vat_make(
                    st.state,
                    st.saved_call_base,
                    st.call_span,
                    st.call_built_ins,
                )
            }
            Cont::VatMakeInit(st) => {
                self.call_stack.truncate(st.saved_call_base);
                self.current_vat = st.state.caller_vat;
                let init_fn =
                    val.expect("desugared VatProgram body always evaluates to init Function");
                let vat_obj = finish_vat_make_init(st.state, init_fn, self.vats);
                Ok(VmAction::Value(Some(RuntimeValue::Vat(vat_obj))))
            }
            Cont::SubcallSentinel { .. } => Ok(VmAction::SubcallReturn(val)),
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
                span,
            } => self.eval_static_ref_target(val, &name, stands_in, this_val, span),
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
                if let RuntimeValue::Forwarder(ref fwd) = v {
                    return self.start_forwarder_call(
                        fwd.clone(),
                        Wtf8String::from(op_name),
                        Vec::new(),
                        BTreeMap::new(),
                        span,
                        CallBuiltIns::none(),
                    );
                }
                let out = eval_unary(op, &v).map_err(|e| {
                    let is_missing = is_missing_method_problem(&e, false, Some(op_name));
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
                let lv = require_val(val, "a method argument", span_or(&left_span, &span))?;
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
                let rv = require_val(val, "a method argument", span_or(&right_span, &span))?;
                let infix_name = binary_op_infix_name(op);
                if op == BinaryOp::As {
                    match &rv {
                        RuntimeValue::Class(target_cls) => {
                            return self.start_coercion(
                                left_val,
                                CoercionTarget::Class(target_cls.clone()),
                                span,
                            );
                        }
                        RuntimeValue::Forwarder(target_fwd) => {
                            return self.start_coercion(
                                left_val,
                                CoercionTarget::Forwarder(target_fwd.clone()),
                                span,
                            );
                        }
                        _ => {
                            let out = eval_as(&left_val, &rv).map_err(|e| {
                                self.with_builtin_frame(
                                    EvalError::Runtime(e.with_span(span)),
                                    "infix as",
                                    "core:base",
                                )
                            })?;
                            return Ok(VmAction::Value(Some(out)));
                        }
                    }
                }
                if op == BinaryOp::InstanceOf
                    && let RuntimeValue::Forwarder(ref target_fwd) = rv
                {
                    return self.start_forwarder_call(
                        target_fwd.clone(),
                        Wtf8String::from("op instanceof from"),
                        vec![left_val],
                        BTreeMap::new(),
                        span,
                        CallBuiltIns::single("infix instanceof", "core:base"),
                    );
                }
                if let RuntimeValue::Forwarder(ref fwd) = left_val
                    && let Some(op_name) = binary_op_method_name(op)
                {
                    return self.start_forwarder_call(
                        fwd.clone(),
                        Wtf8String::from(op_name),
                        vec![rv],
                        BTreeMap::new(),
                        span,
                        CallBuiltIns::single(infix_name, "core:base"),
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
                span,
            } => {
                let b = require_bool(val, "if test", "an if test", span_or(&left_span, &span))?;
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
                self.cont_stack
                    .push(Cont::LogicalRight { right_span, span });
                Ok(VmAction::Eval(right))
            }
            Cont::LogicalRight { right_span, span } => {
                let b = require_bool(val, "if test", "an if test", span_or(&right_span, &span))?;
                Ok(VmAction::Value(Some(RuntimeValue::Data(Value::Boolean(b)))))
            }
            Cont::VoidWrangler { expr_id, next_idx } => {
                let code = Rc::clone(&self.frame().code);
                let CompiledExpr::VoidWrangler { operands, span } = &code.exprs[expr_id.0 as usize]
                else {
                    unreachable!();
                };
                if val.is_some() || next_idx >= operands.len() {
                    return Ok(VmAction::Value(val));
                }
                let next_expr = operands[next_idx];
                if next_idx + 1 < operands.len() || span_non_empty(span) {
                    self.cont_stack.push(Cont::VoidWrangler {
                        expr_id,
                        next_idx: next_idx + 1,
                    });
                }
                Ok(VmAction::Eval(next_expr))
            }
            Cont::IsPresent { .. } => Ok(VmAction::Value(Some(RuntimeValue::Data(
                Value::Boolean(val.is_some()),
            )))),
            Cont::IsVoid { .. } => Ok(VmAction::Value(Some(RuntimeValue::Data(Value::Boolean(
                val.is_none(),
            ))))),
            Cont::IfTest {
                if_expr_id,
                test_span,
                then_branch,
                else_branch,
                span,
            } => {
                let cond = require_bool(val, "if test", "an if test", span_or(&test_span, &span))?;
                if cond {
                    if span_non_empty(&span) {
                        self.cont_stack.push(Cont::IfBranch { if_expr_id });
                    }
                    Ok(VmAction::Eval(then_branch))
                } else if let Some(eb) = else_branch {
                    if span_non_empty(&span) {
                        self.cont_stack.push(Cont::IfBranch { if_expr_id });
                    }
                    Ok(VmAction::Eval(eb))
                } else {
                    Ok(VmAction::Value(None))
                }
            }
            Cont::IfBranch { .. } => Ok(VmAction::Value(val)),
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
                if let RuntimeValue::Forwarder(ref fwd) = recv
                    && !matches!(name.as_str(), Some("class" | "iota"))
                {
                    let mut get_buf = Wtf8Buf::new();
                    get_buf.push_str("get ");
                    get_buf.push_wtf8(&name);
                    let get_name = get_buf.into_string();
                    return self.start_forwarder_call(
                        fwd.clone(),
                        get_name,
                        Vec::new(),
                        BTreeMap::new(),
                        span,
                        CallBuiltIns::none(),
                    );
                }
                if let RuntimeValue::Vat(ref vh) = recv
                    && matches!(name.as_str(), Some("children" | "ended" | "endReason"))
                {
                    let out = self.eval_vat_getter(vh, &name);
                    return Ok(VmAction::Value(out));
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
            Cont::CallArgs {
                expr_id,
                receiver,
                kind,
                next_idx,
                wait,
                mut acc,
                span,
            } => {
                let is_msg_lit = matches!(kind, CallKind::MessageLiteral { .. });
                match wait {
                    CallArgWait::Pos(arg_span) => {
                        let arg_use = match &kind {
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
                            CallKind::MessageLiteral { .. } => "a message argument",
                        };
                        let err_sp = if is_msg_lit {
                            &arg_span
                        } else {
                            span_or(&arg_span, &span)
                        };
                        let v = require_val(val, arg_use, err_sp)?;
                        acc.pos_vals.push(v);
                    }
                    CallArgWait::Kw { key, val_span } => {
                        let err_sp = if is_msg_lit {
                            &val_span
                        } else {
                            span_or(&val_span, &span)
                        };
                        let v = require_val(val, "a keyword argument", err_sp)?;
                        acc.kw_vals.insert(key, v);
                    }
                }
                self.advance_call_args(expr_id, receiver, kind, next_idx, acc, span)
            }
            Cont::ApplyPartsTarget {
                name,
                args,
                args_span,
                keywords,
                is_outermost,
                span,
            } => {
                let recv = require_val(val, receiver_use_desc(Some(&name)), &span)?;
                self.cont_stack.push(Cont::ApplyPartsArgs {
                    receiver: ApplyReceiver::Value(recv),
                    name,
                    args_span,
                    keywords,
                    is_outermost,
                    span,
                });
                Ok(VmAction::Eval(args))
            }
            Cont::ApplyPartsArgs {
                receiver,
                name,
                args_span,
                keywords,
                is_outermost,
                span,
            } => {
                let args_val =
                    require_val(val, args_use_desc(&name, false), span_or(&args_span, &span))?;
                if let Some((kw_expr, kw_span)) = keywords {
                    self.cont_stack.push(Cont::ApplyPartsKeywords {
                        receiver,
                        name,
                        args_val,
                        args_span,
                        kw_span,
                        is_outermost,
                        span,
                    });
                    return Ok(VmAction::Eval(kw_expr));
                }
                self.finish_apply_parts(
                    receiver,
                    name,
                    args_val,
                    args_span,
                    None,
                    is_outermost,
                    span,
                )
            }
            Cont::ApplyPartsKeywords {
                receiver,
                name,
                args_val,
                args_span,
                kw_span,
                is_outermost,
                span,
            } => {
                let kw_val =
                    require_val(val, args_use_desc(&name, true), span_or(&kw_span, &span))?;
                if !matches!(
                    kw_val,
                    RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_)
                ) {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::PartWrongClass {
                            part: Wtf8String::from("keyword arguments"),
                            expected: vec![Wtf8String::from("Record")],
                            class_name: Wtf8String::from(kw_val.class_name().as_ref()),
                        })
                        .with_span(kw_span)
                        .with_span(span),
                    ));
                }
                let kw_map = record_map(&kw_val);
                self.finish_apply_parts(
                    receiver,
                    name,
                    args_val,
                    args_span,
                    Some(kw_map),
                    is_outermost,
                    span,
                )
            }
            Cont::ApplyMessageTarget {
                message,
                message_span,
                span,
            } => {
                let recv = require_val(val, "the receiver of an applied message", &span)?;
                self.cont_stack.push(Cont::ApplyMessageMsg {
                    receiver: ApplyReceiver::Value(recv),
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
                let msg_val =
                    require_val(val, "a message to apply", span_or(&message_span, &span))?;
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
                            .with_span(message_span)
                            .with_span(span),
                        ));
                    }
                };
                match receiver {
                    ApplyReceiver::Value(recv) => {
                        self.dispatch_call(recv, Some(msg_name), pos_args, keywords, span)
                    }
                    ApplyReceiver::Super {
                        this_val,
                        class_handle,
                    } => self.dispatch_super_method(
                        this_val,
                        class_handle,
                        msg_name,
                        pos_args,
                        keywords,
                        span,
                    ),
                    ApplyReceiver::SuperConstruct => {
                        unreachable!("ApplyMessage never targets SuperConstruct");
                    }
                }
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
                let kv = require_val(val, "a bracket key", span_or(&key_span, &span))?;
                if let RuntimeValue::UserObject(ref oh) = receiver {
                    return self.dispatch_user_object_op(oh.clone(), "op []", vec![kv], span);
                }
                if let RuntimeValue::Class(ClassObject::UserClass(ref uh)) = receiver {
                    return self.dispatch_user_class_op(uh.clone(), "op []", vec![kv], span);
                }
                if let RuntimeValue::Forwarder(ref fwd) = receiver {
                    return self.start_forwarder_call(
                        fwd.clone(),
                        Wtf8String::from("op []"),
                        vec![kv],
                        BTreeMap::new(),
                        span,
                        CallBuiltIns::none(),
                    );
                }
                let out = eval_index(&receiver, &kv).map_err(|e| {
                    let is_missing = is_missing_method_problem(&e, false, Some("op []"));
                    let err = EvalError::Runtime(e.with_span(span));
                    if is_missing {
                        err
                    } else {
                        self.with_builtin_frame(err, "op []", "core:base")
                    }
                })?;
                Ok(VmAction::Value(out))
            }
            Cont::Return {
                optional,
                expr_span,
                span,
            } => {
                if val.is_none() && !optional {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the value of a `break` or `return`"),
                        })
                        .with_span(expr_span)
                        .with_span(span),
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
            Cont::Interpolate(state) => self.resume_interpolate(state, val),
            Cont::RecordChain(mut state) => {
                let v = require_val(
                    val,
                    "a method argument",
                    span_or(&state.arg_span, &state.call_span),
                )?;
                state.cur_args.push(v);
                self.advance_record_chain(state)
            }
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
            AssignTarget::NotAVariable => {
                return Err(EvalError::Runtime(
                    problem_err(Problem::NotAVariable {
                        reference: Wtf8String::from(flan_parse::reference_text_of(&name)),
                    })
                    .with_span(stmt_span),
                ));
            }
            AssignTarget::Unbound => {
                return Err(EvalError::Runtime(
                    problem_err(Problem::UnboundVariable {
                        reference: Wtf8String::from(flan_parse::reference_text_of(&name)),
                        span: Some(stmt_span.clone()),
                    })
                    .with_span(stmt_span),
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
                        span_or(&check_span, &stmt_span).clone(),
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
                        span_or(&check_span, &stmt_span).clone(),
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

    #[allow(clippy::too_many_arguments)]
    fn finish_apply_parts(
        &mut self,
        receiver: ApplyReceiver,
        name: Wtf8String,
        args_val: RuntimeValue,
        args_span: Span,
        kw_map: Option<BTreeMap<Wtf8String, RuntimeValue>>,
        is_outermost: bool,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        if !matches!(
            args_val,
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)
        ) {
            return Err(EvalError::Runtime(
                problem_err(Problem::PartWrongClass {
                    part: Wtf8String::from("arguments"),
                    expected: vec![Wtf8String::from("Array")],
                    class_name: Wtf8String::from(args_val.class_name().as_ref()),
                })
                .with_span(args_span)
                .with_span(span),
            ));
        }
        let pos_args = extract_dense_array_args(&args_val)
            .map_err(|e| EvalError::Runtime(e.with_span(args_span).with_span(span.clone())))?;
        let keywords = kw_map.unwrap_or_default();
        match receiver {
            ApplyReceiver::SuperConstruct => self.eval_super_construct(pos_args, keywords, span),
            ApplyReceiver::Super {
                this_val,
                class_handle,
            } => self.dispatch_super_method(this_val, class_handle, name, pos_args, keywords, span),
            ApplyReceiver::Value(recv) => {
                let built_ins = if is_outermost {
                    CallBuiltIns::outermost()
                } else {
                    CallBuiltIns::none()
                };
                self.dispatch_call_with_built_ins(
                    recv,
                    Some(name),
                    pos_args,
                    keywords,
                    span,
                    built_ins,
                )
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
        let (pos_len, kw_len) = {
            let (p, k) = call_args_of(&self.frame().code, expr_id);
            (p.len(), k.len())
        };
        if pos_len == 0 && kw_len == 0 {
            return self.finish_static_call_args(
                expr_id,
                receiver,
                kind,
                Vec::new(),
                BTreeMap::new(),
                span,
            );
        }
        let acc = Box::new(CallArgsAcc::new(pos_len));
        self.advance_call_args(expr_id, receiver, kind, 0, acc, span)
    }

    fn advance_call_args(
        &mut self,
        expr_id: ExprId,
        receiver: Option<RuntimeValue>,
        kind: CallKind,
        mut next_idx: usize,
        mut acc: Box<CallArgsAcc>,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let (pos_args, kw_args) = call_args_of(&code, expr_id);
        while next_idx < pos_args.len() {
            let (eid, ref arg_span) = pos_args[next_idx];
            next_idx += 1;
            if let CompiledExpr::Literal(cidx) = code.exprs[eid.0 as usize] {
                acc.pos_vals.push(code.const_pool[cidx.0 as usize].clone());
                continue;
            }
            let sp = self.stamp(arg_span);
            self.cont_stack.push(Cont::CallArgs {
                expr_id,
                receiver,
                kind,
                next_idx,
                wait: CallArgWait::Pos(sp),
                acc,
                span,
            });
            return Ok(VmAction::Eval(eid));
        }

        let total = pos_args.len() + kw_args.len();
        while next_idx < total {
            let (ref key, val_eid, ref val_span) = kw_args[next_idx - pos_args.len()];
            next_idx += 1;
            if let CompiledExpr::Literal(cidx) = code.exprs[val_eid.0 as usize] {
                acc.kw_vals
                    .insert(key.clone(), code.const_pool[cidx.0 as usize].clone());
                continue;
            }
            let sp = self.stamp(val_span);
            self.cont_stack.push(Cont::CallArgs {
                expr_id,
                receiver,
                kind,
                next_idx,
                wait: CallArgWait::Kw {
                    key: key.clone(),
                    val_span: sp,
                },
                acc,
                span,
            });
            return Ok(VmAction::Eval(val_eid));
        }

        let CallArgsAcc { pos_vals, kw_vals } = *acc;
        self.finish_static_call_args(expr_id, receiver, kind, pos_vals, kw_vals, span)
    }

    fn advance_record_chain(
        &mut self,
        mut st: Box<RecordChainState>,
    ) -> Result<VmAction, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let CompiledExpr::RecordChain { ref steps, .. } = code.exprs[st.expr_id.0 as usize] else {
            unreachable!("expected CompiledExpr::RecordChain");
        };
        while st.step_idx < steps.len() {
            let step = &steps[st.step_idx];
            let (args, step_span) = match step {
                RecordChainStep::Overlay { args, span }
                | RecordChainStep::Without { args, span } => (args.as_slice(), span),
            };
            while st.arg_idx < args.len() {
                let (eid, ref arg_span) = args[st.arg_idx];
                st.arg_idx += 1;
                if let CompiledExpr::Literal(cidx) = code.exprs[eid.0 as usize] {
                    st.cur_args.push(code.const_pool[cidx.0 as usize].clone());
                    continue;
                }
                st.arg_span = self.stamp(arg_span);
                st.call_span = self.stamp(step_span);
                self.cont_stack.push(Cont::RecordChain(st));
                return Ok(VmAction::Eval(eid));
            }

            let call_span = self.stamp(step_span);
            match step {
                RecordChainStep::Overlay { .. } => {
                    let name = Wtf8String::from("overlay");
                    let acc_non_empty = st.acc.len() != 0;
                    let mut count = usize::from(acc_non_empty);
                    let mut last_non_empty_idx = None;
                    for (idx, arg) in st.cur_args.iter().enumerate() {
                        if !is_record(arg) {
                            let err = EvalError::Runtime(
                                arg_wrong_class(
                                    &name,
                                    idx + 1,
                                    &["Record"],
                                    arg.class_name().as_ref(),
                                )
                                .with_span(call_span),
                            );
                            return Err(self.with_builtin_frame(err, name, "core:base"));
                        }
                        if record_len(arg) != 0 {
                            last_non_empty_idx = Some(idx);
                            count += 1;
                        }
                    }
                    if count == 0 || (count == 1 && acc_non_empty) {
                        // Nothing to change; preserve identity.
                    } else if count == 1 {
                        let idx = last_non_empty_idx.expect("one non-empty arg");
                        st.acc = RecordChainAcc::Borrowed(st.cur_args.swap_remove(idx));
                    } else {
                        let map = st.acc.make_owned();
                        for arg in st.cur_args.drain(..) {
                            if record_len(&arg) != 0 {
                                record_extend_into(map, &arg);
                            }
                        }
                    }
                }
                RecordChainStep::Without { .. } => {
                    let name = Wtf8String::from("without");
                    let mut keys = Vec::new();
                    for (idx, arg) in st.cur_args.iter().enumerate() {
                        let key = match expect_key_class(&name, idx + 1, arg) {
                            Ok(k) => k,
                            Err(e) => {
                                let err = EvalError::Runtime(e.with_span(call_span));
                                return Err(self.with_builtin_frame(err, name, "core:base"));
                            }
                        };
                        if st.acc.contains_key(&key) {
                            keys.push(key);
                        }
                    }
                    if !keys.is_empty() {
                        let map = st.acc.make_owned();
                        for key in keys {
                            map.remove(&key);
                        }
                    }
                }
            }
            st.cur_args.clear();
            st.step_idx += 1;
            st.arg_idx = 0;
        }
        let val = st.acc.into_value()?;
        Ok(VmAction::Value(Some(val)))
    }

    fn finish_static_call_args(
        &mut self,
        expr_id: ExprId,
        receiver: Option<RuntimeValue>,
        kind: CallKind,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        let is_outermost = self.frame().code.outermost_call == Some(expr_id);
        match kind {
            CallKind::MessageLiteral { msg_name } => {
                let mut builder = RuntimeArrayBuilder::new();
                for v in pos_args {
                    builder
                        .push(v)
                        .map_err(|e| EvalError::Runtime(e.with_span(span.clone())))?;
                }
                let args_val = builder
                    .finish()
                    .map_err(|e| EvalError::Runtime(e.with_span(span.clone())))?;
                let kw_opt = if keywords.is_empty() {
                    None
                } else {
                    Some(
                        RuntimeValue::from_record_map(keywords)
                            .map_err(|e| EvalError::Runtime(e.with_span(span.clone())))?,
                    )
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
            CallKind::SuperConstruct => self.eval_super_construct(pos_args, keywords, span),
            CallKind::SuperMethod { class_handle, name } => self.dispatch_super_method(
                receiver.expect("SuperMethod receiver"),
                class_handle,
                name,
                pos_args,
                keywords,
                span,
            ),
            CallKind::Direct => {
                let built_ins = if is_outermost {
                    CallBuiltIns::outermost()
                } else {
                    CallBuiltIns::none()
                };
                self.dispatch_call_with_built_ins(
                    receiver.expect("call receiver"),
                    None,
                    pos_args,
                    keywords,
                    span,
                    built_ins,
                )
            }
            CallKind::Method { name, .. } => {
                let built_ins = if is_outermost {
                    CallBuiltIns::outermost()
                } else {
                    CallBuiltIns::none()
                };
                self.dispatch_call_with_built_ins(
                    receiver.expect("call receiver"),
                    Some(name),
                    pos_args,
                    keywords,
                    span,
                    built_ins,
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
        if is_function_call && let RuntimeValue::HostFn(ref hf) = recv {
            let fn_name = hf.name().clone();
            let arity = hf.arity();
            check_positional_count(&fn_name, arity, Some(arity), pos_args.len()).map_err(|e| {
                self.settle_err_built_ins(built_ins.for_call.clone());
                EvalError::Runtime(e.with_span(span.clone()))
            })?;
            check_no_keywords(&fn_name, &keywords).map_err(|e| {
                self.settle_err_built_ins(built_ins.for_call.clone());
                EvalError::Runtime(e.with_span(span.clone()))
            })?;
            let mut ctx = crate::runtime_value::HostFnContext::new(self.vats);
            return match hf.invoke(&pos_args, &mut ctx) {
                Ok(val) => Ok(VmAction::Value(val)),
                Err(EvalError::Runtime(re)) => {
                    let err_with_span = if re.is_self_located() {
                        re
                    } else {
                        re.with_span(span.clone())
                    };
                    Err(self.finish_builtin_call_err(
                        EvalError::Runtime(err_with_span),
                        &span,
                        &fn_name,
                        "core:base",
                        false,
                        &built_ins,
                    ))
                }
                Err(other) => Err(other),
            };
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
                let current_vat = self.current_vat;
                let vat = self.vats.get_mut(current_vat).expect("active vat present");
                crate::guards::call_guard_constructor(
                    bf,
                    &pos_args,
                    &keywords,
                    self.heap,
                    current_vat,
                    &mut || {
                        if is_internal {
                            system_iotas::INTERNAL_ID
                        } else {
                            vat.alloc_iota_id()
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

        if let RuntimeValue::Forwarder(ref fwd) = recv {
            let call_name = method_name.unwrap_or_else(|| Wtf8String::from("op ()"));
            let is_universal = matches!(
                call_name.as_str(),
                Some(
                    "get class" | "get iota" | "hash" | "op :==:" | "op :<=>:" | "op ==" | "op <=>"
                )
            );
            if !is_universal {
                return self.start_forwarder_call(
                    fwd.clone(),
                    call_name,
                    pos_args,
                    keywords,
                    span,
                    built_ins,
                );
            }
            let current_vat = self.current_vat;
            let next_iota_id = &mut self
                .vats
                .get_mut(current_vat)
                .expect("active vat present")
                .next_iota_id;
            let out = eval_method_call(
                &recv,
                &call_name,
                &pos_args,
                &keywords,
                current_vat,
                next_iota_id,
                self.heap,
                self.interrupt,
            )
            .map_err(|e| {
                self.finish_builtin_call_err(e, &span, &call_name, "core:base", false, &built_ins)
            })?;
            return Ok(VmAction::Value(out));
        }

        if let RuntimeValue::Vats(ref vh) = recv
            && method_name.as_ref().and_then(|n| n.as_str()) == Some("make")
        {
            let make_name = Wtf8String::from("make");
            check_positional_count(&make_name, 1, Some(1), pos_args.len()).map_err(|e| {
                self.settle_err_built_ins(built_ins.for_call.clone());
                EvalError::Runtime(e.with_span(span.clone()))
            })?;
            check_allowed_keywords(&make_name, &keywords, &["grant"]).map_err(|e| {
                self.settle_err_built_ins(built_ins.for_call.clone());
                EvalError::Runtime(e.with_span(span.clone()))
            })?;
            let grant_val = keywords.get(&Wtf8String::from("grant"));
            return self.start_vat_make(vh.clone(), &pos_args[0], grant_val, span, built_ins);
        }

        if let RuntimeValue::Vat(ref vh) = recv
            && let Some(ref mname) = method_name
        {
            match mname.as_str() {
                Some("init") => {
                    return self.start_vat_init(vh.clone(), pos_args, keywords, span, built_ins);
                }
                Some("end") => {
                    check_positional_count(mname, 0, Some(0), pos_args.len()).map_err(|e| {
                        self.settle_err_built_ins(built_ins.for_call.clone());
                        EvalError::Runtime(e.with_span(span.clone()))
                    })?;
                    check_no_keywords(mname, &keywords).map_err(|e| {
                        self.settle_err_built_ins(built_ins.for_call.clone());
                        EvalError::Runtime(e.with_span(span.clone()))
                    })?;
                    end_vat_tree(
                        self.vats,
                        self.heap,
                        vh.target_vat(),
                        VatEnding::new(Problem::EndedByController {}, Vec::new()),
                    );
                    if self.vats.is_ended(self.current_vat) {
                        return self.unwind_ended_vat(None);
                    }
                    return Ok(VmAction::Value(None));
                }
                Some("reap") => {
                    check_positional_count(mname, 1, Some(1), pos_args.len()).map_err(|e| {
                        self.settle_err_built_ins(built_ins.for_call.clone());
                        EvalError::Runtime(e.with_span(span.clone()))
                    })?;
                    check_no_keywords(mname, &keywords).map_err(|e| {
                        self.settle_err_built_ins(built_ins.for_call.clone());
                        EvalError::Runtime(e.with_span(span.clone()))
                    })?;
                    self.eval_vat_reap(vh, &pos_args[0]).map_err(|e| {
                        self.finish_builtin_call_err(
                            e,
                            &span,
                            mname,
                            "core:base",
                            false,
                            &built_ins,
                        )
                    })?;
                    return Ok(VmAction::Value(None));
                }
                Some("get children" | "get ended" | "get endReason") => {
                    check_positional_count(mname, 0, Some(0), pos_args.len()).map_err(|e| {
                        self.settle_err_built_ins(built_ins.for_call.clone());
                        EvalError::Runtime(e.with_span(span.clone()))
                    })?;
                    check_no_keywords(mname, &keywords).map_err(|e| {
                        self.settle_err_built_ins(built_ins.for_call.clone());
                        EvalError::Runtime(e.with_span(span.clone()))
                    })?;
                    let getter = Wtf8String::from(
                        mname
                            .as_str()
                            .expect("checked")
                            .strip_prefix("get ")
                            .expect("checked"),
                    );
                    let out = self.eval_vat_getter(vh, &getter);
                    return Ok(VmAction::Value(out));
                }
                _ => {}
            }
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
                return Err(EvalError::Exit(code));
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
                let at_vat_boundary =
                    !span_non_empty(&span) && self.call_stack.len() == self.active_vat_call_base();
                let mode = GuardCallMode::Direct {
                    method_name: name.clone(),
                    at_vat_boundary,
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
                if rest == "as" {
                    match &pos_args[1] {
                        RuntimeValue::Class(target_cls) => {
                            return self.start_coercion(
                                pos_args[0].clone(),
                                CoercionTarget::Class(target_cls.clone()),
                                span,
                            );
                        }
                        RuntimeValue::Forwarder(target_fwd) => {
                            return self.start_coercion(
                                pos_args[0].clone(),
                                CoercionTarget::Forwarder(target_fwd.clone()),
                                span,
                            );
                        }
                        _ => {}
                    }
                }
                if rest == "instanceof"
                    && let RuntimeValue::Forwarder(ref target_fwd) = pos_args[1]
                {
                    return self.start_forwarder_call(
                        target_fwd.clone(),
                        Wtf8String::from("op instanceof from"),
                        vec![pos_args[0].clone()],
                        BTreeMap::new(),
                        span,
                        CallBuiltIns::single("infix instanceof", "core:base"),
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
                    if let RuntimeValue::Forwarder(ref fwd) = pos_args[0] {
                        return self.start_forwarder_call(
                            fwd.clone(),
                            Wtf8String::from(op_name),
                            vec![pos_args[1].clone()],
                            BTreeMap::new(),
                            span,
                            CallBuiltIns::single(infix_name, "core:base"),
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

            // Built-in `DataFormat.readToEnd(fwd)` over a `Forwarder` stream.
            if let RuntimeValue::DataFormat(df) = recv
                && name.as_str() == Some("readToEnd")
                && matches!(
                    df,
                    DataFormatKind::FlanCode
                        | DataFormatKind::Fval1
                        | DataFormatKind::Fvj1
                        | DataFormatKind::Json
                        | DataFormatKind::Jsonc
                        | DataFormatKind::String
                )
                && pos_args.len() == 1
                && keywords.is_empty()
                && let RuntimeValue::Forwarder(ref fwd) = pos_args[0]
            {
                return self.eval_forwarder_read_to_end(df, fwd.clone(), &name, span, &built_ins);
            }

            // Built-in `FormatReader.read()` over a `Forwarder` stream.
            if let RuntimeValue::FormatReader(ref reader) = recv
                && name.as_str() == Some("read")
                && pos_args.is_empty()
                && keywords.is_empty()
                && reader.is_forwarder()
            {
                return self.eval_forwarder_format_reader_read(
                    reader.clone(),
                    &name,
                    span,
                    &built_ins,
                );
            }

            let is_intrinsics = matches!(recv, RuntimeValue::Intrinsics { .. });
            let current_vat = self.current_vat;
            let next_iota_id = &mut self
                .vats
                .get_mut(current_vat)
                .expect("active vat present")
                .next_iota_id;
            let out = eval_method_call(
                &recv,
                &name,
                &pos_args,
                &keywords,
                current_vat,
                next_iota_id,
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
    // Templates (`intrinsics.interpolate`)
    // -----------------------------------------------------------------------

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

        self.start_interpolate(cooked, holes, call_span)
    }

    fn start_interpolate(
        &mut self,
        cooked_pieces: Vec<Wtf8String>,
        holes: Vec<RuntimeValue>,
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

            if state.hole_idx >= state.holes.len() {
                return Ok(VmAction::Value(Some(RuntimeValue::Data(Value::String(
                    state.result.into_string(),
                )))));
            }

            let hole_number = state.hole_idx + 1;
            let call_span = state.call_span.clone();
            let hv = &state.holes[state.hole_idx];
            let parsed = parse_hole(hv, hole_number, &call_span, self.heap)
                .map_err(|e| self.with_builtin_frame(e, "interpolate", "core:base"))?;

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
        let per_vat_depth = self
            .call_stack
            .iter()
            .filter(|f| f.vat_id == self.current_vat)
            .count();
        if per_vat_depth >= MAX_CALL_DEPTH || self.call_stack.len() >= MAX_TOTAL_CALL_DEPTH {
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
                is_outermost: built_ins.is_outermost,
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
            let bh = self.heap.alloc_breaker(
                id,
                self.current_vat,
                Some(Wtf8String::from("break return")),
            );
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
            vat_id: self.current_vat,
            code: callee_code,
            func_id,
            class_env,
            method_name,
            call_site,
            is_outermost: built_ins.is_outermost,
            built_ins: built_ins.for_callee,
            ctor_call_span: Some(call_span),
            locals,
        });
        Ok(VmAction::Eval(body))
    }

    // -----------------------------------------------------------------------
    // Cross-vat calls (`Forwarder` and `Vat`)
    // -----------------------------------------------------------------------

    fn eval_vat_getter(&mut self, vh: &VatObjHandle, name: &Wtf8String) -> Option<RuntimeValue> {
        let target = vh.target_vat();
        match name.as_str() {
            Some("ended") => Some(RuntimeValue::Data(Value::Boolean(
                self.vats.is_ended(target),
            ))),
            Some("endReason") => self
                .vats
                .get(target)
                .and_then(|v| v.ending.as_ref())
                .map(|e| RuntimeValue::Data(Value::Pickle(e.end_reason().clone()))),
            Some("children") => {
                let child_ids = self
                    .vats
                    .get(target)
                    .map(|v| v.children_ids())
                    .unwrap_or_default();
                let owner_vat = vh.vat_id();
                let vat_state = self
                    .vats
                    .get_mut(owner_vat)
                    .expect("controller vat present");
                let child_handles =
                    vh.resolve_children(&child_ids, &mut || vat_state.alloc_iota_id());
                let mut builder = RuntimeArrayBuilder::new();
                for ch in child_handles {
                    builder
                        .push(RuntimeValue::Vat(ch))
                        .expect("children array fits limit");
                }
                Some(builder.finish().expect("children array fits limit"))
            }
            _ => None,
        }
    }

    fn eval_vat_reap(
        &mut self,
        parent_vh: &VatObjHandle,
        child_arg: &RuntimeValue,
    ) -> Result<(), EvalError> {
        let RuntimeValue::Vat(child_vh) = child_arg else {
            return Err(EvalError::Runtime(arg_wrong_class(
                &Wtf8String::from("reap"),
                1,
                &["Vat"],
                child_arg.class_name().as_ref(),
            )));
        };
        let parent_vat = parent_vh.target_vat();
        let child_vat = child_vh.target_vat();
        let is_child = self
            .vats
            .get(parent_vat)
            .is_some_and(|v| v.children_ids().contains(&child_vat));
        if !is_child {
            return Err(EvalError::Runtime(problem_err(Problem::NotAChildVat {})));
        }
        if !self.vats.is_ended(child_vat) {
            return Err(EvalError::Runtime(problem_err(Problem::VatNotEnded {})));
        }
        if let Some(pv) = self.vats.get(parent_vat) {
            pv.reap_child(child_vat);
        }
        parent_vh.drop_cached_child(child_vat);
        self.vats.note_weak_alloc();
        Ok(())
    }

    fn start_vat_make(
        &mut self,
        vats_handle: VatsHandle,
        program_val: &RuntimeValue,
        grant_val: Option<&RuntimeValue>,
        call_span: Span,
        call_built_ins: CallBuiltIns,
    ) -> Result<VmAction, EvalError> {
        let make_name = Wtf8String::from("make");
        let state = begin_vat_make(
            &vats_handle,
            program_val,
            grant_val,
            self.current_vat,
            false,
            self.heap,
            self.vats,
        )
        .map_err(|e| {
            self.finish_builtin_call_err(
                e,
                &call_span,
                &make_name,
                "core:base",
                false,
                &call_built_ins,
            )
        })?;
        let saved_call_base = self.call_stack.len();
        self.continue_vat_make(state, saved_call_base, call_span, call_built_ins)
    }

    fn continue_vat_make(
        &mut self,
        mut state: PendingVatMake,
        saved_call_base: usize,
        call_span: Span,
        call_built_ins: CallBuiltIns,
    ) -> Result<VmAction, EvalError> {
        let make_name = Wtf8String::from("make");
        let step = match advance_vat_make(&mut state, self.vats, self.heap) {
            Ok(step) => step,
            Err(err) => {
                self.current_vat = state.caller_vat;
                return Err(self.finish_builtin_call_err(
                    err,
                    &call_span,
                    &make_name,
                    "core:base",
                    false,
                    &call_built_ins,
                ));
            }
        };
        let child_id = state.child_id;
        match step {
            VatMakeStep::EvalModule(pending) => {
                let code = Rc::clone(&pending.code);
                let root_expr = code.root_expr;
                let frame_size = code.root_frame_size as usize;
                self.cont_stack
                    .push(Cont::VatMakeModule(Box::new(VatMakeModuleCont {
                        state,
                        pending,
                        saved_call_base,
                        call_span,
                        call_built_ins,
                    })));
                self.call_stack.push(CallFrame {
                    vat_id: child_id,
                    code,
                    func_id: None,
                    class_env: None,
                    method_name: None,
                    call_site: None,
                    is_outermost: false,
                    built_ins: Vec::new(),
                    ctor_call_span: None,
                    locals: vec![LocalSlot::Val(None); frame_size],
                });
                self.current_vat = child_id;
                Ok(VmAction::Eval(root_expr))
            }
            VatMakeStep::EvalInit { code, extra_roots } => {
                let root_expr = code.root_expr;
                let frame_size = code.root_frame_size as usize;
                self.cont_stack
                    .push(Cont::VatMakeInit(Box::new(VatMakeInitCont {
                        state,
                        extra_roots,
                        saved_call_base,
                    })));
                self.call_stack.push(CallFrame {
                    vat_id: child_id,
                    code,
                    func_id: None,
                    class_env: None,
                    method_name: None,
                    call_site: None,
                    is_outermost: false,
                    built_ins: Vec::new(),
                    ctor_call_span: None,
                    locals: vec![LocalSlot::Val(None); frame_size],
                });
                self.current_vat = child_id;
                Ok(VmAction::Eval(root_expr))
            }
        }
    }

    fn start_vat_init(
        &mut self,
        vh: VatObjHandle,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_span: Span,
        built_ins: CallBuiltIns,
    ) -> Result<VmAction, EvalError> {
        let caller_vat = self.current_vat;
        let callee_vat = vh.target_vat();
        let at_vat_boundary =
            !span_non_empty(&call_span) && self.call_stack.len() == self.active_vat_call_base();
        let mut call_built_ins = built_ins.for_call.clone();
        if !at_vat_boundary && !built_ins.is_callback && !built_ins.is_checking_arg {
            call_built_ins.insert(0, RawStackFrame::built_in("init", "core:base"));
        }

        if self.vats.is_ended(caller_vat) {
            return self.unwind_ended_vat(None);
        }
        if self.vats.is_ended(callee_vat) {
            let caller_stack = self.capture_stack(Some(call_span), call_built_ins);
            let err_obj = make_vat_ended_error(caller_vat, callee_vat, self.vats, caller_stack);
            return self.unwind(UnwindReason::Error(err_obj));
        }

        // Check depth ceiling before entering child vat.
        if self.call_stack.len() >= MAX_TOTAL_CALL_DEPTH {
            return Err(EvalError::Runtime(
                problem_err(Problem::EngineFailure {
                    kind: Wtf8String::from("stackOverflow"),
                    message: None,
                })
                .ending_run(),
            ));
        }

        let init_state = self
            .vats
            .get_mut(callee_vat)
            .map(|v| std::mem::replace(&mut v.init_state, VatInitState::Started));
        let Some(VatInitState::Pending {
            declares_main,
            is_top_level,
            init_fn,
        }) = init_state
        else {
            return Err(self.finish_builtin_call_err(
                EvalError::Runtime(problem_err(Problem::VatAlreadyInitialized {})),
                &call_span,
                &Wtf8String::from("init"),
                "core:base",
                false,
                &built_ins,
            ));
        };

        // Validate arguments against `VatMains::init_error`.
        let kw_keys: Vec<Wtf8String> = keywords.keys().cloned().collect();
        if let Some(arg_err) =
            flan_parse::init_error_for_flags(declares_main, is_top_level, pos_args.len(), &kw_keys)
        {
            end_vat_tree(
                self.vats,
                self.heap,
                callee_vat,
                VatEnding::new(Problem::VatInitFailed {}, Vec::new()),
            );
            return Err(self.finish_builtin_call_err(
                EvalError::Runtime(arg_err),
                &call_span,
                &Wtf8String::from("init"),
                "core:base",
                false,
                &built_ins,
            ));
        }

        let (in_args, in_kw) = if is_top_level {
            let mut ic = InternalCrossing::default();
            cross_args(
                &pos_args,
                &keywords,
                caller_vat,
                callee_vat,
                self.vats,
                Some(&mut ic),
            )
        } else {
            cross_args(
                &pos_args, &keywords, caller_vat, callee_vat, self.vats, None,
            )
        };

        self.cont_stack.push(Cont::VatCall {
            caller_vat,
            callee_vat,
            is_init: true,
            callee_call_base: self.call_stack.len(),
            call_span,
            call_built_ins,
            caller_for_call_built_ins: Vec::new(),
            caller_is_callback: false,
            caller_is_implicit_guard: false,
        });
        self.current_vat = callee_vat;

        self.dispatch_call_with_built_ins(
            init_fn,
            None,
            in_args,
            in_kw,
            Span::default(),
            CallBuiltIns::none(),
        )
    }

    fn start_forwarder_call(
        &mut self,
        fwd: ForwarderHandle,
        method_name: Wtf8String,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_span: Span,
        built_ins: CallBuiltIns,
    ) -> Result<VmAction, EvalError> {
        let caller_vat = self.current_vat;
        let callee_vat = fwd.origin_vat();
        let at_vat_boundary =
            !span_non_empty(&call_span) && self.call_stack.len() == self.active_vat_call_base();
        let caller_for_call_built_ins = built_ins.for_call.clone();
        let mut call_built_ins = built_ins.for_call.clone();
        if !at_vat_boundary && !built_ins.is_callback && !built_ins.is_checking_arg {
            call_built_ins.insert(0, RawStackFrame::built_in(method_name.clone(), "core:base"));
        }

        if self.vats.is_ended(caller_vat) {
            return self.unwind_ended_vat(None);
        }
        if self.vats.is_ended(callee_vat) {
            let caller_stack = self.capture_stack(Some(call_span), call_built_ins);
            let err_obj = make_vat_ended_error(caller_vat, callee_vat, self.vats, caller_stack);
            return self.unwind(UnwindReason::Error(err_obj));
        }

        if self.call_stack.len() >= MAX_TOTAL_CALL_DEPTH {
            return Err(EvalError::Runtime(
                problem_err(Problem::EngineFailure {
                    kind: Wtf8String::from("stackOverflow"),
                    message: None,
                })
                .ending_run(),
            ));
        }

        let Some(origin) = self
            .vats
            .lookup_origin(callee_vat, IdentityKey::Forwarder(fwd.uid()))
            .cloned()
        else {
            let caller_stack = self.capture_stack(Some(call_span), call_built_ins);
            let err_obj = make_vat_ended_error(caller_vat, callee_vat, self.vats, caller_stack);
            return self.unwind(UnwindReason::Error(err_obj));
        };

        let (in_args, in_kw) = cross_args(
            &pos_args, &keywords, caller_vat, callee_vat, self.vats, None,
        );

        self.cont_stack.push(Cont::VatCall {
            caller_vat,
            callee_vat,
            is_init: false,
            callee_call_base: self.call_stack.len(),
            call_span,
            call_built_ins,
            caller_for_call_built_ins,
            caller_is_callback: built_ins.is_callback,
            caller_is_implicit_guard: built_ins.is_implicit_guard,
        });
        self.current_vat = callee_vat;

        let dispatch_name = if method_name.as_str() == Some("op ()") {
            None
        } else {
            Some(method_name)
        };
        self.dispatch_call_with_built_ins(
            origin,
            dispatch_name,
            in_args,
            in_kw,
            Span::default(),
            CallBuiltIns::none(),
        )
    }

    // -----------------------------------------------------------------------
    // User-defined classes, object construction, method dispatch, coercion
    // -----------------------------------------------------------------------

    fn start_coercion(
        &mut self,
        val: RuntimeValue,
        target: CoercionTarget,
        err_span: Span,
    ) -> Result<VmAction, EvalError> {
        match &target {
            CoercionTarget::Class(target_cls) => {
                if target_cls.is_instance(&val) {
                    return Ok(VmAction::Value(Some(val)));
                }
                self.start_coercion_after_instanceof(val, target, err_span)
            }
            CoercionTarget::Forwarder(target_fwd) => {
                let fwd = target_fwd.clone();
                self.cont_stack.push(Cont::CoercionAfterTargetInstanceOf {
                    val: val.clone(),
                    target_fwd: fwd.clone(),
                    err_span: err_span.clone(),
                });
                self.start_forwarder_call(
                    fwd,
                    Wtf8String::from("op instanceof from"),
                    vec![val],
                    BTreeMap::new(),
                    err_span,
                    CallBuiltIns::single("infix as", "core:base"),
                )
            }
        }
    }

    fn start_coercion_after_instanceof(
        &mut self,
        val: RuntimeValue,
        target: CoercionTarget,
        err_span: Span,
    ) -> Result<VmAction, EvalError> {
        let op_as = Wtf8String::from("op as");
        if let RuntimeValue::Forwarder(ref fwd) = val {
            let target_arg = target.to_value();
            let fwd_cloned = fwd.clone();
            self.cont_stack.push(Cont::CoercionAfterOpAs {
                val,
                target,
                err_span: err_span.clone(),
            });
            return self.start_forwarder_call(
                fwd_cloned,
                op_as,
                vec![target_arg],
                BTreeMap::new(),
                err_span,
                CallBuiltIns::single("infix as", "core:base"),
            );
        }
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
                let target_arg = target.to_value();
                let oh_cloned = oh.clone();
                self.cont_stack.push(Cont::CoercionAfterOpAs {
                    val,
                    target,
                    err_span: err_span.clone(),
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
            return self.start_coercion_from(val, target, err_span);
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
                let target_arg = target.to_value();
                let uh_cloned = uh.clone();
                self.cont_stack.push(Cont::CoercionAfterOpAs {
                    val,
                    target,
                    err_span: err_span.clone(),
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
            return self.start_coercion_from(val, target, err_span);
        }
        if matches!(
            target,
            CoercionTarget::Class(ClassObject::UserClass(_)) | CoercionTarget::Forwarder(_)
        ) {
            return self.start_coercion_from(val, target, err_span);
        }
        let target_val = target.to_value();
        let converted = eval_as(&val, &target_val).map_err(|e| {
            self.with_builtin_frame(
                EvalError::Runtime(e.with_span(err_span)),
                "infix as",
                "core:base",
            )
        })?;
        Ok(VmAction::Value(Some(converted)))
    }

    fn start_coercion_from(
        &mut self,
        val: RuntimeValue,
        target: CoercionTarget,
        err_span: Span,
    ) -> Result<VmAction, EvalError> {
        let op_as_from = Wtf8String::from("op as from");
        if let CoercionTarget::Forwarder(ref target_fwd) = target {
            let from_class_name = val.class_name_wtf8();
            let fwd_cloned = target_fwd.clone();
            self.cont_stack.push(Cont::CoercionAfterOpAsFrom {
                from_class_name,
                target,
                err_span: err_span.clone(),
            });
            return self.start_forwarder_call(
                fwd_cloned,
                op_as_from,
                vec![val],
                BTreeMap::new(),
                err_span,
                CallBuiltIns::single("infix as", "core:base"),
            );
        }
        if let CoercionTarget::Class(ClassObject::UserClass(ref target_uh)) = target {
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
            if cls.static_method_table.contains_key(&op_as_from) {
                let from_class_name = val.class_name_wtf8();
                let target_uh_cloned = target_uh.clone();
                self.cont_stack.push(Cont::CoercionAfterOpAsFrom {
                    from_class_name,
                    target,
                    err_span: err_span.clone(),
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
                    to_class_name: target.target_name(),
                })
                .with_span(err_span),
            ),
            "infix as",
            "core:base",
        ))
    }

    fn verify_coercion_result(
        &mut self,
        res: RuntimeValue,
        method_name: &'static str,
        target: CoercionTarget,
        err_span: Span,
    ) -> Result<VmAction, EvalError> {
        match target {
            CoercionTarget::Class(target_cls) => {
                if !target_cls.is_instance(&res) {
                    return Err(self.with_builtin_frame(
                        EvalError::Runtime(
                            problem_err(Problem::AsWrongResult {
                                method_name: Wtf8String::from(method_name),
                                to_class_name: target_cls.name_wtf8(),
                                class_name: res.class_name_wtf8(),
                            })
                            .with_span(err_span),
                        ),
                        "infix as",
                        "core:base",
                    ));
                }
                Ok(VmAction::Value(Some(res)))
            }
            CoercionTarget::Forwarder(target_fwd) => {
                let target_name = target_fwd
                    .iota_name()
                    .cloned()
                    .unwrap_or_else(|| Wtf8String::from("Forwarder"));
                self.cont_stack.push(Cont::CoercionVerifyInstanceOf {
                    ans: res.clone(),
                    method_name,
                    target_name,
                    err_span: err_span.clone(),
                });
                self.start_forwarder_call(
                    target_fwd,
                    Wtf8String::from("op instanceof from"),
                    vec![res],
                    BTreeMap::new(),
                    err_span,
                    CallBuiltIns::single("infix as", "core:base"),
                )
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

        let sv = require_val(
            super_val,
            "a class's superclass",
            span_or(&super_span, &class_span),
        )?;
        let RuntimeValue::Class(ref super_cls) = sv else {
            return Err(EvalError::Runtime(
                problem_err(Problem::NotAClass {
                    class_name: sv.class_name_wtf8(),
                    operator: Wtf8String::from("extends"),
                })
                .with_span(super_span)
                .with_span(class_span),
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
                        .with_span(super_span)
                        .with_span(class_span),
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
                    .with_span(super_span)
                    .with_span(class_span),
                ));
            }
            ClassObject::Metaclass(_) | ClassObject::UserMetaclass(_) => {
                return Err(EvalError::Runtime(
                    problem_err(Problem::NotExtendable {
                        class_name: super_cls.name_wtf8(),
                        sealed: None,
                    })
                    .with_span(super_span)
                    .with_span(class_span),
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

        let handle = UserClassHandle::new(UserClassHandleInfo {
            id: UserClassId(0),
            iota: class_iota,
            meta_iota,
            vat_id: self.current_vat,
            name,
            iota_name,
            meta_name,
            meta_iota_name,
            is_final: cc.is_final,
            superclass: Arc::new(super_cls),
        });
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
                        vat_id: self.current_vat,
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
                    vat_id: self.current_vat,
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
        span: Span,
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
            let class_name = recv_entry.handle.name.clone();
            let mut err = problem_err(Problem::ObjectNotReady {
                class_name,
                is_static: Some(true),
            })
            .ending_run();
            if span_non_empty(&span) {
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

    /// Extracts the enclosing non-empty span contributed by a single
    /// continuation `cont` belonging to `self.call_stack[frame_idx]`.
    fn cont_enclosing_span(&self, cont: &Cont, frame_idx: usize) -> Option<Span> {
        let non_empty = |sp: &Span| span_non_empty(sp).then(|| sp.clone());
        match cont {
            Cont::Block {
                stmts_expr: eid, ..
            }
            | Cont::BlockExit {
                block_expr_id: eid, ..
            }
            | Cont::BlockResult {
                block_expr_id: eid, ..
            } => {
                let frame = &self.call_stack[frame_idx];
                if let CompiledExpr::Block { span, .. } = &frame.code.exprs[eid.0 as usize]
                    && span_non_empty(span)
                {
                    Some(stamp_span(span, &frame.code.source))
                } else {
                    None
                }
            }
            Cont::Loop { expr_id: eid, .. } => {
                let frame = &self.call_stack[frame_idx];
                if let CompiledExpr::Loop { span, .. } = &frame.code.exprs[eid.0 as usize]
                    && span_non_empty(span)
                {
                    Some(stamp_span(span, &frame.code.source))
                } else {
                    None
                }
            }
            Cont::IfBranch { if_expr_id: eid } => {
                let frame = &self.call_stack[frame_idx];
                if let CompiledExpr::If { span, .. } = &frame.code.exprs[eid.0 as usize]
                    && span_non_empty(span)
                {
                    Some(stamp_span(span, &frame.code.source))
                } else {
                    None
                }
            }
            Cont::TryCatch {
                try_expr_id: eid, ..
            }
            | Cont::TryFinally {
                try_expr_id: eid, ..
            }
            | Cont::TrySpan { try_expr_id: eid }
            | Cont::FinallyResume {
                try_expr_id: eid, ..
            } => {
                let frame = &self.call_stack[frame_idx];
                if let CompiledExpr::Try { span, .. } = &frame.code.exprs[eid.0 as usize]
                    && span_non_empty(span)
                {
                    Some(stamp_span(span, &frame.code.source))
                } else {
                    None
                }
            }
            Cont::VoidWrangler { expr_id: eid, .. } => {
                let frame = &self.call_stack[frame_idx];
                if let CompiledExpr::VoidWrangler { span, .. } = &frame.code.exprs[eid.0 as usize]
                    && span_non_empty(span)
                {
                    Some(stamp_span(span, &frame.code.source))
                } else {
                    None
                }
            }
            Cont::IsPresent { expr_id: eid } => {
                let frame = &self.call_stack[frame_idx];
                if let CompiledExpr::IsPresent { span, .. } = &frame.code.exprs[eid.0 as usize]
                    && span_non_empty(span)
                {
                    Some(stamp_span(span, &frame.code.source))
                } else {
                    None
                }
            }
            Cont::IsVoid { expr_id: eid } => {
                let frame = &self.call_stack[frame_idx];
                if let CompiledExpr::IsVoid { span, .. } = &frame.code.exprs[eid.0 as usize]
                    && span_non_empty(span)
                {
                    Some(stamp_span(span, &frame.code.source))
                } else {
                    None
                }
            }
            Cont::SpanWrap(span)
            | Cont::ThrowProblem { span, .. }
            | Cont::ThrowKeywords { span, .. }
            | Cont::LocalBreak { span, .. }
            | Cont::Return { span, .. }
            | Cont::Unary { span, .. }
            | Cont::BinaryLeft { span, .. }
            | Cont::BinaryRight { span, .. }
            | Cont::LogicalLeft { span, .. }
            | Cont::LogicalRight { span, .. }
            | Cont::IfTest { span, .. }
            | Cont::Get { span, .. }
            | Cont::CallTarget { span, .. }
            | Cont::CallArgs { span, .. }
            | Cont::ApplyPartsTarget { span, .. }
            | Cont::ApplyPartsArgs { span, .. }
            | Cont::ApplyPartsKeywords { span, .. }
            | Cont::ApplyMessageTarget { span, .. }
            | Cont::ApplyMessageMsg { span, .. }
            | Cont::IndexTarget { span, .. }
            | Cont::IndexKey { span, .. }
            | Cont::StaticRefTarget { span, .. } => non_empty(span),
            Cont::Const { stmt_span, .. }
            | Cont::Let { stmt_span, .. }
            | Cont::Assign { stmt_span, .. } => non_empty(stmt_span),
            Cont::MakeClassSuper {
                class_code_id,
                super_span,
                ..
            } => {
                if span_non_empty(super_span) {
                    Some(super_span.clone())
                } else {
                    let frame = &self.call_stack[frame_idx];
                    let sp = &frame.code.classes[class_code_id.0 as usize].span;
                    span_non_empty(sp).then(|| stamp_span(sp, &frame.code.source))
                }
            }
            Cont::Interpolate(st) => non_empty(&st.call_span),
            Cont::RecordChain(st) => non_empty(&st.call_span),
            Cont::RunStaticCtors(batch) => {
                if batch.cls_idx < batch.classes.len() {
                    let rec = self.heap.user_class(batch.classes[batch.cls_idx].0);
                    let sp = &rec.code.classes[rec.class_idx.0 as usize].span;
                    span_non_empty(sp).then(|| stamp_span(sp, &rec.code.source))
                } else {
                    None
                }
            }
            Cont::FnReturn { .. }
            | Cont::VatCall { .. }
            | Cont::VatMakeModule(_)
            | Cont::VatMakeInit(_)
            | Cont::SubcallSentinel { .. }
            | Cont::GuardCheckAfter { .. }
            | Cont::GuardEval(_)
            | Cont::CoercionAfterTargetInstanceOf { .. }
            | Cont::CoercionAfterOpAs { .. }
            | Cont::CoercionAfterOpAsFrom { .. }
            | Cont::CoercionVerifyInstanceOf { .. }
            | Cont::FinishConstruct { .. }
            | Cont::CollectionIter(_) => None,
        }
    }

    /// Walks `cont_stack` within the current call frame (stopping at
    /// `Cont::VatCall`, `Cont::FnReturn`, or `GuardAfter::FnReturnDone`, and
    /// falling back to the enclosing function's or program's locating span,
    /// never the caller's; transparent default-pass constructors whose
    /// initializers have finished forward to the enclosing call's frame).
    fn enclosing_span_in_current_frame(&self) -> Option<Span> {
        let base = self.active_vat_call_base();
        let mut frame_idx = self.call_stack.len().checked_sub(1)?;
        if frame_idx < base {
            return None;
        }
        for cont in self.cont_stack.iter().rev() {
            match cont {
                Cont::VatCall { .. } | Cont::VatMakeModule(_) | Cont::VatMakeInit(_) => {
                    return None;
                }
                Cont::FnReturn { func_code_id, .. }
                | Cont::GuardCheckAfter {
                    after: GuardAfter::FnReturnDone { func_code_id, .. },
                } => {
                    if frame_idx > base && self.call_stack[frame_idx].call_site.is_none() {
                        frame_idx -= 1;
                        continue;
                    }
                    let frame = &self.call_stack[frame_idx];
                    let sp = &frame.code.funcs[func_code_id.0 as usize].body_enclosing_span;
                    return span_non_empty(sp).then(|| stamp_span(sp, &frame.code.source));
                }
                _ => {
                    if frame_idx > base && self.call_stack[frame_idx].call_site.is_none() {
                        continue;
                    }
                    if let Some(sp) = self.cont_enclosing_span(cont, frame_idx) {
                        return Some(sp);
                    }
                }
            }
        }
        let root = &self.call_stack[frame_idx];
        span_non_empty(&root.code.program_span)
            .then(|| stamp_span(&root.code.program_span, &root.code.source))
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
            let fn_span = stamp_span(&fc.enclosing_span, &code.source);
            let mut arg_guards = Vec::with_capacity(fc.arg_guards.len());
            for g in &fc.arg_guards {
                if g.is_static_member {
                    arg_guards.push(None);
                } else {
                    arg_guards.push(Some(
                        self.eval_guard_in_class(cls_id, g)
                            .map_err(|e| attach_span_stamped(e, &fn_span))?,
                    ));
                }
            }
            let result_guard = if let Some(ref rg) = fc.result_guard {
                if rg.guard.is_static_member {
                    None
                } else {
                    let (gv, gspan) = self
                        .eval_guard_in_class(cls_id, &rg.guard)
                        .map_err(|e| attach_span_stamped(e, &fn_span))?;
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
        let (own_code, own_class_idx, ctor_id, ctor_is_simple_zero_arg, obj_iota_override) = {
            let entry = self.heap.user_class(cls_handle.id);
            let cc = &entry.code.classes[entry.class_idx.0 as usize];
            (
                Rc::clone(&entry.code),
                entry.class_idx,
                cc.ctor,
                cc.ctor_is_simple_zero_arg,
                cc.object_iota_override,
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

        let obj_iota = obj_iota_override.unwrap_or_else(|| self.alloc_iota_id());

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

        let obj_handle =
            self.heap
                .alloc_user_object(cls_handle.clone(), obj_iota, self.current_vat, levels);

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
                        vat_id: self.current_vat,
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
                    let current_vat = self.current_vat;
                    let next_iota_id = &mut self
                        .vats
                        .get_mut(current_vat)
                        .expect("active vat present")
                        .next_iota_id;
                    let out = eval_method_call(
                        &recv,
                        &method_name,
                        &pos_args,
                        &keywords,
                        current_vat,
                        next_iota_id,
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
                    let current_vat = self.current_vat;
                    let next_iota_id = &mut self
                        .vats
                        .get_mut(current_vat)
                        .expect("active vat present")
                        .next_iota_id;
                    let out = eval_method_call(
                        &recv,
                        &method_name,
                        &pos_args,
                        &keywords,
                        current_vat,
                        next_iota_id,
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

    fn eval_forwarder_read_to_end(
        &mut self,
        df: DataFormatKind,
        fwd: ForwarderHandle,
        method_name: &Wtf8String,
        span: Span,
        built_ins: &CallBuiltIns,
    ) -> Result<VmAction, EvalError> {
        Ok(VmAction::ForwarderRead(Box::new(
            ForwarderReadReq::ReadToEnd {
                df,
                fwd,
                method_name: method_name.clone(),
                span,
                built_ins: built_ins.clone(),
            },
        )))
    }

    fn eval_forwarder_format_reader_read(
        &mut self,
        reader: FormatReaderHandle,
        method_name: &Wtf8String,
        span: Span,
        built_ins: &CallBuiltIns,
    ) -> Result<VmAction, EvalError> {
        Ok(VmAction::ForwarderRead(Box::new(
            ForwarderReadReq::FormatReaderRead {
                reader,
                method_name: method_name.clone(),
                span,
                built_ins: built_ins.clone(),
            },
        )))
    }

    #[inline(never)]
    fn run_forwarder_read_req(&mut self, req: ForwarderReadReq) -> Result<VmAction, EvalError> {
        if self.active_forwarder_reads.len() >= MAX_FORWARDER_READ_DEPTH {
            return Err(EvalError::Runtime(
                problem_err(Problem::EngineFailure {
                    kind: Wtf8String::from("stackOverflow"),
                    message: None,
                })
                .ending_run(),
            ));
        }
        let caller_vat = self.current_vat;
        match req {
            ForwarderReadReq::ReadToEnd {
                df,
                fwd,
                method_name,
                span,
                built_ins,
            } => {
                let mut sub_for_call =
                    vec![RawStackFrame::built_in(method_name.clone(), "core:base")];
                sub_for_call.extend(built_ins.for_call.iter().cloned());
                self.active_forwarder_reads.push((None, fwd.clone()));
                let res = {
                    let mut host = VmForwarderHost {
                        vm: self,
                        caller_vat,
                        call_span: span.clone(),
                        call_built_ins: CallBuiltIns::same(sub_for_call),
                    };
                    read_to_end(df, fwd, &mut host)
                };
                let _ = self.active_forwarder_reads.pop();
                debug_assert!(
                    !self.active_forwarder_reads.is_empty() || self.subcall_roots.is_empty()
                );
                match res {
                    Ok(val) => Ok(VmAction::Value(val)),
                    Err(failure) => {
                        self.finish_forwarder_failure(failure, &method_name, &span, &built_ins)
                    }
                }
            }
            ForwarderReadReq::FormatReaderRead {
                reader,
                method_name,
                span,
                built_ins,
            } => {
                let fwd = reader
                    .forwarder_stream()
                    .expect("Forwarder reader has forwarder stream")
                    .clone();
                let mut sub_for_call =
                    vec![RawStackFrame::built_in(method_name.clone(), "core:base")];
                sub_for_call.extend(built_ins.for_call.iter().cloned());
                self.active_forwarder_reads
                    .push((Some(reader.clone()), fwd));
                let res = {
                    let mut host = VmForwarderHost {
                        vm: self,
                        caller_vat,
                        call_span: span.clone(),
                        call_built_ins: CallBuiltIns::same(sub_for_call),
                    };
                    read_format_reader(reader, &mut host)
                };
                let _ = self.active_forwarder_reads.pop();
                debug_assert!(
                    !self.active_forwarder_reads.is_empty() || self.subcall_roots.is_empty()
                );
                match res {
                    Ok(val) => Ok(VmAction::Value(val)),
                    Err(failure) => {
                        self.finish_forwarder_failure(failure, &method_name, &span, &built_ins)
                    }
                }
            }
        }
    }

    fn abort_active_forwarder_reads(&mut self) {
        for (reader, fwd) in &self.active_forwarder_reads {
            if let Some(r) = reader {
                r.mark_aborted();
            }
            let key = IdentityKey::Forwarder(fwd.uid());
            if let Some(orig) = self.vats.lookup_origin(fwd.origin_vat(), key) {
                match orig {
                    RuntimeValue::RewindableInputStream(s) => s.abort_from_interrupt(),
                    RuntimeValue::InputStream(s) => s.close(),
                    _ => {}
                }
            }
        }
    }

    fn finish_forwarder_failure(
        &mut self,
        failure: PendingFailure,
        method_name: &Wtf8String,
        span: &Span,
        built_ins: &CallBuiltIns,
    ) -> Result<VmAction, EvalError> {
        match failure {
            PendingFailure::Error(err_obj) => self.unwind(UnwindReason::Error(err_obj)),
            PendingFailure::Runtime(re) => Err(self.finish_builtin_call_err(
                EvalError::Runtime(re),
                span,
                method_name,
                "core:base",
                false,
                built_ins,
            )),
            PendingFailure::Break { id, val } => self.unwind(UnwindReason::Breaker { id, val }),
            PendingFailure::EndedVat(host_err) => self.unwind_ended_vat(host_err),
            PendingFailure::RootFatal(err) => Ok(VmAction::Uncaught(err)),
        }
    }
}

struct VmForwarderHost<'vm, 'a> {
    vm: &'vm mut Vm<'a>,
    caller_vat: VatId,
    call_span: Span,
    call_built_ins: CallBuiltIns,
}

impl ForwarderHost for VmForwarderHost<'_, '_> {
    fn call_forwarder(
        &mut self,
        fwd: ForwarderHandle,
        method: &str,
        args: Vec<RuntimeValue>,
        allow_missing_location: bool,
    ) -> SubcallOutcome {
        let saved_cont_len = self.vm.cont_stack.len();
        let saved_call_base = self.vm.call_stack.len();
        let caller_vat = self.caller_vat;
        self.vm
            .cont_stack
            .push(Cont::SubcallSentinel { saved_call_base });
        let init = self.vm.start_forwarder_call(
            fwd,
            Wtf8String::from(method),
            args,
            BTreeMap::new(),
            self.call_span.clone(),
            self.call_built_ins.clone(),
        );
        match self.vm.drive_result(init, true) {
            DriveStop::SubcallReturn(val) => SubcallOutcome::Value(val),
            DriveStop::SubcallUnwind(reason) => match reason {
                UnwindReason::Error(err_obj) => SubcallOutcome::Error(err_obj),
                UnwindReason::Breaker { id, val } => SubcallOutcome::Break { id, val },
                UnwindReason::EndedVat(host_err) => SubcallOutcome::EndedVat(host_err),
                UnwindReason::Return(_) | UnwindReason::LocalBreak { .. } => {
                    unreachable!("function-local unwind never crosses SubcallSentinel")
                }
            },
            DriveStop::SubcallBoundaryErr(re, built_ins) => {
                if allow_missing_location && is_lack_of_location_problem(re.problem()) {
                    return SubcallOutcome::LackOfLocation;
                }
                let stack = ErrorStack::Raw(self.vm.capture_stack(re.span().cloned(), built_ins));
                let problem = RuntimeValue::Data(Value::Pickle(re.problem().clone()));
                let err_obj = self.vm.make_error_object(problem, None, stack);
                SubcallOutcome::Error(err_obj)
            }
            DriveStop::RootFatal(err) => {
                self.vm
                    .finish_subcall_frames_down_to(saved_cont_len, saved_call_base, caller_vat);
                SubcallOutcome::RootFatal(err)
            }
            DriveStop::Done(_) => unreachable!("SubcallSentinel bounds every subcall"),
        }
    }

    fn roots_len(&self) -> usize {
        self.vm.subcall_roots.len()
    }

    fn push_root(&mut self, val: RuntimeValue) {
        self.vm.subcall_roots.push(val);
    }

    fn truncate_roots(&mut self, len: usize) {
        self.vm.subcall_roots.truncate(len);
    }

    fn is_caller_ended(&self) -> bool {
        self.vm.vats.is_ended(self.caller_vat)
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
fn is_missing_method_problem(
    re: &RuntimeError,
    is_intrinsics: bool,
    method_name: Option<&str>,
) -> bool {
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
                    || (op.as_str() == Some("instanceof")
                        && !(is_intrinsics && method_name == Some("infix instanceof")))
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

fn call_args_of(code: &CodeUnit, expr_id: ExprId) -> (&[PosArg], &[KwArg]) {
    match &code.exprs[expr_id.0 as usize] {
        CompiledExpr::Call {
            pos_args, kw_args, ..
        }
        | CompiledExpr::MethodCall {
            pos_args, kw_args, ..
        }
        | CompiledExpr::MessageLiteral {
            pos_args, kw_args, ..
        }
        | CompiledExpr::SuperConstruct {
            pos_args, kw_args, ..
        }
        | CompiledExpr::SuperMethodCall {
            pos_args, kw_args, ..
        } => (pos_args, kw_args),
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

fn args_use_desc(method_name: &Wtf8String, keywords: bool) -> &'static str {
    match (method_name.as_str(), keywords) {
        (Some("op ()"), false) => "the arguments of a call",
        (Some("op ()"), true) => "the keyword arguments of a call",
        (Some("op []"), false) => "the arguments of a bracket form",
        (Some("op []"), true) => "the keyword arguments of a bracket form",
        (Some("op [..]" | "op [..!]"), false) => "the arguments of a slice form",
        (Some("op [..]" | "op [..!]"), true) => "the keyword arguments of a slice form",
        (Some(n), false) if n.starts_with("get ") => "the arguments of a getter call",
        (Some(n), true) if n.starts_with("get ") => "the keyword arguments of a getter call",
        (_, false) => "the arguments of a method call",
        (_, true) => "the keyword arguments of a method call",
    }
}

fn span_non_empty(s: &Span) -> bool {
    s.path.is_some() || s.start.is_some() || s.length.is_some()
}

fn span_or<'a>(part: &'a Span, parent: &'a Span) -> &'a Span {
    if span_non_empty(part) { part } else { parent }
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
