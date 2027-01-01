//! Pure iterative FVJ1 decoder, standard pickle validator (`KeyPair@1` and
//! `Unavailable@1`), and writer, ported from the JS implementation's `Fvj1Parser`,
//! `Fvj1Decoder`, `Fvj1Writer`, `StandardPickleTag`, and
//! `StandardPayloadProblem`.

use std::borrow::Cow;
use std::collections::BTreeMap;

use flan_data_model::{
    ArrayItem, FabricArray, FabricArrayBuilder, FabricMessage, FabricRecord, MAX_ARRAY_LENGTH,
    MAX_INT_BITS, MAX_SYMBOL_LENGTH, Problem, QuantNumber, RuntimeError, Value,
};
use flan_fval1::{
    ByteChunkSource, FIRST_PIECE_SIZE, MAX_DEPTH, OutputSink, STREAM_BLOCK_SIZE, SpanKind,
    StreamOrigin, StreamParseError, StreamUtf8Buf, SyntaxError, SyntaxLocation,
};
use flan_util::{
    FlanString, FlanStringAtom, content_of, content_of_string, decode_base64url, encode_base64url,
    is_tag, is_type_tag, lone_name_text_of_atom,
};
use num_bigint::BigInt;

use crate::problem_err;
use crate::runtime_array::ArrayView;
use crate::runtime_value::{RuntimeValue, ValueRef};

use super::json::{
    JsonNode, JsonScanner, JsonTokKind, LocatedNode, ValRef, format_visible_cp, json_float_text,
    json_string_text, read_json_node, trailing_token_error,
};

/// Maximum JSON container depth allowed when parsing FVJ1 (`(2 * MAX_DEPTH) + 2`).
const MAX_FVJ1_JSON_DEPTH: usize = (2 * MAX_DEPTH) + 2;

/// Standard FVJ1 quant units (`StandardQuantUnit.ALL`).
const STANDARD_QUANT_UNITS: &[(&str, &str)] = &[
    ("epochNsec", "EpochNsec@1"),
    ("epochDay", "EpochDay@1"),
    ("durationNsec", "DurationNsec@1"),
    ("durationDay", "DurationDay@1"),
];

/// Standard FVJ1 tags reserved for built-in types (cannot be used as user
/// pickle tags).
const FVJ1_STANDARD_TYPE_TAGS: &[&str] = &[
    "BigInt@1",
    "Bytes@1",
    "Hash@1",
    "Message@1",
    "SpecialNumber@1",
    "Symbol@1",
    "Undefined@1",
];

// ---------------------------------------------------------------------------
// Standard pickle tags (`KeyPair@1`, `Unavailable@1`) validation
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum StandardPickleKind {
    KeyPair,
    Unavailable,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum FieldType {
    String,
    Blob,
}

impl FieldType {
    fn class_name(self) -> &'static str {
        match self {
            Self::String => "String",
            Self::Blob => "Blob",
        }
    }

    fn fvj1_expected(self) -> &'static str {
        match self {
            Self::String => "a string",
            Self::Blob => "a `Bytes@1` value",
        }
    }

    fn matches(self, val: ValRef<'_>) -> bool {
        let norm = match val {
            ValRef::Runtime(RuntimeValue::Data(v)) => ValRef::Data(v),
            other => other,
        };
        matches!(
            (self, norm),
            (Self::String, ValRef::Data(Value::String(_)))
                | (Self::Blob, ValRef::Data(Value::Blob(_)))
        )
    }
}

struct FieldDef {
    key: &'static str,
    ty: FieldType,
    opt: bool,
    non_empty: bool,
}

const KEYPAIR_FIELDS: &[FieldDef] = &[
    FieldDef {
        key: "algorithm",
        ty: FieldType::String,
        opt: false,
        non_empty: true,
    },
    FieldDef {
        key: "publicKey",
        ty: FieldType::Blob,
        opt: false,
        non_empty: false,
    },
    FieldDef {
        key: "privateKey",
        ty: FieldType::Blob,
        opt: false,
        non_empty: false,
    },
];

/// Required keys for `KeyPair@1` in code-point order.
const KEYPAIR_REQUIRED_KEYS: &[&str] = &["algorithm", "privateKey", "publicKey"];

const UNAVAILABLE_FIELDS: &[FieldDef] = &[
    FieldDef {
        key: "reason",
        ty: FieldType::String,
        opt: false,
        non_empty: false,
    },
    FieldDef {
        key: "errorKind",
        ty: FieldType::String,
        opt: true,
        non_empty: false,
    },
    FieldDef {
        key: "message",
        ty: FieldType::String,
        opt: true,
        non_empty: false,
    },
];

const UNAVAILABLE_REQUIRED_KEYS: &[&str] = &["reason"];
const UNAVAILABLE_REASONS: &[&str] = &["pending", "syncing", "error"];
const UNAVAILABLE_ERROR_KINDS: &[&str] = &[
    "general",
    "schemaMismatch",
    "invalidInput",
    "network",
    "decode",
    "compile",
    "provider",
    "sync",
];

impl StandardPickleKind {
    fn from_tag(tag: &str) -> Option<Self> {
        match tag {
            "KeyPair@1" => Some(Self::KeyPair),
            "Unavailable@1" => Some(Self::Unavailable),
            _ => None,
        }
    }

    fn tag(self) -> &'static str {
        match self {
            Self::KeyPair => "KeyPair@1",
            Self::Unavailable => "Unavailable@1",
        }
    }

    fn fields(self) -> &'static [FieldDef] {
        match self {
            Self::KeyPair => KEYPAIR_FIELDS,
            Self::Unavailable => UNAVAILABLE_FIELDS,
        }
    }

    fn required_keys(self) -> &'static [&'static str] {
        match self {
            Self::KeyPair => KEYPAIR_REQUIRED_KEYS,
            Self::Unavailable => UNAVAILABLE_REQUIRED_KEYS,
        }
    }

    fn field_for(self, key: &str) -> Option<&'static FieldDef> {
        self.fields().iter().find(|f| f.key == key)
    }
}

struct StandardPayloadProblem {
    key: Option<FlanStringAtom>,
    detail: String,
    wrong_field_type: Option<FieldType>,
    not_record: bool,
}

fn a_class(class_name: &str) -> String {
    let article = if matches!(
        class_name.as_bytes().first(),
        Some(b'A' | b'E' | b'I' | b'O' | b'U')
    ) {
        "an"
    } else {
        "a"
    };
    format!("{article} `{}`", content_of(class_name))
}

fn val_class_name(val: ValRef<'_>) -> FlanStringAtom {
    match val {
        ValRef::Data(v) => FlanStringAtom::from(v.class_name()),
        ValRef::DataArray(_) => FlanStringAtom::from("Array"),
        ValRef::DataRecord(_) => FlanStringAtom::from("Record"),
        ValRef::Runtime(rv) => rv.class_name(),
    }
}

fn val_as_str(val: ValRef<'_>) -> Option<&FlanString> {
    match val {
        ValRef::Data(Value::String(s)) | ValRef::Runtime(RuntimeValue::Data(Value::String(s))) => {
            Some(s)
        }
        _ => None,
    }
}

/// Validates a standard pickle's payload matching `StandardPickleTag.payloadProblemOf`.
fn check_standard_pickle_payload(
    kind: StandardPickleKind,
    payload: ValRef<'_>,
) -> Option<StandardPayloadProblem> {
    let norm = match payload {
        ValRef::Runtime(RuntimeValue::Data(v)) => ValRef::Data(v),
        other => other,
    };

    let entries: Vec<(&FlanStringAtom, ValRef<'_>)> = match norm {
        ValRef::Data(Value::Record(rec)) | ValRef::DataRecord(rec) => {
            rec.iter().map(|(k, v)| (k, ValRef::Data(v))).collect()
        }
        ValRef::Runtime(RuntimeValue::RuntimeRecord(map)) => {
            map.iter().map(|(k, v)| (k, ValRef::Runtime(v))).collect()
        }
        other => {
            let actual = val_class_name(other);
            return Some(StandardPayloadProblem {
                key: None,
                detail: format!(
                    "expected {}; got a value of class `{}`.",
                    a_class("Record"),
                    lone_name_text_of_atom(&actual)
                ),
                wrong_field_type: None,
                not_record: true,
            });
        }
    };

    let required_keys = kind.required_keys();
    let mut required_seen = 0usize;
    let mut empty_key: Option<&FlanStringAtom> = None;

    for (key, val) in &entries {
        let field = key.as_ascii().and_then(|s| kind.field_for(s));
        let Some(field) = field else {
            return Some(StandardPayloadProblem {
                key: Some((*key).clone()),
                detail: format!("unexpected property `{}`.", content_of_string(key)),
                wrong_field_type: None,
                not_record: false,
            });
        };
        if !field.ty.matches(*val) {
            let actual = val_class_name(*val);
            return Some(StandardPayloadProblem {
                key: Some((*key).clone()),
                detail: format!(
                    "`{}` must be {}; got a value of class `{}`.",
                    content_of_string(key),
                    a_class(field.ty.class_name()),
                    lone_name_text_of_atom(&actual)
                ),
                wrong_field_type: Some(field.ty),
                not_record: false,
            });
        }
        if !field.opt {
            required_seen += 1;
        }
        if field.non_empty && empty_key.is_none() && val_as_str(*val).is_some_and(|s| s.is_empty())
        {
            empty_key = Some(key);
        }
    }

    if required_seen != required_keys.len() {
        for &req in required_keys {
            if !entries.iter().any(|(k, _)| k.as_ascii() == Some(req)) {
                return Some(StandardPayloadProblem {
                    key: None,
                    detail: format!("missing property `{}`.", content_of(req)),
                    wrong_field_type: None,
                    not_record: false,
                });
            }
        }
    }

    if let Some(ek) = empty_key {
        return Some(StandardPayloadProblem {
            key: Some(ek.clone()),
            detail: format!("`{}` must be non-empty.", content_of_string(ek)),
            wrong_field_type: None,
            not_record: false,
        });
    }

    if kind == StandardPickleKind::Unavailable {
        let get = |name: &str| {
            entries
                .iter()
                .find(|(k, _)| k.as_ascii() == Some(name))
                .and_then(|(_, v)| val_as_str(*v))
                .map(|text| text.to_atom())
        };
        let reason = get("reason").expect("required string checked");
        let error_kind = get("errorKind");
        let message = get("message");

        if !reason
            .as_ascii()
            .is_some_and(|r| UNAVAILABLE_REASONS.contains(&r))
        {
            return Some(StandardPayloadProblem {
                key: None,
                detail: format!(
                    "Unknown unavailable reason: `{}`.",
                    content_of_string(&reason)
                ),
                wrong_field_type: None,
                not_record: false,
            });
        }
        if reason.as_ascii() == Some("error") {
            let Some(ek) = &error_kind else {
                return Some(StandardPayloadProblem {
                    key: None,
                    detail: "Unavailable reason `error` requires an error kind.".to_string(),
                    wrong_field_type: None,
                    not_record: false,
                });
            };
            if !ek
                .as_ascii()
                .is_some_and(|k| UNAVAILABLE_ERROR_KINDS.contains(&k))
            {
                return Some(StandardPayloadProblem {
                    key: None,
                    detail: format!(
                        "Unknown unavailable error kind: `{}`.",
                        content_of_string(ek)
                    ),
                    wrong_field_type: None,
                    not_record: false,
                });
            }
        } else if error_kind.is_some() {
            return Some(StandardPayloadProblem {
                key: None,
                detail: format!(
                    "Unavailable reason `{}` does not take an error kind.",
                    content_of_string(&reason)
                ),
                wrong_field_type: None,
                not_record: false,
            });
        } else if message.is_some() {
            return Some(StandardPayloadProblem {
                key: None,
                detail: format!(
                    "Unavailable reason `{}` does not take a message.",
                    content_of_string(&reason)
                ),
                wrong_field_type: None,
                not_record: false,
            });
        }
    }

    None
}

// ---------------------------------------------------------------------------
// Iterative FVJ1 writer (`Fvj1Writer`)
// ---------------------------------------------------------------------------

fn encode_twos_complement(n: &BigInt) -> Vec<u8> {
    n.to_signed_bytes_be()
}

fn decode_twos_complement(bytes: &[u8]) -> Result<BigInt, &'static str> {
    if bytes.is_empty() {
        return Err("empty");
    }
    if bytes.len() > 1 {
        let first = bytes[0];
        let second = bytes[1];
        if (first == 0x00 && (second & 0x80) == 0) || (first == 0xff && (second & 0x80) != 0) {
            return Err("not_minimal");
        }
    }
    Ok(BigInt::from_signed_bytes_be(bytes))
}

/// Returns whether a value is plain JSON, with nothing which needs a tagged form, so that
/// it can be written under `/quote` (`Fvj1Writer.#isLiteral`). This looks no deeper than
/// the levels which may open. If there are more, writing the value is an error, by then or
/// before.
fn is_fvj1_literal(val: ValRef<'_>, max_levels: usize) -> bool {
    let mut stack: Vec<(ValRef<'_>, usize)> = vec![(val, max_levels)];
    while let Some((cur, levels)) = stack.pop() {
        let norm = match cur {
            ValRef::Runtime(RuntimeValue::Data(v)) => ValRef::Data(v),
            other => other,
        };
        match norm {
            ValRef::Data(Value::Null | Value::Boolean(_) | Value::String(_)) => {}
            ValRef::Data(Value::Float(f)) => {
                if !f.is_finite() || (*f == 0.0 && f.is_sign_negative()) {
                    return false;
                }
            }
            ValRef::Data(Value::Array(arr)) | ValRef::DataArray(arr) => {
                if arr.size() != arr.len() {
                    return false;
                }
                if levels == 0 {
                    continue;
                }
                for item in arr.items() {
                    if let ArrayItem::Value { value, .. } = item {
                        stack.push((ValRef::Data(value), levels - 1));
                    }
                }
            }
            ValRef::Data(Value::Record(rec)) | ValRef::DataRecord(rec) => {
                if levels == 0 {
                    continue;
                }
                for v in rec.values() {
                    stack.push((ValRef::Data(v), levels - 1));
                }
            }
            _ => return false,
        }
    }
    true
}

enum Fvj1WriteTask<'a> {
    Encode {
        val: ValRef<'a>,
        levels: usize,
        literal: bool,
    },
    EncodedString(SpanKind, &'a FlanStringAtom),
    Emit(SpanKind, Cow<'static, str>),
}

fn push_open_tagged(stack: &mut Vec<Fvj1WriteTask<'_>>, key: &str) {
    let full = if key.starts_with('/') {
        key.to_string()
    } else {
        format!("/{key}")
    };
    stack.push(Fvj1WriteTask::Emit(
        SpanKind::Punctuation,
        Cow::Borrowed(":"),
    ));
    stack.push(Fvj1WriteTask::Emit(
        SpanKind::Type,
        Cow::Owned(
            json_string_text(&FlanStringAtom::from(full), "fvj1")
                .expect("writer tag has no split surrogate pair"),
        ),
    ));
    stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("{")));
}

fn emit_open_tagged(sink: &mut dyn OutputSink, key: &str) {
    let full = if key.starts_with('/') {
        key.to_string()
    } else {
        format!("/{key}")
    };
    sink.emit(SpanKind::Delimiter, "{");
    sink.emit(
        SpanKind::Type,
        &json_string_text(&FlanStringAtom::from(full), "fvj1")
            .expect("writer tag has no split surrogate pair"),
    );
    sink.emit(SpanKind::Punctuation, ":");
}

fn check_fvj1_pickle_writable<'a>(
    tag: &'a FlanStringAtom,
    payload: ValRef<'_>,
) -> Result<&'a str, RuntimeError> {
    let tag_s = tag.as_ascii().unwrap_or("");
    if !is_type_tag(tag_s) {
        return Err(problem_err(Problem::TagNotWritable {
            format_name: FlanStringAtom::from("fvj1"),
            kind: FlanStringAtom::from("pickle"),
            tag: tag.clone(),
        }));
    }
    if FVJ1_STANDARD_TYPE_TAGS.contains(&tag_s) {
        return Err(problem_err(Problem::Fvj1TagIsStandardType {
            tag: tag.clone(),
        }));
    }
    if let Some(&(unit, _)) = STANDARD_QUANT_UNITS.iter().find(|&&(_, ft)| ft == tag_s) {
        return Err(problem_err(Problem::Fvj1TagIsQuantForm {
            tag: tag.clone(),
            unit: FlanStringAtom::from(unit),
        }));
    }
    if let Some(std_kind) = StandardPickleKind::from_tag(tag_s)
        && let Some(problem) = check_standard_pickle_payload(std_kind, payload)
    {
        return Err(problem_err(Problem::Fvj1PayloadInvalid {
            tag: tag.clone(),
            detail: FlanStringAtom::from(problem.detail),
        }));
    }
    Ok(tag_s)
}

pub(super) fn write_fvj1_value(
    value: &RuntimeValue,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    sink.emit(SpanKind::Prefix, "fvj1:");
    let mut stack: Vec<Fvj1WriteTask<'_>> = vec![Fvj1WriteTask::Encode {
        val: ValRef::Runtime(value),
        levels: MAX_DEPTH,
        literal: false,
    }];

    while let Some(task) = stack.pop() {
        if sink.should_stop() {
            return Ok(());
        }
        match task {
            Fvj1WriteTask::Emit(kind, text) => sink.emit(kind, &text),
            Fvj1WriteTask::EncodedString(kind, text) => {
                sink.emit(kind, &json_string_text(text, "fvj1")?);
            }
            Fvj1WriteTask::Encode {
                val,
                levels,
                literal,
            } => {
                let norm = match val {
                    ValRef::Runtime(RuntimeValue::Data(v)) => ValRef::Data(v),
                    other => other,
                };
                match norm {
                    ValRef::Data(Value::Null) => sink.emit(SpanKind::Null, "null"),
                    ValRef::Data(Value::Boolean(b)) => {
                        sink.emit(SpanKind::Boolean, if *b { "true" } else { "false" });
                    }
                    ValRef::Data(Value::String(s)) => {
                        sink.emit(SpanKind::String, &json_string_text(s, "fvj1")?);
                    }
                    ValRef::Data(Value::Float(f)) => {
                        if f.is_finite() && !(*f == 0.0 && f.is_sign_negative()) {
                            sink.emit(SpanKind::Float, &json_float_text(*f));
                        } else {
                            let special = if f.is_nan() {
                                "NaN"
                            } else if *f == f64::INFINITY {
                                "+Infinity"
                            } else if *f == f64::NEG_INFINITY {
                                "-Infinity"
                            } else {
                                "-0"
                            };
                            emit_open_tagged(sink, "SpecialNumber@1");
                            sink.emit(SpanKind::Float, &format!("\"{special}\""));
                            sink.emit(SpanKind::Delimiter, "}");
                        }
                    }
                    ValRef::Data(Value::Int(n)) => {
                        let encoded = encode_base64url(&encode_twos_complement(n.as_bigint()));
                        emit_open_tagged(sink, "BigInt@1");
                        sink.emit(SpanKind::Blob, &format!("\"{encoded}\""));
                        sink.emit(SpanKind::Delimiter, "}");
                    }
                    ValRef::Data(Value::Undefined) => {
                        emit_open_tagged(sink, "Undefined@1");
                        sink.emit(SpanKind::Null, "null");
                        sink.emit(SpanKind::Delimiter, "}");
                    }
                    ValRef::Data(Value::Char(_)) => {
                        return Err(problem_err(Problem::ClassNotWritable {
                            format_name: FlanStringAtom::from("fvj1"),
                            class_name: FlanStringAtom::from("Char"),
                        }));
                    }
                    ValRef::Data(Value::Symbol(sym)) => {
                        emit_open_tagged(sink, "Symbol@1");
                        sink.emit(SpanKind::Symbol, &json_string_text(sym.as_atom(), "fvj1")?);
                        sink.emit(SpanKind::Delimiter, "}");
                    }
                    ValRef::Data(Value::Blob(b)) => {
                        let encoded = encode_base64url(&b.to_bytes());
                        emit_open_tagged(sink, "Bytes@1");
                        sink.emit(SpanKind::Blob, &format!("\"{encoded}\""));
                        sink.emit(SpanKind::Delimiter, "}");
                    }
                    ValRef::Data(Value::Hash { tag, payload }) => {
                        let tag_s = tag.as_ascii().unwrap_or("");
                        if !is_tag(tag_s) {
                            return Err(problem_err(Problem::TagNotWritable {
                                format_name: FlanStringAtom::from("fvj1"),
                                kind: FlanStringAtom::from("hash"),
                                tag: tag.as_atom().clone(),
                            }));
                        }
                        let encoded = encode_base64url(payload.as_ref());
                        emit_open_tagged(sink, "Hash@1");
                        sink.emit(SpanKind::Delimiter, "{");
                        sink.emit(SpanKind::Key, "\"hash\"");
                        sink.emit(SpanKind::Punctuation, ":");
                        sink.emit(SpanKind::Blob, &format!("\"{encoded}\""));
                        sink.emit(SpanKind::Punctuation, ",");
                        sink.emit(SpanKind::Key, "\"tag\"");
                        sink.emit(SpanKind::Punctuation, ":");
                        sink.emit(SpanKind::Type, &json_string_text(tag.as_atom(), "fvj1")?);
                        sink.emit(SpanKind::Delimiter, "}");
                        sink.emit(SpanKind::Delimiter, "}");
                    }
                    ValRef::Data(Value::Quant { unit, value: qval }) => {
                        let unit_s = unit.as_ascii().unwrap_or("");
                        let Some(&(_, fvj1_tag)) =
                            STANDARD_QUANT_UNITS.iter().find(|&&(u, _)| u == unit_s)
                        else {
                            return Err(problem_err(Problem::Fvj1QuantUnitUnsupported {
                                unit: unit.as_atom().clone(),
                                units: STANDARD_QUANT_UNITS
                                    .iter()
                                    .map(|&(u, _)| FlanStringAtom::from(u))
                                    .collect(),
                            }));
                        };
                        let QuantNumber::Int(n) = qval else {
                            return Err(problem_err(Problem::Fvj1QuantValueNotInt {
                                unit: unit.as_atom().clone(),
                                class_name: FlanStringAtom::from("Float"),
                            }));
                        };
                        let encoded = encode_base64url(&encode_twos_complement(n.as_bigint()));
                        emit_open_tagged(sink, fvj1_tag);
                        sink.emit(SpanKind::Blob, &format!("\"{encoded}\""));
                        sink.emit(SpanKind::Delimiter, "}");
                    }
                    ValRef::Data(Value::Array(arr)) | ValRef::DataArray(arr) => {
                        if levels == 0 {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        sink.emit(SpanKind::Delimiter, "[");
                        stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("]")));
                        let items: Vec<ArrayItem<'_>> = arr.items().collect();
                        let total = items.len();
                        for (idx, item) in items.into_iter().enumerate().rev() {
                            if idx + 1 < total {
                                stack.push(Fvj1WriteTask::Emit(
                                    SpanKind::Punctuation,
                                    Cow::Borrowed(","),
                                ));
                            }
                            match item {
                                ArrayItem::Value { value, .. } => {
                                    stack.push(Fvj1WriteTask::Encode {
                                        val: ValRef::Data(value),
                                        levels: levels.saturating_sub(1),
                                        literal,
                                    });
                                }
                                ArrayItem::Holes { count, .. } => {
                                    stack.push(Fvj1WriteTask::Emit(
                                        SpanKind::Delimiter,
                                        Cow::Borrowed("}"),
                                    ));
                                    stack.push(Fvj1WriteTask::Emit(
                                        SpanKind::Int,
                                        Cow::Owned(count.to_string()),
                                    ));
                                    push_open_tagged(&mut stack, "/hole");
                                }
                            }
                        }
                    }
                    ValRef::Data(Value::Record(rec)) | ValRef::DataRecord(rec) => {
                        if levels == 0 {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        let mut child_literal = literal;
                        if !literal {
                            let has_reserved = rec.keys().any(|k| k.starts_with("/"));
                            if has_reserved {
                                if is_fvj1_literal(ValRef::DataRecord(rec), levels) {
                                    emit_open_tagged(sink, "/quote");
                                    child_literal = true;
                                } else {
                                    emit_open_tagged(sink, "/object");
                                }
                                stack.push(Fvj1WriteTask::Emit(
                                    SpanKind::Delimiter,
                                    Cow::Borrowed("}"),
                                ));
                            }
                        }
                        sink.emit(SpanKind::Delimiter, "{");
                        stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
                        let total = rec.len();
                        for (idx, (k, v)) in rec.iter().enumerate().rev() {
                            if idx + 1 < total {
                                stack.push(Fvj1WriteTask::Emit(
                                    SpanKind::Punctuation,
                                    Cow::Borrowed(","),
                                ));
                            }
                            stack.push(Fvj1WriteTask::Encode {
                                val: ValRef::Data(v),
                                levels: levels.saturating_sub(1),
                                literal: child_literal,
                            });
                            stack.push(Fvj1WriteTask::Emit(
                                SpanKind::Punctuation,
                                Cow::Borrowed(":"),
                            ));
                            stack.push(Fvj1WriteTask::EncodedString(SpanKind::Key, k));
                        }
                    }
                    // Both pure and runtime messages delegate their `args` and
                    // `keywords` to the ordinary array and record frames so
                    // `/quote` escaping, depth accounting, and unencodable
                    // argument diagnostics match `Fvj1Writer.#message`.
                    ValRef::Data(Value::Message(msg)) => {
                        if levels == 0 {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        push_message_write_tasks(
                            sink,
                            &mut stack,
                            msg.name(),
                            ValRef::DataArray(msg.args()),
                            ValRef::DataRecord(msg.keywords()),
                            levels - 1,
                        );
                    }
                    ValRef::Runtime(RuntimeValue::RuntimeMessage(msg)) => {
                        if levels == 0 {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        push_message_write_tasks(
                            sink,
                            &mut stack,
                            &msg.name,
                            ValRef::Runtime(&msg.args),
                            ValRef::Runtime(&msg.keywords),
                            levels - 1,
                        );
                    }
                    ValRef::Data(Value::Pickle(p)) => {
                        if levels == 0 {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        let tag_s = check_fvj1_pickle_writable(p.tag(), ValRef::Data(p.payload()))?;
                        emit_open_tagged(sink, tag_s);
                        stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
                        stack.push(Fvj1WriteTask::Encode {
                            val: ValRef::Data(p.payload()),
                            levels: levels - 1,
                            literal: false,
                        });
                    }
                    ValRef::Runtime(RuntimeValue::RuntimeArray(arr)) => {
                        if levels == 0 {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        sink.emit(SpanKind::Delimiter, "[");
                        stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("]")));
                        let mut pieces: Vec<Result<ValueRef<'_>, usize>> = Vec::new();
                        let mut cursor = 0usize;
                        for (idx, elem) in ArrayView::Runtime(arr).elements() {
                            if idx > cursor {
                                pieces.push(Err(idx - cursor));
                            }
                            pieces.push(Ok(elem));
                            cursor = idx + 1;
                        }
                        if arr.len() > cursor {
                            pieces.push(Err(arr.len() - cursor));
                        }
                        let total = pieces.len();
                        for (idx, piece) in pieces.into_iter().enumerate().rev() {
                            if idx + 1 < total {
                                stack.push(Fvj1WriteTask::Emit(
                                    SpanKind::Punctuation,
                                    Cow::Borrowed(","),
                                ));
                            }
                            match piece {
                                Ok(elem) => stack.push(Fvj1WriteTask::Encode {
                                    val: ValRef::from(elem),
                                    levels: levels - 1,
                                    literal: false,
                                }),
                                Err(count) => {
                                    stack.push(Fvj1WriteTask::Emit(
                                        SpanKind::Delimiter,
                                        Cow::Borrowed("}"),
                                    ));
                                    stack.push(Fvj1WriteTask::Emit(
                                        SpanKind::Int,
                                        Cow::Owned(count.to_string()),
                                    ));
                                    push_open_tagged(&mut stack, "/hole");
                                }
                            }
                        }
                    }
                    ValRef::Runtime(RuntimeValue::RuntimeRecord(map)) => {
                        if levels == 0 {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        let has_reserved = map.keys().any(|k| k.starts_with("/"));
                        if has_reserved {
                            emit_open_tagged(sink, "/object");
                            stack
                                .push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
                        }
                        sink.emit(SpanKind::Delimiter, "{");
                        stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
                        let total = map.len();
                        for (idx, (k, v)) in map.iter().enumerate().rev() {
                            if idx + 1 < total {
                                stack.push(Fvj1WriteTask::Emit(
                                    SpanKind::Punctuation,
                                    Cow::Borrowed(","),
                                ));
                            }
                            stack.push(Fvj1WriteTask::Encode {
                                val: ValRef::Runtime(v),
                                levels: levels - 1,
                                literal: false,
                            });
                            stack.push(Fvj1WriteTask::Emit(
                                SpanKind::Punctuation,
                                Cow::Borrowed(":"),
                            ));
                            stack.push(Fvj1WriteTask::EncodedString(SpanKind::Key, k));
                        }
                    }
                    ValRef::Runtime(RuntimeValue::RuntimePickle(p)) => {
                        if levels == 0 {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        let tag_s =
                            check_fvj1_pickle_writable(&p.tag, ValRef::Runtime(&p.payload))?;
                        emit_open_tagged(sink, tag_s);
                        stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
                        stack.push(Fvj1WriteTask::Encode {
                            val: ValRef::Runtime(&p.payload),
                            levels: levels - 1,
                            literal: false,
                        });
                    }
                    ValRef::Runtime(other) => {
                        return Err(problem_err(Problem::ClassNotWritable {
                            format_name: FlanStringAtom::from("fvj1"),
                            class_name: other.class_name(),
                        }));
                    }
                }
            }
        }
    }
    Ok(())
}

fn push_message_write_tasks<'a>(
    sink: &mut dyn OutputSink,
    stack: &mut Vec<Fvj1WriteTask<'a>>,
    name: &'a FlanStringAtom,
    args: ValRef<'a>,
    keywords: ValRef<'a>,
    child_levels: usize,
) {
    emit_open_tagged(sink, "Message@1");
    sink.emit(SpanKind::Delimiter, "{");
    sink.emit(SpanKind::Key, "\"args\"");
    sink.emit(SpanKind::Punctuation, ":");
    stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
    stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
    stack.push(Fvj1WriteTask::EncodedString(SpanKind::Symbol, name));
    stack.push(Fvj1WriteTask::Emit(
        SpanKind::Punctuation,
        Cow::Borrowed(":"),
    ));
    stack.push(Fvj1WriteTask::Emit(
        SpanKind::Key,
        Cow::Borrowed("\"name\""),
    ));
    stack.push(Fvj1WriteTask::Emit(
        SpanKind::Punctuation,
        Cow::Borrowed(","),
    ));
    stack.push(Fvj1WriteTask::Encode {
        val: keywords,
        levels: child_levels,
        literal: false,
    });
    stack.push(Fvj1WriteTask::Emit(
        SpanKind::Punctuation,
        Cow::Borrowed(":"),
    ));
    stack.push(Fvj1WriteTask::Emit(
        SpanKind::Key,
        Cow::Borrowed("\"keywords\""),
    ));
    stack.push(Fvj1WriteTask::Emit(
        SpanKind::Punctuation,
        Cow::Borrowed(","),
    ));
    stack.push(Fvj1WriteTask::Encode {
        val: args,
        levels: child_levels,
        literal: false,
    });
}

// ---------------------------------------------------------------------------
// Iterative FVJ1 parser and decoder (`Fvj1Parser`, `Fvj1Decoder`)
// ---------------------------------------------------------------------------

pub(super) fn parse_fvj1_value(text: &[u8]) -> Result<Value, SyntaxError> {
    let mut scanner = JsonScanner::new(text, false);
    scanner.skip_ws()?;
    if scanner.peek_byte().is_none() {
        return Err(SyntaxError::no_value(scanner.loc()));
    }
    if !scanner.starts_with_ascii("fvj1:") {
        return Err(SyntaxError::new(
            "Expected the `fvj1:` prefix.",
            scanner.loc(),
        ));
    }
    for _ in 0..5 {
        scanner.bump();
    }
    read_only_value(&mut scanner)
}

pub(super) fn parse_fvj1_next_from_stream(
    source: &mut dyn ByteChunkSource,
    origin: StreamOrigin,
) -> Result<(Option<Value>, usize), StreamParseError> {
    let stream = StreamUtf8Buf::new(source, None, origin, FIRST_PIECE_SIZE);
    let mut scanner = JsonScanner::from_stream(stream, false);
    let res = (|| -> Result<Option<Value>, SyntaxError> {
        scanner.skip_ws()?;
        if scanner.peek_byte().is_none() {
            return Ok(None);
        }
        if !scanner.starts_with_ascii("fvj1:") {
            return Err(SyntaxError::new(
                "Expected the `fvj1:` prefix.",
                scanner.loc(),
            ));
        }
        for _ in 0..5 {
            scanner.bump();
        }
        let root = read_json_node(&mut scanner, MAX_FVJ1_JSON_DEPTH)?;
        Ok(Some(decode_fvj1_node(root.node, root.loc)?))
    })();
    if let Some(err) = scanner.take_stream_error() {
        return Err(err);
    }
    Ok((res?, scanner.pos()))
}

pub(super) fn parse_fvj1_one_from_stream(
    source: &mut dyn ByteChunkSource,
    origin: StreamOrigin,
) -> Result<Value, StreamParseError> {
    let stream = StreamUtf8Buf::new(source, None, origin, STREAM_BLOCK_SIZE);
    let mut scanner = JsonScanner::from_stream(stream, false);
    let res = (|| -> Result<Value, SyntaxError> {
        scanner.skip_ws()?;
        if scanner.peek_byte().is_none() {
            return Err(SyntaxError::no_value(scanner.loc()));
        }
        if !scanner.starts_with_ascii("fvj1:") {
            return Err(SyntaxError::new(
                "Expected the `fvj1:` prefix.",
                scanner.loc(),
            ));
        }
        for _ in 0..5 {
            scanner.bump();
        }
        read_only_value(&mut scanner)
    })();
    if let Some(err) = scanner.take_stream_error() {
        return Err(err);
    }
    Ok(res?)
}

/// Reads the value after the prefix, which must be the last thing in the text.
/// If the value is wrong and something follows it too, the error is the one about the value, which
/// is first in the text.
fn read_only_value(scanner: &mut JsonScanner<'_>) -> Result<Value, SyntaxError> {
    let root = read_json_node(scanner, MAX_FVJ1_JSON_DEPTH)?;
    let value = decode_fvj1_node(root.node, root.loc)?;
    let trailing = scanner.next_token()?;
    if !matches!(trailing.kind, JsonTokKind::End) {
        return Err(trailing_token_error(scanner, trailing));
    }
    Ok(value)
}

enum Fvj1DecodeFrame {
    Array {
        items: std::vec::IntoIter<LocatedNode>,
        builder: FabricArrayBuilder,
        literal: bool,
    },
    Record {
        entries: std::vec::IntoIter<(FlanStringAtom, SyntaxLocation, LocatedNode)>,
        map: BTreeMap<FlanStringAtom, Value>,
        pending_key: Option<FlanStringAtom>,
        literal: bool,
    },
    Pickle {
        tag: FlanStringAtom,
        standard: Option<StandardPickleKind>,
        state_loc: SyntaxLocation,
        entry_locs: Option<Vec<(FlanStringAtom, SyntaxLocation, SyntaxLocation)>>,
    },
    MessageArgs {
        name: FlanStringAtom,
        args_loc: SyntaxLocation,
        keywords_node: Option<LocatedNode>,
    },
    MessageKeywords {
        name: FlanStringAtom,
        args: FabricArray,
        kw_loc: SyntaxLocation,
    },
}

fn bad_state(tag: &str, reason: impl std::fmt::Display, loc: SyntaxLocation) -> SyntaxError {
    SyntaxError::new(format!("Bad state for `{tag}`: {reason}"), loc)
}

/// Validates and decodes an FVJ1 base64url string in the exact priority order
/// specified by `docs/formats/fvj1.md:157-175`:
/// 1. Padding (`=` only at end, valid count completing a multiple of 4)
/// 2. Length before padding (`len % 4 != 1`)
/// 3. Alphabet (first character outside `[A-Za-z0-9_-]`)
/// 4. Canonical leftover bits (zero)
fn decode_fvj1_base64url(
    tag: &str,
    s: &FlanStringAtom,
    loc: SyntaxLocation,
) -> Result<Vec<u8>, SyntaxError> {
    let cps: Vec<u32> = s.code_points().collect();
    // 1. Padding check
    if let Some(first_eq) = cps.iter().position(|&cp| cp == b'=' as u32) {
        let pad_len = cps.len() - first_eq;
        let all_eq = cps[first_eq..].iter().all(|&cp| cp == b'=' as u32);
        let valid_pad = all_eq
            && (pad_len == 1 || pad_len == 2)
            && cps.len().is_multiple_of(4)
            && first_eq >= 2;
        if !valid_pad {
            return Err(bad_state(tag, "Invalid base64url padding.", loc));
        }
    }
    let body_len = cps
        .iter()
        .position(|&cp| cp == b'=' as u32)
        .unwrap_or(cps.len());
    // 2. Length before padding
    if body_len % 4 == 1 {
        return Err(bad_state(tag, "Invalid base64url length.", loc));
    }
    // 3. Character alphabet
    for &cp in &cps[..body_len] {
        let ok = cp < 0x80
            && matches!(
                cp as u8,
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_'
            );
        if !ok {
            return Err(bad_state(
                tag,
                format!("Invalid base64url character: `{}`.", format_visible_cp(cp)),
                loc,
            ));
        }
    }
    // 4. Decode and verify canonical leftover bits
    let raw = s.as_ascii().expect("validated ASCII base64url");
    let body = &raw[..body_len];
    decode_base64url(body).map_err(|_| {
        bad_state(
            tag,
            "Non-canonical base64url: leftover bits are not zero.",
            loc,
        )
    })
}

fn decode_fvj1_int(tag: &str, state: &JsonNode, loc: SyntaxLocation) -> Result<Value, SyntaxError> {
    let JsonNode::String(s) = state else {
        return Err(bad_state(tag, "expected a string.", loc));
    };
    let bytes = decode_fvj1_base64url(tag, s, loc.clone())?;
    let bi = decode_twos_complement(&bytes).map_err(|kind| match kind {
        "empty" => bad_state(tag, "an integer needs at least one byte.", loc.clone()),
        _ => bad_state(tag, "integer bytes are not minimal.", loc.clone()),
    })?;
    if bytes.len() as u64 * 8 > MAX_INT_BITS + 8 {
        return Err(SyntaxError::int_too_large(MAX_INT_BITS, loc));
    }
    Value::checked_int(bi).map_err(|_| SyntaxError::int_too_large(MAX_INT_BITS, loc))
}

fn check_standard_pickle_state(
    kind: StandardPickleKind,
    state_loc: SyntaxLocation,
    entry_locs: Option<&[(FlanStringAtom, SyntaxLocation, SyntaxLocation)]>,
    payload: &Value,
) -> Result<(), SyntaxError> {
    let Some(problem) = check_standard_pickle_payload(kind, ValRef::Data(payload)) else {
        return Ok(());
    };
    let tag = kind.tag();
    if problem.not_record {
        return Err(bad_state(tag, "expected an object.", state_loc));
    }
    let Some(key) = &problem.key else {
        return Err(bad_state(tag, problem.detail, state_loc));
    };
    let entry = entry_locs.and_then(|list| list.iter().find(|(k, _, _)| k == key));
    let Some((_, key_loc, val_loc)) = entry else {
        return Err(bad_state(tag, problem.detail, state_loc));
    };
    if key.as_ascii().and_then(|s| kind.field_for(s)).is_none() {
        return Err(bad_state(tag, problem.detail, key_loc.clone()));
    }
    if let Some(expected_ty) = problem.wrong_field_type {
        return Err(bad_state(
            tag,
            format!(
                "`{}` must be {}.",
                content_of_string(key),
                expected_ty.fvj1_expected()
            ),
            val_loc.clone(),
        ));
    }
    Err(bad_state(tag, problem.detail, val_loc.clone()))
}

fn is_hole_count_text(raw: &str) -> bool {
    let b = raw.as_bytes();
    matches!(b.first(), Some(b'1'..=b'9')) && b[1..].iter().all(u8::is_ascii_digit)
}

fn decode_fvj1_node(root: JsonNode, root_loc: SyntaxLocation) -> Result<Value, SyntaxError> {
    let mut stack: Vec<Fvj1DecodeFrame> = Vec::new();
    let mut current: Option<(JsonNode, bool, SyntaxLocation)> = Some((root, false, root_loc));

    loop {
        let (mut cur_node, literal, loc) = current.take().expect("node");
        let mut produced: Option<Value> = match &mut cur_node {
            JsonNode::Null => Some(Value::Null),
            JsonNode::Bool(b) => Some(Value::Boolean(*b)),
            JsonNode::Number { value, .. } => {
                if *value == 0.0 && value.is_sign_negative() {
                    return Err(SyntaxError::new(
                        "Negative zero must be written as `SpecialNumber@1`.",
                        loc,
                    ));
                }
                Some(Value::Float(*value))
            }
            JsonNode::String(s) => Some(Value::string(std::mem::take(s))),
            JsonNode::Array(items) => {
                if stack.len() >= MAX_DEPTH {
                    return Err(SyntaxError::nesting_too_deep(MAX_DEPTH, loc));
                }
                stack.push(Fvj1DecodeFrame::Array {
                    items: std::mem::take(items).into_iter(),
                    builder: FabricArrayBuilder::new(),
                    literal,
                });
                None
            }
            JsonNode::Object(entries) if literal => {
                if stack.len() >= MAX_DEPTH {
                    return Err(SyntaxError::nesting_too_deep(MAX_DEPTH, loc));
                }
                stack.push(Fvj1DecodeFrame::Record {
                    entries: std::mem::take(entries).into_iter(),
                    map: BTreeMap::new(),
                    pending_key: None,
                    literal: true,
                });
                None
            }
            JsonNode::Object(entries) => {
                let mut entries = std::mem::take(entries);
                let reserved_idx = entries.iter().position(|(k, _, _)| k.starts_with("/"));
                if let Some(ridx) = reserved_idx {
                    if entries.len() != 1 {
                        let (k, kl, _) = &entries[ridx];
                        return Err(SyntaxError::new(
                            format!(
                                "Reserved key `{}` must be the only key of its object.",
                                content_of_string(k)
                            ),
                            kl.clone(),
                        ));
                    }
                    let (key, kloc, mut val_located) = entries.pop().unwrap();
                    let val_loc = val_located.loc;
                    let val_node = &mut val_located.node;
                    match key.as_ascii() {
                        Some("/") => {
                            return Err(SyntaxError::new(
                                "Reserved key `/` must name a tag.",
                                kloc,
                            ));
                        }
                        Some("/hole") => {
                            return Err(SyntaxError::new(
                                "`/hole` must be an array element.",
                                kloc,
                            ));
                        }
                        Some("/object") => {
                            let JsonNode::Object(ref mut inner) = *val_node else {
                                return Err(SyntaxError::new(
                                    "`/object` must hold an object.",
                                    val_loc,
                                ));
                            };
                            if stack.len() >= MAX_DEPTH {
                                return Err(SyntaxError::nesting_too_deep(MAX_DEPTH, loc));
                            }
                            stack.push(Fvj1DecodeFrame::Record {
                                entries: std::mem::take(inner).into_iter(),
                                map: BTreeMap::new(),
                                pending_key: None,
                                literal: false,
                            });
                            None
                        }
                        Some("/quote") => {
                            let inner = std::mem::replace(val_node, JsonNode::Null);
                            current = Some((inner, true, val_loc));
                            continue;
                        }
                        Some("/Undefined@1") => {
                            if !matches!(*val_node, JsonNode::Null) {
                                return Err(bad_state("Undefined@1", "expected `null`.", val_loc));
                            }
                            Some(Value::Undefined)
                        }
                        Some("/Symbol@1") => {
                            let JsonNode::String(ref mut s) = *val_node else {
                                return Err(bad_state("Symbol@1", "expected a string.", val_loc));
                            };
                            let s = std::mem::take(s);
                            if s.code_point_len() > MAX_SYMBOL_LENGTH {
                                return Err(bad_state(
                                    "Symbol@1",
                                    format!(
                                        "a symbol's string is at most {MAX_SYMBOL_LENGTH} code points."
                                    ),
                                    val_loc,
                                ));
                            }
                            Some(Value::symbol(s).expect("checked length"))
                        }
                        Some("/SpecialNumber@1") => {
                            let JsonNode::String(ref s) = *val_node else {
                                return Err(bad_state(
                                    "SpecialNumber@1",
                                    "expected a string.",
                                    val_loc,
                                ));
                            };
                            let f = match s.as_ascii() {
                                Some("NaN") => f64::NAN,
                                Some("+Infinity") => f64::INFINITY,
                                Some("-Infinity") => f64::NEG_INFINITY,
                                Some("-0") => -0.0,
                                _ => {
                                    return Err(bad_state(
                                        "SpecialNumber@1",
                                        "expected one of `\"-0\"`, `\"NaN\"`, `\"+Infinity\"`, `\"-Infinity\"`.",
                                        val_loc,
                                    ));
                                }
                            };
                            Some(Value::Float(f))
                        }
                        Some("/BigInt@1") => Some(decode_fvj1_int("BigInt@1", val_node, val_loc)?),
                        Some("/Bytes@1") => {
                            let JsonNode::String(ref s) = *val_node else {
                                return Err(bad_state("Bytes@1", "expected a string.", val_loc));
                            };
                            let bytes = decode_fvj1_base64url("Bytes@1", s, val_loc)?;
                            Some(Value::blob(bytes))
                        }
                        Some("/Hash@1") => {
                            let JsonNode::Object(ref mut obj) = *val_node else {
                                return Err(bad_state("Hash@1", "expected an object.", val_loc));
                            };
                            let mut hash_node: Option<LocatedNode> = None;
                            let mut tag_node: Option<LocatedNode> = None;
                            for (k, prop_kloc, v) in std::mem::take(obj) {
                                match k.as_ascii() {
                                    Some("hash") => hash_node = Some(v),
                                    Some("tag") => tag_node = Some(v),
                                    _ => {
                                        return Err(bad_state(
                                            "Hash@1",
                                            format!(
                                                "unexpected property `{}`.",
                                                content_of_string(&k)
                                            ),
                                            prop_kloc,
                                        ));
                                    }
                                }
                            }
                            let Some(hash_v) = hash_node else {
                                return Err(bad_state(
                                    "Hash@1",
                                    "missing property `hash`.",
                                    val_loc,
                                ));
                            };
                            let Some(tag_v) = tag_node else {
                                return Err(bad_state(
                                    "Hash@1",
                                    "missing property `tag`.",
                                    val_loc,
                                ));
                            };
                            let JsonNode::String(ref hs) = hash_v.node else {
                                return Err(bad_state(
                                    "Hash@1",
                                    "`hash` must be a string.",
                                    hash_v.loc,
                                ));
                            };
                            let bytes = decode_fvj1_base64url("Hash@1", hs, hash_v.loc)?;
                            let JsonNode::String(ref ts) = tag_v.node else {
                                return Err(bad_state(
                                    "Hash@1",
                                    "`tag` must be a string.",
                                    tag_v.loc,
                                ));
                            };
                            if !ts.as_ascii().is_some_and(is_tag) {
                                return Err(bad_state(
                                    "Hash@1",
                                    "`tag` is outside the tag syntax.",
                                    tag_v.loc,
                                ));
                            }
                            Some(Value::hash(ts.clone(), bytes).expect("validated tag"))
                        }
                        Some("/Message@1") => {
                            let JsonNode::Object(ref mut obj) = *val_node else {
                                return Err(bad_state("Message@1", "expected an object.", val_loc));
                            };
                            let mut args_node: Option<LocatedNode> = None;
                            let mut kw_node: Option<LocatedNode> = None;
                            let mut name_node: Option<LocatedNode> = None;
                            for (k, prop_kloc, v) in std::mem::take(obj) {
                                match k.as_ascii() {
                                    Some("args") => args_node = Some(v),
                                    Some("keywords") => kw_node = Some(v),
                                    Some("name") => name_node = Some(v),
                                    _ => {
                                        return Err(bad_state(
                                            "Message@1",
                                            format!(
                                                "unexpected property `{}`.",
                                                content_of_string(&k)
                                            ),
                                            prop_kloc,
                                        ));
                                    }
                                }
                            }
                            let Some(args) = args_node else {
                                return Err(bad_state(
                                    "Message@1",
                                    "missing property `args`.",
                                    val_loc,
                                ));
                            };
                            let Some(kw) = kw_node else {
                                return Err(bad_state(
                                    "Message@1",
                                    "missing property `keywords`.",
                                    val_loc,
                                ));
                            };
                            let Some(name_v) = name_node else {
                                return Err(bad_state(
                                    "Message@1",
                                    "missing property `name`.",
                                    val_loc,
                                ));
                            };
                            let JsonNode::String(ref msg_name) = name_v.node else {
                                return Err(bad_state(
                                    "Message@1",
                                    "`name` must be a string.",
                                    name_v.loc,
                                ));
                            };
                            let msg_name = msg_name.clone();
                            if msg_name.code_point_len() > MAX_SYMBOL_LENGTH {
                                return Err(bad_state(
                                    "Message@1",
                                    format!("`name` is at most {MAX_SYMBOL_LENGTH} code points."),
                                    name_v.loc,
                                ));
                            }
                            if !matches!(args.node, JsonNode::Array(_)) {
                                return Err(bad_state(
                                    "Message@1",
                                    "`args` must be an array.",
                                    args.loc,
                                ));
                            }
                            if !matches!(kw.node, JsonNode::Object(_)) {
                                return Err(bad_state(
                                    "Message@1",
                                    "`keywords` must be a record.",
                                    kw.loc,
                                ));
                            }
                            if stack.len() >= MAX_DEPTH {
                                return Err(SyntaxError::nesting_too_deep(MAX_DEPTH, loc));
                            }
                            let args_loc = args.loc.clone();
                            stack.push(Fvj1DecodeFrame::MessageArgs {
                                name: msg_name,
                                args_loc,
                                keywords_node: Some(kw),
                            });
                            current = Some((args.node, false, args.loc));
                            continue;
                        }
                        Some(other) => {
                            let tag = &other[1..];
                            if let Some(&(unit, _)) =
                                STANDARD_QUANT_UNITS.iter().find(|&&(_, ft)| ft == tag)
                            {
                                let Value::Int(n) =
                                    decode_fvj1_int(tag, val_node, val_loc.clone())?
                                else {
                                    unreachable!("decode_fvj1_int always returns Value::Int")
                                };
                                Some(
                                    Value::quant(FlanStringAtom::from(unit), QuantNumber::Int(n))
                                        .expect("standard quant unit fits symbol"),
                                )
                            } else {
                                if !is_type_tag(tag) {
                                    return Err(SyntaxError::new(
                                        format!(
                                            "Reserved key `{}` must be a type tag.",
                                            content_of(other)
                                        ),
                                        kloc,
                                    ));
                                }
                                if stack.len() >= MAX_DEPTH {
                                    return Err(SyntaxError::nesting_too_deep(MAX_DEPTH, loc));
                                }
                                let standard = StandardPickleKind::from_tag(tag);
                                let entry_locs = if standard.is_some() {
                                    if let JsonNode::Object(ref obj) = *val_node {
                                        Some(
                                            obj.iter()
                                                .map(|(k, kl, v)| {
                                                    (k.clone(), kl.clone(), v.loc.clone())
                                                })
                                                .collect(),
                                        )
                                    } else {
                                        None
                                    }
                                } else {
                                    None
                                };
                                stack.push(Fvj1DecodeFrame::Pickle {
                                    tag: FlanStringAtom::from(tag),
                                    standard,
                                    state_loc: val_loc.clone(),
                                    entry_locs,
                                });
                                let inner = std::mem::replace(val_node, JsonNode::Null);
                                current = Some((inner, false, val_loc));
                                continue;
                            }
                        }
                        None => {
                            return Err(SyntaxError::new(
                                format!(
                                    "Reserved key `{}` must be a type tag.",
                                    content_of_string(&key)
                                ),
                                kloc,
                            ));
                        }
                    }
                } else {
                    if stack.len() >= MAX_DEPTH {
                        return Err(SyntaxError::nesting_too_deep(MAX_DEPTH, loc));
                    }
                    stack.push(Fvj1DecodeFrame::Record {
                        entries: entries.into_iter(),
                        map: BTreeMap::new(),
                        pending_key: None,
                        literal: false,
                    });
                    None
                }
            }
        };

        loop {
            if let Some(val) = produced.take() {
                let Some(top) = stack.last_mut() else {
                    return Ok(val);
                };
                match top {
                    Fvj1DecodeFrame::Array { builder, .. } => {
                        builder.push_value(val).map_err(|_| {
                            SyntaxError::array_too_long(MAX_ARRAY_LENGTH, SyntaxLocation::default())
                        })?;
                    }
                    Fvj1DecodeFrame::Record {
                        map, pending_key, ..
                    } => {
                        let k = pending_key.take().expect("pending key");
                        map.insert(k, val);
                    }
                    Fvj1DecodeFrame::Pickle { .. } => {
                        let Some(Fvj1DecodeFrame::Pickle {
                            tag,
                            standard,
                            state_loc,
                            entry_locs,
                        }) = stack.pop()
                        else {
                            unreachable!()
                        };
                        if let Some(std_kind) = standard {
                            check_standard_pickle_state(
                                std_kind,
                                state_loc,
                                entry_locs.as_deref(),
                                &val,
                            )?;
                        }
                        produced = Some(Value::pickle(tag, val).expect("type tag fits symbol"));
                        continue;
                    }
                    Fvj1DecodeFrame::MessageArgs { .. } => {
                        let Some(Fvj1DecodeFrame::MessageArgs {
                            name,
                            args_loc,
                            mut keywords_node,
                        }) = stack.pop()
                        else {
                            unreachable!()
                        };
                        let Value::Array(arr) = val else {
                            return Err(bad_state(
                                "Message@1",
                                "`args` must be an array.",
                                args_loc,
                            ));
                        };
                        if arr.size() != arr.len() {
                            return Err(bad_state(
                                "Message@1",
                                "`args` must have no holes.",
                                args_loc,
                            ));
                        }
                        let kw_node = keywords_node.take().expect("keywords node");
                        let kw_loc = kw_node.loc.clone();
                        stack.push(Fvj1DecodeFrame::MessageKeywords {
                            name,
                            args: arr,
                            kw_loc,
                        });
                        current = Some((kw_node.node, false, kw_node.loc));
                        break;
                    }
                    Fvj1DecodeFrame::MessageKeywords { .. } => {
                        let Some(Fvj1DecodeFrame::MessageKeywords { name, args, kw_loc }) =
                            stack.pop()
                        else {
                            unreachable!()
                        };
                        let Value::Record(kw) = val else {
                            // A JSON object which decoded to a tagged value or
                            // `/quote` scalar (e.g. `{"/Symbol@1":"s"}` or
                            // `{"/quote":5}`) is a catchable syntax error at
                            // the keywords object's location.
                            return Err(bad_state(
                                "Message@1",
                                "`keywords` must be a record.",
                                kw_loc,
                            ));
                        };
                        produced = Some(Value::Message(
                            FabricMessage::new(name, args, kw)
                                .expect("validated Message@1 name, args, and keywords"),
                        ));
                        continue;
                    }
                }
            }

            let Some(top) = stack.last_mut() else {
                unreachable!()
            };
            match top {
                Fvj1DecodeFrame::Array {
                    items,
                    builder,
                    literal,
                } => {
                    let mut pushed_child = false;
                    for item in items.by_ref() {
                        if !*literal
                            && let JsonNode::Object(ref ents) = item.node
                            && ents.len() == 1
                            && ents[0].0.as_ascii() == Some("/hole")
                        {
                            let count_node = &ents[0].2;
                            let JsonNode::Number { ref raw, .. } = count_node.node else {
                                return Err(SyntaxError::new(
                                    "`/hole` must be a positive integer.",
                                    count_node.loc.clone(),
                                ));
                            };
                            if !is_hole_count_text(raw) {
                                return Err(SyntaxError::new(
                                    "`/hole` must be a positive integer.",
                                    count_node.loc.clone(),
                                ));
                            }
                            let count: u64 = raw.parse().map_err(|_| {
                                SyntaxError::array_too_long(
                                    MAX_ARRAY_LENGTH,
                                    count_node.loc.clone(),
                                )
                            })?;
                            if count
                                > (MAX_ARRAY_LENGTH as u64).saturating_sub(builder.len() as u64)
                            {
                                return Err(SyntaxError::array_too_long(
                                    MAX_ARRAY_LENGTH,
                                    count_node.loc.clone(),
                                ));
                            }
                            builder.push_holes(count).map_err(|_| {
                                SyntaxError::array_too_long(
                                    MAX_ARRAY_LENGTH,
                                    count_node.loc.clone(),
                                )
                            })?;
                            continue;
                        }
                        if !*literal && builder.len() == MAX_ARRAY_LENGTH {
                            return Err(SyntaxError::array_too_long(MAX_ARRAY_LENGTH, item.loc));
                        }
                        current = Some((item.node, *literal, item.loc));
                        pushed_child = true;
                        break;
                    }
                    if pushed_child {
                        break;
                    }
                    let Some(Fvj1DecodeFrame::Array { builder, .. }) = stack.pop() else {
                        unreachable!()
                    };
                    produced = Some(Value::Array(builder.build()));
                }
                Fvj1DecodeFrame::Record {
                    entries,
                    pending_key,
                    literal,
                    ..
                } => {
                    if let Some((k, kloc, next_node)) = entries.next() {
                        if k.code_point_len() > MAX_SYMBOL_LENGTH {
                            return Err(SyntaxError::symbol_too_long(MAX_SYMBOL_LENGTH, kloc));
                        }
                        *pending_key = Some(k);
                        current = Some((next_node.node, *literal, next_node.loc));
                        break;
                    }
                    let Some(Fvj1DecodeFrame::Record { map, .. }) = stack.pop() else {
                        unreachable!()
                    };
                    produced = Some(Value::Record(
                        FabricRecord::from_map(map).expect("keys checked"),
                    ));
                }
                Fvj1DecodeFrame::Pickle { .. }
                | Fvj1DecodeFrame::MessageArgs { .. }
                | Fvj1DecodeFrame::MessageKeywords { .. } => {
                    unreachable!("always resolved immediately when child produces")
                }
            }
        }
    }
}
