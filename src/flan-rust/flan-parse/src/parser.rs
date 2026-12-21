//! Streaming iterative Flan parser, based on the JS reference's
//! `BaseValueParser`, `LanguageValueParser`, `LanguageParser`, `FlanParser`,
//! and `ReservedWords`.
//!
//! All expression, statement, block, `if`, call, index, and compound-literal
//! parsing runs on an explicit heap frame stack (`Vec<ParseFrame>`) with zero
//! call-stack recursion, so deeply nested inputs cannot stack-overflow even on
//! a 1 MiB debug stack. Compound value literals (`[...]`, `{...}`, `#Tag [...]`,
//! `#Tag {...}`) enforce [`flan_fval1::MAX_DEPTH`] (512) per the manual.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;

use flan_ast::{
    ArrayItem, BinaryOp, BlockResult, CallArg, CatchBinding, CompoundOp, Expr, FnDef, GuardRef,
    ImportBinding, ImportDecl, IndexedValue, KeywordArgValue, MessageName, ParamDecl, ParamKind,
    PickleTag, Program, RecordEntry, RecordItem, RecordKey, RecordValue, ResultGuard, Statement,
    TemplateHole, UnaryOp,
};
use flan_data_model::{
    FabricArrayBuilder, FabricRecord, MAX_ARRAY_LENGTH, MAX_SYMBOL_LENGTH, RuntimeError, Value,
};
use flan_fval1::internal::{
    NumberValue, TagKind, is_word_byte, parse_base64_form_broad_with, parse_broad_tag,
    parse_hex_form_broad_with, value_from_number_token, word_form_ahead,
};
use flan_fval1::{MAX_DEPTH, SyntaxError, SyntaxLocation};
use flan_util::{
    Span, Wtf8Buf, Wtf8String, content_of_wtf8, is_identifier, is_unquoted_key, visible_of,
};
use num_bigint::{BigInt, Sign};

use crate::check::{BindingKind, ScopeBindings};
use crate::lexer::{
    FlanToken, FlanTokenKind, LineModeState, StatementLexer, TemplateOpener, TemplateState,
};

/// Parsing mode selecting how top-level statements and results are interpreted.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ParseMode {
    /// A file or stdin program (`flan <path>` / `flan -`): block without braces.
    Program,
    /// `flan --eval '<src>'`: single expression if one expression with no `;`
    /// and no `=>`, otherwise a block without braces.
    Eval,
    /// Interactive REPL entry: implicit `x = expr` -> `let x = expr` for
    /// undeclared top-level names, and last expression statement promoted to
    /// an optional result.
    Repl,
}

/// Error returned by parsing or static scope checking.
#[derive(Clone, Debug)]
pub enum ParseError {
    /// A Flan syntax or static-check error (`FlanSyntaxError`).
    Syntax(Box<SyntaxError>),
    /// A compile-time runtime error such as `UnboundVariable`.
    Runtime(RuntimeError),
    /// A recognized Flan language feature outside the currently implemented
    /// subset.
    Unsupported(String),
}

impl ParseError {
    /// Formats the error with its source location resolved against `text`.
    pub fn format_with_source(&self, text: Option<&str>, default_path: Option<&str>) -> String {
        match self {
            Self::Syntax(e) => e.to_string(),
            Self::Runtime(e) => flan_fval1::format_runtime_error(e, text, default_path),
            Self::Unsupported(msg) => msg.clone(),
        }
    }

    /// Returns whether this error ends the run (limit exceeded).
    pub fn ends_run(&self) -> bool {
        match self {
            Self::Syntax(e) => e.ends_run,
            Self::Runtime(e) => e.ends_run(),
            Self::Unsupported(_) => false,
        }
    }
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Syntax(e) => fmt::Display::fmt(e, f),
            Self::Runtime(e) => f.write_str(&flan_fval1::format_runtime_error(e, None, None)),
            Self::Unsupported(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for ParseError {}

impl From<SyntaxError> for ParseError {
    fn from(e: SyntaxError) -> Self {
        Self::Syntax(Box::new(e))
    }
}

/// Reserved words (`ReservedWords.WORDS`).
pub(crate) const RESERVED_WORDS: &[&str] = &[
    "true",
    "false",
    "null",
    "undefined",
    "infinity",
    "nan",
    "void",
    "hole",
    "delete",
    "import",
    "export",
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

/// Returns `true` if `word` is a reserved word (`ReservedWords.has`).
pub(crate) fn is_reserved_word(word: &str) -> bool {
    RESERVED_WORDS.contains(&word)
}

/// Formats a variable name as Flan source (`VarRef.referenceTextOf`).
pub fn reference_text_of(name: &Wtf8String) -> String {
    if let Some(s) = name.as_str() {
        if is_identifier(s) && !is_reserved_word(s) {
            return s.to_string();
        }
        if let Some(rest) = s.strip_prefix("break ")
            && is_identifier(rest)
            && !is_reserved_word(rest)
        {
            return format!("breaker {rest}");
        }
    }
    format!("#ident(\"{}\")", content_of_wtf8(name))
}

/// Parses `source` in `mode` with the given `prelude` and `prior_bindings`,
/// returning an AST [`Program`].
///
/// `prelude` supplies top-level prelude declarations (`UniversalPrelude`
/// classes, `intrinsics`, and in `--eval`/REPL modes, `CommandLinePrelude`
/// namespaces). `prior_bindings` supplies previously declared bindings in a
/// persistent REPL session. Host grants (`stdout`, `stderr`, etc.) and the
/// automatic REPL `_` binding are NOT included here; they are passed to
/// [`crate::check_program`].
pub fn parse_program(
    source: &str,
    path: Option<&str>,
    mode: ParseMode,
    prelude: &ScopeBindings,
    prior_bindings: &ScopeBindings,
) -> Result<Program, ParseError> {
    let mut parser = Parser::new(source, path, mode, prelude, prior_bindings);
    let body = parser.parse_root()?;
    let imports = parser.collect_imports();

    let (is_single_expr, statements, result) = match mode {
        ParseMode::Program => (false, body.statements, body.result),
        ParseMode::Eval => {
            if body.result.is_none()
                && !body.separated
                && body.statements.len() == 1
                && matches!(body.statements.first(), Some(Statement::Expr(_)))
            {
                (true, body.statements, None)
            } else {
                (false, body.statements, body.result)
            }
        }
        ParseMode::Repl => {
            if body.result.is_none() && !body.statements.is_empty() {
                if matches!(body.statements.last(), Some(Statement::Expr(_))) {
                    if body.statements.len() == 1 {
                        (true, body.statements, None)
                    } else {
                        let mut stmts = body.statements;
                        let Some(Statement::Expr(ref mut last_expr_slot)) = stmts.pop() else {
                            unreachable!();
                        };
                        let last_expr = std::mem::replace(
                            last_expr_slot,
                            Expr::Void {
                                span: Span::default(),
                            },
                        );
                        let span = last_expr.span().clone();
                        let res = BlockResult {
                            optional: true,
                            expr: Box::new(last_expr),
                            span,
                        };
                        (false, stmts, Some(res))
                    }
                } else {
                    (false, body.statements, None)
                }
            } else {
                (false, body.statements, body.result)
            }
        }
    };

    Ok(Program {
        path: path.map(str::to_string),
        imports,
        is_single_expr,
        statements,
        result,
    })
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum DeclKind {
    Const,
    Let,
    LetOpt,
    Function,
    Argument,
    Catch,
    Import,
    Namespace,
}

impl DeclKind {
    fn from_binding_kind(kind: &BindingKind) -> Option<Self> {
        match kind {
            BindingKind::Prelude => Some(Self::Import),
            BindingKind::Namespace { .. } => Some(Self::Namespace),
            BindingKind::Const => Some(Self::Const),
            BindingKind::Let { optional: false } => Some(Self::Let),
            BindingKind::Let { optional: true } => Some(Self::LetOpt),
            BindingKind::Function => Some(Self::Function),
            BindingKind::Grant => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum BinderKind {
    Declaration,
    Argument,
    RestArgument,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ResultGuardKind {
    Guard,
    Optional,
    Void,
}

#[derive(Clone, Copy, Debug)]
struct ReturnContext {
    used: bool,
    result_kind: Option<ResultGuardKind>,
}

struct ParsedBody {
    statements: Vec<Statement>,
    result: Option<BlockResult>,
    separated: bool,
}

struct ParsedExpr {
    expr: Expr,
    bare_form: Option<(&'static str, usize)>,
}

struct ParsedOperand {
    expr: Expr,
    start: usize,
    end: usize,
    operator: Option<String>,
    prefix_op: Option<&'static str>,
    bare_form: Option<(&'static str, usize)>,
    signed: bool,
}

struct GivenPrimary {
    expr: Expr,
    start: usize,
    prefix_op: Option<&'static str>,
    bare_form: Option<(&'static str, usize)>,
    signed: bool,
}

struct PrimaryResult {
    expr: Expr,
    prefix_op: Option<&'static str>,
    bare_form: Option<(&'static str, usize)>,
}

impl PrimaryResult {
    fn plain(expr: Expr) -> Self {
        Self {
            expr,
            prefix_op: None,
            bare_form: None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ValuePosition {
    Element,
    RecordValue,
    HoleCount,
}

impl ValuePosition {
    const fn closer(self) -> &'static str {
        match self {
            Self::RecordValue => "}",
            Self::Element | Self::HoleCount => "]",
        }
    }
}

type KeywordParamDecl = (Wtf8String, Option<Wtf8String>, Option<FlanToken>, usize);

enum ArrayEntry {
    LitValue(Value, Span),
    LitHoles(usize, Span),
    Expr(Box<ArrayItem>),
}

enum RecEntryVal {
    Lit(Value, Span),
    Computed(RecordValue),
}

enum RecEntry {
    Entry {
        key: RecordKey,
        key_pos: usize,
        val: RecEntryVal,
        span: Span,
    },
    Spread {
        expr: Expr,
        span: Span,
    },
}

enum ValueItem {
    Lit(Value),
    Expr { expr: Expr, parenthesized: bool },
    Optional(Expr),
    Spread { expr: Expr, span: Span },
}

enum Task {
    BlockBody {
        closer: Option<&'static str>,
        no_result: bool,
    },
    Expr {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        given: Option<GivenPrimary>,
    },
    Operand {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        given: Option<GivenPrimary>,
    },
    Primary {
        token: FlanToken,
        closer: Option<&'static str>,
        in_list: bool,
        comma_ends: bool,
    },
    Value {
        token: FlanToken,
        position: Option<ValuePosition>,
        parent_depth: usize,
    },
    ArgList {
        closer: &'static str,
    },
}

enum Ret {
    Body(ParsedBody),
    Expr(ParsedExpr),
    Operand(ParsedOperand),
    Primary(PrimaryResult),
    Value(ValueItem),
    ArgList(Vec<(CallArg, Span)>),
}

enum Step {
    Call(Task),
    Done(Ret),
}

enum BlockPending {
    Result {
        arrow_pos: usize,
        opt: bool,
    },
    Decl {
        is_let: bool,
        optional: bool,
        guard: Option<GuardRef>,
        name: Wtf8String,
        name_span: Span,
        keyword_pos: usize,
        marked_unused: Option<usize>,
    },
    ReplImplicitLet {
        name: Wtf8String,
        name_span: Span,
        first_pos: usize,
        marked_unused: Option<usize>,
    },
    Assign {
        name: Wtf8String,
        name_span: Span,
        first_pos: usize,
        op: Option<CompoundOp>,
        optional_span: Option<Span>,
        marked_unused: Option<usize>,
    },
    ExprStmtPrimary {
        first_pos: usize,
        first_was_paren: bool,
        signed: bool,
        marked_unused: Option<usize>,
    },
    ExprStmtDone {
        outer_stmt_nesting: Option<usize>,
        marked_unused: Option<usize>,
    },
}

enum IfState {
    Test {
        open_paren_pos: usize,
    },
    Then {
        test: Box<Expr>,
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
    Else {
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
}

enum WhileState {
    Cond {
        open_paren_pos: usize,
    },
    Body {
        cond: Box<Expr>,
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
}

enum TryState {
    Body {
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
    Catch {
        body: Box<Expr>,
        catch_binding: Option<CatchBinding>,
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
    Finally {
        body: Box<Expr>,
        catch_binding: Option<CatchBinding>,
        handler: Option<Box<Expr>>,
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
}

enum FnBodyState {
    Block {
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
    Arrow {
        result_opt: bool,
    },
}

enum CallKind {
    Call,
    Method { name: Wtf8String, name_span: Span },
}

enum PostfixPending {
    Index,
    SliceEnd {
        start_expr: Option<Box<Expr>>,
        exclusive: bool,
    },
    CallArgs {
        call_kind: CallKind,
    },
    ApplyMessage {
        star_pos: usize,
    },
}

enum ArgPending {
    Positional {
        arg_start: usize,
    },
    OptionalPositional {
        mark_pos: usize,
    },
    Spread {
        spread_pos: usize,
    },
    KeywordSpread {
        spread_pos: usize,
    },
    KeywordVal {
        key: RecordKey,
        key_span: Span,
        key_start: usize,
        is_opt: bool,
        opt_pos: usize,
    },
    ParenOrComputedKey {
        open_pos: usize,
        arg_start: usize,
    },
}

enum MessageLitState {
    ComputedName { open_paren_pos: usize },
    Args { name: MessageName },
}

enum NewState {
    ClassParen { open_paren_pos: usize },
    Args { target: Box<Expr> },
}

enum ArrayState {
    Item {
        item_start: usize,
    },
    Continued,
    HoleCount {
        entry_start: usize,
    },
    IndexedValue {
        entry_start: usize,
        index: Box<Expr>,
        is_opt: bool,
        opt_pos: usize,
    },
}

enum RecordState {
    ComputedKey {
        key_pos: usize,
        open_paren_pos: usize,
    },
    Val {
        key: RecordKey,
        key_pos: usize,
        val_start: usize,
    },
    Continued {
        key: RecordKey,
        key_pos: usize,
    },
    Spread {
        spread_pos: usize,
    },
}

enum PickleState {
    ComputedTag {
        open_paren_pos: usize,
    },
    BracketPayload {
        tag: PickleTag,
        has_expr: bool,
    },
    ParenPayload {
        tag: PickleTag,
        has_expr: bool,
        open_paren_pos: usize,
    },
}

enum ParseFrame {
    BlockBody {
        closer: Option<&'static str>,
        no_result: bool,
        at_top: bool,
        statements: Vec<Statement>,
        separated: bool,
        pending: BlockPending,
    },
    Paren {
        open_pos: usize,
    },
    BlockExpr {
        open_pos: usize,
        saved_line_mode: LineModeState,
    },
    NamedBlock {
        kw_pos: usize,
        open_pos: usize,
        plain_name: Wtf8String,
        saved_line_mode: LineModeState,
    },
    While {
        in_list: bool,
        kw_pos: usize,
        state: WhileState,
    },
    Try {
        in_list: bool,
        kw_pos: usize,
        state: TryState,
    },
    ThrowExpr {
        kw_pos: usize,
    },
    ThrowBraced {
        kw_pos: usize,
        saved_line_mode: LineModeState,
    },
    EscapeValue {
        kw_pos: usize,
        kw_word: &'static str,
        target_name: Wtf8String,
        target_span: Span,
        is_opt: bool,
        opt_pos: usize,
    },
    FnBody {
        in_list: bool,
        kw_pos: usize,
        name: Option<Wtf8String>,
        name_span: Option<Span>,
        params: Vec<ParamDecl>,
        result_guard: Option<ResultGuard>,
        state: FnBodyState,
    },
    Template {
        start_pos: usize,
        state: TemplateState,
        pieces: Vec<String>,
        holes: Vec<TemplateHole>,
        hole_start: usize,
        hole_directive: Option<Wtf8String>,
        saved_line_mode: LineModeState,
    },
    MessageLiteral {
        hash_pos: usize,
        state: MessageLitState,
    },
    NewExpr {
        kw_pos: usize,
        state: NewState,
    },
    ArgList {
        closer: &'static str,
        args: Vec<(CallArg, Span)>,
        seen_keys: HashSet<Wtf8String>,
        had_keyword: bool,
        pending: ArgPending,
    },
    Prefix {
        ops: Vec<FlanToken>,
    },
    If {
        in_list: bool,
        first_pos: usize,
        kw_pos: usize,
        branches: Vec<(usize, Expr, Expr)>,
        state: IfState,
    },
    ConditionalThen {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        test_start: usize,
        test: Expr,
    },
    ConditionalElse {
        test_start: usize,
        test: Box<Expr>,
        then_branch: Box<Expr>,
    },
    ValueToPrimary {
        start: usize,
    },
    OperandFromPrimary {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        start: usize,
        signed: bool,
    },
    OperandPostfix {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        start: usize,
        signed: bool,
        node: Expr,
        pending: PostfixPending,
    },
    ExprFirst {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
    },
    ExprVoidWrangler {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        start: usize,
        operands: Vec<Expr>,
    },
    ExprLogical {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        first_op: String,
        operands: Vec<(Expr, usize, usize)>,
        ops: Vec<String>,
    },
    ExprLeveled {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        first_op: String,
        cluster: OpCluster,
        operands: Vec<(Expr, usize, usize, bool)>,
        ops: Vec<String>,
        op_positions: Vec<usize>,
    },
    MarkedResult {
        in_list: bool,
    },
    MarkedOperand {
        closer: &'static str,
        comma_ends: bool,
    },
    ValueArray {
        depth: usize,
        open_pos: usize,
        items: Vec<ArrayEntry>,
        length: usize,
        has_expr: bool,
        state: ArrayState,
    },
    ValueRecord {
        depth: usize,
        open_pos: usize,
        entries: Vec<RecEntry>,
        has_expr: bool,
        state: RecordState,
    },
    ValuePickle {
        depth: usize,
        open_pos: usize,
        state: PickleState,
    },
    ValueParenEntry,
    ValueExprEntry,
    ValueOptionalEntry,
    ValueSpreadEntry {
        spread_pos: usize,
    },
    ValueBlockEntry {
        open_pos: usize,
        saved_line_mode: LineModeState,
        closer: &'static str,
    },
}

struct NamespaceRecord {
    source: Wtf8String,
    is_prelude: bool,
    bindings: Vec<ImportBinding>,
}

struct Parser<'a> {
    lexer: StatementLexer<'a>,
    /// Precomputed byte-offset -> code-point-offset table for non-ASCII source
    /// texts (`None` when the entire source is ASCII, where byte == cp).
    cp_offsets: Option<Vec<usize>>,
    mode: ParseMode,
    prelude_declared: Vec<(Wtf8String, DeclKind)>,
    declared: HashMap<Wtf8String, DeclKind>,
    outer_scopes: Vec<HashMap<Wtf8String, DeclKind>>,
    imports_open: bool,
    imports: Vec<ImportDecl>,
    namespaces: HashMap<Wtf8String, NamespaceRecord>,
    namespace_order: Vec<Wtf8String>,
    block_names: Vec<Wtf8String>,
    return_uses: Vec<ReturnContext>,
    nesting: usize,
    statement_nesting: Option<usize>,
}

impl<'a> Parser<'a> {
    fn new(
        source: &'a str,
        path: Option<&'a str>,
        mode: ParseMode,
        prelude: &ScopeBindings,
        prior_bindings: &ScopeBindings,
    ) -> Self {
        let cp_offsets = if source.is_ascii() {
            None
        } else {
            let mut tbl = vec![0usize; source.len() + 1];
            let mut cp = 0usize;
            for (b, ch) in source.char_indices() {
                let next_b = b + ch.len_utf8();
                for slot in &mut tbl[b..next_b] {
                    *slot = cp;
                }
                cp += 1;
            }
            tbl[source.len()] = cp;
            Some(tbl)
        };
        let mut prelude_declared = Vec::new();
        let mut seen = HashSet::new();
        let mut namespaces = HashMap::new();
        let mut namespace_order = Vec::new();
        for (name, info) in prelude {
            if let Some(dk) = DeclKind::from_binding_kind(&info.kind) {
                seen.insert(name.clone());
                prelude_declared.push((name.clone(), dk));
                if let BindingKind::Namespace { source } = &info.kind {
                    namespace_order.push(name.clone());
                    namespaces.insert(
                        name.clone(),
                        NamespaceRecord {
                            source: source.clone(),
                            is_prelude: true,
                            bindings: Vec::new(),
                        },
                    );
                }
            }
        }
        if mode == ParseMode::Repl {
            for (name, info) in prior_bindings {
                if !seen.contains(name)
                    && let Some(dk) = DeclKind::from_binding_kind(&info.kind)
                {
                    seen.insert(name.clone());
                    prelude_declared.push((name.clone(), dk));
                    if let BindingKind::Namespace { source } = &info.kind {
                        namespace_order.push(name.clone());
                        namespaces.insert(
                            name.clone(),
                            NamespaceRecord {
                                source: source.clone(),
                                is_prelude: true,
                                bindings: Vec::new(),
                            },
                        );
                    }
                }
            }
        }
        Self {
            lexer: StatementLexer::new(source, path),
            cp_offsets,
            mode,
            prelude_declared,
            declared: HashMap::new(),
            outer_scopes: Vec::new(),
            imports_open: true,
            imports: Vec::new(),
            namespaces,
            namespace_order,
            block_names: Vec::new(),
            return_uses: Vec::new(),
            nesting: 0,
            statement_nesting: None,
        }
    }

    fn collect_imports(mut self) -> Vec<ImportDecl> {
        let mut result = Vec::new();
        // Prelude namespace imports that were actually referenced come first.
        for ns in &self.namespace_order {
            if let Some(rec) = self.namespaces.get(ns)
                && rec.is_prelude
                && !rec.bindings.is_empty()
            {
                result.push(ImportDecl {
                    source: rec.source.clone(),
                    namespace: Some(ns.clone()),
                    bindings: rec.bindings.clone(),
                    span: Span::default(),
                });
            }
        }
        // Program's own imports, filling in namespace bindings.
        for mut decl in self.imports.drain(..) {
            if let Some(ref ns) = decl.namespace
                && let Some(rec) = self.namespaces.get(ns)
            {
                decl.bindings = rec.bindings.clone();
            }
            result.push(decl);
        }
        result
    }

    #[inline]
    fn src(&self) -> &'a str {
        self.lexer.src()
    }

    #[inline]
    fn byte_to_cp(&self, byte_offset: usize) -> usize {
        match &self.cp_offsets {
            None => byte_offset,
            Some(tbl) => tbl[byte_offset.min(tbl.len() - 1)],
        }
    }

    #[inline]
    fn span_of(&self, start: usize, end: usize) -> Span {
        let s = self.byte_to_cp(start);
        let e = self.byte_to_cp(end);
        Span {
            path: None,
            start: Some(s),
            length: Some(e.saturating_sub(s)),
        }
    }

    #[inline]
    fn span_from(&self, start: usize) -> Span {
        self.span_of(start, self.lexer.last_token_end())
    }

    #[cold]
    fn loc(&self, offset: usize) -> SyntaxLocation {
        self.lexer.location_at(offset)
    }

    #[cold]
    fn syn(&self, err: SyntaxError) -> ParseError {
        ParseError::Syntax(Box::new(err))
    }

    #[cold]
    fn syn_msg(&self, offset: usize, msg: impl Into<String>) -> ParseError {
        self.syn(SyntaxError::new(msg, self.loc(offset)))
    }

    fn syn_msg_cp(&self, cp_offset: usize, msg: impl Into<String>) -> ParseError {
        let byte_offset = match &self.cp_offsets {
            None => cp_offset.min(self.src().len()),
            Some(tbl) => tbl
                .iter()
                .position(|&cp| cp >= cp_offset)
                .unwrap_or(self.src().len()),
        };
        self.syn_msg(byte_offset, msg)
    }

    #[cold]
    fn mismatch(&self, token: &FlanToken, what: &str) -> ParseError {
        match token.kind {
            FlanTokenKind::End => self.syn(SyntaxError::expected(what, self.loc(token.pos))),
            _ => self.syn(SyntaxError::unexpected_token(
                token.text(self.src()),
                what,
                self.loc(token.pos),
            )),
        }
    }

    fn expect_punct(&mut self, p: &str, what: Option<&str>) -> Result<FlanToken, ParseError> {
        let tok = self.lexer.next_token()?;
        if !tok.is_punct(p) {
            let expected = match what {
                Some(w) => w.to_string(),
                None => format!("`{p}`"),
            };
            return Err(self.mismatch(&tok, &expected));
        }
        Ok(tok)
    }

    fn consume_punct(&mut self, p: &str) -> Result<Option<FlanToken>, ParseError> {
        let peek = self.lexer.peek_token()?;
        if peek.is_punct(p) {
            Ok(Some(self.lexer.next_token()?))
        } else {
            Ok(None)
        }
    }

    fn after_comma(
        &self,
        comma: &FlanToken,
        after: FlanToken,
        closer: &str,
    ) -> Result<FlanToken, ParseError> {
        if after.is_punct(closer) {
            return Err(self.syn(SyntaxError::trailing_comma(self.loc(comma.pos))));
        }
        Ok(after)
    }

    fn declaration_of(&self, name: &Wtf8String) -> Option<DeclKind> {
        if let Some(&k) = self.declared.get(name) {
            return Some(k);
        }
        for scope in self.outer_scopes.iter().rev() {
            if let Some(&k) = scope.get(name) {
                return Some(k);
            }
        }
        None
    }

    // -----------------------------------------------------------------------
    // Main iterative trampoline loop
    // -----------------------------------------------------------------------

    fn parse_root(&mut self) -> Result<ParsedBody, ParseError> {
        let mut stack: Vec<ParseFrame> = Vec::new();
        let mut step = self.start_task(
            Task::BlockBody {
                closer: None,
                no_result: false,
            },
            &mut stack,
        )?;

        loop {
            match step {
                Step::Call(task) => {
                    step = self.start_task(task, &mut stack)?;
                }
                Step::Done(ret) => {
                    let Some(frame) = stack.pop() else {
                        let Ret::Body(body) = ret else {
                            unreachable!("root task always produces ParsedBody");
                        };
                        return Ok(body);
                    };
                    step = self.resume_frame(frame, ret, &mut stack)?;
                }
            }
        }
    }

    fn start_task(&mut self, task: Task, stack: &mut Vec<ParseFrame>) -> Result<Step, ParseError> {
        match task {
            Task::BlockBody { closer, no_result } => {
                let prev_declared = std::mem::take(&mut self.declared);
                self.outer_scopes.push(prev_declared);
                self.nesting += 1;

                let at_top = closer.is_none() && self.outer_scopes.len() == 1;
                if at_top {
                    for (name, kind) in &self.prelude_declared {
                        self.declared.insert(name.clone(), *kind);
                    }
                }
                self.advance_block_body(closer, no_result, at_top, Vec::new(), false, stack)
            }
            Task::Expr {
                in_list,
                closer,
                comma_ends,
                given,
            } => {
                stack.push(ParseFrame::ExprFirst {
                    in_list,
                    closer,
                    comma_ends,
                });
                Ok(Step::Call(Task::Operand {
                    in_list,
                    closer,
                    comma_ends,
                    given,
                }))
            }
            Task::Operand {
                in_list,
                closer,
                comma_ends,
                given,
            } => {
                if in_list {
                    self.lexer.end_at_line_breaks();
                }
                if let Some(g) = given {
                    self.continue_postfix(
                        in_list,
                        closer,
                        comma_ends,
                        g.start,
                        g.signed,
                        g.expr,
                        g.prefix_op,
                        g.bare_form,
                        stack,
                    )
                } else {
                    let tok = self.lexer.next_token()?;
                    let start = tok.pos;
                    let signed = is_signed_start(&tok, self.src());
                    stack.push(ParseFrame::OperandFromPrimary {
                        in_list,
                        closer,
                        comma_ends,
                        start,
                        signed,
                    });
                    Ok(Step::Call(Task::Primary {
                        token: tok,
                        closer,
                        in_list,
                        comma_ends,
                    }))
                }
            }
            Task::Primary {
                token,
                closer,
                in_list,
                comma_ends,
            } => self.start_primary(token, closer, in_list, comma_ends, stack),
            Task::Value {
                token,
                position,
                parent_depth,
            } => self.start_value(token, position, parent_depth, stack),
            Task::ArgList { closer } => {
                if self.consume_punct(closer)?.is_some() {
                    return Ok(Step::Done(Ret::ArgList(Vec::new())));
                }
                self.start_next_arg(closer, Vec::new(), HashSet::new(), false, stack)
            }
        }
    }

    fn resume_frame(
        &mut self,
        frame: ParseFrame,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        match frame {
            ParseFrame::BlockBody {
                closer,
                no_result,
                at_top,
                mut statements,
                mut separated,
                pending,
            } => match pending {
                BlockPending::Result { arrow_pos, opt } => {
                    let Ret::Expr(res_pe) = ret else {
                        unreachable!();
                    };
                    let res_span = self.span_from(arrow_pos);
                    let result = Some(BlockResult {
                        optional: opt,
                        expr: Box::new(res_pe.expr),
                        span: res_span,
                    });

                    if self.consume_punct(";")?.is_some() {
                        separated = true;
                    }
                    self.lexer.skip_whitespace()?;
                    let after = self.lexer.next_token()?;
                    let ended = match closer {
                        None => after.kind == FlanTokenKind::End,
                        Some(c) => after.is_punct(c),
                    };
                    if ended {
                        return Ok(Step::Done(Ret::Body(
                            self.finish_block_scope(statements, result, separated),
                        )));
                    }
                    if after.kind == FlanTokenKind::End {
                        let c = closer.expect("non-None closer when End did not end block");
                        return Err(self.mismatch(&after, &format!("`{c}`")));
                    }
                    Err(self.syn_msg(
                        after.pos,
                        "Cannot use a `=>` statement except as the last of a block.",
                    ))
                }
                BlockPending::Decl {
                    is_let,
                    optional,
                    guard,
                    name,
                    name_span,
                    keyword_pos,
                    marked_unused,
                } => {
                    let Ret::Expr(init_pe) = ret else {
                        unreachable!();
                    };
                    let span = self.span_from(keyword_pos);
                    let decl_kind = if is_let {
                        if optional {
                            DeclKind::LetOpt
                        } else {
                            DeclKind::Let
                        }
                    } else {
                        DeclKind::Const
                    };
                    self.declared.insert(name.clone(), decl_kind);
                    let unused = marked_unused.is_some();
                    let stmt = if is_let {
                        Statement::Let {
                            name,
                            name_span,
                            optional,
                            guard,
                            unused,
                            value: Some(init_pe.expr),
                            span,
                        }
                    } else {
                        Statement::Const {
                            name,
                            name_span,
                            optional,
                            guard,
                            unused,
                            value: init_pe.expr,
                            span,
                        }
                    };
                    statements.push(stmt);
                    if self.consume_punct(";")?.is_some() {
                        separated = true;
                    }
                    self.advance_block_body(closer, no_result, at_top, statements, separated, stack)
                }
                BlockPending::ReplImplicitLet {
                    name,
                    name_span,
                    first_pos,
                    marked_unused,
                } => {
                    let Ret::Expr(init_pe) = ret else {
                        unreachable!();
                    };
                    let span = self.span_from(first_pos);
                    self.declared.insert(name.clone(), DeclKind::Let);
                    statements.push(Statement::Let {
                        name,
                        name_span,
                        optional: false,
                        guard: None,
                        unused: marked_unused.is_some(),
                        value: Some(init_pe.expr),
                        span,
                    });
                    if self.consume_punct(";")?.is_some() {
                        separated = true;
                    }
                    self.advance_block_body(closer, no_result, at_top, statements, separated, stack)
                }
                BlockPending::Assign {
                    name,
                    name_span,
                    first_pos,
                    op,
                    optional_span,
                    marked_unused,
                } => {
                    let Ret::Expr(rhs_pe) = ret else {
                        unreachable!();
                    };
                    if let Some(mark_pos) = marked_unused {
                        return Err(self.unused_not_definition(mark_pos));
                    }
                    let span = self.span_from(first_pos);
                    statements.push(Statement::Assign {
                        name,
                        name_span,
                        optional_span,
                        op,
                        value: rhs_pe.expr,
                        span,
                    });
                    if self.consume_punct(";")?.is_some() {
                        separated = true;
                    }
                    self.advance_block_body(closer, no_result, at_top, statements, separated, stack)
                }
                BlockPending::ExprStmtPrimary {
                    first_pos,
                    first_was_paren,
                    signed,
                    marked_unused,
                } => {
                    let Ret::Primary(primary) = ret else {
                        unreachable!();
                    };
                    if let Expr::Var {
                        ref name,
                        span: ref name_span,
                    } = primary.expr
                        && !first_was_paren
                        && is_assignment_operator(&self.lexer.peek_token()?)
                    {
                        return self.start_assignment(
                            name.clone(),
                            name_span.clone(),
                            first_pos,
                            marked_unused,
                            closer,
                            no_result,
                            at_top,
                            statements,
                            separated,
                            stack,
                        );
                    }

                    let outer_stmt_nesting = self.statement_nesting;
                    self.statement_nesting = Some(self.nesting);
                    stack.push(ParseFrame::BlockBody {
                        closer,
                        no_result,
                        at_top,
                        statements,
                        separated,
                        pending: BlockPending::ExprStmtDone {
                            outer_stmt_nesting,
                            marked_unused,
                        },
                    });
                    let given = GivenPrimary {
                        expr: primary.expr,
                        start: first_pos,
                        prefix_op: primary.prefix_op,
                        bare_form: primary.bare_form,
                        signed,
                    };
                    Ok(Step::Call(Task::Expr {
                        in_list: true,
                        closer,
                        comma_ends: false,
                        given: Some(given),
                    }))
                }
                BlockPending::ExprStmtDone {
                    outer_stmt_nesting,
                    marked_unused,
                } => {
                    let Ret::Expr(mut pe) = ret else {
                        unreachable!();
                    };
                    self.statement_nesting = outer_stmt_nesting;
                    // A bare named `fn` statement defines its name in this block.
                    if pe.bare_form.is_some()
                        && let Expr::Fn(ref mut def_ref) = pe.expr
                        && def_ref.name.is_some()
                    {
                        let mut def = std::mem::replace(
                            def_ref,
                            FnDef {
                                name: None,
                                name_span: None,
                                params: Vec::new(),
                                result_guard: None,
                                result_opt: false,
                                unused: false,
                                body: Box::new(Expr::Void {
                                    span: Span::default(),
                                }),
                                span: Span::default(),
                            },
                        );
                        let fn_name = def.name.as_ref().expect("checked Some");
                        if self.declared.contains_key(fn_name) {
                            let err_pos = def.name_span.as_ref().and_then(|s| s.start).unwrap_or(0);
                            return Err(self.syn_msg_cp(
                                err_pos,
                                format!("Cannot declare `{}` twice.", reference_text_of(fn_name)),
                            ));
                        }
                        self.declared.insert(fn_name.clone(), DeclKind::Function);
                        def.unused = marked_unused.is_some();
                        statements.push(Statement::Fn(def));
                    } else {
                        if let Some(mark_pos) = marked_unused {
                            return Err(self.unused_not_definition(mark_pos));
                        }
                        statements.push(Statement::Expr(pe.expr));
                    }
                    if self.consume_punct(";")?.is_some() {
                        separated = true;
                    }
                    self.advance_block_body(closer, no_result, at_top, statements, separated, stack)
                }
            },

            ParseFrame::Paren { open_pos } => {
                let Ret::Expr(inner) = ret else {
                    unreachable!();
                };
                self.expect_punct(")", None)?;
                self.lexer.resume_at_line_breaks(open_pos);
                Ok(Step::Done(Ret::Primary(PrimaryResult::plain(inner.expr))))
            }

            ParseFrame::BlockExpr {
                open_pos,
                saved_line_mode,
            } => {
                let Ret::Body(body) = ret else {
                    unreachable!();
                };
                self.lexer.restore_line_mode(saved_line_mode, open_pos);
                let span = self.span_from(open_pos);
                Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
                    Expr::Block {
                        breaker: None,
                        statements: body.statements,
                        result: body.result,
                        span,
                    },
                ))))
            }

            ParseFrame::NamedBlock {
                kw_pos,
                open_pos,
                plain_name,
                saved_line_mode,
            } => {
                let Ret::Body(body) = ret else {
                    unreachable!();
                };
                self.block_names.pop();
                self.lexer.restore_line_mode(saved_line_mode, open_pos);
                let span = self.span_from(kw_pos);
                Ok(Step::Done(Ret::Primary(PrimaryResult {
                    expr: Expr::Block {
                        breaker: Some(breaker_name_of(&plain_name)),
                        statements: body.statements,
                        result: body.result,
                        span,
                    },
                    prefix_op: None,
                    bare_form: Some(("block", kw_pos)),
                })))
            }

            ParseFrame::While {
                in_list,
                kw_pos,
                state,
            } => match state {
                WhileState::Cond { open_paren_pos } => {
                    let Ret::Expr(cond_pe) = ret else {
                        unreachable!();
                    };
                    self.expect_punct(")", None)?;
                    self.lexer.resume_at_line_breaks(open_paren_pos);
                    if in_list {
                        self.lexer.end_at_line_breaks();
                    }
                    let open_brace = self.expect_punct("{", None)?;
                    let saved_line_mode = self.lexer.save_line_mode();
                    stack.push(ParseFrame::While {
                        in_list,
                        kw_pos,
                        state: WhileState::Body {
                            cond: Box::new(cond_pe.expr),
                            open_brace_pos: open_brace.pos,
                            saved_line_mode,
                        },
                    });
                    Ok(Step::Call(Task::BlockBody {
                        closer: Some("}"),
                        no_result: false,
                    }))
                }
                WhileState::Body {
                    cond,
                    open_brace_pos,
                    saved_line_mode,
                } => {
                    let Ret::Body(body) = ret else {
                        unreachable!();
                    };
                    self.lexer
                        .restore_line_mode(saved_line_mode, open_brace_pos);
                    if in_list {
                        self.lexer.end_at_line_breaks();
                    }
                    let body_block = Expr::Block {
                        breaker: None,
                        statements: body.statements,
                        result: body.result,
                        span: self.span_from(open_brace_pos),
                    };
                    let span = self.span_from(kw_pos);
                    let break_name = Wtf8String::from("break break");
                    let continue_name = Wtf8String::from("break continue");
                    let exit_esc = Expr::MethodCall {
                        target: Box::new(Expr::Var {
                            name: break_name.clone(),
                            span: Span::default(),
                        }),
                        name: Wtf8String::from("break"),
                        name_span: Span::default(),
                        args: Vec::new(),
                        span: Span::default(),
                    };
                    let test_if = Expr::If {
                        test: cond,
                        then_branch: Box::new(body_block),
                        else_branch: Some(Box::new(exit_esc)),
                        span: span.clone(),
                    };
                    let inner_block = Expr::Block {
                        breaker: Some(continue_name),
                        statements: vec![Statement::Expr(test_if)],
                        result: None,
                        span: span.clone(),
                    };
                    let loop_node = Expr::Loop {
                        body: Box::new(inner_block),
                        span: span.clone(),
                    };
                    let outer_block = Expr::Block {
                        breaker: Some(break_name),
                        statements: vec![Statement::Expr(loop_node)],
                        result: None,
                        span,
                    };
                    Ok(Step::Done(Ret::Primary(PrimaryResult {
                        expr: outer_block,
                        prefix_op: None,
                        bare_form: Some(("while", kw_pos)),
                    })))
                }
            },

            ParseFrame::Try {
                in_list,
                kw_pos,
                state,
            } => match state {
                TryState::Body {
                    open_brace_pos,
                    saved_line_mode,
                } => {
                    let Ret::Body(body) = ret else {
                        unreachable!();
                    };
                    self.lexer
                        .restore_line_mode(saved_line_mode, open_brace_pos);
                    let body_block = Expr::Block {
                        breaker: None,
                        statements: body.statements,
                        result: body.result,
                        span: self.span_from(open_brace_pos),
                    };
                    self.after_try_body(in_list, kw_pos, body_block, stack)
                }
                TryState::Catch {
                    body,
                    catch_binding,
                    open_brace_pos,
                    saved_line_mode,
                } => {
                    let Ret::Body(handler_body) = ret else {
                        unreachable!();
                    };
                    if catch_binding.is_some() {
                        self.declared = self.outer_scopes.pop().expect("balanced catch scope");
                    }
                    self.lexer
                        .restore_line_mode(saved_line_mode, open_brace_pos);
                    let handler_block = Expr::Block {
                        breaker: None,
                        statements: handler_body.statements,
                        result: handler_body.result,
                        span: self.span_from(open_brace_pos),
                    };
                    self.after_try_catch(
                        in_list,
                        kw_pos,
                        *body,
                        catch_binding,
                        Some(handler_block),
                        stack,
                    )
                }
                TryState::Finally {
                    body,
                    catch_binding,
                    handler,
                    open_brace_pos,
                    saved_line_mode,
                } => {
                    let Ret::Body(fin_body) = ret else {
                        unreachable!();
                    };
                    self.lexer
                        .restore_line_mode(saved_line_mode, open_brace_pos);
                    let fin_block = Expr::Block {
                        breaker: None,
                        statements: fin_body.statements,
                        result: fin_body.result,
                        span: self.span_from(open_brace_pos),
                    };
                    let span = self.span_from(kw_pos);
                    Ok(Step::Done(Ret::Primary(PrimaryResult {
                        expr: Expr::Try {
                            body,
                            catch_binding,
                            handler,
                            finally_block: Some(Box::new(fin_block)),
                            span,
                        },
                        prefix_op: None,
                        bare_form: Some(("try", kw_pos)),
                    })))
                }
            },

            ParseFrame::ThrowExpr { kw_pos } => {
                let Ret::Expr(val_pe) = ret else {
                    unreachable!();
                };
                self.nesting -= 1;
                let span = self.span_from(kw_pos);
                Ok(Step::Done(Ret::Primary(PrimaryResult {
                    expr: Expr::Throw {
                        problem: Box::new(val_pe.expr),
                        keywords: None,
                        span,
                    },
                    prefix_op: None,
                    bare_form: Some(("throw", kw_pos)),
                })))
            }

            ParseFrame::ThrowBraced {
                kw_pos,
                saved_line_mode,
            } => {
                let Ret::ArgList(raw_args) = ret else {
                    unreachable!();
                };
                self.lexer.unsuspend_line_mode(saved_line_mode);
                let mut iter = raw_args.into_iter();
                let Some((first_arg, _)) = iter.next() else {
                    return Err(
                        self.syn_msg(kw_pos, "A braced `throw` must begin with its problem.")
                    );
                };
                let CallArg::Positional(problem) = first_arg else {
                    return Err(
                        self.syn_msg(kw_pos, "A braced `throw` must begin with its problem.")
                    );
                };
                let mut keywords = Vec::new();
                let mut seen: HashSet<Wtf8String> = HashSet::new();
                for (arg, _) in iter {
                    match &arg {
                        CallArg::Keyword {
                            key: RecordKey::Static(k),
                            key_span,
                            ..
                        } => {
                            let valid = k.as_str().is_some_and(|s| s == "cause" || s == "stack");
                            if !valid || !seen.insert(k.clone()) {
                                let k_pos = key_span.start.unwrap_or(0);
                                return Err(self.syn_msg_cp(
                                    k_pos,
                                    format!(
                                        "Cannot use `{}` in a `throw`: it takes the keyword arguments `cause` and `stack`, each at most once.",
                                        content_of_wtf8(k)
                                    ),
                                ));
                            }
                            keywords.push(arg);
                        }
                        CallArg::Keyword {
                            key: RecordKey::Computed(_),
                            key_span,
                            ..
                        } => {
                            let k_pos = key_span.start.unwrap_or(0);
                            return Err(self.syn_msg_cp(
                                k_pos,
                                "Cannot use `(...):` in a `throw`: it takes the keyword arguments `cause` and `stack`, each at most once.",
                            ));
                        }
                        CallArg::KeywordSpread { span, .. } => {
                            let k_pos = span.start.unwrap_or(0);
                            return Err(self.syn_msg_cp(
                                k_pos,
                                "Cannot use `...:` in a `throw`: it takes the keyword arguments `cause` and `stack`, each at most once.",
                            ));
                        }
                        _ => {
                            return Err(self.syn_msg(
                                kw_pos,
                                "A braced `throw` holds one problem, then any keyword arguments.",
                            ));
                        }
                    }
                }
                let span = self.span_from(kw_pos);
                Ok(Step::Done(Ret::Primary(PrimaryResult {
                    expr: Expr::Throw {
                        problem: Box::new(problem),
                        keywords: Some(keywords),
                        span,
                    },
                    prefix_op: None,
                    bare_form: Some(("throw", kw_pos)),
                })))
            }

            ParseFrame::EscapeValue {
                kw_pos,
                kw_word,
                target_name,
                target_span,
                is_opt,
                opt_pos,
            } => {
                let Ret::Expr(val_pe) = ret else {
                    unreachable!();
                };
                self.nesting -= 1;
                let arg = if is_opt {
                    CallArg::OptionalPositional {
                        expr: val_pe.expr,
                        span: self.span_from(opt_pos),
                    }
                } else {
                    CallArg::Positional(val_pe.expr)
                };
                let span = self.span_from(kw_pos);
                let call = Expr::MethodCall {
                    target: Box::new(Expr::Var {
                        name: target_name,
                        span: target_span,
                    }),
                    name: Wtf8String::from("break"),
                    name_span: Span::default(),
                    args: vec![arg],
                    span,
                };
                Ok(Step::Done(Ret::Primary(PrimaryResult {
                    expr: call,
                    prefix_op: None,
                    bare_form: Some((kw_word, kw_pos)),
                })))
            }

            ParseFrame::FnBody {
                in_list,
                kw_pos,
                name,
                name_span,
                params,
                result_guard,
                state,
            } => {
                let (mut body_expr, result_opt, open_brace_pos_opt) = match state {
                    FnBodyState::Block {
                        open_brace_pos,
                        saved_line_mode,
                    } => {
                        let Ret::Body(body) = ret else {
                            unreachable!();
                        };
                        self.lexer
                            .restore_line_mode(saved_line_mode, open_brace_pos);
                        let blk = Expr::Block {
                            breaker: None,
                            statements: body.statements,
                            result: body.result,
                            span: self.span_from(open_brace_pos),
                        };
                        (blk, true, Some(open_brace_pos))
                    }
                    FnBodyState::Arrow { result_opt } => {
                        let Ret::Expr(expr_pe) = ret else {
                            unreachable!();
                        };
                        (expr_pe.expr, result_opt, None)
                    }
                };
                self.nesting -= 1;
                let ret_ctx = self.return_uses.pop().expect("balanced return_uses");
                self.declared = self.outer_scopes.pop().expect("balanced fn scope");

                if let Some(open_pos) = open_brace_pos_opt
                    && matches!(result_guard, Some(ResultGuard::Guard(_)))
                    && let Expr::Block { result: None, .. } = &body_expr
                    && !ret_ctx.used
                    && !always_exits(&body_expr)
                {
                    return Err(self.syn_msg(
                        open_pos,
                        "Cannot give a result guard to a function whose body has no result.",
                    ));
                }

                if ret_ctx.used {
                    let bspan = body_expr.span().clone();
                    body_expr = Expr::Block {
                        breaker: Some(Wtf8String::from("break return")),
                        statements: Vec::new(),
                        result: Some(BlockResult {
                            optional: true,
                            expr: Box::new(body_expr),
                            span: bspan.clone(),
                        }),
                        span: bspan,
                    };
                }

                if in_list {
                    self.lexer.end_at_line_breaks();
                }

                let span = self.span_from(kw_pos);
                let def = FnDef {
                    name,
                    name_span,
                    params,
                    result_guard,
                    result_opt,
                    unused: false,
                    body: Box::new(body_expr),
                    span,
                };
                Ok(Step::Done(Ret::Primary(PrimaryResult {
                    expr: Expr::Fn(def),
                    prefix_op: None,
                    bare_form: Some(("fn", kw_pos)),
                })))
            }

            ParseFrame::Template {
                start_pos,
                state,
                pieces,
                mut holes,
                hole_start,
                hole_directive,
                saved_line_mode,
            } => {
                let Ret::ArgList(raw_args) = ret else {
                    unreachable!();
                };
                self.lexer.unsuspend_line_mode(saved_line_mode);
                let hole_span = self.span_from(hole_start);
                let mut iter = raw_args.into_iter();
                let Some((first_arg, first_span)) = iter.next() else {
                    return Err(
                        self.syn_msg(hole_start, "A template hole must begin with its value.")
                    );
                };
                let (value, optional) = match first_arg {
                    CallArg::Positional(e) => (e, false),
                    CallArg::OptionalPositional { expr, .. } => (expr, true),
                    CallArg::Spread { .. } => {
                        let s_pos = first_span.start.unwrap_or(0);
                        return Err(self
                            .syn_msg_cp(s_pos, "Cannot use a spread as a template hole's value."));
                    }
                    CallArg::Keyword { .. } | CallArg::KeywordSpread { .. } => {
                        return Err(
                            self.syn_msg(hole_start, "A template hole must begin with its value.")
                        );
                    }
                };
                let mut keywords = Vec::new();
                for (arg, _) in iter {
                    match arg {
                        CallArg::Keyword { .. } | CallArg::KeywordSpread { .. } => {
                            keywords.push(arg);
                        }
                        _ => {
                            return Err(self.syn_msg(
                                hole_start,
                                "A template hole holds one value, then any keyword arguments.",
                            ));
                        }
                    }
                }
                holes.push(TemplateHole {
                    value,
                    optional,
                    directive: hole_directive,
                    keywords,
                    span: hole_span,
                });
                self.advance_template(start_pos, state, pieces, holes, stack)
            }

            ParseFrame::MessageLiteral { hash_pos, state } => match state {
                MessageLitState::ComputedName { open_paren_pos } => {
                    let Ret::Expr(name_pe) = ret else {
                        unreachable!();
                    };
                    self.expect_punct(")", None)?;
                    self.lexer.resume_at_line_breaks(open_paren_pos);
                    self.expect_punct("(", None)?;
                    stack.push(ParseFrame::MessageLiteral {
                        hash_pos,
                        state: MessageLitState::Args {
                            name: MessageName::Computed(Box::new(name_pe.expr)),
                        },
                    });
                    Ok(Step::Call(Task::ArgList { closer: ")" }))
                }
                MessageLitState::Args { name } => {
                    let Ret::ArgList(raw_args) = ret else {
                        unreachable!();
                    };
                    let args: Vec<CallArg> = raw_args.into_iter().map(|(a, _)| a).collect();
                    let span = self.span_from(hash_pos);
                    Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
                        Expr::MessageLiteral { name, args, span },
                    ))))
                }
            },

            ParseFrame::NewExpr { kw_pos, state } => match state {
                NewState::ClassParen { open_paren_pos } => {
                    let Ret::Expr(target_pe) = ret else {
                        unreachable!();
                    };
                    self.expect_punct(")", None)?;
                    self.lexer.resume_at_line_breaks(open_paren_pos);
                    self.new_after_class(kw_pos, target_pe.expr, stack)
                }
                NewState::Args { target } => {
                    let Ret::ArgList(raw_args) = ret else {
                        unreachable!();
                    };
                    let args: Vec<CallArg> = raw_args.into_iter().map(|(a, _)| a).collect();
                    let span = self.span_from(kw_pos);
                    Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
                        Expr::MethodCall {
                            target,
                            name: Wtf8String::from("op new"),
                            name_span: Span::default(),
                            args,
                            span,
                        },
                    ))))
                }
            },

            ParseFrame::ArgList {
                closer,
                mut args,
                mut seen_keys,
                mut had_keyword,
                pending,
            } => {
                match pending {
                    ArgPending::Positional { arg_start } => {
                        let Ret::Expr(arg_pe) = ret else {
                            unreachable!();
                        };
                        if had_keyword {
                            return Err(self.syn_msg(
                                arg_start,
                                "Cannot put a positional argument after a keyword argument.",
                            ));
                        }
                        let arg_span = self.span_from(arg_start);
                        args.push((CallArg::Positional(arg_pe.expr), arg_span));
                    }
                    ArgPending::OptionalPositional { mark_pos } => {
                        let Ret::Expr(arg_pe) = ret else {
                            unreachable!();
                        };
                        if had_keyword {
                            return Err(self.syn_msg(
                                mark_pos,
                                "Cannot put a positional argument after a keyword argument.",
                            ));
                        }
                        let arg_span = self.span_from(mark_pos);
                        args.push((
                            CallArg::OptionalPositional {
                                expr: arg_pe.expr,
                                span: arg_span.clone(),
                            },
                            arg_span,
                        ));
                    }
                    ArgPending::Spread { spread_pos } => {
                        let Ret::Expr(arg_pe) = ret else {
                            unreachable!();
                        };
                        if had_keyword {
                            return Err(self.syn_msg(
                                spread_pos,
                                "Cannot put a positional argument after a keyword argument.",
                            ));
                        }
                        let arg_span = self.span_from(spread_pos);
                        args.push((
                            CallArg::Spread {
                                expr: arg_pe.expr,
                                span: arg_span.clone(),
                            },
                            arg_span,
                        ));
                    }
                    ArgPending::KeywordSpread { spread_pos } => {
                        let Ret::Expr(arg_pe) = ret else {
                            unreachable!();
                        };
                        had_keyword = true;
                        let arg_span = self.span_from(spread_pos);
                        args.push((
                            CallArg::KeywordSpread {
                                expr: arg_pe.expr,
                                span: arg_span.clone(),
                            },
                            arg_span,
                        ));
                    }
                    ArgPending::KeywordVal {
                        key,
                        key_span,
                        key_start,
                        is_opt,
                        opt_pos,
                    } => {
                        let Ret::Expr(val_pe) = ret else {
                            unreachable!();
                        };
                        if let RecordKey::Static(ref k) = key
                            && !seen_keys.insert(k.clone())
                        {
                            return Err(self.syn_msg(
                                key_start,
                                format!(
                                    "Cannot give the keyword argument `{}` twice.",
                                    content_of_wtf8(k)
                                ),
                            ));
                        }
                        had_keyword = true;
                        let arg_span = self.span_from(key_start);
                        let value = if is_opt {
                            KeywordArgValue::Optional {
                                expr: val_pe.expr,
                                span: self.span_from(opt_pos),
                            }
                        } else {
                            KeywordArgValue::Expr(val_pe.expr)
                        };
                        args.push((
                            CallArg::Keyword {
                                key,
                                key_span,
                                value: Box::new(value),
                                span: arg_span.clone(),
                            },
                            arg_span,
                        ));
                    }
                    ArgPending::ParenOrComputedKey {
                        open_pos,
                        arg_start,
                    } => {
                        let Ret::Expr(inner_pe) = ret else {
                            unreachable!();
                        };
                        self.expect_punct(")", None)?;
                        let paren_end = self.lexer.last_token_end();
                        self.lexer.resume_at_line_breaks(open_pos);
                        if self.lexer.peek_token()?.is_punct(":") {
                            self.lexer.next_token()?; // consume `:`
                            let key_span = self.span_of(arg_start, paren_end);
                            return self.start_keyword_arg_val(
                                closer,
                                args,
                                seen_keys,
                                had_keyword,
                                RecordKey::Computed(Box::new(inner_pe.expr)),
                                key_span,
                                arg_start,
                                stack,
                            );
                        }
                        // Otherwise continue parsing a positional expression starting from this paren.
                        stack.push(ParseFrame::ArgList {
                            closer,
                            args,
                            seen_keys,
                            had_keyword,
                            pending: ArgPending::Positional { arg_start },
                        });
                        return Ok(Step::Call(Task::Expr {
                            in_list: false,
                            closer: Some(closer),
                            comma_ends: true,
                            given: Some(GivenPrimary {
                                expr: inner_pe.expr,
                                start: arg_start,
                                prefix_op: None,
                                bare_form: None,
                                signed: false,
                            }),
                        }));
                    }
                }
                self.after_arg(closer, args, seen_keys, had_keyword, stack)
            }

            ParseFrame::Prefix { ops } => {
                let Ret::Operand(operand) = ret else {
                    unreachable!();
                };
                self.nesting -= 1;
                self.check_not_bare(operand.bare_form)?;
                let end = operand.end;
                let mut expr = operand.expr;
                let mut outer_op: &'static str = "!";
                for op_tok in ops.into_iter().rev() {
                    let FlanTokenKind::Punct(p) = op_tok.kind else {
                        unreachable!();
                    };
                    outer_op = p;
                    let unary = match p {
                        "!" => UnaryOp::Not,
                        "~" => UnaryOp::BitNot,
                        "-" => UnaryOp::Neg,
                        "+" => UnaryOp::Pos,
                        _ => unreachable!(),
                    };
                    expr = Expr::Unary {
                        op: unary,
                        operand: Box::new(expr),
                        span: self.span_of(op_tok.pos, end),
                    };
                }
                Ok(Step::Done(Ret::Primary(PrimaryResult {
                    expr,
                    prefix_op: Some(outer_op),
                    bare_form: None,
                })))
            }

            ParseFrame::If {
                in_list,
                first_pos,
                kw_pos,
                mut branches,
                state,
            } => match state {
                IfState::Test { open_paren_pos } => {
                    let Ret::Expr(test_pe) = ret else {
                        unreachable!();
                    };
                    self.expect_punct(")", None)?;
                    self.lexer.resume_at_line_breaks(open_paren_pos);
                    if in_list {
                        self.lexer.end_at_line_breaks();
                    }
                    let open_brace = self.expect_punct("{", None)?;
                    let saved_line_mode = self.lexer.save_line_mode();
                    stack.push(ParseFrame::If {
                        in_list,
                        first_pos,
                        kw_pos,
                        branches,
                        state: IfState::Then {
                            test: Box::new(test_pe.expr),
                            open_brace_pos: open_brace.pos,
                            saved_line_mode,
                        },
                    });
                    Ok(Step::Call(Task::BlockBody {
                        closer: Some("}"),
                        no_result: false,
                    }))
                }
                IfState::Then {
                    test,
                    open_brace_pos,
                    saved_line_mode,
                } => {
                    let Ret::Body(body) = ret else {
                        unreachable!();
                    };
                    self.lexer
                        .restore_line_mode(saved_line_mode, open_brace_pos);
                    let then_branch = Expr::Block {
                        breaker: None,
                        statements: body.statements,
                        result: body.result,
                        span: self.span_from(open_brace_pos),
                    };
                    branches.push((kw_pos, *test, then_branch));

                    if in_list {
                        self.lexer.end_at_line_breaks();
                    }
                    let next = self.lexer.peek_token()?;
                    if !next.is_word(self.src(), "else") {
                        return Ok(Step::Done(Ret::Primary(
                            self.finish_if(first_pos, branches, None),
                        )));
                    }
                    self.lexer.next_token()?; // consume `else`
                    let after_else = self.lexer.next_token()?;
                    if after_else.is_word(self.src(), "if") {
                        let open_paren = self.expect_punct("(", None)?;
                        stack.push(ParseFrame::If {
                            in_list,
                            first_pos,
                            kw_pos: after_else.pos,
                            branches,
                            state: IfState::Test {
                                open_paren_pos: open_paren.pos,
                            },
                        });
                        Ok(Step::Call(Task::Expr {
                            in_list: false,
                            closer: Some(")"),
                            comma_ends: false,
                            given: None,
                        }))
                    } else if after_else.is_punct("{") {
                        let saved = self.lexer.save_line_mode();
                        stack.push(ParseFrame::If {
                            in_list,
                            first_pos,
                            kw_pos,
                            branches,
                            state: IfState::Else {
                                open_brace_pos: after_else.pos,
                                saved_line_mode: saved,
                            },
                        });
                        Ok(Step::Call(Task::BlockBody {
                            closer: Some("}"),
                            no_result: false,
                        }))
                    } else {
                        Err(self.mismatch(&after_else, "`{` or `if`"))
                    }
                }
                IfState::Else {
                    open_brace_pos,
                    saved_line_mode,
                } => {
                    let Ret::Body(body) = ret else {
                        unreachable!();
                    };
                    self.lexer
                        .restore_line_mode(saved_line_mode, open_brace_pos);
                    let else_branch = Expr::Block {
                        breaker: None,
                        statements: body.statements,
                        result: body.result,
                        span: self.span_from(open_brace_pos),
                    };
                    Ok(Step::Done(Ret::Primary(self.finish_if(
                        first_pos,
                        branches,
                        Some(else_branch),
                    ))))
                }
            },

            ParseFrame::ConditionalThen {
                in_list,
                closer,
                comma_ends,
                test_start,
                test,
            } => {
                let Ret::Expr(then_pe) = ret else {
                    unreachable!();
                };
                self.check_not_bare(then_pe.bare_form)?;
                if in_list {
                    self.lexer.end_at_line_breaks();
                }
                let colon = self.lexer.next_token()?;
                if !colon.is_punct(":") {
                    return Err(self.mismatch(&colon, "`:`"));
                }
                self.skip_to_operand(in_list)?;
                stack.push(ParseFrame::ConditionalElse {
                    test_start,
                    test: Box::new(test),
                    then_branch: Box::new(then_pe.expr),
                });
                Ok(Step::Call(Task::Expr {
                    in_list,
                    closer,
                    comma_ends,
                    given: None,
                }))
            }

            ParseFrame::ConditionalElse {
                test_start,
                test,
                then_branch,
            } => {
                let Ret::Expr(else_pe) = ret else {
                    unreachable!();
                };
                self.check_not_bare(else_pe.bare_form)?;
                let span = self.span_from(test_start);
                Ok(Step::Done(Ret::Expr(ParsedExpr {
                    expr: Expr::If {
                        test,
                        then_branch,
                        else_branch: Some(Box::new(else_pe.expr)),
                        span,
                    },
                    bare_form: None,
                })))
            }

            ParseFrame::ValueToPrimary { start } => {
                let Ret::Value(item) = ret else {
                    unreachable!();
                };
                let span = self.span_from(start);
                let expr = match item {
                    ValueItem::Lit(v) => Expr::Literal { value: v, span },
                    ValueItem::Expr { mut expr, .. } => {
                        expr.set_span(span);
                        expr
                    }
                    ValueItem::Optional(_) | ValueItem::Spread { .. } => {
                        unreachable!("only produced inside compound literals")
                    }
                };
                Ok(Step::Done(Ret::Primary(PrimaryResult::plain(expr))))
            }

            ParseFrame::OperandFromPrimary {
                in_list,
                closer,
                comma_ends,
                start,
                signed,
            } => {
                let Ret::Primary(prim) = ret else {
                    unreachable!();
                };
                self.continue_postfix(
                    in_list,
                    closer,
                    comma_ends,
                    start,
                    signed,
                    prim.expr,
                    prim.prefix_op,
                    prim.bare_form,
                    stack,
                )
            }

            ParseFrame::OperandPostfix {
                in_list,
                closer,
                comma_ends,
                start,
                signed,
                node,
                pending,
            } => match pending {
                PostfixPending::Index => {
                    let Ret::Expr(key_pe) = ret else {
                        unreachable!();
                    };
                    let after = self.lexer.next_token()?;
                    if after.is_punct("]") {
                        let span = self.span_from(start);
                        let new_node = Expr::Index {
                            target: Box::new(node),
                            key: Box::new(key_pe.expr),
                            span,
                        };
                        self.continue_postfix(
                            in_list, closer, comma_ends, start, signed, new_node, None, None, stack,
                        )
                    } else if is_slice_token(&after) {
                        let exclusive = after.is_punct("..!");
                        if self.consume_punct("]")?.is_some() {
                            let span = self.span_from(start);
                            let new_node = Expr::Slice {
                                target: Box::new(node),
                                start: Some(Box::new(key_pe.expr)),
                                end: None,
                                exclusive,
                                span,
                            };
                            return self.continue_postfix(
                                in_list, closer, comma_ends, start, signed, new_node, None, None,
                                stack,
                            );
                        }
                        stack.push(ParseFrame::OperandPostfix {
                            in_list,
                            closer,
                            comma_ends,
                            start,
                            signed,
                            node,
                            pending: PostfixPending::SliceEnd {
                                start_expr: Some(Box::new(key_pe.expr)),
                                exclusive,
                            },
                        });
                        Ok(Step::Call(Task::Expr {
                            in_list: false,
                            closer: Some("]"),
                            comma_ends: false,
                            given: None,
                        }))
                    } else {
                        Err(self.mismatch(&after, "`]`"))
                    }
                }
                PostfixPending::SliceEnd {
                    start_expr,
                    exclusive,
                } => {
                    let Ret::Expr(end_pe) = ret else {
                        unreachable!();
                    };
                    self.expect_punct("]", None)?;
                    let span = self.span_from(start);
                    let new_node = Expr::Slice {
                        target: Box::new(node),
                        start: start_expr,
                        end: Some(Box::new(end_pe.expr)),
                        exclusive,
                        span,
                    };
                    self.continue_postfix(
                        in_list, closer, comma_ends, start, signed, new_node, None, None, stack,
                    )
                }
                PostfixPending::CallArgs { call_kind } => {
                    let Ret::ArgList(raw_args) = ret else {
                        unreachable!();
                    };
                    let args: Vec<CallArg> = raw_args.into_iter().map(|(a, _)| a).collect();
                    let span = self.span_from(start);
                    let new_node = match call_kind {
                        CallKind::Call => Expr::Call {
                            target: Box::new(node),
                            args,
                            span,
                        },
                        CallKind::Method { name, name_span } => Expr::MethodCall {
                            target: Box::new(node),
                            name,
                            name_span,
                            args,
                            span,
                        },
                    };
                    self.continue_postfix(
                        in_list, closer, comma_ends, start, signed, new_node, None, None, stack,
                    )
                }
                PostfixPending::ApplyMessage { star_pos } => {
                    let Ret::Expr(msg_pe) = ret else {
                        unreachable!();
                    };
                    let after = self.lexer.next_token()?;
                    if !after.is_punct(")") {
                        return Err(self.syn_msg(
                            star_pos,
                            "Cannot use `*` except as the only argument of a call, as `<target>(*<message>)`.",
                        ));
                    }
                    let span = self.span_from(start);
                    let new_node = Expr::ApplyMessage {
                        target: Box::new(node),
                        message: Box::new(msg_pe.expr),
                        span,
                    };
                    self.continue_postfix(
                        in_list, closer, comma_ends, start, signed, new_node, None, None, stack,
                    )
                }
            },

            ParseFrame::ExprFirst {
                in_list,
                closer,
                comma_ends,
            } => {
                let Ret::Operand(first) = ret else {
                    unreachable!();
                };
                let Some(op) = first.operator.clone() else {
                    return self.finish_expr(
                        first.expr,
                        first.bare_form,
                        in_list,
                        closer,
                        comma_ends,
                        first.start,
                        stack,
                    );
                };
                let info = binary_op_info(&op).expect("known binary operator");
                match info.cluster {
                    OpCluster::VoidWrangler => self.step_void_wrangler(
                        in_list,
                        closer,
                        comma_ends,
                        first.start,
                        vec![first.expr],
                        Some(op),
                        first.prefix_op,
                        stack,
                    ),
                    OpCluster::Comparison | OpCluster::Boolean => self.step_logical(
                        in_list,
                        closer,
                        comma_ends,
                        op.clone(),
                        vec![(first.expr, first.start, first.end)],
                        Vec::new(),
                        Some(op),
                        first.prefix_op,
                        stack,
                    ),
                    OpCluster::Arithmetic | OpCluster::Bitwise | OpCluster::Coercion => self
                        .step_leveled(
                            in_list,
                            closer,
                            comma_ends,
                            op.clone(),
                            info.cluster,
                            vec![(first.expr, first.start, first.end, first.signed)],
                            Vec::new(),
                            Vec::new(),
                            Some(op),
                            first.prefix_op,
                            stack,
                        ),
                }
            }

            ParseFrame::ExprVoidWrangler {
                in_list,
                closer,
                comma_ends,
                start,
                mut operands,
            } => {
                let Ret::Operand(next) = ret else {
                    unreachable!();
                };
                self.check_not_bare(next.bare_form)?;
                operands.push(next.expr);
                self.step_void_wrangler(
                    in_list,
                    closer,
                    comma_ends,
                    start,
                    operands,
                    next.operator,
                    next.prefix_op,
                    stack,
                )
            }

            ParseFrame::ExprLogical {
                in_list,
                closer,
                comma_ends,
                first_op,
                mut operands,
                ops,
            } => {
                let Ret::Operand(next) = ret else {
                    unreachable!();
                };
                self.check_not_bare(next.bare_form)?;
                operands.push((next.expr, next.start, next.end));
                self.step_logical(
                    in_list,
                    closer,
                    comma_ends,
                    first_op,
                    operands,
                    ops,
                    next.operator,
                    next.prefix_op,
                    stack,
                )
            }

            ParseFrame::ExprLeveled {
                in_list,
                closer,
                comma_ends,
                first_op,
                cluster,
                mut operands,
                ops,
                op_positions,
            } => {
                let Ret::Operand(next) = ret else {
                    unreachable!();
                };
                self.check_not_bare(next.bare_form)?;
                operands.push((next.expr, next.start, next.end, next.signed));
                self.step_leveled(
                    in_list,
                    closer,
                    comma_ends,
                    first_op,
                    cluster,
                    operands,
                    ops,
                    op_positions,
                    next.operator,
                    next.prefix_op,
                    stack,
                )
            }

            ParseFrame::MarkedResult { in_list } => {
                let Ret::Operand(operand) = ret else {
                    unreachable!();
                };
                self.check_not_bare(operand.bare_form)?;
                if in_list {
                    self.lexer.end_at_line_breaks();
                }
                let next = self.lexer.peek_token()?;
                if operand.operator.is_some() || next.is_punct("?") {
                    return Err(self.syn_msg(
                        next.pos,
                        format!(
                            "Cannot use `{}` in an operand marked with `?` without parentheses.",
                            next.text(self.src())
                        ),
                    ));
                }
                Ok(Step::Done(Ret::Expr(ParsedExpr {
                    expr: operand.expr,
                    bare_form: None,
                })))
            }

            ParseFrame::MarkedOperand { closer, comma_ends } => {
                let Ret::Operand(operand) = ret else {
                    unreachable!();
                };
                self.check_not_bare(operand.bare_form)?;
                let next = self.lexer.peek_token()?;
                if next.is_punct(closer) || (comma_ends && next.is_punct(",")) {
                    return Ok(Step::Done(Ret::Expr(ParsedExpr {
                        expr: operand.expr,
                        bare_form: None,
                    })));
                }
                if operand.operator.is_some() || next.is_punct("?") {
                    return Err(self.syn_msg(
                        next.pos,
                        format!(
                            "Cannot use `{}` in an operand marked with `?` without parentheses.",
                            next.text(self.src())
                        ),
                    ));
                }
                Err(self.mismatch(&next, &expression_ends(closer, comma_ends)))
            }

            ParseFrame::ValueArray {
                depth,
                open_pos,
                mut items,
                mut length,
                mut has_expr,
                state,
            } => match state {
                ArrayState::Item { item_start } => {
                    let Ret::Value(val) = ret else {
                        unreachable!();
                    };
                    let val_end = self.lexer.last_token_end();
                    let sep = self.lexer.next_token()?;
                    if !sep.is_punct(",") && !sep.is_punct("]") {
                        return self.begin_continue_value_for_array(
                            depth, open_pos, items, length, has_expr, val, item_start, val_end,
                            &sep, stack,
                        );
                    }
                    push_array_value(
                        &mut items,
                        &mut length,
                        &mut has_expr,
                        val,
                        self.span_of(item_start, val_end),
                    );
                    self.after_array_item(depth, open_pos, items, length, has_expr, sep, stack)
                }
                ArrayState::Continued => {
                    let Ret::Expr(expr_pe) = ret else {
                        unreachable!();
                    };
                    length += 1;
                    has_expr = true;
                    items.push(ArrayEntry::Expr(Box::new(ArrayItem::Element(expr_pe.expr))));
                    let sep = self.lexer.next_token()?;
                    self.after_array_item(depth, open_pos, items, length, has_expr, sep, stack)
                }
                ArrayState::HoleCount { entry_start } => {
                    let Ret::Expr(count_pe) = ret else {
                        unreachable!();
                    };
                    length += 1;
                    has_expr = true;
                    items.push(ArrayEntry::Expr(Box::new(ArrayItem::HoleRun {
                        count: count_pe.expr,
                        span: self.span_from(entry_start),
                    })));
                    let sep = self.lexer.next_token()?;
                    self.after_array_item(depth, open_pos, items, length, has_expr, sep, stack)
                }
                ArrayState::IndexedValue {
                    entry_start,
                    index,
                    is_opt,
                    opt_pos,
                } => {
                    let Ret::Expr(val_pe) = ret else {
                        unreachable!();
                    };
                    length += 1;
                    has_expr = true;
                    let value = if is_opt {
                        IndexedValue::Optional {
                            expr: val_pe.expr,
                            span: self.span_from(opt_pos),
                        }
                    } else {
                        IndexedValue::Expr(val_pe.expr)
                    };
                    items.push(ArrayEntry::Expr(Box::new(ArrayItem::Indexed {
                        index: *index,
                        value: Box::new(value),
                        span: self.span_from(entry_start),
                    })));
                    let sep = self.lexer.next_token()?;
                    self.after_array_item(depth, open_pos, items, length, has_expr, sep, stack)
                }
            },

            ParseFrame::ValueRecord {
                depth,
                open_pos,
                mut entries,
                mut has_expr,
                state,
            } => match state {
                RecordState::ComputedKey {
                    key_pos,
                    open_paren_pos,
                } => {
                    let Ret::Expr(key_pe) = ret else {
                        unreachable!();
                    };
                    self.expect_punct(")", None)?;
                    self.lexer.resume_at_line_breaks(open_paren_pos);
                    has_expr = true;
                    let key = RecordKey::Computed(Box::new(key_pe.expr));
                    self.record_after_key(
                        depth, open_pos, entries, has_expr, key, key_pos, None, stack,
                    )
                }
                RecordState::Val {
                    key,
                    key_pos,
                    val_start,
                } => {
                    let Ret::Value(val) = ret else {
                        unreachable!();
                    };
                    let val_end = self.lexer.last_token_end();
                    let sep = self.lexer.next_token()?;
                    if !sep.is_punct(",") && !sep.is_punct("}") {
                        return self.begin_continue_value_for_record(
                            depth, open_pos, entries, has_expr, key, key_pos, val, val_start,
                            val_end, &sep, stack,
                        );
                    }
                    push_record_entry(
                        &mut entries,
                        &mut has_expr,
                        key,
                        key_pos,
                        val,
                        self.span_of(val_start, val_end),
                        self.span_of(key_pos, val_end),
                    );
                    self.after_record_entry(depth, open_pos, entries, has_expr, sep, stack)
                }
                RecordState::Continued { key, key_pos } => {
                    let Ret::Expr(expr_pe) = ret else {
                        unreachable!();
                    };
                    let entry_span = self.span_from(key_pos);
                    has_expr = true;
                    entries.push(RecEntry::Entry {
                        key,
                        key_pos,
                        val: RecEntryVal::Computed(RecordValue::Expr(expr_pe.expr)),
                        span: entry_span,
                    });
                    let sep = self.lexer.next_token()?;
                    self.after_record_entry(depth, open_pos, entries, has_expr, sep, stack)
                }
                RecordState::Spread { spread_pos } => {
                    let Ret::Expr(expr_pe) = ret else {
                        unreachable!();
                    };
                    let spread_span = self.span_from(spread_pos);
                    has_expr = true;
                    entries.push(RecEntry::Spread {
                        expr: expr_pe.expr,
                        span: spread_span,
                    });
                    let sep = self.lexer.next_token()?;
                    self.after_record_entry(depth, open_pos, entries, has_expr, sep, stack)
                }
            },

            ParseFrame::ValuePickle {
                depth,
                open_pos,
                state,
            } => match state {
                PickleState::ComputedTag { open_paren_pos } => {
                    let Ret::Expr(tag_pe) = ret else {
                        unreachable!();
                    };
                    self.expect_punct(")", None)?;
                    self.lexer.resume_at_line_breaks(open_paren_pos);
                    let tag = PickleTag::Computed(Box::new(tag_pe.expr));
                    self.pickle_after_tag(depth, open_pos, tag, true, stack)
                }
                PickleState::BracketPayload { tag, has_expr } => {
                    let Ret::Value(val) = ret else {
                        unreachable!();
                    };
                    let span = self.span_from(open_pos);
                    if !has_expr
                        && let PickleTag::Static(ref tag_s) = tag
                        && let ValueItem::Lit(v) = val
                    {
                        let p = Value::pickle(tag_s.clone(), v).map_err(|_| {
                            SyntaxError::symbol_too_long(MAX_SYMBOL_LENGTH, self.loc(open_pos))
                        })?;
                        return Ok(Step::Done(Ret::Value(ValueItem::Lit(p))));
                    }
                    let payload = match val {
                        ValueItem::Lit(v) => Expr::Literal {
                            value: v,
                            span: Span::default(),
                        },
                        ValueItem::Expr { expr, .. } => expr,
                        ValueItem::Optional(_) | ValueItem::Spread { .. } => unreachable!(),
                    };
                    Ok(Step::Done(Ret::Value(ValueItem::Expr {
                        expr: Expr::Pickle {
                            tag,
                            payload: Box::new(payload),
                            span,
                        },
                        parenthesized: false,
                    })))
                }
                PickleState::ParenPayload {
                    tag,
                    has_expr,
                    open_paren_pos,
                } => {
                    let Ret::Expr(payload_pe) = ret else {
                        unreachable!();
                    };
                    self.expect_punct(")", None)?;
                    self.lexer.resume_at_line_breaks(open_paren_pos);
                    let span = self.span_from(open_pos);
                    if !has_expr
                        && let PickleTag::Static(ref tag_s) = tag
                        && let Expr::Literal { ref value, .. } = payload_pe.expr
                    {
                        let p = Value::pickle(tag_s.clone(), value.clone()).map_err(|_| {
                            SyntaxError::symbol_too_long(MAX_SYMBOL_LENGTH, self.loc(open_pos))
                        })?;
                        return Ok(Step::Done(Ret::Value(ValueItem::Lit(p))));
                    }
                    Ok(Step::Done(Ret::Value(ValueItem::Expr {
                        expr: Expr::Pickle {
                            tag,
                            payload: Box::new(payload_pe.expr),
                            span,
                        },
                        parenthesized: false,
                    })))
                }
            },

            ParseFrame::ValueParenEntry => {
                let Ret::Expr(pe) = ret else {
                    unreachable!();
                };
                self.expect_punct(")", None)?;
                Ok(Step::Done(Ret::Value(ValueItem::Expr {
                    expr: pe.expr,
                    parenthesized: true,
                })))
            }

            ParseFrame::ValueExprEntry => {
                let Ret::Expr(pe) = ret else {
                    unreachable!();
                };
                Ok(Step::Done(Ret::Value(ValueItem::Expr {
                    expr: pe.expr,
                    parenthesized: false,
                })))
            }

            ParseFrame::ValueOptionalEntry => {
                let Ret::Expr(pe) = ret else {
                    unreachable!();
                };
                Ok(Step::Done(Ret::Value(ValueItem::Optional(pe.expr))))
            }

            ParseFrame::ValueSpreadEntry { spread_pos } => {
                let Ret::Expr(pe) = ret else {
                    unreachable!();
                };
                Ok(Step::Done(Ret::Value(ValueItem::Spread {
                    expr: pe.expr,
                    span: self.span_from(spread_pos),
                })))
            }

            ParseFrame::ValueBlockEntry {
                open_pos,
                saved_line_mode,
                closer,
            } => {
                let Ret::Body(body) = ret else {
                    unreachable!();
                };
                self.lexer.restore_line_mode(saved_line_mode, open_pos);
                let block = Expr::Block {
                    breaker: None,
                    statements: body.statements,
                    result: body.result,
                    span: self.span_from(open_pos),
                };
                stack.push(ParseFrame::ValueExprEntry);
                Ok(Step::Call(Task::Expr {
                    in_list: false,
                    closer: Some(closer),
                    comma_ends: true,
                    given: Some(GivenPrimary {
                        expr: block,
                        start: open_pos,
                        prefix_op: None,
                        bare_form: None,
                        signed: false,
                    }),
                }))
            }
        }
    }

    // -----------------------------------------------------------------------
    // Block body helpers
    // -----------------------------------------------------------------------

    fn finish_block_scope(
        &mut self,
        statements: Vec<Statement>,
        result: Option<BlockResult>,
        separated: bool,
    ) -> ParsedBody {
        self.nesting -= 1;
        self.declared = self.outer_scopes.pop().expect("balanced scope stack");
        ParsedBody {
            statements,
            result,
            separated,
        }
    }

    fn advance_block_body(
        &mut self,
        closer: Option<&'static str>,
        no_result: bool,
        at_top: bool,
        mut statements: Vec<Statement>,
        mut separated: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        loop {
            self.lexer.skip_whitespace()?;
            let next = self.lexer.peek_token()?;
            if let Some(c) = closer
                && next.is_punct(c)
            {
                self.lexer.next_token()?;
                return Ok(Step::Done(Ret::Body(
                    self.finish_block_scope(statements, None, separated),
                )));
            }
            if next.kind == FlanTokenKind::End {
                if let Some(c) = closer {
                    return Err(self.mismatch(&next, &format!("`{c}`")));
                }
                return Ok(Step::Done(Ret::Body(
                    self.finish_block_scope(statements, None, separated),
                )));
            }

            self.lexer.end_at_line_breaks();
            let mut first = self.lexer.next_token()?;

            if first.kind == FlanTokenKind::DocComment {
                return Err(ParseError::Unsupported(
                    "Doc comments (`---`) are not supported yet.".into(),
                ));
            }

            if first.is_word(self.src(), "import") {
                if !(at_top && self.imports_open) {
                    return Err(self.syn_msg(
                        first.pos,
                        "Cannot use `import` except at the top of a program, before its other statements.",
                    ));
                }
                let decl = self.parse_import_rest(&first)?;
                self.imports.push(decl);
                let _ = self.consume_punct(";")?;
                continue;
            } else if at_top {
                self.imports_open = false;
            }

            if first.is_word(self.src(), "export") {
                return Err(self.syn_msg(
                    first.pos,
                    "Cannot use `export` except at the top level of a module.",
                ));
            }

            let marked_unused = if first.is_word(self.src(), "unused") {
                let mark_pos = first.pos;
                first = self.lexer.next_token()?;
                Some(mark_pos)
            } else {
                None
            };

            if first.is_punct("=>") {
                if let Some(mark_pos) = marked_unused {
                    return Err(self.unused_not_definition(mark_pos));
                }
                if no_result {
                    return Err(self.syn_msg(first.pos, "Cannot give a result in this function."));
                }
                self.lexer.end_at_line_breaks();
                self.lexer.skip_to_token()?;
                let opt = self.consume_punct("?")?.is_some();
                stack.push(ParseFrame::BlockBody {
                    closer,
                    no_result,
                    at_top,
                    statements,
                    separated,
                    pending: BlockPending::Result {
                        arrow_pos: first.pos,
                        opt,
                    },
                });
                if opt {
                    self.skip_to_operand(true)?;
                    stack.push(ParseFrame::MarkedResult { in_list: true });
                    return Ok(Step::Call(Task::Operand {
                        in_list: true,
                        closer,
                        comma_ends: false,
                        given: None,
                    }));
                }
                return Ok(Step::Call(Task::Expr {
                    in_list: true,
                    closer,
                    comma_ends: false,
                    given: None,
                }));
            }

            if first.is_word(self.src(), "const") || first.is_word(self.src(), "let") {
                let is_let = first.text(self.src()) == "let";
                self.lexer.end_at_line_breaks();

                let name_mark = self.consume_punct("?")?;
                let name_tok = self.lexer.next_token()?;
                let name = self.binding_name_of(&name_tok)?;
                let name_span = self.span_of(name_tok.pos, name_tok.end);

                if self.declared.contains_key(&name) {
                    return Err(self.syn_msg(
                        name_tok.pos,
                        format!("Cannot declare `{}` twice.", reference_text_of(&name)),
                    ));
                }

                self.lexer.end_at_line_breaks();
                let (guard, optional) =
                    self.parse_binding_guard(name_mark.as_ref(), BinderKind::Declaration)?;
                self.lexer.end_at_line_breaks();

                if is_let && !self.lexer.peek_token()?.is_punct("=") {
                    if !optional {
                        let shown = reference_text_of(&name);
                        let opt_form = match &guard {
                            None => format!("let ?{shown}"),
                            Some(g) => {
                                format!("let {shown} :: ?{}", reference_text_of(&g.name))
                            }
                        };
                        return Err(self.syn_msg(
                            name_tok.pos,
                            format!(
                                "Cannot declare `{shown}` without a value: only `{opt_form}` may omit it."
                            ),
                        ));
                    }
                    let span = self.span_from(first.pos);
                    self.declared.insert(name.clone(), DeclKind::LetOpt);
                    statements.push(Statement::Let {
                        name,
                        name_span,
                        optional: true,
                        guard,
                        unused: marked_unused.is_some(),
                        value: None,
                        span,
                    });
                    if self.consume_punct(";")?.is_some() {
                        separated = true;
                    }
                    continue;
                }

                self.expect_punct("=", None)?;
                self.lexer.end_at_line_breaks();
                self.lexer.skip_to_token()?;

                stack.push(ParseFrame::BlockBody {
                    closer,
                    no_result,
                    at_top,
                    statements,
                    separated,
                    pending: BlockPending::Decl {
                        is_let,
                        optional,
                        guard,
                        name,
                        name_span,
                        keyword_pos: first.pos,
                        marked_unused,
                    },
                });
                return Ok(Step::Call(Task::Expr {
                    in_list: true,
                    closer,
                    comma_ends: false,
                    given: None,
                }));
            }

            // Expression statement (or assignment).
            let signed = is_signed_start(&first, self.src());
            let first_pos = first.pos;
            let first_was_paren = first.is_punct("(");
            stack.push(ParseFrame::BlockBody {
                closer,
                no_result,
                at_top,
                statements,
                separated,
                pending: BlockPending::ExprStmtPrimary {
                    first_pos,
                    first_was_paren,
                    signed,
                    marked_unused,
                },
            });
            return Ok(Step::Call(Task::Primary {
                token: first,
                closer,
                in_list: true,
                comma_ends: false,
            }));
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn start_assignment(
        &mut self,
        name: Wtf8String,
        name_span: Span,
        first_pos: usize,
        marked_unused: Option<usize>,
        closer: Option<&'static str>,
        no_result: bool,
        at_top: bool,
        statements: Vec<Statement>,
        separated: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let kind = self.declaration_of(&name);
        let peek = self.lexer.peek_token()?;

        // At a REPL entry's top level, plain `x = expr` on an undeclared name
        // declares `x` as a `let`.
        if self.mode == ParseMode::Repl
            && self.outer_scopes.len() == 1
            && kind.is_none()
            && peek.is_punct("=")
        {
            self.lexer.next_token()?; // consume `=`
            self.lexer.end_at_line_breaks();
            self.lexer.skip_to_token()?;
            stack.push(ParseFrame::BlockBody {
                closer,
                no_result,
                at_top,
                statements,
                separated,
                pending: BlockPending::ReplImplicitLet {
                    name,
                    name_span,
                    first_pos,
                    marked_unused,
                },
            });
            return Ok(Step::Call(Task::Expr {
                in_list: true,
                closer,
                comma_ends: false,
                given: None,
            }));
        }

        if !matches!(kind, Some(DeclKind::Let | DeclKind::LetOpt)) {
            let msg = if let Some(ns_display) = self.namespace_binding_display(&name) {
                format!("Cannot bind import `{ns_display}`.")
            } else {
                let shown = reference_text_of(&name);
                match kind {
                    None => format!("Cannot assign to undeclared variable `{shown}`."),
                    Some(DeclKind::Const) => format!("Cannot bind `const {shown}`."),
                    Some(DeclKind::Function) => format!("Cannot bind function `{shown}`."),
                    Some(DeclKind::Argument) => format!("Cannot bind argument `{shown}`."),
                    Some(DeclKind::Catch) => format!("Cannot bind catch name `{shown}`."),
                    Some(DeclKind::Import | DeclKind::Namespace) => {
                        format!("Cannot bind import `{shown}`.")
                    }
                    Some(DeclKind::Let | DeclKind::LetOpt) => unreachable!(),
                }
            };
            return Err(self.syn_msg(first_pos, msg));
        }

        let op_tok = self.lexer.next_token()?;
        let op_str = match op_tok.kind {
            FlanTokenKind::Punct(s) => s,
            _ => unreachable!(),
        };

        self.lexer.end_at_line_breaks();
        self.lexer.skip_to_token()?;

        if op_str != "=" {
            let compound = match op_str {
                "+=" => CompoundOp::Add,
                "-=" => CompoundOp::Sub,
                "*=" => CompoundOp::Mul,
                "/=" => CompoundOp::Div,
                "%=" => CompoundOp::Rem,
                "**=" => CompoundOp::Pow,
                "&=" => CompoundOp::BitAnd,
                "|=" => CompoundOp::BitOr,
                "^=" => CompoundOp::BitXor,
                "<<=" => CompoundOp::Shl,
                ">>=" => CompoundOp::Shr,
                _ => unreachable!(),
            };
            stack.push(ParseFrame::BlockBody {
                closer,
                no_result,
                at_top,
                statements,
                separated,
                pending: BlockPending::Assign {
                    name,
                    name_span,
                    first_pos,
                    op: Some(compound),
                    optional_span: None,
                    marked_unused,
                },
            });
            return Ok(Step::Call(Task::Expr {
                in_list: true,
                closer,
                comma_ends: false,
                given: None,
            }));
        }

        let mark = self.consume_punct("?")?;
        if let Some(q_tok) = mark {
            if kind != Some(DeclKind::LetOpt) {
                let shown = reference_text_of(&name);
                return Err(self.syn_msg(
                    q_tok.pos,
                    format!(
                        "Cannot assign with `?` to `{shown}`: it is declared without `?`, so it may not hold `void`."
                    ),
                ));
            }
            let q_span = self.span_of(q_tok.pos, q_tok.end);
            stack.push(ParseFrame::BlockBody {
                closer,
                no_result,
                at_top,
                statements,
                separated,
                pending: BlockPending::Assign {
                    name,
                    name_span,
                    first_pos,
                    op: None,
                    optional_span: Some(q_span),
                    marked_unused,
                },
            });
            self.skip_to_operand(true)?;
            stack.push(ParseFrame::MarkedResult { in_list: true });
            return Ok(Step::Call(Task::Operand {
                in_list: true,
                closer,
                comma_ends: false,
                given: None,
            }));
        }

        stack.push(ParseFrame::BlockBody {
            closer,
            no_result,
            at_top,
            statements,
            separated,
            pending: BlockPending::Assign {
                name,
                name_span,
                first_pos,
                op: None,
                optional_span: None,
                marked_unused,
            },
        });
        Ok(Step::Call(Task::Expr {
            in_list: true,
            closer,
            comma_ends: false,
            given: None,
        }))
    }

    #[cold]
    fn unused_not_definition(&self, pos: usize) -> ParseError {
        self.syn_msg(
            pos,
            "Cannot mark anything unused but a definition: a `const`, `let`, function, or class statement, an argument, a catch name, or a class's variable, helper function, or member class.",
        )
    }

    // -----------------------------------------------------------------------
    // Expressions, operator chains, and postfix loop
    // -----------------------------------------------------------------------

    #[allow(clippy::too_many_arguments)]
    fn finish_expr(
        &mut self,
        expr: Expr,
        bare_form: Option<(&'static str, usize)>,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        start: usize,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if in_list {
            self.lexer.end_at_line_breaks();
        }
        if self.consume_punct("?")?.is_none() {
            return Ok(Step::Done(Ret::Expr(ParsedExpr { expr, bare_form })));
        }
        self.check_not_bare(bare_form)?;
        self.skip_to_operand(in_list)?;
        let first = self.lexer.peek_token()?;
        if (first.is_punct("[") || first.is_punct("(")) && !self.colon_ahead(comma_ends)? {
            return Err(self.syn_msg(
                first.pos,
                format!(
                    "Cannot use `{}` after a `?` test without parentheses.",
                    visible_of(first.text(self.src()))
                ),
            ));
        }
        stack.push(ParseFrame::ConditionalThen {
            in_list,
            closer,
            comma_ends,
            test_start: start,
            test: expr,
        });
        Ok(Step::Call(Task::Expr {
            in_list,
            closer: Some(":"),
            comma_ends,
            given: None,
        }))
    }

    fn colon_ahead(&mut self, comma_ends: bool) -> Result<bool, ParseError> {
        let mark = self.lexer.mark();
        let saved_line = self.lexer.save_line_mode();
        let res = (|| -> Result<bool, SyntaxError> {
            let mut depth = 0usize;
            loop {
                let tok = self.next_past_template()?;
                if tok.kind == FlanTokenKind::End {
                    return Ok(depth > 0);
                }
                if tok.is_punct("(") || tok.is_punct("[") || tok.is_punct("{") {
                    depth += 1;
                } else if tok.is_closer() {
                    if depth == 0 {
                        return Ok(false);
                    }
                    depth -= 1;
                } else if depth == 0 {
                    if tok.is_punct(":") {
                        return Ok(true);
                    }
                    if tok.is_punct(";") || (comma_ends && tok.is_punct(",")) {
                        return Ok(false);
                    }
                }
            }
        })();
        self.lexer.reset(mark);
        self.lexer.unsuspend_line_mode(saved_line);
        Ok(res?)
    }

    fn next_past_template(&mut self) -> Result<FlanToken, SyntaxError> {
        let tok = self.lexer.next_token()?;
        if let FlanTokenKind::TemplateOpen(opener) = tok.kind {
            self.skip_template_rest(opener)?;
        }
        Ok(tok)
    }

    fn skip_template_rest(&mut self, opener: TemplateOpener) -> Result<(), SyntaxError> {
        if opener.empty {
            return Ok(());
        }
        let mut state = TemplateState::new(opener);
        while self.lexer.read_template_piece(&mut state)?.close.is_none() {
            let saved = self.lexer.suspend_line_mode();
            let mut depth = 1usize;
            while depth > 0 {
                let inner = self.next_past_template()?;
                if inner.kind == FlanTokenKind::End {
                    break;
                } else if inner.is_punct("(") || inner.is_punct("[") || inner.is_punct("{") {
                    depth += 1;
                } else if inner.is_closer() {
                    depth -= 1;
                }
            }
            self.lexer.unsuspend_line_mode(saved);
        }
        self.lexer.mark_operand_end();
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn continue_postfix(
        &mut self,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        start: usize,
        signed: bool,
        mut node: Expr,
        mut prefix_op: Option<&'static str>,
        mut bare_form: Option<(&'static str, usize)>,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        loop {
            if in_list {
                self.lexer.end_at_line_breaks();
            }

            let next = self.lexer.peek_token()?;
            if (in_list && next.is_punct(";"))
                || closer.is_some_and(|c| next.is_punct(c))
                || (closer == Some("]") && is_slice_token(&next))
                || (comma_ends && next.is_punct(","))
                || (next.is_punct("?") && !self.presence_test_ahead()?)
            {
                return Ok(Step::Done(Ret::Operand(ParsedOperand {
                    expr: node,
                    start,
                    end: self.lexer.last_token_end(),
                    operator: None,
                    prefix_op,
                    bare_form,
                    signed,
                })));
            }

            let prev_end = self.lexer.last_token_end();
            let token = self.lexer.next_token()?;

            if token.kind != FlanTokenKind::End
                && let Some((word, _)) = bare_form
            {
                return Err(self.form_not_operand(word, token.pos));
            }

            if token.kind == FlanTokenKind::End {
                if let Some(c) = closer
                    && !in_list
                {
                    return Err(self.mismatch(&token, &expression_ends(c, comma_ends)));
                }
                return Ok(Step::Done(Ret::Operand(ParsedOperand {
                    expr: node,
                    start,
                    end: prev_end,
                    operator: None,
                    prefix_op,
                    bare_form,
                    signed,
                })));
            } else if token.is_punct("[") {
                let first = self.lexer.peek_token()?;
                if first.is_punct("...") {
                    return Err(self.syn_msg(
                        first.pos,
                        "Cannot use a spread in a bracket form; write it in a method call, `.\"op []\"(...)`.",
                    ));
                }
                if is_slice_token(&first) {
                    let sep = self.lexer.next_token()?;
                    let exclusive = sep.is_punct("..!");
                    if self.lexer.peek_token()?.is_punct("]") {
                        let s = sep.text(self.src());
                        return Err(self.syn_msg(
                            sep.pos,
                            format!(
                                "A slice needs a start, an end, or both; `x[{s}]` would be `x` itself."
                            ),
                        ));
                    }
                    stack.push(ParseFrame::OperandPostfix {
                        in_list,
                        closer,
                        comma_ends,
                        start,
                        signed,
                        node,
                        pending: PostfixPending::SliceEnd {
                            start_expr: None,
                            exclusive,
                        },
                    });
                    return Ok(Step::Call(Task::Expr {
                        in_list: false,
                        closer: Some("]"),
                        comma_ends: false,
                        given: None,
                    }));
                }
                stack.push(ParseFrame::OperandPostfix {
                    in_list,
                    closer,
                    comma_ends,
                    start,
                    signed,
                    node,
                    pending: PostfixPending::Index,
                });
                return Ok(Step::Call(Task::Expr {
                    in_list: false,
                    closer: Some("]"),
                    comma_ends: false,
                    given: None,
                }));
            } else if token.is_punct(".") {
                let (name, name_span) = self.parse_member_name()?;
                if self.consume_punct("(")?.is_some() {
                    let peek_arg = self.lexer.peek_token()?;
                    if peek_arg.is_punct("*") {
                        return Err(self.syn_msg(
                            peek_arg.pos,
                            "Cannot apply a message in a method call: to apply one to the value of a getter, write `(<target>.<name>)(*<message>)`.",
                        ));
                    }
                    stack.push(ParseFrame::OperandPostfix {
                        in_list,
                        closer,
                        comma_ends,
                        start,
                        signed,
                        node,
                        pending: PostfixPending::CallArgs {
                            call_kind: CallKind::Method { name, name_span },
                        },
                    });
                    return Ok(Step::Call(Task::ArgList { closer: ")" }));
                } else {
                    let span = self.span_from(start);
                    node = Expr::Get {
                        target: Box::new(node),
                        name,
                        name_span,
                        span,
                    };
                }
            } else if token.is_punct("(") {
                if self.lexer.peek_token()?.is_punct("*") {
                    let star = self.lexer.next_token()?;
                    stack.push(ParseFrame::OperandPostfix {
                        in_list,
                        closer,
                        comma_ends,
                        start,
                        signed,
                        node,
                        pending: PostfixPending::ApplyMessage { star_pos: star.pos },
                    });
                    return Ok(Step::Call(Task::Expr {
                        in_list: false,
                        closer: Some(")"),
                        comma_ends: true,
                        given: None,
                    }));
                }
                stack.push(ParseFrame::OperandPostfix {
                    in_list,
                    closer,
                    comma_ends,
                    start,
                    signed,
                    node,
                    pending: PostfixPending::CallArgs {
                        call_kind: CallKind::Call,
                    },
                });
                return Ok(Step::Call(Task::ArgList { closer: ")" }));
            } else if is_binary_operator(&token, self.src()) {
                let op_text = token.text(self.src()).to_string();
                self.lexer.set_pos(token.pos);
                self.lexer.set_last_token_end(prev_end);
                return Ok(Step::Done(Ret::Operand(ParsedOperand {
                    expr: node,
                    start,
                    end: prev_end,
                    operator: Some(op_text),
                    prefix_op,
                    bare_form,
                    signed,
                })));
            } else if token.is_punct("?") {
                // Presence test `x?` (`LanguageParser.#parseOperand`).
                let span = self.span_from(start);
                node = Expr::IsPresent {
                    expr: Box::new(node),
                    span,
                };
                prefix_op = Some("?");
                bare_form = None;
                if in_list {
                    self.lexer.end_at_line_breaks();
                }
                let after = self.lexer.peek_token()?;
                if after.is_punct(".") || after.is_punct("[") || after.is_punct("(") {
                    return Err(self.syn_msg(
                        after.pos,
                        format!(
                            "Cannot use `{}` after a `?` test without parentheses.",
                            visible_of(after.text(self.src()))
                        ),
                    ));
                }
                continue;
            } else {
                return Err(self.after_operand_error(
                    &token,
                    in_list,
                    closer,
                    comma_ends,
                    in_list && self.statement_nesting == Some(self.nesting),
                ));
            }

            prefix_op = None;
            bare_form = None;
        }
    }

    // -----------------------------------------------------------------------
    // Unified argument lists (`LanguageParser.#parseArgs`)
    // -----------------------------------------------------------------------

    fn start_next_arg(
        &mut self,
        closer: &'static str,
        mut args: Vec<(CallArg, Span)>,
        mut seen_keys: HashSet<Wtf8String>,
        mut had_keyword: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        self.lexer.skip_whitespace()?;
        let tok = self.lexer.next_token()?;
        let arg_start = tok.pos;

        if tok.is_punct("...") {
            if self.consume_punct(":")?.is_some() {
                stack.push(ParseFrame::ArgList {
                    closer,
                    args,
                    seen_keys,
                    had_keyword,
                    pending: ArgPending::KeywordSpread {
                        spread_pos: arg_start,
                    },
                });
                return Ok(Step::Call(Task::Expr {
                    in_list: false,
                    closer: Some(closer),
                    comma_ends: true,
                    given: None,
                }));
            }
            stack.push(ParseFrame::ArgList {
                closer,
                args,
                seen_keys,
                had_keyword,
                pending: ArgPending::Spread {
                    spread_pos: arg_start,
                },
            });
            return Ok(Step::Call(Task::Expr {
                in_list: false,
                closer: Some(closer),
                comma_ends: true,
                given: None,
            }));
        }

        if tok.is_punct("*") {
            return Err(self.syn_msg(
                tok.pos,
                "Cannot use `*` except as the only argument of a call, as `<target>(*<message>)`.",
            ));
        }

        if tok.is_punct("?") {
            stack.push(ParseFrame::ArgList {
                closer,
                args,
                seen_keys,
                had_keyword,
                pending: ArgPending::OptionalPositional {
                    mark_pos: arg_start,
                },
            });
            self.lexer.skip_whitespace()?;
            stack.push(ParseFrame::MarkedOperand {
                closer,
                comma_ends: true,
            });
            return Ok(Step::Call(Task::Operand {
                in_list: false,
                closer: Some(closer),
                comma_ends: true,
                given: None,
            }));
        }

        // Keyword shorthand `:name` or `:?name`.
        if tok.is_punct(":") {
            let opt_mark = self.consume_punct("?")?;
            let name_tok = self.lexer.next_token()?;
            let name = self.name_from(&name_tok, false)?;
            let key_span = self.span_from(arg_start);
            let var_ref = self.reference_of(name.clone(), name_tok.pos)?.expr;
            if !seen_keys.insert(name.clone()) {
                return Err(self.syn_msg(
                    arg_start,
                    format!(
                        "Cannot give the keyword argument `{}` twice.",
                        content_of_wtf8(&name)
                    ),
                ));
            }
            had_keyword = true;
            let value = if let Some(q) = opt_mark {
                KeywordArgValue::Optional {
                    expr: var_ref,
                    span: self.span_from(q.pos),
                }
            } else {
                KeywordArgValue::Expr(var_ref)
            };
            let arg_span = self.span_from(arg_start);
            args.push((
                CallArg::Keyword {
                    key: RecordKey::Static(name),
                    key_span,
                    value: Box::new(value),
                    span: arg_span.clone(),
                },
                arg_span,
            ));
            return self.after_arg(closer, args, seen_keys, had_keyword, stack);
        }

        // Static keyword `<name>:` or `"<name>":` (with or without space before `:`).
        if matches!(
            tok.kind,
            FlanTokenKind::Word { .. } | FlanTokenKind::String(_)
        ) {
            let is_kw = match &tok.kind {
                FlanTokenKind::String(_) => self.consume_punct(":")?.is_some(),
                FlanTokenKind::Word { .. } => {
                    if self.consume_format_prefix(&tok)?.is_some() {
                        true
                    } else {
                        self.consume_punct(":")?.is_some()
                    }
                }
                _ => false,
            };
            if is_kw {
                let key_name = self.member_name_from_token(&tok)?;
                let key_span = self.span_of(tok.pos, tok.end);
                return self.start_keyword_arg_val(
                    closer,
                    args,
                    seen_keys,
                    had_keyword,
                    RecordKey::Static(key_name),
                    key_span,
                    arg_start,
                    stack,
                );
            }
        }

        // Parenthesized expression or computed keyword `(<expr>): <val>`.
        if tok.is_punct("(") {
            stack.push(ParseFrame::ArgList {
                closer,
                args,
                seen_keys,
                had_keyword,
                pending: ArgPending::ParenOrComputedKey {
                    open_pos: tok.pos,
                    arg_start,
                },
            });
            return Ok(Step::Call(Task::Expr {
                in_list: false,
                closer: Some(")"),
                comma_ends: false,
                given: None,
            }));
        }

        // General positional expression.
        self.lexer.set_pos(tok.pos);
        stack.push(ParseFrame::ArgList {
            closer,
            args,
            seen_keys,
            had_keyword,
            pending: ArgPending::Positional { arg_start },
        });
        Ok(Step::Call(Task::Expr {
            in_list: false,
            closer: Some(closer),
            comma_ends: true,
            given: None,
        }))
    }

    #[allow(clippy::too_many_arguments)]
    fn start_keyword_arg_val(
        &mut self,
        closer: &'static str,
        args: Vec<(CallArg, Span)>,
        seen_keys: HashSet<Wtf8String>,
        had_keyword: bool,
        key: RecordKey,
        key_span: Span,
        key_start: usize,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        self.lexer.skip_whitespace()?;
        if let Some(q) = self.consume_punct("?")? {
            stack.push(ParseFrame::ArgList {
                closer,
                args,
                seen_keys,
                had_keyword,
                pending: ArgPending::KeywordVal {
                    key,
                    key_span,
                    key_start,
                    is_opt: true,
                    opt_pos: q.pos,
                },
            });
            self.lexer.skip_whitespace()?;
            stack.push(ParseFrame::MarkedOperand {
                closer,
                comma_ends: true,
            });
            return Ok(Step::Call(Task::Operand {
                in_list: false,
                closer: Some(closer),
                comma_ends: true,
                given: None,
            }));
        }
        stack.push(ParseFrame::ArgList {
            closer,
            args,
            seen_keys,
            had_keyword,
            pending: ArgPending::KeywordVal {
                key,
                key_span,
                key_start,
                is_opt: false,
                opt_pos: 0,
            },
        });
        Ok(Step::Call(Task::Expr {
            in_list: false,
            closer: Some(closer),
            comma_ends: true,
            given: None,
        }))
    }

    fn after_arg(
        &mut self,
        closer: &'static str,
        args: Vec<(CallArg, Span)>,
        seen_keys: HashSet<Wtf8String>,
        had_keyword: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let sep = self.lexer.next_token()?;
        if sep.is_punct(closer) {
            return Ok(Step::Done(Ret::ArgList(args)));
        }
        if !sep.is_punct(",") {
            return Err(self.mismatch(&sep, &format!("`,` or `{closer}`")));
        }
        let after = self.lexer.peek_token()?;
        let _ = self.after_comma(&sep, after, closer)?;
        self.start_next_arg(closer, args, seen_keys, had_keyword, stack)
    }

    fn presence_test_ahead(&mut self) -> Result<bool, ParseError> {
        let mark = self.lexer.mark();
        let res = (|| -> Result<bool, ParseError> {
            let _ = self.lexer.next_token()?;
            let after = self.lexer.next_token()?;
            Ok(!starts_operand(&after, self.src()))
        })();
        self.lexer.reset(mark);
        res
    }

    fn check_no_prefix_left(
        &self,
        prefix_op: Option<&'static str>,
        op: &str,
        pos: usize,
    ) -> Result<(), ParseError> {
        if let Some(p) = prefix_op
            && p != "?"
        {
            return Err(self.mixed_operators(p, op, pos));
        }
        Ok(())
    }

    fn check_not_bare(&self, bare: Option<(&'static str, usize)>) -> Result<(), ParseError> {
        if let Some((word, pos)) = bare {
            return Err(self.form_not_operand(word, pos));
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn step_void_wrangler(
        &mut self,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        start: usize,
        operands: Vec<Expr>,
        cur_op: Option<String>,
        cur_prefix: Option<&'static str>,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if let Some(op) = cur_op {
            let tok = self.lexer.next_token()?;
            if op != "??" {
                return Err(self.mixed_operators("??", &op, tok.pos));
            }
            if let Some(p) = cur_prefix {
                return Err(self.mixed_operators(p, "??", tok.pos));
            }
            self.skip_to_operand(in_list)?;
            stack.push(ParseFrame::ExprVoidWrangler {
                in_list,
                closer,
                comma_ends,
                start,
                operands,
            });
            return Ok(Step::Call(Task::Operand {
                in_list,
                closer,
                comma_ends,
                given: None,
            }));
        }
        let span = self.span_from(start);
        self.finish_expr(
            Expr::VoidWrangler { operands, span },
            None,
            in_list,
            closer,
            comma_ends,
            start,
            stack,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn step_logical(
        &mut self,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        first_op: String,
        mut operands: Vec<(Expr, usize, usize)>,
        mut ops: Vec<String>,
        cur_op: Option<String>,
        cur_prefix: Option<&'static str>,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if let Some(op) = cur_op {
            let tok = self.lexer.next_token()?;
            let info = binary_op_info(&op);
            let is_conjunct = info.is_some_and(|i| i.conjunct);
            let prev_is_conjunct = ops
                .last()
                .and_then(|p| binary_op_info(p))
                .is_some_and(|i| i.conjunct);

            if !is_conjunct && !info.is_some_and(|i| i.cluster == OpCluster::Boolean) {
                return Err(self.mixed_operators(&first_op, &op, tok.pos));
            }
            if is_conjunct && prev_is_conjunct {
                return Err(self.syn_msg(tok.pos, "Cannot chain comparison operators."));
            }
            if is_conjunct {
                self.check_no_prefix_left(cur_prefix, &op, tok.pos)?;
            }

            ops.push(op);
            self.skip_to_operand(in_list)?;
            stack.push(ParseFrame::ExprLogical {
                in_list,
                closer,
                comma_ends,
                first_op,
                operands,
                ops,
            });
            return Ok(Step::Call(Task::Operand {
                in_list,
                closer,
                comma_ends,
                given: None,
            }));
        }

        let fold_pass = |operands: &mut Vec<(Expr, usize, usize)>,
                         ops: &mut Vec<String>,
                         pred: fn(&str) -> bool| {
            let mut new_operands = Vec::with_capacity(operands.len());
            let mut new_ops = Vec::with_capacity(ops.len());
            {
                let mut op_iter = ops.drain(..);
                let mut val_iter = operands.drain(..);
                let mut acc = val_iter.next().expect("non-empty operands");
                for op in op_iter.by_ref() {
                    let rhs = val_iter.next().expect("matching rhs");
                    if pred(&op) {
                        let span = self.span_of(acc.1, rhs.2);
                        let bin_op = str_to_binary_op(&op).expect("supported logical/cmp op");
                        acc = (
                            Expr::Binary {
                                op: bin_op,
                                left: Box::new(acc.0),
                                right: Box::new(rhs.0),
                                span,
                            },
                            acc.1,
                            rhs.2,
                        );
                    } else {
                        new_operands.push(acc);
                        new_ops.push(op);
                        acc = rhs;
                    }
                }
                new_operands.push(acc);
            }
            *operands = new_operands;
            *ops = new_ops;
        };

        fold_pass(&mut operands, &mut ops, |op| {
            binary_op_info(op).is_some_and(|i| i.conjunct)
        });
        fold_pass(&mut operands, &mut ops, |op| op == "&&");
        fold_pass(&mut operands, &mut ops, |op| op == "||");

        let (expr, start, _) = operands.pop().expect("single folded expr");
        self.finish_expr(expr, None, in_list, closer, comma_ends, start, stack)
    }

    #[allow(clippy::too_many_arguments)]
    fn step_leveled(
        &mut self,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        first_op: String,
        cluster: OpCluster,
        mut operands: Vec<(Expr, usize, usize, bool)>,
        mut ops: Vec<String>,
        mut op_positions: Vec<usize>,
        cur_op: Option<String>,
        cur_prefix: Option<&'static str>,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if let Some(op) = cur_op {
            let tok = self.lexer.next_token()?;
            let info = binary_op_info(&op);
            if info.is_none_or(|i| i.cluster != cluster || i.level == 0) {
                return Err(self.mixed_operators(&first_op, &op, tok.pos));
            }
            if cluster == OpCluster::Coercion {
                self.check_no_prefix_left(cur_prefix, &op, tok.pos)?;
            }

            ops.push(op);
            op_positions.push(tok.pos);
            self.skip_to_operand(in_list)?;
            stack.push(ParseFrame::ExprLeveled {
                in_list,
                closer,
                comma_ends,
                first_op,
                cluster,
                operands,
                ops,
                op_positions,
            });
            return Ok(Step::Call(Task::Operand {
                in_list,
                closer,
                comma_ends,
                given: None,
            }));
        }

        // Check signed base of `**` before joining.
        for (i, op) in ops.iter().enumerate() {
            if op == "**" && operands[i].3 {
                return Err(self.syn_msg(
                    op_positions[i],
                    "Cannot use a signed operand as the base of `**` without parentheses.",
                ));
            }
        }

        // Fold levels 4..=1 in O(N) time; only `**` (arithmetic level 3) is
        // right-associative.
        for level in [4u8, 3u8, 2u8, 1u8] {
            if cluster == OpCluster::Arithmetic && level == 3 {
                let mut rev_vals: Vec<(Expr, usize, usize, bool)> = Vec::new();
                let mut rev_ops: Vec<String> = Vec::new();
                let mut acc = operands.pop().expect("non-empty operands");
                while let Some(op) = ops.pop() {
                    let lhs = operands.pop().expect("matching lhs");
                    if binary_op_info(&op).is_some_and(|i| i.level == 3) {
                        let span = self.span_of(lhs.1, acc.2);
                        acc = (
                            Expr::Binary {
                                op: BinaryOp::Pow,
                                left: Box::new(lhs.0),
                                right: Box::new(acc.0),
                                span,
                            },
                            lhs.1,
                            acc.2,
                            lhs.3,
                        );
                    } else {
                        rev_vals.push(acc);
                        rev_ops.push(op);
                        acc = lhs;
                    }
                }
                rev_vals.push(acc);
                rev_vals.reverse();
                rev_ops.reverse();
                operands = rev_vals;
                ops = rev_ops;
            } else {
                let mut new_vals = Vec::with_capacity(operands.len());
                let mut new_ops = Vec::with_capacity(ops.len());
                {
                    let mut val_iter = operands.drain(..);
                    let mut acc = val_iter.next().expect("non-empty operands");
                    for op in ops.drain(..) {
                        let rhs = val_iter.next().expect("matching rhs");
                        if binary_op_info(&op).is_some_and(|i| i.level == level) {
                            let span = self.span_of(acc.1, rhs.2);
                            let bin_op = str_to_binary_op(&op).expect("supported leveled op");
                            acc = (
                                Expr::Binary {
                                    op: bin_op,
                                    left: Box::new(acc.0),
                                    right: Box::new(rhs.0),
                                    span,
                                },
                                acc.1,
                                rhs.2,
                                acc.3,
                            );
                        } else {
                            new_vals.push(acc);
                            new_ops.push(op);
                            acc = rhs;
                        }
                    }
                    new_vals.push(acc);
                }
                operands = new_vals;
                ops = new_ops;
            }
        }

        let (expr, start, _, _) = operands.pop().expect("single folded expr");
        self.finish_expr(expr, None, in_list, closer, comma_ends, start, stack)
    }

    fn skip_to_operand(&mut self, in_list: bool) -> Result<(), ParseError> {
        if in_list {
            self.lexer.end_at_line_breaks();
        }
        self.lexer.skip_to_token()?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Primary expressions (`LanguageParser.#primaryFrom`)
    // -----------------------------------------------------------------------

    fn start_primary(
        &mut self,
        token: FlanToken,
        closer: Option<&'static str>,
        in_list: bool,
        comma_ends: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let what = "an expression";

        match token.kind {
            FlanTokenKind::End => return Err(self.mismatch(&token, what)),
            FlanTokenKind::TemplateOpen(opener) => {
                return self.start_template(token.pos, opener, stack);
            }
            FlanTokenKind::DocComment => {
                return Err(ParseError::Unsupported(
                    "Doc comments (`---`) are not supported yet.".into(),
                ));
            }
            FlanTokenKind::Word { .. } => {
                if let Some(prefix) = self.consume_format_prefix(&token)? {
                    if closer == Some("]") && comma_ends {
                        return Err(self.syn_msg(
                            token.pos,
                            "An indexed entry's index must be an `int` literal or in parentheses.",
                        ));
                    }
                    return Err(self.syn_msg(
                        token.pos,
                        format!(
                            "Cannot use the format prefix `{}` in an expression.",
                            visible_of(&prefix)
                        ),
                    ));
                }

                let word = token.text(self.src());
                match word {
                    "const" | "let" => {
                        return Err(self.syn_msg(
                            token.pos,
                            format!("Cannot use `{word}` except to begin a statement."),
                        ));
                    }
                    "if" => {
                        let open_paren = self.expect_punct("(", None)?;
                        stack.push(ParseFrame::If {
                            in_list,
                            first_pos: token.pos,
                            kw_pos: token.pos,
                            branches: Vec::new(),
                            state: IfState::Test {
                                open_paren_pos: open_paren.pos,
                            },
                        });
                        return Ok(Step::Call(Task::Expr {
                            in_list: false,
                            closer: Some(")"),
                            comma_ends: false,
                            given: None,
                        }));
                    }
                    "else" => {
                        return Err(self.syn_msg(
                            token.pos,
                            "Cannot use `else` except after the `}` of an `if`, on the same line.",
                        ));
                    }
                    "block" => {
                        let name_tok = self.lexer.next_token()?;
                        let plain_name = self.name_from(&name_tok, true)?;
                        if self.is_variable_in_scope(&plain_name) {
                            return Err(self.syn_msg(
                                name_tok.pos,
                                format!(
                                    "Cannot use `{}` as both a block's name and a variable's name where both are in scope.",
                                    reference_text_of(&plain_name)
                                ),
                            ));
                        }
                        if in_list {
                            self.lexer.end_at_line_breaks();
                        }
                        let open = self.expect_punct("{", None)?;
                        let saved_line_mode = self.lexer.save_line_mode();
                        self.block_names.push(plain_name.clone());
                        stack.push(ParseFrame::NamedBlock {
                            kw_pos: token.pos,
                            open_pos: open.pos,
                            plain_name,
                            saved_line_mode,
                        });
                        return Ok(Step::Call(Task::BlockBody {
                            closer: Some("}"),
                            no_result: false,
                        }));
                    }
                    "breaker" => {
                        let name_tok = self.lexer.next_token()?;
                        let plain_name = self.name_from(&name_tok, false)?;
                        let name = breaker_name_of(&plain_name);
                        let span = self.span_from(token.pos);
                        return Ok(Step::Done(Ret::Primary(PrimaryResult::plain(Expr::Var {
                            name,
                            span,
                        }))));
                    }
                    "while" => {
                        let open_paren = self.expect_punct("(", None)?;
                        stack.push(ParseFrame::While {
                            in_list,
                            kw_pos: token.pos,
                            state: WhileState::Cond {
                                open_paren_pos: open_paren.pos,
                            },
                        });
                        return Ok(Step::Call(Task::Expr {
                            in_list: false,
                            closer: Some(")"),
                            comma_ends: false,
                            given: None,
                        }));
                    }
                    "fn" => {
                        return self.start_fn(token.pos, in_list, closer, comma_ends, stack);
                    }
                    "break" => {
                        return self.start_break(token.pos, in_list, closer, comma_ends, stack);
                    }
                    "continue" => {
                        if in_list {
                            self.lexer.end_at_line_breaks();
                        }
                        let next = self.lexer.peek_token()?;
                        if !ends_escape_form(&next, self.src()) {
                            return Err(
                                self.syn_msg(next.pos, "Cannot give a value to `continue`.")
                            );
                        }
                        let span = self.span_from(token.pos);
                        let call = Expr::MethodCall {
                            target: Box::new(Expr::Var {
                                name: Wtf8String::from("break continue"),
                                span: span.clone(),
                            }),
                            name: Wtf8String::from("break"),
                            name_span: Span::default(),
                            args: Vec::new(),
                            span,
                        };
                        return Ok(Step::Done(Ret::Primary(PrimaryResult {
                            expr: call,
                            prefix_op: None,
                            bare_form: Some(("continue", token.pos)),
                        })));
                    }
                    "return" => {
                        return self.start_return(token.pos, in_list, closer, comma_ends, stack);
                    }
                    "try" => {
                        if in_list {
                            self.lexer.end_at_line_breaks();
                        }
                        let open_brace = self.expect_punct("{", None)?;
                        let saved_line_mode = self.lexer.save_line_mode();
                        stack.push(ParseFrame::Try {
                            in_list,
                            kw_pos: token.pos,
                            state: TryState::Body {
                                open_brace_pos: open_brace.pos,
                                saved_line_mode,
                            },
                        });
                        return Ok(Step::Call(Task::BlockBody {
                            closer: Some("}"),
                            no_result: false,
                        }));
                    }
                    "catch" | "finally" => {
                        return Err(self.syn_msg(
                            token.pos,
                            format!(
                                "Cannot use `{word}` except after the `}}` of a `try`'s block, on the same line."
                            ),
                        ));
                    }
                    "throw" => {
                        return self.start_throw(token.pos, in_list, closer, comma_ends, stack);
                    }
                    "new" => {
                        return self.start_new(token.pos, stack);
                    }
                    "import" => {
                        return Err(self.syn_msg(
                            token.pos,
                            "Cannot use `import` except at the top of a program, before its other statements.",
                        ));
                    }
                    "this" => {
                        return Err(
                            self.syn_msg(token.pos, "Cannot use `this` outside a class's code.")
                        );
                    }
                    "super" => {
                        return Err(
                            self.syn_msg(token.pos, "Cannot use `super` outside a class's body.")
                        );
                    }
                    "class" | "final" => {
                        return Err(ParseError::Unsupported(
                            "Classes are not supported yet.".into(),
                        ));
                    }
                    "public" => {
                        return Err(self.syn_msg(
                            token.pos,
                            "Cannot use `public` except to begin a method in a class's body.",
                        ));
                    }
                    "static" => {
                        return Err(self.syn_msg(
                            token.pos,
                            "Cannot use `static` except to begin a static member in a class's body.",
                        ));
                    }
                    "extends" => {
                        return Err(self.syn_msg(
                            token.pos,
                            "Cannot use `extends` except after `class` or a class's name.",
                        ));
                    }
                    "void" => {
                        return Ok(Step::Done(Ret::Primary(PrimaryResult::plain(Expr::Void {
                            span: self.span_of(token.pos, token.end),
                        }))));
                    }
                    "true" | "false" | "null" | "undefined" | "infinity" | "nan" | "hole"
                    | "delete" | "as" | "instanceof" => {}
                    _ => {
                        let name = self.name_from(&token, false)?;
                        return Ok(Step::Done(Ret::Primary(
                            self.reference_of(name, token.pos)?,
                        )));
                    }
                }
            }
            FlanTokenKind::Punct(p) => match p {
                "(" => {
                    stack.push(ParseFrame::Paren {
                        open_pos: token.pos,
                    });
                    return Ok(Step::Call(Task::Expr {
                        in_list: false,
                        closer: Some(")"),
                        comma_ends: false,
                        given: None,
                    }));
                }
                "#" if word_form_ahead(self.lexer.inner(), "ident") => {
                    let name = self.parse_ident_form_rest()?;
                    return Ok(Step::Done(Ret::Primary(
                        self.reference_of(name, token.pos)?,
                    )));
                }
                "#" if self.lexer.inner().peek_byte() == Some(b'.')
                    && self.lexer.inner().peek_byte_at(1) != Some(b'.') =>
                {
                    return self.start_message_literal(token.pos, stack);
                }
                "!" | "~" | "+" | "-" => {
                    let mut ops = vec![token];
                    loop {
                        if in_list {
                            self.lexer.end_at_line_breaks();
                        }
                        let peek = self.lexer.peek_token()?;
                        if matches!(peek.kind, FlanTokenKind::Punct("!" | "~" | "+" | "-")) {
                            ops.push(self.lexer.next_token()?);
                        } else {
                            break;
                        }
                    }
                    self.nesting += 1;
                    stack.push(ParseFrame::Prefix { ops });
                    return Ok(Step::Call(Task::Operand {
                        in_list,
                        closer,
                        comma_ends,
                        given: None,
                    }));
                }
                "{" if self.block_ahead()? => {
                    let saved_line_mode = self.lexer.save_line_mode();
                    stack.push(ParseFrame::BlockExpr {
                        open_pos: token.pos,
                        saved_line_mode,
                    });
                    return Ok(Step::Call(Task::BlockBody {
                        closer: Some("}"),
                        no_result: false,
                    }));
                }
                "[" | "{" | "#" => {}
                _ => {
                    if closer.is_none() && token.is_closer() {
                        return Err(self.syn(SyntaxError::unmatched_closer(
                            token.text(self.src()),
                            self.loc(token.pos),
                        )));
                    }
                    return Err(self.mismatch(&token, what));
                }
            },
            FlanTokenKind::Number(_) | FlanTokenKind::String(_) | FlanTokenKind::Symbol(_) => {}
        }

        let start = token.pos;
        stack.push(ParseFrame::ValueToPrimary { start });
        Ok(Step::Call(Task::Value {
            token,
            position: None,
            parent_depth: 0,
        }))
    }

    // -----------------------------------------------------------------------
    // Imports, guards, control flow, functions, templates, messages, `new`
    // -----------------------------------------------------------------------

    fn parse_import_rest(&mut self, keyword: &FlanToken) -> Result<ImportDecl, ParseError> {
        if !self.lexer.peek_token()?.is_punct("{") {
            let name_tok = self.lexer.next_token()?;
            let name = self.name_from(&name_tok, true)?;
            if self.declared.contains_key(&name) {
                return Err(self.syn_msg(
                    name_tok.pos,
                    format!("Cannot declare `{}` twice.", reference_text_of(&name)),
                ));
            }
            let from = self.lexer.next_token()?;
            if !from.is_word(self.src(), "from") {
                return Err(self.mismatch(&from, "`from`"));
            }
            let source = self.parse_import_source()?;
            let end = self.lexer.peek_token()?;
            if end.kind != FlanTokenKind::End && !end.is_punct(";") {
                return Err(self.mismatch(&end, "end of statement"));
            }
            self.declared.insert(name.clone(), DeclKind::Namespace);
            self.namespace_order.push(name.clone());
            self.namespaces.insert(
                name.clone(),
                NamespaceRecord {
                    source: source.clone(),
                    is_prelude: false,
                    bindings: Vec::new(),
                },
            );
            return Ok(ImportDecl {
                source,
                namespace: Some(name),
                bindings: Vec::new(),
                span: self.span_from(keyword.pos),
            });
        }

        let open = self.expect_punct("{", None)?;
        let line_mode = self.lexer.save_line_mode();
        let mut bindings = Vec::new();
        let mut declared_names: Vec<Wtf8String> = Vec::new();

        loop {
            let key_tok = self.lexer.next_token()?;
            let (key, name_tok) = if matches!(
                key_tok.kind,
                FlanTokenKind::Word { .. } | FlanTokenKind::String(_)
            ) && self.lexer.peek_token()?.is_punct(":")
            {
                let k = self.member_name_from_token(&key_tok)?;
                self.lexer.next_token()?; // consume `:`
                (Some(k), self.lexer.next_token()?)
            } else {
                (None, key_tok)
            };

            let name = self.name_from(&name_tok, true)?;
            let key = key.unwrap_or_else(|| name.clone());

            if self.declared.contains_key(&name) || declared_names.contains(&name) {
                return Err(self.syn_msg(
                    name_tok.pos,
                    format!("Cannot declare `{}` twice.", reference_text_of(&name)),
                ));
            }

            bindings.push(ImportBinding {
                key,
                name: name.clone(),
                span: self.span_of(name_tok.pos, name_tok.end),
            });
            declared_names.push(name);

            let after = self.lexer.next_token()?;
            if after.is_punct("}") {
                break;
            }
            if !after.is_punct(",") {
                return Err(self.mismatch(&after, "`,` or `}`"));
            }
            self.lexer.skip_whitespace()?;
            let peek = self.lexer.peek_token()?;
            let _ = self.after_comma(&after, peek, "}")?;
        }

        self.lexer.restore_line_mode(line_mode, open.pos);

        let from = self.lexer.next_token()?;
        if !from.is_word(self.src(), "from") {
            return Err(self.mismatch(&from, "`from`"));
        }
        let source = self.parse_import_source()?;
        let end = self.lexer.peek_token()?;
        if end.kind != FlanTokenKind::End && !end.is_punct(";") {
            return Err(self.mismatch(&end, "end of statement"));
        }

        for name in declared_names {
            self.declared.insert(name, DeclKind::Import);
        }

        Ok(ImportDecl {
            source,
            namespace: None,
            bindings,
            span: self.span_from(keyword.pos),
        })
    }

    fn parse_import_source(&mut self) -> Result<Wtf8String, ParseError> {
        let what = "an import source, `<scheme>:<path>`";
        let scheme = self.lexer.next_token()?;
        let scheme_text = match scheme.kind {
            FlanTokenKind::Word { is_identifier: id }
                if id || is_identifier(scheme.text(self.src())) =>
            {
                scheme.text(self.src()).to_string()
            }
            _ => return Err(self.mismatch(&scheme, what)),
        };

        let colon = self.lexer.peek_token()?;
        if !colon.is_punct(":") || colon.pos != scheme.end {
            return Err(self.mismatch(&colon, "`:` right after the scheme"));
        }
        self.lexer.next_token()?;

        let path = self.lexer.peek_token()?;
        if !matches!(path.kind, FlanTokenKind::Word { .. }) || path.pos != colon.end {
            return Ok(Wtf8String::from(format!("{scheme_text}:")));
        }
        let FlanTokenKind::Word { is_identifier: id } = path.kind else {
            unreachable!();
        };
        let path_text = path.text(self.src()).to_string();
        if !id && !is_identifier(&path_text) {
            return Err(self.mismatch(&path, what));
        }
        self.lexer.next_token()?;
        Ok(Wtf8String::from(format!("{scheme_text}:{path_text}")))
    }

    fn parse_binding_guard(
        &mut self,
        name_mark: Option<&FlanToken>,
        binder: BinderKind,
    ) -> Result<(Option<GuardRef>, bool), ParseError> {
        if self.consume_punct("::")?.is_none() {
            return Ok((None, name_mark.is_some()));
        }
        let is_decl = binder == BinderKind::Declaration;
        if is_decl {
            self.lexer.end_at_line_breaks();
        }
        let mark = self.consume_punct("?")?;
        if mark.is_some() && is_decl {
            self.lexer.end_at_line_breaks();
        }
        let next = self.lexer.peek_token()?;
        if let Some(m) = &mark
            && binder == BinderKind::RestArgument
        {
            return Err(self.syn_msg(
                m.pos,
                "Cannot use `?` in the guard of a rest argument, which is never `void`.",
            ));
        }
        if next.is_word(self.src(), "void") {
            let msg = match (is_decl, mark.is_some()) {
                (true, true) => {
                    "Cannot use `void` after `?` in a declaration guard: write `?` before the declared name, and no guard, for one which may be any value or `void`."
                }
                (true, false) => "Cannot use `void` as a declaration guard.",
                (false, true) => {
                    "Cannot use `void` after `?` in an argument guard: write `?` before the argument's name, and no guard, for an optional argument of any value."
                }
                (false, false) => {
                    "Cannot use `void` as an argument guard: write `?` for an optional argument."
                }
            };
            return Err(self.syn_msg(next.pos, msg));
        }
        if let Some(nm) = name_mark {
            let msg = if is_decl {
                "Cannot use `?` before the name in a declaration which has a guard: write it before the guard, right after the `::`."
            } else {
                "Cannot use `?` before the name of an argument which has a guard: write it before the guard, right after the `::`."
            };
            return Err(self.syn_msg(nm.pos, msg));
        }
        let guard = self.parse_guard_name()?;
        Ok((Some(guard), mark.is_some()))
    }

    fn parse_guard_name(&mut self) -> Result<GuardRef, ParseError> {
        let tok = self.lexer.next_token()?;
        let name = self.name_from(&tok, false)?;
        if self.declaration_of(&name) == Some(DeclKind::Namespace)
            && !self.lexer.peek_token()?.is_punct(".")
        {
            let ns = reference_text_of(&name);
            return Err(self.syn_msg(
                tok.pos,
                format!(
                    "Cannot use namespace `{ns}` as a value; name one of its bindings, `{ns}.<name>`."
                ),
            ));
        }
        Ok(GuardRef {
            name,
            span: self.span_from(tok.pos),
        })
    }

    fn parse_result_guard(&mut self, in_list: bool) -> Result<ResultGuard, ParseError> {
        if in_list {
            self.lexer.end_at_line_breaks();
        }
        let mark = self.consume_punct("?")?;
        if mark.is_some() && in_list {
            self.lexer.end_at_line_breaks();
        }
        let next = self.lexer.peek_token()?;
        if next.is_word(self.src(), "void") {
            if mark.is_some() {
                return Err(self.syn_msg(
                    next.pos,
                    "Cannot use `void` after `?` in a result guard: write `:: void` for a function which has no result.",
                ));
            }
            let v = self.lexer.next_token()?;
            return Ok(ResultGuard::Void(self.span_of(v.pos, v.end)));
        }
        let guard = self.parse_guard_name()?;
        Ok(match mark {
            None => ResultGuard::Guard(guard),
            Some(m) => ResultGuard::Optional {
                guard,
                span: self.span_from(m.pos),
            },
        })
    }

    fn is_variable_in_scope(&self, name: &Wtf8String) -> bool {
        self.declared.contains_key(name) || self.outer_scopes.iter().any(|s| s.contains_key(name))
    }

    fn check_not_block_name(&self, name: &Wtf8String, pos: usize) -> Result<(), ParseError> {
        if self.block_names.contains(name) {
            return Err(self.syn_msg(
                pos,
                format!(
                    "Cannot use `{}` as both a block's name and a variable's name where both are in scope.",
                    reference_text_of(name)
                ),
            ));
        }
        Ok(())
    }

    fn binding_name_of(&mut self, token: &FlanToken) -> Result<Wtf8String, ParseError> {
        let name = self.name_from(token, true)?;
        self.check_not_block_name(&name, token.pos)?;
        Ok(name)
    }

    fn arg_name_of(
        &mut self,
        token: &FlanToken,
        unused_mark: Option<&FlanToken>,
    ) -> Result<Option<Wtf8String>, ParseError> {
        if token.is_punct("-") {
            if let Some(m) = unused_mark {
                return Err(self.syn_msg(
                    m.pos,
                    "Cannot mark the placeholder argument `-` `unused`: it binds nothing.",
                ));
            }
            return Ok(None);
        }
        Ok(Some(self.binding_name_of(token)?))
    }

    fn name_ahead_else_none(&mut self) -> Result<Option<Wtf8String>, ParseError> {
        let mark = self.lexer.mark();
        let res = (|| -> Result<Option<Wtf8String>, ParseError> {
            let tok = self.lexer.next_token()?;
            if let FlanTokenKind::Word { .. } = tok.kind {
                return Ok(Some(Wtf8String::from(tok.text(self.src()))));
            } else if tok.is_punct("#")
                && word_form_ahead(self.lexer.inner(), "ident")
                && let Ok(name) = self.parse_ident_form_rest()
            {
                return Ok(Some(name));
            }
            Ok(None)
        })();
        self.lexer.reset(mark);
        res
    }

    fn block_name_ahead(&mut self, in_list: bool) -> Result<bool, ParseError> {
        if self.block_names.is_empty() {
            return Ok(false);
        }
        if in_list {
            self.lexer.end_at_line_breaks();
        }
        let Some(name) = self.name_ahead_else_none()? else {
            return Ok(false);
        };
        Ok(self.block_names.contains(&name))
    }

    fn start_break(
        &mut self,
        kw_pos: usize,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let (target_name, target_span, form_text) = if self.block_name_ahead(in_list)? {
            let name_tok = self.lexer.next_token()?;
            let plain = self.name_from(&name_tok, false)?;
            let form = format!("break {}", reference_text_of(&plain));
            (breaker_name_of(&plain), self.span_from(kw_pos), form)
        } else {
            (
                Wtf8String::from("break break"),
                self.span_from(kw_pos),
                "break".to_string(),
            )
        };
        self.start_escape_value(
            kw_pos,
            "break",
            target_name,
            target_span,
            &form_text,
            in_list,
            closer,
            comma_ends,
            stack,
        )
    }

    fn start_return(
        &mut self,
        kw_pos: usize,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let Some(ctx) = self.return_uses.last_mut() else {
            return Err(self.syn_msg(kw_pos, "Cannot use `return` outside a function."));
        };
        ctx.used = true;
        let result_kind = ctx.result_kind;

        if in_list {
            self.lexer.end_at_line_breaks();
        }
        let next = self.lexer.peek_token()?;
        let marked = next.is_punct("?");
        let has_value = marked || !ends_escape_form(&next, self.src());

        if next.is_punct("=>") {
            return Err(self.syn_msg(
                next.pos,
                "Cannot use a `=>` after `return`: write `return <value>`.",
            ));
        }
        if !has_value && result_kind == Some(ResultGuardKind::Guard) {
            return Err(self.syn_msg(
                kw_pos,
                "Cannot use `return` without a value in this function.",
            ));
        }
        if has_value && result_kind == Some(ResultGuardKind::Void) {
            return Err(self.syn_msg(kw_pos, "Cannot return a value from this function."));
        }

        let target_span = self.span_from(kw_pos);
        self.start_escape_value(
            kw_pos,
            "return",
            Wtf8String::from("break return"),
            target_span,
            "return",
            in_list,
            closer,
            comma_ends,
            stack,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn start_escape_value(
        &mut self,
        kw_pos: usize,
        kw_word: &'static str,
        target_name: Wtf8String,
        target_span: Span,
        form_text: &str,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if in_list {
            self.lexer.end_at_line_breaks();
        }
        let next = self.lexer.peek_token()?;
        if next.is_punct("=>") {
            return Err(self.syn_msg(
                next.pos,
                format!("Cannot use a `=>` after `{form_text}`: write `{form_text} <value>`."),
            ));
        }
        let marked = next.is_punct("?");
        if !marked && ends_escape_form(&next, self.src()) {
            let span = self.span_from(kw_pos);
            let call = Expr::MethodCall {
                target: Box::new(Expr::Var {
                    name: target_name,
                    span: target_span,
                }),
                name: Wtf8String::from("break"),
                name_span: Span::default(),
                args: Vec::new(),
                span,
            };
            return Ok(Step::Done(Ret::Primary(PrimaryResult {
                expr: call,
                prefix_op: None,
                bare_form: Some((kw_word, kw_pos)),
            })));
        }

        self.nesting += 1;
        if marked {
            let q = self.lexer.next_token()?;
            stack.push(ParseFrame::EscapeValue {
                kw_pos,
                kw_word,
                target_name,
                target_span,
                is_opt: true,
                opt_pos: q.pos,
            });
            self.skip_to_operand(in_list)?;
            stack.push(ParseFrame::MarkedResult { in_list });
            return Ok(Step::Call(Task::Operand {
                in_list,
                closer,
                comma_ends,
                given: None,
            }));
        }

        stack.push(ParseFrame::EscapeValue {
            kw_pos,
            kw_word,
            target_name,
            target_span,
            is_opt: false,
            opt_pos: 0,
        });
        Ok(Step::Call(Task::Expr {
            in_list,
            closer,
            comma_ends,
            given: None,
        }))
    }

    fn after_try_body(
        &mut self,
        in_list: bool,
        kw_pos: usize,
        body: Expr,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if in_list {
            self.lexer.end_at_line_breaks();
        }
        if self.lexer.peek_token()?.is_word(self.src(), "catch") {
            self.lexer.next_token()?;
            let mut catch_binding = None;
            if self.consume_punct("(")?.is_some() {
                let mut name_tok = self.lexer.next_token()?;
                let mut unused = false;
                if name_tok.is_word(self.src(), "unused") {
                    unused = true;
                    name_tok = self.lexer.next_token()?;
                }
                let name = self.binding_name_of(&name_tok)?;
                let span = self.span_of(name_tok.pos, name_tok.end);
                self.expect_punct(")", None)?;
                catch_binding = Some(CatchBinding { name, unused, span });
                if in_list {
                    self.lexer.end_at_line_breaks();
                }
            }
            let open_brace = self.expect_punct("{", None)?;
            let saved_line_mode = self.lexer.save_line_mode();
            if let Some(ref cb) = catch_binding {
                let prev = std::mem::take(&mut self.declared);
                self.outer_scopes.push(prev);
                self.declared.insert(cb.name.clone(), DeclKind::Catch);
            }
            stack.push(ParseFrame::Try {
                in_list,
                kw_pos,
                state: TryState::Catch {
                    body: Box::new(body),
                    catch_binding,
                    open_brace_pos: open_brace.pos,
                    saved_line_mode,
                },
            });
            return Ok(Step::Call(Task::BlockBody {
                closer: Some("}"),
                no_result: false,
            }));
        }
        self.after_try_catch(in_list, kw_pos, body, None, None, stack)
    }

    fn after_try_catch(
        &mut self,
        in_list: bool,
        kw_pos: usize,
        body: Expr,
        catch_binding: Option<CatchBinding>,
        handler: Option<Expr>,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if in_list {
            self.lexer.end_at_line_breaks();
        }
        if self.lexer.peek_token()?.is_word(self.src(), "finally") {
            self.lexer.next_token()?;
            let open_brace = self.expect_punct("{", None)?;
            let saved_line_mode = self.lexer.save_line_mode();
            stack.push(ParseFrame::Try {
                in_list,
                kw_pos,
                state: TryState::Finally {
                    body: Box::new(body),
                    catch_binding,
                    handler: handler.map(Box::new),
                    open_brace_pos: open_brace.pos,
                    saved_line_mode,
                },
            });
            return Ok(Step::Call(Task::BlockBody {
                closer: Some("}"),
                no_result: false,
            }));
        }
        if handler.is_none() {
            return Err(self.syn_msg(
                kw_pos,
                "A `try` must be followed by a `catch`, a `finally`, or both.",
            ));
        }
        let span = self.span_from(kw_pos);
        Ok(Step::Done(Ret::Primary(PrimaryResult {
            expr: Expr::Try {
                body: Box::new(body),
                catch_binding,
                handler: handler.map(Box::new),
                finally_block: None,
                span,
            },
            prefix_op: None,
            bare_form: Some(("try", kw_pos)),
        })))
    }

    fn start_throw(
        &mut self,
        kw_pos: usize,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if in_list {
            self.lexer.end_at_line_breaks();
        }
        let next = self.lexer.peek_token()?;
        if next.is_punct("{") {
            self.lexer.next_token()?;
            let saved_line_mode = self.lexer.suspend_line_mode();
            stack.push(ParseFrame::ThrowBraced {
                kw_pos,
                saved_line_mode,
            });
            return Ok(Step::Call(Task::ArgList { closer: "}" }));
        }
        if ends_escape_form(&next, self.src()) {
            return Err(self.syn_msg(kw_pos, "A `throw` must be followed by what it throws."));
        }
        self.nesting += 1;
        stack.push(ParseFrame::ThrowExpr { kw_pos });
        Ok(Step::Call(Task::Expr {
            in_list,
            closer,
            comma_ends,
            given: None,
        }))
    }

    fn start_new(
        &mut self,
        kw_pos: usize,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let tok = self.lexer.next_token()?;
        if tok.is_punct("(") {
            stack.push(ParseFrame::NewExpr {
                kw_pos,
                state: NewState::ClassParen {
                    open_paren_pos: tok.pos,
                },
            });
            return Ok(Step::Call(Task::Expr {
                in_list: false,
                closer: Some(")"),
                comma_ends: false,
                given: None,
            }));
        }
        let is_word_name = matches!(tok.kind, FlanTokenKind::Word { is_identifier: id } if (id || is_identifier(tok.text(self.src()))) && !is_reserved_word(tok.text(self.src())));
        let target = if is_word_name {
            if self.consume_format_prefix(&tok)?.is_some() {
                return Err(self.syn_msg(
                    kw_pos,
                    "A `new` must be followed by a class, as a name or in parentheses, and its arguments: `new <class>(<args>)`.",
                ));
            }
            let name = self.name_from(&tok, false)?;
            self.reference_of(name, tok.pos)?.expr
        } else if tok.is_punct("#") && word_form_ahead(self.lexer.inner(), "ident") {
            let name = self.parse_ident_form_rest()?;
            self.reference_of(name, tok.pos)?.expr
        } else {
            return Err(self.syn_msg(
                kw_pos,
                "A `new` must be followed by a class, as a name or in parentheses, and its arguments: `new <class>(<args>)`.",
            ));
        };
        self.new_after_class(kw_pos, target, stack)
    }

    fn new_after_class(
        &mut self,
        kw_pos: usize,
        target: Expr,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if self.consume_punct("(")?.is_none() {
            let next = self.lexer.peek_token()?;
            let msg = if next.is_punct(".") || next.is_punct("[") {
                "A `new`'s class must be a name or be in parentheses: write `new (<class>)(<args>)`."
            } else {
                "A `new` must give its class's arguments in parentheses, even none: `new <class>(<args>)`."
            };
            return Err(self.syn_msg(kw_pos, msg));
        }
        stack.push(ParseFrame::NewExpr {
            kw_pos,
            state: NewState::Args {
                target: Box::new(target),
            },
        });
        Ok(Step::Call(Task::ArgList { closer: ")" }))
    }

    fn start_fn(
        &mut self,
        kw_pos: usize,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let (name, name_span) = if self.name_ahead_else_none()?.is_some() {
            let tok = self.lexer.next_token()?;
            let n = self.binding_name_of(&tok)?;
            (Some(n), Some(self.span_of(tok.pos, tok.end)))
        } else {
            (None, None)
        };

        self.expect_punct("(", None)?;

        let mut params: Vec<ParamDecl> = Vec::new();
        let mut names: HashSet<Wtf8String> = HashSet::new();
        let mut keys: HashSet<Wtf8String> = HashSet::new();
        let mut had_opt = false;
        let mut had_rest = false;
        let mut had_kw_rest = false;

        loop {
            let mut tok = self.lexer.next_token()?;
            if tok.kind == FlanTokenKind::DocComment {
                return Err(self.syn_msg(
                    tok.pos,
                    "Unexpected doc comment; a doc comment documents a file, a `const`, `let`, function, or class statement, or a class's member.",
                ));
            }
            if tok.is_punct(")") {
                break;
            }
            if had_kw_rest {
                return Err(self.mismatch(&tok, "`)`"));
            }

            let unused_mark = if tok.is_word(self.src(), "unused") {
                let m = tok;
                tok = self.lexer.next_token()?;
                Some(m)
            } else {
                None
            };

            // Keyword rest `...: <name>` or `...: -`.
            if tok.is_punct("...") && self.lexer.peek_token()?.is_punct(":") {
                self.lexer.next_token()?; // consume `:`
                let name_tok = self.lexer.next_token()?;
                let rest_name = self.arg_name_of(&name_tok, unused_mark.as_ref())?;
                let (guard, _) = self.parse_binding_guard(None, BinderKind::RestArgument)?;
                let param_span = self.span_from(tok.pos);
                if let Some(ref rn) = rest_name
                    && !names.insert(rn.clone())
                {
                    return Err(self.syn_msg(
                        name_tok.pos,
                        format!("Cannot declare `{}` twice.", reference_text_of(rn)),
                    ));
                }
                params.push(ParamDecl {
                    name: rest_name,
                    kind: ParamKind::KeywordRest,
                    guard,
                    unused: unused_mark.is_some(),
                    span: param_span,
                });
                had_kw_rest = true;
                if self.param_list_ended()? {
                    break;
                }
                continue;
            }

            // Keyword argument declaration: `:name`, `:?name`, `key: name`, `key: ?name`, `key: -`.
            if let Some((key, binding, name_mark, name_pos)) = self.try_keyword_param_decl(&tok)? {
                let (guard, opt) =
                    self.parse_binding_guard(name_mark.as_ref(), BinderKind::Argument)?;
                let param_span = self.span_from(tok.pos);
                if binding.is_none()
                    && let Some(ref m) = unused_mark
                {
                    return Err(self.syn_msg(
                        m.pos,
                        "Cannot mark the placeholder argument `-` `unused`: it binds nothing.",
                    ));
                }
                if !keys.insert(key.clone()) {
                    return Err(self.syn_msg(
                        tok.pos,
                        format!(
                            "Cannot declare the keyword argument `{}` twice.",
                            content_of_wtf8(&key)
                        ),
                    ));
                }
                if let Some(ref b) = binding
                    && !names.insert(b.clone())
                {
                    return Err(self.syn_msg(
                        name_pos,
                        format!("Cannot declare `{}` twice.", reference_text_of(b)),
                    ));
                }
                let kind = if opt {
                    ParamKind::OptionalKeyword { key }
                } else {
                    ParamKind::Keyword { key }
                };
                params.push(ParamDecl {
                    name: binding,
                    kind,
                    guard,
                    unused: unused_mark.is_some(),
                    span: param_span,
                });
                if self.param_list_ended()? {
                    break;
                }
                continue;
            }

            if had_rest {
                return Err(self.mismatch(&tok, "a keyword argument or `)`"));
            }

            let is_rest = tok.is_punct("...");
            let arg_start = tok.pos;
            let name_mark = if !is_rest && tok.is_punct("?") {
                let m = tok;
                tok = self.lexer.next_token()?;
                Some(m)
            } else {
                if is_rest {
                    tok = self.lexer.next_token()?;
                }
                None
            };

            let arg_name = self.arg_name_of(&tok, unused_mark.as_ref())?;
            let binder = if is_rest {
                BinderKind::RestArgument
            } else {
                BinderKind::Argument
            };
            let (guard, opt) = self.parse_binding_guard(name_mark.as_ref(), binder)?;
            let param_span = self.span_from(arg_start);

            let arg_shown = match &arg_name {
                Some(n) => reference_text_of(n),
                None => "-".to_string(),
            };
            if !keys.is_empty() {
                return Err(self.syn_msg(
                    tok.pos,
                    format!(
                        "Cannot put the positional argument `{arg_shown}` after a keyword argument."
                    ),
                ));
            }
            if let Some(ref n) = arg_name
                && !names.insert(n.clone())
            {
                return Err(self.syn_msg(
                    tok.pos,
                    format!("Cannot declare `{}` twice.", reference_text_of(n)),
                ));
            }

            let kind = if is_rest {
                had_rest = true;
                ParamKind::Rest
            } else if opt {
                had_opt = true;
                ParamKind::Optional
            } else {
                if had_opt {
                    return Err(self.syn_msg(
                        tok.pos,
                        format!(
                            "Cannot put the required argument `{arg_shown}` after an optional one."
                        ),
                    ));
                }
                ParamKind::Required
            };

            params.push(ParamDecl {
                name: arg_name,
                kind,
                guard,
                unused: unused_mark.is_some(),
                span: param_span,
            });
            if self.param_list_ended()? {
                break;
            }
        }

        if in_list {
            self.lexer.end_at_line_breaks();
        }
        let result_guard = if self.consume_punct("::")?.is_some() {
            let rg = self.parse_result_guard(in_list)?;
            if in_list {
                self.lexer.end_at_line_breaks();
            }
            Some(rg)
        } else {
            None
        };

        let result_kind = result_guard.as_ref().map(|rg| match rg {
            ResultGuard::Guard(_) => ResultGuardKind::Guard,
            ResultGuard::Optional { .. } => ResultGuardKind::Optional,
            ResultGuard::Void(_) => ResultGuardKind::Void,
        });
        let is_void_result = result_kind == Some(ResultGuardKind::Void);

        let body_tok = self.lexer.next_token()?;

        // Push function scope (arguments + own name) and ReturnContext.
        self.return_uses.push(ReturnContext {
            used: false,
            result_kind,
        });
        let prev_declared = std::mem::take(&mut self.declared);
        self.outer_scopes.push(prev_declared);
        for p in &params {
            if let Some(ref n) = p.name {
                self.declared.insert(n.clone(), DeclKind::Argument);
            }
        }
        let own_name = name
            .clone()
            .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
        self.declared.entry(own_name).or_insert(DeclKind::Function);
        self.nesting += 1;

        if body_tok.is_punct("{") {
            let saved_line_mode = self.lexer.save_line_mode();
            stack.push(ParseFrame::FnBody {
                in_list,
                kw_pos,
                name,
                name_span,
                params,
                result_guard,
                state: FnBodyState::Block {
                    open_brace_pos: body_tok.pos,
                    saved_line_mode,
                },
            });
            Ok(Step::Call(Task::BlockBody {
                closer: Some("}"),
                no_result: is_void_result,
            }))
        } else if body_tok.is_punct("=>") {
            if is_void_result {
                // Pop pushed scopes before returning error.
                self.nesting -= 1;
                self.return_uses.pop();
                self.declared = self.outer_scopes.pop().expect("balanced fn scope");
                return Err(self.syn_msg(body_tok.pos, "Cannot give a result in this function."));
            }
            if in_list {
                self.lexer.end_at_line_breaks();
            }
            let result_opt = self.consume_punct("?")?.is_some();
            stack.push(ParseFrame::FnBody {
                in_list,
                kw_pos,
                name,
                name_span,
                params,
                result_guard,
                state: FnBodyState::Arrow { result_opt },
            });
            if result_opt {
                self.skip_to_operand(in_list)?;
                stack.push(ParseFrame::MarkedResult { in_list });
                Ok(Step::Call(Task::Operand {
                    in_list,
                    closer,
                    comma_ends,
                    given: None,
                }))
            } else {
                Ok(Step::Call(Task::Expr {
                    in_list,
                    closer,
                    comma_ends,
                    given: None,
                }))
            }
        } else {
            self.nesting -= 1;
            self.return_uses.pop();
            self.declared = self.outer_scopes.pop().expect("balanced fn scope");
            Err(self.mismatch(&body_tok, "`{` or `=>`"))
        }
    }

    fn try_keyword_param_decl(
        &mut self,
        tok: &FlanToken,
    ) -> Result<Option<KeywordParamDecl>, ParseError> {
        let key = if tok.is_punct(":") {
            None
        } else {
            let is_kw = match &tok.kind {
                FlanTokenKind::String(_) => self.consume_punct(":")?.is_some(),
                FlanTokenKind::Word { .. } => {
                    if self.consume_format_prefix(tok)?.is_some() {
                        true
                    } else {
                        self.consume_punct(":")?.is_some()
                    }
                }
                _ => false,
            };
            if !is_kw {
                return Ok(None);
            }
            Some(self.member_name_from_token(tok)?)
        };

        let name_mark = self.consume_punct("?")?;
        let name_tok = self.lexer.next_token()?;
        let binding = if key.is_none() {
            Some(self.binding_name_of(&name_tok)?)
        } else {
            self.arg_name_of(&name_tok, None)?
        };
        let key = key.unwrap_or_else(|| binding.clone().expect("shorthand has binding name"));
        Ok(Some((key, binding, name_mark, name_tok.pos)))
    }

    fn param_list_ended(&mut self) -> Result<bool, ParseError> {
        let after = self.lexer.next_token()?;
        if after.is_punct(")") {
            return Ok(true);
        }
        if !after.is_punct(",") {
            return Err(self.mismatch(&after, "`,` or `)`"));
        }
        self.lexer.skip_whitespace()?;
        let peek = self.lexer.peek_token()?;
        let _ = self.after_comma(&after, peek, ")")?;
        Ok(false)
    }

    fn start_template(
        &mut self,
        start_pos: usize,
        opener: TemplateOpener,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if opener.empty {
            self.lexer.mark_operand_end();
            let span = self.span_from(start_pos);
            return Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
                Expr::Template {
                    pieces: vec![Wtf8String::empty()],
                    holes: Vec::new(),
                    span,
                },
            ))));
        }
        let state = TemplateState::new(opener);
        self.advance_template(start_pos, state, Vec::new(), Vec::new(), stack)
    }

    fn advance_template(
        &mut self,
        start_pos: usize,
        mut state: TemplateState,
        mut pieces: Vec<String>,
        holes: Vec<TemplateHole>,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let piece = self.lexer.read_template_piece(&mut state)?;
        pieces.push(piece.text);
        if let Some(close) = piece.close {
            if state.opener.multi_line {
                self.lexer
                    .finish_multi_line_template(&mut pieces, &state, &close)?;
            }
            self.lexer.mark_operand_end();
            let span = self.span_from(start_pos);
            let wtf_pieces = pieces.into_iter().map(Wtf8String::from).collect();
            return Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
                Expr::Template {
                    pieces: wtf_pieces,
                    holes,
                    span,
                },
            ))));
        }
        let hole = piece.hole.expect("either close or hole");
        let saved_line_mode = self.lexer.suspend_line_mode();
        stack.push(ParseFrame::Template {
            start_pos,
            state,
            pieces,
            holes,
            hole_start: hole.start,
            hole_directive: hole.name,
            saved_line_mode,
        });
        Ok(Step::Call(Task::ArgList { closer: "}" }))
    }

    fn start_message_literal(
        &mut self,
        hash_pos: usize,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        self.lexer.inner_mut().advance(1); // consume `.`
        let first = self.lexer.next_token()?;
        if first.pos != hash_pos + 2 {
            return Err(self.syn(SyntaxError::expected(
                "a message name",
                self.loc(hash_pos + 2),
            )));
        }
        if first.is_punct("(") {
            stack.push(ParseFrame::MessageLiteral {
                hash_pos,
                state: MessageLitState::ComputedName {
                    open_paren_pos: first.pos,
                },
            });
            return Ok(Step::Call(Task::Expr {
                in_list: false,
                closer: Some(")"),
                comma_ends: false,
                given: None,
            }));
        }
        let name = self.member_name_from_token(&first)?;
        let name_span = self.span_of(first.pos, first.end);
        self.expect_punct("(", None)?;
        stack.push(ParseFrame::MessageLiteral {
            hash_pos,
            state: MessageLitState::Args {
                name: MessageName::Static {
                    name,
                    span: name_span,
                },
            },
        });
        Ok(Step::Call(Task::ArgList { closer: ")" }))
    }

    fn member_name_from_token(&self, token: &FlanToken) -> Result<Wtf8String, ParseError> {
        match &token.kind {
            FlanTokenKind::Word { is_identifier: id } => {
                let text = token.text(self.src());
                if *id || is_identifier(text) {
                    Ok(Wtf8String::from(text))
                } else {
                    Err(self.syn(SyntaxError::not_identifier(text, self.loc(token.pos))))
                }
            }
            FlanTokenKind::String(s) => {
                if s.code_point_len() > MAX_SYMBOL_LENGTH {
                    return Err(self.syn(SyntaxError::symbol_too_long(
                        MAX_SYMBOL_LENGTH,
                        self.loc(token.pos),
                    )));
                }
                Ok(s.clone())
            }
            _ => Err(self.mismatch(token, "an identifier or a string")),
        }
    }

    fn namespace_binding_display(&self, bound: &Wtf8String) -> Option<String> {
        for (ns, rec) in &self.namespaces {
            for b in &rec.bindings {
                if &b.name == bound {
                    return Some(format!(
                        "{}.{}",
                        reference_text_of(ns),
                        flan_util::name_text_of_wtf8(&b.key)
                    ));
                }
            }
        }
        None
    }

    fn record_namespace_ref(
        &mut self,
        ns: &Wtf8String,
        key: &Wtf8String,
        start: usize,
    ) -> Wtf8String {
        let mut buf = Wtf8Buf::with_capacity(ns.byte_len() + 1 + key.byte_len());
        buf.push_wtf8(ns);
        buf.push_char('.');
        buf.push_wtf8(key);
        let bound = buf.into_string();
        let span = self.span_from(start);
        if let Some(rec) = self.namespaces.get_mut(ns)
            && !rec.bindings.iter().any(|b| b.key == *key)
        {
            rec.bindings.push(ImportBinding {
                key: key.clone(),
                name: bound.clone(),
                span,
            });
        }
        bound
    }

    fn finish_if(
        &self,
        first_pos: usize,
        branches: Vec<(usize, Expr, Expr)>,
        final_else: Option<Expr>,
    ) -> PrimaryResult {
        let end = self.lexer.last_token_end();
        let mut acc = final_else;
        for (pos, test, then_branch) in branches.into_iter().rev() {
            acc = Some(Expr::If {
                test: Box::new(test),
                then_branch: Box::new(then_branch),
                else_branch: acc.map(Box::new),
                span: self.span_of(pos, end),
            });
        }
        PrimaryResult {
            expr: acc.expect("at least one if branch"),
            prefix_op: None,
            bare_form: Some(("if", first_pos)),
        }
    }

    fn consume_format_prefix(&mut self, token: &FlanToken) -> Result<Option<String>, ParseError> {
        if self.lexer.inner().peek_byte() != Some(b':') {
            return Ok(None);
        }
        let peek = self.lexer.peek_token()?;
        if !peek.is_punct(":") || peek.pos != token.end {
            return Ok(None);
        }
        self.lexer.next_token()?;
        Ok(Some(format!("{}:", token.text(self.src()))))
    }

    fn reference_of(
        &mut self,
        name: Wtf8String,
        start: usize,
    ) -> Result<PrimaryResult, ParseError> {
        if self.declaration_of(&name) == Some(DeclKind::Namespace) {
            if !self.lexer.peek_token()?.is_punct(".") {
                let ns = reference_text_of(&name);
                return Err(self.syn_msg(
                    start,
                    format!(
                        "Cannot use namespace `{ns}` as a value; name one of its bindings, `{ns}.<name>`."
                    ),
                ));
            }
            self.lexer.next_token()?; // consume `.`
            let (key, _) = self.parse_member_name()?;
            let bound_name = self.record_namespace_ref(&name, &key, start);
            return Ok(PrimaryResult::plain(Expr::Var {
                name: bound_name,
                span: self.span_from(start),
            }));
        }
        Ok(PrimaryResult::plain(Expr::Var {
            name,
            span: self.span_from(start),
        }))
    }

    /// Lookahead telling whether `{` (just consumed) begins a block rather than
    /// a record (`LanguageParser._impl_blockAhead`).
    fn block_ahead(&mut self) -> Result<bool, ParseError> {
        let mark = self.lexer.mark();
        let res = (|| -> Result<bool, SyntaxError> {
            let first = self.lexer.next_in_tag_place()?;
            if first.is_punct("}") || first.is_punct("...") || first.is_punct(":") {
                return Ok(false);
            }
            if first.is_punct("(") {
                return Ok(!self.colon_after_parentheses()?);
            }
            match first.kind {
                FlanTokenKind::Word { is_identifier: id } => {
                    let text = first.text(self.src());
                    let is_id = id || is_identifier(text);
                    let is_res = is_reserved_word(text);
                    let next = self.lexer.next_token()?;
                    Ok(!(next.is_punct(":")
                        || (is_id && !is_res && (next.is_punct(",") || next.is_punct("}")))))
                }
                FlanTokenKind::Number(_) | FlanTokenKind::String(_) => {
                    Ok(!self.lexer.next_token()?.is_punct(":"))
                }
                _ => Ok(true),
            }
        })();
        self.lexer.reset(mark);
        match res {
            Ok(b) => Ok(b),
            Err(_) => Ok(true),
        }
    }

    fn colon_after_parentheses(&mut self) -> Result<bool, SyntaxError> {
        let mut depth = 1usize;
        while depth > 0 {
            let tok = self.next_past_template()?;
            if tok.kind == FlanTokenKind::End {
                return Ok(false);
            } else if tok.is_punct("(") {
                depth += 1;
            } else if tok.is_punct(")") {
                depth -= 1;
            }
        }
        Ok(self.lexer.next_token()?.is_punct(":"))
    }

    // -----------------------------------------------------------------------
    // Names and member names
    // -----------------------------------------------------------------------

    fn name_from(
        &mut self,
        token: &FlanToken,
        is_declaration: bool,
    ) -> Result<Wtf8String, ParseError> {
        if token.is_punct("#") && word_form_ahead(self.lexer.inner(), "ident") {
            return self.parse_ident_form_rest();
        }
        let FlanTokenKind::Word { is_identifier: id } = token.kind else {
            return Err(self.mismatch(token, "an identifier"));
        };
        let text = token.text(self.src());
        if is_reserved_word(text) {
            return Err(if is_declaration {
                self.syn_msg(
                    token.pos,
                    format!("Cannot declare `{text}`: it is a reserved word."),
                )
            } else {
                self.syn_msg(
                    token.pos,
                    format!("Cannot use `{text}` as a name: it is a reserved word."),
                )
            });
        }
        if !id && !is_identifier(text) {
            return Err(self.syn(SyntaxError::not_identifier(text, self.loc(token.pos))));
        }
        Ok(Wtf8String::from(text))
    }

    fn parse_ident_form_rest(&mut self) -> Result<Wtf8String, ParseError> {
        self.lexer.inner_mut().advance("ident".len());
        let open = self.expect_punct("(", None)?;
        let name_tok = self.lexer.next_token()?;
        let FlanTokenKind::String(s) = name_tok.kind else {
            return Err(self.mismatch(&name_tok, "a string"));
        };
        self.expect_punct(")", None)?;
        self.lexer.resume_at_line_breaks(open.pos);
        if s.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(self.syn(SyntaxError::symbol_too_long(
                MAX_SYMBOL_LENGTH,
                self.loc(name_tok.pos),
            )));
        }
        Ok(s)
    }

    fn parse_member_name(&mut self) -> Result<(Wtf8String, Span), ParseError> {
        let tok = self.lexer.next_token()?;
        let span = self.span_of(tok.pos, tok.end);
        match tok.kind {
            FlanTokenKind::Word { is_identifier: id } => {
                let text = tok.text(self.src());
                if !id && !is_identifier(text) {
                    return Err(self.syn(SyntaxError::not_identifier(text, self.loc(tok.pos))));
                }
                Ok((Wtf8String::from(text), span))
            }
            FlanTokenKind::String(s) => {
                if s.code_point_len() > MAX_SYMBOL_LENGTH {
                    return Err(self.syn(SyntaxError::symbol_too_long(
                        MAX_SYMBOL_LENGTH,
                        self.loc(tok.pos),
                    )));
                }
                Ok((s, span))
            }
            _ => Err(self.mismatch(&tok, "an identifier or a string")),
        }
    }

    // -----------------------------------------------------------------------
    // Value / compound-literal parser (`BaseValueParser` + `LanguageValueParser`)
    // -----------------------------------------------------------------------

    fn next_depth(&self, open: &FlanToken, parent_depth: usize) -> Result<usize, ParseError> {
        if parent_depth >= MAX_DEPTH {
            Err(self.syn(SyntaxError::nesting_too_deep(MAX_DEPTH, self.loc(open.pos))))
        } else {
            Ok(parent_depth + 1)
        }
    }

    fn leaf_from(&mut self, token: &FlanToken) -> Result<Option<Value>, ParseError> {
        match &token.kind {
            FlanTokenKind::Number(_) => {
                let ft = token.to_fval_token().expect("number converts");
                Ok(Some(value_from_number_token(self.lexer.inner_mut(), &ft)?))
            }
            FlanTokenKind::String(s) => Ok(Some(Value::String(s.clone()))),
            FlanTokenKind::Symbol(s) => Ok(Some(Value::symbol(s.clone()).map_err(|_| {
                SyntaxError::symbol_too_long(MAX_SYMBOL_LENGTH, self.loc(token.pos))
            })?)),
            FlanTokenKind::Word { .. } => {
                let val = match token.text(self.src()) {
                    "true" => Some(Value::Boolean(true)),
                    "false" => Some(Value::Boolean(false)),
                    "null" => Some(Value::Null),
                    "undefined" => Some(Value::Undefined),
                    "infinity" => Some(Value::Float(f64::INFINITY)),
                    "nan" => Some(Value::Float(f64::NAN)),
                    _ => None,
                };
                Ok(val)
            }
            _ => Ok(None),
        }
    }

    fn start_value(
        &mut self,
        token: FlanToken,
        position: Option<ValuePosition>,
        parent_depth: usize,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if let Some(leaf) = self.leaf_from(&token)? {
            return Ok(Step::Done(Ret::Value(ValueItem::Lit(leaf))));
        }

        if let FlanTokenKind::Punct(p) = token.kind {
            match p {
                "[" => return self.begin_array(token, parent_depth, stack),
                "{" => {
                    if let Some(pos) = position
                        && self.block_ahead()?
                    {
                        let saved_line_mode = self.lexer.save_line_mode();
                        stack.push(ParseFrame::ValueBlockEntry {
                            open_pos: token.pos,
                            saved_line_mode,
                            closer: pos.closer(),
                        });
                        return Ok(Step::Call(Task::BlockBody {
                            closer: Some("}"),
                            no_result: false,
                        }));
                    }
                    return self.begin_record(token, parent_depth, stack);
                }
                "#" => {
                    if self
                        .lexer
                        .inner()
                        .peek_byte()
                        .is_some_and(|b| b.is_ascii_digit())
                    {
                        let val = self.parse_hex_form_with_line_mode()?;
                        return Ok(Step::Done(Ret::Value(ValueItem::Lit(val))));
                    }
                    if let Some(pos) = position
                        && (word_form_ahead(self.lexer.inner(), "ident")
                            || (self.lexer.inner().peek_byte() == Some(b'.')
                                && self.lexer.inner().peek_byte_at(1) != Some(b'.')))
                    {
                        return self.start_at_value_position(token, pos, stack);
                    }
                    if word_form_ahead(self.lexer.inner(), "base64") {
                        self.lexer.inner_mut().advance("base64".len());
                        let val = self.parse_base64_form_with_line_mode()?;
                        return Ok(Step::Done(Ret::Value(ValueItem::Lit(val))));
                    }
                    if word_form_ahead(self.lexer.inner(), "quant") {
                        self.lexer.inner_mut().advance("quant".len());
                        let val = self.parse_quant_form_with_line_mode()?;
                        return Ok(Step::Done(Ret::Value(ValueItem::Lit(val))));
                    }
                    return self.begin_pickle(token, parent_depth, stack);
                }
                "(" => {
                    if let Some(pos) = position {
                        return self.start_at_value_position(token, pos, stack);
                    }
                    return Err(self.mismatch(&token, "a value"));
                }
                "?" if position == Some(ValuePosition::Element) => {
                    stack.push(ParseFrame::ValueOptionalEntry);
                    self.lexer.skip_whitespace()?;
                    stack.push(ParseFrame::MarkedOperand {
                        closer: "]",
                        comma_ends: true,
                    });
                    return Ok(Step::Call(Task::Operand {
                        in_list: false,
                        closer: Some("]"),
                        comma_ends: true,
                        given: None,
                    }));
                }
                "?" if position == Some(ValuePosition::RecordValue) => {
                    stack.push(ParseFrame::ValueOptionalEntry);
                    self.lexer.skip_whitespace()?;
                    stack.push(ParseFrame::MarkedOperand {
                        closer: "}",
                        comma_ends: true,
                    });
                    return Ok(Step::Call(Task::Operand {
                        in_list: false,
                        closer: Some("}"),
                        comma_ends: true,
                        given: None,
                    }));
                }
                "..." if position == Some(ValuePosition::Element) => {
                    stack.push(ParseFrame::ValueSpreadEntry {
                        spread_pos: token.pos,
                    });
                    return Ok(Step::Call(Task::Expr {
                        in_list: false,
                        closer: Some("]"),
                        comma_ends: true,
                        given: None,
                    }));
                }
                _ => {
                    if let Some(pos) = position
                        && begins_expression_at(&token, pos)
                    {
                        return self.start_at_value_position(token, pos, stack);
                    }
                }
            }
        } else if matches!(token.kind, FlanTokenKind::Word { .. }) {
            if let Some(pos) = position {
                return self.start_at_value_position(token, pos, stack);
            }
            return Err(self.syn(SyntaxError::unexpected_word(
                token.text(self.src()),
                self.loc(token.pos),
            )));
        } else if token.kind != FlanTokenKind::End
            && let Some(pos) = position
        {
            return self.start_at_value_position(token, pos, stack);
        }

        if parent_depth == 0 && position.is_none() && token.is_closer() {
            return Err(self.syn(SyntaxError::unmatched_closer(
                token.text(self.src()),
                self.loc(token.pos),
            )));
        }
        Err(self.mismatch(&token, "a value"))
    }

    fn start_at_value_position(
        &mut self,
        token: FlanToken,
        pos: ValuePosition,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if token.is_punct("(") && pos != ValuePosition::HoleCount {
            stack.push(ParseFrame::ValueParenEntry);
            return Ok(Step::Call(Task::Expr {
                in_list: false,
                closer: Some(")"),
                comma_ends: false,
                given: None,
            }));
        }
        self.lexer.set_pos(token.pos);
        stack.push(ParseFrame::ValueExprEntry);
        Ok(Step::Call(Task::Expr {
            in_list: false,
            closer: Some(pos.closer()),
            comma_ends: true,
            given: None,
        }))
    }

    fn parse_hex_form_with_line_mode(&mut self) -> Result<Value, ParseError> {
        if self.lexer.inner().starts_with("0x")
            && !self.lexer.inner().peek_byte_at(2).is_some_and(is_word_byte)
        {
            let mark = self.lexer.mark();
            self.lexer.inner_mut().advance(2);
            let peek = self.lexer.peek_token()?;
            if !peek.is_punct("[") {
                return Err(self.mismatch(&peek, "`[`"));
            }
            self.lexer.reset(mark);
        }
        let mut fallback =
            |lexer: &mut flan_fval1::internal::Lexer<'_>, start: usize, after_operand: bool| {
                StatementLexer::scan_digit_fallback(lexer, start, after_operand)
            };
        let val = parse_hex_form_broad_with(self.lexer.inner_mut(), &mut fallback)?;
        self.lexer.mark_operand_end();
        Ok(val)
    }

    fn parse_base64_form_with_line_mode(&mut self) -> Result<Value, ParseError> {
        let peek = self.lexer.peek_token()?;
        if !peek.is_punct("[") {
            return Err(self.mismatch(&peek, "`[`"));
        }
        let mut fallback =
            |lexer: &mut flan_fval1::internal::Lexer<'_>, start: usize, after_operand: bool| {
                StatementLexer::scan_digit_fallback(lexer, start, after_operand)
            };
        let val = parse_base64_form_broad_with(self.lexer.inner_mut(), &mut fallback)?;
        self.lexer.mark_operand_end();
        Ok(val)
    }

    fn parse_quant_form_with_line_mode(&mut self) -> Result<Value, ParseError> {
        let open = self.expect_punct("[", None)?;
        let unit_tok = self.lexer.next_in_tag_place()?;
        let unit = match unit_tok.to_fval_token() {
            Some(ft) => parse_broad_tag(self.lexer.inner_mut(), &ft, TagKind::QuantUnit)?,
            None => return Err(self.mismatch(&unit_tok, "a unit")),
        };
        self.expect_punct(":", None)?;
        let num_tok = self.lexer.next_token()?;
        let num_val = match num_tok.kind {
            FlanTokenKind::Number(_) => {
                let ft = num_tok.to_fval_token().expect("number converts");
                value_from_number_token(self.lexer.inner_mut(), &ft)?
            }
            FlanTokenKind::Word { .. } => match num_tok.text(self.src()) {
                "infinity" => Value::Float(f64::INFINITY),
                "nan" => Value::Float(f64::NAN),
                _ => return Err(self.mismatch(&num_tok, "a number")),
            },
            _ => return Err(self.mismatch(&num_tok, "a number")),
        };
        self.expect_punct("]", None)?;
        self.lexer.resume_at_line_breaks(open.pos);
        let qn = match num_val {
            Value::Int(n) => flan_data_model::QuantNumber::Int(n),
            Value::Float(x) => flan_data_model::QuantNumber::Float(x),
            _ => unreachable!(),
        };
        let val = Value::quant(unit, qn)
            .map_err(|_| SyntaxError::symbol_too_long(MAX_SYMBOL_LENGTH, self.loc(unit_tok.pos)))?;
        Ok(val)
    }

    fn prepare_continue_value(
        &mut self,
        item: ValueItem,
        start: usize,
        val_end: usize,
        sep: &FlanToken,
        what: &str,
    ) -> Result<GivenPrimary, ParseError> {
        let (primary_expr, signed) = match item {
            ValueItem::Lit(v) => {
                let sig = matches!(v, Value::Int(_) | Value::Float(_))
                    && self
                        .src()
                        .as_bytes()
                        .get(start)
                        .is_some_and(|&b| b == b'+' || b == b'-');
                let span = self.span_of(start, val_end);
                (Expr::Literal { value: v, span }, sig)
            }
            ValueItem::Expr { expr, .. } => (expr, false),
            ValueItem::Optional(_) | ValueItem::Spread { .. } => {
                return Err(self.mismatch(sep, what));
            }
        };

        self.lexer.set_pos(sep.pos);
        self.lexer.set_last_token_end(val_end);
        Ok(GivenPrimary {
            expr: primary_expr,
            start,
            prefix_op: None,
            bare_form: None,
            signed,
        })
    }

    // -----------------------------------------------------------------------
    // Arrays
    // -----------------------------------------------------------------------

    fn begin_array(
        &mut self,
        open: FlanToken,
        parent_depth: usize,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let depth = self.next_depth(&open, parent_depth)?;
        let token = self.lexer.next_token()?;
        if token.is_punct("]") {
            self.lexer.resume_at_line_breaks(open.pos);
            return Ok(Step::Done(Ret::Value(ValueItem::Lit(Value::Array(
                FabricArrayBuilder::new().build(),
            )))));
        }
        self.advance_array(depth, open.pos, Vec::new(), 0, false, token, stack)
    }

    #[allow(clippy::too_many_arguments)]
    fn advance_array(
        &mut self,
        depth: usize,
        open_pos: usize,
        mut items: Vec<ArrayEntry>,
        mut length: usize,
        has_expr: bool,
        mut token: FlanToken,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        loop {
            if length == MAX_ARRAY_LENGTH {
                return Err(self.syn(SyntaxError::array_too_long(
                    MAX_ARRAY_LENGTH,
                    self.loc(token.pos),
                )));
            }

            let entry_start = token.pos;
            if token.is_word(self.src(), "hole") {
                if self.consume_punct("*")?.is_none() {
                    length += 1;
                    items.push(ArrayEntry::LitHoles(
                        1,
                        self.span_of(entry_start, token.end),
                    ));
                } else {
                    let count_tok = self.lexer.next_token()?;
                    if !matches!(count_tok.kind, FlanTokenKind::Number(_)) {
                        if begins_expression_at(&count_tok, ValuePosition::HoleCount) {
                            self.lexer.set_pos(count_tok.pos);
                            stack.push(ParseFrame::ValueArray {
                                depth,
                                open_pos,
                                items,
                                length,
                                has_expr,
                                state: ArrayState::HoleCount { entry_start },
                            });
                            return Ok(Step::Call(Task::Expr {
                                in_list: false,
                                closer: Some("]"),
                                comma_ends: true,
                                given: None,
                            }));
                        }
                        return Err(self.mismatch(&count_tok, "a number"));
                    }
                    let count = self.parse_literal_hole_count(&count_tok, length)?;
                    length += count;
                    items.push(ArrayEntry::LitHoles(
                        count,
                        self.span_of(entry_start, count_tok.end),
                    ));
                }
                let sep = self.lexer.next_token()?;
                if sep.is_punct("]") {
                    let res = self.finish_array(open_pos, items, has_expr)?;
                    self.lexer.resume_at_line_breaks(open_pos);
                    return Ok(Step::Done(Ret::Value(res)));
                }
                if !sep.is_punct(",") {
                    return Err(self.mismatch(&sep, "`,` or `]`"));
                }
                let next = self.lexer.next_token()?;
                token = self.after_comma(&sep, next, "]")?;
                continue;
            }

            if let Some(leaf) = self.leaf_from(&token)? {
                let leaf_end = token.end;
                let sep = self.lexer.next_token()?;
                if !sep.is_punct(",") && !sep.is_punct("]") {
                    return self.begin_continue_value_for_array(
                        depth,
                        open_pos,
                        items,
                        length,
                        has_expr,
                        ValueItem::Lit(leaf),
                        entry_start,
                        leaf_end,
                        &sep,
                        stack,
                    );
                }
                length += 1;
                items.push(ArrayEntry::LitValue(
                    leaf,
                    self.span_of(entry_start, leaf_end),
                ));
                if sep.is_punct("]") {
                    let res = self.finish_array(open_pos, items, has_expr)?;
                    self.lexer.resume_at_line_breaks(open_pos);
                    return Ok(Step::Done(Ret::Value(res)));
                }
                let next = self.lexer.next_token()?;
                token = self.after_comma(&sep, next, "]")?;
                continue;
            }

            let item_start = token.pos;
            stack.push(ParseFrame::ValueArray {
                depth,
                open_pos,
                items,
                length,
                has_expr,
                state: ArrayState::Item { item_start },
            });
            return Ok(Step::Call(Task::Value {
                token,
                position: Some(ValuePosition::Element),
                parent_depth: depth,
            }));
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn begin_continue_value_for_array(
        &mut self,
        depth: usize,
        open_pos: usize,
        mut items: Vec<ArrayEntry>,
        length: usize,
        has_expr: bool,
        val: ValueItem,
        start: usize,
        val_end: usize,
        sep: &FlanToken,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if sep.is_punct(":") {
            let index = match val {
                ValueItem::Lit(Value::Int(n)) => {
                    if n.sign() == Sign::Minus {
                        return Err(self.syn_msg(
                            start,
                            format!(
                                "An indexed entry's index must not be negative; got `{}`.",
                                n.as_bigint()
                            ),
                        ));
                    }
                    Expr::Literal {
                        value: Value::Int(n),
                        span: self.span_of(start, sep.pos),
                    }
                }
                ValueItem::Expr {
                    expr,
                    parenthesized: true,
                } => expr,
                _ => {
                    return Err(self.syn_msg(
                        start,
                        "An indexed entry's index must be an `int` literal or in parentheses.",
                    ));
                }
            };

            // Indexed value: `?operand`, bare `hole`, or expression.
            let peek = self.lexer.peek_token()?;
            if peek.is_punct("?") {
                let q = self.lexer.next_token()?;
                self.lexer.skip_whitespace()?;
                stack.push(ParseFrame::ValueArray {
                    depth,
                    open_pos,
                    items,
                    length,
                    has_expr: true,
                    state: ArrayState::IndexedValue {
                        entry_start: start,
                        index: Box::new(index),
                        is_opt: true,
                        opt_pos: q.pos,
                    },
                });
                stack.push(ParseFrame::MarkedOperand {
                    closer: "]",
                    comma_ends: true,
                });
                return Ok(Step::Call(Task::Operand {
                    in_list: false,
                    closer: Some("]"),
                    comma_ends: true,
                    given: None,
                }));
            }

            if peek.is_word(self.src(), "hole") {
                let mark = self.lexer.mark();
                let first = self.lexer.next_token()?;
                let after = self.lexer.next_token()?;
                let is_bare_hole = after.is_punct(",") || after.is_punct("]");
                self.lexer.reset(mark);
                if is_bare_hole {
                    let hole_tok = self.lexer.next_token()?;
                    let hole_span = self.span_of(hole_tok.pos, hole_tok.end);
                    let entry_span = self.span_from(start);
                    let _ = first;
                    items.push(ArrayEntry::Expr(Box::new(ArrayItem::Indexed {
                        index,
                        value: Box::new(IndexedValue::Hole(hole_span)),
                        span: entry_span,
                    })));
                    let next_sep = self.lexer.next_token()?;
                    return self
                        .after_array_item(depth, open_pos, items, length, true, next_sep, stack);
                }
            }

            stack.push(ParseFrame::ValueArray {
                depth,
                open_pos,
                items,
                length,
                has_expr: true,
                state: ArrayState::IndexedValue {
                    entry_start: start,
                    index: Box::new(index),
                    is_opt: false,
                    opt_pos: 0,
                },
            });
            return Ok(Step::Call(Task::Expr {
                in_list: false,
                closer: Some("]"),
                comma_ends: true,
                given: None,
            }));
        }

        let given = self.prepare_continue_value(val, start, val_end, sep, "`,` or `]`")?;
        stack.push(ParseFrame::ValueArray {
            depth,
            open_pos,
            items,
            length,
            has_expr,
            state: ArrayState::Continued,
        });
        Ok(Step::Call(Task::Expr {
            in_list: false,
            closer: Some("]"),
            comma_ends: true,
            given: Some(given),
        }))
    }

    #[allow(clippy::too_many_arguments)]
    fn after_array_item(
        &mut self,
        depth: usize,
        open_pos: usize,
        items: Vec<ArrayEntry>,
        length: usize,
        has_expr: bool,
        sep: FlanToken,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if sep.is_punct("]") {
            let res = self.finish_array(open_pos, items, has_expr)?;
            self.lexer.resume_at_line_breaks(open_pos);
            return Ok(Step::Done(Ret::Value(res)));
        }
        if !sep.is_punct(",") {
            return Err(self.mismatch(&sep, "`,` or `]`"));
        }
        let next = self.lexer.next_token()?;
        let next_tok = self.after_comma(&sep, next, "]")?;
        self.advance_array(depth, open_pos, items, length, has_expr, next_tok, stack)
    }

    fn parse_literal_hole_count(
        &mut self,
        count_tok: &FlanToken,
        current_len: usize,
    ) -> Result<usize, ParseError> {
        if matches!(count_tok.kind, FlanTokenKind::Number(NumberValue::Float(_))) {
            return Err(self.syn(SyntaxError::hole_count_not_positive(
                self.loc(count_tok.pos),
            )));
        }
        let ft = count_tok.to_fval_token().expect("number converts");
        let val = value_from_number_token(self.lexer.inner_mut(), &ft)?;
        let Value::Int(n) = val else {
            return Err(self.syn(SyntaxError::hole_count_not_positive(
                self.loc(count_tok.pos),
            )));
        };
        if n.sign() != Sign::Plus {
            return Err(self.syn(SyntaxError::hole_count_not_positive(
                self.loc(count_tok.pos),
            )));
        }
        let max_rem = BigInt::from(MAX_ARRAY_LENGTH - current_len);
        if n.as_bigint() > &max_rem {
            return Err(self.syn(SyntaxError::array_too_long(
                MAX_ARRAY_LENGTH,
                self.loc(count_tok.pos),
            )));
        }
        Ok(usize::try_from(n.as_bigint()).expect("fits in MAX_ARRAY_LENGTH"))
    }

    fn finish_array(
        &self,
        open_pos: usize,
        items: Vec<ArrayEntry>,
        has_expr: bool,
    ) -> Result<ValueItem, ParseError> {
        let span = self.span_from(open_pos);
        // Check that indexed entries come last (`LanguageValueParser.#checkIndexedLast`).
        let mut seen_indexed = false;
        for entry in &items {
            match entry {
                ArrayEntry::Expr(it) if matches!(it.as_ref(), ArrayItem::Indexed { .. }) => {
                    seen_indexed = true;
                }
                other if seen_indexed => {
                    let (what, pos) = match other {
                        ArrayEntry::Expr(it) => match it.as_ref() {
                            ArrayItem::Spread { span: s, .. } => {
                                ("a spread", s.start.unwrap_or(open_pos))
                            }
                            ArrayItem::LitHoles { span: s, .. }
                            | ArrayItem::HoleRun { span: s, .. } => {
                                ("a run of holes", s.start.unwrap_or(open_pos))
                            }
                            ArrayItem::Element(e) => {
                                ("an element", e.span().start.unwrap_or(open_pos))
                            }
                            ArrayItem::OptionalElement { span: s, .. } => {
                                ("an element", s.start.unwrap_or(open_pos))
                            }
                            ArrayItem::Indexed { .. } => unreachable!(),
                        },
                        ArrayEntry::LitHoles(_, s) => {
                            ("a run of holes", s.start.unwrap_or(open_pos))
                        }
                        ArrayEntry::LitValue(_, s) => ("an element", s.start.unwrap_or(open_pos)),
                    };
                    return Err(self.syn_msg(
                        pos,
                        format!(
                            "Cannot use {what} after an indexed entry; indexed entries come last in an array literal."
                        ),
                    ));
                }
                _ => {}
            }
        }
        if !has_expr {
            let mut builder = FabricArrayBuilder::new();
            for entry in items {
                match entry {
                    ArrayEntry::LitValue(v, _) => {
                        builder.push_value(v).map_err(|_| {
                            SyntaxError::array_too_long(MAX_ARRAY_LENGTH, self.loc(open_pos))
                        })?;
                    }
                    ArrayEntry::LitHoles(n, _) => {
                        builder.push_holes(n as u64).map_err(|_| {
                            SyntaxError::array_too_long(MAX_ARRAY_LENGTH, self.loc(open_pos))
                        })?;
                    }
                    ArrayEntry::Expr(_) => unreachable!(),
                }
            }
            Ok(ValueItem::Lit(Value::Array(builder.build())))
        } else {
            let mut ast_items = Vec::with_capacity(items.len());
            for entry in items {
                match entry {
                    ArrayEntry::LitValue(v, item_span) => {
                        ast_items.push(ArrayItem::Element(Expr::Literal {
                            value: v,
                            span: item_span,
                        }))
                    }
                    ArrayEntry::LitHoles(n, item_span) => ast_items.push(ArrayItem::LitHoles {
                        count: n,
                        span: item_span,
                    }),
                    ArrayEntry::Expr(it) => ast_items.push(*it),
                }
            }
            Ok(ValueItem::Expr {
                expr: Expr::Array {
                    items: ast_items,
                    span,
                },
                parenthesized: false,
            })
        }
    }

    // -----------------------------------------------------------------------
    // Records
    // -----------------------------------------------------------------------

    fn begin_record(
        &mut self,
        open: FlanToken,
        parent_depth: usize,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let depth = self.next_depth(&open, parent_depth)?;
        let token = self.lexer.next_in_tag_place()?;
        if token.is_punct("}") {
            self.lexer.resume_at_line_breaks(open.pos);
            return Ok(Step::Done(Ret::Value(ValueItem::Lit(Value::Record(
                FabricRecord::empty(),
            )))));
        }
        self.advance_record(depth, open.pos, Vec::new(), false, token, stack)
    }

    #[allow(clippy::too_many_arguments)]
    fn advance_record(
        &mut self,
        depth: usize,
        open_pos: usize,
        mut entries: Vec<RecEntry>,
        has_expr: bool,
        token: FlanToken,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if token.is_punct("...") {
            stack.push(ParseFrame::ValueRecord {
                depth,
                open_pos,
                entries,
                has_expr: true,
                state: RecordState::Spread {
                    spread_pos: token.pos,
                },
            });
            return Ok(Step::Call(Task::Expr {
                in_list: false,
                closer: Some("}"),
                comma_ends: true,
                given: None,
            }));
        }
        if token.is_punct(":") {
            let opt_mark = self.consume_punct("?")?;
            let name_tok = self.lexer.next_token()?;
            let name = self.name_from(&name_tok, false)?;
            let var_ref = self.reference_of(name.clone(), name_tok.pos)?.expr;
            let val = if opt_mark.is_some() {
                RecEntryVal::Computed(RecordValue::Optional(var_ref))
            } else {
                RecEntryVal::Computed(RecordValue::Expr(var_ref))
            };
            let entry_span = self.span_from(token.pos);
            entries.push(RecEntry::Entry {
                key: RecordKey::Static(name),
                key_pos: token.pos,
                val,
                span: entry_span,
            });
            let sep = self.lexer.next_token()?;
            return self.after_record_entry(depth, open_pos, entries, true, sep, stack);
        }

        let key_pos = token.pos;
        if token.is_punct("(") {
            stack.push(ParseFrame::ValueRecord {
                depth,
                open_pos,
                entries,
                has_expr,
                state: RecordState::ComputedKey {
                    key_pos,
                    open_paren_pos: token.pos,
                },
            });
            return Ok(Step::Call(Task::Expr {
                in_list: false,
                closer: Some(")"),
                comma_ends: false,
                given: None,
            }));
        }

        let key = self.static_record_key_from(&token)?;
        self.record_after_key(
            depth,
            open_pos,
            entries,
            has_expr,
            key,
            key_pos,
            Some(token),
            stack,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn record_after_key(
        &mut self,
        depth: usize,
        open_pos: usize,
        mut entries: Vec<RecEntry>,
        mut has_expr: bool,
        mut key: RecordKey,
        mut key_pos: usize,
        mut key_tok: Option<FlanToken>,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        loop {
            let colon = self.lexer.next_token()?;
            if !colon.is_punct(":") {
                if (colon.is_punct(",") || colon.is_punct("}"))
                    && let Some(ref kt) = key_tok
                    && let FlanTokenKind::Word { is_identifier: id } = kt.kind
                {
                    let text = kt.text(self.src());
                    if (id || is_identifier(text)) && !is_reserved_word(text) {
                        let shown = visible_of(text);
                        return Err(self.syn_msg(
                            kt.pos,
                            format!(
                                "A record entry needs a `:`; write `:{shown}` for `{shown}: {shown}`."
                            ),
                        ));
                    }
                }
                return Err(self.mismatch(&colon, "`:`"));
            }

            let val_tok = self.lexer.next_token()?;
            let val_pos = val_tok.pos;

            if val_tok.is_word(self.src(), "delete") {
                let del_span = self.span_of(val_tok.pos, val_tok.end);
                let entry_span = self.span_of(key_pos, val_tok.end);
                let sep = self.lexer.next_token()?;
                has_expr = true;
                entries.push(RecEntry::Entry {
                    key,
                    key_pos,
                    val: RecEntryVal::Computed(RecordValue::Delete(del_span)),
                    span: entry_span,
                });
                if sep.is_punct("}") {
                    let res = self.finish_record(open_pos, entries, has_expr)?;
                    self.lexer.resume_at_line_breaks(open_pos);
                    return Ok(Step::Done(Ret::Value(res)));
                }
                if !sep.is_punct(",") {
                    return Err(self.mismatch(&sep, "`,` or `}`"));
                }
                let next = self.lexer.next_in_tag_place()?;
                let next_tok = self.after_comma(&sep, next, "}")?;
                if next_tok.is_punct("(") || next_tok.is_punct("...") || next_tok.is_punct(":") {
                    return self
                        .advance_record(depth, open_pos, entries, has_expr, next_tok, stack);
                }
                key_pos = next_tok.pos;
                key = self.static_record_key_from(&next_tok)?;
                key_tok = Some(next_tok);
                continue;
            }

            if let Some(leaf) = self.leaf_from(&val_tok)? {
                let leaf_end = val_tok.end;
                let sep = self.lexer.next_token()?;
                if !sep.is_punct(",") && !sep.is_punct("}") {
                    return self.begin_continue_value_for_record(
                        depth,
                        open_pos,
                        entries,
                        has_expr,
                        key,
                        key_pos,
                        ValueItem::Lit(leaf),
                        val_pos,
                        leaf_end,
                        &sep,
                        stack,
                    );
                }
                entries.push(RecEntry::Entry {
                    key,
                    key_pos,
                    val: RecEntryVal::Lit(leaf, self.span_of(val_pos, leaf_end)),
                    span: self.span_of(key_pos, leaf_end),
                });
                if sep.is_punct("}") {
                    let res = self.finish_record(open_pos, entries, has_expr)?;
                    self.lexer.resume_at_line_breaks(open_pos);
                    return Ok(Step::Done(Ret::Value(res)));
                }
                let next = self.lexer.next_in_tag_place()?;
                let next_tok = self.after_comma(&sep, next, "}")?;
                if next_tok.is_punct("(") || next_tok.is_punct("...") || next_tok.is_punct(":") {
                    return self
                        .advance_record(depth, open_pos, entries, has_expr, next_tok, stack);
                }
                key_pos = next_tok.pos;
                key = self.static_record_key_from(&next_tok)?;
                key_tok = Some(next_tok);
                continue;
            }

            stack.push(ParseFrame::ValueRecord {
                depth,
                open_pos,
                entries,
                has_expr,
                state: RecordState::Val {
                    key,
                    key_pos,
                    val_start: val_pos,
                },
            });
            return Ok(Step::Call(Task::Value {
                token: val_tok,
                position: Some(ValuePosition::RecordValue),
                parent_depth: depth,
            }));
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn begin_continue_value_for_record(
        &mut self,
        depth: usize,
        open_pos: usize,
        entries: Vec<RecEntry>,
        has_expr: bool,
        key: RecordKey,
        key_pos: usize,
        val: ValueItem,
        start: usize,
        val_end: usize,
        sep: &FlanToken,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let given = self.prepare_continue_value(val, start, val_end, sep, "`,` or `}`")?;
        stack.push(ParseFrame::ValueRecord {
            depth,
            open_pos,
            entries,
            has_expr,
            state: RecordState::Continued { key, key_pos },
        });
        Ok(Step::Call(Task::Expr {
            in_list: false,
            closer: Some("}"),
            comma_ends: true,
            given: Some(given),
        }))
    }

    fn after_record_entry(
        &mut self,
        depth: usize,
        open_pos: usize,
        entries: Vec<RecEntry>,
        has_expr: bool,
        sep: FlanToken,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if sep.is_punct("}") {
            let res = self.finish_record(open_pos, entries, has_expr)?;
            self.lexer.resume_at_line_breaks(open_pos);
            return Ok(Step::Done(Ret::Value(res)));
        }
        if !sep.is_punct(",") {
            return Err(self.mismatch(&sep, "`,` or `}`"));
        }
        let next = self.lexer.next_in_tag_place()?;
        let next_tok = self.after_comma(&sep, next, "}")?;
        self.advance_record(depth, open_pos, entries, has_expr, next_tok, stack)
    }

    fn static_record_key_from(&self, token: &FlanToken) -> Result<RecordKey, ParseError> {
        match &token.kind {
            FlanTokenKind::String(s) => {
                if s.code_point_len() > MAX_SYMBOL_LENGTH {
                    return Err(self.syn(SyntaxError::symbol_too_long(
                        MAX_SYMBOL_LENGTH,
                        self.loc(token.pos),
                    )));
                }
                Ok(RecordKey::Static(s.clone()))
            }
            FlanTokenKind::Word { is_identifier: id } => {
                let text = token.text(self.src());
                if *id || is_unquoted_key(text) {
                    let s = Wtf8String::from(text);
                    if s.code_point_len() > MAX_SYMBOL_LENGTH {
                        return Err(self.syn(SyntaxError::symbol_too_long(
                            MAX_SYMBOL_LENGTH,
                            self.loc(token.pos),
                        )));
                    }
                    Ok(RecordKey::Static(s))
                } else {
                    Err(self.syn(SyntaxError::invalid_record_key(text, self.loc(token.pos))))
                }
            }
            FlanTokenKind::Number(_) => {
                let text = token.text(self.src());
                if is_unquoted_key(text) {
                    let s = Wtf8String::from(text);
                    if s.code_point_len() > MAX_SYMBOL_LENGTH {
                        return Err(self.syn(SyntaxError::symbol_too_long(
                            MAX_SYMBOL_LENGTH,
                            self.loc(token.pos),
                        )));
                    }
                    Ok(RecordKey::Static(s))
                } else {
                    Err(self.syn(SyntaxError::invalid_record_key(text, self.loc(token.pos))))
                }
            }
            _ => Err(self.mismatch(token, "a record key")),
        }
    }

    fn finish_record(
        &self,
        open_pos: usize,
        entries: Vec<RecEntry>,
        has_expr: bool,
    ) -> Result<ValueItem, ParseError> {
        let span = self.span_from(open_pos);
        if !has_expr {
            let mut map = BTreeMap::new();
            for entry in entries {
                let RecEntry::Entry {
                    key: RecordKey::Static(k),
                    key_pos,
                    val: RecEntryVal::Lit(v, _),
                    ..
                } = entry
                else {
                    unreachable!();
                };
                if map.contains_key(&k) {
                    return Err(self.syn(SyntaxError::duplicate_key(&k, self.loc(key_pos))));
                }
                map.insert(k, v);
            }
            let rec = FabricRecord::from_map(map)
                .map_err(|_| SyntaxError::symbol_too_long(MAX_SYMBOL_LENGTH, self.loc(open_pos)))?;
            Ok(ValueItem::Lit(Value::Record(rec)))
        } else {
            let ast_entries = entries
                .into_iter()
                .map(|e| match e {
                    RecEntry::Entry {
                        key,
                        val,
                        span: entry_span,
                        ..
                    } => {
                        let value = match val {
                            RecEntryVal::Lit(v, val_span) => RecordValue::Expr(Expr::Literal {
                                value: v,
                                span: val_span,
                            }),
                            RecEntryVal::Computed(rv) => rv,
                        };
                        RecordItem::Entry(Box::new(RecordEntry {
                            key,
                            value,
                            span: entry_span,
                        }))
                    }
                    RecEntry::Spread {
                        expr,
                        span: spread_span,
                    } => RecordItem::Spread {
                        expr: Box::new(expr),
                        span: spread_span,
                    },
                })
                .collect();
            Ok(ValueItem::Expr {
                expr: Expr::Record {
                    entries: ast_entries,
                    span,
                },
                parenthesized: false,
            })
        }
    }

    // -----------------------------------------------------------------------
    // Pickles
    // -----------------------------------------------------------------------

    fn begin_pickle(
        &mut self,
        hash: FlanToken,
        parent_depth: usize,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let depth = self.next_depth(&hash, parent_depth)?;
        let peek = self.lexer.peek_token()?;
        if peek.pos != hash.end {
            return Err(self.syn(SyntaxError::expected("a tag", self.loc(hash.end))));
        }

        let tag_tok = self.lexer.next_token()?;
        if tag_tok.is_punct("(") {
            stack.push(ParseFrame::ValuePickle {
                depth,
                open_pos: hash.pos,
                state: PickleState::ComputedTag {
                    open_paren_pos: tag_tok.pos,
                },
            });
            return Ok(Step::Call(Task::Expr {
                in_list: false,
                closer: Some(")"),
                comma_ends: false,
                given: None,
            }));
        }

        let Some(ft) = tag_tok.to_fval_token() else {
            return Err(self.mismatch(&tag_tok, "a tag"));
        };
        let s = parse_broad_tag(self.lexer.inner_mut(), &ft, TagKind::Pickle)?;
        self.pickle_after_tag(depth, hash.pos, PickleTag::Static(s), false, stack)
    }

    fn pickle_after_tag(
        &mut self,
        depth: usize,
        open_pos: usize,
        tag: PickleTag,
        has_expr: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let open = self.lexer.next_token()?;
        if open.is_punct("[") || open.is_punct("{") {
            stack.push(ParseFrame::ValuePickle {
                depth,
                open_pos,
                state: PickleState::BracketPayload { tag, has_expr },
            });
            return Ok(Step::Call(Task::Value {
                token: open,
                position: None,
                parent_depth: depth,
            }));
        }
        if !open.is_punct("(") {
            return Err(self.mismatch(&open, "`(`, `[`, or `{`"));
        }

        stack.push(ParseFrame::ValuePickle {
            depth,
            open_pos,
            state: PickleState::ParenPayload {
                tag,
                has_expr,
                open_paren_pos: open.pos,
            },
        });
        Ok(Step::Call(Task::Expr {
            in_list: false,
            closer: Some(")"),
            comma_ends: false,
            given: None,
        }))
    }

    // -----------------------------------------------------------------------
    // Error helpers (`FlanSyntaxError`)
    // -----------------------------------------------------------------------

    #[cold]
    fn mixed_operators(&self, first: &str, second: &str, pos: usize) -> ParseError {
        self.syn_msg(
            pos,
            format!("Cannot mix `{first}` with `{second}` without parentheses."),
        )
    }

    #[cold]
    fn form_not_operand(&self, word: &str, pos: usize) -> ParseError {
        let article = if word.starts_with(['a', 'e', 'i', 'o', 'u']) {
            "an"
        } else {
            "a"
        };
        self.syn_msg(
            pos,
            format!("Cannot use {article} `{word}` as an operand without parentheses."),
        )
    }

    #[cold]
    fn after_operand_error(
        &self,
        token: &FlanToken,
        in_list: bool,
        closer: Option<&str>,
        comma_ends: bool,
        statement_top: bool,
    ) -> ParseError {
        let text = token.text(self.src());
        if token.kind == FlanTokenKind::DocComment {
            return ParseError::Unsupported("Doc comments (`---`) are not supported yet.".into());
        }
        if is_assignment_operator(token) {
            return if statement_top {
                self.syn_msg(
                    token.pos,
                    "Cannot assign to an expression; only to a variable.",
                )
            } else {
                self.syn_msg(
                    token.pos,
                    format!("Cannot use `{}` in an expression.", visible_of(text)),
                )
            };
        }
        if token.is_punct(":") && closer == Some("]") && comma_ends {
            return self.syn_msg(
                token.pos,
                "An indexed entry's index must be an `int` literal or in parentheses.",
            );
        }
        if let Some(c) = closer {
            if in_list {
                return self.syn(SyntaxError::unexpected_token(
                    text,
                    &format!("an expression operator, end of statement, or `{c}`"),
                    self.loc(token.pos),
                ));
            }
            return self.syn(SyntaxError::unexpected_token(
                text,
                &expression_ends(c, comma_ends),
                self.loc(token.pos),
            ));
        }
        if token.is_closer() {
            return self.syn(SyntaxError::unmatched_closer(text, self.loc(token.pos)));
        }
        if in_list {
            return self.syn(SyntaxError::unexpected_token(
                text,
                "an expression operator or end of statement",
                self.loc(token.pos),
            ));
        }
        self.syn(SyntaxError::unexpected_token_after(
            text,
            "the expression",
            self.loc(token.pos),
        ))
    }
}

fn push_array_value(
    items: &mut Vec<ArrayEntry>,
    length: &mut usize,
    has_expr: &mut bool,
    val: ValueItem,
    span: Span,
) {
    match val {
        ValueItem::Lit(v) => {
            *length += 1;
            items.push(ArrayEntry::LitValue(v, span));
        }
        ValueItem::Expr { expr, .. } => {
            *length += 1;
            *has_expr = true;
            items.push(ArrayEntry::Expr(Box::new(ArrayItem::Element(expr))));
        }
        ValueItem::Optional(expr) => {
            *length += 1;
            *has_expr = true;
            items.push(ArrayEntry::Expr(Box::new(ArrayItem::OptionalElement {
                expr,
                span,
            })));
        }
        ValueItem::Spread {
            expr,
            span: spread_span,
        } => {
            *has_expr = true;
            items.push(ArrayEntry::Expr(Box::new(ArrayItem::Spread {
                expr,
                span: spread_span,
            })));
        }
    }
}

fn push_record_entry(
    entries: &mut Vec<RecEntry>,
    has_expr: &mut bool,
    key: RecordKey,
    key_pos: usize,
    val: ValueItem,
    val_span: Span,
    entry_span: Span,
) {
    let rec_val = match val {
        ValueItem::Lit(v) => RecEntryVal::Lit(v, val_span),
        ValueItem::Expr { expr, .. } => {
            *has_expr = true;
            RecEntryVal::Computed(RecordValue::Expr(expr))
        }
        ValueItem::Optional(expr) => {
            *has_expr = true;
            RecEntryVal::Computed(RecordValue::Optional(expr))
        }
        ValueItem::Spread { .. } => unreachable!(),
    };
    entries.push(RecEntry::Entry {
        key,
        key_pos,
        val: rec_val,
        span: entry_span,
    });
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum OpCluster {
    VoidWrangler,
    Comparison,
    Boolean,
    Arithmetic,
    Bitwise,
    Coercion,
}

#[derive(Clone, Copy)]
struct BinaryOpInfo {
    cluster: OpCluster,
    level: u8,
    conjunct: bool,
}

fn binary_op_info(op: &str) -> Option<BinaryOpInfo> {
    let info = match op {
        "??" => BinaryOpInfo {
            cluster: OpCluster::VoidWrangler,
            level: 0,
            conjunct: false,
        },
        ":==:" | ":!=:" | ":<:" | ":<=:" | ":>:" | ":>=:" | ":<=>:" | "==" | "!=" | "<" | "<="
        | ">" | ">=" | "<=>" | "instanceof" => BinaryOpInfo {
            cluster: OpCluster::Comparison,
            level: 0,
            conjunct: true,
        },
        "&&" | "||" => BinaryOpInfo {
            cluster: OpCluster::Boolean,
            level: 0,
            conjunct: false,
        },
        "+" | "-" => BinaryOpInfo {
            cluster: OpCluster::Arithmetic,
            level: 1,
            conjunct: false,
        },
        "*" | "/" | "%" => BinaryOpInfo {
            cluster: OpCluster::Arithmetic,
            level: 2,
            conjunct: false,
        },
        "**" => BinaryOpInfo {
            cluster: OpCluster::Arithmetic,
            level: 3,
            conjunct: false,
        },
        "<<" | ">>" => BinaryOpInfo {
            cluster: OpCluster::Bitwise,
            level: 4,
            conjunct: false,
        },
        "&" => BinaryOpInfo {
            cluster: OpCluster::Bitwise,
            level: 3,
            conjunct: false,
        },
        "^" => BinaryOpInfo {
            cluster: OpCluster::Bitwise,
            level: 2,
            conjunct: false,
        },
        "|" => BinaryOpInfo {
            cluster: OpCluster::Bitwise,
            level: 1,
            conjunct: false,
        },
        "as" => BinaryOpInfo {
            cluster: OpCluster::Coercion,
            level: 1,
            conjunct: false,
        },
        _ => return None,
    };
    Some(info)
}

fn str_to_binary_op(op: &str) -> Option<BinaryOp> {
    match op {
        "+" => Some(BinaryOp::Add),
        "-" => Some(BinaryOp::Sub),
        "*" => Some(BinaryOp::Mul),
        "/" => Some(BinaryOp::Div),
        "%" => Some(BinaryOp::Rem),
        "**" => Some(BinaryOp::Pow),
        "==" => Some(BinaryOp::Eq),
        "!=" => Some(BinaryOp::Ne),
        "<" => Some(BinaryOp::Lt),
        "<=" => Some(BinaryOp::Le),
        ">" => Some(BinaryOp::Gt),
        ">=" => Some(BinaryOp::Ge),
        "<=>" => Some(BinaryOp::Cmp),
        ":==:" => Some(BinaryOp::DataEq),
        ":!=:" => Some(BinaryOp::DataNe),
        ":<:" => Some(BinaryOp::DataLt),
        ":<=:" => Some(BinaryOp::DataLe),
        ":>:" => Some(BinaryOp::DataGt),
        ":>=:" => Some(BinaryOp::DataGe),
        ":<=>:" => Some(BinaryOp::DataCmp),
        "&&" => Some(BinaryOp::And),
        "||" => Some(BinaryOp::Or),
        "&" => Some(BinaryOp::BitAnd),
        "|" => Some(BinaryOp::BitOr),
        "^" => Some(BinaryOp::BitXor),
        "<<" => Some(BinaryOp::Shl),
        ">>" => Some(BinaryOp::Shr),
        "as" => Some(BinaryOp::As),
        "instanceof" => Some(BinaryOp::InstanceOf),
        _ => None,
    }
}

pub(crate) fn breaker_name_of(name: &Wtf8String) -> Wtf8String {
    let mut out = Wtf8Buf::with_capacity("break ".len() + name.byte_len());
    out.push_str("break ");
    out.push_wtf8(name);
    out.into_string()
}

fn ends_escape_form(token: &FlanToken, src: &str) -> bool {
    matches!(
        token.kind,
        FlanTokenKind::End | FlanTokenKind::Punct(";" | "}" | ")" | "]" | "," | ":" | ".")
    ) || (is_binary_operator(token, src)
        && !matches!(token.kind, FlanTokenKind::Punct("!" | "~" | "+" | "-")))
}

fn always_exits(expr: &Expr) -> bool {
    // Iterative post-order evaluation for arbitrary nesting depth.
    enum Work<'a> {
        Eval(&'a Expr),
        OrNext(std::slice::Iter<'a, Statement>, Option<&'a Expr>),
        AndNext(&'a Expr),
        TryAfterFinally(&'a Expr, Option<&'a Expr>),
    }
    let mut stack: Vec<Work<'_>> = vec![Work::Eval(expr)];
    let mut result = false;
    while let Some(w) = stack.pop() {
        match w {
            Work::Eval(e) => match e {
                Expr::Throw { .. } => result = true,
                Expr::Block {
                    breaker: None,
                    statements,
                    result: res,
                    ..
                } => {
                    result = false;
                    stack.push(Work::OrNext(
                        statements.iter(),
                        res.as_ref().map(|r| &*r.expr),
                    ));
                }
                Expr::If {
                    then_branch,
                    else_branch: Some(eb),
                    ..
                } => {
                    stack.push(Work::AndNext(eb));
                    stack.push(Work::Eval(then_branch));
                }
                Expr::Try {
                    body,
                    handler,
                    finally_block,
                    ..
                } => {
                    if let Some(fin) = finally_block {
                        stack.push(Work::TryAfterFinally(body, handler.as_deref()));
                        stack.push(Work::Eval(fin));
                    } else if let Some(h) = handler {
                        stack.push(Work::AndNext(h));
                        stack.push(Work::Eval(body));
                    } else {
                        stack.push(Work::Eval(body));
                    }
                }
                _ => result = false,
            },
            Work::OrNext(mut iter, res_expr) => {
                if result {
                    continue;
                }
                let mut pushed = false;
                for stmt in iter.by_ref() {
                    let sub = match stmt {
                        Statement::Const { value, .. } | Statement::Assign { value, .. } => {
                            Some(value)
                        }
                        Statement::Let { value, .. } => value.as_ref(),
                        Statement::Expr(e) => Some(e),
                        Statement::Fn(_) => None,
                    };
                    if let Some(s) = sub {
                        stack.push(Work::OrNext(iter, res_expr));
                        stack.push(Work::Eval(s));
                        pushed = true;
                        break;
                    }
                }
                if !pushed && let Some(r) = res_expr {
                    stack.push(Work::Eval(r));
                }
            }
            Work::AndNext(rhs) => {
                if result {
                    stack.push(Work::Eval(rhs));
                }
            }
            Work::TryAfterFinally(body, handler) => {
                if result {
                    continue;
                }
                if let Some(h) = handler {
                    stack.push(Work::AndNext(h));
                    stack.push(Work::Eval(body));
                } else {
                    stack.push(Work::Eval(body));
                }
            }
        }
    }
    result
}

fn is_binary_operator(token: &FlanToken, src: &str) -> bool {
    match token.kind {
        FlanTokenKind::Punct(p) => binary_op_info(p).is_some(),
        FlanTokenKind::Word { .. } => matches!(token.text(src), "as" | "instanceof"),
        _ => false,
    }
}

fn is_assignment_operator(token: &FlanToken) -> bool {
    matches!(
        token.kind,
        FlanTokenKind::Punct(
            "=" | "+=" | "-=" | "*=" | "/=" | "%=" | "**=" | "<<=" | ">>=" | "&=" | "^=" | "|="
        )
    )
}

fn is_slice_token(token: &FlanToken) -> bool {
    matches!(token.kind, FlanTokenKind::Punct(".." | "..!"))
}

fn is_signed_start(token: &FlanToken, src: &str) -> bool {
    match token.kind {
        FlanTokenKind::Punct("!" | "~" | "+" | "-") => true,
        FlanTokenKind::Number(_) => token.text(src).starts_with(['+', '-']),
        _ => false,
    }
}

fn starts_operand(token: &FlanToken, src: &str) -> bool {
    match token.kind {
        FlanTokenKind::End => false,
        FlanTokenKind::Punct(p) => matches!(p, "(" | "[" | "{" | "#" | "!" | "~" | "+" | "-"),
        FlanTokenKind::Word { .. } => !matches!(token.text(src), "as" | "instanceof"),
        _ => true,
    }
}

fn begins_expression_at(token: &FlanToken, pos: ValuePosition) -> bool {
    if pos != ValuePosition::HoleCount && !matches!(token.kind, FlanTokenKind::Punct(_)) {
        return true;
    }
    match token.kind {
        FlanTokenKind::Word { .. }
        | FlanTokenKind::String(_)
        | FlanTokenKind::Symbol(_)
        | FlanTokenKind::TemplateOpen(_) => true,
        FlanTokenKind::Punct(p) => matches!(p, "(" | "[" | "{" | "#" | "!" | "~" | "+" | "-"),
        _ => false,
    }
}

fn expression_ends(closer: &str, comma_ends: bool) -> String {
    if comma_ends {
        format!("`,` or `{closer}`")
    } else {
        format!("`{closer}`")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse_eval(src: &str) -> Result<Program, ParseError> {
        parse_program(
            src,
            Some("test"),
            ParseMode::Eval,
            &ScopeBindings::new(),
            &ScopeBindings::new(),
        )
    }

    #[test]
    fn parses_deep_nested_constructs_iteratively_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let parens = format!("{}{}{}", "(".repeat(2048), "1", ")".repeat(2048));
                assert!(parse_eval(&parens).is_ok());

                let computed = format!("{}{}{}", "[(".repeat(256), "1", ")]".repeat(256));
                assert!(parse_eval(&computed).is_ok());

                let blocks = format!("{}{}{}", "{ => ".repeat(1024), "1", " }".repeat(1024));
                assert!(parse_eval(&blocks).is_ok());

                let ifs = format!(
                    "{}{}{}",
                    "if (true) { => ".repeat(1024),
                    "1",
                    " }".repeat(1024)
                );
                assert!(parse_eval(&ifs).is_ok());

                let lit_ok = format!("{}{}{}", "[".repeat(512), "1", "]".repeat(512));
                assert!(parse_eval(&lit_ok).is_ok());

                let lit_deep = format!("{}{}{}", "[".repeat(513), "1", "]".repeat(513));
                let err = parse_eval(&lit_deep).unwrap_err();
                assert!(err.ends_run());
                assert!(
                    err.to_string()
                        .contains("Nesting too deep: more than 512 levels."),
                    "unexpected error: {err}"
                );
            })
            .expect("spawn 1 MiB thread");
        handle.join().expect("1 MiB thread parsed cleanly");
    }

    #[test]
    fn matches_js_lexer_and_parser_edge_cases() {
        // Multi-backtick template opener reports full backtick run as token text.
        let e = parse_eval("cons``\n").unwrap_err();
        assert_eq!(
            e.to_string(),
            "test:1:5: Unexpected token ````; expected an expression operator or end of statement."
        );

        // Unterminated doc comment lexed immediately at `---` (inside `[...]` where line mode is off).
        let e = parse_eval("[a.\n---\nhello\n]").unwrap_err();
        assert_eq!(e.to_string(), "test:4:2: Unterminated doc comment.");

        // `*` in call args and method calls.
        let e = parse_eval("f(1, *m)").unwrap_err();
        assert_eq!(
            e.to_string(),
            "test:1:6: Cannot use `*` except as the only argument of a call, as `<target>(*<message>)`."
        );
        let e = parse_eval("x.m(*m)").unwrap_err();
        assert!(
            e.to_string()
                .contains("Cannot apply a message in a method call")
        );

        // `#0x[...]` uses Flan fallback tokens (`<`, backtick) for unexpected-token errors,
        // and signs after a quoted hash tag are operators whereas signs among digits begin numbers.
        let e = parse_eval("#0x[01<]").unwrap_err();
        assert_eq!(
            e.to_string(),
            "test:1:7: Unexpected token `<`; expected hex digits or `]`."
        );
        let e = parse_eval("#0x[\"x\" -1]").unwrap_err();
        assert_eq!(
            e.to_string(),
            "test:1:9: Unexpected token `-`; expected `:`."
        );
        let e = parse_eval("#base64[\"x\" +1]").unwrap_err();
        assert_eq!(
            e.to_string(),
            "test:1:13: Unexpected token `+`; expected `:`."
        );
        let e = parse_eval("#0x[\"x\": 01 -1]").unwrap_err();
        assert_eq!(
            e.to_string(),
            "test:1:13: Unexpected token `-1`; expected hex digits or `]`."
        );

        // Keyword arg lookahead propagates lexer errors on the peeked token.
        let e = parse_eval("f(a, foo@T@1e)").unwrap_err();
        assert_eq!(e.to_string(), "test:1:12: Invalid symbol: `@1e`.");
    }

    #[test]
    fn clears_tag_place_after_delegated_value_token() {
        let cases: &[(&str, &str)] = &[
            ("#T@1 a.b", "`a`"),
            ("#\"T\"a.b(1)", "`a`"),
            ("#quant[m a.b]", "`a`"),
            ("{ a: 1, \"s\"a.b: 2 }", "`a`"),
            ("#0x[00] a.b", "`a`"),
            ("#base64[AA] a.b", "`a`"),
        ];
        for &(src, expected_tok) in cases {
            let err = parse_eval(src).unwrap_err().to_string();
            assert!(
                err.contains(expected_tok) && !err.contains("`a.b`"),
                "for {src:?}, got unexpected error: {err}"
            );
        }
    }

    #[test]
    fn reads_blob_payload_fallback_tokens_with_statement_lexer() {
        let e1 = parse_eval("#0x[01 -a").unwrap_err().to_string();
        assert_eq!(
            e1,
            "test:1:8: Unexpected token `-`; expected hex digits or `]`."
        );
        let e2 = parse_eval("#0x[1 +=]").unwrap_err().to_string();
        assert_eq!(
            e2,
            "test:1:7: Unexpected token `+=`; expected hex digits or `]`."
        );
        let e3 = parse_eval("#0x[\"x\" /=").unwrap_err().to_string();
        assert_eq!(e3, "test:1:9: Unexpected token `/=`; expected `:`.");
        let e4 = parse_eval("#0x[\"x\" ::").unwrap_err().to_string();
        assert_eq!(e4, "test:1:9: Unexpected token `::`; expected `:`.");
        // Sign after a blob's string label is tokenized as an operator (`-`/`+`),
        // while a sign in digit place stays joined with its number (`-1`).
        for (src, expected) in [
            (
                "#0x[\"x\" -1]",
                "test:1:9: Unexpected token `-`; expected `:`.",
            ),
            (
                "#0x[\"x\" +1]",
                "test:1:9: Unexpected token `+`; expected `:`.",
            ),
            (
                "#0x[\"x\" -0x10]",
                "test:1:9: Unexpected token `-`; expected `:`.",
            ),
            (
                "#0x[\"x\" -1e3]",
                "test:1:9: Unexpected token `-`; expected `:`.",
            ),
            (
                "#0x[\"x\" -nan]",
                "test:1:9: Unexpected token `-`; expected `:`.",
            ),
            (
                "#0x[\"x\" -infinity]",
                "test:1:9: Unexpected token `-`; expected `:`.",
            ),
            (
                "#base64[\"x\" -1]",
                "test:1:13: Unexpected token `-`; expected `:`.",
            ),
            (
                "#0x[01 -1]",
                "test:1:8: Unexpected token `-1`; expected hex digits or `]`.",
            ),
            (
                "#0x[\"x\": -1]",
                "test:1:10: Unexpected token `-1`; expected hex digits or `]`.",
            ),
        ] {
            assert_eq!(
                parse_eval(src).unwrap_err().to_string(),
                expected,
                "src={src}"
            );
        }
    }

    #[test]
    fn rejects_underflowed_float_hole_count_as_not_positive_int() {
        let e1 = parse_eval("[hole * 1e-400]").unwrap_err().to_string();
        assert_eq!(e1, "test:1:9: Hole count must be a positive integer.");
        let e2 = parse_eval("[hole * 1e999]").unwrap_err().to_string();
        assert_eq!(e2, "test:1:9: Hole count must be a positive integer.");
    }

    #[test]
    fn reports_reserved_word_in_reference_positions_and_quotes_errors() {
        for (src, expected) in [
            (
                "[unused]",
                "test:1:2: Cannot use `unused` as a name: it is a reserved word.",
            ),
            (
                "(unused)",
                "test:1:2: Cannot use `unused` as a name: it is a reserved word.",
            ),
            (
                "1 + unused",
                "test:1:5: Cannot use `unused` as a name: it is a reserved word.",
            ),
            (
                "1 + export",
                "test:1:5: Cannot use `export` as a name: it is a reserved word.",
            ),
            (
                "{ \"\\e\\u{9b,2028,feff}\\t\\u{d800}\": 1, \"\\e\\u{9b,2028,feff}\\t\\u{d800}\": 2 }",
                "test:1:38: Duplicate key: `\\e\\u{9b,2028,feff}\\t\\u{d800}`.",
            ),
        ] {
            assert_eq!(parse_eval(src).unwrap_err().to_string(), expected);
        }
    }
}
