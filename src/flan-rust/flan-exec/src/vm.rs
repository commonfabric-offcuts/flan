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
    CompiledApplyMessage, CompiledApplyParts, CompiledAssign, CompiledBinary, CompiledBlock,
    CompiledBlockResult, CompiledCall, CompiledConst, CompiledDef, CompiledExpr, CompiledGet,
    CompiledGuardRef, CompiledIf, CompiledIndex, CompiledLet, CompiledLocalBreak, CompiledLogical,
    CompiledMessageLiteral, CompiledMethodCall, CompiledReturn, CompiledStaticRef, CompiledStmt,
    CompiledSuperConstruct, CompiledSuperGet, CompiledSuperMethodCall, CompiledThrow, CompiledTry,
    CompiledUnary, ExprId, FuncCode, FuncCodeId, KwArg, MemberGuardMode, MemberVarKind, PosArg,
    RecordChainStep, StaticRefContext, StmtId, TopLevelEntry, TopLevelSlot, VarLoc,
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
    record_contains_key, record_len, record_map,
};
use crate::problem_err;
use crate::runtime_value::{
    BuiltinClass, BuiltinFn, ClassObject, DataFormatKind, ErrorObject, ErrorStack, RawStackFrame,
    RuntimeArrayBuilder, RuntimeRecordBuilder, RuntimeValue, validate_stack_array,
};
use crate::session::{EvalError, InterruptSource};
use crate::site::Site;
use crate::source::{SourceEntry, span_non_empty, span_or, stamp_span};
use crate::system_iotas;
use crate::system_modules::{
    PendingModuleEval, finish_system_module_eval, format_module_eval_error,
};
use crate::templates::{
    ParsedHole, apply_widths, cook_pieces, extract_template_array_elements, parse_hole,
    push_checked_utf16, render_value_by_directive, sep_before,
};
use crate::vat_crossing::{
    InternalCrossing, PendingVatMake, VatMakeStep, abort_vat_make, advance_vat_make,
    begin_vat_make, cross_args, cross_value, end_all_children_of, end_vat_tree,
    finish_vat_make_init, make_vat_blocked_error, make_vat_ended_error,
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

/// The name of a built-in, which is made into a string only for a stack trace.
#[derive(Clone)]
enum BuiltInName {
    Fixed(&'static str),
    Given(Wtf8String),
}

impl From<&'static str> for BuiltInName {
    fn from(name: &'static str) -> Self {
        Self::Fixed(name)
    }
}

impl From<Wtf8String> for BuiltInName {
    fn from(name: Wtf8String) -> Self {
        Self::Given(name)
    }
}

/// The stack frame of a built-in method or function, which a stack trace may need.
#[derive(Clone)]
struct BuiltInFrame {
    name: BuiltInName,
    /// The source which it's imported from, and which its span's `path` states.
    source: &'static str,
}

impl BuiltInFrame {
    fn to_raw(&self) -> RawStackFrame {
        RawStackFrame {
            span: Some(Span {
                path: Some(self.source.to_string()),
                start: None,
                length: None,
            }),
            name: Some(match &self.name {
                BuiltInName::Fixed(name) => Wtf8String::from(*name),
                BuiltInName::Given(name) => name.clone(),
            }),
            built_in: true,
        }
    }
}

/// The stack frames of the built-ins between one call and another, the innermost first.
/// Clones share them, as they're passed from call to call and seldom read.
#[derive(Clone, Default)]
pub(crate) struct BuiltInFrames(Option<Rc<[BuiltInFrame]>>);

impl BuiltInFrames {
    fn single(name: impl Into<BuiltInName>, source: &'static str) -> Self {
        let name = name.into();
        Self(Some(Rc::new([BuiltInFrame { name, source }])))
    }

    /// Returns these frames with another one inside them.
    fn with_inner(&self, name: impl Into<BuiltInName>, source: &'static str) -> Self {
        if self.is_empty() {
            return Self::single(name, source);
        }
        let name = name.into();
        let inner = std::iter::once(BuiltInFrame { name, source });
        Self(Some(inner.chain(self.iter().cloned()).collect()))
    }

    fn is_empty(&self) -> bool {
        self.0.is_none()
    }

    fn iter(&self) -> impl Iterator<Item = &BuiltInFrame> {
        self.0.iter().flat_map(|frames| frames.iter())
    }

    fn to_raw(&self) -> impl Iterator<Item = RawStackFrame> {
        self.iter().map(BuiltInFrame::to_raw)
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
    for_call: BuiltInFrames,
    /// Built-in frames to attach to the callee's activation frame (and its
    /// argument-guard checks) once the call enters a Flan function or method.
    for_callee: BuiltInFrames,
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

    fn same(frames: BuiltInFrames) -> Self {
        Self {
            is_callback: true,
            is_outermost: false,
            is_implicit_guard: false,
            is_checking_arg: false,
            for_call: frames.clone(),
            for_callee: frames,
        }
    }

    fn single(name: impl Into<BuiltInName>, source: &'static str) -> Self {
        Self::same(BuiltInFrames::single(name, source))
    }

    /// Returns the frames for an error of a call into another vat: the method called has one,
    /// unless a built-in makes the call, or nothing in the calling vat does.
    fn of_vat_call(&self, method_name: BuiltInName, call_site: Site) -> BuiltInFrames {
        if call_site == Site::Nowhere || self.is_callback || self.is_checking_arg {
            self.for_call.clone()
        } else {
            self.for_call.with_inner(method_name, "core:base")
        }
    }

    fn implicit_guard(outer: &BuiltInFrames, is_outermost: bool) -> Self {
        Self {
            is_callback: true,
            is_outermost,
            is_implicit_guard: false,
            is_checking_arg: false,
            for_call: outer.clone(),
            for_callee: outer.with_inner("assertAccepts", "core:base"),
        }
    }
}

/// Active activation frame on the VM call stack.
pub(crate) struct CallFrame {
    pub(crate) vat_id: VatId,
    /// How many frames of its vat the call stack has, up to and with this one.
    vat_depth: usize,
    pub(crate) code: Rc<CodeUnit>,
    pub(crate) func_id: Option<FuncId>,
    pub(crate) class_env: Option<ClassEnv>,
    pub(crate) method_name: Option<Wtf8String>,
    /// Where the frame's call is, in the code of the frame below it.
    pub(crate) call_site: Site,
    /// Whether stack traces leave the frame out: it's of a constructor which its class
    /// doesn't have written, and which is passing its arguments on to its superclass's.
    pub(crate) is_transparent: bool,
    pub(crate) is_outermost: bool,
    pub(crate) built_ins: BuiltInFrames,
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
}

/// Result of running a root [`CodeUnit`].
pub(crate) struct RootRunResult {
    pub(crate) value: Option<RuntimeValue>,
    pub(crate) root_locals: Vec<LocalSlot>,
}

enum DefRunCreated {
    Fn(FuncId),
    Class(UserClassId),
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
        outer_built_ins: BuiltInFrames,
        is_outermost: bool,
    },
}

impl GuardCallMode {
    /// Built-in frames for an error raised directly by the guard check itself
    /// (`NotAccepted`, `GivenFunctionResult`, `MethodResult`, `ComparedTooDeep`).
    fn own_error_frames(&self) -> BuiltInFrames {
        match self {
            Self::Direct { method_name, .. } => {
                BuiltInFrames::single(method_name.clone(), "core:base")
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
            } => CallBuiltIns::same(BuiltInFrames::default()),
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

/// What a [`CompiledExpr::RecordChain`] has made so far.
enum RecordChainAcc {
    /// A record which there was already.
    Record(RuntimeValue),
    /// The record being made, once a step has changed something.
    Builder(RuntimeRecordBuilder),
}

impl RecordChainAcc {
    fn len(&self) -> usize {
        match self {
            Self::Record(v) => record_len(v),
            Self::Builder(b) => b.len(),
        }
    }

    fn contains_key(&self, key: &Wtf8String) -> bool {
        match self {
            Self::Record(v) => record_contains_key(v, key),
            Self::Builder(b) => b.contains_key(key),
        }
    }

    /// Returns the builder of the record, first starting one if there isn't one yet.
    fn builder(&mut self) -> &mut RuntimeRecordBuilder {
        if let Self::Record(v) = self {
            *self = Self::Builder(RuntimeRecordBuilder::from_record(v));
        }
        let Self::Builder(b) = self else {
            unreachable!()
        };
        b
    }

    fn into_value(self) -> Result<RuntimeValue, EvalError> {
        match self {
            Self::Record(v) => Ok(v),
            Self::Builder(b) => Ok(b.finish()?),
        }
    }

}

impl Stop {

}

impl From<EvalError> for Stop {
}

impl<'a> Vm<'a> {

    // -----------------------------------------------------------------------
    // What evaluation holds, and how much of the machine's stack it takes
    // -----------------------------------------------------------------------

    // -----------------------------------------------------------------------
    // Errors: where they are, and their stacks
    // -----------------------------------------------------------------------

    /// Relocates an uncaught runtime error arising inside system Flan (called
    /// from user code) to the first non-built-in frame's span, matching JS
    /// `ErrorValues.carrierOf` / `FlanRuntimeError.relocated`.
    fn relocate_if_system_error(&self, re: RuntimeError, built_ins: BuiltInFrames) -> RuntimeError {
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

    /// Returns `span`, which is of the current frame's code, with the path of its source if
    /// it has none.
    #[inline]
    fn stamp(&self, span: &Span) -> Span {
        stamp_span(span, self.cur_source())
    }

    /// Returns the span at `site`, which is in the code of `call_stack[frame_idx]`.
    fn span_in_frame(&self, mut frame_idx: usize, mut site: Site) -> Span {
        while site == Site::OwnCall {
            site = self.call_stack[frame_idx].call_site;
            frame_idx -= 1;
        }
        let code = &self.call_stack[frame_idx].code;
        stamp_span(code.span_at(site), &code.source)
    }

    /// Returns the span at `site`, which is in the current frame's code.
    fn span_at(&self, site: Site) -> Span {
        self.span_in_frame(self.call_stack.len() - 1, site)
    }

    /// Makes `err` an error at `site`, in the current frame's code, unless it has a place
    /// already.
    fn error_at(&self, err: RuntimeError, site: Site) -> EvalError {
        EvalError::Runtime(err.with_span(self.span_at(site)))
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

    fn capture_stack(&self, span: Option<Span>, built_ins: BuiltInFrames) -> Vec<RawStackFrame> {
        let base = self.active_vat_call_base();
        // A transparent frame is left out, matching JS `ClassExec` (which runs such a
        // constructor without pushing an activation frame onto `Frames`).
        let visible: Vec<usize> = (base..self.call_stack.len())
            .filter(|&i| !self.call_stack[i].is_transparent)
            .collect();
        let Some(&top_idx) = visible.last() else {
            let mut frames: Vec<RawStackFrame> = built_ins.to_raw().collect();
            if base == 0 || span.as_ref().is_some_and(span_non_empty) {
                frames.push(RawStackFrame {
                    span,
                    name: None,
                    built_in: false,
                });
            }
            return frames;
        };
        // The frame of what `call_stack[frame_idx]` is running, which is at `span`.
        let raw_frame = |frame_idx: usize, span: Option<Span>| {
            let frame = &self.call_stack[frame_idx];
            RawStackFrame {
                span,
                name: frame
                    .func_id
                    .and_then(|fid| self.heap.func(fid).name.clone())
                    .or_else(|| frame.method_name.clone()),
                built_in: frame.code.is_internal,
            }
        };
        let mut frames: Vec<RawStackFrame> = built_ins.to_raw().collect();
        frames.push(raw_frame(top_idx, span));
        for pair in visible.windows(2).rev() {
            let (caller_idx, callee_idx) = (pair[0], pair[1]);
            let callee = &self.call_stack[callee_idx];
            if callee.is_outermost {
                break;
            }
            frames.extend(callee.built_ins.to_raw());
            let call_span = self.span_in_frame(callee_idx - 1, callee.call_site);
            frames.push(raw_frame(caller_idx, Some(call_span)));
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

    /// Makes the `Error` of a problem which the system raises. It takes its number once it
    /// leaves the function it arose in, or is caught, and none if a `finally` goes
    /// elsewhere first.
    fn make_raised_error(&self, problem: RuntimeValue, stack: ErrorStack) -> Arc<ErrorObject> {
        let id = system_iotas::INTERNAL_ID;
        Arc::new(ErrorObject::in_vat(
            id,
            self.current_vat,
            problem,
            None,
            stack,
        ))
    }

    fn end_interrupted_vats(&mut self) {
        let mut interrupted: Vec<VatId> = Vec::new();
        for cont in self.cont_stack.iter().rev() {
            if let Cont::VatCall(call) = cont
                && call.callee_vat != VatId::ROOT
                && !interrupted.contains(&call.callee_vat)
            {
                interrupted.push(call.callee_vat);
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

    // -----------------------------------------------------------------------
    // Expressions
    //
    // Each kind which has parts to evaluate has a method of its own, and those are
    // `#[inline(never)]`, as `eval()` would otherwise take the room on the stack of all of
    // them at each level.
    // -----------------------------------------------------------------------

    // -----------------------------------------------------------------------
    // Blocks and statements
    // -----------------------------------------------------------------------

    // -----------------------------------------------------------------------
    // `try` and `throw`
    // -----------------------------------------------------------------------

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

    /// Reads `this` or `class`, whichever `name` is, for a form at `span` which uses it
    /// without its being written there.
    fn read_implied_var(
        &self,
        loc: VarLoc,
        name: &str,
        span: &Span,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        let name = match loc {
            VarLoc::Unbound => Wtf8String::from(name),
            // The name is just for the error of its being unbound.
            _ => Wtf8String::empty(),
        };
        self.read_var_loc(loc, &name, span)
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
            VarLoc::Unbound => Err(unbound_variable(name, self.stamp(span))),
        }
    }

    fn eval_guard_ref(&self, g: &CompiledGuardRef) -> Result<RuntimeValue, EvalError> {
        let val = self.read_var_loc(g.loc, &g.name, &g.span)?;
        require_guard(val, g, self.cur_source())
    }

    /// Evaluates the guard, if any, of a declaration whose span is `stmt_span`.
    fn eval_stmt_guard(
        &self,
        guard: Option<&CompiledGuardRef>,
        stmt_span: &Span,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        guard
            .map(|g| self.eval_guard_ref(g))
            .transpose()
            .map_err(|e| attach_span(e, || self.stamp(stmt_span)))
    }

    /// Makes the error of a use of `void`, at `span` in the current frame's code.
    fn void_used(&self, use_desc: &str, span: &Span) -> EvalError {
        EvalError::Runtime(
            problem_err(Problem::VoidUsed {
                use_desc: Wtf8String::from(use_desc),
            })
            .with_span(self.stamp(span)),
        )
    }

    /// Makes the error of a `break` or `return` at `span`, whose value at `expr_span` is
    /// `void`.
    fn void_escape_error(&self, expr_span: Option<&Span>, span: &Span) -> EvalError {
        let expr_span = expr_span.expect("a `break` or `return` with a value has its span");
        self.void_used(
            "the value of a `break` or `return`",
            span_or(expr_span, span),
        )
    }

    /// Returns the `boolean` which `val`, a test at `span` in the current frame's code, must
    /// be.
    fn require_test(&self, val: Option<RuntimeValue>, span: &Span) -> Result<bool, EvalError> {
        match self.require_val(val, "an if test", span)? {
            RuntimeValue::Data(Value::Boolean(b)) => Ok(b),
            other => Err(EvalError::Runtime(
                problem_err(Problem::PartWrongClass {
                    part: Wtf8String::from("if test"),
                    expected: vec![Wtf8String::from("Boolean")],
                    class_name: Wtf8String::from(other.class_name().as_ref()),
                })
                .with_span(self.stamp(span)),
            )),
        }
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
    ) -> Result<RuntimeValue, EvalError> {
        let val = match slot {
            Some(CaptureSlot::Value(v)) => v.clone(),
            Some(CaptureSlot::Cell(cid)) => self.read_cell_val(*cid, &g.span, src)?,
            None => return Err(unbound_variable(&g.name, stamp_span(&g.span, src))),
        };
        require_guard(val, g, src)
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
            arg_guards.push(Some(
                self.eval_deferred_guard_slot(&slot, g, &code.source)
                    .map_err(|e| attach_span(e, || stamp_span(&fc.enclosing_span, &code.source)))?,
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
            Some(
                self.eval_deferred_guard_slot(&slot, &rg.guard, &code.source)
                    .map_err(|e| attach_span(e, || stamp_span(&fc.enclosing_span, &code.source)))?,
            )
        } else {
            None
        };
        let f = self.heap.func_mut(fid);
        f.guards = Rc::new(ResolvedFnGuards {
            arg_guards,
            result_guard,
        });
        f.deferred_guards = None;
        Ok(())
    }

    fn eval_guard_in_class(
        &self,
        cls_id: UserClassId,
        g: &CompiledGuardRef,
    ) -> Result<RuntimeValue, EvalError> {
        let cls = self.heap.user_class(cls_id);
        let src = &cls.code.source;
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
                return Err(unbound_variable(&g.name, stamp_span(&g.span, src)));
            }
            other => unreachable!("unexpected VarLoc {other:?} in class-level guard"),
        };
        require_guard(val, g, src)
    }

    /// Binds a `let` variable to `val`, which its guard, if any, has accepted.
    fn bind_let(
        &mut self,
        slot: u32,
        boxed: bool,
        guard: Option<RuntimeValue>,
        val: Option<RuntimeValue>,
    ) {
        let local = if boxed {
            LocalSlot::Cell(self.heap.alloc_cell(val, guard))
        } else {
            LocalSlot::Val(val)
        };
        self.frame_mut().locals[slot as usize] = local;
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

    // -----------------------------------------------------------------------
    // Operators, getters, and calls
    // -----------------------------------------------------------------------

    // -----------------------------------------------------------------------
    // Guards
    // -----------------------------------------------------------------------

    // -----------------------------------------------------------------------
    // Methods which visit a collection's elements
    // -----------------------------------------------------------------------

    // -----------------------------------------------------------------------
    // Calls whose arguments are made as the program runs
    // -----------------------------------------------------------------------

    // -----------------------------------------------------------------------
    // Templates (`intrinsics.interpolate`)
    // -----------------------------------------------------------------------

    // -----------------------------------------------------------------------
    // Calls between vats
    // -----------------------------------------------------------------------

    // -----------------------------------------------------------------------
    // Coercion
    // -----------------------------------------------------------------------

    // -----------------------------------------------------------------------
    // Making functions and classes
    // -----------------------------------------------------------------------

    /// Reads the receiver of a `super` form at `span`.
    fn read_super_locs(
        &self,
        this_loc: VarLoc,
        class_loc: VarLoc,
        span: &Span,
    ) -> Result<CallReceiver, EvalError> {
        let this_val = self
            .read_implied_var(this_loc, "this", span)?
            .expect("`this` in class scope");
        let class_val = self
            .read_implied_var(class_loc, "class", span)?
            .expect("`class` in class scope");
        let RuntimeValue::Class(ClassObject::UserClass(ref class_handle)) = class_val else {
            unreachable!("`class` in super call is a UserClass");
        };
        Ok(CallReceiver::Super {
            this_val,
            class_handle: class_handle.clone(),
        })
    }

    /// Evaluates the guards of a function which the current frame's code makes.
    fn eval_fn_guards(&self, fc: &FuncCode) -> Result<Rc<ResolvedFnGuards>, EvalError> {
        if let Some(guards) = &fc.const_guards {
            return Ok(Rc::clone(guards));
        }
        let eval = |g: &CompiledGuardRef| {
            self.eval_guard_ref(g)
                .map_err(|e| attach_span(e, || self.stamp(&fc.enclosing_span)))
        };
        let arg_guards = fc.arg_guards.iter().map(|g| eval(g).map(Some));
        Ok(Rc::new(ResolvedFnGuards {
            arg_guards: arg_guards.collect::<Result<_, _>>()?,
            result_guard: fc
                .result_guard
                .as_ref()
                .map(|rg| eval(&rg.guard))
                .transpose()?,
        }))
    }

    fn eval_make_fn(&mut self, func_code_id: FuncCodeId) -> Result<VmAction, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let fc = &code.funcs[func_code_id.0 as usize];

        let guards = self.eval_fn_guards(fc)?;
        let captures = self.populate_captures(&fc.capture_specs);
        let iota_id = fc.iota_override.unwrap_or_else(|| self.alloc_iota_id());

        let handle = self.heap.alloc_func(FuncEntry {
            code: Rc::clone(&code),
            func_idx: func_code_id,
            iota_id,
            vat_id: self.current_vat,
            name: fc.name.clone(),
            captures,
            guards,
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
                guards: fc.const_guards.clone().unwrap_or_default(),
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

        // Pass 3: evaluate the guards of each function which has one that isn't a constant,
        // in source order.
        for &(fid, func_code_id) in &func_ids {
            let fc = &code.funcs[func_code_id.0 as usize];
            if fc.const_guards.is_none() {
                let guards = self.eval_fn_guards(fc)?;
                self.heap.func_mut(fid).guards = guards;
            }
        }

        Ok(())
    }

    /// Returns what a call written in the program, `expr_id`, says of built-ins: just
    /// whether it's the outermost.
    fn built_ins_of_call(&self, expr_id: ExprId) -> CallBuiltIns {
        if self.frame().code.outermost_call == Some(expr_id) {
            CallBuiltIns::outermost()
        } else {
            CallBuiltIns::none()
        }
    }

    /// Makes the message which the message literal `expr_id` is of.
    fn make_message(
        &mut self,
        expr_id: ExprId,
        msg_name: Wtf8String,
        args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
    ) -> Result<VmAction, EvalError> {
        let make_parts = || -> Result<_, RuntimeError> {
            let mut builder = RuntimeArrayBuilder::new();
            for v in args {
                builder.push(v)?;
            }
            let args_val = builder.finish()?;
            let kw_val = if keywords.is_empty() {
                None
            } else {
                Some(RuntimeValue::from_record_map(keywords)?)
            };
            Ok((args_val, kw_val))
        };
        let site = Site::Expr(expr_id);
        let (args_val, kw_val) = make_parts().map_err(|e| self.error_at(e, site))?;
        let msg = RuntimeValue::from_message_containers(msg_name, args_val, kw_val)
            .map_err(|e| self.with_builtin_frame(self.error_at(e, site), "message", "core:base"))?;
        Ok(VmAction::Value(Some(msg)))
    }

    /// Constructs an `Error` via `Error."op new"(problem, cause: ?, stack: ?)`,
    /// mirroring JS `ErrorValues.#constructError` check order line-for-line.
    fn construct_error(
        &mut self,
        pos_args: Vec<RuntimeValue>,
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        call_site: Site,
        caller_built_ins: &BuiltInFrames,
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
            match key.as_ascii() {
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
            ErrorStack::Raw(
                self.capture_stack(Some(self.span_at(call_site)), caller_built_ins.clone()),
            )
        });
        Ok(self.make_error_object(problem, cause, error_stack))
    }

    #[allow(clippy::too_many_arguments)]
    fn invoke_func_code(
        &mut self,
        callee_code: Rc<CodeUnit>,
        fc_idx: FuncCodeId,
        func_id: Option<FuncId>,
        class_env: Option<ClassEnv>,
        method_name: Option<Wtf8String>,
        guards: Rc<ResolvedFnGuards>,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_site: Site,
    ) -> Result<VmAction, EvalError> {
        self.invoke_func_code_with_built_ins(
            callee_code,
            fc_idx,
            func_id,
            class_env,
            method_name,
            guards,
            pos_args,
            keywords,
            call_site,
            CallBuiltIns::none(),
        )
    }

    fn eval_vat_getter(&mut self, vh: &VatObjHandle, name: &Wtf8String) -> Option<RuntimeValue> {
        let target = vh.target_vat();
        match name.as_ascii() {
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

    fn build_user_class(
        &mut self,
        class_code_id: ClassCodeId,
        super_val: Option<RuntimeValue>,
    ) -> Result<UserClassHandle, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let cc = &code.classes[class_code_id.0 as usize];
        let super_span = span_or(&cc.superclass_span, &cc.span);

        let sv = self.require_val(super_val, "a class's superclass", super_span)?;
        let RuntimeValue::Class(ref super_cls) = sv else {
            return Err(EvalError::Runtime(
                problem_err(Problem::NotAClass {
                    class_name: sv.class_name_wtf8(),
                    operator: Wtf8String::from("extends"),
                })
                .with_span(self.stamp(super_span)),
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
                        .with_span(self.stamp(super_span)),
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
                                .with_span(self.stamp(&cc.span)),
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
                                .with_span(self.stamp(&cc.span)),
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
                    .with_span(self.stamp(super_span)),
                ));
            }
            ClassObject::Metaclass(_) | ClassObject::UserMetaclass(_) => {
                return Err(EvalError::Runtime(
                    problem_err(Problem::NotExtendable {
                        class_name: super_cls.name_wtf8(),
                        sealed: None,
                    })
                    .with_span(self.stamp(super_span)),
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
                ctor: Rc::default(),
                methods: vec![Rc::default(); cc.methods.len()],
                helpers: vec![Rc::default(); cc.helpers.len()],
                static_methods: vec![Rc::default(); cc.static_methods.len()],
                static_helpers: vec![Rc::default(); cc.static_helpers.len()],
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
                    guards: Rc::clone(hg),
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

    fn eval_static_ref_target(
        &mut self,
        expr_id: ExprId,
        target_val: Option<RuntimeValue>,
        this_val: Option<RuntimeValue>,
    ) -> Result<VmAction, EvalError> {
        let CompiledExpr::StaticRef(CompiledStaticRef {
            name: member_name,
            stands_in,
            span,
            ..
        }) = self.expr(expr_id)
        else {
            unreachable!();
        };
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
            return Err(EvalError::Runtime(
                problem_err(Problem::ObjectNotReady {
                    class_name,
                    is_static: Some(true),
                })
                .ending_run()
                .with_span(self.stamp(span)),
            ));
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

    fn resolve_class_guards(&mut self, cls_id: UserClassId) -> Result<(), EvalError> {
        if self.heap.user_class(cls_id).guards.resolved {
            return Ok(());
        }
        let (code, class_idx) = {
            let entry = self.heap.user_class(cls_id);
            (Rc::clone(&entry.code), entry.class_idx)
        };
        let cc = &code.classes[class_idx.0 as usize];

        let eval_fn_guards = |fc_id: FuncCodeId| -> Result<Rc<ResolvedFnGuards>, EvalError> {
            let fc = &code.funcs[fc_id.0 as usize];
            if let Some(guards) = &fc.const_guards {
                return Ok(Rc::clone(guards));
            }
            let mut arg_guards = Vec::with_capacity(fc.arg_guards.len());
            for g in &fc.arg_guards {
                if g.is_static_member {
                    arg_guards.push(None);
                } else {
                    arg_guards.push(Some(self.eval_guard_in_class(cls_id, g).map_err(|e| {
                        attach_span(e, || stamp_span(&fc.enclosing_span, &code.source))
                    })?));
                }
            }
            let result_guard = if let Some(ref rg) = fc.result_guard {
                if rg.guard.is_static_member {
                    None
                } else {
                    Some(self.eval_guard_in_class(cls_id, &rg.guard).map_err(|e| {
                        attach_span(e, || stamp_span(&fc.enclosing_span, &code.source))
                    })?)
                }
            } else {
                None
            };
            Ok(Rc::new(ResolvedFnGuards {
                arg_guards,
                result_guard,
            }))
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

    /// Checks that no arguments are given for a constructor which takes none.
    fn check_new_without_args(
        &self,
        pos_args: &[RuntimeValue],
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        call_site: Site,
    ) -> Result<(), EvalError> {
        if pos_args.is_empty() && keywords.is_empty() {
            return Ok(());
        }
        let name = Wtf8String::from("op new");
        check_no_keywords(&name, keywords)
            .and_then(|()| check_positional_count(&name, 0, Some(0), pos_args.len()))
            .map_err(|e| self.error_at(e, call_site))
    }

    fn construct_user_object(
        &mut self,
        cls_handle: UserClassHandle,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_site: Site,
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
                        guards: Rc::clone(hg),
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

        if ctor_is_simple_zero_arg {
            self.check_new_without_args(&pos_args, &keywords, call_site)?;
        }

        let own_lvl_idx = (chain.len() - 1) as u16;
        let ctor_guards = Rc::clone(&self.heap.user_class(cls_handle.id).guards.ctor);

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
            ctor_guards,
            pos_args,
            keywords,
            call_site,
        )
    }

    fn eval_super_construct(
        &mut self,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_site: Site,
    ) -> Result<VmAction, EvalError> {
        let Some(ClassEnv::Instance {
            definer_cls_id: cls_id,
            obj_id,
            level_idx: lvl_idx,
        }) = self.frame().class_env
        else {
            unreachable!("SuperConstruct inside instance class constructor");
        };
        let (super_cls, is_default_pass) = {
            let entry = self.heap.user_class(cls_id);
            let cc = &entry.code.classes[entry.class_idx.0 as usize];
            (
                Arc::clone(&entry.handle.superclass),
                cc.ctor_is_default_pass,
            )
        };
        let call_site = if is_default_pass {
            // A class with no written constructor has a frame for its own
            // initializers, which have now finished, and none for passing the
            // arguments on to its superclass's constructor.
            self.frame_mut().is_transparent = true;
            Site::OwnCall
        } else {
            call_site
        };
        match super_cls.as_ref() {
            ClassObject::Class(BuiltinClass::Object) => {
                self.check_new_without_args(&pos_args, &keywords, call_site)?;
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
                        Rc::clone(&entry.guards.ctor),
                    )
                };
                if ctor_is_simple_zero_arg {
                    self.check_new_without_args(&pos_args, &keywords, call_site)?;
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
                    ctor_guards,
                    pos_args,
                    keywords,
                    call_site,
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
        call_site: Site,
    ) -> Result<VmAction, EvalError> {
        let obj = self.heap.user_object(oh.id);
        if !obj.ready {
            return Err(self.with_builtin_frame(
                self.error_at(
                    problem_err(Problem::ObjectNotReady {
                        class_name: oh.class.name.clone(),
                        is_static: None,
                    })
                    .ending_run(),
                    call_site,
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
                self.error_at(
                    problem_err(Problem::ClassLacksMethod {
                        name: method_name,
                        class_name: oh.class.name.clone(),
                    }),
                    call_site,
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
            call_site,
            CallBuiltIns::single(infix_name, "core:base"),
        )
    }

    fn dispatch_user_object_method_with_built_ins(
        &mut self,
        oh: UserObjectHandle,
        method_name: Wtf8String,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_site: Site,
        built_ins: CallBuiltIns,
    ) -> Result<VmAction, EvalError> {
        let obj = self.heap.user_object(oh.id);
        if !obj.ready {
            self.settle_err_built_ins(built_ins.for_call);
            return Err(self.error_at(
                problem_err(Problem::ObjectNotReady {
                    class_name: oh.class.name.clone(),
                    is_static: None,
                })
                .ending_run(),
                call_site,
            ));
        }
        let Some(&(def_cls_id, method_idx)) = self
            .heap
            .user_class(oh.class.id)
            .method_table
            .get(&method_name)
        else {
            self.settle_err_built_ins(built_ins.for_call);
            return Err(self.error_at(
                missing_method_error(&RuntimeValue::UserObject(oh), &method_name),
                call_site,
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
                Rc::clone(&def_entry.guards.methods[method_idx as usize]),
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
            guards,
            pos_args,
            keywords,
            call_site,
            built_ins,
        )
    }

    fn dispatch_user_class_binary_op(
        &mut self,
        uh: UserClassHandle,
        infix_name: &'static str,
        op_name: &str,
        rhs: RuntimeValue,
        call_site: Site,
    ) -> Result<VmAction, EvalError> {
        let cls = self.heap.user_class(uh.id);
        if !cls.ready {
            return Err(self.with_builtin_frame(
                self.error_at(
                    problem_err(Problem::ObjectNotReady {
                        class_name: uh.name.clone(),
                        is_static: Some(true),
                    })
                    .ending_run(),
                    call_site,
                ),
                infix_name,
                "core:base",
            ));
        }
        let method_name = Wtf8String::from(op_name);
        if !cls.static_method_table.contains_key(&method_name) {
            return Err(self.with_builtin_frame(
                self.error_at(
                    problem_err(Problem::ClassLacksMethod {
                        class_name: uh.meta_name.clone(),
                        name: method_name,
                    }),
                    call_site,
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
            call_site,
            CallBuiltIns::single(infix_name, "core:base"),
        )
    }

    fn dispatch_user_class_method_with_built_ins(
        &mut self,
        uh: UserClassHandle,
        method_name: Wtf8String,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_site: Site,
        built_ins: CallBuiltIns,
    ) -> Result<VmAction, EvalError> {
        let cls = self.heap.user_class(uh.id);
        if !cls.ready {
            self.settle_err_built_ins(built_ins.for_call);
            return Err(self.error_at(
                problem_err(Problem::ObjectNotReady {
                    class_name: uh.name.clone(),
                    is_static: Some(true),
                })
                .ending_run(),
                call_site,
            ));
        }
        let Some(&(def_cls_id, method_idx)) = cls.static_method_table.get(&method_name) else {
            self.settle_err_built_ins(built_ins.for_call);
            return Err(self.error_at(
                missing_method_error(
                    &RuntimeValue::Class(ClassObject::UserClass(uh)),
                    &method_name,
                ),
                call_site,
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
            guards,
            pos_args,
            keywords,
            call_site,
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
        call_site: Site,
    ) -> Result<VmAction, EvalError> {
        match &recv {
            RuntimeValue::UserObject(oh) => {
                let oh = oh.clone();
                let obj = self.heap.user_object(oh.id);
                if !obj.ready {
                    return Err(self.error_at(
                        problem_err(Problem::ObjectNotReady {
                            class_name: oh.class.name.clone(),
                            is_static: None,
                        })
                        .ending_run(),
                        call_site,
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
                            Rc::clone(&def_entry.guards.methods[method_idx as usize]),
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
                        guards,
                        pos_args,
                        keywords,
                        call_site,
                    );
                }

                if matches!(
                    method_name.as_ascii(),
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
                            call_site,
                            &method_name,
                            "core:base",
                            false,
                            &CallBuiltIns::none(),
                        )
                    })?;
                    return Ok(VmAction::Value(out));
                }

                Err(self.error_at(
                    problem_err(Problem::SuperLacksMethod {
                        class_name: definer_cls.superclass.name_wtf8(),
                        name: method_name,
                    }),
                    call_site,
                ))
            }
            RuntimeValue::Class(ClassObject::UserClass(receiver_uh)) => {
                let receiver_uh = receiver_uh.clone();
                let recv_entry = self.heap.user_class(receiver_uh.id);
                if !recv_entry.ready {
                    return Err(self.error_at(
                        problem_err(Problem::ObjectNotReady {
                            class_name: receiver_uh.name.clone(),
                            is_static: Some(true),
                        })
                        .ending_run(),
                        call_site,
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
                        guards,
                        pos_args,
                        keywords,
                        call_site,
                    );
                }

                if method_name.as_ascii() == Some("op new") {
                    return self.construct_user_object(receiver_uh, pos_args, keywords, call_site);
                }
                if is_universal_class_method(&method_name)
                    || matches!(method_name.as_ascii(), Some("op as" | "op as from"))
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
                            call_site,
                            &method_name,
                            "core:base",
                            false,
                            &CallBuiltIns::none(),
                        )
                    })?;
                    return Ok(VmAction::Value(out));
                }

                Err(self.error_at(
                    problem_err(Problem::SuperLacksMethod {
                        class_name: definer_cls.superclass.name_wtf8(),
                        name: method_name,
                    }),
                    call_site,
                ))
            }
            _ => unreachable!("SuperMethod receiver is a UserObject or UserClass"),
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
}

impl GuardedCall {
}

impl Raised {
}

struct VmForwarderHost<'vm, 'a> {
    vm: &'vm mut Vm<'a>,
    caller_vat: VatId,
    call_site: Site,
    call_built_ins: CallBuiltIns,
}

impl ForwarderHost for VmForwarderHost<'_, '_> {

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
    let tag = re.problem().tag().as_ascii();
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
                op.as_ascii() == Some("new")
                    || (op.as_ascii() == Some("instanceof")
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

fn receiver_use_desc(method_name: Option<&Wtf8String>) -> &'static str {
    let Some(name) = method_name else {
        return "the receiver of a call";
    };
    match name.as_ascii() {
        Some("op ()") => "the receiver of a call",
        Some("op []") => "the receiver of a bracket form",
        Some("op [..]" | "op [..!]") => "the receiver of a slice form",
        _ if name.starts_with("get ") => "the receiver of a getter call",
        _ => "the receiver of a method call",
    }
}

fn arg_use_desc(method_name: Option<&Wtf8String>) -> &'static str {
    let Some(name) = method_name else {
        return "a call argument";
    };
    match name.as_ascii() {
        Some("op ()") => "a call argument",
        Some("op []") => "a bracket key",
        Some("op [..]" | "op [..!]") => "a slice bound",
        _ => "a method argument",
    }
}

fn args_use_desc(method_name: &Wtf8String, keywords: bool) -> &'static str {
    match (method_name.as_ascii(), keywords) {
        (Some("op ()"), false) => "the arguments of a call",
        (Some("op ()"), true) => "the keyword arguments of a call",
        (Some("op []"), false) => "the arguments of a bracket form",
        (Some("op []"), true) => "the keyword arguments of a bracket form",
        (Some("op [..]" | "op [..!]"), false) => "the arguments of a slice form",
        (Some("op [..]" | "op [..!]"), true) => "the keyword arguments of a slice form",
        (_, false) if method_name.starts_with("get ") => "the arguments of a getter call",
        (_, true) if method_name.starts_with("get ") => "the keyword arguments of a getter call",
        (_, false) => "the arguments of a method call",
        (_, true) => "the keyword arguments of a method call",
    }
}

/// Places `err` at the span which `find_span` returns, if it has no place already and is
/// of a kind which has one.
fn attach_span(err: EvalError, find_span: impl FnOnce() -> Span) -> EvalError {
    match err {
        EvalError::Runtime(e)
            if e.span().is_none()
                && !(e.ends_run()
                    && e.problem().tag().as_ascii() == Some("core.problem.EngineFailure@1")) =>
        {
            EvalError::Runtime(e.with_span(find_span()))
        }
        other => other,
    }
}

/// Returns the value of the guard `g`, which must not be `void`. `source` is the one which
/// `g` is written in.
fn require_guard(
    val: Option<RuntimeValue>,
    g: &CompiledGuardRef,
    source: &SourceEntry,
) -> Result<RuntimeValue, EvalError> {
    val.ok_or_else(|| {
        EvalError::Runtime(
            problem_err(Problem::VoidUsed {
                use_desc: Wtf8String::from("the receiver of a method call"),
            })
            .with_span(stamp_span(&g.span, source)),
        )
    })
}

/// Makes the error of a reference at `span` to a variable which there isn't.
fn unbound_variable(name: &Wtf8String, span: Span) -> EvalError {
    EvalError::Runtime(
        problem_err(Problem::UnboundVariable {
            reference: Wtf8String::from(flan_parse::reference_text_of(name)),
            span: Some(span.clone()),
        })
        .with_span(span),
    )
}

fn is_universal_class_method(name: &Wtf8String) -> bool {
    matches!(
        name.as_ascii(),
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
