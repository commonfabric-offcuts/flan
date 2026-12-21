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
use flan_data_model::{ArrayItem, FabricRecord, Problem, RuntimeError, Value};
use flan_util::{Span, Wtf8Buf, Wtf8String, content_of_wtf8};
use num_bigint::{BigInt, Sign};

use crate::compile::{
    ArrayStepKind, AssignTarget, CaptureSpec, CodeUnit, CompiledArrayItem, CompiledBlockResult,
    CompiledCallArg, CompiledExpr, CompiledGuardRef, CompiledMessageName, CompiledPickleTag,
    CompiledRecordEntry, CompiledRecordKey, CompiledRecordValue, CompiledStmt, ExprId, FuncCodeId,
    RecordStepKind, StmtId, TopLevelEntry, TopLevelSlot, VarLoc,
};
use crate::heap::{
    BreakerId, CaptureSlot, CellId, CheckpointLog, FuncEntry, FuncId, GcMarker, SessionHeap,
};
use crate::methods::{
    OrderedChanges, array_len, array_size, check_no_keywords, check_positional_count, eval_as,
    eval_binary, eval_getter, eval_index, eval_method_call, eval_unary, extract_dense_array_args,
    missing_method_error, record_map, record_overlay, record_with_pairs, record_without_keys,
};
use crate::problem_err;
use crate::runtime_value::{
    BuiltinClass, ClassObject, ErrorObject, ErrorStack, RawStackFrame, RuntimeArrayBuilder,
    RuntimeValue, validate_stack_array,
};
use crate::session::EvalError;
use crate::source::{SourceEntry, stamp_span};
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

/// Active activation frame on the VM call stack.
pub(crate) struct CallFrame {
    pub(crate) code: Rc<CodeUnit>,
    pub(crate) func_id: Option<FuncId>,
    pub(crate) call_site: Option<Span>,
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
    MessageLiteral {
        msg_name: Wtf8String,
    },
    MessageLiteralComputed {
        name_val: RuntimeValue,
    },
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
        kw_span: Span,
    },
    KeywordVal {
        key: PendingRecordKey,
        val_span: Span,
        optional: bool,
        kw_span: Span,
    },
    KeywordSpread {
        expr_span: Span,
    },
}

enum ArrayPendingPart {
    Elem(RuntimeValue),
    Holes(usize),
    Spread(RuntimeValue),
    IndexedPair {
        index: RuntimeValue,
        index_span: Span,
        val: RuntimeValue,
    },
    IndexedHole {
        index: RuntimeValue,
        index_span: Span,
    },
    IndexedOpt {
        index: RuntimeValue,
        index_span: Span,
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
        index_span: Span,
        val_span: Span,
    },
    IndexedOptIdx {
        index_span: Span,
        val_expr: ExprId,
    },
    IndexedOptVal {
        index: RuntimeValue,
        index_span: Span,
    },
    IndexedHoleIdx {
        index_span: Span,
    },
}

enum PendingRecordKey {
    Static(Wtf8String),
    Computed { val: RuntimeValue, key_span: Span },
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
    },
    /// Checking a block's `=>` result expression.
    BlockResult { optional: bool, expr_span: Span },
    /// Finishing `const name [:: G] = expr`.
    Const {
        slot: u32,
        optional: bool,
        guard: Option<(RuntimeValue, Span)>,
        value_span: Span,
    },
    /// Finishing `let name [:: G] = expr`.
    Let {
        slot: u32,
        optional: bool,
        boxed: bool,
        guard: Option<(RuntimeValue, Span)>,
        value_span: Span,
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
    },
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
        pos_args: Vec<RuntimeValue>,
        /// Lazily allocated only when an optional positional arg is omitted or
        /// a spread is encountered, mapping evaluated pos arg index -> call arg
        /// index for error span lookup.
        pos_origins: Option<Vec<u32>>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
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
        step_idx: usize,
        entry_idx: usize,
        state: RecordCurState,
        pending_pairs: Vec<(PendingRecordKey, RuntimeValue)>,
        pending_keys: Vec<PendingRecordKey>,
        pending_overlays: Vec<RuntimeValue>,
        record: RuntimeValue,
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
    Return { optional: bool, expr_span: Span },
    /// Function call return boundary (finishes any return breaker, enforces
    /// result guard / `result_opt`, and pops the active [`CallFrame`]).
    FnReturn {
        func_id: FuncId,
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

enum CollectionIterKind {
    ArrayForEach {
        entries: Vec<(usize, RuntimeValue)>,
        pos: usize,
    },
    ArrayMap {
        source: RuntimeValue,
        len: usize,
        entries: Vec<(usize, RuntimeValue)>,
        pos: usize,
        builder: RuntimeArrayBuilder,
        next_cursor: usize,
        changed: bool,
    },
    ArrayFilter {
        source: RuntimeValue,
        source_dense: bool,
        entries: Vec<(usize, RuntimeValue)>,
        pos: usize,
        kept: RuntimeArrayBuilder,
        dropped_any: bool,
    },
    RecordForEach {
        entries: Vec<(Wtf8String, RuntimeValue)>,
        pos: usize,
    },
    RecordMap {
        source: RuntimeValue,
        entries: Vec<(Wtf8String, RuntimeValue)>,
        pos: usize,
        out: BTreeMap<Wtf8String, RuntimeValue>,
        changed: bool,
    },
    RecordFilter {
        source: RuntimeValue,
        entries: Vec<(Wtf8String, RuntimeValue)>,
        pos: usize,
        out: BTreeMap<Wtf8String, RuntimeValue>,
        dropped_any: bool,
    },
    StringForEach {
        source: Wtf8String,
        byte_pos: usize,
        cp_index: usize,
    },
    StringMap {
        source: Wtf8String,
        byte_pos: usize,
        cp_index: usize,
        cur_cp: u32,
        out: Wtf8Buf,
        out_u16_len: usize,
        changed: bool,
    },
    BlobForEach {
        source: Arc<[u8]>,
        pos: usize,
    },
    BlobMap {
        source: Arc<[u8]>,
        pos: usize,
        out: Vec<u8>,
        changed: bool,
    },
}

struct CollectionIterState {
    callback: RuntimeValue,
    call_span: Span,
    kind: CollectionIterKind,
}

struct EvaluatedTemplateHole {
    value: Option<RuntimeValue>,
    name: Option<Wtf8String>,
    keywords: BTreeMap<Wtf8String, RuntimeValue>,
    span: Span,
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
        kw_span: Span,
    },
    KeywordVal {
        key: PendingRecordKey,
        val_span: Span,
        optional: bool,
        kw_span: Span,
    },
    KeywordSpread {
        expr_span: Span,
    },
}

struct TemplateEvalState {
    expr_id: ExprId,
    hole_idx: usize,
    kw_idx: usize,
    cur_value: Option<RuntimeValue>,
    cur_keywords: BTreeMap<Wtf8String, RuntimeValue>,
    wait: TemplateEvalWait,
    evaluated: Vec<EvaluatedTemplateHole>,
    span: Span,
}

enum InterpolateHoles {
    FromTemplate(Vec<EvaluatedTemplateHole>),
    FromCall(Vec<(RuntimeValue, Span)>),
}

struct ActiveArrayMap {
    parsed: ParsedHole,
    hole_span: Span,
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
            Self::Assign { lhs_val, .. } => marker.mark_opt_value(lhs_val),
            Self::BinaryRight { left_val, .. } => marker.mark_value(left_val),
            Self::CallArgs {
                receiver,
                kind,
                wait,
                pos_args,
                keywords,
                ..
            } => {
                marker.mark_opt_value(receiver);
                if let CallKind::MessageLiteralComputed { name_val } = kind {
                    marker.mark_value(name_val);
                }
                if let CallArgWait::KeywordVal {
                    key: PendingRecordKey::Computed { val, .. },
                    ..
                } = wait
                {
                    marker.mark_value(val);
                }
                for v in pos_args {
                    marker.mark_value(v);
                }
                for v in keywords.values() {
                    marker.mark_value(v);
                }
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
            Self::Record {
                state,
                pending_pairs,
                pending_keys,
                pending_overlays,
                record,
                ..
            } => {
                match state {
                    RecordCurState::PairVal {
                        key: PendingRecordKey::Computed { val, .. },
                        ..
                    }
                    | RecordCurState::OptVal {
                        key: PendingRecordKey::Computed { val, .. },
                    } => marker.mark_value(val),
                    _ => {}
                }
                for (k, v) in pending_pairs {
                    if let PendingRecordKey::Computed { val, .. } = k {
                        marker.mark_value(val);
                    }
                    marker.mark_value(v);
                }
                for k in pending_keys {
                    if let PendingRecordKey::Computed { val, .. } = k {
                        marker.mark_value(val);
                    }
                }
                for ov in pending_overlays {
                    marker.mark_value(ov);
                }
                marker.mark_value(record);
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
                func_id,
                return_breaker,
            } => {
                marker.mark_func(*func_id);
                if let Some(bid) = return_breaker {
                    marker.mark_breaker(*bid);
                }
            }
            Self::CollectionIter(state) => {
                marker.mark_value(&state.callback);
                match &state.kind {
                    CollectionIterKind::ArrayForEach { entries, .. } => {
                        for (_, v) in entries {
                            marker.mark_value(v);
                        }
                    }
                    CollectionIterKind::ArrayMap {
                        source,
                        entries,
                        builder,
                        ..
                    } => {
                        marker.mark_value(source);
                        for (_, v) in entries {
                            marker.mark_value(v);
                        }
                        for v in builder.values_iter() {
                            marker.mark_value(v);
                        }
                    }
                    CollectionIterKind::ArrayFilter {
                        source,
                        entries,
                        kept,
                        ..
                    } => {
                        marker.mark_value(source);
                        for (_, v) in entries {
                            marker.mark_value(v);
                        }
                        for v in kept.values_iter() {
                            marker.mark_value(v);
                        }
                    }
                    CollectionIterKind::RecordForEach { entries, .. } => {
                        for (_, v) in entries {
                            marker.mark_value(v);
                        }
                    }
                    CollectionIterKind::RecordMap {
                        source,
                        entries,
                        out,
                        ..
                    }
                    | CollectionIterKind::RecordFilter {
                        source,
                        entries,
                        out,
                        ..
                    } => {
                        marker.mark_value(source);
                        for (_, v) in entries {
                            marker.mark_value(v);
                        }
                        for v in out.values() {
                            marker.mark_value(v);
                        }
                    }
                    CollectionIterKind::StringForEach { .. }
                    | CollectionIterKind::StringMap { .. }
                    | CollectionIterKind::BlobForEach { .. }
                    | CollectionIterKind::BlobMap { .. } => {}
                }
            }
            Self::TemplateEval(state) => {
                marker.mark_opt_value(&state.cur_value);
                for v in state.cur_keywords.values() {
                    marker.mark_value(v);
                }
                if let TemplateEvalWait::KeywordVal {
                    key: PendingRecordKey::Computed { val, .. },
                    ..
                } = &state.wait
                {
                    marker.mark_value(val);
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
                        for (v, _) in holes {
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
    checkpoint: Option<&'a mut CheckpointLog>,
    call_stack: Vec<CallFrame>,
    cont_stack: Vec<Cont>,
}

impl<'a> Vm<'a> {
    pub(crate) fn run_root(
        code: Rc<CodeUnit>,
        heap: &'a mut SessionHeap,
        next_iota_id: &'a mut i64,
        exit_breaker_id: BreakerId,
        top_level: &'a HashMap<Wtf8String, TopLevelEntry>,
        last_value: &'a Option<RuntimeValue>,
        checkpoint: Option<&'a mut CheckpointLog>,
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
            checkpoint,
            call_stack: vec![CallFrame {
                code,
                func_id: None,
                call_site: None,
                locals: root_locals,
            }],
            cont_stack: Vec::new(),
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

    fn maybe_collect_gc(&mut self, current_val: Option<&RuntimeValue>) {
        if !self.heap.should_gc() {
            return;
        }
        let top_level = self.top_level;
        let last_value = self.last_value;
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
            for frame in call_stack {
                marker.mark_code_unit(&frame.code);
                if let Some(fid) = frame.func_id {
                    marker.mark_func(fid);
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

    fn read_var_loc(
        &self,
        loc: VarLoc,
        name: &Wtf8String,
        span: &Span,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        let frame = self.frame();
        match loc {
            VarLoc::ConstVal(Some(idx)) => Ok(Some(frame.code.const_pool[idx.0 as usize].clone())),
            VarLoc::ConstVal(None) => Ok(None),
            VarLoc::TopLevelCell(cid) => Ok(self.heap.cell(cid).value.clone()),
            VarLoc::LocalVal(slot) => match &frame.locals[slot as usize] {
                LocalSlot::Val(v) => Ok(v.clone()),
                LocalSlot::Cell(cid) => Ok(self.heap.cell(*cid).value.clone()),
            },
            VarLoc::LocalCell(slot) => match &frame.locals[slot as usize] {
                LocalSlot::Cell(cid) => Ok(self.heap.cell(*cid).value.clone()),
                LocalSlot::Val(v) => Ok(v.clone()),
            },
            VarLoc::CaptureVal(idx) => {
                let fid = frame.func_id.expect("CaptureVal inside function frame");
                match &self.heap.func(fid).captures[idx as usize] {
                    CaptureSlot::Value(v) => Ok(v.clone()),
                    CaptureSlot::Cell(cid) => Ok(self.heap.cell(*cid).value.clone()),
                }
            }
            VarLoc::CaptureCell(idx) => {
                let fid = frame.func_id.expect("CaptureCell inside function frame");
                match &self.heap.func(fid).captures[idx as usize] {
                    CaptureSlot::Cell(cid) => Ok(self.heap.cell(*cid).value.clone()),
                    CaptureSlot::Value(v) => Ok(v.clone()),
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

    fn check_guard_sync(
        &mut self,
        guard: &RuntimeValue,
        value: &RuntimeValue,
        check_span: &Span,
    ) -> Result<(), EvalError> {
        // Fast path for built-in Class guards (`Class.assertAccepts` cannot be
        // overridden).
        if let RuntimeValue::Class(cls) = guard {
            if !cls.is_instance(value) {
                return Err(EvalError::Runtime(
                    problem_err(Problem::NotAccepted {
                        guard_name: Some(Wtf8String::from(cls.name().as_ref())),
                        class_name: Wtf8String::from(value.class_name().as_ref()),
                        span: None,
                    })
                    .with_span(check_span.clone()),
                ));
            }
            return Ok(());
        }
        // Any other value: invoke `.assertAccepts(value)`.
        let empty_kw = BTreeMap::new();
        let no_span = |_: usize| None;
        eval_method_call(
            guard,
            &Wtf8String::from("assertAccepts"),
            std::slice::from_ref(value),
            &empty_kw,
            &no_span,
            self.next_iota_id,
        )
        .map_err(|e| attach_span_stamped(e, check_span))?;
        Ok(())
    }

    fn populate_captures(&self, specs: &[CaptureSpec]) -> Vec<CaptureSlot> {
        let frame = self.frame();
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
                CaptureSpec::SelfRef => {
                    caps.push(CaptureSlot::Value(None));
                }
            }
        }
        caps
    }

    fn capture_stack(&self, span: Option<Span>) -> Vec<RawStackFrame> {
        let mut frames = Vec::with_capacity(self.call_stack.len());
        let Some(top_idx) = self.call_stack.len().checked_sub(1) else {
            return vec![RawStackFrame { span, name: None }];
        };
        let top_name = self.call_stack[top_idx]
            .func_id
            .and_then(|fid| self.heap.func(fid).name.clone());
        frames.push(RawStackFrame {
            span,
            name: top_name,
        });
        let mut idx = top_idx;
        while idx > 0 {
            let Some(call_site) = self.call_stack[idx].call_site.clone() else {
                break;
            };
            let caller = &self.call_stack[idx - 1];
            let caller_name = caller
                .func_id
                .and_then(|fid| self.heap.func(fid).name.clone());
            frames.push(RawStackFrame {
                span: Some(call_site),
                name: caller_name,
            });
            idx -= 1;
        }
        frames
    }

    fn make_error_object(
        &mut self,
        problem: RuntimeValue,
        cause: Option<Arc<ErrorObject>>,
        stack: ErrorStack,
    ) -> Arc<ErrorObject> {
        let iota = *self.next_iota_id;
        *self.next_iota_id += 1;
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
                _ => {}
            }
        }
    }

    fn run_loop(&mut self, mut action: VmAction) -> Result<Option<RuntimeValue>, EvalError> {
        loop {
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
                    let stack = ErrorStack::Raw(self.capture_stack(re.span().cloned()));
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
                Err(e) => {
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
            } => {
                self.cont_stack.push(Cont::IfTest {
                    test_span: self.stamp(test_span),
                    then_branch: *then_branch,
                    else_branch: *else_branch,
                });
                Ok(VmAction::Eval(*test))
            }
            CompiledExpr::Block {
                breaker,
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
                    let iota_id = *self.next_iota_id;
                    *self.next_iota_id += 1;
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
                self.advance_record(
                    expr_id,
                    0,
                    0,
                    Vec::new(),
                    Vec::new(),
                    Vec::new(),
                    RuntimeValue::Data(Value::Record(FabricRecord::empty())),
                    stamped,
                )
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
            CompiledExpr::Return {
                expr,
                optional,
                expr_span,
            } => {
                if let Some(eid) = expr {
                    self.cont_stack.push(Cont::Return {
                        optional: *optional,
                        expr_span: self.stamp(expr_span.as_ref().expect("return expr span")),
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
            } => {
                if let Some(eid) = expr {
                    self.cont_stack.push(Cont::LocalBreak {
                        target_block: *target_block,
                        optional: *optional,
                        expr_span: self.stamp(expr_span.as_ref().expect("local break expr span")),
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
        let iota_id = *self.next_iota_id;
        *self.next_iota_id += 1;

        let handle = self.heap.alloc_func(FuncEntry {
            code: Rc::clone(&code),
            func_idx: func_code_id,
            iota_id,
            name: fc.name.clone(),
            captures,
            arg_guards,
            result_guard,
        });
        if let Some(self_slot) = fc.self_capture_slot {
            self.heap.func_mut(handle.id).captures[self_slot as usize] =
                CaptureSlot::Value(Some(RuntimeValue::Function(handle.clone())));
        }
        Ok(VmAction::Value(Some(RuntimeValue::Function(handle))))
    }

    fn eval_funcs_run(&mut self, entries: &[(u32, FuncCodeId)]) -> Result<(), EvalError> {
        let code = Rc::clone(&self.frame().code);

        // Pass 1: allocate every FuncEntry and bind its FuncHandle into its local slot.
        let mut func_ids = Vec::with_capacity(entries.len());
        for &(slot, func_code_id) in entries {
            let fc = &code.funcs[func_code_id.0 as usize];
            let iota_id = *self.next_iota_id;
            *self.next_iota_id += 1;
            let handle = self.heap.alloc_func(FuncEntry {
                code: Rc::clone(&code),
                func_idx: func_code_id,
                iota_id,
                name: fc.name.clone(),
                captures: Vec::new(),
                arg_guards: Vec::new(),
                result_guard: None,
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
                    func_id,
                    return_breaker,
                } => match reason {
                    UnwindReason::Return(val) => {
                        return self.finish_fn_return(func_id, return_breaker, val);
                    }
                    UnwindReason::Breaker { id, val } if return_breaker == Some(id) => {
                        return self.finish_fn_return(func_id, return_breaker, val);
                    }
                    other => {
                        if let Some(bid) = return_breaker {
                            self.heap.finish_breaker(bid);
                        }
                        let _ = self.call_stack.pop().expect("callee call frame present");
                        reason = other;
                    }
                },
                Cont::TryCatch {
                    catch_slot,
                    handler,
                } => match reason {
                    UnwindReason::Error(err_obj) => {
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
        func_id: FuncId,
        return_breaker: Option<BreakerId>,
        val: Option<RuntimeValue>,
    ) -> Result<VmAction, EvalError> {
        if let Some(bid) = return_breaker {
            self.heap.finish_breaker(bid);
        }

        // Check result guard / `result_opt` while the callee frame is still
        // innermost on `call_stack` so any raised error captures this
        // activation in its stack trace (matching JS `FunctionExec`).
        let fc_idx = self.heap.func(func_id).func_idx;
        let result_guard = self.heap.func(func_id).result_guard.clone();
        let (result_opt, body_span) = {
            let f = self.frame();
            (
                f.code.funcs[fc_idx.0 as usize].result_opt,
                stamp_span(&f.code.funcs[fc_idx.0 as usize].body_span, &f.code.source),
            )
        };

        let check_res: Result<Option<RuntimeValue>, EvalError> =
            if let Some((guard_val, guard_span, guard_opt)) = result_guard {
                match val {
                    None => {
                        if guard_opt {
                            Ok(None)
                        } else {
                            Err(EvalError::Runtime(
                                problem_err(Problem::VoidResult {}).with_span(guard_span),
                            ))
                        }
                    }
                    Some(v) => self
                        .check_guard_sync(&guard_val, &v, &guard_span)
                        .map(|()| Some(v)),
                }
            } else if val.is_none() && !result_opt {
                Err(EvalError::Runtime(
                    problem_err(Problem::VoidUsed {
                        use_desc: Wtf8String::from("the result of this function"),
                    })
                    .with_span(body_span),
                ))
            } else {
                Ok(val)
            };

        match check_res {
            Ok(checked) => {
                let _ = self.call_stack.pop().expect("callee call frame present");
                self.maybe_collect_gc(checked.as_ref());
                Ok(VmAction::Value(checked))
            }
            Err(EvalError::Runtime(re)) if !re.ends_run() && self.has_try_handler() => {
                let stack = ErrorStack::Raw(self.capture_stack(re.span().cloned()));
                let problem = RuntimeValue::Data(Value::Pickle(re.problem().clone()));
                let err_obj = self.make_error_object(problem, None, stack);
                let _ = self.call_stack.pop().expect("callee call frame present");
                self.unwind(UnwindReason::Error(err_obj))
            }
            Err(e) => {
                let _ = self.call_stack.pop().expect("callee call frame present");
                Err(e)
            }
        }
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
                        CompiledStmt::Const {
                            slot,
                            optional,
                            guard,
                            value,
                            value_span,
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
                        } => {
                            let lhs_val = if op.is_some() {
                                let loc = match *target {
                                    AssignTarget::TopLevelCell(cid) => VarLoc::TopLevelCell(cid),
                                    AssignTarget::LocalVal(s) => VarLoc::LocalVal(s),
                                    AssignTarget::LocalCell(s) => VarLoc::LocalCell(s),
                                    AssignTarget::CaptureCell(i) => VarLoc::CaptureCell(i),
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
                let stack = ErrorStack::Raw(self.capture_stack(Some(span)));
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
                let mut cause: Option<Arc<ErrorObject>> = None;
                let mut stack: Option<ErrorStack> = None;
                for (key, kw_val) in collected {
                    match key.as_str() {
                        Some("cause") => {
                            let RuntimeValue::Error(ref e) = kw_val else {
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
                            match validate_stack_array(&kw_val) {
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
                        _ => {
                            return Err(EvalError::Runtime(
                                problem_err(Problem::ThrowKeywordUnknown { key }).with_span(span),
                            ));
                        }
                    }
                }
                let final_stack =
                    stack.unwrap_or_else(|| ErrorStack::Raw(self.capture_stack(Some(span))));
                let err_obj = self.make_error_object(problem, cause, final_stack);
                self.unwind(UnwindReason::Error(err_obj))
            }
            Cont::LocalBreak {
                target_block,
                optional,
                expr_span,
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
            } => {
                if val.is_none() && !optional {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the value of a `const`"),
                        })
                        .with_span(value_span),
                    ));
                }
                if let (Some((gv, gspan)), Some(v)) = (&guard, &val) {
                    self.check_guard_sync(gv, v, gspan)?;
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
            } => {
                if val.is_none() && !optional {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the value of a `let`"),
                        })
                        .with_span(value_span),
                    ));
                }
                if let (Some((gv, gspan)), Some(v)) = (&guard, &val) {
                    self.check_guard_sync(gv, v, gspan)?;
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
            } => {
                let new_val = if let Some(compound) = op {
                    let rhs = require_val(val, "a method argument", &value_span)?;
                    let cur = lhs_val.expect("compound lhs saved");
                    let res = eval_binary(compound.to_binary_op(), &cur, &rhs)
                        .map_err(|e| EvalError::Runtime(e.with_span(stmt_span.clone())))?;
                    let v = res.ok_or_else(|| {
                        EvalError::Runtime(
                            problem_err(Problem::VoidUsed {
                                use_desc: Wtf8String::from("the value of an assignment"),
                            })
                            .with_span(stmt_span.clone()),
                        )
                    })?;
                    Some(v)
                } else {
                    if val.is_none() && !optional {
                        return Err(EvalError::Runtime(
                            problem_err(Problem::VoidUsed {
                                use_desc: Wtf8String::from("the value of an assignment"),
                            })
                            .with_span(value_span),
                        ));
                    }
                    val
                };

                match target {
                    AssignTarget::LocalVal(slot) => {
                        self.frame_mut().locals[slot as usize] = LocalSlot::Val(new_val);
                    }
                    AssignTarget::LocalCell(slot) => {
                        let LocalSlot::Cell(cid) = self.frame().locals[slot as usize] else {
                            unreachable!("LocalCell slot holds CellId");
                        };
                        self.write_checked_cell(cid, new_val, &stmt_span)?;
                    }
                    AssignTarget::CaptureCell(cap_idx) => {
                        let fid = self
                            .frame()
                            .func_id
                            .expect("CaptureCell inside function frame");
                        let CaptureSlot::Cell(cid) = self.heap.func(fid).captures[cap_idx as usize]
                        else {
                            unreachable!("CaptureCell holds CellId");
                        };
                        self.write_checked_cell(cid, new_val, &stmt_span)?;
                    }
                    AssignTarget::TopLevelCell(cid) => {
                        self.write_checked_cell(cid, new_val, &stmt_span)?;
                    }
                    AssignTarget::Unbound => {
                        return Err(EvalError::Runtime(
                            problem_err(Problem::UnboundVariable {
                                reference: Wtf8String::from(flan_parse::reference_text_of(&name)),
                                span: Some(name_span.clone()),
                            })
                            .with_span(name_span),
                        ));
                    }
                }
                Ok(VmAction::Value(None))
            }
            Cont::Unary { op, span } => {
                let v = require_val(val, "the receiver of a method call", &span)?;
                let out = eval_unary(op, &v).map_err(|e| EvalError::Runtime(e.with_span(span)))?;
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
                let err_span = if op == BinaryOp::InstanceOf
                    || (op == BinaryOp::As && !matches!(rv, RuntimeValue::Class(_)))
                {
                    right_span
                } else {
                    span
                };
                let out = eval_binary(op, &left_val, &rv)
                    .map_err(|e| EvalError::Runtime(e.with_span(err_span)))?;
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
                mut pos_args,
                mut pos_origins,
                mut keywords,
                span,
            } => {
                let is_dynamic = matches!(kind, CallKind::MessageLiteralComputed { .. })
                    || call_args_are_dynamic(&self.frame().code, expr_id);
                let arg_use = if is_dynamic {
                    "a method argument"
                } else {
                    match &kind {
                        CallKind::Direct => "a call argument",
                        CallKind::Method {
                            is_escape_call: true,
                            ..
                        } => "the value of a `break` or `return`",
                        CallKind::Method {
                            name: m,
                            is_escape_call: false,
                        } => arg_use_desc(Some(m)),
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
                        if let Some(ref mut origins) = pos_origins {
                            origins.push((next_arg - 1) as u32);
                        }
                        pos_args.push(v);
                    }
                    CallArgWait::OptionalPositional => {
                        if let Some(v) = val {
                            if let Some(ref mut origins) = pos_origins {
                                origins.push((next_arg - 1) as u32);
                            }
                            pos_args.push(v);
                        } else if pos_origins.is_none() {
                            pos_origins = Some((0..pos_args.len() as u32).collect());
                        }
                    }
                    CallArgWait::Spread { expr_span } => {
                        let v = require_val(val, arg_use, &expr_span)?;
                        let arr_cls = RuntimeValue::Class(ClassObject::Class(BuiltinClass::Array));
                        let arr = eval_as(&v, &arr_cls)
                            .map_err(|e| EvalError::Runtime(e.with_span(expr_span.clone())))?;
                        let elems = extract_dense_array_args(&arr)
                            .map_err(|e| EvalError::Runtime(e.with_span(expr_span)))?;
                        let origins =
                            pos_origins.get_or_insert_with(|| (0..pos_args.len() as u32).collect());
                        for _ in 0..elems.len() {
                            origins.push((next_arg - 1) as u32);
                        }
                        pos_args.extend(elems);
                    }
                    CallArgWait::KeywordComputedKey {
                        key_span,
                        val_expr,
                        val_span,
                        optional,
                        kw_span,
                    } => {
                        let kv = require_val(val, arg_use, &key_span)?;
                        self.cont_stack.push(Cont::CallArgs {
                            expr_id,
                            receiver,
                            kind,
                            next_arg,
                            wait: CallArgWait::KeywordVal {
                                key: PendingRecordKey::Computed { val: kv, key_span },
                                val_span,
                                optional,
                                kw_span,
                            },
                            pos_args,
                            pos_origins,
                            keywords,
                            span,
                        });
                        return Ok(VmAction::Eval(val_expr));
                    }
                    CallArgWait::KeywordVal {
                        key,
                        val_span,
                        optional,
                        kw_span,
                    } => {
                        let k = match key {
                            PendingRecordKey::Static(s) => s,
                            PendingRecordKey::Computed { val: kv, key_span } => {
                                let k = expect_record_key_val(&kv, "record", 1, &key_span)?;
                                if k.code_point_len() > flan_data_model::MAX_SYMBOL_LENGTH {
                                    return Err(EvalError::Runtime(
                                        RuntimeError::symbol_too_long().with_span(kw_span),
                                    ));
                                }
                                k
                            }
                        };
                        if optional {
                            if let Some(v) = val {
                                keywords.insert(k, v);
                            }
                        } else {
                            let v = require_val(val, kw_use, &val_span)?;
                            keywords.insert(k, v);
                        }
                    }
                    CallArgWait::KeywordSpread { expr_span } => {
                        let v = require_val(val, arg_use, &expr_span)?;
                        let rec_cls = RuntimeValue::Class(ClassObject::Class(BuiltinClass::Record));
                        let rec = eval_as(&v, &rec_cls)
                            .map_err(|e| EvalError::Runtime(e.with_span(expr_span)))?;
                        keywords.extend(record_map(&rec));
                    }
                }
                self.advance_call_args(
                    expr_id,
                    receiver,
                    kind,
                    next_arg,
                    pos_args,
                    pos_origins,
                    keywords,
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
                self.dispatch_call(
                    receiver,
                    Some(msg_name),
                    pos_args,
                    keywords,
                    None,
                    None,
                    span,
                )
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
                let out = eval_index(&receiver, &kv)
                    .map_err(|e| EvalError::Runtime(e.with_span(span)))?;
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
                                    return Err(EvalError::Runtime(
                                        problem_err(Problem::ArgNegative {
                                            callee: Wtf8String::from("method"),
                                            name: Wtf8String::from("emptyArray"),
                                            index: BigInt::from(1),
                                            value: k.as_bigint().clone(),
                                        })
                                        .with_span(count_span),
                                    ));
                                }
                                let max_len = BigInt::from(flan_data_model::MAX_ARRAY_LENGTH);
                                if k.as_bigint() > &max_len {
                                    return Err(EvalError::Runtime(
                                        RuntimeError::array_too_long().with_span(hole_span),
                                    ));
                                }
                                usize::try_from(k.as_bigint()).expect("fits in MAX_ARRAY_LENGTH")
                            }
                            other => {
                                return Err(EvalError::Runtime(
                                    problem_err(Problem::ArgWrongClass {
                                        callee: Wtf8String::from("method"),
                                        name: Wtf8String::from("emptyArray"),
                                        index: BigInt::from(1),
                                        expected: vec![Wtf8String::from("Int")],
                                        class_name: Wtf8String::from(other.class_name().as_ref()),
                                    })
                                    .with_span(count_span),
                                ));
                            }
                        };
                        pending.push(ArrayPendingPart::Holes(n));
                    }
                    ArrayCurKind::Spread { expr_span } => {
                        let v = require_val(val, "a method argument", &expr_span)?;
                        let arr_cls = RuntimeValue::Class(ClassObject::Class(BuiltinClass::Array));
                        let arr = eval_as(&v, &arr_cls)
                            .map_err(|e| EvalError::Runtime(e.with_span(expr_span)))?;
                        pending.push(ArrayPendingPart::Spread(arr));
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
                                index_span,
                                val_span,
                            },
                            pending,
                            builder,
                            span,
                        });
                        return Ok(VmAction::Eval(val_expr));
                    }
                    ArrayCurKind::IndexedPairVal {
                        index,
                        index_span,
                        val_span,
                    } => {
                        let v = require_val(val, "a method argument", &val_span)?;
                        pending.push(ArrayPendingPart::IndexedPair {
                            index,
                            index_span,
                            val: v,
                        });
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
                            cur_kind: ArrayCurKind::IndexedOptVal {
                                index: iv,
                                index_span,
                            },
                            pending,
                            builder,
                            span,
                        });
                        return Ok(VmAction::Eval(val_expr));
                    }
                    ArrayCurKind::IndexedOptVal { index, index_span } => {
                        pending.push(ArrayPendingPart::IndexedOpt {
                            index,
                            index_span,
                            val,
                        });
                    }
                    ArrayCurKind::IndexedHoleIdx { index_span } => {
                        let iv = require_val(val, "a method argument", &index_span)?;
                        pending.push(ArrayPendingPart::IndexedHole {
                            index: iv,
                            index_span,
                        });
                    }
                }
                self.advance_array(expr_id, step_idx, item_idx, pending, builder, span)
            }
            Cont::Record {
                expr_id,
                step_idx,
                entry_idx,
                state,
                mut pending_pairs,
                mut pending_keys,
                mut pending_overlays,
                mut record,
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
                        step_idx,
                        entry_idx,
                        state: RecordCurState::PairVal {
                            key: PendingRecordKey::Computed { val: kv, key_span },
                            val_span,
                        },
                        pending_pairs,
                        pending_keys,
                        pending_overlays,
                        record,
                        span,
                    });
                    Ok(VmAction::Eval(val_expr))
                }
                RecordCurState::PairVal { key, val_span } => {
                    let v = require_val(val, "a method argument", &val_span)?;
                    pending_pairs.push((key, v));
                    self.advance_record(
                        expr_id,
                        step_idx,
                        entry_idx,
                        pending_pairs,
                        pending_keys,
                        pending_overlays,
                        record,
                        span,
                    )
                }
                RecordCurState::RemovalKey { key_span } => {
                    let kv = require_val(val, "a method argument", &key_span)?;
                    pending_keys.push(PendingRecordKey::Computed { val: kv, key_span });
                    self.advance_record(
                        expr_id,
                        step_idx,
                        entry_idx,
                        pending_pairs,
                        pending_keys,
                        pending_overlays,
                        record,
                        span,
                    )
                }
                RecordCurState::OptKey { key_span, val_expr } => {
                    let kv = require_val(val, "a method argument", &key_span)?;
                    self.cont_stack.push(Cont::Record {
                        expr_id,
                        step_idx,
                        entry_idx,
                        state: RecordCurState::OptVal {
                            key: PendingRecordKey::Computed { val: kv, key_span },
                        },
                        pending_pairs,
                        pending_keys,
                        pending_overlays,
                        record,
                        span,
                    });
                    Ok(VmAction::Eval(val_expr))
                }
                RecordCurState::OptVal { key } => {
                    let code = Rc::clone(&self.frame().code);
                    let CompiledExpr::Record { entries, steps, .. } =
                        &code.exprs[expr_id.0 as usize]
                    else {
                        unreachable!();
                    };
                    let step = &steps[step_idx];
                    let CompiledRecordEntry::Pair {
                        span: entry_raw_span,
                        ..
                    } = &entries[step.start]
                    else {
                        unreachable!("opt piece has Pair entry");
                    };
                    let entry_span = self.stamp(entry_raw_span);
                    let call_span = self.stamp(&step.call_span);
                    let k = match key {
                        PendingRecordKey::Static(s) => s,
                        PendingRecordKey::Computed { val: kv, .. } => {
                            expect_record_key_val(&kv, "with", 1, &entry_span)?
                        }
                    };
                    if let Some(v) = val {
                        let mut changes = OrderedChanges::new();
                        changes.set(k, v);
                        record = record_with_pairs(&record, changes)
                            .map_err(|e| attach_span_stamped(e, &call_span))?;
                    }
                    let next_step = step_idx + 1;
                    let next_entry = steps.get(next_step).map_or(entries.len(), |s| s.start);
                    self.advance_record(
                        expr_id,
                        next_step,
                        next_entry,
                        pending_pairs,
                        pending_keys,
                        pending_overlays,
                        record,
                        span,
                    )
                }
                RecordCurState::Spread { expr_span } => {
                    let v = require_val(val, "a method argument", &expr_span)?;
                    let rec_cls = RuntimeValue::Class(ClassObject::Class(BuiltinClass::Record));
                    let rec = eval_as(&v, &rec_cls)
                        .map_err(|e| EvalError::Runtime(e.with_span(expr_span)))?;
                    pending_overlays.push(rec);
                    self.advance_record(
                        expr_id,
                        step_idx,
                        entry_idx,
                        pending_pairs,
                        pending_keys,
                        pending_overlays,
                        record,
                        span,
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
                            return Err(EvalError::Runtime(
                                problem_err(Problem::PartWrongClass {
                                    part: Wtf8String::from("pickle tag"),
                                    expected: vec![Wtf8String::from("Symbol")],
                                    class_name: Wtf8String::from(other.class_name().as_ref()),
                                })
                                .with_span(span),
                            ));
                        }
                    },
                };
                let p = RuntimeValue::from_pickle(tag_str, pv)
                    .map_err(|e| EvalError::Runtime(e.with_span(span)))?;
                Ok(VmAction::Value(Some(p)))
            }
            Cont::Return {
                optional,
                expr_span,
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
            Cont::CollectionIter(state) => self.resume_collection_iter(state, val),
            Cont::TemplateEval(state) => self.resume_template_eval(state, val),
            Cont::Interpolate(state) => self.resume_interpolate(state, val),
            Cont::FnReturn {
                func_id,
                return_breaker,
            } => self.finish_fn_return(func_id, return_breaker, val),
        }
    }

    fn write_checked_cell(
        &mut self,
        cid: CellId,
        new_val: Option<RuntimeValue>,
        stmt_span: &Span,
    ) -> Result<(), EvalError> {
        if let (Some((gv, _)), Some(v)) = (self.heap.cell(cid).guard.clone(), &new_val) {
            self.check_guard_sync(&gv, v, stmt_span)?;
        }
        self.heap
            .write_cell(cid, new_val, self.checkpoint.as_deref_mut());
        Ok(())
    }

    fn start_call_args(
        &mut self,
        expr_id: ExprId,
        receiver: Option<RuntimeValue>,
        kind: CallKind,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        self.advance_call_args(
            expr_id,
            receiver,
            kind,
            0,
            Vec::new(),
            None,
            BTreeMap::new(),
            span,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn advance_call_args(
        &mut self,
        expr_id: ExprId,
        receiver: Option<RuntimeValue>,
        kind: CallKind,
        next_arg: usize,
        pos_args: Vec<RuntimeValue>,
        pos_origins: Option<Vec<u32>>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let args = call_args_of(&code, expr_id);
        if next_arg < args.len() {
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
                        pos_args,
                        pos_origins,
                        keywords,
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
                        pos_args,
                        pos_origins,
                        keywords,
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
                        pos_args,
                        pos_origins,
                        keywords,
                        span,
                    });
                    return Ok(VmAction::Eval(*expr));
                }
                CompiledCallArg::Keyword {
                    key,
                    value_expr,
                    value_span,
                    optional,
                    span: kw_span,
                } => {
                    let vsp = self.stamp(value_span);
                    let kwsp = self.stamp(kw_span);
                    match key {
                        CompiledRecordKey::Static(k) => {
                            self.cont_stack.push(Cont::CallArgs {
                                expr_id,
                                receiver,
                                kind,
                                next_arg: next_idx,
                                wait: CallArgWait::KeywordVal {
                                    key: PendingRecordKey::Static(k.clone()),
                                    val_span: vsp,
                                    optional: *optional,
                                    kw_span: kwsp,
                                },
                                pos_args,
                                pos_origins,
                                keywords,
                                span,
                            });
                            return Ok(VmAction::Eval(*value_expr));
                        }
                        CompiledRecordKey::Computed {
                            expr: ke,
                            span: ksp,
                        } => {
                            let ksp_stamped = self.stamp(ksp);
                            self.cont_stack.push(Cont::CallArgs {
                                expr_id,
                                receiver,
                                kind,
                                next_arg: next_idx,
                                wait: CallArgWait::KeywordComputedKey {
                                    key_span: ksp_stamped,
                                    val_expr: *value_expr,
                                    val_span: vsp,
                                    optional: *optional,
                                    kw_span: kwsp,
                                },
                                pos_args,
                                pos_origins,
                                keywords,
                                span,
                            });
                            return Ok(VmAction::Eval(*ke));
                        }
                    }
                }
                CompiledCallArg::KeywordSpread {
                    expr, expr_span, ..
                } => {
                    let esp = self.stamp(expr_span);
                    self.cont_stack.push(Cont::CallArgs {
                        expr_id,
                        receiver,
                        kind,
                        next_arg: next_idx,
                        wait: CallArgWait::KeywordSpread { expr_span: esp },
                        pos_args,
                        pos_origins,
                        keywords,
                        span,
                    });
                    return Ok(VmAction::Eval(*expr));
                }
            }
        }

        match kind {
            CallKind::Direct => self.dispatch_call(
                receiver.expect("direct call receiver"),
                None,
                pos_args,
                keywords,
                Some(expr_id),
                pos_origins.as_deref(),
                span,
            ),
            CallKind::Method {
                name: method_name, ..
            } => self.dispatch_call(
                receiver.expect("method call receiver"),
                Some(method_name),
                pos_args,
                keywords,
                Some(expr_id),
                pos_origins.as_deref(),
                span,
            ),
            CallKind::MessageLiteral { msg_name } => {
                let msg = RuntimeValue::from_message(msg_name, pos_args, keywords)
                    .map_err(|e| EvalError::Runtime(e.with_span(span)))?;
                Ok(VmAction::Value(Some(msg)))
            }
            CallKind::MessageLiteralComputed { name_val } => {
                let RuntimeValue::Data(Value::Symbol(ref sym)) = name_val else {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::PartWrongClass {
                            part: Wtf8String::from("message name"),
                            expected: vec![Wtf8String::from("Symbol")],
                            class_name: Wtf8String::from(name_val.class_name().as_ref()),
                        })
                        .with_span(span),
                    ));
                };
                let msg = RuntimeValue::from_message(sym.as_wtf8().clone(), pos_args, keywords)
                    .map_err(|e| EvalError::Runtime(e.with_span(span)))?;
                Ok(VmAction::Value(Some(msg)))
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn dispatch_call(
        &mut self,
        recv: RuntimeValue,
        method_name: Option<Wtf8String>,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        span_expr_id: Option<ExprId>,
        pos_origins: Option<&[u32]>,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        let is_function_call = match &method_name {
            None => true,
            Some(m) => m.as_str() == Some("op ()"),
        };
        if is_function_call && let RuntimeValue::Function(ref fh) = recv {
            return self.invoke_user_function(fh.id, pos_args, keywords, span);
        }
        if is_function_call && let RuntimeValue::BuiltinFn(bf) = recv {
            return match crate::builtins::call_builtin_fn(bf, &pos_args, &keywords) {
                Ok(val) => Ok(VmAction::Value(val)),
                Err(EvalError::Runtime(re)) => {
                    let err_with_span = if re.is_self_located() {
                        re
                    } else {
                        re.with_span(span)
                    };
                    Err(EvalError::Runtime(err_with_span))
                }
                Err(other) => Err(other),
            };
        }

        if let RuntimeValue::Breaker(ref bh) = recv
            && method_name.as_ref().and_then(|n| n.as_str()) == Some("break")
        {
            let break_name = Wtf8String::from("break");
            check_no_keywords(&break_name, &keywords)
                .map_err(|e| EvalError::Runtime(e.with_span(span.clone())))?;
            check_positional_count(&break_name, 0, Some(1), pos_args.len())
                .map_err(|e| EvalError::Runtime(e.with_span(span.clone())))?;
            let entry = self.heap.breaker(bh.id);
            if !entry.active {
                return Err(EvalError::Runtime(
                    problem_err(Problem::BreakerFinished {
                        breaker_name: entry.binding_name.clone(),
                    })
                    .with_span(span),
                ));
            }
            if entry.is_exit {
                let code: u8 = if let Some(arg) = pos_args.first() {
                    let caller_code = Rc::clone(&self.frame().code);
                    let arg_span =
                        resolve_call_arg_span(&caller_code, span_expr_id, pos_origins, 1)
                            .unwrap_or_else(|| span.clone());
                    match arg {
                        RuntimeValue::Data(Value::Int(n)) => {
                            let v = n.as_bigint();
                            if v.sign() == Sign::Minus || v > &BigInt::from(255u8) {
                                return Err(EvalError::Runtime(
                                    problem_err(Problem::ArgOutOfRange {
                                        callee: Wtf8String::from("method"),
                                        name: break_name,
                                        index: BigInt::from(1),
                                        min: BigInt::from(0),
                                        max: BigInt::from(255),
                                        value: v.clone(),
                                    })
                                    .with_span(arg_span),
                                ));
                            }
                            u8::try_from(v).expect("exit status 0..=255 fits in u8")
                        }
                        other => {
                            return Err(EvalError::Runtime(
                                problem_err(Problem::ArgWrongClass {
                                    callee: Wtf8String::from("method"),
                                    name: break_name,
                                    index: BigInt::from(1),
                                    expected: vec![Wtf8String::from("Int")],
                                    class_name: Wtf8String::from(other.class_name().as_ref()),
                                })
                                .with_span(arg_span),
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
            let caller_code = Rc::clone(&self.frame().code);
            let resolve_arg_span = |idx_1based: usize| -> Option<Span> {
                resolve_call_arg_span(&caller_code, span_expr_id, pos_origins, idx_1based)
            };

            // Iterative higher-order collection methods on the VM stack.
            if let Some(action) = self.try_start_collection_iter(
                &recv,
                &name,
                &pos_args,
                &keywords,
                &resolve_arg_span,
                &span,
            )? {
                return Ok(action);
            }

            // Built-in `intrinsics.interpolate(pieces, ...holes)` (iterative
            // for `array: { map: fn }` callbacks).
            if matches!(recv, RuntimeValue::Intrinsics { .. })
                && name.as_str() == Some("interpolate")
            {
                return self.start_interpolate_call(
                    &name,
                    pos_args,
                    &keywords,
                    &resolve_arg_span,
                    span,
                );
            }

            let out = eval_method_call(
                &recv,
                &name,
                &pos_args,
                &keywords,
                &resolve_arg_span,
                self.next_iota_id,
            )
            .map_err(|e| attach_span_stamped(e, &span))?;
            Ok(VmAction::Value(out))
        } else {
            Err(EvalError::Runtime(
                missing_method_error(&recv, &Wtf8String::from("op ()")).with_span(span),
            ))
        }
    }

    // -----------------------------------------------------------------------
    // Iterative higher-order collection methods (`forEach`, `map`, `filter`)
    // -----------------------------------------------------------------------

    fn try_start_collection_iter(
        &mut self,
        recv: &RuntimeValue,
        name: &Wtf8String,
        pos_args: &[RuntimeValue],
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        resolve_arg_span: &dyn Fn(usize) -> Option<Span>,
        call_span: &Span,
    ) -> Result<Option<VmAction>, EvalError> {
        let m = name.as_str();
        let is_hof = matches!(
            (recv, m),
            (
                RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
                Some("forEach" | "map" | "filter"),
            ) | (
                RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
                Some("forEach" | "map" | "filter"),
            ) | (
                RuntimeValue::Data(Value::String(_)),
                Some("forEach" | "map")
            ) | (RuntimeValue::Data(Value::Blob(_)), Some("forEach" | "map"))
        );
        if !is_hof {
            return Ok(None);
        }

        check_positional_count(name, 1, Some(1), pos_args.len())
            .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
        check_no_keywords(name, keywords)
            .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;

        let callback = pos_args[0].clone();
        if !matches!(
            callback,
            RuntimeValue::Function(_) | RuntimeValue::BuiltinFn(_)
        ) {
            let arg_span = resolve_arg_span(1).unwrap_or_else(|| call_span.clone());
            return Err(EvalError::Runtime(
                missing_method_error(&callback, &Wtf8String::from("op ()")).with_span(arg_span),
            ));
        }

        let kind = match (recv, m) {
            (
                RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
                Some("forEach"),
            ) => CollectionIterKind::ArrayForEach {
                entries: collect_array_entries(recv),
                pos: 0,
            },
            (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_), Some("map")) => {
                let len = array_len(recv);
                CollectionIterKind::ArrayMap {
                    source: recv.clone(),
                    len,
                    entries: collect_array_entries(recv),
                    pos: 0,
                    builder: RuntimeArrayBuilder::new(),
                    next_cursor: 0,
                    changed: false,
                }
            }
            (
                RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
                Some("filter"),
            ) => {
                let source_dense = array_len(recv) == array_size(recv);
                CollectionIterKind::ArrayFilter {
                    source: recv.clone(),
                    source_dense,
                    entries: collect_array_entries(recv),
                    pos: 0,
                    kept: RuntimeArrayBuilder::new(),
                    dropped_any: false,
                }
            }
            (
                RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
                Some("forEach"),
            ) => CollectionIterKind::RecordForEach {
                entries: record_map(recv).into_iter().collect(),
                pos: 0,
            },
            (
                RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
                Some("map"),
            ) => CollectionIterKind::RecordMap {
                source: recv.clone(),
                entries: record_map(recv).into_iter().collect(),
                pos: 0,
                out: BTreeMap::new(),
                changed: false,
            },
            (
                RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
                Some("filter"),
            ) => CollectionIterKind::RecordFilter {
                source: recv.clone(),
                entries: record_map(recv).into_iter().collect(),
                pos: 0,
                out: BTreeMap::new(),
                dropped_any: false,
            },
            (RuntimeValue::Data(Value::String(s)), Some("forEach")) => {
                CollectionIterKind::StringForEach {
                    source: s.clone(),
                    byte_pos: 0,
                    cp_index: 0,
                }
            }
            (RuntimeValue::Data(Value::String(s)), Some("map")) => CollectionIterKind::StringMap {
                source: s.clone(),
                byte_pos: 0,
                cp_index: 0,
                cur_cp: 0,
                out: Wtf8Buf::with_capacity(s.as_bytes().len()),
                out_u16_len: 0,
                changed: false,
            },
            (RuntimeValue::Data(Value::Blob(b)), Some("forEach")) => {
                CollectionIterKind::BlobForEach {
                    source: Arc::clone(b),
                    pos: 0,
                }
            }
            (RuntimeValue::Data(Value::Blob(b)), Some("map")) => CollectionIterKind::BlobMap {
                source: Arc::clone(b),
                pos: 0,
                out: Vec::with_capacity(b.len()),
                changed: false,
            },
            _ => unreachable!(),
        };

        let state = Box::new(CollectionIterState {
            callback,
            call_span: call_span.clone(),
            kind,
        });
        self.advance_collection_iter(state).map(Some)
    }

    fn advance_collection_iter(
        &mut self,
        mut state: Box<CollectionIterState>,
    ) -> Result<VmAction, EvalError> {
        let next_args: Option<Vec<RuntimeValue>> = match &mut state.kind {
            CollectionIterKind::ArrayForEach { entries, pos } => {
                if *pos < entries.len() {
                    let (idx, elem) = &entries[*pos];
                    Some(vec![RuntimeValue::Data(Value::int(*idx)), elem.clone()])
                } else {
                    return Ok(VmAction::Value(None));
                }
            }
            CollectionIterKind::ArrayMap {
                source,
                len,
                entries,
                pos,
                builder,
                next_cursor,
                changed,
            } => {
                if *pos < entries.len() {
                    let (idx, elem) = &entries[*pos];
                    Some(vec![RuntimeValue::Data(Value::int(*idx)), elem.clone()])
                } else {
                    if *len > *next_cursor {
                        builder.push_holes(*len - *next_cursor).map_err(|e| {
                            EvalError::Runtime(e.with_span(state.call_span.clone()))
                        })?;
                    }
                    let res = if *changed {
                        let b = std::mem::replace(builder, RuntimeArrayBuilder::new());
                        b.finish()
                            .map_err(|e| EvalError::Runtime(e.with_span(state.call_span.clone())))?
                    } else {
                        source.clone()
                    };
                    return Ok(VmAction::Value(Some(res)));
                }
            }
            CollectionIterKind::ArrayFilter {
                source,
                source_dense,
                entries,
                pos,
                kept,
                dropped_any,
            } => {
                if *pos < entries.len() {
                    let (idx, elem) = &entries[*pos];
                    Some(vec![RuntimeValue::Data(Value::int(*idx)), elem.clone()])
                } else {
                    let res = if !*dropped_any && *source_dense {
                        source.clone()
                    } else {
                        let b = std::mem::replace(kept, RuntimeArrayBuilder::new());
                        b.finish()
                            .map_err(|e| EvalError::Runtime(e.with_span(state.call_span.clone())))?
                    };
                    return Ok(VmAction::Value(Some(res)));
                }
            }
            CollectionIterKind::RecordForEach { entries, pos } => {
                if *pos < entries.len() {
                    let (k, v) = &entries[*pos];
                    let sym = Value::symbol(k.clone())
                        .map_err(|e| EvalError::Runtime(e.with_span(state.call_span.clone())))?;
                    Some(vec![RuntimeValue::Data(sym), v.clone()])
                } else {
                    return Ok(VmAction::Value(None));
                }
            }
            CollectionIterKind::RecordMap {
                source,
                entries,
                pos,
                out,
                changed,
            } => {
                if *pos < entries.len() {
                    let (k, v) = &entries[*pos];
                    let sym = Value::symbol(k.clone())
                        .map_err(|e| EvalError::Runtime(e.with_span(state.call_span.clone())))?;
                    Some(vec![RuntimeValue::Data(sym), v.clone()])
                } else {
                    let res = if *changed {
                        let map = std::mem::take(out);
                        RuntimeValue::from_record_map(map)
                            .map_err(|e| EvalError::Runtime(e.with_span(state.call_span.clone())))?
                    } else {
                        source.clone()
                    };
                    return Ok(VmAction::Value(Some(res)));
                }
            }
            CollectionIterKind::RecordFilter {
                source,
                entries,
                pos,
                out,
                dropped_any,
            } => {
                if *pos < entries.len() {
                    let (k, v) = &entries[*pos];
                    let sym = Value::symbol(k.clone())
                        .map_err(|e| EvalError::Runtime(e.with_span(state.call_span.clone())))?;
                    Some(vec![RuntimeValue::Data(sym), v.clone()])
                } else {
                    let res = if *dropped_any {
                        let map = std::mem::take(out);
                        RuntimeValue::from_record_map(map)
                            .map_err(|e| EvalError::Runtime(e.with_span(state.call_span.clone())))?
                    } else {
                        source.clone()
                    };
                    return Ok(VmAction::Value(Some(res)));
                }
            }
            CollectionIterKind::StringForEach {
                source,
                byte_pos,
                cp_index,
            } => {
                let bytes = source.as_bytes();
                if *byte_pos < bytes.len() {
                    let (cp, len) = decode_wtf8_cp(bytes, *byte_pos);
                    *byte_pos += len;
                    let idx = *cp_index;
                    *cp_index += 1;
                    let mut buf = Wtf8Buf::new();
                    buf.push_code_point(cp).expect("valid wtf8 cp");
                    Some(vec![
                        RuntimeValue::Data(Value::int(idx)),
                        RuntimeValue::Data(Value::String(buf.into_string())),
                    ])
                } else {
                    return Ok(VmAction::Value(None));
                }
            }
            CollectionIterKind::StringMap {
                source,
                byte_pos,
                cp_index,
                cur_cp,
                out,
                changed,
                ..
            } => {
                let bytes = source.as_bytes();
                if *byte_pos < bytes.len() {
                    let (cp, len) = decode_wtf8_cp(bytes, *byte_pos);
                    *byte_pos += len;
                    let idx = *cp_index;
                    *cp_index += 1;
                    *cur_cp = cp;
                    let mut buf = Wtf8Buf::new();
                    buf.push_code_point(cp).expect("valid wtf8 cp");
                    Some(vec![
                        RuntimeValue::Data(Value::int(idx)),
                        RuntimeValue::Data(Value::String(buf.into_string())),
                    ])
                } else {
                    let s = if *changed {
                        std::mem::take(out).into_string()
                    } else {
                        source.clone()
                    };
                    return Ok(VmAction::Value(Some(RuntimeValue::Data(Value::String(s)))));
                }
            }
            CollectionIterKind::BlobForEach { source, pos } => {
                if *pos < source.len() {
                    let idx = *pos;
                    let b = source[idx];
                    Some(vec![
                        RuntimeValue::Data(Value::int(idx)),
                        RuntimeValue::Data(Value::int(b as usize)),
                    ])
                } else {
                    return Ok(VmAction::Value(None));
                }
            }
            CollectionIterKind::BlobMap {
                source,
                pos,
                out,
                changed,
            } => {
                if *pos < source.len() {
                    let idx = *pos;
                    let b = source[idx];
                    Some(vec![
                        RuntimeValue::Data(Value::int(idx)),
                        RuntimeValue::Data(Value::int(b as usize)),
                    ])
                } else {
                    let res = if *changed {
                        Value::blob(std::mem::take(out))
                    } else {
                        Value::Blob(Arc::clone(source))
                    };
                    return Ok(VmAction::Value(Some(RuntimeValue::Data(res))));
                }
            }
        };

        let args = next_args.expect("early-returned when done");
        let cb = state.callback.clone();
        let call_span = state.call_span.clone();
        self.cont_stack.push(Cont::CollectionIter(state));
        self.dispatch_call(cb, None, args, BTreeMap::new(), None, None, call_span)
    }

    fn resume_collection_iter(
        &mut self,
        mut state: Box<CollectionIterState>,
        val: Option<RuntimeValue>,
    ) -> Result<VmAction, EvalError> {
        let call_span = state.call_span.clone();
        match &mut state.kind {
            CollectionIterKind::ArrayForEach { pos, .. } => {
                *pos += 1;
            }
            CollectionIterKind::ArrayMap {
                entries,
                pos,
                builder,
                next_cursor,
                changed,
                ..
            } => {
                let (idx, orig) = &entries[*pos];
                if *idx > *next_cursor {
                    builder
                        .push_holes(*idx - *next_cursor)
                        .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
                }
                match val {
                    Some(v) => {
                        if !*changed && !runtime_val_identical(&v, orig) {
                            *changed = true;
                        }
                        builder
                            .push(v)
                            .map_err(|e| EvalError::Runtime(e.with_span(call_span)))?;
                    }
                    None => {
                        *changed = true;
                        builder
                            .push_holes(1)
                            .map_err(|e| EvalError::Runtime(e.with_span(call_span)))?;
                    }
                }
                *next_cursor = *idx + 1;
                *pos += 1;
            }
            CollectionIterKind::ArrayFilter {
                entries,
                pos,
                kept,
                dropped_any,
                ..
            } => {
                let keep = expect_filter_bool(val, &call_span)?;
                if keep {
                    let elem = entries[*pos].1.clone();
                    kept.push(elem)
                        .map_err(|e| EvalError::Runtime(e.with_span(call_span)))?;
                } else {
                    *dropped_any = true;
                }
                *pos += 1;
            }
            CollectionIterKind::RecordForEach { pos, .. } => {
                *pos += 1;
            }
            CollectionIterKind::RecordMap {
                entries,
                pos,
                out,
                changed,
                ..
            } => {
                let (k, orig) = &entries[*pos];
                match val {
                    Some(v) => {
                        if !*changed && !runtime_val_identical(&v, orig) {
                            *changed = true;
                        }
                        out.insert(k.clone(), v);
                    }
                    None => {
                        *changed = true;
                    }
                }
                *pos += 1;
            }
            CollectionIterKind::RecordFilter {
                entries,
                pos,
                out,
                dropped_any,
                ..
            } => {
                let keep = expect_filter_bool(val, &call_span)?;
                if keep {
                    let (k, v) = &entries[*pos];
                    out.insert(k.clone(), v.clone());
                } else {
                    *dropped_any = true;
                }
                *pos += 1;
            }
            CollectionIterKind::StringForEach { .. } => {}
            CollectionIterKind::StringMap {
                cur_cp,
                out,
                out_u16_len,
                changed,
                ..
            } => {
                let new_cp = expect_map_code_point(val, &call_span)?;
                *out_u16_len = check_string_map_utf16_bound(*out_u16_len, new_cp, &call_span)?;
                if new_cp != *cur_cp {
                    *changed = true;
                }
                out.push_code_point(new_cp).expect("valid code point");
            }
            CollectionIterKind::BlobForEach { pos, .. } => {
                *pos += 1;
            }
            CollectionIterKind::BlobMap {
                source,
                pos,
                out,
                changed,
            } => {
                let byte = expect_map_byte(val, &call_span)?;
                if byte != source[*pos] {
                    *changed = true;
                }
                out.push(byte);
                *pos += 1;
            }
        }
        self.advance_collection_iter(state)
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
            let cooked = cook_literal_pieces(pieces, &span)?;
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
                kw_idx: 0,
                cur_value: None,
                cur_keywords: BTreeMap::new(),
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
        if state.kw_idx >= hole.keywords.len() {
            let hole_span = self.stamp(&hole.span);
            let hole_name = hole.name.clone();
            let next_hole = state.hole_idx + 1;
            let mut evaluated = state.evaluated;
            evaluated.push(EvaluatedTemplateHole {
                value: state.cur_value,
                name: hole_name,
                keywords: state.cur_keywords,
                span: hole_span,
            });
            return self.advance_template_eval(state.expr_id, next_hole, evaluated, state.span);
        }

        let arg = &hole.keywords[state.kw_idx];
        state.kw_idx += 1;
        match arg {
            CompiledCallArg::Keyword {
                key,
                value_expr,
                value_span,
                optional,
                span: kw_raw_span,
            } => {
                let vsp = self.stamp(value_span);
                let kwsp = self.stamp(kw_raw_span);
                let ve = *value_expr;
                let opt = *optional;
                match key {
                    CompiledRecordKey::Static(k) => {
                        state.wait = TemplateEvalWait::KeywordVal {
                            key: PendingRecordKey::Static(k.clone()),
                            val_span: vsp,
                            optional: opt,
                            kw_span: kwsp,
                        };
                        self.cont_stack.push(Cont::TemplateEval(state));
                        Ok(VmAction::Eval(ve))
                    }
                    CompiledRecordKey::Computed {
                        expr: ke,
                        span: kspan,
                    } => {
                        let ksp = self.stamp(kspan);
                        let ke = *ke;
                        state.wait = TemplateEvalWait::KeywordComputedKey {
                            key_span: ksp,
                            val_expr: ve,
                            val_span: vsp,
                            optional: opt,
                            kw_span: kwsp,
                        };
                        self.cont_stack.push(Cont::TemplateEval(state));
                        Ok(VmAction::Eval(ke))
                    }
                }
            }
            CompiledCallArg::KeywordSpread { expr, expr_span } => {
                let esp = self.stamp(expr_span);
                let eid = *expr;
                state.wait = TemplateEvalWait::KeywordSpread { expr_span: esp };
                self.cont_stack.push(Cont::TemplateEval(state));
                Ok(VmAction::Eval(eid))
            }
            _ => unreachable!("template hole keywords only hold Keyword / KeywordSpread"),
        }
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
                kw_span,
            } => {
                let kv = require_val(val, "a method argument", &key_span)?;
                state.wait = TemplateEvalWait::KeywordVal {
                    key: PendingRecordKey::Computed { val: kv, key_span },
                    val_span,
                    optional,
                    kw_span,
                };
                self.cont_stack.push(Cont::TemplateEval(state));
                return Ok(VmAction::Eval(val_expr));
            }
            TemplateEvalWait::KeywordVal {
                key,
                val_span,
                optional,
                kw_span,
            } => {
                let k = match key {
                    PendingRecordKey::Static(s) => s,
                    PendingRecordKey::Computed { val: kv, key_span } => {
                        let k = expect_record_key_val(&kv, "record", 1, &key_span)?;
                        if k.code_point_len() > flan_data_model::MAX_SYMBOL_LENGTH {
                            return Err(EvalError::Runtime(
                                RuntimeError::symbol_too_long().with_span(kw_span),
                            ));
                        }
                        k
                    }
                };
                if optional {
                    if let Some(v) = val {
                        state.cur_keywords.insert(k, v);
                    }
                } else {
                    let v = require_val(val, "a method argument", &val_span)?;
                    state.cur_keywords.insert(k, v);
                }
            }
            TemplateEvalWait::KeywordSpread { expr_span } => {
                let v = require_val(val, "a method argument", &expr_span)?;
                let rec_cls = RuntimeValue::Class(ClassObject::Class(BuiltinClass::Record));
                let rec = eval_as(&v, &rec_cls)
                    .map_err(|e| EvalError::Runtime(e.with_span(expr_span)))?;
                state.cur_keywords.extend(record_map(&rec));
            }
        }
        self.advance_template_hole_keywords(state)
    }

    fn start_interpolate_call(
        &mut self,
        name: &Wtf8String,
        pos_args: Vec<RuntimeValue>,
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        resolve_arg_span: &dyn Fn(usize) -> Option<Span>,
        call_span: Span,
    ) -> Result<VmAction, EvalError> {
        check_positional_count(name, 1, None, pos_args.len())
            .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
        check_no_keywords(name, keywords)
            .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;

        let arg1_span = resolve_arg_span(1).unwrap_or_else(|| call_span.clone());
        let mut iter = pos_args.into_iter();
        let pieces_val = iter.next().expect("checked min 1 arg");
        let cooked = cook_pieces(&pieces_val, &arg1_span)?;

        let mut holes = Vec::with_capacity(iter.len());
        for (i, hv) in iter.enumerate() {
            let hspan = resolve_arg_span(i + 2).unwrap_or_else(|| call_span.clone());
            holes.push((hv, hspan));
        }

        if cooked.len() != holes.len() + 1 {
            return Err(EvalError::Runtime(
                problem_err(Problem::TemplateHoleCount {
                    pieces: BigInt::from(cooked.len()),
                    holes: BigInt::from(holes.len()),
                })
                .with_span(arg1_span),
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
            push_checked_utf16(&mut result, &mut result_u16_len, first, &call_span)?;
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
                    return self.dispatch_call(
                        map_fn,
                        None,
                        vec![RuntimeValue::Data(Value::int(idx)), elem],
                        BTreeMap::new(),
                        None,
                        None,
                        call_span,
                    );
                }

                // Active array finished: close, apply widths, append to result.
                let arr = state.active_array.take().expect("checked Some");
                let spec = arr
                    .parsed
                    .array_spec
                    .as_ref()
                    .expect("active_array has array_spec");
                let mut buf = arr.buf;
                let mut buf_u16_len = arr.buf_u16_len;
                push_checked_utf16(&mut buf, &mut buf_u16_len, &spec.close, &arr.hole_span)?;
                let rendered = apply_widths(
                    buf.into_string(),
                    arr.parsed.min_width.as_ref(),
                    arr.parsed.max_width.as_ref(),
                    &arr.hole_span,
                )?;
                let call_span = state.call_span.clone();
                push_checked_utf16(
                    &mut state.result,
                    &mut state.result_u16_len,
                    &rendered,
                    &call_span,
                )?;
                let next_piece = &state.cooked_pieces[state.hole_idx + 1];
                push_checked_utf16(
                    &mut state.result,
                    &mut state.result_u16_len,
                    next_piece,
                    &call_span,
                )?;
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

            let (parsed, hole_span) = match &state.holes {
                InterpolateHoles::FromTemplate(holes) => {
                    let h = &holes[state.hole_idx];
                    let parsed = validate_hole_parts(
                        h.value.clone(),
                        h.name.clone(),
                        h.keywords.clone(),
                        &h.span,
                    )?;
                    (parsed, h.span.clone())
                }
                InterpolateHoles::FromCall(holes) => {
                    let (hv, hspan) = &holes[state.hole_idx];
                    let parsed = parse_hole(hv, state.hole_idx + 2, hspan)?;
                    (parsed, hspan.clone())
                }
            };

            let raw_text = if let Some(ref spec) = parsed.array_spec {
                match &parsed.value {
                    None => Wtf8String::empty(),
                    Some(val) => {
                        let elements = extract_template_array_elements(val, &hole_span)?;
                        if elements.is_empty() {
                            spec.empty.clone()
                        } else if spec.map.is_some() {
                            let mut buf = Wtf8Buf::new();
                            let mut buf_u16_len = 0usize;
                            push_checked_utf16(&mut buf, &mut buf_u16_len, &spec.open, &hole_span)?;
                            state.active_array = Some(ActiveArrayMap {
                                parsed,
                                hole_span,
                                elements,
                                elem_idx: 0,
                                buf,
                                buf_u16_len,
                            });
                            continue;
                        } else {
                            let mut buf = Wtf8Buf::new();
                            let mut buf_u16_len = 0usize;
                            push_checked_utf16(&mut buf, &mut buf_u16_len, &spec.open, &hole_span)?;
                            let count = elements.len();
                            for (i, elem) in elements.iter().enumerate() {
                                let sep = sep_before(i, count, spec);
                                let item_text = render_value_by_directive(
                                    Some(elem),
                                    parsed.directive.as_ref(),
                                    &parsed.format_options,
                                    &hole_span,
                                )?;
                                push_checked_utf16(&mut buf, &mut buf_u16_len, sep, &hole_span)?;
                                push_checked_utf16(
                                    &mut buf,
                                    &mut buf_u16_len,
                                    &item_text,
                                    &hole_span,
                                )?;
                            }
                            push_checked_utf16(
                                &mut buf,
                                &mut buf_u16_len,
                                &spec.close,
                                &hole_span,
                            )?;
                            buf.into_string()
                        }
                    }
                }
            } else {
                render_value_by_directive(
                    parsed.value.as_ref(),
                    parsed.directive.as_ref(),
                    &parsed.format_options,
                    &hole_span,
                )?
            };

            let rendered = apply_widths(
                raw_text,
                parsed.min_width.as_ref(),
                parsed.max_width.as_ref(),
                &hole_span,
            )?;
            let call_span = state.call_span.clone();
            push_checked_utf16(
                &mut state.result,
                &mut state.result_u16_len,
                &rendered,
                &call_span,
            )?;
            let next_piece = &state.cooked_pieces[state.hole_idx + 1];
            push_checked_utf16(
                &mut state.result,
                &mut state.result_u16_len,
                next_piece,
                &call_span,
            )?;
            state.hole_idx += 1;
        }
    }

    fn resume_interpolate(
        &mut self,
        mut state: Box<InterpolateState>,
        val: Option<RuntimeValue>,
    ) -> Result<VmAction, EvalError> {
        let arr = state
            .active_array
            .as_mut()
            .expect("resume_interpolate called with active_array");
        let idx = arr.elem_idx;
        let Some(mapped) = val else {
            return Err(EvalError::Runtime(
                problem_err(Problem::TemplateArrayMapVoid {
                    index: BigInt::from(idx),
                })
                .with_span(arr.hole_span.clone()),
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
            &arr.hole_span,
        )?;
        let hole_span = arr.hole_span.clone();
        if arr
            .buf_u16_len
            .saturating_add(utf16_len(sep))
            .saturating_add(utf16_len(&item_text))
            > MAX_STRING_UTF16_LEN
        {
            return Err(EvalError::Runtime(
                problem_err(Problem::TextTooLong {
                    max: BigInt::from(MAX_STRING_UTF16_LEN),
                })
                .ending_run()
                .with_span(hole_span),
            ));
        }
        push_checked_utf16(&mut arr.buf, &mut arr.buf_u16_len, sep, &hole_span)?;
        push_checked_utf16(&mut arr.buf, &mut arr.buf_u16_len, &item_text, &hole_span)?;
        arr.elem_idx += 1;
        self.advance_interpolate(state)
    }

    fn invoke_user_function(
        &mut self,
        func_id: FuncId,
        pos_args: Vec<RuntimeValue>,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        call_span: Span,
    ) -> Result<VmAction, EvalError> {
        let callee_code = Rc::clone(&self.heap.func(func_id).code);
        let fc_idx = self.heap.func(func_id).func_idx;
        let fc = &callee_code.funcs[fc_idx.0 as usize];

        // 1. Positional arity check.
        let min = fc.required_slots.len();
        let max = if fc.has_rest {
            None
        } else {
            Some(min + fc.opt_slots.len())
        };
        if pos_args.len() < min || max.is_some_and(|mx| pos_args.len() > mx) {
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
        if !fc.has_keyword_rest {
            for k in keywords.keys() {
                if !fc.keywords.iter().any(|dk| &dk.key == k) {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::KeywordUnknown {
                            callee: Wtf8String::from("function"),
                            name: fc.name.clone(),
                            key: k.clone(),
                        })
                        .with_span(call_span),
                    ));
                }
            }
        }
        for dk in &fc.keywords {
            if !dk.optional && !keywords.contains_key(&dk.key) {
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

        // 3. Call stack depth check (`MAX_CALL_DEPTH = 512`).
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

        // 5. Check argument guards in declaration order before pushing callee
        //    frame (errors locate at `call_span`).
        if !fc.arg_guard_checks.is_empty() {
            let arg_guards = self.heap.func(func_id).arg_guards.clone();
            for check in &fc.arg_guard_checks {
                let LocalSlot::Val(ref maybe_val) = locals[check.slot as usize] else {
                    continue;
                };
                let Some(arg_val) = maybe_val else {
                    // Omitted optional argument is skipped.
                    continue;
                };
                if let Some((ref gv, _)) = arg_guards[check.guard_idx as usize] {
                    self.check_guard_sync(gv, arg_val, &call_span)?;
                }
            }
        }

        // 5b. Allocate the function's return breaker if its body observes
        //     `#ident("break return")` as a value or captures it in a closure.
        let return_breaker = if let Some(rb_slot) = fc.return_breaker_slot {
            let id = *self.next_iota_id;
            *self.next_iota_id += 1;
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
            func_id,
            return_breaker,
        });
        self.call_stack.push(CallFrame {
            code: callee_code,
            func_id: Some(func_id),
            call_site: Some(call_span),
            locals,
        });
        Ok(VmAction::Eval(body))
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
                        let hole_span = match &step.kind {
                            ArrayStepKind::InitialHoleRun { hole_span } => self.stamp(hole_span),
                            _ => self.stamp(hspan),
                        };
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
                        builder
                            .push(v)
                            .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
                    }
                    ArrayPendingPart::Holes(n) => {
                        builder
                            .push_holes(n)
                            .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
                    }
                    ArrayPendingPart::Spread(arr) => {
                        builder
                            .extend_from_runtime(&arr)
                            .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
                    }
                    ArrayPendingPart::IndexedPair {
                        index,
                        index_span,
                        val,
                    } => {
                        let pos = pair_idx * 2 + 1;
                        pair_idx += 1;
                        let i =
                            expect_array_index_val("with", pos, &index, &index_span, &call_span)?;
                        builder
                            .set_at(i, Some(val))
                            .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
                    }
                    ArrayPendingPart::IndexedHole { index, index_span } => {
                        let pos = hole_idx + 1;
                        hole_idx += 1;
                        let i = expect_array_index_val(
                            "without",
                            pos,
                            &index,
                            &index_span,
                            &call_span,
                        )?;
                        builder
                            .set_at(i, None)
                            .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
                    }
                    ArrayPendingPart::IndexedOpt {
                        index,
                        index_span,
                        val,
                    } => {
                        let i = expect_array_index_val("with", 1, &index, &index_span, &call_span)?;
                        if let Some(v) = val {
                            builder
                                .set_at(i, Some(v))
                                .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
                        }
                    }
                }
            }

            step_idx += 1;
            if let Some(next_step) = steps.get(step_idx) {
                item_idx = next_step.start;
            }
        }

        let arr = builder
            .finish()
            .map_err(|e| EvalError::Runtime(e.with_span(span)))?;
        Ok(VmAction::Value(Some(arr)))
    }

    #[allow(clippy::too_many_arguments)]
    fn advance_record(
        &mut self,
        expr_id: ExprId,
        mut step_idx: usize,
        mut entry_idx: usize,
        mut pending_pairs: Vec<(PendingRecordKey, RuntimeValue)>,
        mut pending_keys: Vec<PendingRecordKey>,
        mut pending_overlays: Vec<RuntimeValue>,
        mut record: RuntimeValue,
        span: Span,
    ) -> Result<VmAction, EvalError> {
        let code = Rc::clone(&self.frame().code);
        let CompiledExpr::Record { entries, steps, .. } = &code.exprs[expr_id.0 as usize] else {
            unreachable!();
        };

        while step_idx < steps.len() {
            let step = &steps[step_idx];
            match step.kind {
                RecordStepKind::Literal => {
                    let call_span = self.stamp(&step.call_span);
                    let mut lit_map = BTreeMap::new();
                    for entry in &entries[step.start..step.end] {
                        let CompiledRecordEntry::Pair {
                            key: CompiledRecordKey::Static(k),
                            value: CompiledRecordValue::Lit(v),
                            ..
                        } = entry
                        else {
                            unreachable!("literal piece has static key and literal value");
                        };
                        lit_map.insert(k.clone(), v.clone());
                    }
                    let lit_rec = RuntimeValue::from_record_map(lit_map)
                        .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
                    if step_idx == 0 {
                        record = lit_rec;
                    } else {
                        record = record_overlay(&record, std::slice::from_ref(&lit_rec))
                            .map_err(|e| EvalError::Runtime(e.with_span(call_span)))?;
                    }
                }
                RecordStepKind::Pairs { method_name } => {
                    if entry_idx < step.end {
                        let CompiledRecordEntry::Pair {
                            key: entry_key,
                            value:
                                CompiledRecordValue::Expr {
                                    expr: ve,
                                    span: vspan,
                                },
                            ..
                        } = &entries[entry_idx]
                        else {
                            unreachable!("pairs piece has Pair with Expr value");
                        };
                        entry_idx += 1;
                        let vsp = self.stamp(vspan);
                        match entry_key {
                            CompiledRecordKey::Static(k) => {
                                self.cont_stack.push(Cont::Record {
                                    expr_id,
                                    step_idx,
                                    entry_idx,
                                    state: RecordCurState::PairVal {
                                        key: PendingRecordKey::Static(k.clone()),
                                        val_span: vsp,
                                    },
                                    pending_pairs,
                                    pending_keys,
                                    pending_overlays,
                                    record,
                                    span,
                                });
                                return Ok(VmAction::Eval(*ve));
                            }
                            CompiledRecordKey::Computed {
                                expr: ke,
                                span: kspan,
                            } => {
                                let ksp = self.stamp(kspan);
                                self.cont_stack.push(Cont::Record {
                                    expr_id,
                                    step_idx,
                                    entry_idx,
                                    state: RecordCurState::PairKey {
                                        key_span: ksp,
                                        val_expr: *ve,
                                        val_span: vsp,
                                    },
                                    pending_pairs,
                                    pending_keys,
                                    pending_overlays,
                                    record,
                                    span,
                                });
                                return Ok(VmAction::Eval(*ke));
                            }
                        }
                    }

                    let call_span = self.stamp(&step.call_span);
                    if step_idx == 0 {
                        // First stretch: `intrinsics.record(k1, v1, ...)` validates
                        // all key classes before symbol lengths.
                        let mut map = BTreeMap::new();
                        for (i, (key, val)) in pending_pairs.drain(..).enumerate() {
                            let k = match key {
                                PendingRecordKey::Static(s) => s,
                                PendingRecordKey::Computed { val: kv, key_span } => {
                                    expect_record_key_val(&kv, method_name, 2 * i + 1, &key_span)?
                                }
                            };
                            map.insert(k, val);
                        }
                        record = RuntimeValue::from_record_map(map)
                            .map_err(|e| EvalError::Runtime(e.with_span(call_span)))?;
                    } else {
                        // Subsequent stretch: `.with(k1, v1, ...)` checks key
                        // classes first, then compares in first-seen key order.
                        let mut changes = OrderedChanges::new();
                        for (i, (key, val)) in pending_pairs.drain(..).enumerate() {
                            let k = match key {
                                PendingRecordKey::Static(s) => s,
                                PendingRecordKey::Computed { val: kv, key_span } => {
                                    expect_record_key_val(&kv, method_name, 2 * i + 1, &key_span)?
                                }
                            };
                            changes.set(k, val);
                        }
                        record = record_with_pairs(&record, changes)
                            .map_err(|e| attach_span_stamped(e, &call_span))?;
                    }
                }
                RecordStepKind::Removals => {
                    while entry_idx < step.end {
                        let CompiledRecordEntry::Pair { key: entry_key, .. } = &entries[entry_idx]
                        else {
                            unreachable!("removals piece has Pair entry");
                        };
                        entry_idx += 1;
                        match entry_key {
                            CompiledRecordKey::Static(k) => {
                                pending_keys.push(PendingRecordKey::Static(k.clone()));
                            }
                            CompiledRecordKey::Computed {
                                expr: ke,
                                span: kspan,
                            } => {
                                let ksp = self.stamp(kspan);
                                self.cont_stack.push(Cont::Record {
                                    expr_id,
                                    step_idx,
                                    entry_idx,
                                    state: RecordCurState::RemovalKey { key_span: ksp },
                                    pending_pairs,
                                    pending_keys,
                                    pending_overlays,
                                    record,
                                    span,
                                });
                                return Ok(VmAction::Eval(*ke));
                            }
                        }
                    }

                    let call_span = self.stamp(&step.call_span);
                    let mut keys = Vec::with_capacity(pending_keys.len());
                    for (i, key) in pending_keys.drain(..).enumerate() {
                        let k = match key {
                            PendingRecordKey::Static(s) => s,
                            PendingRecordKey::Computed { val: kv, key_span } => {
                                expect_record_key_val(&kv, "without", i + 1, &key_span)?
                            }
                        };
                        keys.push(k);
                    }
                    record = record_without_keys(&record, keys)
                        .map_err(|e| attach_span_stamped(e, &call_span))?;
                }
                RecordStepKind::Opt => {
                    let step_start = step.start;
                    let step_end = step.end;
                    let CompiledRecordEntry::Pair {
                        key: entry_key,
                        value: CompiledRecordValue::Optional { expr: ve },
                        ..
                    } = &entries[step_start]
                    else {
                        unreachable!("opt piece has Pair with Optional value");
                    };
                    let ve = *ve;
                    match entry_key {
                        CompiledRecordKey::Static(k) => {
                            self.cont_stack.push(Cont::Record {
                                expr_id,
                                step_idx,
                                entry_idx: step_end,
                                state: RecordCurState::OptVal {
                                    key: PendingRecordKey::Static(k.clone()),
                                },
                                pending_pairs,
                                pending_keys,
                                pending_overlays,
                                record,
                                span,
                            });
                            return Ok(VmAction::Eval(ve));
                        }
                        CompiledRecordKey::Computed {
                            expr: ke,
                            span: kspan,
                        } => {
                            let ksp = self.stamp(kspan);
                            self.cont_stack.push(Cont::Record {
                                expr_id,
                                step_idx,
                                entry_idx: step_end,
                                state: RecordCurState::OptKey {
                                    key_span: ksp,
                                    val_expr: ve,
                                },
                                pending_pairs,
                                pending_keys,
                                pending_overlays,
                                record,
                                span,
                            });
                            return Ok(VmAction::Eval(*ke));
                        }
                    }
                }
                RecordStepKind::Overlay => {
                    let call_span = self.stamp(&step.call_span);
                    while entry_idx < step.end {
                        match &entries[entry_idx] {
                            CompiledRecordEntry::Pair {
                                key: CompiledRecordKey::Static(_),
                                value: CompiledRecordValue::Lit(_),
                                ..
                            } => {
                                // Group maximal consecutive literal entries into a
                                // single literal record argument to `.overlay(...)`.
                                let mut lit_map = BTreeMap::new();
                                while entry_idx < step.end {
                                    let CompiledRecordEntry::Pair {
                                        key: CompiledRecordKey::Static(k),
                                        value: CompiledRecordValue::Lit(v),
                                        ..
                                    } = &entries[entry_idx]
                                    else {
                                        break;
                                    };
                                    lit_map.insert(k.clone(), v.clone());
                                    entry_idx += 1;
                                }
                                let lit_rec = RuntimeValue::from_record_map(lit_map)
                                    .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
                                pending_overlays.push(lit_rec);
                            }
                            CompiledRecordEntry::Spread {
                                expr: se,
                                expr_span,
                            } => {
                                entry_idx += 1;
                                let esp = self.stamp(expr_span);
                                self.cont_stack.push(Cont::Record {
                                    expr_id,
                                    step_idx,
                                    entry_idx,
                                    state: RecordCurState::Spread { expr_span: esp },
                                    pending_pairs,
                                    pending_keys,
                                    pending_overlays,
                                    record,
                                    span,
                                });
                                return Ok(VmAction::Eval(*se));
                            }
                            _ => {
                                unreachable!("overlay piece only contains Literal pairs or Spreads")
                            }
                        }
                    }
                    record = record_overlay(&record, &pending_overlays)
                        .map_err(|e| EvalError::Runtime(e.with_span(call_span)))?;
                    pending_overlays.clear();
                }
            }

            step_idx += 1;
            if let Some(next_step) = steps.get(step_idx) {
                entry_idx = next_step.start;
            }
        }

        Ok(VmAction::Value(Some(record)))
    }
}

pub(crate) fn check_string_map_utf16_bound(
    cur_u16_len: usize,
    cp: u32,
    span: &Span,
) -> Result<usize, EvalError> {
    let add_u16 = if cp > 0xFFFF { 2 } else { 1 };
    let next = cur_u16_len.saturating_add(add_u16);
    if next > MAX_STRING_UTF16_LEN {
        return Err(EvalError::Runtime(
            problem_err(Problem::TextTooLong {
                max: BigInt::from(MAX_STRING_UTF16_LEN),
            })
            .with_span(span.clone()),
        ));
    }
    Ok(next)
}

fn call_args_of(code: &CodeUnit, expr_id: ExprId) -> &[CompiledCallArg] {
    match &code.exprs[expr_id.0 as usize] {
        CompiledExpr::Call { args, .. }
        | CompiledExpr::MethodCall { args, .. }
        | CompiledExpr::MessageLiteral { args, .. } => args,
        _ => unreachable!("expected call/message expr"),
    }
}

fn resolve_call_arg_span(
    caller_code: &CodeUnit,
    span_expr_id: Option<ExprId>,
    pos_origins: Option<&[u32]>,
    idx_1based: usize,
) -> Option<Span> {
    let eid = span_expr_id?;
    let args = call_args_of(caller_code, eid);
    let pos_idx = idx_1based.checked_sub(1)?;
    let arg_idx = match pos_origins {
        Some(origins) => *origins.get(pos_idx)? as usize,
        None => pos_idx,
    };
    let raw = match args.get(arg_idx)? {
        CompiledCallArg::Positional { span, .. }
        | CompiledCallArg::OptionalPositional { span, .. }
        | CompiledCallArg::Keyword { span, .. } => span,
        CompiledCallArg::Spread { expr_span, .. }
        | CompiledCallArg::KeywordSpread { expr_span, .. } => expr_span,
    };
    Some(stamp_span(raw, &caller_code.source))
}

/// Returns `true` when any argument of `expr_id` makes the call's message
/// constructed dynamically at runtime (optional positional/keyword, positional
/// or keyword spread, or computed keyword). Per `CallAst.md` and
/// `desugaring.md`, all arguments of such a call report `"a method argument"`
/// on `VoidUsed`.
fn call_args_are_dynamic(code: &CodeUnit, expr_id: ExprId) -> bool {
    call_args_of(code, expr_id).iter().any(|arg| {
        !matches!(
            arg,
            CompiledCallArg::Positional { .. }
                | CompiledCallArg::Keyword {
                    key: CompiledRecordKey::Static(_),
                    optional: false,
                    ..
                }
        )
    })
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
        EvalError::Runtime(e) if e.span().is_none() => {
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

fn collect_array_entries(arr: &RuntimeValue) -> Vec<(usize, RuntimeValue)> {
    match arr {
        RuntimeValue::Data(Value::Array(a)) => {
            let mut out = Vec::with_capacity(a.size());
            for item in a.items() {
                if let ArrayItem::Value { index, value } = item {
                    out.push((index, RuntimeValue::Data(value.clone())));
                }
            }
            out
        }
        RuntimeValue::RuntimeArray(a) => a.entries().to_vec(),
        _ => Vec::new(),
    }
}

fn decode_wtf8_cp(bytes: &[u8], pos: usize) -> (u32, usize) {
    let b0 = bytes[pos];
    if b0 < 0x80 {
        (b0 as u32, 1)
    } else if b0 < 0xe0 {
        (
            (((b0 & 0x1f) as u32) << 6) | ((bytes[pos + 1] & 0x3f) as u32),
            2,
        )
    } else if b0 < 0xf0 {
        (
            (((b0 & 0x0f) as u32) << 12)
                | (((bytes[pos + 1] & 0x3f) as u32) << 6)
                | ((bytes[pos + 2] & 0x3f) as u32),
            3,
        )
    } else {
        (
            (((b0 & 0x07) as u32) << 18)
                | (((bytes[pos + 1] & 0x3f) as u32) << 12)
                | (((bytes[pos + 2] & 0x3f) as u32) << 6)
                | ((bytes[pos + 3] & 0x3f) as u32),
            4,
        )
    }
}

/// Fast identity check for `Array.map` / `Record.map` change detection.
/// Conservative (`false` simply materializes the copy, never breaks semantics).
fn runtime_val_identical(a: &RuntimeValue, b: &RuntimeValue) -> bool {
    match (a, b) {
        (RuntimeValue::Data(Value::Null), RuntimeValue::Data(Value::Null))
        | (RuntimeValue::Data(Value::Undefined), RuntimeValue::Data(Value::Undefined)) => true,
        (RuntimeValue::Data(Value::Boolean(x)), RuntimeValue::Data(Value::Boolean(y))) => x == y,
        (RuntimeValue::Data(Value::Int(x)), RuntimeValue::Data(Value::Int(y))) => x == y,
        (RuntimeValue::Data(Value::Float(x)), RuntimeValue::Data(Value::Float(y))) => {
            x.to_bits() == y.to_bits()
        }
        (RuntimeValue::Data(Value::String(x)), RuntimeValue::Data(Value::String(y))) => x == y,
        (RuntimeValue::Data(Value::Symbol(x)), RuntimeValue::Data(Value::Symbol(y))) => x == y,
        (RuntimeValue::Data(Value::Blob(x)), RuntimeValue::Data(Value::Blob(y))) => {
            Arc::ptr_eq(x, y)
        }
        (RuntimeValue::Function(x), RuntimeValue::Function(y)) => x.id == y.id,
        (RuntimeValue::BuiltinFn(x), RuntimeValue::BuiltinFn(y)) => x == y,
        (RuntimeValue::Breaker(x), RuntimeValue::Breaker(y)) => x.id == y.id,
        (RuntimeValue::Class(x), RuntimeValue::Class(y)) => x == y,
        (RuntimeValue::DataFormat(x), RuntimeValue::DataFormat(y)) => x == y,
        (RuntimeValue::Iota(x), RuntimeValue::Iota(y)) => x.id == y.id,
        (RuntimeValue::Error(x), RuntimeValue::Error(y)) => Arc::ptr_eq(x, y),
        (RuntimeValue::RuntimeArray(x), RuntimeValue::RuntimeArray(y)) => Arc::ptr_eq(x, y),
        (RuntimeValue::RuntimeRecord(x), RuntimeValue::RuntimeRecord(y)) => Arc::ptr_eq(x, y),
        (RuntimeValue::RuntimePickle(x), RuntimeValue::RuntimePickle(y)) => Arc::ptr_eq(x, y),
        (RuntimeValue::RuntimeMessage(x), RuntimeValue::RuntimeMessage(y)) => Arc::ptr_eq(x, y),
        _ => false,
    }
}

fn expect_filter_bool(val: Option<RuntimeValue>, call_span: &Span) -> Result<bool, EvalError> {
    match val {
        Some(RuntimeValue::Data(Value::Boolean(b))) => Ok(b),
        None => Err(EvalError::Runtime(
            problem_err(Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("filter"),
                expected: Wtf8String::from("a `Boolean`"),
                actual: Wtf8String::from("`void`"),
            })
            .with_span(call_span.clone()),
        )),
        Some(other) => Err(EvalError::Runtime(
            problem_err(Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("filter"),
                expected: Wtf8String::from("a `Boolean`"),
                actual: Wtf8String::from(format!(
                    "a value of class `{}`",
                    content_of_wtf8(&Wtf8String::from(other.class_name().as_ref()))
                )),
            })
            .with_span(call_span.clone()),
        )),
    }
}

fn expect_map_code_point(val: Option<RuntimeValue>, call_span: &Span) -> Result<u32, EvalError> {
    let expected = Wtf8String::from("a one-code-point `string`");
    match val {
        None => Err(EvalError::Runtime(
            problem_err(Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("map"),
                expected,
                actual: Wtf8String::from("`void`"),
            })
            .with_span(call_span.clone()),
        )),
        Some(RuntimeValue::Data(Value::String(ref s))) => {
            let cp_len = s.code_point_len();
            if cp_len != 1 {
                return Err(EvalError::Runtime(
                    problem_err(Problem::GivenFunctionResult {
                        callee: Wtf8String::from("method"),
                        name: Wtf8String::from("map"),
                        expected,
                        actual: Wtf8String::from(format!("a `string` of {cp_len} code points")),
                    })
                    .with_span(call_span.clone()),
                ));
            }
            Ok(s.code_points().next().expect("checked 1 code point"))
        }
        Some(other) => Err(EvalError::Runtime(
            problem_err(Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("map"),
                expected,
                actual: Wtf8String::from(format!(
                    "a value of class `{}`",
                    content_of_wtf8(&Wtf8String::from(other.class_name().as_ref()))
                )),
            })
            .with_span(call_span.clone()),
        )),
    }
}

fn expect_map_byte(val: Option<RuntimeValue>, call_span: &Span) -> Result<u8, EvalError> {
    let expected = Wtf8String::from("an `int` from 0 to 255");
    match val {
        None => Err(EvalError::Runtime(
            problem_err(Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("map"),
                expected,
                actual: Wtf8String::from("`void`"),
            })
            .with_span(call_span.clone()),
        )),
        Some(RuntimeValue::Data(Value::Int(ref n))) => {
            let v = n.as_bigint();
            if v.sign() == Sign::Minus || v > &BigInt::from(255) {
                return Err(EvalError::Runtime(
                    problem_err(Problem::GivenFunctionResult {
                        callee: Wtf8String::from("method"),
                        name: Wtf8String::from("map"),
                        expected,
                        actual: Wtf8String::from(format!("`{v}`")),
                    })
                    .with_span(call_span.clone()),
                ));
            }
            Ok(u8::try_from(v).expect("0..=255 fits in u8"))
        }
        Some(other) => Err(EvalError::Runtime(
            problem_err(Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("map"),
                expected,
                actual: Wtf8String::from(format!(
                    "a value of class `{}`",
                    content_of_wtf8(&Wtf8String::from(other.class_name().as_ref()))
                )),
            })
            .with_span(call_span.clone()),
        )),
    }
}

fn expect_array_index_val(
    method_name: &str,
    pos: usize,
    iv: &RuntimeValue,
    index_span: &Span,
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
                    .with_span(index_span.clone()),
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
            .with_span(index_span.clone()),
        )),
    }
}

fn expect_record_key_val(
    kv: &RuntimeValue,
    method_name: &str,
    index: usize,
    key_span: &Span,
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
            .with_span(key_span.clone()),
        )),
    }
}
