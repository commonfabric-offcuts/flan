//! Template interpolation helpers matching `TemplateRenderer.js`.
//!
//! The evaluator, in `vm.rs`, calls the functions which an array's `map` gives.
//! This module handles piece escape cooking, hole record & keyword
//! parsing, directive rendering (delegating to `formats.rs`), display-
//! width truncation (`flan_text_width::truncate_atom_to_width`), right-padding,
//! and `TextTooLong` enforcement. An error made here has no span: the evaluator
//! gives it that of the call.

use std::collections::BTreeMap;

use flan_data_model::{ArrayItem, Problem, Value};
use flan_text_width::{display_width_of_string, truncate_atom_to_width};
use flan_util::{
    EscapeError, FlanString, FlanStringAtom, FlanStringAtomBuf, FlanStringBuf, content_of_string,
    cook_string_escapes, list_of,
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
    pub(crate) sep: FlanStringAtom,
    pub(crate) last_sep: FlanStringAtom,
    pub(crate) pair_sep: FlanStringAtom,
    pub(crate) open: FlanStringAtom,
    pub(crate) close: FlanStringAtom,
    pub(crate) empty: FlanStringAtom,
    pub(crate) map: Option<RuntimeValue>,
}

/// Validated template hole ready for rendering.
#[derive(Clone, Debug)]
pub(crate) struct ParsedHole {
    pub(crate) value: Option<RuntimeValue>,
    pub(crate) directive: Option<FlanStringAtom>,
    pub(crate) format_options: BTreeMap<FlanStringAtom, RuntimeValue>,
    pub(crate) min_width: Option<BigInt>,
    pub(crate) max_width: Option<BigInt>,
    pub(crate) array_spec: Option<ArraySpec>,
}

/// Maps a template directive name to its [`DataFormatKind`], if it names one of
/// the five print formats (`fval1`, `fvj1`, `json`, `jsonc`, `debug`).
pub(crate) fn directive_format(name: &FlanStringAtom) -> Option<DataFormatKind> {
    match name.as_ascii()? {
        "fval1" => Some(DataFormatKind::Fval1),
        "fvj1" => Some(DataFormatKind::Fvj1),
        "json" => Some(DataFormatKind::Json),
        "jsonc" => Some(DataFormatKind::Jsonc),
        "debug" => Some(DataFormatKind::Debug),
        _ => None,
    }
}

fn is_known_directive(name: Option<&FlanStringAtom>) -> bool {
    match name {
        None => true,
        Some(n) => n.as_ascii() == Some("quote") || directive_format(n).is_some(),
    }
}

fn is_format_keyword(key: &str) -> bool {
    matches!(key, "layout" | "indent" | "prefixed" | "palette" | "width")
}

fn is_debug_limit_keyword(key: &str) -> bool {
    matches!(
        key,
        "maxDepth" | "maxItems" | "maxLength" | "maxText" | "maxLines"
    )
}

/// Validates and cooks the `pieces` argument of `intrinsics.interpolate`,
/// returning one cooked [`FlanStringAtom`] per piece (`TemplateRenderer.#piecesOf`).
pub(crate) fn cook_pieces(pieces: &RuntimeValue) -> Result<Vec<FlanStringAtom>, EvalError> {
    let len = match pieces {
        RuntimeValue::Data(Value::Array(arr)) => arr.len(),
        RuntimeValue::RuntimeArray(arr) => arr.len(),
        other => {
            return Err(EvalError::Runtime(problem_err(Problem::ArgWrongClass {
                callee: FlanStringAtom::from("method"),
                name: FlanStringAtom::from("interpolate"),
                index: BigInt::from(1),
                expected: vec![FlanStringAtom::from("Array")],
                class_name: FlanStringAtom::from(other.class_name().as_ref()),
            })));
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
                    content_of_string(&FlanStringAtom::from(v.class_name().as_ref()))
                ),
            };
            return Err(EvalError::Runtime(problem_err(Problem::ArgWrongValue {
                callee: FlanStringAtom::from("method"),
                name: FlanStringAtom::from("interpolate"),
                index: BigInt::from(1),
                expected: FlanStringAtom::from("an array of `string`s"),
                actual: FlanStringAtom::from(actual),
            })));
        };
        let cooked = cook_string_escapes(raw).map_err(|err| {
            EvalError::Runtime(problem_err(Problem::TemplateEscapeNotWellFormed {
                piece: BigInt::from(i),
                why: escape_why(&err),
            }))
        })?;
        out.push(cooked);
    }
    Ok(out)
}

fn escape_why(err: &EscapeError) -> FlanStringAtom {
    match err {
        EscapeError::Brace => FlanStringAtom::from("Expected `{` after `\\u`."),
        EscapeError::Unicode => FlanStringAtom::from("Invalid `\\u{...}` escape."),
        EscapeError::Range { hex } => {
            FlanStringAtom::from(format!("Code point out of range: `\\u{{{hex}}}`."))
        }
        EscapeError::End => FlanStringAtom::from("A `\\` ends it."),
        EscapeError::Escape { ch } => {
            let mut buf = FlanStringAtomBuf::from("Invalid escape: `\\");
            buf.push_string(ch);
            buf.push_str("`.");
            buf.into_atom()
        }
    }
}

/// Validates and parses a single hole record `{ value?, name?, keywords? }`
/// (`TemplateRenderer.#partsOf` + `#render` keyword/width/array validation).
pub(crate) fn parse_hole(
    hole: &RuntimeValue,
    hole_number: usize,
    heap: &SessionHeap,
) -> Result<ParsedHole, EvalError> {
    // Which argument of `interpolate` the hole is: the pieces are the first.
    let arg_index = hole_number + 1;
    let entries = match hole {
        RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_) => record_map(hole),
        other => {
            return Err(EvalError::Runtime(problem_err(Problem::ArgWrongClass {
                callee: FlanStringAtom::from("method"),
                name: FlanStringAtom::from("interpolate"),
                index: BigInt::from(arg_index),
                expected: vec![FlanStringAtom::from("Record")],
                class_name: FlanStringAtom::from(other.class_name().as_ref()),
            })));
        }
    };

    for key in entries.keys() {
        if !matches!(key.as_ascii(), Some("value" | "name" | "keywords")) {
            let keys: Vec<&FlanStringAtom> = entries
                .keys()
                .filter(|k| !matches!(k.as_ascii(), Some("value" | "name" | "keywords")))
                .collect();
            let list = list_of(&keys, "and");
            let actual = if keys.len() == 1 {
                format!("a record with the key {list}")
            } else {
                format!("a record with the keys {list}")
            };
            return Err(EvalError::Runtime(problem_err(Problem::ArgWrongValue {
                callee: FlanStringAtom::from("method"),
                name: FlanStringAtom::from("interpolate"),
                index: BigInt::from(arg_index),
                expected: FlanStringAtom::from(HOLE_EXPECTED),
                actual: FlanStringAtom::from(actual),
            })));
        }
    }

    let directive = match entries.get(&FlanStringAtom::from("name")) {
        None => None,
        Some(RuntimeValue::Data(Value::Symbol(s))) => Some(s.as_atom().clone()),
        Some(other) => {
            return Err(EvalError::Runtime(problem_err(Problem::ArgWrongValue {
                callee: FlanStringAtom::from("method"),
                name: FlanStringAtom::from("interpolate"),
                index: BigInt::from(arg_index),
                expected: FlanStringAtom::from(HOLE_EXPECTED),
                actual: FlanStringAtom::from(format!(
                    "a `name` of class `{}`",
                    content_of_string(&FlanStringAtom::from(other.class_name().as_ref()))
                )),
            })));
        }
    };

    let kw_entries = match entries.get(&FlanStringAtom::from("keywords")) {
        None => BTreeMap::new(),
        Some(v @ (RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_))) => {
            record_map(v)
        }
        Some(other) => {
            return Err(EvalError::Runtime(problem_err(Problem::ArgWrongValue {
                callee: FlanStringAtom::from("method"),
                name: FlanStringAtom::from("interpolate"),
                index: BigInt::from(arg_index),
                expected: FlanStringAtom::from(HOLE_EXPECTED),
                actual: FlanStringAtom::from(format!(
                    "`keywords` of class `{}`",
                    content_of_string(&FlanStringAtom::from(other.class_name().as_ref()))
                )),
            })));
        }
    };

    let value = entries.get(&FlanStringAtom::from("value")).cloned();
    validate_hole_parts(value, directive, kw_entries, hole_number, heap)
}

/// Validates already-decomposed hole parts (`value`, `directive`, `keywords`)
/// from either `parse_hole` or a parsed template expression.
pub(crate) fn validate_hole_parts(
    value: Option<RuntimeValue>,
    directive: Option<FlanStringAtom>,
    keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
    hole_number: usize,
    heap: &SessionHeap,
) -> Result<ParsedHole, EvalError> {
    let mut min_width: Option<BigInt> = None;
    let mut max_width: Option<BigInt> = None;
    let mut array_spec: Option<ArraySpec> = None;
    let mut format_options: BTreeMap<FlanStringAtom, RuntimeValue> = BTreeMap::new();

    let directive_fmt = directive.as_ref().and_then(directive_format);
    let has_format = directive_fmt.is_some();
    let is_debug = directive_fmt == Some(DataFormatKind::Debug);
    let unknown_keys: Vec<FlanStringAtom> = keywords
        .keys()
        .filter(|k| {
            !matches!(k.as_ascii(), Some("minWidth" | "maxWidth" | "array"))
                && !(has_format && k.as_ascii().is_some_and(is_format_keyword))
                && !(is_debug && k.as_ascii().is_some_and(is_debug_limit_keyword))
        })
        .cloned()
        .collect();
    if !unknown_keys.is_empty() {
        if !is_known_directive(directive.as_ref()) {
            return Err(EvalError::Runtime(problem_err(
                Problem::TemplateUnknownDirective {
                    template_hole: BigInt::from(hole_number),
                    directive: directive.expect("non-null unknown directive"),
                },
            )));
        }
        return Err(EvalError::Runtime(problem_err(
            Problem::TemplateKeywordUnknown {
                template_hole: BigInt::from(hole_number),
                directive,
                keys: unknown_keys,
            },
        )));
    }

    for (key, kw_val) in &keywords {
        match key.as_ascii() {
            Some("minWidth") => {
                min_width = Some(parse_width_keyword(key, kw_val)?);
            }
            Some("maxWidth") => {
                max_width = Some(parse_width_keyword(key, kw_val)?);
            }
            Some("array") => {
                array_spec = Some(parse_array_spec(kw_val, heap)?);
            }
            Some(ks)
                if (is_format_keyword(ks) && has_format)
                    || (is_debug_limit_keyword(ks) && is_debug) =>
            {
                format_options.insert(key.clone(), kw_val.clone());
            }
            _ => unreachable!("unknown template hole keywords already checked"),
        }
    }

    if let (Some(min), Some(max)) = (&min_width, &max_width)
        && max < min
    {
        return Err(EvalError::Runtime(problem_err(
            Problem::TemplateMaxBelowMin {
                template_hole: BigInt::from(hole_number),
                min: min.clone(),
                max: max.clone(),
            },
        )));
    }

    if !is_known_directive(directive.as_ref()) {
        return Err(EvalError::Runtime(problem_err(
            Problem::TemplateUnknownDirective {
                template_hole: BigInt::from(hole_number),
                directive: directive.expect("non-null unknown directive"),
            },
        )));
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

fn parse_width_keyword(key: &FlanStringAtom, value: &RuntimeValue) -> Result<BigInt, EvalError> {
    let RuntimeValue::Data(Value::Int(n)) = value else {
        return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
            key: key.clone(),
            expected: vec![FlanStringAtom::from("Int")],
            class_name: FlanStringAtom::from(value.class_name().as_ref()),
            subject: FlanStringAtom::from("keyword"),
        })));
    };
    if n.sign() == Sign::Minus {
        return Err(EvalError::Runtime(problem_err(Problem::OptionNegative {
            key: key.clone(),
            value: n.as_bigint().clone(),
            subject: FlanStringAtom::from("keyword"),
        })));
    }
    Ok(n.as_bigint().clone())
}

fn parse_array_spec(value: &RuntimeValue, heap: &SessionHeap) -> Result<ArraySpec, EvalError> {
    let key = FlanStringAtom::from("array");
    let bad = |why: String| -> EvalError {
        EvalError::Runtime(problem_err(Problem::OptionNotWellFormed {
            key: key.clone(),
            expected: FlanStringAtom::from(ARRAY_EXPECTED),
            why: FlanStringAtom::from(why),
            subject: FlanStringAtom::from("keyword"),
        }))
    };

    let entries = match value {
        RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_) => record_map(value),
        other => {
            return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                key,
                expected: vec![FlanStringAtom::from("Record")],
                class_name: FlanStringAtom::from(other.class_name().as_ref()),
                subject: FlanStringAtom::from("keyword"),
            })));
        }
    };

    let unknown_keys: Vec<&FlanStringAtom> = entries
        .keys()
        .filter(|ak| {
            !matches!(
                ak.as_ascii(),
                Some("sep" | "lastSep" | "pairSep" | "open" | "close" | "empty" | "map")
            )
        })
        .collect();
    if !unknown_keys.is_empty() {
        let list = list_of(&unknown_keys, "and");
        return Err(bad(if unknown_keys.len() == 1 {
            format!("It has an unknown key, {list}.")
        } else {
            format!("It has unknown keys, {list}.")
        }));
    }

    let mut sep: Option<FlanStringAtom> = None;
    let mut last_sep: Option<FlanStringAtom> = None;
    let mut pair_sep: Option<FlanStringAtom> = None;
    let mut open: Option<FlanStringAtom> = None;
    let mut close: Option<FlanStringAtom> = None;
    let mut empty: Option<FlanStringAtom> = None;
    let mut map: Option<RuntimeValue> = None;

    for (k, v) in &entries {
        match k.as_ascii() {
            Some(ks @ ("sep" | "lastSep" | "pairSep" | "open" | "close" | "empty")) => {
                let RuntimeValue::Data(Value::String(s)) = v else {
                    return Err(bad(format!(
                        "Its `{ks}` must be a `String`; got a value of class `{}`.",
                        content_of_string(&FlanStringAtom::from(v.class_name().as_ref()))
                    )));
                };
                match ks {
                    "sep" => sep = Some(s.clone().into()),
                    "lastSep" => last_sep = Some(s.clone().into()),
                    "pairSep" => pair_sep = Some(s.clone().into()),
                    "open" => open = Some(s.clone().into()),
                    "close" => close = Some(s.clone().into()),
                    "empty" => empty = Some(s.clone().into()),
                    _ => unreachable!(),
                }
            }
            Some("map") => {
                match v {
                    RuntimeValue::Function(_)
                    | RuntimeValue::BuiltinFn(_)
                    | RuntimeValue::HostFn(_)
                    | RuntimeValue::Forwarder(_) => {}
                    RuntimeValue::UserObject(oh) => {
                        let obj = heap.user_object(oh.id);
                        if !obj.ready {
                            return Err(EvalError::Runtime(
                                problem_err(Problem::ObjectNotReady {
                                    class_name: oh.class.name.clone(),
                                    is_static: None,
                                })
                                .ending_run(),
                            ));
                        }
                        if !heap
                            .user_class(oh.class.id)
                            .method_table
                            .contains_key(&FlanStringAtom::from("op ()"))
                        {
                            return Err(bad(format!(
                                "Its `map` must be callable; got a value of class `{}`.",
                                content_of_string(&v.class_name_atom())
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
                                .ending_run(),
                            ));
                        }
                        if !cls
                            .static_method_table
                            .contains_key(&FlanStringAtom::from("op ()"))
                        {
                            return Err(bad(format!(
                                "Its `map` must be callable; got a value of class `{}`.",
                                content_of_string(&v.class_name_atom())
                            )));
                        }
                    }
                    _ => {
                        return Err(bad(format!(
                            "Its `map` must be callable; got a value of class `{}`.",
                            content_of_string(&v.class_name_atom())
                        )));
                    }
                }
                map = Some(v.clone());
            }
            _ => unreachable!("unknown array spec keys already checked"),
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
        let mut buf = FlanStringAtomBuf::new();
        buf.push_string(&open);
        buf.push_string(&close);
        buf.into_atom()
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
) -> Result<Vec<RuntimeValue>, EvalError> {
    match value {
        RuntimeValue::Data(Value::Array(arr)) => {
            if arr.size() != arr.len() {
                for item in arr.items() {
                    if let ArrayItem::Holes { index, .. } = item {
                        return Err(EvalError::Runtime(problem_err(
                            Problem::TemplateArrayHasHole {
                                template_hole: BigInt::from(hole_number),
                                hole: BigInt::from(index),
                            },
                        )));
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
                    if index != expected_idx {
                        return Err(EvalError::Runtime(problem_err(
                            Problem::TemplateArrayHasHole {
                                template_hole: BigInt::from(hole_number),
                                hole: BigInt::from(expected_idx),
                            },
                        )));
                    }
                    expected_idx += 1;
                }
                return Err(EvalError::Runtime(problem_err(
                    Problem::TemplateArrayHasHole {
                        template_hole: BigInt::from(hole_number),
                        hole: BigInt::from(expected_idx),
                    },
                )));
            }
            Ok(arr.entries().map(|(_, v)| v.clone()).collect())
        }
        other => Err(EvalError::Runtime(problem_err(
            Problem::TemplateArrayNotArray {
                template_hole: BigInt::from(hole_number),
                class_name: FlanStringAtom::from(other.class_name().as_ref()),
            },
        ))),
    }
}

/// Renders one non-array value according to the hole's directive and format
/// options (`TemplateRenderer.#textOf`).
pub(crate) fn render_value_by_directive(
    value: Option<&RuntimeValue>,
    directive: Option<&FlanStringAtom>,
    format_options: &BTreeMap<FlanStringAtom, RuntimeValue>,
    hole_number: usize,
) -> Result<FlanString, EvalError> {
    let Some(val) = value else {
        return Ok(FlanString::default());
    };
    let Some(dir) = directive else {
        return match val {
            RuntimeValue::Data(Value::String(s)) => Ok(s.clone()),
            other => {
                let empty = BTreeMap::new();
                Ok(render_value_in_format(DataFormatKind::Debug, other, &empty)?.into())
            }
        };
    };
    if dir.as_ascii() == Some("quote") {
        if !matches!(val, RuntimeValue::Data(Value::String(_))) {
            return Err(EvalError::Runtime(problem_err(
                Problem::TemplateQuoteNotString {
                    template_hole: BigInt::from(hole_number),
                    class_name: FlanStringAtom::from(val.class_name().as_ref()),
                },
            )));
        }
        let empty = BTreeMap::new();
        return Ok(render_value_in_format(DataFormatKind::Fval1, val, &empty)?.into());
    }
    let df = directive_format(dir).expect("directive already validated");
    Ok(render_value_in_format(df, val, format_options)?.into())
}

/// Returns the separator before element `at` of `count` elements in an `array`
/// hole (`TemplateRenderer.#sepBefore`).
pub(crate) fn sep_before(at: usize, count: usize, spec: &ArraySpec) -> &FlanStringAtom {
    static EMPTY: std::sync::OnceLock<FlanStringAtom> = std::sync::OnceLock::new();
    if at == 0 {
        EMPTY.get_or_init(FlanStringAtom::empty)
    } else if at + 1 < count {
        &spec.sep
    } else if count == 2 {
        &spec.pair_sep
    } else {
        &spec.last_sep
    }
}

/// Applies `maxWidth` truncation (using grapheme/control-string aware
/// [`truncate_atom_to_width`]) and `minWidth` right-padding, checking
/// `TextTooLong`.
pub(crate) fn apply_widths(
    mut text: FlanString,
    min_width: Option<&BigInt>,
    max_width: Option<&BigInt>,
) -> Result<FlanString, EvalError> {
    if let Some(max) = max_width
        && let Ok(max_cols) = usize::try_from(max)
    {
        text = truncate_atom_to_width(&text.to_atom(), max_cols).into();
    }

    if let Some(min) = min_width {
        let width = BigInt::from(display_width_of_string(&text));
        if &width < min {
            let padding = min - width;
            let cur_u16 = BigInt::from(text.utf16_len());
            if cur_u16 + &padding > BigInt::from(MAX_STRING_UTF16_LEN) {
                return Err(EvalError::Runtime(
                    problem_err(Problem::TextTooLong {
                        max: BigInt::from(MAX_STRING_UTF16_LEN),
                    })
                    .ending_run(),
                ));
            }
            let pad_count = usize::try_from(&padding).expect("checked <= MAX_STRING_UTF16_LEN");
            let mut buf = FlanStringAtomBuf::with_capacity(text.code_point_len() + pad_count);
            buf.push_string(&text);
            for _ in 0..pad_count {
                buf.push_char(' ');
            }
            text = buf.into_atom().into();
        }
    }

    Ok(text)
}

/// Appends `piece` to `buf`, raising `TextTooLong` if that would exceed
/// [`MAX_STRING_UTF16_LEN`].
pub(crate) fn push_checked_utf16(
    buf: &mut FlanStringBuf,
    piece: &FlanString,
) -> Result<(), EvalError> {
    if buf.push_within(piece, MAX_STRING_UTF16_LEN) {
        return Ok(());
    }
    Err(EvalError::Runtime(
        problem_err(Problem::TextTooLong {
            max: BigInt::from(MAX_STRING_UTF16_LEN),
        })
        .ending_run(),
    ))
}
