//! Abstract syntax tree types for the Flan programming language.

use flan_data_model::Value;
use flan_util::{Span, Wtf8String};

/// A parsed Flan program (a block without braces, or a single expression for
/// `flan --eval`).
#[derive(Clone, Debug)]
pub struct Program {
    /// Whether this program's body is a single standalone expression
    /// (`flan --eval '<expr>'`) rather than a block.
    pub is_single_expr: bool,
    /// Statements in evaluation order.
    pub statements: Vec<Statement>,
    /// Optional top-level `=>` result (or synthesized last-expression result
    /// in REPL mode).
    pub result: Option<BlockResult>,
}

/// A statement in a top-level program or a `{ ... }` block.
#[derive(Clone, Debug)]
pub enum Statement {
    /// `const name = expr`, `const ?name = expr`, or `unused const ...`.
    Const {
        /// Bound name.
        name: Wtf8String,
        /// Span of the bound name.
        name_span: Span,
        /// Whether `?` allows `void`.
        optional: bool,
        /// Whether marked `unused`.
        unused: bool,
        /// Initializer expression.
        value: Expr,
        /// Whole statement span.
        span: Span,
    },
    /// `let name = expr`, `let ?name = expr`, `let ?name`, or `unused let ...`.
    Let {
        /// Bound name.
        name: Wtf8String,
        /// Span of the bound name.
        name_span: Span,
        /// Whether `?` allows `void`.
        optional: bool,
        /// Whether marked `unused`.
        unused: bool,
        /// Initializer expression (`None` for `let ?name`).
        value: Option<Expr>,
        /// Whole statement span.
        span: Span,
    },
    /// `name = expr`, `name = ?operand`, or `name op= expr`.
    Assign {
        /// Variable name.
        name: Wtf8String,
        /// Span of the variable name.
        name_span: Span,
        /// Span of `?` if `= ?operand` allows `void`.
        optional_span: Option<Span>,
        /// Compound arithmetic operator, if any.
        op: Option<CompoundOp>,
        /// Right-hand expression.
        value: Expr,
        /// Whole statement span.
        span: Span,
    },
    /// Expression statement.
    Expr(Expr),
}

/// Compound assignment operator (`+=`, `-=`, `*=`, `/=`, `%=`, `**=`).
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
}

impl CompoundOp {
    /// Returns the corresponding binary arithmetic operator.
    pub const fn to_binary_op(self) -> BinaryOp {
        match self {
            Self::Add => BinaryOp::Add,
            Self::Sub => BinaryOp::Sub,
            Self::Mul => BinaryOp::Mul,
            Self::Div => BinaryOp::Div,
            Self::Rem => BinaryOp::Rem,
            Self::Pow => BinaryOp::Pow,
        }
    }
}

/// Unary prefix operator.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum UnaryOp {
    /// Logical negation (`!`).
    Not,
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

/// One item in a computed array literal `[...]`.
#[derive(Clone, Debug)]
pub enum ArrayItem {
    /// Required element expression.
    Element(Expr),
    /// Optional element `?operand` (omitted if `void`).
    OptionalElement(Expr),
    /// `hole` or `hole * count_expr`.
    Hole {
        /// Optional hole count expression (`None` means `1`).
        count: Option<Expr>,
        /// Span of the hole entry.
        span: Span,
    },
}

/// Key of an entry in a computed record literal `{ ... }`.
#[derive(Clone, Debug)]
pub enum RecordKey {
    /// Static symbol key (`a:` or `"a":`).
    Static(Wtf8String, Span),
    /// Computed parenthesized key `(expr):`.
    Computed(Expr),
}

/// Value of an entry in a computed record literal `{ ... }`.
#[derive(Clone, Debug)]
pub enum RecordValue {
    /// Required value expression.
    Expr(Expr),
    /// Optional value `?operand` (omitted if `void`).
    Optional(Expr),
    /// `delete` entry (removes key if present).
    Delete(Span),
}

/// One entry in a computed record literal `{ ... }`.
#[derive(Clone, Debug)]
pub struct RecordEntry {
    /// Entry key.
    pub key: RecordKey,
    /// Entry value.
    pub value: RecordValue,
}

/// Tag of a computed pickle literal `#tag(...)`.
#[derive(Clone, Debug)]
pub enum PickleTag {
    /// Static tag symbol.
    Static(Wtf8String, Span),
    /// Computed parenthesized tag `#(expr)(...)`.
    Computed(Box<Expr>),
}

/// One argument in a method or function call.
#[derive(Clone, Debug)]
pub enum CallArg {
    /// Positional required argument.
    Positional(Expr),
    /// Optional positional argument `?operand`.
    OptionalPositional(Expr),
}

/// The `=>` result statement at the end of a block.
#[derive(Clone, Debug)]
pub struct BlockResult {
    /// Whether `=> ?operand` allows `void`.
    pub optional: bool,
    /// Result expression.
    pub expr: Box<Expr>,
    /// Span of the `=>` result statement.
    pub span: Span,
}

/// A Flan expression.
#[derive(Clone, Debug)]
pub enum Expr {
    /// A pre-parsed data literal (`null`, `undefined`, `boolean`, `int`,
    /// `float`, `string`, `symbol`, `blob`, `hash`, `quant`).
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
    /// A variable reference (`x` or `#ident("x")`).
    Var {
        /// Variable name.
        name: Wtf8String,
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
    /// A prefix unary operation (`!x`, `-x`, `+x`).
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
    /// A getter call `target.name`.
    Get {
        /// Receiver expression.
        target: Box<Expr>,
        /// Getter name (without `"get "`).
        name: Wtf8String,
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
        name: Wtf8String,
        /// Span of the member name.
        name_span: Span,
        /// Call arguments.
        args: Vec<CallArg>,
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
        /// Whole expression span.
        span: Span,
    },
    /// A `{ ... }` block expression.
    Block {
        /// Statements before the optional `=>` result.
        statements: Vec<Statement>,
        /// Optional `=>` result statement.
        result: Option<BlockResult>,
        /// Whole block span.
        span: Span,
    },
    /// An `if (test) { ... } else { ... }` expression.
    If {
        /// Condition expression.
        test: Box<Expr>,
        /// Then-branch block.
        then_branch: Box<Expr>,
        /// Optional else-branch (block or chained `if`).
        else_branch: Option<Box<Expr>>,
        /// Whole `if` span.
        span: Span,
    },
}

impl Expr {
    /// Returns the source [`Span`] of this expression.
    pub const fn span(&self) -> &Span {
        match self {
            Self::Literal { span, .. }
            | Self::Void { span }
            | Self::Var { span, .. }
            | Self::Array { span, .. }
            | Self::Record { span, .. }
            | Self::Pickle { span, .. }
            | Self::Unary { span, .. }
            | Self::Binary { span, .. }
            | Self::Get { span, .. }
            | Self::MethodCall { span, .. }
            | Self::Index { span, .. }
            | Self::Call { span, .. }
            | Self::Block { span, .. }
            | Self::If { span, .. } => span,
        }
    }
}
