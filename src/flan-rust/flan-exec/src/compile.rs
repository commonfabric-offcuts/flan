//! Single-pass iterative lexical slot and flat-capture compiler translating
//! canonical [`flan_ast::core_ast::CoreProgram`] once into an immutable
//! `Rc<CodeUnit>`.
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

use flan_ast::core_ast::{
    CoreArgKind, CoreBlock, CoreBlockDef, CoreBlockStmt, CoreCall, CoreClass, CoreClassVar,
    CoreExpr, CoreFunction, CoreIf, CoreMessage, CoreProgram, CoreResultGuard, CoreVarDef,
    CoreVarRef,
};
use flan_ast::{BinaryOp, CLASS_NAME, THIS_NAME, UnaryOp};
use flan_data_model::Value;
use flan_parse::{BindingKind, VatProgram};
use flan_util::{FlanStringAtom, Span};

use crate::heap::{CellId, ResolvedFnGuards};
use crate::runtime_value::{BuiltinClass, ClassObject, RuntimeValue};
use crate::source::{NO_SPAN, SourceEntry, span_non_empty};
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

/// Per-AST-node fixed `iota` ID overrides and ownless-function annotations
/// (`IotaPlan` in JS), used when compiling a desugared vat program or system
/// Flan module.
#[derive(Default)]
pub(crate) struct IotaPlan {
    /// Fixed `iota` IDs for specific [`CoreFunction`] AST nodes (by node pointer).
    pub(crate) func_iotas: HashMap<*const CoreFunction, i64>,
    /// Fixed `(class_iota, metaclass_iota, optional_object_iota)` for specific
    /// [`CoreClass`] AST nodes (by node pointer).
    pub(crate) class_iotas: HashMap<*const CoreClass, (i64, i64, Option<i64>)>,
    /// [`CoreFunction`] AST nodes that do not bind their own name (`(anonymous)`)
    /// inside their own body (`OwnlessFunctions` in JS).
    pub(crate) ownless_fns: HashSet<*const CoreFunction>,
    /// Optional desugaring outermost call (`main(...)` or `vatBody(...)`) whose
    /// activation frame ends stack traces (`CallSite.isOutermost`).
    pub(crate) outermost_call: Option<*const CoreCall>,
    /// Synthetic desugaring functions that are none of the program's text and
    /// therefore never inherit enclosing program spans (`IotaPlan.isUnlocated`).
    pub(crate) unlocated_fns: HashSet<*const CoreFunction>,
}

impl IotaPlan {
    /// Builds the `IotaPlan` for a program desugared for a vat
    /// (`IotaPlan.forDesugaring`).
    pub(crate) fn for_desugaring(vat_prog: &VatProgram) -> Self {
        let mut plan = Self::default();
        let init_ptr = vat_prog.init_fn() as *const CoreFunction;
        plan.func_iotas.insert(init_ptr, system_iotas::INTERNAL_ID);
        plan.ownless_fns.insert(init_ptr);
        plan.outermost_call = vat_prog.outermost_call().map(|c| c as *const CoreCall);

        if let Some((body_fn, emit_fn, face_cls)) = vat_prog.top_level_parts() {
            plan.unlocated_fns.insert(init_ptr);
            plan.unlocated_fns.insert(emit_fn as *const CoreFunction);
            plan.unlocated_fns
                .insert(face_cls.instance_constructor.as_ref() as *const CoreFunction);
            for method in &face_cls.instance_methods {
                plan.unlocated_fns.insert(method as *const CoreFunction);
            }

            let body_ptr = body_fn as *const CoreFunction;
            plan.func_iotas.insert(body_ptr, system_iotas::INTERNAL_ID);
            plan.ownless_fns.insert(body_ptr);
            plan.func_iotas.insert(
                emit_fn as *const CoreFunction,
                system_iotas::id_of("vat emit"),
            );
            plan.class_iotas.insert(
                face_cls as *const CoreClass,
                (
                    system_iotas::id_of("vat face.class"),
                    system_iotas::id_of("vat face.class.class"),
                    Some(system_iotas::id_of("vat face")),
                ),
            );
        }

        plan
    }
}

/// External environment snapshot supplied by [`Session`](crate::Session) when
/// compiling a program, module, or REPL entry.
pub(crate) struct CompileEnv<'a> {
    pub(crate) imports: &'a HashMap<FlanStringAtom, RuntimeValue>,
    pub(crate) prelude: &'a HashMap<FlanStringAtom, RuntimeValue>,
    pub(crate) grants: &'a HashMap<FlanStringAtom, RuntimeValue>,
    pub(crate) top_level: &'a HashMap<FlanStringAtom, TopLevelEntry>,
    pub(crate) auto_last_value: bool,
    pub(crate) last_value: Option<&'a RuntimeValue>,
    pub(crate) is_repl: bool,
    /// Number of synthesized outer top-level [`CoreBlock`]s, each of them the
    /// result of the one around it, or its last statement (used for REPL
    /// top-level binding persistence and system module exported-definition
    /// `IotaPlan` assignment).
    pub(crate) top_block_depth: usize,
    /// When compiling a system Flan module (`<scheme>:<name>`), the module's
    /// source name used to look up exported function/class `IotaPlan` IDs.
    pub(crate) module_iota_source: Option<&'a str>,
    /// Exported top-level definition names of a system Flan module.
    pub(crate) module_exports: Option<&'a HashSet<FlanStringAtom>>,
    /// Optional per-node `IotaPlan` (for vat desugarings).
    pub(crate) iota_plan: Option<&'a IotaPlan>,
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
    pub(crate) is_opt: bool,
}

/// Top-level declaration produced by compiling a REPL entry, committed from
/// the root frame's `locals` when the entry succeeds.
#[derive(Clone, Debug)]
pub(crate) struct TopLevelBindingSpec {
    pub(crate) name: FlanStringAtom,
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
    /// Resolved to an immutable binding (`const`, arg, catch, import, grant, etc.).
    NotAVariable,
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
    pub(crate) name: FlanStringAtom,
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
    pub(crate) key: FlanStringAtom,
    pub(crate) slot: Option<u32>,
    pub(crate) optional: bool,
}

/// One argument guard check to execute on function entry in declaration order.
#[derive(Clone, Copy, Debug)]
pub(crate) struct ArgGuardCheckSpec {
    /// Local slot holding the bound argument value (including guarded placeholders).
    pub(crate) slot: u32,
    /// Index into `FuncCode::arg_guards` / `ResolvedFnGuards::arg_guards`.
    pub(crate) guard_idx: u32,
}

/// Immutable compiled function prototype stored inside [`CodeUnit::funcs`].
#[derive(Clone, Debug)]
pub(crate) struct FuncCode {
    pub(crate) name: Option<FlanStringAtom>,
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
    /// The guards' values, if each is a constant (or if there are none): what's made from
    /// this code shares them.
    pub(crate) const_guards: Option<Rc<ResolvedFnGuards>>,
    pub(crate) result_opt: bool,
    pub(crate) body: ExprId,
    pub(crate) body_span: Span,
    /// Locating span of the function itself (its own span, or that of the
    /// nearest enclosing AST node up to the program, with inherited path).
    pub(crate) enclosing_span: Span,
    /// Locating span for errors arising inside `body` (the unwrapped
    /// `"break return"` block's span if non-empty, else `enclosing_span`).
    pub(crate) body_enclosing_span: Span,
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
            const_guards: None,
            result_opt: true,
            body: ExprId(0),
            body_span: Span::default(),
            enclosing_span: Span::default(),
            body_enclosing_span: Span::default(),
            iota_override: None,
        }
    }
}

/// Compiled instance or static variable metadata inside a [`ClassCode`].
#[derive(Clone, Debug)]
pub(crate) struct CompiledClassVar {
    pub(crate) name: FlanStringAtom,
    pub(crate) level_slot: u32,
    pub(crate) member_class: bool,
}

/// Immutable compiled class prototype stored inside [`CodeUnit::classes`].
#[derive(Clone, Debug)]
pub(crate) struct ClassCode {
    pub(crate) name: Option<FlanStringAtom>,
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
    pub(crate) ctor_is_default_pass: bool,
    pub(crate) ctor_is_simple_zero_arg: bool,
    pub(crate) methods: Vec<(FlanStringAtom, FuncCodeId)>,
    pub(crate) final_method_names: HashSet<FlanStringAtom>,
    pub(crate) helpers: Vec<(FlanStringAtom, FuncCodeId, u32)>,
    pub(crate) has_statics: bool,
    pub(crate) static_level_slot_count: u32,
    pub(crate) static_this_slot: u32,
    pub(crate) static_class_slot: u32,
    pub(crate) static_vars: Vec<CompiledClassVar>,
    pub(crate) static_ctor: Option<FuncCodeId>,
    pub(crate) static_methods: Vec<(FlanStringAtom, FuncCodeId)>,
    pub(crate) static_final_method_names: HashSet<FlanStringAtom>,
    pub(crate) static_helpers: Vec<(FlanStringAtom, FuncCodeId, u32)>,
    /// Optional fixed `(class_iota, metaclass_iota)` from a system module's or
    /// vat desugaring's `IotaPlan`.
    pub(crate) iota_override: Option<(i64, i64)>,
    /// Optional fixed instance `iota` ID (for a top-level vat's face object).
    pub(crate) object_iota_override: Option<i64>,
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
            object_iota_override: None,
        }
    }
}

/// One definition inside a mixed `fn`/`class` run ([`CompiledStmt::DefRun`]).
#[derive(Clone, Copy, Debug)]
pub(crate) enum CompiledDef {
    Fn(FuncCodeId),
    Class(ClassCodeId),
}

/// One compiled static positional argument and its span.
pub(crate) type PosArg = (ExprId, Span);

/// One compiled static keyword argument `(name, value_expr, span)`.
pub(crate) type KwArg = (FlanStringAtom, ExprId, Span);

/// One step in a [`CompiledExpr::RecordChain`].
#[derive(Clone, Debug)]
pub(crate) enum RecordChainStep {
    /// `.overlay(args...)` call at `span`.
    Overlay { args: Vec<PosArg>, span: Span },
    /// `.without(args...)` call at `span`.
    Without { args: Vec<PosArg>, span: Span },
}

impl RecordChainStep {
    /// Returns the call's arguments, and its span.
    pub(crate) fn parts(&self) -> (&[PosArg], &Span) {
        match self {
            Self::Overlay { args, span } | Self::Without { args, span } => (args, span),
        }
    }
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

/// Receiver target for dynamic message application (`ApplyParts` /
/// `ApplyMessage`).
#[derive(Clone, Copy, Debug)]
pub(crate) enum CallTargetSpec {
    /// Normal target expression.
    Expr(ExprId),
    /// `super` dispatch (`this` viewed through `class`'s superclass).
    Super { this_loc: VarLoc, class_loc: VarLoc },
    /// Dynamic `super(...)` constructor invocation.
    SuperConstruct,
}

/// Compiled statement inside [`CodeUnit::stmts`].
#[derive(Clone, Debug)]
pub(crate) enum CompiledStmt {
    Placeholder,
    Const(CompiledConst),
    Let(CompiledLet),
    Assign(CompiledAssign),
    /// Mutually-recursive group of adjacent function-only statements.
    FuncsRun {
        entries: Vec<(u32, FuncCodeId)>,
    },
    /// Mutually-recursive group containing at least one `class` statement
    /// (3-pass `FuncsExec` with `PendingCells`).
    DefRun {
        entries: Vec<(u32, FlanStringAtom, CompiledDef)>,
        span: Span,
    },
    /// Text-order member guard evaluation in a class constructor.
    MemberGuard {
        guard: CompiledGuardRef,
        mode: MemberGuardMode,
    },
    Expr(ExprId),
}
/// A `const` statement.
#[derive(Clone, Debug)]
pub(crate) struct CompiledConst {
    pub(crate) slot: u32,
    pub(crate) optional: bool,
    pub(crate) guard: Option<CompiledGuardRef>,
    pub(crate) value: ExprId,
    pub(crate) value_span: Span,
    pub(crate) stmt_span: Span,
}

/// A `let` statement.
#[derive(Clone, Debug)]
pub(crate) struct CompiledLet {
    pub(crate) slot: u32,
    pub(crate) optional: bool,
    pub(crate) boxed: bool,
    pub(crate) guard: Option<CompiledGuardRef>,
    pub(crate) value: Option<ExprId>,
    pub(crate) value_span: Option<Span>,
    pub(crate) stmt_span: Span,
}

/// An assignment to a variable.
#[derive(Clone, Debug)]
pub(crate) struct CompiledAssign {
    pub(crate) target: AssignTarget,
    pub(crate) name: FlanStringAtom,
    pub(crate) optional: bool,
    /// Whether the target variable was declared with `?` (`true` for
    /// non-variable targets so `NotAVariable` / `Unbound` reports cleanly).
    pub(crate) target_opt: bool,
    pub(crate) value: ExprId,
    pub(crate) value_span: Span,
    pub(crate) span: Span,
    /// Whether this assignment targets an instance or static variable
    /// inside its constructor (controls `void` error description).
    pub(crate) member_kind: MemberVarKind,
    pub(crate) guard_mode: AssignGuardMode,
}

/// Compiled expression inside [`CodeUnit::exprs`].
#[derive(Clone, Debug)]
pub(crate) enum CompiledExpr {
    Placeholder,
    Literal(ConstIdx),
    Void,
    Var {
        loc: VarLoc,
        name: FlanStringAtom,
        span: Span,
    },
    Unary(CompiledUnary),
    Binary(CompiledBinary),
    Logical(CompiledLogical),
    VoidWrangler {
        operands: Vec<ExprId>,
        span: Span,
    },
    IsPresent {
        expr: ExprId,
        span: Span,
    },
    IsVoid {
        expr: ExprId,
        span: Span,
    },
    GuardCheck(CompiledGuardCheck),
    If(CompiledIf),
    Block(CompiledBlock),
    Loop {
        body: ExprId,
        span: Span,
    },
    Try(CompiledTry),
    Throw(CompiledThrow),
    Get(CompiledGet),
    Call(CompiledCall),
    MessageLiteral(CompiledMessageLiteral),
    ApplyParts(CompiledApplyParts),
    ApplyMessage(CompiledApplyMessage),
    Index(CompiledIndex),
    MakeFn(FuncCodeId),
    MakeClass(ClassCodeId),
    SuperConstruct(CompiledSuperConstruct),
    SuperGet(CompiledSuperGet),
    SuperMethodCall(CompiledSuperMethodCall),
    StaticRef(CompiledStaticRef),
    Return(CompiledReturn),
    LocalBreak(CompiledLocalBreak),
    /// Chain of 2+ `.overlay(...)` / `.without(...)` calls rooted at a
    /// guaranteed `Record` literal (e.g. `{}.overlay(...).without(...)...`).
    /// Mutates a uniquely-owned map in place when 2+ operands combine so
    /// alternating overlays and deletes run in O(N log N).
    RecordChain {
        base: ConstIdx,
        steps: Vec<RecordChainStep>,
    },
    /// Evaluates `expr`, and gives an error of it which has no span its own. It
    /// stands for a part of the AST which is fused with the one around it
    /// (`Message`, `Call(@message)`, `Call(@array)`).
    SpanWrap {
        expr: ExprId,
        span: Span,
    },
}
/// A check of an expression's value against a guard, evaluated after it.
#[derive(Clone, Debug)]
pub(crate) struct CompiledGuardCheck {
    pub(crate) expr: ExprId,
    pub(crate) expr_span: Span,
    pub(crate) guard: CompiledGuardRef,
    /// Whether the expression may produce `void`, which isn't checked.
    pub(crate) optional: bool,
    pub(crate) span: Span,
}

/// A call of a prefix operator.
#[derive(Clone, Debug)]
pub(crate) struct CompiledUnary {
    pub(crate) op: UnaryOp,
    pub(crate) operand: ExprId,
    pub(crate) span: Span,
}

/// A call of an infix operator which evaluates both of its operands.
#[derive(Clone, Debug)]
pub(crate) struct CompiledBinary {
    pub(crate) op: BinaryOp,
    pub(crate) left: ExprId,
    pub(crate) left_span: Span,
    pub(crate) right: ExprId,
    pub(crate) right_span: Span,
    pub(crate) span: Span,
}

/// `&&` or `||`.
#[derive(Clone, Debug)]
pub(crate) struct CompiledLogical {
    pub(crate) is_and: bool,
    pub(crate) left: ExprId,
    pub(crate) left_span: Span,
    pub(crate) right: ExprId,
    pub(crate) right_span: Span,
    pub(crate) span: Span,
}

/// An `if`.
#[derive(Clone, Debug)]
pub(crate) struct CompiledIf {
    pub(crate) test: ExprId,
    pub(crate) test_span: Span,
    pub(crate) then_branch: ExprId,
    pub(crate) else_branch: Option<ExprId>,
    pub(crate) span: Span,
}

/// A block, named or not.
#[derive(Clone, Debug)]
pub(crate) struct CompiledBlock {
    pub(crate) stmts: Vec<StmtId>,
    pub(crate) result: Option<CompiledBlockResult>,
    /// Optional heap breaker binding `(local_slot, binding_name)`, set
    /// only when the block's breaker is observed as a value or captured
    /// across a closure boundary.
    pub(crate) breaker: Option<(u32, FlanStringAtom)>,
    /// Whether the program refers to the breaker other than to call its
    /// `break`, and so can reach it. If not, it takes no number.
    pub(crate) is_breaker_reachable: bool,
    /// Whether any direct same-frame `LocalBreak` targets this block.
    pub(crate) is_break_target: bool,
    pub(crate) span: Span,
}

/// A `try`, with a `catch`, a `finally`, or both.
#[derive(Clone, Debug)]
pub(crate) struct CompiledTry {
    pub(crate) body: ExprId,
    pub(crate) catch_slot: Option<u32>,
    pub(crate) handler: Option<ExprId>,
    pub(crate) finally_block: Option<ExprId>,
    pub(crate) span: Span,
    /// Its span, or if it has none, that of the nearest thing around which does.
    pub(crate) enclosing_span: Span,
}

/// A `throw`.
#[derive(Clone, Debug)]
pub(crate) struct CompiledThrow {
    pub(crate) problem: ExprId,
    pub(crate) problem_span: Span,
    pub(crate) keywords: Option<(ExprId, Span)>,
    pub(crate) span: Span,
}

/// A call of a getter.
#[derive(Clone, Debug)]
pub(crate) struct CompiledGet {
    pub(crate) target: ExprId,
    /// What it gets: `x`, for the method `get x`.
    pub(crate) name: FlanStringAtom,
    /// The method's name in full, by which a user's class has it.
    pub(crate) method_name: FlanStringAtom,
    pub(crate) span: Span,
}

/// A call of a method by its name, or of a value.
#[derive(Clone, Debug)]
pub(crate) struct CompiledCall {
    pub(crate) target: ExprId,
    /// The method's name, or `None` for a call of the value itself.
    pub(crate) name: Option<FlanStringAtom>,
    pub(crate) pos_args: Vec<(ExprId, Span)>,
    pub(crate) kw_args: Vec<(FlanStringAtom, ExprId, Span)>,
    /// True when calling `.break(...)` on a `Var("break ...")` breaker
    /// reference, so `void` reports `"the value of a \`break\` or \`return\`"`.
    pub(crate) is_escape_call: bool,
    pub(crate) span: Span,
}

/// A message, with its arguments.
#[derive(Clone, Debug)]
pub(crate) struct CompiledMessageLiteral {
    pub(crate) name: FlanStringAtom,
    pub(crate) pos_args: Vec<(ExprId, Span)>,
    pub(crate) kw_args: Vec<(FlanStringAtom, ExprId, Span)>,
    pub(crate) span: Span,
}

/// A call whose arguments are given by an array, a record, or both.
#[derive(Clone, Debug)]
pub(crate) struct CompiledApplyParts {
    pub(crate) target: CallTargetSpec,
    pub(crate) name: FlanStringAtom,
    pub(crate) args: ExprId,
    pub(crate) args_span: Span,
    pub(crate) keywords: Option<(ExprId, Span)>,
    pub(crate) span: Span,
}

/// A call by a message which an expression gives.
#[derive(Clone, Debug)]
pub(crate) struct CompiledApplyMessage {
    pub(crate) target: CallTargetSpec,
    pub(crate) message: ExprId,
    pub(crate) message_span: Span,
    pub(crate) span: Span,
}

/// An index, as in `target[key]`.
#[derive(Clone, Debug)]
pub(crate) struct CompiledIndex {
    pub(crate) target: ExprId,
    pub(crate) key: ExprId,
    pub(crate) key_span: Span,
    pub(crate) span: Span,
}

/// A call of a superclass's constructor, `super(...)`.
#[derive(Clone, Debug)]
pub(crate) struct CompiledSuperConstruct {
    pub(crate) pos_args: Vec<(ExprId, Span)>,
    pub(crate) kw_args: Vec<(FlanStringAtom, ExprId, Span)>,
    pub(crate) span: Span,
}

/// A call of a getter of a superclass, `super.name`.
#[derive(Clone, Debug)]
pub(crate) struct CompiledSuperGet {
    pub(crate) this_loc: VarLoc,
    pub(crate) class_loc: VarLoc,
    pub(crate) method_name: FlanStringAtom,
    pub(crate) span: Span,
}

/// A call of a method of a superclass, `super.name(...)`.
#[derive(Clone, Debug)]
pub(crate) struct CompiledSuperMethodCall {
    pub(crate) this_loc: VarLoc,
    pub(crate) class_loc: VarLoc,
    pub(crate) name: FlanStringAtom,
    pub(crate) pos_args: Vec<(ExprId, Span)>,
    pub(crate) kw_args: Vec<(FlanStringAtom, ExprId, Span)>,
    pub(crate) span: Span,
}

/// A reference to a static variable through a class.
#[derive(Clone, Debug)]
pub(crate) struct CompiledStaticRef {
    pub(crate) target: ExprId,
    pub(crate) name: FlanStringAtom,
    pub(crate) stands_in: StaticRefContext,
    pub(crate) this_loc: Option<VarLoc>,
    pub(crate) span: Span,
}

/// A `return`.
#[derive(Clone, Debug)]
pub(crate) struct CompiledReturn {
    pub(crate) expr: Option<ExprId>,
    pub(crate) optional: bool,
    pub(crate) expr_span: Option<Span>,
    pub(crate) span: Span,
}

/// A `break` out of a block of the same function.
#[derive(Clone, Debug)]
pub(crate) struct CompiledLocalBreak {
    pub(crate) target_block: ExprId,
    pub(crate) expr: Option<ExprId>,
    pub(crate) optional: bool,
    pub(crate) expr_span: Option<Span>,
    pub(crate) span: Span,
}

impl CompiledExpr {
    /// Returns the expression's own span as it was compiled: with no path, if the program
    /// gives none there. It's empty for an expression which can't be the place of an error.
    pub(crate) fn span(&self) -> &Span {
        match self {
            Self::Var { span, .. }
            | Self::Unary(CompiledUnary { span, .. })
            | Self::Binary(CompiledBinary { span, .. })
            | Self::Logical(CompiledLogical { span, .. })
            | Self::VoidWrangler { span, .. }
            | Self::IsPresent { span, .. }
            | Self::IsVoid { span, .. }
            | Self::GuardCheck(CompiledGuardCheck { span, .. })
            | Self::If(CompiledIf { span, .. })
            | Self::Block(CompiledBlock { span, .. })
            | Self::Loop { span, .. }
            | Self::Try(CompiledTry { span, .. })
            | Self::Throw(CompiledThrow { span, .. })
            | Self::Get(CompiledGet { span, .. })
            | Self::Call(CompiledCall { span, .. })
            | Self::MessageLiteral(CompiledMessageLiteral { span, .. })
            | Self::ApplyParts(CompiledApplyParts { span, .. })
            | Self::ApplyMessage(CompiledApplyMessage { span, .. })
            | Self::Index(CompiledIndex { span, .. })
            | Self::SuperConstruct(CompiledSuperConstruct { span, .. })
            | Self::SuperGet(CompiledSuperGet { span, .. })
            | Self::SuperMethodCall(CompiledSuperMethodCall { span, .. })
            | Self::StaticRef(CompiledStaticRef { span, .. })
            | Self::Return(CompiledReturn { span, .. })
            | Self::LocalBreak(CompiledLocalBreak { span, .. })
            | Self::SpanWrap { span, .. } => span,
            Self::Placeholder
            | Self::Literal(_)
            | Self::Void
            | Self::MakeFn(_)
            | Self::MakeClass(_)
            | Self::RecordChain { .. } => &NO_SPAN,
        }
    }
}

/// Shared immutable compiled unit for one Flan program, module, or REPL entry.
pub(crate) struct CodeUnit {
    pub(crate) source: Rc<SourceEntry>,
    /// `true` for system Flan modules (`src/flan-system/`), whose non-exported
    /// allocations take internal iotas rather than consuming the vat's sequence.
    pub(crate) is_internal: bool,
    pub(crate) const_pool: Vec<RuntimeValue>,
    /// Indices into [`Self::const_pool`] whose values require GC tracing
    /// (functions, runtime containers, or vat-owned identity-bearing values).
    pub(crate) gc_const_indices: Vec<u32>,
    pub(crate) exprs: Vec<CompiledExpr>,
    pub(crate) stmts: Vec<CompiledStmt>,
    pub(crate) funcs: Vec<FuncCode>,
    pub(crate) classes: Vec<ClassCode>,
    pub(crate) root_expr: ExprId,
    pub(crate) program_span: Span,
    pub(crate) root_frame_size: u32,
    pub(crate) root_top_bindings: Vec<TopLevelBindingSpec>,
    /// Optional desugaring outermost call expression (`main(...)` or
    /// `vatBody(...)`) whose callee frame ends stack traces.
    pub(crate) outermost_call: Option<ExprId>,
}

fn span_or_default(sp: Option<&Span>) -> Span {
    sp.cloned().unwrap_or_default()
}

fn resolve_span_against(sp: Option<&Span>, around: &Span) -> Span {
    let Some(s) = sp.filter(|s| span_non_empty(s)) else {
        return Span::default();
    };
    if s.path.is_none() && around.path.is_some() {
        Span {
            path: around.path.clone(),
            start: s.start,
            length: s.length,
        }
    } else {
        s.clone()
    }
}

fn locating_span_against(sp: Option<&Span>, around: &Span) -> Span {
    let own = resolve_span_against(sp, around);
    if span_non_empty(&own) {
        own
    } else {
        around.clone()
    }
}

fn resolve_exec_span_against(expr: &CoreExpr, around: &Span) -> Span {
    match expr {
        CoreExpr::Block(b) if !b.result_opt && b.result.is_some() && b.breaker_name.is_none() => {
            let b_loc = locating_span_against(b.span.as_ref(), around);
            let res = resolve_span_against(stated_result_of(b).and_then(CoreExpr::span), &b_loc);
            if span_non_empty(&res) {
                res
            } else {
                resolve_span_against(b.span.as_ref(), around)
            }
        }
        _ => resolve_span_against(expr.span(), around),
    }
}

/// Mirrors JS `Translator.#statedResultOf`: unwraps synthesized inner
/// continuation blocks (whose span starts at their first var or func) to find
/// the written result expression of `block`.
fn stated_result_of(block: &CoreBlock) -> Option<&CoreExpr> {
    let mut cur = block.result.as_deref()?;
    while let CoreExpr::Block(b) = cur {
        let Some(next) = b.result.as_deref() else {
            break;
        };
        let first_start = b
            .vars
            .first()
            .and_then(|v| v.span.as_ref())
            .or_else(|| b.funcs.first().and_then(CoreBlockDef::span))
            .and_then(|s| s.start);
        let block_start = b.span.as_ref().and_then(|s| s.start);
        match (first_start, block_start) {
            (Some(s1), Some(s2)) if s1 == s2 => cur = next,
            _ => break,
        }
    }
    Some(cur)
}

/// Compiles canonical `program` once into a shared immutable `Rc<CodeUnit>`.
pub(crate) fn compile_core_program(
    program: &CoreProgram,
    source: Rc<SourceEntry>,
    env: &CompileEnv<'_>,
) -> Rc<CodeUnit> {
    let mut compiler = Compiler::new(source, env);
    compiler.compile_root(program);
    compiler.finish()
}

// ---------------------------------------------------------------------------
// Pattern recognizers over canonical CoreExpr
// ---------------------------------------------------------------------------

fn infix_op_from_name(name: &FlanStringAtom) -> Option<BinaryOp> {
    match name.as_ascii()? {
        "infix +" => Some(BinaryOp::Add),
        "infix -" => Some(BinaryOp::Sub),
        "infix *" => Some(BinaryOp::Mul),
        "infix /" => Some(BinaryOp::Div),
        "infix %" => Some(BinaryOp::Rem),
        "infix **" => Some(BinaryOp::Pow),
        "infix &" => Some(BinaryOp::BitAnd),
        "infix |" => Some(BinaryOp::BitOr),
        "infix ^" => Some(BinaryOp::BitXor),
        "infix <<" => Some(BinaryOp::Shl),
        "infix >>" => Some(BinaryOp::Shr),
        "infix as" => Some(BinaryOp::As),
        "infix instanceof" => Some(BinaryOp::InstanceOf),
        "infix ==" => Some(BinaryOp::Eq),
        "infix !=" => Some(BinaryOp::Ne),
        "infix <" => Some(BinaryOp::Lt),
        "infix <=" => Some(BinaryOp::Le),
        "infix >" => Some(BinaryOp::Gt),
        "infix >=" => Some(BinaryOp::Ge),
        "infix <=>" => Some(BinaryOp::Cmp),
        "infix :==:" => Some(BinaryOp::DataEq),
        "infix :!=:" => Some(BinaryOp::DataNe),
        "infix :<:" => Some(BinaryOp::DataLt),
        "infix :<=:" => Some(BinaryOp::DataLe),
        "infix :>:" => Some(BinaryOp::DataGt),
        "infix :>=:" => Some(BinaryOp::DataGe),
        "infix :<=>:" => Some(BinaryOp::DataCmp),
        _ => None,
    }
}

fn unary_op_from_name(name: &FlanStringAtom) -> Option<UnaryOp> {
    match name.as_ascii()? {
        "op !" => Some(UnaryOp::Not),
        "op ~" => Some(UnaryOp::BitNot),
        "op -" => Some(UnaryOp::Neg),
        "op +" => Some(UnaryOp::Pos),
        _ => None,
    }
}

fn strip_get_prefix(name: &FlanStringAtom) -> Option<FlanStringAtom> {
    name.strip_prefix("get ").filter(|rest| !rest.is_empty())
}

fn is_bool_literal(expr: &CoreExpr, expected: bool) -> bool {
    matches!(expr, CoreExpr::Literal(l) if matches!(l.value, Value::Boolean(b) if b == expected))
}

/// Recognizes the lowered shape of `a && b` or `a || b`:
/// - `a && b`: `If(a, If(b, true, false), false)`
/// - `a || b`: `If(a, true, If(b, true, false))`
fn match_logical_if(if_node: &CoreIf) -> Option<(bool, &CoreExpr, &CoreExpr)> {
    let else_expr = if_node.else_branch.as_deref()?;
    if is_bool_literal(else_expr, false)
        && let CoreExpr::If(inner) = &*if_node.then_branch
        && (inner.span.is_none() || inner.span == if_node.span)
        && is_bool_literal(&inner.then_branch, true)
        && inner
            .else_branch
            .as_deref()
            .is_some_and(|e| is_bool_literal(e, false))
    {
        return Some((true, &if_node.test, &inner.test));
    }
    if is_bool_literal(&if_node.then_branch, true)
        && let CoreExpr::If(inner) = else_expr
        && (inner.span.is_none() || inner.span == if_node.span)
        && is_bool_literal(&inner.then_branch, true)
        && inner
            .else_branch
            .as_deref()
            .is_some_and(|e| is_bool_literal(e, false))
    {
        return Some((false, &if_node.test, &inner.test));
    }
    None
}

/// Matches `intrinsics.message(#<name>, <args>[, <keywords>])`, mirroring JS
/// `Translator.#messagePartsOf`.
type MatchedMessageParts<'a> = (
    &'a FlanStringAtom,
    &'a CoreExpr,
    Option<&'a CoreExpr>,
    Option<&'a Span>,
    Option<&'a Span>,
);

fn match_message_parts(expr: &CoreExpr) -> Option<MatchedMessageParts<'_>> {
    let CoreExpr::Call(call) = expr else {
        return None;
    };
    if !matches!(&*call.target, CoreExpr::Intrinsics) {
        return None;
    }
    let CoreExpr::Message(msg) = &*call.message else {
        return None;
    };
    if msg.name.as_ascii() != Some("message")
        || !msg.keywords.is_empty()
        || !(2..=3).contains(&msg.args.len())
    {
        return None;
    }
    let CoreExpr::Literal(name_lit) = &msg.args[0] else {
        return None;
    };
    let Value::Symbol(ref sym) = name_lit.value else {
        return None;
    };
    Some((
        sym.as_atom(),
        &msg.args[1],
        msg.args.get(2),
        call.span.as_ref(),
        msg.span.as_ref(),
    ))
}

/// Matches the lowered optional-element block (`lower.rs`'s `opt_array_of`):
/// `Block { vars: [const opt = ?<e>], result: If(IsVoid(opt), [], intrinsics.array(opt)) }`.
fn match_opt_array_operand(expr: &CoreExpr) -> Option<(&CoreExpr, Option<&Span>, Option<&Span>)> {
    let CoreExpr::Block(b) = expr else {
        return None;
    };
    if b.breaker_name.is_some()
        || !b.funcs.is_empty()
        || !b.statements.is_empty()
        || b.vars.len() != 1
    {
        return None;
    }
    let var = &b.vars[0];
    if !var.opt || var.mutable || var.guard.is_some() {
        return None;
    }
    let Some(CoreExpr::If(if_node)) = b.result.as_deref() else {
        return None;
    };
    let CoreExpr::IsVoid(iv) = &*if_node.test else {
        return None;
    };
    let CoreExpr::VarRef(test_ref) = &*iv.expr else {
        return None;
    };
    if test_ref.name != var.name {
        return None;
    }
    let CoreExpr::Literal(then_lit) = &*if_node.then_branch else {
        return None;
    };
    if !matches!(&then_lit.value, Value::Array(a) if a.is_empty()) {
        return None;
    }
    let Some(CoreExpr::Call(else_call)) = if_node.else_branch.as_deref() else {
        return None;
    };
    if !matches!(&*else_call.target, CoreExpr::Intrinsics) {
        return None;
    }
    let CoreExpr::Message(msg) = &*else_call.message else {
        return None;
    };
    if msg.name.as_ascii() != Some("array") || !msg.keywords.is_empty() || msg.args.len() != 1 {
        return None;
    }
    let CoreExpr::VarRef(arg_ref) = &msg.args[0] else {
        return None;
    };
    if arg_ref.name != var.name {
        return None;
    }
    Some((&var.expr, b.span.as_ref(), var.span.as_ref()))
}

/// Returns whether `expr` is `intrinsics.record(...)`, as the keyword arguments of a call
/// are where each is written by itself.
fn is_call_of_record(expr: &CoreExpr) -> bool {
    matches!(expr, CoreExpr::Call(c) if matches!(&*c.target, CoreExpr::Intrinsics)
        && matches!(&*c.message, CoreExpr::Message(m) if m.name.as_ascii() == Some("record")))
}

/// If `args_expr` is `Literal([])` or `intrinsics.array(e0, e1, ...)`, returns
/// the static positional argument expressions slice (empty for `[]`) along with
/// any spans carried by the fused `Call(@array)` and its `Message`.
fn match_static_array_args(
    args_expr: &CoreExpr,
) -> Option<(&[CoreExpr], Option<&Span>, Option<&Span>)> {
    match args_expr {
        CoreExpr::Literal(l) if matches!(&l.value, Value::Array(a) if a.is_empty()) => {
            Some((&[], None, None))
        }
        CoreExpr::Call(c) if matches!(&*c.target, CoreExpr::Intrinsics) => {
            let CoreExpr::Message(m) = &*c.message else {
                return None;
            };
            if m.name.as_ascii() == Some("array") && m.keywords.is_empty() {
                Some((&m.args, c.span.as_ref(), m.span.as_ref()))
            } else {
                None
            }
        }
        _ => None,
    }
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
    is_opt: bool,
    is_cell: bool,
    promotables: Vec<PromotableSite>,
}

struct BlockBreakerInfo {
    expr_id: ExprId,
    name: FlanStringAtom,
    slot: u32,
    materialized: bool,
}

struct BlockScope {
    saved_next_slot: u32,
    bindings: HashMap<FlanStringAtom, LocalBinding>,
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

impl CaptureOrigin {
    /// Gives the location to read what is there from.
    fn loc(self, is_cell: bool) -> VarLoc {
        match (self, is_cell) {
            (Self::Capture(c), true) => VarLoc::CaptureCell(c),
            (Self::Capture(c), false) => VarLoc::CaptureVal(c),
            (Self::ClassCapture(c), true) => VarLoc::ClassCaptureCell(c),
            (Self::ClassCapture(c), false) => VarLoc::ClassCaptureVal(c),
            (Self::LevelSlot(s), true) => VarLoc::LevelCell(s),
            (Self::LevelSlot(s), false) => VarLoc::LevelVal(s),
            (Self::Local(s), true) => VarLoc::LocalCell(s),
            (Self::Local(s), false) => VarLoc::LocalVal(s),
        }
    }
}

/// The level slot of the object (or, on the static side, the class) which a
/// class's code is running for: what `this` is.
const THIS_LEVEL_SLOT: u32 = 0;

/// The level slot of the class whose code it is.
const CLASS_LEVEL_SLOT: u32 = 1;

struct Boundary {
    kind: BoundaryKind,
    next_slot: u32,
    max_slot: u32,
    block_stack: Vec<BlockScope>,
    captures: Vec<CaptureSpec>,
    capture_map: HashMap<FlanStringAtom, (u32, bool)>, // name -> (cap_idx, is_cell)
    /// The captures of `THIS_LEVEL_SLOT` and `CLASS_LEVEL_SLOT` made by
    /// `resolve_level_slot`.
    level_captures: [Option<u32>; 2],
    self_name: Option<FlanStringAtom>,
    self_capture_slot: Option<u32>,
    has_return_breaker: bool,
    return_breaker_pre_slot: Option<u32>,
    return_breaker_used: bool,
    /// When compiling a constructor's body, instance or static variable names
    /// that report `"the value of an instance/static variable"` on `void`.
    ctor_ivar_names: Option<HashSet<FlanStringAtom>>,
    ctor_member_kind: MemberVarKind,
    /// When compiling a constructor's body with guarded `const` members, maps
    /// each such member name to `(hidden_local_guard_slot, guard_span)`.
    ctor_body_guard_slots: HashMap<FlanStringAtom, (u32, Span)>,
    /// On `BoundaryKind::ClassOuter`, `(own_name, name_hidden)` for resolving
    /// `CoreExpr::StaticRef` context (`Static` / `Instance` / `Nested`).
    class_own_name: Option<(FlanStringAtom, bool)>,
    is_return_breaker_reachable: bool,
}

impl Boundary {
    fn new(self_name: Option<FlanStringAtom>) -> Self {
        Self::with_kind(BoundaryKind::Normal, self_name)
    }

    fn with_kind(kind: BoundaryKind, self_name: Option<FlanStringAtom>) -> Self {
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
            level_captures: [None; 2],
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

    /// Captures what is at `origin` in the boundary around this one, and gives
    /// the capture's index, and where it is for a boundary within this one.
    fn capture(&mut self, origin: CaptureOrigin) -> (u32, CaptureOrigin) {
        let spec = match origin {
            CaptureOrigin::Local(s) => CaptureSpec::FromLocal(s),
            CaptureOrigin::Capture(c) => CaptureSpec::FromCapture(c),
            CaptureOrigin::ClassCapture(c) => CaptureSpec::FromClassCapture(c),
            CaptureOrigin::LevelSlot(s) => CaptureSpec::FromLevelSlot(s),
        };
        let cap_idx = u32::try_from(self.captures.len()).expect("closure captures fit in u32");
        self.captures.push(spec);
        (cap_idx, self.capture_origin(cap_idx))
    }

    /// Gives where this boundary's capture `cap_idx` is, for a boundary within.
    fn capture_origin(&self, cap_idx: u32) -> CaptureOrigin {
        if self.kind == BoundaryKind::ClassOuter {
            CaptureOrigin::ClassCapture(cap_idx)
        } else {
            CaptureOrigin::Capture(cap_idx)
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

    fn push_block(&mut self, breaker_spec: Option<(ExprId, FlanStringAtom)>) {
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

    fn insert_binding(&mut self, name: FlanStringAtom, binding: LocalBinding) -> bool {
        self.block_stack
            .last_mut()
            .expect("boundary has at least one block scope")
            .bindings
            .insert(name, binding)
            .is_none()
    }

    fn lookup_local_mut(&mut self, name: &FlanStringAtom) -> Option<&mut LocalBinding> {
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
        name: &FlanStringAtom,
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
    guard: &'a CoreVarRef,
    wrapper_span: Option<&'a Span>,
    is_helper: bool,
    fn_idx: u32,
    arg_idx: Option<u32>,
}

enum CompileFnKind<'a> {
    Normal {
        is_standalone: bool,
    },
    ClassCtor {
        class_def: &'a CoreClass,
    },
    ClassMethod,
    ClassHelper,
    StaticCtor {
        class_def: &'a CoreClass,
        static_member_guards: Vec<StaticMemberGuardSpec<'a>>,
    },
    StaticMethod {
        static_member_names: Rc<HashSet<FlanStringAtom>>,
    },
    StaticHelper {
        static_member_names: Rc<HashSet<FlanStringAtom>>,
    },
}

enum CompileWork<'a> {
    Expr {
        ast: &'a CoreExpr,
        target_id: ExprId,
        /// Non-zero while descending the outer top-level block spine of a
        /// REPL entry or system module.
        top_depth: usize,
    },
    VarDef {
        ast: &'a CoreVarDef,
        target_id: StmtId,
        is_top_level: bool,
    },
    BlockStmt {
        ast: &'a CoreBlockStmt,
        target_id: StmtId,
        /// As in [`CompileWork::Expr`], for an expression.
        top_depth: usize,
    },
    FuncsRun {
        run: &'a [CoreBlockDef],
        target_id: StmtId,
        is_top_level: bool,
    },
    CompileFn {
        fn_def: &'a CoreFunction,
        func_code_id: FuncCodeId,
        kind: CompileFnKind<'a>,
    },
    FinishFn {
        func_code_id: FuncCodeId,
        prev_ctor_span: Option<Option<Span>>,
    },
    CompileClass {
        class_def: &'a CoreClass,
        class_code_id: ClassCodeId,
        is_standalone: bool,
    },
    CompileClassBody {
        class_def: &'a CoreClass,
        class_code_id: ClassCodeId,
        is_standalone: bool,
        super_id: ExprId,
    },
    CompileClassStatics {
        class_def: &'a CoreClass,
        class_code_id: ClassCodeId,
    },
    FinishClass {
        class_code_id: ClassCodeId,
        has_statics: bool,
    },
    PushBlockScope(Option<(ExprId, FlanStringAtom)>),
    PopBlockScope,
    PushSpan(Span),
    PopSpan,
    BindCatch {
        name: FlanStringAtom,
        slot: u32,
    },
    BindConst {
        name: FlanStringAtom,
        slot: u32,
        is_top_level_repl: bool,
    },
    BindLet {
        name: FlanStringAtom,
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
    bound_names: HashMap<FlanStringAtom, usize>,
    /// The references, not compiled yet, which are targets of calls of `break`.
    break_targets: HashSet<ExprId>,
    /// Cached `const_pool` index for the vat/module intrinsics value.
    intrinsics_const: Option<ConstIdx>,
    /// Span of the enclosing instance constructor (inherited by unspanned
    /// synthesized `super(...)` calls).
    current_ctor_span: Option<Span>,
    /// Stack of locating spans (each with inherited path) enclosing the node
    /// currently being compiled.
    span_stack: Vec<Span>,
    program_span: Span,
    root_expr: ExprId,
    root_top_bindings: Vec<TopLevelBindingSpec>,
    root_body_fn: Option<*const CoreFunction>,
    func_iota_overrides: Vec<(FuncCodeId, i64)>,
    class_iota_overrides: Vec<(ClassCodeId, (i64, i64))>,
    class_object_iota_overrides: Vec<(ClassCodeId, i64)>,
    outermost_call: Option<ExprId>,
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
            intrinsics_const: None,
            current_ctor_span: None,
            span_stack: vec![Span::default()],
            program_span: Span::default(),
            root_expr: ExprId(0),
            root_top_bindings: Vec::new(),
            root_body_fn: None,
            func_iota_overrides: Vec::new(),
            class_iota_overrides: Vec::new(),
            class_object_iota_overrides: Vec::new(),
            outermost_call: None,
        }
    }

    fn cur_span(&self) -> &Span {
        self.span_stack.last().expect("span_stack non-empty")
    }

    fn resolve_span(&self, sp: Option<&Span>) -> Span {
        resolve_span_against(sp, self.cur_span())
    }

    fn push_resolved_span(&mut self, sp: Span, stack: &mut Vec<CompileWork<'a>>) {
        if span_non_empty(&sp) {
            self.span_stack.push(sp);
            stack.push(CompileWork::PopSpan);
        }
    }

    fn resolve_exec_span(&self, expr: &CoreExpr) -> Span {
        resolve_exec_span_against(expr, self.cur_span())
    }

    fn resolve_exec_span_with_fallback(&self, expr: &CoreExpr, wrap_span: &Span) -> Span {
        let sp = if span_non_empty(wrap_span) {
            resolve_exec_span_against(expr, wrap_span)
        } else {
            self.resolve_exec_span(expr)
        };
        if span_non_empty(&sp) {
            sp
        } else {
            wrap_span.clone()
        }
    }

    /// Resolves a nested chain of optional fused wrapper spans (outermost to
    /// innermost), returning the innermost non-empty span with inherited `path`.
    fn resolve_fused_spans(&self, spans: &[Option<&Span>]) -> Span {
        let mut around = self.cur_span().clone();
        let mut fused = Span::default();
        for sp_opt in spans {
            let resolved = resolve_span_against(*sp_opt, &around);
            if span_non_empty(&resolved) {
                around = resolved.clone();
                fused = resolved;
            }
        }
        fused
    }

    fn wrap_expr_span(&mut self, inner_id: ExprId, wrap_span: &Span) -> ExprId {
        if span_non_empty(wrap_span) {
            let outer_id = self.reserve_expr();
            self.exprs[outer_id.0 as usize] = CompiledExpr::SpanWrap {
                expr: inner_id,
                span: wrap_span.clone(),
            };
            outer_id
        } else {
            inner_id
        }
    }

    fn push_expr_with_span(
        ast: &'a CoreExpr,
        target_id: ExprId,
        wrap_span: &Span,
        stack: &mut Vec<CompileWork<'a>>,
    ) {
        if span_non_empty(wrap_span) {
            stack.push(CompileWork::PopSpan);
            stack.push(CompileWork::Expr {
                ast,
                target_id,
                top_depth: 0,
            });
            stack.push(CompileWork::PushSpan(wrap_span.clone()));
        } else {
            stack.push(CompileWork::Expr {
                ast,
                target_id,
                top_depth: 0,
            });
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
        for (cid, oid) in self.class_object_iota_overrides {
            self.classes[cid.0 as usize].object_iota_override = Some(oid);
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
            root_expr: self.root_expr,
            program_span: self.program_span,
            root_frame_size: root_boundary.max_slot,
            root_top_bindings: self.root_top_bindings,
            outermost_call: self.outermost_call,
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

    fn intrinsics_const_idx(&mut self) -> ConstIdx {
        if let Some(idx) = self.intrinsics_const {
            return idx;
        }
        let val = self
            .env
            .prelude
            .get(&FlanStringAtom::from("intrinsics"))
            .cloned()
            .unwrap_or_else(RuntimeValue::standard_intrinsics);
        let idx = self.intern_const(val);
        self.intrinsics_const = Some(idx);
        idx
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
    fn note_bound(&mut self, name: &FlanStringAtom) {
        *self.bound_names.entry(name.clone()).or_insert(0) += 1;
    }

    #[inline]
    fn unnote_bound(&mut self, name: &FlanStringAtom) {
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

    fn push_block(&mut self, breaker_spec: Option<(ExprId, FlanStringAtom)>) {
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

    fn insert_binding(&mut self, name: FlanStringAtom, binding: LocalBinding) {
        let is_new = self
            .boundaries
            .last_mut()
            .expect("active boundary")
            .insert_binding(name.clone(), binding);
        if is_new {
            self.note_bound(&name);
        }
    }

    fn note_module_func_iota(
        &mut self,
        name: &FlanStringAtom,
        fid: FuncCodeId,
        is_top_level: bool,
    ) {
        if is_top_level
            && let (Some(src), Some(exports)) =
                (self.env.module_iota_source, self.env.module_exports)
            && exports.contains(name)
            && let Some(n) = name.as_ascii()
        {
            let unique = format!("{src}.{n}");
            let id = system_iotas::try_id_of(&unique).unwrap_or(system_iotas::INTERNAL_ID);
            self.func_iota_overrides.push((fid, id));
        }
    }

    fn note_module_class_iota(
        &mut self,
        name: &FlanStringAtom,
        cid: ClassCodeId,
        is_top_level: bool,
    ) {
        if is_top_level
            && let (Some(src), Some(exports)) =
                (self.env.module_iota_source, self.env.module_exports)
            && exports.contains(name)
            && let Some(n) = name.as_ascii()
        {
            let unique = format!("{src}.{n}");
            let cls_id = system_iotas::try_id_of(&unique).unwrap_or(system_iotas::INTERNAL_ID);
            let meta_id = system_iotas::try_id_of(&format!("{unique}.class"))
                .unwrap_or(system_iotas::INTERNAL_ID);
            self.class_iota_overrides.push((cid, (cls_id, meta_id)));
        }
    }

    fn promote_binding_at(&mut self, boundary_idx: usize, name: &FlanStringAtom) {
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
                    if let CompiledStmt::Let(CompiledLet { boxed, .. }) =
                        &mut self.stmts[sid.0 as usize]
                    {
                        *boxed = true;
                    }
                }
                PromotableSite::VarExpr(eid) => {
                    if let CompiledExpr::Var { loc, .. } = &mut self.exprs[eid.0 as usize] {
                        *loc = VarLoc::LocalCell(slot);
                    }
                }
                PromotableSite::AssignStmt(sid) => {
                    if let CompiledStmt::Assign(CompiledAssign { target, .. }) =
                        &mut self.stmts[sid.0 as usize]
                    {
                        *target = AssignTarget::LocalCell(slot);
                    }
                }
            }
        }
    }

    /// Resolves `name` in the external environment (imports, prior REPL
    /// top-level, prelude, grants, automatic `_`).
    fn resolve_external(&mut self, name: &FlanStringAtom) -> ResolvedOuter {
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
        if self.env.is_repl && self.env.auto_last_value && name.as_ascii() == Some("_") {
            let cidx = self.env.last_value.map(|v| self.intern_const(v.clone()));
            return ResolvedOuter::Const(cidx);
        }
        ResolvedOuter::Unbound
    }

    fn materialize_block_breaker(&mut self, expr_id: ExprId, slot: u32, name: FlanStringAtom) {
        if let CompiledExpr::Block(CompiledBlock { breaker, .. }) =
            &mut self.exprs[expr_id.0 as usize]
        {
            *breaker = Some((slot, name));
        }
    }

    /// Notes that the program refers to `name` other than to call its `break`,
    /// if `name` is that of a breaker in scope: of a block, or of a function's
    /// `return`.
    fn note_reachable_breaker(&mut self, name: &FlanStringAtom) {
        for b in (0..self.boundaries.len()).rev() {
            let boundary = &mut self.boundaries[b];
            match boundary.lookup_local_or_breaker(name) {
                Some(Ok(_)) => return,
                Some(Err(brk)) => {
                    let expr_id = brk.expr_id;
                    if let CompiledExpr::Block(CompiledBlock {
                        is_breaker_reachable,
                        ..
                    }) = &mut self.exprs[expr_id.0 as usize]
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
            if name.as_ascii() == Some("break return") && boundary.has_return_breaker {
                boundary.is_return_breaker_reachable = true;
                return;
            }
        }
    }

    /// Returns the values of a function's guards, if each is a constant.
    fn const_guards(
        &self,
        arg_guards: &[CompiledGuardRef],
        result_guard: Option<&CompiledResultGuard>,
    ) -> Option<Rc<ResolvedFnGuards>> {
        let value_of = |guard: &CompiledGuardRef| match guard.loc {
            VarLoc::ConstVal(Some(idx)) => Some(self.const_pool[idx.0 as usize].clone()),
            _ => None,
        };
        Some(Rc::new(ResolvedFnGuards {
            arg_guards: arg_guards
                .iter()
                .map(|guard| value_of(guard).map(Some))
                .collect::<Option<_>>()?,
            result_guard: match result_guard {
                Some(result) => Some(value_of(&result.guard)?),
                None => None,
            },
        }))
    }

    /// Resolves `name` from boundary `start_idx` outward, threading flat
    /// captures through intervening closure boundaries and promoting captured
    /// local `let` variables to cells.
    fn resolve_in_boundary(
        &mut self,
        start_idx: usize,
        name: &FlanStringAtom,
        site_for_current: Option<PromotableSite>,
    ) -> VarLoc {
        if name.as_ascii() != Some("break return") && !self.bound_names.contains_key(name) {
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
        if name.as_ascii() == Some("break return") && self.boundaries[start_idx].has_return_breaker
        {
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
            if name.as_ascii() == Some("break return") && self.boundaries[b].has_return_breaker {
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
        // `InstanceLevel`, `StaticLevel`, and `ClassMemberFn` pass class/level
        // captures straight through without allocating per-object or per-call
        // capture arrays.
        for boundary in &mut self.boundaries[(origin_b + 1)..=start_idx] {
            match boundary.kind {
                BoundaryKind::InstanceLevel
                | BoundaryKind::StaticLevel
                | BoundaryKind::ClassMemberFn => {}
                BoundaryKind::Normal | BoundaryKind::ClassOuter => {
                    let (cap_idx, origin) = boundary.capture(cur_origin);
                    boundary
                        .capture_map
                        .insert(name.clone(), (cap_idx, is_cell));
                    cur_origin = origin;
                }
            }
        }

        cur_origin.loc(is_cell)
    }

    /// Resolves `THIS_LEVEL_SLOT` or `CLASS_LEVEL_SLOT` of the class whose code
    /// is being compiled, for a form of the language which needs what is there
    /// without naming it. It is found by its slot, since a program may declare a
    /// variable of any name within the class's code, that which `this` refers to
    /// (`#ident("class this")`) included.
    fn resolve_level_slot(&mut self, slot: u32) -> VarLoc {
        let level_idx = self
            .boundaries
            .iter()
            .rposition(|b| {
                matches!(
                    b.kind,
                    BoundaryKind::InstanceLevel | BoundaryKind::StaticLevel
                )
            })
            .expect("within a class's code");
        let mut origin = CaptureOrigin::LevelSlot(slot);

        for boundary in &mut self.boundaries[(level_idx + 1)..] {
            match boundary.kind {
                BoundaryKind::InstanceLevel
                | BoundaryKind::StaticLevel
                | BoundaryKind::ClassMemberFn => {}
                BoundaryKind::Normal | BoundaryKind::ClassOuter => {
                    if let Some(cap_idx) = boundary.level_captures[slot as usize] {
                        origin = boundary.capture_origin(cap_idx);
                    } else {
                        let (cap_idx, inner) = boundary.capture(origin);
                        boundary.level_captures[slot as usize] = Some(cap_idx);
                        origin = inner;
                    }
                }
            }
        }

        origin.loc(false)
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

    fn resolve_var(&mut self, name: &FlanStringAtom, expr_id: ExprId) -> VarLoc {
        let top = self.boundaries.len() - 1;
        self.resolve_in_boundary(top, name, Some(PromotableSite::VarExpr(expr_id)))
    }

    fn resolve_guard(&mut self, g: &CoreVarRef) -> CompiledGuardRef {
        let top = self.boundaries.len() - 1;
        let span = self.resolve_span(g.span.as_ref());
        self.resolve_guard_in_with_span(top, g, span)
    }

    fn resolve_guard_with_wrapper(
        &mut self,
        g: &CoreVarRef,
        wrapper_span: Option<&Span>,
    ) -> CompiledGuardRef {
        let top = self.boundaries.len() - 1;
        let resolved_wrapper = self.resolve_span(wrapper_span);
        let around = if span_non_empty(&resolved_wrapper) {
            resolved_wrapper.clone()
        } else {
            self.cur_span().clone()
        };
        let own = resolve_span_against(g.span.as_ref(), &around);
        let span = if span_non_empty(&own) {
            own
        } else {
            resolved_wrapper
        };
        self.resolve_guard_in_with_span(top, g, span)
    }

    fn resolve_guard_in_with_span(
        &mut self,
        boundary_idx: usize,
        g: &CoreVarRef,
        span: Span,
    ) -> CompiledGuardRef {
        let loc = self.resolve_in_boundary(boundary_idx, &g.name, None);
        CompiledGuardRef {
            loc,
            name: g.name.clone(),
            span,
            is_static_member: false,
        }
    }

    fn resolve_guard_in_with_static(
        &mut self,
        boundary_idx: usize,
        static_member_names: Option<&HashSet<FlanStringAtom>>,
        g: &CoreVarRef,
        wrapper_span: Option<&Span>,
    ) -> CompiledGuardRef {
        let resolved_wrapper = self.resolve_span(wrapper_span);
        let around = if span_non_empty(&resolved_wrapper) {
            resolved_wrapper.clone()
        } else {
            self.cur_span().clone()
        };
        let own = resolve_span_against(g.span.as_ref(), &around);
        let span = if span_non_empty(&own) {
            own
        } else {
            resolved_wrapper
        };
        if static_member_names.is_some_and(|names| names.contains(&g.name)) {
            return CompiledGuardRef {
                loc: VarLoc::Unbound,
                name: g.name.clone(),
                span,
                is_static_member: true,
            };
        }
        self.resolve_guard_in_with_span(boundary_idx, g, span)
    }

    fn static_ref_context(&self, target: &CoreExpr) -> StaticRefContext {
        let CoreExpr::VarRef(vr) = target else {
            return StaticRefContext::Nested;
        };
        let tname = &vr.name;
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
        if tname.as_ascii() == Some(CLASS_NAME) {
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

    fn resolve_assign(&mut self, name: &FlanStringAtom, stmt_id: StmtId) -> (AssignTarget, bool) {
        enum AssignMeta {
            Mutable { is_opt: bool },
            NotAVariable,
            Unbound,
        }

        let meta = 'find: {
            for b in self.boundaries.iter().rev() {
                for scope in b.block_stack.iter().rev() {
                    if let Some(binding) = scope.bindings.get(name) {
                        break 'find if binding.is_mutable {
                            AssignMeta::Mutable {
                                is_opt: binding.is_opt,
                            }
                        } else {
                            AssignMeta::NotAVariable
                        };
                    }
                    if scope.breaker.as_ref().is_some_and(|brk| &brk.name == name) {
                        break 'find AssignMeta::NotAVariable;
                    }
                }
                if b.self_name.as_ref().is_some_and(|sn| sn == name) {
                    break 'find AssignMeta::NotAVariable;
                }
                if name.as_ascii() == Some("break return") && b.has_return_breaker {
                    break 'find AssignMeta::NotAVariable;
                }
            }
            if self.env.imports.contains_key(name) {
                break 'find AssignMeta::NotAVariable;
            }
            if self.env.is_repl
                && let Some(entry) = self.env.top_level.get(name)
            {
                break 'find match entry.slot {
                    TopLevelSlot::Cell(_) => AssignMeta::Mutable {
                        is_opt: entry.is_opt,
                    },
                    TopLevelSlot::Val(_) => AssignMeta::NotAVariable,
                };
            }
            if self.env.prelude.contains_key(name)
                || self.env.grants.contains_key(name)
                || (self.env.is_repl && self.env.auto_last_value && name.as_ascii() == Some("_"))
            {
                break 'find AssignMeta::NotAVariable;
            }
            AssignMeta::Unbound
        };

        let is_opt = match meta {
            AssignMeta::Mutable { is_opt } => is_opt,
            AssignMeta::NotAVariable => return (AssignTarget::NotAVariable, true),
            AssignMeta::Unbound => return (AssignTarget::Unbound, true),
        };

        let top = self.boundaries.len() - 1;
        let target =
            match self.resolve_in_boundary(top, name, Some(PromotableSite::AssignStmt(stmt_id))) {
                VarLoc::TopLevelCell(cid) => AssignTarget::TopLevelCell(cid),
                VarLoc::LocalVal(slot) => AssignTarget::LocalVal(slot),
                VarLoc::LocalCell(slot) => AssignTarget::LocalCell(slot),
                VarLoc::CaptureCell(idx) => AssignTarget::CaptureCell(idx),
                VarLoc::ClassCaptureCell(idx) => AssignTarget::ClassCaptureCell(idx),
                VarLoc::LevelCell(slot) => AssignTarget::LevelCell(slot),
                _ => AssignTarget::Unbound,
            };
        (target, is_opt)
    }

    fn compile_static_message_args(
        &mut self,
        msg: &'a CoreMessage,
        msg_span: &Span,
        stack: &mut Vec<CompileWork<'a>>,
    ) -> (Vec<PosArg>, Vec<KwArg>) {
        let mut pos_args = Vec::with_capacity(msg.args.len());
        let mut kw_args = Vec::with_capacity(msg.keywords.len());
        let mut child_exprs: Vec<(&'a CoreExpr, ExprId)> =
            Vec::with_capacity(msg.args.len() + msg.keywords.len());

        for arg in &msg.args {
            let inner_id = self.reserve_expr();
            let eid = self.wrap_expr_span(inner_id, msg_span);
            pos_args.push((eid, self.resolve_exec_span_with_fallback(arg, msg_span)));
            child_exprs.push((arg, inner_id));
        }
        for (k, val_expr) in &msg.keywords {
            let inner_id = self.reserve_expr();
            let vid = self.wrap_expr_span(inner_id, msg_span);
            kw_args.push((
                k.clone(),
                vid,
                self.resolve_exec_span_with_fallback(val_expr, msg_span),
            ));
            child_exprs.push((val_expr, inner_id));
        }
        for (ast, target_id) in child_exprs.into_iter().rev() {
            Self::push_expr_with_span(ast, target_id, msg_span, stack);
        }
        (pos_args, kw_args)
    }

    fn compile_root(&mut self, program: &'a CoreProgram) {
        if let CoreExpr::Function(f) = program.body.as_ref() {
            self.root_body_fn = Some(f.as_ref() as *const CoreFunction);
        }
        self.program_span = span_or_default(program.span.as_ref());
        self.span_stack.clear();
        self.span_stack.push(self.program_span.clone());
        let mut stack: Vec<CompileWork<'a>> = Vec::new();
        let root_id = self.reserve_expr();
        self.root_expr = root_id;
        stack.push(CompileWork::Expr {
            ast: &program.body,
            target_id: root_id,
            top_depth: self.env.top_block_depth,
        });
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
                CompileWork::PushSpan(sp) => {
                    self.span_stack.push(sp);
                }
                CompileWork::PopSpan => {
                    self.span_stack.pop();
                }
                CompileWork::BindCatch { name, slot } => {
                    self.insert_binding(
                        name,
                        LocalBinding {
                            slot,
                            is_mutable: false,
                            is_opt: true,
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
                            is_opt: true,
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
                            is_opt: optional,
                            is_cell,
                            promotables,
                        },
                    );
                }
                CompileWork::VarDef {
                    ast: v,
                    target_id,
                    is_top_level,
                } => {
                    let stmt_span = self.resolve_span(v.span.as_ref());
                    self.push_resolved_span(stmt_span.clone(), stack);
                    let guard = v.guard.as_ref().map(|g| self.resolve_guard(g));
                    let is_top_repl = is_top_level && self.env.is_repl;
                    let slot = self
                        .boundaries
                        .last_mut()
                        .expect("active boundary")
                        .alloc_slot();
                    if v.mutable {
                        let initially_boxed = guard.is_some() || is_top_repl;
                        let is_uninit =
                            v.opt && matches!(&*v.expr, CoreExpr::Block(b) if b.is_empty_void());
                        let (val_id, val_span) = if is_uninit {
                            (None, None)
                        } else {
                            (
                                Some(self.reserve_expr()),
                                Some(self.resolve_exec_span(&v.expr)),
                            )
                        };
                        self.stmts[target_id.0 as usize] = CompiledStmt::Let(CompiledLet {
                            slot,
                            optional: v.opt,
                            boxed: initially_boxed,
                            guard,
                            value: val_id,
                            value_span: val_span,
                            stmt_span,
                        });
                        stack.push(CompileWork::BindLet {
                            name: v.name.clone(),
                            slot,
                            optional: v.opt,
                            is_cell: initially_boxed,
                            let_stmt_id: target_id,
                            is_top_level_repl: is_top_repl,
                        });
                        if let Some(vid) = val_id {
                            stack.push(CompileWork::Expr {
                                ast: &v.expr,
                                target_id: vid,
                                top_depth: 0,
                            });
                        }
                    } else {
                        let val_id = self.reserve_expr();
                        self.stmts[target_id.0 as usize] = CompiledStmt::Const(CompiledConst {
                            slot,
                            optional: v.opt,
                            guard,
                            value: val_id,
                            value_span: self.resolve_exec_span(&v.expr),
                            stmt_span,
                        });
                        stack.push(CompileWork::BindConst {
                            name: v.name.clone(),
                            slot,
                            is_top_level_repl: is_top_repl,
                        });
                        stack.push(CompileWork::Expr {
                            ast: &v.expr,
                            target_id: val_id,
                            top_depth: 0,
                        });
                    }
                }
                CompileWork::FuncsRun {
                    run,
                    target_id,
                    is_top_level,
                } => {
                    let is_top_repl = is_top_level && self.env.is_repl;
                    let has_classes = run.iter().any(|d| matches!(d, CoreBlockDef::Class(_)));
                    if !has_classes {
                        let mut entries = Vec::with_capacity(run.len());
                        let mut defs: Vec<(&'a CoreFunction, FuncCodeId)> =
                            Vec::with_capacity(run.len());
                        for def in run {
                            let CoreBlockDef::Function(fn_def) = def else {
                                unreachable!("function-only FuncsRun contains only Function");
                            };
                            let slot = self
                                .boundaries
                                .last_mut()
                                .expect("active boundary")
                                .alloc_slot();
                            let func_code_id = self.reserve_func();
                            if let Some(ref name) = fn_def.name {
                                self.note_module_func_iota(name, func_code_id, is_top_level);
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
                                        is_opt: true,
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
                        let first_span = self.resolve_span(run[0].span());
                        let last_span = self.resolve_span(run[run.len() - 1].span());
                        let run_span = span_over(&first_span, &last_span);
                        for def in run {
                            let slot = self
                                .boundaries
                                .last_mut()
                                .expect("active boundary")
                                .alloc_slot();
                            match def {
                                CoreBlockDef::Function(fn_def) => {
                                    let func_code_id = self.reserve_func();
                                    let name = fn_def
                                        .name
                                        .clone()
                                        .unwrap_or_else(|| FlanStringAtom::from("(anonymous)"));
                                    if let Some(ref fn_name) = fn_def.name {
                                        self.note_module_func_iota(
                                            fn_name,
                                            func_code_id,
                                            is_top_level,
                                        );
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
                                                is_opt: true,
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
                                CoreBlockDef::Class(class_def) => {
                                    let class_code_id = self.reserve_class();
                                    let name = class_def.own_name();
                                    if let Some(ref cls_name) = class_def.name {
                                        self.note_module_class_iota(
                                            cls_name,
                                            class_code_id,
                                            is_top_level,
                                        );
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
                                                is_opt: true,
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
                    let fn_ptr = fn_def as *const CoreFunction;
                    if let Some(plan) = self.env.iota_plan
                        && let Some(&id) = plan.func_iotas.get(&fn_ptr)
                    {
                        self.func_iota_overrides.push((func_code_id, id));
                    }
                    let is_ownless = self.root_body_fn == Some(fn_ptr)
                        || self
                            .env
                            .iota_plan
                            .is_some_and(|p| p.ownless_fns.contains(&fn_ptr));
                    let is_unlocated = self
                        .env
                        .iota_plan
                        .is_some_and(|p| p.unlocated_fns.contains(&fn_ptr));
                    let fn_own_span = self.resolve_span(fn_def.span.as_ref());
                    let fn_enclosing_span = if is_unlocated {
                        Span::default()
                    } else if span_non_empty(&fn_own_span) {
                        fn_own_span.clone()
                    } else {
                        self.cur_span().clone()
                    };
                    self.push_resolved_span(fn_own_span, stack);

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
                        Vec::with_capacity(fn_def.args.len());
                    for p in &fn_def.args {
                        if let Some(ref g) = p.guard {
                            let gidx = u32::try_from(arg_guards.len())
                                .expect("arg guard count fits in u32");
                            arg_guards.push(self.resolve_guard_in_with_static(
                                guard_boundary_idx,
                                static_member_names,
                                g,
                                p.span.as_ref(),
                            ));
                            param_guard_indices.push(Some(gidx));
                        } else {
                            param_guard_indices.push(None);
                        }
                    }
                    let result_guard = match &fn_def.result_guard {
                        Some(CoreResultGuard::VarRef(g)) => Some(CompiledResultGuard {
                            guard: self.resolve_guard_in_with_static(
                                guard_boundary_idx,
                                static_member_names,
                                g,
                                None,
                            ),
                            optional: false,
                        }),
                        Some(CoreResultGuard::OptionalGuard(og)) => Some(CompiledResultGuard {
                            guard: self.resolve_guard_in_with_static(
                                guard_boundary_idx,
                                static_member_names,
                                &og.guard,
                                og.span.as_ref(),
                            ),
                            optional: true,
                        }),
                        Some(CoreResultGuard::VoidGuard(_)) | None => None,
                    };

                    // Push the function's own boundary.
                    let (boundary_kind, self_name) = match &kind {
                        CompileFnKind::Normal { is_standalone } => {
                            let sn = if *is_standalone && !is_ownless {
                                Some(
                                    fn_def
                                        .name
                                        .clone()
                                        .unwrap_or_else(|| FlanStringAtom::from("(anonymous)")),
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

                    for (p, gidx_opt) in fn_def.args.iter().zip(param_guard_indices) {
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
                                    is_opt: true,
                                    is_cell: false,
                                    promotables: Vec::new(),
                                },
                            );
                            Some(s)
                        } else if gidx_opt.is_some() {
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

                        match p.kind {
                            CoreArgKind::Required => required_slots.push(slot),
                            CoreArgKind::Opt => opt_slots.push(slot),
                            CoreArgKind::Rest => {
                                has_rest = true;
                                rest_slot = slot;
                            }
                            CoreArgKind::Keyword => keywords.push(CompiledKeywordParam {
                                key: p.key.clone().expect("keyword arg has key"),
                                slot,
                                optional: false,
                            }),
                            CoreArgKind::OptKeyword => keywords.push(CompiledKeywordParam {
                                key: p.key.clone().expect("optKeyword arg has key"),
                                slot,
                                optional: true,
                            }),
                            CoreArgKind::KeywordRest => {
                                has_keyword_rest = true;
                                keyword_rest_slot = slot;
                            }
                        }
                    }

                    // Unwrap synthetic `"break return"` block wrapper so
                    // `return` leaves the function directly, with
                    // no wasted breaker iota unless `#ident("break return")`
                    // is observed as a value. Preserve any span on that wrapper
                    // block so spanless errors inside it locate there.
                    let (body_ast, has_return_breaker, unwrapped_block_span): (
                        &'a CoreExpr,
                        bool,
                        Span,
                    ) = match fn_def.expr.as_ref() {
                        CoreExpr::Block(b)
                            if b.breaker_name.as_ref().and_then(FlanStringAtom::as_ascii)
                                == Some("break return")
                                && b.vars.is_empty()
                                && b.funcs.is_empty()
                                && b.statements.is_empty()
                                && b.result_opt
                                && b.result.is_some() =>
                        {
                            (
                                b.result.as_deref().expect("checked Some"),
                                true,
                                self.resolve_span(b.span.as_ref()),
                            )
                        }
                        other => (other, false, Span::default()),
                    };
                    let body_enclosing_span = if span_non_empty(&unwrapped_block_span) {
                        unwrapped_block_span.clone()
                    } else {
                        fn_enclosing_span.clone()
                    };
                    self.push_resolved_span(unwrapped_block_span.clone(), stack);
                    if has_return_breaker {
                        let b = self.boundaries.last_mut().expect("fn boundary");
                        b.has_return_breaker = true;
                        b.return_breaker_pre_slot = Some(b.alloc_slot());
                    }
                    let body_id = self.reserve_expr();
                    let body_span = self.resolve_exec_span(fn_def.expr.as_ref());

                    let const_guards = self.const_guards(&arg_guards, result_guard.as_ref());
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
                        const_guards,
                        result_opt: fn_def.result_opt
                            || matches!(
                                kind,
                                CompileFnKind::ClassCtor { .. } | CompileFnKind::StaticCtor { .. }
                            ),
                        body: body_id,
                        body_span,
                        enclosing_span: fn_enclosing_span,
                        body_enclosing_span,
                        iota_override: None,
                    };

                    let prev_ctor_span = if matches!(kind, CompileFnKind::ClassCtor { .. }) {
                        let resolved = self.resolve_span(fn_def.span.as_ref());
                        let opt = span_non_empty(&resolved).then_some(resolved);
                        Some(std::mem::replace(&mut self.current_ctor_span, opt))
                    } else {
                        None
                    };
                    stack.push(CompileWork::FinishFn {
                        func_code_id,
                        prev_ctor_span,
                    });
                    match kind {
                        CompileFnKind::ClassCtor { class_def } => {
                            let ivar_names: HashSet<FlanStringAtom> = class_def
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
                            let svar_names: HashSet<FlanStringAtom> = class_def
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
                                top_depth: 0,
                            });
                        }
                    }
                }
                CompileWork::FinishFn {
                    func_code_id,
                    prev_ctor_span,
                } => {
                    if let Some(prev) = prev_ctor_span {
                        self.current_ctor_span = prev;
                    }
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
                    if let Some(plan) = self.env.iota_plan
                        && let Some(&(cls_id, meta_id, obj_id)) =
                            plan.class_iotas.get(&(class_def as *const CoreClass))
                    {
                        self.class_iota_overrides
                            .push((class_code_id, (cls_id, meta_id)));
                        if let Some(oid) = obj_id {
                            self.class_object_iota_overrides.push((class_code_id, oid));
                        }
                    }
                    let class_span = self.resolve_span(class_def.span.as_ref());
                    self.push_resolved_span(class_span, stack);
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
                        top_depth: 0,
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
                    debug_assert_eq!(this_slot, THIS_LEVEL_SLOT);
                    self.insert_binding(
                        FlanStringAtom::from(THIS_NAME),
                        LocalBinding {
                            slot: this_slot,
                            is_mutable: false,
                            is_opt: true,
                            is_cell: false,
                            promotables: Vec::new(),
                        },
                    );
                    let class_slot = self
                        .boundaries
                        .last_mut()
                        .expect("instance level boundary")
                        .alloc_slot();
                    debug_assert_eq!(class_slot, CLASS_LEVEL_SLOT);
                    self.insert_binding(
                        FlanStringAtom::from(CLASS_NAME),
                        LocalBinding {
                            slot: class_slot,
                            is_mutable: false,
                            is_opt: true,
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
                                is_opt: v.opt,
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
                            .unwrap_or_else(|| FlanStringAtom::from("(anonymous)"));
                        self.insert_binding(
                            fname.clone(),
                            LocalBinding {
                                slot,
                                is_mutable: false,
                                is_opt: false,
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
                            .unwrap_or_else(|| FlanStringAtom::from("(anonymous)"));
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
                        superclass_span: self.resolve_exec_span(&class_def.superclass),
                        span: self.resolve_span(class_def.span.as_ref()),
                        capture_specs: Vec::new(),
                        self_capture_slot: None,
                        level_slot_count: 0,
                        this_slot,
                        class_slot,
                        vars,
                        ctor: ctor_id,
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
                        object_iota_override: None,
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
                    debug_assert_eq!(static_this_slot, THIS_LEVEL_SLOT);
                    self.insert_binding(
                        FlanStringAtom::from(THIS_NAME),
                        LocalBinding {
                            slot: static_this_slot,
                            is_mutable: false,
                            is_opt: true,
                            is_cell: false,
                            promotables: Vec::new(),
                        },
                    );
                    let static_class_slot = self
                        .boundaries
                        .last_mut()
                        .expect("static level boundary")
                        .alloc_slot();
                    debug_assert_eq!(static_class_slot, CLASS_LEVEL_SLOT);
                    self.insert_binding(
                        FlanStringAtom::from(CLASS_NAME),
                        LocalBinding {
                            slot: static_class_slot,
                            is_mutable: false,
                            is_opt: true,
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
                                is_opt: v.opt,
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
                            .unwrap_or_else(|| FlanStringAtom::from("(anonymous)"));
                        self.insert_binding(
                            fname.clone(),
                            LocalBinding {
                                slot,
                                is_mutable: false,
                                is_opt: false,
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
                            .unwrap_or_else(|| FlanStringAtom::from("(anonymous)"));
                        let mid = self.reserve_func();
                        static_methods.push((mname, mid));
                    }

                    let mut static_member_guards = Vec::new();
                    for (m_idx, m) in class_def.static_methods.iter().enumerate() {
                        let mut g_idx = 0u32;
                        for p in &m.args {
                            if let Some(ref g) = p.guard {
                                if static_member_names.contains(&g.name) {
                                    static_member_guards.push(StaticMemberGuardSpec {
                                        guard: g,
                                        wrapper_span: p.span.as_ref(),
                                        is_helper: false,
                                        fn_idx: m_idx as u32,
                                        arg_idx: Some(g_idx),
                                    });
                                }
                                g_idx += 1;
                            }
                        }
                        match &m.result_guard {
                            Some(CoreResultGuard::VarRef(g))
                                if static_member_names.contains(&g.name) =>
                            {
                                static_member_guards.push(StaticMemberGuardSpec {
                                    guard: g,
                                    wrapper_span: None,
                                    is_helper: false,
                                    fn_idx: m_idx as u32,
                                    arg_idx: None,
                                });
                            }
                            Some(CoreResultGuard::OptionalGuard(og))
                                if static_member_names.contains(&og.guard.name) =>
                            {
                                static_member_guards.push(StaticMemberGuardSpec {
                                    guard: &og.guard,
                                    wrapper_span: og.span.as_ref(),
                                    is_helper: false,
                                    fn_idx: m_idx as u32,
                                    arg_idx: None,
                                });
                            }
                            _ => {}
                        }
                    }
                    for (h_idx, f) in class_def.static_funcs.iter().enumerate() {
                        let mut g_idx = 0u32;
                        for p in &f.args {
                            if let Some(ref g) = p.guard {
                                if static_member_names.contains(&g.name) {
                                    static_member_guards.push(StaticMemberGuardSpec {
                                        guard: g,
                                        wrapper_span: p.span.as_ref(),
                                        is_helper: true,
                                        fn_idx: h_idx as u32,
                                        arg_idx: Some(g_idx),
                                    });
                                }
                                g_idx += 1;
                            }
                        }
                        match &f.result_guard {
                            Some(CoreResultGuard::VarRef(g))
                                if static_member_names.contains(&g.name) =>
                            {
                                static_member_guards.push(StaticMemberGuardSpec {
                                    guard: g,
                                    wrapper_span: None,
                                    is_helper: true,
                                    fn_idx: h_idx as u32,
                                    arg_idx: None,
                                });
                            }
                            Some(CoreResultGuard::OptionalGuard(og))
                                if static_member_names.contains(&og.guard.name) =>
                            {
                                static_member_guards.push(StaticMemberGuardSpec {
                                    guard: &og.guard,
                                    wrapper_span: og.span.as_ref(),
                                    is_helper: true,
                                    fn_idx: h_idx as u32,
                                    arg_idx: None,
                                });
                            }
                            _ => {}
                        }
                    }

                    let static_ctor_id = if class_def.static_constructor.is_empty_fn() {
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
                CompileWork::BlockStmt {
                    ast,
                    target_id,
                    top_depth,
                } => match ast {
                    CoreBlockStmt::VarSet(a) => {
                        let a_span = self.resolve_span(a.span.as_ref());
                        self.push_resolved_span(a_span.clone(), stack);
                        let (target, target_opt) = self.resolve_assign(&a.name, target_id);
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
                                    let check_span = if a_span.start.is_some() {
                                        a_span.clone()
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
                        self.stmts[target_id.0 as usize] = CompiledStmt::Assign(CompiledAssign {
                            target,
                            name: a.name.clone(),
                            optional: a.opt,
                            target_opt,
                            value: val_id,
                            value_span: self.resolve_exec_span(&a.expr),
                            span: a_span,
                            member_kind,
                            guard_mode,
                        });
                        stack.push(CompileWork::Expr {
                            ast: &a.expr,
                            target_id: val_id,
                            top_depth: 0,
                        });
                    }
                    CoreBlockStmt::Expr(e) => {
                        let eid = self.reserve_expr();
                        self.stmts[target_id.0 as usize] = CompiledStmt::Expr(eid);
                        stack.push(CompileWork::Expr {
                            ast: e,
                            target_id: eid,
                            top_depth,
                        });
                    }
                },
                CompileWork::Expr {
                    ast,
                    target_id,
                    top_depth,
                } => {
                    self.compile_expr(ast, target_id, top_depth, stack);
                }
            }
        }
    }

    fn compile_expr(
        &mut self,
        expr: &'a CoreExpr,
        target_id: ExprId,
        top_depth: usize,
        stack: &mut Vec<CompileWork<'a>>,
    ) {
        match expr {
            CoreExpr::Literal(lit) => {
                let cidx = self.intern_const(RuntimeValue::Data(lit.value.clone()));
                self.exprs[target_id.0 as usize] = CompiledExpr::Literal(cidx);
            }
            CoreExpr::Intrinsics => {
                let cidx = self.intrinsics_const_idx();
                self.exprs[target_id.0 as usize] = CompiledExpr::Literal(cidx);
            }
            CoreExpr::VarRef(vr) => {
                if vr.name.starts_with("break ") && !self.break_targets.remove(&target_id) {
                    self.note_reachable_breaker(&vr.name);
                }
                let loc = self.resolve_var(&vr.name, target_id);
                self.exprs[target_id.0 as usize] = CompiledExpr::Var {
                    loc,
                    name: vr.name.clone(),
                    span: self.resolve_span(vr.span.as_ref()),
                };
            }
            CoreExpr::VoidWrangler(vw) => {
                let sp = self.resolve_span(vw.span.as_ref());
                self.push_resolved_span(sp.clone(), stack);
                let mut ids = Vec::with_capacity(vw.operands.len());
                for _ in &vw.operands {
                    ids.push(self.reserve_expr());
                }
                self.exprs[target_id.0 as usize] = CompiledExpr::VoidWrangler {
                    operands: ids.clone(),
                    span: sp,
                };
                for (op_ast, oid) in vw.operands.iter().zip(ids).rev() {
                    stack.push(CompileWork::Expr {
                        ast: op_ast,
                        target_id: oid,
                        top_depth: 0,
                    });
                }
            }
            CoreExpr::IsVoid(iv) => {
                let sp = self.resolve_span(iv.span.as_ref());
                self.push_resolved_span(sp.clone(), stack);
                let eid = self.reserve_expr();
                self.exprs[target_id.0 as usize] = CompiledExpr::IsVoid {
                    expr: eid,
                    span: sp,
                };
                stack.push(CompileWork::Expr {
                    ast: &iv.expr,
                    target_id: eid,
                    top_depth: 0,
                });
            }
            CoreExpr::GuardCheck(gc) => {
                let sp = self.resolve_span(gc.span.as_ref());
                self.push_resolved_span(sp.clone(), stack);
                let eid = self.reserve_expr();
                let guard_ref = gc.guard.var_ref();
                if guard_ref.name.starts_with("break ") {
                    self.note_reachable_breaker(&guard_ref.name);
                }
                self.exprs[target_id.0 as usize] = CompiledExpr::GuardCheck(CompiledGuardCheck {
                    expr: eid,
                    expr_span: self.resolve_exec_span(&gc.expr),
                    guard: self.resolve_guard_with_wrapper(guard_ref, gc.guard.optional_span()),
                    optional: gc.guard.optional().is_some(),
                    span: sp,
                });
                stack.push(CompileWork::Expr {
                    ast: &gc.expr,
                    target_id: eid,
                    top_depth: 0,
                });
            }
            CoreExpr::If(if_node) => {
                let sp = self.resolve_span(if_node.span.as_ref());
                self.push_resolved_span(sp.clone(), stack);
                if let Some((is_and, left, right)) = match_logical_if(if_node) {
                    let lid = self.reserve_expr();
                    let rid = self.reserve_expr();
                    self.exprs[target_id.0 as usize] = CompiledExpr::Logical(CompiledLogical {
                        is_and,
                        left: lid,
                        left_span: self.resolve_span(left.span()),
                        right: rid,
                        right_span: self.resolve_span(right.span()),
                        span: sp,
                    });
                    stack.push(CompileWork::Expr {
                        ast: right,
                        target_id: rid,
                        top_depth: 0,
                    });
                    stack.push(CompileWork::Expr {
                        ast: left,
                        target_id: lid,
                        top_depth: 0,
                    });
                    return;
                }
                let test_id = self.reserve_expr();
                let then_id = self.reserve_expr();
                let else_id = if_node.else_branch.as_ref().map(|_| self.reserve_expr());
                self.exprs[target_id.0 as usize] = CompiledExpr::If(CompiledIf {
                    test: test_id,
                    test_span: self.resolve_span(if_node.test.span()),
                    then_branch: then_id,
                    else_branch: else_id,
                    span: sp,
                });
                if let (Some(eb), Some(eid)) = (if_node.else_branch.as_deref(), else_id) {
                    stack.push(CompileWork::Expr {
                        ast: eb,
                        target_id: eid,
                        top_depth: 0,
                    });
                }
                stack.push(CompileWork::Expr {
                    ast: &if_node.then_branch,
                    target_id: then_id,
                    top_depth: 0,
                });
                stack.push(CompileWork::Expr {
                    ast: &if_node.test,
                    target_id: test_id,
                    top_depth: 0,
                });
            }
            CoreExpr::Block(b) => {
                let is_top_block = top_depth > 0 && b.breaker_name.is_none();
                if !is_top_block && b.is_empty_void() {
                    self.exprs[target_id.0 as usize] = CompiledExpr::Void;
                    return;
                }

                let blk_span = self.resolve_span(b.span.as_ref());
                self.push_resolved_span(blk_span.clone(), stack);

                let total_stmts =
                    b.vars.len() + usize::from(!b.funcs.is_empty()) + b.statements.len();
                let mut stmt_ids = Vec::with_capacity(total_stmts);
                let mut var_ids = Vec::with_capacity(b.vars.len());
                for _ in &b.vars {
                    let sid = self.reserve_stmt();
                    stmt_ids.push(sid);
                    var_ids.push(sid);
                }
                let funcs_sid = if b.funcs.is_empty() {
                    None
                } else {
                    let sid = self.reserve_stmt();
                    stmt_ids.push(sid);
                    Some(sid)
                };
                let mut body_stmt_ids = Vec::with_capacity(b.statements.len());
                for _ in &b.statements {
                    let sid = self.reserve_stmt();
                    stmt_ids.push(sid);
                    body_stmt_ids.push(sid);
                }

                let compiled_result = b.result.as_deref().map(|_| {
                    let rid = self.reserve_expr();
                    CompiledBlockResult {
                        optional: b.result_opt,
                        expr: rid,
                        expr_span: self.resolve_span(stated_result_of(b).and_then(CoreExpr::span)),
                    }
                });

                self.exprs[target_id.0 as usize] = CompiledExpr::Block(CompiledBlock {
                    stmts: stmt_ids,
                    result: compiled_result.clone(),
                    breaker: None,
                    is_breaker_reachable: false,
                    is_break_target: false,
                    span: blk_span,
                });

                // Push work in reverse execution order (LIFO).
                if !is_top_block {
                    stack.push(CompileWork::PopBlockScope);
                }
                // The next block of the top-level spine is this one's result, or in
                // a program with no result, its last statement.
                let next_top_depth = if is_top_block { top_depth - 1 } else { 0 };
                if let (Some(res_expr), Some(cres)) = (b.result.as_deref(), compiled_result) {
                    stack.push(CompileWork::Expr {
                        ast: res_expr,
                        target_id: cres.expr,
                        top_depth: next_top_depth,
                    });
                }
                for (i, (st, sid)) in b.statements.iter().zip(body_stmt_ids).enumerate().rev() {
                    let is_last = b.result.is_none() && (i + 1 == b.statements.len());
                    stack.push(CompileWork::BlockStmt {
                        ast: st,
                        target_id: sid,
                        top_depth: if is_last { next_top_depth } else { 0 },
                    });
                }
                if let Some(fsid) = funcs_sid {
                    stack.push(CompileWork::FuncsRun {
                        run: &b.funcs,
                        target_id: fsid,
                        is_top_level: is_top_block,
                    });
                }
                for (v, sid) in b.vars.iter().zip(var_ids).rev() {
                    stack.push(CompileWork::VarDef {
                        ast: v,
                        target_id: sid,
                        is_top_level: is_top_block,
                    });
                }
                if !is_top_block {
                    let breaker_spec = b.breaker_name.as_ref().map(|bn| (target_id, bn.clone()));
                    stack.push(CompileWork::PushBlockScope(breaker_spec));
                }
            }
            CoreExpr::Loop(l) => {
                let sp = self.resolve_span(l.span.as_ref());
                self.push_resolved_span(sp.clone(), stack);
                let bid = self.reserve_expr();
                self.exprs[target_id.0 as usize] = CompiledExpr::Loop {
                    body: bid,
                    span: sp,
                };
                stack.push(CompileWork::Expr {
                    ast: &l.expr,
                    target_id: bid,
                    top_depth: 0,
                });
            }
            CoreExpr::Try(t) => {
                let sp = self.resolve_span(t.span.as_ref());
                self.push_resolved_span(sp.clone(), stack);
                let body_id = self.reserve_expr();
                let handler_id = t.handler.as_ref().map(|_| self.reserve_expr());
                let finally_id = t.finally_expr.as_ref().map(|_| self.reserve_expr());
                let catch_slot = t
                    .catch_arg
                    .as_ref()
                    .and_then(|ca| ca.name.as_ref())
                    .map(|_| {
                        self.boundaries
                            .last_mut()
                            .expect("active boundary")
                            .alloc_slot()
                    });
                self.exprs[target_id.0 as usize] = CompiledExpr::Try(CompiledTry {
                    body: body_id,
                    catch_slot,
                    handler: handler_id,
                    finally_block: finally_id,
                    span: sp,
                    enclosing_span: self.cur_span().clone(),
                });
                // Push in reverse order: finally, handler (with catch binding scope), body.
                if let (Some(fin), Some(fid)) = (t.finally_expr.as_deref(), finally_id) {
                    stack.push(CompileWork::Expr {
                        ast: fin,
                        target_id: fid,
                        top_depth: 0,
                    });
                }
                if let (Some(h), Some(hid)) = (t.handler.as_deref(), handler_id) {
                    if let (Some(cname), Some(slot)) = (
                        t.catch_arg.as_ref().and_then(|ca| ca.name.as_ref()),
                        catch_slot,
                    ) {
                        stack.push(CompileWork::PopBlockScope);
                        stack.push(CompileWork::Expr {
                            ast: h,
                            target_id: hid,
                            top_depth: 0,
                        });
                        stack.push(CompileWork::BindCatch {
                            name: cname.clone(),
                            slot,
                        });
                        stack.push(CompileWork::PushBlockScope(None));
                    } else {
                        stack.push(CompileWork::Expr {
                            ast: h,
                            target_id: hid,
                            top_depth: 0,
                        });
                    }
                }
                stack.push(CompileWork::Expr {
                    ast: &t.body,
                    target_id: body_id,
                    top_depth: 0,
                });
            }
            CoreExpr::Throw(t) => {
                let sp = self.resolve_span(t.span.as_ref());
                self.push_resolved_span(sp.clone(), stack);
                let prob_id = self.reserve_expr();
                let compiled_kws = t.keywords.as_deref().map(|kw| {
                    let kid = self.reserve_expr();
                    (kid, self.resolve_exec_span(kw))
                });
                self.exprs[target_id.0 as usize] = CompiledExpr::Throw(CompiledThrow {
                    problem: prob_id,
                    problem_span: self.resolve_exec_span(&t.problem),
                    keywords: compiled_kws.clone(),
                    span: sp,
                });
                if let (Some(kw_ast), Some((kid, _))) = (t.keywords.as_deref(), compiled_kws) {
                    stack.push(CompileWork::Expr {
                        ast: kw_ast,
                        target_id: kid,
                        top_depth: 0,
                    });
                }
                stack.push(CompileWork::Expr {
                    ast: &t.problem,
                    target_id: prob_id,
                    top_depth: 0,
                });
            }
            CoreExpr::Call(call) => {
                self.compile_call(call, target_id, stack);
            }
            CoreExpr::Message(msg) => {
                let sp = self.resolve_span(msg.span.as_ref());
                self.push_resolved_span(sp.clone(), stack);
                let (pos_args, kw_args) =
                    self.compile_static_message_args(msg, &Span::default(), stack);
                self.exprs[target_id.0 as usize] =
                    CompiledExpr::MessageLiteral(CompiledMessageLiteral {
                        name: msg.name.clone(),
                        pos_args,
                        kw_args,
                        span: sp,
                    });
            }
            CoreExpr::Function(fn_def) => {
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
            CoreExpr::Class(class_def) => {
                let class_code_id = self.reserve_class();
                self.exprs[target_id.0 as usize] = CompiledExpr::MakeClass(class_code_id);
                stack.push(CompileWork::CompileClass {
                    class_def,
                    class_code_id,
                    is_standalone: true,
                });
            }
            CoreExpr::SuperConstruct(sc) => {
                let own_sp = self.resolve_span(sc.span.as_ref());
                self.push_resolved_span(own_sp.clone(), stack);
                // With no span of its own, the call is at the constructor; but its
                // arguments are at what's around the call.
                let (call_span, around_args) = if span_non_empty(&own_sp) {
                    (own_sp, Span::default())
                } else {
                    let ctor_span = self.current_ctor_span.clone().unwrap_or_default();
                    (ctor_span, self.cur_span().clone())
                };
                if sc.keywords.is_none()
                    && let Some((static_args, arr_call_sp, arr_msg_sp)) =
                        match_static_array_args(&sc.args)
                {
                    let mut args_span = self.resolve_fused_spans(&[arr_call_sp, arr_msg_sp]);
                    if !span_non_empty(&args_span) {
                        args_span = around_args;
                    }
                    let mut pos_args = Vec::with_capacity(static_args.len());
                    let mut children = Vec::with_capacity(static_args.len());
                    for arg in static_args {
                        let inner_id = self.reserve_expr();
                        let eid = self.wrap_expr_span(inner_id, &args_span);
                        pos_args.push((eid, self.resolve_exec_span_with_fallback(arg, &args_span)));
                        children.push((arg, inner_id));
                    }
                    self.exprs[target_id.0 as usize] =
                        CompiledExpr::SuperConstruct(CompiledSuperConstruct {
                            pos_args,
                            kw_args: Vec::new(),
                            span: call_span,
                        });
                    for (ast, eid) in children.into_iter().rev() {
                        Self::push_expr_with_span(ast, eid, &args_span, stack);
                    }
                    return;
                }
                let args_inner = self.reserve_expr();
                let args_id = self.wrap_expr_span(args_inner, &around_args);
                let kw = sc.keywords.as_deref().map(|kw| {
                    let kw_inner = self.reserve_expr();
                    (kw, kw_inner)
                });
                // A record which spreads others is made by the call, and is at its place.
                let around_kw = match kw {
                    Some((kw, _)) if is_call_of_record(kw) => around_args.clone(),
                    _ => Span::default(),
                };
                let kw_spec = kw.map(|(kw, kw_inner)| {
                    let kid = self.wrap_expr_span(kw_inner, &around_kw);
                    (kid, self.resolve_exec_span(kw))
                });
                self.exprs[target_id.0 as usize] = CompiledExpr::ApplyParts(CompiledApplyParts {
                    target: CallTargetSpec::SuperConstruct,
                    name: FlanStringAtom::from("op new"),
                    args: args_id,
                    args_span: self.resolve_exec_span(&sc.args),
                    keywords: kw_spec,
                    span: call_span,
                });
                if let Some((kw, kw_inner)) = kw {
                    Self::push_expr_with_span(kw, kw_inner, &around_kw, stack);
                }
                Self::push_expr_with_span(&sc.args, args_inner, &around_args, stack);
            }
            CoreExpr::Super(_) => {
                unreachable!("bare CoreExpr::Super is rejected by parser and ClassChecks");
            }
            CoreExpr::StaticRef(sr) => {
                let sp = self.resolve_span(sr.span.as_ref());
                self.push_resolved_span(sp.clone(), stack);
                let stands_in = self.static_ref_context(&sr.target);
                let this_loc = if stands_in == StaticRefContext::Nested {
                    None
                } else {
                    Some(self.resolve_level_slot(THIS_LEVEL_SLOT))
                };
                let tid = self.reserve_expr();
                self.exprs[target_id.0 as usize] = CompiledExpr::StaticRef(CompiledStaticRef {
                    target: tid,
                    name: sr.name.clone(),
                    stands_in,
                    this_loc,
                    span: sp,
                });
                stack.push(CompileWork::Expr {
                    ast: &sr.target,
                    target_id: tid,
                    top_depth: 0,
                });
            }
        }
    }

    fn try_local_escape(
        &mut self,
        target: &CoreExpr,
        method_name: &FlanStringAtom,
    ) -> Option<LocalEscapeKind> {
        if method_name.as_ascii() != Some("break") {
            return None;
        }
        let CoreExpr::VarRef(vr) = target else {
            return None;
        };
        if !vr.name.starts_with("break ") {
            return None;
        }
        let top = self.boundaries.last_mut().expect("active boundary");
        let has_ret = top.has_return_breaker;
        match top.lookup_local_or_breaker(&vr.name) {
            Some(Ok(_)) => None, // shadowed by a regular variable
            Some(Err(brk)) => Some(LocalEscapeKind::Block(brk.expr_id)),
            None if vr.name.as_ascii() == Some("break return") && has_ret => {
                Some(LocalEscapeKind::Return)
            }
            None => None,
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn emit_local_escape(
        &mut self,
        target_id: ExprId,
        escape_kind: LocalEscapeKind,
        arg: Option<&'a CoreExpr>,
        optional: bool,
        call_span: Span,
        arg_wrap_span: &Span,
        stack: &mut Vec<CompileWork<'a>>,
    ) {
        let (expr_opt, expr_span) = if let Some(e) = arg {
            let inner_id = self.reserve_expr();
            let eid = self.wrap_expr_span(inner_id, arg_wrap_span);
            Self::push_expr_with_span(e, inner_id, arg_wrap_span, stack);
            (
                Some(eid),
                Some(self.resolve_exec_span_with_fallback(e, arg_wrap_span)),
            )
        } else {
            (None, None)
        };
        match escape_kind {
            LocalEscapeKind::Return => {
                self.exprs[target_id.0 as usize] = CompiledExpr::Return(CompiledReturn {
                    expr: expr_opt,
                    optional,
                    expr_span,
                    span: call_span,
                });
            }
            LocalEscapeKind::Block(target_block) => {
                if let CompiledExpr::Block(CompiledBlock {
                    is_break_target, ..
                }) = &mut self.exprs[target_block.0 as usize]
                {
                    *is_break_target = true;
                }
                self.exprs[target_id.0 as usize] = CompiledExpr::LocalBreak(CompiledLocalBreak {
                    target_block,
                    expr: expr_opt,
                    optional,
                    expr_span,
                    span: call_span,
                });
            }
        }
    }

    fn compile_call(
        &mut self,
        call: &'a CoreCall,
        target_id: ExprId,
        stack: &mut Vec<CompileWork<'a>>,
    ) {
        if self.env.iota_plan.and_then(|p| p.outermost_call) == Some(call as *const CoreCall) {
            self.outermost_call = Some(target_id);
        }
        let call_span = self.resolve_span(call.span.as_ref());
        self.push_resolved_span(call_span.clone(), stack);

        // Case A: static `CoreExpr::Message`.
        if let CoreExpr::Message(msg) = &*call.message {
            let msg_span = self.resolve_span(msg.span.as_ref());

            // A1: Intrinsics binary operator or built-in class getter fast path.
            if matches!(&*call.target, CoreExpr::Intrinsics) && msg.keywords.is_empty() {
                if msg.args.len() == 2
                    && let Some(op) = infix_op_from_name(&msg.name)
                {
                    let l_inner = self.reserve_expr();
                    let r_inner = self.reserve_expr();
                    let lid = self.wrap_expr_span(l_inner, &msg_span);
                    let rid = self.wrap_expr_span(r_inner, &msg_span);
                    self.exprs[target_id.0 as usize] = CompiledExpr::Binary(CompiledBinary {
                        op,
                        left: lid,
                        left_span: self.resolve_exec_span_with_fallback(&msg.args[0], &msg_span),
                        right: rid,
                        right_span: self.resolve_exec_span_with_fallback(&msg.args[1], &msg_span),
                        span: call_span,
                    });
                    Self::push_expr_with_span(&msg.args[1], r_inner, &msg_span, stack);
                    Self::push_expr_with_span(&msg.args[0], l_inner, &msg_span, stack);
                    return;
                }
                if msg.args.is_empty() {
                    let cls = match msg.name.as_ascii() {
                        Some("get Array") => Some(BuiltinClass::Array),
                        Some("get Record") => Some(BuiltinClass::Record),
                        _ => None,
                    };
                    if let Some(cls) = cls {
                        let cidx = self.intern_const(RuntimeValue::Class(ClassObject::Class(cls)));
                        self.exprs[target_id.0 as usize] = CompiledExpr::Literal(cidx);
                        return;
                    }
                }
            }

            // A2: `IsVoid(x)."op !"()` -> `IsPresent(x)`.
            if let CoreExpr::IsVoid(iv) = &*call.target
                && msg.name.as_ascii() == Some("op !")
                && msg.args.is_empty()
                && msg.keywords.is_empty()
            {
                let iv_span = self.resolve_span(iv.span.as_ref());
                self.push_resolved_span(iv_span.clone(), stack);
                let sp = if span_non_empty(&iv_span) {
                    iv_span
                } else {
                    call_span
                };
                let eid = self.reserve_expr();
                self.exprs[target_id.0 as usize] = CompiledExpr::IsPresent {
                    expr: eid,
                    span: sp,
                };
                stack.push(CompileWork::Expr {
                    ast: &iv.expr,
                    target_id: eid,
                    top_depth: 0,
                });
                return;
            }

            // A3: `super` getter / method call.
            if matches!(&*call.target, CoreExpr::Super(_)) {
                let this_loc = self.resolve_level_slot(THIS_LEVEL_SLOT);
                let class_loc = self.resolve_level_slot(CLASS_LEVEL_SLOT);
                if msg.args.is_empty()
                    && msg.keywords.is_empty()
                    && strip_get_prefix(&msg.name).is_some()
                {
                    self.exprs[target_id.0 as usize] = CompiledExpr::SuperGet(CompiledSuperGet {
                        this_loc,
                        class_loc,
                        method_name: msg.name.clone(),
                        span: call_span,
                    });
                    return;
                }
                let (pos_args, kw_args) = self.compile_static_message_args(msg, &msg_span, stack);
                self.exprs[target_id.0 as usize] =
                    CompiledExpr::SuperMethodCall(CompiledSuperMethodCall {
                        this_loc,
                        class_loc,
                        name: msg.name.clone(),
                        pos_args,
                        kw_args,
                        span: call_span,
                    });
                return;
            }

            // A4: Direct same-frame escape (`return`, `break`, `continue`, `break <name>`).
            let is_escape_call = msg.name.as_ascii() == Some("break")
                && matches!(
                    &*call.target,
                    CoreExpr::VarRef(v) if v.name.starts_with("break ")
                );
            if is_escape_call
                && msg.keywords.is_empty()
                && msg.args.len() <= 1
                && let Some(escape_kind) = self.try_local_escape(&call.target, &msg.name)
            {
                self.emit_local_escape(
                    target_id,
                    escape_kind,
                    msg.args.first(),
                    msg.args.is_empty(),
                    call_span,
                    &msg_span,
                    stack,
                );
                return;
            }

            // A5: Unary operator fast path.
            if msg.args.is_empty()
                && msg.keywords.is_empty()
                && let Some(op) = unary_op_from_name(&msg.name)
            {
                let oid = self.reserve_expr();
                self.exprs[target_id.0 as usize] = CompiledExpr::Unary(CompiledUnary {
                    op,
                    operand: oid,
                    span: call_span,
                });
                stack.push(CompileWork::Expr {
                    ast: &call.target,
                    target_id: oid,
                    top_depth: 0,
                });
                return;
            }

            // A6: Getter fast path (`get <name>` with no args/keywords).
            if msg.args.is_empty()
                && msg.keywords.is_empty()
                && let Some(prop) = strip_get_prefix(&msg.name)
            {
                let tid = self.reserve_expr();
                self.exprs[target_id.0 as usize] = CompiledExpr::Get(CompiledGet {
                    target: tid,
                    name: prop,
                    method_name: msg.name.clone(),
                    span: call_span,
                });
                stack.push(CompileWork::Expr {
                    ast: &call.target,
                    target_id: tid,
                    top_depth: 0,
                });
                return;
            }

            // A8: Chain of 2+ `.overlay(...)` / `.without(...)` calls rooted at
            // a `Record` literal (e.g. record literals with `delete` entries).
            if msg.keywords.is_empty() && matches!(msg.name.as_ascii(), Some("overlay" | "without"))
            {
                let mut raw_steps: Vec<(bool, &'a [CoreExpr], Span, Span, Span)> = Vec::new();
                let mut chain_around = self.cur_span().clone();
                let mut chain_outer = call_span.clone();
                raw_steps.push((
                    msg.name.as_ascii() == Some("overlay"),
                    &msg.args,
                    call_span.clone(),
                    chain_around.clone(),
                    msg_span.clone(),
                ));
                let mut cur: &'a CoreExpr = &call.target;
                while let CoreExpr::Call(inner) = cur
                    && let CoreExpr::Message(imsg) = &*inner.message
                    && imsg.keywords.is_empty()
                    && matches!(imsg.name.as_ascii(), Some("overlay" | "without"))
                {
                    let inner_own = resolve_span_against(inner.span.as_ref(), &chain_around);
                    if span_non_empty(&inner_own) {
                        chain_around = inner_own.clone();
                        chain_outer = inner_own.clone();
                    }
                    let step_span = if span_non_empty(&inner_own) {
                        inner_own
                    } else {
                        chain_outer.clone()
                    };
                    let imsg_span = resolve_span_against(imsg.span.as_ref(), &chain_around);
                    raw_steps.push((
                        imsg.name.as_ascii() == Some("overlay"),
                        &imsg.args,
                        step_span,
                        chain_around.clone(),
                        imsg_span,
                    ));
                    cur = &inner.target;
                }
                if raw_steps.len() >= 2
                    && let CoreExpr::Literal(lit) = cur
                    && matches!(lit.value, Value::Record(_))
                {
                    raw_steps.reverse();
                    let base = self.intern_const(RuntimeValue::Data(lit.value.clone()));
                    let mut steps = Vec::with_capacity(raw_steps.len());
                    let mut child_exprs: Vec<(&'a CoreExpr, ExprId, Span)> = Vec::new();
                    for (is_overlay, arg_asts, step_span, arg_around, step_msg_span) in raw_steps {
                        let effective_around = if span_non_empty(&step_msg_span) {
                            step_msg_span.clone()
                        } else {
                            arg_around
                        };
                        let mut pos_args = Vec::with_capacity(arg_asts.len());
                        for arg in arg_asts {
                            let inner_id = self.reserve_expr();
                            let eid = self.wrap_expr_span(inner_id, &step_msg_span);
                            let resolved_arg = resolve_exec_span_against(arg, &effective_around);
                            let arg_span = if span_non_empty(&resolved_arg) {
                                resolved_arg
                            } else {
                                step_msg_span.clone()
                            };
                            pos_args.push((eid, arg_span));
                            child_exprs.push((arg, inner_id, step_msg_span.clone()));
                        }
                        if is_overlay {
                            steps.push(RecordChainStep::Overlay {
                                args: pos_args,
                                span: step_span,
                            });
                        } else {
                            steps.push(RecordChainStep::Without {
                                args: pos_args,
                                span: step_span,
                            });
                        }
                    }
                    self.exprs[target_id.0 as usize] = CompiledExpr::RecordChain { base, steps };
                    for (ast, eid, wrap_sp) in child_exprs.into_iter().rev() {
                        Self::push_expr_with_span(ast, eid, &wrap_sp, stack);
                    }
                    return;
                }
            }

            // A7: Index fast path (`op []` with 1 positional arg, no keywords).
            if msg.name.as_ascii() == Some("op []")
                && msg.args.len() == 1
                && msg.keywords.is_empty()
            {
                let tid = self.reserve_expr();
                let k_inner = self.reserve_expr();
                let kid = self.wrap_expr_span(k_inner, &msg_span);
                self.exprs[target_id.0 as usize] = CompiledExpr::Index(CompiledIndex {
                    target: tid,
                    key: kid,
                    key_span: self.resolve_exec_span_with_fallback(&msg.args[0], &msg_span),
                    span: call_span,
                });
                Self::push_expr_with_span(&msg.args[0], k_inner, &msg_span, stack);
                stack.push(CompileWork::Expr {
                    ast: &call.target,
                    target_id: tid,
                    top_depth: 0,
                });
                return;
            }

            // A8: Direct call fast path (`op ()`).
            if msg.name.as_ascii() == Some("op ()") {
                let tid = self.reserve_expr();
                let (pos_args, kw_args) = self.compile_static_message_args(msg, &msg_span, stack);
                self.exprs[target_id.0 as usize] = CompiledExpr::Call(CompiledCall {
                    target: tid,
                    name: None,
                    pos_args,
                    kw_args,
                    is_escape_call: false,
                    span: call_span,
                });
                stack.push(CompileWork::Expr {
                    ast: &call.target,
                    target_id: tid,
                    top_depth: 0,
                });
                return;
            }

            // A9: General static method call.
            let tid = self.reserve_expr();
            if msg.name.as_ascii() == Some("break") {
                self.break_targets.insert(tid);
            }
            let (pos_args, kw_args) = self.compile_static_message_args(msg, &msg_span, stack);
            self.exprs[target_id.0 as usize] = CompiledExpr::Call(CompiledCall {
                target: tid,
                name: Some(msg.name.clone()),
                pos_args,
                kw_args,
                is_escape_call,
                span: call_span,
            });
            stack.push(CompileWork::Expr {
                ast: &call.target,
                target_id: tid,
                top_depth: 0,
            });
            return;
        }

        // Case B: `intrinsics.message(#<name>, <args>[, <keywords>])`.
        if let Some((method_name, args_expr, kw_expr, msg_call_sp, inner_msg_sp)) =
            match_message_parts(&call.message)
        {
            let fused_msg_span = self.resolve_fused_spans(&[msg_call_sp, inner_msg_sp]);

            // B1: Optional same-frame escape (`return ?x`, `break ?x`).
            if kw_expr.is_none()
                && let Some((opt_expr, opt_blk_sp, opt_var_sp)) = match_opt_array_operand(args_expr)
                && let Some(escape_kind) = self.try_local_escape(&call.target, method_name)
            {
                let opt_wrap_span =
                    self.resolve_fused_spans(&[msg_call_sp, inner_msg_sp, opt_blk_sp, opt_var_sp]);
                self.emit_local_escape(
                    target_id,
                    escape_kind,
                    Some(opt_expr),
                    true,
                    call_span,
                    &opt_wrap_span,
                    stack,
                );
                return;
            }

            let target_spec = if matches!(&*call.target, CoreExpr::Super(_)) {
                let this_loc = self.resolve_level_slot(THIS_LEVEL_SLOT);
                let class_loc = self.resolve_level_slot(CLASS_LEVEL_SLOT);
                CallTargetSpec::Super {
                    this_loc,
                    class_loc,
                }
            } else {
                let tid = self.reserve_expr();
                if method_name.as_ascii() == Some("break") {
                    self.break_targets.insert(tid);
                }
                CallTargetSpec::Expr(tid)
            };

            let args_inner = self.reserve_expr();
            let args_id = self.wrap_expr_span(args_inner, &fused_msg_span);
            let kw_inner_and_spec = kw_expr.map(|kw| {
                let k_inner = self.reserve_expr();
                let kid = self.wrap_expr_span(k_inner, &fused_msg_span);
                (
                    k_inner,
                    (
                        kid,
                        self.resolve_exec_span_with_fallback(kw, &fused_msg_span),
                    ),
                )
            });
            let kw_spec = kw_inner_and_spec.as_ref().map(|(_, spec)| spec.clone());
            self.exprs[target_id.0 as usize] = CompiledExpr::ApplyParts(CompiledApplyParts {
                target: target_spec,
                name: method_name.clone(),
                args: args_id,
                args_span: self.resolve_exec_span_with_fallback(args_expr, &fused_msg_span),
                keywords: kw_spec,
                span: call_span,
            });
            if let (Some(kw_ast), Some((k_inner, _))) = (kw_expr, kw_inner_and_spec) {
                Self::push_expr_with_span(kw_ast, k_inner, &fused_msg_span, stack);
            }
            Self::push_expr_with_span(args_expr, args_inner, &fused_msg_span, stack);
            if let CallTargetSpec::Expr(tid) = target_spec {
                stack.push(CompileWork::Expr {
                    ast: &call.target,
                    target_id: tid,
                    top_depth: 0,
                });
            }
            return;
        }

        // Case C: literal `Value::Message` (mirrors JS `Translator.js` lines 1131-1151).
        if let CoreExpr::Literal(lit) = &*call.message
            && let Value::Message(ref m) = lit.value
        {
            let msg_span = self.resolve_span(lit.span.as_ref());
            let mut pos_args = Vec::new();
            for item in m.args().items() {
                if let flan_data_model::ArrayItem::Value { value, .. } = item {
                    let cidx = self.intern_const(RuntimeValue::Data(value.clone()));
                    let eid = self.reserve_expr();
                    self.exprs[eid.0 as usize] = CompiledExpr::Literal(cidx);
                    pos_args.push((eid, msg_span.clone()));
                }
            }
            let mut kw_args = Vec::new();
            for (k, v) in m.keywords().iter() {
                let cidx = self.intern_const(RuntimeValue::Data(v.clone()));
                let eid = self.reserve_expr();
                self.exprs[eid.0 as usize] = CompiledExpr::Literal(cidx);
                kw_args.push((k.clone(), eid, msg_span.clone()));
            }
            if matches!(&*call.target, CoreExpr::Super(_)) {
                let this_loc = self.resolve_level_slot(THIS_LEVEL_SLOT);
                let class_loc = self.resolve_level_slot(CLASS_LEVEL_SLOT);
                self.exprs[target_id.0 as usize] =
                    CompiledExpr::SuperMethodCall(CompiledSuperMethodCall {
                        this_loc,
                        class_loc,
                        name: m.name().clone(),
                        pos_args,
                        kw_args,
                        span: call_span,
                    });
                return;
            }
            let tid = self.reserve_expr();
            if m.name().as_ascii() == Some("break") {
                self.break_targets.insert(tid);
            }
            self.exprs[target_id.0 as usize] = CompiledExpr::Call(CompiledCall {
                target: tid,
                name: Some(m.name().clone()),
                pos_args,
                kw_args,
                is_escape_call: false,
                span: call_span,
            });
            stack.push(CompileWork::Expr {
                ast: &call.target,
                target_id: tid,
                top_depth: 0,
            });
            return;
        }

        // Case D: general dynamic message application (`target(*msg)`).
        let target_spec = if matches!(&*call.target, CoreExpr::Super(_)) {
            let this_loc = self.resolve_level_slot(THIS_LEVEL_SLOT);
            let class_loc = self.resolve_level_slot(CLASS_LEVEL_SLOT);
            CallTargetSpec::Super {
                this_loc,
                class_loc,
            }
        } else {
            CallTargetSpec::Expr(self.reserve_expr())
        };
        let mid = self.reserve_expr();
        self.exprs[target_id.0 as usize] = CompiledExpr::ApplyMessage(CompiledApplyMessage {
            target: target_spec,
            message: mid,
            message_span: self.resolve_exec_span(&call.message),
            span: call_span,
        });
        stack.push(CompileWork::Expr {
            ast: &call.message,
            target_id: mid,
            top_depth: 0,
        });
        if let CallTargetSpec::Expr(tid) = target_spec {
            stack.push(CompileWork::Expr {
                ast: &call.target,
                target_id: tid,
                top_depth: 0,
            });
        }
    }

    fn compile_ctor_body(
        &mut self,
        vars: &'a [CoreClassVar],
        instance_ctor: Option<&'a CoreFunction>,
        static_member_guards: &[StaticMemberGuardSpec<'a>],
        body_ast: &'a CoreExpr,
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
                top_depth: 0,
            });
            return;
        }

        let var_names: HashSet<&FlanStringAtom> = vars.iter().map(|v| &v.name).collect();
        let level_b_idx = self.boundaries.len() - 2;

        let level_slot_of = |boundaries: &mut [Boundary], name: &FlanStringAtom| -> u32 {
            boundaries[level_b_idx]
                .lookup_local_mut(name)
                .expect("member variable bound in level boundary")
                .slot
        };

        let has_init_phase = match body_ast {
            CoreExpr::Block(b)
                if b.breaker_name.is_none() && b.vars.is_empty() && b.funcs.is_empty() =>
            {
                let res_ok = if is_static {
                    !b.statements.is_empty()
                } else {
                    b.result.is_some()
                };
                res_ok
                    && b.statements.iter().all(|st| {
                        matches!(st, CoreBlockStmt::VarSet(vs) if var_names.contains(&vs.name))
                    })
            }
            _ => false,
        };

        if !has_init_phase {
            let mut preamble = Vec::new();
            for v in vars {
                if let Some(ref g) = v.guard {
                    let cg = self.resolve_guard_with_wrapper(g, v.span.as_ref());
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
                let cg = self.resolve_guard_with_wrapper(smg.guard, smg.wrapper_span);
                let sid = self.reserve_stmt();
                self.stmts[sid.0 as usize] = CompiledStmt::MemberGuard {
                    guard: cg,
                    mode: MemberGuardMode::StoreStaticGuard {
                        is_helper: smg.is_helper,
                        fn_idx: smg.fn_idx,
                        arg_idx: smg.arg_idx,
                    },
                };
                preamble.push(sid);
            }
            let inner_id = self.reserve_expr();
            self.exprs[body_id.0 as usize] = CompiledExpr::Block(CompiledBlock {
                stmts: preamble,
                result: Some(CompiledBlockResult {
                    optional: true,
                    expr: inner_id,
                    expr_span: self.resolve_span(body_ast.span()),
                }),
                breaker: None,
                is_breaker_reachable: false,
                is_break_target: false,
                span: Span::default(),
            });
            stack.push(CompileWork::Expr {
                ast: body_ast,
                target_id: inner_id,
                top_depth: 0,
            });
            return;
        }

        let CoreExpr::Block(block) = body_ast else {
            unreachable!("checked by has_init_phase");
        };
        let block_span = self.resolve_span(block.span.as_ref());
        self.push_resolved_span(block_span.clone(), stack);
        let statements = &block.statements;

        let ctor_arg_spans: HashMap<&FlanStringAtom, Span> = instance_ctor
            .map(|ctor| {
                ctor.args
                    .iter()
                    .filter_map(|p| {
                        p.name
                            .as_ref()
                            .map(|n| (n, self.resolve_span(p.span.as_ref())))
                    })
                    .collect()
            })
            .unwrap_or_default();

        let mut compiled_stmts: Vec<StmtId> = Vec::new();
        let mut expr_work: Vec<(&'a CoreExpr, ExprId)> = Vec::new();
        let mut ctor_arg_bound: HashMap<&FlanStringAtom, Span> = HashMap::new();
        let mut idx = 0usize;

        // 1. Leading constructor-arg -> instance-var assignments (pending guard check).
        if !is_static {
            while idx < statements.len() {
                let CoreBlockStmt::VarSet(a) = &statements[idx] else {
                    break;
                };
                let CoreExpr::VarRef(ref rhs_vr) = *a.expr else {
                    break;
                };
                let Some(arg_span) = ctor_arg_spans.get(&rhs_vr.name) else {
                    break;
                };
                ctor_arg_bound.insert(&a.name, arg_span.clone());
                let sid = self.reserve_stmt();
                let (target, target_opt) = self.resolve_assign(&a.name, sid);
                let val_id = self.reserve_expr();
                self.stmts[sid.0 as usize] = CompiledStmt::Assign(CompiledAssign {
                    target,
                    name: a.name.clone(),
                    optional: a.opt,
                    target_opt,
                    value: val_id,
                    value_span: self.resolve_exec_span(&a.expr),
                    span: self.resolve_span(a.span.as_ref()),
                    member_kind,
                    guard_mode: AssignGuardMode::PendingGuardedArg,
                });
                compiled_stmts.push(sid);
                expr_work.push((&a.expr, val_id));
                idx += 1;
            }
        }

        // 2. Interleave member guards with their initializers in text order.
        for v in vars {
            if idx < statements.len()
                && let CoreBlockStmt::VarSet(a) = &statements[idx]
                && a.name == v.name
            {
                idx += 1;
                let a_span = self.resolve_span(a.span.as_ref());
                if let Some(ref g) = v.guard {
                    let cg = self.resolve_guard_with_wrapper(g, v.span.as_ref());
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
                        let (target, target_opt) = self.resolve_assign(&a.name, asid);
                        let val_id = self.reserve_expr();
                        self.stmts[asid.0 as usize] = CompiledStmt::Assign(CompiledAssign {
                            target,
                            name: a.name.clone(),
                            optional: a.opt,
                            target_opt,
                            value: val_id,
                            value_span: self.resolve_exec_span(&a.expr),
                            span: if a_span.start.is_some() {
                                a_span
                            } else {
                                cg.span.clone()
                            },
                            member_kind,
                            guard_mode: AssignGuardMode::Normal,
                        });
                        compiled_stmts.push(asid);
                        expr_work.push((&a.expr, val_id));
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
                        let (target, target_opt) = self.resolve_assign(&a.name, asid);
                        let val_id = self.reserve_expr();
                        self.stmts[asid.0 as usize] = CompiledStmt::Assign(CompiledAssign {
                            target,
                            name: a.name.clone(),
                            optional: a.opt,
                            target_opt,
                            value: val_id,
                            value_span: self.resolve_exec_span(&a.expr),
                            span: a_span,
                            member_kind,
                            guard_mode,
                        });
                        compiled_stmts.push(asid);
                        expr_work.push((&a.expr, val_id));
                    }
                } else {
                    let asid = self.reserve_stmt();
                    let (target, target_opt) = self.resolve_assign(&a.name, asid);
                    let val_id = self.reserve_expr();
                    self.stmts[asid.0 as usize] = CompiledStmt::Assign(CompiledAssign {
                        target,
                        name: a.name.clone(),
                        optional: a.opt,
                        target_opt,
                        value: val_id,
                        value_span: self.resolve_exec_span(&a.expr),
                        span: a_span,
                        member_kind,
                        guard_mode: AssignGuardMode::Normal,
                    });
                    compiled_stmts.push(asid);
                    expr_work.push((&a.expr, val_id));
                }
            } else if let Some(ref g) = v.guard {
                let cg = self.resolve_guard_with_wrapper(g, v.span.as_ref());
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
            stack.push(CompileWork::BlockStmt {
                ast: &statements[idx],
                target_id: sid,
                top_depth: 0,
            });
            idx += 1;
        }

        // 4. Static-member-scoped method/helper guards (at the end of the
        //    static declaration phase, just before any `static { ... }` block).
        for smg in static_member_guards {
            let cg = self.resolve_guard_with_wrapper(smg.guard, smg.wrapper_span);
            let sid = self.reserve_stmt();
            self.stmts[sid.0 as usize] = CompiledStmt::MemberGuard {
                guard: cg,
                mode: MemberGuardMode::StoreStaticGuard {
                    is_helper: smg.is_helper,
                    fn_idx: smg.fn_idx,
                    arg_idx: smg.arg_idx,
                },
            };
            compiled_stmts.push(sid);
        }

        let compiled_result = block.result.as_deref().map(|res_expr| {
            let res_id = self.reserve_expr();
            stack.push(CompileWork::Expr {
                ast: res_expr,
                target_id: res_id,
                top_depth: 0,
            });
            CompiledBlockResult {
                optional: block.result_opt,
                expr: res_id,
                expr_span: self.resolve_span(stated_result_of(block).and_then(CoreExpr::span)),
            }
        });
        self.exprs[body_id.0 as usize] = CompiledExpr::Block(CompiledBlock {
            stmts: compiled_stmts,
            result: compiled_result,
            breaker: None,
            is_breaker_reachable: false,
            is_break_target: false,
            span: block_span,
        });
        for (ast, eid) in expr_work.into_iter().rev() {
            stack.push(CompileWork::Expr {
                ast,
                target_id: eid,
                top_depth: 0,
            });
        }
    }
}

enum LocalEscapeKind {
    Return,
    Block(ExprId),
}

/// Mirrors JS `Translator.#simpleConstructorElseNull` to determine whether the
/// constructor is a synthesized pass-through default constructor
/// (`ctor_is_default_pass`) and whether it is a simple zero-arg constructor
/// (`ctor_is_simple_zero_arg`, reporting `MethodArgCount("op new")` instead of
/// `FunctionArgCount`).
fn classify_simple_ctor(class_def: &CoreClass) -> (bool, bool) {
    let ctor = &class_def.instance_constructor;
    let ivar_names: HashSet<&FlanStringAtom> =
        class_def.instance_vars.iter().map(|v| &v.name).collect();
    let two_rests = ctor.args.len() == 2
        && ctor.args[0].kind == CoreArgKind::Rest
        && ctor.args[0].guard.is_none()
        && ctor.args[1].kind == CoreArgKind::KeywordRest
        && ctor.args[1].guard.is_none();
    let args_name = if two_rests {
        ctor.args[0].name.as_ref()
    } else {
        None
    };
    let kw_name = if two_rests {
        ctor.args[1].name.as_ref()
    } else {
        None
    };
    let pass = matches!(
        (args_name, kw_name),
        (Some(an), Some(kn)) if !ivar_names.contains(an) && !ivar_names.contains(kn)
    );
    if !pass && !ctor.args.is_empty() {
        return (false, false);
    }

    let mut calls = 0usize;
    let mut has_post = false;
    let mut cur: Option<&CoreExpr> = Some(ctor.expr.as_ref());
    while let Some(e) = cur {
        let CoreExpr::Block(b) = e else {
            return (false, false);
        };
        if b.breaker_name.is_some() || !b.vars.is_empty() || !b.funcs.is_empty() {
            return (false, false);
        }
        for st in &b.statements {
            match st {
                CoreBlockStmt::VarSet(a) if ivar_names.contains(&a.name) => {
                    if calls > 0 {
                        has_post = true;
                    }
                }
                CoreBlockStmt::Expr(expr) => {
                    let is_ok_super = if let CoreExpr::SuperConstruct(sc) = expr.as_ref() {
                        if pass {
                            matches!(&*sc.args, CoreExpr::VarRef(v) if Some(&v.name) == args_name)
                                && matches!(
                                    sc.keywords.as_deref(),
                                    Some(CoreExpr::VarRef(v)) if Some(&v.name) == kw_name
                                )
                        } else {
                            sc.keywords.is_none()
                                && matches!(
                                    &*sc.args,
                                    CoreExpr::Literal(l)
                                        if matches!(&l.value, Value::Array(a) if a.is_empty())
                                )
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
        cur = b.result.as_deref();
    }

    if calls != 1 || (pass && has_post) {
        return (false, false);
    }

    let guarded_consts: HashSet<&FlanStringAtom> = class_def
        .instance_vars
        .iter()
        .filter(|v| !v.mutable && v.guard.is_some())
        .map(|v| &v.name)
        .collect();
    if !guarded_consts.is_empty() {
        let CoreExpr::Block(b) = ctor.expr.as_ref() else {
            return (false, false);
        };
        if b.breaker_name.is_some()
            || !b.vars.is_empty()
            || !b.funcs.is_empty()
            || !b.result_opt
            || b.result.is_none()
            || !b
                .statements
                .iter()
                .all(|st| matches!(st, CoreBlockStmt::VarSet(a) if ivar_names.contains(&a.name)))
        {
            return (false, false);
        }
        let mut idx = 0usize;
        for v in &class_def.instance_vars {
            if idx < b.statements.len()
                && let CoreBlockStmt::VarSet(a) = &b.statements[idx]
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
