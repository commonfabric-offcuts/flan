//! Single-pass iterative lexical slot and flat-capture compiler translating
//! [`flan_ast::Program`] once into an immutable `Rc<CodeUnit>`.
//!
//! All AST traversal is explicitly iterative (using a heap work stack) so
//! 50,000-deep expression chains and 10,000-statement bodies compile safely on
//! a 1 MiB stack. Local bindings reuse slot indices across disjoint sibling
//! blocks via a high-water mark, unguarded local `let` variables promote
//! in-place from unboxed local values to heap cells only when captured by a
//! nested closure, and every closure captures only the free bindings its
//! subtree actually references.

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use flan_ast::{
    ArrayIndexedValue, ArrayItem, BinaryOp, CallArg, ClassDef, CompoundOp, Expr, FnDef, GuardRef,
    KeywordArgValue, MessageName, ParamKind, PickleTag, Program, RecordEntry, RecordKey,
    RecordValue, ResultGuard, Statement, UnaryOp,
};
use flan_parse::BindingKind;
use flan_util::{Span, Wtf8String};

use crate::heap::CellId;
use crate::runtime_value::RuntimeValue;
use crate::source::SourceEntry;
use crate::system_iotas;

/// Index into [`CodeUnit::exprs`].
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub(crate) struct ExprId(pub(crate) u32);

/// Index into [`CodeUnit::stmts`].
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub(crate) struct StmtId(pub(crate) u32);

/// Index into [`CodeUnit::funcs`].
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub(crate) struct FuncCodeId(pub(crate) u32);

/// Index into [`CodeUnit::classes`].
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub(crate) struct ClassCodeId(pub(crate) u32);

/// Index into [`CodeUnit::const_pool`].
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub(crate) struct ConstIdx(pub(crate) u32);

/// External environment snapshot supplied by [`Session`](crate::Session) when
/// compiling a program or REPL entry.
pub(crate) struct CompileEnv<'a> {
    pub(crate) imports: &'a HashMap<Wtf8String, RuntimeValue>,
    pub(crate) prelude: &'a HashMap<Wtf8String, RuntimeValue>,
    pub(crate) grants: &'a HashMap<Wtf8String, RuntimeValue>,
    pub(crate) top_level: &'a HashMap<Wtf8String, TopLevelEntry>,
    pub(crate) auto_last_value: bool,
    pub(crate) last_value: Option<&'a RuntimeValue>,
    pub(crate) is_repl: bool,
    /// When compiling a system Flan module (`<scheme>:<name>`), the module's
    /// source name used to look up exported function/class `IotaPlan` IDs.
    pub(crate) module_iota_source: Option<&'a str>,
    /// Exported top-level definition names of a system Flan module.
    pub(crate) module_exports: Option<&'a HashSet<Wtf8String>>,
}

/// Persistent top-level REPL binding stored in [`Session`](crate::Session).
#[derive(Clone, Debug)]
pub(crate) enum TopLevelSlot {
    /// Immutable `const` or `fn` value (or `void`).
    Val(Option<RuntimeValue>),
    /// Mutable `let` cell handle.
    Cell(CellId),
}

/// Persistent top-level REPL binding stored in [`Session`](crate::Session).
#[derive(Clone, Debug)]
pub(crate) struct TopLevelEntry {
    pub(crate) slot: TopLevelSlot,
}

/// Top-level declaration produced by compiling a REPL entry, committed from
/// the root frame's `locals` when the entry succeeds.
#[derive(Clone, Debug)]
pub(crate) struct TopLevelBindingSpec {
    pub(crate) name: Wtf8String,
    pub(crate) kind: BindingKind,
    pub(crate) slot: u32,
    pub(crate) is_cell: bool,
}

/// Resolved storage location for reading a variable or guard reference.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum VarLoc {
    /// Compile-time constant value stored in [`CodeUnit::const_pool`], or `void`.
    ConstVal(Option<ConstIdx>),
    /// Prior REPL top-level mutable `let` cell.
    TopLevelCell(CellId),
    /// Current frame local value slot (`const`, `fn`, parameter, or uncaptured unguarded `let`).
    LocalVal(u32),
    /// Current frame local slot holding a [`CellId`].
    LocalCell(u32),
    /// Current function's capture array slot holding an immutable value.
    CaptureVal(u32),
    /// Current function's capture array slot holding a [`CellId`].
    CaptureCell(u32),
    /// Current class's flat capture array slot holding an immutable value.
    ClassCaptureVal(u32),
    /// Current class's flat capture array slot holding a [`CellId`].
    ClassCaptureCell(u32),
    /// Current object level's slot holding an immutable value (`this`, `class`, helper).
    LevelVal(u32),
    /// Current object level's slot holding a [`CellId`] (instance variable).
    LevelCell(u32),
    /// Unbound name (preserved for runtime `UnboundVariable` if ever reached).
    Unbound,
}

/// Resolved storage target for a `let` or instance-variable assignment statement.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum AssignTarget {
    TopLevelCell(CellId),
    LocalVal(u32),
    LocalCell(u32),
    CaptureCell(u32),
    ClassCaptureCell(u32),
    LevelCell(u32),
    Unbound,
}

/// Descriptor specifying where a closure or class populates one capture slot
/// from its immediate enclosing frame when constructed.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum CaptureSpec {
    /// Copy from immediate enclosing frame's `locals[index]`.
    FromLocal(u32),
    /// Copy from immediate enclosing frame's `captures[index]`.
    FromCapture(u32),
    /// Copy from enclosing class's `captures[index]`.
    FromClassCapture(u32),
    /// Copy from enclosing object level's `slots[index]`.
    FromLevelSlot(u32),
    /// Populate with the newly constructed function or class handle itself.
    SelfRef,
}

/// Compiled guard reference (`:: G`), evaluated synchronously against the
/// enclosing frame.
#[derive(Clone, Debug)]
pub(crate) struct CompiledGuardRef {
    pub(crate) loc: VarLoc,
    pub(crate) name: Wtf8String,
    pub(crate) span: Span,
    /// True when this guard on a static method or static helper refers to a
    /// `static const` / `static class` of the same class (resolved per-subclass
    /// at the end of the static declaration phase rather than in `ClassOuter`).
    pub(crate) is_static_member: bool,
}

/// Compiled function result guard (`:: G` or `:: ?G`).
#[derive(Clone, Debug)]
pub(crate) struct CompiledResultGuard {
    pub(crate) guard: CompiledGuardRef,
    pub(crate) optional: bool,
}

/// Declared keyword parameter in a [`FuncCode`].
#[derive(Clone, Debug)]
pub(crate) struct CompiledKeywordParam {
    pub(crate) key: Wtf8String,
    pub(crate) slot: Option<u32>,
    pub(crate) optional: bool,
}

/// One argument guard check to execute on function entry in declaration order.
#[derive(Clone, Copy, Debug)]
pub(crate) struct ArgGuardCheckSpec {
    /// Local slot holding the bound argument value (including guarded placeholders).
    pub(crate) slot: u32,
    /// Index into `FuncCode::arg_guards` / `FuncEntry::arg_guards`.
    pub(crate) guard_idx: u32,
}

/// Immutable compiled function prototype stored inside [`CodeUnit::funcs`].
#[derive(Clone, Debug)]
pub(crate) struct FuncCode {
    pub(crate) name: Option<Wtf8String>,
    pub(crate) required_slots: Vec<Option<u32>>,
    pub(crate) opt_slots: Vec<Option<u32>>,
    pub(crate) has_rest: bool,
    pub(crate) rest_slot: Option<u32>,
    pub(crate) keywords: Vec<CompiledKeywordParam>,
    pub(crate) has_keyword_rest: bool,
    pub(crate) keyword_rest_slot: Option<u32>,
    pub(crate) frame_size: u32,
    pub(crate) capture_specs: Vec<CaptureSpec>,
    pub(crate) self_capture_slot: Option<u32>,
    pub(crate) return_breaker_slot: Option<u32>,
    /// Whether the program can reach the return breaker (see
    /// `CompiledExpr::Block::is_breaker_reachable`).
    pub(crate) is_return_breaker_reachable: bool,
    pub(crate) arg_guards: Vec<CompiledGuardRef>,
    pub(crate) arg_guard_checks: Vec<ArgGuardCheckSpec>,
    pub(crate) result_guard: Option<CompiledResultGuard>,
    pub(crate) result_opt: bool,
    pub(crate) body: ExprId,
    pub(crate) body_span: Span,
    /// Optional fixed `iota` ID from a system Flan module's `IotaPlan`.
    pub(crate) iota_override: Option<i64>,
}

impl FuncCode {
    fn placeholder() -> Self {
        Self {
            name: None,
            required_slots: Vec::new(),
            opt_slots: Vec::new(),
            has_rest: false,
            rest_slot: None,
            keywords: Vec::new(),
            has_keyword_rest: false,
            keyword_rest_slot: None,
            frame_size: 0,
            capture_specs: Vec::new(),
            self_capture_slot: None,
            return_breaker_slot: None,
            is_return_breaker_reachable: false,
            arg_guards: Vec::new(),
            arg_guard_checks: Vec::new(),
            result_guard: None,
            result_opt: true,
            body: ExprId(0),
            body_span: Span::default(),
            iota_override: None,
        }
    }
}

/// Compiled instance or static variable metadata inside a [`ClassCode`].
#[derive(Clone, Debug)]
pub(crate) struct CompiledClassVar {
    pub(crate) name: Wtf8String,
    pub(crate) level_slot: u32,
    pub(crate) member_class: bool,
}

/// Immutable compiled class prototype stored inside [`CodeUnit::classes`].
#[derive(Clone, Debug)]
pub(crate) struct ClassCode {
    pub(crate) name: Option<Wtf8String>,
    pub(crate) is_final: bool,
    pub(crate) superclass: ExprId,
    pub(crate) superclass_span: Span,
    pub(crate) span: Span,
    pub(crate) capture_specs: Vec<CaptureSpec>,
    pub(crate) self_capture_slot: Option<u32>,
    pub(crate) level_slot_count: u32,
    pub(crate) this_slot: u32,
    pub(crate) class_slot: u32,
    pub(crate) vars: Vec<CompiledClassVar>,
    pub(crate) ctor: FuncCodeId,
    pub(crate) ctor_span: Span,
    pub(crate) ctor_is_default_pass: bool,
    pub(crate) ctor_is_simple_zero_arg: bool,
    pub(crate) methods: Vec<(Wtf8String, FuncCodeId)>,
    pub(crate) final_method_names: HashSet<Wtf8String>,
    pub(crate) helpers: Vec<(Wtf8String, FuncCodeId, u32)>,
    pub(crate) has_statics: bool,
    pub(crate) static_level_slot_count: u32,
    pub(crate) static_this_slot: u32,
    pub(crate) static_class_slot: u32,
    pub(crate) static_vars: Vec<CompiledClassVar>,
    pub(crate) static_ctor: Option<FuncCodeId>,
    pub(crate) static_methods: Vec<(Wtf8String, FuncCodeId)>,
    pub(crate) static_final_method_names: HashSet<Wtf8String>,
    pub(crate) static_helpers: Vec<(Wtf8String, FuncCodeId, u32)>,
    /// Optional fixed `(class_iota, metaclass_iota)` from a system module's
    /// `IotaPlan`.
    pub(crate) iota_override: Option<(i64, i64)>,
}

impl ClassCode {
    fn placeholder() -> Self {
        Self {
            name: None,
            is_final: false,
            superclass: ExprId(0),
            superclass_span: Span::default(),
            span: Span::default(),
            capture_specs: Vec::new(),
            self_capture_slot: None,
            level_slot_count: 0,
            this_slot: 0,
            class_slot: 0,
            vars: Vec::new(),
            ctor: FuncCodeId(0),
            ctor_span: Span::default(),
            ctor_is_default_pass: false,
            ctor_is_simple_zero_arg: false,
            methods: Vec::new(),
            final_method_names: HashSet::new(),
            helpers: Vec::new(),
            has_statics: false,
            static_level_slot_count: 0,
            static_this_slot: 0,
            static_class_slot: 0,
            static_vars: Vec::new(),
            static_ctor: None,
            static_methods: Vec::new(),
            static_final_method_names: HashSet::new(),
            static_helpers: Vec::new(),
            iota_override: None,
        }
    }
}

/// One definition inside a mixed `fn`/`class` run ([`CompiledStmt::DefRun`]).
#[derive(Clone, Copy, Debug)]
pub(crate) enum CompiledDef {
    Fn(FuncCodeId),
    Class(ClassCodeId),
}

/// How a [`CompiledStmt::MemberGuard`] acts after evaluating its guard.
#[derive(Clone, Debug)]
pub(crate) enum MemberGuardMode {
    /// Store the evaluated guard into a hidden constructor local slot.
    StoreLocal(u32),
    /// Check the already-bound constructor argument in `level.slots[slot]`
    /// (for a guarded `const` instance variable).
    CheckCell { level_slot: u32, check_span: Span },
    /// Install the evaluated guard on the deferred guarded `let` cell in
    /// `level.slots[slot]`, checking any pending constructor argument if
    /// `check_span` is `Some`.
    InitCell {
        level_slot: u32,
        check_span: Option<Span>,
    },
    /// Install a static-member-scoped guard on a static method or static helper
    /// function in the current class part's `StaticLevel` (`arg_idx: None` for
    /// the result guard, `Some(i)` for `arg_guards[i]`).
    StoreStaticGuard {
        is_helper: bool,
        fn_idx: u32,
        arg_idx: Option<u32>,
        optional: bool,
    },
}

/// Which kind of variable an assignment targets (controls `void` error wording).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum MemberVarKind {
    Local,
    Instance,
    Static,
}

/// Where a [`CompiledExpr::StaticRef`] appears lexically (matching JS
/// `ClassRefs.staticRefsOf`).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum StaticRefContext {
    Static,
    Instance,
    Nested,
}

/// Guard-handling mode for a [`CompiledStmt::Assign`].
#[derive(Clone, Debug)]
pub(crate) enum AssignGuardMode {
    /// Standard assignment (uses cell's own guard if present).
    Normal,
    /// Constructor-argument binding into a deferred guarded `let` cell before
    /// its declaration position runs (stores without checking yet).
    PendingGuardedArg,
    /// Guarded `const` instance variable initializer: evaluate `guard` before
    /// RHS, check RHS at `check_span`, then store into cell.
    CheckedConstInit {
        guard: CompiledGuardRef,
        check_span: Span,
    },
    /// Guarded `let` instance variable initializer: evaluate `guard` before
    /// RHS, check RHS at `check_span`, install guard on cell, and store value.
    InitGuardedCell {
        guard: CompiledGuardRef,
        check_span: Span,
    },
    /// Constructor-body assignment to a guarded `const` instance variable:
    /// read pre-evaluated guard from `locals[guard_slot]` and check at
    /// `check_span`.
    SlotChecked { guard_slot: u32, check_span: Span },
}

/// Compiled `=>` block result.
#[derive(Clone, Debug)]
pub(crate) struct CompiledBlockResult {
    pub(crate) optional: bool,
    pub(crate) expr: ExprId,
    pub(crate) expr_span: Span,
}

/// Compiled array item inside [`CompiledExpr::Array`].
#[derive(Clone, Debug)]
pub(crate) enum CompiledArrayItem {
    LitVal(RuntimeValue),
    LitHoles(usize),
    Expr {
        expr: ExprId,
        span: Span,
    },
    Optional {
        expr: ExprId,
    },
    HoleRun {
        count: ExprId,
        count_span: Span,
        span: Span,
    },
    Spread {
        expr: ExprId,
        expr_span: Span,
    },
    IndexedPair {
        index: ExprId,
        index_span: Span,
        value: ExprId,
        value_span: Span,
    },
    IndexedOpt {
        index: ExprId,
        index_span: Span,
        value: ExprId,
    },
    IndexedHole {
        index: ExprId,
        index_span: Span,
    },
}

/// Desugared array stretch step kind (preserving exact JS desugaring spans).
#[derive(Clone, Debug)]
pub(crate) enum ArrayStepKind {
    Literal,
    Elements,
    InitialHoleRun { hole_span: Span },
    Concat,
    Pairs,
    Holes,
    Opt,
}

/// One desugared step in a compiled array literal.
#[derive(Clone, Debug)]
pub(crate) struct ArrayStep {
    pub(crate) kind: ArrayStepKind,
    pub(crate) start: usize,
    pub(crate) end: usize,
    pub(crate) call_span: Span,
}

/// Compiled record key.
#[derive(Clone, Debug)]
pub(crate) enum CompiledRecordKey {
    Static(Wtf8String),
    Computed { expr: ExprId, span: Span },
}

/// Compiled record value.
#[derive(Clone, Debug)]
pub(crate) enum CompiledRecordValue {
    Lit(RuntimeValue),
    Expr { expr: ExprId, span: Span },
    Optional { expr: ExprId },
    Delete,
}

/// Compiled record entry.
#[derive(Clone, Debug)]
pub(crate) enum CompiledRecordEntry {
    Pair {
        key: CompiledRecordKey,
        value: CompiledRecordValue,
        span: Span,
    },
    Spread {
        expr: ExprId,
        expr_span: Span,
    },
}

/// Desugared record stretch step kind.
#[derive(Clone, Copy, Debug)]
pub(crate) enum RecordStepKind {
    Literal,
    Pairs { method_name: &'static str },
    Removals,
    Opt,
    Overlay,
}

/// Compiled template hole inside [`CompiledExpr::Template`].
#[derive(Clone, Debug)]
pub(crate) struct CompiledTemplateHole {
    pub(crate) name: Option<Wtf8String>,
    pub(crate) value: ExprId,
    pub(crate) optional: bool,
    pub(crate) value_span: Span,
    pub(crate) keywords: Vec<CompiledCallArg>,
    pub(crate) span: Span,
}

/// One desugared step in a compiled record literal.
#[derive(Clone, Debug)]
pub(crate) struct RecordStep {
    pub(crate) kind: RecordStepKind,
    pub(crate) start: usize,
    pub(crate) end: usize,
    pub(crate) call_span: Span,
}

/// Compiled pickle tag.
#[derive(Clone, Debug)]
pub(crate) enum CompiledPickleTag {
    Static(Wtf8String),
    Computed { expr: ExprId, span: Span },
}

/// Compiled message literal name.
#[derive(Clone, Debug)]
pub(crate) enum CompiledMessageName {
    Static(Wtf8String),
    Computed { expr: ExprId, span: Span },
}

/// Desugared step kind for a call's keyword arguments (matching
/// `LanguageValueParser.#recordNodeOf`).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum KwStepKind {
    Literal,
    Pairs { method_name: &'static str },
    Opt,
    Overlay,
}

/// One desugared step in a call's keyword arguments, indexing into
/// `CompiledExpr::{Call, MethodCall, MessageLiteral}::args`.
#[derive(Clone, Debug)]
pub(crate) struct KwStep {
    pub(crate) kind: KwStepKind,
    pub(crate) start: usize,
    pub(crate) end: usize,
    pub(crate) call_span: Span,
}

/// Compiled call argument.
#[derive(Clone, Debug)]
pub(crate) enum CompiledCallArg {
    Positional {
        expr: ExprId,
        span: Span,
    },
    OptionalPositional {
        expr: ExprId,
        span: Span,
    },
    Spread {
        expr: ExprId,
        expr_span: Span,
    },
    Keyword {
        key: CompiledRecordKey,
        value_expr: ExprId,
        value_span: Span,
        optional: bool,
        span: Span,
    },
    KeywordSpread {
        expr: ExprId,
        expr_span: Span,
    },
}

/// Compiled statement inside [`CodeUnit::stmts`].
#[derive(Clone, Debug)]
pub(crate) enum CompiledStmt {
    Placeholder,
    Const {
        slot: u32,
        optional: bool,
        guard: Option<CompiledGuardRef>,
        value: ExprId,
        value_span: Span,
        stmt_span: Span,
    },
    Let {
        slot: u32,
        optional: bool,
        boxed: bool,
        guard: Option<CompiledGuardRef>,
        value: Option<ExprId>,
        value_span: Option<Span>,
        stmt_span: Span,
    },
    Assign {
        target: AssignTarget,
        name: Wtf8String,
        name_span: Span,
        optional: bool,
        op: Option<CompoundOp>,
        value: ExprId,
        value_span: Span,
        span: Span,
        /// Whether this assignment targets an instance or static variable
        /// inside its constructor (controls `void` error description).
        member_kind: MemberVarKind,
        guard_mode: AssignGuardMode,
    },
    /// Mutually-recursive group of adjacent function-only statements.
    FuncsRun {
        entries: Vec<(u32, FuncCodeId)>,
    },
    /// Mutually-recursive group containing at least one `class` statement
    /// (3-pass `FuncsExec` with `PendingCells`).
    DefRun {
        entries: Vec<(u32, Wtf8String, CompiledDef)>,
        span: Span,
    },
    /// Text-order member guard evaluation in a class constructor.
    MemberGuard {
        guard: CompiledGuardRef,
        mode: MemberGuardMode,
    },
    Expr(ExprId),
}

/// Compiled keyword entry inside [`CompiledExpr::Throw`].
#[derive(Clone, Debug)]
pub(crate) struct CompiledThrowKeyword {
    pub(crate) key: Wtf8String,
    pub(crate) value: ExprId,
    pub(crate) value_span: Span,
    pub(crate) optional: bool,
}

/// Compiled expression inside [`CodeUnit::exprs`].
#[derive(Clone, Debug)]
pub(crate) enum CompiledExpr {
    Placeholder,
    Literal(ConstIdx),
    Void,
    Var {
        loc: VarLoc,
        name: Wtf8String,
        span: Span,
    },
    Unary {
        op: UnaryOp,
        operand: ExprId,
        span: Span,
    },
    Binary {
        op: BinaryOp,
        left: ExprId,
        left_span: Span,
        right: ExprId,
        right_span: Span,
        span: Span,
    },
    Logical {
        is_and: bool,
        left: ExprId,
        left_span: Span,
        right: ExprId,
        right_span: Span,
    },
    VoidWrangler {
        operands: Vec<ExprId>,
    },
    IsPresent {
        expr: ExprId,
    },
    If {
        test: ExprId,
        test_span: Span,
        then_branch: ExprId,
        else_branch: Option<ExprId>,
        span: Span,
    },
    Block {
        stmts: Vec<StmtId>,
        result: Option<CompiledBlockResult>,
        /// Optional heap breaker binding `(local_slot, binding_name)`, set
        /// only when the block's breaker is observed as a value or captured
        /// across a closure boundary.
        breaker: Option<(u32, Wtf8String)>,
        /// Whether the program refers to the breaker other than to call its
        /// `break`, and so can reach it. If not, it takes no number.
        is_breaker_reachable: bool,
        /// Whether any direct same-frame `LocalBreak` targets this block.
        is_break_target: bool,
        span: Span,
    },
    Loop {
        body: ExprId,
    },
    Try {
        body: ExprId,
        catch_slot: Option<u32>,
        handler: Option<ExprId>,
        finally_block: Option<ExprId>,
    },
    Throw {
        problem: ExprId,
        problem_span: Span,
        keywords: Option<Vec<CompiledThrowKeyword>>,
        span: Span,
    },
    Get {
        target: ExprId,
        name: Wtf8String,
        span: Span,
    },
    MethodCall {
        target: ExprId,
        name: Wtf8String,
        args: Vec<CompiledCallArg>,
        /// True when calling `.break(...)` on a `Var("break ...")` breaker
        /// reference, so `void` reports `"the value of a \`break\` or \`return\`"`.
        is_escape_call: bool,
        kw_steps: Vec<KwStep>,
        args_span: Span,
        span: Span,
    },
    Call {
        target: ExprId,
        args: Vec<CompiledCallArg>,
        kw_steps: Vec<KwStep>,
        args_span: Span,
        span: Span,
    },
    ApplyMessage {
        target: ExprId,
        message: ExprId,
        message_span: Span,
        span: Span,
    },
    Index {
        target: ExprId,
        key: ExprId,
        key_span: Span,
        span: Span,
    },
    Array {
        items: Vec<CompiledArrayItem>,
        steps: Vec<ArrayStep>,
        span: Span,
    },
    Record {
        entries: Vec<CompiledRecordEntry>,
        steps: Vec<RecordStep>,
        span: Span,
    },
    Pickle {
        tag: CompiledPickleTag,
        payload: ExprId,
        payload_span: Span,
        span: Span,
    },
    MessageLiteral {
        name: CompiledMessageName,
        args: Vec<CompiledCallArg>,
        kw_steps: Vec<KwStep>,
        args_span: Span,
        span: Span,
    },
    MakeFn(FuncCodeId),
    MakeClass(ClassCodeId),
    SuperConstruct {
        args: Vec<CompiledCallArg>,
        kw_steps: Vec<KwStep>,
        args_span: Span,
        span: Span,
    },
    SuperGet {
        this_loc: VarLoc,
        class_loc: VarLoc,
        name: Wtf8String,
        span: Span,
    },
    SuperMethodCall {
        this_loc: VarLoc,
        class_loc: VarLoc,
        name: Wtf8String,
        args: Vec<CompiledCallArg>,
        kw_steps: Vec<KwStep>,
        args_span: Span,
        span: Span,
    },
    StaticRef {
        target: ExprId,
        name: Wtf8String,
        stands_in: StaticRefContext,
        this_loc: Option<VarLoc>,
        span: Span,
    },
    Return {
        expr: Option<ExprId>,
        optional: bool,
        expr_span: Option<Span>,
        span: Span,
    },
    LocalBreak {
        target_block: ExprId,
        expr: Option<ExprId>,
        optional: bool,
        expr_span: Option<Span>,
        span: Span,
    },
    Template {
        pieces: Vec<Wtf8String>,
        holes: Vec<CompiledTemplateHole>,
        span: Span,
    },
}

/// Shared immutable compiled unit for one Flan program or REPL entry.
pub(crate) struct CodeUnit {
    pub(crate) source: Rc<SourceEntry>,
    /// `true` for system Flan modules (`src/flan-system/`), whose non-exported
    /// allocations take internal iotas rather than consuming the vat's sequence.
    pub(crate) is_internal: bool,
    pub(crate) const_pool: Vec<RuntimeValue>,
    /// Indices into [`Self::const_pool`] whose values require GC tracing
    /// (functions or runtime containers holding functions).
    pub(crate) gc_const_indices: Vec<u32>,
    pub(crate) exprs: Vec<CompiledExpr>,
    pub(crate) stmts: Vec<CompiledStmt>,
    pub(crate) funcs: Vec<FuncCode>,
    pub(crate) classes: Vec<ClassCode>,
    pub(crate) root_is_single_expr: bool,
    pub(crate) root_expr: Option<ExprId>,
    pub(crate) root_stmts: Vec<StmtId>,
    pub(crate) root_result: Option<CompiledBlockResult>,
    pub(crate) root_frame_size: u32,
    pub(crate) root_top_bindings: Vec<TopLevelBindingSpec>,
}

/// Effective span of an expression as evaluated (`BlockResultExec.span` is the
/// result expression's span for non-optional `=> expr` blocks).
pub(crate) fn exec_span(expr: &Expr) -> &Span {
    match expr {
        Expr::Block {
            result: Some(res), ..
        } if !res.optional => res.expr.span(),
        _ => expr.span(),
    }
}

/// Compiles `program` once into a shared immutable `Rc<CodeUnit>`.
pub(crate) fn compile_program(
    program: &Program,
    source: Rc<SourceEntry>,
    env: &CompileEnv<'_>,
) -> Rc<CodeUnit> {
    let mut compiler = Compiler::new(source, env);
    compiler.compile_root(program);
    compiler.finish()
}

// ---------------------------------------------------------------------------
// Single-pass iterative compiler internals
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
enum PromotableSite {
    LetStmt(StmtId),
    VarExpr(ExprId),
    AssignStmt(StmtId),
}

struct LocalBinding {
    slot: u32,
    is_mutable: bool,
    is_cell: bool,
    promotables: Vec<PromotableSite>,
}

struct BlockBreakerInfo {
    expr_id: ExprId,
    name: Wtf8String,
    slot: u32,
    materialized: bool,
}

struct BlockScope {
    saved_next_slot: u32,
    bindings: HashMap<Wtf8String, LocalBinding>,
    breaker: Option<BlockBreakerInfo>,
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum BoundaryKind {
    Normal,
    ClassOuter,
    InstanceLevel,
    StaticLevel,
    ClassMemberFn,
}

#[derive(Clone, Copy)]
enum CaptureOrigin {
    Local(u32),
    Capture(u32),
    ClassCapture(u32),
    LevelSlot(u32),
}

struct Boundary {
    kind: BoundaryKind,
    next_slot: u32,
    max_slot: u32,
    block_stack: Vec<BlockScope>,
    captures: Vec<CaptureSpec>,
    capture_map: HashMap<Wtf8String, (u32, bool)>, // name -> (cap_idx, is_cell)
    self_name: Option<Wtf8String>,
    self_capture_slot: Option<u32>,
    has_return_breaker: bool,
    return_breaker_pre_slot: Option<u32>,
    return_breaker_used: bool,
    /// When compiling a constructor's body, instance or static variable names
    /// that report `"the value of an instance/static variable"` on `void`.
    ctor_ivar_names: Option<HashSet<Wtf8String>>,
    ctor_member_kind: MemberVarKind,
    /// When compiling a constructor's body with guarded `const` members, maps
    /// each such member name to `(hidden_local_guard_slot, guard_span)`.
    ctor_body_guard_slots: HashMap<Wtf8String, (u32, Span)>,
    /// On `BoundaryKind::ClassOuter`, `(own_name, name_hidden)` for resolving
    /// `Expr::StaticRef` context (`Static` / `Instance` / `Nested`).
    class_own_name: Option<(Wtf8String, bool)>,
    is_return_breaker_reachable: bool,
}

impl Boundary {
    fn new(self_name: Option<Wtf8String>) -> Self {
        Self::with_kind(BoundaryKind::Normal, self_name)
    }

    fn with_kind(kind: BoundaryKind, self_name: Option<Wtf8String>) -> Self {
        Self {
            kind,
            next_slot: 0,
            max_slot: 0,
            block_stack: vec![BlockScope {
                saved_next_slot: 0,
                bindings: HashMap::new(),
                breaker: None,
            }],
            captures: Vec::new(),
            capture_map: HashMap::new(),
            self_name,
            self_capture_slot: None,
            has_return_breaker: false,
            return_breaker_pre_slot: None,
            return_breaker_used: false,
            ctor_ivar_names: None,
            ctor_member_kind: MemberVarKind::Local,
            ctor_body_guard_slots: HashMap::new(),
            class_own_name: None,
            is_return_breaker_reachable: false,
        }
    }

    fn alloc_slot(&mut self) -> u32 {
        let slot = self.next_slot;
        self.next_slot += 1;
        if self.next_slot > self.max_slot {
            self.max_slot = self.next_slot;
        }
        slot
    }

    fn push_block(&mut self, breaker_spec: Option<(ExprId, Wtf8String)>) {
        let saved_next_slot = self.next_slot;
        let breaker = breaker_spec.map(|(expr_id, name)| {
            let slot = self.alloc_slot();
            BlockBreakerInfo {
                expr_id,
                name,
                slot,
                materialized: false,
            }
        });
        self.block_stack.push(BlockScope {
            saved_next_slot,
            bindings: HashMap::new(),
            breaker,
        });
    }

    fn pop_block(&mut self) -> Option<BlockScope> {
        let scope = self.block_stack.pop()?;
        self.next_slot = scope.saved_next_slot;
        Some(scope)
    }

    fn insert_binding(&mut self, name: Wtf8String, binding: LocalBinding) -> bool {
        self.block_stack
            .last_mut()
            .expect("boundary has at least one block scope")
            .bindings
            .insert(name, binding)
            .is_none()
    }

    fn lookup_local_mut(&mut self, name: &Wtf8String) -> Option<&mut LocalBinding> {
        for scope in self.block_stack.iter_mut().rev() {
            if let Some(binding) = scope.bindings.get_mut(name) {
                return Some(binding);
            }
            // If this scope binds a breaker of `name`, stop searching outer
            // scopes so the breaker shadows any outer variable of the same name.
            if scope.breaker.as_ref().is_some_and(|b| &b.name == name) {
                return None;
            }
        }
        None
    }

    /// Searches this boundary's block stack innermost-out for either a regular
    /// local binding or a block breaker matching `name`.
    fn lookup_local_or_breaker(
        &mut self,
        name: &Wtf8String,
    ) -> Option<Result<&mut LocalBinding, &mut BlockBreakerInfo>> {
        for scope in self.block_stack.iter_mut().rev() {
            if let Some(binding) = scope.bindings.get_mut(name) {
                return Some(Ok(binding));
            }
            if let Some(ref mut brk) = scope.breaker
                && &brk.name == name
            {
                return Some(Err(brk));
            }
        }
        None
    }
}

enum ResolvedOuter {
    Const(Option<ConstIdx>),
    TopLevelCell(CellId),
    Unbound,
}

struct StaticMemberGuardSpec<'a> {
    guard: &'a GuardRef,
    is_helper: bool,
    fn_idx: u32,
    arg_idx: Option<u32>,
    optional: bool,
}

enum CompileFnKind<'a> {
    Normal {
        is_standalone: bool,
    },
    ClassCtor {
        class_def: &'a ClassDef,
    },
    ClassMethod,
    ClassHelper,
    StaticCtor {
        class_def: &'a ClassDef,
        static_member_guards: Vec<StaticMemberGuardSpec<'a>>,
    },
    StaticMethod {
        static_member_names: Rc<HashSet<Wtf8String>>,
    },
    StaticHelper {
        static_member_names: Rc<HashSet<Wtf8String>>,
    },
}

enum CompileWork<'a> {
    Expr {
        ast: &'a Expr,
        target_id: ExprId,
    },
    Stmt {
        ast: &'a Statement,
        target_id: StmtId,
    },
    FnRun {
        run: &'a [Statement],
        target_id: StmtId,
    },
    CompileFn {
        fn_def: &'a FnDef,
        func_code_id: FuncCodeId,
        kind: CompileFnKind<'a>,
    },
    FinishFn {
        func_code_id: FuncCodeId,
    },
    CompileClass {
        class_def: &'a ClassDef,
        class_code_id: ClassCodeId,
        is_standalone: bool,
    },
    CompileClassBody {
        class_def: &'a ClassDef,
        class_code_id: ClassCodeId,
        is_standalone: bool,
        super_id: ExprId,
    },
    CompileClassStatics {
        class_def: &'a ClassDef,
        class_code_id: ClassCodeId,
    },
    FinishClass {
        class_code_id: ClassCodeId,
        has_statics: bool,
    },
    PushBlockScope(Option<(ExprId, Wtf8String)>),
    PopBlockScope,
    BindCatch {
        name: Wtf8String,
        slot: u32,
    },
    BindConst {
        name: Wtf8String,
        slot: u32,
        is_top_level_repl: bool,
    },
    BindLet {
        name: Wtf8String,
        slot: u32,
        optional: bool,
        is_cell: bool,
        let_stmt_id: StmtId,
        is_top_level_repl: bool,
    },
}

struct Compiler<'a> {
    source: Rc<SourceEntry>,
    env: &'a CompileEnv<'a>,
    const_pool: Vec<RuntimeValue>,
    gc_const_indices: Vec<u32>,
    exprs: Vec<CompiledExpr>,
    stmts: Vec<CompiledStmt>,
    funcs: Vec<FuncCode>,
    classes: Vec<ClassCode>,
    boundaries: Vec<Boundary>,
    /// Reference count of active local/breaker/`self_name` bindings across all
    /// open boundaries, letting `resolve_in_boundary` skip boundary scans in
    /// O(1) for prelude and external names.
    bound_names: HashMap<Wtf8String, usize>,
    /// The references, not compiled yet, which are targets of calls of `break`.
    break_targets: HashSet<ExprId>,
    root_is_single_expr: bool,
    root_expr: Option<ExprId>,
    root_stmts: Vec<StmtId>,
    root_result: Option<CompiledBlockResult>,
    root_top_bindings: Vec<TopLevelBindingSpec>,
    func_iota_overrides: Vec<(FuncCodeId, i64)>,
    class_iota_overrides: Vec<(ClassCodeId, (i64, i64))>,
}

impl<'a> Compiler<'a> {
    fn new(source: Rc<SourceEntry>, env: &'a CompileEnv<'a>) -> Self {
        Self {
            source,
            env,
            const_pool: Vec::new(),
            gc_const_indices: Vec::new(),
            exprs: Vec::new(),
            stmts: Vec::new(),
            funcs: Vec::new(),
            classes: Vec::new(),
            boundaries: vec![Boundary::new(None)],
            bound_names: HashMap::new(),
            break_targets: HashSet::new(),
            root_is_single_expr: false,
            root_expr: None,
            root_stmts: Vec::new(),
            root_result: None,
            root_top_bindings: Vec::new(),
            func_iota_overrides: Vec::new(),
            class_iota_overrides: Vec::new(),
        }
    }

    fn finish(mut self) -> Rc<CodeUnit> {
        let root_boundary = self.boundaries.pop().expect("root boundary present");
        for (fid, id) in self.func_iota_overrides {
            self.funcs[fid.0 as usize].iota_override = Some(id);
        }
        for (cid, ids) in self.class_iota_overrides {
            self.classes[cid.0 as usize].iota_override = Some(ids);
        }
        Rc::new(CodeUnit {
            source: self.source,
            is_internal: self.env.module_iota_source.is_some(),
            const_pool: self.const_pool,
            gc_const_indices: self.gc_const_indices,
            exprs: self.exprs,
            stmts: self.stmts,
            funcs: self.funcs,
            classes: self.classes,
            root_is_single_expr: self.root_is_single_expr,
            root_expr: self.root_expr,
            root_stmts: self.root_stmts,
            root_result: self.root_result,
            root_frame_size: root_boundary.max_slot,
            root_top_bindings: self.root_top_bindings,
        })
    }

    fn intern_const(&mut self, val: RuntimeValue) -> ConstIdx {
        let idx = u32::try_from(self.const_pool.len()).expect("const pool fits in u32");
        if val.needs_gc_trace() {
            self.gc_const_indices.push(idx);
        }
        self.const_pool.push(val);
        ConstIdx(idx)
    }

    fn reserve_expr(&mut self) -> ExprId {
        let id = u32::try_from(self.exprs.len()).expect("expr arena fits in u32");
        self.exprs.push(CompiledExpr::Placeholder);
        ExprId(id)
    }

    fn reserve_stmt(&mut self) -> StmtId {
        let id = u32::try_from(self.stmts.len()).expect("stmt arena fits in u32");
        self.stmts.push(CompiledStmt::Placeholder);
        StmtId(id)
    }

    fn reserve_func(&mut self) -> FuncCodeId {
        let id = u32::try_from(self.funcs.len()).expect("func arena fits in u32");
        self.funcs.push(FuncCode::placeholder());
        FuncCodeId(id)
    }

    fn reserve_class(&mut self) -> ClassCodeId {
        let id = u32::try_from(self.classes.len()).expect("class arena fits in u32");
        self.classes.push(ClassCode::placeholder());
        ClassCodeId(id)
    }

    #[inline]
    fn note_bound(&mut self, name: &Wtf8String) {
        *self.bound_names.entry(name.clone()).or_insert(0) += 1;
    }

    #[inline]
    fn unnote_bound(&mut self, name: &Wtf8String) {
        if let Some(c) = self.bound_names.get_mut(name) {
            if *c <= 1 {
                self.bound_names.remove(name);
            } else {
                *c -= 1;
            }
        }
    }

    fn push_boundary(&mut self, b: Boundary) {
        if let Some(ref sn) = b.self_name {
            self.note_bound(sn);
        }
        self.boundaries.push(b);
    }

    fn pop_boundary(&mut self) -> Boundary {
        let b = self.boundaries.pop().expect("balanced boundary stack");
        if let Some(ref sn) = b.self_name {
            self.unnote_bound(sn);
        }
        for scope in &b.block_stack {
            for k in scope.bindings.keys() {
                self.unnote_bound(k);
            }
            if let Some(ref brk) = scope.breaker {
                self.unnote_bound(&brk.name);
            }
        }
        b
    }

    fn push_block(&mut self, breaker_spec: Option<(ExprId, Wtf8String)>) {
        if let Some((_, ref bname)) = breaker_spec {
            self.note_bound(bname);
        }
        self.boundaries
            .last_mut()
            .expect("active boundary")
            .push_block(breaker_spec);
    }

    fn pop_block(&mut self) {
        if let Some(scope) = self
            .boundaries
            .last_mut()
            .expect("active boundary")
            .pop_block()
        {
            for k in scope.bindings.keys() {
                self.unnote_bound(k);
            }
            if let Some(ref brk) = scope.breaker {
                self.unnote_bound(&brk.name);
            }
        }
    }

    fn insert_binding(&mut self, name: Wtf8String, binding: LocalBinding) {
        let is_new = self
            .boundaries
            .last_mut()
            .expect("active boundary")
            .insert_binding(name.clone(), binding);
        if is_new {
            self.note_bound(&name);
        }
    }

    fn is_top_level_scope(&self) -> bool {
        self.boundaries.len() == 1 && self.boundaries[0].block_stack.len() == 1
    }

    fn is_top_level_repl_scope(&self) -> bool {
        self.env.is_repl && self.is_top_level_scope()
    }

    fn note_module_func_iota(&mut self, name: &Wtf8String, fid: FuncCodeId) {
        if let (Some(src), Some(exports)) = (self.env.module_iota_source, self.env.module_exports)
            && self.is_top_level_scope()
            && exports.contains(name)
            && let Some(n) = name.as_str()
        {
            let unique = format!("{src}.{n}");
            let id = system_iotas::try_id_of(&unique).unwrap_or(system_iotas::INTERNAL_ID);
            self.func_iota_overrides.push((fid, id));
        }
    }

    fn note_module_class_iota(&mut self, name: &Wtf8String, cid: ClassCodeId) {
        if let (Some(src), Some(exports)) = (self.env.module_iota_source, self.env.module_exports)
            && self.is_top_level_scope()
            && exports.contains(name)
            && let Some(n) = name.as_str()
        {
            let unique = format!("{src}.{n}");
            let cls_id = system_iotas::try_id_of(&unique).unwrap_or(system_iotas::INTERNAL_ID);
            let meta_id = system_iotas::try_id_of(&format!("{unique}.class"))
                .unwrap_or(system_iotas::INTERNAL_ID);
            self.class_iota_overrides.push((cid, (cls_id, meta_id)));
        }
    }

    fn promote_binding_at(&mut self, boundary_idx: usize, name: &Wtf8String) {
        let binding = self.boundaries[boundary_idx]
            .lookup_local_mut(name)
            .expect("promoted binding exists");
        if binding.is_cell {
            return;
        }
        binding.is_cell = true;
        let slot = binding.slot;
        let sites = std::mem::take(&mut binding.promotables);
        for site in sites {
            match site {
                PromotableSite::LetStmt(sid) => {
                    if let CompiledStmt::Let { boxed, .. } = &mut self.stmts[sid.0 as usize] {
                        *boxed = true;
                    }
                }
                PromotableSite::VarExpr(eid) => {
                    if let CompiledExpr::Var { loc, .. } = &mut self.exprs[eid.0 as usize] {
                        *loc = VarLoc::LocalCell(slot);
                    }
                }
                PromotableSite::AssignStmt(sid) => {
                    if let CompiledStmt::Assign { target, .. } = &mut self.stmts[sid.0 as usize] {
                        *target = AssignTarget::LocalCell(slot);
                    }
                }
            }
        }
    }

    /// Resolves `name` in the external environment (prior REPL top-level,
    /// prelude, grants, automatic `_`).
    fn resolve_external(&mut self, name: &Wtf8String) -> ResolvedOuter {
        if let Some(v) = self.env.imports.get(name) {
            return ResolvedOuter::Const(Some(self.intern_const(v.clone())));
        }
        if self.env.is_repl
            && let Some(entry) = self.env.top_level.get(name)
        {
            return match &entry.slot {
                TopLevelSlot::Val(Some(v)) => {
                    ResolvedOuter::Const(Some(self.intern_const(v.clone())))
                }
                TopLevelSlot::Val(None) => ResolvedOuter::Const(None),
                TopLevelSlot::Cell(cid) => ResolvedOuter::TopLevelCell(*cid),
            };
        }
        if let Some(v) = self.env.prelude.get(name) {
            return ResolvedOuter::Const(Some(self.intern_const(v.clone())));
        }
        if let Some(v) = self.env.grants.get(name) {
            return ResolvedOuter::Const(Some(self.intern_const(v.clone())));
        }
        if self.env.is_repl && self.env.auto_last_value && name.as_str() == Some("_") {
            let cidx = self.env.last_value.map(|v| self.intern_const(v.clone()));
            return ResolvedOuter::Const(cidx);
        }
        ResolvedOuter::Unbound
    }

    fn materialize_block_breaker(&mut self, expr_id: ExprId, slot: u32, name: Wtf8String) {
        if let CompiledExpr::Block { breaker, .. } = &mut self.exprs[expr_id.0 as usize] {
            *breaker = Some((slot, name));
        }
    }

    /// Notes that the program refers to `name` other than to call its `break`,
    /// if `name` is that of a breaker in scope: of a block, or of a function's
    /// `return`.
    fn note_reachable_breaker(&mut self, name: &Wtf8String) {
        for b in (0..self.boundaries.len()).rev() {
            let boundary = &mut self.boundaries[b];
            match boundary.lookup_local_or_breaker(name) {
                Some(Ok(_)) => return,
                Some(Err(brk)) => {
                    let expr_id = brk.expr_id;
                    if let CompiledExpr::Block {
                        is_breaker_reachable,
                        ..
                    } = &mut self.exprs[expr_id.0 as usize]
                    {
                        *is_breaker_reachable = true;
                    }
                    return;
                }
                None => {}
            }
            if boundary.self_name.as_ref().is_some_and(|sn| sn == name) {
                return;
            }
            if name.as_str() == Some("break return") && boundary.has_return_breaker {
                boundary.is_return_breaker_reachable = true;
                return;
            }
        }
    }

    /// Resolves `name` from boundary `start_idx` outward, threading flat
    /// captures through intervening closure boundaries and promoting captured
    /// local `let` variables to cells.
    fn resolve_in_boundary(
        &mut self,
        start_idx: usize,
        name: &Wtf8String,
        site_for_current: Option<PromotableSite>,
    ) -> VarLoc {
        if name.as_str() != Some("break return") && !self.bound_names.contains_key(name) {
            return match self.resolve_external(name) {
                ResolvedOuter::Const(c) => VarLoc::ConstVal(c),
                ResolvedOuter::TopLevelCell(cid) => VarLoc::TopLevelCell(cid),
                ResolvedOuter::Unbound => VarLoc::Unbound,
            };
        }
        // 1. Check local scopes and block breakers in `start_idx`.
        let start_kind = self.boundaries[start_idx].kind;
        if let Some(found) = self.boundaries[start_idx].lookup_local_or_breaker(name) {
            match found {
                Ok(binding) => {
                    let slot = binding.slot;
                    if binding.is_cell {
                        return match start_kind {
                            BoundaryKind::InstanceLevel | BoundaryKind::StaticLevel => {
                                VarLoc::LevelCell(slot)
                            }
                            _ => VarLoc::LocalCell(slot),
                        };
                    }
                    if binding.is_mutable
                        && let Some(site) = site_for_current
                    {
                        binding.promotables.push(site);
                    }
                    return match start_kind {
                        BoundaryKind::InstanceLevel | BoundaryKind::StaticLevel => {
                            VarLoc::LevelVal(slot)
                        }
                        _ => VarLoc::LocalVal(slot),
                    };
                }
                Err(brk) => {
                    let slot = brk.slot;
                    let expr_id = brk.expr_id;
                    let bname = brk.name.clone();
                    let need_patch = !brk.materialized;
                    brk.materialized = true;
                    if need_patch {
                        self.materialize_block_breaker(expr_id, slot, bname);
                    }
                    return VarLoc::LocalVal(slot);
                }
            }
        }

        // 2. Check existing captures or lazy standalone self-name in `start_idx`.
        if let Some(&(cap_idx, is_cell)) = self.boundaries[start_idx].capture_map.get(name) {
            return match (start_kind, is_cell) {
                (BoundaryKind::ClassOuter, true) => VarLoc::ClassCaptureCell(cap_idx),
                (BoundaryKind::ClassOuter, false) => VarLoc::ClassCaptureVal(cap_idx),
                (_, true) => VarLoc::CaptureCell(cap_idx),
                (_, false) => VarLoc::CaptureVal(cap_idx),
            };
        }
        if self.boundaries[start_idx]
            .self_name
            .as_ref()
            .is_some_and(|sn| sn == name)
        {
            let cap_idx = self.ensure_self_capture(start_idx);
            return if start_kind == BoundaryKind::ClassOuter {
                VarLoc::ClassCaptureVal(cap_idx)
            } else {
                VarLoc::CaptureVal(cap_idx)
            };
        }
        if name.as_str() == Some("break return") && self.boundaries[start_idx].has_return_breaker {
            let slot = self.ensure_return_breaker_slot(start_idx);
            return VarLoc::LocalVal(slot);
        }

        // 3. Search outward iteratively across enclosing boundaries.
        let mut found_at: Option<(usize, CaptureOrigin, bool)> = None;
        let mut b = start_idx;
        while b > 0 {
            b -= 1;
            let b_kind = self.boundaries[b].kind;
            if let Some(found) = self.boundaries[b].lookup_local_or_breaker(name) {
                match found {
                    Ok(binding) => {
                        let slot = binding.slot;
                        let is_mutable = binding.is_mutable;
                        let is_cell = binding.is_cell;
                        if is_mutable && !is_cell {
                            self.promote_binding_at(b, name);
                        }
                        let origin = if matches!(
                            b_kind,
                            BoundaryKind::InstanceLevel | BoundaryKind::StaticLevel
                        ) {
                            CaptureOrigin::LevelSlot(slot)
                        } else {
                            CaptureOrigin::Local(slot)
                        };
                        found_at = Some((b, origin, is_mutable || is_cell));
                    }
                    Err(brk) => {
                        let slot = brk.slot;
                        let expr_id = brk.expr_id;
                        let bname = brk.name.clone();
                        let need_patch = !brk.materialized;
                        brk.materialized = true;
                        if need_patch {
                            self.materialize_block_breaker(expr_id, slot, bname);
                        }
                        found_at = Some((b, CaptureOrigin::Local(slot), false));
                    }
                }
                break;
            }
            if let Some(&(cap_idx, is_cell)) = self.boundaries[b].capture_map.get(name) {
                let origin = if b_kind == BoundaryKind::ClassOuter {
                    CaptureOrigin::ClassCapture(cap_idx)
                } else {
                    CaptureOrigin::Capture(cap_idx)
                };
                found_at = Some((b, origin, is_cell));
                break;
            }
            if self.boundaries[b]
                .self_name
                .as_ref()
                .is_some_and(|sn| sn == name)
            {
                let cap_idx = self.ensure_self_capture(b);
                let origin = if b_kind == BoundaryKind::ClassOuter {
                    CaptureOrigin::ClassCapture(cap_idx)
                } else {
                    CaptureOrigin::Capture(cap_idx)
                };
                found_at = Some((b, origin, false));
                break;
            }
            if name.as_str() == Some("break return") && self.boundaries[b].has_return_breaker {
                let slot = self.ensure_return_breaker_slot(b);
                found_at = Some((b, CaptureOrigin::Local(slot), false));
                break;
            }
        }

        let Some((origin_b, mut cur_origin, is_cell)) = found_at else {
            return match self.resolve_external(name) {
                ResolvedOuter::Const(c) => VarLoc::ConstVal(c),
                ResolvedOuter::TopLevelCell(cid) => VarLoc::TopLevelCell(cid),
                ResolvedOuter::Unbound => VarLoc::Unbound,
            };
        };

        // Thread flat capture specs forward from `origin_b + 1` to `start_idx`.
        // `InstanceLevel` and `ClassMemberFn` pass class/level captures straight
        // through without allocating per-object or per-call capture arrays.
        for boundary in &mut self.boundaries[(origin_b + 1)..=start_idx] {
            match boundary.kind {
                BoundaryKind::InstanceLevel
                | BoundaryKind::StaticLevel
                | BoundaryKind::ClassMemberFn => {}
                BoundaryKind::Normal | BoundaryKind::ClassOuter => {
                    let spec = match cur_origin {
                        CaptureOrigin::Local(s) => CaptureSpec::FromLocal(s),
                        CaptureOrigin::Capture(c) => CaptureSpec::FromCapture(c),
                        CaptureOrigin::ClassCapture(c) => CaptureSpec::FromClassCapture(c),
                        CaptureOrigin::LevelSlot(s) => CaptureSpec::FromLevelSlot(s),
                    };
                    let cap_idx = u32::try_from(boundary.captures.len())
                        .expect("closure captures fit in u32");
                    boundary.captures.push(spec);
                    boundary
                        .capture_map
                        .insert(name.clone(), (cap_idx, is_cell));
                    cur_origin = if boundary.kind == BoundaryKind::ClassOuter {
                        CaptureOrigin::ClassCapture(cap_idx)
                    } else {
                        CaptureOrigin::Capture(cap_idx)
                    };
                }
            }
        }

        match (cur_origin, is_cell) {
            (CaptureOrigin::Capture(c), true) => VarLoc::CaptureCell(c),
            (CaptureOrigin::Capture(c), false) => VarLoc::CaptureVal(c),
            (CaptureOrigin::ClassCapture(c), true) => VarLoc::ClassCaptureCell(c),
            (CaptureOrigin::ClassCapture(c), false) => VarLoc::ClassCaptureVal(c),
            (CaptureOrigin::LevelSlot(s), true) => VarLoc::LevelCell(s),
            (CaptureOrigin::LevelSlot(s), false) => VarLoc::LevelVal(s),
            (CaptureOrigin::Local(s), true) => VarLoc::LocalCell(s),
            (CaptureOrigin::Local(s), false) => VarLoc::LocalVal(s),
        }
    }

    fn ensure_self_capture(&mut self, boundary_idx: usize) -> u32 {
        let boundary = &mut self.boundaries[boundary_idx];
        if let Some(slot) = boundary.self_capture_slot {
            return slot;
        }
        let cap_idx = u32::try_from(boundary.captures.len()).expect("closure captures fit in u32");
        boundary.captures.push(CaptureSpec::SelfRef);
        boundary.self_capture_slot = Some(cap_idx);
        if let Some(ref sn) = boundary.self_name {
            boundary.capture_map.insert(sn.clone(), (cap_idx, false));
        }
        cap_idx
    }

    fn ensure_return_breaker_slot(&mut self, boundary_idx: usize) -> u32 {
        let boundary = &mut self.boundaries[boundary_idx];
        boundary.return_breaker_used = true;
        boundary
            .return_breaker_pre_slot
            .expect("function boundary pre-allocated return breaker slot")
    }

    fn resolve_var(&mut self, name: &Wtf8String, expr_id: ExprId) -> VarLoc {
        let top = self.boundaries.len() - 1;
        self.resolve_in_boundary(top, name, Some(PromotableSite::VarExpr(expr_id)))
    }

    fn resolve_guard(&mut self, g: &GuardRef) -> CompiledGuardRef {
        let top = self.boundaries.len() - 1;
        self.resolve_guard_in(top, g)
    }

    fn resolve_guard_in(&mut self, boundary_idx: usize, g: &GuardRef) -> CompiledGuardRef {
        let loc = self.resolve_in_boundary(boundary_idx, &g.name, None);
        CompiledGuardRef {
            loc,
            name: g.name.clone(),
            span: g.span.clone(),
            is_static_member: false,
        }
    }

    fn resolve_guard_in_with_static(
        &mut self,
        boundary_idx: usize,
        static_member_names: Option<&HashSet<Wtf8String>>,
        g: &GuardRef,
    ) -> CompiledGuardRef {
        if static_member_names.is_some_and(|names| names.contains(&g.name)) {
            return CompiledGuardRef {
                loc: VarLoc::Unbound,
                name: g.name.clone(),
                span: g.span.clone(),
                is_static_member: true,
            };
        }
        self.resolve_guard_in(boundary_idx, g)
    }

    fn static_ref_context(&self, target: &Expr) -> StaticRefContext {
        let Expr::Var { name: tname, .. } = target else {
            return StaticRefContext::Nested;
        };
        let Some(lvl_idx) = self.boundaries.iter().rposition(|b| {
            matches!(
                b.kind,
                BoundaryKind::InstanceLevel | BoundaryKind::StaticLevel
            )
        }) else {
            return StaticRefContext::Nested;
        };
        let side = if self.boundaries[lvl_idx].kind == BoundaryKind::StaticLevel {
            StaticRefContext::Static
        } else {
            StaticRefContext::Instance
        };
        if tname.as_str() == Some("class") {
            return side;
        }
        for b in &self.boundaries[(lvl_idx + 1)..] {
            if b.self_name.as_ref().is_some_and(|sn| sn == tname) {
                return StaticRefContext::Nested;
            }
            for scope in &b.block_stack {
                if scope.bindings.contains_key(tname)
                    || scope.breaker.as_ref().is_some_and(|brk| &brk.name == tname)
                {
                    return StaticRefContext::Nested;
                }
            }
        }
        if lvl_idx > 0
            && let Some((ref own_name, name_hidden)) = self.boundaries[lvl_idx - 1].class_own_name
            && own_name == tname
            && !name_hidden
        {
            return side;
        }
        StaticRefContext::Nested
    }

    fn resolve_assign(&mut self, name: &Wtf8String, stmt_id: StmtId) -> AssignTarget {
        let top = self.boundaries.len() - 1;
        match self.resolve_in_boundary(top, name, Some(PromotableSite::AssignStmt(stmt_id))) {
            VarLoc::TopLevelCell(cid) => AssignTarget::TopLevelCell(cid),
            VarLoc::LocalVal(slot) => AssignTarget::LocalVal(slot),
            VarLoc::LocalCell(slot) => AssignTarget::LocalCell(slot),
            VarLoc::CaptureCell(idx) => AssignTarget::CaptureCell(idx),
            VarLoc::ClassCaptureCell(idx) => AssignTarget::ClassCaptureCell(idx),
            VarLoc::LevelCell(slot) => AssignTarget::LevelCell(slot),
            _ => AssignTarget::Unbound,
        }
    }

    fn compile_stmt_list(
        &mut self,
        stmts: &'a [Statement],
        stack: &mut Vec<CompileWork<'a>>,
    ) -> Vec<StmtId> {
        let mut ranges: Vec<(usize, usize, bool, StmtId)> = Vec::new();
        let mut i = 0;
        while i < stmts.len() {
            let sid = self.reserve_stmt();
            if matches!(stmts[i], Statement::Fn(_) | Statement::Class(_)) {
                let start = i;
                while i < stmts.len() && matches!(stmts[i], Statement::Fn(_) | Statement::Class(_))
                {
                    i += 1;
                }
                ranges.push((start, i, true, sid));
            } else {
                ranges.push((i, i + 1, false, sid));
                i += 1;
            }
        }
        let ids: Vec<StmtId> = ranges.iter().map(|&(_, _, _, sid)| sid).collect();
        for (start, end, is_fn_run, sid) in ranges.into_iter().rev() {
            if is_fn_run {
                stack.push(CompileWork::FnRun {
                    run: &stmts[start..end],
                    target_id: sid,
                });
            } else {
                stack.push(CompileWork::Stmt {
                    ast: &stmts[start],
                    target_id: sid,
                });
            }
        }
        ids
    }

    fn compile_call_args(
        &mut self,
        args: &'a [CallArg],
        args_span: &Span,
        stack: &mut Vec<CompileWork<'a>>,
    ) -> (Vec<CompiledCallArg>, Vec<KwStep>) {
        let has_dynamic = args.iter().any(|arg| match arg {
            CallArg::Positional { .. } => false,
            CallArg::Keyword(kw) => {
                !(matches!(kw.key, RecordKey::Static(_))
                    && matches!(kw.value, KeywordArgValue::Expr(_)))
            }
            _ => true,
        });

        let mut out = Vec::with_capacity(args.len());
        let mut child_exprs: Vec<(&'a Expr, ExprId)> = Vec::new();
        for arg in args {
            match arg {
                CallArg::Positional { expr: e, .. } => {
                    let eid = self.reserve_expr();
                    out.push(CompiledCallArg::Positional {
                        expr: eid,
                        span: exec_span(e).clone(),
                    });
                    child_exprs.push((e, eid));
                }
                CallArg::OptionalPositional { expr: e, span } => {
                    let eid = self.reserve_expr();
                    out.push(CompiledCallArg::OptionalPositional {
                        expr: eid,
                        span: span.clone(),
                    });
                    child_exprs.push((e, eid));
                }
                CallArg::Spread { expr: e, .. } => {
                    let eid = self.reserve_expr();
                    out.push(CompiledCallArg::Spread {
                        expr: eid,
                        expr_span: exec_span(e).clone(),
                    });
                    child_exprs.push((e, eid));
                }
                CallArg::Keyword(kw) => {
                    let key = match &kw.key {
                        RecordKey::Static(s) => CompiledRecordKey::Static(s.clone()),
                        RecordKey::Computed(ke) => {
                            let kid = self.reserve_expr();
                            child_exprs.push((ke, kid));
                            CompiledRecordKey::Computed {
                                expr: kid,
                                span: exec_span(ke).clone(),
                            }
                        }
                    };
                    let (val_expr, optional) = match &kw.value {
                        KeywordArgValue::Expr(ve) => (ve.as_ref(), false),
                        KeywordArgValue::Optional { expr: ve, .. } => (ve.as_ref(), true),
                    };
                    let vid = self.reserve_expr();
                    child_exprs.push((val_expr, vid));
                    out.push(CompiledCallArg::Keyword {
                        key,
                        value_expr: vid,
                        value_span: exec_span(val_expr).clone(),
                        optional,
                        span: kw.span.clone(),
                    });
                }
                CallArg::KeywordSpread { expr: e, .. } => {
                    let eid = self.reserve_expr();
                    out.push(CompiledCallArg::KeywordSpread {
                        expr: eid,
                        expr_span: exec_span(e).clone(),
                    });
                    child_exprs.push((e, eid));
                }
            }
        }

        // In dynamic calls whose positional arguments desugar via
        // `_prot_arrayNodeOf`, adjacent literal positional arguments form one
        // `Literal` array piece and share its span (or `args_span` when every
        // positional argument is a literal).
        if has_dynamic {
            let pos_end = args
                .iter()
                .position(|a| matches!(a, CallArg::Keyword(_) | CallArg::KeywordSpread { .. }))
                .unwrap_or(args.len());
            let mut piece_count = 0usize;
            let mut lit_runs: Vec<(usize, usize, Span)> = Vec::new();
            let mut i = 0usize;
            while i < pos_end {
                if let CallArg::Positional {
                    expr: first_e,
                    span: first_span,
                } = &args[i]
                    && matches!(first_e.as_ref(), Expr::Literal { .. })
                {
                    let start = i;
                    let mut run_span = first_span.clone();
                    i += 1;
                    while i < pos_end {
                        if let CallArg::Positional {
                            expr: next_e,
                            span: next_span,
                        } = &args[i]
                            && matches!(next_e.as_ref(), Expr::Literal { .. })
                        {
                            run_span = span_over(&run_span, next_span);
                            i += 1;
                        } else {
                            break;
                        }
                    }
                    lit_runs.push((start, i, run_span));
                    piece_count += 1;
                } else {
                    piece_count += 1;
                    i += 1;
                }
            }
            for (start, end, run_span) in lit_runs {
                let effective = if piece_count == 1 {
                    args_span.clone()
                } else {
                    run_span
                };
                for item in &mut out[start..end] {
                    if let CompiledCallArg::Positional { span, .. } = item {
                        *span = effective.clone();
                    }
                }
            }
        }

        let kw_steps = plan_kw_steps(args, args_span);

        for (ast, target_id) in child_exprs.into_iter().rev() {
            stack.push(CompileWork::Expr { ast, target_id });
        }
        (out, kw_steps)
    }

    fn compile_root(&mut self, program: &'a Program) {
        let mut stack: Vec<CompileWork<'a>> = Vec::new();
        self.root_is_single_expr = program.is_single_expr;

        if program.is_single_expr {
            if let Some(Statement::Expr(expr)) = program.statements.first() {
                let eid = self.reserve_expr();
                self.root_expr = Some(eid);
                stack.push(CompileWork::Expr {
                    ast: expr,
                    target_id: eid,
                });
            }
        } else {
            if let Some(ref res) = program.result {
                let rid = self.reserve_expr();
                self.root_result = Some(CompiledBlockResult {
                    optional: res.optional,
                    expr: rid,
                    expr_span: res.expr.span().clone(),
                });
                stack.push(CompileWork::Expr {
                    ast: &res.expr,
                    target_id: rid,
                });
            }
            self.root_stmts = self.compile_stmt_list(&program.statements, &mut stack);
        }

        self.drain_work(&mut stack);
    }

    fn drain_work(&mut self, stack: &mut Vec<CompileWork<'a>>) {
        while let Some(work) = stack.pop() {
            match work {
                CompileWork::PushBlockScope(breaker_spec) => {
                    self.push_block(breaker_spec);
                }
                CompileWork::PopBlockScope => {
                    self.pop_block();
                }
                CompileWork::BindCatch { name, slot } => {
                    self.insert_binding(
                        name,
                        LocalBinding {
                            slot,
                            is_mutable: false,
                            is_cell: false,
                            promotables: Vec::new(),
                        },
                    );
                }
                CompileWork::BindConst {
                    name,
                    slot,
                    is_top_level_repl,
                } => {
                    if is_top_level_repl {
                        self.root_top_bindings.push(TopLevelBindingSpec {
                            name: name.clone(),
                            kind: BindingKind::Const,
                            slot,
                            is_cell: false,
                        });
                    }
                    self.insert_binding(
                        name,
                        LocalBinding {
                            slot,
                            is_mutable: false,
                            is_cell: false,
                            promotables: Vec::new(),
                        },
                    );
                }
                CompileWork::BindLet {
                    name,
                    slot,
                    optional,
                    is_cell,
                    let_stmt_id,
                    is_top_level_repl,
                } => {
                    if is_top_level_repl {
                        self.root_top_bindings.push(TopLevelBindingSpec {
                            name: name.clone(),
                            kind: BindingKind::Let { optional },
                            slot,
                            is_cell: true,
                        });
                    }
                    let promotables = if is_cell {
                        Vec::new()
                    } else {
                        vec![PromotableSite::LetStmt(let_stmt_id)]
                    };
                    self.insert_binding(
                        name,
                        LocalBinding {
                            slot,
                            is_mutable: true,
                            is_cell,
                            promotables,
                        },
                    );
                }
                CompileWork::FnRun { run, target_id } => {
                    let is_top_repl = self.is_top_level_repl_scope();
                    let has_classes = run.iter().any(|s| matches!(s, Statement::Class(_)));
                    if !has_classes {
                        let mut entries = Vec::with_capacity(run.len());
                        let mut defs: Vec<(&'a FnDef, FuncCodeId)> = Vec::with_capacity(run.len());
                        for stmt in run {
                            let Statement::Fn(fn_def) = stmt else {
                                unreachable!("function-only FnRun contains only Statement::Fn");
                            };
                            let slot = self
                                .boundaries
                                .last_mut()
                                .expect("active boundary")
                                .alloc_slot();
                            let func_code_id = self.reserve_func();
                            if let Some(ref name) = fn_def.name {
                                self.note_module_func_iota(name, func_code_id);
                                if is_top_repl {
                                    self.root_top_bindings.push(TopLevelBindingSpec {
                                        name: name.clone(),
                                        kind: BindingKind::Function,
                                        slot,
                                        is_cell: false,
                                    });
                                }
                                self.insert_binding(
                                    name.clone(),
                                    LocalBinding {
                                        slot,
                                        is_mutable: false,
                                        is_cell: false,
                                        promotables: Vec::new(),
                                    },
                                );
                            }
                            entries.push((slot, func_code_id));
                            defs.push((fn_def, func_code_id));
                        }
                        self.stmts[target_id.0 as usize] = CompiledStmt::FuncsRun { entries };
                        for (fn_def, func_code_id) in defs.into_iter().rev() {
                            stack.push(CompileWork::CompileFn {
                                fn_def,
                                func_code_id,
                                kind: CompileFnKind::Normal {
                                    is_standalone: false,
                                },
                            });
                        }
                    } else {
                        let mut entries = Vec::with_capacity(run.len());
                        let mut pending_work: Vec<CompileWork<'a>> = Vec::with_capacity(run.len());
                        let first_span = stmt_span(&run[0]);
                        let last_span = stmt_span(&run[run.len() - 1]);
                        let run_span = span_over(first_span, last_span);
                        for stmt in run {
                            let slot = self
                                .boundaries
                                .last_mut()
                                .expect("active boundary")
                                .alloc_slot();
                            match stmt {
                                Statement::Fn(fn_def) => {
                                    let func_code_id = self.reserve_func();
                                    let name = fn_def
                                        .name
                                        .clone()
                                        .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
                                    if let Some(ref fn_name) = fn_def.name {
                                        self.note_module_func_iota(fn_name, func_code_id);
                                    }
                                    if is_top_repl && fn_def.name.is_some() {
                                        self.root_top_bindings.push(TopLevelBindingSpec {
                                            name: name.clone(),
                                            kind: BindingKind::Function,
                                            slot,
                                            is_cell: false,
                                        });
                                    }
                                    if fn_def.name.is_some() {
                                        self.insert_binding(
                                            name.clone(),
                                            LocalBinding {
                                                slot,
                                                is_mutable: false,
                                                is_cell: true,
                                                promotables: Vec::new(),
                                            },
                                        );
                                    }
                                    entries.push((slot, name, CompiledDef::Fn(func_code_id)));
                                    pending_work.push(CompileWork::CompileFn {
                                        fn_def,
                                        func_code_id,
                                        kind: CompileFnKind::Normal {
                                            is_standalone: false,
                                        },
                                    });
                                }
                                Statement::Class(class_def) => {
                                    let class_code_id = self.reserve_class();
                                    let name = class_def.own_name();
                                    if let Some(ref cls_name) = class_def.name {
                                        self.note_module_class_iota(cls_name, class_code_id);
                                    }
                                    if is_top_repl && class_def.name.is_some() {
                                        self.root_top_bindings.push(TopLevelBindingSpec {
                                            name: name.clone(),
                                            kind: BindingKind::Class,
                                            slot,
                                            is_cell: false,
                                        });
                                    }
                                    if class_def.name.is_some() {
                                        self.insert_binding(
                                            name.clone(),
                                            LocalBinding {
                                                slot,
                                                is_mutable: false,
                                                is_cell: true,
                                                promotables: Vec::new(),
                                            },
                                        );
                                    }
                                    entries.push((slot, name, CompiledDef::Class(class_code_id)));
                                    pending_work.push(CompileWork::CompileClass {
                                        class_def,
                                        class_code_id,
                                        is_standalone: false,
                                    });
                                }
                                _ => unreachable!("FnRun contains only Fn and Class"),
                            }
                        }
                        self.stmts[target_id.0 as usize] = CompiledStmt::DefRun {
                            entries,
                            span: run_span,
                        };
                        for w in pending_work.into_iter().rev() {
                            stack.push(w);
                        }
                    }
                }
                CompileWork::CompileFn {
                    fn_def,
                    func_code_id,
                    kind,
                } => {
                    // Resolve argument and result guards in the enclosing boundary
                    // (or `ClassOuter` for class constructors/methods/helpers)
                    // BEFORE pushing the function's own parameter/self scope.
                    let (guard_boundary_idx, static_member_names) = match &kind {
                        CompileFnKind::Normal { .. } => (self.boundaries.len() - 1, None),
                        CompileFnKind::ClassCtor { .. }
                        | CompileFnKind::ClassMethod
                        | CompileFnKind::ClassHelper
                        | CompileFnKind::StaticCtor { .. } => (self.boundaries.len() - 2, None),
                        CompileFnKind::StaticMethod {
                            static_member_names,
                        }
                        | CompileFnKind::StaticHelper {
                            static_member_names,
                        } => (
                            self.boundaries.len() - 2,
                            Some(static_member_names.as_ref()),
                        ),
                    };
                    let mut arg_guards = Vec::new();
                    let mut param_guard_indices: Vec<Option<u32>> =
                        Vec::with_capacity(fn_def.params.len());
                    for p in &fn_def.params {
                        if let Some(ref g) = p.guard {
                            let gidx = u32::try_from(arg_guards.len())
                                .expect("arg guard count fits in u32");
                            arg_guards.push(self.resolve_guard_in_with_static(
                                guard_boundary_idx,
                                static_member_names,
                                g,
                            ));
                            param_guard_indices.push(Some(gidx));
                        } else {
                            param_guard_indices.push(None);
                        }
                    }
                    let result_guard = match &fn_def.result_guard {
                        Some(ResultGuard::Guard(g)) => Some(CompiledResultGuard {
                            guard: self.resolve_guard_in_with_static(
                                guard_boundary_idx,
                                static_member_names,
                                g,
                            ),
                            optional: false,
                        }),
                        Some(ResultGuard::Optional { guard: g, .. }) => Some(CompiledResultGuard {
                            guard: self.resolve_guard_in_with_static(
                                guard_boundary_idx,
                                static_member_names,
                                g,
                            ),
                            optional: true,
                        }),
                        Some(ResultGuard::Void(_)) | None => None,
                    };

                    // Push the function's own boundary.
                    let (boundary_kind, self_name) = match &kind {
                        CompileFnKind::Normal { is_standalone } => {
                            let sn = if *is_standalone {
                                Some(
                                    fn_def
                                        .name
                                        .clone()
                                        .unwrap_or_else(|| Wtf8String::from("(anonymous)")),
                                )
                            } else {
                                None
                            };
                            (BoundaryKind::Normal, sn)
                        }
                        CompileFnKind::ClassHelper | CompileFnKind::StaticHelper { .. } => {
                            (BoundaryKind::Normal, None)
                        }
                        CompileFnKind::ClassCtor { .. }
                        | CompileFnKind::ClassMethod
                        | CompileFnKind::StaticCtor { .. }
                        | CompileFnKind::StaticMethod { .. } => (BoundaryKind::ClassMemberFn, None),
                    };
                    self.push_boundary(Boundary::with_kind(boundary_kind, self_name));

                    let mut required_slots = Vec::new();
                    let mut opt_slots = Vec::new();
                    let mut has_rest = false;
                    let mut rest_slot = None;
                    let mut keywords = Vec::new();
                    let mut has_keyword_rest = false;
                    let mut keyword_rest_slot = None;
                    let mut arg_guard_checks = Vec::new();

                    for (p, gidx_opt) in fn_def.params.iter().zip(param_guard_indices) {
                        let slot = if let Some(ref pname) = p.name {
                            let s = self
                                .boundaries
                                .last_mut()
                                .expect("fn boundary")
                                .alloc_slot();
                            self.insert_binding(
                                pname.clone(),
                                LocalBinding {
                                    slot: s,
                                    is_mutable: false,
                                    is_cell: false,
                                    promotables: Vec::new(),
                                },
                            );
                            Some(s)
                        } else if gidx_opt.is_some() {
                            // Guarded placeholder needs a temporary local slot for
                            // argument guard checking, without binding any name.
                            Some(
                                self.boundaries
                                    .last_mut()
                                    .expect("fn boundary")
                                    .alloc_slot(),
                            )
                        } else {
                            None
                        };

                        if let Some(guard_idx) = gidx_opt {
                            arg_guard_checks.push(ArgGuardCheckSpec {
                                slot: slot.expect("guarded param has slot"),
                                guard_idx,
                            });
                        }

                        match &p.kind {
                            ParamKind::Required => required_slots.push(slot),
                            ParamKind::Optional => opt_slots.push(slot),
                            ParamKind::Rest => {
                                has_rest = true;
                                rest_slot = slot;
                            }
                            ParamKind::Keyword { key } => keywords.push(CompiledKeywordParam {
                                key: key.clone(),
                                slot,
                                optional: false,
                            }),
                            ParamKind::OptionalKeyword { key } => {
                                keywords.push(CompiledKeywordParam {
                                    key: key.clone(),
                                    slot,
                                    optional: true,
                                });
                            }
                            ParamKind::KeywordRest => {
                                has_keyword_rest = true;
                                keyword_rest_slot = slot;
                            }
                        }
                    }

                    // Unwrap parser's synthetic `"break return"` block wrapper so
                    // `return` executes directly against `Cont::FnReturn` with no
                    // wasted breaker iota unless `#ident("break return")` is
                    // observed as a value.
                    let (body_ast, has_return_breaker): (&'a Expr, bool) =
                        match fn_def.body.as_ref() {
                            Expr::Block {
                                breaker: Some(b),
                                statements,
                                result: Some(res),
                                ..
                            } if b.as_str() == Some("break return") && statements.is_empty() => {
                                (res.expr.as_ref(), true)
                            }
                            other => (other, false),
                        };
                    if has_return_breaker {
                        let b = self.boundaries.last_mut().expect("fn boundary");
                        b.has_return_breaker = true;
                        b.return_breaker_pre_slot = Some(b.alloc_slot());
                    }
                    let body_id = self.reserve_expr();
                    let body_span = exec_span(body_ast).clone();

                    self.funcs[func_code_id.0 as usize] = FuncCode {
                        name: fn_def.name.clone(),
                        required_slots,
                        opt_slots,
                        has_rest,
                        rest_slot,
                        keywords,
                        has_keyword_rest,
                        keyword_rest_slot,
                        frame_size: 0,
                        capture_specs: Vec::new(),
                        self_capture_slot: None,
                        return_breaker_slot: None,
                        is_return_breaker_reachable: false,
                        arg_guards,
                        arg_guard_checks,
                        result_guard,
                        result_opt: fn_def.result_opt,
                        body: body_id,
                        body_span,
                        iota_override: None,
                    };

                    stack.push(CompileWork::FinishFn { func_code_id });
                    match kind {
                        CompileFnKind::ClassCtor { class_def } => {
                            let ivar_names: HashSet<Wtf8String> = class_def
                                .instance_vars
                                .iter()
                                .map(|v| v.name.clone())
                                .collect();
                            let b = self.boundaries.last_mut().expect("ctor boundary");
                            b.ctor_ivar_names = Some(ivar_names);
                            b.ctor_member_kind = MemberVarKind::Instance;
                            self.compile_ctor_body(
                                &class_def.instance_vars,
                                Some(fn_def),
                                &[],
                                body_ast,
                                body_id,
                                stack,
                            );
                        }
                        CompileFnKind::StaticCtor {
                            class_def,
                            static_member_guards,
                        } => {
                            let svar_names: HashSet<Wtf8String> = class_def
                                .static_vars
                                .iter()
                                .map(|v| v.name.clone())
                                .collect();
                            let b = self.boundaries.last_mut().expect("static ctor boundary");
                            b.ctor_ivar_names = Some(svar_names);
                            b.ctor_member_kind = MemberVarKind::Static;
                            self.compile_ctor_body(
                                &class_def.static_vars,
                                None,
                                &static_member_guards,
                                body_ast,
                                body_id,
                                stack,
                            );
                        }
                        _ => {
                            stack.push(CompileWork::Expr {
                                ast: body_ast,
                                target_id: body_id,
                            });
                        }
                    }
                }
                CompileWork::FinishFn { func_code_id } => {
                    let boundary = self.pop_boundary();
                    let fc = &mut self.funcs[func_code_id.0 as usize];
                    fc.frame_size = boundary.max_slot;
                    fc.capture_specs = boundary.captures;
                    fc.self_capture_slot = boundary.self_capture_slot;
                    fc.return_breaker_slot = if boundary.return_breaker_used {
                        boundary.return_breaker_pre_slot
                    } else {
                        None
                    };
                    fc.is_return_breaker_reachable = boundary.is_return_breaker_reachable;
                }
                CompileWork::CompileClass {
                    class_def,
                    class_code_id,
                    is_standalone,
                } => {
                    let super_id = self.reserve_expr();
                    stack.push(CompileWork::CompileClassBody {
                        class_def,
                        class_code_id,
                        is_standalone,
                        super_id,
                    });
                    stack.push(CompileWork::Expr {
                        ast: &class_def.superclass,
                        target_id: super_id,
                    });
                }
                CompileWork::CompileClassBody {
                    class_def,
                    class_code_id,
                    is_standalone,
                    super_id,
                } => {
                    let own_name = class_def.own_name();
                    let name_hidden = class_def.instance_vars.iter().any(|v| v.name == own_name)
                        || class_def
                            .instance_funcs
                            .iter()
                            .any(|f| f.name.as_ref() == Some(&own_name))
                        || class_def.static_vars.iter().any(|v| v.name == own_name)
                        || class_def
                            .static_funcs
                            .iter()
                            .any(|f| f.name.as_ref() == Some(&own_name));
                    let self_name = if is_standalone {
                        Some(own_name.clone())
                    } else {
                        None
                    };
                    let mut outer_b = Boundary::with_kind(BoundaryKind::ClassOuter, self_name);
                    outer_b.class_own_name = Some((own_name, name_hidden));
                    self.push_boundary(outer_b);
                    self.push_boundary(Boundary::with_kind(BoundaryKind::InstanceLevel, None));

                    let this_slot = self
                        .boundaries
                        .last_mut()
                        .expect("instance level boundary")
                        .alloc_slot();
                    self.insert_binding(
                        Wtf8String::from("this"),
                        LocalBinding {
                            slot: this_slot,
                            is_mutable: false,
                            is_cell: false,
                            promotables: Vec::new(),
                        },
                    );
                    let class_slot = self
                        .boundaries
                        .last_mut()
                        .expect("instance level boundary")
                        .alloc_slot();
                    self.insert_binding(
                        Wtf8String::from("class"),
                        LocalBinding {
                            slot: class_slot,
                            is_mutable: false,
                            is_cell: false,
                            promotables: Vec::new(),
                        },
                    );

                    let mut vars = Vec::with_capacity(class_def.instance_vars.len());
                    for v in &class_def.instance_vars {
                        let slot = self
                            .boundaries
                            .last_mut()
                            .expect("instance level boundary")
                            .alloc_slot();
                        self.insert_binding(
                            v.name.clone(),
                            LocalBinding {
                                slot,
                                is_mutable: true,
                                is_cell: true,
                                promotables: Vec::new(),
                            },
                        );
                        vars.push(CompiledClassVar {
                            name: v.name.clone(),
                            level_slot: slot,
                            member_class: v.member_class,
                        });
                    }

                    let mut helpers = Vec::with_capacity(class_def.instance_funcs.len());
                    for f in &class_def.instance_funcs {
                        let slot = self
                            .boundaries
                            .last_mut()
                            .expect("instance level boundary")
                            .alloc_slot();
                        let fname = f
                            .name
                            .clone()
                            .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
                        self.insert_binding(
                            fname.clone(),
                            LocalBinding {
                                slot,
                                is_mutable: false,
                                is_cell: false,
                                promotables: Vec::new(),
                            },
                        );
                        let fid = self.reserve_func();
                        helpers.push((fname, fid, slot));
                    }

                    let ctor_id = self.reserve_func();
                    let mut methods = Vec::with_capacity(class_def.instance_methods.len());
                    for m in &class_def.instance_methods {
                        let mname = m
                            .name
                            .clone()
                            .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
                        let mid = self.reserve_func();
                        methods.push((mname, mid));
                    }

                    let (ctor_is_default_pass, ctor_is_simple_zero_arg) =
                        classify_simple_ctor(class_def);

                    let has_statics = class_def.has_statics();
                    self.classes[class_code_id.0 as usize] = ClassCode {
                        name: class_def.name.clone(),
                        is_final: class_def.is_final,
                        superclass: super_id,
                        superclass_span: exec_span(&class_def.superclass).clone(),
                        span: class_def.span.clone(),
                        capture_specs: Vec::new(),
                        self_capture_slot: None,
                        level_slot_count: 0,
                        this_slot,
                        class_slot,
                        vars,
                        ctor: ctor_id,
                        ctor_span: class_def.instance_constructor.span.clone(),
                        ctor_is_default_pass,
                        ctor_is_simple_zero_arg,
                        methods: methods.clone(),
                        final_method_names: class_def.final_method_names.iter().cloned().collect(),
                        helpers: helpers.clone(),
                        has_statics,
                        static_level_slot_count: 0,
                        static_this_slot: 0,
                        static_class_slot: 0,
                        static_vars: Vec::new(),
                        static_ctor: None,
                        static_methods: Vec::new(),
                        static_final_method_names: class_def
                            .static_final_method_names
                            .iter()
                            .cloned()
                            .collect(),
                        static_helpers: Vec::new(),
                        iota_override: None,
                    };

                    stack.push(CompileWork::FinishClass {
                        class_code_id,
                        has_statics,
                    });
                    stack.push(CompileWork::CompileClassStatics {
                        class_def,
                        class_code_id,
                    });
                    for (m, &(_, mid)) in
                        class_def.instance_methods.iter().zip(methods.iter()).rev()
                    {
                        stack.push(CompileWork::CompileFn {
                            fn_def: m,
                            func_code_id: mid,
                            kind: CompileFnKind::ClassMethod,
                        });
                    }
                    stack.push(CompileWork::CompileFn {
                        fn_def: &class_def.instance_constructor,
                        func_code_id: ctor_id,
                        kind: CompileFnKind::ClassCtor { class_def },
                    });
                    for (f, &(_, fid, _)) in
                        class_def.instance_funcs.iter().zip(helpers.iter()).rev()
                    {
                        stack.push(CompileWork::CompileFn {
                            fn_def: f,
                            func_code_id: fid,
                            kind: CompileFnKind::ClassHelper,
                        });
                    }
                }
                CompileWork::CompileClassStatics {
                    class_def,
                    class_code_id,
                } => {
                    let instance_b = self.pop_boundary();
                    self.classes[class_code_id.0 as usize].level_slot_count = instance_b.max_slot;
                    if !class_def.has_statics() {
                        continue;
                    }

                    self.push_boundary(Boundary::with_kind(BoundaryKind::StaticLevel, None));
                    let static_this_slot = self
                        .boundaries
                        .last_mut()
                        .expect("static level boundary")
                        .alloc_slot();
                    self.insert_binding(
                        Wtf8String::from("this"),
                        LocalBinding {
                            slot: static_this_slot,
                            is_mutable: false,
                            is_cell: false,
                            promotables: Vec::new(),
                        },
                    );
                    let static_class_slot = self
                        .boundaries
                        .last_mut()
                        .expect("static level boundary")
                        .alloc_slot();
                    self.insert_binding(
                        Wtf8String::from("class"),
                        LocalBinding {
                            slot: static_class_slot,
                            is_mutable: false,
                            is_cell: false,
                            promotables: Vec::new(),
                        },
                    );

                    let mut static_vars = Vec::with_capacity(class_def.static_vars.len());
                    let mut static_member_names =
                        HashSet::with_capacity(class_def.static_vars.len());
                    for v in &class_def.static_vars {
                        let slot = self
                            .boundaries
                            .last_mut()
                            .expect("static level boundary")
                            .alloc_slot();
                        self.insert_binding(
                            v.name.clone(),
                            LocalBinding {
                                slot,
                                is_mutable: true,
                                is_cell: true,
                                promotables: Vec::new(),
                            },
                        );
                        static_member_names.insert(v.name.clone());
                        static_vars.push(CompiledClassVar {
                            name: v.name.clone(),
                            level_slot: slot,
                            member_class: v.member_class,
                        });
                    }

                    let mut static_helpers = Vec::with_capacity(class_def.static_funcs.len());
                    for f in &class_def.static_funcs {
                        let slot = self
                            .boundaries
                            .last_mut()
                            .expect("static level boundary")
                            .alloc_slot();
                        let fname = f
                            .name
                            .clone()
                            .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
                        self.insert_binding(
                            fname.clone(),
                            LocalBinding {
                                slot,
                                is_mutable: false,
                                is_cell: false,
                                promotables: Vec::new(),
                            },
                        );
                        let fid = self.reserve_func();
                        static_helpers.push((fname, fid, slot));
                    }

                    let mut static_methods = Vec::with_capacity(class_def.static_methods.len());
                    for m in &class_def.static_methods {
                        let mname = m
                            .name
                            .clone()
                            .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
                        let mid = self.reserve_func();
                        static_methods.push((mname, mid));
                    }

                    let mut static_member_guards = Vec::new();
                    for (m_idx, m) in class_def.static_methods.iter().enumerate() {
                        let mut g_idx = 0u32;
                        for p in &m.params {
                            if let Some(ref g) = p.guard {
                                if static_member_names.contains(&g.name) {
                                    static_member_guards.push(StaticMemberGuardSpec {
                                        guard: g,
                                        is_helper: false,
                                        fn_idx: m_idx as u32,
                                        arg_idx: Some(g_idx),
                                        optional: false,
                                    });
                                }
                                g_idx += 1;
                            }
                        }
                        match &m.result_guard {
                            Some(ResultGuard::Guard(g))
                                if static_member_names.contains(&g.name) =>
                            {
                                static_member_guards.push(StaticMemberGuardSpec {
                                    guard: g,
                                    is_helper: false,
                                    fn_idx: m_idx as u32,
                                    arg_idx: None,
                                    optional: false,
                                });
                            }
                            Some(ResultGuard::Optional { guard: g, .. })
                                if static_member_names.contains(&g.name) =>
                            {
                                static_member_guards.push(StaticMemberGuardSpec {
                                    guard: g,
                                    is_helper: false,
                                    fn_idx: m_idx as u32,
                                    arg_idx: None,
                                    optional: true,
                                });
                            }
                            _ => {}
                        }
                    }
                    for (h_idx, f) in class_def.static_funcs.iter().enumerate() {
                        let mut g_idx = 0u32;
                        for p in &f.params {
                            if let Some(ref g) = p.guard {
                                if static_member_names.contains(&g.name) {
                                    static_member_guards.push(StaticMemberGuardSpec {
                                        guard: g,
                                        is_helper: true,
                                        fn_idx: h_idx as u32,
                                        arg_idx: Some(g_idx),
                                        optional: false,
                                    });
                                }
                                g_idx += 1;
                            }
                        }
                        match &f.result_guard {
                            Some(ResultGuard::Guard(g))
                                if static_member_names.contains(&g.name) =>
                            {
                                static_member_guards.push(StaticMemberGuardSpec {
                                    guard: g,
                                    is_helper: true,
                                    fn_idx: h_idx as u32,
                                    arg_idx: None,
                                    optional: false,
                                });
                            }
                            Some(ResultGuard::Optional { guard: g, .. })
                                if static_member_names.contains(&g.name) =>
                            {
                                static_member_guards.push(StaticMemberGuardSpec {
                                    guard: g,
                                    is_helper: true,
                                    fn_idx: h_idx as u32,
                                    arg_idx: None,
                                    optional: true,
                                });
                            }
                            _ => {}
                        }
                    }

                    let static_ctor_id = if ClassDef::is_empty_fn(&class_def.static_constructor) {
                        None
                    } else {
                        Some(self.reserve_func())
                    };

                    {
                        let cc = &mut self.classes[class_code_id.0 as usize];
                        cc.static_this_slot = static_this_slot;
                        cc.static_class_slot = static_class_slot;
                        cc.static_vars = static_vars;
                        cc.static_ctor = static_ctor_id;
                        cc.static_methods = static_methods.clone();
                        cc.static_helpers = static_helpers.clone();
                    }

                    let static_member_names = Rc::new(static_member_names);
                    for (m, &(_, mid)) in class_def
                        .static_methods
                        .iter()
                        .zip(static_methods.iter())
                        .rev()
                    {
                        stack.push(CompileWork::CompileFn {
                            fn_def: m,
                            func_code_id: mid,
                            kind: CompileFnKind::StaticMethod {
                                static_member_names: Rc::clone(&static_member_names),
                            },
                        });
                    }
                    if let Some(sc_id) = static_ctor_id {
                        stack.push(CompileWork::CompileFn {
                            fn_def: &class_def.static_constructor,
                            func_code_id: sc_id,
                            kind: CompileFnKind::StaticCtor {
                                class_def,
                                static_member_guards,
                            },
                        });
                    }
                    for (f, &(_, fid, _)) in class_def
                        .static_funcs
                        .iter()
                        .zip(static_helpers.iter())
                        .rev()
                    {
                        stack.push(CompileWork::CompileFn {
                            fn_def: f,
                            func_code_id: fid,
                            kind: CompileFnKind::StaticHelper {
                                static_member_names: Rc::clone(&static_member_names),
                            },
                        });
                    }
                }
                CompileWork::FinishClass {
                    class_code_id,
                    has_statics,
                } => {
                    if has_statics {
                        let static_b = self.pop_boundary();
                        self.classes[class_code_id.0 as usize].static_level_slot_count =
                            static_b.max_slot;
                    }
                    let outer_b = self.pop_boundary();
                    let cc = &mut self.classes[class_code_id.0 as usize];
                    cc.capture_specs = outer_b.captures;
                    cc.self_capture_slot = outer_b.self_capture_slot;
                }
                CompileWork::Stmt { ast, target_id } => match ast {
                    Statement::Const(c) => {
                        let guard = c.guard.as_ref().map(|g| self.resolve_guard(g));
                        let is_top_repl = self.is_top_level_repl_scope();
                        let slot = self
                            .boundaries
                            .last_mut()
                            .expect("active boundary")
                            .alloc_slot();
                        let val_id = self.reserve_expr();
                        self.stmts[target_id.0 as usize] = CompiledStmt::Const {
                            slot,
                            optional: c.optional,
                            guard,
                            value: val_id,
                            value_span: exec_span(&c.value).clone(),
                            stmt_span: c.span.clone(),
                        };
                        stack.push(CompileWork::BindConst {
                            name: c.name.clone(),
                            slot,
                            is_top_level_repl: is_top_repl,
                        });
                        stack.push(CompileWork::Expr {
                            ast: &c.value,
                            target_id: val_id,
                        });
                    }
                    Statement::Let(l) => {
                        let guard = l.guard.as_ref().map(|g| self.resolve_guard(g));
                        let is_top_repl = self.is_top_level_repl_scope();
                        let initially_boxed = guard.is_some() || is_top_repl;
                        let slot = self
                            .boundaries
                            .last_mut()
                            .expect("active boundary")
                            .alloc_slot();
                        let (val_id, val_span) = if let Some(ref init) = l.value {
                            (Some(self.reserve_expr()), Some(exec_span(init).clone()))
                        } else {
                            (None, None)
                        };
                        self.stmts[target_id.0 as usize] = CompiledStmt::Let {
                            slot,
                            optional: l.optional,
                            boxed: initially_boxed,
                            guard,
                            value: val_id,
                            value_span: val_span,
                            stmt_span: l.span.clone(),
                        };
                        stack.push(CompileWork::BindLet {
                            name: l.name.clone(),
                            slot,
                            optional: l.optional,
                            is_cell: initially_boxed,
                            let_stmt_id: target_id,
                            is_top_level_repl: is_top_repl,
                        });
                        if let (Some(init), Some(vid)) = (l.value.as_ref(), val_id) {
                            stack.push(CompileWork::Expr {
                                ast: init,
                                target_id: vid,
                            });
                        }
                    }
                    Statement::Assign(a) => {
                        let target = self.resolve_assign(&a.name, target_id);
                        let (member_kind, guard_mode) =
                            if matches!(target, AssignTarget::LevelCell(_)) {
                                let b = self.boundaries.last().expect("active boundary");
                                let kind = if b
                                    .ctor_ivar_names
                                    .as_ref()
                                    .is_some_and(|set| set.contains(&a.name))
                                {
                                    b.ctor_member_kind
                                } else {
                                    MemberVarKind::Local
                                };
                                let gm = if let Some(&(guard_slot, ref guard_span)) =
                                    b.ctor_body_guard_slots.get(&a.name)
                                {
                                    let check_span = if a.span.start.is_some() {
                                        a.span.clone()
                                    } else {
                                        guard_span.clone()
                                    };
                                    AssignGuardMode::SlotChecked {
                                        guard_slot,
                                        check_span,
                                    }
                                } else {
                                    AssignGuardMode::Normal
                                };
                                (kind, gm)
                            } else {
                                (MemberVarKind::Local, AssignGuardMode::Normal)
                            };
                        let val_id = self.reserve_expr();
                        self.stmts[target_id.0 as usize] = CompiledStmt::Assign {
                            target,
                            name: a.name.clone(),
                            name_span: a.name_span.clone(),
                            optional: a.optional_span.is_some(),
                            op: a.op,
                            value: val_id,
                            value_span: exec_span(&a.value).clone(),
                            span: a.span.clone(),
                            member_kind,
                            guard_mode,
                        };
                        stack.push(CompileWork::Expr {
                            ast: &a.value,
                            target_id: val_id,
                        });
                    }
                    Statement::Fn(_) | Statement::Class(_) => {
                        unreachable!(
                            "Statement::Fn and Statement::Class always grouped into CompileWork::FnRun"
                        );
                    }
                    Statement::Expr(e) => {
                        let eid = self.reserve_expr();
                        self.stmts[target_id.0 as usize] = CompiledStmt::Expr(eid);
                        stack.push(CompileWork::Expr {
                            ast: e,
                            target_id: eid,
                        });
                    }
                },
                CompileWork::Expr { ast, target_id } => {
                    self.compile_expr(ast, target_id, stack);
                }
            }
        }
    }

    fn compile_expr(
        &mut self,
        expr: &'a Expr,
        target_id: ExprId,
        stack: &mut Vec<CompileWork<'a>>,
    ) {
        match expr {
            Expr::Literal { value, .. } => {
                let cidx = self.intern_const(RuntimeValue::Data(value.clone()));
                self.exprs[target_id.0 as usize] = CompiledExpr::Literal(cidx);
            }
            Expr::Void { .. } => {
                self.exprs[target_id.0 as usize] = CompiledExpr::Void;
            }
            Expr::Var { name, span } => {
                if name.as_bytes().starts_with(b"break ") && !self.break_targets.remove(&target_id)
                {
                    self.note_reachable_breaker(name);
                }
                let loc = self.resolve_var(name, target_id);
                self.exprs[target_id.0 as usize] = CompiledExpr::Var {
                    loc,
                    name: name.clone(),
                    span: span.clone(),
                };
            }
            Expr::Unary { op, operand, span } => {
                let oid = self.reserve_expr();
                self.exprs[target_id.0 as usize] = CompiledExpr::Unary {
                    op: *op,
                    operand: oid,
                    span: span.clone(),
                };
                stack.push(CompileWork::Expr {
                    ast: operand,
                    target_id: oid,
                });
            }
            Expr::Binary {
                op: BinaryOp::And,
                left,
                right,
                ..
            } => {
                let lid = self.reserve_expr();
                let rid = self.reserve_expr();
                self.exprs[target_id.0 as usize] = CompiledExpr::Logical {
                    is_and: true,
                    left: lid,
                    left_span: left.span().clone(),
                    right: rid,
                    right_span: right.span().clone(),
                };
                stack.push(CompileWork::Expr {
                    ast: right,
                    target_id: rid,
                });
                stack.push(CompileWork::Expr {
                    ast: left,
                    target_id: lid,
                });
            }
            Expr::Binary {
                op: BinaryOp::Or,
                left,
                right,
                ..
            } => {
                let lid = self.reserve_expr();
                let rid = self.reserve_expr();
                self.exprs[target_id.0 as usize] = CompiledExpr::Logical {
                    is_and: false,
                    left: lid,
                    left_span: left.span().clone(),
                    right: rid,
                    right_span: right.span().clone(),
                };
                stack.push(CompileWork::Expr {
                    ast: right,
                    target_id: rid,
                });
                stack.push(CompileWork::Expr {
                    ast: left,
                    target_id: lid,
                });
            }
            Expr::Binary {
                op,
                left,
                right,
                span,
            } => {
                let lid = self.reserve_expr();
                let rid = self.reserve_expr();
                self.exprs[target_id.0 as usize] = CompiledExpr::Binary {
                    op: *op,
                    left: lid,
                    left_span: exec_span(left).clone(),
                    right: rid,
                    right_span: exec_span(right).clone(),
                    span: span.clone(),
                };
                stack.push(CompileWork::Expr {
                    ast: right,
                    target_id: rid,
                });
                stack.push(CompileWork::Expr {
                    ast: left,
                    target_id: lid,
                });
            }
            Expr::VoidWrangler { operands, .. } => {
                let mut ids = Vec::with_capacity(operands.len());
                for _ in operands {
                    ids.push(self.reserve_expr());
                }
                self.exprs[target_id.0 as usize] = CompiledExpr::VoidWrangler {
                    operands: ids.clone(),
                };
                for (op_ast, oid) in operands.iter().zip(ids).rev() {
                    stack.push(CompileWork::Expr {
                        ast: op_ast,
                        target_id: oid,
                    });
                }
            }
            Expr::IsPresent { expr: inner, .. } => {
                let eid = self.reserve_expr();
                self.exprs[target_id.0 as usize] = CompiledExpr::IsPresent { expr: eid };
                stack.push(CompileWork::Expr {
                    ast: inner,
                    target_id: eid,
                });
            }
            Expr::If {
                test,
                then_branch,
                else_branch,
                span,
            } => {
                let test_id = self.reserve_expr();
                let then_id = self.reserve_expr();
                let else_id = else_branch.as_ref().map(|_| self.reserve_expr());
                self.exprs[target_id.0 as usize] = CompiledExpr::If {
                    test: test_id,
                    test_span: test.span().clone(),
                    then_branch: then_id,
                    else_branch: else_id,
                    span: span.clone(),
                };
                if let (Some(eb), Some(eid)) = (else_branch.as_deref(), else_id) {
                    stack.push(CompileWork::Expr {
                        ast: eb,
                        target_id: eid,
                    });
                }
                stack.push(CompileWork::Expr {
                    ast: then_branch,
                    target_id: then_id,
                });
                stack.push(CompileWork::Expr {
                    ast: test,
                    target_id: test_id,
                });
            }
            Expr::Block {
                breaker,
                statements,
                result,
                span,
            } => {
                if breaker.as_ref().and_then(Wtf8String::as_str) == Some("break return")
                    && statements.is_empty()
                    && let Some(res) = result
                {
                    stack.push(CompileWork::Expr {
                        ast: &res.expr,
                        target_id,
                    });
                    return;
                }
                stack.push(CompileWork::PopBlockScope);
                let compiled_result = if let Some(res) = result {
                    let rid = self.reserve_expr();
                    stack.push(CompileWork::Expr {
                        ast: &res.expr,
                        target_id: rid,
                    });
                    Some(CompiledBlockResult {
                        optional: res.optional,
                        expr: rid,
                        expr_span: res.expr.span().clone(),
                    })
                } else {
                    None
                };
                let stmt_ids = self.compile_stmt_list(statements, stack);
                let breaker_spec = breaker.as_ref().map(|b| (target_id, b.clone()));
                stack.push(CompileWork::PushBlockScope(breaker_spec));
                self.exprs[target_id.0 as usize] = CompiledExpr::Block {
                    stmts: stmt_ids,
                    result: compiled_result,
                    breaker: None,
                    is_breaker_reachable: false,
                    is_break_target: false,
                    span: span.clone(),
                };
            }
            Expr::Loop { body, .. } => {
                let bid = self.reserve_expr();
                self.exprs[target_id.0 as usize] = CompiledExpr::Loop { body: bid };
                stack.push(CompileWork::Expr {
                    ast: body,
                    target_id: bid,
                });
            }
            Expr::Try(t) => {
                let body_id = self.reserve_expr();
                let handler_id = t.handler.as_ref().map(|_| self.reserve_expr());
                let finally_id = t.finally_block.as_ref().map(|_| self.reserve_expr());
                let catch_slot = t.catch_binding.as_ref().map(|_| {
                    self.boundaries
                        .last_mut()
                        .expect("active boundary")
                        .alloc_slot()
                });
                self.exprs[target_id.0 as usize] = CompiledExpr::Try {
                    body: body_id,
                    catch_slot,
                    handler: handler_id,
                    finally_block: finally_id,
                };
                // Push in reverse order: finally, handler (with catch binding scope), body.
                if let (Some(fin), Some(fid)) = (t.finally_block.as_ref(), finally_id) {
                    stack.push(CompileWork::Expr {
                        ast: fin,
                        target_id: fid,
                    });
                }
                if let (Some(h), Some(hid)) = (t.handler.as_ref(), handler_id) {
                    if let (Some(cb), Some(slot)) = (t.catch_binding.as_ref(), catch_slot) {
                        stack.push(CompileWork::PopBlockScope);
                        stack.push(CompileWork::Expr {
                            ast: h,
                            target_id: hid,
                        });
                        stack.push(CompileWork::BindCatch {
                            name: cb.name.clone(),
                            slot,
                        });
                        stack.push(CompileWork::PushBlockScope(None));
                    } else {
                        stack.push(CompileWork::Expr {
                            ast: h,
                            target_id: hid,
                        });
                    }
                }
                stack.push(CompileWork::Expr {
                    ast: &t.body,
                    target_id: body_id,
                });
            }
            Expr::Throw(t) => {
                let prob_id = self.reserve_expr();
                let mut child_exprs: Vec<(&'a Expr, ExprId)> = Vec::new();
                child_exprs.push((&t.problem, prob_id));
                let compiled_kws = t.keywords.as_ref().map(|kws| {
                    let mut out = Vec::with_capacity(kws.len());
                    for kw in kws {
                        let vid = self.reserve_expr();
                        child_exprs.push((&kw.value, vid));
                        out.push(CompiledThrowKeyword {
                            key: kw.key.clone(),
                            value: vid,
                            value_span: exec_span(&kw.value).clone(),
                            optional: kw.optional,
                        });
                    }
                    out
                });
                self.exprs[target_id.0 as usize] = CompiledExpr::Throw {
                    problem: prob_id,
                    problem_span: exec_span(&t.problem).clone(),
                    keywords: compiled_kws,
                    span: t.span.clone(),
                };
                for (ast, eid) in child_exprs.into_iter().rev() {
                    stack.push(CompileWork::Expr {
                        ast,
                        target_id: eid,
                    });
                }
            }
            Expr::Get {
                target, name, span, ..
            } => {
                if matches!(target.as_ref(), Expr::Super { .. }) {
                    let top = self.boundaries.len() - 1;
                    let this_loc = self.resolve_in_boundary(top, &Wtf8String::from("this"), None);
                    let class_loc = self.resolve_in_boundary(top, &Wtf8String::from("class"), None);
                    self.exprs[target_id.0 as usize] = CompiledExpr::SuperGet {
                        this_loc,
                        class_loc,
                        name: name.clone(),
                        span: span.clone(),
                    };
                    return;
                }
                let tid = self.reserve_expr();
                self.exprs[target_id.0 as usize] = CompiledExpr::Get {
                    target: tid,
                    name: name.clone(),
                    span: span.clone(),
                };
                stack.push(CompileWork::Expr {
                    ast: target,
                    target_id: tid,
                });
            }
            Expr::MethodCall {
                target,
                name,
                args,
                args_span,
                span,
                ..
            } => {
                if matches!(target.as_ref(), Expr::Super { .. }) {
                    let top = self.boundaries.len() - 1;
                    let this_loc = self.resolve_in_boundary(top, &Wtf8String::from("this"), None);
                    let class_loc = self.resolve_in_boundary(top, &Wtf8String::from("class"), None);
                    let (compiled_args, kw_steps) = self.compile_call_args(args, args_span, stack);
                    self.exprs[target_id.0 as usize] = CompiledExpr::SuperMethodCall {
                        this_loc,
                        class_loc,
                        name: name.clone(),
                        args: compiled_args,
                        kw_steps,
                        args_span: args_span.clone(),
                        span: span.clone(),
                    };
                    return;
                }
                // Compile direct same-frame escapes (`return`, `break`,
                // `continue`, `break <name>`) without allocating a heap
                // `Breaker` or burning an `iota`.
                let is_escape_call = name.as_str() == Some("break")
                    && matches!(
                        target.as_ref(),
                        Expr::Var { name: tname, .. } if tname.as_bytes().starts_with(b"break ")
                    );
                if is_escape_call && let Expr::Var { name: tname, .. } = target.as_ref() {
                    enum LocalEscapeKind {
                        Return,
                        Block(ExprId),
                    }
                    let local_escape = {
                        let top = self.boundaries.last_mut().expect("active boundary");
                        let has_ret = top.has_return_breaker;
                        match top.lookup_local_or_breaker(tname) {
                            Some(Ok(_)) => None, // shadowed by a regular variable
                            Some(Err(brk)) => Some(LocalEscapeKind::Block(brk.expr_id)),
                            None if tname.as_str() == Some("break return") && has_ret => {
                                Some(LocalEscapeKind::Return)
                            }
                            None => None,
                        }
                    };
                    if let Some(escape_kind) = local_escape {
                        let parsed_arg = match args.as_slice() {
                            [] => Some((None, true, None)),
                            [CallArg::Positional { expr: e, .. }] => {
                                let eid = self.reserve_expr();
                                stack.push(CompileWork::Expr {
                                    ast: e,
                                    target_id: eid,
                                });
                                Some((Some(eid), false, Some(exec_span(e).clone())))
                            }
                            [CallArg::OptionalPositional { expr: e, .. }] => {
                                let eid = self.reserve_expr();
                                stack.push(CompileWork::Expr {
                                    ast: e,
                                    target_id: eid,
                                });
                                Some((Some(eid), true, Some(exec_span(e).clone())))
                            }
                            _ => None,
                        };
                        if let Some((expr_opt, optional, expr_span)) = parsed_arg {
                            match escape_kind {
                                LocalEscapeKind::Return => {
                                    self.exprs[target_id.0 as usize] = CompiledExpr::Return {
                                        expr: expr_opt,
                                        optional,
                                        expr_span,
                                        span: span.clone(),
                                    };
                                }
                                LocalEscapeKind::Block(target_block) => {
                                    if let CompiledExpr::Block {
                                        is_break_target, ..
                                    } = &mut self.exprs[target_block.0 as usize]
                                    {
                                        *is_break_target = true;
                                    }
                                    self.exprs[target_id.0 as usize] = CompiledExpr::LocalBreak {
                                        target_block,
                                        expr: expr_opt,
                                        optional,
                                        expr_span,
                                        span: span.clone(),
                                    };
                                }
                            }
                            return;
                        }
                    }
                }

                let tid = self.reserve_expr();
                if name.as_str() == Some("break") {
                    self.break_targets.insert(tid);
                }
                let (compiled_args, kw_steps) = self.compile_call_args(args, args_span, stack);
                self.exprs[target_id.0 as usize] = CompiledExpr::MethodCall {
                    target: tid,
                    name: name.clone(),
                    args: compiled_args,
                    is_escape_call,
                    kw_steps,
                    args_span: args_span.clone(),
                    span: span.clone(),
                };
                stack.push(CompileWork::Expr {
                    ast: target,
                    target_id: tid,
                });
            }
            Expr::Call {
                target,
                args,
                args_span,
                span,
            } => {
                let tid = self.reserve_expr();
                let (compiled_args, kw_steps) = self.compile_call_args(args, args_span, stack);
                self.exprs[target_id.0 as usize] = CompiledExpr::Call {
                    target: tid,
                    args: compiled_args,
                    kw_steps,
                    args_span: args_span.clone(),
                    span: span.clone(),
                };
                stack.push(CompileWork::Expr {
                    ast: target,
                    target_id: tid,
                });
            }
            Expr::ApplyMessage {
                target,
                message,
                span,
            } => {
                // Match JS `LanguageParser.#unspanned`: `<target>(*#.<name>(...))`
                // with a static message name is compiled identically to a direct
                // method call `<target>.<name>(...)`, preserving receiver/arg
                // error descriptions (e.g., `"the receiver of a getter call"`).
                if let Expr::MessageLiteral {
                    name:
                        MessageName::Static {
                            name: method_name, ..
                        },
                    args,
                    args_span,
                    ..
                } = message.as_ref()
                {
                    let tid = self.reserve_expr();
                    if method_name.as_str() == Some("break") {
                        self.break_targets.insert(tid);
                    }
                    let (compiled_args, kw_steps) = self.compile_call_args(args, args_span, stack);
                    self.exprs[target_id.0 as usize] = CompiledExpr::MethodCall {
                        target: tid,
                        name: method_name.clone(),
                        args: compiled_args,
                        is_escape_call: false,
                        kw_steps,
                        args_span: args_span.clone(),
                        span: span.clone(),
                    };
                    stack.push(CompileWork::Expr {
                        ast: target,
                        target_id: tid,
                    });
                    return;
                }
                let tid = self.reserve_expr();
                let mid = self.reserve_expr();
                self.exprs[target_id.0 as usize] = CompiledExpr::ApplyMessage {
                    target: tid,
                    message: mid,
                    message_span: exec_span(message).clone(),
                    span: span.clone(),
                };
                stack.push(CompileWork::Expr {
                    ast: message,
                    target_id: mid,
                });
                stack.push(CompileWork::Expr {
                    ast: target,
                    target_id: tid,
                });
            }
            Expr::Index { target, key, span } => {
                let tid = self.reserve_expr();
                let kid = self.reserve_expr();
                self.exprs[target_id.0 as usize] = CompiledExpr::Index {
                    target: tid,
                    key: kid,
                    key_span: exec_span(key).clone(),
                    span: span.clone(),
                };
                stack.push(CompileWork::Expr {
                    ast: key,
                    target_id: kid,
                });
                stack.push(CompileWork::Expr {
                    ast: target,
                    target_id: tid,
                });
            }
            Expr::Array { items, span } => {
                let steps = plan_array_steps(items, span);
                let mut compiled_items = Vec::with_capacity(items.len());
                let mut child_exprs: Vec<(&'a Expr, ExprId)> = Vec::new();
                for item in items {
                    match item {
                        ArrayItem::LitHoles { count, .. } => {
                            compiled_items.push(CompiledArrayItem::LitHoles(*count));
                        }
                        ArrayItem::Element(e) => {
                            if let Expr::Literal { value, .. } = e.as_ref() {
                                compiled_items.push(CompiledArrayItem::LitVal(RuntimeValue::Data(
                                    value.clone(),
                                )));
                            } else {
                                let eid = self.reserve_expr();
                                compiled_items.push(CompiledArrayItem::Expr {
                                    expr: eid,
                                    span: exec_span(e).clone(),
                                });
                                child_exprs.push((e, eid));
                            }
                        }
                        ArrayItem::OptionalElement { expr: e, .. } => {
                            let eid = self.reserve_expr();
                            compiled_items.push(CompiledArrayItem::Optional { expr: eid });
                            child_exprs.push((e, eid));
                        }
                        ArrayItem::HoleRun {
                            count: ce,
                            span: hspan,
                        } => {
                            let eid = self.reserve_expr();
                            compiled_items.push(CompiledArrayItem::HoleRun {
                                count: eid,
                                count_span: exec_span(ce).clone(),
                                span: hspan.clone(),
                            });
                            child_exprs.push((ce, eid));
                        }
                        ArrayItem::Spread { expr: se, .. } => {
                            let eid = self.reserve_expr();
                            compiled_items.push(CompiledArrayItem::Spread {
                                expr: eid,
                                expr_span: exec_span(se).clone(),
                            });
                            child_exprs.push((se, eid));
                        }
                        ArrayItem::Indexed(entry) => {
                            let iid = self.reserve_expr();
                            let index_span = exec_span(&entry.index).clone();
                            child_exprs.push((&entry.index, iid));
                            match &entry.value {
                                ArrayIndexedValue::Expr(ve) => {
                                    let vid = self.reserve_expr();
                                    compiled_items.push(CompiledArrayItem::IndexedPair {
                                        index: iid,
                                        index_span,
                                        value: vid,
                                        value_span: exec_span(ve).clone(),
                                    });
                                    child_exprs.push((ve, vid));
                                }
                                ArrayIndexedValue::Optional { expr: ve, .. } => {
                                    let vid = self.reserve_expr();
                                    compiled_items.push(CompiledArrayItem::IndexedOpt {
                                        index: iid,
                                        index_span,
                                        value: vid,
                                    });
                                    child_exprs.push((ve, vid));
                                }
                                ArrayIndexedValue::Hole(_) => {
                                    compiled_items.push(CompiledArrayItem::IndexedHole {
                                        index: iid,
                                        index_span,
                                    });
                                }
                            }
                        }
                    }
                }
                self.exprs[target_id.0 as usize] = CompiledExpr::Array {
                    items: compiled_items,
                    steps,
                    span: span.clone(),
                };
                for (ast, eid) in child_exprs.into_iter().rev() {
                    stack.push(CompileWork::Expr {
                        ast,
                        target_id: eid,
                    });
                }
            }
            Expr::Record { entries, span } => {
                let steps = plan_record_steps(entries, span);
                let mut compiled_entries = Vec::with_capacity(entries.len());
                let mut child_exprs: Vec<(&'a Expr, ExprId)> = Vec::new();
                for entry in entries {
                    match entry {
                        RecordEntry::Pair(pair) => {
                            let key = match &pair.key {
                                RecordKey::Static(k) => CompiledRecordKey::Static(k.clone()),
                                RecordKey::Computed(ke) => {
                                    let kid = self.reserve_expr();
                                    child_exprs.push((ke, kid));
                                    CompiledRecordKey::Computed {
                                        expr: kid,
                                        span: exec_span(ke).clone(),
                                    }
                                }
                            };
                            let value = match &pair.value {
                                RecordValue::Expr(ve) => {
                                    if let (RecordKey::Static(_), Expr::Literal { value: lv, .. }) =
                                        (&pair.key, ve.as_ref())
                                    {
                                        CompiledRecordValue::Lit(RuntimeValue::Data(lv.clone()))
                                    } else {
                                        let vid = self.reserve_expr();
                                        child_exprs.push((ve, vid));
                                        CompiledRecordValue::Expr {
                                            expr: vid,
                                            span: exec_span(ve).clone(),
                                        }
                                    }
                                }
                                RecordValue::Optional(ve) => {
                                    let vid = self.reserve_expr();
                                    child_exprs.push((ve, vid));
                                    CompiledRecordValue::Optional { expr: vid }
                                }
                                RecordValue::Delete(_) => CompiledRecordValue::Delete,
                            };
                            compiled_entries.push(CompiledRecordEntry::Pair {
                                key,
                                value,
                                span: pair.span.clone(),
                            });
                        }
                        RecordEntry::Spread { expr: se, .. } => {
                            let eid = self.reserve_expr();
                            child_exprs.push((se, eid));
                            compiled_entries.push(CompiledRecordEntry::Spread {
                                expr: eid,
                                expr_span: exec_span(se).clone(),
                            });
                        }
                    }
                }
                self.exprs[target_id.0 as usize] = CompiledExpr::Record {
                    entries: compiled_entries,
                    steps,
                    span: span.clone(),
                };
                for (ast, eid) in child_exprs.into_iter().rev() {
                    stack.push(CompileWork::Expr {
                        ast,
                        target_id: eid,
                    });
                }
            }
            Expr::Template(tmpl) => {
                let mut compiled_holes = Vec::with_capacity(tmpl.holes.len());
                let mut child_exprs: Vec<(&'a Expr, ExprId)> = Vec::new();
                for hole in &tmpl.holes {
                    let vid = self.reserve_expr();
                    child_exprs.push((&hole.value, vid));
                    let (keywords, _) = self.compile_call_args(&hole.keywords, &hole.span, stack);
                    compiled_holes.push(CompiledTemplateHole {
                        name: hole.name.clone(),
                        value: vid,
                        optional: hole.optional,
                        value_span: exec_span(&hole.value).clone(),
                        keywords,
                        span: hole.span.clone(),
                    });
                }
                self.exprs[target_id.0 as usize] = CompiledExpr::Template {
                    pieces: tmpl.pieces.clone(),
                    holes: compiled_holes,
                    span: tmpl.span.clone(),
                };
                for (ast, eid) in child_exprs.into_iter().rev() {
                    stack.push(CompileWork::Expr {
                        ast,
                        target_id: eid,
                    });
                }
            }
            Expr::Pickle { tag, payload, span } => {
                let mut child_exprs: Vec<(&'a Expr, ExprId)> = Vec::new();
                let compiled_tag = match tag {
                    PickleTag::Static(t) => CompiledPickleTag::Static(t.clone()),
                    PickleTag::Computed(te) => {
                        let tid = self.reserve_expr();
                        child_exprs.push((te, tid));
                        CompiledPickleTag::Computed {
                            expr: tid,
                            span: exec_span(te).clone(),
                        }
                    }
                };
                let pid = self.reserve_expr();
                child_exprs.push((payload, pid));
                self.exprs[target_id.0 as usize] = CompiledExpr::Pickle {
                    tag: compiled_tag,
                    payload: pid,
                    payload_span: exec_span(payload).clone(),
                    span: span.clone(),
                };
                for (ast, eid) in child_exprs.into_iter().rev() {
                    stack.push(CompileWork::Expr {
                        ast,
                        target_id: eid,
                    });
                }
            }
            Expr::MessageLiteral {
                name,
                args,
                args_span,
                span,
            } => {
                let (compiled_args, kw_steps) = self.compile_call_args(args, args_span, stack);
                let compiled_name = match name {
                    MessageName::Static { name: n, .. } => CompiledMessageName::Static(n.clone()),
                    MessageName::Computed(ne) => {
                        let nid = self.reserve_expr();
                        stack.push(CompileWork::Expr {
                            ast: ne,
                            target_id: nid,
                        });
                        CompiledMessageName::Computed {
                            expr: nid,
                            span: exec_span(ne).clone(),
                        }
                    }
                };
                self.exprs[target_id.0 as usize] = CompiledExpr::MessageLiteral {
                    name: compiled_name,
                    args: compiled_args,
                    kw_steps,
                    args_span: args_span.clone(),
                    span: span.clone(),
                };
            }
            Expr::Fn(fn_def) => {
                let func_code_id = self.reserve_func();
                self.exprs[target_id.0 as usize] = CompiledExpr::MakeFn(func_code_id);
                stack.push(CompileWork::CompileFn {
                    fn_def,
                    func_code_id,
                    kind: CompileFnKind::Normal {
                        is_standalone: true,
                    },
                });
            }
            Expr::Class(class_def) => {
                let class_code_id = self.reserve_class();
                self.exprs[target_id.0 as usize] = CompiledExpr::MakeClass(class_code_id);
                stack.push(CompileWork::CompileClass {
                    class_def,
                    class_code_id,
                    is_standalone: true,
                });
            }
            Expr::SuperConstruct { args, span } => {
                let (compiled_args, kw_steps) = self.compile_call_args(args, span, stack);
                self.exprs[target_id.0 as usize] = CompiledExpr::SuperConstruct {
                    args: compiled_args,
                    kw_steps,
                    args_span: span.clone(),
                    span: span.clone(),
                };
            }
            Expr::Super { .. } => {
                unreachable!("bare Expr::Super is rejected by parser and ClassChecks");
            }
            Expr::StaticRef { target, name, span } => {
                let stands_in = self.static_ref_context(target);
                let this_loc = if stands_in == StaticRefContext::Nested {
                    None
                } else {
                    let top = self.boundaries.len() - 1;
                    Some(self.resolve_in_boundary(top, &Wtf8String::from("this"), None))
                };
                let tid = self.reserve_expr();
                self.exprs[target_id.0 as usize] = CompiledExpr::StaticRef {
                    target: tid,
                    name: name.clone(),
                    stands_in,
                    this_loc,
                    span: span.clone(),
                };
                stack.push(CompileWork::Expr {
                    ast: target,
                    target_id: tid,
                });
            }
        }
    }

    fn compile_ctor_body(
        &mut self,
        vars: &'a [flan_ast::ClassVarDecl],
        instance_ctor: Option<&'a FnDef>,
        static_member_guards: &[StaticMemberGuardSpec<'a>],
        body_ast: &'a Expr,
        body_id: ExprId,
        stack: &mut Vec<CompileWork<'a>>,
    ) {
        let is_static = instance_ctor.is_none();
        let member_kind = if is_static {
            MemberVarKind::Static
        } else {
            MemberVarKind::Instance
        };
        let has_var_guards = vars.iter().any(|v| v.guard.is_some());
        if !has_var_guards && static_member_guards.is_empty() {
            stack.push(CompileWork::Expr {
                ast: body_ast,
                target_id: body_id,
            });
            return;
        }

        let var_names: HashSet<&Wtf8String> = vars.iter().map(|v| &v.name).collect();
        let level_b_idx = self.boundaries.len() - 2;

        let level_slot_of = |boundaries: &mut [Boundary], name: &Wtf8String| -> u32 {
            boundaries[level_b_idx]
                .lookup_local_mut(name)
                .expect("member variable bound in level boundary")
                .slot
        };

        let has_init_phase = match body_ast {
            Expr::Block {
                breaker: None,
                statements,
                result,
                ..
            } => {
                let res_ok = if is_static {
                    !statements.is_empty()
                } else {
                    result.is_some()
                };
                res_ok
                    && statements.iter().all(|st| {
                        matches!(st, Statement::Assign(a) if a.op.is_none() && var_names.contains(&a.name))
                    })
            }
            _ => false,
        };

        if !has_init_phase {
            let mut preamble = Vec::new();
            for v in vars {
                if let Some(ref g) = v.guard {
                    let cg = self.resolve_guard(g);
                    let sid = self.reserve_stmt();
                    if v.mutable {
                        let level_slot = level_slot_of(&mut self.boundaries, &v.name);
                        self.stmts[sid.0 as usize] = CompiledStmt::MemberGuard {
                            guard: cg,
                            mode: MemberGuardMode::InitCell {
                                level_slot,
                                check_span: None,
                            },
                        };
                    } else {
                        let slot = self
                            .boundaries
                            .last_mut()
                            .expect("ctor boundary")
                            .alloc_slot();
                        self.boundaries
                            .last_mut()
                            .expect("ctor boundary")
                            .ctor_body_guard_slots
                            .insert(v.name.clone(), (slot, cg.span.clone()));
                        self.stmts[sid.0 as usize] = CompiledStmt::MemberGuard {
                            guard: cg,
                            mode: MemberGuardMode::StoreLocal(slot),
                        };
                    }
                    preamble.push(sid);
                }
            }
            for smg in static_member_guards {
                let cg = self.resolve_guard(smg.guard);
                let sid = self.reserve_stmt();
                self.stmts[sid.0 as usize] = CompiledStmt::MemberGuard {
                    guard: cg,
                    mode: MemberGuardMode::StoreStaticGuard {
                        is_helper: smg.is_helper,
                        fn_idx: smg.fn_idx,
                        arg_idx: smg.arg_idx,
                        optional: smg.optional,
                    },
                };
                preamble.push(sid);
            }
            let inner_id = self.reserve_expr();
            self.exprs[body_id.0 as usize] = CompiledExpr::Block {
                stmts: preamble,
                result: Some(CompiledBlockResult {
                    optional: true,
                    expr: inner_id,
                    expr_span: body_ast.span().clone(),
                }),
                breaker: None,
                is_breaker_reachable: false,
                is_break_target: false,
                span: Span::default(),
            };
            stack.push(CompileWork::Expr {
                ast: body_ast,
                target_id: inner_id,
            });
            return;
        }

        let Expr::Block {
            statements, result, ..
        } = body_ast
        else {
            unreachable!("checked by has_init_phase");
        };

        let ctor_arg_spans: HashMap<&Wtf8String, Span> = instance_ctor
            .map(|ctor| {
                ctor.params
                    .iter()
                    .filter_map(|p| p.name.as_ref().map(|n| (n, p.span.clone())))
                    .collect()
            })
            .unwrap_or_default();

        let mut compiled_stmts: Vec<StmtId> = Vec::new();
        let mut expr_work: Vec<(&'a Expr, ExprId)> = Vec::new();
        let mut ctor_arg_bound: HashMap<&Wtf8String, Span> = HashMap::new();
        let mut idx = 0usize;

        // 1. Leading constructor-arg -> instance-var assignments (pending guard check).
        if !is_static {
            while idx < statements.len() {
                let Statement::Assign(a) = &statements[idx] else {
                    break;
                };
                let Expr::Var {
                    name: ref rhs_name, ..
                } = a.value
                else {
                    break;
                };
                let Some(arg_span) = ctor_arg_spans.get(rhs_name) else {
                    break;
                };
                ctor_arg_bound.insert(&a.name, arg_span.clone());
                let sid = self.reserve_stmt();
                let target = self.resolve_assign(&a.name, sid);
                let val_id = self.reserve_expr();
                self.stmts[sid.0 as usize] = CompiledStmt::Assign {
                    target,
                    name: a.name.clone(),
                    name_span: a.name_span.clone(),
                    optional: a.optional_span.is_some(),
                    op: a.op,
                    value: val_id,
                    value_span: exec_span(&a.value).clone(),
                    span: a.span.clone(),
                    member_kind,
                    guard_mode: AssignGuardMode::PendingGuardedArg,
                };
                compiled_stmts.push(sid);
                expr_work.push((&a.value, val_id));
                idx += 1;
            }
        }

        // 2. Interleave member guards with their initializers in text order.
        for v in vars {
            if idx < statements.len()
                && let Statement::Assign(a) = &statements[idx]
                && a.name == v.name
            {
                idx += 1;
                if let Some(ref g) = v.guard {
                    let cg = self.resolve_guard(g);
                    if v.mutable
                        && let Some(arg_sp) = ctor_arg_bound.get(&v.name)
                    {
                        let level_slot = level_slot_of(&mut self.boundaries, &v.name);
                        let check_span = if arg_sp.start.is_some() {
                            arg_sp.clone()
                        } else {
                            cg.span.clone()
                        };
                        let msid = self.reserve_stmt();
                        self.stmts[msid.0 as usize] = CompiledStmt::MemberGuard {
                            guard: cg.clone(),
                            mode: MemberGuardMode::InitCell {
                                level_slot,
                                check_span: Some(check_span),
                            },
                        };
                        compiled_stmts.push(msid);

                        let asid = self.reserve_stmt();
                        let target = self.resolve_assign(&a.name, asid);
                        let val_id = self.reserve_expr();
                        self.stmts[asid.0 as usize] = CompiledStmt::Assign {
                            target,
                            name: a.name.clone(),
                            name_span: a.name_span.clone(),
                            optional: a.optional_span.is_some(),
                            op: a.op,
                            value: val_id,
                            value_span: exec_span(&a.value).clone(),
                            span: if a.span.start.is_some() {
                                a.span.clone()
                            } else {
                                cg.span.clone()
                            },
                            member_kind,
                            guard_mode: AssignGuardMode::Normal,
                        };
                        compiled_stmts.push(asid);
                        expr_work.push((&a.value, val_id));
                    } else {
                        let guard_mode = if v.mutable {
                            AssignGuardMode::InitGuardedCell {
                                check_span: cg.span.clone(),
                                guard: cg,
                            }
                        } else {
                            AssignGuardMode::CheckedConstInit {
                                check_span: cg.span.clone(),
                                guard: cg,
                            }
                        };
                        let asid = self.reserve_stmt();
                        let target = self.resolve_assign(&a.name, asid);
                        let val_id = self.reserve_expr();
                        self.stmts[asid.0 as usize] = CompiledStmt::Assign {
                            target,
                            name: a.name.clone(),
                            name_span: a.name_span.clone(),
                            optional: a.optional_span.is_some(),
                            op: a.op,
                            value: val_id,
                            value_span: exec_span(&a.value).clone(),
                            span: a.span.clone(),
                            member_kind,
                            guard_mode,
                        };
                        compiled_stmts.push(asid);
                        expr_work.push((&a.value, val_id));
                    }
                } else {
                    let asid = self.reserve_stmt();
                    let target = self.resolve_assign(&a.name, asid);
                    let val_id = self.reserve_expr();
                    self.stmts[asid.0 as usize] = CompiledStmt::Assign {
                        target,
                        name: a.name.clone(),
                        name_span: a.name_span.clone(),
                        optional: a.optional_span.is_some(),
                        op: a.op,
                        value: val_id,
                        value_span: exec_span(&a.value).clone(),
                        span: a.span.clone(),
                        member_kind,
                        guard_mode: AssignGuardMode::Normal,
                    };
                    compiled_stmts.push(asid);
                    expr_work.push((&a.value, val_id));
                }
            } else if let Some(ref g) = v.guard {
                let cg = self.resolve_guard(g);
                let sid = self.reserve_stmt();
                if v.mutable {
                    let level_slot = level_slot_of(&mut self.boundaries, &v.name);
                    let check_span = ctor_arg_bound.get(&v.name).map(|sp| {
                        if sp.start.is_some() {
                            sp.clone()
                        } else {
                            cg.span.clone()
                        }
                    });
                    self.stmts[sid.0 as usize] = CompiledStmt::MemberGuard {
                        guard: cg,
                        mode: MemberGuardMode::InitCell {
                            level_slot,
                            check_span,
                        },
                    };
                } else if let Some(arg_sp) = ctor_arg_bound.get(&v.name) {
                    let level_slot = level_slot_of(&mut self.boundaries, &v.name);
                    let check_span = if arg_sp.start.is_some() {
                        arg_sp.clone()
                    } else {
                        cg.span.clone()
                    };
                    self.stmts[sid.0 as usize] = CompiledStmt::MemberGuard {
                        guard: cg,
                        mode: MemberGuardMode::CheckCell {
                            level_slot,
                            check_span,
                        },
                    };
                } else {
                    let slot = self
                        .boundaries
                        .last_mut()
                        .expect("ctor boundary")
                        .alloc_slot();
                    self.boundaries
                        .last_mut()
                        .expect("ctor boundary")
                        .ctor_body_guard_slots
                        .insert(v.name.clone(), (slot, cg.span.clone()));
                    self.stmts[sid.0 as usize] = CompiledStmt::MemberGuard {
                        guard: cg,
                        mode: MemberGuardMode::StoreLocal(slot),
                    };
                }
                compiled_stmts.push(sid);
            }
        }

        // 3. Any remaining trailing init statements.
        while idx < statements.len() {
            let sid = self.reserve_stmt();
            compiled_stmts.push(sid);
            stack.push(CompileWork::Stmt {
                ast: &statements[idx],
                target_id: sid,
            });
            idx += 1;
        }

        // 4. Static-member-scoped method/helper guards (at the end of the
        //    static declaration phase, just before any `static { ... }` block).
        for smg in static_member_guards {
            let cg = self.resolve_guard(smg.guard);
            let sid = self.reserve_stmt();
            self.stmts[sid.0 as usize] = CompiledStmt::MemberGuard {
                guard: cg,
                mode: MemberGuardMode::StoreStaticGuard {
                    is_helper: smg.is_helper,
                    fn_idx: smg.fn_idx,
                    arg_idx: smg.arg_idx,
                    optional: smg.optional,
                },
            };
            compiled_stmts.push(sid);
        }

        let compiled_result = if let Some(res) = result {
            let res_id = self.reserve_expr();
            stack.push(CompileWork::Expr {
                ast: &res.expr,
                target_id: res_id,
            });
            Some(CompiledBlockResult {
                optional: res.optional,
                expr: res_id,
                expr_span: res.expr.span().clone(),
            })
        } else {
            None
        };
        self.exprs[body_id.0 as usize] = CompiledExpr::Block {
            stmts: compiled_stmts,
            result: compiled_result,
            breaker: None,
            is_breaker_reachable: false,
            is_break_target: false,
            span: Span::default(),
        };
        for (ast, eid) in expr_work.into_iter().rev() {
            stack.push(CompileWork::Expr {
                ast,
                target_id: eid,
            });
        }
    }
}

fn stmt_span(stmt: &Statement) -> &Span {
    match stmt {
        Statement::Const(c) => &c.span,
        Statement::Let(l) => &l.span,
        Statement::Assign(a) => &a.span,
        Statement::Fn(f) => &f.span,
        Statement::Class(c) => &c.span,
        Statement::Expr(e) => e.span(),
    }
}

/// Mirrors JS `Translator.#simpleConstructorElseNull` to determine whether the
/// constructor is a synthesized pass-through default constructor
/// (`ctor_is_default_pass`) and whether it is a simple zero-arg constructor
/// (`ctor_is_simple_zero_arg`, reporting `MethodArgCount("op new")` instead of
/// `FunctionArgCount`).
fn classify_simple_ctor(class_def: &ClassDef) -> (bool, bool) {
    let ctor = &class_def.instance_constructor;
    let ivar_names: HashSet<&Wtf8String> =
        class_def.instance_vars.iter().map(|v| &v.name).collect();
    let two_rests = ctor.params.len() == 2
        && ctor.params[0].kind == ParamKind::Rest
        && ctor.params[0].guard.is_none()
        && ctor.params[0].span.start.is_none()
        && ctor.params[1].kind == ParamKind::KeywordRest
        && ctor.params[1].guard.is_none()
        && ctor.params[1].span.start.is_none();
    let args_name = if two_rests {
        ctor.params[0].name.as_ref()
    } else {
        None
    };
    let kw_name = if two_rests {
        ctor.params[1].name.as_ref()
    } else {
        None
    };
    let pass = matches!(
        (args_name, kw_name),
        (Some(an), Some(kn)) if !ivar_names.contains(an) && !ivar_names.contains(kn)
    );
    if !pass && !ctor.params.is_empty() {
        return (false, false);
    }

    let mut calls = 0usize;
    let mut has_post = false;
    let mut cur: Option<&Expr> = Some(ctor.body.as_ref());
    while let Some(e) = cur {
        let Expr::Block {
            breaker: None,
            statements,
            result,
            ..
        } = e
        else {
            return (false, false);
        };
        for st in statements {
            match st {
                Statement::Assign(a) if a.op.is_none() && ivar_names.contains(&a.name) => {
                    if calls > 0 {
                        has_post = true;
                    }
                }
                Statement::Expr(expr) => {
                    let is_ok_super = if let Expr::SuperConstruct { args, .. } = expr.as_ref() {
                        if pass {
                            args.len() == 2
                                && matches!(
                                    &args[0],
                                    CallArg::Spread { expr: e0, .. }
                                        if matches!(e0.as_ref(), Expr::Var { name, .. } if Some(name) == args_name)
                                )
                                && matches!(
                                    &args[1],
                                    CallArg::KeywordSpread { expr: e1, .. }
                                        if matches!(e1.as_ref(), Expr::Var { name, .. } if Some(name) == kw_name)
                                )
                        } else {
                            args.is_empty()
                        }
                    } else {
                        false
                    };
                    if is_ok_super {
                        calls += 1;
                    } else {
                        return (false, false);
                    }
                }
                _ => return (false, false),
            }
        }
        cur = result.as_ref().map(|r| r.expr.as_ref());
    }

    if calls != 1 || (pass && has_post) {
        return (false, false);
    }

    let guarded_consts: HashSet<&Wtf8String> = class_def
        .instance_vars
        .iter()
        .filter(|v| !v.mutable && v.guard.is_some())
        .map(|v| &v.name)
        .collect();
    if !guarded_consts.is_empty() {
        let Expr::Block {
            breaker: None,
            statements,
            result: Some(res),
            ..
        } = ctor.body.as_ref()
        else {
            return (false, false);
        };
        if !res.optional
            || !statements.iter().all(|st| {
                matches!(st, Statement::Assign(a) if a.op.is_none() && ivar_names.contains(&a.name))
            })
        {
            return (false, false);
        }
        let mut idx = 0usize;
        for v in &class_def.instance_vars {
            if idx < statements.len()
                && let Statement::Assign(a) = &statements[idx]
                && a.name == v.name
            {
                idx += 1;
            } else if guarded_consts.contains(&v.name) {
                return (false, false);
            }
        }
    }

    (pass, !pass)
}

fn span_over(first: &Span, last: &Span) -> Span {
    match (first.start, last.start, last.length) {
        (Some(s1), Some(s2), Some(len2)) if s2 + len2 >= s1 => Span {
            path: first.path.clone().or_else(|| last.path.clone()),
            start: Some(s1),
            length: Some((s2 + len2) - s1),
        },
        _ => first.clone(),
    }
}

fn plan_array_steps(items: &[ArrayItem], literal_span: &Span) -> Vec<ArrayStep> {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum PieceKind {
        Literal,
        Elements,
        HoleRun,
        Optional,
        Spread,
        Pairs,
        Holes,
        Opt,
    }
    struct RawPiece {
        kind: PieceKind,
        start: usize,
        end: usize,
        span: Span,
    }

    let mut pieces: Vec<RawPiece> = Vec::new();
    for (idx, item) in items.iter().enumerate() {
        let kind = match item {
            ArrayItem::LitHoles { .. } => PieceKind::Literal,
            ArrayItem::Element(e) if matches!(e.as_ref(), Expr::Literal { .. }) => {
                PieceKind::Literal
            }
            ArrayItem::Element(_) => PieceKind::Elements,
            ArrayItem::HoleRun { .. } => PieceKind::HoleRun,
            ArrayItem::OptionalElement { .. } => PieceKind::Optional,
            ArrayItem::Spread { .. } => PieceKind::Spread,
            ArrayItem::Indexed(entry) => match entry.value {
                ArrayIndexedValue::Expr(_) => PieceKind::Pairs,
                ArrayIndexedValue::Optional { .. } => PieceKind::Opt,
                ArrayIndexedValue::Hole(_) => PieceKind::Holes,
            },
        };
        let item_span = item.span();
        if matches!(
            kind,
            PieceKind::Literal | PieceKind::Elements | PieceKind::Pairs | PieceKind::Holes
        ) && let Some(last) = pieces.last_mut()
            && last.kind == kind
        {
            last.end = idx + 1;
            last.span = span_over(&last.span, item_span);
            continue;
        }
        pieces.push(RawPiece {
            kind,
            start: idx,
            end: idx + 1,
            span: item_span.clone(),
        });
    }

    if pieces.is_empty() {
        return Vec::new();
    }
    if pieces.len() == 1 {
        let only = &pieces[0];
        let kind = match only.kind {
            PieceKind::Literal => ArrayStepKind::Literal,
            PieceKind::Elements => ArrayStepKind::Elements,
            PieceKind::HoleRun => ArrayStepKind::InitialHoleRun {
                hole_span: literal_span.clone(),
            },
            PieceKind::Optional | PieceKind::Spread => ArrayStepKind::Concat,
            PieceKind::Pairs => ArrayStepKind::Pairs,
            PieceKind::Holes => ArrayStepKind::Holes,
            PieceKind::Opt => ArrayStepKind::Opt,
        };
        return vec![ArrayStep {
            kind,
            start: only.start,
            end: only.end,
            call_span: literal_span.clone(),
        }];
    }

    let mut steps = Vec::new();
    let mut chain_start: Option<Span> = None;
    let mut at = 0usize;

    match pieces[0].kind {
        PieceKind::Literal => {
            steps.push(ArrayStep {
                kind: ArrayStepKind::Literal,
                start: pieces[0].start,
                end: pieces[0].end,
                call_span: pieces[0].span.clone(),
            });
            chain_start = Some(pieces[0].span.clone());
            at = 1;
        }
        PieceKind::Elements => {
            steps.push(ArrayStep {
                kind: ArrayStepKind::Elements,
                start: pieces[0].start,
                end: pieces[0].end,
                call_span: pieces[0].span.clone(),
            });
            chain_start = Some(pieces[0].span.clone());
            at = 1;
        }
        PieceKind::HoleRun => {
            steps.push(ArrayStep {
                kind: ArrayStepKind::InitialHoleRun {
                    hole_span: pieces[0].span.clone(),
                },
                start: pieces[0].start,
                end: pieces[0].end,
                call_span: pieces[0].span.clone(),
            });
            chain_start = Some(pieces[0].span.clone());
            at = 1;
        }
        PieceKind::Optional
        | PieceKind::Spread
        | PieceKind::Pairs
        | PieceKind::Holes
        | PieceKind::Opt => {}
    }

    while at < pieces.len() {
        let k = pieces[at].kind;
        if matches!(
            k,
            PieceKind::Elements | PieceKind::Pairs | PieceKind::Holes | PieceKind::Opt
        ) {
            let p = &pieces[at];
            let first = chain_start.get_or_insert_with(|| p.span.clone());
            let call_span = if at + 1 == pieces.len() {
                literal_span.clone()
            } else {
                span_over(first, &p.span)
            };
            let kind = match k {
                PieceKind::Elements => ArrayStepKind::Elements,
                PieceKind::Pairs => ArrayStepKind::Pairs,
                PieceKind::Holes => ArrayStepKind::Holes,
                PieceKind::Opt => ArrayStepKind::Opt,
                _ => unreachable!(),
            };
            steps.push(ArrayStep {
                kind,
                start: p.start,
                end: p.end,
                call_span,
            });
            at += 1;
        } else {
            let group_start = at;
            while at < pieces.len()
                && matches!(
                    pieces[at].kind,
                    PieceKind::Literal
                        | PieceKind::HoleRun
                        | PieceKind::Optional
                        | PieceKind::Spread
                )
            {
                at += 1;
            }
            let first = chain_start.get_or_insert_with(|| pieces[group_start].span.clone());
            let call_span = if at == pieces.len() {
                literal_span.clone()
            } else {
                span_over(first, &pieces[at - 1].span)
            };
            steps.push(ArrayStep {
                kind: ArrayStepKind::Concat,
                start: pieces[group_start].start,
                end: pieces[at - 1].end,
                call_span,
            });
        }
    }

    steps
}

fn plan_record_steps(entries: &[RecordEntry], literal_span: &Span) -> Vec<RecordStep> {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum PieceKind {
        Literal,
        Pairs,
        Removals,
        Opt,
        Spread,
    }
    struct RawPiece {
        kind: PieceKind,
        start: usize,
        end: usize,
        span: Span,
    }

    let mut pieces: Vec<RawPiece> = Vec::new();
    for (idx, entry) in entries.iter().enumerate() {
        let kind = match entry {
            RecordEntry::Pair(pair) => match (&pair.key, &pair.value) {
                (RecordKey::Static(_), RecordValue::Expr(ve))
                    if matches!(ve.as_ref(), Expr::Literal { .. }) =>
                {
                    PieceKind::Literal
                }
                (_, RecordValue::Expr(_)) => PieceKind::Pairs,
                (_, RecordValue::Delete(_)) => PieceKind::Removals,
                (_, RecordValue::Optional(_)) => PieceKind::Opt,
            },
            RecordEntry::Spread { .. } => PieceKind::Spread,
        };
        let entry_span = entry.span();
        if kind != PieceKind::Opt
            && let Some(last) = pieces.last_mut()
            && last.kind == kind
        {
            last.end = idx + 1;
            last.span = span_over(&last.span, entry_span);
            continue;
        }
        pieces.push(RawPiece {
            kind,
            start: idx,
            end: idx + 1,
            span: entry_span.clone(),
        });
    }

    let mut steps = Vec::with_capacity(pieces.len());
    let mut chain_start: Option<Span> = None;
    let mut at = 0usize;
    if let Some(first_piece) = pieces.first() {
        match first_piece.kind {
            PieceKind::Literal => {
                steps.push(RecordStep {
                    kind: RecordStepKind::Literal,
                    start: first_piece.start,
                    end: first_piece.end,
                    call_span: if pieces.len() == 1 {
                        literal_span.clone()
                    } else {
                        first_piece.span.clone()
                    },
                });
                chain_start = Some(first_piece.span.clone());
                at = 1;
            }
            PieceKind::Pairs => {
                steps.push(RecordStep {
                    kind: RecordStepKind::Pairs {
                        method_name: "record",
                    },
                    start: first_piece.start,
                    end: first_piece.end,
                    call_span: if pieces.len() == 1 {
                        literal_span.clone()
                    } else {
                        first_piece.span.clone()
                    },
                });
                chain_start = Some(first_piece.span.clone());
                at = 1;
            }
            PieceKind::Removals | PieceKind::Opt | PieceKind::Spread => {}
        }
    }

    while at < pieces.len() {
        let p = &pieces[at];
        match p.kind {
            PieceKind::Pairs | PieceKind::Removals | PieceKind::Opt => {
                let first = chain_start.get_or_insert_with(|| p.span.clone());
                let call_span = if at + 1 == pieces.len() {
                    literal_span.clone()
                } else {
                    span_over(first, &p.span)
                };
                let kind = match p.kind {
                    PieceKind::Pairs => RecordStepKind::Pairs {
                        method_name: "with",
                    },
                    PieceKind::Removals => RecordStepKind::Removals,
                    PieceKind::Opt => RecordStepKind::Opt,
                    _ => unreachable!(),
                };
                steps.push(RecordStep {
                    kind,
                    start: p.start,
                    end: p.end,
                    call_span,
                });
                at += 1;
            }
            PieceKind::Literal | PieceKind::Spread => {
                let group_start = at;
                while at < pieces.len()
                    && matches!(pieces[at].kind, PieceKind::Literal | PieceKind::Spread)
                {
                    at += 1;
                }
                let first = chain_start.get_or_insert_with(|| pieces[group_start].span.clone());
                let call_span = if at == pieces.len() {
                    literal_span.clone()
                } else {
                    span_over(first, &pieces[at - 1].span)
                };
                steps.push(RecordStep {
                    kind: RecordStepKind::Overlay,
                    start: pieces[group_start].start,
                    end: pieces[at - 1].end,
                    call_span,
                });
            }
        }
    }

    steps
}

fn plan_kw_steps(args: &[CallArg], args_span: &Span) -> Vec<KwStep> {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum PieceKind {
        Literal,
        Pairs,
        Opt,
        Records,
    }
    struct RawPiece {
        kind: PieceKind,
        start: usize,
        end: usize,
        span: Span,
    }

    let kw_start = args
        .iter()
        .position(|a| matches!(a, CallArg::Keyword(_) | CallArg::KeywordSpread { .. }))
        .unwrap_or(args.len());
    if kw_start == args.len() {
        return Vec::new();
    }

    let mut pieces: Vec<RawPiece> = Vec::new();
    for (idx, arg) in args.iter().enumerate().skip(kw_start) {
        let (kind, span) = match arg {
            CallArg::Keyword(kw) => {
                let kind = match (&kw.key, &kw.value) {
                    (RecordKey::Static(_), KeywordArgValue::Expr(ve))
                        if matches!(ve.as_ref(), Expr::Literal { .. }) =>
                    {
                        PieceKind::Literal
                    }
                    (_, KeywordArgValue::Expr(_)) => PieceKind::Pairs,
                    (_, KeywordArgValue::Optional { .. }) => PieceKind::Opt,
                };
                (kind, kw.span.clone())
            }
            CallArg::KeywordSpread { span, .. } => (PieceKind::Records, span.clone()),
            _ => continue,
        };
        if kind != PieceKind::Opt
            && let Some(last) = pieces.last_mut()
            && last.kind == kind
        {
            last.end = idx + 1;
            last.span = span_over(&last.span, &span);
            continue;
        }
        pieces.push(RawPiece {
            kind,
            start: idx,
            end: idx + 1,
            span,
        });
    }

    if pieces.len() == 1 {
        let only = &pieces[0];
        let kind = match only.kind {
            PieceKind::Literal => KwStepKind::Literal,
            PieceKind::Pairs => KwStepKind::Pairs {
                method_name: "record",
            },
            PieceKind::Opt => KwStepKind::Opt,
            PieceKind::Records => KwStepKind::Overlay,
        };
        return vec![KwStep {
            kind,
            start: only.start,
            end: only.end,
            call_span: args_span.clone(),
        }];
    }

    let mut steps = Vec::with_capacity(pieces.len());
    let mut chain_span: Option<Span> = None;
    let mut next = 0usize;

    match pieces[0].kind {
        PieceKind::Literal => {
            steps.push(KwStep {
                kind: KwStepKind::Literal,
                start: pieces[0].start,
                end: pieces[0].end,
                call_span: pieces[0].span.clone(),
            });
            chain_span = Some(pieces[0].span.clone());
            next = 1;
        }
        PieceKind::Pairs => {
            steps.push(KwStep {
                kind: KwStepKind::Pairs {
                    method_name: "record",
                },
                start: pieces[0].start,
                end: pieces[0].end,
                call_span: pieces[0].span.clone(),
            });
            chain_span = Some(pieces[0].span.clone());
            next = 1;
        }
        PieceKind::Opt | PieceKind::Records => {}
    }

    while next < pieces.len() {
        let p = &pieces[next];
        match p.kind {
            PieceKind::Opt => {
                let combined = match &chain_span {
                    Some(prev) => span_over(prev, &p.span),
                    None => p.span.clone(),
                };
                chain_span = Some(combined.clone());
                next += 1;
                let call_span = if next == pieces.len() {
                    args_span.clone()
                } else {
                    combined
                };
                steps.push(KwStep {
                    kind: KwStepKind::Opt,
                    start: p.start,
                    end: p.end,
                    call_span,
                });
            }
            PieceKind::Pairs => {
                let combined = match &chain_span {
                    Some(prev) => span_over(prev, &p.span),
                    None => p.span.clone(),
                };
                chain_span = Some(combined.clone());
                next += 1;
                let call_span = if next == pieces.len() {
                    args_span.clone()
                } else {
                    combined
                };
                steps.push(KwStep {
                    kind: KwStepKind::Pairs {
                        method_name: "with",
                    },
                    start: p.start,
                    end: p.end,
                    call_span,
                });
            }
            PieceKind::Records | PieceKind::Literal => {
                let group_start = p.start;
                let mut group_end = p.end;
                while next < pieces.len()
                    && matches!(pieces[next].kind, PieceKind::Records | PieceKind::Literal)
                {
                    let cur = &pieces[next];
                    let combined = match &chain_span {
                        Some(prev) => span_over(prev, &cur.span),
                        None => cur.span.clone(),
                    };
                    chain_span = Some(combined);
                    group_end = cur.end;
                    next += 1;
                }
                let call_span = if next == pieces.len() {
                    args_span.clone()
                } else {
                    chain_span.clone().expect("chain span populated")
                };
                steps.push(KwStep {
                    kind: KwStepKind::Overlay,
                    start: group_start,
                    end: group_end,
                    call_span,
                });
            }
        }
    }

    steps
}
