//! Abstract syntax tree types for the Flan programming language.

use std::mem;

use flan_data_model::Value;
use flan_util::{Span, Wtf8String};

/// A parsed Flan program (a block without braces, or a single expression for
/// `flan --eval` or single-expression REPL entries).
#[derive(Clone, Debug)]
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
#[derive(Clone, Debug)]
pub enum RecordKey {
    /// Static symbol key (`a:` or `"a":`), already validated at parse time.
    Static(Wtf8String),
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
    /// Span covering the entry from key start through value end.
    pub span: Span,
}

/// Tag of a computed pickle literal `#tag(...)`.
#[derive(Clone, Debug)]
pub enum PickleTag {
    /// Static tag symbol, already validated at parse time.
    Static(Wtf8String),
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
}
