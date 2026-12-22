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
    ArrayItem, BinaryOp, BlockResult, CallArg, CompoundOp, Expr, PickleTag, Program, RecordEntry,
    RecordKey, RecordValue, Statement, UnaryOp,
};
use flan_data_model::{
    FabricArrayBuilder, FabricRecord, MAX_ARRAY_LENGTH, MAX_SYMBOL_LENGTH, RuntimeError, Value,
};
use flan_fval1::internal::{
    NumberValue, TagKind, is_word_byte, parse_base64_form_broad_with, parse_broad_tag,
    parse_hex_form_broad_with, value_from_number_token, word_form_ahead,
};
use flan_fval1::{MAX_DEPTH, SyntaxError, SyntaxLocation};
use flan_util::{Span, Wtf8String, content_of_wtf8, is_identifier, is_unquoted_key, visible_of};
use num_bigint::{BigInt, Sign};

use crate::check::{BindingKind, ScopeBindings};
use crate::lexer::{FlanToken, FlanTokenKind, LineModeState, StatementLexer};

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
        if matches!(s, "this" | "super" | "class") || (is_identifier(s) && !is_reserved_word(s)) {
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
    Import,
    Namespace,
}

impl DeclKind {
    fn from_binding_kind(kind: BindingKind) -> Option<Self> {
        match kind {
            BindingKind::Prelude => Some(Self::Import),
            BindingKind::Namespace => Some(Self::Namespace),
            BindingKind::Const => Some(Self::Const),
            BindingKind::Let { optional: false } => Some(Self::Let),
            BindingKind::Let { optional: true } => Some(Self::LetOpt),
            BindingKind::Grant => None,
        }
    }
}

struct ParsedBody {
    statements: Vec<Statement>,
    result: Option<BlockResult>,
    separated: bool,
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

enum ArrayEntry {
    LitValue(Value, Span),
    LitHoles(usize, Span),
    Expr(ArrayItem),
}

enum RecEntryVal {
    Lit(Value, Span),
    Computed(RecordValue),
}

struct RecEntry {
    key: RecordKey,
    key_pos: usize,
    val: RecEntryVal,
    span: Span,
}

enum ValueItem {
    Lit(Value),
    Expr { expr: Expr, parenthesized: bool },
    Optional(Expr),
}

enum Task {
    BlockBody {
        closer: Option<&'static str>,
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
}

enum Ret {
    Body(ParsedBody),
    Expr(Expr),
    Operand(ParsedOperand),
    Primary(PrimaryResult),
    Value(ValueItem),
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
        test: Expr,
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
    Else {
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
}

enum CallKind {
    Call,
    Method { name: Wtf8String, name_span: Span },
}

enum PostfixPending {
    Index,
    Arg {
        call_kind: CallKind,
        args: Vec<CallArg>,
        is_opt: bool,
    },
}

enum ArrayState {
    Item { item_start: usize },
    Continued,
    HoleCount { entry_start: usize },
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
    ValueBlockEntry {
        open_pos: usize,
        saved_line_mode: LineModeState,
        closer: &'static str,
    },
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
        for (name, info) in prelude {
            if let Some(dk) = DeclKind::from_binding_kind(info.kind) {
                seen.insert(name.clone());
                prelude_declared.push((name.clone(), dk));
            }
        }
        if mode == ParseMode::Repl {
            for (name, info) in prior_bindings {
                if !seen.contains(name)
                    && let Some(dk) = DeclKind::from_binding_kind(info.kind)
                {
                    seen.insert(name.clone());
                    prelude_declared.push((name.clone(), dk));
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
            nesting: 0,
            statement_nesting: None,
        }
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
        let mut step = self.start_task(Task::BlockBody { closer: None }, &mut stack)?;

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
            Task::BlockBody { closer } => {
                let prev_declared = std::mem::take(&mut self.declared);
                self.outer_scopes.push(prev_declared);
                self.nesting += 1;

                let at_top = closer.is_none() && self.outer_scopes.len() == 1;
                if at_top {
                    for (name, kind) in &self.prelude_declared {
                        self.declared.insert(name.clone(), *kind);
                    }
                }
                self.advance_block_body(closer, at_top, Vec::new(), false, stack)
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
                at_top,
                mut statements,
                mut separated,
                pending,
            } => match pending {
                BlockPending::Result { arrow_pos, opt } => {
                    let Ret::Expr(res_expr) = ret else {
                        unreachable!();
                    };
                    let res_span = self.span_from(arrow_pos);
                    let result = Some(BlockResult {
                        optional: opt,
                        expr: Box::new(res_expr),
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
                    name,
                    name_span,
                    keyword_pos,
                    marked_unused,
                } => {
                    let Ret::Expr(init) = ret else {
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
                            unused,
                            value: Some(init),
                            span,
                        }
                    } else {
                        Statement::Const {
                            name,
                            name_span,
                            optional,
                            unused,
                            value: init,
                            span,
                        }
                    };
                    statements.push(stmt);
                    if self.consume_punct(";")?.is_some() {
                        separated = true;
                    }
                    self.advance_block_body(closer, at_top, statements, separated, stack)
                }
                BlockPending::ReplImplicitLet {
                    name,
                    name_span,
                    first_pos,
                    marked_unused,
                } => {
                    let Ret::Expr(init) = ret else {
                        unreachable!();
                    };
                    let span = self.span_from(first_pos);
                    self.declared.insert(name.clone(), DeclKind::Let);
                    statements.push(Statement::Let {
                        name,
                        name_span,
                        optional: false,
                        unused: marked_unused.is_some(),
                        value: Some(init),
                        span,
                    });
                    if self.consume_punct(";")?.is_some() {
                        separated = true;
                    }
                    self.advance_block_body(closer, at_top, statements, separated, stack)
                }
                BlockPending::Assign {
                    name,
                    name_span,
                    first_pos,
                    op,
                    optional_span,
                    marked_unused,
                } => {
                    let Ret::Expr(rhs) = ret else {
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
                        value: rhs,
                        span,
                    });
                    if self.consume_punct(";")?.is_some() {
                        separated = true;
                    }
                    self.advance_block_body(closer, at_top, statements, separated, stack)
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
                    let Ret::Expr(expr) = ret else {
                        unreachable!();
                    };
                    self.statement_nesting = outer_stmt_nesting;
                    if let Some(mark_pos) = marked_unused {
                        return Err(self.unused_not_definition(mark_pos));
                    }
                    statements.push(Statement::Expr(expr));
                    if self.consume_punct(";")?.is_some() {
                        separated = true;
                    }
                    self.advance_block_body(closer, at_top, statements, separated, stack)
                }
            },

            ParseFrame::Paren { open_pos } => {
                let Ret::Expr(inner) = ret else {
                    unreachable!();
                };
                self.expect_punct(")", None)?;
                self.lexer.resume_at_line_breaks(open_pos);
                Ok(Step::Done(Ret::Primary(PrimaryResult::plain(inner))))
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
                        statements: body.statements,
                        result: body.result,
                        span,
                    },
                ))))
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
                    let Ret::Expr(test) = ret else {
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
                            test,
                            open_brace_pos: open_brace.pos,
                            saved_line_mode,
                        },
                    });
                    Ok(Step::Call(Task::BlockBody { closer: Some("}") }))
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
                        statements: body.statements,
                        result: body.result,
                        span: self.span_from(open_brace_pos),
                    };
                    branches.push((kw_pos, test, then_branch));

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
                        Ok(Step::Call(Task::BlockBody { closer: Some("}") }))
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
                    ValueItem::Optional(_) => {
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
                    let Ret::Expr(key) = ret else {
                        unreachable!();
                    };
                    let after = self.lexer.next_token()?;
                    if after.is_punct("]") {
                        let span = self.span_from(start);
                        let new_node = Expr::Index {
                            target: Box::new(node),
                            key: Box::new(key),
                            span,
                        };
                        self.continue_postfix(
                            in_list, closer, comma_ends, start, signed, new_node, None, None, stack,
                        )
                    } else if is_slice_token(&after) {
                        Err(ParseError::Unsupported(
                            "Slice forms (`..`, `..!`) are not supported yet.".into(),
                        ))
                    } else {
                        Err(self.mismatch(&after, "`]`"))
                    }
                }
                PostfixPending::Arg {
                    call_kind,
                    mut args,
                    is_opt,
                } => {
                    let Ret::Expr(arg_expr) = ret else {
                        unreachable!();
                    };
                    args.push(if is_opt {
                        CallArg::OptionalPositional(arg_expr)
                    } else {
                        CallArg::Positional(arg_expr)
                    });
                    let sep = self.lexer.next_token()?;
                    if sep.is_punct(")") {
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
                        return self.continue_postfix(
                            in_list, closer, comma_ends, start, signed, new_node, None, None, stack,
                        );
                    }
                    if !sep.is_punct(",") {
                        return Err(self.mismatch(&sep, "`,` or `)`"));
                    }
                    let after = self.lexer.peek_token()?;
                    let _ = self.after_comma(&sep, after, ")")?;
                    self.start_next_call_arg(
                        in_list, closer, comma_ends, start, signed, node, call_kind, args, stack,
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
                    return self.finish_expr(first.expr, in_list);
                };
                let info = binary_op_info(&op).expect("known binary operator");
                match info.cluster {
                    OpCluster::VoidWrangler => Err(ParseError::Unsupported(
                        "The `??` operator is not supported yet.".into(),
                    )),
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
                Ok(Step::Done(Ret::Expr(operand.expr)))
            }

            ParseFrame::MarkedOperand { closer, comma_ends } => {
                let Ret::Operand(operand) = ret else {
                    unreachable!();
                };
                self.check_not_bare(operand.bare_form)?;
                let next = self.lexer.peek_token()?;
                if next.is_punct(closer) || (comma_ends && next.is_punct(",")) {
                    return Ok(Step::Done(Ret::Expr(operand.expr)));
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
                    let Ret::Expr(expr) = ret else {
                        unreachable!();
                    };
                    length += 1;
                    has_expr = true;
                    items.push(ArrayEntry::Expr(ArrayItem::Element(expr)));
                    let sep = self.lexer.next_token()?;
                    self.after_array_item(depth, open_pos, items, length, has_expr, sep, stack)
                }
                ArrayState::HoleCount { entry_start } => {
                    let Ret::Expr(count_expr) = ret else {
                        unreachable!();
                    };
                    length += 1;
                    has_expr = true;
                    items.push(ArrayEntry::Expr(ArrayItem::HoleRun {
                        count: count_expr,
                        span: self.span_from(entry_start),
                    }));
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
                    let Ret::Expr(key_expr) = ret else {
                        unreachable!();
                    };
                    self.expect_punct(")", None)?;
                    self.lexer.resume_at_line_breaks(open_paren_pos);
                    has_expr = true;
                    let key = RecordKey::Computed(key_expr);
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
                    let Ret::Expr(expr) = ret else {
                        unreachable!();
                    };
                    let entry_span = self.span_from(key_pos);
                    has_expr = true;
                    entries.push(RecEntry {
                        key,
                        key_pos,
                        val: RecEntryVal::Computed(RecordValue::Expr(expr)),
                        span: entry_span,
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
                    let Ret::Expr(tag_expr) = ret else {
                        unreachable!();
                    };
                    self.expect_punct(")", None)?;
                    self.lexer.resume_at_line_breaks(open_paren_pos);
                    let tag = PickleTag::Computed(Box::new(tag_expr));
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
                        ValueItem::Optional(_) => unreachable!(),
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
                    let Ret::Expr(payload_expr) = ret else {
                        unreachable!();
                    };
                    self.expect_punct(")", None)?;
                    self.lexer.resume_at_line_breaks(open_paren_pos);
                    let span = self.span_from(open_pos);
                    if !has_expr
                        && let PickleTag::Static(ref tag_s) = tag
                        && let Expr::Literal { ref value, .. } = payload_expr
                    {
                        let p = Value::pickle(tag_s.clone(), value.clone()).map_err(|_| {
                            SyntaxError::symbol_too_long(MAX_SYMBOL_LENGTH, self.loc(open_pos))
                        })?;
                        return Ok(Step::Done(Ret::Value(ValueItem::Lit(p))));
                    }
                    Ok(Step::Done(Ret::Value(ValueItem::Expr {
                        expr: Expr::Pickle {
                            tag,
                            payload: Box::new(payload_expr),
                            span,
                        },
                        parenthesized: false,
                    })))
                }
            },

            ParseFrame::ValueParenEntry => {
                let Ret::Expr(expr) = ret else {
                    unreachable!();
                };
                self.expect_punct(")", None)?;
                Ok(Step::Done(Ret::Value(ValueItem::Expr {
                    expr,
                    parenthesized: true,
                })))
            }

            ParseFrame::ValueExprEntry => {
                let Ret::Expr(expr) = ret else {
                    unreachable!();
                };
                Ok(Step::Done(Ret::Value(ValueItem::Expr {
                    expr,
                    parenthesized: false,
                })))
            }

            ParseFrame::ValueOptionalEntry => {
                let Ret::Expr(expr) = ret else {
                    unreachable!();
                };
                Ok(Step::Done(Ret::Value(ValueItem::Optional(expr))))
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
                if at_top && self.imports_open {
                    return Err(ParseError::Unsupported(
                        "`import` statements are not supported yet.".into(),
                    ));
                }
                return Err(self.syn_msg(
                    first.pos,
                    "Cannot use `import` except at the top of a program, before its other statements.",
                ));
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
                self.lexer.end_at_line_breaks();
                self.lexer.skip_to_token()?;
                let opt = self.consume_punct("?")?.is_some();
                stack.push(ParseFrame::BlockBody {
                    closer,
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
                let name = self.name_from(&name_tok, true)?;
                let name_span = self.span_of(name_tok.pos, name_tok.end);

                if self.declared.contains_key(&name) {
                    return Err(self.syn_msg(
                        name_tok.pos,
                        format!("Cannot declare `{}` twice.", reference_text_of(&name)),
                    ));
                }

                if self.lexer.peek_token()?.is_punct("::") {
                    return Err(ParseError::Unsupported(
                        "Type guards (`::`) are not supported yet.".into(),
                    ));
                }

                let optional = name_mark.is_some();
                if is_let && !self.lexer.peek_token()?.is_punct("=") {
                    if !optional {
                        let shown = reference_text_of(&name);
                        return Err(self.syn_msg(
                            name_tok.pos,
                            format!(
                                "Cannot declare `{shown}` without a value: only `let ?{shown}` may omit it."
                            ),
                        ));
                    }
                    let span = self.span_from(first.pos);
                    self.declared.insert(name.clone(), DeclKind::LetOpt);
                    statements.push(Statement::Let {
                        name,
                        name_span,
                        optional: true,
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
                    at_top,
                    statements,
                    separated,
                    pending: BlockPending::Decl {
                        is_let,
                        optional,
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
            let shown = reference_text_of(&name);
            let msg = match kind {
                None => format!("Cannot assign to undeclared variable `{shown}`."),
                Some(DeclKind::Const) => format!("Cannot bind `const {shown}`."),
                Some(DeclKind::Import | DeclKind::Namespace) => {
                    format!("Cannot bind import `{shown}`.")
                }
                Some(DeclKind::Let | DeclKind::LetOpt) => unreachable!(),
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
                "<<=" | ">>=" | "&=" | "^=" | "|=" => {
                    return Err(ParseError::Unsupported(
                        "Bitwise compound assignment operators are not supported yet.".into(),
                    ));
                }
                _ => unreachable!(),
            };
            stack.push(ParseFrame::BlockBody {
                closer,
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

    fn finish_expr(&mut self, expr: Expr, in_list: bool) -> Result<Step, ParseError> {
        if in_list {
            self.lexer.end_at_line_breaks();
        }
        if self.lexer.peek_token()?.is_punct("?") {
            return Err(ParseError::Unsupported(
                "Conditional expressions (`?:`) are not supported yet.".into(),
            ));
        }
        Ok(Step::Done(Ret::Expr(expr)))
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

            if next.is_punct("?") {
                if self.presence_test_ahead()? {
                    return Err(ParseError::Unsupported(
                        "Presence tests (`x?`) are not supported yet.".into(),
                    ));
                }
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
                    if self.lexer.peek_token()?.is_punct("]") {
                        let s = sep.text(self.src());
                        return Err(self.syn_msg(
                            sep.pos,
                            format!(
                                "A slice needs a start, an end, or both; `x[{s}]` would be `x` itself."
                            ),
                        ));
                    }
                    return Err(ParseError::Unsupported(
                        "Slice forms (`..`, `..!`) are not supported yet.".into(),
                    ));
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
                    if self.consume_punct(")")?.is_some() {
                        let span = self.span_from(start);
                        node = Expr::MethodCall {
                            target: Box::new(node),
                            name,
                            name_span,
                            args: Vec::new(),
                            span,
                        };
                    } else {
                        return self.start_next_call_arg(
                            in_list,
                            closer,
                            comma_ends,
                            start,
                            signed,
                            node,
                            CallKind::Method { name, name_span },
                            Vec::new(),
                            stack,
                        );
                    }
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
                    return Err(ParseError::Unsupported(
                        "Applied messages (`(*m)`) are not supported yet.".into(),
                    ));
                }
                if self.consume_punct(")")?.is_some() {
                    let span = self.span_from(start);
                    node = Expr::Call {
                        target: Box::new(node),
                        args: Vec::new(),
                        span,
                    };
                } else {
                    return self.start_next_call_arg(
                        in_list,
                        closer,
                        comma_ends,
                        start,
                        signed,
                        node,
                        CallKind::Call,
                        Vec::new(),
                        stack,
                    );
                }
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

    #[allow(clippy::too_many_arguments)]
    fn start_next_call_arg(
        &mut self,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        start: usize,
        signed: bool,
        node: Expr,
        call_kind: CallKind,
        args: Vec<CallArg>,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let tok = self.lexer.peek_token()?;
        if tok.is_punct("...") {
            return Err(ParseError::Unsupported(
                "Spreads (`...`) in arguments are not supported yet.".into(),
            ));
        }
        if tok.is_punct(":") {
            return Err(ParseError::Unsupported(
                "Keyword arguments are not supported yet.".into(),
            ));
        }
        if tok.is_punct("*") {
            return Err(self.syn_msg(
                tok.pos,
                "Cannot use `*` except as the only argument of a call, as `<target>(*<message>)`.",
            ));
        }
        if tok.is_punct("?") {
            self.lexer.next_token()?;
            stack.push(ParseFrame::OperandPostfix {
                in_list,
                closer,
                comma_ends,
                start,
                signed,
                node,
                pending: PostfixPending::Arg {
                    call_kind,
                    args,
                    is_opt: true,
                },
            });
            self.lexer.skip_whitespace()?;
            stack.push(ParseFrame::MarkedOperand {
                closer: ")",
                comma_ends: true,
            });
            return Ok(Step::Call(Task::Operand {
                in_list: false,
                closer: Some(")"),
                comma_ends: true,
                given: None,
            }));
        }
        if self.keyword_arg_ahead()? {
            return Err(ParseError::Unsupported(
                "Keyword arguments are not supported yet.".into(),
            ));
        }
        stack.push(ParseFrame::OperandPostfix {
            in_list,
            closer,
            comma_ends,
            start,
            signed,
            node,
            pending: PostfixPending::Arg {
                call_kind,
                args,
                is_opt: false,
            },
        });
        Ok(Step::Call(Task::Expr {
            in_list: false,
            closer: Some(")"),
            comma_ends: true,
            given: None,
        }))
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
        if let Some(p) = prefix_op {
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
            if op == "instanceof" {
                return Err(ParseError::Unsupported(
                    "The `instanceof` operator is not supported yet.".into(),
                ));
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

        let (expr, _, _) = operands.pop().expect("single folded expr");
        self.finish_expr(expr, in_list)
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
                return Err(ParseError::Unsupported(
                    "The `as` operator is not supported yet.".into(),
                ));
            }
            if cluster == OpCluster::Bitwise {
                return Err(ParseError::Unsupported(
                    "Bitwise operators are not supported yet.".into(),
                ));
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

        // Fold level 3 (`**`, right-to-left), then level 2 (`*`, `/`, `%`,
        // left-to-right), then level 1 (`+`, `-`, left-to-right) in O(N) time.
        for level in [3u8, 2u8, 1u8] {
            if level == 3 {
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
                            let bin_op = str_to_binary_op(&op).expect("supported arithmetic op");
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

        let (expr, _, _, _) = operands.pop().expect("single folded expr");
        self.finish_expr(expr, in_list)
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

        match &token.kind {
            FlanTokenKind::End => return Err(self.mismatch(&token, what)),
            FlanTokenKind::TemplateOpen => {
                return Err(ParseError::Unsupported(
                    "Template literals are not supported yet.".into(),
                ));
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
                        return Err(ParseError::Unsupported(
                            "Named `block` expressions are not supported yet.".into(),
                        ));
                    }
                    "breaker" => {
                        return Err(ParseError::Unsupported(
                            "`breaker` expressions are not supported yet.".into(),
                        ));
                    }
                    "while" => {
                        return Err(ParseError::Unsupported(
                            "`while` loops are not supported yet.".into(),
                        ));
                    }
                    "fn" => {
                        return Err(ParseError::Unsupported(
                            "Functions (`fn`) are not supported yet.".into(),
                        ));
                    }
                    "break" | "continue" => {
                        return Err(ParseError::Unsupported(
                            "`break`/`continue` are not supported yet.".into(),
                        ));
                    }
                    "return" => {
                        return Err(
                            self.syn_msg(token.pos, "Cannot use `return` outside a function.")
                        );
                    }
                    "try" => {
                        return Err(ParseError::Unsupported(
                            "`try` expressions are not supported yet.".into(),
                        ));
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
                        return Err(ParseError::Unsupported(
                            "`throw` expressions are not supported yet.".into(),
                        ));
                    }
                    "new" => {
                        return Err(ParseError::Unsupported(
                            "`new` expressions are not supported yet.".into(),
                        ));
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
            FlanTokenKind::Punct(p) => match *p {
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
                "#" if self.lexer.inner().peek_byte() == Some(b'.') => {
                    return Err(ParseError::Unsupported(
                        "Message literals (`#.name(...)`) are not supported yet.".into(),
                    ));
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
                    for op in &ops {
                        if op.is_punct("~") {
                            return Err(ParseError::Unsupported(
                                "Bitwise operators (`~`) are not supported yet.".into(),
                            ));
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
                    return Ok(Step::Call(Task::BlockBody { closer: Some("}") }));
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
            return Err(ParseError::Unsupported(format!(
                "Command-line prelude namespace `{}` is not supported yet.",
                name.to_string_lossy()
            )));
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
            let tok = self.lexer.next_token()?;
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

    fn keyword_arg_ahead(&mut self) -> Result<bool, ParseError> {
        let mark = self.lexer.mark();
        let first_res = self.lexer.next_token();
        let Ok(first) = first_res else {
            self.lexer.reset(mark);
            return Ok(false);
        };
        let res = match first.kind {
            FlanTokenKind::Word { .. } | FlanTokenKind::String(_) => {
                // Propagate lexer errors on the peeked token, matching JS
                // `LanguageParser.#keywordArgFrom`.
                self.lexer.peek_token().map(|t| t.is_punct(":"))
            }
            FlanTokenKind::Punct("(") => Ok(self.colon_after_parentheses().unwrap_or(false)),
            _ => Ok(false),
        };
        self.lexer.reset(mark);
        Ok(res?)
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
        assert!(
            self.lexer.inner_mut().try_advance("ident".len()),
            "expected `ident` word"
        );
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
                        return Ok(Step::Call(Task::BlockBody { closer: Some("}") }));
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
                    if let Some(pos) = position {
                        if word_form_ahead(self.lexer.inner(), "ident") {
                            return self.start_at_value_position(token, pos, stack);
                        }
                        if self.lexer.inner().peek_byte() == Some(b'.') {
                            return Err(ParseError::Unsupported(
                                "Message literals (`#.name(...)`) are not supported yet.".into(),
                            ));
                        }
                    }
                    if self.lexer.inner().peek_byte() == Some(b'.') {
                        return Err(ParseError::Unsupported(
                            "Message literals (`#.name(...)`) are not supported yet.".into(),
                        ));
                    }
                    if word_form_ahead(self.lexer.inner(), "base64") {
                        assert!(
                            self.lexer.inner_mut().try_advance("base64".len()),
                            "expected `base64` word"
                        );
                        let val = self.parse_base64_form_with_line_mode()?;
                        return Ok(Step::Done(Ret::Value(ValueItem::Lit(val))));
                    }
                    if word_form_ahead(self.lexer.inner(), "quant") {
                        assert!(
                            self.lexer.inner_mut().try_advance("quant".len()),
                            "expected `quant` word"
                        );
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
                    return Err(ParseError::Unsupported(
                        "Array spreads (`...`) are not supported yet.".into(),
                    ));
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
            assert!(
                self.lexer.inner_mut().try_advance(2),
                "expected `0x` prefix"
            );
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
        pos: ValuePosition,
        sep: &FlanToken,
        what: &str,
    ) -> Result<GivenPrimary, ParseError> {
        if pos == ValuePosition::Element && sep.is_punct(":") {
            match item {
                ValueItem::Lit(Value::Int(ref n)) => {
                    if n.sign() == Sign::Minus {
                        return Err(self.syn_msg(
                            start,
                            format!(
                                "An indexed entry's index must not be negative; got `{}`.",
                                n.as_bigint()
                            ),
                        ));
                    }
                    return Err(ParseError::Unsupported(
                        "Indexed array entries are not supported yet.".into(),
                    ));
                }
                ValueItem::Expr {
                    parenthesized: true,
                    ..
                } => {
                    return Err(ParseError::Unsupported(
                        "Indexed array entries are not supported yet.".into(),
                    ));
                }
                _ => {
                    return Err(self.syn_msg(
                        start,
                        "An indexed entry's index must be an `int` literal or in parentheses.",
                    ));
                }
            }
        }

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
            ValueItem::Optional(_) => {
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
        items: Vec<ArrayEntry>,
        length: usize,
        has_expr: bool,
        val: ValueItem,
        start: usize,
        val_end: usize,
        sep: &FlanToken,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let given = self.prepare_continue_value(
            val,
            start,
            val_end,
            ValuePosition::Element,
            sep,
            "`,` or `]`",
        )?;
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
                    ArrayEntry::Expr(it) => ast_items.push(it),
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
        entries: Vec<RecEntry>,
        has_expr: bool,
        token: FlanToken,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if token.is_punct("...") {
            return Err(ParseError::Unsupported(
                "Record spreads (`...`) are not supported yet.".into(),
            ));
        }
        if token.is_punct(":") {
            return Err(ParseError::Unsupported(
                "Record shorthand (`:name`) is not supported yet.".into(),
            ));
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
                entries.push(RecEntry {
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
                entries.push(RecEntry {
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
        let given = self.prepare_continue_value(
            val,
            start,
            val_end,
            ValuePosition::RecordValue,
            sep,
            "`,` or `}`",
        )?;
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
                let RecordKey::Static(k) = entry.key else {
                    unreachable!();
                };
                let RecEntryVal::Lit(v, _) = entry.val else {
                    unreachable!();
                };
                if map.contains_key(&k) {
                    return Err(self.syn(SyntaxError::duplicate_key(&k, self.loc(entry.key_pos))));
                }
                map.insert(k, v);
            }
            let rec = FabricRecord::from_map(map)
                .map_err(|_| SyntaxError::symbol_too_long(MAX_SYMBOL_LENGTH, self.loc(open_pos)))?;
            Ok(ValueItem::Lit(Value::Record(rec)))
        } else {
            let ast_entries = entries
                .into_iter()
                .map(|e| {
                    let value = match e.val {
                        RecEntryVal::Lit(v, val_span) => RecordValue::Expr(Expr::Literal {
                            value: v,
                            span: val_span,
                        }),
                        RecEntryVal::Computed(rv) => rv,
                    };
                    RecordEntry {
                        key: e.key,
                        value,
                        span: e.span,
                    }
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
            items.push(ArrayEntry::Expr(ArrayItem::Element(expr)));
        }
        ValueItem::Optional(expr) => {
            *length += 1;
            *has_expr = true;
            items.push(ArrayEntry::Expr(ArrayItem::OptionalElement { expr, span }));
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
    };
    entries.push(RecEntry {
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
        _ => None,
    }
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
        FlanTokenKind::Word { .. } | FlanTokenKind::String(_) | FlanTokenKind::Symbol(_) => true,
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
