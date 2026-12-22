//! Template interpolation helpers matching `TemplateRenderer.js`.
//!
//! All array `map` callbacks run iteratively on the VM continuation stack in
//! `vm.rs`; this module handles piece escape cooking, hole record & keyword
//! parsing, directive rendering (delegating to `formats.rs`), WTF-8 display-
//! width truncation (`flan_text_width::truncate_wtf8_to_width`), right-padding,
//! and `TextTooLong` enforcement.

use std::collections::BTreeMap;

use flan_data_model::{ArrayItem, Problem, Value};
use flan_text_width::{display_width_wtf8, truncate_wtf8_to_width};
use flan_util::{
    EscapeError, EscapeErrorKind, Span, Wtf8Buf, Wtf8String, content_of_wtf8, cook_string_escapes,
    list_of,
};
use num_bigint::{BigInt, Sign};

use crate::formats::render_value_in_format;
use crate::heap::SessionHeap;
use crate::methods::record_map;
use crate::problem_err;
use crate::runtime_value::{DataFormatKind, RuntimeValue};
use crate::session::EvalError;

/// Maximum UTF-16 code-unit length of a Flan string (`limits.stringLength`).
pub(crate) const MAX_STRING_UTF16_LEN: usize = flan_data_model::MAX_STRING_LENGTH;

const ARRAY_EXPECTED: &str = "a record of how to render an array";
const HOLE_EXPECTED: &str = "a record of a hole's `value`, `name`, and `keywords`";

/// Resolved `array` keyword specification for a template hole.
#[derive(Clone, Debug)]
pub(crate) struct ArraySpec {
    pub(crate) sep: Wtf8String,
    pub(crate) last_sep: Wtf8String,
    pub(crate) pair_sep: Wtf8String,
    pub(crate) open: Wtf8String,
    pub(crate) close: Wtf8String,
    pub(crate) empty: Wtf8String,
    pub(crate) map: Option<RuntimeValue>,
}

/// Validated template hole ready for rendering.
#[derive(Clone, Debug)]
pub(crate) struct ParsedHole {
    pub(crate) value: Option<RuntimeValue>,
    pub(crate) directive: Option<Wtf8String>,
    pub(crate) format_options: BTreeMap<Wtf8String, RuntimeValue>,
    pub(crate) min_width: Option<BigInt>,
    pub(crate) max_width: Option<BigInt>,
    pub(crate) array_spec: Option<ArraySpec>,
}

/// Counts UTF-16 code units in a [`Wtf8String`] (matching JS `string.length`).
pub(crate) fn utf16_len(s: &Wtf8String) -> usize {
    let mut len = 0usize;
    for cp in s.code_points() {
        len += if cp > 0xffff { 2 } else { 1 };
    }
    len
}

/// Maps a template directive name to its [`DataFormatKind`], if it names one of
/// the five print formats (`fval1`, `fvj1`, `json`, `jsonc`, `debug`).
pub(crate) fn directive_format(name: &Wtf8String) -> Option<DataFormatKind> {
    match name.as_str()? {
        "fval1" => Some(DataFormatKind::Fval1),
        "fvj1" => Some(DataFormatKind::Fvj1),
        "json" => Some(DataFormatKind::Json),
        "jsonc" => Some(DataFormatKind::Jsonc),
        "debug" => Some(DataFormatKind::Debug),
        _ => None,
    }
}

fn is_known_directive(name: Option<&Wtf8String>) -> bool {
    match name {
        None => true,
        Some(n) => n.as_str() == Some("quote") || directive_format(n).is_some(),
    }
}

fn is_format_keyword(key: &str) -> bool {
    matches!(key, "layout" | "indent" | "prefixed" | "palette" | "width")
}

/// Validates and cooks the `pieces` argument of `intrinsics.interpolate`,
/// returning one cooked [`Wtf8String`] per piece (`TemplateRenderer.#piecesOf`).
pub(crate) fn cook_pieces(
    pieces: &RuntimeValue,
    call_span: &Span,
) -> Result<Vec<Wtf8String>, EvalError> {
    let len = match pieces {
        RuntimeValue::Data(Value::Array(arr)) => arr.len(),
        RuntimeValue::RuntimeArray(arr) => arr.len(),
        other => {
            return Err(EvalError::Runtime(
                problem_err(Problem::ArgWrongClass {
                    callee: Wtf8String::from("method"),
                    name: Wtf8String::from("interpolate"),
                    index: BigInt::from(1),
                    expected: vec![Wtf8String::from("Array")],
                    class_name: Wtf8String::from(other.class_name().as_ref()),
                })
                .with_span(call_span.clone()),
            ));
        }
    };

    let mut out = Vec::new();
    for i in 0..len {
        let elem = match pieces {
            RuntimeValue::Data(Value::Array(arr)) => arr.get(i).cloned().map(RuntimeValue::Data),
            RuntimeValue::RuntimeArray(arr) => arr.get(i).cloned(),
            _ => unreachable!(),
        };
        let Some(RuntimeValue::Data(Value::String(ref raw))) = elem else {
            let actual = match elem {
                None => format!("a hole at index {i}"),
                Some(v) => format!(
                    "a value of class `{}` at index {i}",
                    content_of_wtf8(&Wtf8String::from(v.class_name().as_ref()))
                ),
            };
            return Err(EvalError::Runtime(
                problem_err(Problem::ArgWrongValue {
                    callee: Wtf8String::from("method"),
                    name: Wtf8String::from("interpolate"),
                    index: BigInt::from(1),
                    expected: Wtf8String::from("an array of `string`s"),
                    actual: Wtf8String::from(actual),
                })
                .with_span(call_span.clone()),
            ));
        };
        let cooked = cook_string_escapes(raw).map_err(|err| {
            EvalError::Runtime(
                problem_err(Problem::TemplateEscapeNotWellFormed {
                    piece: BigInt::from(i),
                    why: escape_why(&err),
                })
                .with_span(call_span.clone()),
            )
        })?;
        out.push(cooked);
    }
    Ok(out)
}

/// Cooks already-known raw literal pieces from a parsed template literal
/// (which were already escape-validated at parse time).
pub(crate) fn cook_literal_pieces(
    raw_pieces: &[Wtf8String],
    span: &Span,
) -> Result<Vec<Wtf8String>, EvalError> {
    let mut out = Vec::with_capacity(raw_pieces.len());
    for (i, raw) in raw_pieces.iter().enumerate() {
        let cooked = cook_string_escapes(raw).map_err(|err| {
            EvalError::Runtime(
                problem_err(Problem::TemplateEscapeNotWellFormed {
                    piece: BigInt::from(i),
                    why: escape_why(&err),
                })
                .with_span(span.clone()),
            )
        })?;
        out.push(cooked);
    }
    Ok(out)
}

fn escape_why(err: &EscapeError) -> Wtf8String {
    match &err.kind {
        EscapeErrorKind::Brace => Wtf8String::from("Expected `{` after `\\u`."),
        EscapeErrorKind::Unicode => Wtf8String::from("Invalid `\\u{...}` escape."),
        EscapeErrorKind::Range { hex } => {
            Wtf8String::from(format!("Code point out of range: `\\u{{{hex}}}`."))
        }
        EscapeErrorKind::End => Wtf8String::from("A `\\` ends it."),
        EscapeErrorKind::Escape { ch } => {
            let mut buf = Wtf8Buf::from("Invalid escape: `\\");
            buf.push_wtf8(ch);
            buf.push_str("`.");
            buf.into_string()
        }
    }
}

/// Validates and parses a single hole record `{ value?, name?, keywords? }`
/// (`TemplateRenderer.#partsOf` + `#render` keyword/width/array validation).
pub(crate) fn parse_hole(
    hole: &RuntimeValue,
    hole_number: usize,
    call_span: &Span,
    heap: &SessionHeap,
) -> Result<ParsedHole, EvalError> {
    // Which argument of `interpolate` the hole is: the pieces are the first.
    let arg_index = hole_number + 1;
    let entries = match hole {
        RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_) => record_map(hole),
        other => {
            return Err(EvalError::Runtime(
                problem_err(Problem::ArgWrongClass {
                    callee: Wtf8String::from("method"),
                    name: Wtf8String::from("interpolate"),
                    index: BigInt::from(arg_index),
                    expected: vec![Wtf8String::from("Record")],
                    class_name: Wtf8String::from(other.class_name().as_ref()),
                })
                .with_span(call_span.clone()),
            ));
        }
    };

    for key in entries.keys() {
        if !matches!(key.as_str(), Some("value" | "name" | "keywords")) {
            let keys: Vec<&Wtf8String> = entries
                .keys()
                .filter(|k| !matches!(k.as_str(), Some("value" | "name" | "keywords")))
                .collect();
            let list = list_of(&keys, "and");
            let actual = if keys.len() == 1 {
                format!("a record with the key {list}")
            } else {
                format!("a record with the keys {list}")
            };
            return Err(EvalError::Runtime(
                problem_err(Problem::ArgWrongValue {
                    callee: Wtf8String::from("method"),
                    name: Wtf8String::from("interpolate"),
                    index: BigInt::from(arg_index),
                    expected: Wtf8String::from(HOLE_EXPECTED),
                    actual: Wtf8String::from(actual),
                })
                .with_span(call_span.clone()),
            ));
        }
    }

    let directive = match entries.get(&Wtf8String::from("name")) {
        None => None,
        Some(RuntimeValue::Data(Value::Symbol(s))) => Some(s.as_wtf8().clone()),
        Some(other) => {
            return Err(EvalError::Runtime(
                problem_err(Problem::ArgWrongValue {
                    callee: Wtf8String::from("method"),
                    name: Wtf8String::from("interpolate"),
                    index: BigInt::from(arg_index),
                    expected: Wtf8String::from(HOLE_EXPECTED),
                    actual: Wtf8String::from(format!(
                        "a `name` of class `{}`",
                        content_of_wtf8(&Wtf8String::from(other.class_name().as_ref()))
                    )),
                })
                .with_span(call_span.clone()),
            ));
        }
    };

    let kw_entries = match entries.get(&Wtf8String::from("keywords")) {
        None => BTreeMap::new(),
        Some(v @ (RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_))) => {
            record_map(v)
        }
        Some(other) => {
            return Err(EvalError::Runtime(
                problem_err(Problem::ArgWrongValue {
                    callee: Wtf8String::from("method"),
                    name: Wtf8String::from("interpolate"),
                    index: BigInt::from(arg_index),
                    expected: Wtf8String::from(HOLE_EXPECTED),
                    actual: Wtf8String::from(format!(
                        "`keywords` of class `{}`",
                        content_of_wtf8(&Wtf8String::from(other.class_name().as_ref()))
                    )),
                })
                .with_span(call_span.clone()),
            ));
        }
    };

    let value = entries.get(&Wtf8String::from("value")).cloned();
    validate_hole_parts(value, directive, kw_entries, hole_number, call_span, heap)
}

/// Validates already-decomposed hole parts (`value`, `directive`, `keywords`)
/// from either `parse_hole` or a parsed template expression.
pub(crate) fn validate_hole_parts(
    value: Option<RuntimeValue>,
    directive: Option<Wtf8String>,
    keywords: BTreeMap<Wtf8String, RuntimeValue>,
    hole_number: usize,
    call_span: &Span,
    heap: &SessionHeap,
) -> Result<ParsedHole, EvalError> {
    let mut min_width: Option<BigInt> = None;
    let mut max_width: Option<BigInt> = None;
    let mut array_spec: Option<ArraySpec> = None;
    let mut format_options: BTreeMap<Wtf8String, RuntimeValue> = BTreeMap::new();

    let has_format = directive.as_ref().and_then(directive_format).is_some();
    for (key, kw_val) in &keywords {
        match key.as_str() {
            Some("minWidth") => {
                min_width = Some(parse_width_keyword(key, kw_val, call_span)?);
            }
            Some("maxWidth") => {
                max_width = Some(parse_width_keyword(key, kw_val, call_span)?);
            }
            Some("array") => {
                array_spec = Some(parse_array_spec(kw_val, call_span, heap)?);
            }
            Some(ks) if is_format_keyword(ks) && has_format => {
                format_options.insert(key.clone(), kw_val.clone());
            }
            _ => {
                if !is_known_directive(directive.as_ref()) {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::TemplateUnknownDirective {
                            template_hole: BigInt::from(hole_number),
                            directive: directive.expect("non-null unknown directive"),
                        })
                        .with_span(call_span.clone()),
                    ));
                }
                let keys: Vec<Wtf8String> = keywords
                    .keys()
                    .filter(|k| {
                        !matches!(k.as_str(), Some("minWidth" | "maxWidth" | "array"))
                            && !(has_format && k.as_str().is_some_and(is_format_keyword))
                    })
                    .cloned()
                    .collect();
                return Err(EvalError::Runtime(
                    problem_err(Problem::TemplateKeywordUnknown {
                        template_hole: BigInt::from(hole_number),
                        directive,
                        keys,
                    })
                    .with_span(call_span.clone()),
                ));
            }
        }
    }

    if let (Some(min), Some(max)) = (&min_width, &max_width)
        && max < min
    {
        return Err(EvalError::Runtime(
            problem_err(Problem::TemplateMaxBelowMin {
                template_hole: BigInt::from(hole_number),
                min: min.clone(),
                max: max.clone(),
            })
            .with_span(call_span.clone()),
        ));
    }

    if !is_known_directive(directive.as_ref()) {
        return Err(EvalError::Runtime(
            problem_err(Problem::TemplateUnknownDirective {
                template_hole: BigInt::from(hole_number),
                directive: directive.expect("non-null unknown directive"),
            })
            .with_span(call_span.clone()),
        ));
    }

    Ok(ParsedHole {
        value,
        directive,
        format_options,
        min_width,
        max_width,
        array_spec,
    })
}

fn parse_width_keyword(
    key: &Wtf8String,
    value: &RuntimeValue,
    hole_span: &Span,
) -> Result<BigInt, EvalError> {
    let RuntimeValue::Data(Value::Int(n)) = value else {
        return Err(EvalError::Runtime(
            problem_err(Problem::OptionWrongClass {
                key: key.clone(),
                expected: vec![Wtf8String::from("Int")],
                class_name: Wtf8String::from(value.class_name().as_ref()),
                subject: Wtf8String::from("keyword"),
            })
            .with_span(hole_span.clone()),
        ));
    };
    if n.sign() == Sign::Minus {
        return Err(EvalError::Runtime(
            problem_err(Problem::OptionNegative {
                key: key.clone(),
                value: n.as_bigint().clone(),
                subject: Wtf8String::from("keyword"),
            })
            .with_span(hole_span.clone()),
        ));
    }
    Ok(n.as_bigint().clone())
}

fn parse_array_spec(
    value: &RuntimeValue,
    hole_span: &Span,
    heap: &SessionHeap,
) -> Result<ArraySpec, EvalError> {
    let key = Wtf8String::from("array");
    let bad = |why: String| -> EvalError {
        EvalError::Runtime(
            problem_err(Problem::OptionNotWellFormed {
                key: key.clone(),
                expected: Wtf8String::from(ARRAY_EXPECTED),
                why: Wtf8String::from(why),
                subject: Wtf8String::from("keyword"),
            })
            .with_span(hole_span.clone()),
        )
    };

    let entries = match value {
        RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_) => record_map(value),
        other => {
            return Err(EvalError::Runtime(
                problem_err(Problem::OptionWrongClass {
                    key,
                    expected: vec![Wtf8String::from("Record")],
                    class_name: Wtf8String::from(other.class_name().as_ref()),
                    subject: Wtf8String::from("keyword"),
                })
                .with_span(hole_span.clone()),
            ));
        }
    };

    let mut sep: Option<Wtf8String> = None;
    let mut last_sep: Option<Wtf8String> = None;
    let mut pair_sep: Option<Wtf8String> = None;
    let mut open: Option<Wtf8String> = None;
    let mut close: Option<Wtf8String> = None;
    let mut empty: Option<Wtf8String> = None;
    let mut map: Option<RuntimeValue> = None;

    for (k, v) in &entries {
        match k.as_str() {
            Some(ks @ ("sep" | "lastSep" | "pairSep" | "open" | "close" | "empty")) => {
                let RuntimeValue::Data(Value::String(s)) = v else {
                    return Err(bad(format!(
                        "Its `{ks}` must be a `String`; got a value of class `{}`.",
                        content_of_wtf8(&Wtf8String::from(v.class_name().as_ref()))
                    )));
                };
                match ks {
                    "sep" => sep = Some(s.clone()),
                    "lastSep" => last_sep = Some(s.clone()),
                    "pairSep" => pair_sep = Some(s.clone()),
                    "open" => open = Some(s.clone()),
                    "close" => close = Some(s.clone()),
                    "empty" => empty = Some(s.clone()),
                    _ => unreachable!(),
                }
            }
            Some("map") => {
                match v {
                    RuntimeValue::Function(_) | RuntimeValue::BuiltinFn(_) => {}
                    RuntimeValue::UserObject(oh) => {
                        let obj = heap.user_object(oh.id);
                        if !obj.ready {
                            return Err(EvalError::Runtime(
                                problem_err(Problem::ObjectNotReady {
                                    class_name: oh.class.name.clone(),
                                    is_static: None,
                                })
                                .ending_run()
                                .with_span(hole_span.clone()),
                            ));
                        }
                        if !heap
                            .user_class(oh.class.id)
                            .method_table
                            .contains_key(&Wtf8String::from("op ()"))
                        {
                            return Err(bad(format!(
                                "Its `map` must be callable; got a value of class `{}`.",
                                content_of_wtf8(&v.class_name_wtf8())
                            )));
                        }
                    }
                    RuntimeValue::Class(crate::runtime_value::ClassObject::UserClass(uh)) => {
                        let cls = heap.user_class(uh.id);
                        if !cls.ready {
                            return Err(EvalError::Runtime(
                                problem_err(Problem::ObjectNotReady {
                                    class_name: uh.name.clone(),
                                    is_static: Some(true),
                                })
                                .ending_run()
                                .with_span(hole_span.clone()),
                            ));
                        }
                        if !cls
                            .static_method_table
                            .contains_key(&Wtf8String::from("op ()"))
                        {
                            return Err(bad(format!(
                                "Its `map` must be callable; got a value of class `{}`.",
                                content_of_wtf8(&v.class_name_wtf8())
                            )));
                        }
                    }
                    _ => {
                        return Err(bad(format!(
                            "Its `map` must be callable; got a value of class `{}`.",
                            content_of_wtf8(&v.class_name_wtf8())
                        )));
                    }
                }
                map = Some(v.clone());
            }
            _ => {
                let keys: Vec<&Wtf8String> = entries
                    .keys()
                    .filter(|ak| {
                        !matches!(
                            ak.as_str(),
                            Some(
                                "sep" | "lastSep" | "pairSep" | "open" | "close" | "empty" | "map",
                            )
                        )
                    })
                    .collect();
                let list = list_of(&keys, "and");
                return Err(bad(if keys.len() == 1 {
                    format!("It has an unknown key, {list}.")
                } else {
                    format!("It has unknown keys, {list}.")
                }));
            }
        }
    }

    let Some(sep) = sep else {
        return Err(bad("It has no `sep`.".to_string()));
    };
    let last_sep = last_sep.unwrap_or_else(|| sep.clone());
    let pair_sep = pair_sep.unwrap_or_else(|| last_sep.clone());
    let open = open.unwrap_or_default();
    let close = close.unwrap_or_default();
    let empty = empty.unwrap_or_else(|| {
        let mut buf = Wtf8Buf::new();
        buf.push_wtf8(&open);
        buf.push_wtf8(&close);
        buf.into_string()
    });

    Ok(ArraySpec {
        sep,
        last_sep,
        pair_sep,
        open,
        close,
        empty,
        map,
    })
}

/// Extracts dense elements from `value` for an `array:` template hole,
/// validating that `value` is a hole-free `Array` (`TemplateArrayNotArray` /
/// `TemplateArrayHasHole`).
pub(crate) fn extract_template_array_elements(
    value: &RuntimeValue,
    hole_number: usize,
    call_span: &Span,
) -> Result<Vec<RuntimeValue>, EvalError> {
    match value {
        RuntimeValue::Data(Value::Array(arr)) => {
            if arr.size() != arr.len() {
                for item in arr.items() {
                    if let ArrayItem::Holes { index, .. } = item {
                        return Err(EvalError::Runtime(
                            problem_err(Problem::TemplateArrayHasHole {
                                template_hole: BigInt::from(hole_number),
                                hole: BigInt::from(index),
                            })
                            .with_span(call_span.clone()),
                        ));
                    }
                }
            }
            let mut out = Vec::with_capacity(arr.len());
            for item in arr.items() {
                if let ArrayItem::Value { value, .. } = item {
                    out.push(RuntimeValue::Data(value.clone()));
                }
            }
            Ok(out)
        }
        RuntimeValue::RuntimeArray(arr) => {
            if arr.size() != arr.len() {
                let mut expected_idx = 0usize;
                for (index, _) in arr.entries() {
                    if *index != expected_idx {
                        return Err(EvalError::Runtime(
                            problem_err(Problem::TemplateArrayHasHole {
                                template_hole: BigInt::from(hole_number),
                                hole: BigInt::from(expected_idx),
                            })
                            .with_span(call_span.clone()),
                        ));
                    }
                    expected_idx += 1;
                }
                return Err(EvalError::Runtime(
                    problem_err(Problem::TemplateArrayHasHole {
                        template_hole: BigInt::from(hole_number),
                        hole: BigInt::from(expected_idx),
                    })
                    .with_span(call_span.clone()),
                ));
            }
            Ok(arr.entries().iter().map(|(_, v)| v.clone()).collect())
        }
        other => Err(EvalError::Runtime(
            problem_err(Problem::TemplateArrayNotArray {
                template_hole: BigInt::from(hole_number),
                class_name: Wtf8String::from(other.class_name().as_ref()),
            })
            .with_span(call_span.clone()),
        )),
    }
}

/// Renders one non-array value according to the hole's directive and format
/// options (`TemplateRenderer.#textOf`).
pub(crate) fn render_value_by_directive(
    value: Option<&RuntimeValue>,
    directive: Option<&Wtf8String>,
    format_options: &BTreeMap<Wtf8String, RuntimeValue>,
    hole_number: usize,
    call_span: &Span,
) -> Result<Wtf8String, EvalError> {
    let Some(val) = value else {
        return Ok(Wtf8String::empty());
    };
    let Some(dir) = directive else {
        return match val {
            RuntimeValue::Data(Value::String(s)) => Ok(s.clone()),
            other => {
                let empty = BTreeMap::new();
                render_value_in_format(DataFormatKind::Debug, other, &empty)
                    .map_err(|e| attach_call_span(e, call_span))
            }
        };
    };
    if dir.as_str() == Some("quote") {
        if !matches!(val, RuntimeValue::Data(Value::String(_))) {
            return Err(EvalError::Runtime(
                problem_err(Problem::TemplateQuoteNotString {
                    template_hole: BigInt::from(hole_number),
                    class_name: Wtf8String::from(val.class_name().as_ref()),
                })
                .with_span(call_span.clone()),
            ));
        }
        let empty = BTreeMap::new();
        return render_value_in_format(DataFormatKind::Fval1, val, &empty)
            .map_err(|e| attach_call_span(e, call_span));
    }
    let df = directive_format(dir).expect("directive already validated");
    render_value_in_format(df, val, format_options).map_err(|e| attach_call_span(e, call_span))
}

/// Returns the separator before element `at` of `count` elements in an `array`
/// hole (`TemplateRenderer.#sepBefore`).
pub(crate) fn sep_before(at: usize, count: usize, spec: &ArraySpec) -> &Wtf8String {
    static EMPTY: std::sync::OnceLock<Wtf8String> = std::sync::OnceLock::new();
    if at == 0 {
        EMPTY.get_or_init(Wtf8String::empty)
    } else if at + 1 < count {
        &spec.sep
    } else if count == 2 {
        &spec.pair_sep
    } else {
        &spec.last_sep
    }
}

/// Applies `maxWidth` truncation (using WTF-8 grapheme/control-string aware
/// [`truncate_wtf8_to_width`]) and `minWidth` right-padding, checking
/// `TextTooLong`.
pub(crate) fn apply_widths(
    mut text: Wtf8String,
    min_width: Option<&BigInt>,
    max_width: Option<&BigInt>,
    hole_span: &Span,
) -> Result<Wtf8String, EvalError> {
    if let Some(max) = max_width
        && let Ok(max_cols) = usize::try_from(max)
    {
        text = truncate_wtf8_to_width(&text, max_cols);
    }

    if let Some(min) = min_width {
        let width = BigInt::from(display_width_wtf8(&text));
        if &width < min {
            let padding = min - width;
            let cur_u16 = BigInt::from(utf16_len(&text));
            if cur_u16 + &padding > BigInt::from(MAX_STRING_UTF16_LEN) {
                return Err(EvalError::Runtime(
                    problem_err(Problem::TextTooLong {
                        max: BigInt::from(MAX_STRING_UTF16_LEN),
                    })
                    .ending_run()
                    .with_span(hole_span.clone()),
                ));
            }
            let pad_count = usize::try_from(&padding).expect("checked <= MAX_STRING_UTF16_LEN");
            let mut buf = Wtf8Buf::with_capacity(text.as_bytes().len() + pad_count);
            buf.push_wtf8(&text);
            for _ in 0..pad_count {
                buf.push_char(' ');
            }
            text = buf.into_string();
        }
    }

    Ok(text)
}

/// Appends `piece` to `buf`, tracking cumulative UTF-16 length and raising
/// `TextTooLong` if it would exceed [`MAX_STRING_UTF16_LEN`].
pub(crate) fn push_checked_utf16(
    buf: &mut Wtf8Buf,
    cur_u16_len: &mut usize,
    piece: &Wtf8String,
    err_span: &Span,
) -> Result<(), EvalError> {
    let add = utf16_len(piece);
    if cur_u16_len.saturating_add(add) > MAX_STRING_UTF16_LEN {
        return Err(EvalError::Runtime(
            problem_err(Problem::TextTooLong {
                max: BigInt::from(MAX_STRING_UTF16_LEN),
            })
            .ending_run()
            .with_span(err_span.clone()),
        ));
    }
    buf.push_wtf8(piece);
    *cur_u16_len += add;
    Ok(())
}

fn attach_call_span(err: EvalError, call_span: &Span) -> EvalError {
    match err {
        EvalError::Runtime(e) => EvalError::Runtime(e.with_span(call_span.clone())),
        other => other,
    }
}
