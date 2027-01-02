//! Value literals, compound array/record/pickle literals, and message literals
//! (`#.name(...)` / `#.(expr)(...)`) for [`Parser`].

use std::collections::{BTreeMap, HashSet};

use flan_ast::{
    ArrayIndexedEntry, ArrayIndexedValue, ArrayItem, Expr, MessageName, PairFormKind, PickleTag,
    RecordEntry, RecordKey, RecordPair, RecordValue,
};
use flan_data_model::{
    FabricArrayBuilder, FabricRecord, FormPart, MAX_ARRAY_LENGTH, MAX_SYMBOL_LENGTH, Value,
};
use flan_fval1::internal::{
    NumberValue, TagKind, is_word_byte, parse_base64_form_broad_with, parse_broad_tag,
    parse_hex_form_broad_with, value_from_number_token, word_form_ahead,
};
use flan_fval1::{MAX_DEPTH, SyntaxError};
use flan_util::{FlanStringAtom, Span, is_identifier, is_unquoted_key, visible_of};
use num_bigint::{BigInt, Sign};

use crate::lexer::{FlanToken, FlanTokenKind, StatementLexer};

use super::expr::{begins_expression_at, starts_operand};
use super::{
    ArrayEntry, ArrayState, GivenPrimary, MessageLitState, PairFormState, ParseError, ParseFrame,
    Parser, PickleState, PrimaryResult, RecEntry, RecEntryVal, RecordState, Ret, Step, Task,
    ValueItem, ValuePosition, is_reserved_word,
};

impl<'a> Parser<'a> {
    // -----------------------------------------------------------------------
    // Message literals (`#.name(...)` / `#.(expr)(...)`)
    // -----------------------------------------------------------------------

    pub(super) fn start_message_literal(
        &mut self,
        hash_pos: usize,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        assert!(
            self.lexer.inner_mut().try_advance(1),
            "expected `.` after `#`"
        );
        let next = self.lexer.peek_token();
        // An end before that of the text is a line break's.
        let is_line_break = matches!(next.kind, FlanTokenKind::End) && next.pos < self.src().len();
        if next.pos != hash_pos + 2 || is_line_break {
            return Err(self.syn(SyntaxError::expected(
                "a message name",
                self.loc(hash_pos + 2),
            )));
        }
        let first = self.lexer.next_token()?;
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
        let open = self.expect_punct("(", None)?;
        stack.push(ParseFrame::MessageLiteral {
            hash_pos,
            state: MessageLitState::Args {
                name: MessageName::Static {
                    name,
                    span: name_span,
                },
                args_open_pos: open.pos,
            },
        });
        Ok(Step::Call(Task::ArgList { closer: ")" }))
    }

    pub(super) fn resume_message_literal(
        &mut self,
        hash_pos: usize,
        state: MessageLitState,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        match state {
            MessageLitState::ComputedName { open_paren_pos } => {
                let Ret::Expr(name_pe) = ret else {
                    unreachable!();
                };
                self.expect_punct(")", None)?;
                self.lexer.resume_at_line_breaks(open_paren_pos);
                let open = self.expect_punct("(", None)?;
                stack.push(ParseFrame::MessageLiteral {
                    hash_pos,
                    state: MessageLitState::Args {
                        name: MessageName::Computed(Box::new(name_pe.expr)),
                        args_open_pos: open.pos,
                    },
                });
                Ok(Step::Call(Task::ArgList { closer: ")" }))
            }
            MessageLitState::Args {
                name,
                args_open_pos,
            } => {
                let Ret::ArgList(args) = ret else {
                    unreachable!();
                };
                if let MessageName::Computed(name) = &name {
                    self.check_part(FormPart::MessageName, name)?;
                }
                self.check_args(&args, true)?;
                let args_span = self.span_from(args_open_pos);
                let span = self.span_from(hash_pos);
                Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
                    Expr::MessageLiteral {
                        name,
                        args,
                        args_span,
                        span,
                    },
                ))))
            }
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
            FlanTokenKind::String(s) => Ok(Some(Value::string(s.clone()))),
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

    pub(super) fn start_value(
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
                            result_kind: None,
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
                        assert!(
                            self.lexer.inner_mut().try_advance("base64".len()),
                            "expected `base64` word"
                        );
                        let val = self.parse_base64_form_with_line_mode()?;
                        return Ok(Step::Done(Ret::Value(ValueItem::Lit(val))));
                    }
                    if word_form_ahead(self.lexer.inner(), "char") {
                        assert!(
                            self.lexer.inner_mut().try_advance("char".len()),
                            "expected `char` word"
                        );
                        return self.begin_char(token.pos, stack);
                    }
                    if word_form_ahead(self.lexer.inner(), "quant") {
                        assert!(
                            self.lexer.inner_mut().try_advance("quant".len()),
                            "expected `quant` word"
                        );
                        return self.begin_pair_form(PairFormKind::Quant, token.pos, stack);
                    }
                    if word_form_ahead(self.lexer.inner(), "hash") {
                        assert!(
                            self.lexer.inner_mut().try_advance("hash".len()),
                            "expected `hash` word"
                        );
                        return self.begin_pair_form(PairFormKind::Hash, token.pos, stack);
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
            let peek = self.lexer.peek_token();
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
        let peek = self.lexer.peek_token();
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

    fn begin_char(
        &mut self,
        open_pos: usize,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let next = self.lexer.peek_token();
        if next.is_punct("[") {
            return Err(SyntaxError::char_in_brackets(self.loc(next.pos)).into());
        }
        let open_paren = self.expect_punct("(", None)?;
        self.lexer.skip_whitespace()?;
        stack.push(ParseFrame::ValueChar {
            open_pos,
            open_paren_pos: open_paren.pos,
        });
        Ok(Step::Call(Task::Expr {
            in_list: false,
            closer: Some(")"),
            comma_ends: false,
            given: None,
        }))
    }

    /// Finishes a `char`, given its argument. A literal argument must be a valid one, and makes the
    /// whole a value. Any other expression makes the whole an expression.
    pub(super) fn resume_value_char(
        &mut self,
        open_pos: usize,
        open_paren_pos: usize,
        ret: Ret,
    ) -> Result<Step, ParseError> {
        let Ret::Expr(content) = ret else {
            unreachable!();
        };
        let literal = self.char_of(&content.expr)?;
        self.expect_punct(")", None)?;
        self.lexer.resume_at_line_breaks(open_paren_pos);

        Ok(Step::Done(Ret::Value(match literal {
            Some(c) => ValueItem::Lit(Value::Char(c)),
            None => ValueItem::Expr {
                expr: Expr::Char {
                    content: Box::new(content.expr),
                    span: self.span_from(open_pos),
                },
                parenthesized: false,
            },
        })))
    }

    fn begin_pair_form(
        &mut self,
        kind: PairFormKind,
        open_pos: usize,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let open_bracket = match kind {
            PairFormKind::Quant => {
                let next = self.lexer.peek_token();
                if next.is_punct("[") {
                    return Err(SyntaxError::quant_in_brackets(self.loc(next.pos)).into());
                }
                self.expect_punct("(", None)?
            }
            PairFormKind::Hash => self.expect_punct("[", None)?,
        };
        let tag_tok = self.lexer.next_in_tag_place()?;
        if tag_tok.is_punct("(") {
            stack.push(ParseFrame::ValuePairForm {
                kind,
                open_pos,
                open_bracket_pos: open_bracket.pos,
                state: PairFormState::ComputedTag {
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
        let (tag_kind, expected) = match kind {
            PairFormKind::Quant => (TagKind::QuantUnit, "a unit"),
            PairFormKind::Hash => (TagKind::Hash, "a tag"),
        };
        let tag = match tag_tok.to_fval_token() {
            Some(ft) => parse_broad_tag(self.lexer.inner_mut(), &ft, tag_kind)?,
            None => return Err(self.mismatch(&tag_tok, expected)),
        };
        let tag_span = self.span_of(tag_tok.pos, tag_tok.end);
        self.pair_form_after_tag(
            kind,
            open_pos,
            open_bracket.pos,
            PickleTag::Static {
                tag,
                span: tag_span,
            },
            stack,
        )
    }

    fn pair_form_after_tag(
        &mut self,
        kind: PairFormKind,
        open_pos: usize,
        open_bracket_pos: usize,
        tag: PickleTag,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        self.expect_punct(":", None)?;
        self.lexer.skip_whitespace()?;
        stack.push(ParseFrame::ValuePairForm {
            kind,
            open_pos,
            open_bracket_pos,
            state: PairFormState::Value { tag },
        });
        Ok(Step::Call(Task::Expr {
            in_list: false,
            closer: Some(pair_form_closer(kind)),
            comma_ends: false,
            given: None,
        }))
    }

    pub(super) fn resume_value_pair_form(
        &mut self,
        kind: PairFormKind,
        open_pos: usize,
        open_bracket_pos: usize,
        state: PairFormState,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        match state {
            PairFormState::ComputedTag { open_paren_pos } => {
                let Ret::Expr(tag_pe) = ret else {
                    unreachable!();
                };
                self.expect_punct(")", None)?;
                self.lexer.resume_at_line_breaks(open_paren_pos);
                let tag = PickleTag::Computed(Box::new(tag_pe.expr));
                self.pair_form_after_tag(kind, open_pos, open_bracket_pos, tag, stack)
            }
            PairFormState::Value { tag } => {
                let Ret::Expr(val_pe) = ret else {
                    unreachable!();
                };
                self.expect_punct(pair_form_closer(kind), None)?;
                self.lexer.resume_at_line_breaks(open_bracket_pos);
                let span = self.span_from(open_pos);
                if let PickleTag::Static { tag: ref tag_s, .. } = tag
                    && let Expr::Literal { ref value, .. } = val_pe.expr
                {
                    match (kind, value) {
                        (PairFormKind::Quant, Value::Int(n)) => {
                            let q = Value::quant(
                                tag_s.clone(),
                                flan_data_model::QuantNumber::Int(n.clone()),
                            )
                            .map_err(|_| {
                                SyntaxError::symbol_too_long(MAX_SYMBOL_LENGTH, self.loc(open_pos))
                            })?;
                            return Ok(Step::Done(Ret::Value(ValueItem::Lit(q))));
                        }
                        (PairFormKind::Quant, Value::Float(x)) => {
                            let q = Value::quant(
                                tag_s.clone(),
                                flan_data_model::QuantNumber::Float(*x),
                            )
                            .map_err(|_| {
                                SyntaxError::symbol_too_long(MAX_SYMBOL_LENGTH, self.loc(open_pos))
                            })?;
                            return Ok(Step::Done(Ret::Value(ValueItem::Lit(q))));
                        }
                        (PairFormKind::Hash, Value::Blob(bytes)) => {
                            let h = Value::hash(tag_s.clone(), bytes.to_bytes()).map_err(|_| {
                                SyntaxError::symbol_too_long(MAX_SYMBOL_LENGTH, self.loc(open_pos))
                            })?;
                            return Ok(Step::Done(Ret::Value(ValueItem::Lit(h))));
                        }
                        _ => {}
                    }
                }
                self.check_pair_form(kind, &tag, &val_pe.expr)?;
                Ok(Step::Done(Ret::Value(ValueItem::Expr {
                    expr: Expr::PairForm {
                        kind,
                        tag,
                        value: Box::new(val_pe.expr),
                        span,
                    },
                    parenthesized: false,
                })))
            }
        }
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

    #[allow(clippy::too_many_arguments)]
    pub(super) fn resume_value_array(
        &mut self,
        depth: usize,
        open_pos: usize,
        mut items: Vec<ArrayEntry>,
        mut length: usize,
        mut has_expr: bool,
        state: ArrayState,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        match state {
            ArrayState::Item { item_start } => {
                let Ret::Value(val) = ret else {
                    unreachable!();
                };
                let val_end = self.lexer.last_token_end();
                // An item in parentheses may be another indexed entry's index,
                // which what follows it tells.
                if matches!(items.last(), Some(ArrayEntry::Expr(ArrayItem::Indexed(_))))
                    && !self.lexer.peek_token().is_punct(":")
                {
                    return Err(self.after_indexed("an element", item_start));
                }
                let sep = self.lexer.next_token()?;
                if !sep.is_punct(",") && !sep.is_punct("]") {
                    return self.begin_continue_value_for_array(
                        depth, open_pos, items, length, has_expr, val, item_start, val_end, &sep,
                        stack,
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
            ArrayState::Continued { item_start } => {
                let Ret::Expr(expr_pe) = ret else {
                    unreachable!();
                };
                length += 1;
                has_expr = true;
                let item_span = self.span_from(item_start);
                items.push(ArrayEntry::Expr(ArrayItem::Element {
                    expr: Box::new(expr_pe.expr),
                    span: item_span,
                }));
                let sep = self.lexer.next_token()?;
                self.after_array_item(depth, open_pos, items, length, has_expr, sep, stack)
            }
            ArrayState::HoleCount { entry_start } => {
                let Ret::Expr(count_pe) = ret else {
                    unreachable!();
                };
                has_expr = true;
                items.push(ArrayEntry::Expr(ArrayItem::HoleRun {
                    count: Box::new(count_pe.expr),
                    span: self.span_from(entry_start),
                }));
                let sep = self.lexer.next_token()?;
                self.after_array_item(depth, open_pos, items, length, has_expr, sep, stack)
            }
            ArrayState::Spread { spread_pos } => {
                let Ret::Expr(expr_pe) = ret else {
                    unreachable!();
                };
                has_expr = true;
                items.push(ArrayEntry::Expr(ArrayItem::Spread {
                    expr: Box::new(expr_pe.expr),
                    span: self.span_from(spread_pos),
                }));
                let sep = self.lexer.next_token()?;
                self.after_array_item(depth, open_pos, items, length, has_expr, sep, stack)
            }
            ArrayState::IndexedVal { index, entry_start } => {
                let Ret::Expr(val_pe) = ret else {
                    unreachable!();
                };
                has_expr = true;
                items.push(ArrayEntry::Expr(ArrayItem::Indexed(Box::new(
                    ArrayIndexedEntry {
                        index,
                        value: ArrayIndexedValue::Expr(Box::new(val_pe.expr)),
                        span: self.span_from(entry_start),
                    },
                ))));
                let sep = self.lexer.next_token()?;
                self.after_array_item(depth, open_pos, items, length, has_expr, sep, stack)
            }
            ArrayState::IndexedOptVal {
                index,
                entry_start,
                mark_pos,
            } => {
                let Ret::Expr(val_pe) = ret else {
                    unreachable!();
                };
                has_expr = true;
                let opt_span = self.span_from(mark_pos);
                items.push(ArrayEntry::Expr(ArrayItem::Indexed(Box::new(
                    ArrayIndexedEntry {
                        index,
                        value: ArrayIndexedValue::Optional {
                            expr: Box::new(val_pe.expr),
                            span: opt_span,
                        },
                        span: self.span_from(entry_start),
                    },
                ))));
                let sep = self.lexer.next_token()?;
                self.after_array_item(depth, open_pos, items, length, has_expr, sep, stack)
            }
        }
    }

    fn begin_array(
        &mut self,
        open: FlanToken,
        parent_depth: usize,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let depth = self.next_depth(&open, parent_depth)?;
        let token = self.lexer.next_token()?;
        if token.is_punct("]") {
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
            if matches!(items.last(), Some(ArrayEntry::Expr(ArrayItem::Indexed(_)))) {
                self.check_after_indexed(&token)?;
            }

            let entry_start = token.pos;
            if token.is_punct("...") {
                stack.push(ParseFrame::ValueArray {
                    depth,
                    open_pos,
                    items,
                    length,
                    has_expr: true,
                    state: ArrayState::Spread {
                        spread_pos: entry_start,
                    },
                });
                return Ok(Step::Call(Task::Expr {
                    in_list: false,
                    closer: Some("]"),
                    comma_ends: true,
                    given: None,
                }));
            }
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
                self.check_array_length(length, &items)?;
                if sep.is_punct("]") {
                    let res = self.finish_array(open_pos, items, has_expr)?;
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
                self.check_array_length(length, &items)?;
                if sep.is_punct("]") {
                    let res = self.finish_array(open_pos, items, has_expr)?;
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
            let index_expr = match val {
                ValueItem::Lit(Value::Int(n)) => {
                    if n.sign() == Sign::Minus {
                        return Err(self.syn(SyntaxError::indexed_entry_negative(
                            &n.to_string(),
                            self.loc(start),
                        )));
                    }
                    Expr::Literal {
                        value: Value::Int(n),
                        span: self.span_of(start, val_end),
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

            // Indexed entry value: `?operand`, bare `hole`, or expression.
            let peek = self.lexer.peek_token();
            if peek.is_punct("?") {
                let q = self.lexer.next_token()?;
                self.lexer.skip_whitespace()?;
                stack.push(ParseFrame::ValueArray {
                    depth,
                    open_pos,
                    items,
                    length,
                    has_expr: true,
                    state: ArrayState::IndexedOptVal {
                        index: Box::new(index_expr),
                        entry_start: start,
                        mark_pos: q.pos,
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
                let next = self.lexer.next_token()?;
                let is_bare_hole = next.is_punct(",") || next.is_punct("]");
                self.lexer.reset(mark);
                if is_bare_hole {
                    let hole_tok = self.lexer.next_token()?;
                    let hole_span = self.span_of(hole_tok.pos, hole_tok.end);
                    let entry_span = self.span_of(start, hole_tok.end);
                    items.push(ArrayEntry::Expr(ArrayItem::Indexed(Box::new(
                        ArrayIndexedEntry {
                            index: Box::new(index_expr),
                            value: ArrayIndexedValue::Hole(hole_span),
                            span: entry_span,
                        },
                    ))));
                    let next_sep = self.lexer.next_token()?;
                    return self
                        .after_array_item(depth, open_pos, items, length, true, next_sep, stack);
                }
                let _ = first;
            }

            stack.push(ParseFrame::ValueArray {
                depth,
                open_pos,
                items,
                length,
                has_expr: true,
                state: ArrayState::IndexedVal {
                    index: Box::new(index_expr),
                    entry_start: start,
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
            state: ArrayState::Continued { item_start: start },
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
        self.check_array_length(length, &items)?;
        if sep.is_punct("]") {
            let res = self.finish_array(open_pos, items, has_expr)?;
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

    /// Checks that nothing but another indexed entry follows an indexed entry,
    /// given the first token of what does. (An item which begins with a
    /// parenthesis may be one, which is settled once the parentheses are read.)
    fn check_after_indexed(&mut self, token: &FlanToken) -> Result<(), ParseError> {
        let what = if token.is_punct("...") || token.is_punct("?") {
            "a spread"
        } else if token.is_punct("(")
            || !starts_operand(token, self.src())
            || (!matches!(
                token.kind,
                FlanTokenKind::Punct(_) | FlanTokenKind::TemplateOpen(_)
            ) && self.lexer.peek_token().is_punct(":"))
        {
            return Ok(());
        } else if token.is_word(self.src(), "hole") {
            "a run of holes"
        } else {
            "an element"
        };
        Err(self.after_indexed(what, token.pos))
    }

    #[cold]
    fn after_indexed(&self, what: &str, pos: usize) -> ParseError {
        self.syn_msg(
            pos,
            format!(
                "Cannot use {what} after an indexed entry; indexed entries come last in an array literal."
            ),
        )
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
                let item = match entry {
                    ArrayEntry::LitValue(v, item_span) => ArrayItem::Element {
                        expr: Box::new(Expr::Literal {
                            value: v,
                            span: item_span.clone(),
                        }),
                        span: item_span,
                    },
                    ArrayEntry::LitHoles(n, item_span) => ArrayItem::LitHoles {
                        count: n,
                        span: item_span,
                    },
                    ArrayEntry::Expr(it) => it,
                };
                ast_items.push(item);
            }
            self.check_array(&ast_items)?;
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

    #[allow(clippy::too_many_arguments)]
    pub(super) fn resume_value_record(
        &mut self,
        depth: usize,
        open_pos: usize,
        mut entries: Vec<RecEntry>,
        mut has_expr: bool,
        state: RecordState,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        match state {
            RecordState::ComputedKey {
                key_pos,
                open_paren_pos,
            } => {
                let Ret::Expr(key_pe) = ret else {
                    unreachable!();
                };
                self.expect_punct(")", None)?;
                self.lexer.resume_at_line_breaks(open_paren_pos);
                let key_span = self.span_from(key_pos);
                has_expr = true;
                let key = RecordKey::Computed(Box::new(key_pe.expr));
                self.record_after_key(
                    depth, open_pos, entries, has_expr, key, key_pos, key_span, None, stack,
                )
            }
            RecordState::Val {
                key,
                key_pos,
                key_span,
                val_start,
            } => {
                let Ret::Value(val) = ret else {
                    unreachable!();
                };
                let val_end = self.lexer.last_token_end();
                let sep = self.lexer.next_token()?;
                if !sep.is_punct(",") && !sep.is_punct("}") {
                    return self.begin_continue_value_for_record(
                        depth, open_pos, entries, has_expr, key, key_pos, key_span, val, val_start,
                        val_end, &sep, stack,
                    );
                }
                push_record_entry(
                    &mut entries,
                    &mut has_expr,
                    key,
                    key_pos,
                    key_span,
                    val,
                    self.span_of(val_start, val_end),
                    self.span_of(key_pos, val_end),
                );
                self.after_record_entry(depth, open_pos, entries, has_expr, sep, stack)
            }
            RecordState::Continued {
                key,
                key_pos,
                key_span,
                val_start,
            } => {
                let Ret::Expr(expr_pe) = ret else {
                    unreachable!();
                };
                let val_span = self.span_from(val_start);
                let entry_span = self.span_from(key_pos);
                has_expr = true;
                entries.push(RecEntry::Pair {
                    key,
                    key_pos,
                    key_span,
                    val: RecEntryVal::Computed(RecordValue::Expr(Box::new(expr_pe.expr))),
                    val_span,
                    span: entry_span,
                });
                let sep = self.lexer.next_token()?;
                self.after_record_entry(depth, open_pos, entries, has_expr, sep, stack)
            }
            RecordState::Spread { spread_pos } => {
                let Ret::Expr(expr_pe) = ret else {
                    unreachable!();
                };
                has_expr = true;
                entries.push(RecEntry::Spread {
                    expr: expr_pe.expr,
                    span: self.span_from(spread_pos),
                });
                let sep = self.lexer.next_token()?;
                self.after_record_entry(depth, open_pos, entries, has_expr, sep, stack)
            }
        }
    }

    fn begin_record(
        &mut self,
        open: FlanToken,
        parent_depth: usize,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let depth = self.next_depth(&open, parent_depth)?;
        let token = self.lexer.next_in_tag_place()?;
        if token.is_punct("}") {
            return Ok(Step::Done(Ret::Value(ValueItem::Lit(Value::Record(
                FabricRecord::empty(),
            )))));
        }
        self.advance_record(depth, open.pos, Vec::new(), false, token, stack)
    }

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
            let opt_tok = self.consume_punct("?")?;
            let name_tok = self.lexer.next_token()?;
            let name = self.name_from(&name_tok, false)?;
            let var_ref = self.reference_of(name.clone(), name_tok.pos, true)?.expr;
            let entry_span = self.span_from(token.pos);
            let val_span = match opt_tok {
                Some(ref q) => self.span_from(q.pos),
                None => entry_span.clone(),
            };
            let val = if opt_tok.is_some() {
                RecordValue::Optional(Box::new(var_ref))
            } else {
                RecordValue::Expr(Box::new(var_ref))
            };
            entries.push(RecEntry::Pair {
                key: RecordKey::Static(name),
                key_pos: token.pos,
                key_span: entry_span.clone(),
                val: RecEntryVal::Computed(val),
                val_span,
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
        let key_span = self.span_of(token.pos, token.end);
        self.record_after_key(
            depth,
            open_pos,
            entries,
            has_expr,
            key,
            key_pos,
            key_span,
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
        mut key_span: Span,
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
                entries.push(RecEntry::Pair {
                    key,
                    key_pos,
                    key_span,
                    val: RecEntryVal::Computed(RecordValue::Delete(del_span.clone())),
                    val_span: del_span,
                    span: entry_span,
                });
                if sep.is_punct("}") {
                    let res = self.finish_record(open_pos, entries, has_expr)?;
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
                key_span = self.span_of(next_tok.pos, next_tok.end);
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
                        key_span,
                        ValueItem::Lit(leaf),
                        val_pos,
                        leaf_end,
                        &sep,
                        stack,
                    );
                }
                let val_span = self.span_of(val_pos, leaf_end);
                entries.push(RecEntry::Pair {
                    key,
                    key_pos,
                    key_span,
                    val: RecEntryVal::Lit(leaf, val_span.clone()),
                    val_span,
                    span: self.span_of(key_pos, leaf_end),
                });
                if sep.is_punct("}") {
                    let res = self.finish_record(open_pos, entries, has_expr)?;
                    return Ok(Step::Done(Ret::Value(res)));
                }
                let next = self.lexer.next_in_tag_place()?;
                let next_tok = self.after_comma(&sep, next, "}")?;
                if next_tok.is_punct("(") || next_tok.is_punct("...") || next_tok.is_punct(":") {
                    return self
                        .advance_record(depth, open_pos, entries, has_expr, next_tok, stack);
                }
                key_pos = next_tok.pos;
                key_span = self.span_of(next_tok.pos, next_tok.end);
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
                    key_span,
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
        key_span: Span,
        val: ValueItem,
        start: usize,
        val_end: usize,
        sep: &FlanToken,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let val_text = &self.src()[start..val_end];
        if sep.is_punct(":") && sep.pos == val_end && is_identifier(val_text) {
            // A literal which is a word, such as `true`, has been read as a value already.
            return Err(self.format_prefix_error(start, &format!("{val_text}:")));
        }
        let given = self.prepare_continue_value(val, start, val_end, sep, "`,` or `}`")?;
        stack.push(ParseFrame::ValueRecord {
            depth,
            open_pos,
            entries,
            has_expr,
            state: RecordState::Continued {
                key,
                key_pos,
                key_span,
                val_start: start,
            },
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
                    let s = FlanStringAtom::from(text);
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
                    let s = FlanStringAtom::from(text);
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
                let RecEntry::Pair {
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
            let repeated = repeated_key(&entries)
                .map(|(key, key_pos)| SyntaxError::duplicate_key(key, self.loc(key_pos)));
            let ast_entries: Vec<_> = entries
                .into_iter()
                .map(|entry| match entry {
                    RecEntry::Pair {
                        key,
                        key_span,
                        val,
                        val_span,
                        span,
                        ..
                    } => {
                        let value = match val {
                            RecEntryVal::Lit(v, lit_span) => {
                                RecordValue::Expr(Box::new(Expr::Literal {
                                    value: v,
                                    span: lit_span,
                                }))
                            }
                            RecEntryVal::Computed(rv) => rv,
                        };
                        RecordEntry::Pair(Box::new(RecordPair {
                            key,
                            key_span,
                            value,
                            value_span: val_span,
                            span,
                        }))
                    }
                    RecEntry::Spread { expr, span } => RecordEntry::Spread {
                        expr: Box::new(expr),
                        span,
                    },
                })
                .collect();
            self.check_record(&ast_entries)?;
            if let Some(error) = repeated {
                return Err(self.syn(error));
            }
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

    pub(super) fn resume_value_pickle(
        &mut self,
        depth: usize,
        open_pos: usize,
        state: PickleState,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        match state {
            PickleState::ComputedTag { open_paren_pos } => {
                let Ret::Expr(tag_pe) = ret else {
                    unreachable!();
                };
                self.expect_punct(")", None)?;
                self.lexer.resume_at_line_breaks(open_paren_pos);
                let tag = PickleTag::Computed(Box::new(tag_pe.expr));
                self.pickle_after_tag(depth, open_pos, tag, true, stack)
            }
            PickleState::BracketPayload {
                tag,
                has_expr,
                payload_pos,
            } => {
                let Ret::Value(val) = ret else {
                    unreachable!();
                };
                let span = self.span_from(open_pos);
                if !has_expr
                    && let PickleTag::Static { tag: ref tag_s, .. } = tag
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
                        span: self.span_from(payload_pos),
                    },
                    ValueItem::Expr { expr, .. } => expr,
                    ValueItem::Optional(_) => unreachable!(),
                };
                self.check_pickle(&tag, &payload)?;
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
                    && let PickleTag::Static { tag: ref tag_s, .. } = tag
                    && let Expr::Literal { ref value, .. } = payload_pe.expr
                {
                    let p = Value::pickle(tag_s.clone(), value.clone()).map_err(|_| {
                        SyntaxError::symbol_too_long(MAX_SYMBOL_LENGTH, self.loc(open_pos))
                    })?;
                    return Ok(Step::Done(Ret::Value(ValueItem::Lit(p))));
                }
                self.check_pickle(&tag, &payload_pe.expr)?;
                Ok(Step::Done(Ret::Value(ValueItem::Expr {
                    expr: Expr::Pickle {
                        tag,
                        payload: Box::new(payload_pe.expr),
                        span,
                    },
                    parenthesized: false,
                })))
            }
        }
    }

    fn begin_pickle(
        &mut self,
        hash: FlanToken,
        parent_depth: usize,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let depth = self.next_depth(&hash, parent_depth)?;
        let peek = self.lexer.peek_token();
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
        let tag_span = self.span_of(tag_tok.pos, tag_tok.end);
        self.pickle_after_tag(
            depth,
            hash.pos,
            PickleTag::Static {
                tag: s,
                span: tag_span,
            },
            false,
            stack,
        )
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
            let payload_pos = open.pos;
            stack.push(ParseFrame::ValuePickle {
                depth,
                open_pos,
                state: PickleState::BracketPayload {
                    tag,
                    has_expr,
                    payload_pos,
                },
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
            items.push(ArrayEntry::Expr(ArrayItem::Element {
                expr: Box::new(expr),
                span,
            }));
        }
        ValueItem::Optional(expr) => {
            *has_expr = true;
            items.push(ArrayEntry::Expr(ArrayItem::OptionalElement {
                expr: Box::new(expr),
                span,
            }));
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn push_record_entry(
    entries: &mut Vec<RecEntry>,
    has_expr: &mut bool,
    key: RecordKey,
    key_pos: usize,
    key_span: Span,
    val: ValueItem,
    val_span: Span,
    entry_span: Span,
) {
    let rec_val = match val {
        ValueItem::Lit(v) => RecEntryVal::Lit(v, val_span.clone()),
        ValueItem::Expr { expr, .. } => {
            *has_expr = true;
            RecEntryVal::Computed(RecordValue::Expr(Box::new(expr)))
        }
        ValueItem::Optional(expr) => {
            *has_expr = true;
            RecEntryVal::Computed(RecordValue::Optional(Box::new(expr)))
        }
    };
    entries.push(RecEntry::Pair {
        key,
        key_pos,
        key_span,
        val: rec_val,
        val_span,
        span: entry_span,
    });
}

/// Returns the first key of a record literal's entries which repeats an earlier one, and where it
/// is. Only the keys which are written without parentheses count, the names of shorthand entries
/// among them, and only those of entries which give a value: one with `delete` takes the key away,
/// and so repeats nothing.
fn repeated_key(entries: &[RecEntry]) -> Option<(&FlanStringAtom, usize)> {
    let mut seen = HashSet::new();
    entries.iter().find_map(|entry| match entry {
        RecEntry::Pair {
            val: RecEntryVal::Computed(RecordValue::Delete(_)),
            ..
        } => None,
        RecEntry::Pair {
            key: RecordKey::Static(key),
            key_pos,
            ..
        } => (!seen.insert(key)).then_some((key, *key_pos)),
        _ => None,
    })
}

/// Returns what ends a form of the given kind: a `quant`'s two parts are in parentheses, and
/// a hash's, whose second part is a sequence, are in brackets.
fn pair_form_closer(kind: PairFormKind) -> &'static str {
    match kind {
        PairFormKind::Quant => ")",
        PairFormKind::Hash => "]",
    }
}
