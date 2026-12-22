//! Control-flow parsing (`block <name>`, `breaker <name>`, `break`,
//! `continue`, `while`, `try`/`catch`/`finally`, and `throw`) for [`Parser`].

use flan_ast::{
    CallArg, CatchBinding, Expr, KeywordArgValue, RecordKey, Statement, ThrowExpr, ThrowKeyword,
    TryExpr,
};
use flan_util::{Span, Wtf8Buf, Wtf8String};

use crate::lexer::{FlanToken, FlanTokenKind};

use super::stmt::ends_escape_form;
use super::{
    DeclKind, ParseError, ParseFrame, Parser, PrimaryResult, Ret, Step, Task, TryState, WhileState,
    reference_text_of,
};

/// Prefixes a plain block/escape name with `"break "` in WTF-8.
pub(super) fn breaker_name_of(plain: &Wtf8String) -> Wtf8String {
    let mut buf = Wtf8Buf::new();
    buf.push_str("break ");
    buf.push_wtf8(plain);
    buf.into_string()
}

impl<'a> Parser<'a> {
    pub(super) fn is_variable_in_scope(&self, name: &Wtf8String) -> bool {
        self.declared.contains_key(name) || self.outer_scopes.iter().any(|s| s.contains_key(name))
    }

    pub(super) fn check_not_block_name(
        &self,
        name: &Wtf8String,
        pos: usize,
    ) -> Result<(), ParseError> {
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

    /// Parses the rest of `block <name> { ... }`.
    pub(super) fn start_named_block(
        &mut self,
        kw_pos: usize,
        in_list: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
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
            kw_pos,
            plain_name,
            open_brace_pos: open.pos,
            saved_line_mode,
        });
        Ok(Step::Call(Task::BlockBody {
            closer: Some("}"),
            no_result: false,
        }))
    }

    pub(super) fn resume_named_block(
        &mut self,
        kw_pos: usize,
        plain_name: Wtf8String,
        open_brace_pos: usize,
        saved_line_mode: crate::lexer::LineModeState,
        ret: Ret,
    ) -> Result<Step, ParseError> {
        let Ret::Body(body) = ret else {
            unreachable!();
        };
        self.block_names.pop();
        self.lexer
            .restore_line_mode(saved_line_mode, open_brace_pos);
        let span = self.span_from(kw_pos);
        let expr = Expr::Block {
            breaker: Some(breaker_name_of(&plain_name)),
            statements: body.statements,
            result: body.result,
            span,
        };
        Ok(Step::Done(Ret::Primary(PrimaryResult {
            expr,
            prefix_op: None,
            bare_form: Some(("block", kw_pos)),
        })))
    }

    /// Parses the rest of `breaker <name>`.
    pub(super) fn parse_breaker(&mut self, kw_pos: usize) -> Result<Step, ParseError> {
        let name_tok = self.lexer.next_token()?;
        let plain_name = self.name_from(&name_tok, false)?;
        let name = breaker_name_of(&plain_name);
        let span = self.span_from(kw_pos);
        Ok(Step::Done(Ret::Primary(PrimaryResult::plain(Expr::Var {
            name,
            span,
        }))))
    }

    /// Parses the rest of `break` or `continue`.
    pub(super) fn start_loop_break(
        &mut self,
        kw_tok: &FlanToken,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let kw_pos = kw_tok.pos;
        let is_continue = kw_tok.text(self.src()) == "continue";

        if !is_continue && self.block_name_ahead(in_list)? {
            let name_tok = self.lexer.next_token()?;
            let plain_name = self.name_from(&name_tok, false)?;
            let target_name = breaker_name_of(&plain_name);
            let target_span = self.span_from(kw_pos);
            let form_text = format!("break {}", reference_text_of(&plain_name));
            return self.start_escape_value(
                kw_pos,
                "break",
                target_name,
                target_span,
                &form_text,
                in_list,
                closer,
                comma_ends,
                stack,
            );
        }

        if is_continue {
            if in_list {
                self.lexer.end_at_line_breaks();
            }
            let next = self.lexer.peek_token()?;
            if !ends_escape_form(&next, self.src()) {
                return Err(self.syn_msg(next.pos, "Cannot give a value to `continue`."));
            }
            let span = self.span_from(kw_pos);
            let call = Expr::MethodCall {
                target: Box::new(Expr::Var {
                    name: Wtf8String::from("break continue"),
                    span: span.clone(),
                }),
                name: Wtf8String::from("break"),
                name_span: Span::default(),
                args: Vec::new(),
                args_span: span.clone(),
                span,
            };
            return Ok(Step::Done(Ret::Primary(PrimaryResult {
                expr: call,
                prefix_op: None,
                bare_form: Some(("continue", kw_pos)),
            })));
        }

        let target_span = self.span_from(kw_pos);
        self.start_escape_value(
            kw_pos,
            "break",
            Wtf8String::from("break break"),
            target_span,
            "break",
            in_list,
            closer,
            comma_ends,
            stack,
        )
    }

    fn block_name_ahead(&mut self, in_list: bool) -> Result<bool, ParseError> {
        if self.block_names.is_empty() {
            return Ok(false);
        }
        if in_list {
            self.lexer.end_at_line_breaks();
        }
        let mark = self.lexer.mark();
        let found = (|| -> Result<Option<Wtf8String>, ParseError> {
            let tok = self.lexer.next_token()?;
            if tok.is_punct("#")
                && flan_fval1::internal::word_form_ahead(self.lexer.inner(), "ident")
            {
                return Ok(Some(self.parse_ident_form_rest()?));
            }
            if let FlanTokenKind::Word { .. } = tok.kind {
                return Ok(Some(Wtf8String::from(tok.text(self.src()))));
            }
            Ok(None)
        })();
        self.lexer.reset(mark);
        Ok(matches!(found, Ok(Some(ref name)) if self.block_names.contains(name)))
    }

    /// Parses the rest of `while (cond) { body }`.
    pub(super) fn start_while(
        &mut self,
        kw_pos: usize,
        in_list: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let open_paren = self.expect_punct("(", None)?;
        stack.push(ParseFrame::While {
            in_list,
            kw_pos,
            state: WhileState::Cond {
                open_paren_pos: open_paren.pos,
            },
        });
        Ok(Step::Call(Task::Expr {
            in_list: false,
            closer: Some(")"),
            comma_ends: false,
            given: None,
        }))
    }

    pub(super) fn resume_while(
        &mut self,
        in_list: bool,
        kw_pos: usize,
        state: WhileState,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        match state {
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
                let body_block = Expr::Block {
                    breaker: None,
                    statements: body.statements,
                    result: body.result,
                    span: self.span_from(open_brace_pos),
                };
                if in_list {
                    self.lexer.end_at_line_breaks();
                }
                let span = self.span_from(kw_pos);
                let exit_esc = Expr::MethodCall {
                    target: Box::new(Expr::Var {
                        name: Wtf8String::from("break break"),
                        span: Span::default(),
                    }),
                    name: Wtf8String::from("break"),
                    name_span: Span::default(),
                    args: Vec::new(),
                    args_span: Span::default(),
                    span: Span::default(),
                };
                let test_if = Expr::If {
                    test: cond,
                    then_branch: Box::new(body_block),
                    else_branch: Some(Box::new(exit_esc)),
                    span: span.clone(),
                };
                let cont_block = Expr::Block {
                    breaker: Some(Wtf8String::from("break continue")),
                    statements: vec![Statement::Expr(Box::new(test_if))],
                    result: None,
                    span: span.clone(),
                };
                let loop_expr = Expr::Loop {
                    body: Box::new(cont_block),
                    span: span.clone(),
                };
                let outer_block = Expr::Block {
                    breaker: Some(Wtf8String::from("break break")),
                    statements: vec![Statement::Expr(Box::new(loop_expr))],
                    result: None,
                    span,
                };
                Ok(Step::Done(Ret::Primary(PrimaryResult {
                    expr: outer_block,
                    prefix_op: None,
                    bare_form: Some(("while", kw_pos)),
                })))
            }
        }
    }

    /// Parses the rest of `try { ... } [catch [(name)] { ... }] [finally { ... }]`.
    pub(super) fn start_try(
        &mut self,
        kw_pos: usize,
        in_list: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if in_list {
            self.lexer.end_at_line_breaks();
        }
        let open_brace = self.expect_punct("{", None)?;
        let saved_line_mode = self.lexer.save_line_mode();
        stack.push(ParseFrame::Try {
            in_list,
            kw_pos,
            state: TryState::Body {
                open_brace_pos: open_brace.pos,
                saved_line_mode,
            },
        });
        Ok(Step::Call(Task::BlockBody {
            closer: Some("}"),
            no_result: false,
        }))
    }

    fn word_ahead_try(&mut self, in_list: bool, word: &str) -> Result<bool, ParseError> {
        if in_list {
            self.lexer.end_at_line_breaks();
        }
        let next = self.lexer.peek_token()?;
        Ok(next.is_word(self.src(), word))
    }

    pub(super) fn resume_try(
        &mut self,
        in_list: bool,
        kw_pos: usize,
        state: TryState,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        match state {
            TryState::Body {
                open_brace_pos,
                saved_line_mode,
            } => {
                let Ret::Body(body_parsed) = ret else {
                    unreachable!();
                };
                self.lexer
                    .restore_line_mode(saved_line_mode, open_brace_pos);
                let body = Box::new(Expr::Block {
                    breaker: None,
                    statements: body_parsed.statements,
                    result: body_parsed.result,
                    span: self.span_from(open_brace_pos),
                });

                if self.word_ahead_try(in_list, "catch")? {
                    self.lexer.next_token()?; // consume `catch`
                    let mut catch_binding = None;
                    if let Some(open_paren) = self.consume_punct("(")? {
                        let mut name_tok = self.lexer.next_token()?;
                        let mut unused = false;
                        if name_tok.is_word(self.src(), "unused") {
                            unused = true;
                            name_tok = self.lexer.next_token()?;
                        }
                        let catch_name = self.name_from(&name_tok, true)?;
                        self.check_not_block_name(&catch_name, name_tok.pos)?;
                        let catch_span = self.span_from(name_tok.pos);
                        self.expect_punct(")", None)?;
                        self.lexer.resume_at_line_breaks(open_paren.pos);
                        catch_binding = Some(CatchBinding {
                            name: catch_name,
                            unused,
                            span: catch_span,
                        });
                        if in_list {
                            self.lexer.end_at_line_breaks();
                        }
                    }
                    let open = self.expect_punct("{", None)?;
                    let saved = self.lexer.save_line_mode();
                    if let Some(ref cb) = catch_binding {
                        let prev = std::mem::take(&mut self.declared);
                        self.outer_scopes.push(prev);
                        self.declared.insert(cb.name.clone(), DeclKind::Catch);
                    }
                    stack.push(ParseFrame::Try {
                        in_list,
                        kw_pos,
                        state: TryState::Handler {
                            body,
                            catch_binding,
                            open_brace_pos: open.pos,
                            saved_line_mode: saved,
                        },
                    });
                    return Ok(Step::Call(Task::BlockBody {
                        closer: Some("}"),
                        no_result: false,
                    }));
                }

                if self.word_ahead_try(in_list, "finally")? {
                    self.lexer.next_token()?; // consume `finally`
                    let open = self.expect_punct("{", None)?;
                    let saved = self.lexer.save_line_mode();
                    stack.push(ParseFrame::Try {
                        in_list,
                        kw_pos,
                        state: TryState::Finally {
                            body,
                            catch_binding: None,
                            handler: None,
                            open_brace_pos: open.pos,
                            saved_line_mode: saved,
                        },
                    });
                    return Ok(Step::Call(Task::BlockBody {
                        closer: Some("}"),
                        no_result: false,
                    }));
                }

                Err(self.syn_msg(
                    kw_pos,
                    "A `try` must be followed by a `catch`, a `finally`, or both.",
                ))
            }
            TryState::Handler {
                body,
                catch_binding,
                open_brace_pos,
                saved_line_mode,
            } => {
                let Ret::Body(handler_parsed) = ret else {
                    unreachable!();
                };
                if catch_binding.is_some() {
                    self.declared = self.outer_scopes.pop().expect("balanced catch scope");
                }
                self.lexer
                    .restore_line_mode(saved_line_mode, open_brace_pos);
                let handler = Box::new(Expr::Block {
                    breaker: None,
                    statements: handler_parsed.statements,
                    result: handler_parsed.result,
                    span: self.span_from(open_brace_pos),
                });

                if self.word_ahead_try(in_list, "finally")? {
                    self.lexer.next_token()?; // consume `finally`
                    let open = self.expect_punct("{", None)?;
                    let saved = self.lexer.save_line_mode();
                    stack.push(ParseFrame::Try {
                        in_list,
                        kw_pos,
                        state: TryState::Finally {
                            body,
                            catch_binding,
                            handler: Some(handler),
                            open_brace_pos: open.pos,
                            saved_line_mode: saved,
                        },
                    });
                    return Ok(Step::Call(Task::BlockBody {
                        closer: Some("}"),
                        no_result: false,
                    }));
                }

                let span = self.span_from(kw_pos);
                Ok(Step::Done(Ret::Primary(PrimaryResult {
                    expr: Expr::Try(Box::new(TryExpr {
                        body: *body,
                        catch_binding,
                        handler: Some(*handler),
                        finally_block: None,
                        span,
                    })),
                    prefix_op: None,
                    bare_form: Some(("try", kw_pos)),
                })))
            }
            TryState::Finally {
                body,
                catch_binding,
                handler,
                open_brace_pos,
                saved_line_mode,
            } => {
                let Ret::Body(fin_parsed) = ret else {
                    unreachable!();
                };
                self.lexer
                    .restore_line_mode(saved_line_mode, open_brace_pos);
                let finally_block = Expr::Block {
                    breaker: None,
                    statements: fin_parsed.statements,
                    result: fin_parsed.result,
                    span: self.span_from(open_brace_pos),
                };
                let span = self.span_from(kw_pos);
                Ok(Step::Done(Ret::Primary(PrimaryResult {
                    expr: Expr::Try(Box::new(TryExpr {
                        body: *body,
                        catch_binding,
                        handler: handler.map(|h| *h),
                        finally_block: Some(finally_block),
                        span,
                    })),
                    prefix_op: None,
                    bare_form: Some(("try", kw_pos)),
                })))
            }
        }
    }

    /// Parses the rest of `throw <expr>` or `throw { <problem>, ... }`.
    pub(super) fn start_throw(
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
            let open = self.lexer.next_token()?;
            let saved_line_mode = self.lexer.save_line_mode();
            stack.push(ParseFrame::ThrowBraced {
                kw_pos,
                open_brace_pos: open.pos,
                saved_line_mode,
            });
            return Ok(Step::Call(Task::ArgList { closer: "}" }));
        }

        if ends_escape_form(&next, self.src()) {
            return Err(self.syn_msg(kw_pos, "A `throw` must be followed by what it throws."));
        }

        self.nesting += 1;
        stack.push(ParseFrame::ThrowValue { kw_pos });
        Ok(Step::Call(Task::Expr {
            in_list,
            closer,
            comma_ends,
            given: None,
        }))
    }

    pub(super) fn resume_throw_braced(
        &mut self,
        kw_pos: usize,
        open_brace_pos: usize,
        saved_line_mode: crate::lexer::LineModeState,
        ret: Ret,
    ) -> Result<Step, ParseError> {
        let Ret::ArgList(args) = ret else {
            unreachable!();
        };
        self.lexer
            .restore_line_mode(saved_line_mode, open_brace_pos);
        let mut iter = args.into_iter();
        let Some(CallArg::Positional { expr: problem, .. }) = iter.next() else {
            return Err(self.syn_msg(kw_pos, "A braced `throw` must begin with its problem."));
        };
        let mut keywords = Vec::new();
        let mut taken = std::collections::HashSet::new();
        let mut first_bad_cp: Option<usize> = None;
        let mut bad_keys: Vec<Wtf8String> = Vec::new();
        for arg in iter {
            match arg {
                CallArg::Keyword(kw) => {
                    let key_cp = kw.key_span.start.unwrap_or(0);
                    match kw.key {
                        RecordKey::Static(k)
                            if matches!(k.as_str(), Some("cause" | "stack"))
                                && taken.insert(k.clone()) =>
                        {
                            if first_bad_cp.is_none() {
                                let (value, optional) = match kw.value {
                                    KeywordArgValue::Expr(e) => (*e, false),
                                    KeywordArgValue::Optional { expr, .. } => (*expr, true),
                                };
                                keywords.push(ThrowKeyword {
                                    key: k,
                                    value,
                                    optional,
                                    span: kw.span,
                                });
                            }
                        }
                        RecordKey::Static(k) => {
                            first_bad_cp.get_or_insert(key_cp);
                            if !bad_keys.contains(&k) {
                                bad_keys.push(k);
                            }
                        }
                        RecordKey::Computed(_) => {
                            first_bad_cp.get_or_insert(key_cp);
                            let marker = Wtf8String::from("(...):");
                            if !bad_keys.contains(&marker) {
                                bad_keys.push(marker);
                            }
                        }
                    }
                }
                CallArg::KeywordSpread { span, .. } => {
                    let spread_cp = span.start.unwrap_or(0);
                    first_bad_cp.get_or_insert(spread_cp);
                    let marker = Wtf8String::from("...:");
                    if !bad_keys.contains(&marker) {
                        bad_keys.push(marker);
                    }
                }
                CallArg::Positional { .. }
                | CallArg::OptionalPositional { .. }
                | CallArg::Spread { .. } => {
                    if first_bad_cp.is_none() {
                        return Err(self.syn_msg(
                            kw_pos,
                            "A braced `throw` holds one problem, then any keyword arguments.",
                        ));
                    }
                }
            }
        }
        if let Some(bad_cp) = first_bad_cp {
            return Err(self.syn_msg_cp(
                bad_cp,
                format!(
                    "Cannot use {} in a `throw`: it takes the keyword arguments `cause` and `stack`, each at most once.",
                    flan_util::list_of(&bad_keys, "and")
                ),
            ));
        }
        let span = self.span_from(kw_pos);
        Ok(Step::Done(Ret::Primary(PrimaryResult {
            expr: Expr::Throw(Box::new(ThrowExpr {
                problem: *problem,
                keywords: Some(keywords),
                span,
            })),
            prefix_op: None,
            bare_form: Some(("throw", kw_pos)),
        })))
    }

    pub(super) fn resume_throw_value(
        &mut self,
        kw_pos: usize,
        ret: Ret,
    ) -> Result<Step, ParseError> {
        let Ret::Expr(pe) = ret else {
            unreachable!();
        };
        self.nesting -= 1;
        let span = self.span_from(kw_pos);
        Ok(Step::Done(Ret::Primary(PrimaryResult {
            expr: Expr::Throw(Box::new(ThrowExpr {
                problem: pe.expr,
                keywords: None,
                span,
            })),
            prefix_op: None,
            bare_form: Some(("throw", kw_pos)),
        })))
    }
}
