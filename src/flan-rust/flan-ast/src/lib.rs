//! Abstract syntax tree types for the Flan programming language.

pub mod core_ast;
mod debug;
mod project;
mod stand_ins;

use std::collections::{BTreeMap, HashSet};
use std::mem;

use flan_data_model::{FabricArrayBuilder, FabricRecord, Value};
use flan_util::{FlanStringAtom, Span, content_of_string, is_identifier, name_text_of_atom};

pub use project::{
    ModuleForm, NotInProject, PROJECT_FILE_MODULE_NAME, PROJECT_FILE_NAMES, Project, Suffixes,
    WHICH_PROGRAMS, is_project_file,
};
pub use stand_ins::StandIns;

/// Reserved words (`ReservedWords.WORDS`).
pub const RESERVED_WORDS: &[&str] = &[
    "true",
    "false",
    "null",
    "undefined",
    "infinity",
    "nan",
    "void",
    "hole",
    "delete",
    "project",
    "import",
    "export",
    "module",
    "unused",
    "const",
    "let",
    "if",
    "else",
    "block",
    "breaker",
    "while",
    "break",
    "continue",
    "fn",
    "return",
    "try",
    "catch",
    "finally",
    "throw",
    "new",
    "class",
    "final",
    "public",
    "static",
    "this",
    "extends",
    "super",
    "as",
    "instanceof",
];

/// The name which `this` refers to, bound in a class's code. It is neither an
/// identifier nor a reserved word, as with the names of breakers (`break k`), so
/// a program's own `#ident("this")` is another variable.
pub const THIS_NAME: &str = "class this";

/// The name which `class` refers to in `class.<name>`, bound in an object's code,
/// of the kind that [`THIS_NAME`] is.
pub const CLASS_NAME: &str = "class class";

/// Gets what the `.name` of a function or a class is, and what a message calls it, given the name it
/// has, if it has one. No variable has the name `(anonymous)` for that.
pub fn shown_name_of(name: Option<&FlanStringAtom>) -> FlanStringAtom {
    name.cloned()
        .unwrap_or_else(|| FlanStringAtom::from("(anonymous)"))
}

/// Returns `true` if `word` is a reserved word (`ReservedWords.has`).
pub fn is_reserved_word(word: &str) -> bool {
    RESERVED_WORDS.contains(&word)
}

/// Formats a name of a variable, of any kind, as a message shows it where it says what the name is
/// of, or where only a name can be meant: as it is, if a program can write it so, and otherwise as a
/// string literal (`VarRef.variableTextOf`).
pub fn variable_text_of(name: &FlanStringAtom) -> String {
    match name.as_ascii() {
        Some(THIS_NAME) => return "this".to_string(),
        Some(CLASS_NAME) => return "class".to_string(),
        Some(word) if is_reserved_word(word) => return format!("\"{word}\""),
        Some("break break" | "break continue" | "break return") => {}
        _ => {
            if let Some(rest) = name.strip_prefix("break ") {
                return format!("breaker {}", reference_text_of(&rest));
            }
        }
    }
    name_text_of_atom(name)
}

/// Formats a variable name as Flan source (`VarRef.referenceTextOf`), for a message's text of a
/// program. Where a message says what the name is of, [`variable_text_of`] gives its text.
pub fn reference_text_of(name: &FlanStringAtom) -> String {
    if let Some(s) = name.as_ascii() {
        if is_identifier(s) && !is_reserved_word(s) {
            return s.to_string();
        }
        match s {
            THIS_NAME => return "this".to_string(),
            CLASS_NAME => return "class".to_string(),
            _ => {}
        }
        if let Some(rest) = s.strip_prefix("break ")
            && is_identifier(rest)
            && !is_reserved_word(rest)
        {
            return format!("breaker {rest}");
        }
    }
    format!("#ident(\"{}\")", content_of_string(name))
}

/// One binding in a top-of-program `import` declaration.
#[derive(Clone, Debug)]
pub struct ImportBinding {
    /// Exported key in the source record.
    pub key: FlanStringAtom,
    /// Local binding name in this program (for namespace imports,
    /// `"<namespace>.<key>"`).
    pub name: FlanStringAtom,
    /// Span of the binding (for named imports, the binding name; for
    /// namespace imports, the first `<namespace>.<key>` reference).
    pub span: Span,
}

/// A top-of-program `import` declaration (`import { ... } from <source>`
/// or `import <ns> from <source>`).
#[derive(Clone, Debug)]
pub struct ImportDecl {
    /// Namespace name for `import <ns> from <source>`, or `None` for
    /// named imports (`import { ... } from <source>`).
    pub namespace: Option<FlanStringAtom>,
    /// Import source string (`"<scheme>:<path>"`).
    pub source: FlanStringAtom,
    /// Bindings imported from `source`. For namespace imports, this holds
    /// one entry per distinct `<ns>.<key>` referenced in the program.
    pub bindings: Vec<ImportBinding>,
    /// Whole `import` statement span.
    pub span: Span,
}

/// An export of a module at the top of a program, `export module <name>`.
#[derive(Clone, Debug)]
pub struct ModuleExportDecl {
    /// The module's name.
    pub name: FlanStringAtom,
    /// Whole statement span.
    pub span: Span,
}

/// A reference `<ns>.<key>` to an outer namespace (such as a command-line
/// prelude namespace or a REPL session namespace from an earlier entry).
#[derive(Clone, Debug)]
pub struct NamespaceRefUse {
    /// Namespace binding name.
    pub namespace: FlanStringAtom,
    /// Key accessed on the namespace.
    pub key: FlanStringAtom,
    /// Combined internal variable name `"<namespace>.<key>"`.
    pub name: FlanStringAtom,
    /// Span of the first `<namespace>.<key>` reference in the program.
    pub span: Span,
}

/// A rule of a class which its text breaks, found as the class is parsed.
#[derive(Clone, Debug, PartialEq)]
pub struct ClassTextProblem {
    /// Where it is, as a code-point offset.
    pub start: usize,
    /// Where the class starts, likewise.
    pub class_start: usize,
    /// The message.
    pub message: String,
}

/// A parsed Flan program (a block without braces, or a single expression for
/// `flan --eval` or single-expression REPL entries).
pub struct Program {
    /// Optional source path carried on the root only (inner spans leave `path`
    /// unset and inherit it from here).
    pub path: Option<FlanStringAtom>,
    /// Whether this program's body is a single standalone expression
    /// (`flan --eval '<expr>'`) rather than a block.
    pub is_single_expr: bool,
    /// The project which the program declares, with the span of the
    /// declaration, or `None`.
    pub project: Option<(Project, Span)>,
    /// Top-of-program `import` declarations in source order.
    pub imports: Vec<ImportDecl>,
    /// The modules which the program exports, in source order.
    pub module_exports: Vec<ModuleExportDecl>,
    /// References `<ns>.<key>` to outer (prelude or prior REPL) namespaces.
    pub namespace_refs: Vec<NamespaceRefUse>,
    /// Statements in evaluation order.
    pub statements: Vec<Statement>,
    /// Exported top-level binding names in module mode (empty otherwise).
    pub exports: Vec<FlanStringAtom>,
    /// Optional top-level `=>` result (or synthesized last-expression result
    /// in REPL mode).
    pub result: Option<BlockResult>,
    /// File doc comment text when doc comments are kept, or `None`.
    pub doc: Option<FlanStringAtom>,
    /// Names written via `#ident("...")` anywhere in the program, used to
    /// pick collision-free synthetic names during lowering.
    pub ident_names: HashSet<FlanStringAtom>,
    /// Parser-detected class rule violations, reported in `ClassChecks` order after syntax, loop, and ignored-result
    /// checks.
    pub deferred_class_problems: Vec<ClassTextProblem>,
    /// Parser-detected `unused` constructor parameter violations
    /// (each `(cp_offset, message)`), reported in `UnusedBindings` order.
    pub deferred_unused_problems: Vec<(usize, String)>,
}

/// Reference to a type/value guard name after `::`.
#[derive(Clone, Debug)]
pub struct GuardRef {
    /// Guard binding name.
    pub name: FlanStringAtom,
    /// Span of the guard name.
    pub span: Span,
}

/// Function result guard after `::`.
#[derive(Clone, Debug)]
pub enum ResultGuard {
    /// Required non-void value matching guard (`:: Name`).
    Guard(GuardRef),
    /// Optional value or `void` (`:: ?Name`).
    Optional {
        /// Guard reference.
        guard: GuardRef,
        /// Span from `?` through the guard name.
        span: Span,
    },
    /// Void-only result (`:: void`).
    Void(Span),
}

/// Guard of an expression after `::`.
#[derive(Clone, Debug)]
pub struct CheckGuard {
    /// Guard reference.
    pub guard: GuardRef,
    /// Span from `?` through the guard name, if there is a `?` (`:: ?Name`), by
    /// which the expression may produce `void`.
    pub opt_span: Option<Span>,
}

/// Kind of declared parameter in a `fn` argument list.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ParamKind {
    /// Required positional parameter (`x`).
    Required,
    /// Optional positional parameter (`?x` or `x :: ?Guard`).
    Optional,
    /// Positional rest parameter (`...xs`).
    Rest,
    /// Required keyword parameter (`k: x` or `:x`).
    Keyword {
        /// External keyword name.
        key: FlanStringAtom,
    },
    /// Optional keyword parameter (`k: ?x`, `:?x`, or `k: x :: ?Guard`).
    OptionalKeyword {
        /// External keyword name.
        key: FlanStringAtom,
    },
    /// Keyword rest parameter (`...: kw`).
    KeywordRest,
}

/// One parameter declaration in a `fn` argument list.
#[derive(Clone, Debug)]
pub struct ParamDecl {
    /// Local binding name, or `None` for the `-` placeholder.
    pub name: Option<FlanStringAtom>,
    /// Span of the local binding name token, if any.
    pub name_span: Option<Span>,
    /// Parameter kind.
    pub kind: ParamKind,
    /// Optional type guard (`:: Guard`).
    pub guard: Option<GuardRef>,
    /// Argument entry doc text from `* args:` when doc comments are kept.
    pub doc: Option<FlanStringAtom>,
    /// Whether marked `unused`.
    pub unused: bool,
    /// Parameter declaration span.
    pub span: Span,
}

/// A function definition (`fn [name](params...) [:: guard] { ... } | => expr`).
pub struct FnDef {
    /// Optional function name.
    pub name: Option<FlanStringAtom>,
    /// Span of the function name, if present.
    pub name_span: Option<Span>,
    /// Declared parameters in source order.
    pub params: Vec<ParamDecl>,
    /// Optional result guard (`:: Guard`, `:: ?Guard`, `:: void`).
    pub result_guard: Option<ResultGuard>,
    /// Whether the body may produce `void` (`true` for block bodies and
    /// `=> ?expr`, `false` for `=> expr`).
    pub result_opt: bool,
    /// Doc comment prose when doc comments are kept.
    pub doc: Option<FlanStringAtom>,
    /// `* returns:` doc text when doc comments are kept.
    pub result_doc: Option<FlanStringAtom>,
    /// Whether marked `unused` (valid only on function statements).
    pub unused: bool,
    /// Whether this function binds its own name, if it has one, in its body
    /// scope (`true` for ordinary functions, `false` for class
    /// constructors, methods, and helper functions).
    pub binds_own_name: bool,
    /// Body expression (a block, or an expression for `=>`).
    pub body: Box<Expr>,
    /// Whole function span.
    pub span: Span,
}

/// One instance (or static) variable declaration in a class body (`ClassVar`).
#[derive(Clone, Debug)]
pub struct ClassVarDecl {
    /// Variable name.
    pub name: FlanStringAtom,
    /// Span of the variable's name token.
    pub name_span: Span,
    /// Whether `?` allows `void`.
    pub optional: bool,
    /// Whether declared with `let` (mutable) rather than `const`.
    pub mutable: bool,
    /// Optional type guard (`:: Guard`).
    pub guard: Option<GuardRef>,
    /// Doc comment text when doc comments are kept.
    pub doc: Option<FlanStringAtom>,
    /// Whether marked `unused`.
    pub unused: bool,
    /// Whether this slot holds a member class.
    pub member_class: bool,
    /// Span of the variable declaration.
    pub span: Span,
}

/// A class statement or expression (`[unused] [final] class [Name] { ... }`).
pub struct ClassDef {
    /// Class name (`None` for an anonymous class expression).
    pub name: Option<FlanStringAtom>,
    /// Span of the class name, if present.
    pub name_span: Option<Span>,
    /// Whether declared `final`.
    pub is_final: bool,
    /// Doc comment text when doc comments are kept.
    pub doc: Option<FlanStringAtom>,
    /// Whether marked `unused` (valid only on class statements).
    pub unused: bool,
    /// Superclass expression (`Object` when no `extends` is written).
    pub superclass: Box<Expr>,
    /// Instance variable declarations in source order.
    pub instance_vars: Vec<ClassVarDecl>,
    /// Synthesized instance constructor (`FnDef` with no name and no result
    /// guard).
    pub instance_constructor: Box<FnDef>,
    /// Public instance methods (`public name(...) ...`).
    pub instance_methods: Vec<FnDef>,
    /// Names of instance methods declared `final`.
    pub final_method_names: Vec<FlanStringAtom>,
    /// Private instance helper functions (`fn name(...) ...`).
    pub instance_funcs: Vec<FnDef>,
    /// Static variable declarations in source order (including static member
    /// classes).
    pub static_vars: Vec<ClassVarDecl>,
    /// Synthesized static constructor (`FnDef` with no name, no parameters,
    /// and no result guard).
    pub static_constructor: Box<FnDef>,
    /// Public static methods (`static [final] public name(...) ...`).
    pub static_methods: Vec<FnDef>,
    /// Names of static methods declared `final`.
    pub static_final_method_names: Vec<FlanStringAtom>,
    /// Private static helper functions (`static fn name(...) ...`).
    pub static_funcs: Vec<FnDef>,
    /// Whole class span.
    pub span: Span,
}

impl ClassDef {
    /// Returns `true` if `func`'s body is an empty unnamed block with no
    /// statements or result, matching JS `Class.isEmptyFunction`.
    pub fn is_empty_fn(func: &FnDef) -> bool {
        matches!(
            func.body.as_ref(),
            Expr::Block {
                breaker: None,
                statements,
                result: None,
                ..
            } if statements.is_empty()
        )
    }

    /// Returns `true` if this class declares any static members (static
    /// variables, non-empty static constructor, static methods, or static
    /// helper functions), matching JS `Class.hasStatics`.
    pub fn has_statics(&self) -> bool {
        !self.static_vars.is_empty()
            || !Self::is_empty_fn(&self.static_constructor)
            || !self.static_methods.is_empty()
            || !self.static_funcs.is_empty()
    }
}

/// Payload of a `const` declaration statement.
pub struct ConstDecl {
    /// Bound name.
    pub name: FlanStringAtom,
    /// Span of the bound name.
    pub name_span: Span,
    /// Whether `?` allows `void`.
    pub optional: bool,
    /// Optional type guard (`:: Guard`).
    pub guard: Option<GuardRef>,
    /// Doc comment text when doc comments are kept.
    pub doc: Option<FlanStringAtom>,
    /// Whether marked `unused`.
    pub unused: bool,
    /// Initializer expression.
    pub value: Expr,
    /// Whole statement span.
    pub span: Span,
}

/// Payload of a `let` declaration statement.
pub struct LetDecl {
    /// Bound name.
    pub name: FlanStringAtom,
    /// Span of the bound name.
    pub name_span: Span,
    /// Whether `?` allows `void`.
    pub optional: bool,
    /// Optional type guard (`:: Guard`).
    pub guard: Option<GuardRef>,
    /// Doc comment text when doc comments are kept.
    pub doc: Option<FlanStringAtom>,
    /// Whether marked `unused`.
    pub unused: bool,
    /// Initializer expression (`None` for `let ?name` or `let name :: ?G`).
    pub value: Option<Expr>,
    /// Whole statement span.
    pub span: Span,
}

/// Payload of an assignment statement (`name = expr`, `name = ?expr`, or `name op= expr`).
pub struct AssignStmt {
    /// Variable name.
    pub name: FlanStringAtom,
    /// Span of the variable name.
    pub name_span: Span,
    /// Span of `?` if `= ?operand` allows `void`.
    pub optional_span: Option<Span>,
    /// Compound arithmetic or bitwise operator, if any.
    pub op: Option<CompoundOp>,
    /// Right-hand expression.
    pub value: Expr,
    /// Whole statement span.
    pub span: Span,
}

/// A statement in a top-level program or a `{ ... }` block.
pub enum Statement {
    /// `const name [:: Guard] = expr`, `const ?name = expr`, or `unused const ...`.
    Const(Box<ConstDecl>),
    /// `let name [:: Guard] = expr`, `let ?name [= expr]`, or `unused let ...`.
    Let(Box<LetDecl>),
    /// `name = expr`, `name = ?operand`, or `name op= expr`.
    Assign(Box<AssignStmt>),
    /// Function statement (`[unused] fn name(...) ...`), defining `name` in the
    /// enclosing block's mutually-recursive function/class run.
    Fn(Box<FnDef>),
    /// Class statement (`[unused] [final] class Name ...`), defining `Name` in
    /// the enclosing block's mutually-recursive function/class run.
    Class(Box<ClassDef>),
    /// Expression statement.
    Expr(Box<Expr>),
}

/// Compound assignment operator (`+=`, `-=`, `*=`, `/=`, `%=`, `**=`, `&=`, `|=`, `^=`, `<<=`, `>>=`).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CompoundOp {
    /// `+=`
    Add,
    /// `-=`
    Sub,
    /// `*=`
    Mul,
    /// `/=`
    Div,
    /// `%=`
    Rem,
    /// `**=`
    Pow,
    /// `&=`
    BitAnd,
    /// `|=`
    BitOr,
    /// `^=`
    BitXor,
    /// `<<=`
    Shl,
    /// `>>=`
    Shr,
}

impl CompoundOp {
    /// Returns the corresponding binary operator.
    pub const fn to_binary_op(self) -> BinaryOp {
        match self {
            Self::Add => BinaryOp::Add,
            Self::Sub => BinaryOp::Sub,
            Self::Mul => BinaryOp::Mul,
            Self::Div => BinaryOp::Div,
            Self::Rem => BinaryOp::Rem,
            Self::Pow => BinaryOp::Pow,
            Self::BitAnd => BinaryOp::BitAnd,
            Self::BitOr => BinaryOp::BitOr,
            Self::BitXor => BinaryOp::BitXor,
            Self::Shl => BinaryOp::Shl,
            Self::Shr => BinaryOp::Shr,
        }
    }
}

/// Unary prefix operator.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum UnaryOp {
    /// Logical negation (`!`).
    Not,
    /// Bitwise negation (`~`).
    BitNot,
    /// Arithmetic negation (`-`).
    Neg,
    /// Arithmetic unary plus (`+`).
    Pos,
}

/// Binary operator.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BinaryOp {
    /// `+`
    Add,
    /// `-`
    Sub,
    /// `*`
    Mul,
    /// `/`
    Div,
    /// `%`
    Rem,
    /// `**`
    Pow,
    /// `&`
    BitAnd,
    /// `|`
    BitOr,
    /// `^`
    BitXor,
    /// `<<`
    Shl,
    /// `>>`
    Shr,
    /// `as`
    As,
    /// `instanceof`
    InstanceOf,
    /// `==`
    Eq,
    /// `!=`
    Ne,
    /// `<`
    Lt,
    /// `<=`
    Le,
    /// `>`
    Gt,
    /// `>=`
    Ge,
    /// `<=>`
    Cmp,
    /// `:==:`
    DataEq,
    /// `:!=:`
    DataNe,
    /// `:<:`
    DataLt,
    /// `:<=:`
    DataLe,
    /// `:>:`
    DataGt,
    /// `:>=:`
    DataGe,
    /// `:<=>:`
    DataCmp,
    /// `&&`
    And,
    /// `||`
    Or,
}

impl BinaryOp {
    /// Returns the source spelling of this operator.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Add => "+",
            Self::Sub => "-",
            Self::Mul => "*",
            Self::Div => "/",
            Self::Rem => "%",
            Self::Pow => "**",
            Self::BitAnd => "&",
            Self::BitOr => "|",
            Self::BitXor => "^",
            Self::Shl => "<<",
            Self::Shr => ">>",
            Self::As => "as",
            Self::InstanceOf => "instanceof",
            Self::Eq => "==",
            Self::Ne => "!=",
            Self::Lt => "<",
            Self::Le => "<=",
            Self::Gt => ">",
            Self::Ge => ">=",
            Self::Cmp => "<=>",
            Self::DataEq => ":==:",
            Self::DataNe => ":!=:",
            Self::DataLt => ":<:",
            Self::DataLe => ":<=:",
            Self::DataGt => ":>:",
            Self::DataGe => ":>=:",
            Self::DataCmp => ":<=>:",
            Self::And => "&&",
            Self::Or => "||",
        }
    }
}

/// Value of an indexed entry in a computed array literal `[idx: val]`.
pub enum ArrayIndexedValue {
    /// Required value expression.
    Expr(Box<Expr>),
    /// Optional value `?operand` (omitted if `void`).
    Optional {
        /// Optional value expression.
        expr: Box<Expr>,
        /// Span from `?` through the end of the operand.
        span: Span,
    },
    /// `hole` entry (clears index to a hole).
    Hole(Span),
}

/// Payload of an indexed entry `<index>: <value>` in a computed array literal.
pub struct ArrayIndexedEntry {
    /// Index expression (non-negative `int` literal or parenthesized expression).
    pub index: Box<Expr>,
    /// Value (`expr`, `?operand`, or `hole`).
    pub value: ArrayIndexedValue,
    /// Span covering the entry from index start through value end.
    pub span: Span,
}

/// One item in a computed array literal `[...]`.
pub enum ArrayItem {
    /// Required element expression.
    Element {
        /// Element expression.
        expr: Box<Expr>,
        /// Full item span (including any enclosing parentheses).
        span: Span,
    },
    /// Optional element `?operand` (omitted if `void`).
    OptionalElement {
        /// Optional element expression.
        expr: Box<Expr>,
        /// Span from `?` through the end of the operand.
        span: Span,
    },
    /// Literal hole or `hole * <int literal>` (part of a literal array piece).
    LitHoles {
        /// Positive number of holes.
        count: usize,
        /// Span of the hole entry (`hole` or `hole * N`).
        span: Span,
    },
    /// Computed hole run `hole * <expr>` (`intrinsics.emptyArray(expr)`).
    HoleRun {
        /// Count expression.
        count: Box<Expr>,
        /// Span from `hole` through the end of the count expression.
        span: Span,
    },
    /// Spread element `...expr` (converted with `as Array` and concatenated).
    Spread {
        /// Spread operand expression.
        expr: Box<Expr>,
        /// Span from `...` through the end of the operand.
        span: Span,
    },
    /// Indexed entry `<index>: <value>` (`with` or `without` at the index).
    Indexed(Box<ArrayIndexedEntry>),
}

impl ArrayItem {
    /// Returns the source span of this array item.
    pub fn span(&self) -> &Span {
        match self {
            Self::Element { span, .. }
            | Self::OptionalElement { span, .. }
            | Self::LitHoles { span, .. }
            | Self::HoleRun { span, .. }
            | Self::Spread { span, .. } => span,
            Self::Indexed(entry) => &entry.span,
        }
    }
}

/// Key of an entry in a computed record literal `{ ... }` or keyword argument.
pub enum RecordKey {
    /// Static symbol key (`a:` or `"a":`), already validated at parse time.
    Static(FlanStringAtom),
    /// Computed parenthesized key `(expr):`.
    Computed(Box<Expr>),
}

/// Value of an entry in a computed record literal `{ ... }`.
pub enum RecordValue {
    /// Required value expression.
    Expr(Box<Expr>),
    /// Optional value `?operand` (omitted if `void`).
    Optional(Box<Expr>),
    /// `delete` entry (removes key if present).
    Delete(Span),
}

/// A key-value (or `delete`) pair in a computed record literal `{ ... }`.
pub struct RecordPair {
    /// Entry key.
    pub key: RecordKey,
    /// Span of the entry's key (or the whole shorthand entry `:x` / `:?x`).
    pub key_span: Span,
    /// Entry value.
    pub value: RecordValue,
    /// Span of the entry's value (for optional entries, from `?` through end of operand).
    pub value_span: Span,
    /// Span covering the entry from key start through value end.
    pub span: Span,
}

/// One entry in a computed record literal `{ ... }`.
pub enum RecordEntry {
    /// A key-value, optional, shorthand, or `delete` pair.
    Pair(Box<RecordPair>),
    /// A spread entry `...expr` (converted with `as Record` and overlaid).
    Spread {
        /// Spread operand expression.
        expr: Box<Expr>,
        /// Span from `...` through the end of the operand.
        span: Span,
    },
}

impl RecordEntry {
    /// Returns the source span of this record entry.
    pub fn span(&self) -> &Span {
        match self {
            Self::Pair(p) => &p.span,
            Self::Spread { span, .. } => span,
        }
    }
}

/// One interpolation hole `${expr, ...}` or `$dir{expr, ...}` in a template.
pub struct TemplateHole {
    /// Optional directive name (`None` for `${...}`, `Some("quote")` for `$quote{...}`).
    pub name: Option<FlanStringAtom>,
    /// Value expression.
    pub value: Box<Expr>,
    /// Whether the value is optional (`${?operand, ...}`).
    pub optional: bool,
    /// Span of `?operand` when `optional` is `true`, otherwise the value's span.
    pub value_span: Span,
    /// Keyword arguments (`minWidth: 5`, `...: opts`, `:sep`, etc.).
    pub keywords: Vec<CallArg>,
    /// Span of the hole from its marker (`$`) through its `}`.
    pub span: Span,
}

/// Payload of a template literal expression (`` `...` `` or `` ```...``` ``).
pub struct TemplateExpr {
    /// Raw literal pieces (`pieces.len() == holes.len() + 1`), with `$`-escapes
    /// resolved and multi-line indentation / `-` applied, ready for backslash
    /// escape cooking by `intrinsics.interpolate`.
    pub pieces: Vec<FlanStringAtom>,
    /// Parsed holes in source order.
    pub holes: Vec<TemplateHole>,
    /// Whole template span.
    pub span: Span,
}

/// Tag of a computed pickle, quant, or hash literal (`#tag(...)`,
/// `#quant(unit: expr)`, `#hash[tag: expr]`).
pub enum PickleTag {
    /// Static tag symbol, already validated at parse time.
    Static {
        /// Tag symbol name.
        tag: FlanStringAtom,
        /// Span of the tag token.
        span: Span,
    },
    /// Computed parenthesized tag `#(expr)(...)` / `#quant((expr): ...)` /
    /// `#hash[(expr): ...]`.
    Computed(Box<Expr>),
}

/// Which computed pair form (`#quant(...)` or `#hash[...]`) an
/// [`Expr::PairForm`] represents.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PairFormKind {
    /// `#quant(unit: expr)` -> `intrinsics.quantFrom(unit, expr)`.
    Quant,
    /// `#hash[tag: expr]` -> `intrinsics.hashFrom(tag, expr)`.
    Hash,
}

/// Name of a message literal `#.name(...)` or `#.(expr)(...)`.
pub enum MessageName {
    /// Static member name (`#.foo(...)` or `#."foo"(...)`).
    Static {
        /// Message name.
        name: FlanStringAtom,
        /// Span of the name token.
        span: Span,
    },
    /// Computed parenthesized name `#.(expr)(...)`.
    Computed(Box<Expr>),
}

/// Value of a keyword argument (`k: v` or `k: ?v`).
pub enum KeywordArgValue {
    /// Required value expression.
    Expr(Box<Expr>),
    /// Optional value `?operand` (omitted if `void`).
    Optional {
        /// Optional operand expression.
        expr: Box<Expr>,
        /// Span from `?` through the end of the operand.
        span: Span,
    },
}

/// Payload of a keyword call argument (`k: v`, `:k`, `:?k`, or `(expr): v`).
pub struct KeywordArg {
    /// Keyword key (static or computed).
    pub key: RecordKey,
    /// Span of the keyword key.
    pub key_span: Span,
    /// Keyword value (required or optional).
    pub value: KeywordArgValue,
    /// Whole keyword argument span.
    pub span: Span,
}

/// One argument in a method call, function call, or message literal.
pub enum CallArg {
    /// Positional required argument.
    Positional {
        /// Argument expression.
        expr: Box<Expr>,
        /// Written argument span (including any surrounding parentheses).
        span: Span,
    },
    /// Optional positional argument `?operand`.
    OptionalPositional {
        /// Optional operand expression.
        expr: Box<Expr>,
        /// Span from `?` through the end of the operand.
        span: Span,
    },
    /// Positional spread argument `...expr`.
    Spread {
        /// Spread operand expression.
        expr: Box<Expr>,
        /// Span from `...` through the end of the operand.
        span: Span,
    },
    /// Keyword argument `k: v`, `:k`, `:?k`, or `(expr): v`.
    Keyword(Box<KeywordArg>),
    /// Keyword spread argument `...: expr`.
    KeywordSpread {
        /// Spread operand expression.
        expr: Box<Expr>,
        /// Span from `...:` through the end of the operand.
        span: Span,
    },
}

impl CallArg {
    /// Returns the source span of this call argument.
    pub fn span(&self) -> &Span {
        match self {
            Self::Positional { span, .. }
            | Self::OptionalPositional { span, .. }
            | Self::Spread { span, .. }
            | Self::KeywordSpread { span, .. } => span,
            Self::Keyword(kw) => &kw.span,
        }
    }
}

/// The `=>` result statement at the end of a block.
pub struct BlockResult {
    /// Whether `=> ?operand` allows `void`.
    pub optional: bool,
    /// Result expression.
    pub expr: Box<Expr>,
    /// Span of the `=>` result statement.
    pub span: Span,
}

/// Optional error binding in a `catch (e)` / `catch (unused e)` clause.
#[derive(Clone, Debug)]
pub struct CatchBinding {
    /// Bound variable name.
    pub name: FlanStringAtom,
    /// Whether marked `unused`.
    pub unused: bool,
    /// Span of the bound name.
    pub span: Span,
}

/// Payload of a `try { ... } [catch [(name)] { ... }] [finally { ... }]` expression.
pub struct TryExpr {
    /// Body expression (a block).
    pub body: Expr,
    /// Optional `catch` error binding.
    pub catch_binding: Option<CatchBinding>,
    /// Optional `catch` handler expression (a block).
    pub handler: Option<Expr>,
    /// Optional `finally` expression (a block).
    pub finally_block: Option<Expr>,
    /// Whole `try` expression span.
    pub span: Span,
}

/// One keyword argument (`cause:` or `stack:`) in a braced `throw { ... }`.
pub struct ThrowKeyword {
    /// Keyword name (`"cause"` or `"stack"`).
    pub key: FlanStringAtom,
    /// Span of the keyword key.
    pub key_span: Span,
    /// Value expression.
    pub value: Expr,
    /// Span of the keyword value (for optional entries, from `?` through end of operand).
    pub value_span: Span,
    /// Whether marked `?` (`void` omits the keyword).
    pub optional: bool,
    /// Span of the keyword argument.
    pub span: Span,
}

/// Payload of a `throw <expr>` or braced `throw { <problem>, cause: ..., stack: ... }`.
pub struct ThrowExpr {
    /// Problem expression (or `Error` to rethrow in unbraced form).
    pub problem: Expr,
    /// `Some(entries)` for braced `throw { ... }`, `None` for unbraced `throw <expr>`.
    pub keywords: Option<Vec<ThrowKeyword>>,
    /// Whole `throw` expression span.
    pub span: Span,
}

/// A Flan expression.
pub enum Expr {
    /// A pre-parsed data literal (`null`, `undefined`, `boolean`, `int`,
    /// `float`, `char`, `string`, `symbol`, `blob`, `hash`, `quant`, or pure
    /// compound literal).
    Literal {
        /// The literal value.
        value: Value,
        /// Span in source.
        span: Span,
    },
    /// The `void` expression.
    Void {
        /// Span in source.
        span: Span,
    },
    /// A variable reference (`x`, `#ident("x")`, or internal breaker name).
    Var {
        /// Variable name.
        name: FlanStringAtom,
        /// Span in source.
        span: Span,
    },
    /// A computed array literal `[...]`.
    Array {
        /// Array items in source order.
        items: Vec<ArrayItem>,
        /// Span in source.
        span: Span,
    },
    /// A computed record literal `{ ... }`.
    Record {
        /// Record entries in source order.
        entries: Vec<RecordEntry>,
        /// Span in source.
        span: Span,
    },
    /// A computed pickle literal `#Tag(payload)` / `#Tag [...]` / `#Tag {...}`.
    Pickle {
        /// Pickle tag.
        tag: PickleTag,
        /// Payload expression.
        payload: Box<Expr>,
        /// Span in source.
        span: Span,
    },
    /// A computed `#quant(unit: expr)` or `#hash[tag: expr]` form.
    PairForm {
        /// Whether `#quant(...)` or `#hash[...]`.
        kind: PairFormKind,
        /// Unit or hash tag (static or computed).
        tag: PickleTag,
        /// Value expression.
        value: Box<Expr>,
        /// Span in source.
        span: Span,
    },
    /// A computed `#char(expr)` form.
    Char {
        /// Content expression.
        content: Box<Expr>,
        /// Span in source.
        span: Span,
    },
    /// A message literal `#.name(args...)` or `#.(expr)(args...)`.
    MessageLiteral {
        /// Message name (static or computed).
        name: MessageName,
        /// Positional and keyword arguments.
        args: Vec<CallArg>,
        /// Span of the argument list from `(` through `)`.
        args_span: Span,
        /// Whole message literal span.
        span: Span,
    },
    /// A prefix unary operation (`!x`, `~x`, `-x`, `+x`).
    Unary {
        /// Operator.
        op: UnaryOp,
        /// Operand expression.
        operand: Box<Expr>,
        /// Span in source.
        span: Span,
    },
    /// A binary operation.
    Binary {
        /// Operator.
        op: BinaryOp,
        /// Left operand.
        left: Box<Expr>,
        /// Right operand.
        right: Box<Expr>,
        /// Span in source.
        span: Span,
    },
    /// A `void` wrangler chain `a ?? b ?? ...`.
    VoidWrangler {
        /// Two or more operands evaluated left to right.
        operands: Vec<Expr>,
        /// Whole chain span.
        span: Span,
    },
    /// A presence test `expr?` (produces `true` if `expr` gives a value,
    /// `false` if `void`).
    IsPresent {
        /// Tested expression.
        expr: Box<Expr>,
        /// Whole presence-test span.
        span: Span,
    },
    /// A guard check `expr :: Guard` or `expr :: ?Guard` (produces what `expr`
    /// does, once the guard has accepted it).
    GuardCheck {
        /// Checked expression.
        expr: Box<Expr>,
        /// Guard.
        guard: CheckGuard,
        /// Whole guard-check span.
        span: Span,
    },
    /// A getter call `target.name`.
    Get {
        /// Receiver expression.
        target: Box<Expr>,
        /// Getter name (without `"get "`).
        name: FlanStringAtom,
        /// Span of the member name.
        name_span: Span,
        /// Whole expression span.
        span: Span,
    },
    /// A method call `target.name(args...)`.
    MethodCall {
        /// Receiver expression.
        target: Box<Expr>,
        /// Method name.
        name: FlanStringAtom,
        /// Span of the member name.
        name_span: Span,
        /// Call arguments.
        args: Vec<CallArg>,
        /// Span of the argument list from `(` through `)`.
        args_span: Span,
        /// Whole expression span.
        span: Span,
    },
    /// An index access `target[key]`.
    Index {
        /// Receiver expression.
        target: Box<Expr>,
        /// Key expression.
        key: Box<Expr>,
        /// Whole expression span.
        span: Span,
    },
    /// A direct call `target(args...)`.
    Call {
        /// Callee expression.
        target: Box<Expr>,
        /// Call arguments.
        args: Vec<CallArg>,
        /// Span of the argument list from `(` through `)`.
        args_span: Span,
        /// Whole expression span.
        span: Span,
    },
    /// Message application `target(*message)`.
    ApplyMessage {
        /// Receiver expression.
        target: Box<Expr>,
        /// Message expression.
        message: Box<Expr>,
        /// Whole expression span.
        span: Span,
    },
    /// A `{ ... }` block expression (optionally carrying a breaker name such as
    /// `"break return"`).
    Block {
        /// Optional breaker binding name (e.g. `"break return"`).
        breaker: Option<FlanStringAtom>,
        /// Statements before the optional `=>` result.
        statements: Vec<Statement>,
        /// Optional `=>` result statement.
        result: Option<BlockResult>,
        /// Whole block span.
        span: Span,
    },
    /// An `if (test) { ... } else { ... }` or `test ? then : else` expression.
    If {
        /// Condition expression.
        test: Box<Expr>,
        /// Then-branch expression.
        then_branch: Box<Expr>,
        /// Optional else-branch expression.
        else_branch: Option<Box<Expr>>,
        /// Whole `if` / ternary span.
        span: Span,
    },
    /// An infinite loop expression (used for desugared `while` loops).
    Loop {
        /// Loop body expression (evaluated repeatedly until exited by a breaker).
        body: Box<Expr>,
        /// Whole loop span.
        span: Span,
    },
    /// A `try { ... } [catch [(name)] { ... }] [finally { ... }]` expression.
    Try(Box<TryExpr>),
    /// A `throw <expr>` or braced `throw { <problem>, ... }` expression.
    Throw(Box<ThrowExpr>),
    /// A function expression `fn [name](params...) ...`.
    Fn(Box<FnDef>),
    /// A class expression `[final] class [Name] { ... }`.
    Class(Box<ClassDef>),
    /// A `super(...)` constructor call (synthesized or explicit).
    SuperConstruct {
        /// Arguments passed to the superclass constructor.
        args: Vec<CallArg>,
        /// Span of the `(...)` argument list (empty when synthesized).
        args_span: Span,
        /// Whether this is the synthesized default constructor's direct pass-through
        /// (`super(...new args, ...: new keywords)` without `as Array`/`as Record`).
        is_synthesized_pass: bool,
        /// Whole `super(...)` span (empty when synthesized by the parser).
        span: Span,
    },
    /// The `super` target of `super.<name>` or `super.<name>(...)`.
    Super {
        /// Span of the `super` keyword.
        span: Span,
    },
    /// A class's reference to its own private static state (`class.<name>` or
    /// `<C>.<name>` rewritten once the class body is parsed), mirroring JS
    /// `StaticRef`.
    StaticRef {
        /// Target expression evaluating to the referenced class (`class` or
        /// the class's own name).
        target: Box<Expr>,
        /// Static variable, static member class, or static helper function
        /// name.
        name: FlanStringAtom,
        /// Span of the reference.
        span: Span,
    },
    /// A template literal (`` `...` `` or `` ```...``` ``).
    Template(Box<TemplateExpr>),
}

impl Expr {
    /// Returns the value this expression is, if it's a literal by itself: a [`Expr::Literal`], or
    /// an array or a record of nothing but literals, some in parentheses (`[(1)]`), which lowering
    /// makes a literal of.
    pub fn literal_value(&self) -> Option<Value> {
        match self {
            Self::Literal { value, .. } => Some(value.clone()),
            Self::Array { items, .. } => {
                let mut builder = FabricArrayBuilder::new();
                for item in items {
                    match item {
                        ArrayItem::Element { expr, .. } => {
                            builder.push_value(expr.literal_value()?).ok()?;
                        }
                        ArrayItem::LitHoles { count, .. } => {
                            builder.push_holes(*count as u64).ok()?;
                        }
                        _ => return None,
                    }
                }
                Some(Value::Array(builder.build()))
            }
            Self::Record { entries, .. } => {
                let mut map = BTreeMap::new();
                for entry in entries {
                    let RecordEntry::Pair(pair) = entry else {
                        return None;
                    };
                    let RecordValue::Expr(value) = &pair.value else {
                        return None;
                    };
                    let key = match &pair.key {
                        RecordKey::Static(key) => key.clone(),
                        RecordKey::Computed(key) => match key.literal_value()? {
                            Value::Symbol(key) => key.into_atom(),
                            _ => return None,
                        },
                    };
                    map.insert(key, value.literal_value()?);
                }
                FabricRecord::from_map(map).ok().map(Value::Record)
            }
            _ => None,
        }
    }

    /// Returns the source [`Span`] of this expression.
    pub const fn span(&self) -> &Span {
        match self {
            Self::Literal { span, .. }
            | Self::Void { span }
            | Self::Var { span, .. }
            | Self::Array { span, .. }
            | Self::Record { span, .. }
            | Self::Pickle { span, .. }
            | Self::PairForm { span, .. }
            | Self::Char { span, .. }
            | Self::MessageLiteral { span, .. }
            | Self::Unary { span, .. }
            | Self::Binary { span, .. }
            | Self::VoidWrangler { span, .. }
            | Self::IsPresent { span, .. }
            | Self::GuardCheck { span, .. }
            | Self::Get { span, .. }
            | Self::MethodCall { span, .. }
            | Self::Index { span, .. }
            | Self::Call { span, .. }
            | Self::ApplyMessage { span, .. }
            | Self::Block { span, .. }
            | Self::If { span, .. }
            | Self::Loop { span, .. }
            | Self::SuperConstruct { span, .. }
            | Self::Super { span }
            | Self::StaticRef { span, .. } => span,
            Self::Try(t) => &t.span,
            Self::Throw(t) => &t.span,
            Self::Fn(def) => &def.span,
            Self::Class(def) => &def.span,
            Self::Template(t) => &t.span,
        }
    }

    /// Replaces the outer [`Span`] of this expression.
    pub fn set_span(&mut self, new_span: Span) {
        match self {
            Self::Literal { span, .. }
            | Self::Void { span }
            | Self::Var { span, .. }
            | Self::Array { span, .. }
            | Self::Record { span, .. }
            | Self::Pickle { span, .. }
            | Self::PairForm { span, .. }
            | Self::Char { span, .. }
            | Self::MessageLiteral { span, .. }
            | Self::Unary { span, .. }
            | Self::Binary { span, .. }
            | Self::VoidWrangler { span, .. }
            | Self::IsPresent { span, .. }
            | Self::GuardCheck { span, .. }
            | Self::Get { span, .. }
            | Self::MethodCall { span, .. }
            | Self::Index { span, .. }
            | Self::Call { span, .. }
            | Self::ApplyMessage { span, .. }
            | Self::Block { span, .. }
            | Self::If { span, .. }
            | Self::Loop { span, .. }
            | Self::SuperConstruct { span, .. }
            | Self::Super { span }
            | Self::StaticRef { span, .. } => *span = new_span,
            Self::Try(t) => t.span = new_span,
            Self::Throw(t) => t.span = new_span,
            Self::Fn(def) => def.span = new_span,
            Self::Class(def) => def.span = new_span,
            Self::Template(t) => t.span = new_span,
        }
    }
}

fn dummy_expr() -> Expr {
    Expr::Void {
        span: Span::default(),
    }
}

fn take_call_arg_children(arg: CallArg, stack: &mut Vec<Expr>) {
    match arg {
        CallArg::Positional { expr: e, .. }
        | CallArg::OptionalPositional { expr: e, .. }
        | CallArg::Spread { expr: e, .. }
        | CallArg::KeywordSpread { expr: e, .. } => stack.push(*e),
        CallArg::Keyword(kw) => {
            if let RecordKey::Computed(e) = kw.key {
                stack.push(*e);
            }
            match kw.value {
                KeywordArgValue::Expr(e) | KeywordArgValue::Optional { expr: e, .. } => {
                    stack.push(*e);
                }
            }
        }
    }
}

fn take_class_children(def: &mut ClassDef, stack: &mut Vec<Expr>) {
    stack.push(mem::replace(def.superclass.as_mut(), dummy_expr()));
    stack.push(mem::replace(
        def.instance_constructor.body.as_mut(),
        dummy_expr(),
    ));
    for mut m in mem::take(&mut def.instance_methods) {
        stack.push(mem::replace(m.body.as_mut(), dummy_expr()));
    }
    for mut f in mem::take(&mut def.instance_funcs) {
        stack.push(mem::replace(f.body.as_mut(), dummy_expr()));
    }
    stack.push(mem::replace(
        def.static_constructor.body.as_mut(),
        dummy_expr(),
    ));
    for mut m in mem::take(&mut def.static_methods) {
        stack.push(mem::replace(m.body.as_mut(), dummy_expr()));
    }
    for mut f in mem::take(&mut def.static_funcs) {
        stack.push(mem::replace(f.body.as_mut(), dummy_expr()));
    }
}

fn take_stmt_children(stmt: &mut Statement, stack: &mut Vec<Expr>) {
    match stmt {
        Statement::Const(c) => {
            stack.push(mem::replace(&mut c.value, dummy_expr()));
        }
        Statement::Let(l) => {
            if let Some(expr) = l.value.take() {
                stack.push(expr);
            }
        }
        Statement::Assign(a) => {
            stack.push(mem::replace(&mut a.value, dummy_expr()));
        }
        Statement::Fn(def) => {
            stack.push(mem::replace(def.body.as_mut(), dummy_expr()));
        }
        Statement::Class(def) => {
            take_class_children(def, stack);
        }
        Statement::Expr(expr) => {
            stack.push(mem::replace(expr.as_mut(), dummy_expr()));
        }
    }
}

fn take_expr_children(expr: &mut Expr, stack: &mut Vec<Expr>) {
    match expr {
        Expr::Literal { .. } | Expr::Void { .. } | Expr::Var { .. } | Expr::Super { .. } => {}
        Expr::Array { items, .. } => {
            for item in mem::take(items) {
                match item {
                    ArrayItem::Element { expr: e, .. }
                    | ArrayItem::OptionalElement { expr: e, .. }
                    | ArrayItem::Spread { expr: e, .. } => stack.push(*e),
                    ArrayItem::HoleRun { count: e, .. } => stack.push(*e),
                    ArrayItem::Indexed(mut entry) => {
                        stack.push(mem::replace(entry.index.as_mut(), dummy_expr()));
                        match mem::replace(
                            &mut entry.value,
                            ArrayIndexedValue::Hole(Span::default()),
                        ) {
                            ArrayIndexedValue::Expr(e)
                            | ArrayIndexedValue::Optional { expr: e, .. } => stack.push(*e),
                            ArrayIndexedValue::Hole(_) => {}
                        }
                    }
                    ArrayItem::LitHoles { .. } => {}
                }
            }
        }
        Expr::Record { entries, .. } => {
            for entry in mem::take(entries) {
                match entry {
                    RecordEntry::Pair(mut pair) => {
                        if let RecordKey::Computed(e) = mem::replace(
                            &mut pair.key,
                            RecordKey::Static(FlanStringAtom::default()),
                        ) {
                            stack.push(*e);
                        }
                        match mem::replace(&mut pair.value, RecordValue::Delete(Span::default())) {
                            RecordValue::Expr(e) | RecordValue::Optional(e) => stack.push(*e),
                            RecordValue::Delete(_) => {}
                        }
                    }
                    RecordEntry::Spread { expr, .. } => stack.push(*expr),
                }
            }
        }
        Expr::Pickle { tag, payload, .. }
        | Expr::PairForm {
            tag,
            value: payload,
            ..
        } => {
            if let PickleTag::Computed(e) = mem::replace(
                tag,
                PickleTag::Static {
                    tag: FlanStringAtom::default(),
                    span: Span::default(),
                },
            ) {
                stack.push(*e);
            }
            stack.push(mem::replace(payload.as_mut(), dummy_expr()));
        }
        Expr::MessageLiteral { name, args, .. } => {
            if let MessageName::Computed(e) = mem::replace(
                name,
                MessageName::Static {
                    name: FlanStringAtom::default(),
                    span: Span::default(),
                },
            ) {
                stack.push(*e);
            }
            for arg in mem::take(args) {
                take_call_arg_children(arg, stack);
            }
        }
        Expr::Char {
            content: operand, ..
        }
        | Expr::Unary { operand, .. } => {
            stack.push(mem::replace(operand.as_mut(), dummy_expr()));
        }
        Expr::Binary { left, right, .. } => {
            stack.push(mem::replace(left.as_mut(), dummy_expr()));
            stack.push(mem::replace(right.as_mut(), dummy_expr()));
        }
        Expr::VoidWrangler { operands, .. } => {
            for op in mem::take(operands) {
                stack.push(op);
            }
        }
        Expr::IsPresent { expr: inner, .. } | Expr::GuardCheck { expr: inner, .. } => {
            stack.push(mem::replace(inner.as_mut(), dummy_expr()));
        }
        Expr::Get { target, .. } | Expr::StaticRef { target, .. } => {
            stack.push(mem::replace(target.as_mut(), dummy_expr()));
        }
        Expr::MethodCall { target, args, .. } | Expr::Call { target, args, .. } => {
            stack.push(mem::replace(target.as_mut(), dummy_expr()));
            for arg in mem::take(args) {
                take_call_arg_children(arg, stack);
            }
        }
        Expr::Index { target, key, .. } => {
            stack.push(mem::replace(target.as_mut(), dummy_expr()));
            stack.push(mem::replace(key.as_mut(), dummy_expr()));
        }
        Expr::ApplyMessage {
            target, message, ..
        } => {
            stack.push(mem::replace(target.as_mut(), dummy_expr()));
            stack.push(mem::replace(message.as_mut(), dummy_expr()));
        }
        Expr::Block {
            statements, result, ..
        } => {
            for mut stmt in mem::take(statements) {
                take_stmt_children(&mut stmt, stack);
            }
            if let Some(res) = result.take() {
                stack.push(*res.expr);
            }
        }
        Expr::If {
            test,
            then_branch,
            else_branch,
            ..
        } => {
            stack.push(mem::replace(test.as_mut(), dummy_expr()));
            stack.push(mem::replace(then_branch.as_mut(), dummy_expr()));
            if let Some(eb) = else_branch.take() {
                stack.push(*eb);
            }
        }
        Expr::Loop { body, .. } => {
            stack.push(mem::replace(body.as_mut(), dummy_expr()));
        }
        Expr::Try(t) => {
            stack.push(mem::replace(&mut t.body, dummy_expr()));
            if let Some(h) = t.handler.take() {
                stack.push(h);
            }
            if let Some(f) = t.finally_block.take() {
                stack.push(f);
            }
        }
        Expr::Throw(t) => {
            stack.push(mem::replace(&mut t.problem, dummy_expr()));
            if let Some(kws) = t.keywords.take() {
                for mut kw in kws {
                    stack.push(mem::replace(&mut kw.value, dummy_expr()));
                }
            }
        }
        Expr::Fn(def) => {
            stack.push(mem::replace(def.body.as_mut(), dummy_expr()));
        }
        Expr::Class(def) => {
            take_class_children(def, stack);
        }
        Expr::SuperConstruct { args, .. } => {
            for arg in mem::take(args) {
                take_call_arg_children(arg, stack);
            }
        }
        Expr::Template(tmpl) => {
            for mut hole in mem::take(&mut tmpl.holes) {
                stack.push(mem::replace(hole.value.as_mut(), dummy_expr()));
                for arg in mem::take(&mut hole.keywords) {
                    take_call_arg_children(arg, stack);
                }
            }
        }
    }
}

impl Drop for ArrayIndexedEntry {
    fn drop(&mut self) {
        let mut stack = vec![mem::replace(self.index.as_mut(), dummy_expr())];
        match mem::replace(&mut self.value, ArrayIndexedValue::Hole(Span::default())) {
            ArrayIndexedValue::Expr(e) | ArrayIndexedValue::Optional { expr: e, .. } => {
                stack.push(*e);
            }
            ArrayIndexedValue::Hole(_) => {}
        }
        while let Some(mut child) = stack.pop() {
            take_expr_children(&mut child, &mut stack);
        }
    }
}

impl Drop for RecordPair {
    fn drop(&mut self) {
        let mut stack = Vec::new();
        if let RecordKey::Computed(e) =
            mem::replace(&mut self.key, RecordKey::Static(FlanStringAtom::default()))
        {
            stack.push(*e);
        }
        match mem::replace(&mut self.value, RecordValue::Delete(Span::default())) {
            RecordValue::Expr(e) | RecordValue::Optional(e) => stack.push(*e),
            RecordValue::Delete(_) => {}
        }
        while let Some(mut child) = stack.pop() {
            take_expr_children(&mut child, &mut stack);
        }
    }
}

impl Drop for TemplateHole {
    fn drop(&mut self) {
        let mut stack = vec![mem::replace(self.value.as_mut(), dummy_expr())];
        for arg in mem::take(&mut self.keywords) {
            take_call_arg_children(arg, &mut stack);
        }
        while let Some(mut child) = stack.pop() {
            take_expr_children(&mut child, &mut stack);
        }
    }
}

impl Drop for TemplateExpr {
    fn drop(&mut self) {
        let mut stack = Vec::new();
        for mut hole in mem::take(&mut self.holes) {
            stack.push(mem::replace(hole.value.as_mut(), dummy_expr()));
            for arg in mem::take(&mut hole.keywords) {
                take_call_arg_children(arg, &mut stack);
            }
        }
        while let Some(mut child) = stack.pop() {
            take_expr_children(&mut child, &mut stack);
        }
    }
}

impl Drop for TryExpr {
    fn drop(&mut self) {
        let mut stack = vec![mem::replace(&mut self.body, dummy_expr())];
        if let Some(h) = self.handler.take() {
            stack.push(h);
        }
        if let Some(f) = self.finally_block.take() {
            stack.push(f);
        }
        while let Some(mut child) = stack.pop() {
            take_expr_children(&mut child, &mut stack);
        }
    }
}

impl Drop for ThrowKeyword {
    fn drop(&mut self) {
        let mut stack = vec![mem::replace(&mut self.value, dummy_expr())];
        while let Some(mut child) = stack.pop() {
            take_expr_children(&mut child, &mut stack);
        }
    }
}

impl Drop for ThrowExpr {
    fn drop(&mut self) {
        let mut stack = vec![mem::replace(&mut self.problem, dummy_expr())];
        if let Some(kws) = self.keywords.take() {
            for mut kw in kws {
                stack.push(mem::replace(&mut kw.value, dummy_expr()));
            }
        }
        while let Some(mut child) = stack.pop() {
            take_expr_children(&mut child, &mut stack);
        }
    }
}

impl Drop for Expr {
    fn drop(&mut self) {
        let mut stack = Vec::new();
        take_expr_children(self, &mut stack);
        while let Some(mut child) = stack.pop() {
            take_expr_children(&mut child, &mut stack);
        }
    }
}

impl Drop for Statement {
    fn drop(&mut self) {
        let mut stack = Vec::new();
        take_stmt_children(self, &mut stack);
        while let Some(mut child) = stack.pop() {
            take_expr_children(&mut child, &mut stack);
        }
    }
}

impl Drop for FnDef {
    fn drop(&mut self) {
        let mut stack = vec![mem::replace(self.body.as_mut(), dummy_expr())];
        while let Some(mut child) = stack.pop() {
            take_expr_children(&mut child, &mut stack);
        }
    }
}

impl Drop for ClassDef {
    fn drop(&mut self) {
        let mut stack = Vec::new();
        take_class_children(self, &mut stack);
        while let Some(mut child) = stack.pop() {
            take_expr_children(&mut child, &mut stack);
        }
    }
}

#[cfg(test)]
mod tests {
    use std::mem::size_of;

    use flan_util::Span;

    use super::{
        BinaryOp, BlockResult, CallArg, CheckGuard, Expr, FnDef, GuardRef, RecordKey, Statement,
    };

    #[test]
    fn ast_enums_stay_compact() {
        assert!(
            size_of::<Statement>() <= 24,
            "Statement too big: {}",
            size_of::<Statement>()
        );
        assert!(
            size_of::<CallArg>() <= 80,
            "CallArg too big: {}",
            size_of::<CallArg>()
        );
        assert!(
            size_of::<RecordKey>() <= 40,
            "RecordKey too big: {}",
            size_of::<RecordKey>()
        );
    }

    #[test]
    fn drops_deep_ast_chains_iteratively_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                // 1,000,000-deep binary chain.
                let mut expr = Expr::Void {
                    span: Span::default(),
                };
                for _ in 0..1_000_000 {
                    expr = Expr::Binary {
                        op: BinaryOp::Add,
                        left: Box::new(expr),
                        right: Box::new(Expr::Void {
                            span: Span::default(),
                        }),
                        span: Span::default(),
                    };
                }
                drop(expr);

                // 200,000-deep nested functions and blocks.
                let mut nested = Expr::Void {
                    span: Span::default(),
                };
                for _ in 0..200_000 {
                    nested = Expr::Fn(Box::new(FnDef {
                        name: None,
                        name_span: None,
                        params: Vec::new(),
                        result_guard: None,
                        result_opt: true,
                        unused: false,
                        doc: None,
                        result_doc: None,
                        binds_own_name: true,
                        body: Box::new(Expr::Block {
                            breaker: None,
                            statements: vec![Statement::Expr(Box::new(Expr::Void {
                                span: Span::default(),
                            }))],
                            result: Some(BlockResult {
                                optional: false,
                                expr: Box::new(nested),
                                span: Span::default(),
                            }),
                            span: Span::default(),
                        }),
                        span: Span::default(),
                    }));
                }
                drop(nested);

                // 200,000-deep guard checks.
                let mut checked = Expr::Void {
                    span: Span::default(),
                };
                for _ in 0..200_000 {
                    checked = Expr::GuardCheck {
                        expr: Box::new(checked),
                        guard: CheckGuard {
                            guard: GuardRef {
                                name: "Int".into(),
                                span: Span::default(),
                            },
                            opt_span: None,
                        },
                        span: Span::default(),
                    };
                }
                drop(checked);
            })
            .expect("spawn 1 MiB thread");
        handle
            .join()
            .expect("1 MiB thread finished without stack overflow");
    }

    #[test]
    fn formats_deep_ast_chains_iteratively_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let mut expr = Expr::Void {
                    span: Span::default(),
                };
                for _ in 0..100_000 {
                    expr = Expr::Binary {
                        op: BinaryOp::Add,
                        left: Box::new(expr),
                        right: Box::new(Expr::Void {
                            span: Span::default(),
                        }),
                        span: Span::default(),
                    };
                }
                let formatted = format!("{expr:?}");
                assert!(formatted.starts_with("Binary { op: Add"));
                assert!(formatted.contains("Void { span:"));
                drop(expr);
            })
            .expect("spawn 1 MiB thread");
        handle
            .join()
            .expect("1 MiB thread finished formatting without stack overflow");
    }
}
