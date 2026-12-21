//! Abstract syntax tree types for the Flan programming language.

use std::mem;

use flan_data_model::Value;
use flan_util::{Span, Wtf8String};

/// A single binding inside an `import { ... } from <source>` statement.
#[derive(Clone, Debug)]
pub struct ImportBinding {
    /// Key exported by the source (`key` in `key: name`, or `name` if unaliased).
    pub key: Wtf8String,
    /// Local binding name introduced into scope.
    pub name: Wtf8String,
    /// Span of the local binding name (or namespace reference).
    pub span: Span,
}

/// An `import` statement at the top of a program.
#[derive(Clone, Debug)]
pub struct ImportDecl {
    /// Source identifier (`<scheme>:<path>`, e.g. `core:tty` or `core:`).
    pub source: Wtf8String,
    /// Namespace name for `import <ns> from <source>`, or `None` for `{ ... }`.
    pub namespace: Option<Wtf8String>,
    /// Named bindings imported from the source (for namespace imports, the
    /// bindings referenced as `<ns>.<key>` across the program).
    pub bindings: Vec<ImportBinding>,
    /// Whole import statement span.
    pub span: Span,
}

/// A parsed Flan program (a block without braces, or a single expression for
/// `flan --eval` or single-expression REPL entries).
#[derive(Clone, Debug)]
pub struct Program {
    /// Optional source path carried on the root only (inner spans leave `path`
    /// unset and inherit it from here).
    pub path: Option<String>,
    /// Top-level `import` statements (including used namespace bindings).
    pub imports: Vec<ImportDecl>,
    /// Whether this program's body is a single standalone expression
    /// (`flan --eval '<expr>'`) rather than a block.
    pub is_single_expr: bool,
    /// Statements in evaluation order.
    pub statements: Vec<Statement>,
    /// Optional top-level `=>` result (or synthesized last-expression result
    /// in REPL mode).
    pub result: Option<BlockResult>,
}

/// Reference to a type/value guard name after `::`.
#[derive(Clone, Debug)]
pub struct GuardRef {
    /// Guard binding name.
    pub name: Wtf8String,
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
        key: Wtf8String,
    },
    /// Optional keyword parameter (`k: ?x`, `:?x`, or `k: x :: ?Guard`).
    OptionalKeyword {
        /// External keyword name.
        key: Wtf8String,
    },
    /// Keyword rest parameter (`...: kw`).
    KeywordRest,
}

/// One parameter declaration in a `fn` argument list.
#[derive(Clone, Debug)]
pub struct ParamDecl {
    /// Local binding name, or `None` for the `-` placeholder.
    pub name: Option<Wtf8String>,
    /// Parameter kind.
    pub kind: ParamKind,
    /// Optional type guard (`:: Guard`).
    pub guard: Option<GuardRef>,
    /// Whether marked `unused`.
    pub unused: bool,
    /// Parameter declaration span.
    pub span: Span,
}

/// A function definition (`fn [name](params...) [:: guard] { ... } | => expr`).
#[derive(Clone, Debug)]
pub struct FnDef {
    /// Optional function name.
    pub name: Option<Wtf8String>,
    /// Span of the function name, if present.
    pub name_span: Option<Span>,
    /// Declared parameters in source order.
    pub params: Vec<ParamDecl>,
    /// Optional result guard (`:: Guard`, `:: ?Guard`, `:: void`).
    pub result_guard: Option<ResultGuard>,
    /// Whether the body may produce `void` (`true` for block bodies and
    /// `=> ?expr`, `false` for `=> expr`).
    pub result_opt: bool,
    /// Whether marked `unused` (valid only on function statements).
    pub unused: bool,
    /// Body expression (a block, or an expression for `=>`).
    pub body: Box<Expr>,
    /// Whole function span.
    pub span: Span,
}

/// Catch binding in `try { ... } catch ([unused] name) { ... }`.
#[derive(Clone, Debug)]
pub struct CatchBinding {
    /// Caught error binding name.
    pub name: Wtf8String,
    /// Whether marked `unused`.
    pub unused: bool,
    /// Span of the binding name.
    pub span: Span,
}

/// A statement in a top-level program or a `{ ... }` block.
#[derive(Clone, Debug)]
pub enum Statement {
    /// `const name [:: Guard] = expr`, `const ?name = expr`, or `unused const ...`.
    Const {
        /// Bound name.
        name: Wtf8String,
        /// Span of the bound name.
        name_span: Span,
        /// Whether `?` allows `void`.
        optional: bool,
        /// Optional type guard (`:: Guard`).
        guard: Option<GuardRef>,
        /// Whether marked `unused`.
        unused: bool,
        /// Initializer expression.
        value: Expr,
        /// Whole statement span.
        span: Span,
    },
    /// `let name [:: Guard] = expr`, `let ?name [= expr]`, or `unused let ...`.
    Let {
        /// Bound name.
        name: Wtf8String,
        /// Span of the bound name.
        name_span: Span,
        /// Whether `?` allows `void`.
        optional: bool,
        /// Optional type guard (`:: Guard`).
        guard: Option<GuardRef>,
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
        /// Compound arithmetic or bitwise operator, if any.
        op: Option<CompoundOp>,
        /// Right-hand expression.
        value: Expr,
        /// Whole statement span.
        span: Span,
    },
    /// Function statement (`[unused] fn name(...) ...`), defining `name` in the
    /// enclosing block's mutually-recursive function group.
    Fn(FnDef),
    /// Expression statement.
    Expr(Expr),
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

/// Value of an indexed entry in a computed array literal (`[index: value]`).
#[derive(Clone, Debug)]
pub enum IndexedValue {
    /// Required element expression.
    Expr(Expr),
    /// Optional element `?operand` (omitted if `void`).
    Optional {
        /// Optional element expression.
        expr: Expr,
        /// Span from `?` through the end of the operand.
        span: Span,
    },
    /// `hole` (removes the element at `index`).
    Hole(Span),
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
    /// Spread element `...expr` (coerced `as Array` and concatenated).
    Spread {
        /// Spread operand expression.
        expr: Expr,
        /// Span from `...` through the end of the operand.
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
    /// Indexed entry `<index>: <value>` (must appear after positional items).
    Indexed {
        /// Index expression.
        index: Expr,
        /// Entry value (`expr`, `?expr`, or `hole`).
        value: Box<IndexedValue>,
        /// Whole indexed entry span.
        span: Span,
    },
}

impl ArrayItem {
    /// Returns the source span of this array item.
    pub fn span(&self) -> &Span {
        match self {
            Self::Element(e) => e.span(),
            Self::OptionalElement { span, .. }
            | Self::Spread { span, .. }
            | Self::LitHoles { span, .. }
            | Self::HoleRun { span, .. }
            | Self::Indexed { span, .. } => span,
        }
    }
}

/// Key of an entry in a computed record literal `{ ... }` or keyword argument.
#[derive(Clone, Debug)]
pub enum RecordKey {
    /// Static symbol key (`a:` or `"a":`), already validated at parse time.
    Static(Wtf8String),
    /// Computed parenthesized key `(expr):`.
    Computed(Box<Expr>),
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

/// One key-value entry in a computed record literal `{ ... }`.
#[derive(Clone, Debug)]
pub struct RecordEntry {
    /// Entry key.
    pub key: RecordKey,
    /// Entry value.
    pub value: RecordValue,
    /// Span covering the entry from key start through value end.
    pub span: Span,
}

/// One item in a computed record literal `{ ... }`.
#[derive(Clone, Debug)]
pub enum RecordItem {
    /// Key-value or `delete` entry.
    Entry(Box<RecordEntry>),
    /// Record spread `...expr` (coerced `as Record` and overlaid).
    Spread {
        /// Spread operand expression.
        expr: Box<Expr>,
        /// Span from `...` through the end of the operand.
        span: Span,
    },
}

impl RecordItem {
    /// Returns the source span of this record item.
    pub fn span(&self) -> &Span {
        match self {
            Self::Entry(e) => &e.span,
            Self::Spread { span, .. } => span,
        }
    }
}

/// Tag of a computed pickle literal `#tag(...)`.
#[derive(Clone, Debug)]
pub enum PickleTag {
    /// Static tag symbol, already validated at parse time.
    Static(Wtf8String),
    /// Computed parenthesized tag `#(expr)(...)`.
    Computed(Box<Expr>),
}

/// Name of a message literal `#.name(...)` or `#.(expr)(...)`.
#[derive(Clone, Debug)]
pub enum MessageName {
    /// Static member name (`#.foo(...)` or `#."foo"(...)`).
    Static {
        /// Message name.
        name: Wtf8String,
        /// Span of the name token.
        span: Span,
    },
    /// Computed parenthesized name `#.(expr)(...)`.
    Computed(Box<Expr>),
}

/// Value of a keyword argument (`k: v` or `k: ?v`).
#[derive(Clone, Debug)]
pub enum KeywordArgValue {
    /// Required value expression.
    Expr(Expr),
    /// Optional value `?operand` (omitted if `void`).
    Optional {
        /// Optional operand expression.
        expr: Expr,
        /// Span from `?` through the end of the operand.
        span: Span,
    },
}

/// One argument in a method call, function call, message literal, or hole.
#[derive(Clone, Debug)]
pub enum CallArg {
    /// Positional required argument.
    Positional(Expr),
    /// Optional positional argument `?operand`.
    OptionalPositional {
        /// Optional operand expression.
        expr: Expr,
        /// Span from `?` through the end of the operand.
        span: Span,
    },
    /// Positional spread argument `...expr`.
    Spread {
        /// Spread operand expression.
        expr: Expr,
        /// Span from `...` through the end of the operand.
        span: Span,
    },
    /// Keyword argument `k: v`, `:k`, `:?k`, or `(expr): v`.
    Keyword {
        /// Keyword key (static or computed).
        key: RecordKey,
        /// Span of the keyword key.
        key_span: Span,
        /// Keyword value (required or optional).
        value: Box<KeywordArgValue>,
        /// Whole keyword argument span.
        span: Span,
    },
    /// Keyword spread argument `...: expr`.
    KeywordSpread {
        /// Spread operand expression.
        expr: Expr,
        /// Span from `...:` through the end of the operand.
        span: Span,
    },
}

/// One interpolation hole in a template string (`` `...${expr}...` ``).
#[derive(Clone, Debug)]
pub struct TemplateHole {
    /// Hole value expression.
    pub value: Expr,
    /// Whether `?` allows `void`.
    pub optional: bool,
    /// Optional directive name (e.g. `quote`, `fval1`, `debug`).
    pub directive: Option<Wtf8String>,
    /// Optional keyword arguments inside the hole.
    pub keywords: Vec<CallArg>,
    /// Span from the hole's `$` marker through its `}`.
    pub span: Span,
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
    /// A variable reference (`x`, `#ident("x")`, or `breaker foo`).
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
        /// Record items (entries and spreads) in source order.
        entries: Vec<RecordItem>,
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
    /// A template literal `` `...${...}...` ``.
    Template {
        /// Raw literal text pieces (always `holes.len() + 1`).
        pieces: Vec<Wtf8String>,
        /// Interpolation holes.
        holes: Vec<TemplateHole>,
        /// Whole template span.
        span: Span,
    },
    /// A message literal `#.name(args...)` or `#.(expr)(args...)`.
    MessageLiteral {
        /// Message name (static or computed).
        name: MessageName,
        /// Positional and keyword arguments.
        args: Vec<CallArg>,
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
    /// A slice access `target[start..end]` or `target[start..!end]`.
    Slice {
        /// Receiver expression.
        target: Box<Expr>,
        /// Start expression (`None` means `0`).
        start: Option<Box<Expr>>,
        /// End expression (`None` means through end of receiver).
        end: Option<Box<Expr>>,
        /// `true` for `..!` (exclusive), `false` for `..` (inclusive).
        exclusive: bool,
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
    /// Message application `target(*message)`.
    ApplyMessage {
        /// Receiver expression.
        target: Box<Expr>,
        /// Message expression.
        message: Box<Expr>,
        /// Whole expression span.
        span: Span,
    },
    /// A `{ ... }` block expression (optionally named with a breaker).
    Block {
        /// Optional breaker binding name (e.g. `"break foo"`, `"break break"`,
        /// `"break continue"`, `"break return"`).
        breaker: Option<Wtf8String>,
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
    /// An infinite loop expression (used as the desugaring of `while`).
    Loop {
        /// Loop body evaluated repeatedly until broken out of.
        body: Box<Expr>,
        /// Whole loop span.
        span: Span,
    },
    /// A `try { ... } [catch [(e)] { ... }] [finally { ... }]` expression.
    Try {
        /// Body block.
        body: Box<Expr>,
        /// Optional catch variable binding.
        catch_binding: Option<CatchBinding>,
        /// Optional catch handler block.
        handler: Option<Box<Expr>>,
        /// Optional finally block.
        finally_block: Option<Box<Expr>>,
        /// Whole `try` span.
        span: Span,
    },
    /// A `throw expr` or `throw { problem, cause: c, stack: s }` expression.
    Throw {
        /// Problem pickle or `Error` expression.
        problem: Box<Expr>,
        /// `Some(keywords)` for braced `throw { ... }`, `None` for unbraced.
        keywords: Option<Vec<CallArg>>,
        /// Whole `throw` span.
        span: Span,
    },
    /// A function expression `fn [name](params...) ...`.
    Fn(FnDef),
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
            | Self::Template { span, .. }
            | Self::MessageLiteral { span, .. }
            | Self::Unary { span, .. }
            | Self::Binary { span, .. }
            | Self::VoidWrangler { span, .. }
            | Self::IsPresent { span, .. }
            | Self::Get { span, .. }
            | Self::MethodCall { span, .. }
            | Self::Index { span, .. }
            | Self::Slice { span, .. }
            | Self::Call { span, .. }
            | Self::ApplyMessage { span, .. }
            | Self::Block { span, .. }
            | Self::If { span, .. }
            | Self::Loop { span, .. }
            | Self::Try { span, .. }
            | Self::Throw { span, .. } => span,
            Self::Fn(def) => &def.span,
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
            | Self::Template { span, .. }
            | Self::MessageLiteral { span, .. }
            | Self::Unary { span, .. }
            | Self::Binary { span, .. }
            | Self::VoidWrangler { span, .. }
            | Self::IsPresent { span, .. }
            | Self::Get { span, .. }
            | Self::MethodCall { span, .. }
            | Self::Index { span, .. }
            | Self::Slice { span, .. }
            | Self::Call { span, .. }
            | Self::ApplyMessage { span, .. }
            | Self::Block { span, .. }
            | Self::If { span, .. }
            | Self::Loop { span, .. }
            | Self::Try { span, .. }
            | Self::Throw { span, .. } => *span = new_span,
            Self::Fn(def) => def.span = new_span,
        }
    }
}

fn dummy_expr() -> Expr {
    Expr::Void {
        span: Span::default(),
    }
}

fn take_call_args_children(args: &mut Vec<CallArg>, stack: &mut Vec<Expr>) {
    for arg in mem::take(args) {
        match arg {
            CallArg::Positional(e)
            | CallArg::OptionalPositional { expr: e, .. }
            | CallArg::Spread { expr: e, .. }
            | CallArg::KeywordSpread { expr: e, .. } => stack.push(e),
            CallArg::Keyword { key, value, .. } => {
                if let RecordKey::Computed(k) = key {
                    stack.push(*k);
                }
                match *value {
                    KeywordArgValue::Expr(e) | KeywordArgValue::Optional { expr: e, .. } => {
                        stack.push(e);
                    }
                }
            }
        }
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
        Statement::Fn(def) => {
            stack.push(mem::replace(def.body.as_mut(), dummy_expr()));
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
                    ArrayItem::Element(e)
                    | ArrayItem::OptionalElement { expr: e, .. }
                    | ArrayItem::Spread { expr: e, .. } => stack.push(e),
                    ArrayItem::HoleRun { count: e, .. } => stack.push(e),
                    ArrayItem::LitHoles { .. } => {}
                    ArrayItem::Indexed { index, value, .. } => {
                        stack.push(index);
                        match *value {
                            IndexedValue::Expr(e) | IndexedValue::Optional { expr: e, .. } => {
                                stack.push(e);
                            }
                            IndexedValue::Hole(_) => {}
                        }
                    }
                }
            }
        }
        Expr::Record { entries, .. } => {
            for item in mem::take(entries) {
                match item {
                    RecordItem::Entry(entry) => {
                        if let RecordKey::Computed(e) = entry.key {
                            stack.push(*e);
                        }
                        match entry.value {
                            RecordValue::Expr(e) | RecordValue::Optional(e) => stack.push(e),
                            RecordValue::Delete(_) => {}
                        }
                    }
                    RecordItem::Spread { expr, .. } => stack.push(*expr),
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
        Expr::Template { holes, .. } => {
            for mut hole in mem::take(holes) {
                stack.push(hole.value);
                take_call_args_children(&mut hole.keywords, stack);
            }
        }
        Expr::MessageLiteral { name, args, .. } => {
            if let MessageName::Computed(e) = mem::replace(
                name,
                MessageName::Static {
                    name: Wtf8String::default(),
                    span: Span::default(),
                },
            ) {
                stack.push(*e);
            }
            take_call_args_children(args, stack);
        }
        Expr::Unary { operand, .. } => {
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
        Expr::IsPresent { expr, .. } => {
            stack.push(mem::replace(expr.as_mut(), dummy_expr()));
        }
        Expr::Get { target, .. } => {
            stack.push(mem::replace(target.as_mut(), dummy_expr()));
        }
        Expr::MethodCall { target, args, .. } | Expr::Call { target, args, .. } => {
            stack.push(mem::replace(target.as_mut(), dummy_expr()));
            take_call_args_children(args, stack);
        }
        Expr::Index { target, key, .. } => {
            stack.push(mem::replace(target.as_mut(), dummy_expr()));
            stack.push(mem::replace(key.as_mut(), dummy_expr()));
        }
        Expr::Slice {
            target, start, end, ..
        } => {
            stack.push(mem::replace(target.as_mut(), dummy_expr()));
            if let Some(s) = start.take() {
                stack.push(*s);
            }
            if let Some(e) = end.take() {
                stack.push(*e);
            }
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
        Expr::Try {
            body,
            handler,
            finally_block,
            ..
        } => {
            stack.push(mem::replace(body.as_mut(), dummy_expr()));
            if let Some(h) = handler.take() {
                stack.push(*h);
            }
            if let Some(f) = finally_block.take() {
                stack.push(*f);
            }
        }
        Expr::Throw {
            problem, keywords, ..
        } => {
            stack.push(mem::replace(problem.as_mut(), dummy_expr()));
            if let Some(mut kws) = keywords.take() {
                take_call_args_children(&mut kws, stack);
            }
        }
        Expr::Fn(def) => {
            stack.push(mem::replace(def.body.as_mut(), dummy_expr()));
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
                        breaker: None,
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
