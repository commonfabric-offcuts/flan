//! Control-flow parsing (`block <name>`, `breaker <name>`, `break`,
//! `continue`, `while`, `try`/`catch`/`finally`, and `throw`) for [`Parser`].

use flan_ast::{
    CallArg, CatchBinding, Expr, KeywordArgValue, RecordKey, Statement, ThrowExpr, ThrowKeyword,
    TryExpr,
};
use flan_util::{FlanStringAtom, FlanStringAtomBuf, Span};

use crate::lexer::{FlanToken, FlanTokenKind};

use super::stmt::ends_escape_form;
use super::{
    DeclKind, ParseError, ParseFrame, Parser, PrimaryResult, Ret, Step, Task, TryState, WhileState,
    reference_text_of, variable_text_of,
};

/// Prefixes a plain block/escape name with `"break "`.
pub(super) fn breaker_name_of(plain: &FlanStringAtom) -> FlanStringAtom {
    let mut buf = FlanStringAtomBuf::new();
    buf.push_str("break ");
    buf.push_string(plain);
    buf.into_atom()
}

impl<'a> Parser<'a> {
    pub(super) fn is_variable_in_scope(&self, name: &FlanStringAtom) -> bool {
        self.decl_scopes.contains_any(name) || self.bound_inside.as_ref() == Some(name)
    }

    pub(super) fn check_not_block_name(
        &self,
        name: &FlanStringAtom,
        pos: usize,
    ) -> Result<(), ParseError> {
        if self.block_names.contains(name) {
            return Err(self.syn_msg(
                pos,
                format!(
                    "Cannot use `{}` as both a block's name and a variable's name where both are in scope.",
                    variable_text_of(name)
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
                    variable_text_of(&plain_name)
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
            result_kind: None,
        }))
    }

    pub(super) fn resume_named_block(
        &mut self,
        kw_pos: usize,
        plain_name: FlanStringAtom,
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
        self.record_var_ref(&name, kw_pos);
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
            let next = self.lexer.peek_token();
            if !ends_escape_form(&next, self.src()) {
                self.check_value_begun(&next)?;
                return Err(self.syn_msg(next.pos, "Cannot give a value to `continue`."));
            }
            let span = self.span_from(kw_pos);
            let target_name = FlanStringAtom::from("break continue");
            self.record_var_ref(&target_name, kw_pos);
            let call = Expr::MethodCall {
                target: Box::new(Expr::Var {
                    name: target_name,
                    span: span.clone(),
                }),
                name: FlanStringAtom::from("break"),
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
            FlanStringAtom::from("break break"),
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
        let found = (|| -> Result<Option<FlanStringAtom>, ParseError> {
            let tok = self.lexer.next_token()?;
            if tok.is_punct("#")
                && flan_fval1::internal::word_form_ahead(self.lexer.inner(), "ident")
            {
                return Ok(Some(self.parse_ident_form_rest()?));
            }
            if let FlanTokenKind::Word { .. } = tok.kind {
                return Ok(Some(FlanStringAtom::from(tok.text(self.src()))));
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
        self.expect_punct("(", None)?;
        stack.push(ParseFrame::While {
            in_list,
            kw_pos,
            state: WhileState::Cond,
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
            WhileState::Cond => {
                let Ret::Expr(cond_pe) = ret else {
                    unreachable!();
                };
                self.expect_punct(")", None)?;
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
                    result_kind: None,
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
                        name: FlanStringAtom::from("break break"),
                        span: Span::default(),
                    }),
                    name: FlanStringAtom::from("break"),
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
                    breaker: Some(FlanStringAtom::from("break continue")),
                    statements: vec![Statement::Expr(Box::new(test_if))],
                    result: None,
                    span: span.clone(),
                };
                let loop_expr = Expr::Loop {
                    body: Box::new(cont_block),
                    span: span.clone(),
                };
                let outer_block = Expr::Block {
                    breaker: Some(FlanStringAtom::from("break break")),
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
            result_kind: None,
        }))
    }

    fn word_ahead_try(&mut self, in_list: bool, word: &str) -> Result<bool, ParseError> {
        if in_list {
            self.lexer.end_at_line_breaks();
        }
        let next = self.lexer.peek_token();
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
                    if self.consume_punct("(")?.is_some() {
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
                        self.decl_scopes.push_scope();
                        self.decl_scopes.insert(cb.name.clone(), DeclKind::Catch);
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
                        result_kind: None,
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
                        result_kind: None,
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
                    self.decl_scopes.pop_scope();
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
                        result_kind: None,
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
        let next = self.lexer.peek_token();
        if next.is_punct("{") {
            let open = self.lexer.next_token()?;
            let saved_line_mode = self.lexer.save_line_mode();
            stack.push(ParseFrame::ThrowBraced {
                kw_pos,
                open_brace_pos: open.pos,
                saved_line_mode,
            });
            self.begin_throw_args();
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
        self.end_throw_args()?;
        // The rules hold the arguments to the problem, and then `cause` and
        // `stack`.
        let mut iter = args.into_iter();
        let Some(CallArg::Positional { expr: problem, .. }) = iter.next() else {
            unreachable!("a braced throw begins with its problem");
        };
        let mut keywords = Vec::new();
        for arg in iter {
            let CallArg::Keyword(kw) = arg else {
                unreachable!("only keyword arguments follow the problem");
            };
            let RecordKey::Static(key) = kw.key else {
                unreachable!("the keywords are `cause` and `stack`");
            };
            let (value, value_span, optional) = match kw.value {
                KeywordArgValue::Expr(e) => {
                    let vs = e.span().clone();
                    (*e, vs, false)
                }
                KeywordArgValue::Optional { expr, span } => (*expr, span, true),
            };
            keywords.push(ThrowKeyword {
                key,
                key_span: kw.key_span,
                value,
                value_span,
                optional,
                span: kw.span,
            });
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
