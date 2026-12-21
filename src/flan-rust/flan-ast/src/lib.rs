//! Abstract syntax tree types for the Flan programming language.

use std::fmt;
use std::mem;

use flan_data_model::Value;
use flan_util::{Span, Wtf8String};

/// A parsed Flan program (a block without braces, or a single expression for
/// `flan --eval` or single-expression REPL entries).
pub struct Program {
    /// Optional source path carried on the root only (inner spans leave `path`
    /// unset and inherit it from here).
    pub path: Option<String>,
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
pub enum ArrayItem {
    /// Required element expression.
    Element(Expr),
    /// Optional element `?operand` (omitted if `void`).
    OptionalElement {
        /// Optional element expression.
        expr: Expr,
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
        count: Expr,
        /// Span from `hole` through the end of the count expression.
        span: Span,
    },
}

impl ArrayItem {
    /// Returns the source span of this array item.
    pub fn span(&self) -> &Span {
        match self {
            Self::Element(e) => e.span(),
            Self::OptionalElement { span, .. }
            | Self::LitHoles { span, .. }
            | Self::HoleRun { span, .. } => span,
        }
    }
}

/// Key of an entry in a computed record literal `{ ... }`.
pub enum RecordKey {
    /// Static symbol key (`a:` or `"a":`), already validated at parse time.
    Static(Wtf8String),
    /// Computed parenthesized key `(expr):`.
    Computed(Expr),
}

/// Value of an entry in a computed record literal `{ ... }`.
pub enum RecordValue {
    /// Required value expression.
    Expr(Expr),
    /// Optional value `?operand` (omitted if `void`).
    Optional(Expr),
    /// `delete` entry (removes key if present).
    Delete(Span),
}

/// One entry in a computed record literal `{ ... }`.
pub struct RecordEntry {
    /// Entry key.
    pub key: RecordKey,
    /// Entry value.
    pub value: RecordValue,
    /// Span covering the entry from key start through value end.
    pub span: Span,
}

/// Tag of a computed pickle literal `#tag(...)`.
pub enum PickleTag {
    /// Static tag symbol, already validated at parse time.
    Static(Wtf8String),
    /// Computed parenthesized tag `#(expr)(...)`.
    Computed(Box<Expr>),
}

/// One argument in a method or function call.
pub enum CallArg {
    /// Positional required argument.
    Positional(Expr),
    /// Optional positional argument `?operand`.
    OptionalPositional(Expr),
}

impl CallArg {
    /// Returns the underlying argument expression.
    pub const fn expr(&self) -> &Expr {
        match self {
            Self::Positional(e) | Self::OptionalPositional(e) => e,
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

/// A Flan expression.
pub enum Expr {
    /// A pre-parsed data literal (`null`, `undefined`, `boolean`, `int`,
    /// `float`, `string`, `symbol`, `blob`, `hash`, `quant`, or pure compound
    /// literal).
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

    /// Replaces the outer [`Span`] of this expression.
    pub fn set_span(&mut self, new_span: Span) {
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
            | Self::If { span, .. } => *span = new_span,
        }
    }
}

fn dummy_expr() -> Expr {
    Expr::Void {
        span: Span::default(),
    }
}

fn take_stmt_children(stmt: &mut Statement, stack: &mut Vec<Expr>) {
    match stmt {
        Statement::Const { value, .. } | Statement::Assign { value, .. } => {
            stack.push(mem::replace(value, dummy_expr()));
        }
        Statement::Let { value, .. } => {
            if let Some(expr) = value.take() {
                stack.push(expr);
            }
        }
        Statement::Expr(expr) => {
            stack.push(mem::replace(expr, dummy_expr()));
        }
    }
}

fn take_expr_children(expr: &mut Expr, stack: &mut Vec<Expr>) {
    match expr {
        Expr::Literal { .. } | Expr::Void { .. } | Expr::Var { .. } => {}
        Expr::Array { items, .. } => {
            for item in mem::take(items) {
                match item {
                    ArrayItem::Element(e) | ArrayItem::OptionalElement { expr: e, .. } => {
                        stack.push(e)
                    }
                    ArrayItem::HoleRun { count: e, .. } => stack.push(e),
                    ArrayItem::LitHoles { .. } => {}
                }
            }
        }
        Expr::Record { entries, .. } => {
            for entry in mem::take(entries) {
                if let RecordKey::Computed(e) = entry.key {
                    stack.push(e);
                }
                match entry.value {
                    RecordValue::Expr(e) | RecordValue::Optional(e) => stack.push(e),
                    RecordValue::Delete(_) => {}
                }
            }
        }
        Expr::Pickle { tag, payload, .. } => {
            if let PickleTag::Computed(e) =
                mem::replace(tag, PickleTag::Static(Wtf8String::default()))
            {
                stack.push(*e);
            }
            stack.push(mem::replace(payload.as_mut(), dummy_expr()));
        }
        Expr::Unary { operand, .. } => {
            stack.push(mem::replace(operand.as_mut(), dummy_expr()));
        }
        Expr::Binary { left, right, .. } => {
            stack.push(mem::replace(left.as_mut(), dummy_expr()));
            stack.push(mem::replace(right.as_mut(), dummy_expr()));
        }
        Expr::Get { target, .. } => {
            stack.push(mem::replace(target.as_mut(), dummy_expr()));
        }
        Expr::MethodCall { target, args, .. } | Expr::Call { target, args, .. } => {
            stack.push(mem::replace(target.as_mut(), dummy_expr()));
            for arg in mem::take(args) {
                match arg {
                    CallArg::Positional(e) | CallArg::OptionalPositional(e) => stack.push(e),
                }
            }
        }
        Expr::Index { target, key, .. } => {
            stack.push(mem::replace(target.as_mut(), dummy_expr()));
            stack.push(mem::replace(key.as_mut(), dummy_expr()));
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

// ---------------------------------------------------------------------------
// Iterative `Debug` formatting for recursive AST types
// ---------------------------------------------------------------------------

enum AstDebugTask<'a> {
    Str(&'static str),
    Program(&'a Program),
    Stmt(&'a Statement),
    StmtSlice(std::slice::Iter<'a, Statement>, bool),
    Expr(&'a Expr),
    ArrayItem(&'a ArrayItem),
    ArrayItemSlice(std::slice::Iter<'a, ArrayItem>, bool),
    RecordKey(&'a RecordKey),
    RecordValue(&'a RecordValue),
    RecordEntry(&'a RecordEntry),
    RecordEntrySlice(std::slice::Iter<'a, RecordEntry>, bool),
    PickleTag(&'a PickleTag),
    CallArg(&'a CallArg),
    CallArgSlice(std::slice::Iter<'a, CallArg>, bool),
    BlockResult(&'a BlockResult),
    OptBlockResult(Option<&'a BlockResult>),
    OptExpr(Option<&'a Expr>),
    OptString(Option<&'a String>),
    OptSpan(Option<&'a Span>),
    OptCompoundOp(Option<CompoundOp>),
    Wtf8(&'a Wtf8String),
    Span(&'a Span),
    Value(&'a Value),
    Bool(bool),
    Usize(usize),
    UnaryOp(UnaryOp),
    BinaryOp(BinaryOp),
}

fn run_ast_debug(f: &mut fmt::Formatter<'_>, initial: AstDebugTask<'_>) -> fmt::Result {
    let mut stack = vec![initial];
    while let Some(task) = stack.pop() {
        match task {
            AstDebugTask::Str(s) => f.write_str(s)?,
            AstDebugTask::OptString(s) => fmt::Debug::fmt(&s, f)?,
            AstDebugTask::OptSpan(s) => fmt::Debug::fmt(&s, f)?,
            AstDebugTask::OptCompoundOp(op) => fmt::Debug::fmt(&op, f)?,
            AstDebugTask::Wtf8(s) => fmt::Debug::fmt(s, f)?,
            AstDebugTask::Span(s) => fmt::Debug::fmt(s, f)?,
            AstDebugTask::Value(v) => fmt::Debug::fmt(v, f)?,
            AstDebugTask::Bool(b) => fmt::Debug::fmt(&b, f)?,
            AstDebugTask::Usize(n) => fmt::Debug::fmt(&n, f)?,
            AstDebugTask::UnaryOp(op) => fmt::Debug::fmt(&op, f)?,
            AstDebugTask::BinaryOp(op) => fmt::Debug::fmt(&op, f)?,
            AstDebugTask::OptBlockResult(None) | AstDebugTask::OptExpr(None) => {
                f.write_str("None")?;
            }
            AstDebugTask::OptBlockResult(Some(res)) => {
                f.write_str("Some(")?;
                stack.push(AstDebugTask::Str(")"));
                stack.push(AstDebugTask::BlockResult(res));
            }
            AstDebugTask::OptExpr(Some(expr)) => {
                f.write_str("Some(")?;
                stack.push(AstDebugTask::Str(")"));
                stack.push(AstDebugTask::Expr(expr));
            }
            AstDebugTask::Program(p) => {
                f.write_str("Program { path: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::OptBlockResult(p.result.as_ref()));
                stack.push(AstDebugTask::Str(", result: "));
                stack.push(AstDebugTask::Str("]"));
                stack.push(AstDebugTask::StmtSlice(p.statements.iter(), true));
                stack.push(AstDebugTask::Str(", statements: ["));
                stack.push(AstDebugTask::Bool(p.is_single_expr));
                stack.push(AstDebugTask::Str(", is_single_expr: "));
                stack.push(AstDebugTask::OptString(p.path.as_ref()));
            }
            AstDebugTask::StmtSlice(mut it, first) => {
                if let Some(stmt) = it.next() {
                    if !first {
                        f.write_str(", ")?;
                    }
                    stack.push(AstDebugTask::StmtSlice(it, false));
                    stack.push(AstDebugTask::Stmt(stmt));
                }
            }
            AstDebugTask::Stmt(stmt) => match stmt {
                Statement::Const {
                    name,
                    name_span,
                    optional,
                    unused,
                    value,
                    span,
                } => {
                    f.write_str("Const { name: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(value));
                    stack.push(AstDebugTask::Str(", value: "));
                    stack.push(AstDebugTask::Bool(*unused));
                    stack.push(AstDebugTask::Str(", unused: "));
                    stack.push(AstDebugTask::Bool(*optional));
                    stack.push(AstDebugTask::Str(", optional: "));
                    stack.push(AstDebugTask::Span(name_span));
                    stack.push(AstDebugTask::Str(", name_span: "));
                    stack.push(AstDebugTask::Wtf8(name));
                }
                Statement::Let {
                    name,
                    name_span,
                    optional,
                    unused,
                    value,
                    span,
                } => {
                    f.write_str("Let { name: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::OptExpr(value.as_ref()));
                    stack.push(AstDebugTask::Str(", value: "));
                    stack.push(AstDebugTask::Bool(*unused));
                    stack.push(AstDebugTask::Str(", unused: "));
                    stack.push(AstDebugTask::Bool(*optional));
                    stack.push(AstDebugTask::Str(", optional: "));
                    stack.push(AstDebugTask::Span(name_span));
                    stack.push(AstDebugTask::Str(", name_span: "));
                    stack.push(AstDebugTask::Wtf8(name));
                }
                Statement::Assign {
                    name,
                    name_span,
                    optional_span,
                    op,
                    value,
                    span,
                } => {
                    f.write_str("Assign { name: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(value));
                    stack.push(AstDebugTask::Str(", value: "));
                    stack.push(AstDebugTask::OptCompoundOp(*op));
                    stack.push(AstDebugTask::Str(", op: "));
                    stack.push(AstDebugTask::OptSpan(optional_span.as_ref()));
                    stack.push(AstDebugTask::Str(", optional_span: "));
                    stack.push(AstDebugTask::Span(name_span));
                    stack.push(AstDebugTask::Str(", name_span: "));
                    stack.push(AstDebugTask::Wtf8(name));
                }
                Statement::Expr(expr) => {
                    f.write_str("Expr(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(expr));
                }
            },
            AstDebugTask::ArrayItemSlice(mut it, first) => {
                if let Some(item) = it.next() {
                    if !first {
                        f.write_str(", ")?;
                    }
                    stack.push(AstDebugTask::ArrayItemSlice(it, false));
                    stack.push(AstDebugTask::ArrayItem(item));
                }
            }
            AstDebugTask::ArrayItem(item) => match item {
                ArrayItem::Element(e) => {
                    f.write_str("Element(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(e));
                }
                ArrayItem::OptionalElement { expr, span } => {
                    f.write_str("OptionalElement { expr: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(expr));
                }
                ArrayItem::LitHoles { count, span } => {
                    f.write_str("LitHoles { count: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Usize(*count));
                }
                ArrayItem::HoleRun { count, span } => {
                    f.write_str("HoleRun { count: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(count));
                }
            },
            AstDebugTask::RecordKey(k) => match k {
                RecordKey::Static(s) => {
                    f.write_str("Static(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Wtf8(s));
                }
                RecordKey::Computed(e) => {
                    f.write_str("Computed(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(e));
                }
            },
            AstDebugTask::RecordValue(v) => match v {
                RecordValue::Expr(e) => {
                    f.write_str("Expr(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(e));
                }
                RecordValue::Optional(e) => {
                    f.write_str("Optional(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(e));
                }
                RecordValue::Delete(s) => {
                    f.write_str("Delete(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Span(s));
                }
            },
            AstDebugTask::RecordEntrySlice(mut it, first) => {
                if let Some(entry) = it.next() {
                    if !first {
                        f.write_str(", ")?;
                    }
                    stack.push(AstDebugTask::RecordEntrySlice(it, false));
                    stack.push(AstDebugTask::RecordEntry(entry));
                }
            }
            AstDebugTask::RecordEntry(entry) => {
                f.write_str("RecordEntry { key: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&entry.span));
                stack.push(AstDebugTask::Str(", span: "));
                stack.push(AstDebugTask::RecordValue(&entry.value));
                stack.push(AstDebugTask::Str(", value: "));
                stack.push(AstDebugTask::RecordKey(&entry.key));
            }
            AstDebugTask::PickleTag(tag) => match tag {
                PickleTag::Static(s) => {
                    f.write_str("Static(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Wtf8(s));
                }
                PickleTag::Computed(e) => {
                    f.write_str("Computed(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(e));
                }
            },
            AstDebugTask::CallArgSlice(mut it, first) => {
                if let Some(arg) = it.next() {
                    if !first {
                        f.write_str(", ")?;
                    }
                    stack.push(AstDebugTask::CallArgSlice(it, false));
                    stack.push(AstDebugTask::CallArg(arg));
                }
            }
            AstDebugTask::CallArg(arg) => match arg {
                CallArg::Positional(e) => {
                    f.write_str("Positional(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(e));
                }
                CallArg::OptionalPositional(e) => {
                    f.write_str("OptionalPositional(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(e));
                }
            },
            AstDebugTask::BlockResult(res) => {
                f.write_str("BlockResult { optional: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&res.span));
                stack.push(AstDebugTask::Str(", span: "));
                stack.push(AstDebugTask::Expr(&res.expr));
                stack.push(AstDebugTask::Str(", expr: "));
                stack.push(AstDebugTask::Bool(res.optional));
            }
            AstDebugTask::Expr(expr) => match expr {
                Expr::Literal { value, span } => {
                    f.write_str("Literal { value: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Value(value));
                }
                Expr::Void { span } => {
                    f.write_str("Void { span: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                }
                Expr::Var { name, span } => {
                    f.write_str("Var { name: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Wtf8(name));
                }
                Expr::Array { items, span } => {
                    f.write_str("Array { items: [")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str("], span: "));
                    stack.push(AstDebugTask::ArrayItemSlice(items.iter(), true));
                }
                Expr::Record { entries, span } => {
                    f.write_str("Record { entries: [")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str("], span: "));
                    stack.push(AstDebugTask::RecordEntrySlice(entries.iter(), true));
                }
                Expr::Pickle { tag, payload, span } => {
                    f.write_str("Pickle { tag: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(payload));
                    stack.push(AstDebugTask::Str(", payload: "));
                    stack.push(AstDebugTask::PickleTag(tag));
                }
                Expr::Unary { op, operand, span } => {
                    f.write_str("Unary { op: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(operand));
                    stack.push(AstDebugTask::Str(", operand: "));
                    stack.push(AstDebugTask::UnaryOp(*op));
                }
                Expr::Binary {
                    op,
                    left,
                    right,
                    span,
                } => {
                    f.write_str("Binary { op: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(right));
                    stack.push(AstDebugTask::Str(", right: "));
                    stack.push(AstDebugTask::Expr(left));
                    stack.push(AstDebugTask::Str(", left: "));
                    stack.push(AstDebugTask::BinaryOp(*op));
                }
                Expr::Get {
                    target,
                    name,
                    name_span,
                    span,
                } => {
                    f.write_str("Get { target: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Span(name_span));
                    stack.push(AstDebugTask::Str(", name_span: "));
                    stack.push(AstDebugTask::Wtf8(name));
                    stack.push(AstDebugTask::Str(", name: "));
                    stack.push(AstDebugTask::Expr(target));
                }
                Expr::MethodCall {
                    target,
                    name,
                    name_span,
                    args,
                    span,
                } => {
                    f.write_str("MethodCall { target: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str("], span: "));
                    stack.push(AstDebugTask::CallArgSlice(args.iter(), true));
                    stack.push(AstDebugTask::Str(", args: ["));
                    stack.push(AstDebugTask::Span(name_span));
                    stack.push(AstDebugTask::Str(", name_span: "));
                    stack.push(AstDebugTask::Wtf8(name));
                    stack.push(AstDebugTask::Str(", name: "));
                    stack.push(AstDebugTask::Expr(target));
                }
                Expr::Index { target, key, span } => {
                    f.write_str("Index { target: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(key));
                    stack.push(AstDebugTask::Str(", key: "));
                    stack.push(AstDebugTask::Expr(target));
                }
                Expr::Call { target, args, span } => {
                    f.write_str("Call { target: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str("], span: "));
                    stack.push(AstDebugTask::CallArgSlice(args.iter(), true));
                    stack.push(AstDebugTask::Str(", args: ["));
                    stack.push(AstDebugTask::Expr(target));
                }
                Expr::Block {
                    statements,
                    result,
                    span,
                } => {
                    f.write_str("Block { statements: [")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::OptBlockResult(result.as_ref()));
                    stack.push(AstDebugTask::Str("], result: "));
                    stack.push(AstDebugTask::StmtSlice(statements.iter(), true));
                }
                Expr::If {
                    test,
                    then_branch,
                    else_branch,
                    span,
                } => {
                    f.write_str("If { test: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::OptExpr(else_branch.as_deref()));
                    stack.push(AstDebugTask::Str(", else_branch: "));
                    stack.push(AstDebugTask::Expr(then_branch));
                    stack.push(AstDebugTask::Str(", then_branch: "));
                    stack.push(AstDebugTask::Expr(test));
                }
            },
        }
    }
    Ok(())
}

impl fmt::Debug for Program {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::Program(self))
    }
}

impl fmt::Debug for Statement {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::Stmt(self))
    }
}

impl fmt::Debug for ArrayItem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::ArrayItem(self))
    }
}

impl fmt::Debug for RecordKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::RecordKey(self))
    }
}

impl fmt::Debug for RecordValue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::RecordValue(self))
    }
}

impl fmt::Debug for RecordEntry {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::RecordEntry(self))
    }
}

impl fmt::Debug for PickleTag {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::PickleTag(self))
    }
}

impl fmt::Debug for CallArg {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::CallArg(self))
    }
}

impl fmt::Debug for BlockResult {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::BlockResult(self))
    }
}

impl fmt::Debug for Expr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::Expr(self))
    }
}

#[cfg(test)]
mod tests {
    use super::{BinaryOp, BlockResult, Expr, Statement};
    use flan_util::Span;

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

                // 1,000,000-deep `if / else if` chain.
                let mut if_chain = Expr::Void {
                    span: Span::default(),
                };
                for _ in 0..1_000_000 {
                    if_chain = Expr::If {
                        test: Box::new(Expr::Void {
                            span: Span::default(),
                        }),
                        then_branch: Box::new(Expr::Void {
                            span: Span::default(),
                        }),
                        else_branch: Some(Box::new(if_chain)),
                        span: Span::default(),
                    };
                }
                drop(if_chain);

                // 200,000-deep nested blocks.
                let mut blk = Expr::Void {
                    span: Span::default(),
                };
                for _ in 0..200_000 {
                    blk = Expr::Block {
                        statements: vec![Statement::Expr(Expr::Void {
                            span: Span::default(),
                        })],
                        result: Some(BlockResult {
                            optional: false,
                            expr: Box::new(blk),
                            span: Span::default(),
                        }),
                        span: Span::default(),
                    };
                }
                drop(blk);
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
