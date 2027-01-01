//! Expression, operator precedence, ternary, postfix, call-argument, and
//! primary-expression parsing for [`Parser`].

use flan_ast::{
    BinaryOp, CLASS_NAME, CallArg, CheckGuard, Expr, KeywordArg, KeywordArgValue, RecordKey,
    THIS_NAME, TemplateExpr, TemplateHole, UnaryOp,
};
use flan_data_model::{FabricInt, Value};
use flan_fval1::SyntaxError;
use flan_fval1::internal::word_form_ahead;
use flan_util::{FlanStringAtom, Span, visible_of};

use crate::lexer::{
    FlanToken, FlanTokenKind, LineModeState, OpenDelimiters, TemplateHoleStart, TemplateState,
};

use super::args::{ArgRules, KeywordForm, PositionalKind};
use super::{
    ArgPending, BinaryOpInfo, CallKind, GivenPrimary, IfState, OpCluster, ParseError, ParseFrame,
    ParsedExpr, ParsedOperand, Parser, PostfixPending, PrimaryResult, Ret, Step, Task,
    ValuePosition,
};

/// What begins the class which a `new` or an `extends` is of (see
/// [`Parser::start_class_operand`]).
pub(super) enum ClassOperandStart {
    /// A name, which is all of it.
    Name(Expr),
    /// The `(` of an expression in parentheses, [`CLASS_IN_PARENS`].
    Paren { open_pos: usize },
    /// Neither, so it's an error.
    Neither,
}

/// The expression of a class in parentheses.
pub(super) const CLASS_IN_PARENS: Task = Task::Expr {
    in_list: false,
    closer: Some(")"),
    comma_ends: false,
    given: None,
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
            IfState::Test => {
                let Ret::Expr(test_pe) = ret else {
                    unreachable!();
                };
                self.expect_punct(")", None)?;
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
                    result_kind: None,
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
                let next = self.lexer.peek_token();
                if !next.is_word(self.src(), "else") {
                    return Ok(Step::Done(Ret::Primary(
                        self.finish_if(first_pos, branches, None),
                    )));
                }
                self.lexer.next_token()?; // consume `else`
                let after_else = self.lexer.next_token()?;
                if after_else.is_word(self.src(), "if") {
                    self.expect_punct("(", None)?;
                    stack.push(ParseFrame::If {
                        in_list,
                        first_pos,
                        kw_pos: after_else.pos,
                        branches,
                        state: IfState::Test,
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
                        result_kind: None,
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
                Some(op),
                first.prefix_op,
                stack,
            ),
            OpCluster::GuardCheck => {
                let in_conditional = matches!(
                    stack.last(),
                    Some(ParseFrame::ConditionalThen { .. } | ParseFrame::ConditionalElse { .. })
                );
                self.parse_guard_check_rest(first, in_list, closer, comma_ends, in_conditional)
            }
        }
    }

    /// Parses the rest of a guard check, `<operand> :: <guard>`, from its `::`.
    /// Nothing more of the expression may follow the guard. The operand may
    /// have an operator of its own only in parentheses, and the guard check may
    /// not be a part of a conditional (`in_conditional`).
    fn parse_guard_check_rest(
        &mut self,
        first: ParsedOperand,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        in_conditional: bool,
    ) -> Result<Step, ParseError> {
        let tok = self.lexer.next_token()?;
        if let Some(before) = first.prefix_op.or(in_conditional.then_some("?")) {
            return Err(self.mixed_operators(before, "::", tok.pos));
        }

        let mark = self.parse_guard_mark(in_list)?;
        let word = self.lexer.peek_token();
        if word.is_word(self.src(), "void") {
            return Err(self.syn_msg(word.pos, "Cannot use `void` as the guard of an expression."));
        }
        let guard = CheckGuard {
            guard: self.parse_guard_name()?,
            opt_span: mark.map(|m| self.span_from(m.pos)),
        };
        let expr = Expr::GuardCheck {
            expr: Box::new(first.expr),
            guard,
            span: self.span_from(first.start),
        };

        if in_list {
            self.lexer.end_at_line_breaks();
        }
        let next = self.lexer.peek_token();
        if next.kind == FlanTokenKind::End {
            if let Some(c) = closer
                && !in_list
            {
                return Err(self.mismatch(&next, &expression_ends(c, comma_ends)));
            }
        } else if next.is_punct("?") || is_binary_operator(&next, self.src()) {
            return Err(self.mixed_operators("::", next.text(self.src()), next.pos));
        } else if !ends_expression(&next, in_list, closer, comma_ends) {
            return Err(self.after_operand_error(
                &next,
                in_list,
                closer,
                comma_ends,
                in_list && self.statement_nesting == Some(self.nesting),
                false,
            ));
        }

        Ok(Step::Done(Ret::Expr(ParsedExpr {
            expr,
            bare_form: None,
        })))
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
        let first = self.lexer.peek_token();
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

    /// Returns whether a `:` follows, outside any delimiters, before what ends
    /// the expression (`LanguageParser.#colonAhead`). If the text ends inside a
    /// delimiter, that is taken as a `:` to come, which leaves the error to the
    /// parse proper.
    fn colon_ahead(&mut self, comma_ends: bool) -> Result<bool, ParseError> {
        let mark = self.lexer.mark();
        let res = (|| -> Result<bool, SyntaxError> {
            let mut open = OpenDelimiters::default();
            loop {
                let Some(tok) = self.lexer.next_past_template()? else {
                    return Ok(true);
                };
                if tok.kind == FlanTokenKind::End {
                    return Ok(open.is_any_open());
                } else if !open.is_any_open() {
                    if tok.is_punct(":") {
                        return Ok(true);
                    } else if tok.is_closer()
                        || tok.is_punct(";")
                        || (comma_ends && tok.is_punct(","))
                    {
                        return Ok(false);
                    }
                }
                if !open.take(&tok) {
                    return Ok(true);
                }
            }
        })();
        self.lexer.reset(mark);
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

            let next = self.lexer.peek_token();
            if ends_expression(&next, in_list, closer, comma_ends)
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
                let first = self.lexer.peek_token();
                if first.is_punct("...") {
                    return Err(self.syn_msg(
                        first.pos,
                        "Cannot use a spread in a bracket form; write it in a method call, `.\"op []\"(...)`.",
                    ));
                }
                if is_slice_token(&first) {
                    let sep = self.lexer.next_token()?;
                    let method = slice_method_of(&sep);
                    if self.lexer.peek_token().is_punct("]") {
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
                    let peek_arg = self.lexer.peek_token();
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
                if self.lexer.peek_token().is_punct("*") {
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
                let after = self.lexer.peek_token();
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
                    true,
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
                    if self.lexer.peek_token().is_punct("]") {
                        self.lexer.next_token()?;
                        let span = self.span_from(start);
                        let arg_span = key_pe.expr.span().clone();
                        let new_node = Expr::MethodCall {
                            target: Box::new(node),
                            name: FlanStringAtom::from(method),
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
                    name: FlanStringAtom::from(method),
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
        mut rules: ArgRules,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        self.lexer.skip_whitespace()?;
        let tok = self.lexer.next_token()?;
        let arg_start = tok.pos;

        if tok.is_punct("...") {
            if self.consume_punct(":")?.is_some() {
                self.keyword_arg_at(&mut rules, KeywordForm::Spread, arg_start)?;
                stack.push(ParseFrame::ArgList {
                    closer,
                    args,
                    rules,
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
            self.positional_arg_at(&mut rules, PositionalKind::Spread, arg_start)?;
            stack.push(ParseFrame::ArgList {
                closer,
                args,
                rules,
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
            self.positional_arg_at(&mut rules, PositionalKind::Optional, arg_start)?;
            stack.push(ParseFrame::ArgList {
                closer,
                args,
                rules,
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
            self.keyword_arg_at(&mut rules, KeywordForm::Named(&name), arg_start)?;
            let var_ref = self.reference_of(name.clone(), name_tok.pos, true)?.expr;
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
            return self.after_arg(closer, args, rules, stack);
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
                self.keyword_arg_at(&mut rules, KeywordForm::Named(&key_name), arg_start)?;
                let key_span = self.span_of(tok.pos, tok.end);
                return self.start_keyword_arg_val(
                    closer,
                    args,
                    rules,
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
                rules,
                pending: ArgPending::ParenOrComputedKey { arg_start },
            });
            return Ok(Step::Call(Task::Expr {
                in_list: false,
                closer: Some(")"),
                comma_ends: false,
                given: None,
            }));
        }

        // General positional expression.
        if starts_operand(&tok, self.src()) {
            self.positional_arg_at(&mut rules, PositionalKind::Value, arg_start)?;
        }
        self.lexer.set_pos(tok.pos);
        stack.push(ParseFrame::ArgList {
            closer,
            args,
            rules,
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
        rules: ArgRules,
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
                rules,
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
            rules,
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
        mut rules: ArgRules,
        pending: ArgPending,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        match pending {
            ArgPending::Positional { arg_start } => {
                let Ret::Expr(arg_pe) = ret else {
                    unreachable!();
                };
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
            ArgPending::ParenOrComputedKey { arg_start } => {
                let Ret::Expr(inner_pe) = ret else {
                    unreachable!();
                };
                self.expect_punct(")", None)?;
                let paren_end = self.lexer.last_token_end();
                if self.lexer.peek_token().is_punct(":") {
                    self.keyword_arg_at(&mut rules, KeywordForm::Computed, arg_start)?;
                    self.lexer.next_token()?; // consume `:`
                    let key_span = self.span_of(arg_start, paren_end);
                    return self.start_keyword_arg_val(
                        closer,
                        args,
                        rules,
                        RecordKey::Computed(Box::new(inner_pe.expr)),
                        key_span,
                        arg_start,
                        stack,
                    );
                }
                self.positional_arg_at(&mut rules, PositionalKind::Value, arg_start)?;
                stack.push(ParseFrame::ArgList {
                    closer,
                    args,
                    rules,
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
        self.after_arg(closer, args, rules, stack)
    }

    fn after_arg(
        &mut self,
        closer: &'static str,
        args: Vec<CallArg>,
        rules: ArgRules,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let sep = self.lexer.next_token()?;
        if sep.is_punct(closer) {
            // A message's are checked with its name.
            if !matches!(stack.last(), Some(ParseFrame::MessageLiteral { .. })) {
                self.check_args(&args, false)?;
            }
            return Ok(Step::Done(Ret::ArgList(args)));
        }
        if !sep.is_punct(",") {
            return Err(self.mismatch(&sep, &format!("`,` or `{closer}`")));
        }
        let after = self.lexer.peek_token();
        let _ = self.after_comma(&sep, after, closer)?;
        self.start_next_arg(closer, args, rules, stack)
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

    /// Returns whether a `.` or `(` is next, after the word `class`: it is then
    /// a class-side reference (`class.<name>` or `class(*<message>)`), and
    /// begins no class (mirroring `LanguageParser.#isSideRefAhead`).
    pub(super) fn class_side_ahead(&mut self) -> bool {
        let peek = self.lexer.peek_token();
        peek.is_punct(".") || peek.is_punct("(")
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

            if op == "**" && operands.last().is_some_and(|(_, _, _, signed)| *signed) {
                return Err(self.syn_msg(
                    tok.pos,
                    "Cannot use a signed operand as the base of `**` without parentheses.",
                ));
            }

            ops.push(op);
            self.skip_to_operand(in_list)?;
            stack.push(ParseFrame::ExprLeveled {
                in_list,
                closer,
                comma_ends,
                first_op,
                cluster,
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
            FlanTokenKind::End | FlanTokenKind::Malformed(_) => {
                return Err(self.mismatch(&token, what));
            }
            FlanTokenKind::TemplateOpen(opener) => {
                if opener.empty {
                    self.lexer.mark_operand_end();
                    let span = self.span_from(token.pos);
                    return Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
                        Expr::Template(Box::new(TemplateExpr {
                            pieces: vec![FlanStringAtom::empty()],
                            holes: Vec::new(),
                            span,
                        })),
                    ))));
                }
                let state = TemplateState::new(*opener);
                return self.advance_template(token.pos, state, Vec::new(), Vec::new(), stack);
            }
            FlanTokenKind::DocComment(_) => {
                return Err(self.doc_comment_not_expected(token.pos));
            }
            FlanTokenKind::Word { .. } => {
                let word = token.text(self.src());
                if is_bare_form_word(word)
                    && is_operand_part(stack)
                    && !(word == "class" && self.class_side_ahead())
                {
                    return Err(self.form_not_operand(word, token.pos));
                }
                if let Some(prefix) = self.consume_format_prefix(&token)? {
                    if closer == Some("]") && comma_ends {
                        return Err(self.syn_msg(
                            token.pos,
                            "An indexed entry's index must be an `int` literal or in parentheses.",
                        ));
                    }
                    return Err(self.format_prefix_error(token.pos, &prefix));
                }

                match word {
                    "const" | "let" => {
                        return Err(self.syn_msg(
                            token.pos,
                            format!("Cannot use `{word}` except to begin a statement."),
                        ));
                    }
                    "if" => {
                        self.expect_punct("(", None)?;
                        stack.push(ParseFrame::If {
                            in_list,
                            first_pos: token.pos,
                            kw_pos: token.pos,
                            branches: Vec::new(),
                            state: IfState::Test,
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
                    "project" if self.is_project_start(&token) => {
                        return Err(self.project_not_allowed(token.pos, false));
                    }
                    "this" => {
                        if !self.in_class {
                            return Err(self
                                .syn_msg(token.pos, "Cannot use `this` outside a class's code."));
                        }
                        let this_name = FlanStringAtom::from(THIS_NAME);
                        self.record_var_ref(&this_name, token.pos);
                        return Ok(Step::Done(Ret::Primary(PrimaryResult::plain(Expr::Var {
                            name: this_name,
                            span: self.span_of(token.pos, token.end),
                        }))));
                    }
                    "super" => {
                        return self.start_super(&token, stack);
                    }
                    "class" => {
                        if self.class_side_ahead() {
                            return self.start_class_side_ref(&token, stack);
                        }
                        return Ok(Step::Call(Task::Class {
                            first: token,
                            doc: None,
                            in_list,
                        }));
                    }
                    "final" => {
                        return Ok(Step::Call(Task::Class {
                            first: token,
                            doc: None,
                            in_list,
                        }));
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
                            self.reference_of(name, token.pos, false)?,
                        )));
                    }
                }
            }
            FlanTokenKind::Punct(p) => match *p {
                "(" => {
                    stack.push(ParseFrame::Paren);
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
                        self.reference_of(name, token.pos, false)?,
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
                        let peek = self.lexer.peek_token();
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
                        result_kind: None,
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
        match self.start_class_operand()? {
            ClassOperandStart::Name(target) => self.start_new_args(kw_pos, kw_end, target, stack),
            ClassOperandStart::Paren { open_pos } => {
                stack.push(ParseFrame::NewTarget {
                    kw_pos,
                    kw_end,
                    open_pos,
                });
                Ok(Step::Call(CLASS_IN_PARENS))
            }
            ClassOperandStart::Neither => Err(self.syn_msg(
                kw_pos,
                "A `new` must be followed by a class, as a name or in parentheses, and its arguments: `new <class>(<args>)`.",
            )),
        }
    }

    /// Reads the class which a `new` or an `extends` is of, if it is a name (a
    /// variable's, or a namespace's binding, `ns.name`), or the `(` of one in
    /// parentheses, whose expression is [`CLASS_IN_PARENS`] and which
    /// [`Parser::finish_class_in_parens`] ends.
    pub(super) fn start_class_operand(&mut self) -> Result<ClassOperandStart, ParseError> {
        let token = self.lexer.next_token()?;
        let name = if matches!(token.kind, FlanTokenKind::Word { .. }) {
            let word = token.text(self.src());
            if !flan_util::is_identifier(word)
                || super::is_reserved_word(word)
                || self.consume_format_prefix(&token)?.is_some()
            {
                return Ok(ClassOperandStart::Neither);
            }
            self.name_from(&token, false)?
        } else if token.is_punct("#") && word_form_ahead(self.lexer.inner(), "ident") {
            self.parse_ident_form_rest()?
        } else if token.is_punct("(") {
            return Ok(ClassOperandStart::Paren {
                open_pos: token.pos,
            });
        } else {
            return Ok(ClassOperandStart::Neither);
        };

        Ok(ClassOperandStart::Name(
            self.reference_of(name, token.pos, false)?.expr,
        ))
    }

    /// Reads the `)` after a class in parentheses, and gets the class.
    pub(super) fn finish_class_in_parens(
        &mut self,
        open_pos: usize,
        ret: Ret,
    ) -> Result<Expr, ParseError> {
        let Ret::Expr(inner) = ret else {
            unreachable!();
        };
        self.expect_punct(")", None)?;
        self.lexer.resume_at_line_breaks(open_pos);
        Ok(inner.expr)
    }

    pub(super) fn resume_new_target(
        &mut self,
        kw_pos: usize,
        kw_end: usize,
        open_pos: usize,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let target = self.finish_class_in_parens(open_pos, ret)?;
        self.start_new_args(kw_pos, kw_end, target, stack)
    }

    fn start_new_args(
        &mut self,
        kw_pos: usize,
        kw_end: usize,
        target: Expr,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let Some(open) = self.consume_punct("(")? else {
            let next = self.lexer.peek_token();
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
                name: FlanStringAtom::from("op new"),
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

        if let Some(open) = self.consume_punct("(")? {
            if self.lexer.peek_token().is_punct("*") {
                return Err(self.syn_msg(
                    keyword.pos,
                    "Cannot apply a message to `super`: name its method, as `super.<name>(...)`.",
                ));
            }
            stack.push(ParseFrame::SuperConstructArgs {
                kw_pos: keyword.pos,
                open_pos: open.pos,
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
            let peek_arg = self.lexer.peek_token();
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

        if is_assignment_operator(&self.lexer.peek_token()) {
            return Err(self.syn_msg(
                keyword.pos,
                format!(
                    "Cannot assign to `super.{}`.",
                    flan_util::name_text_of_atom(&name)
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
        open_pos: usize,
        ret: Ret,
    ) -> Result<Step, ParseError> {
        let Ret::ArgList(args) = ret else {
            unreachable!();
        };
        let args_span = self.span_from(open_pos);
        let span = self.span_from(kw_pos);
        Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
            Expr::SuperConstruct {
                args,
                args_span,
                is_synthesized_pass: false,
                span,
            },
        ))))
    }

    pub(super) fn resume_super_method(
        &mut self,
        kw_pos: usize,
        kw_end: usize,
        name: FlanStringAtom,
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
            let star = self.lexer.peek_token();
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
            let peek_arg = self.lexer.peek_token();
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

        if is_assignment_operator(&self.lexer.peek_token()) {
            return Err(self.syn_msg(
                keyword.pos,
                format!(
                    "Cannot assign to `class.{}`.",
                    flan_util::name_text_of_atom(&name)
                ),
            ));
        }

        let class_span = self.span_of(keyword.pos, keyword.end);
        let span = self.span_from(keyword.pos);
        Ok(Step::Done(Ret::Primary(PrimaryResult::plain(Expr::Get {
            target: Box::new(Expr::Var {
                name: FlanStringAtom::from(CLASS_NAME),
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
                    name: FlanStringAtom::from(CLASS_NAME),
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
        name: FlanStringAtom,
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
                    name: FlanStringAtom::from(CLASS_NAME),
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
        mut pieces: Vec<FlanStringAtom>,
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
            return Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
                Expr::Template(Box::new(TemplateExpr {
                    pieces,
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
        pieces: Vec<FlanStringAtom>,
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
        // The rules hold the arguments to one value, and then keyword arguments.
        let (value, optional, value_span) = match iter.next() {
            Some(CallArg::Positional { expr, .. }) => {
                let sp = expr.span().clone();
                (expr, false, sp)
            }
            Some(CallArg::OptionalPositional { expr, span }) => (expr, true, span),
            _ => unreachable!("a template hole begins with its value"),
        };
        let keywords = iter.collect();

        holes.push(TemplateHole {
            name: current_hole.name.map(FlanStringAtom::from),
            value,
            optional,
            value_span,
            keywords,
            span: hole_span,
        });

        self.advance_template(start_pos, state, pieces, holes, stack)
    }

    /// Makes the error for a token which follows a complete operand and which
    /// neither goes on with the expression nor ends it. `may_go_on` is whether
    /// an operator could follow the operand; none can follow a guard check's
    /// guard.
    #[cold]
    fn after_operand_error(
        &self,
        token: &FlanToken,
        in_list: bool,
        closer: Option<&str>,
        comma_ends: bool,
        statement_top: bool,
        may_go_on: bool,
    ) -> ParseError {
        if let FlanTokenKind::Malformed(error) = &token.kind {
            return self.syn((**error).clone());
        }
        if matches!(token.kind, FlanTokenKind::DocComment(_)) {
            return self.doc_comment_not_expected(token.pos);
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
                    format!(
                        "Cannot use `{}` in an expression.",
                        visible_of(token.text(self.src()))
                    ),
                )
            };
        }
        let text = self.lexer.token_bytes(token);
        if token.is_punct(":") && closer == Some("]") && comma_ends {
            return self.syn_msg(
                token.pos,
                "An indexed entry's index must be an `int` literal or in parentheses.",
            );
        }
        if let Some(c) = closer {
            if in_list {
                let wanted = if may_go_on {
                    format!("an expression operator, end of statement, or `{c}`")
                } else {
                    format!("end of statement or `{c}`")
                };
                return self.syn(SyntaxError::unexpected_token(
                    text,
                    &wanted,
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
            return self.syn(SyntaxError::unmatched_closer(
                token.text(self.src()),
                self.loc(token.pos),
            ));
        }
        if in_list {
            return self.syn(SyntaxError::unexpected_token(
                text,
                if may_go_on {
                    "an expression operator or end of statement"
                } else {
                    "end of statement"
                },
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

/// Returns whether a token which is not the end of the text ends an expression,
/// after a complete operand.
fn ends_expression(
    next: &FlanToken,
    in_list: bool,
    closer: Option<&str>,
    comma_ends: bool,
) -> bool {
    (in_list && next.is_punct(";"))
        || closer.is_some_and(|c| next.is_punct(c))
        || (closer == Some("]") && is_slice_token(next))
        || (comma_ends && next.is_punct(","))
}

/// Returns whether `word` begins a form which can be an operand only in
/// parentheses.
fn is_bare_form_word(word: &str) -> bool {
    matches!(
        word,
        "block"
            | "break"
            | "class"
            | "continue"
            | "final"
            | "fn"
            | "if"
            | "return"
            | "throw"
            | "try"
            | "while"
    )
}

/// Returns whether the primary about to be parsed is part of a larger
/// expression, given what is being parsed around it: the operand of an operator
/// or of a `?` mark, or the beginning of a part of a conditional.
fn is_operand_part(stack: &[ParseFrame]) -> bool {
    let mut frames = stack.iter().rev().peekable();
    if matches!(frames.peek(), Some(ParseFrame::OperandFromPrimary { .. })) {
        frames.next();
    }
    if matches!(frames.peek(), Some(ParseFrame::ExprFirst { .. })) {
        frames.next();
        return matches!(
            frames.next(),
            Some(ParseFrame::ConditionalThen { .. } | ParseFrame::ConditionalElse { .. })
        );
    }
    matches!(
        frames.next(),
        Some(
            ParseFrame::Prefix { .. }
                | ParseFrame::ExprVoidWrangler { .. }
                | ParseFrame::ExprLogical { .. }
                | ParseFrame::ExprLeveled { .. }
                | ParseFrame::MarkedResult { .. }
                | ParseFrame::MarkedOperand { .. }
        )
    )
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
        "::" => BinaryOpInfo {
            cluster: OpCluster::GuardCheck,
            level: 0,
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
        FlanTokenKind::End | FlanTokenKind::DocComment(_) => false,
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
