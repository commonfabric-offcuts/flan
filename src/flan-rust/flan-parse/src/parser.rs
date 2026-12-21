//! Hand-written recursive-descent parser for the Flan programming language.

use std::fmt;

use flan_ast::{
    ArrayItem, BinaryOp, BlockResult, CallArg, CompoundOp, Expr, PickleTag, Program, RecordEntry,
    RecordKey, RecordValue, Statement, UnaryOp,
};
use flan_data_model::{Problem, RuntimeError};
use flan_fval1::{SyntaxError, SyntaxLocation};
use flan_util::{Span, Wtf8String, is_minimal_whole_number};

use crate::lexer::{Token, TokenKind, is_reserved_word, literal_value_of, tokenize};

/// Explicit nesting bound for Flan parsing (double the manual's 64-level
/// guarantee while staying well within debug-build thread stacks).
pub const MAX_PARSE_DEPTH: usize = 128;

/// Top-level parsing mode matching `FlanParser.js`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ParseMode {
    /// A program from a file or stdin (`flan <path>` / `flan -`): a block
    /// without braces.
    Program,
    /// A program given via `flan --eval`: one standalone expression when
    /// there is a single expression statement with no `;` and no `=>`,
    /// otherwise a block without braces.
    Eval,
    /// An interactive REPL entry: when there is no `=>` and the last
    /// statement is an expression, its value (allowing `void`) is the entry's
    /// result, and top-level declarations are not flagged as unused.
    Repl,
}

/// Error returned by parsing or static scope checking.
#[derive(Clone, Debug)]
pub enum ParseError {
    /// Syntax error with 1-based line and column (boxed to keep `Result` small).
    Syntax(Box<SyntaxError>),
    /// Structured runtime/static-check error (e.g., `UnboundVariable`,
    /// `EngineFailure`).
    Runtime(RuntimeError),
}

impl ParseError {
    /// Formats the error with its source location resolved against `text`.
    pub fn format_with_source(&self, text: Option<&str>, default_path: Option<&str>) -> String {
        match self {
            Self::Syntax(e) => e.to_string(),
            Self::Runtime(e) => flan_fval1::format_runtime_error(e, text, default_path),
        }
    }

    /// Returns whether this error ends the run.
    pub fn ends_run(&self) -> bool {
        match self {
            Self::Syntax(e) => e.ends_run,
            Self::Runtime(e) => e.ends_run(),
        }
    }
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Syntax(e) => fmt::Display::fmt(e, f),
            Self::Runtime(e) => f.write_str(&flan_fval1::format_runtime_error(e, None, None)),
        }
    }
}

impl std::error::Error for ParseError {}

impl From<SyntaxError> for ParseError {
    fn from(e: SyntaxError) -> Self {
        Self::Syntax(Box::new(e))
    }
}

impl From<RuntimeError> for ParseError {
    fn from(e: RuntimeError) -> Self {
        Self::Runtime(e)
    }
}

/// Parses a Flan program in `mode` into an AST [`Program`].
pub fn parse_program(
    source: &str,
    path: Option<&str>,
    mode: ParseMode,
) -> Result<Program, ParseError> {
    let tokens = tokenize(source, path)?;
    let mut parser = Parser {
        src: source,
        tokens,
        pos: 0,
        path,
        depth: 0,
        delimiter_depth: 0,
    };
    parser.parse_top_level(mode)
}

struct OperandInfo {
    expr: Box<Expr>,
    has_prefix_bang: bool,
    has_prefix_or_sign: bool,
}

struct Parser<'a> {
    src: &'a str,
    tokens: Vec<Token>,
    pos: usize,
    path: Option<&'a str>,
    depth: usize,
    delimiter_depth: usize,
}

impl<'a> Parser<'a> {
    fn peek(&self) -> &Token {
        &self.tokens[self.pos.min(self.tokens.len() - 1)]
    }

    fn peek_at(&self, offset: usize) -> &Token {
        let idx = (self.pos + offset).min(self.tokens.len() - 1);
        &self.tokens[idx]
    }

    fn bump_idx(&mut self) -> usize {
        let idx = self.pos.min(self.tokens.len() - 1);
        if self.pos + 1 < self.tokens.len() {
            self.pos += 1;
        }
        idx
    }

    fn bump(&mut self) -> Token {
        let idx = self.bump_idx();
        self.tokens[idx].clone()
    }

    #[cold]
    fn syn_err(&self, tok: &Token, msg: impl Into<String>) -> ParseError {
        let loc = SyntaxLocation::from_offset(self.src, self.path, tok.byte_start);
        ParseError::Syntax(Box::new(SyntaxError::new(msg, loc)))
    }

    #[cold]
    fn expected_or_unexpected(&self, tok: &Token, what: &str) -> ParseError {
        if tok.kind == TokenKind::Eof {
            self.syn_err(tok, format!("Expected {what}."))
        } else {
            let raw = tok.raw(self.src);
            self.syn_err(tok, format!("Unexpected token `{raw}`; expected {what}."))
        }
    }

    #[cold]
    fn not_supported(&self, tok: &Token, feature: &str) -> ParseError {
        self.syn_err(tok, format!("{feature} is not supported yet."))
    }

    fn enter_depth(&mut self) -> Result<(), ParseError> {
        self.depth += 1;
        if self.depth > MAX_PARSE_DEPTH {
            return Err(ParseError::Runtime(
                RuntimeError::new(Problem::EngineFailure {
                    kind: Wtf8String::from("stackOverflow"),
                    message: None,
                })
                .ending_run(),
            ));
        }
        Ok(())
    }

    fn leave_depth(&mut self) {
        self.depth = self.depth.saturating_sub(1);
    }

    fn join_span(&self, start: &Span, end: &Span) -> Span {
        let s = start.start.unwrap_or(0);
        let e = end.start.unwrap_or(s) + end.length.unwrap_or(0);
        Span {
            path: self.path.map(str::to_string),
            start: Some(s),
            length: Some(e.saturating_sub(s)),
        }
    }

    fn is_ident_word(&self, word: &str) -> bool {
        matches!(&self.peek().kind, TokenKind::Ident(w) if w == word)
    }

    fn parse_top_level(&mut self, mode: ParseMode) -> Result<Program, ParseError> {
        let mut statements = Vec::new();
        let mut result = None;
        let mut had_semicolon = false;

        while self.peek().kind != TokenKind::Eof {
            if self.peek().kind == TokenKind::Semicolon {
                return Err(self.syn_err(self.peek(), "Unexpected `;`."));
            }
            if self.peek().kind == TokenKind::FatArrow {
                let arrow_idx = self.bump_idx();
                let (optional, expr) = if self.peek().kind == TokenKind::Question {
                    self.bump_idx();
                    (true, self.parse_operand()?.expr)
                } else {
                    (false, self.parse_expr(true)?)
                };
                let span = self.join_span(&self.tokens[arrow_idx].span, expr.span());
                result = Some(BlockResult {
                    optional,
                    expr,
                    span,
                });
                let _ = self.expect_stmt_terminator(false)?;
                if self.peek().kind != TokenKind::Eof {
                    return Err(self.syn_err(
                        self.peek(),
                        "Cannot use a `=>` statement except as the last of a block.",
                    ));
                }
                break;
            }
            // In `Eval` / `Repl` modes, a single standalone expression may be
            // an `if` or `{ ... }` whose value IS used (e.g. `flan --eval 'if
            // (true) { => 1 }'`). In a multi-statement block, non-result
            // statements do NOT use their value.
            let stmt_value_used = matches!(mode, ParseMode::Eval | ParseMode::Repl)
                && statements.is_empty()
                && !self.is_declaration_start();
            let stmt = self.parse_statement(stmt_value_used)?;
            statements.push(stmt);
            let saw_semi = self.expect_stmt_terminator(false)?;
            if statements.len() == 1 && saw_semi {
                had_semicolon = true;
            }
        }

        // If `Eval` mode had a first statement parsed with `value_used = true`
        // (such as `if (true) { => 1 }; => 3`), verify that any non-final
        // statement doesn't contain an ignored `=>` result!
        let is_single_expr = mode == ParseMode::Eval
            && result.is_none()
            && !had_semicolon
            && statements.len() == 1
            && matches!(statements[0], Statement::Expr(_));

        if mode == ParseMode::Repl
            && result.is_none()
            && matches!(statements.last(), Some(Statement::Expr(_)))
            && let Some(Statement::Expr(expr)) = statements.pop()
        {
            let span = expr.span().clone();
            result = Some(BlockResult {
                optional: true,
                expr: Box::new(expr),
                span,
            });
        }

        // Validate ignored `=>` in non-result statements when we had to
        // optimistically allow `value_used` for the first statement.
        if !is_single_expr && !statements.is_empty() {
            for stmt in &statements {
                if let Statement::Expr(expr) = stmt {
                    self.check_unused_result(expr)?;
                }
            }
        }

        Ok(Program {
            is_single_expr,
            statements,
            result,
        })
    }

    fn check_unused_result(&self, expr: &Expr) -> Result<(), ParseError> {
        match expr {
            Expr::Block {
                result: Some(res), ..
            } => {
                let loc = self.loc_of_span(res.expr.span());
                Err(ParseError::Syntax(Box::new(SyntaxError::new(
                    "Cannot use a `=>` statement in a block whose value is not used.",
                    loc,
                ))))
            }
            Expr::If {
                then_branch,
                else_branch,
                ..
            } => {
                self.check_unused_if_branch(then_branch)?;
                if let Some(eb) = else_branch {
                    self.check_unused_if_branch(eb)?;
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }

    fn check_unused_if_branch(&self, expr: &Expr) -> Result<(), ParseError> {
        match expr {
            Expr::Block {
                result: Some(res), ..
            } => {
                let loc = self.loc_of_span(res.expr.span());
                Err(ParseError::Syntax(Box::new(SyntaxError::new(
                    "Cannot use a `=>` statement in an `if` whose value is not used.",
                    loc,
                ))))
            }
            Expr::If {
                then_branch,
                else_branch,
                ..
            } => {
                self.check_unused_if_branch(then_branch)?;
                if let Some(eb) = else_branch {
                    self.check_unused_if_branch(eb)?;
                }
                Ok(())
            }
            _ => Ok(()),
        }
    }

    fn loc_of_span(&self, span: &Span) -> SyntaxLocation {
        let cp = span.start.unwrap_or(0);
        let pos = flan_util::position_of(self.src, cp);
        SyntaxLocation {
            path: self.path.map(str::to_string),
            line: Some(pos.line),
            column: Some(pos.column),
        }
    }

    fn is_declaration_start(&self) -> bool {
        matches!(
            &self.peek().kind,
            TokenKind::Ident(w) if matches!(w.as_str(), "const" | "let" | "unused")
        )
    }

    /// Consumes a statement terminator (`;`, line break, `}`, or EOF).
    /// Returns `true` if a `;` was consumed.
    fn expect_stmt_terminator(&mut self, allow_rbrace: bool) -> Result<bool, ParseError> {
        match self.peek().kind {
            TokenKind::Semicolon => {
                self.bump();
                Ok(true)
            }
            TokenKind::Eof => Ok(false),
            TokenKind::RBrace if allow_rbrace => Ok(false),
            _ if self.peek().had_newline_before => Ok(false),
            _ => Err(self.syn_err(self.peek(), "Expected `;` or line break after statement.")),
        }
    }

    fn parse_statement(&mut self, value_used: bool) -> Result<Statement, ParseError> {
        if let TokenKind::Ident(word) = &self.peek().kind {
            match word.as_str() {
                "const" => return self.parse_const_decl(None),
                "let" => return self.parse_let_decl(None),
                "unused" => {
                    let kw = self.bump();
                    return match &self.peek().kind {
                        TokenKind::Ident(w) if w == "const" => self.parse_const_decl(Some(kw.span)),
                        TokenKind::Ident(w) if w == "let" => self.parse_let_decl(Some(kw.span)),
                        TokenKind::Ident(w) if matches!(w.as_str(), "fn" | "class" | "final") => {
                            Err(self.not_supported(self.peek(), &format!("`{w}`")))
                        }
                        _ => Err(self.expected_or_unexpected(self.peek(), "`const` or `let`")),
                    };
                }
                "import" => return Err(self.not_supported(self.peek(), "`import`")),
                "export" => return Err(self.not_supported(self.peek(), "`export`")),
                "fn" => return Err(self.not_supported(self.peek(), "`fn`")),
                "class" | "final" => return Err(self.not_supported(self.peek(), "`class`")),
                _ => {}
            }
        }

        // Check for assignment: `name = ...`, `name = ?...`, or `name op= ...`.
        if self.looks_like_assignment() {
            return self.parse_assignment();
        }

        let expr = self.parse_expr(value_used)?;
        Ok(Statement::Expr(*expr))
    }

    fn looks_like_assignment(&self) -> bool {
        let is_name = match &self.peek().kind {
            TokenKind::Ident(w) => !is_reserved_word(w),
            TokenKind::IdentForm(_) => true,
            _ => false,
        };
        if !is_name {
            return false;
        }
        matches!(
            self.peek_at(1).kind,
            TokenKind::Eq
                | TokenKind::PlusEq
                | TokenKind::MinusEq
                | TokenKind::StarEq
                | TokenKind::SlashEq
                | TokenKind::PercentEq
                | TokenKind::StarStarEq
                | TokenKind::Deferred("<<=" | ">>=" | "&=" | "^=" | "|=")
        )
    }

    fn parse_decl_name(&mut self) -> Result<(Wtf8String, Span), ParseError> {
        let tok = self.bump();
        match &tok.kind {
            TokenKind::Ident(w) => {
                if is_reserved_word(w) {
                    return Err(self.syn_err(
                        &tok,
                        format!("Cannot declare `{w}`: it is a reserved word."),
                    ));
                }
                Ok((Wtf8String::from(w.as_str()), tok.span))
            }
            TokenKind::IdentForm(s) => Ok((s.clone(), tok.span)),
            _ => Err(self.expected_or_unexpected(&tok, "an identifier")),
        }
    }

    fn parse_const_decl(&mut self, unused_span: Option<Span>) -> Result<Statement, ParseError> {
        let kw = self.bump(); // `const`
        let optional = if self.peek().kind == TokenKind::Question {
            self.bump();
            true
        } else {
            false
        };
        let (name, name_span) = self.parse_decl_name()?;
        if self.peek().kind == TokenKind::ColonColon {
            return Err(self.not_supported(self.peek(), "Type guards (`::`)"));
        }
        if self.peek().kind != TokenKind::Eq {
            return Err(self.expected_or_unexpected(self.peek(), "`=`"));
        }
        self.bump();
        let value = self.parse_expr(true)?;
        let span = self.join_span(&kw.span, value.span());
        Ok(Statement::Const {
            name,
            name_span,
            optional,
            unused: unused_span.is_some(),
            value: *value,
            span,
        })
    }

    fn parse_let_decl(&mut self, unused_span: Option<Span>) -> Result<Statement, ParseError> {
        let kw = self.bump(); // `let`
        let optional = if self.peek().kind == TokenKind::Question {
            self.bump();
            true
        } else {
            false
        };
        let (name, name_span) = self.parse_decl_name()?;
        if self.peek().kind == TokenKind::ColonColon {
            return Err(self.not_supported(self.peek(), "Type guards (`::`)"));
        }
        if self.peek().kind == TokenKind::Eq {
            self.bump();
            let value = self.parse_expr(true)?;
            let span = self.join_span(&kw.span, value.span());
            Ok(Statement::Let {
                name,
                name_span,
                optional,
                unused: unused_span.is_some(),
                value: Some(*value),
                span,
            })
        } else if optional {
            let span = self.join_span(&kw.span, &name_span);
            Ok(Statement::Let {
                name,
                name_span,
                optional: true,
                unused: unused_span.is_some(),
                value: None,
                span,
            })
        } else {
            Err(self.expected_or_unexpected(self.peek(), "`=`"))
        }
    }

    fn parse_assignment(&mut self) -> Result<Statement, ParseError> {
        let (name, name_span) = self.parse_decl_name()?;
        let op_tok = self.bump();
        let (op, optional_span, value) = match op_tok.kind {
            TokenKind::Eq => {
                if self.peek().kind == TokenKind::Question {
                    let q = self.bump();
                    let operand = self.parse_operand()?.expr;
                    (None, Some(q.span), operand)
                } else {
                    let expr = self.parse_expr(true)?;
                    (None, None, expr)
                }
            }
            TokenKind::PlusEq => (Some(CompoundOp::Add), None, self.parse_expr(true)?),
            TokenKind::MinusEq => (Some(CompoundOp::Sub), None, self.parse_expr(true)?),
            TokenKind::StarEq => (Some(CompoundOp::Mul), None, self.parse_expr(true)?),
            TokenKind::SlashEq => (Some(CompoundOp::Div), None, self.parse_expr(true)?),
            TokenKind::PercentEq => (Some(CompoundOp::Rem), None, self.parse_expr(true)?),
            TokenKind::StarStarEq => (Some(CompoundOp::Pow), None, self.parse_expr(true)?),
            TokenKind::Deferred(s) => {
                return Err(self.not_supported(&op_tok, &format!("Bitwise assignment `{s}`")));
            }
            _ => unreachable!("looks_like_assignment checked op token"),
        };
        let span = self.join_span(&name_span, value.span());
        Ok(Statement::Assign {
            name,
            name_span,
            optional_span,
            op,
            value: *value,
            span,
        })
    }

    fn parse_expr(&mut self, value_used: bool) -> Result<Box<Expr>, ParseError> {
        self.enter_depth()?;
        let res = match &self.peek().kind {
            TokenKind::Ident(word) => match word.as_str() {
                "if" => self.parse_if_expr(value_used),
                "const" | "let" => {
                    let msg = format!("Cannot use `{word}` except to begin a statement.");
                    Err(self.syn_err(self.peek(), msg))
                }
                "while" => Err(self.not_supported(self.peek(), "`while`")),
                "block" | "breaker" => Err(self.not_supported(self.peek(), "`block`")),
                "break" | "continue" => Err(self.not_supported(self.peek(), "Loop escapes")),
                "fn" | "return" => Err(self.not_supported(self.peek(), "Functions (`fn`)")),
                "try" | "catch" | "finally" | "throw" => {
                    Err(self.not_supported(self.peek(), "`try`/`throw`"))
                }
                "class" | "final" | "new" | "this" | "super" => {
                    Err(self.not_supported(self.peek(), "Classes and `new`"))
                }
                "else" => {
                    Err(self.syn_err(self.peek(), "Unexpected `else` without matching `if`."))
                }
                _ => self.parse_expr_operator(value_used),
            },
            _ => self.parse_expr_operator(value_used),
        };
        self.leave_depth();
        res
    }

    fn parse_expr_operator(&mut self, value_used: bool) -> Result<Box<Expr>, ParseError> {
        let expr = self.parse_operator_expr(value_used)?;
        if self.peek().kind == TokenKind::Question {
            return Err(self.not_supported(self.peek(), "Conditional `?:` / presence `?`"));
        }
        if matches!(
            self.peek().kind,
            TokenKind::Eq
                | TokenKind::PlusEq
                | TokenKind::MinusEq
                | TokenKind::StarEq
                | TokenKind::SlashEq
                | TokenKind::PercentEq
                | TokenKind::StarStarEq
        ) {
            return Err(self.syn_err(
                self.peek(),
                "Cannot assign to an expression; only to a variable.",
            ));
        }
        Ok(expr)
    }

    #[inline(never)]
    fn parse_if_expr(&mut self, value_used: bool) -> Result<Box<Expr>, ParseError> {
        let kw = self.bump(); // `if`
        if self.peek().kind != TokenKind::LParen {
            return Err(self.expected_or_unexpected(self.peek(), "`(`"));
        }
        self.bump();
        self.delimiter_depth += 1;
        let test = self.parse_expr(true);
        self.delimiter_depth -= 1;
        let test = test?;
        if self.peek().kind != TokenKind::RParen {
            return Err(self.expected_or_unexpected(self.peek(), "`)`"));
        }
        self.bump();

        if self.delimiter_depth == 0 && self.peek().had_newline_before {
            return Err(self.syn_err(self.peek(), "Expected `{` on the same line as `if (...)`."));
        }
        let then_branch = self.parse_block(value_used, true)?;
        let mut end_span = then_branch.span().clone();

        let else_branch = if self.is_ident_word("else") {
            if self.delimiter_depth == 0 && self.peek().had_newline_before {
                return Err(self.syn_err(
                    self.peek(),
                    "Cannot use `else` except after the `}` of an `if`, on the same line.",
                ));
            }
            self.bump(); // `else`
            if self.delimiter_depth == 0 && self.peek().had_newline_before {
                return Err(self.syn_err(
                    self.peek(),
                    "Expected `{` or `if` on the same line as `else`.",
                ));
            }
            let branch = if self.is_ident_word("if") {
                self.parse_if_expr(value_used)?
            } else {
                self.parse_block(value_used, true)?
            };
            end_span = branch.span().clone();
            Some(branch)
        } else {
            None
        };

        // Keyword forms are not operands (cannot be followed directly by `.`, `[`, `(`).
        if !self.peek().had_newline_before
            && matches!(
                self.peek().kind,
                TokenKind::Dot | TokenKind::LBracket | TokenKind::LParen
            )
        {
            return Err(self.syn_err(
                self.peek(),
                "Wrap `if` in parentheses to use it as an operand.",
            ));
        }

        let span = self.join_span(&kw.span, &end_span);
        Ok(Box::new(Expr::If {
            test,
            then_branch,
            else_branch,
            span,
        }))
    }

    fn parse_operator_expr(&mut self, value_used: bool) -> Result<Box<Expr>, ParseError> {
        let first = self.parse_operand_with_usage(value_used)?;

        if self.peek().kind == TokenKind::QuestionQuestion {
            return Err(self.not_supported(self.peek(), "`??` void wrangler"));
        }
        if self.is_ident_word("as") {
            return Err(self.not_supported(self.peek(), "`as` coercion"));
        }
        if self.is_ident_word("instanceof") {
            return Err(self.not_supported(self.peek(), "`instanceof`"));
        }
        if matches!(
            self.peek().kind,
            TokenKind::Deferred("<<" | ">>" | "&" | "^" | "|")
        ) {
            let tok = self.peek();
            let raw = tok.raw(self.src);
            return Err(self.not_supported(tok, &format!("Bitwise operator `{raw}`")));
        }

        // Arithmetic cluster: `+`, `-`, `*`, `/`, `%`, `**`.
        if is_arith_token(&self.peek().kind) {
            let (expr, top_op) = self.parse_arith_tail(first)?;
            self.forbid_cross_cluster_after_arith(top_op)?;
            return Ok(expr);
        }

        // Comparison cluster or Logical cluster (`&&` / `||`).
        if let Some(cmp_op) = comparison_op_of(&self.peek().kind) {
            let cmp = self.parse_comparison_tail(first, cmp_op)?;
            return self.parse_logical_tail(cmp);
        }

        if matches!(self.peek().kind, TokenKind::AmpAmp | TokenKind::PipePipe) {
            return self.parse_logical_tail(first.expr);
        }

        Ok(first.expr)
    }

    fn forbid_cross_cluster_after_arith(&self, arith_op: BinaryOp) -> Result<(), ParseError> {
        let next = self.peek();
        if let Some(op) = comparison_op_of(&next.kind) {
            return Err(self.syn_err(
                next,
                format!(
                    "Cannot mix `{}` with `{}` without parentheses.",
                    arith_op.as_str(),
                    op.as_str()
                ),
            ));
        }
        if matches!(
            next.kind,
            TokenKind::AmpAmp | TokenKind::PipePipe | TokenKind::QuestionQuestion
        ) {
            let raw = next.raw(self.src);
            return Err(self.syn_err(
                next,
                format!(
                    "Cannot mix `{}` with `{raw}` without parentheses.",
                    arith_op.as_str(),
                ),
            ));
        }
        Ok(())
    }

    #[inline(never)]
    fn parse_arith_tail(
        &mut self,
        first: OperandInfo,
    ) -> Result<(Box<Expr>, BinaryOp), ParseError> {
        let (mut lhs, mut top_op) = self.parse_power_tail(first)?;
        let (prod, prod_op) = self.parse_product_tail(lhs)?;
        lhs = prod;
        if let Some(op) = prod_op {
            top_op = Some(op);
        }
        while matches!(self.peek().kind, TokenKind::Plus | TokenKind::Minus) {
            let op_tok = self.bump();
            let op = if op_tok.kind == TokenKind::Plus {
                BinaryOp::Add
            } else {
                BinaryOp::Sub
            };
            let rhs_first = self.parse_operand()?;
            let (rhs_pow, _) = self.parse_power_tail(rhs_first)?;
            let (rhs, _) = self.parse_product_tail(rhs_pow)?;
            let span = self.join_span(lhs.span(), rhs.span());
            lhs = Box::new(Expr::Binary {
                op,
                left: lhs,
                right: rhs,
                span,
            });
            top_op = Some(op);
        }
        Ok((lhs, top_op.unwrap_or(BinaryOp::Add)))
    }

    fn parse_product_tail(
        &mut self,
        mut lhs: Box<Expr>,
    ) -> Result<(Box<Expr>, Option<BinaryOp>), ParseError> {
        let mut last_op = None;
        while matches!(
            self.peek().kind,
            TokenKind::Star | TokenKind::Slash | TokenKind::Percent
        ) {
            let op_tok = self.bump();
            let op = match op_tok.kind {
                TokenKind::Star => BinaryOp::Mul,
                TokenKind::Slash => BinaryOp::Div,
                TokenKind::Percent => BinaryOp::Rem,
                _ => unreachable!(),
            };
            let rhs_first = self.parse_operand()?;
            let (rhs, _) = self.parse_power_tail(rhs_first)?;
            let span = self.join_span(lhs.span(), rhs.span());
            lhs = Box::new(Expr::Binary {
                op,
                left: lhs,
                right: rhs,
                span,
            });
            last_op = Some(op);
        }
        Ok((lhs, last_op))
    }

    fn parse_power_tail(
        &mut self,
        first: OperandInfo,
    ) -> Result<(Box<Expr>, Option<BinaryOp>), ParseError> {
        if self.peek().kind != TokenKind::StarStar {
            return Ok((first.expr, None));
        }
        if first.has_prefix_or_sign {
            return Err(self.syn_err(
                self.peek(),
                "Cannot use a signed operand as the base of `**` without parentheses.",
            ));
        }
        self.bump(); // `**`
        let rhs_first = self.parse_operand()?;
        let (rhs, _) = self.parse_power_tail(rhs_first)?;
        let span = self.join_span(first.expr.span(), rhs.span());
        Ok((
            Box::new(Expr::Binary {
                op: BinaryOp::Pow,
                left: first.expr,
                right: rhs,
                span,
            }),
            Some(BinaryOp::Pow),
        ))
    }

    #[inline(never)]
    fn parse_comparison_tail(
        &mut self,
        first: OperandInfo,
        op: BinaryOp,
    ) -> Result<Box<Expr>, ParseError> {
        let op_tok = self.bump();
        if first.has_prefix_bang {
            return Err(self.syn_err(
                &op_tok,
                format!("Cannot mix `!` with `{}` without parentheses.", op.as_str()),
            ));
        }
        let rhs = self.parse_operand()?;
        if comparison_op_of(&self.peek().kind).is_some() || self.is_ident_word("instanceof") {
            return Err(self.syn_err(self.peek(), "Cannot chain comparison operators."));
        }
        if is_arith_token(&self.peek().kind) {
            let raw = self.peek().raw(self.src);
            return Err(self.syn_err(
                self.peek(),
                format!(
                    "Cannot mix `{}` with `{raw}` without parentheses.",
                    op.as_str(),
                ),
            ));
        }
        if self.peek().kind == TokenKind::QuestionQuestion {
            return Err(self.syn_err(
                self.peek(),
                format!(
                    "Cannot mix `{}` with `??` without parentheses.",
                    op.as_str()
                ),
            ));
        }
        let span = self.join_span(first.expr.span(), rhs.expr.span());
        Ok(Box::new(Expr::Binary {
            op,
            left: first.expr,
            right: rhs.expr,
            span,
        }))
    }

    #[inline(never)]
    fn parse_logical_tail(&mut self, first: Box<Expr>) -> Result<Box<Expr>, ParseError> {
        let mut lhs = self.parse_and_tail(first)?;
        while self.peek().kind == TokenKind::PipePipe {
            self.bump();
            let rhs_first = self.parse_conjunct("||")?;
            let rhs = self.parse_and_tail(rhs_first)?;
            let span = self.join_span(lhs.span(), rhs.span());
            lhs = Box::new(Expr::Binary {
                op: BinaryOp::Or,
                left: lhs,
                right: rhs,
                span,
            });
        }
        Ok(lhs)
    }

    fn parse_and_tail(&mut self, mut lhs: Box<Expr>) -> Result<Box<Expr>, ParseError> {
        while self.peek().kind == TokenKind::AmpAmp {
            self.bump();
            let rhs = self.parse_conjunct("&&")?;
            let span = self.join_span(lhs.span(), rhs.span());
            lhs = Box::new(Expr::Binary {
                op: BinaryOp::And,
                left: lhs,
                right: rhs,
                span,
            });
        }
        Ok(lhs)
    }

    fn parse_conjunct(&mut self, logic_op: &str) -> Result<Box<Expr>, ParseError> {
        let first = self.parse_operand()?;
        if let Some(cmp_op) = comparison_op_of(&self.peek().kind) {
            return self.parse_comparison_tail(first, cmp_op);
        }
        if is_arith_token(&self.peek().kind) {
            let raw = self.peek().raw(self.src);
            return Err(self.syn_err(
                self.peek(),
                format!("Cannot mix `{logic_op}` with `{raw}` without parentheses."),
            ));
        }
        Ok(first.expr)
    }

    fn parse_operand(&mut self) -> Result<OperandInfo, ParseError> {
        self.parse_operand_with_usage(true)
    }

    fn parse_operand_with_usage(&mut self, value_used: bool) -> Result<OperandInfo, ParseError> {
        match self.peek().kind {
            TokenKind::Bang | TokenKind::Minus | TokenKind::Plus => {
                self.enter_depth()?;
                let idx = self.bump_idx();
                let op = match self.tokens[idx].kind {
                    TokenKind::Bang => UnaryOp::Not,
                    TokenKind::Minus => UnaryOp::Neg,
                    TokenKind::Plus => UnaryOp::Pos,
                    _ => unreachable!(),
                };
                let inner = self.parse_operand();
                self.leave_depth();
                let inner = inner?;
                let span = self.join_span(&self.tokens[idx].span, inner.expr.span());
                Ok(OperandInfo {
                    expr: Box::new(Expr::Unary {
                        op,
                        operand: inner.expr,
                        span,
                    }),
                    has_prefix_bang: op == UnaryOp::Not,
                    has_prefix_or_sign: true,
                })
            }
            TokenKind::Deferred("~") => Err(self.not_supported(self.peek(), "Bitwise `~`")),
            _ => {
                let (expr, signed_lit) = self.parse_postfixed(value_used)?;
                Ok(OperandInfo {
                    expr,
                    has_prefix_bang: false,
                    has_prefix_or_sign: signed_lit,
                })
            }
        }
    }

    fn parse_postfixed(&mut self, value_used: bool) -> Result<(Box<Expr>, bool), ParseError> {
        let (expr, signed_lit) = self.parse_primary(value_used)?;
        if matches!(
            self.peek().kind,
            TokenKind::Dot | TokenKind::LBracket | TokenKind::LParen
        ) {
            self.parse_postfixed_tail(expr, signed_lit)
        } else {
            Ok((expr, signed_lit))
        }
    }

    #[inline(never)]
    fn parse_postfixed_tail(
        &mut self,
        mut expr: Box<Expr>,
        mut signed_lit: bool,
    ) -> Result<(Box<Expr>, bool), ParseError> {
        loop {
            // Outside delimiters, a line break ends a statement, so `(` or `[`
            // on the next line begins a new statement rather than a call/index.
            if self.delimiter_depth == 0
                && self.peek().had_newline_before
                && matches!(
                    self.peek().kind,
                    TokenKind::LParen | TokenKind::LBracket | TokenKind::Dot
                )
            {
                break;
            }
            match self.peek().kind {
                TokenKind::Dot => {
                    self.bump_idx();
                    let (name, name_span) = self.parse_member_name()?;
                    if self.peek().kind == TokenKind::LParen {
                        let (args, end_span) = self.parse_call_args()?;
                        let span = self.join_span(expr.span(), &end_span);
                        expr = Box::new(Expr::MethodCall {
                            target: expr,
                            name,
                            name_span,
                            args,
                            span,
                        });
                    } else {
                        let span = self.join_span(expr.span(), &name_span);
                        expr = Box::new(Expr::Get {
                            target: expr,
                            name,
                            name_span,
                            span,
                        });
                    }
                    signed_lit = false;
                }
                TokenKind::LBracket => {
                    self.bump_idx();
                    self.delimiter_depth += 1;
                    let key = self.parse_expr(true);
                    self.delimiter_depth -= 1;
                    let key = key?;
                    if matches!(self.peek().kind, TokenKind::Deferred(".." | "..!")) {
                        return Err(self.not_supported(self.peek(), "Slice forms"));
                    }
                    if self.peek().kind != TokenKind::RBracket {
                        return Err(self.expected_or_unexpected(self.peek(), "`]`"));
                    }
                    let close_idx = self.bump_idx();
                    let span = self.join_span(expr.span(), &self.tokens[close_idx].span);
                    expr = Box::new(Expr::Index {
                        target: expr,
                        key,
                        span,
                    });
                    signed_lit = false;
                }
                TokenKind::LParen => {
                    let (args, end_span) = self.parse_call_args()?;
                    let span = self.join_span(expr.span(), &end_span);
                    expr = Box::new(Expr::Call {
                        target: expr,
                        args,
                        span,
                    });
                    signed_lit = false;
                }
                _ => break,
            }
        }

        Ok((expr, signed_lit))
    }

    fn parse_member_name(&mut self) -> Result<(Wtf8String, Span), ParseError> {
        let tok = self.bump();
        match tok.kind {
            TokenKind::Ident(w) => Ok((Wtf8String::from(w.as_str()), tok.span)),
            TokenKind::String(s) => Ok((s, tok.span)),
            _ => Err(self.expected_or_unexpected(&tok, "a member name")),
        }
    }

    fn parse_call_args(&mut self) -> Result<(Vec<CallArg>, Span), ParseError> {
        self.bump(); // `(`
        self.delimiter_depth += 1;
        let res = self.parse_call_args_inner();
        self.delimiter_depth -= 1;
        res
    }

    fn parse_call_args_inner(&mut self) -> Result<(Vec<CallArg>, Span), ParseError> {
        let mut args = Vec::new();
        if self.peek().kind == TokenKind::RParen {
            let close = self.bump();
            return Ok((args, close.span));
        }
        if self.peek().kind == TokenKind::Star {
            return Err(self.not_supported(self.peek(), "Message application `(*msg)`"));
        }
        loop {
            if self.peek().kind == TokenKind::Deferred("...") {
                return Err(self.not_supported(self.peek(), "Argument spread (`...`)"));
            }
            if self.peek().kind == TokenKind::Colon {
                return Err(self.not_supported(self.peek(), "Keyword arguments"));
            }
            if matches!(self.peek().kind, TokenKind::Ident(_) | TokenKind::String(_))
                && self.peek_at(1).kind == TokenKind::Colon
            {
                return Err(self.not_supported(self.peek(), "Keyword arguments"));
            }
            if self.peek().kind == TokenKind::Question {
                self.bump();
                let op = self.parse_operand()?.expr;
                args.push(CallArg::OptionalPositional(*op));
            } else {
                let expr = self.parse_expr(true)?;
                args.push(CallArg::Positional(*expr));
            }
            match self.peek().kind {
                TokenKind::Comma => {
                    self.bump();
                    if self.peek().kind == TokenKind::RParen {
                        let close = self.bump();
                        return Ok((args, close.span));
                    }
                }
                TokenKind::RParen => {
                    let close = self.bump();
                    return Ok((args, close.span));
                }
                _ => return Err(self.expected_or_unexpected(self.peek(), "`,` or `)`")),
            }
        }
    }

    fn parse_primary(&mut self, value_used: bool) -> Result<(Box<Expr>, bool), ParseError> {
        match &self.tokens[self.pos].kind {
            TokenKind::LParen => {
                self.bump_idx();
                self.delimiter_depth += 1;
                let inner = self.parse_expr(true);
                self.delimiter_depth -= 1;
                let inner = inner?;
                if self.peek().kind != TokenKind::RParen {
                    return Err(self.expected_or_unexpected(self.peek(), "`)`"));
                }
                self.bump_idx();
                Ok((inner, false))
            }
            TokenKind::LBracket => Ok((self.parse_array()?, false)),
            TokenKind::LBrace => {
                if self.looks_like_record() {
                    Ok((self.parse_record()?, false))
                } else {
                    Ok((self.parse_block(value_used, false)?, false))
                }
            }
            TokenKind::PickleHead(_) => Ok((self.parse_pickle()?, false)),
            _ => self.parse_primary_leaf(),
        }
    }

    #[inline(never)]
    fn parse_primary_leaf(&mut self) -> Result<(Box<Expr>, bool), ParseError> {
        match &self.tokens[self.pos].kind {
            TokenKind::HashDot => Err(self.not_supported(self.peek(), "Message literals (`#.`)")),
            TokenKind::Deferred("`") => Err(self.not_supported(self.peek(), "Template strings")),
            TokenKind::Ident(w) if w == "void" => {
                let idx = self.bump_idx();
                Ok((
                    Box::new(Expr::Void {
                        span: self.tokens[idx].span.clone(),
                    }),
                    false,
                ))
            }
            TokenKind::Ident(w) => {
                if let Some(val) = literal_value_of(&self.tokens[self.pos].kind) {
                    let idx = self.bump_idx();
                    return Ok((
                        Box::new(Expr::Literal {
                            value: val,
                            span: self.tokens[idx].span.clone(),
                        }),
                        false,
                    ));
                }
                if is_reserved_word(w) {
                    return Err(self.expected_or_unexpected(self.peek(), "an expression"));
                }
                let idx = self.bump_idx();
                let TokenKind::Ident(ref name) = self.tokens[idx].kind else {
                    unreachable!()
                };
                Ok((
                    Box::new(Expr::Var {
                        name: Wtf8String::from(name.as_str()),
                        span: self.tokens[idx].span.clone(),
                    }),
                    false,
                ))
            }
            TokenKind::IdentForm(_) => {
                let idx = self.bump_idx();
                let TokenKind::IdentForm(ref s) = self.tokens[idx].kind else {
                    unreachable!()
                };
                Ok((
                    Box::new(Expr::Var {
                        name: s.clone(),
                        span: self.tokens[idx].span.clone(),
                    }),
                    false,
                ))
            }
            TokenKind::Int { signed, .. } | TokenKind::Float { signed, .. } => {
                let signed = *signed;
                let val = literal_value_of(&self.tokens[self.pos].kind).unwrap();
                let idx = self.bump_idx();
                Ok((
                    Box::new(Expr::Literal {
                        value: val,
                        span: self.tokens[idx].span.clone(),
                    }),
                    signed,
                ))
            }
            TokenKind::String(_)
            | TokenKind::Symbol(_)
            | TokenKind::Blob(_)
            | TokenKind::Hash { .. }
            | TokenKind::Quant { .. } => {
                let val = literal_value_of(&self.tokens[self.pos].kind).unwrap();
                let idx = self.bump_idx();
                Ok((
                    Box::new(Expr::Literal {
                        value: val,
                        span: self.tokens[idx].span.clone(),
                    }),
                    false,
                ))
            }
            _ => Err(self.expected_or_unexpected(self.peek(), "an expression")),
        }
    }

    #[inline(never)]
    fn parse_pickle(&mut self) -> Result<Box<Expr>, ParseError> {
        let start = self.bump();
        let TokenKind::PickleHead(static_tag) = start.kind else {
            unreachable!()
        };
        let tag = match static_tag {
            Some(t) => PickleTag::Static(t, start.span.clone()),
            None => {
                self.bump(); // `(`
                self.delimiter_depth += 1;
                let tag_expr = self.parse_expr(true);
                self.delimiter_depth -= 1;
                let tag_expr = tag_expr?;
                if self.peek().kind != TokenKind::RParen {
                    return Err(self.expected_or_unexpected(self.peek(), "`)`"));
                }
                self.bump();
                PickleTag::Computed(tag_expr)
            }
        };
        let (payload, end_span) = match self.peek().kind {
            TokenKind::LParen => {
                self.bump();
                self.delimiter_depth += 1;
                let p = self.parse_expr(true);
                self.delimiter_depth -= 1;
                let p = p?;
                if self.peek().kind != TokenKind::RParen {
                    return Err(self.expected_or_unexpected(self.peek(), "`)`"));
                }
                let close = self.bump();
                (p, close.span)
            }
            TokenKind::LBracket => {
                let arr = self.parse_array()?;
                let sp = arr.span().clone();
                (arr, sp)
            }
            TokenKind::LBrace => {
                let rec = self.parse_record()?;
                let sp = rec.span().clone();
                (rec, sp)
            }
            _ => {
                return Err(self.expected_or_unexpected(self.peek(), "`(`, `[`, or `{`"));
            }
        };
        let span = self.join_span(&start.span, &end_span);
        Ok(Box::new(Expr::Pickle { tag, payload, span }))
    }

    /// Distinguishes a record literal `{ ... }` from a block `{ ... }` per
    /// `docs/manual/flan/blocks.md`.
    fn looks_like_record(&self) -> bool {
        let first = self.peek_at(1);
        match &first.kind {
            TokenKind::RBrace | TokenKind::Colon | TokenKind::Deferred("...") => true,
            TokenKind::LParen => {
                let mut depth = 0usize;
                let mut offset = 1usize;
                loop {
                    match self.peek_at(offset).kind {
                        TokenKind::LParen => depth += 1,
                        TokenKind::RParen => {
                            depth -= 1;
                            if depth == 0 {
                                return self.peek_at(offset + 1).kind == TokenKind::Colon;
                            }
                        }
                        TokenKind::Eof => return false,
                        _ => {}
                    }
                    offset += 1;
                }
            }
            TokenKind::String(_) | TokenKind::Int { .. } => {
                self.peek_at(2).kind == TokenKind::Colon
            }
            TokenKind::Ident(w) => match self.peek_at(2).kind {
                TokenKind::Colon => true,
                TokenKind::Comma | TokenKind::RBrace if !is_reserved_word(w) => true,
                _ => false,
            },
            _ => false,
        }
    }

    #[inline(never)]
    fn parse_array(&mut self) -> Result<Box<Expr>, ParseError> {
        let open = self.bump(); // `[`
        self.delimiter_depth += 1;
        let res = self.parse_array_inner(open.span);
        self.delimiter_depth -= 1;
        res
    }

    fn parse_array_inner(&mut self, open_span: Span) -> Result<Box<Expr>, ParseError> {
        let mut items = Vec::new();
        if self.peek().kind == TokenKind::RBracket {
            let close = self.bump();
            return Ok(Box::new(Expr::Array {
                items,
                span: self.join_span(&open_span, &close.span),
            }));
        }
        loop {
            if self.peek().kind == TokenKind::Deferred("...") {
                return Err(self.not_supported(self.peek(), "Array spread (`...`)"));
            }
            if self.is_ident_word("hole") {
                let h = self.bump();
                let (count, end_span) = if self.peek().kind == TokenKind::Star {
                    self.bump();
                    let count_expr = self.parse_expr(true)?;
                    let sp = count_expr.span().clone();
                    (Some(*count_expr), sp)
                } else {
                    (None, h.span.clone())
                };
                items.push(ArrayItem::Hole {
                    count,
                    span: self.join_span(&h.span, &end_span),
                });
            } else if self.peek().kind == TokenKind::Question {
                self.bump();
                let op = self.parse_operand()?.expr;
                items.push(ArrayItem::OptionalElement(*op));
            } else {
                let expr = self.parse_expr(true)?;
                if self.peek().kind == TokenKind::Colon {
                    return Err(self.not_supported(self.peek(), "Indexed array entries"));
                }
                items.push(ArrayItem::Element(*expr));
            }

            match self.peek().kind {
                TokenKind::Comma => {
                    self.bump();
                    if self.peek().kind == TokenKind::RBracket {
                        let close = self.bump();
                        return Ok(Box::new(Expr::Array {
                            items,
                            span: self.join_span(&open_span, &close.span),
                        }));
                    }
                }
                TokenKind::RBracket => {
                    let close = self.bump();
                    return Ok(Box::new(Expr::Array {
                        items,
                        span: self.join_span(&open_span, &close.span),
                    }));
                }
                _ => return Err(self.expected_or_unexpected(self.peek(), "`,` or `]`")),
            }
        }
    }

    #[inline(never)]
    fn parse_record(&mut self) -> Result<Box<Expr>, ParseError> {
        let open = self.bump(); // `{`
        self.delimiter_depth += 1;
        let res = self.parse_record_inner(open.span);
        self.delimiter_depth -= 1;
        res
    }

    fn parse_record_inner(&mut self, open_span: Span) -> Result<Box<Expr>, ParseError> {
        let mut entries = Vec::new();
        if self.peek().kind == TokenKind::RBrace {
            let close = self.bump();
            return Ok(Box::new(Expr::Record {
                entries,
                span: self.join_span(&open_span, &close.span),
            }));
        }
        loop {
            if self.peek().kind == TokenKind::Deferred("...") {
                return Err(self.not_supported(self.peek(), "Record spread (`...`)"));
            }
            if self.peek().kind == TokenKind::Colon {
                return Err(self.not_supported(self.peek(), "Shorthand record entry (`:name`)"));
            }

            let key = match self.peek().kind.clone() {
                TokenKind::LParen => {
                    self.bump();
                    let expr = self.parse_expr(true)?;
                    if self.peek().kind != TokenKind::RParen {
                        return Err(self.expected_or_unexpected(self.peek(), "`)`"));
                    }
                    self.bump();
                    RecordKey::Computed(*expr)
                }
                TokenKind::Ident(w) => {
                    let t = self.bump();
                    if self.peek().kind != TokenKind::Colon {
                        return Err(self.syn_err(
                            &t,
                            format!("A record entry needs a `:`; write `:{w}` for `{w}: {w}`."),
                        ));
                    }
                    RecordKey::Static(Wtf8String::from(w.as_str()), t.span)
                }
                TokenKind::String(s) => {
                    let t = self.bump();
                    RecordKey::Static(s, t.span)
                }
                TokenKind::Int { value, signed } => {
                    let t = self.bump();
                    let s = value.to_string();
                    if signed || !is_minimal_whole_number(&s) {
                        return Err(
                            self.syn_err(&t, format!("Invalid record key: `{}`.", t.raw(self.src)))
                        );
                    }
                    RecordKey::Static(Wtf8String::from(s.as_str()), t.span)
                }
                _ => return Err(self.expected_or_unexpected(self.peek(), "a record key")),
            };

            if self.peek().kind != TokenKind::Colon {
                return Err(self.expected_or_unexpected(self.peek(), "`:`"));
            }
            self.bump();

            let value = if self.is_ident_word("delete") {
                let d = self.bump();
                RecordValue::Delete(d.span)
            } else if self.peek().kind == TokenKind::Question {
                self.bump();
                let op = self.parse_operand()?.expr;
                RecordValue::Optional(*op)
            } else {
                RecordValue::Expr(*self.parse_expr(true)?)
            };

            entries.push(RecordEntry { key, value });

            match self.peek().kind {
                TokenKind::Comma => {
                    self.bump();
                    if self.peek().kind == TokenKind::RBrace {
                        let close = self.bump();
                        return Ok(Box::new(Expr::Record {
                            entries,
                            span: self.join_span(&open_span, &close.span),
                        }));
                    }
                }
                TokenKind::RBrace => {
                    let close = self.bump();
                    return Ok(Box::new(Expr::Record {
                        entries,
                        span: self.join_span(&open_span, &close.span),
                    }));
                }
                _ => {
                    return Err(self.expected_or_unexpected(self.peek(), "`,` or `}`"));
                }
            }
        }
    }

    #[inline(never)]
    fn parse_block(
        &mut self,
        value_used: bool,
        is_if_block: bool,
    ) -> Result<Box<Expr>, ParseError> {
        if self.peek().kind != TokenKind::LBrace {
            return Err(self.expected_or_unexpected(self.peek(), "`{`"));
        }
        let open_idx = self.bump_idx();
        let saved_delim = self.delimiter_depth;
        self.delimiter_depth = 0;
        let res = self.parse_block_inner(open_idx, value_used, is_if_block);
        self.delimiter_depth = saved_delim;
        res
    }

    fn parse_block_inner(
        &mut self,
        open_idx: usize,
        value_used: bool,
        is_if_block: bool,
    ) -> Result<Box<Expr>, ParseError> {
        let mut statements = Vec::new();
        let mut result = None;

        while self.peek().kind != TokenKind::RBrace {
            if self.peek().kind == TokenKind::Eof {
                return Err(self.syn_err(self.peek(), "Expected `}`."));
            }
            if self.peek().kind == TokenKind::Semicolon {
                return Err(self.syn_err(self.peek(), "Unexpected `;`."));
            }
            if self.peek().kind == TokenKind::FatArrow {
                let arrow_idx = self.bump_idx();
                let (optional, expr) = if self.peek().kind == TokenKind::Question {
                    self.bump_idx();
                    (true, self.parse_operand()?.expr)
                } else {
                    (false, self.parse_expr(true)?)
                };
                if !value_used {
                    let msg = if is_if_block {
                        "Cannot use a `=>` statement in an `if` whose value is not used."
                    } else {
                        "Cannot use a `=>` statement in a block whose value is not used."
                    };
                    let loc = self.loc_of_span(expr.span());
                    return Err(ParseError::Syntax(Box::new(SyntaxError::new(msg, loc))));
                }
                let span = self.join_span(&self.tokens[arrow_idx].span, expr.span());
                result = Some(BlockResult {
                    optional,
                    expr,
                    span,
                });
                let _ = self.expect_stmt_terminator(true)?;
                if self.peek().kind != TokenKind::RBrace {
                    return Err(self.syn_err(
                        self.peek(),
                        "Cannot use a `=>` statement except as the last of a block.",
                    ));
                }
                break;
            }
            let stmt = self.parse_statement(false)?;
            statements.push(stmt);
            let _ = self.expect_stmt_terminator(true)?;
        }

        let close_idx = self.bump_idx(); // `}`
        Ok(Box::new(Expr::Block {
            statements,
            result,
            span: self.join_span(&self.tokens[open_idx].span, &self.tokens[close_idx].span),
        }))
    }
}

fn is_arith_token(kind: &TokenKind) -> bool {
    matches!(
        kind,
        TokenKind::Plus
            | TokenKind::Minus
            | TokenKind::Star
            | TokenKind::Slash
            | TokenKind::Percent
            | TokenKind::StarStar
    )
}

fn comparison_op_of(kind: &TokenKind) -> Option<BinaryOp> {
    match kind {
        TokenKind::EqEq => Some(BinaryOp::Eq),
        TokenKind::BangEq => Some(BinaryOp::Ne),
        TokenKind::Lt => Some(BinaryOp::Lt),
        TokenKind::Le => Some(BinaryOp::Le),
        TokenKind::Gt => Some(BinaryOp::Gt),
        TokenKind::Ge => Some(BinaryOp::Ge),
        TokenKind::Cmp => Some(BinaryOp::Cmp),
        TokenKind::DataEq => Some(BinaryOp::DataEq),
        TokenKind::DataNe => Some(BinaryOp::DataNe),
        TokenKind::DataLt => Some(BinaryOp::DataLt),
        TokenKind::DataLe => Some(BinaryOp::DataLe),
        TokenKind::DataGt => Some(BinaryOp::DataGt),
        TokenKind::DataGe => Some(BinaryOp::DataGe),
        TokenKind::DataCmp => Some(BinaryOp::DataCmp),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use flan_ast::{BinaryOp, Expr, Statement};

    use super::{MAX_PARSE_DEPTH, ParseError, ParseMode, parse_program};
    use crate::lexer::is_incomplete_input;

    #[test]
    fn parses_arithmetic_precedence_and_clusters() {
        let prog = parse_program("1 + 2 * 3 ** 2", Some("t"), ParseMode::Eval).unwrap();
        assert!(prog.is_single_expr);
        assert_eq!(prog.statements.len(), 1);
        assert!(matches!(
            prog.statements[0],
            Statement::Expr(Expr::Binary {
                op: BinaryOp::Add,
                ..
            })
        ));

        // Right-associative `**`
        let p = parse_program("2 ** 3 ** 2", Some("t"), ParseMode::Eval).unwrap();
        if let Statement::Expr(Expr::Binary {
            op: BinaryOp::Pow,
            right,
            ..
        }) = &p.statements[0]
        {
            assert!(matches!(
                right.as_ref(),
                Expr::Binary {
                    op: BinaryOp::Pow,
                    ..
                }
            ));
        } else {
            panic!("expected Pow");
        }

        // Cross-cluster errors without parentheses.
        let mix1 = parse_program("1 + 2 == 3", Some("t"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            mix1.to_string(),
            "t:1:7: Cannot mix `+` with `==` without parentheses."
        );
        let mix2 = parse_program("1 == 2 + 3", Some("t"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            mix2.to_string(),
            "t:1:8: Cannot mix `==` with `+` without parentheses."
        );
        assert!(parse_program("1 == 2 == true", Some("t"), ParseMode::Eval).is_err());
        assert!(parse_program("!true == false", Some("t"), ParseMode::Eval).is_err());
        assert!(parse_program("-2 ** 2", Some("t"), ParseMode::Eval).is_err());
        // With parentheses: ok.
        assert!(parse_program("(1 + 2) == 3", Some("t"), ParseMode::Eval).is_ok());
        assert!(parse_program("(-2) ** 2", Some("t"), ParseMode::Eval).is_ok());
        assert!(parse_program("1 == 1 && 2 < 3", Some("t"), ParseMode::Eval).is_ok());
    }

    #[test]
    fn disambiguates_blocks_records_modes_and_line_breaks() {
        let empty = parse_program("{}", Some("t"), ParseMode::Eval).unwrap();
        assert!(matches!(
            empty.statements[0],
            Statement::Expr(Expr::Record { .. })
        ));

        let rec = parse_program("{ a: 1, b: 2 }", Some("t"), ParseMode::Eval).unwrap();
        assert!(matches!(
            rec.statements[0],
            Statement::Expr(Expr::Record { .. })
        ));

        let blk = parse_program("{ const x = 1; => x }", Some("t"), ParseMode::Eval).unwrap();
        assert!(matches!(
            blk.statements[0],
            Statement::Expr(Expr::Block { .. })
        ));

        let void_blk = parse_program("{ void }", Some("t"), ParseMode::Eval).unwrap();
        assert!(matches!(
            void_blk.statements[0],
            Statement::Expr(Expr::Block { .. })
        ));

        // `{ a }` is a record syntax error naming `:a`.
        let err = parse_program("{ a }", Some("t"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            err.to_string(),
            "t:1:3: A record entry needs a `:`; write `:a` for `a: a`."
        );

        // Top-level `=>` is allowed in flan Program / Eval / Repl modes.
        let top_arrow = parse_program("const x = 1; => x", Some("t"), ParseMode::Eval).unwrap();
        assert!(!top_arrow.is_single_expr);
        assert!(top_arrow.result.is_some());

        // Trailing `;` in Eval mode turns single expression into a block with no result.
        let semi = parse_program("1;", Some("t"), ParseMode::Eval).unwrap();
        assert!(!semi.is_single_expr);
        assert!(semi.result.is_none());

        // In Repl mode, last expression becomes optional result even with `;`.
        let repl = parse_program("const x = 1; x + 2;", Some("t"), ParseMode::Repl).unwrap();
        assert!(repl.result.is_some());

        // `=>` not last or in unused block fails.
        assert!(parse_program("{ => 1; 2 }", Some("t"), ParseMode::Eval).is_err());
        let unused_res =
            parse_program("{ { => 1 }; => 2 }", Some("t"), ParseMode::Eval).unwrap_err();
        assert!(
            unused_res
                .to_string()
                .contains("Cannot use a `=>` statement in a block whose value is not used.")
        );

        // `else` on new line is rejected outside delimiters, allowed in parens.
        assert!(
            parse_program(
                "if (true) { => 1 }\nelse { => 2 }",
                Some("t"),
                ParseMode::Eval
            )
            .is_err()
        );
        assert!(
            parse_program(
                "(if (true) { => 1 }\nelse { => 2 })",
                Some("t"),
                ParseMode::Eval
            )
            .is_ok()
        );
    }

    #[test]
    fn enforces_parse_depth_and_incomplete_input() {
        let ok_nested = format!("{}1{}", "(".repeat(64), ")".repeat(64));
        assert!(parse_program(&ok_nested, Some("t"), ParseMode::Eval).is_ok());

        let too_deep = format!(
            "{}1{}",
            "(".repeat(MAX_PARSE_DEPTH + 10),
            ")".repeat(MAX_PARSE_DEPTH + 10)
        );
        let err = parse_program(&too_deep, Some("t"), ParseMode::Eval).unwrap_err();
        assert!(matches!(err, ParseError::Runtime(r) if r.ends_run()));

        assert!(is_incomplete_input("{ const x = 1"));
        assert!(is_incomplete_input("[\n  1,"));
        assert!(is_incomplete_input("\"\"\"\nhello"));
        assert!(is_incomplete_input("/* open"));
        assert!(!is_incomplete_input("1 + 2"));
        assert!(!is_incomplete_input("{ const x = 1; => x }"));
    }
}
