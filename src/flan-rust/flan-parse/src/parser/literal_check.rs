//! Checks for impossible literals: literal forms with an invalid part, where that part is itself a
//! literal or `void`. Each is a syntax error, with the message of the runtime error for the same
//! part, or the one which the syntax has for it, and is located at the part.
//!
//! A literal is checked once all of it has been read, part by part in the order of the text.

use flan_ast::{
    ArrayIndexedValue, ArrayItem, CallArg, Expr, KeywordArgValue, PairFormKind, PickleTag,
    RecordEntry, RecordKey, RecordValue,
};
use flan_data_model::{
    ArrayItem as DataItem, FabricArray, FabricChar, FormPart, MAX_ARRAY_LENGTH, MAX_SYMBOL_LENGTH,
    Problem, Value,
};
use flan_fval1::SyntaxError;
use flan_util::{FlanString, FlanStringAtom, Span};
use num_bigint::{BigInt, Sign};

use super::{ArrayEntry, ParseError, Parser};

/// How an error describes the operand of a spread, where that is `void`.
const SPREAD_OPERAND: &str = "the operand of a spread";

impl Parser<'_> {
    /// Checks the arguments of a call or of a message. A call is not a literal, but its spreads and
    /// computed keywords are read as a literal's are, and are checked in the same way. Its other
    /// arguments are not checked.
    pub(super) fn check_args(&self, args: &[CallArg], is_message: bool) -> Result<(), ParseError> {
        for arg in args {
            match arg {
                CallArg::Positional { expr, .. } => {
                    if is_message {
                        self.check_not_void(expr, "a message argument")?;
                    }
                }
                CallArg::OptionalPositional { .. } => {}
                CallArg::Spread { expr, .. } => {
                    if let Some(Value::Array(array)) = self.check_array_spread(expr)? {
                        self.check_no_hole(&array, expr.span())?;
                    }
                }
                CallArg::Keyword(arg) => {
                    if let RecordKey::Computed(key) = &arg.key {
                        self.check_key(key, matches!(arg.value, KeywordArgValue::Expr(_)))?;
                    }
                    if let KeywordArgValue::Expr(value) = &arg.value
                        && is_message
                    {
                        self.check_not_void(value, "a keyword argument")?;
                    }
                }
                CallArg::KeywordSpread { expr, .. } => self.check_record_spread(expr)?,
            }
        }
        Ok(())
    }

    /// Checks the items of an array literal.
    pub(super) fn check_array(&self, items: &[ArrayItem]) -> Result<(), ParseError> {
        // How long the array is at least, by its elements and its literal parts.
        let mut length = 0usize;
        for item in items {
            match item {
                ArrayItem::Element { expr, .. } => {
                    self.check_not_void(expr, "an array element")?;
                    length += 1;
                }
                ArrayItem::OptionalElement { .. } => {}
                ArrayItem::LitHoles { count, .. } => length += count,
                ArrayItem::HoleRun { count, .. } => length += self.check_hole_count(count)?,
                ArrayItem::Spread { expr, .. } => {
                    length += match self.check_array_spread(expr)? {
                        Some(Value::Array(array)) => array.len(),
                        Some(Value::Blob(bytes)) => bytes.len(),
                        Some(Value::Record(record)) => record.len(),
                        Some(Value::String(text)) => text.code_point_len(),
                        _ => 0,
                    };
                }
                ArrayItem::Indexed(entry) => {
                    self.check_index(&entry.index)?;
                    if let ArrayIndexedValue::Expr(value) = &entry.value {
                        self.check_not_void(value, "an array element")?;
                    }
                }
            }
            if length > MAX_ARRAY_LENGTH {
                return Err(self.array_too_long_at(item.span()));
            }
        }
        Ok(())
    }

    /// Checks that an array which is still being read isn't already certain to be too long.
    /// `length` is the least that its length can be, given the items read so far.
    pub(super) fn check_array_length(
        &self,
        length: usize,
        items: &[ArrayEntry],
    ) -> Result<(), ParseError> {
        match items.last() {
            Some(item) if length > MAX_ARRAY_LENGTH => Err(self.array_too_long_at(item.span())),
            _ => Ok(()),
        }
    }

    /// Checks the argument of a `#char(...)` form. If it's a literal, returns the `char` made from
    /// it. An argument which is `void`, or an invalid literal, is an error.
    pub(super) fn char_of(&self, expr: &Expr) -> Result<Option<FabricChar>, ParseError> {
        self.check_part(FormPart::CharContent, expr)?;
        let of_text = |type_name: &str, text: &FlanString| {
            FabricChar::from_text(text).ok_or_else(|| {
                self.syn(SyntaxError::char_wrong_length(
                    type_name,
                    text.code_point_len(),
                    self.loc_of_span(expr.span()),
                ))
            })
        };
        match expr.literal_value() {
            Some(Value::Char(c)) => Ok(Some(c)),
            Some(Value::Int(n)) => match FabricChar::from_int(&n) {
                Some(c) => Ok(Some(c)),
                None => Err(self.syn(SyntaxError::char_out_of_range(
                    &n.to_string(),
                    self.loc_of_span(expr.span()),
                ))),
            },
            Some(Value::String(s)) => of_text("string", &s).map(Some),
            Some(Value::Symbol(s)) => of_text("symbol", &s).map(Some),
            _ => Ok(None),
        }
    }

    /// Checks the tag and the second part of a `quant` or a `hash`.
    pub(super) fn check_pair_form(
        &self,
        kind: PairFormKind,
        tag: &PickleTag,
        value: &Expr,
    ) -> Result<(), ParseError> {
        let (tag_part, value_part) = match kind {
            PairFormKind::Quant => (FormPart::QuantUnit, FormPart::QuantValue),
            PairFormKind::Hash => (FormPart::HashTag, FormPart::HashPayload),
        };
        if let PickleTag::Computed(tag) = tag {
            self.check_part(tag_part, tag)?;
        }
        self.check_part(value_part, value)
    }

    /// Checks a part of a value form.
    pub(super) fn check_part(&self, part: FormPart, expr: &Expr) -> Result<(), ParseError> {
        self.check_not_void(expr, &format!("the {}", part.name()))?;
        match expr.literal_value() {
            Some(value) if !part.types().contains(&value.value_type()) => {
                let class_name = FlanStringAtom::from(value.class_name());
                Err(self.impossible(*part.wrong_class(class_name), expr))
            }
            _ => Ok(()),
        }
    }

    /// Checks the tag and the payload of a pickle.
    pub(super) fn check_pickle(&self, tag: &PickleTag, payload: &Expr) -> Result<(), ParseError> {
        if let PickleTag::Computed(tag) = tag {
            self.check_part(FormPart::PickleTag, tag)?;
        }
        self.check_not_void(payload, "the pickle payload")
    }

    /// Checks the entries of a record literal.
    pub(super) fn check_record(&self, entries: &[RecordEntry]) -> Result<(), ParseError> {
        for entry in entries {
            match entry {
                RecordEntry::Pair(pair) => {
                    if let RecordKey::Computed(key) = &pair.key {
                        self.check_key(key, matches!(pair.value, RecordValue::Expr(_)))?;
                    }
                    if let RecordValue::Expr(value) = &pair.value {
                        self.check_not_void(value, "a record's value")?;
                    }
                }
                RecordEntry::Spread { expr, .. } => self.check_record_spread(expr)?,
            }
        }
        Ok(())
    }

    /// Checks the operand of a spread into an array, which must convert to one, and returns its
    /// value if it's a literal.
    fn check_array_spread(&self, expr: &Expr) -> Result<Option<Value>, ParseError> {
        self.check_not_void(expr, SPREAD_OPERAND)?;
        let value = expr.literal_value();
        if let Some(value) = &value {
            value
                .check_converts_to_array()
                .map_err(|problem| self.impossible(*problem, expr))?;
        }
        Ok(value)
    }

    /// Checks the count of a run of holes, and returns the least which it may be.
    fn check_hole_count(&self, expr: &Expr) -> Result<usize, ParseError> {
        self.check_not_void(expr, "a count of holes")?;
        match expr.literal_value() {
            None => Ok(0),
            Some(Value::Int(n)) if n.sign() != Sign::Minus => usize::try_from(n.as_bigint())
                .ok()
                .filter(|&n| n <= MAX_ARRAY_LENGTH)
                .ok_or_else(|| self.array_too_long_at(expr.span())),
            Some(_) => Err(self.syn(SyntaxError::hole_count_not_positive(
                self.loc_of_span(expr.span()),
            ))),
        }
    }

    /// Checks the index of an array literal's indexed entry.
    fn check_index(&self, expr: &Expr) -> Result<(), ParseError> {
        self.check_not_void(expr, "an index")?;
        match expr.literal_value() {
            None => Ok(()),
            Some(Value::Int(n)) if n.sign() == Sign::Minus => Err(self.syn(
                SyntaxError::indexed_entry_negative(&n.to_string(), self.loc_of_span(expr.span())),
            )),
            Some(Value::Int(n)) => {
                if n.as_bigint() < &BigInt::from(MAX_ARRAY_LENGTH) {
                    Ok(())
                } else {
                    Err(self.array_too_long_at(expr.span()))
                }
            }
            Some(other) => {
                let problem = Problem::IndexNotInt {
                    class_name: FlanStringAtom::from(other.class_name()),
                };
                Err(self.impossible(problem, expr))
            }
        }
    }

    /// Checks the key of a record's entry, or a keyword, which is an expression in parentheses.
    /// Unless `is_set`, the entry is one with `delete` or an optional value, and a key which the
    /// record may not have may be too long for one.
    fn check_key(&self, expr: &Expr, is_set: bool) -> Result<(), ParseError> {
        self.check_not_void(expr, "a record key")?;
        match expr.literal_value() {
            None | Some(Value::Symbol(_)) => Ok(()),
            Some(Value::String(name)) => {
                if !is_set || name.code_point_len() <= MAX_SYMBOL_LENGTH {
                    Ok(())
                } else {
                    Err(self.syn(SyntaxError::symbol_too_long(
                        MAX_SYMBOL_LENGTH,
                        self.loc_of_span(expr.span()),
                    )))
                }
            }
            Some(other) => {
                let problem = Problem::RecordKeyWrongClass {
                    class_name: FlanStringAtom::from(other.class_name()),
                };
                Err(self.impossible(problem, expr))
            }
        }
    }

    /// Checks that an array which is spread among arguments has no hole.
    fn check_no_hole(&self, array: &FabricArray, span: &Span) -> Result<(), ParseError> {
        let hole = array.items().find_map(|item| match item {
            DataItem::Holes { index, .. } => Some(index),
            DataItem::Value { .. } => None,
        });
        match hole {
            None => Ok(()),
            Some(index) => Err(self.syn(SyntaxError::impossible_literal(
                Problem::ArgsHaveHole {
                    index: BigInt::from(index),
                },
                self.loc_of_span(span),
            ))),
        }
    }

    /// Checks that an expression in a place which takes a value isn't `void`.
    fn check_not_void(&self, expr: &Expr, use_desc: &str) -> Result<(), ParseError> {
        if matches!(expr, Expr::Void { .. }) {
            let problem = Problem::VoidUsed {
                use_desc: FlanStringAtom::from(use_desc),
            };
            Err(self.impossible(problem, expr))
        } else {
            Ok(())
        }
    }

    /// Checks the operand of a spread into a record, which must convert to one.
    fn check_record_spread(&self, expr: &Expr) -> Result<(), ParseError> {
        self.check_not_void(expr, SPREAD_OPERAND)?;
        match expr.literal_value() {
            None => Ok(()),
            Some(value) => value
                .check_converts_to_record()
                .map_err(|problem| self.impossible(*problem, expr)),
        }
    }

    #[cold]
    fn array_too_long_at(&self, span: &Span) -> ParseError {
        self.syn(SyntaxError::array_too_long(
            MAX_ARRAY_LENGTH,
            self.loc_of_span(span),
        ))
    }

    #[cold]
    fn impossible(&self, problem: Problem, expr: &Expr) -> ParseError {
        self.syn(SyntaxError::impossible_literal(
            problem,
            self.loc_of_span(expr.span()),
        ))
    }
}
