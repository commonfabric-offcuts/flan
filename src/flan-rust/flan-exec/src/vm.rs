//! The evaluator: runs compiled [`CodeUnit`]s by recursion, on the machine's own stack.
//!
//! [`Vm::eval`] evaluates an expression by calling itself for its parts. What ends that without
//! a value (a `return`, a `break`, an error) is a [`Stop`], which is passed on by `?`. The
//! frames of Flan's functions are in a vector, for their variables and for stack traces. "The
//! Rust evaluator" in `docs/development/implementation-notes.md` has the whole of it, with the
//! rule for what has to be held where the garbage collector could run.

use std::collections::{BTreeMap, HashMap};
use std::ops::RangeInclusive;
use std::rc::Rc;
use std::sync::Arc;

use flan_ast::core_ast::CoreProgram;
use flan_ast::{BinaryOp, UnaryOp, VarId, shown_name_of};
use flan_data_model::{FabricBlob, FabricChar, Problem, RuntimeError, Value};
use flan_util::{FlanString, FlanStringAtom, FlanStringAtomBuf, FlanStringBuf, Span};
use num_bigint::BigInt;

use crate::builtins::{call_builtin_fn, is_known_core_source};
use crate::compile::{
    AssignGuardMode, AssignTarget, CallTargetSpec, CaptureSpec, ClassCodeId, CodeUnit, CompileEnv,
    CompiledApplyMessage, CompiledApplyParts, CompiledAssign, CompiledBinary, CompiledBlock,
    CompiledCall, CompiledConst, CompiledDef, CompiledExpr, CompiledGet, CompiledGuardCheck,
    CompiledGuardRef, CompiledIf, CompiledIndex, CompiledKeywordParam, CompiledLet,
    CompiledLocalBreak, CompiledLogical, CompiledMessageLiteral, CompiledReturn, CompiledStaticRef,
    CompiledStmt, CompiledSuperConstruct, CompiledSuperGet, CompiledSuperMethodCall, CompiledThrow,
    CompiledTry, CompiledUnary, ConstIdx, ExprId, FuncCode, FuncCodeId, KwArg, MemberGuardMode,
    MemberVarKind, PosArg, RecordChainStep, StaticRefContext, StmtId, TopLevelEntry, TopLevelSlot,
    VarLoc, compile_core_program,
};
use crate::formats::forwarder_stream::{
    ForwarderHost, MAX_FORWARDER_READ_DEPTH, PendingFailure, SubcallOutcome,
    is_lack_of_location_problem, read_format_reader, read_to_end,
};
use crate::formats::reader::FormatReaderHandle;
use crate::guards::call_guard_constructor;
use crate::heap::{
    BreakerHandle, BreakerId, CaptureSlot, CellId, CheckpointLog, ClassResolvedGuards,
    DeferredFnGuards, FuncEntry, FuncHandle, FuncId, GcMarker, GuardHandle, GuardKind, NotYet,
    ObjectLevel, ResolvedFnGuards, SessionHeap, StaticLevel, UserClassEntry, UserClassHandle,
    UserClassHandleInfo, UserClassId, UserObjectHandle, UserObjectId,
};
use crate::higher_order::{
    Visiting, check_string_map_utf16_bound, expect_filter_bool, expect_map_byte, expect_map_char,
};
use crate::io_failure::io_failed;
use crate::methods::{
    arg_wrong_class, array_get, array_len, array_size, builtin_as, builtin_binary, builtin_getter,
    builtin_index, builtin_method, builtin_unary, check_allowed_keywords, check_no_keywords,
    check_positional_count, expect_key_class, extract_dense_array_args, is_record,
    missing_method_error, record_contains_key, record_len, record_map,
};
use crate::problem_err;
use crate::program_modules::{LoadedModule, bound_values, path_of};
use crate::runtime_array::{ArrayView, RuntimeArrayBuilder};
use crate::runtime_value::{
    BuiltinClass, BuiltinFn, ClassObject, DataFormatKind, ErrorObject, ErrorStack, HostFnContext,
    HostFnHandle, RawStackFrame, RuntimeRecordBuilder, RuntimeValue, StreamWriteError,
    validate_stack_array,
};
use crate::session::{EvalError, InterruptSource};
use crate::site::Site;
use crate::source::{SourceEntry, span_non_empty, span_or, stamp_span};
use crate::stack::StackLimit;
use crate::streams::FileSystemHandle;
use crate::system_iotas;
use crate::system_modules::{
    ModuleLoadStep, PendingModuleEval, finish_system_module_eval, format_module_eval_error,
    next_system_module_step,
};
use crate::templates::{
    ArraySpec, ParsedHole, apply_widths, cook_pieces, extract_template_array_elements, parse_hole,
    push_checked_utf16, render_value_by_directive, sep_before,
};
use crate::vat_calls::{begin_call, current_call_has_output, end_call};
use crate::vat_code::{ReadyProgram, VatCode, check_loader_call, exports_args};
use crate::vat_crossing::{
    InternalCrossing, VatImportStep, VatMakeStep, abort_vat_make, advance_vat_make, begin_vat_make,
    check_grant, cross_args, cross_value, end_vat_tree, file_system_for, hand_over_vat,
    make_error_of_call, make_vat_blocked_error, make_vat_ended_error, make_vat_not_made_error,
    ready_vat, release_root, step_vat_import_binding, supervisor_of,
};
use crate::vat_messages::{News, Supervision, UnhandledError, VatMessage};
use crate::vats::{
    ForwarderHandle, IdentityKey, LoaderHandle, VatEnding, VatId, VatInitState, VatObjHandle,
    VatTable, VatsHandle,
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

/// One class and its queued static constructors `(receiver_cls_id, ctors)`.
type PendingStaticClass = (UserClassId, Vec<StaticCtor>);

/// The name of a built-in, which is made into a string only for a stack trace.
#[derive(Clone)]
enum BuiltInName {
    Fixed(&'static str),
    Given(FlanStringAtom),
}

impl From<&'static str> for BuiltInName {
    fn from(name: &'static str) -> Self {
        Self::Fixed(name)
    }
}

impl From<FlanStringAtom> for BuiltInName {
    fn from(name: FlanStringAtom) -> Self {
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
                path: Some(FlanStringAtom::from(self.source)),
                start: None,
                length: None,
            }),
            name: Some(match &self.name {
                BuiltInName::Fixed(name) => FlanStringAtom::from(*name),
                BuiltInName::Given(name) => name.clone(),
            }),
            built_in: true,
            source: None,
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

/// What a call has of the built-in which makes it, if one does, for the stacks of errors. A
/// built-in has no frame on the call stack. So where it calls a function of the program's, such as
/// what `map()` was given, the call brings the frame that the built-in would have.
#[derive(Clone, Default)]
struct CallBuiltIns {
    /// Whether this call is being made by a built-in (rather than directly by
    /// user Flan code).
    is_callback: bool,
    /// Whether this call is the program's outermost call made by a vat
    /// desugaring (`CallSite.isOutermost` in JS): the code which makes it is
    /// not in the program's text, and stack traces end there.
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
    pub(crate) code: Rc<CodeUnit>,
    pub(crate) func_id: Option<FuncId>,
    pub(crate) class_env: Option<ClassEnv>,
    pub(crate) method_name: Option<FlanStringAtom>,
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

    fn target_name(&self) -> FlanStringAtom {
        match self {
            Self::Class(c) => c.name(),
            Self::Forwarder(f) => f
                .iota_name()
                .cloned()
                .unwrap_or_else(|| FlanStringAtom::from("Forwarder")),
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
        method_name: FlanStringAtom,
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

    fn contains_key(&self, key: &FlanStringAtom) -> bool {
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

    /// Does one step, with its arguments. An error is of the method it gives the name of.
    fn apply(
        &mut self,
        step: &RecordChainStep,
        args: &[RuntimeValue],
    ) -> Result<(), (RuntimeError, &'static str)> {
        match step {
            RecordChainStep::Overlay { .. } => {
                let acc_non_empty = self.len() != 0;
                let mut count = usize::from(acc_non_empty);
                let mut last_non_empty_idx = None;
                for (idx, arg) in args.iter().enumerate() {
                    if !is_record(arg) {
                        let name = FlanStringAtom::from("overlay");
                        let err = arg_wrong_class(&name, idx + 1, &["Record"], arg.class_name());
                        return Err((err, "overlay"));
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
                    *self = Self::Record(args[idx].clone());
                } else {
                    let builder = self.builder();
                    for arg in args {
                        builder.extend_from_runtime(arg);
                    }
                }
            }
            RecordChainStep::Without { .. } => {
                let name = FlanStringAtom::from("without");
                let mut keys = Vec::new();
                for (idx, arg) in args.iter().enumerate() {
                    let key = expect_key_class(&name, idx + 1, arg).map_err(|e| (e, "without"))?;
                    if self.contains_key(&key) {
                        keys.push(key);
                    }
                }
                if !keys.is_empty() {
                    let builder = self.builder();
                    for key in keys {
                        builder.remove(&key);
                    }
                }
            }
        }
        Ok(())
    }
}

/// What evaluating something gives: its value (`None` is `void`), or why it stopped.
type Evaluated = Result<Option<RuntimeValue>, Stop>;

/// Why evaluation of something ends without a value of its own. Each function here passes one on
/// with `?`, except the ones for what it ends: a block, a function, a `try`, or a call into another
/// vat.
enum Stop {
    /// A `return` of the function being run.
    Return(Option<RuntimeValue>),
    /// A `break` or `continue` of a block of the function being run.
    Break {
        target_block: ExprId,
        val: Option<RuntimeValue>,
    },
    /// A call of a breaker's `break`, whose block or function may be any one around.
    Breaker {
        id: BreakerId,
        val: Option<RuntimeValue>,
    },
    /// An error where it arose, in the current frame still: see [`Vm::settle`].
    Raised(Box<Raised>),
    /// An `Error`, thrown or made of what was raised.
    Error(Arc<ErrorObject>),
    /// The end of the vat whose code is running, of which nothing more runs. It holds the error to
    /// give the host, if there's no live vat which can take it.
    EndedVat(Box<Option<EvalError>>),
    /// The end of the run.
    Host(Box<EvalError>),
}

/// An error which has no stack yet, and which may have no span yet either.
struct Raised {
    err: EvalError,
    /// The frames of the built-ins which it arose in.
    built_ins: BuiltInFrames,
}

impl Stop {
    fn raised(err: EvalError, built_ins: BuiltInFrames) -> Self {
        Self::Raised(Box::new(Raised { err, built_ins }))
    }

    /// Returns the value which it carries, for the collector.
    fn held_value(&self) -> Option<RuntimeValue> {
        match self {
            Self::Return(val) | Self::Break { val, .. } | Self::Breaker { val, .. } => val.clone(),
            Self::Error(err) => Some(RuntimeValue::Error(Arc::clone(err))),
            Self::Raised(_) | Self::EndedVat(_) | Self::Host(_) => None,
        }
    }
}

impl From<EvalError> for Stop {
    fn from(err: EvalError) -> Self {
        Self::raised(err, BuiltInFrames::default())
    }
}

/// A function of the program's which is to be called: a function by itself, a method, or a
/// constructor.
struct Callee {
    code: Rc<CodeUnit>,
    func_code_id: FuncCodeId,
    /// The function itself, if it's a value, which has what it captures.
    func_id: Option<FuncId>,
    /// The object or class which it's of, if it's of one, and at which level.
    class_env: Option<ClassEnv>,
    /// What stack traces call it, if it's a method.
    method_name: Option<FlanStringAtom>,
    guards: Rc<ResolvedFnGuards>,
}

/// A call into another vat which is running.
struct VatCall {
    callee_vat: VatId,
    /// How many frames were on the call stack when it was made.
    call_base: usize,
}

/// Evaluates compiled code by recursion: each kind of expression by a call of
/// [`Vm::eval`] for each of its parts.
///
/// **Whatever evaluates Flan code may collect garbage, and the collector can't find what's in a
/// Rust variable.** "What the collector sees" in `docs/development/implementation-notes.md` has the
/// rule for what has to be held meanwhile, and how.
pub(crate) struct Vm<'a> {
    heap: &'a mut SessionHeap,
    vats: &'a mut VatTable,
    current_vat: VatId,
    is_repl: bool,
    top_level: &'a HashMap<FlanStringAtom, TopLevelEntry>,
    last_value: &'a Option<RuntimeValue>,
    extra_gc_roots: &'a [RuntimeValue],
    checkpoint: Option<&'a mut CheckpointLog>,
    interrupt: Option<&'a InterruptSource>,
    call_stack: Vec<CallFrame>,
    /// Values which evaluation in progress needs, and which are nowhere else that the collector
    /// looks. Code which catches a [`Stop`] cuts this back to the length it had.
    held: Vec<RuntimeValue>,
    /// The frames of the functions whose arguments are being checked. The collector visits what
    /// they hold, as it does for those of `call_stack`.
    entering: Vec<CallFrame>,
    /// The calls into other vats which are running, the innermost last.
    vat_calls: Vec<VatCall>,
    /// How many `try`s and calls into vats are around the current code, any of which would make an
    /// `Error` of what is raised.
    handlers: usize,
    /// How far down the machine's stack evaluation may go.
    stack_limit: StackLimit,
    /// Active `Forwarder` stream reads (used to mark readers/streams stopped on
    /// `Ctrl-C` and bound nested `Forwarder` read depth).
    active_forwarder_reads: Vec<(Option<FormatReaderHandle>, ForwarderHandle)>,
}

impl<'a> Vm<'a> {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn run_root(
        code: Rc<CodeUnit>,
        heap: &'a mut SessionHeap,
        vats: &'a mut VatTable,
        current_vat: VatId,
        is_repl: bool,
        top_level: &'a HashMap<FlanStringAtom, TopLevelEntry>,
        last_value: &'a Option<RuntimeValue>,
        extra_gc_roots: &'a [RuntimeValue],
        checkpoint: Option<&'a mut CheckpointLog>,
        interrupt: Option<&'a InterruptSource>,
    ) -> Result<RootRunResult, EvalError> {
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
            call_stack: Vec::new(),
            held: Vec::new(),
            entering: Vec::new(),
            vat_calls: Vec::new(),
            handlers: 0,
            stack_limit: StackLimit::here(),
            active_forwarder_reads: Vec::new(),
        };
        vm.push_root_frame(&code, current_vat);
        let result = vm.eval_root(&code);
        let value = match vm.tell_supervisors_after_root(result) {
            Ok(val) => val,
            Err(stop) => vm.value_for_host(stop)?,
        };
        let root_frame = vm.call_stack.pop().expect("root call frame present");
        Ok(RootRunResult {
            value,
            root_locals: root_frame.locals,
        })
    }

    /// Pushes the frame which a whole program's code runs in.
    fn push_root_frame(&mut self, code: &Rc<CodeUnit>, vat_id: VatId) {
        self.call_stack.push(CallFrame {
            vat_id,
            code: Rc::clone(code),
            func_id: None,
            class_env: None,
            method_name: None,
            call_site: Site::Nowhere,
            is_transparent: false,
            is_outermost: false,
            built_ins: BuiltInFrames::default(),
            locals: vec![LocalSlot::Val(None); code.root_frame_size as usize],
        });
    }

    /// Evaluates a whole program's code in the frame just pushed for it.
    fn eval_root(&mut self, code: &CodeUnit) -> Evaluated {
        self.check_interrupt()
            .and_then(|()| self.eval(code, code.root_expr))
            .map_err(|mut stop| {
                self.locate(&mut stop, &code.program_span);
                self.settle(stop)
            })
    }

    /// Delivers what there is to tell the supervisors of the root and of all the vats beneath it,
    /// now that the code which a host ran there is done, and returns its `result`. After an error,
    /// that's only for an entry of a session, as otherwise the vat has ended.
    fn tell_supervisors_after_root(&mut self, result: Evaluated) -> Evaluated {
        let goes_on = match &result {
            Ok(_) => true,
            Err(Stop::Host(err)) => {
                self.is_repl && !(err.ends_run() || matches!(**err, EvalError::Exit(_)))
            }
            Err(_) => self.is_repl,
        };
        if self.vats.messages.is_none() || self.current_vat != VatId::ROOT || !goes_on {
            return result;
        }
        let held = match &result {
            Ok(val) => val.clone(),
            Err(stop) => stop.held_value(),
        };
        self.keeping(held, |vm| vm.tell_supervisors(true))?;
        result
    }

    /// Returns what the host gets where a run stops, with nothing around to catch that.
    fn value_for_host(&self, stop: Stop) -> Result<Option<RuntimeValue>, EvalError> {
        match stop {
            Stop::Return(val) | Stop::Break { val, .. } | Stop::Breaker { val, .. } => Ok(val),
            // One with a stack of another vat stays an `Error`, which says so.
            Stop::Error(err) => Err(match err.to_runtime_error() {
                Some(re) if err.has_own_stack() => EvalError::Runtime(re),
                _ => EvalError::Thrown(err),
            }),
            // With no error, this is only ever in a vat which something else has ended:
            // `call_into_vat()` makes it an `Error` in the first caller which hasn't. The vat here
            // is one which `run_root()` runs, and nothing else can end that. It's the root, which
            // no `Vat` stands for, or one that the host is making, of which only the top level
            // runs, and that calls into no other.
            Stop::EndedVat(err) => {
                Err(err.expect("only its own failure ends a vat which the host runs"))
            }
            Stop::Host(err) => Err(*err),
            Stop::Raised(_) => unreachable!("settled where it left the program"),
        }
    }

    // -----------------------------------------------------------------------
    // What evaluation holds, and how much of the machine's stack it takes
    // -----------------------------------------------------------------------

    /// Holds a value which is needed after something else is evaluated.
    fn hold(&mut self, val: RuntimeValue) {
        self.held.push(val);
    }

    /// Takes back the value held last.
    fn unhold(&mut self) -> RuntimeValue {
        self.held.pop().expect("a value is held")
    }

    /// Does `work`, which may collect, with `vals` held meanwhile.
    fn keeping<T>(
        &mut self,
        vals: impl IntoIterator<Item = RuntimeValue>,
        work: impl FnOnce(&mut Self) -> Result<T, Stop>,
    ) -> Result<T, Stop> {
        let base = self.held.len();
        self.held.extend(vals);
        let result = work(self);
        self.held.truncate(base);
        result
    }

    /// Fails if evaluation has used all of the machine's stack which it may.
    #[inline]
    fn check_stack(&self) -> Result<(), Stop> {
        if self.stack_limit.is_passed() {
            return Err(stack_overflow());
        }
        Ok(())
    }

    /// Stops the run if the host has asked for that.
    #[inline]
    fn check_interrupt(&self) -> Result<(), Stop> {
        if self.interrupt.is_some_and(InterruptSource::is_set) {
            return Err(EvalError::Interrupted.into());
        }
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Errors: where they are, and their stacks
    // -----------------------------------------------------------------------

    /// Gives an error which has no span yet the one in `span`, which is of the current frame's
    /// code, if there is one. Each expression does so as an error leaves it, so the innermost with
    /// a span is the one which counts.
    #[inline]
    fn locating(&self, mut result: Evaluated, span: &Span) -> Evaluated {
        if let Err(stop) = &mut result {
            self.locate(stop, span);
        }
        result
    }

    /// Does what [`Self::locating`] does, to what stopped the evaluation.
    #[cold]
    #[inline(never)]
    fn locate(&self, stop: &mut Stop, span: &Span) {
        if let Stop::Raised(raised) = stop
            && span_non_empty(span)
            && !self.frame().is_transparent
            && let EvalError::Runtime(err) = &mut raised.err
            && takes_span(err)
        {
            err.set_span(self.stamp(span));
        }
    }

    /// Makes what was raised in the current frame into an `Error`, with the stack as it is
    /// now, or ends the vat or the run by it. That's done as it leaves the function, or gets
    /// to a `try` or a call into a vat, and not where it arises, so that what's in between
    /// need just pass it on.
    fn settle(&mut self, stop: Stop) -> Stop {
        let Stop::Raised(raised) = stop else {
            return stop;
        };
        let Raised { err, built_ins } = *raised;
        match err {
            EvalError::Runtime(re) if !re.ends_run() && self.handlers > 0 => {
                let stack = ErrorStack::Raw(self.capture_stack(re.span().cloned(), built_ins));
                let problem = RuntimeValue::Data(Value::Pickle(re.problem().clone()));
                Stop::Error(self.make_raised_error(problem, stack))
            }
            EvalError::Runtime(re) => self.settle_last_error(re, built_ins),
            EvalError::Exit(status) => {
                if self.current_vat != VatId::ROOT {
                    let problem = Problem::Exited {
                        status: BigInt::from(status),
                    };
                    let failures =
                        self.end_vat(self.current_vat, VatEnding::new(problem, Vec::new()));
                    self.vats.pass_on(self.current_vat, failures);
                    return Stop::EndedVat(Box::new(Some(err)));
                }
                release_root(self.vats, self.heap);
                Stop::Host(Box::new(err))
            }
            EvalError::Interrupted => {
                self.abort_active_forwarder_reads();
                if self.is_repl {
                    self.end_interrupted_vats();
                } else {
                    release_root(self.vats, self.heap);
                }
                Stop::Host(Box::new(err))
            }
            other => Stop::Host(Box::new(other)),
        }
    }

    /// Settles an error which nothing catches, or which nothing may.
    fn settle_last_error(&mut self, re: RuntimeError, built_ins: BuiltInFrames) -> Stop {
        if re.ends_run() && self.current_vat != VatId::ROOT {
            let stack = if is_engine_failure(&re) {
                Vec::new()
            } else {
                self.capture_stack(re.span().cloned(), built_ins)
            };
            let ending = VatEnding::from_runtime_error(&re, stack);
            let failures = self.end_vat(self.current_vat, ending);
            self.vats.pass_on(self.current_vat, failures);
            return Stop::EndedVat(Box::new(Some(EvalError::Runtime(re))));
        }
        if re.ends_run() {
            if !self.is_repl {
                release_root(self.vats, self.heap);
            }
        } else if self.call_stack[1..]
            .iter()
            .any(|f| !f.code.is_internal && !f.is_transparent)
        {
            // Nothing makes an `Error` of this. But when an error leaves a function of the
            // program's, it takes an `iota`'s number. So we take one here too, since a session goes
            // on with the numbers after it.
            let vat = self.vats.get_mut(self.current_vat);
            vat.expect("active vat present").alloc_iota_id();
        }
        let re = self.relocate_if_system_error(re, built_ins);
        Stop::Host(Box::new(EvalError::Runtime(re)))
    }

    /// Ends a vat, and gives the failures to close files, in order.
    #[must_use = "a failure which no call raises is to be passed on"]
    fn end_vat(&mut self, vat_id: VatId, ending: VatEnding) -> Vec<RuntimeError> {
        end_vat_tree(self.vats, self.heap, vat_id, ending)
    }

    /// Makes `err` the error of a call at `call_site`, for an error which didn't come from the
    /// callee's own code, such as one about the arguments.
    fn error_of_call(&self, err: RuntimeError, call_site: Site, built_ins: &CallBuiltIns) -> Stop {
        Stop::raised(self.error_at(err, call_site), built_ins.for_call.clone())
    }

    /// Makes `err` an error in a built-in, which has a frame of its own.
    fn error_in(&self, err: EvalError, name: impl Into<BuiltInName>, source: &'static str) -> Stop {
        Stop::raised(err, BuiltInFrames::single(name, source))
    }

    /// Places at `call_site` an error returned by a built-in method or function, and gives it the
    /// frames of the built-ins which its stack must show:
    ///
    /// * An error in a built-in has the frame of that built-in, as one in a function of the
    ///   program's has the function's.
    /// * An error about how the call was made is the caller's, and has no such frame: a wrong
    ///   number of arguments, an unknown keyword, or a method which isn't there.
    /// * Where another built-in makes the call, the error has only the frames which that one gives.
    fn error_of_builtin_call(
        &self,
        err: EvalError,
        call_site: Site,
        name: &FlanStringAtom,
        source: &'static str,
        is_intrinsics: bool,
        built_ins: &CallBuiltIns,
    ) -> Stop {
        let err = attach_span(err, || self.span_at(call_site));
        match err {
            EvalError::Runtime(ref re)
                if !re.is_of_call()
                    && !is_missing_method_problem(re, is_intrinsics, name.as_ascii())
                    && !built_ins.is_callback =>
            {
                self.error_in(err, name.clone(), source)
            }
            _ => Stop::raised(err, built_ins.for_call.clone()),
        }
    }

    /// Places an error returned by a built-in method: see [`Self::error_of_builtin_call`].
    fn error_of_method(
        &self,
        err: EvalError,
        call_site: Site,
        name: &FlanStringAtom,
        built_ins: &CallBuiltIns,
    ) -> Stop {
        self.error_of_builtin_call(err, call_site, name, "core:base", false, built_ins)
    }

    /// Places an error returned by a built-in function, or one of the host's. An error which has
    /// its own location keeps that.
    fn error_of_function(
        &self,
        err: EvalError,
        call_site: Site,
        name: &FlanStringAtom,
        source: &'static str,
        built_ins: &CallBuiltIns,
    ) -> Stop {
        match err {
            EvalError::Runtime(re) => {
                let err = if re.is_self_located() {
                    EvalError::Runtime(re)
                } else {
                    self.error_at(re, call_site)
                };
                self.error_of_builtin_call(err, call_site, name, source, false, built_ins)
            }
            other => other.into(),
        }
    }

    /// Returns the `call_stack` base index of the currently active vat call
    /// (`0` when running at the root).
    fn active_vat_call_base(&self) -> usize {
        self.vat_calls.last().map_or(0, |call| call.call_base)
    }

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

    /// Returns how many of the current vat's calls are in progress. They're all of those since the
    /// call into it. A vat which is waiting takes no call, so none of its calls are further down.
    fn vat_depth(&self) -> usize {
        self.call_stack.len() - self.active_vat_call_base()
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
                    source: None,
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
                source: Some(Arc::clone(&frame.code.source)),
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
        // The root is among them if a supervisor of its own was being told of something. The session
        // goes on with that.
        let calls = self.vat_calls.iter().rev().map(|call| call.callee_vat);
        let interrupted: Vec<VatId> = calls.filter(|&vid| vid != VatId::ROOT).collect();
        // Pass 1: mark every interrupted call-chain vat `EndedByInterrupt`
        // before releasing any children so nested call-chain vats do not get
        // overwritten with `EndedByController`.
        for &vid in &interrupted {
            self.vats.mark_interrupted(vid);
        }
        // Pass 2: release each marked vat and end its idle descendants with
        // `EndedByController`.
        for &vid in &interrupted {
            let ending = VatEnding::new(Problem::EndedByInterrupt {}, Vec::new());
            let failures = self.end_vat(vid, ending);
            self.vats.pass_on(vid, failures);
        }
    }

    /// Collects garbage, if enough has been made since the last time: what nothing holds, of
    /// the frames, [`Self::held`], and the rest. `current_val` is held too, being the value
    /// which a function that's just ended returns.
    #[inline]
    fn collect_if_due(&mut self, current_val: Option<&RuntimeValue>) {
        if self.heap.should_gc_with_vats(self.vats) {
            self.collect(current_val);
        }
    }

    /// Collects garbage. (This is apart from [`Self::collect_if_due`] so that what it has isn't
    /// on the stack in each block.)
    #[cold]
    #[inline(never)]
    fn collect(&mut self, current_val: Option<&RuntimeValue>) {
        let top_level = self.top_level;
        let last_value = self.last_value;
        let extra_gc_roots = self.extra_gc_roots;
        let call_stack = &self.call_stack;
        let entering = &self.entering;
        let held = &self.held;
        let active_forwarder_reads = &self.active_forwarder_reads;
        let checkpoint = self.checkpoint.as_deref();
        let current_vat = self.current_vat;

        // The vats of `vat_calls` needn't be marked. A vat which hasn't ended is never taken away.
        // One which ended while it waited was ended by its controller, and the error for a vat
        // which is gone states the same.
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
            for (reader, fwd) in active_forwarder_reads {
                if let Some(r) = reader {
                    marker.mark_value(&RuntimeValue::FormatReader(r.clone()));
                }
                marker.mark_value(&RuntimeValue::Forwarder(fwd.clone()));
            }
            for frame in call_stack.iter().chain(entering) {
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
            for val in held {
                marker.mark_value(val);
            }
            if let Some(v) = current_val {
                marker.mark_value(v);
            }
            if let Some(cp) = checkpoint {
                marker.mark_checkpoint(cp);
            }
        });
    }

    // -----------------------------------------------------------------------
    // Expressions
    //
    // Each kind which has parts to evaluate has a method of its own, and those are
    // `#[inline(never)]`, as `eval()` would otherwise take the room on the stack of all of
    // them at each level.
    // -----------------------------------------------------------------------

    /// Evaluates an expression of the current frame's code, which `code` is.
    fn eval(&mut self, code: &CodeUnit, expr_id: ExprId) -> Evaluated {
        let expr = &code.exprs[expr_id.0 as usize];
        let site = Site::Expr(expr_id);
        self.check_stack()?;
        let result = match expr {
            CompiledExpr::Placeholder => unreachable!("placeholder expr never evaluated"),
            CompiledExpr::Literal(idx) => return Ok(Some(code.const_pool[idx.0 as usize].clone())),
            CompiledExpr::Void => return Ok(None),
            CompiledExpr::Var { loc, name, span } => return self.eval_var(*loc, name, span),
            CompiledExpr::Unary(e) => self.eval_unary(code, e, site),
            CompiledExpr::Binary(e) => self.eval_binary(code, e, site),
            CompiledExpr::Logical(e) => self.eval_logical(code, e),
            CompiledExpr::VoidWrangler { operands, .. } => self.eval_void_wrangler(code, operands),
            CompiledExpr::IsPresent { expr, .. } => self.eval_is_present(code, *expr, true),
            CompiledExpr::IsVoid { expr, .. } => self.eval_is_present(code, *expr, false),
            CompiledExpr::GuardCheck(e) => self.eval_guard_check(code, e, site),
            CompiledExpr::If(e) => self.eval_if(code, e),
            CompiledExpr::Block(e) => self.eval_block(code, expr_id, e),
            CompiledExpr::Loop { body, .. } => self.eval_loop(code, *body),
            CompiledExpr::Try(e) => self.eval_try(code, e),
            CompiledExpr::Throw(e) => self.eval_throw(code, e),
            CompiledExpr::Get(e) => self.eval_get(code, e, site),
            CompiledExpr::Call(e) => self.eval_call(code, expr_id, e),
            CompiledExpr::Index(e) => self.eval_index(code, e, site),
            CompiledExpr::MessageLiteral(e) => self.eval_message(code, expr_id, e),
            CompiledExpr::ApplyParts(e) => self.eval_apply_parts(code, expr_id, e),
            CompiledExpr::ApplyMessage(e) => self.eval_apply_message(code, expr_id, e),
            CompiledExpr::SuperConstruct(e) => self.eval_super_construct(code, e, site),
            CompiledExpr::SuperGet(e) => self.eval_super_get(e, site),
            CompiledExpr::SuperMethodCall(e) => self.eval_super_method_call(code, e, site),
            CompiledExpr::MakeFn(id) => Ok(self.eval_fn(*id)?),
            CompiledExpr::MakeClass(id) => self.eval_class(code, *id),
            CompiledExpr::StaticRef(e) => self.eval_static_ref(code, e),
            CompiledExpr::Return(e) => self.eval_return(code, e),
            CompiledExpr::LocalBreak(e) => self.eval_break(code, e),
            CompiledExpr::RecordChain { base, steps } => self.eval_record_chain(code, *base, steps),
            CompiledExpr::SpanWrap { expr, .. } => self.eval(code, *expr),
        };
        self.locating(result, expr.span())
    }

    #[inline(never)]
    fn eval_var(&self, loc: VarLoc, name: &FlanStringAtom, span: &Span) -> Evaluated {
        Ok(self.read_var_loc(loc, name, span)?)
    }

    /// Evaluates an expression which must have a value. `use_desc` describes what the value is for,
    /// and `span` is where that is. If there is no such span, `outer_span` is that of what it's
    /// part of.
    #[inline]
    fn eval_value(
        &mut self,
        code: &CodeUnit,
        expr_id: ExprId,
        use_desc: &str,
        span: &Span,
        outer_span: &Span,
    ) -> Result<RuntimeValue, Stop> {
        match self.eval(code, expr_id)? {
            Some(val) => Ok(val),
            None => Err(self.void_stop(use_desc, span_or(span, outer_span))),
        }
    }

    /// Evaluates an expression which must have a `boolean`, as a test.
    #[inline]
    fn eval_test(
        &mut self,
        code: &CodeUnit,
        expr_id: ExprId,
        span: &Span,
        outer_span: &Span,
    ) -> Result<bool, Stop> {
        match self.eval(code, expr_id)? {
            Some(RuntimeValue::Data(Value::Boolean(val))) => Ok(val),
            other => Err(self.not_a_test(other, span_or(span, outer_span))),
        }
    }

    #[cold]
    #[inline(never)]
    fn void_stop(&self, use_desc: &str, span: &Span) -> Stop {
        self.void_used(use_desc, span).into()
    }

    /// Makes the error of a test which isn't a `boolean`.
    #[cold]
    #[inline(never)]
    fn not_a_test(&self, val: Option<RuntimeValue>, span: &Span) -> Stop {
        let err = self.require_test(val, span);
        err.expect_err("it's not a `boolean`").into()
    }

    #[inline(never)]
    fn eval_unary(&mut self, code: &CodeUnit, e: &CompiledUnary, site: Site) -> Evaluated {
        let use_desc = "the receiver of a method call";
        let val = self.eval_value(code, e.operand, use_desc, &e.span, &e.span)?;
        self.unary_op(e.op, val, site)
    }

    #[inline(never)]
    fn eval_binary(&mut self, code: &CodeUnit, e: &CompiledBinary, site: Site) -> Evaluated {
        let use_desc = "a method argument";
        let left = self.eval_value(code, e.left, use_desc, &e.left_span, &e.span)?;
        self.hold(left);
        let right = self.eval_value(code, e.right, use_desc, &e.right_span, &e.span)?;
        let left = self.unhold();
        self.binary_op(e.op, left, right, site)
    }

    #[inline(never)]
    fn eval_logical(&mut self, code: &CodeUnit, e: &CompiledLogical) -> Evaluated {
        let mut val = self.eval_test(code, e.left, &e.left_span, &e.span)?;
        if val == e.is_and {
            val = self.eval_test(code, e.right, &e.right_span, &e.span)?;
        }
        Ok(Some(boolean(val)))
    }

    #[inline(never)]
    fn eval_void_wrangler(&mut self, code: &CodeUnit, operands: &[ExprId]) -> Evaluated {
        for operand in operands {
            if let Some(val) = self.eval(code, *operand)? {
                return Ok(Some(val));
            }
        }
        Ok(None)
    }

    #[inline(never)]
    fn eval_is_present(&mut self, code: &CodeUnit, expr_id: ExprId, wanted: bool) -> Evaluated {
        let is_present = self.eval(code, expr_id)?.is_some();
        Ok(Some(boolean(is_present == wanted)))
    }

    #[inline(never)]
    fn eval_guard_check(
        &mut self,
        code: &CodeUnit,
        e: &CompiledGuardCheck,
        site: Site,
    ) -> Evaluated {
        let val = self.eval(code, e.expr)?;
        if val.is_none() && !e.optional {
            let use_desc = "the value which a guard checks";
            return Err(self.void_stop(use_desc, span_or(&e.expr_span, &e.span)));
        }
        // Reading the guard evaluates nothing, and the check holds what it checks, so the value
        // needn't be held here.
        let guard = self.read_guard(&e.guard)?;
        if let Some(val) = &val {
            self.check_guard(&guard, val, site, &GuardedCall::NONE)?;
        }
        Ok(val)
    }

    #[inline(never)]
    fn eval_if(&mut self, code: &CodeUnit, e: &CompiledIf) -> Evaluated {
        if self.eval_test(code, e.test, &e.test_span, &e.span)? {
            return self.eval(code, e.then_branch);
        }
        match e.else_branch {
            Some(branch) => self.eval(code, branch),
            None => Ok(None),
        }
    }

    /// Evaluates the body of a loop, until a `break` or something else leaves it.
    #[inline(never)]
    fn eval_loop(&mut self, code: &CodeUnit, body: ExprId) -> Evaluated {
        loop {
            self.eval(code, body)?;
            self.collect_if_due(None);
            self.check_interrupt()?;
        }
    }

    #[inline(never)]
    fn eval_get(&mut self, code: &CodeUnit, e: &CompiledGet, site: Site) -> Evaluated {
        let use_desc = "the receiver of a getter call";
        let recv = self.eval_value(code, e.target, use_desc, &e.span, &e.span)?;
        self.get(recv, &e.name, &e.method_name, site)
    }

    #[inline(never)]
    fn eval_index(&mut self, code: &CodeUnit, e: &CompiledIndex, site: Site) -> Evaluated {
        let use_desc = "the receiver of a bracket form";
        let recv = self.eval_value(code, e.target, use_desc, &e.span, &e.span)?;
        self.hold(recv);
        let key = self.eval_value(code, e.key, "a bracket key", &e.key_span, &e.span)?;
        let recv = self.unhold();
        self.index(recv, key, site)
    }

    #[inline(never)]
    fn eval_call(&mut self, code: &CodeUnit, expr_id: ExprId, e: &CompiledCall) -> Evaluated {
        let Some(recv) = self.eval(code, e.target)? else {
            return Err(self.void_stop(receiver_use_desc(e.name.as_ref()), &e.span));
        };
        self.hold(recv);
        let use_desc = || match e.is_escape_call {
            true => "the value of a `break` or `return`",
            false => arg_use_desc(e.name.as_ref()),
        };
        let (pos_args, keywords) =
            self.eval_args(code, &e.pos_args, &e.kw_args, &e.span, use_desc)?;
        let recv = self.unhold();
        let built_ins = self.built_ins_of_call(expr_id);
        let site = Site::Expr(expr_id);
        self.call(recv, e.name.clone(), pos_args, keywords, site, built_ins)
    }

    /// Evaluates the arguments of a call at `span`, each held as the next are evaluated.
    /// `use_desc` describes what an argument is for.
    #[inline(never)]
    fn eval_args(
        &mut self,
        code: &CodeUnit,
        pos_args: &[PosArg],
        kw_args: &[KwArg],
        span: &Span,
        use_desc: impl Fn() -> &'static str,
    ) -> Result<(Vec<RuntimeValue>, BTreeMap<FlanStringAtom, RuntimeValue>), Stop> {
        let base = self.held.len();
        for (expr_id, arg_span) in pos_args {
            let Some(val) = self.eval(code, *expr_id)? else {
                return Err(self.void_stop(use_desc(), span_or(arg_span, span)));
            };
            self.hold(val);
        }
        for (_, expr_id, arg_span) in kw_args {
            let val = self.eval_value(code, *expr_id, "a keyword argument", arg_span, span)?;
            self.hold(val);
        }
        let mut pos_vals = self.held.split_off(base);
        let mut keywords = BTreeMap::new();
        if !kw_args.is_empty() {
            let kw_vals = pos_vals.drain(pos_args.len()..);
            keywords.extend(kw_args.iter().map(|(key, ..)| key.clone()).zip(kw_vals));
        }
        Ok((pos_vals, keywords))
    }

    #[inline(never)]
    fn eval_message(
        &mut self,
        code: &CodeUnit,
        expr_id: ExprId,
        e: &CompiledMessageLiteral,
    ) -> Evaluated {
        let use_desc = || "a message argument";
        let (pos_args, keywords) =
            self.eval_args(code, &e.pos_args, &e.kw_args, &e.span, use_desc)?;
        self.make_message(expr_id, e.name.clone(), pos_args, keywords)
    }

    /// Evaluates `super(...)`: the arguments, and then the constructor of the superclass.
    #[inline(never)]
    fn eval_super_construct(
        &mut self,
        code: &CodeUnit,
        e: &CompiledSuperConstruct,
        site: Site,
    ) -> Evaluated {
        let use_desc = || "a method argument";
        let (pos_args, keywords) =
            self.eval_args(code, &e.pos_args, &e.kw_args, &e.span, use_desc)?;
        self.construct_super(pos_args, keywords, site)
    }

    /// The frame's own class environment holds `this`.
    #[inline(never)]
    fn eval_super_method_call(
        &mut self,
        code: &CodeUnit,
        e: &CompiledSuperMethodCall,
        site: Site,
    ) -> Evaluated {
        let (this, class) = self.read_super_locs(e.this_loc, e.class_loc, &e.span)?;
        let use_desc = || arg_use_desc(Some(&e.name));
        let (pos_args, keywords) =
            self.eval_args(code, &e.pos_args, &e.kw_args, &e.span, use_desc)?;
        self.call_super_method(this, class, e.name.clone(), pos_args, keywords, site)
    }

    #[inline(never)]
    fn eval_super_get(&mut self, e: &CompiledSuperGet, site: Site) -> Evaluated {
        let (this, class) = self.read_super_locs(e.this_loc, e.class_loc, &e.span)?;
        let name = e.method_name.clone();
        self.call_super_method(this, class, name, Vec::new(), BTreeMap::new(), site)
    }

    #[inline(never)]
    fn eval_static_ref(&mut self, code: &CodeUnit, e: &CompiledStaticRef) -> Evaluated {
        let this = match e.this_loc {
            Some(loc) => self.read_implied_var(loc, "this", &e.span)?,
            None => None,
        };
        let target = self.eval(code, e.target)?;
        Ok(self.read_static_ref(e, target, this)?)
    }

    #[inline(never)]
    fn eval_return(&mut self, code: &CodeUnit, e: &CompiledReturn) -> Evaluated {
        let val = self.eval_escape(code, e.expr, e.optional, &e.expr_span, &e.span)?;
        Err(Stop::Return(val))
    }

    #[inline(never)]
    fn eval_break(&mut self, code: &CodeUnit, e: &CompiledLocalBreak) -> Evaluated {
        let val = self.eval_escape(code, e.expr, e.optional, &e.expr_span, &e.span)?;
        let target_block = e.target_block;
        Err(Stop::Break { target_block, val })
    }

    /// Evaluates the value, if there is one, which a `return` or `break` gives.
    fn eval_escape(
        &mut self,
        code: &CodeUnit,
        expr_id: Option<ExprId>,
        is_optional: bool,
        expr_span: &Option<Span>,
        span: &Span,
    ) -> Evaluated {
        let Some(expr_id) = expr_id else {
            return Ok(None);
        };
        let val = self.eval(code, expr_id)?;
        if val.is_none() && !is_optional {
            return Err(self.void_escape_error(expr_span.as_ref(), span).into());
        }
        Ok(val)
    }

    // -----------------------------------------------------------------------
    // Blocks and statements
    // -----------------------------------------------------------------------

    #[inline(never)]
    fn eval_block(&mut self, code: &CodeUnit, expr_id: ExprId, e: &CompiledBlock) -> Evaluated {
        if e.breaker.is_none() && !e.is_break_target {
            self.run_block(code, e)
        } else {
            self.run_block_to_break(code, expr_id, e)
        }
    }

    /// Runs a block which a `break` may leave.
    #[inline(never)]
    fn run_block_to_break(
        &mut self,
        code: &CodeUnit,
        expr_id: ExprId,
        e: &CompiledBlock,
    ) -> Evaluated {
        let base = self.held.len();
        let breaker_id = e.breaker.as_ref().map(|(slot, block_name)| {
            let iota_id = if e.is_breaker_reachable {
                self.alloc_iota_id()
            } else {
                system_iotas::INTERNAL_ID
            };
            self.bind_breaker(*slot, iota_id, block_name.clone())
        });
        let outcome = self.run_block(code, e);
        if let Some(breaker_id) = breaker_id {
            self.heap.finish_breaker(breaker_id);
        }
        let val = match outcome {
            Err(Stop::Break { target_block, val }) if target_block == expr_id => val,
            Err(Stop::Breaker { id, val }) if breaker_id == Some(id) => val,
            other => return other,
        };
        self.held.truncate(base);
        Ok(val)
    }

    /// Runs a block through its result. An escape which exits the block is not its result. So where
    /// the result must be a value, an escape with no value is still not an error.
    #[inline(never)]
    fn run_block(&mut self, code: &CodeUnit, e: &CompiledBlock) -> Evaluated {
        for stmt_id in &e.stmts {
            self.collect_if_due(None);
            self.run_stmt(code, *stmt_id)?;
        }
        self.collect_if_due(None);
        let Some(result) = &e.result else {
            return Ok(None);
        };
        let val = self.eval(code, result.expr)?;
        if val.is_none() && !result.optional {
            let span = span_or(&result.expr_span, &e.span);
            return Err(self.void_stop("the result of this block", span));
        }
        Ok(val)
    }

    #[inline(never)]
    fn run_stmt(&mut self, code: &CodeUnit, stmt_id: StmtId) -> Result<(), Stop> {
        let site = Site::Stmt(stmt_id);
        match &code.stmts[stmt_id.0 as usize] {
            CompiledStmt::Placeholder => unreachable!("placeholder stmt"),
            CompiledStmt::Expr(expr_id) => self.eval(code, *expr_id).map(|_| ()),
            CompiledStmt::Const(s) => self.run_const(code, s, site),
            CompiledStmt::Let(s) => self.run_let(code, s, site),
            CompiledStmt::Assign(s) => self.run_assign(code, s, site),
            CompiledStmt::FuncsRun { entries } => Ok(self.run_functions(entries)?),
            CompiledStmt::DefRun { entries, span } => self.run_definitions(code, entries, span),
            CompiledStmt::MemberGuard { guard, mode } => self.run_member_guard(guard, mode),
        }
    }

    #[inline(never)]
    fn run_const(&mut self, code: &CodeUnit, s: &CompiledConst, site: Site) -> Result<(), Stop> {
        let guard = self.read_stmt_guard(s.guard.as_ref(), &s.stmt_span)?;
        let val = self.eval_for_stmt(code, s.value, &s.stmt_span)?;
        if val.is_none() && !s.optional {
            let span = span_or(&s.value_span, &s.stmt_span);
            return Err(self.void_stop("the value of a `const`", span));
        }
        self.check_stmt_guard(&guard, &val, site)?;
        self.frame_mut().locals[s.slot as usize] = LocalSlot::Val(val);
        Ok(())
    }

    #[inline(never)]
    fn run_let(&mut self, code: &CodeUnit, s: &CompiledLet, site: Site) -> Result<(), Stop> {
        let guard = self.read_stmt_guard(s.guard.as_ref(), &s.stmt_span)?;
        let mut val = None;
        if let (Some(value), Some(value_span)) = (s.value, &s.value_span) {
            val = self.eval_for_stmt(code, value, &s.stmt_span)?;
            if val.is_none() && !s.optional {
                let span = span_or(value_span, &s.stmt_span);
                return Err(self.void_stop("the value of a `let`", span));
            }
            self.check_stmt_guard(&guard, &val, site)?;
        }
        self.bind_let(s.slot, s.boxed, guard, val);
        Ok(())
    }

    #[inline(never)]
    fn run_assign(&mut self, code: &CodeUnit, s: &CompiledAssign, site: Site) -> Result<(), Stop> {
        let guard = match &s.guard_mode {
            AssignGuardMode::Normal => None,
            AssignGuardMode::CheckedConstInit { guard, .. }
            | AssignGuardMode::InitGuardedCell { guard, .. } => Some(self.read_guard(guard)?),
            AssignGuardMode::SlotChecked { guard_slot, .. } => {
                let LocalSlot::Val(Some(guard)) = &self.frame().locals[*guard_slot as usize] else {
                    unreachable!("pre-evaluated const member guard present");
                };
                Some(guard.clone())
            }
        };
        let val = self.eval_for_stmt(code, s.value, &s.span)?;
        self.assign(s, guard, val, site)
    }

    /// Evaluates the value of the statement at `span`. (Its guard needn't be held meanwhile: a
    /// guard's name is that of a variable which can't change, and that holds it.)
    #[inline]
    fn eval_for_stmt(&mut self, code: &CodeUnit, expr_id: ExprId, span: &Span) -> Evaluated {
        let val = self.eval(code, expr_id);
        self.locating(val, span)
    }

    /// Checks the value of a declaration or an assignment, if it has both a guard and a
    /// value.
    fn check_stmt_guard(
        &mut self,
        guard: &Option<RuntimeValue>,
        val: &Option<RuntimeValue>,
        site: Site,
    ) -> Result<(), Stop> {
        match (guard, val) {
            (Some(guard), Some(val)) => self.check_guard(guard, val, site, &GuardedCall::NONE),
            _ => Ok(()),
        }
    }

    // -----------------------------------------------------------------------
    // `try` and `throw`
    // -----------------------------------------------------------------------

    #[inline(never)]
    fn eval_try(&mut self, code: &CodeUnit, e: &CompiledTry) -> Evaluated {
        let base = self.held.len();
        let mut result = self.eval_handled(code, e.body, &e.enclosing_span);
        self.held.truncate(base);
        if let Some(handler) = e.handler
            && let Err(Stop::Error(err)) = result
        {
            let err = self.renumber_internal_error(err);
            if let Some(slot) = e.catch_slot {
                let val = Some(RuntimeValue::Error(err));
                self.frame_mut().locals[slot as usize] = LocalSlot::Val(val);
            }
            result = match e.finally_block {
                Some(_) => self.eval_handled(code, handler, &e.enclosing_span),
                None => self.eval(code, handler),
            };
            self.held.truncate(base);
        }
        match e.finally_block {
            Some(finally_block) => self.finish_with(code, result, finally_block),
            None => result,
        }
    }

    /// Evaluates an expression which has something around it that handles an error, so that one
    /// raised in it has been made an `Error` when this returns.
    #[inline(never)]
    fn eval_handled(&mut self, code: &CodeUnit, expr_id: ExprId, span: &Span) -> Evaluated {
        self.handlers += 1;
        let mut result = self.eval(code, expr_id);
        if let Err(mut stop) = result {
            self.locate(&mut stop, span);
            result = Err(self.settle(stop));
        }
        self.handlers -= 1;
        result
    }

    /// Evaluates a `finally`, and then goes on with the outcome of the `try`, `result`. If the vat
    /// has ended, nothing more of it runs.
    #[inline(never)]
    fn finish_with(
        &mut self,
        code: &CodeUnit,
        result: Evaluated,
        finally_block: ExprId,
    ) -> Evaluated {
        let kept = match &result {
            Ok(val) => val.clone(),
            Err(Stop::EndedVat(_) | Stop::Host(_)) => return result,
            Err(_) if self.vats.is_ended(self.current_vat) => return result,
            Err(stop) => stop.held_value(),
        };
        self.keeping(kept, |vm| vm.eval(code, finally_block))?;
        result
    }

    #[inline(never)]
    fn eval_throw(&mut self, code: &CodeUnit, e: &CompiledThrow) -> Evaluated {
        let use_desc = "the problem of a `throw`";
        let problem = self.eval_value(code, e.problem, use_desc, &e.problem_span, &e.span)?;
        let error_span = span_or(&e.problem_span, &e.span);
        let Some((keywords, kw_span)) = &e.keywords else {
            return Err(self.throw(problem, error_span, &e.span));
        };
        self.check_problem(&problem, true, error_span)?;
        self.hold(problem);
        let use_desc = "the keyword arguments of a `throw`";
        let keywords = self.eval_value(code, *keywords, use_desc, kw_span, &e.span)?;
        let problem = self.unhold();
        Err(self.throw_with(problem, keywords, span_or(kw_span, &e.span), &e.span)?)
    }

    /// Checks that a value is one which can be the problem of a `throw`.
    fn check_problem(&self, problem: &RuntimeValue, braced: bool, span: &Span) -> Result<(), Stop> {
        if matches!(
            problem,
            RuntimeValue::Data(Value::Pickle(_)) | RuntimeValue::RuntimePickle(_)
        ) {
            return Ok(());
        }
        let err = problem_err(Problem::ThrowWrongValue {
            class_name: problem.class_name(),
            braced,
        });
        Err(EvalError::Runtime(err.with_span(self.stamp(span))).into())
    }

    /// Throws a problem, or an `Error` which there is already.
    #[inline(never)]
    fn throw(&mut self, problem: RuntimeValue, error_span: &Span, span: &Span) -> Stop {
        if let RuntimeValue::Error(err) = problem {
            return Stop::Error(err);
        }
        if let Err(stop) = self.check_problem(&problem, false, error_span) {
            return stop;
        }
        let stack = self.capture_stack(Some(self.stamp(span)), BuiltInFrames::default());
        Stop::Error(self.make_error_object(problem, None, ErrorStack::Raw(stack)))
    }

    /// Throws a problem with the `cause` and `stack` which its keywords give.
    #[inline(never)]
    fn throw_with(
        &mut self,
        problem: RuntimeValue,
        kw_val: RuntimeValue,
        kw_span: &Span,
        span: &Span,
    ) -> Result<Stop, Stop> {
        self.check_part(
            is_record(&kw_val),
            "keyword arguments",
            "Record",
            &kw_val,
            kw_span,
        )?;
        let collected = record_map(&kw_val);
        let unknown: Vec<FlanStringAtom> = collected
            .keys()
            .filter(|k| !matches!(k.as_ascii(), Some("cause" | "stack")))
            .cloned()
            .collect();
        if !unknown.is_empty() {
            return Err(Stop::from(EvalError::Runtime(
                problem_err(Problem::ThrowKeywordUnknown { keys: unknown })
                    .with_span(self.stamp(span)),
            )));
        }
        let mut cause: Option<Arc<ErrorObject>> = None;
        let mut stack: Option<ErrorStack> = None;
        for (key, kw_val) in &collected {
            match key.as_ascii() {
                Some("cause") => {
                    let RuntimeValue::Error(e) = kw_val else {
                        return Err(Stop::from(EvalError::Runtime(
                            problem_err(Problem::ThrowCauseNotError {
                                class_name: kw_val.class_name(),
                            })
                            .with_span(self.stamp(span)),
                        )));
                    };
                    cause = Some(Arc::clone(e));
                }
                Some("stack") => {
                    if !matches!(
                        kw_val,
                        RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)
                    ) {
                        return Err(Stop::from(EvalError::Runtime(
                            problem_err(Problem::ThrowStackNotArray {
                                class_name: kw_val.class_name(),
                            })
                            .with_span(self.stamp(span)),
                        )));
                    }
                    match validate_stack_array(kw_val) {
                        Ok(arr) => stack = Some(ErrorStack::Value(arr)),
                        Err(why) => {
                            return Err(Stop::from(EvalError::Runtime(
                                problem_err(Problem::ThrowStackNotWellFormed {
                                    why: FlanStringAtom::from(why),
                                })
                                .with_span(self.stamp(span)),
                            )));
                        }
                    }
                }
                _ => unreachable!("every keyword was checked above"),
            }
        }
        let stack = stack.unwrap_or_else(|| {
            let span = Some(self.stamp(span));
            ErrorStack::Raw(self.capture_stack(span, BuiltInFrames::default()))
        });
        Ok(Stop::Error(self.make_error_object(problem, cause, stack)))
    }

    /// Assigns `new_val` by the statement `stmt`. `guard` is the one which the statement itself
    /// evaluated or read, if any.
    #[inline(never)]
    fn assign(
        &mut self,
        stmt: &CompiledAssign,
        guard: Option<RuntimeValue>,
        new_val: Option<RuntimeValue>,
        site: Site,
    ) -> Result<(), Stop> {
        let CompiledAssign {
            target,
            ref name,
            optional,
            target_opt,
            ref value_span,
            span: ref stmt_span,
            member_kind,
            ref guard_mode,
            ..
        } = *stmt;
        if new_val.is_none() {
            let use_desc = if !optional {
                Some(match member_kind {
                    MemberVarKind::Instance => "the value of an instance variable",
                    MemberVarKind::Static => "the value of a static variable",
                    MemberVarKind::Local => "the value of an assignment",
                })
            } else if !target_opt {
                Some("the value of a variable not declared with `?`")
            } else {
                None
            };
            if let Some(use_desc) = use_desc {
                return Err(self
                    .void_used(use_desc, span_or(value_span, stmt_span))
                    .into());
            }
        }
        let cid = match target {
            AssignTarget::LocalVal(slot) => {
                self.frame_mut().locals[slot as usize] = LocalSlot::Val(new_val);
                return Ok(());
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
                return Err(Stop::from(EvalError::Runtime(
                    problem_err(Problem::NotAVariable {
                        reference: FlanStringAtom::from(flan_parse::variable_text_of(name)),
                    })
                    .with_span(self.stamp(stmt_span)),
                )));
            }
            AssignTarget::Unbound => {
                return Err(unbound_variable(name, self.stamp(stmt_span)).into());
            }
        };

        let cell = self.heap.cell(cid);
        // Only its constructor gives a class's variable its first value.
        if matches!(member_kind, MemberVarKind::Local)
            && cell.value.is_none()
            && let Some(ref not_yet) = cell.not_yet
        {
            return Err(not_yet_err(not_yet, name, true, self.stamp(stmt_span)).into());
        }
        let guard = match guard_mode {
            AssignGuardMode::Normal => cell.guard.clone(),
            _ => guard,
        };
        self.check_stmt_guard(&guard, &new_val, site)?;
        if matches!(guard_mode, AssignGuardMode::InitGuardedCell { .. })
            && let Some(guard) = guard
        {
            self.heap.init_cell_guard(cid, guard);
        }
        // An entry's checkpoint is of the session's own vat. What it changes in a child vat stays.
        let checkpoint = self
            .checkpoint
            .as_deref_mut()
            .filter(|_| self.current_vat == VatId::ROOT);
        self.heap.write_cell(cid, new_val, checkpoint);
        Ok(())
    }

    /// Does one of the statements which evaluate the guards of a class's members, in a
    /// constructor.
    #[inline(never)]
    fn run_member_guard(
        &mut self,
        guard: &CompiledGuardRef,
        mode: &MemberGuardMode,
    ) -> Result<(), Stop> {
        let guard = self.read_guard(guard)?;
        match mode {
            MemberGuardMode::StoreLocal(slot) => {
                self.frame_mut().locals[*slot as usize] = LocalSlot::Val(Some(guard));
            }
            MemberGuardMode::InitCell(level_slot) => {
                let cell = self.member_cell(*level_slot);
                self.heap.init_cell_guard(cell, guard);
            }
            MemberGuardMode::StoreStaticGuard {
                is_helper,
                fn_idx,
                arg_idx,
            } => self.store_static_guard(guard, *is_helper, *fn_idx, *arg_idx),
        }
        Ok(())
    }

    /// Returns the cell of a variable of the object which is being constructed.
    fn member_cell(&self, level_slot: u32) -> CellId {
        let env = self.frame().class_env.expect("in a constructor");
        let CaptureSlot::Cell(cell) = *self.read_level_slot(env, level_slot) else {
            unreachable!("member level slot holds CellId");
        };
        cell
    }

    fn store_static_guard(
        &mut self,
        guard: RuntimeValue,
        is_helper: bool,
        fn_idx: u32,
        arg_idx: Option<u32>,
    ) {
        let Some(ClassEnv::Static {
            receiver_cls_id,
            level_idx,
            ..
        }) = self.frame().class_env
        else {
            unreachable!("StoreStaticGuard inside static constructor");
        };
        let level =
            &mut self.heap.user_class_mut(receiver_cls_id).static_levels[level_idx as usize];
        let guards = if is_helper {
            let id = level.static_helper_ids[fn_idx as usize];
            let func = self.heap.func_mut(id);
            func.deferred_guards = None;
            &mut func.guards
        } else {
            &mut level.static_method_guards[fn_idx as usize]
        };
        let guards = Rc::make_mut(guards);
        match arg_idx {
            Some(i) => guards.arg_guards[i as usize] = Some(guard),
            None => guards.result_guard = Some(guard),
        }
    }

    /// Reads the variable `name` from its cell.
    #[inline]
    fn read_cell_val(
        &self,
        cid: CellId,
        name: &FlanStringAtom,
        span: &Span,
        source: &SourceEntry,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        let cell = self.heap.cell(cid);
        if cell.value.is_none()
            && let Some(ref not_yet) = cell.not_yet
        {
            return Err(not_yet_err(not_yet, name, false, stamp_span(span, source)));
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
            VarLoc::Unbound => FlanStringAtom::from(name),
            // The name is just for the error of its being unbound.
            _ => FlanStringAtom::empty(),
        };
        self.read_var_loc(loc, &name, span)
    }

    fn read_var_loc(
        &self,
        loc: VarLoc,
        name: &FlanStringAtom,
        span: &Span,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        let frame = self.frame();
        let src = &frame.code.source;
        match loc {
            VarLoc::ConstVal(Some(idx)) => Ok(Some(frame.code.const_pool[idx.0 as usize].clone())),
            VarLoc::ConstVal(None) => Ok(None),
            VarLoc::TopLevelCell(cid) => self.read_cell_val(cid, name, span, src),
            VarLoc::LocalVal(slot) => match &frame.locals[slot as usize] {
                LocalSlot::Val(v) => Ok(v.clone()),
                LocalSlot::Cell(cid) => self.read_cell_val(*cid, name, span, src),
            },
            VarLoc::LocalCell(slot) => match &frame.locals[slot as usize] {
                LocalSlot::Cell(cid) => self.read_cell_val(*cid, name, span, src),
                LocalSlot::Val(v) => Ok(v.clone()),
            },
            VarLoc::CaptureVal(idx) => {
                let fid = frame.func_id.expect("CaptureVal inside function frame");
                match &self.heap.func(fid).captures[idx as usize] {
                    CaptureSlot::Value(v) => Ok(v.clone()),
                    CaptureSlot::Cell(cid) => self.read_cell_val(*cid, name, span, src),
                }
            }
            VarLoc::CaptureCell(idx) => {
                let fid = frame.func_id.expect("CaptureCell inside function frame");
                match &self.heap.func(fid).captures[idx as usize] {
                    CaptureSlot::Cell(cid) => self.read_cell_val(*cid, name, span, src),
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
                    CaptureSlot::Cell(cid) => self.read_cell_val(*cid, name, span, src),
                }
            }
            VarLoc::LevelVal(slot) | VarLoc::LevelCell(slot) => {
                let env = frame.class_env.expect("Level inside class member frame");
                let cap_slot = self.read_level_slot(env, slot);
                match cap_slot {
                    CaptureSlot::Value(v) => Ok(v.clone()),
                    CaptureSlot::Cell(cid) => self.read_cell_val(*cid, name, span, src),
                }
            }
            VarLoc::Unbound => Err(unbound_variable(name, self.stamp(span))),
        }
    }

    /// Returns the guard which a name gives, in the current frame's code.
    fn read_guard(&self, g: &CompiledGuardRef) -> Result<RuntimeValue, EvalError> {
        let val = self.read_var_loc(g.loc, &g.name, &g.span)?;
        require_guard(val, g, self.cur_source())
    }

    /// Evaluates the guard, if any, of a declaration whose span is `stmt_span`.
    fn read_stmt_guard(
        &self,
        guard: Option<&CompiledGuardRef>,
        stmt_span: &Span,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        guard
            .map(|g| self.read_guard(g))
            .transpose()
            .map_err(|e| attach_span(e, || self.stamp(stmt_span)))
    }

    /// Makes the error of a use of `void`, at `span` in the current frame's code.
    fn void_used(&self, use_desc: &str, span: &Span) -> EvalError {
        EvalError::Runtime(
            problem_err(Problem::VoidUsed {
                use_desc: FlanStringAtom::from(use_desc),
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
        match val.ok_or_else(|| self.void_used("a test", span))? {
            RuntimeValue::Data(Value::Boolean(b)) => Ok(b),
            other => Err(EvalError::Runtime(
                problem_err(Problem::PartWrongClass {
                    part: FlanStringAtom::from("a test"),
                    expected: vec![FlanStringAtom::from("Boolean")],
                    class_name: other.class_name(),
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

    /// Returns the guard which a name gives in the code of `src`, whose variable `slot` is, for a
    /// function which was made before the guard could be read.
    fn read_deferred_guard(
        &self,
        slot: &Option<CaptureSlot>,
        g: &CompiledGuardRef,
        src: &Arc<SourceEntry>,
    ) -> Result<RuntimeValue, EvalError> {
        let val = match slot {
            Some(CaptureSlot::Value(v)) => v.clone(),
            Some(CaptureSlot::Cell(cid)) => self.read_cell_val(*cid, &g.name, &g.span, src)?,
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
                self.read_deferred_guard(&slot, g, &code.source)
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
                self.read_deferred_guard(&slot, &rg.guard, &code.source)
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

    fn read_guard_in_class(
        &self,
        cls_id: UserClassId,
        g: &CompiledGuardRef,
    ) -> Result<RuntimeValue, EvalError> {
        let cls = self.heap.user_class(cls_id);
        let src = &cls.code.source;
        let val = match g.loc {
            VarLoc::ConstVal(Some(idx)) => Some(cls.code.const_pool[idx.0 as usize].clone()),
            VarLoc::ConstVal(None) => None,
            VarLoc::TopLevelCell(cid) => self.read_cell_val(cid, &g.name, &g.span, src)?,
            VarLoc::ClassCaptureVal(idx) | VarLoc::ClassCaptureCell(idx) => {
                match &cls.captures[idx as usize] {
                    CaptureSlot::Value(v) => v.clone(),
                    CaptureSlot::Cell(cid) => self.read_cell_val(*cid, &g.name, &g.span, src)?,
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

    #[inline(never)]
    fn unary_op(&mut self, op: UnaryOp, val: RuntimeValue, site: Site) -> Evaluated {
        let op_name = match op {
            UnaryOp::Pos => "op +",
            UnaryOp::Neg => "op -",
            UnaryOp::Not => "op !",
            UnaryOp::BitNot => "op ~",
        };
        if is_user_defined(&val) {
            let name = FlanStringAtom::from(op_name);
            return self.call(
                val,
                Some(name),
                Vec::new(),
                BTreeMap::new(),
                site,
                CallBuiltIns::none(),
            );
        }
        builtin_unary(op, &val)
            .map(Some)
            .map_err(|e| self.error_of_op(e, op_name, op_name, site))
    }

    #[inline(never)]
    fn index(&mut self, recv: RuntimeValue, key: RuntimeValue, site: Site) -> Evaluated {
        if is_user_defined(&recv) {
            let name = FlanStringAtom::from("op []");
            return self.call(
                recv,
                Some(name),
                vec![key],
                BTreeMap::new(),
                site,
                CallBuiltIns::none(),
            );
        }
        builtin_index(&recv, &key).map_err(|e| self.error_of_op(e, "op []", "op []", site))
    }

    /// Makes the error of an operator which is a method, `op_name`, of a built-in class.
    fn error_of_op(
        &self,
        err: RuntimeError,
        op_name: &str,
        frame_name: &'static str,
        site: Site,
    ) -> Stop {
        let is_missing = is_missing_method_problem(&err, false, Some(op_name));
        let err = self.error_at(err, site);
        if is_missing {
            err.into()
        } else {
            self.error_in(err, frame_name, "core:base")
        }
    }

    #[inline(never)]
    fn binary_op(
        &mut self,
        op: BinaryOp,
        left: RuntimeValue,
        right: RuntimeValue,
        site: Site,
    ) -> Evaluated {
        let infix_name = binary_op_infix_name(op);
        if op == BinaryOp::As {
            match right {
                RuntimeValue::Class(target) => {
                    return self.coerce(left, CoercionTarget::Class(target), site);
                }
                RuntimeValue::Forwarder(target) => {
                    return self.coerce(left, CoercionTarget::Forwarder(target), site);
                }
                _ => {}
            }
        }
        if op == BinaryOp::InstanceOf
            && let RuntimeValue::Forwarder(target) = right
        {
            return self.call_forwarder(
                target,
                FlanStringAtom::from("op instanceof from"),
                vec![left],
                BTreeMap::new(),
                site,
                CallBuiltIns::single(infix_name, "core:base"),
            );
        }
        if let Some(op_name) = binary_op_method_name(op) {
            match &left {
                RuntimeValue::Forwarder(fwd) => {
                    return self.call_forwarder(
                        fwd.clone(),
                        FlanStringAtom::from(op_name),
                        vec![right],
                        BTreeMap::new(),
                        site,
                        CallBuiltIns::single(infix_name, "core:base"),
                    );
                }
                RuntimeValue::UserObject(oh) => {
                    return self.call_object_operator(oh.clone(), infix_name, op_name, right, site);
                }
                RuntimeValue::Class(ClassObject::UserClass(uh)) => {
                    return self.call_class_operator(uh.clone(), infix_name, op_name, right, site);
                }
                _ => {}
            }
        }
        let result = if op == BinaryOp::As {
            builtin_as(&left, &right).map(Some)
        } else {
            builtin_binary(op, &left, &right)
        };
        result.map_err(|e| self.error_in(self.error_at(e, site), infix_name, "core:base"))
    }

    #[inline(never)]
    fn get(
        &mut self,
        recv: RuntimeValue,
        name: &FlanStringAtom,
        method_name: &FlanStringAtom,
        site: Site,
    ) -> Evaluated {
        let is_built_in = match &recv {
            RuntimeValue::UserObject(_) | RuntimeValue::Forwarder(_) => {
                matches!(name.as_ascii(), Some("class" | "iota"))
            }
            RuntimeValue::Class(ClassObject::UserClass(_)) => matches!(
                name.as_ascii(),
                Some("class" | "iota" | "name" | "superclass")
            ),
            RuntimeValue::Vat(vh) => {
                if matches!(
                    name.as_ascii(),
                    Some("children" | "ended" | "endReason" | "loader")
                ) {
                    return Ok(self.vat_getter(vh, name));
                }
                true
            }
            RuntimeValue::Loader(loader) => {
                if name.as_ascii() == Some("needNext") {
                    return self.loader_need_next(*loader, site, &CallBuiltIns::none());
                }
                true
            }
            _ => true,
        };
        if !is_built_in {
            let name = method_name.clone();
            return self.call(
                recv,
                Some(name),
                Vec::new(),
                BTreeMap::new(),
                site,
                CallBuiltIns::none(),
            );
        }
        Ok(builtin_getter(&recv, name).map_err(|e| attach_span(e, || self.span_at(site)))?)
    }

    /// Calls the method `method_name` of `recv`, or if there's no name, calls `recv`.
    /// It's small, as each call of a function in the program has one on the stack.
    fn call(
        &mut self,
        recv: RuntimeValue,
        method_name: Option<FlanStringAtom>,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: CallBuiltIns,
    ) -> Evaluated {
        let is_function_call = match &method_name {
            None => true,
            Some(name) => name.as_ascii() == Some("op ()"),
        };
        match recv {
            RuntimeValue::Function(fh) if is_function_call => {
                let f = self.heap.func(fh.id);
                let callee = Callee {
                    code: Rc::clone(&f.code),
                    func_code_id: f.func_idx,
                    func_id: Some(fh.id),
                    class_env: None,
                    method_name: None,
                    guards: Rc::clone(&f.guards),
                };
                self.call_function(callee, pos_args, keywords, call_site, built_ins)
            }
            RuntimeValue::UserObject(ref oh) if self.is_own_method(&oh.class, &method_name) => {
                let name = method_name.unwrap_or_else(|| FlanStringAtom::from("op ()"));
                self.call_object_method(oh.clone(), name, pos_args, keywords, call_site, built_ins)
            }
            recv => self.call_built_in(recv, method_name, pos_args, keywords, call_site, built_ins),
        }
    }

    /// Returns whether a method of a user's object is one which its class has written: or if
    /// it has none of the name, whether an object has no such method of its own.
    fn is_own_method(&self, class: &UserClassHandle, method_name: &Option<FlanStringAtom>) -> bool {
        let Some(name) = method_name else {
            return true;
        };
        let has = || {
            self.heap
                .user_class(class.id)
                .method_table
                .contains_key(name)
        };
        !is_universal_object_method(name) && (name.as_ascii() != Some("op as") || has())
    }

    /// Calls a function of the program's: checks and binds the arguments, evaluates the body in
    /// a frame of its own, and checks the result.
    #[inline(never)]
    fn call_function(
        &mut self,
        callee: Callee,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: CallBuiltIns,
    ) -> Evaluated {
        let func_code_id = callee.func_code_id;
        let (guards, return_breaker) =
            self.enter_function(callee, pos_args, keywords, call_site, built_ins)?;
        self.run_function(func_code_id, &guards, return_breaker)
    }

    /// Checks a call's arguments, and pushes the function's frame with them. Returns its
    /// guards, and its breaker, if it needs one.
    #[inline(never)]
    fn enter_function(
        &mut self,
        callee: Callee,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: CallBuiltIns,
    ) -> Result<(Rc<ResolvedFnGuards>, Option<BreakerId>), Stop> {
        let Callee {
            code,
            func_code_id,
            func_id,
            class_env,
            method_name,
            guards,
        } = callee;
        let fc = &code.funcs[func_code_id.0 as usize];
        check_args(fc, &pos_args, &keywords)
            .map_err(|e| self.error_of_call(e, call_site, &built_ins))?;
        // A function of a `DefRun` may be called before the run's guards are evaluated.
        let guards = match func_id {
            Some(fid) if self.heap.func(fid).deferred_guards.is_some() => {
                self.resolve_deferred_func_guards(fid)?;
                Rc::clone(&self.heap.func(fid).guards)
            }
            _ => guards,
        };
        if self.vat_depth() >= MAX_CALL_DEPTH || self.call_stack.len() >= MAX_TOTAL_CALL_DEPTH {
            return Err(stack_overflow());
        }
        self.check_interrupt()?;
        let locals = bind_args(fc, pos_args, keywords)
            .map_err(|e| Stop::from(self.error_at(e, call_site)))?;
        let return_breaker_slot = fc.return_breaker_slot;
        let mut frame = CallFrame {
            vat_id: self.current_vat,
            code: Rc::clone(&code),
            func_id,
            class_env,
            method_name,
            call_site,
            is_transparent: false,
            is_outermost: built_ins.is_outermost,
            built_ins: built_ins.for_callee.clone(),
            locals,
        };
        if !fc.arg_guard_checks.is_empty() {
            frame = self.check_arg_guards(fc, &guards, frame, &built_ins)?;
        }
        let return_breaker = return_breaker_slot.map(|slot| {
            let id = system_iotas::INTERNAL_ID;
            let breaker = self.heap.alloc_breaker(id, self.current_vat, None);
            let breaker_id = breaker.id;
            frame.locals[slot as usize] = LocalSlot::Val(Some(RuntimeValue::Breaker(breaker)));
            breaker_id
        });
        self.call_stack.push(frame);
        Ok((guards, return_breaker))
    }

    /// Evaluates the body of the function whose frame has just been pushed, and pops it.
    #[inline(never)]
    fn run_function(
        &mut self,
        func_code_id: FuncCodeId,
        guards: &ResolvedFnGuards,
        return_breaker: Option<BreakerId>,
    ) -> Evaluated {
        let code = Rc::clone(&self.frame().code);
        let base = self.held.len();
        let outcome = self.eval(&code, code.funcs[func_code_id.0 as usize].body);
        self.held.truncate(base);
        self.finish_function(&code, func_code_id, guards, return_breaker, outcome)
    }

    /// Finishes a call of the function whose frame is on top, given what its body came to: checks
    /// the result, and pops the frame.
    #[inline(never)]
    fn finish_function(
        &mut self,
        code: &CodeUnit,
        func_code_id: FuncCodeId,
        guards: &ResolvedFnGuards,
        return_breaker: Option<BreakerId>,
        outcome: Evaluated,
    ) -> Evaluated {
        let fc = &code.funcs[func_code_id.0 as usize];
        let (result, is_returned) = match outcome {
            Err(Stop::Return(val)) => (Ok(val), true),
            Err(Stop::Breaker { id, val }) if return_breaker == Some(id) => (Ok(val), true),
            other => (other, false),
        };
        if let Some(breaker_id) = return_breaker {
            self.heap.finish_breaker(breaker_id);
        }
        // The result is checked in the function's frame, so an error of it has that in its
        // stack.
        let result =
            result.and_then(|val| self.check_result(fc, func_code_id, guards, val, is_returned));
        match result {
            Ok(val) => {
                self.call_stack.pop();
                self.collect_if_due(val.as_ref());
                Ok(val)
            }
            Err(stop) => Err(self.leave_function(stop, &fc.body_enclosing_span)),
        }
    }

    /// Pops the frame of a function which is being left without a result, and returns the
    /// reason to go on with. A frame which stack traces leave out is not for a
    /// function of the program's, so the error is for the caller's frame to
    /// settle.
    fn leave_function(&mut self, stop: Stop, span: &Span) -> Stop {
        let mut stop = stop;
        if !self.frame().is_transparent {
            self.locate(&mut stop, span);
            stop = self.settle(stop);
            if let Stop::Error(err) = stop {
                stop = Stop::Error(self.renumber_internal_error(err));
            }
        }
        self.call_stack.pop();
        stop
    }

    /// Checks what a function gives, by its result guard, if it has one. If it has none, the body
    /// must give a value unless the program marks its result with a `?`. But a `return` may still
    /// have no value.
    fn check_result(
        &mut self,
        fc: &FuncCode,
        func_code_id: FuncCodeId,
        guards: &ResolvedFnGuards,
        val: Option<RuntimeValue>,
        is_returned: bool,
    ) -> Evaluated {
        let site = Site::Result(func_code_id);
        match (&guards.result_guard, &val) {
            (Some(guard), Some(result)) => {
                self.check_guard(guard, result, site, &GuardedCall::NONE)?;
            }
            (Some(_), None) if !fc.result_guard.as_ref().is_some_and(|g| g.optional) => {
                return Err(self
                    .error_at(problem_err(Problem::VoidResult {}), site)
                    .into());
            }
            (None, None) if !fc.result_opt && !is_returned => {
                let use_desc = "the result of this function";
                return Err(self.void_used(use_desc, &fc.body_span).into());
            }
            _ => {}
        }
        Ok(val)
    }

    // -----------------------------------------------------------------------
    // Guards
    // -----------------------------------------------------------------------

    /// Checks a call's arguments with their guards. The errors are the caller's, so the
    /// callee's frame isn't on the call stack yet: it's in `entering`, which holds what it has.
    fn check_arg_guards(
        &mut self,
        fc: &FuncCode,
        guards: &ResolvedFnGuards,
        frame: CallFrame,
        built_ins: &CallBuiltIns,
    ) -> Result<CallFrame, Stop> {
        let call = GuardedCall {
            built_ins: built_ins.for_callee.clone(),
            is_outermost: built_ins.is_outermost,
            is_arg: true,
        };
        let call_site = frame.call_site;
        let at = self.entering.len();
        self.entering.push(frame);
        let result = fc.arg_guard_checks.iter().try_for_each(|check| {
            let arg = match &self.entering[at].locals[check.slot as usize] {
                LocalSlot::Val(Some(arg)) => arg.clone(),
                _ => return Ok(()),
            };
            match &guards.arg_guards[check.guard_idx as usize] {
                Some(guard) => self.check_guard(guard, &arg, call_site, &call),
                None => Ok(()),
            }
        });
        let frame = self.entering.pop().expect("the frame being entered");
        result.map(|()| frame)
    }

    /// Checks that `guard` accepts `val`, or fails at `site`. This holds them both.
    #[inline(never)]
    fn check_guard(
        &mut self,
        guard: &RuntimeValue,
        val: &RuntimeValue,
        site: Site,
        call: &GuardedCall,
    ) -> Result<(), Stop> {
        match guard {
            // A class's `.assertAccepts()` can't be overridden.
            RuntimeValue::Class(cls) => {
                if cls.is_instance(val) {
                    return Ok(());
                }
                let err = problem_err(Problem::NotAccepted {
                    guard_name: Some(cls.name()),
                    class_name: val.class_name(),
                    span: None,
                });
                Err(Stop::raised(
                    self.error_at(err, site),
                    call.built_ins.clone(),
                ))
            }
            // Nor can a `Guard`'s, and its frame is there only if it calls the program's code.
            RuntimeValue::Guard(gh) => {
                let mode = GuardCallMode::Implicit {
                    outer_built_ins: call.built_ins.clone(),
                    is_outermost: call.is_outermost,
                };
                self.assert_accepts(gh, val, site, &mode)
            }
            _ => {
                let mut built_ins = if call.built_ins.is_empty() {
                    CallBuiltIns::none()
                } else {
                    CallBuiltIns::same(call.built_ins.clone())
                };
                built_ins.is_outermost = call.is_outermost;
                if matches!(guard, RuntimeValue::Forwarder(_)) {
                    built_ins.is_implicit_guard = true;
                    built_ins.is_checking_arg = call.is_arg;
                }
                let name = Some(FlanStringAtom::from("assertAccepts"));
                self.keeping([guard.clone(), val.clone()], |vm| {
                    let args = vec![val.clone()];
                    vm.call(guard.clone(), name, args, BTreeMap::new(), site, built_ins)
                })?;
                Ok(())
            }
        }
    }

    /// Does what a built-in `Guard`'s `.assertAccepts()` does.
    fn assert_accepts(
        &mut self,
        gh: &GuardHandle,
        item: &RuntimeValue,
        site: Site,
        mode: &GuardCallMode,
    ) -> Result<(), Stop> {
        let guard = RuntimeValue::Guard(gh.clone());
        let accepts = self.keeping([guard.clone(), item.clone()], |vm| {
            vm.guard_accepts(&guard, item, site, mode)
        })?;
        if accepts {
            return Ok(());
        }
        let class_name = item.class_name();
        let err = problem_err(match &gh.span {
            Some(span) => Problem::NotAccepted {
                guard_name: None,
                class_name,
                span: Some(span.clone()),
            },
            None => Problem::NotAccepted {
                guard_name: Some(gh.name.clone()),
                class_name,
                span: None,
            },
        });
        Err(Stop::raised(
            self.error_at(err, site),
            mode.own_error_frames(),
        ))
    }

    /// Returns whether `guard` accepts `item`: both of which the caller holds, and so holds
    /// their parts.
    fn guard_accepts(
        &mut self,
        guard: &RuntimeValue,
        item: &RuntimeValue,
        site: Site,
        mode: &GuardCallMode,
    ) -> Result<bool, Stop> {
        self.check_stack()?;
        let raise = |vm: &Self, err| Stop::raised(vm.error_at(err, site), mode.own_error_frames());
        let gh = match guard {
            RuntimeValue::Class(cls) => return Ok(cls.is_instance(item)),
            RuntimeValue::Guard(gh) => gh,
            RuntimeValue::UserObject(_) | RuntimeValue::Forwarder(_) => {
                let built_ins = mode.callback_built_ins_for(guard);
                let name = Some(FlanStringAtom::from("accepts"));
                let args = vec![item.clone()];
                let result =
                    self.call(guard.clone(), name, args, BTreeMap::new(), site, built_ins)?;
                return boolean_of(result).map_err(|actual| {
                    let err = problem_err(Problem::MethodResult {
                        method_name: FlanStringAtom::from("accepts"),
                        expected: FlanStringAtom::from("a `Boolean`"),
                        actual,
                    });
                    raise(self, err)
                });
            }
            other => {
                let err = missing_method_error(other, &FlanStringAtom::from("accepts"));
                return Err(raise(self, err));
            }
        };
        match self.heap.guard(gh.id).kind.clone() {
            GuardKind::Exact(expected) => item.data_equals(&expected).map_err(|e| raise(self, e)),
            GuardKind::Union(members) => {
                for member in &members {
                    if self.guard_accepts(member, item, site, mode)? {
                        return Ok(true);
                    }
                }
                Ok(false)
            }
            GuardKind::ArrayOf(element) => {
                let is_array = matches!(
                    item,
                    RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)
                );
                if !is_array || array_size(item) != array_len(item) {
                    return Ok(false);
                }
                for i in 0..array_len(item) {
                    let val = array_get(item, i).expect("dense array element exists");
                    if !self.guard_accepts(&element, &val, site, mode)? {
                        return Ok(false);
                    }
                }
                Ok(true)
            }
            GuardKind::From(predicate) => {
                let built_ins = mode.callback_built_ins_for(&predicate);
                let args = vec![item.clone()];
                let result = self.call(predicate, None, args, BTreeMap::new(), site, built_ins)?;
                boolean_of(result).map_err(|actual| {
                    let err = problem_err(Problem::GivenFunctionResult {
                        callee: FlanStringAtom::from("function"),
                        name: FlanStringAtom::from("from"),
                        expected: FlanStringAtom::from("a `Boolean`"),
                        actual,
                    });
                    raise(self, err)
                })
            }
        }
    }

    // -----------------------------------------------------------------------
    // Methods which visit a collection's elements
    // -----------------------------------------------------------------------

    /// Calls `forEach`, `map`, or `filter` of an array, record, string, or blob.
    fn visit(
        &mut self,
        recv: &RuntimeValue,
        method: Visiting,
        callback: &RuntimeValue,
        site: Site,
    ) -> Evaluated {
        // What `map` makes is held after these two.
        self.keeping([recv.clone(), callback.clone()], |vm| {
            let mut call = |vm: &mut Self, key: Value, val: RuntimeValue| {
                vm.call(
                    callback.clone(),
                    None,
                    vec![RuntimeValue::Data(key), val],
                    BTreeMap::new(),
                    site,
                    CallBuiltIns::single(method.name(), "core:base"),
                )
            };
            match recv {
                RuntimeValue::Data(Value::String(s)) => vm.visit_string(s, method, &mut call),
                RuntimeValue::Data(Value::Blob(b)) => vm.visit_blob(b, method, &mut call),
                RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_) => {
                    vm.visit_record(recv, method, &mut call)
                }
                _ => vm.visit_array(recv, method, &mut call),
            }
        })
        .map_err(|stop| match stop {
            Stop::Raised(raised) if raised.err_has_no_place() => {
                let err = attach_span(raised.err, || self.span_at(site));
                self.error_in(err, method.name(), "core:base")
            }
            other => other,
        })
    }

    fn visit_array(
        &mut self,
        source: &RuntimeValue,
        method: Visiting,
        call: Visitor<'_, Self>,
    ) -> Evaluated {
        let mut out = RuntimeArrayBuilder::new();
        let mut changed = array_len(source) != array_size(source) && method == Visiting::Filter;
        for (idx, elem) in ArrayView::of_array(source).elements() {
            let elem = elem.to_value();
            let result = call(self, Value::int(idx), elem.clone())?;
            match method {
                Visiting::Map => {
                    out.push_holes(idx - out.len())
                        .map_err(EvalError::Runtime)?;
                    changed |= !result.as_ref().is_some_and(|val| val.same_identity(&elem));
                    match result {
                        Some(val) => {
                            self.hold(val.clone());
                            out.push(val).map_err(EvalError::Runtime)?;
                        }
                        None => out.push_holes(1).map_err(EvalError::Runtime)?,
                    }
                }
                Visiting::Filter => {
                    if expect_filter_bool(result)? {
                        out.push(elem).map_err(EvalError::Runtime)?;
                    } else {
                        changed = true;
                    }
                }
                Visiting::ForEach => {}
            }
        }
        if method == Visiting::ForEach {
            return Ok(None);
        }
        if !changed {
            return Ok(Some(source.clone()));
        }
        if method == Visiting::Map {
            out.push_holes(array_len(source) - out.len())
                .map_err(EvalError::Runtime)?;
        }
        Ok(Some(out.finish().map_err(EvalError::Runtime)?))
    }

    fn visit_record(
        &mut self,
        source: &RuntimeValue,
        method: Visiting,
        call: Visitor<'_, Self>,
    ) -> Evaluated {
        let mut out = BTreeMap::new();
        let mut changed = false;
        for (key, val) in record_map(source) {
            let symbol = Value::symbol(key.clone()).map_err(EvalError::Runtime)?;
            let result = call(self, symbol, val.clone())?;
            match method {
                Visiting::Map => {
                    changed |= !result.as_ref().is_some_and(|new| new.same_identity(&val));
                    if let Some(new) = result {
                        self.hold(new.clone());
                        out.insert(key, new);
                    }
                }
                Visiting::Filter => {
                    if expect_filter_bool(result)? {
                        out.insert(key, val);
                    } else {
                        changed = true;
                    }
                }
                Visiting::ForEach => {}
            }
        }
        if method == Visiting::ForEach {
            return Ok(None);
        }
        if !changed {
            return Ok(Some(source.clone()));
        }
        Ok(Some(
            RuntimeValue::from_record_map(out).map_err(EvalError::Runtime)?,
        ))
    }

    fn visit_string(
        &mut self,
        source: &FlanString,
        method: Visiting,
        call: Visitor<'_, Self>,
    ) -> Evaluated {
        let mut out = FlanStringAtomBuf::with_capacity(source.code_point_len());
        let mut out_u16_len = 0;
        let mut pos = 0;
        while let Some(c) = FabricChar::at(source, pos) {
            let result = call(self, Value::int(pos), RuntimeValue::Data(Value::Char(c)))?;
            if method == Visiting::Map {
                let new = expect_map_char(result)?.code_point();
                out_u16_len = check_string_map_utf16_bound(out_u16_len, new)?;
                out.push_code_point(new).expect("valid code point");
            }
            pos += 1;
        }
        Ok((method == Visiting::Map).then(|| RuntimeValue::Data(Value::string(out.into_atom()))))
    }

    fn visit_blob(
        &mut self,
        source: &FabricBlob,
        method: Visiting,
        call: Visitor<'_, Self>,
    ) -> Evaluated {
        let mut out = Vec::with_capacity(source.len());
        for (i, byte) in source.pieces().flatten().enumerate() {
            let byte = RuntimeValue::Data(Value::int(usize::from(*byte)));
            let result = call(self, Value::int(i), byte)?;
            if method == Visiting::Map {
                out.push(expect_map_byte(result)?);
            }
        }
        Ok((method == Visiting::Map).then(|| RuntimeValue::Data(Value::blob(out))))
    }

    /// Calls a method which isn't written in Flan, or a built-in function, or what a class or a
    /// forwarder stands for. There is a method here for each kind of receiver whose methods can
    /// evaluate Flan code, or need more than the values; the rest are in `methods.rs`.
    #[inline(never)]
    fn call_built_in(
        &mut self,
        recv: RuntimeValue,
        method_name: Option<FlanStringAtom>,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: CallBuiltIns,
    ) -> Evaluated {
        let name = method_name.unwrap_or_else(|| FlanStringAtom::from("op ()"));
        let visiting = Visiting::of_call(&recv, &name, &pos_args, &keywords, self.heap)
            .map_err(|e| self.error_of_method(e, call_site, &name, &built_ins))?;
        if let Some(method) = visiting {
            return self.visit(&recv, method, &pos_args[0], call_site);
        }

        match (&recv, name.as_ascii()) {
            (RuntimeValue::Class(ClassObject::UserClass(uh)), _) => {
                self.call_class(uh, name, pos_args, keywords, call_site, built_ins)
            }
            (RuntimeValue::HostFn(function), Some("op ()")) => {
                self.call_host_function(function, &pos_args, &keywords, call_site, &built_ins)
            }
            (RuntimeValue::BuiltinFn(function), Some("op ()")) => {
                self.call_built_in_function(*function, &pos_args, &keywords, call_site, &built_ins)
            }
            (RuntimeValue::Forwarder(fwd), method) if !method.is_some_and(is_forwarders_own) => {
                self.call_forwarder(fwd.clone(), name, pos_args, keywords, call_site, built_ins)
            }
            (RuntimeValue::Vats(vats), Some("make")) => {
                self.check_arg_count(&name, 0..=1, &pos_args, call_site, &built_ins)?;
                check_allowed_keywords(&name, &keywords, &["fileSystem", "grant", "supervisor"])
                    .map_err(|e| self.error_of_call(e, call_site, &built_ins))?;
                let program = pos_args.first();
                self.make_vat(vats.clone(), program, &keywords, call_site, &built_ins)
            }
            (RuntimeValue::Vat(vat), Some("init")) => {
                self.init_vat(vat, pos_args, keywords, call_site, built_ins)
            }
            (
                RuntimeValue::Vat(vat),
                Some(
                    "end" | "reap" | "get children" | "get ended" | "get endReason" | "get loader",
                ),
            ) => self.control_vat(vat, &name, &pos_args, &keywords, call_site, &built_ins),
            (
                RuntimeValue::Loader(loader),
                Some(
                    "addModule" | "addName" | "addProgram" | "exportsOf" | "fail" | "get needNext",
                ),
            ) => self.call_loader(*loader, &name, &pos_args, &keywords, call_site, &built_ins),
            (RuntimeValue::Breaker(breaker), Some("break")) => {
                self.check_arg_count(&name, 0..=1, &pos_args, call_site, &built_ins)?;
                self.check_no_keywords(&name, &keywords, call_site, &built_ins)?;
                let value = pos_args.into_iter().next();
                Err(self.call_break(breaker, &name, value, call_site, &built_ins))
            }
            (RuntimeValue::Guard(guard), Some("accepts" | "assertAccepts")) => {
                self.check_arg_count(&name, 1..=1, &pos_args, call_site, &built_ins)?;
                self.check_no_keywords(&name, &keywords, call_site, &built_ins)?;
                self.call_guard(guard, name, &pos_args[0], call_site)
            }
            (RuntimeValue::Class(ClassObject::Class(BuiltinClass::Error)), Some("op new")) => {
                let error = self
                    .construct_error(pos_args, &keywords, call_site, &built_ins.for_call)
                    .map_err(|e| self.error_of_method(e, call_site, &name, &built_ins))?;
                Ok(Some(RuntimeValue::Error(error)))
            }
            (RuntimeValue::Intrinsics { .. }, Some("interpolate")) => {
                self.interpolate(&name, pos_args, &keywords, call_site, &built_ins)
            }
            (RuntimeValue::Intrinsics { .. }, Some(method))
                if pos_args.len() == 2
                    && keywords.is_empty()
                    && is_users_infix(method, &pos_args) =>
            {
                self.call_users_infix(method, &pos_args[0], &pos_args[1], call_site)
            }
            (RuntimeValue::DataFormat(format), Some("readToEnd"))
                if *format != DataFormatKind::Debug
                    && pos_args.len() == 1
                    && keywords.is_empty()
                    && let RuntimeValue::Forwarder(fwd) = &pos_args[0] =>
            {
                self.read_forwarder(None, fwd.clone(), &name, call_site, &built_ins, |host| {
                    read_to_end(*format, fwd.clone(), host)
                })
            }
            (RuntimeValue::FormatReader(reader), Some("read"))
                if pos_args.is_empty()
                    && keywords.is_empty()
                    && let Some(fwd) = reader.forwarder_stream() =>
            {
                let (of, fwd) = (Some(reader.clone()), fwd.clone());
                self.read_forwarder(of, fwd, &name, call_site, &built_ins, |host| {
                    read_format_reader(reader.clone(), host)
                })
            }
            _ => self.call_data_method(&recv, &name, &pos_args, &keywords, call_site, &built_ins),
        }
    }

    /// Calls a method which needs no more than its receiver and arguments, and evaluates nothing.
    #[inline(never)]
    fn call_data_method(
        &mut self,
        recv: &RuntimeValue,
        name: &FlanStringAtom,
        pos_args: &[RuntimeValue],
        keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Evaluated {
        let current_vat = self.current_vat;
        let vat = self.vats.get_mut(current_vat).expect("active vat present");
        // What system Flan's own file system opens has no number either.
        let mut internal_id = system_iotas::INTERNAL_ID;
        let next_iota_id = match recv {
            RuntimeValue::FileSystem(files) if files.id() == internal_id => &mut internal_id,
            _ => &mut vat.next_iota_id,
        };
        let result = builtin_method(
            recv,
            name,
            pos_args,
            keywords,
            current_vat,
            next_iota_id,
            self.heap,
            self.interrupt,
        );
        result.map_err(|e| {
            let is_intrinsics = matches!(recv, RuntimeValue::Intrinsics { .. });
            self.error_of_builtin_call(e, call_site, name, "core:base", is_intrinsics, built_ins)
        })
    }

    /// Fails if a call of a built-in method has a number of arguments which it doesn't take.
    fn check_arg_count(
        &self,
        name: &FlanStringAtom,
        allowed: RangeInclusive<usize>,
        pos_args: &[RuntimeValue],
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Result<(), Stop> {
        check_positional_count(name, *allowed.start(), Some(*allowed.end()), pos_args.len())
            .map_err(|e| self.error_of_call(e, call_site, built_ins))
    }

    /// Fails if a call of a built-in method which takes no keywords has one.
    fn check_no_keywords(
        &self,
        name: &FlanStringAtom,
        keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Result<(), Stop> {
        check_no_keywords(name, keywords).map_err(|e| self.error_of_call(e, call_site, built_ins))
    }

    /// Calls a method of a class which is written in Flan.
    #[inline(never)]
    fn call_class(
        &mut self,
        uh: &UserClassHandle,
        name: FlanStringAtom,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: CallBuiltIns,
    ) -> Evaluated {
        if name.as_ascii() == Some("op new") {
            return self.construct_user_object(uh.clone(), pos_args, keywords, call_site);
        }
        // Every class has these, also before it's ready.
        let is_universal = is_universal_class_method(&name);
        let class = self.heap.user_class(uh.id);
        let is_missing_conversion = class.ready
            && !class.static_method_table.contains_key(&name)
            && matches!(name.as_ascii(), Some("op as" | "op as from"));
        if is_universal || is_missing_conversion {
            let recv = RuntimeValue::Class(ClassObject::UserClass(uh.clone()));
            return self
                .call_data_method(&recv, &name, &pos_args, &keywords, call_site, &built_ins);
        }
        self.call_class_method(uh.clone(), name, pos_args, keywords, call_site, built_ins)
    }

    /// Calls a function of the host's.
    #[inline(never)]
    fn call_host_function(
        &mut self,
        function: &HostFnHandle,
        pos_args: &[RuntimeValue],
        keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Evaluated {
        let (name, arity) = (function.name(), function.arity());
        self.check_arg_count(name, arity..=arity, pos_args, call_site, built_ins)?;
        self.check_no_keywords(name, keywords, call_site, built_ins)?;
        let result = function.invoke(pos_args, &mut HostFnContext::new(self.vats));
        result.map_err(|e| self.error_of_function(e, call_site, name, "core:base", built_ins))
    }

    /// Calls a built-in function.
    #[inline(never)]
    fn call_built_in_function(
        &mut self,
        function: BuiltinFn,
        pos_args: &[RuntimeValue],
        keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Evaluated {
        let makes_guard = matches!(
            function,
            BuiltinFn::GuardsArrayOf
                | BuiltinFn::GuardsExact
                | BuiltinFn::GuardsFrom
                | BuiltinFn::GuardsOneOf
                | BuiltinFn::GuardsUnion
        );
        let result = if makes_guard {
            let is_internal = self.is_internal_frame();
            let vat_id = self.current_vat;
            let vat = self.vats.get_mut(vat_id).expect("active vat present");
            let mut alloc_iota = || {
                if is_internal {
                    system_iotas::INTERNAL_ID
                } else {
                    vat.alloc_iota_id()
                }
            };
            let heap = &mut *self.heap;
            call_guard_constructor(function, pos_args, keywords, heap, vat_id, &mut alloc_iota)
                .map(Some)
        } else {
            call_builtin_fn(function, pos_args, keywords)
        };
        result.map_err(|e| {
            let name = FlanStringAtom::from(function.name());
            self.error_of_function(e, call_site, &name, function.source(), built_ins)
        })
    }

    /// Calls a method by which its maker controls a vat, but for `init()`.
    #[inline(never)]
    fn control_vat(
        &mut self,
        vat: &VatObjHandle,
        name: &FlanStringAtom,
        pos_args: &[RuntimeValue],
        keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Evaluated {
        let arity = usize::from(name.as_ascii() == Some("reap"));
        self.check_arg_count(name, arity..=arity, pos_args, call_site, built_ins)?;
        self.check_no_keywords(name, keywords, call_site, built_ins)?;
        match name.as_ascii() {
            Some("end") => {
                let ending = VatEnding::new(Problem::EndedByController {}, Vec::new());
                let id = vat.target_vat();
                let mut failures = self.end_vat(id, ending).into_iter();
                if self.vats.is_ended(self.current_vat) {
                    self.vats.pass_on(id, failures.collect());
                    return Err(Stop::EndedVat(Box::new(None)));
                }
                let first = failures.next();
                self.vats.pass_on(id, failures.collect());
                let result = match first {
                    None => Ok(None),
                    Some(failure) => {
                        let error = EvalError::Runtime(failure);
                        Err(self.error_of_method(error, call_site, name, built_ins))
                    }
                };
                self.tell_supervisors_after(result)
            }
            Some("reap") => {
                self.reap_vat(vat, &pos_args[0])
                    .map_err(|e| self.error_of_method(e, call_site, name, built_ins))?;
                Ok(None)
            }
            getter => {
                let getter = getter.and_then(|name| name.strip_prefix("get "));
                Ok(self.vat_getter(vat, &FlanStringAtom::from(getter.expect("a getter"))))
            }
        }
    }

    /// Returns what a call of a breaker's `break()` stops the evaluation with.
    #[inline(never)]
    fn call_break(
        &self,
        breaker: &BreakerHandle,
        name: &FlanStringAtom,
        value: Option<RuntimeValue>,
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Stop {
        let fail = |problem| {
            let err = self.error_at(problem_err(problem), call_site);
            self.error_of_method(err, call_site, name, built_ins)
        };
        let entry = self.heap.breaker(breaker.id);
        if !entry.active {
            return fail(Problem::BreakerFinished {
                role: FlanStringAtom::from(if entry.is_exit {
                    "exit"
                } else {
                    VarId::BREAKER_ROLE
                }),
                name: entry.block_name.clone(),
            });
        }
        if !entry.is_exit {
            return Stop::Breaker {
                id: breaker.id,
                val: value,
            };
        }
        let status = match &value {
            None => 0,
            Some(RuntimeValue::Data(Value::Int(n))) => match u8::try_from(n.as_bigint()) {
                Ok(status) => status,
                Err(_) => {
                    return fail(Problem::ArgOutOfRange {
                        callee: FlanStringAtom::from("method"),
                        name: name.clone(),
                        index: BigInt::from(1),
                        min: BigInt::from(0),
                        max: BigInt::from(255),
                        value: n.as_bigint().clone(),
                    });
                }
            },
            Some(other) => {
                return fail(Problem::ArgWrongClass {
                    callee: FlanStringAtom::from("method"),
                    name: name.clone(),
                    index: BigInt::from(1),
                    expected: vec![FlanStringAtom::from("Int")],
                    class_name: other.class_name(),
                });
            }
        };
        EvalError::Exit(status).into()
    }

    /// Calls `.accepts()` or `.assertAccepts()` of a built-in guard.
    #[inline(never)]
    fn call_guard(
        &mut self,
        guard: &GuardHandle,
        method_name: FlanStringAtom,
        item: &RuntimeValue,
        call_site: Site,
    ) -> Evaluated {
        let is_assertion = method_name.as_ascii() == Some("assertAccepts");
        let mode = GuardCallMode::Direct {
            method_name,
            at_vat_boundary: call_site == Site::Nowhere,
        };
        if is_assertion {
            self.assert_accepts(guard, item, call_site, &mode)?;
            return Ok(None);
        }
        let guard = RuntimeValue::Guard(guard.clone());
        let accepts = self.keeping([guard.clone(), item.clone()], |vm| {
            vm.guard_accepts(&guard, item, call_site, &mode)
        })?;
        Ok(Some(boolean(accepts)))
    }

    /// Calls an `infix ...` method of the intrinsics object which is for an object, a class, or a
    /// forwarder to do: see [`is_users_infix`].
    #[inline(never)]
    fn call_users_infix(
        &mut self,
        method: &str,
        left: &RuntimeValue,
        right: &RuntimeValue,
        call_site: Site,
    ) -> Evaluated {
        match (method, right) {
            ("infix as", RuntimeValue::Class(class)) => {
                return self.coerce(
                    left.clone(),
                    CoercionTarget::Class(class.clone()),
                    call_site,
                );
            }
            ("infix as", RuntimeValue::Forwarder(fwd)) => {
                return self.coerce(
                    left.clone(),
                    CoercionTarget::Forwarder(fwd.clone()),
                    call_site,
                );
            }
            ("infix instanceof", RuntimeValue::Forwarder(fwd)) => {
                let name = FlanStringAtom::from("op instanceof from");
                let (args, keywords) = (vec![left.clone()], BTreeMap::new());
                let built_ins = CallBuiltIns::single("infix instanceof", "core:base");
                return self.call_forwarder(
                    fwd.clone(),
                    name,
                    args,
                    keywords,
                    call_site,
                    built_ins,
                );
            }
            _ => {}
        }
        let (infix_name, op_name) = users_operator(method).expect("one which objects can have");
        let right = right.clone();
        match left {
            RuntimeValue::UserObject(oh) => {
                self.call_object_operator(oh.clone(), infix_name, op_name, right, call_site)
            }
            RuntimeValue::Class(ClassObject::UserClass(uh)) => {
                self.call_class_operator(uh.clone(), infix_name, op_name, right, call_site)
            }
            RuntimeValue::Forwarder(fwd) => {
                let (args, keywords) = (vec![right], BTreeMap::new());
                let built_ins = CallBuiltIns::single(infix_name, "core:base");
                let name = FlanStringAtom::from(op_name);
                self.call_forwarder(fwd.clone(), name, args, keywords, call_site, built_ins)
            }
            _ => unreachable!("checked by `is_users_infix()`"),
        }
    }

    // -----------------------------------------------------------------------
    // Calls whose arguments are made at run time
    // -----------------------------------------------------------------------

    fn eval_apply_target(
        &mut self,
        code: &CodeUnit,
        target: CallTargetSpec,
        span: &Span,
        use_desc: impl FnOnce() -> &'static str,
    ) -> Result<ApplyTarget, Stop> {
        match target {
            CallTargetSpec::Expr(expr_id) => match self.eval(code, expr_id)? {
                Some(val) => Ok(ApplyTarget::Value(val)),
                None => Err(self.void_used(use_desc(), span).into()),
            },
            CallTargetSpec::Super {
                this_loc,
                class_loc,
            } => {
                let (this, class) = self.read_super_locs(this_loc, class_loc, span)?;
                Ok(ApplyTarget::Super(this, class))
            }
            CallTargetSpec::SuperConstruct => Ok(ApplyTarget::SuperConstruct),
        }
    }

    /// Holds the target of a call, if that's a value which nothing else holds, or else `null`.
    fn hold_target(&mut self, target: &ApplyTarget) {
        self.hold(match target {
            ApplyTarget::Value(val) => val.clone(),
            ApplyTarget::Super(..) | ApplyTarget::SuperConstruct => RuntimeValue::Data(Value::Null),
        });
    }

    fn call_target(
        &mut self,
        target: ApplyTarget,
        name: FlanStringAtom,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
        expr_id: ExprId,
    ) -> Evaluated {
        let site = Site::Expr(expr_id);
        match target {
            ApplyTarget::Value(recv) => {
                let built_ins = self.built_ins_of_call(expr_id);
                self.call(recv, Some(name), pos_args, keywords, site, built_ins)
            }
            ApplyTarget::Super(this, class) => {
                self.call_super_method(this, class, name, pos_args, keywords, site)
            }
            ApplyTarget::SuperConstruct => self.construct_super(pos_args, keywords, site),
        }
    }

    #[inline(never)]
    fn eval_apply_message(
        &mut self,
        code: &CodeUnit,
        expr_id: ExprId,
        e: &CompiledApplyMessage,
    ) -> Evaluated {
        let use_desc = "the receiver of an applied message";
        let target = self.eval_apply_target(code, e.target, &e.span, || use_desc)?;
        self.hold_target(&target);
        let use_desc = "a message to apply";
        let message = self.eval_value(code, e.message, use_desc, &e.message_span, &e.span)?;
        self.unhold();
        let (name, pos_args, keywords) =
            self.parts_of_message(&message, span_or(&e.message_span, &e.span))?;
        self.call_target(target, name, pos_args, keywords, expr_id)
    }

    #[inline(never)]
    fn eval_apply_parts(
        &mut self,
        code: &CodeUnit,
        expr_id: ExprId,
        e: &CompiledApplyParts,
    ) -> Evaluated {
        let CompiledApplyParts {
            target,
            name,
            args,
            args_span,
            keywords,
            span,
        } = e;
        let target =
            self.eval_apply_target(code, *target, span, || receiver_use_desc(Some(name)))?;
        self.hold_target(&target);
        let args_span = span_or(args_span, span);
        let Some(args) = self.eval(code, *args)? else {
            return Err(self.void_used(args_use_desc(name, false), args_span).into());
        };
        let mut kw_args = BTreeMap::new();
        if let Some((keywords, kw_span)) = keywords {
            self.hold(args.clone());
            let kw_span = span_or(kw_span, span);
            let Some(keywords) = self.eval(code, *keywords)? else {
                return Err(self.void_used(args_use_desc(name, true), kw_span).into());
            };
            self.check_part(
                is_record(&keywords),
                "keyword arguments",
                "Record",
                &keywords,
                kw_span,
            )?;
            kw_args = record_map(&keywords);
            self.unhold();
        }
        self.unhold();
        let is_array = matches!(
            args,
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)
        );
        self.check_part(is_array, "arguments", "Array", &args, args_span)?;
        let pos_args = extract_dense_array_args(&args)
            .map_err(|e| EvalError::Runtime(e.with_span(self.stamp(args_span))))?;
        self.call_target(target, name.clone(), pos_args, kw_args, expr_id)
    }

    /// Fails, at `span`, if a part of a call isn't of the class it has to be.
    fn check_part(
        &self,
        is_right: bool,
        part: &str,
        expected: &str,
        val: &RuntimeValue,
        span: &Span,
    ) -> Result<(), Stop> {
        if is_right {
            return Ok(());
        }
        let err = problem_err(Problem::PartWrongClass {
            part: FlanStringAtom::from(part),
            expected: vec![FlanStringAtom::from(expected)],
            class_name: val.class_name(),
        });
        Err(EvalError::Runtime(err.with_span(self.stamp(span))).into())
    }

    #[allow(clippy::type_complexity)]
    fn parts_of_message(
        &self,
        message: &RuntimeValue,
        span: &Span,
    ) -> Result<
        (
            FlanStringAtom,
            Vec<RuntimeValue>,
            BTreeMap<FlanStringAtom, RuntimeValue>,
        ),
        Stop,
    > {
        match message {
            RuntimeValue::Data(Value::Message(m)) => {
                let args = m.args().items().filter_map(|item| match item {
                    flan_data_model::ArrayItem::Value { value, .. } => {
                        Some(RuntimeValue::Data(value.clone()))
                    }
                    _ => None,
                });
                let keywords = m.keywords().iter();
                let keywords = keywords.map(|(k, v)| (k.clone(), RuntimeValue::Data(v.clone())));
                Ok((m.name().clone(), args.collect(), keywords.collect()))
            }
            RuntimeValue::RuntimeMessage(m) => Ok((m.name.clone(), m.args_vec(), m.keywords_map())),
            other => {
                self.check_part(false, "message to apply", "Message", other, span)?;
                unreachable!()
            }
        }
    }

    /// Evaluates a chain of `.overlay()` and `.without()` calls. The arguments of each are
    /// held until the end, as the record being made has their parts.
    fn eval_record_chain(
        &mut self,
        code: &CodeUnit,
        base: ConstIdx,
        steps: &[RecordChainStep],
    ) -> Evaluated {
        let held_base = self.held.len();
        let mut acc = RecordChainAcc::Record(code.const_pool[base.0 as usize].clone());
        for step in steps {
            let (args, step_span) = step.parts();
            let first = self.held.len();
            for (expr_id, span) in args {
                let val = self
                    .eval_value(code, *expr_id, "a method argument", span, step_span)
                    .map_err(|mut stop| {
                        self.locate(&mut stop, step_span);
                        stop
                    })?;
                self.hold(val);
            }
            let result = acc.apply(step, &self.held[first..]);
            result.map_err(|(err, name)| {
                self.error_in(
                    EvalError::Runtime(err.with_span(self.stamp(step_span))),
                    name,
                    "core:base",
                )
            })?;
        }
        self.held.truncate(held_base);
        Ok(Some(acc.into_value()?))
    }

    // -----------------------------------------------------------------------
    // Templates (`intrinsics.interpolate`)
    // -----------------------------------------------------------------------

    fn interpolate(
        &mut self,
        name: &FlanStringAtom,
        mut pos_args: Vec<RuntimeValue>,
        keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Evaluated {
        check_no_keywords(name, keywords)
            .and_then(|()| check_positional_count(name, 1, None, pos_args.len()))
            .map_err(|e| self.error_of_call(e, call_site, built_ins))?;
        let holes = pos_args.split_off(1);
        self.keeping(holes.iter().cloned(), |vm| {
            vm.fill_template(&pos_args[0], &holes, call_site)
        })
        .map_err(|stop| match stop {
            Stop::Raised(raised) if raised.err_has_no_place() => {
                let err = attach_span(raised.err, || self.span_at(call_site));
                self.error_in(err, "interpolate", "core:base")
            }
            other => other,
        })
    }

    fn fill_template(
        &mut self,
        pieces: &RuntimeValue,
        holes: &[RuntimeValue],
        call_site: Site,
    ) -> Evaluated {
        let pieces = cook_pieces(pieces)?;
        if pieces.len() != holes.len() + 1 {
            return Err(EvalError::Runtime(problem_err(Problem::TemplateHoleCount {
                pieces: BigInt::from(pieces.len()),
                holes: BigInt::from(holes.len()),
            }))
            .into());
        }
        let mut out = FlanStringBuf::default();
        push_checked_utf16(&mut out, &pieces[0])?;
        for (i, hole) in holes.iter().enumerate() {
            let hole = parse_hole(hole, i + 1, self.heap)?;
            let text = match &hole.array_spec {
                Some(spec) => self.text_of_array_hole(&hole, spec, i + 1, call_site)?,
                None => render_value_by_directive(
                    hole.value.as_ref(),
                    hole.directive.as_ref(),
                    &hole.format_options,
                    i + 1,
                )?,
            };
            let text = apply_widths(text, hole.min_width.as_ref(), hole.max_width.as_ref())?;
            push_checked_utf16(&mut out, &text)?;
            push_checked_utf16(&mut out, &pieces[i + 1])?;
        }
        Ok(Some(RuntimeValue::Data(Value::string(out.into_string()))))
    }

    fn text_of_array_hole(
        &mut self,
        hole: &ParsedHole,
        spec: &ArraySpec,
        hole_number: usize,
        call_site: Site,
    ) -> Result<FlanString, Stop> {
        let Some(val) = &hole.value else {
            return Ok(FlanString::default());
        };
        let elements = extract_template_array_elements(val, hole_number)?;
        if elements.is_empty() {
            return Ok(spec.empty.clone().into());
        }
        let mut out = FlanStringBuf::default();
        push_checked_utf16(&mut out, &spec.open)?;
        let count = elements.len();
        for (i, element) in elements.into_iter().enumerate() {
            let element = match &spec.map {
                None => element,
                Some(map) => {
                    let args = vec![RuntimeValue::Data(Value::int(i)), element];
                    let built_ins = CallBuiltIns::single("interpolate", "core:base");
                    let mapped = self.call(
                        map.clone(),
                        None,
                        args,
                        BTreeMap::new(),
                        call_site,
                        built_ins,
                    )?;
                    mapped.ok_or_else(|| {
                        EvalError::Runtime(problem_err(Problem::TemplateArrayMapVoid {
                            template_hole: BigInt::from(hole_number),
                            index: BigInt::from(i),
                        }))
                    })?
                }
            };
            let text = render_value_by_directive(
                Some(&element),
                hole.directive.as_ref(),
                &hole.format_options,
                hole_number,
            )?;
            push_checked_utf16(&mut out, sep_before(i, count, spec))?;
            push_checked_utf16(&mut out, &text)?;
        }
        push_checked_utf16(&mut out, &spec.close)?;
        Ok(out.into_string())
    }

    // -----------------------------------------------------------------------
    // Calls between vats
    // -----------------------------------------------------------------------

    fn make_vat(
        &mut self,
        vats_handle: VatsHandle,
        program: Option<&RuntimeValue>,
        keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Evaluated {
        let caller_vat = self.current_vat;
        let grant = keywords.get(&FlanStringAtom::from("grant"));
        let raise = |vm: &Self, err| {
            let name = FlanStringAtom::from("make");
            vm.error_of_builtin_call(err, call_site, &name, "core:base", false, built_ins)
        };
        let files = check_grant(grant).and_then(|()| file_system_for(program, keywords));
        let files = files.map_err(|e| raise(self, e))?;
        let supervisor = supervisor_of(keywords).map_err(|e| raise(self, e))?;
        if let Some(supervisor) = supervisor {
            self.check_supervisor(supervisor)
                .map_err(|e| raise(self, EvalError::Runtime(e)))?;
        }
        let state = begin_vat_make(
            &vats_handle,
            program.filter(|_| files.is_none()),
            grant,
            caller_vat,
            false,
            self.heap,
            self.vats,
        );
        let mut state = state.map_err(|e| raise(self, e))?;
        let child_id = state.child_id;
        // `make()` runs nothing of the program's, and only system modules in its vat, so there's
        // no end to what `state` holds but its own.
        loop {
            let step = advance_vat_make(&mut state, self.vats, self.heap);
            self.current_vat = caller_vat;
            let pending = match step.map_err(|e| raise(self, e))? {
                VatMakeStep::EvalModule(pending) => pending,
                VatMakeStep::Ready => {
                    let vats_handle = ready_vat(state, self.vats);
                    if let Some((path, files)) = files {
                        let loaded = self.keeping(supervisor.cloned(), |vm| {
                            vm.load_files(child_id, path, files, call_site, built_ins)
                        });
                        if let Err(stop) = loaded {
                            abort_vat_make(child_id, self.vats, self.heap);
                            return Err(stop);
                        }
                    }
                    let vat = hand_over_vat(&vats_handle, caller_vat, child_id, self.vats);
                    let vat = RuntimeValue::Vat(vat);
                    if let Some(supervisor) = supervisor {
                        let child = self.vats.get_mut(child_id).expect("just made");
                        child.supervision = Some(Box::new(Supervision {
                            supervisor: supervisor.clone(),
                            vat: vat.clone(),
                        }));
                    }
                    return Ok(Some(vat));
                }
            };
            let mut roots = state.held_values();
            roots.extend(pending.extra_roots.iter().cloned());
            roots.extend(supervisor.cloned());
            let result = self.keeping(roots, |vm| vm.run_for_vat(&pending.code, child_id));
            self.current_vat = caller_vat;
            match result {
                Ok(val) => {
                    let exports = val.expect("a module's exports are a record");
                    let done = finish_system_module_eval(&pending, exports, self.vats, child_id);
                    if let Err(err) = done {
                        abort_vat_make(child_id, self.vats, self.heap);
                        return Err(raise(self, err));
                    }
                }
                Err(stop) => {
                    abort_vat_make(child_id, self.vats, self.heap);
                    return Err(match stop {
                        // It ran out of stack, say. That's the maker's own failure, and not that of
                        // the vat being made.
                        Stop::EndedVat(err) if err.is_some() => {
                            Stop::from(err.expect("checked just above"))
                        }
                        // This is not an `EndedVat`: one with no error arises only in a vat which
                        // something else has ended, and nothing else can end a vat that's being
                        // made.
                        stop => self.failure_of_module(&pending, stop),
                    });
                }
            }
        }
    }

    /// Gives a vat which is being made its code from the files at a path, by the system module
    /// which does that, in the current vat. What that uses has no number, and no program can
    /// reach it.
    fn load_files(
        &mut self,
        child_id: VatId,
        path: &FlanString,
        files: &FileSystemHandle,
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Result<(), Stop> {
        let vat_id = self.current_vat;
        let module = self.system_module("vatFiles")?;
        let load = record_map(&module).remove(&FlanStringAtom::from("load"));
        let load = load.expect("the module has it");
        let loader = LoaderHandle::for_files(self.vats.alloc_uid(), vat_id, child_id);
        let files = files.remake(system_iotas::INTERNAL_ID, self.vats.alloc_uid(), vat_id);
        let args = vec![
            RuntimeValue::Loader(loader),
            RuntimeValue::Data(Value::String(path.clone())),
            RuntimeValue::FileSystem(files.clone()),
        ];
        let frames = built_ins.of_vat_call(BuiltInName::from("make"), call_site);
        let callback = CallBuiltIns::same(frames.clone());
        let result = self.keeping([load.clone(), args[0].clone()], |vm| {
            vm.call(load, None, args, BTreeMap::new(), call_site, callback)
        });
        // One is still open only if it couldn't be read, and then that is the failure there is
        // to report.
        let _ = files.close_all();
        let Some(failure) = result? else {
            return Ok(());
        };
        let stack = self.capture_stack(Some(self.span_at(call_site)), frames);
        let error = make_vat_not_made_error(vat_id, path, &record_map(&failure), stack);
        Err(Stop::Error(error))
    }

    /// Gets the record of what one of the implementation's own modules exports, evaluating it
    /// in the current vat first if it isn't yet.
    fn system_module(&mut self, name: &str) -> Result<RuntimeValue, Stop> {
        let vat_id = self.current_vat;
        loop {
            let step = next_system_module_step("sys", name, self.vats, vat_id);
            let pending = match step.map_err(|e| Stop::Host(Box::new(e)))? {
                ModuleLoadStep::Cached(record) => return Ok(record),
                ModuleLoadStep::EvalNext(pending) => pending,
            };
            let roots = pending.extra_roots.iter().cloned();
            let result = self.keeping(roots, |vm| vm.run_in_vat(&pending.code, vat_id));
            let exports = match result {
                Ok(exports) => exports.expect("a module's exports are a record"),
                Err(stop) => return Err(self.failure_of_module(&pending, stop)),
            };
            finish_system_module_eval(&pending, exports, self.vats, vat_id)
                .map_err(|e| Stop::Host(Box::new(e)))?;
        }
    }

    /// Makes the failure of a system module's evaluation, which is a bug, unless it's one of the
    /// vat's, which ran out of stack, say.
    fn failure_of_module(&mut self, pending: &PendingModuleEval, stop: Stop) -> Stop {
        match stop {
            stop @ Stop::Error(_) => {
                let err = self.value_for_host(stop).expect_err("an error");
                Stop::Host(Box::new(format_module_eval_error(pending, err)))
            }
            stop => stop,
        }
    }

    /// Evaluates a whole program's code in a vat which is being made.
    fn run_for_vat(&mut self, code: &Rc<CodeUnit>, vat_id: VatId) -> Evaluated {
        self.vat_calls.push(VatCall {
            callee_vat: vat_id,
            call_base: self.call_stack.len(),
        });
        self.current_vat = vat_id;
        let result = self.run_in_vat(code, vat_id);
        self.vat_calls.pop();
        result
    }

    /// Evaluates a whole program's code, or a module's, in the current vat, in a frame of its own.
    /// A stack ends with that, whatever had this done.
    fn run_in_vat(&mut self, code: &Rc<CodeUnit>, vat_id: VatId) -> Evaluated {
        // Modules may have each other evaluated, with no function of theirs in between.
        self.check_stack()?;
        if self.call_stack.len() >= MAX_TOTAL_CALL_DEPTH {
            return Err(stack_overflow());
        }
        self.push_root_frame(code, vat_id);
        self.call_stack
            .last_mut()
            .expect("just pushed")
            .is_outermost = true;
        self.handlers += 1;
        let result = self.eval_root(code);
        self.handlers -= 1;
        // An error which leaves no function on its way here takes its number now.
        let result = result.map_err(|stop| match stop {
            Stop::Error(err) => Stop::Error(self.renumber_internal_error(err)),
            stop => stop,
        });
        self.call_stack.pop();
        result
    }

    /// Returns the error of a call into a vat which can take none: it has ended, or it's blocked.
    fn error_of_refused_call(
        &mut self,
        callee_vat: VatId,
        method_name: &BuiltInName,
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Stop {
        let frames = built_ins.of_vat_call(method_name.clone(), call_site);
        let stack = self.capture_stack(Some(self.span_at(call_site)), frames);
        let is_ended = self.vats.is_ended(callee_vat);
        Stop::Error(if !is_ended && self.vats.is_blocked(callee_vat) {
            make_vat_blocked_error(self.current_vat, stack)
        } else {
            make_vat_ended_error(self.current_vat, callee_vat, self.vats, stack)
        })
    }

    /// Checks that the current vat can call into another.
    fn check_vat_call(
        &mut self,
        callee_vat: VatId,
        method_name: &BuiltInName,
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Result<(), Stop> {
        if self.vats.is_ended(self.current_vat) {
            return Err(Stop::EndedVat(Box::new(None)));
        }
        if self.vats.is_ended(callee_vat) || self.vats.is_blocked(callee_vat) {
            return Err(self.error_of_refused_call(callee_vat, method_name, call_site, built_ins));
        }
        if self.call_stack.len() >= MAX_TOTAL_CALL_DEPTH {
            return Err(stack_overflow());
        }
        Ok(())
    }

    fn init_vat(
        &mut self,
        vh: &VatObjHandle,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: CallBuiltIns,
    ) -> Evaluated {
        let caller_vat = self.current_vat;
        let callee_vat = vh.target_vat();
        let init = BuiltInName::from("init");
        self.check_vat_call(callee_vat, &init, call_site, &built_ins)?;

        let raise = |vm: &Self, err| {
            let (err, name) = (EvalError::Runtime(err), FlanStringAtom::from("init"));
            vm.error_of_builtin_call(err, call_site, &name, "core:base", false, &built_ins)
        };
        let state = self.vats.get_mut(callee_vat).expect("it hasn't ended");
        if state.init_state == VatInitState::Started {
            return Err(raise(self, problem_err(Problem::VatAlreadyInitialized {})));
        }
        // Without all of its code, nothing has run, so this doesn't end the vat.
        let code = state.code.as_mut().expect("another vat made it");
        let program = match code.take_program() {
            Ok(program) => program,
            Err(error) => return Err(raise(self, error)),
        };
        state.init_state = VatInitState::Started;
        let declares_main = program.vat_prog.declares_main;
        let is_top_level = program.vat_prog.is_top_level;
        let kw_keys: Vec<FlanStringAtom> = keywords.keys().cloned().collect();
        if let Some(err) =
            flan_parse::init_error_for_flags(declares_main, is_top_level, pos_args.len(), &kw_keys)
        {
            self.end_vat_init(callee_vat);
            return Err(raise(self, err));
        }

        let mut crossing = is_top_level.then(InternalCrossing::default);
        let (pos_args, keywords) = cross_args(
            &pos_args,
            &keywords,
            caller_vat,
            callee_vat,
            self.vats,
            crossing.as_mut(),
        );
        let result = self.call_into_vat(callee_vat, true, &init, call_site, &built_ins, |vm| {
            // The program's whole body is one function literal. Evaluating that never collects, so
            // the arguments needn't be held meanwhile. Evaluating a module may.
            let held: Vec<RuntimeValue> =
                pos_args.iter().chain(keywords.values()).cloned().collect();
            let code = vm.keeping(held, |vm| vm.code_for_init(program, callee_vat))?;
            let init_fn = vm.run_in_vat(&code, callee_vat)?;
            vm.call(
                init_fn.expect("a vat's program gives its init function"),
                None,
                pos_args,
                keywords,
                Site::Nowhere,
                CallBuiltIns::none(),
            )
        });
        // However an `init()` ends but by returning, the vat ends.
        if result.is_err() {
            self.end_vat_init(callee_vat);
        }
        self.tell_supervisors_after(result)
    }

    /// Evaluates the modules which a vat's program needs, in the vat, and compiles the program.
    fn code_for_init(
        &mut self,
        mut program: ReadyProgram,
        vat_id: VatId,
    ) -> Result<Rc<CodeUnit>, Stop> {
        // Nothing is evaluated yet, so each is ready.
        self.evaluate_modules(program.from_modules.uses.clone(), vat_id)??;
        if !program.is_bound {
            program.imports = self.core_values(&program.vat_prog.program, vat_id)?;
            let bindings = &program.from_modules.bindings;
            program
                .imports
                .extend(bound_values(self.vats, vat_id, bindings));
        }
        Ok(self.code_of(vat_id).compile(program))
    }

    /// Evaluates modules which are loaded, and those which they import from, in their vat, each
    /// after what it imports from, and none twice. The inner error is that one of them isn't
    /// ready, which is not yet of any call.
    fn evaluate_modules(
        &mut self,
        names: Vec<String>,
        vat_id: VatId,
    ) -> Result<Result<(), EvalError>, Stop> {
        // This is not recursion, so that a long chain of modules needs no more stack than a
        // short one.
        let mut levels = vec![(names, 0)];
        while let Some((names, at)) = levels.last_mut() {
            let is_done = *at == names.len();
            if is_done {
                levels.pop();
            }
            // Where a level is done, the one which imports from what's there is next.
            let Some((names, at)) = levels.last_mut() else {
                break;
            };
            let name = names[*at].clone();
            if self.is_evaluated(&name, vat_id) {
                // What was evaluated since may have had this evaluated, too.
                *at += 1;
                continue;
            }
            if let Err(error) = self.code_of(vat_id).check_ready(&name) {
                return Ok(Err(error));
            }
            if is_done {
                *at += 1;
                self.evaluate_module(&name, vat_id)?;
            } else {
                let uses = self.code_of(vat_id).uses_of(&name);
                levels.push((uses, 0));
            }
        }
        Ok(Ok(()))
    }

    /// Evaluates a module in its vat, those which it imports from being evaluated.
    fn evaluate_module(&mut self, name: &str, vat_id: VatId) -> Result<(), Stop> {
        let module = self.code_of(vat_id).begin_module(name);
        let result = self.exports_record(module, vat_id);
        // The vat may have ended.
        if let Some(state) = self.vats.get_mut(vat_id)
            && let Some(code) = &mut state.code
        {
            code.end_module(name, result.is_err());
            if let Ok(record) = &result {
                state.module_records.insert(path_of(name), record.clone());
            }
        }
        result.map(drop)
    }

    /// Runs the code of a module in its vat, and gives the record of what it exports.
    fn exports_record(
        &mut self,
        module: LoadedModule,
        vat_id: VatId,
    ) -> Result<RuntimeValue, Stop> {
        let mut imports = self.core_values(&module.program, vat_id)?;
        imports.extend(bound_values(self.vats, vat_id, &module.imports.bindings));
        let env = CompileEnv {
            imports: &imports,
            prelude: self.code_of(vat_id).prelude(),
            grants: &HashMap::new(),
            top_level: &HashMap::new(),
            auto_last_value: false,
            last_value: None,
            is_repl: false,
            top_block_depth: module.top_block_depth,
            module_iota_source: None,
            module_exports: None,
            iota_plan: None,
        };
        let code = compile_core_program(&module.program, module.source_entry, &env);
        drop(module.program);
        // The frame holds the code, and that the values.
        let record = self.run_in_vat(&code, vat_id)?;
        Ok(record.expect("a module's exports are a record"))
    }

    /// Returns whether a module of a vat's is evaluated.
    fn is_evaluated(&self, name: &str, vat_id: VatId) -> bool {
        let state = self.vats.get(vat_id);
        state.is_some_and(|state| state.module_records.contains_key(&path_of(name)))
    }

    /// Gets the code of a vat which another made, and which hasn't ended.
    fn code_of(&mut self, vat_id: VatId) -> &mut VatCode {
        let state = self.vats.get_mut(vat_id).expect("it hasn't ended");
        state.code.as_mut().expect("another vat made it")
    }

    /// Gets the values which a program's imports are bound to, or a module's, but for those from
    /// modules, once it's been checked that each is there. This is in a call into the vat.
    fn core_values(
        &mut self,
        program: &CoreProgram,
        vat_id: VatId,
    ) -> Result<HashMap<FlanStringAtom, RuntimeValue>, Stop> {
        let mut result: HashMap<FlanStringAtom, RuntimeValue> = HashMap::new();
        for import in &program.imports {
            if !is_known_core_source(&import.source) {
                continue;
            }
            for binding in &import.bindings {
                let value = loop {
                    let step = step_vat_import_binding(
                        &import.source,
                        &binding.key,
                        false,
                        self.vats,
                        vat_id,
                    );
                    let pending = match step.map_err(|e| Stop::Host(Box::new(e)))? {
                        VatImportStep::Resolved(value) => break value,
                        VatImportStep::EvalModule(pending) => pending,
                    };
                    let held = result.values().chain(&pending.extra_roots).cloned();
                    let held: Vec<RuntimeValue> = held.collect();
                    let record = self.keeping(held, |vm| vm.run_in_vat(&pending.code, vat_id));
                    let record = record.map_err(|stop| match stop {
                        stop @ Stop::Error(_) => {
                            let err = self.value_for_host(stop).expect_err("an error");
                            Stop::Host(Box::new(format_module_eval_error(&pending, err)))
                        }
                        stop => stop,
                    })?;
                    let record = record.expect("a module's exports are a record");
                    finish_system_module_eval(&pending, record, self.vats, vat_id)
                        .map_err(|e| Stop::Host(Box::new(e)))?;
                };
                let value = value.expect("it was checked that it's there");
                result.insert(binding.id.clone(), value);
            }
        }
        Ok(result)
    }

    /// Gets what a `Loader`'s vat needs next.
    fn loader_need_next(
        &mut self,
        loader: LoaderHandle,
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Evaluated {
        let vat_id = loader.target_vat();
        if self.vats.is_ended(vat_id) {
            let name = BuiltInName::from("get needNext");
            return Err(self.error_of_refused_call(vat_id, &name, call_site, built_ins));
        }
        Ok(self.code_of(vat_id).need_next())
    }

    /// Gets what a module of a vat's exports, evaluating the module first if it isn't yet. In the
    /// vat itself, the record is its own. For any other vat, this is a call into it.
    fn exports_of(
        &mut self,
        vat_id: VatId,
        module: &FlanStringAtom,
        allows_private: bool,
        method: &FlanStringAtom,
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Evaluated {
        let is_own = vat_id == self.current_vat;
        let method_name = BuiltInName::from(method.clone());
        if !is_own {
            self.check_vat_call(vat_id, &method_name, call_site, built_ins)?;
        }
        let state = self.vats.get_mut(vat_id).expect("it hasn't ended");
        let checked = if state.init_state == VatInitState::Pending {
            let problem = Problem::VatNotInitialized {};
            Err(EvalError::Runtime(problem_err(problem)))
        } else {
            let mut code = state.code.take().expect("another vat made it");
            let library = self.vats.module_library();
            let result = code.check_has_exports(library, module, allows_private, |name| {
                self.is_evaluated(name, vat_id)
            });
            let state = self.vats.get_mut(vat_id).expect("it was just there");
            state.code = Some(code);
            result
        };
        // What is wrong with the call itself is an error of the calling vat's.
        checked.map_err(|e| self.error_of_method(e, call_site, method, built_ins))?;

        let name = module.as_ascii().expect("there is such a module");
        let evaluate = |vm: &mut Self| {
            let result = vm.evaluate_modules(vec![name.to_string()], vat_id)?;
            result.map_err(|e| vm.error_of_method(e, call_site, method, built_ins))?;
            let state = vm.vats.get(vat_id);
            let record = state.and_then(|state| state.module_records.get(&path_of(name)));
            Ok(record.cloned())
        };
        if is_own {
            evaluate(self)
        } else {
            let result =
                self.call_into_vat(vat_id, false, &method_name, call_site, built_ins, evaluate);
            self.tell_supervisors_after(result)
        }
    }

    /// Calls a method of a `Loader`. Adding runs none of the vat's own code, so it makes no
    /// difference whether the vat is blocked.
    #[inline(never)]
    fn call_loader(
        &mut self,
        loader: LoaderHandle,
        name: &FlanStringAtom,
        pos_args: &[RuntimeValue],
        keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Evaluated {
        check_loader_call(name, pos_args, keywords)
            .map_err(|e| self.error_of_call(e, call_site, built_ins))?;
        if name.as_ascii() == Some("get needNext") {
            return self.loader_need_next(loader, call_site, built_ins);
        }
        let vat_id = loader.target_vat();
        if self.vats.is_ended(vat_id) {
            let name = BuiltInName::from(name.clone());
            return Err(self.error_of_refused_call(vat_id, &name, call_site, built_ins));
        }
        if name.as_ascii() == Some("exportsOf") {
            let args = exports_args(name, pos_args, keywords);
            let (module, allows_private) =
                args.map_err(|e| self.error_of_method(e, call_site, name, built_ins))?;
            return self.exports_of(vat_id, &module, allows_private, name, call_site, built_ins);
        }
        let state = self.vats.get_mut(vat_id).expect("it hasn't ended");
        let mut code = state.code.take().expect("another vat made it");
        let library = self.vats.module_library();
        let is_for_files = loader.is_for_files();
        let result = code.call_loader(library, name, pos_args, keywords, is_for_files);
        let state = self.vats.get_mut(vat_id).expect("it was just there");
        state.code = Some(code);
        result.map_err(|e| self.error_of_method(e, call_site, name, built_ins))
    }

    fn end_vat_init(&mut self, vat_id: VatId) {
        if !self.vats.is_ended(vat_id) {
            let ending = VatEnding::new(Problem::VatInitFailed {}, Vec::new());
            let failures = self.end_vat(vat_id, ending);
            self.vats.pass_on(vat_id, failures);
        }
    }

    /// Calls a method of another vat's object.
    fn call_forwarder(
        &mut self,
        fwd: ForwarderHandle,
        method_name: FlanStringAtom,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: CallBuiltIns,
    ) -> Evaluated {
        let caller_vat = self.current_vat;
        let key = IdentityKey::Forwarder(fwd.uid());
        let origin = self.vats.lookup_origin(fwd.origin_vat(), key).cloned();
        // Otherwise, the collector has taken what the forwarder stands for, as if nothing held the
        // forwarder.
        debug_assert!(origin.is_some() || self.vats.is_ended(fwd.origin_vat()));
        // A forwarder for an object of a vat which has ended crosses as an object of the vat
        // which has it. Yet a call of it is a call into the ended vat, even while the vat which has
        // the forwarder is blocked.
        let callee_vat = match origin {
            Some(RuntimeValue::Forwarder(ref held)) if self.vats.is_ended(held.origin_vat()) => {
                held.origin_vat()
            }
            _ => fwd.origin_vat(),
        };
        let name = BuiltInName::from(method_name.clone());
        self.check_vat_call(callee_vat, &name, call_site, &built_ins)?;
        let Some(origin) = origin else {
            return Err(self.error_of_refused_call(callee_vat, &name, call_site, &built_ins));
        };
        let (pos_args, keywords) = cross_args(
            &pos_args, &keywords, caller_vat, callee_vat, self.vats, None,
        );
        let method_name = (method_name.as_ascii() != Some("op ()")).then_some(method_name);
        let result = self.call_into_vat(callee_vat, false, &name, call_site, &built_ins, |vm| {
            vm.call(
                origin,
                method_name,
                pos_args,
                keywords,
                Site::Nowhere,
                CallBuiltIns::none(),
            )
        });
        self.tell_supervisors_after(result)
    }

    /// Delivers what there is to tell supervisors, if anything can be, as control returns to the
    /// current vat, out of a call into another, whose `result` this returns. What a supervisor does
    /// has no effect on that, unless it ends the whole run.
    #[inline]
    fn tell_supervisors_after(&mut self, result: Evaluated) -> Evaluated {
        if self.vats.messages.is_none() {
            return result;
        }
        let held = match &result {
            Ok(val) => val.clone(),
            Err(stop) => stop.held_value(),
        };
        self.keeping(held, |vm| vm.tell_supervisors(false))?;
        result
    }

    /// Delivers the messages which can be, one at a time, oldest first, until none can. If one is
    /// being handled, this does nothing: what can be delivered is, once that's done.
    ///
    /// `is_run_done` is whether the current vat's own program is done. Then, if a method of a
    /// supervisor in that vat stops the run, this returns how.
    #[inline(never)]
    fn tell_supervisors(&mut self, is_run_done: bool) -> Result<(), Stop> {
        loop {
            let messages = self.vats.messages.as_ref();
            if messages.is_none_or(|messages| messages.is_handling()) {
                return Ok(());
            }
            let in_calls: Vec<VatId> = self.vat_calls.iter().map(|call| call.callee_vat).collect();
            let next = self
                .vats
                .take_next_message(&in_calls, self.current_vat, is_run_done);
            let Some(message) = next else {
                self.vats.drop_messages_if_done();
                return Ok(());
            };
            let result = self.deliver(message, is_run_done);
            if let Some(messages) = &mut self.vats.messages {
                messages.finish_handling();
            }
            self.vats.drop_messages_if_done();
            result?;
        }
    }

    /// Calls the method of the supervisor which a message is for, in that object's vat. An error
    /// which was not handled goes up, to the supervisor of the vat which gave the one that was told
    /// of it, and so does one which the method threw.
    fn deliver(&mut self, message: VatMessage, is_run_done: bool) -> Result<(), Stop> {
        let (from, to) = (message.from, message.to);
        let Supervision { supervisor, vat } = message.supervision;
        let (method, args) = match &message.news {
            News::Ended(reason) => ("vatEnded", vec![vat, reason.clone()]),
            News::Unhandled(unhandled) => {
                let error = unhandled.value_in(from, self.vats, from == to);
                ("unhandledError", vec![error, vat])
            }
        };
        let method = FlanStringAtom::from(method);
        // It need not have `vatEnded()`. It was made sure to have the other.
        let object = self.supervising_object(&supervisor);
        let Some(object) = object.filter(|object| self.has_method(object, &method)) else {
            return Ok(());
        };
        // The current vat's code goes on once this is done, unless its run is, and so it takes no
        // call meanwhile.
        let current_vat = self.current_vat;
        self.vat_calls.push(VatCall {
            callee_vat: to,
            call_base: self.call_stack.len(),
        });
        self.vats.set_blocked(current_vat, !is_run_done);
        self.current_vat = to;
        self.handlers += 1;
        let (args, keywords) = cross_args(&args, &BTreeMap::new(), from, to, self.vats, None);
        let given = args[0].clone();
        begin_call();
        let result = self.keeping([given.clone()], |vm| {
            vm.check_interrupt()?;
            let (site, built_ins) = (Site::Nowhere, CallBuiltIns::none());
            let result = vm.call(object, Some(method), args, keywords, site, built_ins);
            result.map_err(|stop| vm.settle(stop))
        });
        // The vat which control is with didn't make this call, so what was printed in it is written
        // out while it's still the call's.
        let unwritten = match self.write_out_held(current_call_has_output()) {
            Ok(()) => Ok(None),
            Err(EvalError::Runtime(error)) => Ok(Some(error)),
            Err(other) => Err(self.settle(other.into())),
        };
        end_call();
        self.handlers -= 1;
        self.vat_calls.pop();
        self.current_vat = current_vat;
        self.vats.set_blocked(current_vat, false);
        let result = result.map_or_else(|stop| self.settle_delivery(stop, &given, to), |_| Ok(()));
        if let Some(error) = unwritten? {
            self.vats
                .send_up_from_handling(UnhandledError::System(error));
        }
        result
    }

    /// Sends up what the delivery of a message leaves to be told, where the method stopped. `given`
    /// is the first argument which the method had, and `to` its vat.
    fn settle_delivery(&mut self, stop: Stop, given: &RuntimeValue, to: VatId) -> Result<(), Stop> {
        let thrown = match &stop {
            Stop::Error(err) => Some(Arc::clone(err)),
            _ => None,
        };
        let is_given = |err: &Arc<ErrorObject>| matches!(given, RuntimeValue::Error(given) if Arc::ptr_eq(err, given));
        let is_first = thrown.as_ref().is_some_and(is_given);
        let has_first =
            std::iter::successors(thrown.as_ref(), |err| err.cause.as_ref()).any(is_given);
        if is_first || !has_first {
            self.vats.send_up_handled();
        }
        if let Some(thrown) = thrown.filter(|_| !is_first) {
            self.vats
                .send_up_from_handling(UnhandledError::Thrown(thrown, to));
        }
        match stop {
            Stop::Host(_) => Err(stop),
            _ => Ok(()),
        }
    }

    /// Checks that an object can be a supervisor: that it has the method `unhandledError()`. One of
    /// a vat which has ended passes.
    fn check_supervisor(&self, supervisor: &RuntimeValue) -> Result<(), RuntimeError> {
        let method = FlanStringAtom::from("unhandledError");
        match self.supervising_object(supervisor) {
            Some(object) if !self.has_method(&object, &method) => {
                Err(missing_method_error(&object, &method))
            }
            _ => Ok(()),
        }
    }

    /// Gets the object which a supervisor is, as its own vat has it: for a forwarder, the object
    /// which that stands for, unless the vat has ended.
    fn supervising_object(&self, supervisor: &RuntimeValue) -> Option<RuntimeValue> {
        match supervisor {
            RuntimeValue::Forwarder(fwd) => {
                let key = IdentityKey::Forwarder(fwd.uid());
                self.vats.lookup_origin(fwd.origin_vat(), key).cloned()
            }
            own => Some(own.clone()),
        }
    }

    /// Returns whether an object of the program's, or a class of its, has a method.
    fn has_method(&self, object: &RuntimeValue, name: &FlanStringAtom) -> bool {
        match object {
            RuntimeValue::UserObject(oh) => {
                let class = self.heap.user_class(oh.class.id);
                class.method_table.contains_key(name)
            }
            RuntimeValue::Class(ClassObject::UserClass(uh)) => {
                let class = self.heap.user_class(uh.id);
                class.static_method_table.contains_key(name)
            }
            _ => false,
        }
    }

    /// Makes a call into another vat, and brings its value, or what stopped it, back. The
    /// calling vat is blocked meanwhile.
    fn call_into_vat(
        &mut self,
        callee_vat: VatId,
        is_init: bool,
        method_name: &BuiltInName,
        call_site: Site,
        built_ins: &CallBuiltIns,
        call: impl FnOnce(&mut Self) -> Evaluated,
    ) -> Evaluated {
        let caller_vat = self.current_vat;
        self.vat_calls.push(VatCall {
            callee_vat,
            call_base: self.call_stack.len(),
        });
        self.vats.set_blocked(caller_vat, true);
        self.current_vat = callee_vat;
        self.handlers += 1;
        begin_call();
        // The call may be of a built-in method, and nothing else checks for an interrupt then.
        let result = self.check_interrupt().and_then(|()| call(self));
        let result = result.map_err(|stop| match stop {
            // An error of the call itself, which none of the vat's functions had a part in,
            // is the caller's.
            Stop::Raised(raised)
                if !is_init
                    && raised.err_has_no_place()
                    && !self.vats.is_ended(caller_vat)
                    && !self.vats.is_ended(callee_vat) =>
            {
                Stop::Raised(raised)
            }
            other => self.settle(other),
        });
        self.handlers -= 1;
        let has_output = end_call();
        self.vat_calls.pop();
        self.current_vat = caller_vat;
        self.vats.set_blocked(caller_vat, false);
        match result {
            Ok(_) if self.vats.is_ended(caller_vat) => Err(Stop::EndedVat(Box::new(None))),
            Ok(val) => {
                if has_output {
                    self.write_out_after_call(method_name, call_site, built_ins)?;
                }
                Ok(val.map(|v| cross_value(&v, callee_vat, caller_vat, self.vats, None)))
            }
            Err(Stop::Raised(mut raised)) => {
                if built_ins.is_callback || built_ins.is_implicit_guard {
                    raised.built_ins = built_ins.for_call.clone();
                }
                raised.err = attach_span(raised.err, || self.span_at(call_site));
                Err(Stop::Raised(raised))
            }
            Err(stop) => {
                Err(self.cross_stop(stop, callee_vat, is_init, method_name, call_site, built_ins))
            }
        }
    }

    /// Writes out what was printed in a call which the current vat made into another, and is still
    /// held back. A failure to write it is an error of the current vat's, as that of a call into a
    /// vat which is blocked is.
    fn write_out_after_call(
        &mut self,
        method_name: &BuiltInName,
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Result<(), Stop> {
        self.write_out_held(true).map_err(|error| match error {
            EvalError::Runtime(error) => {
                let frames = built_ins.of_vat_call(method_name.clone(), call_site);
                let stack = self.capture_stack(Some(self.span_at(call_site)), frames);
                let problem = error.problem().clone();
                Stop::Error(make_error_of_call(self.current_vat, problem, stack))
            }
            other => other.into(),
        })
    }

    /// Writes out what the host holds back of what was printed, if `has_output`, and returns a
    /// failure to write text of the current call.
    fn write_out_held(&self, has_output: bool) -> Result<(), EvalError> {
        let held = self.vats.held_output.as_ref().filter(|_| has_output);
        held.map_or(Ok(()), |held| held.write_out())
            .map_err(|error| match error {
                StreamWriteError::ReaderGone => EvalError::ReaderGone,
                StreamWriteError::Interrupted => EvalError::Interrupted,
                StreamWriteError::Failed { target, code } => {
                    EvalError::Runtime(io_failed("write", code, target))
                }
            })
    }

    /// Returns what it means in the current vat that a call into another stopped by `stop`.
    fn cross_stop(
        &mut self,
        stop: Stop,
        callee_vat: VatId,
        is_init: bool,
        method_name: &BuiltInName,
        call_site: Site,
        built_ins: &CallBuiltIns,
    ) -> Stop {
        let caller_vat = self.current_vat;
        let is_caller_ended = self.vats.is_ended(caller_vat);
        match stop {
            Stop::EndedVat(_) if !is_caller_ended => {
                if is_init {
                    self.end_vat_init(callee_vat);
                }
                self.error_of_refused_call(callee_vat, method_name, call_site, built_ins)
            }
            Stop::Error(_) if is_caller_ended => Stop::EndedVat(Box::new(None)),
            Stop::Error(err) if !is_init && err.iota == system_iotas::INTERNAL_ID => {
                // An error with an internal `iota` has left none of the vat's own program (a
                // dead forwarder, a passed-on `Vat`, or a `core:` function written in Flan).
                // It has the stack of the call here, as in JS `VatSides.#builtInErrorOfCall`.
                let mut frames = err.built_in_frames().to_vec();
                if call_site != Site::Nowhere {
                    let built_ins = if frames.is_empty() {
                        built_ins.of_vat_call(method_name.clone(), call_site)
                    } else {
                        built_ins.for_call.clone()
                    };
                    frames.extend(self.capture_stack(Some(self.span_at(call_site)), built_ins));
                }
                let problem = cross_value(&err.problem, callee_vat, caller_vat, self.vats, None);
                let cause = err.cause.as_ref().map(|cause| {
                    if cause.iota == system_iotas::INTERNAL_ID {
                        Arc::clone(cause)
                    } else {
                        self.cross_error(cause, callee_vat)
                    }
                });
                Stop::Error(Arc::new(ErrorObject::in_vat(
                    system_iotas::INTERNAL_ID,
                    caller_vat,
                    problem,
                    cause,
                    ErrorStack::Raw(frames),
                )))
            }
            Stop::Error(err) => Stop::Error(self.cross_error(&err, callee_vat)),
            Stop::Return(_) | Stop::Break { .. } | Stop::Breaker { .. } => {
                unreachable!("no break goes from one vat to another")
            }
            other => other,
        }
    }

    fn cross_error(&mut self, err: &Arc<ErrorObject>, from_vat: VatId) -> Arc<ErrorObject> {
        let err = RuntimeValue::Error(Arc::clone(err));
        let crossed = cross_value(&err, from_vat, self.current_vat, self.vats, None);
        let RuntimeValue::Error(ref err) = crossed else {
            unreachable!("crossing Error always returns Error");
        };
        Arc::clone(err)
    }

    // -----------------------------------------------------------------------
    // Coercion
    // -----------------------------------------------------------------------

    fn coerce(&mut self, val: RuntimeValue, target: CoercionTarget, site: Site) -> Evaluated {
        self.keeping([val.clone(), target.to_value()], |vm| {
            vm.coerce_held(&val, &target, site)
        })
    }

    /// Does `val as target`, both of which are held.
    fn coerce_held(
        &mut self,
        val: &RuntimeValue,
        target: &CoercionTarget,
        site: Site,
    ) -> Evaluated {
        if self.is_instance_of(val, target, site)? {
            return Ok(Some(val.clone()));
        }
        let is_users = |v: &RuntimeValue| {
            matches!(
                v,
                RuntimeValue::UserObject(_)
                    | RuntimeValue::Class(ClassObject::UserClass(_))
                    | RuntimeValue::Forwarder(_)
            )
        };
        let target_val = target.to_value();
        if !is_users(val) && !is_users(&target_val) {
            let result = builtin_as(val, &target_val);
            return result.map(Some).map_err(|e| self.error_of_as(e, site));
        }
        for (recv, method, arg) in [
            (val, "op as", &target_val),
            (&target_val, "op as from", val),
        ] {
            if !self.has_coercion(recv, method, site)? {
                continue;
            }
            let args = vec![arg.clone()];
            let name = Some(FlanStringAtom::from(method));
            let built_ins = CallBuiltIns::single("infix as", "core:base");
            let result = self.call(recv.clone(), name, args, BTreeMap::new(), site, built_ins)?;
            let Some(result) = result else {
                continue;
            };
            if self.is_instance_of(&result, target, site)? {
                return Ok(Some(result));
            }
            let err = problem_err(Problem::AsWrongResult {
                method_name: FlanStringAtom::from(method),
                to_class_name: target.target_name(),
                class_name: result.class_name(),
            });
            return Err(self.error_of_as(err, site));
        }
        let err = problem_err(Problem::NotConvertible {
            class_name: val.class_name(),
            to_class_name: target.target_name(),
        });
        Err(self.error_of_as(err, site))
    }

    fn error_of_as(&self, err: RuntimeError, site: Site) -> Stop {
        self.error_in(self.error_at(err, site), "infix as", "core:base")
    }

    /// Whether a value is an instance of what it's to be converted to. This evaluates no Flan
    /// code, so nothing has to be held for it: `op instanceof from` is a built-in method of every
    /// class, a vat's included, and no program can define it.
    fn is_instance_of(
        &mut self,
        val: &RuntimeValue,
        target: &CoercionTarget,
        site: Site,
    ) -> Result<bool, Stop> {
        match target {
            CoercionTarget::Class(cls) => Ok(cls.is_instance(val)),
            CoercionTarget::Forwarder(fwd) => {
                let result = self.call_forwarder(
                    fwd.clone(),
                    FlanStringAtom::from("op instanceof from"),
                    vec![val.clone()],
                    BTreeMap::new(),
                    site,
                    CallBuiltIns::single("infix as", "core:base"),
                )?;
                Ok(matches!(
                    result,
                    Some(RuntimeValue::Data(Value::Boolean(true)))
                ))
            }
        }
    }

    /// Returns whether one side of a coercion has a method for it.
    fn has_coercion(&self, recv: &RuntimeValue, method: &str, site: Site) -> Result<bool, Stop> {
        let name = FlanStringAtom::from(method);
        let (ready, has, class_name, is_static) = match recv {
            RuntimeValue::Forwarder(_) => return Ok(true),
            RuntimeValue::UserObject(oh) if method == "op as" => (
                self.heap.user_object(oh.id).ready,
                self.heap
                    .user_class(oh.class.id)
                    .method_table
                    .contains_key(&name),
                oh.class.name.clone(),
                None,
            ),
            RuntimeValue::Class(ClassObject::UserClass(uh)) => {
                let cls = self.heap.user_class(uh.id);
                let has = cls.static_method_table.contains_key(&name);
                (cls.ready, has, uh.name.clone(), Some(true))
            }
            _ => return Ok(false),
        };
        if !ready {
            let err = problem_err(Problem::ObjectNotReady {
                class_name,
                is_static,
            });
            return Err(self.error_of_as(err.ending_run(), site));
        }
        Ok(has)
    }

    // -----------------------------------------------------------------------
    // Making functions and classes
    // -----------------------------------------------------------------------

    #[inline(never)]
    fn eval_class(&mut self, code: &CodeUnit, id: ClassCodeId) -> Evaluated {
        let class = self.make_class(code, id)?;
        self.resolve_class_guards(class.id)?;
        let ctors = self.set_up_static_levels(class.id)?;
        let val = RuntimeValue::Class(ClassObject::UserClass(class.clone()));
        // As the last of them returns, nothing else holds the class. No collection can be due
        // then, as things are, since a constructor's last statement has just had one.
        self.keeping([val.clone()], |vm| vm.run_static_ctors(class.id, ctors))?;
        Ok(Some(val))
    }

    /// Evaluates a class's `extends`, and makes the class.
    fn make_class(&mut self, code: &CodeUnit, id: ClassCodeId) -> Result<UserClassHandle, Stop> {
        let cc = &code.classes[id.0 as usize];
        let superclass = self.eval(code, cc.superclass);
        let superclass = self.locating(superclass, span_or(&cc.superclass_span, &cc.span))?;
        Ok(self.build_user_class(id, superclass)?)
    }

    /// Runs a group of `fn` and `class` statements, each of which may refer to the others.
    #[inline(never)]
    fn run_definitions(
        &mut self,
        code: &CodeUnit,
        entries: &[(u32, FlanStringAtom, CompiledDef)],
        span: &Span,
    ) -> Result<(), Stop> {
        // The frame holds what's made, by these.
        let mut cells = Vec::with_capacity(entries.len());
        for (slot, name, _) in entries {
            let cell = self.heap.alloc_pending_cell(name.clone());
            self.frame_mut().locals[*slot as usize] = LocalSlot::Cell(cell);
            cells.push(cell);
        }
        let result = self.make_definitions(code, entries, &cells, span);
        for cell in cells {
            self.heap.settle_cell(cell);
        }
        for (class_id, ctors) in result? {
            self.run_static_ctors(class_id, ctors)?;
        }
        Ok(())
    }

    /// Makes each function and class of a group, evaluates their guards, and sets up the
    /// classes' static sides. Returns the classes which have static constructors to run.
    fn make_definitions(
        &mut self,
        code: &CodeUnit,
        entries: &[(u32, FlanStringAtom, CompiledDef)],
        cells: &[CellId],
        span: &Span,
    ) -> Result<Vec<PendingStaticClass>, Stop> {
        let mut funcs_and_classes = Vec::with_capacity(entries.len());
        for ((_, _, def), cell) in entries.iter().zip(cells) {
            let (made, val) = match def {
                CompiledDef::Fn(id) => {
                    let handle = self.make_deferred_fn(&code.funcs[id.0 as usize], *id);
                    (DefRunCreated::Fn(handle.id), RuntimeValue::Function(handle))
                }
                CompiledDef::Class(id) => {
                    let handle = self.make_class(code, *id)?;
                    let val = RuntimeValue::Class(ClassObject::UserClass(handle.clone()));
                    (DefRunCreated::Class(handle.id), val)
                }
            };
            self.heap.settle_cell(*cell);
            self.heap
                .write_cell(*cell, Some(val), self.checkpoint.as_deref_mut());
            funcs_and_classes.push(made);
        }
        let mut pending = Vec::new();
        let mut finish = || -> Result<(), EvalError> {
            for made in &funcs_and_classes {
                match *made {
                    DefRunCreated::Fn(id) => self.resolve_deferred_func_guards(id)?,
                    DefRunCreated::Class(id) => self.resolve_class_guards(id)?,
                }
            }
            for made in &funcs_and_classes {
                if let DefRunCreated::Class(id) = *made {
                    pending.push((id, self.set_up_static_levels(id)?));
                }
            }
            Ok(())
        };
        finish().map_err(|e| attach_span(e, || self.stamp(span)))?;
        // One with nothing to run is ready before any of the others' code runs.
        for (id, ctors) in &pending {
            if ctors.is_empty() {
                self.heap.user_class_mut(*id).ready = true;
            }
        }
        Ok(pending)
    }

    /// Makes a function of a group, whose guards are evaluated once the group is made.
    fn make_deferred_fn(&mut self, fc: &FuncCode, id: FuncCodeId) -> FuncHandle {
        let deferred_guards = fc.const_guards.is_none().then(|| DeferredFnGuards {
            arg_sources: fc
                .arg_guards
                .iter()
                .map(|g| self.snapshot_var_loc(g.loc))
                .collect(),
            result_source: fc
                .result_guard
                .as_ref()
                .map(|rg| self.snapshot_var_loc(rg.guard.loc)),
        });
        let captures = self.populate_captures(&fc.capture_specs);
        let iota_id = fc.iota_override.unwrap_or_else(|| self.alloc_iota_id());
        self.heap.alloc_func(FuncEntry {
            code: Rc::clone(&self.call_stack.last().expect("a frame").code),
            func_idx: id,
            iota_id,
            vat_id: self.current_vat,
            name: fc.name.clone(),
            captures,
            guards: fc.const_guards.clone().unwrap_or_default(),
            deferred_guards,
        })
    }

    /// Runs the static constructors of a class, which something holds, and of those it
    /// extends. Then it's ready.
    fn run_static_ctors(
        &mut self,
        class_id: UserClassId,
        ctors: Vec<StaticCtor>,
    ) -> Result<(), Stop> {
        for (definer_cls_id, level_idx, func_code_id) in ctors {
            let site = Site::Class(self.heap.user_class(class_id).class_idx);
            let code = Rc::clone(&self.heap.user_class(definer_cls_id).code);
            let env = ClassEnv::Static {
                definer_cls_id,
                receiver_cls_id: class_id,
                level_idx,
            };
            let callee = Callee {
                code,
                func_code_id,
                func_id: None,
                class_env: Some(env),
                method_name: None,
                guards: Rc::default(),
            };
            let (args, keywords) = (Vec::new(), BTreeMap::new());
            self.call_function(callee, args, keywords, site, CallBuiltIns::none())?;
        }
        self.heap.user_class_mut(class_id).ready = true;
        Ok(())
    }

    /// Makes a breaker, and binds it to a variable.
    fn bind_breaker(
        &mut self,
        slot: u32,
        iota_id: i64,
        block_name: Option<FlanStringAtom>,
    ) -> BreakerId {
        let breaker = self
            .heap
            .alloc_breaker(iota_id, self.current_vat, block_name);
        let id = breaker.id;
        self.frame_mut().locals[slot as usize] =
            LocalSlot::Val(Some(RuntimeValue::Breaker(breaker)));
        id
    }

    /// Reads the receiver of a `super` form at `span`.
    fn read_super_locs(
        &self,
        this_loc: VarLoc,
        class_loc: VarLoc,
        span: &Span,
    ) -> Result<(RuntimeValue, UserClassHandle), EvalError> {
        let this_val = self
            .read_implied_var(this_loc, "this", span)?
            .expect("`this` in class scope");
        let class_val = self
            .read_implied_var(class_loc, "class", span)?
            .expect("`class` in class scope");
        let RuntimeValue::Class(ClassObject::UserClass(ref class_handle)) = class_val else {
            unreachable!("`class` in super call is a UserClass");
        };
        Ok((this_val, class_handle.clone()))
    }

    /// Evaluates the guards of a function which the current frame's code makes.
    fn read_fn_guards(&self, fc: &FuncCode) -> Result<Rc<ResolvedFnGuards>, EvalError> {
        if let Some(guards) = &fc.const_guards {
            return Ok(Rc::clone(guards));
        }
        let eval = |g: &CompiledGuardRef| {
            self.read_guard(g)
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

    fn eval_fn(&mut self, func_code_id: FuncCodeId) -> Result<Option<RuntimeValue>, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let fc = &code.funcs[func_code_id.0 as usize];

        let guards = self.read_fn_guards(fc)?;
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
        Ok(Some(RuntimeValue::Function(handle)))
    }

    #[inline(never)]
    fn run_functions(&mut self, entries: &[(u32, FuncCodeId)]) -> Result<(), EvalError> {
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
                let guards = self.read_fn_guards(fc)?;
                self.heap.func_mut(fid).guards = guards;
            }
        }

        Ok(())
    }

    /// Returns the built-ins' part of a call written in the program, `expr_id`, which is just
    /// whether the call is the outermost.
    fn built_ins_of_call(&self, expr_id: ExprId) -> CallBuiltIns {
        if self.frame().code.outermost_call == Some(expr_id) {
            CallBuiltIns::outermost()
        } else {
            CallBuiltIns::none()
        }
    }

    /// Makes the message which the message literal `expr_id` is of.
    #[inline(never)]
    fn make_message(
        &mut self,
        expr_id: ExprId,
        msg_name: FlanStringAtom,
        args: Vec<RuntimeValue>,
        keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
    ) -> Evaluated {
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
            .map_err(|e| self.error_in(self.error_at(e, site), "message", "core:base"))?;
        Ok(Some(msg))
    }

    /// Constructs an `Error` via `Error."op new"(problem, cause: ?, stack: ?)`,
    /// mirroring JS `ErrorValues.#constructError` check order line-for-line.
    fn construct_error(
        &mut self,
        pos_args: Vec<RuntimeValue>,
        keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        caller_built_ins: &BuiltInFrames,
    ) -> Result<Arc<ErrorObject>, EvalError> {
        let method = FlanStringAtom::from("op new");
        check_positional_count(&method, 1, Some(1), pos_args.len()).map_err(EvalError::Runtime)?;

        let problem = pos_args.into_iter().next().expect("checked len == 1");
        if !matches!(
            problem,
            RuntimeValue::Data(Value::Pickle(_)) | RuntimeValue::RuntimePickle(_)
        ) {
            return Err(EvalError::Runtime(problem_err(Problem::ArgWrongClass {
                callee: FlanStringAtom::from("method"),
                name: method,
                index: BigInt::from(1),
                expected: vec![FlanStringAtom::from("Pickle")],
                class_name: problem.class_name(),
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
                            flan_util::lone_name_text_of_atom(&other.class_name())
                        );
                        return Err(EvalError::Runtime(problem_err(Problem::OptionWrongValue {
                            subject: FlanStringAtom::from("keyword"),
                            key: key.clone(),
                            expected: FlanStringAtom::from("an `Error`"),
                            actual: FlanStringAtom::from(actual),
                        })));
                    }
                },
                Some("stack") => {
                    if !matches!(
                        value,
                        RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)
                    ) {
                        return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                            subject: FlanStringAtom::from("keyword"),
                            key: key.clone(),
                            expected: vec![FlanStringAtom::from("Array")],
                            class_name: value.class_name(),
                        })));
                    }
                    match validate_stack_array(value) {
                        Ok(arr) => stack = Some(ErrorStack::Value(arr)),
                        Err(why) => {
                            return Err(EvalError::Runtime(problem_err(
                                Problem::OptionNotWellFormed {
                                    subject: FlanStringAtom::from("keyword"),
                                    key: key.clone(),
                                    expected: None,
                                    why: FlanStringAtom::from(why),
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

    fn vat_getter(&mut self, vh: &VatObjHandle, name: &FlanStringAtom) -> Option<RuntimeValue> {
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
            Some("loader") => {
                let owner_vat = self.vats.get_mut(vh.vat_id());
                let owner_vat = owner_vat.expect("controller vat present");
                Some(RuntimeValue::Loader(
                    vh.loader(|| owner_vat.alloc_iota_id()),
                ))
            }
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

    fn reap_vat(
        &mut self,
        parent_vh: &VatObjHandle,
        child_arg: &RuntimeValue,
    ) -> Result<(), EvalError> {
        let RuntimeValue::Vat(child_vh) = child_arg else {
            return Err(EvalError::Runtime(arg_wrong_class(
                &FlanStringAtom::from("reap"),
                1,
                &["Vat"],
                child_arg.class_name(),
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

        let sv = super_val.ok_or_else(|| self.void_used("a class's superclass", super_span))?;
        let RuntimeValue::Class(ref super_cls) = sv else {
            return Err(EvalError::Runtime(
                problem_err(Problem::NotAClass {
                    class_name: sv.class_name(),
                    operator: FlanStringAtom::from("extends"),
                })
                .with_span(self.stamp(super_span)),
            ));
        };
        let super_cls = super_cls.clone();

        let mut method_table: HashMap<FlanStringAtom, (UserClassId, u32)> = HashMap::new();
        let mut static_method_table: HashMap<FlanStringAtom, (UserClassId, u32)> = HashMap::new();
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
                let own_name = shown_name_of(cc.name.as_ref());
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
                        class_name: super_cls.name(),
                        sealed: is_sealed.then_some(true),
                    })
                    .with_span(self.stamp(super_span)),
                ));
            }
            ClassObject::Metaclass(_) | ClassObject::UserMetaclass(_) => {
                return Err(EvalError::Runtime(
                    problem_err(Problem::NotExtendable {
                        class_name: super_cls.name(),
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

        let name = shown_name_of(cc.name.as_ref());
        let iota_name = cc.name.clone();
        let mut meta_buf = FlanStringAtomBuf::new();
        meta_buf.push_str("metaclass ");
        meta_buf.push_string(&name);
        let meta_name = meta_buf.into_atom();
        let meta_iota_name = iota_name.as_ref().map(|n| {
            let mut mb = FlanStringAtomBuf::new();
            mb.push_str("metaclass ");
            mb.push_string(n);
            mb.into_atom()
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
                let cid = self.heap.alloc_class_var_cell(true, v.member_class);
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
                let hfc = &lvl_code.funcs[hfid.0 as usize];
                let fh = self.heap.alloc_func(FuncEntry {
                    code: Rc::clone(&lvl_code),
                    func_idx: *hfid,
                    iota_id,
                    vat_id: self.current_vat,
                    name: Some(hname.clone()),
                    captures: Vec::new(),
                    guards: Rc::clone(hg),
                    deferred_guards: early_static_guards(hfc, hg, &slots, &named_slots),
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

    /// Returns the value of a static variable, of the class which the reference's target gave.
    fn read_static_ref(
        &mut self,
        e: &CompiledStaticRef,
        target_val: Option<RuntimeValue>,
        this_val: Option<RuntimeValue>,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        let CompiledStaticRef {
            name: member_name,
            stands_in,
            span,
            ..
        } = e;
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
        match &lvl.slots[slot_idx as usize] {
            CaptureSlot::Value(v) => Ok(v.clone()),
            CaptureSlot::Cell(cid) => {
                self.read_cell_val(*cid, member_name, span, self.cur_source())
            }
        }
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

        let read_fn_guards = |fc_id: FuncCodeId| -> Result<Rc<ResolvedFnGuards>, EvalError> {
            let fc = &code.funcs[fc_id.0 as usize];
            if let Some(guards) = &fc.const_guards {
                return Ok(Rc::clone(guards));
            }
            let mut arg_guards = Vec::with_capacity(fc.arg_guards.len());
            for g in &fc.arg_guards {
                if g.is_static_member {
                    arg_guards.push(None);
                } else {
                    arg_guards.push(Some(self.read_guard_in_class(cls_id, g).map_err(|e| {
                        attach_span(e, || stamp_span(&fc.enclosing_span, &code.source))
                    })?));
                }
            }
            let result_guard = if let Some(ref rg) = fc.result_guard {
                if rg.guard.is_static_member {
                    None
                } else {
                    Some(self.read_guard_in_class(cls_id, &rg.guard).map_err(|e| {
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

        let ctor_guards = read_fn_guards(cc.ctor)?;
        let mut method_guards = Vec::with_capacity(cc.methods.len());
        for &(_, mid) in &cc.methods {
            method_guards.push(read_fn_guards(mid)?);
        }
        let mut helper_guards = Vec::with_capacity(cc.helpers.len());
        for &(_, hid, _) in &cc.helpers {
            helper_guards.push(read_fn_guards(hid)?);
        }
        let mut static_method_guards = Vec::with_capacity(cc.static_methods.len());
        for &(_, smid) in &cc.static_methods {
            static_method_guards.push(read_fn_guards(smid)?);
        }
        let mut static_helper_guards = Vec::with_capacity(cc.static_helpers.len());
        for &(_, shid, _) in &cc.static_helpers {
            static_helper_guards.push(read_fn_guards(shid)?);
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
        keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
    ) -> Result<(), EvalError> {
        if pos_args.is_empty() && keywords.is_empty() {
            return Ok(());
        }
        let name = FlanStringAtom::from("op new");
        check_no_keywords(&name, keywords)
            .and_then(|()| check_positional_count(&name, 0, Some(0), pos_args.len()))
            .map_err(|e| self.error_at(e, call_site))
    }

    fn construct_user_object(
        &mut self,
        cls_handle: UserClassHandle,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
    ) -> Evaluated {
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

        let (own_code, ctor_id, ctor_is_simple_zero_arg, obj_iota_override) = {
            let entry = self.heap.user_class(cls_handle.id);
            let cc = &entry.code.classes[entry.class_idx.0 as usize];
            (
                Rc::clone(&entry.code),
                cc.ctor,
                cc.ctor_is_simple_zero_arg,
                cc.object_iota_override,
            )
        };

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
                let cid = self.heap.alloc_class_var_cell(false, v.member_class);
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
        let ctor = Callee {
            code: own_code,
            func_code_id: ctor_id,
            func_id: None,
            class_env: Some(ClassEnv::Instance {
                definer_cls_id: cls_handle.id,
                obj_id: obj_handle.id,
                level_idx: own_lvl_idx,
            }),
            method_name: None,
            guards: Rc::clone(&self.heap.user_class(cls_handle.id).guards.ctor),
        };

        // The frame holds the object while its constructor runs, but not as that returns.
        let obj = RuntimeValue::UserObject(obj_handle.clone());
        self.keeping([obj.clone()], |vm| {
            vm.call_function(ctor, pos_args, keywords, call_site, CallBuiltIns::none())
        })?;
        self.heap.user_object_mut(obj_handle.id).ready = true;
        Ok(Some(obj))
    }

    /// Runs the constructor of the superclass, of the class whose constructor the current frame is of.
    fn construct_super(
        &mut self,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
    ) -> Evaluated {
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
                Ok(None)
            }
            ClassObject::UserClass(super_uh) => {
                self.resolve_class_guards(super_uh.id)?;
                let entry = self.heap.user_class(super_uh.id);
                let cc = &entry.code.classes[entry.class_idx.0 as usize];
                let ctor = Callee {
                    code: Rc::clone(&entry.code),
                    func_code_id: cc.ctor,
                    func_id: None,
                    class_env: Some(ClassEnv::Instance {
                        definer_cls_id: super_uh.id,
                        obj_id,
                        level_idx: lvl_idx - 1,
                    }),
                    method_name: None,
                    guards: Rc::clone(&entry.guards.ctor),
                };
                if cc.ctor_is_simple_zero_arg {
                    self.check_new_without_args(&pos_args, &keywords, call_site)?;
                }
                self.call_function(ctor, pos_args, keywords, call_site, CallBuiltIns::none())
            }
            _ => unreachable!("validated superclass is Object or UserClass"),
        }
    }

    /// Does a binary operator whose left operand is an object, by its method for that.
    fn call_object_operator(
        &mut self,
        oh: UserObjectHandle,
        infix_name: &'static str,
        op_name: &str,
        rhs: RuntimeValue,
        call_site: Site,
    ) -> Evaluated {
        if !self.heap.user_object(oh.id).ready {
            let err = self.error_at(object_not_ready(&oh), call_site);
            return Err(self.error_in(err, infix_name, "core:base"));
        }
        let name = FlanStringAtom::from(op_name);
        let class = self.heap.user_class(oh.class.id);
        if !class.method_table.contains_key(&name) {
            let class_name = oh.class.name.clone();
            let err = problem_err(Problem::ClassLacksMethod { class_name, name });
            return Err(self.error_in(self.error_at(err, call_site), infix_name, "core:base"));
        }
        let (args, keywords) = (vec![rhs], BTreeMap::new());
        let built_ins = CallBuiltIns::single(infix_name, "core:base");
        self.call_object_method(oh, name, args, keywords, call_site, built_ins)
    }

    /// Calls a method which an object's class has written.
    fn call_object_method(
        &mut self,
        oh: UserObjectHandle,
        method_name: FlanStringAtom,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: CallBuiltIns,
    ) -> Evaluated {
        if !self.heap.user_object(oh.id).ready {
            let err = object_not_ready(&oh);
            return Err(self.error_of_call(err, call_site, &built_ins));
        }
        let class = self.heap.user_class(oh.class.id);
        let Some(&method) = class.method_table.get(&method_name) else {
            let err = missing_method_error(&RuntimeValue::UserObject(oh), &method_name);
            return Err(self.error_of_call(err, call_site, &built_ins));
        };
        let callee = self.object_method(&oh, method, method_name)?;
        self.call_function(callee, pos_args, keywords, call_site, built_ins)
    }

    /// Returns a method for a call of it on an object, where it's the one at an index in the class
    /// which defines it, which the object's own class may extend.
    fn object_method(
        &mut self,
        oh: &UserObjectHandle,
        (definer_cls_id, method_idx): (UserClassId, u32),
        name: FlanStringAtom,
    ) -> Result<Callee, EvalError> {
        self.resolve_class_guards(definer_cls_id)?;
        let mut levels = self.heap.user_object(oh.id).levels.iter();
        let level_idx = levels
            .position(|l| l.class_id == definer_cls_id)
            .expect("definer class level present on object") as u16;
        let definer = self.heap.user_class(definer_cls_id);
        let cc = &definer.code.classes[definer.class_idx.0 as usize];
        Ok(Callee {
            code: Rc::clone(&definer.code),
            func_code_id: cc.methods[method_idx as usize].1,
            func_id: None,
            class_env: Some(ClassEnv::Instance {
                definer_cls_id,
                obj_id: oh.id,
                level_idx,
            }),
            method_name: Some(name),
            guards: Rc::clone(&definer.guards.methods[method_idx as usize]),
        })
    }

    /// Does a binary operator whose left operand is a class, by its static method for that.
    fn call_class_operator(
        &mut self,
        uh: UserClassHandle,
        infix_name: &'static str,
        op_name: &str,
        rhs: RuntimeValue,
        call_site: Site,
    ) -> Evaluated {
        let class = self.heap.user_class(uh.id);
        if !class.ready {
            let err = self.error_at(class_not_ready(&uh), call_site);
            return Err(self.error_in(err, infix_name, "core:base"));
        }
        let name = FlanStringAtom::from(op_name);
        if !class.static_method_table.contains_key(&name) {
            let class_name = uh.meta_name.clone();
            let err = problem_err(Problem::ClassLacksMethod { class_name, name });
            return Err(self.error_in(self.error_at(err, call_site), infix_name, "core:base"));
        }
        let (args, keywords) = (vec![rhs], BTreeMap::new());
        let built_ins = CallBuiltIns::single(infix_name, "core:base");
        self.call_class_method(uh, name, args, keywords, call_site, built_ins)
    }

    /// Calls a static method which a class has written.
    fn call_class_method(
        &mut self,
        uh: UserClassHandle,
        method_name: FlanStringAtom,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
        built_ins: CallBuiltIns,
    ) -> Evaluated {
        let class = self.heap.user_class(uh.id);
        if !class.ready {
            let err = class_not_ready(&uh);
            return Err(self.error_of_call(err, call_site, &built_ins));
        }
        let Some(&method) = class.static_method_table.get(&method_name) else {
            let recv = RuntimeValue::Class(ClassObject::UserClass(uh));
            let err = missing_method_error(&recv, &method_name);
            return Err(self.error_of_call(err, call_site, &built_ins));
        };
        let callee = self.class_method(&uh, method, method_name);
        self.call_function(callee, pos_args, keywords, call_site, built_ins)
    }

    /// Returns a static method for a call of it on a class, where it's the one at an index in the
    /// class which defines it, which the one called may extend.
    fn class_method(
        &self,
        uh: &UserClassHandle,
        (definer_cls_id, method_idx): (UserClassId, u32),
        name: FlanStringAtom,
    ) -> Callee {
        let levels = &self.heap.user_class(uh.id).static_levels;
        let level_idx = levels
            .iter()
            .position(|l| l.class_id == definer_cls_id)
            .expect("definer static level present on class");
        let guards = levels[level_idx].static_method_guards[method_idx as usize].clone();
        let definer = self.heap.user_class(definer_cls_id);
        let cc = &definer.code.classes[definer.class_idx.0 as usize];
        Callee {
            code: Rc::clone(&definer.code),
            func_code_id: cc.static_methods[method_idx as usize].1,
            func_id: None,
            class_env: Some(ClassEnv::Static {
                definer_cls_id,
                receiver_cls_id: uh.id,
                level_idx: level_idx as u16,
            }),
            method_name: Some(name),
            guards,
        }
    }

    /// Calls the method which `super.name()` is, in the code of `definer_cls`: the one of its
    /// superclass, on the object or class `recv`.
    fn call_super_method(
        &mut self,
        recv: RuntimeValue,
        definer_cls: UserClassHandle,
        method_name: FlanStringAtom,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
        call_site: Site,
    ) -> Evaluated {
        let super_cls = match definer_cls.superclass.as_ref() {
            ClassObject::UserClass(uh) => Some(uh.id),
            _ => None,
        };
        let is_built_in = match &recv {
            RuntimeValue::UserObject(oh) => {
                if !self.heap.user_object(oh.id).ready {
                    return Err(self.error_at(object_not_ready(oh), call_site).into());
                }
                let method = super_cls
                    .and_then(|id| self.heap.user_class(id).method_table.get(&method_name));
                if let Some(&method) = method {
                    let callee = self.object_method(oh, method, method_name)?;
                    let built_ins = CallBuiltIns::none();
                    return self.call_function(callee, pos_args, keywords, call_site, built_ins);
                }
                is_universal_object_method(&method_name) || method_name.as_ascii() == Some("op as")
            }
            RuntimeValue::Class(ClassObject::UserClass(uh)) => {
                if !self.heap.user_class(uh.id).ready {
                    return Err(self.error_at(class_not_ready(uh), call_site).into());
                }
                let method = super_cls.and_then(|id| {
                    let class = self.heap.user_class(id);
                    class.static_method_table.get(&method_name)
                });
                if let Some(&method) = method {
                    let callee = self.class_method(uh, method, method_name);
                    let built_ins = CallBuiltIns::none();
                    return self.call_function(callee, pos_args, keywords, call_site, built_ins);
                }
                if method_name.as_ascii() == Some("op new") {
                    return self.construct_user_object(uh.clone(), pos_args, keywords, call_site);
                }
                is_universal_class_method(&method_name)
                    || matches!(method_name.as_ascii(), Some("op as" | "op as from"))
            }
            _ => unreachable!("`super` is in a method of an object or a class"),
        };
        if is_built_in {
            let built_ins = CallBuiltIns::none();
            return self.call_data_method(
                &recv,
                &method_name,
                &pos_args,
                &keywords,
                call_site,
                &built_ins,
            );
        }
        let err = problem_err(Problem::SuperLacksMethod {
            class_name: definer_cls.superclass.name(),
            name: method_name,
        });
        Err(self.error_at(err, call_site).into())
    }

    /// Reads a stream of another vat, by `read`, for the method `method_name`.
    fn read_forwarder(
        &mut self,
        reader: Option<FormatReaderHandle>,
        fwd: ForwarderHandle,
        method_name: &FlanStringAtom,
        call_site: Site,
        built_ins: &CallBuiltIns,
        read: impl FnOnce(&mut VmForwarderHost<'_, 'a>) -> Result<Option<RuntimeValue>, PendingFailure>,
    ) -> Evaluated {
        if self.active_forwarder_reads.len() >= MAX_FORWARDER_READ_DEPTH {
            return Err(stack_overflow());
        }
        let caller_vat = self.current_vat;
        let frames = built_ins
            .for_call
            .with_inner(method_name.clone(), "core:base");
        self.active_forwarder_reads.push((reader, fwd));
        let result = read(&mut VmForwarderHost {
            vm: self,
            caller_vat,
            call_site,
            call_built_ins: CallBuiltIns::same(frames),
        });
        self.active_forwarder_reads.pop();
        result.map_err(|failure| match failure {
            PendingFailure::Error(err) => Stop::Error(err),
            PendingFailure::Runtime(re) => {
                let err = EvalError::Runtime(re);
                self.error_of_builtin_call(
                    err,
                    call_site,
                    method_name,
                    "core:base",
                    false,
                    built_ins,
                )
            }
            PendingFailure::EndedVat(err) => Stop::EndedVat(Box::new(err)),
            PendingFailure::RootFatal(err) => Stop::Host(Box::new(err)),
        })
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
                    RuntimeValue::InputStream(s) => {
                        let _ = s.close();
                    }
                    _ => {}
                }
            }
        }
    }
}

/// The target of a call whose parts are made at run time.
enum ApplyTarget {
    Value(RuntimeValue),
    /// `this`, and the class whose superclass's method it is.
    Super(RuntimeValue, UserClassHandle),
    SuperConstruct,
}

/// What a check of a guard which isn't written as a call has of the call around it.
struct GuardedCall {
    /// The frames of the built-ins which called the function whose argument it is.
    built_ins: BuiltInFrames,
    is_outermost: bool,
    is_arg: bool,
}

impl GuardedCall {
    const NONE: Self = Self {
        built_ins: BuiltInFrames(None),
        is_outermost: false,
        is_arg: false,
    };
}

/// Calls what visits a collection, for one element: with its key and its value.
type Visitor<'c, V> = &'c mut dyn FnMut(&mut V, Value, RuntimeValue) -> Evaluated;

/// A static constructor to run: the class which defines it, its level there, and its code.
type StaticCtor = (UserClassId, u16, FuncCodeId);

impl Raised {
    /// Returns whether it's an error which may still be given a place.
    fn err_has_no_place(&self) -> bool {
        matches!(&self.err, EvalError::Runtime(re) if re.span().is_none() && !re.ends_run())
    }
}

fn stack_overflow() -> Stop {
    let err = problem_err(Problem::EngineFailure {
        kind: FlanStringAtom::from("stackOverflow"),
        message: None,
    });
    EvalError::Runtime(err.ending_run()).into()
}

fn is_engine_failure(re: &RuntimeError) -> bool {
    re.problem().tag().as_ascii() == Some("core.problem.EngineFailure@1")
}

fn boolean(val: bool) -> RuntimeValue {
    RuntimeValue::Data(Value::Boolean(val))
}

/// Returns the `boolean` which a guard's function gave, or a description of what it gave.
fn boolean_of(val: Option<RuntimeValue>) -> Result<bool, FlanStringAtom> {
    match val {
        Some(RuntimeValue::Data(Value::Boolean(val))) => Ok(val),
        None => Err(FlanStringAtom::from("`void`")),
        Some(other) => Err(FlanStringAtom::from(format!(
            "a value of class `{}`",
            flan_util::lone_name_text_of_atom(&other.class_name())
        ))),
    }
}

/// Returns whether a value's operators are methods which a program wrote, or another vat's.
fn is_user_defined(val: &RuntimeValue) -> bool {
    matches!(
        val,
        RuntimeValue::UserObject(_)
            | RuntimeValue::Class(ClassObject::UserClass(_))
            | RuntimeValue::Forwarder(_)
    )
}

/// Checks the count of a call's arguments, and its keywords.
fn check_args(
    fc: &FuncCode,
    pos_args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
) -> Result<(), RuntimeError> {
    let callee = || FlanStringAtom::from("function");
    let min = fc.required_slots.len();
    let max = (!fc.has_rest).then_some(min + fc.opt_slots.len());
    if pos_args.len() < min || max.is_some_and(|max| pos_args.len() > max) {
        return Err(problem_err(Problem::ArgCount {
            callee: callee(),
            name: fc.name.clone(),
            min: BigInt::from(min),
            max: max.map(BigInt::from),
            actual: BigInt::from(pos_args.len()),
        }));
    }
    let is_unknown = |key: &&FlanStringAtom| !fc.keywords.iter().any(|dk| &dk.key == *key);
    if !fc.has_keyword_rest && keywords.keys().any(|key| is_unknown(&key)) {
        return Err(problem_err(Problem::KeywordUnknown {
            callee: callee(),
            name: fc.name.clone(),
            keys: keywords.keys().filter(is_unknown).cloned().collect(),
        }));
    }
    let is_missing = |dk: &&CompiledKeywordParam| !dk.optional && !keywords.contains_key(&dk.key);
    if let Some(dk) = fc.keywords.iter().find(is_missing) {
        return Err(problem_err(Problem::KeywordMissing {
            callee: callee(),
            name: fc.name.clone(),
            key: dk.key.clone(),
        }));
    }
    Ok(())
}

/// Puts a call's arguments into the variables of the function's frame.
fn bind_args(
    fc: &FuncCode,
    pos_args: Vec<RuntimeValue>,
    mut keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
) -> Result<Vec<LocalSlot>, RuntimeError> {
    let mut locals = vec![LocalSlot::Val(None); fc.frame_size as usize];
    let mut pos_args = pos_args.into_iter();
    for slot in fc.required_slots.iter().chain(&fc.opt_slots) {
        let arg = pos_args.next();
        if let Some(slot) = *slot {
            locals[slot as usize] = LocalSlot::Val(arg);
        }
    }
    if let Some(rest_slot) = fc.rest_slot {
        let mut builder = RuntimeArrayBuilder::new();
        for arg in pos_args {
            builder.push(arg)?;
        }
        locals[rest_slot as usize] = LocalSlot::Val(Some(builder.finish()?));
    }
    for dk in &fc.keywords {
        let arg = keywords.remove(&dk.key);
        if let Some(slot) = dk.slot {
            locals[slot as usize] = LocalSlot::Val(arg);
        }
    }
    if let Some(kw_rest_slot) = fc.keyword_rest_slot {
        let rest = RuntimeValue::from_record_map(keywords)?;
        locals[kw_rest_slot as usize] = LocalSlot::Val(Some(rest));
    }
    Ok(locals)
}

struct VmForwarderHost<'vm, 'a> {
    vm: &'vm mut Vm<'a>,
    caller_vat: VatId,
    call_site: Site,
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
        self.vm.handlers += 1;
        let result = self.vm.call_forwarder(
            fwd,
            FlanStringAtom::from(method),
            args,
            BTreeMap::new(),
            self.call_site,
            self.call_built_ins.clone(),
        );
        if let Err(Stop::Raised(raised)) = &result
            && let EvalError::Runtime(re) = &raised.err
            && allow_missing_location
            && is_lack_of_location_problem(re.problem())
        {
            self.vm.handlers -= 1;
            return SubcallOutcome::LackOfLocation;
        }
        let result = result.map_err(|stop| self.vm.settle(stop));
        self.vm.handlers -= 1;
        match result {
            Ok(val) => SubcallOutcome::Value(val),
            Err(Stop::Error(err)) => SubcallOutcome::Error(err),
            Err(Stop::EndedVat(err)) => SubcallOutcome::EndedVat(*err),
            Err(Stop::Host(err)) => SubcallOutcome::RootFatal(*err),
            Err(Stop::Return(_) | Stop::Break { .. } | Stop::Breaker { .. } | Stop::Raised(_)) => {
                unreachable!("ends within the vat, or is settled")
            }
        }
    }

    fn roots_len(&self) -> usize {
        self.vm.held.len()
    }

    fn push_root(&mut self, val: RuntimeValue) {
        self.vm.hold(val);
    }

    fn truncate_roots(&mut self, len: usize) {
        self.vm.held.truncate(len);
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

/// Returns the names of an operator's method of the intrinsics object, and of the method by which an
/// object does it, for the ones which an object can.
fn users_operator(method: &str) -> Option<(&'static str, &'static str)> {
    Some(match method {
        "infix +" => ("infix +", "op +"),
        "infix -" => ("infix -", "op -"),
        "infix *" => ("infix *", "op *"),
        "infix /" => ("infix /", "op /"),
        "infix %" => ("infix %", "op %"),
        "infix **" => ("infix **", "op **"),
        "infix &" => ("infix &", "op &"),
        "infix |" => ("infix |", "op |"),
        "infix ^" => ("infix ^", "op ^"),
        "infix <<" => ("infix <<", "op <<"),
        "infix >>" => ("infix >>", "op >>"),
        _ => return None,
    })
}

/// Returns whether a method of the intrinsics object, with two arguments, does its work by a
/// method of one of them: a conversion, a question to a forwarder, or an operator whose left
/// operand is an object, a class, or a forwarder.
fn is_users_infix(method: &str, args: &[RuntimeValue]) -> bool {
    match method {
        "infix as" => matches!(args[1], RuntimeValue::Class(_) | RuntimeValue::Forwarder(_)),
        "infix instanceof" => matches!(args[1], RuntimeValue::Forwarder(_)),
        _ => is_user_defined(&args[0]) && users_operator(method).is_some(),
    }
}

/// Returns whether a forwarder has a method of its own, rather than passing the call on.
fn is_forwarders_own(method: &str) -> bool {
    matches!(
        method,
        "get class" | "get iota" | "hash" | "op :==:" | "op :<=>:" | "op ==" | "op <=>"
    )
}

/// Returns whether every object has a method of the name, which its class can't write.
fn is_universal_object_method(name: &FlanStringAtom) -> bool {
    name.as_ascii()
        .is_some_and(|name| is_forwarders_own(name) || matches!(name, "class" | "iota"))
}

/// Returns the error of using an object before its constructor is done.
fn object_not_ready(oh: &UserObjectHandle) -> RuntimeError {
    let class_name = oh.class.name.clone();
    problem_err(Problem::ObjectNotReady {
        class_name,
        is_static: None,
    })
    .ending_run()
}

/// Returns the error of using a class before its static constructor is done.
fn class_not_ready(uh: &UserClassHandle) -> RuntimeError {
    let class_name = uh.name.clone();
    problem_err(Problem::ObjectNotReady {
        class_name,
        is_static: Some(true),
    })
    .ending_run()
}

/// Returns whether `re` is a missing-method / non-class-`new` lookup failure
/// raised before entering a method, which so belongs to the caller, and not to the
/// missing method. On `intrinsics`, `ClassLacksMethod` and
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
                && let Some(Value::Symbol(op)) = rec.get(&FlanStringAtom::from("operator"))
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

fn receiver_use_desc(method_name: Option<&FlanStringAtom>) -> &'static str {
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

fn arg_use_desc(method_name: Option<&FlanStringAtom>) -> &'static str {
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

fn args_use_desc(method_name: &FlanStringAtom, keywords: bool) -> &'static str {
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

/// Returns whether an error has no span yet, and is of a kind which can have one. The engine's own
/// failure isn't.
fn takes_span(err: &RuntimeError) -> bool {
    err.span().is_none() && !(err.ends_run() && is_engine_failure(err))
}

/// Places `err` at the span which `find_span` returns, if it takes one.
fn attach_span(err: EvalError, find_span: impl FnOnce() -> Span) -> EvalError {
    match err {
        EvalError::Runtime(e) if takes_span(&e) => EvalError::Runtime(e.with_span(find_span())),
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
                use_desc: FlanStringAtom::from("the receiver of a method call"),
            })
            .with_span(stamp_span(&g.span, source)),
        )
    })
}

/// Returns what gives the guards of a static helper function which name static variables, if any
/// do, for a call of it before the static constructor stores them. Code of a static member class
/// may make one. Its other guards are in `resolved`.
fn early_static_guards(
    fc: &FuncCode,
    resolved: &ResolvedFnGuards,
    slots: &[CaptureSlot],
    named_slots: &HashMap<FlanStringAtom, u32>,
) -> Option<DeferredFnGuards> {
    let result = fc.result_guard.as_ref().map(|rg| &rg.guard);
    if !fc
        .arg_guards
        .iter()
        .chain(result)
        .any(|g| g.is_static_member)
    {
        return None;
    }
    let source = |g: &CompiledGuardRef, guard: &Option<RuntimeValue>| {
        Some(if g.is_static_member {
            slots[named_slots[&g.name] as usize].clone()
        } else {
            CaptureSlot::Value(guard.clone())
        })
    };
    let args = fc.arg_guards.iter().zip(&resolved.arg_guards);
    Some(DeferredFnGuards {
        arg_sources: args.map(|(g, guard)| source(g, guard)).collect(),
        result_source: result.map(|g| source(g, &resolved.result_guard)),
    })
}

/// Makes the error of a read at `span` of the variable `name`, or an assignment, whose cell is
/// `not_yet` ready for it.
#[cold]
fn not_yet_err(
    not_yet: &NotYet,
    name: &FlanStringAtom,
    is_assignment: bool,
    span: Span,
) -> EvalError {
    let reference = |name| FlanStringAtom::from(flan_parse::variable_text_of(name));
    let err = match *not_yet {
        NotYet::Defined(ref name) => problem_err(Problem::DefinitionNotEvaluated {
            reference: reference(name),
        }),
        NotYet::Assigned {
            is_static,
            is_member_class,
        } => problem_err(Problem::VariableNotAssigned {
            reference: reference(name),
            is_assignment: is_assignment.then_some(true),
            is_member_class: is_member_class.then_some(true),
            is_static: is_static.then_some(true),
        })
        .ending_run(),
    };
    EvalError::Runtime(err.with_span(span))
}

/// Makes the error of a reference at `span` to a variable which there isn't.
fn unbound_variable(name: &FlanStringAtom, span: Span) -> EvalError {
    EvalError::Runtime(
        problem_err(Problem::UnboundVariable {
            reference: FlanStringAtom::from(flan_parse::variable_text_of(name)),
            span: Some(span.clone()),
        })
        .with_span(span),
    )
}

fn is_universal_class_method(name: &FlanStringAtom) -> bool {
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
