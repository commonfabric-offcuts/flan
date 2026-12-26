//! Function expressions, parameter lists, placeholders, argument/result guards,
//! and body validation for [`Parser`].

use std::collections::HashSet;

use flan_ast::{BlockResult, Expr, FnDef, ParamDecl, ParamKind, ResultGuard, Statement};
use flan_fval1::internal::word_form_ahead;
use flan_util::{FlanStringAtom, Span, content_of_string};

use crate::doc_section::{DocSection, VoidReason};
use crate::lexer::{DocCommentData, FlanToken, FlanTokenKind};

use super::{
    BinderKind, DeclKind, FnBodyState, KeywordParamDecl, ParseError, ParseFrame, Parser,
    PrimaryResult, ResultKind, Ret, ReturnContext, Step, Task, reference_text_of,
};

impl<'a> Parser<'a> {
    pub(super) fn start_fn(
        &mut self,
        kw_pos: usize,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let doc = if self
            .pending_fn_doc
            .as_ref()
            .is_some_and(|(p, _, _)| *p == kw_pos)
        {
            let (_, d, dp) = self.pending_fn_doc.take().expect("checked Some");
            Some((d, dp))
        } else {
            None
        };
        self.start_fn_impl(
            kw_pos, in_list, closer, comma_ends, false, None, true, doc, stack,
        )
    }

    pub(super) fn start_member_fn(
        &mut self,
        kw_pos: usize,
        is_constructor: bool,
        member_name: Option<(FlanStringAtom, Span)>,
        binds_own_name: bool,
        doc: Option<(Box<DocCommentData>, usize)>,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        self.start_fn_impl(
            kw_pos,
            true,
            Some("}"),
            false,
            is_constructor,
            member_name,
            binds_own_name,
            doc,
            stack,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn start_fn_impl(
        &mut self,
        kw_pos: usize,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        is_constructor: bool,
        member_name: Option<(FlanStringAtom, Span)>,
        binds_own_name: bool,
        doc: Option<(Box<DocCommentData>, usize)>,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let doc_text = if self.keep_docs {
            doc.as_ref().map(|(d, _)| d.text.clone())
        } else {
            None
        };
        let doc_section = match doc {
            Some((ref d, dpos)) => {
                DocSection::from_doc(d, dpos, &|off| self.loc(off))?.map(Box::new)
            }
            None => None,
        };
        let (name, name_span) = if let Some((mn, msp)) = member_name {
            (Some(mn), Some(msp))
        } else if !is_constructor && self.name_ahead_else_none()?.is_some() {
            let tok = self.lexer.next_token()?;
            let n = self.name_from(&tok, true)?;
            self.check_not_block_name(&n, tok.pos)?;
            self.check_statement_name(kw_pos, &n, tok.pos)?;
            (Some(n), Some(self.span_of(tok.pos, tok.end)))
        } else {
            (None, None)
        };

        self.expect_punct("(", None)?;

        let mut params: Vec<ParamDecl> = Vec::new();
        let mut names: HashSet<FlanStringAtom> = HashSet::new();
        let mut keys: HashSet<FlanStringAtom> = HashSet::new();
        let mut had_opt = false;
        let mut had_rest = false;
        let mut had_kw_rest = false;

        loop {
            let mut tok = self.lexer.next_token()?;
            if matches!(tok.kind, FlanTokenKind::DocComment(_)) {
                return Err(self.doc_comment_not_expected(tok.pos));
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
            if tok.is_punct("...") && self.lexer.peek_token().is_punct(":") {
                self.lexer.next_token()?; // consume `:`
                let name_tok = self.lexer.next_token()?;
                let rest_name = self.arg_name_of(&name_tok, unused_mark.as_ref())?;
                self.declare_arg(rest_name.as_ref(), name_tok.pos, &mut names)?;
                let name_span = rest_name.as_ref().map(|_| self.span_from(name_tok.pos));
                let (guard, _) = self.parse_binding_guard(None, BinderKind::RestArgument)?;
                let param_span = self.span_from(tok.pos);
                params.push(ParamDecl {
                    name: rest_name,
                    name_span,
                    kind: ParamKind::KeywordRest,
                    guard,
                    doc: None,
                    unused: unused_mark.is_some(),
                    span: param_span,
                });
                had_kw_rest = true;
                if self.param_list_ended()? {
                    break;
                }
                continue;
            }

            // Keyword argument declaration: `:name`, `:?name`, `key: name`,
            // `key: ?name`, `key: -`, `key: ?-`.
            if let Some((key, binding, name_mark, name_pos)) =
                self.try_keyword_param_decl(&tok, unused_mark.as_ref(), &mut keys, &mut names)?
            {
                let name_span = binding.as_ref().map(|_| self.span_from(name_pos));
                let (guard, opt) =
                    self.parse_binding_guard(name_mark.as_ref(), BinderKind::Argument)?;
                let param_span = self.span_from(tok.pos);
                let kind = if opt {
                    ParamKind::OptionalKeyword { key }
                } else {
                    ParamKind::Keyword { key }
                };
                params.push(ParamDecl {
                    name: binding,
                    name_span,
                    kind,
                    guard,
                    doc: None,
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
            let name_span = arg_name.as_ref().map(|_| self.span_from(tok.pos));
            let binder = if is_rest {
                BinderKind::RestArgument
            } else {
                BinderKind::Argument
            };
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
            self.declare_arg(arg_name.as_ref(), tok.pos, &mut names)?;
            let (guard, opt) = self.parse_binding_guard(name_mark.as_ref(), binder)?;
            let param_span = self.span_from(arg_start);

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
                name_span,
                kind,
                guard,
                doc: None,
                unused: unused_mark.is_some(),
                span: param_span,
            });
            if self.param_list_ended()? {
                break;
            }
        }

        let arg_docs = if let Some(ref sec) = doc_section {
            let docs = sec.check_args(&params, &|off| self.loc(off))?;
            if is_constructor {
                sec.check_returns(Some(VoidReason::Constructor), &|off| self.loc(off))?;
            }
            if self.keep_docs { docs } else { None }
        } else {
            None
        };

        if in_list {
            self.lexer.end_at_line_breaks();
        }
        let result_guard = if let Some(colon) = self.consume_punct("::")? {
            if is_constructor {
                return Err(self.syn_msg(colon.pos, "Cannot put a result guard on a constructor."));
            }
            let rg = self.parse_result_guard(in_list)?;
            if in_list {
                self.lexer.end_at_line_breaks();
            }
            Some(rg)
        } else {
            None
        };

        let result_kind = if is_constructor {
            Some(ResultKind::Constructor)
        } else {
            result_guard.as_ref().map(|rg| match rg {
                ResultGuard::Guard(_) => ResultKind::Guard,
                ResultGuard::Optional { .. } => ResultKind::Optional,
                ResultGuard::Void(_) => ResultKind::Void,
            })
        };
        let is_void_result = result_kind == Some(ResultKind::Void);
        if is_void_result && let Some(ref sec) = doc_section {
            sec.check_returns(Some(VoidReason::VoidResultGuard), &|off| self.loc(off))?;
        }

        let body_tok = self.lexer.next_token()?;

        // Push function scope (arguments + own name) and ReturnContext.
        self.return_uses.push(ReturnContext {
            used: false,
            result_kind,
        });
        self.decl_scopes.push_scope();
        for p in &params {
            if let Some(ref n) = p.name {
                self.decl_scopes.insert(n.clone(), DeclKind::Argument);
            }
        }
        // A helper function's name is the class's binding, declared once the
        // function is parsed, but it is in scope in the function's code too.
        let is_helper = self.member_start == Some(kw_pos);
        if binds_own_name || is_helper {
            let own_name = name
                .clone()
                .unwrap_or_else(|| FlanStringAtom::from("(anonymous)"));
            self.decl_scopes
                .insert_if_absent_in_current(own_name, DeclKind::Function);
        }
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
                binds_own_name,
                doc_text,
                doc_section,
                arg_docs,
                state: FnBodyState::Block {
                    open_brace_pos: body_tok.pos,
                    saved_line_mode,
                },
            });
            Ok(Step::Call(Task::BlockBody {
                closer: Some("}"),
                result_kind,
            }))
        } else if body_tok.is_punct("=>") {
            if is_void_result || is_constructor {
                self.nesting -= 1;
                self.return_uses.pop();
                self.decl_scopes.pop_scope();
                let msg = if is_constructor {
                    "Cannot use a `=>` in place of a constructor's block: write `{ <expression> }`."
                } else {
                    "Cannot give a result in this function."
                };
                return Err(self.syn_msg(body_tok.pos, msg));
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
                binds_own_name,
                doc_text,
                doc_section,
                arg_docs,
                state: FnBodyState::Arrow {
                    arrow_pos: body_tok.pos,
                    result_opt,
                },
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
            self.decl_scopes.pop_scope();
            Err(self.mismatch(&body_tok, "`{` or `=>`"))
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn resume_fn_body(
        &mut self,
        in_list: bool,
        kw_pos: usize,
        name: Option<FlanStringAtom>,
        name_span: Option<Span>,
        mut params: Vec<ParamDecl>,
        result_guard: Option<ResultGuard>,
        binds_own_name: bool,
        doc_text: Option<FlanStringAtom>,
        doc_section: Option<Box<DocSection>>,
        arg_docs: Option<Vec<Option<FlanStringAtom>>>,
        state: FnBodyState,
        ret: Ret,
    ) -> Result<Step, ParseError> {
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
            FnBodyState::Arrow {
                arrow_pos,
                result_opt,
            } => {
                let Ret::Expr(expr_pe) = ret else {
                    unreachable!();
                };
                let result_kind = self.return_uses.last().and_then(|ctx| ctx.result_kind);
                self.check_result_value(result_kind, &expr_pe.expr, arrow_pos)?;
                (expr_pe.expr, result_opt, None)
            }
        };
        self.nesting -= 1;
        let ret_ctx = self.return_uses.pop().expect("balanced return_uses");
        self.decl_scopes.pop_scope();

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

        if let Some(ref sec) = doc_section
            && !matches!(result_guard, Some(ResultGuard::Optional { .. }))
        {
            let void_reason = if open_brace_pos_opt.is_some() {
                if matches!(&body_expr, Expr::Block { result: None, .. })
                    && !ret_ctx.used
                    && !always_exits(&body_expr)
                {
                    Some(VoidReason::NoResult)
                } else {
                    None
                }
            } else if matches!(
                &body_expr,
                Expr::Void { .. }
                    | Expr::Block {
                        breaker: None,
                        result: None,
                        ..
                    }
            ) {
                Some(VoidReason::VoidBody)
            } else {
                None
            };
            sec.check_returns(void_reason, &|off| self.loc(off))?;
        }

        if ret_ctx.used {
            body_expr = return_block_of(body_expr);
        }

        if in_list {
            self.lexer.end_at_line_breaks();
        }

        let (doc, result_doc) = if let Some(raw) = doc_text {
            if let Some(arg_docs) = arg_docs {
                for (param, adoc) in params.iter_mut().zip(arg_docs) {
                    param.doc = adoc;
                }
            }
            match doc_section {
                None => (Some(raw), None),
                Some(sec) => (sec.prose().cloned(), sec.returns().cloned()),
            }
        } else {
            (None, None)
        };

        let span = self.span_from(kw_pos);
        let def = FnDef {
            name,
            name_span,
            params,
            result_guard,
            result_opt,
            doc,
            result_doc,
            unused: false,
            binds_own_name,
            body: Box::new(body_expr),
            span,
        };
        Ok(Step::Done(Ret::Primary(PrimaryResult {
            expr: Expr::Fn(Box::new(def)),
            prefix_op: None,
            bare_form: Some(("fn", kw_pos)),
        })))
    }

    /// Parses the `?` which may begin what follows the `::` of a guard, a
    /// function's result's or an expression's.
    pub(super) fn parse_guard_mark(
        &mut self,
        in_list: bool,
    ) -> Result<Option<FlanToken>, ParseError> {
        if in_list {
            self.lexer.end_at_line_breaks();
        }
        let mark = self.consume_punct("?")?;
        if mark.is_some() && in_list {
            self.lexer.end_at_line_breaks();
        }
        Ok(mark)
    }

    fn parse_result_guard(&mut self, in_list: bool) -> Result<ResultGuard, ParseError> {
        let mark = self.parse_guard_mark(in_list)?;
        let next = self.lexer.peek_token();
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

    fn arg_name_of(
        &mut self,
        token: &FlanToken,
        unused_mark: Option<&FlanToken>,
    ) -> Result<Option<FlanStringAtom>, ParseError> {
        if token.is_punct("-") {
            if let Some(m) = unused_mark {
                return Err(self.syn_msg(
                    m.pos,
                    "Cannot mark the placeholder argument `-` `unused`: it binds nothing.",
                ));
            }
            return Ok(None);
        }
        Ok(Some(self.name_from(token, true)?))
    }

    pub(super) fn name_ahead_else_none(&mut self) -> Result<Option<FlanStringAtom>, ParseError> {
        let mark = self.lexer.mark();
        let res = (|| -> Result<Option<FlanStringAtom>, ParseError> {
            let tok = self.lexer.next_token()?;
            if let FlanTokenKind::Word { .. } = tok.kind {
                return Ok(Some(FlanStringAtom::from(tok.text(self.src()))));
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

    fn try_keyword_param_decl(
        &mut self,
        tok: &FlanToken,
        unused_mark: Option<&FlanToken>,
        keys: &mut HashSet<FlanStringAtom>,
        names: &mut HashSet<FlanStringAtom>,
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
            let key = self.member_name_from_token(tok)?;
            self.declare_arg_key(&key, tok.pos, keys)?;
            Some(key)
        };

        let name_mark = self.consume_punct("?")?;
        let name_tok = self.lexer.next_token()?;
        let binding = if key.is_none() {
            Some(self.name_from(&name_tok, true)?)
        } else {
            self.arg_name_of(&name_tok, unused_mark)?
        };
        let key = match key {
            Some(key) => key,
            None => {
                let key = binding.clone().expect("shorthand has binding name");
                self.declare_arg_key(&key, tok.pos, keys)?;
                key
            }
        };
        self.declare_arg(binding.as_ref(), name_tok.pos, names)?;
        Ok(Some((key, binding, name_mark, name_tok.pos)))
    }

    /// Checks the name of a function or a class, just read, if it is that of a
    /// statement, or of a member of a class: the list, or the class's body, must
    /// not have declared it already, nor used it as a namespace where it is in
    /// scope.
    pub(super) fn check_statement_name(
        &self,
        first_pos: usize,
        name: &FlanStringAtom,
        name_pos: usize,
    ) -> Result<(), ParseError> {
        let is_member = self.member_start == Some(first_pos);
        if !(is_member || self.statement_start == Some(first_pos)) {
            return Ok(());
        }
        if self.decl_scopes.contains_in_current(name) {
            return Err(self.syn_msg(
                if is_member { first_pos } else { name_pos },
                format!("Cannot declare `{}` twice.", reference_text_of(name)),
            ));
        }
        let start = if is_member {
            self.class_scopes.last().map(|s| s.start)
        } else {
            self.run_starts.last().copied().flatten()
        };
        self.check_not_namespace(name, name_pos, start)
    }

    /// Adds the name of an argument declaration, just read, to those of the
    /// argument list, which must not have it already (`None` for a placeholder).
    fn declare_arg(
        &self,
        name: Option<&FlanStringAtom>,
        pos: usize,
        names: &mut HashSet<FlanStringAtom>,
    ) -> Result<(), ParseError> {
        let Some(name) = name else {
            return Ok(());
        };
        self.check_not_block_name(name, pos)?;
        if !names.insert(name.clone()) {
            return Err(self.syn_msg(
                pos,
                format!("Cannot declare `{}` twice.", reference_text_of(name)),
            ));
        }
        Ok(())
    }

    /// Adds the keyword of an argument declaration, just read, to those of the
    /// argument list, which must not have it already.
    fn declare_arg_key(
        &self,
        key: &FlanStringAtom,
        pos: usize,
        keys: &mut HashSet<FlanStringAtom>,
    ) -> Result<(), ParseError> {
        if !keys.insert(key.clone()) {
            return Err(self.syn_msg(
                pos,
                format!(
                    "Cannot declare the keyword argument `{}` twice.",
                    content_of_string(key)
                ),
            ));
        }
        Ok(())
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
        let peek = self.lexer.peek_token();
        let _ = self.after_comma(&after, peek, ")")?;
        Ok(false)
    }
}

/// The block which the body of a function (or a static block) is in where it uses `return`: one which
/// binds the breaker that `return` calls, with the body as its result.
pub(super) fn return_block_of(body: Expr) -> Expr {
    let span = body.span().clone();
    Expr::Block {
        breaker: Some(FlanStringAtom::from("break return")),
        statements: Vec::new(),
        result: Some(BlockResult {
            optional: true,
            expr: Box::new(body),
            span: span.clone(),
        }),
        span,
    }
}

/// Returns whether `root` plainly throws without completing normally, matching
/// the JS reference's `LanguageParser.#alwaysExits` (iterative, zero recursion).
fn always_exits(root: &Expr) -> bool {
    enum Frame<'a> {
        /// Remaining children (in reverse order) for an unnamed block; short-circuits on `true`.
        Any(Vec<&'a Expr>),
        /// Second operand of a conjunction; evaluated only if the first returned `true`.
        And(&'a Expr),
        /// After evaluating `try`'s `finally`: if `true`, whole `try` exits; else check `body` (& `handler`).
        TryAfterFinally {
            body: &'a Expr,
            handler: Option<&'a Expr>,
        },
    }

    let mut frames: Vec<Frame<'_>> = Vec::new();
    let mut cur: Option<&Expr> = Some(root);
    let mut val = false;

    loop {
        if let Some(expr) = cur.take() {
            match expr {
                Expr::Throw(_) => val = true,
                Expr::Block {
                    breaker: None,
                    statements,
                    result,
                    ..
                } => {
                    let mut children: Vec<&Expr> = Vec::new();
                    for stmt in statements {
                        match stmt {
                            Statement::Const(c) => children.push(&c.value),
                            Statement::Let(l) => {
                                if let Some(ref v) = l.value {
                                    children.push(v);
                                }
                            }
                            Statement::Assign(a) if a.op.is_none() => children.push(&a.value),
                            Statement::Expr(e) => children.push(e),
                            Statement::Class(c) => children.push(&c.superclass),
                            Statement::Fn(_) | Statement::Assign(_) => {}
                        }
                    }
                    if let Some(r) = result {
                        children.push(&r.expr);
                    }
                    if children.is_empty() {
                        val = false;
                    } else {
                        children.reverse();
                        let first = children.pop().expect("non-empty");
                        if !children.is_empty() {
                            frames.push(Frame::Any(children));
                        }
                        cur = Some(first);
                        continue;
                    }
                }
                Expr::If {
                    then_branch,
                    else_branch: Some(else_branch),
                    ..
                } => {
                    frames.push(Frame::And(else_branch));
                    cur = Some(then_branch);
                    continue;
                }
                Expr::Try(t) => {
                    if let Some(ref fin) = t.finally_block {
                        frames.push(Frame::TryAfterFinally {
                            body: &t.body,
                            handler: t.handler.as_ref(),
                        });
                        cur = Some(fin);
                        continue;
                    }
                    if let Some(ref handler) = t.handler {
                        frames.push(Frame::And(handler));
                    }
                    cur = Some(&t.body);
                    continue;
                }
                _ => val = false,
            }
        }

        match frames.pop() {
            None => return val,
            Some(Frame::Any(mut rest)) => {
                if !val && let Some(next) = rest.pop() {
                    if !rest.is_empty() {
                        frames.push(Frame::Any(rest));
                    }
                    cur = Some(next);
                }
            }
            Some(Frame::And(rhs)) => {
                if val {
                    cur = Some(rhs);
                }
            }
            Some(Frame::TryAfterFinally { body, handler }) => {
                if !val {
                    if let Some(h) = handler {
                        frames.push(Frame::And(h));
                    }
                    cur = Some(body);
                }
            }
        }
    }
}
