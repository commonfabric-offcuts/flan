//! Canonical 27-node Flan AST (`core.flan.ast.*@1`) types, single-source
//! schema, iterative drop, and iterative `CoreAst -> Value` serialization.

pub mod from_value;
pub mod schema;
pub mod to_value;

use std::mem;

use flan_data_model::{FabricMessage, Value};
use flan_util::{FlanStringAtom, Span};

use crate::{Id, Project, VarId};

pub use from_value::{
    AstError, FreeUses, PathStep, UNIVERSAL_PRELUDE_CLASS_NAMES, UNIVERSAL_PRELUDE_SOURCE,
    err_wrong_kind, format_ast_path, free_uses_of_core_expr, has_top_result, is_import_source,
    is_module_scheme, is_universal_prelude_name, read_expr_structure, read_node_structure,
    read_program_structure, read_program_structure_with_stand_ins,
    read_program_structure_without_paths, universal_prelude_imports_of_used,
};
pub use schema::{AST_SCHEMA, FieldSpec, FieldType, NodeKind, NodeSpec, VAR_ID_TAG, Want};
pub use to_value::{core_expr_to_value, core_node_to_value, core_program_to_value};

/// Normalizes an optional [`Span`]: returns `None` if all three fields are
/// absent (matching JS `AstPayload.spanOf`).
pub fn normalize_span(span: Option<Span>) -> Option<Span> {
    span.filter(|s| s.path.is_some() || s.start.is_some() || s.length.is_some())
}

/// Normalizes a [`Span`] by value, returning `None` if empty.
pub fn non_empty_span(span: Span) -> Option<Span> {
    normalize_span(Some(span))
}

/// Kind of a canonical `Arg` declaration (`core.flan.ast.Arg@1`).
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum CoreArgKind {
    /// Positional required argument.
    Required,
    /// Positional optional argument (`?x`).
    Opt,
    /// Positional rest argument (`...xs`).
    Rest,
    /// Required keyword argument (`k: x`).
    Keyword,
    /// Optional keyword argument (`k: ?x`).
    OptKeyword,
    /// Keyword rest argument (`...: kws`).
    KeywordRest,
}

impl CoreArgKind {
    /// Returns the symbol spelling of this argument kind.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Required => "required",
            Self::Opt => "opt",
            Self::Rest => "rest",
            Self::Keyword => "keyword",
            Self::OptKeyword => "optKeyword",
            Self::KeywordRest => "keywordRest",
        }
    }

    /// Parses an argument kind from its symbol spelling.
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "required" => Some(Self::Required),
            "opt" => Some(Self::Opt),
            "rest" => Some(Self::Rest),
            "keyword" => Some(Self::Keyword),
            "optKeyword" => Some(Self::OptKeyword),
            "keywordRest" => Some(Self::KeywordRest),
            _ => None,
        }
    }
}

/// One `{ key, id }` binding in a [`CoreImport`].
#[derive(Clone, Debug)]
pub struct CoreImportBinding {
    /// Source key symbol.
    pub key: FlanStringAtom,
    /// The id it is bound to.
    pub id: FlanStringAtom,
}

/// `core.flan.ast.Import@1`.
#[derive(Clone, Debug)]
pub struct CoreImport {
    /// Source string (`"<scheme>:<path>"`).
    pub source: FlanStringAtom,
    /// Namespace symbol for namespace imports, or `None`.
    pub namespace: Option<FlanStringAtom>,
    /// Bindings imported from `source`.
    pub bindings: Vec<CoreImportBinding>,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.ModuleExport@1`.
#[derive(Clone, Debug)]
pub struct CoreModuleExport {
    /// The module's name, an identifier.
    pub name: FlanStringAtom,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.VarRef@1`.
#[derive(Clone, Debug)]
pub struct CoreVarRef {
    /// The id of the variable.
    pub id: Id,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.Arg@1`.
#[derive(Clone, Debug)]
pub struct CoreArg {
    /// The id it binds, or `None` for a placeholder (`-`). It's a name, but for the emit function
    /// of a top-level program.
    pub id: Option<Id>,
    /// Argument kind.
    pub kind: CoreArgKind,
    /// External keyword for `Keyword` / `OptKeyword`, or `None`.
    pub key: Option<FlanStringAtom>,
    /// Optional guard reference.
    pub guard: Option<CoreVarRef>,
    /// Optional doc text (entry from `* args:`).
    pub doc: Option<FlanStringAtom>,
    /// Whether marked `unused`.
    pub unused: bool,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.ClassVar@1`.
#[derive(Clone, Debug)]
pub struct CoreClassVar {
    /// The id of the variable or member-class slot.
    pub id: FlanStringAtom,
    /// Optional guard reference.
    pub guard: Option<CoreVarRef>,
    /// Whether `?` allows `void`.
    pub opt: bool,
    /// Whether declared `let` (mutable).
    pub mutable: bool,
    /// Whether this slot holds a member class.
    pub member_class: bool,
    /// Whether marked `unused`.
    pub unused: bool,
    /// Optional doc comment text.
    pub doc: Option<FlanStringAtom>,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.OptionalGuard@1`.
#[derive(Clone, Debug)]
pub struct CoreOptionalGuard {
    /// Guard reference.
    pub guard: CoreVarRef,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.VoidGuard@1`.
#[derive(Clone, Debug)]
pub struct CoreVoidGuard {
    /// Optional span.
    pub span: Option<Span>,
}

/// Result guard of a [`CoreFunction`].
#[derive(Clone, Debug)]
pub enum CoreResultGuard {
    /// `:: Name`
    VarRef(CoreVarRef),
    /// `:: ?Name`
    OptionalGuard(CoreOptionalGuard),
    /// `:: void`
    VoidGuard(CoreVoidGuard),
}

/// Guard of a [`CoreGuardCheck`].
#[derive(Clone, Debug)]
pub enum CoreCheckGuard {
    /// `:: Name`
    VarRef(CoreVarRef),
    /// `:: ?Name`
    OptionalGuard(CoreOptionalGuard),
}

/// `core.flan.ast.VarDef@1`.
#[derive(Clone, Debug)]
pub struct CoreVarDef {
    /// The id it binds.
    pub id: FlanStringAtom,
    /// Optional guard reference.
    pub guard: Option<CoreVarRef>,
    /// Initializer expression.
    pub expr: Box<CoreExpr>,
    /// Whether declared `let` (mutable).
    pub mutable: bool,
    /// Whether `?` allows `void`.
    pub opt: bool,
    /// Whether marked `unused`.
    pub unused: bool,
    /// Optional doc comment text.
    pub doc: Option<FlanStringAtom>,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.VarSet@1`.
#[derive(Clone, Debug)]
pub struct CoreVarSet {
    /// The id of the target variable.
    pub id: FlanStringAtom,
    /// Value expression.
    pub expr: Box<CoreExpr>,
    /// Whether `= ?expr` allows `void`.
    pub opt: bool,
    /// Optional span.
    pub span: Option<Span>,
}

/// One definition in a [`CoreBlock`]'s `funcs` array (a named `Function` or `Class`).
#[derive(Clone, Debug)]
pub enum CoreBlockDef {
    /// Named function statement.
    Function(Box<CoreFunction>),
    /// Named class statement.
    Class(Box<CoreClass>),
}

/// One statement in a [`CoreBlock`]'s `statements` array (an expression or `VarSet`).
#[derive(Clone, Debug)]
pub enum CoreBlockStmt {
    /// Expression statement.
    Expr(Box<CoreExpr>),
    /// Assignment statement.
    VarSet(Box<CoreVarSet>),
}

/// `core.flan.ast.Block@1`.
#[derive(Clone, Debug)]
pub struct CoreBlock {
    /// The id of its breaker, if it has one.
    pub breaker_id: Option<VarId>,
    /// Leading variable definitions (`const` / `let`).
    pub vars: Vec<CoreVarDef>,
    /// Mutually-recursive function/class statements.
    pub funcs: Vec<CoreBlockDef>,
    /// Statements (expressions and assignments).
    pub statements: Vec<CoreBlockStmt>,
    /// Optional `=>` result expression.
    pub result: Option<Box<CoreExpr>>,
    /// Whether the result may be `void`, as `=> ?expr` states. (An escape is not a result.)
    pub result_opt: bool,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.Call@1`.
#[derive(Clone, Debug)]
pub struct CoreCall {
    /// Receiver expression.
    pub target: Box<CoreExpr>,
    /// Message expression (`Message` node or expression evaluating to a `Message`).
    pub message: Box<CoreExpr>,
    /// Optional span.
    pub span: Option<Span>,
}

/// The message of a call, where it's known before the program runs (`Call.staticMessage`).
///
/// An AST given as data may have it as a `Message` node, or as a `Literal` whose value is a
/// `message`. Whatever checks a program asks [`CoreCall::static_message`] for it, so that it takes
/// the two alike.
#[derive(Clone, Copy, Debug)]
pub enum StaticMessage<'a> {
    /// A `Message` node.
    Node(&'a CoreMessage),
    /// The `message` which a `Literal` holds.
    Literal(&'a FabricMessage),
}

impl<'a> StaticMessage<'a> {
    /// The name of the method.
    pub fn name(self) -> &'a FlanStringAtom {
        match self {
            Self::Node(node) => &node.name,
            Self::Literal(message) => message.name(),
        }
    }

    /// How many positional arguments there are.
    pub fn arg_count(self) -> usize {
        match self {
            Self::Node(node) => node.args.len(),
            Self::Literal(message) => message.args().len(),
        }
    }

    /// Whether there is any keyword argument.
    pub fn has_keywords(self) -> bool {
        match self {
            Self::Node(node) => !node.keywords.is_empty(),
            Self::Literal(message) => !message.keywords().is_empty(),
        }
    }

    /// The expressions of the positional arguments, but none for a literal message: each of those
    /// is a value, in which there is nothing for a check to find.
    pub fn arg_exprs(self) -> &'a [CoreExpr] {
        match self {
            Self::Node(node) => &node.args,
            Self::Literal(_) => &[],
        }
    }

    /// The same for the keyword arguments, each with its key.
    pub fn keyword_exprs(self) -> &'a [(FlanStringAtom, CoreExpr)] {
        match self {
            Self::Node(node) => &node.keywords,
            Self::Literal(_) => &[],
        }
    }

    /// The value of the positional argument at `index`, if it's a literal one.
    pub fn arg_value(self, index: usize) -> Option<&'a Value> {
        match self {
            Self::Node(node) => match node.args.get(index)? {
                CoreExpr::Literal(literal) => Some(&literal.value),
                _ => None,
            },
            Self::Literal(message) => message.args().get(index),
        }
    }

    /// Whether this is `break()`, with no arguments: what a `return` with no value gives the breaker
    /// which it calls.
    pub fn is_bare_break(self) -> bool {
        self.name().as_ascii() == Some("break") && self.arg_count() == 0 && !self.has_keywords()
    }
}

impl CoreCall {
    /// The message, if it's known before the program runs.
    pub fn static_message(&self) -> Option<StaticMessage<'_>> {
        match self.message.as_ref() {
            CoreExpr::Message(node) => Some(StaticMessage::Node(node)),
            CoreExpr::Literal(literal) => match &literal.value {
                Value::Message(message) => Some(StaticMessage::Literal(message)),
                _ => None,
            },
            _ => None,
        }
    }

    /// The name of the method which this calls, if the program fixes it (`Call.name`): that of the
    /// [`static_message`](Self::static_message), or the literal one from which a message is made as
    /// the program runs.
    pub fn method_name(&self) -> Option<&FlanStringAtom> {
        if let Some(message) = self.static_message() {
            return Some(message.name());
        }
        let CoreExpr::Call(making) = self.message.as_ref() else {
            return None;
        };
        if !matches!(making.target.as_ref(), CoreExpr::Intrinsics) {
            return None;
        }
        let message = making.static_message()?;
        if message.name().as_ascii() != Some("message")
            || message.has_keywords()
            || !(2..=3).contains(&message.arg_count())
        {
            return None;
        }
        match message.arg_value(0)? {
            Value::Symbol(name) => Some(name.as_atom()),
            _ => None,
        }
    }
}

/// `core.flan.ast.Message@1`.
#[derive(Clone, Debug)]
pub struct CoreMessage {
    /// Method name symbol.
    pub name: FlanStringAtom,
    /// Positional argument expressions.
    pub args: Vec<CoreExpr>,
    /// Plain keyword argument `(key, expr)` pairs in written order.
    pub keywords: Vec<(FlanStringAtom, CoreExpr)>,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.Function@1`.
#[derive(Clone, Debug)]
pub struct CoreFunction {
    /// The id it is bound to, if it has one, as a class's method does not.
    pub id: Option<FlanStringAtom>,
    /// The name, for a class's method, which nothing binds.
    pub name: Option<FlanStringAtom>,
    /// Declared parameters.
    pub args: Vec<CoreArg>,
    /// Optional result guard.
    pub result_guard: Option<CoreResultGuard>,
    /// Body expression.
    pub expr: Box<CoreExpr>,
    /// Optional doc comment text (without `* args:` / `* returns:` section).
    pub doc: Option<FlanStringAtom>,
    /// Optional `* returns:` doc text.
    pub result_doc: Option<FlanStringAtom>,
    /// Whether the function may produce `void`.
    pub result_opt: bool,
    /// Whether marked `unused`.
    pub unused: bool,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.Class@1`.
#[derive(Clone, Debug)]
pub struct CoreClass {
    /// The id (`None` for anonymous class expressions).
    pub id: Option<FlanStringAtom>,
    /// Optional doc comment text.
    pub doc: Option<FlanStringAtom>,
    /// Whether declared `final`.
    pub is_final: bool,
    /// Superclass expression.
    pub superclass: Box<CoreExpr>,
    /// Instance variables (and member-class slots).
    pub instance_vars: Vec<CoreClassVar>,
    /// Unnamed instance constructor function.
    pub instance_constructor: Box<CoreFunction>,
    /// Named public instance methods.
    pub instance_methods: Vec<CoreFunction>,
    /// Names of `final` instance methods.
    pub final_method_names: Vec<FlanStringAtom>,
    /// Named private instance helper functions.
    pub instance_funcs: Vec<CoreFunction>,
    /// Static variables (and static member-class slots).
    pub static_vars: Vec<CoreClassVar>,
    /// Unnamed static constructor function.
    pub static_constructor: Box<CoreFunction>,
    /// Named public static methods.
    pub static_methods: Vec<CoreFunction>,
    /// Names of `final` static methods.
    pub static_final_method_names: Vec<FlanStringAtom>,
    /// Named private static helper functions.
    pub static_funcs: Vec<CoreFunction>,
    /// Whether marked `unused`.
    pub unused: bool,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.If@1`.
#[derive(Clone, Debug)]
pub struct CoreIf {
    /// Condition expression.
    pub test: Box<CoreExpr>,
    /// Then-branch expression.
    pub then_branch: Box<CoreExpr>,
    /// Optional else-branch expression.
    pub else_branch: Option<Box<CoreExpr>>,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.Loop@1`.
#[derive(Clone, Debug)]
pub struct CoreLoop {
    /// Repeated body expression.
    pub expr: Box<CoreExpr>,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.IsVoid@1`.
#[derive(Clone, Debug)]
pub struct CoreIsVoid {
    /// Tested expression.
    pub expr: Box<CoreExpr>,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.GuardCheck@1`.
#[derive(Clone, Debug)]
pub struct CoreGuardCheck {
    /// Checked expression.
    pub expr: Box<CoreExpr>,
    /// Guard.
    pub guard: CoreCheckGuard,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.Literal@1`.
#[derive(Clone, Debug)]
pub struct CoreLiteral {
    /// Literal data value.
    pub value: Value,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.StaticRef@1`.
#[derive(Clone, Debug)]
pub struct CoreStaticRef {
    /// Target class expression.
    pub target: Box<CoreExpr>,
    /// Static variable or helper function name.
    pub name: FlanStringAtom,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.Super@1`.
#[derive(Clone, Debug)]
pub struct CoreSuper {
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.SuperConstruct@1`.
#[derive(Clone, Debug)]
pub struct CoreSuperConstruct {
    /// Expression evaluating to positional arguments `Array`.
    pub args: Box<CoreExpr>,
    /// Optional expression evaluating to keyword arguments `Record`.
    pub keywords: Option<Box<CoreExpr>>,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.Throw@1`.
#[derive(Clone, Debug)]
pub struct CoreThrow {
    /// Problem (or error) expression.
    pub problem: Box<CoreExpr>,
    /// Optional keyword arguments `Record` expression.
    pub keywords: Option<Box<CoreExpr>>,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.Try@1`.
#[derive(Clone, Debug)]
pub struct CoreTry {
    /// Body expression.
    pub body: Box<CoreExpr>,
    /// Optional catch argument (`required`, named, no guard/doc).
    pub catch_arg: Option<CoreArg>,
    /// Optional catch handler expression.
    pub handler: Option<Box<CoreExpr>>,
    /// Optional finally expression.
    pub finally_expr: Option<Box<CoreExpr>>,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.VoidWrangler@1`.
#[derive(Clone, Debug)]
pub struct CoreVoidWrangler {
    /// Two or more operands evaluated left to right.
    pub operands: Vec<CoreExpr>,
    /// Optional span.
    pub span: Option<Span>,
}

/// `core.flan.ast.Program@1`.
#[derive(Clone, Debug)]
pub struct CoreProgram {
    /// The project which the program declares, or `None`.
    pub project: Option<Project>,
    /// Ordered imports (prelude imports used by the program, then written imports).
    pub imports: Vec<CoreImport>,
    /// The modules which the program exports, in order (those of modules, and of
    /// project files, only).
    pub module_exports: Vec<CoreModuleExport>,
    /// Root body expression (`Block`, `Function` for top-level programs, or lone expression).
    pub body: Box<CoreExpr>,
    /// Exported names (module programs only).
    pub exports: Vec<FlanStringAtom>,
    /// Optional file doc comment text.
    pub doc: Option<FlanStringAtom>,
    /// Optional span (root carries `path` when present).
    pub span: Option<Span>,
    /// Parser-detected class rule violations, reported in `ClassChecks` order.
    pub deferred_class_problems: Vec<crate::ClassTextProblem>,
    /// Parser-detected `unused` constructor parameter violations
    /// (each `(cp_offset, message)`), reported in `UnusedBindings` order.
    pub deferred_unused_problems: Vec<(usize, String)>,
}

/// One of the 18 canonical expression AST nodes.
#[derive(Clone, Debug)]
pub enum CoreExpr {
    /// `core.flan.ast.Literal@1`
    Literal(Box<CoreLiteral>),
    /// `core.flan.ast.VarRef@1`
    VarRef(Box<CoreVarRef>),
    /// `core.flan.ast.Call@1`
    Call(Box<CoreCall>),
    /// `core.flan.ast.Message@1`
    Message(Box<CoreMessage>),
    /// `core.flan.ast.VoidWrangler@1`
    VoidWrangler(Box<CoreVoidWrangler>),
    /// `core.flan.ast.Intrinsics@1(null)`
    Intrinsics,
    /// `core.flan.ast.Block@1`
    Block(Box<CoreBlock>),
    /// `core.flan.ast.If@1`
    If(Box<CoreIf>),
    /// `core.flan.ast.Loop@1`
    Loop(Box<CoreLoop>),
    /// `core.flan.ast.Function@1`
    Function(Box<CoreFunction>),
    /// `core.flan.ast.Class@1`
    Class(Box<CoreClass>),
    /// `core.flan.ast.IsVoid@1`
    IsVoid(Box<CoreIsVoid>),
    /// `core.flan.ast.GuardCheck@1`
    GuardCheck(Box<CoreGuardCheck>),
    /// `core.flan.ast.Try@1`
    Try(Box<CoreTry>),
    /// `core.flan.ast.Throw@1`
    Throw(Box<CoreThrow>),
    /// `core.flan.ast.Super@1`
    Super(Box<CoreSuper>),
    /// `core.flan.ast.SuperConstruct@1`
    SuperConstruct(Box<CoreSuperConstruct>),
    /// `core.flan.ast.StaticRef@1`
    StaticRef(Box<CoreStaticRef>),
}

/// Any of the 27 canonical Flan AST nodes.
#[derive(Clone, Debug)]
pub enum CoreNode {
    /// `core.flan.ast.Program@1`
    Program(Box<CoreProgram>),
    /// `core.flan.ast.Import@1`
    Import(Box<CoreImport>),
    /// `core.flan.ast.ModuleExport@1`
    ModuleExport(Box<CoreModuleExport>),
    /// `core.flan.ast.Arg@1`
    Arg(Box<CoreArg>),
    /// `core.flan.ast.ClassVar@1`
    ClassVar(Box<CoreClassVar>),
    /// `core.flan.ast.VarDef@1`
    VarDef(Box<CoreVarDef>),
    /// `core.flan.ast.VarSet@1`
    VarSet(Box<CoreVarSet>),
    /// `core.flan.ast.OptionalGuard@1`
    OptionalGuard(Box<CoreOptionalGuard>),
    /// `core.flan.ast.VoidGuard@1`
    VoidGuard(Box<CoreVoidGuard>),
    /// One of the 18 expression nodes.
    Expr(CoreExpr),
}

impl CoreExpr {
    /// Returns the [`NodeKind`] of this expression node.
    pub const fn kind(&self) -> NodeKind {
        match self {
            Self::Literal(_) => NodeKind::Literal,
            Self::VarRef(_) => NodeKind::VarRef,
            Self::Call(_) => NodeKind::Call,
            Self::Message(_) => NodeKind::Message,
            Self::VoidWrangler(_) => NodeKind::VoidWrangler,
            Self::Intrinsics => NodeKind::Intrinsics,
            Self::Block(_) => NodeKind::Block,
            Self::If(_) => NodeKind::If,
            Self::Loop(_) => NodeKind::Loop,
            Self::Function(_) => NodeKind::Function,
            Self::Class(_) => NodeKind::Class,
            Self::IsVoid(_) => NodeKind::IsVoid,
            Self::GuardCheck(_) => NodeKind::GuardCheck,
            Self::Try(_) => NodeKind::Try,
            Self::Throw(_) => NodeKind::Throw,
            Self::Super(_) => NodeKind::Super,
            Self::SuperConstruct(_) => NodeKind::SuperConstruct,
            Self::StaticRef(_) => NodeKind::StaticRef,
        }
    }

    /// Returns this expression's optional [`Span`].
    pub fn span(&self) -> Option<&Span> {
        match self {
            Self::Literal(n) => n.span.as_ref(),
            Self::VarRef(n) => n.span.as_ref(),
            Self::Call(n) => n.span.as_ref(),
            Self::Message(n) => n.span.as_ref(),
            Self::VoidWrangler(n) => n.span.as_ref(),
            Self::Intrinsics => None,
            Self::Block(n) => n.span.as_ref(),
            Self::If(n) => n.span.as_ref(),
            Self::Loop(n) => n.span.as_ref(),
            Self::Function(n) => n.span.as_ref(),
            Self::Class(n) => n.span.as_ref(),
            Self::IsVoid(n) => n.span.as_ref(),
            Self::GuardCheck(n) => n.span.as_ref(),
            Self::Try(n) => n.span.as_ref(),
            Self::Throw(n) => n.span.as_ref(),
            Self::Super(n) => n.span.as_ref(),
            Self::SuperConstruct(n) => n.span.as_ref(),
            Self::StaticRef(n) => n.span.as_ref(),
        }
    }

    /// Creates an empty `Block` (the canonical representation of `void`).
    pub fn empty_block(span: Option<Span>) -> Self {
        Self::Block(Box::new(CoreBlock {
            breaker_id: None,
            vars: Vec::new(),
            funcs: Vec::new(),
            statements: Vec::new(),
            result: None,
            result_opt: false,
            span: normalize_span(span),
        }))
    }

    /// Creates a `Call` whose `message` is an unspanned `Message` node.
    pub fn call_of(
        target: CoreExpr,
        name: impl Into<FlanStringAtom>,
        args: Vec<CoreExpr>,
        keywords: Vec<(FlanStringAtom, CoreExpr)>,
        span: Option<Span>,
    ) -> Self {
        Self::Call(Box::new(CoreCall {
            target: Box::new(target),
            message: Box::new(Self::Message(Box::new(CoreMessage {
                name: name.into(),
                args,
                keywords,
                span: None,
            }))),
            span: normalize_span(span),
        }))
    }

    /// Creates a `Literal` node.
    pub fn literal(value: Value, span: Option<Span>) -> Self {
        Self::Literal(Box::new(CoreLiteral {
            value,
            span: normalize_span(span),
        }))
    }

    /// Replaces this expression's optional [`Span`].
    pub fn set_span(&mut self, span: Option<Span>) {
        let s = normalize_span(span);
        match self {
            Self::Literal(n) => n.span = s,
            Self::VarRef(n) => n.span = s,
            Self::Call(n) => n.span = s,
            Self::Message(n) => n.span = s,
            Self::VoidWrangler(n) => n.span = s,
            Self::Intrinsics => {}
            Self::Block(n) => n.span = s,
            Self::If(n) => n.span = s,
            Self::Loop(n) => n.span = s,
            Self::Function(n) => n.span = s,
            Self::Class(n) => n.span = s,
            Self::IsVoid(n) => n.span = s,
            Self::GuardCheck(n) => n.span = s,
            Self::Try(n) => n.span = s,
            Self::Throw(n) => n.span = s,
            Self::Super(n) => n.span = s,
            Self::SuperConstruct(n) => n.span = s,
            Self::StaticRef(n) => n.span = s,
        }
    }

    /// Consumes a [`CoreExpr::Literal`] and returns its inner [`Value`], or
    /// `None` if this expression is not a literal.
    pub fn into_literal_value(mut self) -> Option<Value> {
        match &mut self {
            Self::Literal(lit) => Some(mem::replace(&mut lit.value, Value::Null)),
            _ => None,
        }
    }

    /// Consumes a [`CoreExpr::VarRef`] and returns its inner [`CoreVarRef`].
    pub fn into_var_ref(mut self) -> Option<CoreVarRef> {
        match &mut self {
            Self::VarRef(v) => Some(mem::replace(
                v.as_mut(),
                CoreVarRef {
                    id: Id::Name(FlanStringAtom::empty()),
                    span: None,
                },
            )),
            _ => None,
        }
    }

    /// Consumes a [`CoreExpr::Function`] and returns its boxed [`CoreFunction`].
    pub fn into_function(mut self) -> Option<Box<CoreFunction>> {
        match &mut self {
            Self::Function(f) => Some(mem::replace(
                f,
                Box::new(CoreFunction {
                    id: None,
                    name: None,
                    args: Vec::new(),
                    result_guard: None,
                    expr: Box::new(Self::Intrinsics),
                    doc: None,
                    result_doc: None,
                    result_opt: false,
                    unused: false,
                    span: None,
                }),
            )),
            _ => None,
        }
    }

    /// Consumes a [`CoreExpr::Class`] and returns its boxed [`CoreClass`].
    pub fn into_class(mut self) -> Option<Box<CoreClass>> {
        match &mut self {
            Self::Class(c) => Some(mem::replace(
                c,
                Box::new(CoreClass {
                    id: None,
                    doc: None,
                    is_final: false,
                    superclass: Box::new(Self::Intrinsics),
                    instance_vars: Vec::new(),
                    instance_constructor: Box::new(CoreFunction {
                        id: None,
                        name: None,
                        args: Vec::new(),
                        result_guard: None,
                        expr: Box::new(Self::Intrinsics),
                        doc: None,
                        result_doc: None,
                        result_opt: false,
                        unused: false,
                        span: None,
                    }),
                    instance_methods: Vec::new(),
                    final_method_names: Vec::new(),
                    instance_funcs: Vec::new(),
                    static_vars: Vec::new(),
                    static_constructor: Box::new(CoreFunction {
                        id: None,
                        name: None,
                        args: Vec::new(),
                        result_guard: None,
                        expr: Box::new(Self::Intrinsics),
                        doc: None,
                        result_doc: None,
                        result_opt: false,
                        unused: false,
                        span: None,
                    }),
                    static_methods: Vec::new(),
                    static_final_method_names: Vec::new(),
                    static_funcs: Vec::new(),
                    unused: false,
                    span: None,
                }),
            )),
            _ => None,
        }
    }

    /// Strips the span if this expression is a [`CoreExpr::Message`], leaving
    /// any other expression unchanged (mirrors `LanguageParser.#unspanned`).
    pub fn into_applied_message(mut self) -> Self {
        if let Self::Message(ref mut m) = self {
            m.span = None;
        }
        self
    }

    /// Creates a `VarRef` node.
    pub fn var_ref(id: impl Into<Id>, span: Option<Span>) -> Self {
        Self::VarRef(Box::new(CoreVarRef {
            id: id.into(),
            span: normalize_span(span),
        }))
    }
}

impl CoreResultGuard {
    /// Returns the inner [`CoreVarRef`] if this guard checks a value (`VarRef`
    /// or `OptionalGuard`), or `None` for `VoidGuard`.
    pub fn var_ref(&self) -> Option<&CoreVarRef> {
        match self {
            Self::VarRef(v) => Some(v),
            Self::OptionalGuard(og) => Some(&og.guard),
            Self::VoidGuard(_) => None,
        }
    }

    /// Returns this result guard's optional span.
    pub fn span(&self) -> Option<&Span> {
        match self {
            Self::VarRef(v) => v.span.as_ref(),
            Self::OptionalGuard(og) => og.span.as_ref(),
            Self::VoidGuard(vg) => vg.span.as_ref(),
        }
    }
}

impl CoreArg {
    /// Returns the name it binds, if it binds one.
    pub fn name(&self) -> Option<&FlanStringAtom> {
        self.id.as_ref()?.name()
    }
}

impl CoreVarRef {
    /// Returns the name of the variable, for a guard, which always refers to one which a program
    /// names.
    ///
    /// # Panics
    ///
    /// Panics for a reference to a variable which the language makes.
    pub fn guard_name(&self) -> &FlanStringAtom {
        self.id.name().expect("a guard has a name")
    }
}

impl CoreCheckGuard {
    /// Returns the inner [`CoreVarRef`].
    pub fn var_ref(&self) -> &CoreVarRef {
        match self {
            Self::VarRef(v) => v,
            Self::OptionalGuard(og) => &og.guard,
        }
    }

    /// Returns the `OptionalGuard`, if this is one.
    pub fn optional(&self) -> Option<&CoreOptionalGuard> {
        match self {
            Self::VarRef(_) => None,
            Self::OptionalGuard(og) => Some(og),
        }
    }

    /// Returns the span of the `OptionalGuard`, if this is one and it has a
    /// span. It is the nearest around the [`CoreVarRef`], inside of the
    /// [`CoreGuardCheck`]'s.
    pub fn optional_span(&self) -> Option<&Span> {
        self.optional().and_then(|og| og.span.as_ref())
    }
}

impl CoreFunction {
    /// Returns whether it is the function which a top-level program is: one whose first argument is
    /// the function which it calls with each result to emit.
    pub fn is_top_level_program(&self) -> bool {
        let first = self.args.first();
        first.is_some_and(|arg| arg.id == Some(Id::Var(VarId::Emit)))
    }

    /// Returns what this function is called where something says which it is,
    /// as a stack does: its id, or for a method, its name.
    pub fn shown_name(&self) -> Option<&FlanStringAtom> {
        self.id.as_ref().or(self.name.as_ref())
    }

    /// Returns the inner [`CoreVarRef`] of this function's result guard, if any.
    pub fn result_guard_ref(&self) -> Option<&CoreVarRef> {
        self.result_guard
            .as_ref()
            .and_then(CoreResultGuard::var_ref)
    }

    /// Returns `true` if this function has no parameters and its body is an
    /// empty void block.
    pub fn is_empty_fn(&self) -> bool {
        self.args.is_empty()
            && matches!(self.expr.as_ref(), CoreExpr::Block(b) if b.is_empty_void())
    }
}

impl CoreClass {
    /// Returns `true` if this class has any static variables, static methods,
    /// static helper functions, or a non-empty static constructor.
    pub fn has_statics(&self) -> bool {
        !self.static_vars.is_empty()
            || !self.static_methods.is_empty()
            || !self.static_funcs.is_empty()
            || !self.static_constructor.is_empty_fn()
    }
}

impl CoreBlockDef {
    /// Returns the definition's id, if it has one, as each does in a parse.
    pub fn id(&self) -> Option<&FlanStringAtom> {
        match self {
            Self::Function(f) => f.id.as_ref(),
            Self::Class(c) => c.id.as_ref(),
        }
    }

    /// Returns the definition's optional span.
    pub fn span(&self) -> Option<&Span> {
        match self {
            Self::Function(f) => f.span.as_ref(),
            Self::Class(c) => c.span.as_ref(),
        }
    }

    /// Returns whether this definition is marked `unused`.
    pub fn unused(&self) -> bool {
        match self {
            Self::Function(f) => f.unused,
            Self::Class(c) => c.unused,
        }
    }
}

impl CoreBlockStmt {
    /// Returns this statement's optional span.
    pub fn span(&self) -> Option<&Span> {
        match self {
            Self::Expr(e) => e.span(),
            Self::VarSet(vs) => vs.span.as_ref(),
        }
    }
}

impl CoreBlock {
    /// Returns `true` if this block is the canonical empty `void` block
    /// (no breaker, no vars, no funcs, no statements, no result).
    pub fn is_empty_void(&self) -> bool {
        self.breaker_id.is_none()
            && self.vars.is_empty()
            && self.funcs.is_empty()
            && self.statements.is_empty()
            && self.result.is_none()
    }

    /// Returns the nested top-level block in `self` (mirroring JS
    /// `TopLevelBlocks.#nestedIn`), if any: an unnamed block that begins with
    /// at least one `var` or `func` and sits as `self.result` or (when
    /// `self.result` is `None`) `self.statements.last()`.
    pub fn nested_top_level_block(&self) -> Option<&CoreBlock> {
        let last = match self.result.as_deref() {
            Some(r) => r,
            None => match self.statements.last()? {
                CoreBlockStmt::Expr(e) => e.as_ref(),
                CoreBlockStmt::VarSet(_) => return None,
            },
        };
        if let CoreExpr::Block(b) = last
            && b.breaker_id.is_none()
            && (!b.vars.is_empty() || !b.funcs.is_empty())
        {
            Some(b.as_ref())
        } else {
            None
        }
    }

    /// Attaches `result` as the result of the innermost block in `self`'s
    /// top-level block chain, iteratively (mirroring JS
    /// `TopLevelBlocks.withResult`).
    pub fn with_top_level_result(self, result: CoreExpr, result_opt: bool) -> CoreBlock {
        fn take_block(expr: &mut CoreExpr) -> CoreBlock {
            let CoreExpr::Block(inner) = expr else {
                unreachable!()
            };
            std::mem::replace(
                inner.as_mut(),
                CoreBlock {
                    breaker_id: None,
                    vars: Vec::new(),
                    funcs: Vec::new(),
                    statements: Vec::new(),
                    result: None,
                    result_opt: false,
                    span: None,
                },
            )
        }

        let mut chain: Vec<CoreBlock> = Vec::new();
        let mut cur = self;
        loop {
            let is_nested_in_result = matches!(
                cur.result.as_deref(),
                Some(CoreExpr::Block(b))
                    if b.breaker_id.is_none() && (!b.vars.is_empty() || !b.funcs.is_empty())
            );
            if is_nested_in_result {
                let mut res = cur.result.take().expect("checked");
                let next = take_block(&mut res);
                chain.push(cur);
                cur = next;
                continue;
            }
            let is_nested_in_last_stmt = cur.result.is_none()
                && matches!(
                    cur.statements.last(),
                    Some(CoreBlockStmt::Expr(e))
                        if matches!(
                            e.as_ref(),
                            CoreExpr::Block(b)
                                if b.breaker_id.is_none()
                                    && (!b.vars.is_empty() || !b.funcs.is_empty())
                        )
                );
            if is_nested_in_last_stmt {
                let Some(CoreBlockStmt::Expr(mut e)) = cur.statements.pop() else {
                    unreachable!()
                };
                let next = take_block(&mut e);
                chain.push(cur);
                cur = next;
                continue;
            }
            break;
        }
        cur.result = Some(Box::new(result));
        cur.result_opt = result_opt;
        let mut inner = cur;
        while let Some(mut outer) = chain.pop() {
            outer.result = Some(Box::new(CoreExpr::Block(Box::new(inner))));
            outer.result_opt = true;
            inner = outer;
        }
        inner
    }
}

impl CoreNode {
    /// Returns the [`NodeKind`] of this AST node.
    pub const fn kind(&self) -> NodeKind {
        match self {
            Self::Program(_) => NodeKind::Program,
            Self::Import(_) => NodeKind::Import,
            Self::ModuleExport(_) => NodeKind::ModuleExport,
            Self::Arg(_) => NodeKind::Arg,
            Self::ClassVar(_) => NodeKind::ClassVar,
            Self::VarDef(_) => NodeKind::VarDef,
            Self::VarSet(_) => NodeKind::VarSet,
            Self::OptionalGuard(_) => NodeKind::OptionalGuard,
            Self::VoidGuard(_) => NodeKind::VoidGuard,
            Self::Expr(e) => e.kind(),
        }
    }
}

// ---------------------------------------------------------------------------
// Iterative Drop for arbitrarily deep `CoreExpr` trees (no native recursion)
// ---------------------------------------------------------------------------

fn take_core_fn_children(f: &mut CoreFunction, stack: &mut Vec<CoreExpr>) {
    stack.push(mem::replace(f.expr.as_mut(), CoreExpr::Intrinsics));
}

fn take_core_class_children(c: &mut CoreClass, stack: &mut Vec<CoreExpr>) {
    stack.push(mem::replace(c.superclass.as_mut(), CoreExpr::Intrinsics));
    take_core_fn_children(&mut c.instance_constructor, stack);
    for mut m in mem::take(&mut c.instance_methods) {
        take_core_fn_children(&mut m, stack);
    }
    for mut f in mem::take(&mut c.instance_funcs) {
        take_core_fn_children(&mut f, stack);
    }
    take_core_fn_children(&mut c.static_constructor, stack);
    for mut m in mem::take(&mut c.static_methods) {
        take_core_fn_children(&mut m, stack);
    }
    for mut f in mem::take(&mut c.static_funcs) {
        take_core_fn_children(&mut f, stack);
    }
}

fn take_core_expr_children(expr: &mut CoreExpr, stack: &mut Vec<CoreExpr>) {
    match expr {
        CoreExpr::Literal(_) | CoreExpr::VarRef(_) | CoreExpr::Intrinsics | CoreExpr::Super(_) => {}
        CoreExpr::Call(c) => {
            stack.push(mem::replace(c.target.as_mut(), CoreExpr::Intrinsics));
            stack.push(mem::replace(c.message.as_mut(), CoreExpr::Intrinsics));
        }
        CoreExpr::Message(m) => {
            for a in mem::take(&mut m.args) {
                stack.push(a);
            }
            for (_, v) in mem::take(&mut m.keywords) {
                stack.push(v);
            }
        }
        CoreExpr::VoidWrangler(vw) => {
            for op in mem::take(&mut vw.operands) {
                stack.push(op);
            }
        }
        CoreExpr::Block(b) => {
            for mut vd in mem::take(&mut b.vars) {
                stack.push(mem::replace(vd.expr.as_mut(), CoreExpr::Intrinsics));
            }
            for def in mem::take(&mut b.funcs) {
                match def {
                    CoreBlockDef::Function(mut f) => take_core_fn_children(&mut f, stack),
                    CoreBlockDef::Class(mut c) => take_core_class_children(&mut c, stack),
                }
            }
            for stmt in mem::take(&mut b.statements) {
                match stmt {
                    CoreBlockStmt::Expr(mut e) => {
                        stack.push(mem::replace(e.as_mut(), CoreExpr::Intrinsics));
                    }
                    CoreBlockStmt::VarSet(mut vs) => {
                        stack.push(mem::replace(vs.expr.as_mut(), CoreExpr::Intrinsics));
                    }
                }
            }
            if let Some(mut res) = b.result.take() {
                stack.push(mem::replace(res.as_mut(), CoreExpr::Intrinsics));
            }
        }
        CoreExpr::If(i) => {
            stack.push(mem::replace(i.test.as_mut(), CoreExpr::Intrinsics));
            stack.push(mem::replace(i.then_branch.as_mut(), CoreExpr::Intrinsics));
            if let Some(mut e) = i.else_branch.take() {
                stack.push(mem::replace(e.as_mut(), CoreExpr::Intrinsics));
            }
        }
        CoreExpr::Loop(l) => {
            stack.push(mem::replace(l.expr.as_mut(), CoreExpr::Intrinsics));
        }
        CoreExpr::Function(f) => take_core_fn_children(f, stack),
        CoreExpr::Class(c) => take_core_class_children(c, stack),
        CoreExpr::IsVoid(iv) => {
            stack.push(mem::replace(iv.expr.as_mut(), CoreExpr::Intrinsics));
        }
        CoreExpr::GuardCheck(gc) => {
            stack.push(mem::replace(gc.expr.as_mut(), CoreExpr::Intrinsics));
        }
        CoreExpr::Try(t) => {
            stack.push(mem::replace(t.body.as_mut(), CoreExpr::Intrinsics));
            if let Some(mut h) = t.handler.take() {
                stack.push(mem::replace(h.as_mut(), CoreExpr::Intrinsics));
            }
            if let Some(mut fin) = t.finally_expr.take() {
                stack.push(mem::replace(fin.as_mut(), CoreExpr::Intrinsics));
            }
        }
        CoreExpr::Throw(t) => {
            stack.push(mem::replace(t.problem.as_mut(), CoreExpr::Intrinsics));
            if let Some(mut kw) = t.keywords.take() {
                stack.push(mem::replace(kw.as_mut(), CoreExpr::Intrinsics));
            }
        }
        CoreExpr::SuperConstruct(sc) => {
            stack.push(mem::replace(sc.args.as_mut(), CoreExpr::Intrinsics));
            if let Some(mut kw) = sc.keywords.take() {
                stack.push(mem::replace(kw.as_mut(), CoreExpr::Intrinsics));
            }
        }
        CoreExpr::StaticRef(sr) => {
            stack.push(mem::replace(sr.target.as_mut(), CoreExpr::Intrinsics));
        }
    }
}

impl Drop for CoreExpr {
    fn drop(&mut self) {
        let mut stack = Vec::new();
        take_core_expr_children(self, &mut stack);
        while let Some(mut expr) = stack.pop() {
            take_core_expr_children(&mut expr, &mut stack);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, HashSet};

    use flan_data_model::{FabricArray, FabricMessage, FabricRecord, Value};
    use flan_util::{FlanStringAtom, Span};

    use super::{
        AST_SCHEMA, CoreBlock, CoreCall, CoreCheckGuard, CoreExpr, CoreGuardCheck, CoreLiteral,
        CoreMessage, CoreProgram, CoreVarRef, NodeKind, core_program_to_value,
    };

    #[test]
    fn a_literal_message_is_as_the_node_which_says_the_same() {
        let literal = |value: Value| CoreExpr::Literal(Box::new(CoreLiteral { value, span: None }));
        let call = |message: CoreExpr| CoreCall {
            target: Box::new(CoreExpr::Intrinsics),
            message: Box::new(message),
            span: None,
        };
        let name = FlanStringAtom::from("break");
        for (args, is_bare) in [(vec![], true), (vec![Value::Boolean(true)], false)] {
            let held = FabricMessage::new(
                name.clone(),
                FabricArray::from_values(args.clone()).expect("an array"),
                FabricRecord::from_map(BTreeMap::new()).expect("a record"),
            )
            .expect("a message");
            let node = CoreMessage {
                name: name.clone(),
                args: args.iter().cloned().map(literal).collect(),
                keywords: vec![],
                span: None,
            };
            for written in [
                literal(Value::Message(held)),
                CoreExpr::Message(Box::new(node)),
            ] {
                let call = call(written);
                let message = call.static_message().expect("a known message");
                assert_eq!(call.method_name(), Some(&name));
                assert_eq!(message.arg_count(), args.len());
                assert_eq!(message.arg_value(0).is_some(), !is_bare);
                assert!(!message.has_keywords());
                assert_eq!(message.is_bare_break(), is_bare);
            }
        }

        let other = call(literal(Value::Boolean(true)));
        assert!(other.static_message().is_none());
        assert_eq!(other.method_name(), None);
    }

    #[test]
    fn schema_covers_all_26_nodes_uniquely_and_accurately() {
        assert_eq!(AST_SCHEMA.len(), 27);
        let mut tags = HashSet::new();
        let mut expr_count = 0usize;
        let mut stmt_count = 0usize;
        let mut null_count = 0usize;
        for (i, spec) in AST_SCHEMA.iter().enumerate() {
            assert_eq!(
                spec.kind as usize, i,
                "NodeKind enum order must match AST_SCHEMA"
            );
            assert_eq!(spec.tag, format!("core.flan.ast.{}@1", spec.name));
            assert!(tags.insert(spec.tag), "duplicate tag: {}", spec.tag);
            if spec.is_expression {
                expr_count += 1;
            }
            if spec.is_statement {
                stmt_count += 1;
            }
            if spec.null_payload {
                null_count += 1;
                assert_eq!(spec.kind, NodeKind::Intrinsics);
            }
        }
        assert_eq!(expr_count, 18);
        assert_eq!(stmt_count, 19);
        assert_eq!(null_count, 1);
    }

    #[test]
    fn serializes_and_drops_deep_core_ast_iteratively_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let mut expr = CoreExpr::Literal(Box::new(CoreLiteral {
                    value: Value::int(1i64),
                    span: Some(Span {
                        path: None,
                        start: Some(0),
                        length: Some(1),
                    }),
                }));
                for _ in 0..8_000 {
                    expr = CoreExpr::Call(Box::new(CoreCall {
                        target: Box::new(expr),
                        message: Box::new(CoreExpr::Message(Box::new(CoreMessage {
                            name: "op !".into(),
                            args: Vec::new(),
                            keywords: Vec::new(),
                            span: None,
                        }))),
                        span: None,
                    }));
                }
                let prog = CoreProgram {
                    project: None,
                    imports: Vec::new(),
                    module_exports: Vec::new(),
                    body: Box::new(CoreExpr::Block(Box::new(CoreBlock {
                        breaker_id: None,
                        vars: Vec::new(),
                        funcs: Vec::new(),
                        statements: Vec::new(),
                        result: Some(Box::new(expr)),
                        result_opt: false,
                        span: None,
                    }))),
                    exports: Vec::new(),
                    doc: None,
                    span: Some(Span {
                        path: Some("deep.flan".into()),
                        start: Some(0),
                        length: Some(1),
                    }),
                    deferred_class_problems: Vec::new(),
                    deferred_unused_problems: Vec::new(),
                };
                let val = core_program_to_value(&prog).expect("deep CoreAst serializes cleanly");
                assert!(matches!(val, Value::Pickle(_)));
                drop(val);
                drop(prog);
            })
            .expect("spawn 1 MiB stack thread");
        handle.join().expect("1 MiB stack thread succeeded");
    }

    #[test]
    fn drops_deep_guard_checks_iteratively_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let mut expr = CoreExpr::Literal(Box::new(CoreLiteral {
                    value: Value::int(1i64),
                    span: None,
                }));
                for _ in 0..200_000 {
                    expr = CoreExpr::GuardCheck(Box::new(CoreGuardCheck {
                        expr: Box::new(expr),
                        guard: CoreCheckGuard::VarRef(CoreVarRef {
                            id: "Int".into(),
                            span: None,
                        }),
                        span: None,
                    }));
                }
                drop(expr);
            })
            .expect("spawn 1 MiB stack thread");
        handle.join().expect("1 MiB stack thread succeeded");
    }
}
