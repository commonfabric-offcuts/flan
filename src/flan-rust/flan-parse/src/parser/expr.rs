//! Expression, operator precedence, ternary, postfix, call-argument, and
//! primary-expression parsing for [`Parser`].

use std::collections::HashSet;

use flan_ast::{
    BinaryOp, CallArg, Expr, KeywordArg, KeywordArgValue, RecordKey, TemplateExpr, TemplateHole,
    UnaryOp,
};
use flan_data_model::{FabricInt, Value};
use flan_fval1::SyntaxError;
use flan_fval1::internal::word_form_ahead;
use flan_util::{Span, Wtf8String, content_of_wtf8, visible_of};

use crate::lexer::{FlanToken, FlanTokenKind, LineModeState, TemplateHoleStart, TemplateState};

use super::{
    ArgPending, BinaryOpInfo, CallKind, GivenPrimary, IfState, OpCluster, ParseError, ParseFrame,
    ParsedExpr, ParsedOperand, Parser, PostfixPending, PrimaryResult, Ret, Step, Task,
    ValuePosition,
};

impl<'a> Parser<'a> {
    pub(super) fn resume_prefix(
        &mut self,
        ops: Vec<FlanToken>,
        ret: Ret,
    ) -> Result<Step, ParseError> {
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

    #[allow(clippy::too_many_arguments)]
    pub(super) fn resume_if(
        &mut self,
        in_list: bool,
        first_pos: usize,
        kw_pos: usize,
        mut branches: Vec<(usize, Expr, Expr)>,
        state: IfState,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        match state {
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
        }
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

    #[allow(clippy::too_many_arguments)]
    pub(super) fn resume_conditional_then(
        &mut self,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        test_start: usize,
        test: Box<Expr>,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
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
            test,
            then_branch: Box::new(then_pe.expr),
        });
        Ok(Step::Call(Task::Expr {
            in_list,
            closer,
            comma_ends,
            given: None,
        }))
    }

    pub(super) fn resume_conditional_else(
        &mut self,
        test_start: usize,
        test: Box<Expr>,
        then_branch: Box<Expr>,
        ret: Ret,
    ) -> Result<Step, ParseError> {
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

    pub(super) fn resume_expr_first(
        &mut self,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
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
            OpCluster::Arithmetic | OpCluster::Bitwise | OpCluster::Coercion => self.step_leveled(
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
            test: Box::new(expr),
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
                let tok = self.lexer.next_past_template()?;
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

    #[allow(clippy::too_many_arguments)]
    pub(super) fn continue_postfix(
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
                    let method = slice_method_of(&sep);
                    if self.lexer.peek_token()?.is_punct("]") {
                        let s = sep.text(self.src());
                        return Err(self.syn_msg(
                            sep.pos,
                            format!(
                                "A slice needs a start, an end, or both; `x[{s}]` would be `x` itself."
                            ),
                        ));
                    }
                    let zero = Expr::Literal {
                        value: Value::Int(FabricInt::from(0)),
                        span: Span::default(),
                    };
                    stack.push(ParseFrame::OperandPostfix {
                        in_list,
                        closer,
                        comma_ends,
                        start,
                        signed,
                        node,
                        pending: PostfixPending::SliceEnd {
                            method,
                            start_expr: Box::new(zero),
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
                if let Some(open) = self.consume_punct("(")? {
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
                            args_open_pos: open.pos,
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
                        args_open_pos: token.pos,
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

    #[allow(clippy::too_many_arguments)]
    pub(super) fn resume_postfix(
        &mut self,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        start: usize,
        signed: bool,
        node: Expr,
        pending: PostfixPending,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        match pending {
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
                    let method = slice_method_of(&after);
                    if self.lexer.peek_token()?.is_punct("]") {
                        self.lexer.next_token()?;
                        let span = self.span_from(start);
                        let arg_span = key_pe.expr.span().clone();
                        let new_node = Expr::MethodCall {
                            target: Box::new(node),
                            name: Wtf8String::from(method),
                            name_span: span.clone(),
                            args: vec![CallArg::Positional {
                                expr: Box::new(key_pe.expr),
                                span: arg_span,
                            }],
                            args_span: span.clone(),
                            span,
                        };
                        return self.continue_postfix(
                            in_list, closer, comma_ends, start, signed, new_node, None, None, stack,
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
                            method,
                            start_expr: Box::new(key_pe.expr),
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
            PostfixPending::SliceEnd { method, start_expr } => {
                let Ret::Expr(end_pe) = ret else {
                    unreachable!();
                };
                self.expect_punct("]", None)?;
                let span = self.span_from(start);
                let start_span = start_expr.span().clone();
                let end_span = end_pe.expr.span().clone();
                let new_node = Expr::MethodCall {
                    target: Box::new(node),
                    name: Wtf8String::from(method),
                    name_span: span.clone(),
                    args: vec![
                        CallArg::Positional {
                            expr: start_expr,
                            span: start_span,
                        },
                        CallArg::Positional {
                            expr: Box::new(end_pe.expr),
                            span: end_span,
                        },
                    ],
                    args_span: span.clone(),
                    span,
                };
                self.continue_postfix(
                    in_list, closer, comma_ends, start, signed, new_node, None, None, stack,
                )
            }
            PostfixPending::CallArgs {
                call_kind,
                args_open_pos,
            } => {
                let Ret::ArgList(args) = ret else {
                    unreachable!();
                };
                let args_span = self.span_from(args_open_pos);
                let span = self.span_from(start);
                let new_node = match call_kind {
                    CallKind::Call => Expr::Call {
                        target: Box::new(node),
                        args,
                        args_span,
                        span,
                    },
                    CallKind::Method { name, name_span } => Expr::MethodCall {
                        target: Box::new(node),
                        name,
                        name_span,
                        args,
                        args_span,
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
        }
    }

    // -----------------------------------------------------------------------
    // Unified argument lists (`LanguageParser.#parseArgs`)
    // -----------------------------------------------------------------------

    pub(super) fn start_next_arg(
        &mut self,
        closer: &'static str,
        mut args: Vec<CallArg>,
        mut seen_keys: Option<HashSet<Wtf8String>>,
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
            if let Some(ref mut seen) = seen_keys
                && !seen.insert(name.clone())
            {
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
                    expr: Box::new(var_ref),
                    span: self.span_from(q.pos),
                }
            } else {
                KeywordArgValue::Expr(Box::new(var_ref))
            };
            let arg_span = self.span_from(arg_start);
            args.push(CallArg::Keyword(Box::new(KeywordArg {
                key: RecordKey::Static(name),
                key_span,
                value,
                span: arg_span,
            })));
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
        args: Vec<CallArg>,
        seen_keys: Option<HashSet<Wtf8String>>,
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

    #[allow(clippy::too_many_arguments)]
    pub(super) fn resume_arg_list(
        &mut self,
        closer: &'static str,
        mut args: Vec<CallArg>,
        mut seen_keys: Option<HashSet<Wtf8String>>,
        mut had_keyword: bool,
        pending: ArgPending,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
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
                let span = self.span_from(arg_start);
                args.push(CallArg::Positional {
                    expr: Box::new(arg_pe.expr),
                    span,
                });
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
                let span = self.span_from(mark_pos);
                args.push(CallArg::OptionalPositional {
                    expr: Box::new(arg_pe.expr),
                    span,
                });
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
                let span = self.span_from(spread_pos);
                args.push(CallArg::Spread {
                    expr: Box::new(arg_pe.expr),
                    span,
                });
            }
            ArgPending::KeywordSpread { spread_pos } => {
                let Ret::Expr(arg_pe) = ret else {
                    unreachable!();
                };
                had_keyword = true;
                let span = self.span_from(spread_pos);
                args.push(CallArg::KeywordSpread {
                    expr: Box::new(arg_pe.expr),
                    span,
                });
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
                    && let Some(ref mut seen) = seen_keys
                    && !seen.insert(k.clone())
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
                        expr: Box::new(val_pe.expr),
                        span: self.span_from(opt_pos),
                    }
                } else {
                    KeywordArgValue::Expr(Box::new(val_pe.expr))
                };
                args.push(CallArg::Keyword(Box::new(KeywordArg {
                    key,
                    key_span,
                    value,
                    span: arg_span,
                })));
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

    fn after_arg(
        &mut self,
        closer: &'static str,
        args: Vec<CallArg>,
        seen_keys: Option<HashSet<Wtf8String>>,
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

    pub(super) fn check_not_bare(
        &self,
        bare: Option<(&'static str, usize)>,
    ) -> Result<(), ParseError> {
        if let Some((word, pos)) = bare {
            return Err(self.form_not_operand(word, pos));
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn step_void_wrangler(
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
    pub(super) fn step_logical(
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
    pub(super) fn step_leveled(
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

    pub(super) fn skip_to_operand(&mut self, in_list: bool) -> Result<(), ParseError> {
        if in_list {
            self.lexer.end_at_line_breaks();
        }
        self.lexer.skip_to_token()?;
        Ok(())
    }

    // -----------------------------------------------------------------------
    // Primary expressions (`LanguageParser.#primaryFrom`)
    // -----------------------------------------------------------------------

    pub(super) fn start_primary(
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
            FlanTokenKind::TemplateOpen(opener) => {
                if opener.empty {
                    self.lexer.mark_operand_end();
                    let span = self.span_from(token.pos);
                    return Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
                        Expr::Template(Box::new(TemplateExpr {
                            pieces: vec![Wtf8String::empty()],
                            holes: Vec::new(),
                            span,
                        })),
                    ))));
                }
                let state = TemplateState::new(*opener);
                return self.advance_template(token.pos, state, Vec::new(), Vec::new(), stack);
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
                        return self.start_named_block(token.pos, in_list, stack);
                    }
                    "breaker" => {
                        return self.parse_breaker(token.pos);
                    }
                    "while" => {
                        return self.start_while(token.pos, in_list, stack);
                    }
                    "fn" => {
                        return self.start_fn(token.pos, in_list, closer, comma_ends, stack);
                    }
                    "break" | "continue" => {
                        return self.start_loop_break(&token, in_list, closer, comma_ends, stack);
                    }
                    "return" => {
                        return self.start_return(token.pos, in_list, closer, comma_ends, stack);
                    }
                    "try" => {
                        return self.start_try(token.pos, in_list, stack);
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
                        return self.start_new(token.pos, token.end, stack);
                    }
                    "import" => {
                        return Err(self.syn_msg(
                            token.pos,
                            "Cannot use `import` except at the top of a program, before its other statements.",
                        ));
                    }
                    "this" => {
                        if !self.this_allowed {
                            return Err(self
                                .syn_msg(token.pos, "Cannot use `this` outside a class's code."));
                        }
                        return Ok(Step::Done(Ret::Primary(PrimaryResult::plain(Expr::Var {
                            name: Wtf8String::from("this"),
                            span: self.span_of(token.pos, token.end),
                        }))));
                    }
                    "super" => {
                        return self.start_super(&token, stack);
                    }
                    "class" => {
                        let peek = self.lexer.peek_token()?;
                        if peek.is_punct(".") || peek.is_punct("(") {
                            return self.start_class_side_ref(&token, stack);
                        }
                        return self.start_class(&token, stack);
                    }
                    "final" => {
                        return self.start_class(&token, stack);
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
    // Construction (`new <class>(<args>)`, `LanguageParser.#parseNewRest`)
    // -----------------------------------------------------------------------

    fn start_new(
        &mut self,
        kw_pos: usize,
        kw_end: usize,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let token = self.lexer.next_token()?;
        let target = if matches!(token.kind, FlanTokenKind::Word { .. }) {
            let word = token.text(self.src());
            if flan_util::is_identifier(word)
                && !super::is_reserved_word(word)
                && self.consume_format_prefix(&token)?.is_none()
            {
                let name = self.name_from(&token, false)?;
                self.reference_of(name, token.pos)?.expr
            } else {
                return Err(self.syn_msg(
                    kw_pos,
                    "A `new` must be followed by a class, as a name or in parentheses, and its arguments: `new <class>(<args>)`.",
                ));
            }
        } else if token.is_punct("#") && word_form_ahead(self.lexer.inner(), "ident") {
            let name = self.parse_ident_form_rest()?;
            self.reference_of(name, token.pos)?.expr
        } else if token.is_punct("(") {
            stack.push(ParseFrame::NewTarget {
                kw_pos,
                kw_end,
                open_paren_pos: token.pos,
            });
            return Ok(Step::Call(Task::Expr {
                in_list: false,
                closer: Some(")"),
                comma_ends: false,
                given: None,
            }));
        } else {
            return Err(self.syn_msg(
                kw_pos,
                "A `new` must be followed by a class, as a name or in parentheses, and its arguments: `new <class>(<args>)`.",
            ));
        };

        self.start_new_args(kw_pos, kw_end, target, stack)
    }

    pub(super) fn resume_new_target(
        &mut self,
        kw_pos: usize,
        kw_end: usize,
        open_paren_pos: usize,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let Ret::Expr(inner) = ret else {
            unreachable!();
        };
        self.expect_punct(")", None)?;
        self.lexer.resume_at_line_breaks(open_paren_pos);
        self.start_new_args(kw_pos, kw_end, inner.expr, stack)
    }

    fn start_new_args(
        &mut self,
        kw_pos: usize,
        kw_end: usize,
        target: Expr,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let Some(open) = self.consume_punct("(")? else {
            let next = self.lexer.peek_token()?;
            let msg = if next.is_punct(".") || next.is_punct("[") {
                "A `new`'s class must be a name or be in parentheses: write `new (<class>)(<args>)`."
            } else {
                "A `new` must give its class's arguments in parentheses, even none: `new <class>(<args>)`."
            };
            return Err(self.syn_msg(kw_pos, msg));
        };
        stack.push(ParseFrame::NewArgs {
            kw_pos,
            kw_end,
            open_pos: open.pos,
            target: Box::new(target),
        });
        Ok(Step::Call(Task::ArgList { closer: ")" }))
    }

    pub(super) fn resume_new_args(
        &mut self,
        kw_pos: usize,
        kw_end: usize,
        open_pos: usize,
        target: Box<Expr>,
        ret: Ret,
    ) -> Result<Step, ParseError> {
        let Ret::ArgList(args) = ret else {
            unreachable!();
        };
        let args_span = self.span_from(open_pos);
        let span = self.span_from(kw_pos);
        let name_span = self.span_of(kw_pos, kw_end);
        Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
            Expr::MethodCall {
                target,
                name: Wtf8String::from("op new"),
                name_span,
                args,
                args_span,
                span,
            },
        ))))
    }

    // -----------------------------------------------------------------------
    // `super(...)`, `super.<name>`, `super.<name>(...)` (`#parseSuperRest`)
    // -----------------------------------------------------------------------

    fn start_super(
        &mut self,
        keyword: &FlanToken,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if !self.in_class {
            return Err(self.syn_msg(keyword.pos, "Cannot use `super` outside a class's body."));
        }
        if !self.this_allowed {
            return Err(self.syn_msg(
                keyword.pos,
                "Cannot use `super` except in a class's constructor, methods, helper functions, and static members.",
            ));
        }

        if self.consume_punct("(")?.is_some() {
            if self.lexer.peek_token()?.is_punct("*") {
                return Err(self.syn_msg(
                    keyword.pos,
                    "Cannot apply a message to `super`: name its method, as `super.<name>(...)`.",
                ));
            }
            stack.push(ParseFrame::SuperConstructArgs {
                kw_pos: keyword.pos,
            });
            return Ok(Step::Call(Task::ArgList { closer: ")" }));
        }

        if self.consume_punct(".")?.is_none() {
            return Err(self.syn_msg(
                keyword.pos,
                "Cannot use `super` except as `super(...)` or `super.<name>`.",
            ));
        }

        let (name, name_span) = self.parse_member_name()?;
        if let Some(open) = self.consume_punct("(")? {
            let peek_arg = self.lexer.peek_token()?;
            if peek_arg.is_punct("*") {
                return Err(self.syn_msg(
                    peek_arg.pos,
                    "Cannot apply a message in a method call: to apply one to the value of a getter, write `(<target>.<name>)(*<message>)`.",
                ));
            }
            stack.push(ParseFrame::SuperMethodArgs {
                kw_pos: keyword.pos,
                kw_end: keyword.end,
                name,
                name_span,
                open_pos: open.pos,
            });
            return Ok(Step::Call(Task::ArgList { closer: ")" }));
        }

        if is_assignment_operator(&self.lexer.peek_token()?) {
            return Err(self.syn_msg(
                keyword.pos,
                format!(
                    "Cannot assign to `super.{}`.",
                    flan_util::name_text_of_wtf8(&name)
                ),
            ));
        }

        let super_span = self.span_of(keyword.pos, keyword.end);
        let span = self.span_from(keyword.pos);
        Ok(Step::Done(Ret::Primary(PrimaryResult::plain(Expr::Get {
            target: Box::new(Expr::Super { span: super_span }),
            name,
            name_span,
            span,
        }))))
    }

    pub(super) fn resume_super_construct(
        &mut self,
        kw_pos: usize,
        ret: Ret,
    ) -> Result<Step, ParseError> {
        let Ret::ArgList(args) = ret else {
            unreachable!();
        };
        let span = self.span_from(kw_pos);
        Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
            Expr::SuperConstruct { args, span },
        ))))
    }

    pub(super) fn resume_super_method(
        &mut self,
        kw_pos: usize,
        kw_end: usize,
        name: Wtf8String,
        name_span: Span,
        open_pos: usize,
        ret: Ret,
    ) -> Result<Step, ParseError> {
        let Ret::ArgList(args) = ret else {
            unreachable!();
        };
        let super_span = self.span_of(kw_pos, kw_end);
        let args_span = self.span_from(open_pos);
        let span = self.span_from(kw_pos);
        Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
            Expr::MethodCall {
                target: Box::new(Expr::Super { span: super_span }),
                name,
                name_span,
                args,
                args_span,
                span,
            },
        ))))
    }

    // -----------------------------------------------------------------------
    // `class.<name>`, `class.<name>(...)`, `class(*<message>)` (`#parseSideRefRest`)
    // -----------------------------------------------------------------------

    fn start_class_side_ref(
        &mut self,
        keyword: &FlanToken,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        if !self.in_class {
            return Err(self.syn_msg(
                keyword.pos,
                "Cannot use `class.<name>` outside a class's body.",
            ));
        }

        let next = self.lexer.next_token()?;
        if next.is_punct("(") {
            let star = self.lexer.peek_token()?;
            if !star.is_punct("*") {
                return Err(self.mismatch(&star, "`*`"));
            }
            let star_tok = self.lexer.next_token()?;
            stack.push(ParseFrame::ClassSideApplyMessage {
                kw_pos: keyword.pos,
                kw_end: keyword.end,
                star_pos: star_tok.pos,
            });
            return Ok(Step::Call(Task::Expr {
                in_list: false,
                closer: Some(")"),
                comma_ends: true,
                given: None,
            }));
        }

        let (name, name_span) = self.parse_member_name()?;
        if let Some(open) = self.consume_punct("(")? {
            let peek_arg = self.lexer.peek_token()?;
            if peek_arg.is_punct("*") {
                return Err(self.syn_msg(
                    peek_arg.pos,
                    "Cannot apply a message in a method call: to apply one to the value of a getter, write `(<target>.<name>)(*<message>)`.",
                ));
            }
            stack.push(ParseFrame::ClassSideMethodArgs {
                kw_pos: keyword.pos,
                kw_end: keyword.end,
                name,
                name_span,
                open_pos: open.pos,
            });
            return Ok(Step::Call(Task::ArgList { closer: ")" }));
        }

        if is_assignment_operator(&self.lexer.peek_token()?) {
            return Err(self.syn_msg(
                keyword.pos,
                format!(
                    "Cannot assign to `class.{}`.",
                    flan_util::name_text_of_wtf8(&name)
                ),
            ));
        }

        let class_span = self.span_of(keyword.pos, keyword.end);
        let span = self.span_from(keyword.pos);
        Ok(Step::Done(Ret::Primary(PrimaryResult::plain(Expr::Get {
            target: Box::new(Expr::Var {
                name: Wtf8String::from("class"),
                span: class_span,
            }),
            name,
            name_span,
            span,
        }))))
    }

    pub(super) fn resume_class_side_apply(
        &mut self,
        kw_pos: usize,
        kw_end: usize,
        star_pos: usize,
        ret: Ret,
    ) -> Result<Step, ParseError> {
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
        let class_span = self.span_of(kw_pos, kw_end);
        let span = self.span_from(kw_pos);
        Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
            Expr::ApplyMessage {
                target: Box::new(Expr::Var {
                    name: Wtf8String::from("class"),
                    span: class_span,
                }),
                message: Box::new(msg_pe.expr),
                span,
            },
        ))))
    }

    pub(super) fn resume_class_side_method(
        &mut self,
        kw_pos: usize,
        kw_end: usize,
        name: Wtf8String,
        name_span: Span,
        open_pos: usize,
        ret: Ret,
    ) -> Result<Step, ParseError> {
        let Ret::ArgList(args) = ret else {
            unreachable!();
        };
        let class_span = self.span_of(kw_pos, kw_end);
        let args_span = self.span_from(open_pos);
        let span = self.span_from(kw_pos);
        Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
            Expr::MethodCall {
                target: Box::new(Expr::Var {
                    name: Wtf8String::from("class"),
                    span: class_span,
                }),
                name,
                name_span,
                args,
                args_span,
                span,
            },
        ))))
    }

    // -----------------------------------------------------------------------
    // Templates (`LanguageParser.#parseTemplateRest` + `#parseTemplateHole`)
    // -----------------------------------------------------------------------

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
            let wtf8_pieces = pieces.into_iter().map(Wtf8String::from).collect();
            return Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
                Expr::Template(Box::new(TemplateExpr {
                    pieces: wtf8_pieces,
                    holes,
                    span,
                })),
            ))));
        }

        let current_hole = piece
            .hole
            .expect("template piece ends with either close or hole");
        let saved_line_mode = self.lexer.suspend_line_mode();
        stack.push(ParseFrame::Template {
            start_pos,
            state,
            pieces,
            holes,
            current_hole,
            saved_line_mode,
        });
        Ok(Step::Call(Task::ArgList { closer: "}" }))
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn resume_template(
        &mut self,
        start_pos: usize,
        state: TemplateState,
        pieces: Vec<String>,
        mut holes: Vec<TemplateHole>,
        current_hole: TemplateHoleStart,
        saved_line_mode: LineModeState,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let Ret::ArgList(args) = ret else {
            unreachable!();
        };
        self.lexer.unsuspend_line_mode(saved_line_mode);

        let hole_span = self.span_from(current_hole.start);
        let mut iter = args.into_iter();
        let (value, optional, value_span) = match iter.next() {
            None | Some(CallArg::Keyword(_) | CallArg::KeywordSpread { .. }) => {
                return Err(self.syn_msg(
                    current_hole.start,
                    "A template hole must begin with its value.",
                ));
            }
            Some(CallArg::Spread { span, .. }) => {
                let msg = "Cannot use a spread as a template hole's value.";
                return Err(match span.start {
                    Some(cp) => self.syn_msg_cp(cp, msg),
                    None => self.syn_msg(current_hole.start, msg),
                });
            }
            Some(CallArg::Positional { expr, .. }) => {
                let sp = expr.span().clone();
                (expr, false, sp)
            }
            Some(CallArg::OptionalPositional { expr, span }) => (expr, true, span),
        };

        let mut keywords = Vec::new();
        for arg in iter {
            match arg {
                CallArg::Keyword(_) | CallArg::KeywordSpread { .. } => keywords.push(arg),
                CallArg::Positional { .. }
                | CallArg::OptionalPositional { .. }
                | CallArg::Spread { .. } => {
                    return Err(self.syn_msg(
                        current_hole.start,
                        "A template hole holds one value, then any keyword arguments.",
                    ));
                }
            }
        }

        holes.push(TemplateHole {
            name: current_hole.name.map(Wtf8String::from),
            value,
            optional,
            value_span,
            keywords,
            span: hole_span,
        });

        self.advance_template(start_pos, state, pieces, holes, stack)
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

pub(super) fn binary_op_info(op: &str) -> Option<BinaryOpInfo> {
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

pub(super) fn str_to_binary_op(op: &str) -> Option<BinaryOp> {
    match op {
        "+" => Some(BinaryOp::Add),
        "-" => Some(BinaryOp::Sub),
        "*" => Some(BinaryOp::Mul),
        "/" => Some(BinaryOp::Div),
        "%" => Some(BinaryOp::Rem),
        "**" => Some(BinaryOp::Pow),
        "&" => Some(BinaryOp::BitAnd),
        "|" => Some(BinaryOp::BitOr),
        "^" => Some(BinaryOp::BitXor),
        "<<" => Some(BinaryOp::Shl),
        ">>" => Some(BinaryOp::Shr),
        "as" => Some(BinaryOp::As),
        "instanceof" => Some(BinaryOp::InstanceOf),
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

pub(super) fn is_binary_operator(token: &FlanToken, src: &str) -> bool {
    match token.kind {
        FlanTokenKind::Punct(p) => binary_op_info(p).is_some(),
        FlanTokenKind::Word { .. } => matches!(token.text(src), "as" | "instanceof"),
        _ => false,
    }
}

pub(super) fn is_assignment_operator(token: &FlanToken) -> bool {
    matches!(
        token.kind,
        FlanTokenKind::Punct(
            "=" | "+=" | "-=" | "*=" | "/=" | "%=" | "**=" | "<<=" | ">>=" | "&=" | "^=" | "|="
        )
    )
}

pub(super) fn is_slice_token(token: &FlanToken) -> bool {
    matches!(token.kind, FlanTokenKind::Punct(".." | "..!"))
}

fn slice_method_of(token: &FlanToken) -> &'static str {
    if token.is_punct("..!") {
        "op [..!]"
    } else {
        "op [..]"
    }
}

pub(super) fn is_signed_start(token: &FlanToken, src: &str) -> bool {
    match token.kind {
        FlanTokenKind::Punct("!" | "~" | "+" | "-") => true,
        FlanTokenKind::Number(_) => token.text(src).starts_with(['+', '-']),
        _ => false,
    }
}

pub(super) fn starts_operand(token: &FlanToken, src: &str) -> bool {
    match token.kind {
        FlanTokenKind::End => false,
        FlanTokenKind::Punct(p) => matches!(p, "(" | "[" | "{" | "#" | "!" | "~" | "+" | "-"),
        FlanTokenKind::Word { .. } => !matches!(token.text(src), "as" | "instanceof"),
        _ => true,
    }
}

pub(super) fn begins_expression_at(token: &FlanToken, pos: ValuePosition) -> bool {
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

pub(super) fn expression_ends(closer: &str, comma_ends: bool) -> String {
    if comma_ends {
        format!("`,` or `{closer}`")
    } else {
        format!("`{closer}`")
    }
}
