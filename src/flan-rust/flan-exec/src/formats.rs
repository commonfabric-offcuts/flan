//! Built-in data format methods (`.parse`, `.write`, `.reader`, `.readToEnd`)
//! and iterative JSON/JSONC and FVJ1 codecs, based on the JS reference's
//! `FabricDataFormat`, `FabricDebugFormat`, `FabricValueFormat`,
//! `FabricStringFormat`, `FabricFlanCodeFormat`, `PrintFormat`,
//! `ValueFormatter`, `JsonReader`, `BaseJsonParser`, `JsonWriter`,
//! `Fvj1Parser`, `Fvj1Decoder`, and `Fvj1Writer`.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashSet};

use flan_data_model::{
    ArrayItem, FabricArray, FabricArrayBuilder, FabricMessage, FabricRecord, MAX_ARRAY_LENGTH,
    MAX_INT_BITS, MAX_STRING_LENGTH, MAX_SYMBOL_LENGTH, Problem, QuantNumber, RuntimeError, Value,
};
use flan_fval1::{
    FormatMode, Layout, MAX_DEPTH, OutputSink, SpanKind, SpanSink, SyntaxError, SyntaxLocation,
    TextSink, parse_value_wtf8,
};
use flan_tty::{AnsiRenderer, MAX_WIDTH, MIN_WIDTH, Palette, PaletteKey, RenderWidth};
use flan_util::{
    LineTally, Wtf8Buf, Wtf8String, content_of_wtf8, decode_base64url, encode_base64url,
    exceeds_utf16_len, is_tag, is_type_tag, visible_of,
};
use num_bigint::BigInt;

use crate::problem_err;
use crate::runtime_value::{
    DataFormatKind, OutputStreamHandle, RuntimeValue, write_runtime_value_with_indent_step,
};
use crate::session::EvalError;

/// Default indentation step in spaces (`PrintFormat.DEFAULT_INDENT`).
const DEFAULT_INDENT: usize = 2;
/// Minimum indentation step in spaces (`PrintFormat.MIN_INDENT`).
const MIN_INDENT: usize = 1;
/// Maximum indentation step in spaces (`PrintFormat.MAX_INDENT`).
const MAX_INDENT: usize = 16;

/// JSONC prefix comment line (`JsonStringifier.JSONC_PREFIX`).
const JSONC_PREFIX: &str = "// -*- jsonc -*-";

/// Maximum JSON container depth allowed when parsing FVJ1 (`(2 * MAX_DEPTH) + 2`).
const MAX_FVJ1_JSON_DEPTH: usize = (2 * MAX_DEPTH) + 2;

/// Allowed keyword arguments for `.write()`.
const WRITE_KEYWORDS: &[&str] = &[
    "layout",
    "indent",
    "prefixed",
    "incrementalWrites",
    "palette",
    "width",
];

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

/// Evaluates a method call on a built-in [`DataFormatKind`] object, or returns
/// `Ok(None)` when the format does not support `method_name` so the caller
/// reports `ObjectLacksMethod`.
pub(crate) fn eval_data_format_method(
    df: DataFormatKind,
    method_name: &Wtf8String,
    args: &[RuntimeValue],
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
    at_arg: impl Fn(RuntimeError, usize) -> EvalError,
) -> Option<Result<Option<RuntimeValue>, EvalError>> {
    match (df, method_name.as_str()) {
        // `.write(stream, value, layout:, indent:, prefixed:, incrementalWrites:, palette:, width:)`
        (
            DataFormatKind::Debug
            | DataFormatKind::Fval1
            | DataFormatKind::Fvj1
            | DataFormatKind::Json
            | DataFormatKind::Jsonc,
            Some("write"),
        ) => Some(eval_write(df, method_name, args, keywords, &at_arg)),

        // `.parse(text, path:)`
        (
            DataFormatKind::Fval1
            | DataFormatKind::Fvj1
            | DataFormatKind::Json
            | DataFormatKind::Jsonc
            | DataFormatKind::String,
            Some("parse"),
        ) => Some(eval_parse(df, method_name, args, keywords, &at_arg)),

        (DataFormatKind::FlanCode, Some("parse")) => Some(Err(EvalError::Unsupported(
            "Method `parse` on `FlanCodeFormat` is not supported yet.".into(),
        ))),

        // `.reader(stream)` / `string.reader(stream, split:)`
        (
            DataFormatKind::Fval1
            | DataFormatKind::Fvj1
            | DataFormatKind::Json
            | DataFormatKind::Jsonc,
            Some("reader"),
        ) => Some(eval_reader_check(
            method_name,
            args,
            keywords,
            false,
            &at_arg,
        )),
        (DataFormatKind::String, Some("reader")) => Some(eval_reader_check(
            method_name,
            args,
            keywords,
            true,
            &at_arg,
        )),

        // `.readToEnd(stream)`
        (
            DataFormatKind::FlanCode
            | DataFormatKind::Fval1
            | DataFormatKind::Fvj1
            | DataFormatKind::Json
            | DataFormatKind::Jsonc
            | DataFormatKind::String,
            Some("readToEnd"),
        ) => Some(eval_read_to_end_check(method_name, args, keywords, &at_arg)),

        _ => None,
    }
}

fn check_allowed_keywords(
    method_name: &Wtf8String,
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
    allowed: &[&str],
) -> Result<(), EvalError> {
    for key in keywords.keys() {
        let ok = key.as_str().is_some_and(|s| allowed.contains(&s));
        if !ok {
            return Err(EvalError::Runtime(problem_err(Problem::KeywordUnknown {
                callee: Wtf8String::from("method"),
                name: Some(method_name.clone()),
                key: key.clone(),
            })));
        }
    }
    Ok(())
}

fn check_method_arity(
    method_name: &Wtf8String,
    expected: usize,
    actual: usize,
) -> Result<(), EvalError> {
    if actual != expected {
        return Err(EvalError::Runtime(problem_err(Problem::ArgCount {
            callee: Wtf8String::from("method"),
            name: Some(method_name.clone()),
            min: BigInt::from(expected),
            max: Some(BigInt::from(expected)),
            actual: BigInt::from(actual),
        })));
    }
    Ok(())
}

fn method_arg_class(
    method_name: &Wtf8String,
    index: usize,
    expected: &[&'static str],
    actual: &RuntimeValue,
) -> RuntimeError {
    problem_err(Problem::ArgWrongClass {
        callee: Wtf8String::from("method"),
        name: method_name.clone(),
        index: BigInt::from(index),
        expected: expected.iter().map(|&s| Wtf8String::from(s)).collect(),
        class_name: Wtf8String::from(actual.class_name().as_ref()),
    })
}

fn eval_reader_check(
    method_name: &Wtf8String,
    args: &[RuntimeValue],
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
    allow_split: bool,
    at_arg: &impl Fn(RuntimeError, usize) -> EvalError,
) -> Result<Option<RuntimeValue>, EvalError> {
    check_method_arity(method_name, 1, args.len())?;
    let allowed: &[&str] = if allow_split { &["split"] } else { &[] };
    check_allowed_keywords(method_name, keywords, allowed)?;
    Err(at_arg(
        method_arg_class(method_name, 1, &["RewindableInputStream"], &args[0]),
        1,
    ))
}

fn eval_read_to_end_check(
    method_name: &Wtf8String,
    args: &[RuntimeValue],
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
    at_arg: &impl Fn(RuntimeError, usize) -> EvalError,
) -> Result<Option<RuntimeValue>, EvalError> {
    check_method_arity(method_name, 1, args.len())?;
    check_allowed_keywords(method_name, keywords, &[])?;
    Err(at_arg(
        method_arg_class(method_name, 1, &["InputStream"], &args[0]),
        1,
    ))
}

// ---------------------------------------------------------------------------
// `.parse(text, path:)`
// ---------------------------------------------------------------------------

fn eval_parse(
    df: DataFormatKind,
    method_name: &Wtf8String,
    args: &[RuntimeValue],
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
    at_arg: &impl Fn(RuntimeError, usize) -> EvalError,
) -> Result<Option<RuntimeValue>, EvalError> {
    check_method_arity(method_name, 1, args.len())?;
    check_allowed_keywords(method_name, keywords, &["path"])?;

    let raw_path: Wtf8String = match keywords.get(&Wtf8String::from("path")) {
        None => Wtf8String::from("text"),
        Some(RuntimeValue::Data(Value::String(s))) => s.clone(),
        Some(other) => {
            return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                key: Wtf8String::from("path"),
                expected: vec![Wtf8String::from("String")],
                class_name: Wtf8String::from(other.class_name().as_ref()),
                subject: Wtf8String::from("keyword"),
            })));
        }
    };

    let text: Cow<'_, Wtf8String> = match &args[0] {
        RuntimeValue::Data(Value::String(s)) => Cow::Borrowed(s),
        RuntimeValue::Data(Value::Blob(b)) => {
            let decoded = decode_utf8_blob(b.as_ref(), df.name(), &raw_path)?;
            Cow::Owned(Wtf8String::from(decoded))
        }
        other => {
            return Err(at_arg(
                method_arg_class(method_name, 1, &["String", "Blob"], other),
                1,
            ));
        }
    };
    if exceeds_utf16_len(text.as_bytes(), MAX_STRING_LENGTH) {
        return Err(EvalError::Runtime(problem_err(Problem::TextTooLong {
            max: BigInt::from(MAX_STRING_LENGTH),
        })));
    }

    let format_name = df.name();
    let val = match df {
        DataFormatKind::String => Value::String(text.into_owned()),
        DataFormatKind::Fval1 => parse_value_wtf8(&text, None).map_err(|e| {
            EvalError::Runtime(e.into_runtime_error_with_path(Some(format_name), Some(&raw_path)))
        })?,
        DataFormatKind::Json => parse_json_value(&text, false).map_err(|e| {
            EvalError::Runtime(e.into_runtime_error_with_path(Some(format_name), Some(&raw_path)))
        })?,
        DataFormatKind::Jsonc => parse_json_value(&text, true).map_err(|e| {
            EvalError::Runtime(e.into_runtime_error_with_path(Some(format_name), Some(&raw_path)))
        })?,
        DataFormatKind::Fvj1 => parse_fvj1_value(&text).map_err(|e| {
            EvalError::Runtime(e.into_runtime_error_with_path(Some(format_name), Some(&raw_path)))
        })?,
        DataFormatKind::Debug | DataFormatKind::FlanCode => unreachable!(),
    };
    Ok(Some(RuntimeValue::Data(val)))
}

/// Strictly decodes raw bytes as UTF-8, reporting `NotWellFormed` with exact
/// byte offset and 1-based line/column across `\r`, `\n`, and `\r\n` on the
/// first invalid byte sequence (matching `Utf8.decode`).
fn decode_utf8_blob(
    bytes: &[u8],
    format_name: &'static str,
    raw_path: &Wtf8String,
) -> Result<String, EvalError> {
    match std::str::from_utf8(bytes) {
        Ok(s) => Ok(s.to_string()),
        Err(err) => {
            let offset = err.valid_up_to();
            let valid_prefix = std::str::from_utf8(&bytes[..offset]).expect("valid UTF-8 prefix");
            let mut tally = LineTally::new();
            tally.add_str(valid_prefix);
            let syn = SyntaxError::new(
                format!("Invalid UTF-8 byte sequence at byte {offset}."),
                SyntaxLocation {
                    path: None,
                    line: Some(tally.line()),
                    column: Some(tally.column()),
                },
            );
            Err(EvalError::Runtime(syn.into_runtime_error_with_path(
                Some(format_name),
                Some(raw_path),
            )))
        }
    }
}

// ---------------------------------------------------------------------------
// `.write(stream, value, ...)`
// ---------------------------------------------------------------------------

struct WriteOptions<'a> {
    layout: Layout,
    indent: usize,
    prefixed: bool,
    incremental_writes: bool,
    palette: Option<&'a RuntimeValue>,
    width: Option<WidthSpec>,
}

enum WidthSpec {
    Unlimited,
    Int(BigInt),
}

fn parse_write_options<'a>(
    df: DataFormatKind,
    keywords: &'a BTreeMap<Wtf8String, RuntimeValue>,
) -> Result<WriteOptions<'a>, EvalError> {
    let format_name = df.name();
    let subject = Wtf8String::from("keyword");
    let mut layout_sym: Option<Wtf8String> = None;
    let mut prefixed: Option<bool> = None;
    let mut indent: Option<usize> = None;
    let mut incremental_writes = false;
    let mut palette: Option<&'a RuntimeValue> = None;
    let mut width: Option<WidthSpec> = None;

    for (key, value) in keywords {
        match key.as_str() {
            Some("layout") => {
                let RuntimeValue::Data(Value::Symbol(sym)) = value else {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                        key: key.clone(),
                        expected: vec![Wtf8String::from("Symbol")],
                        class_name: Wtf8String::from(value.class_name().as_ref()),
                        subject,
                    })));
                };
                if !matches!(sym.as_str(), Some("compact" | "indented")) {
                    return Err(EvalError::Runtime(problem_err(
                        Problem::PrintLayoutUnknown {
                            name: sym.as_wtf8().clone(),
                        },
                    )));
                }
                layout_sym = Some(sym.as_wtf8().clone());
            }
            Some("prefixed") => {
                let RuntimeValue::Data(Value::Boolean(b)) = value else {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                        key: key.clone(),
                        expected: vec![Wtf8String::from("Boolean")],
                        class_name: Wtf8String::from(value.class_name().as_ref()),
                        subject,
                    })));
                };
                prefixed = Some(*b);
            }
            Some("indent") => {
                let RuntimeValue::Data(Value::Int(n)) = value else {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                        key: key.clone(),
                        expected: vec![Wtf8String::from("Int")],
                        class_name: Wtf8String::from(value.class_name().as_ref()),
                        subject,
                    })));
                };
                let bi = n.as_bigint();
                if bi < &BigInt::from(MIN_INDENT) || bi > &BigInt::from(MAX_INDENT) {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionWrongValue {
                        key: key.clone(),
                        expected: Wtf8String::from(format!(
                            "an integer from {MIN_INDENT} through {MAX_INDENT}"
                        )),
                        actual: Wtf8String::from(bi.to_string()),
                        subject,
                    })));
                }
                indent = Some(usize::try_from(bi).expect("1..=16 fits usize"));
            }
            Some("incrementalWrites") => {
                let RuntimeValue::Data(Value::Boolean(b)) = value else {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                        key: key.clone(),
                        expected: vec![Wtf8String::from("Boolean")],
                        class_name: Wtf8String::from(value.class_name().as_ref()),
                        subject,
                    })));
                };
                incremental_writes = *b;
            }
            Some("palette") => {
                if !matches!(
                    value,
                    RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_)
                ) {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                        key: key.clone(),
                        expected: vec![Wtf8String::from("Record")],
                        class_name: Wtf8String::from(value.class_name().as_ref()),
                        subject,
                    })));
                }
                palette = Some(value);
            }
            Some("width") => match value {
                RuntimeValue::Data(Value::Int(n)) => {
                    width = Some(WidthSpec::Int(n.as_bigint().clone()));
                }
                RuntimeValue::Data(Value::Symbol(sym)) => {
                    if sym.as_str() != Some("none") {
                        return Err(EvalError::Runtime(problem_err(Problem::WidthUnknown {
                            subject,
                            name: sym.as_wtf8().clone(),
                        })));
                    }
                    width = Some(WidthSpec::Unlimited);
                }
                _ => {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                        key: key.clone(),
                        expected: vec![Wtf8String::from("Int"), Wtf8String::from("Symbol")],
                        class_name: Wtf8String::from(value.class_name().as_ref()),
                        subject,
                    })));
                }
            },
            _ => {
                return Err(EvalError::Runtime(problem_err(Problem::OptionUnknown {
                    key: key.clone(),
                    subject,
                })));
            }
        }
    }

    let takes_prefix = matches!(df, DataFormatKind::Fval1 | DataFormatKind::Jsonc);
    if df == DataFormatKind::Fvj1 && layout_sym.is_some() {
        return Err(EvalError::Runtime(problem_err(
            Problem::OptionNotForFormat {
                key: Wtf8String::from("layout"),
                format_name: Wtf8String::from(format_name),
                subject,
            },
        )));
    }
    if prefixed.is_some() && !takes_prefix {
        return Err(EvalError::Runtime(problem_err(
            Problem::OptionNotForFormat {
                key: Wtf8String::from("prefixed"),
                format_name: Wtf8String::from(format_name),
                subject,
            },
        )));
    }
    if indent.is_some() && df == DataFormatKind::Fvj1 {
        return Err(EvalError::Runtime(problem_err(
            Problem::OptionNotForFormat {
                key: Wtf8String::from("indent"),
                format_name: Wtf8String::from(format_name),
                subject,
            },
        )));
    }
    if indent.is_some() && layout_sym.as_ref().and_then(Wtf8String::as_str) == Some("compact") {
        return Err(EvalError::Runtime(problem_err(Problem::OptionExcluded {
            key: Wtf8String::from("indent"),
            other: Wtf8String::from("layout: @compact"),
            subject,
        })));
    }

    let layout = if df == DataFormatKind::Fvj1
        || layout_sym.as_ref().and_then(Wtf8String::as_str) == Some("compact")
    {
        Layout::Compact
    } else {
        Layout::Indented
    };

    Ok(WriteOptions {
        layout,
        indent: indent.unwrap_or(DEFAULT_INDENT),
        prefixed: prefixed.unwrap_or(false),
        incremental_writes,
        palette,
        width,
    })
}

fn parse_explicit_style(
    opts: &WriteOptions<'_>,
    subject: &str,
) -> Result<(Option<Palette>, Option<RenderWidth>), EvalError> {
    let explicit_width = match &opts.width {
        None => None,
        Some(WidthSpec::Unlimited) => Some(RenderWidth::Unlimited),
        Some(WidthSpec::Int(bi)) => {
            if bi < &BigInt::from(MIN_WIDTH) || bi > &BigInt::from(MAX_WIDTH) {
                return Err(EvalError::Runtime(problem_err(Problem::OptionWrongValue {
                    key: Wtf8String::from("width"),
                    expected: Wtf8String::from(format!(
                        "an integer from {MIN_WIDTH} through {MAX_WIDTH}, or `@none`"
                    )),
                    actual: Wtf8String::from(bi.to_string()),
                    subject: Wtf8String::from(subject),
                })));
            }
            let cols = usize::try_from(bi).expect("MIN_WIDTH..=MAX_WIDTH fits usize");
            Some(RenderWidth::Columns(cols))
        }
    };

    let explicit_palette = match opts.palette {
        None => None,
        Some(RuntimeValue::Data(v)) => Some(Palette::from_value(v).map_err(|why| {
            EvalError::Runtime(problem_err(Problem::OptionNotWellFormed {
                key: Wtf8String::from("palette"),
                expected: Wtf8String::from("a palette record"),
                why: Wtf8String::from(why),
                subject: Wtf8String::from(subject),
            }))
        })?),
        Some(RuntimeValue::RuntimeRecord(_)) => {
            return Err(EvalError::Runtime(problem_err(
                Problem::OptionNotWellFormed {
                    key: Wtf8String::from("palette"),
                    expected: Wtf8String::from("a palette record"),
                    why: Wtf8String::from("`style` must be a `Record` or a `Null`."),
                    subject: Wtf8String::from(subject),
                },
            )));
        }
        Some(_) => unreachable!("checked Record"),
    };

    if explicit_width == Some(RenderWidth::Unlimited)
        && explicit_palette
            .as_ref()
            .is_some_and(|p| p.has(PaletteKey::Kind(SpanKind::Border)))
    {
        return Err(EvalError::Runtime(problem_err(
            Problem::BorderWithoutWidth {},
        )));
    }

    Ok((explicit_palette, explicit_width))
}

fn build_standalone_renderer(
    explicit_palette: Option<Palette>,
    explicit_width: Option<RenderWidth>,
    subject: &str,
) -> Result<Option<AnsiRenderer>, EvalError> {
    let width = explicit_width.unwrap_or(RenderWidth::Unlimited);
    if width == RenderWidth::Unlimited
        && explicit_palette
            .as_ref()
            .is_some_and(|p| p.has(PaletteKey::Kind(SpanKind::Border)))
    {
        return Err(EvalError::Runtime(problem_err(
            Problem::BorderWithoutWidth {},
        )));
    }
    if explicit_palette.is_none() && width.is_unlimited() {
        return Ok(None);
    }
    let renderer =
        AnsiRenderer::new(explicit_palette.unwrap_or_default(), width).map_err(|why| {
            EvalError::Runtime(problem_err(Problem::OptionNotWellFormed {
                key: Wtf8String::from("palette"),
                expected: Wtf8String::from("a palette record"),
                why: Wtf8String::from(why),
                subject: Wtf8String::from(subject),
            }))
        })?;
    Ok(Some(renderer))
}

fn build_stream_renderer(
    stream: &OutputStreamHandle,
    explicit_palette: Option<Palette>,
    explicit_width: Option<RenderWidth>,
    subject: &str,
) -> Result<Option<AnsiRenderer>, EvalError> {
    let (default_palette, width) =
        stream.resolve_default_style(explicit_palette.is_some(), explicit_width)?;
    let palette = explicit_palette.or(default_palette);

    if width == RenderWidth::Unlimited
        && palette
            .as_ref()
            .is_some_and(|p| p.has(PaletteKey::Kind(SpanKind::Border)))
    {
        return Err(EvalError::Runtime(problem_err(
            Problem::BorderWithoutWidth {},
        )));
    }

    if palette.is_none() && width.is_unlimited() {
        return Ok(None);
    }

    let renderer = AnsiRenderer::new(palette.unwrap_or_default(), width).map_err(|why| {
        EvalError::Runtime(problem_err(Problem::OptionNotWellFormed {
            key: Wtf8String::from("palette"),
            expected: Wtf8String::from("a palette record"),
            why: Wtf8String::from(why),
            subject: Wtf8String::from(subject),
        }))
    })?;
    Ok(Some(renderer))
}

fn eval_write(
    df: DataFormatKind,
    method_name: &Wtf8String,
    args: &[RuntimeValue],
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
    at_arg: &impl Fn(RuntimeError, usize) -> EvalError,
) -> Result<Option<RuntimeValue>, EvalError> {
    check_method_arity(method_name, 2, args.len())?;
    check_allowed_keywords(method_name, keywords, WRITE_KEYWORDS)?;

    let RuntimeValue::OutputStream(stream) = &args[0] else {
        return Err(at_arg(
            method_arg_class(method_name, 1, &["OutputStream"], &args[0]),
            1,
        ));
    };

    let opts = parse_write_options(df, keywords)?;
    let (explicit_palette, explicit_width) = parse_explicit_style(&opts, "print")?;
    let renderer = build_stream_renderer(stream, explicit_palette, explicit_width, "print")?;
    write_formatted_to_stream(df, stream, &args[1], &opts, renderer.as_ref())?;
    Ok(None)
}

/// Renders `value` to text in `df` with template hole `options` (defaulting to
/// `@compact` unless `layout` or `indent` is present or `df` is `Fvj1`),
/// matching `TemplateRenderer.#print`.
pub(crate) fn render_value_in_format(
    df: DataFormatKind,
    value: &RuntimeValue,
    options: &BTreeMap<Wtf8String, RuntimeValue>,
) -> Result<Wtf8String, EvalError> {
    let mut all = options.clone();
    let has_layout = all.contains_key(&Wtf8String::from("layout"));
    let has_indent = all.contains_key(&Wtf8String::from("indent"));
    if df != DataFormatKind::Fvj1 && !has_layout && !has_indent {
        all.insert(
            Wtf8String::from("layout"),
            RuntimeValue::Data(Value::symbol(Wtf8String::from("compact"))?),
        );
    }
    let opts = parse_write_options(df, &all)?;
    let (explicit_palette, explicit_width) = parse_explicit_style(&opts, "keyword")?;
    let renderer = build_standalone_renderer(explicit_palette, explicit_width, "keyword")?;
    let text = render_formatted_string(df, value, &opts, renderer.as_ref())?;
    Ok(Wtf8String::from(text))
}

fn render_formatted_string(
    df: DataFormatKind,
    value: &RuntimeValue,
    opts: &WriteOptions<'_>,
    renderer: Option<&AnsiRenderer>,
) -> Result<String, EvalError> {
    let text = if let Some(r) = renderer {
        let mut sink = SpanSink::new();
        emit_value_in_format(df, value, opts, &mut sink)?;
        let mut out = String::new();
        let mut rendering = r.start_rendering(|chunk| out.push_str(chunk));
        for span in sink.into_spans() {
            if span.kind == SpanKind::Whitespace && span.text == "\n" {
                rendering.newline();
            } else {
                rendering.add(span.kind, &span.text);
            }
        }
        rendering.finish();
        out
    } else {
        let mut sink = TextSink::new();
        emit_value_in_format(df, value, opts, &mut sink)?;
        sink.into_string()
    };
    if exceeds_utf16_len(text.as_bytes(), MAX_STRING_LENGTH) {
        return Err(EvalError::Runtime(problem_err(Problem::WrittenTooLong {
            max: BigInt::from(MAX_STRING_LENGTH),
        })));
    }
    Ok(text)
}

/// Batching threshold for incremental text writes (matching `TextPassSink`).
const INCREMENTAL_BATCH_BYTES: usize = 8192;

struct IncrementalTextSink<'a> {
    stream: &'a OutputStreamHandle,
    buf: String,
    write_err: Option<EvalError>,
}

impl<'a> IncrementalTextSink<'a> {
    fn new(stream: &'a OutputStreamHandle) -> Self {
        Self {
            stream,
            buf: String::new(),
            write_err: None,
        }
    }

    fn push_str(&mut self, text: &str) {
        if self.write_err.is_some() {
            return;
        }
        self.buf.push_str(text);
        if self.buf.len() >= INCREMENTAL_BATCH_BYTES {
            self.flush();
        }
    }

    fn flush(&mut self) {
        if self.write_err.is_some() || self.buf.is_empty() {
            return;
        }
        if let Err(e) = self.stream.print_str(self.buf.as_bytes()) {
            self.write_err = Some(e);
        }
        self.buf.clear();
    }
}

impl OutputSink for IncrementalTextSink<'_> {
    fn emit(&mut self, _kind: SpanKind, text: &str) {
        self.push_str(text);
    }

    fn newline(&mut self, indent: &str) {
        self.push_str("\n");
        self.push_str(indent);
    }
}

fn write_formatted_to_stream(
    df: DataFormatKind,
    stream: &OutputStreamHandle,
    value: &RuntimeValue,
    opts: &WriteOptions<'_>,
    renderer: Option<&AnsiRenderer>,
) -> Result<(), EvalError> {
    if opts.incremental_writes {
        if let Some(r) = renderer {
            let mut batch = IncrementalTextSink::new(stream);
            let res = {
                let mut rendering = r.start_rendering(|chunk| batch.push_str(chunk));
                let r = emit_value_in_format(df, value, opts, &mut rendering);
                if r.is_ok() {
                    rendering.finish();
                }
                r
            };
            if res.is_ok() {
                batch.push_str("\n");
            }
            batch.flush();
            if let Some(write_err) = batch.write_err {
                return Err(write_err);
            }
            return res.map_err(EvalError::Runtime);
        }
        let mut sink = IncrementalTextSink::new(stream);
        let res = emit_value_in_format(df, value, opts, &mut sink);
        if res.is_ok() {
            sink.push_str("\n");
        }
        sink.flush();
        if let Some(write_err) = sink.write_err {
            return Err(write_err);
        }
        return res.map_err(EvalError::Runtime);
    }

    let mut text = render_formatted_string(df, value, opts, renderer)?;
    text.push('\n');
    stream.print_str(text.as_bytes())
}

fn emit_value_in_format(
    df: DataFormatKind,
    value: &RuntimeValue,
    opts: &WriteOptions<'_>,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    match df {
        DataFormatKind::Debug => write_runtime_value_with_indent_step(
            value,
            opts.layout,
            FormatMode::Debug,
            opts.indent,
            sink,
        ),
        DataFormatKind::Fval1 => write_runtime_value_with_indent_step(
            value,
            opts.layout,
            FormatMode::Fval1 {
                prefixed: opts.prefixed,
            },
            opts.indent,
            sink,
        ),
        DataFormatKind::Json | DataFormatKind::Jsonc => {
            if opts.prefixed {
                sink.emit(SpanKind::Prefix, JSONC_PREFIX);
                sink.emit(SpanKind::Whitespace, "\n");
            }
            write_json_value(value, opts.layout, opts.indent, sink)
        }
        DataFormatKind::Fvj1 => write_fvj1_value(value, sink),
        DataFormatKind::FlanCode | DataFormatKind::String => unreachable!(),
    }
}

// ---------------------------------------------------------------------------
// JSON text formatting & iterative JSON writer
// ---------------------------------------------------------------------------

fn json_float_text(x: f64) -> String {
    if x == 0.0 && x.is_sign_negative() {
        return "-0".to_string();
    }
    let mut buf = ryu_js::Buffer::new();
    buf.format_finite(x).to_string()
}

fn json_string_text(s: &Wtf8String) -> String {
    let mut out = String::with_capacity(s.as_bytes().len() + 2);
    out.push('"');
    for cp in s.code_points() {
        match cp {
            0x22 => out.push_str("\\\""),
            0x5c => out.push_str("\\\\"),
            0x08 => out.push_str("\\b"),
            0x0c => out.push_str("\\f"),
            0x0a => out.push_str("\\n"),
            0x0d => out.push_str("\\r"),
            0x09 => out.push_str("\\t"),
            0x00..=0x1f | 0xd800..=0xdfff => {
                use std::fmt::Write as _;
                let _ = write!(out, "\\u{cp:04x}");
            }
            other => {
                let ch = char::from_u32(other).expect("non-surrogate Unicode scalar");
                out.push(ch);
            }
        }
    }
    out.push('"');
    out
}

enum JsonWriteTask<'a> {
    Val {
        val: JsonValRef<'a>,
        indent_level: usize,
        depth: usize,
    },
    Emit(SpanKind, Cow<'static, str>),
    Hole,
}

#[derive(Clone, Copy)]
enum JsonValRef<'a> {
    Runtime(&'a RuntimeValue),
    Data(&'a Value),
}

fn write_json_value(
    value: &RuntimeValue,
    layout: Layout,
    indent_step: usize,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    let indented = layout == Layout::Indented;
    let indent_unit = " ".repeat(indent_step);
    let mut stack: Vec<JsonWriteTask<'_>> = vec![JsonWriteTask::Val {
        val: JsonValRef::Runtime(value),
        indent_level: 0,
        depth: 0,
    }];

    while let Some(task) = stack.pop() {
        match task {
            JsonWriteTask::Emit(kind, text) => sink.emit(kind, &text),
            JsonWriteTask::Hole => return Err(problem_err(Problem::JsonHolesNotWritable {})),
            JsonWriteTask::Val {
                val,
                indent_level,
                depth,
            } => {
                let norm = match val {
                    JsonValRef::Runtime(RuntimeValue::Data(v)) => JsonValRef::Data(v),
                    other => other,
                };
                match norm {
                    JsonValRef::Data(Value::Null) => sink.emit(SpanKind::Null, "null"),
                    JsonValRef::Data(Value::Boolean(b)) => {
                        sink.emit(SpanKind::Boolean, if *b { "true" } else { "false" });
                    }
                    JsonValRef::Data(Value::String(s)) => {
                        sink.emit(SpanKind::String, &json_string_text(s));
                    }
                    JsonValRef::Data(Value::Float(f)) => {
                        if !f.is_finite() {
                            let which = if f.is_nan() {
                                "nan"
                            } else if *f > 0.0 {
                                "infinity"
                            } else {
                                "-infinity"
                            };
                            return Err(problem_err(Problem::JsonFloatNotWritable {
                                text: Wtf8String::from(which),
                            }));
                        }
                        sink.emit(SpanKind::Float, &json_float_text(*f));
                    }
                    JsonValRef::Data(Value::Array(arr)) => {
                        let next_depth = depth + 1;
                        if next_depth > MAX_DEPTH {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        if arr.is_empty() {
                            sink.emit(SpanKind::Delimiter, "[]");
                            continue;
                        }
                        let len = arr.len();
                        let (prefix_len, has_hole) = if arr.size() == len {
                            (len, false)
                        } else {
                            let mut count = 0usize;
                            for item in arr.items() {
                                match item {
                                    flan_data_model::ArrayItem::Value { .. } => count += 1,
                                    flan_data_model::ArrayItem::Holes { .. } => break,
                                }
                            }
                            (count, true)
                        };
                        sink.emit(SpanKind::Delimiter, "[");
                        let child_indent = if indented {
                            indent_unit.repeat(indent_level + 1)
                        } else {
                            String::new()
                        };
                        let close_indent = if indented {
                            indent_unit.repeat(indent_level)
                        } else {
                            String::new()
                        };
                        stack.push(JsonWriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("]")));
                        if indented {
                            stack.push(JsonWriteTask::Emit(
                                SpanKind::Indent,
                                Cow::Owned(close_indent),
                            ));
                            stack.push(JsonWriteTask::Emit(
                                SpanKind::Whitespace,
                                Cow::Borrowed("\n"),
                            ));
                        }
                        if has_hole {
                            stack.push(JsonWriteTask::Hole);
                        }
                        for i in (0..prefix_len).rev() {
                            let elem = arr.get(i).expect("dense prefix array element");
                            if i + 1 < len {
                                stack.push(JsonWriteTask::Emit(
                                    SpanKind::Punctuation,
                                    Cow::Borrowed(","),
                                ));
                            }
                            stack.push(JsonWriteTask::Val {
                                val: JsonValRef::Data(elem),
                                indent_level: indent_level + 1,
                                depth: next_depth,
                            });
                            if indented {
                                stack.push(JsonWriteTask::Emit(
                                    SpanKind::Indent,
                                    Cow::Owned(child_indent.clone()),
                                ));
                                stack.push(JsonWriteTask::Emit(
                                    SpanKind::Whitespace,
                                    Cow::Borrowed("\n"),
                                ));
                            }
                        }
                    }
                    JsonValRef::Runtime(RuntimeValue::RuntimeArray(arr)) => {
                        let next_depth = depth + 1;
                        if next_depth > MAX_DEPTH {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        if arr.is_empty() {
                            sink.emit(SpanKind::Delimiter, "[]");
                            continue;
                        }
                        let len = arr.len();
                        let entries = arr.entries();
                        let has_hole = arr.size() != len;
                        let prefix_len = if has_hole {
                            entries
                                .iter()
                                .enumerate()
                                .take_while(|(i, (idx, _))| *idx == *i)
                                .count()
                        } else {
                            entries.len()
                        };
                        sink.emit(SpanKind::Delimiter, "[");
                        let child_indent = if indented {
                            indent_unit.repeat(indent_level + 1)
                        } else {
                            String::new()
                        };
                        let close_indent = if indented {
                            indent_unit.repeat(indent_level)
                        } else {
                            String::new()
                        };
                        stack.push(JsonWriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("]")));
                        if indented {
                            stack.push(JsonWriteTask::Emit(
                                SpanKind::Indent,
                                Cow::Owned(close_indent),
                            ));
                            stack.push(JsonWriteTask::Emit(
                                SpanKind::Whitespace,
                                Cow::Borrowed("\n"),
                            ));
                        }
                        if has_hole {
                            stack.push(JsonWriteTask::Hole);
                        }
                        for i in (0..prefix_len).rev() {
                            if i + 1 < len {
                                stack.push(JsonWriteTask::Emit(
                                    SpanKind::Punctuation,
                                    Cow::Borrowed(","),
                                ));
                            }
                            stack.push(JsonWriteTask::Val {
                                val: JsonValRef::Runtime(&entries[i].1),
                                indent_level: indent_level + 1,
                                depth: next_depth,
                            });
                            if indented {
                                stack.push(JsonWriteTask::Emit(
                                    SpanKind::Indent,
                                    Cow::Owned(child_indent.clone()),
                                ));
                                stack.push(JsonWriteTask::Emit(
                                    SpanKind::Whitespace,
                                    Cow::Borrowed("\n"),
                                ));
                            }
                        }
                    }
                    JsonValRef::Data(Value::Record(rec)) => {
                        let next_depth = depth + 1;
                        if next_depth > MAX_DEPTH {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        if rec.is_empty() {
                            sink.emit(SpanKind::Delimiter, "{}");
                            continue;
                        }
                        sink.emit(SpanKind::Delimiter, "{");
                        let child_indent = if indented {
                            indent_unit.repeat(indent_level + 1)
                        } else {
                            String::new()
                        };
                        let close_indent = if indented {
                            indent_unit.repeat(indent_level)
                        } else {
                            String::new()
                        };
                        stack.push(JsonWriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
                        if indented {
                            stack.push(JsonWriteTask::Emit(
                                SpanKind::Indent,
                                Cow::Owned(close_indent),
                            ));
                            stack.push(JsonWriteTask::Emit(
                                SpanKind::Whitespace,
                                Cow::Borrowed("\n"),
                            ));
                        }
                        let total = rec.len();
                        for (idx, (k, v)) in rec.iter().enumerate().rev() {
                            if idx + 1 < total {
                                stack.push(JsonWriteTask::Emit(
                                    SpanKind::Punctuation,
                                    Cow::Borrowed(","),
                                ));
                            }
                            stack.push(JsonWriteTask::Val {
                                val: JsonValRef::Data(v),
                                indent_level: indent_level + 1,
                                depth: next_depth,
                            });
                            if indented {
                                stack.push(JsonWriteTask::Emit(
                                    SpanKind::Whitespace,
                                    Cow::Borrowed(" "),
                                ));
                            }
                            stack.push(JsonWriteTask::Emit(
                                SpanKind::Punctuation,
                                Cow::Borrowed(":"),
                            ));
                            stack.push(JsonWriteTask::Emit(
                                SpanKind::Key,
                                Cow::Owned(json_string_text(k)),
                            ));
                            if indented {
                                stack.push(JsonWriteTask::Emit(
                                    SpanKind::Indent,
                                    Cow::Owned(child_indent.clone()),
                                ));
                                stack.push(JsonWriteTask::Emit(
                                    SpanKind::Whitespace,
                                    Cow::Borrowed("\n"),
                                ));
                            }
                        }
                    }
                    JsonValRef::Runtime(RuntimeValue::RuntimeRecord(map)) => {
                        let next_depth = depth + 1;
                        if next_depth > MAX_DEPTH {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        if map.is_empty() {
                            sink.emit(SpanKind::Delimiter, "{}");
                            continue;
                        }
                        sink.emit(SpanKind::Delimiter, "{");
                        let child_indent = if indented {
                            indent_unit.repeat(indent_level + 1)
                        } else {
                            String::new()
                        };
                        let close_indent = if indented {
                            indent_unit.repeat(indent_level)
                        } else {
                            String::new()
                        };
                        stack.push(JsonWriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
                        if indented {
                            stack.push(JsonWriteTask::Emit(
                                SpanKind::Indent,
                                Cow::Owned(close_indent),
                            ));
                            stack.push(JsonWriteTask::Emit(
                                SpanKind::Whitespace,
                                Cow::Borrowed("\n"),
                            ));
                        }
                        let total = map.len();
                        for (idx, (k, v)) in map.iter().enumerate().rev() {
                            if idx + 1 < total {
                                stack.push(JsonWriteTask::Emit(
                                    SpanKind::Punctuation,
                                    Cow::Borrowed(","),
                                ));
                            }
                            stack.push(JsonWriteTask::Val {
                                val: JsonValRef::Runtime(v),
                                indent_level: indent_level + 1,
                                depth: next_depth,
                            });
                            if indented {
                                stack.push(JsonWriteTask::Emit(
                                    SpanKind::Whitespace,
                                    Cow::Borrowed(" "),
                                ));
                            }
                            stack.push(JsonWriteTask::Emit(
                                SpanKind::Punctuation,
                                Cow::Borrowed(":"),
                            ));
                            stack.push(JsonWriteTask::Emit(
                                SpanKind::Key,
                                Cow::Owned(json_string_text(k)),
                            ));
                            if indented {
                                stack.push(JsonWriteTask::Emit(
                                    SpanKind::Indent,
                                    Cow::Owned(child_indent.clone()),
                                ));
                                stack.push(JsonWriteTask::Emit(
                                    SpanKind::Whitespace,
                                    Cow::Borrowed("\n"),
                                ));
                            }
                        }
                    }
                    JsonValRef::Data(other) => {
                        return Err(problem_err(Problem::ClassNotWritable {
                            format_name: Wtf8String::from("json"),
                            class_name: Wtf8String::from(other.class_name()),
                        }));
                    }
                    JsonValRef::Runtime(other) => {
                        return Err(problem_err(Problem::ClassNotWritable {
                            format_name: Wtf8String::from("json"),
                            class_name: Wtf8String::from(other.class_name().as_ref()),
                        }));
                    }
                }
            }
        }
    }
    Ok(())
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

fn is_fvj1_literal(val: &Value, max_levels: usize) -> Result<bool, RuntimeError> {
    let mut stack: Vec<(&Value, usize)> = vec![(val, max_levels)];
    while let Some((cur, levels)) = stack.pop() {
        match cur {
            Value::Null | Value::Boolean(_) | Value::String(_) => {}
            Value::Float(f) => {
                if !f.is_finite() || (*f == 0.0 && f.is_sign_negative()) {
                    return Ok(false);
                }
            }
            Value::Array(arr) => {
                if arr.size() != arr.len() {
                    return Ok(false);
                }
                if levels == 0 {
                    return Err(problem_err(Problem::WrittenTooDeep {
                        max: BigInt::from(MAX_DEPTH),
                    }));
                }
                for item in arr.items() {
                    if let ArrayItem::Value { value, .. } = item {
                        stack.push((value, levels - 1));
                    }
                }
            }
            Value::Record(rec) => {
                if levels == 0 {
                    return Err(problem_err(Problem::WrittenTooDeep {
                        max: BigInt::from(MAX_DEPTH),
                    }));
                }
                for v in rec.values() {
                    stack.push((v, levels - 1));
                }
            }
            _ => return Ok(false),
        }
    }
    Ok(true)
}

enum Fvj1WriteTask<'a> {
    Encode {
        val: JsonValRef<'a>,
        levels: usize,
        literal: bool,
    },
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
        Cow::Owned(json_string_text(&Wtf8String::from(full))),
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
    sink.emit(SpanKind::Type, &json_string_text(&Wtf8String::from(full)));
    sink.emit(SpanKind::Punctuation, ":");
}

fn write_fvj1_value(value: &RuntimeValue, sink: &mut dyn OutputSink) -> Result<(), RuntimeError> {
    sink.emit(SpanKind::Prefix, "fvj1:");
    let mut stack: Vec<Fvj1WriteTask<'_>> = vec![Fvj1WriteTask::Encode {
        val: JsonValRef::Runtime(value),
        levels: MAX_DEPTH,
        literal: false,
    }];

    while let Some(task) = stack.pop() {
        match task {
            Fvj1WriteTask::Emit(kind, text) => sink.emit(kind, &text),
            Fvj1WriteTask::Encode {
                val,
                levels,
                literal,
            } => {
                let norm = match val {
                    JsonValRef::Runtime(RuntimeValue::Data(v)) => JsonValRef::Data(v),
                    other => other,
                };
                match norm {
                    JsonValRef::Data(Value::Null) => sink.emit(SpanKind::Null, "null"),
                    JsonValRef::Data(Value::Boolean(b)) => {
                        sink.emit(SpanKind::Boolean, if *b { "true" } else { "false" });
                    }
                    JsonValRef::Data(Value::String(s)) => {
                        sink.emit(SpanKind::String, &json_string_text(s));
                    }
                    JsonValRef::Data(Value::Float(f)) => {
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
                    JsonValRef::Data(Value::Int(n)) => {
                        let encoded = encode_base64url(&encode_twos_complement(n.as_bigint()));
                        emit_open_tagged(sink, "BigInt@1");
                        sink.emit(SpanKind::Blob, &format!("\"{encoded}\""));
                        sink.emit(SpanKind::Delimiter, "}");
                    }
                    JsonValRef::Data(Value::Undefined) => {
                        emit_open_tagged(sink, "Undefined@1");
                        sink.emit(SpanKind::Null, "null");
                        sink.emit(SpanKind::Delimiter, "}");
                    }
                    JsonValRef::Data(Value::Symbol(sym)) => {
                        emit_open_tagged(sink, "Symbol@1");
                        sink.emit(SpanKind::Symbol, &json_string_text(sym.as_wtf8()));
                        sink.emit(SpanKind::Delimiter, "}");
                    }
                    JsonValRef::Data(Value::Blob(b)) => {
                        let encoded = encode_base64url(b.as_ref());
                        emit_open_tagged(sink, "Bytes@1");
                        sink.emit(SpanKind::Blob, &format!("\"{encoded}\""));
                        sink.emit(SpanKind::Delimiter, "}");
                    }
                    JsonValRef::Data(Value::Hash { tag, payload }) => {
                        let tag_s = tag.as_str().unwrap_or("");
                        if !is_tag(tag_s) {
                            return Err(problem_err(Problem::TagNotWritable {
                                format_name: Wtf8String::from("fvj1"),
                                kind: Wtf8String::from("hash"),
                                tag: tag.as_wtf8().clone(),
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
                        sink.emit(SpanKind::Type, &json_string_text(tag.as_wtf8()));
                        sink.emit(SpanKind::Delimiter, "}");
                        sink.emit(SpanKind::Delimiter, "}");
                    }
                    JsonValRef::Data(Value::Quant { unit, value: qval }) => {
                        let unit_s = unit.as_str().unwrap_or("");
                        let Some(&(_, fvj1_tag)) =
                            STANDARD_QUANT_UNITS.iter().find(|&&(u, _)| u == unit_s)
                        else {
                            return Err(problem_err(Problem::QuantUnitNotWritable {
                                format_name: Wtf8String::from("fvj1"),
                                unit: unit.as_wtf8().clone(),
                            }));
                        };
                        let QuantNumber::Int(n) = qval else {
                            return Err(problem_err(Problem::ClassNotWritable {
                                format_name: Wtf8String::from("fvj1"),
                                class_name: Wtf8String::from("Float"),
                            }));
                        };
                        let encoded = encode_base64url(&encode_twos_complement(n.as_bigint()));
                        emit_open_tagged(sink, fvj1_tag);
                        sink.emit(SpanKind::Blob, &format!("\"{encoded}\""));
                        sink.emit(SpanKind::Delimiter, "}");
                    }
                    JsonValRef::Data(Value::Array(arr)) => {
                        if !literal && levels == 0 {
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
                                        val: JsonValRef::Data(value),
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
                    JsonValRef::Data(Value::Record(rec)) => {
                        if !literal && levels == 0 {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        let mut child_literal = literal;
                        if !literal {
                            let has_reserved = rec.keys().any(|k| k.as_bytes().starts_with(b"/"));
                            if has_reserved {
                                let rec_val = Value::Record(rec.clone());
                                if is_fvj1_literal(&rec_val, levels)? {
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
                                val: JsonValRef::Data(v),
                                levels: levels.saturating_sub(1),
                                literal: child_literal,
                            });
                            stack.push(Fvj1WriteTask::Emit(
                                SpanKind::Punctuation,
                                Cow::Borrowed(":"),
                            ));
                            stack.push(Fvj1WriteTask::Emit(
                                SpanKind::Key,
                                Cow::Owned(json_string_text(k)),
                            ));
                        }
                    }
                    JsonValRef::Data(Value::Message(msg)) => {
                        if levels == 0 {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        emit_open_tagged(sink, "Message@1");
                        sink.emit(SpanKind::Delimiter, "{");
                        sink.emit(SpanKind::Key, "\"args\"");
                        sink.emit(SpanKind::Punctuation, ":");
                        stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
                        stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
                        stack.push(Fvj1WriteTask::Emit(
                            SpanKind::Symbol,
                            Cow::Owned(json_string_text(msg.name())),
                        ));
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
                        // Push keywords encoding (a Value::Record ref isn't directly
                        // constructed without clone; iterate directly!)
                        if levels - 1 == 0 {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        let kw = msg.keywords();
                        let has_reserved = kw.keys().any(|k| k.as_bytes().starts_with(b"/"));
                        if has_reserved {
                            stack
                                .push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
                        }
                        stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
                        let kw_total = kw.len();
                        for (idx, (k, v)) in kw.iter().enumerate().rev() {
                            if idx + 1 < kw_total {
                                stack.push(Fvj1WriteTask::Emit(
                                    SpanKind::Punctuation,
                                    Cow::Borrowed(","),
                                ));
                            }
                            stack.push(Fvj1WriteTask::Encode {
                                val: JsonValRef::Data(v),
                                levels: levels - 2,
                                literal: false,
                            });
                            stack.push(Fvj1WriteTask::Emit(
                                SpanKind::Punctuation,
                                Cow::Borrowed(":"),
                            ));
                            stack.push(Fvj1WriteTask::Emit(
                                SpanKind::Key,
                                Cow::Owned(json_string_text(k)),
                            ));
                        }
                        stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("{")));
                        if has_reserved {
                            push_open_tagged(&mut stack, "/object");
                        }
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
                        // Args array
                        stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("]")));
                        let args_arr = msg.args();
                        let args_len = args_arr.len();
                        for i in (0..args_len).rev() {
                            if i + 1 < args_len {
                                stack.push(Fvj1WriteTask::Emit(
                                    SpanKind::Punctuation,
                                    Cow::Borrowed(","),
                                ));
                            }
                            let elem = args_arr.get(i).expect("dense message arg");
                            stack.push(Fvj1WriteTask::Encode {
                                val: JsonValRef::Data(elem),
                                levels: levels - 2,
                                literal: false,
                            });
                        }
                        stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("[")));
                    }
                    JsonValRef::Data(Value::Pickle(p)) => {
                        let tag_s = p.tag().as_str().unwrap_or("");
                        if !is_type_tag(tag_s)
                            || FVJ1_STANDARD_TYPE_TAGS.contains(&tag_s)
                            || STANDARD_QUANT_UNITS.iter().any(|&(_, ft)| ft == tag_s)
                        {
                            return Err(problem_err(Problem::TagNotWritable {
                                format_name: Wtf8String::from("fvj1"),
                                kind: Wtf8String::from("pickle"),
                                tag: p.tag().clone(),
                            }));
                        }
                        if levels == 0 {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        emit_open_tagged(sink, tag_s);
                        stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
                        stack.push(Fvj1WriteTask::Encode {
                            val: JsonValRef::Data(p.payload()),
                            levels: levels - 1,
                            literal: false,
                        });
                    }
                    JsonValRef::Runtime(RuntimeValue::RuntimeArray(arr)) => {
                        if levels == 0 {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        sink.emit(SpanKind::Delimiter, "[");
                        stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("]")));
                        let entries = arr.entries();
                        let mut pieces: Vec<Result<&RuntimeValue, usize>> = Vec::new();
                        let mut cursor = 0usize;
                        for (idx, elem) in entries {
                            if *idx > cursor {
                                pieces.push(Err(*idx - cursor));
                            }
                            pieces.push(Ok(elem));
                            cursor = *idx + 1;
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
                                    val: JsonValRef::Runtime(elem),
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
                    JsonValRef::Runtime(RuntimeValue::RuntimeRecord(map)) => {
                        if levels == 0 {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        let has_reserved = map.keys().any(|k| k.as_bytes().starts_with(b"/"));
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
                                val: JsonValRef::Runtime(v),
                                levels: levels - 1,
                                literal: false,
                            });
                            stack.push(Fvj1WriteTask::Emit(
                                SpanKind::Punctuation,
                                Cow::Borrowed(":"),
                            ));
                            stack.push(Fvj1WriteTask::Emit(
                                SpanKind::Key,
                                Cow::Owned(json_string_text(k)),
                            ));
                        }
                    }
                    JsonValRef::Runtime(RuntimeValue::RuntimePickle(p)) => {
                        let tag_s = p.0.as_str().unwrap_or("");
                        if !is_type_tag(tag_s)
                            || FVJ1_STANDARD_TYPE_TAGS.contains(&tag_s)
                            || STANDARD_QUANT_UNITS.iter().any(|&(_, ft)| ft == tag_s)
                        {
                            return Err(problem_err(Problem::TagNotWritable {
                                format_name: Wtf8String::from("fvj1"),
                                kind: Wtf8String::from("pickle"),
                                tag: p.0.clone(),
                            }));
                        }
                        if levels == 0 {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_DEPTH),
                            }));
                        }
                        emit_open_tagged(sink, tag_s);
                        stack.push(Fvj1WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
                        stack.push(Fvj1WriteTask::Encode {
                            val: JsonValRef::Runtime(&p.1),
                            levels: levels - 1,
                            literal: false,
                        });
                    }
                    JsonValRef::Runtime(other) => {
                        return Err(problem_err(Problem::ClassNotWritable {
                            format_name: Wtf8String::from("fvj1"),
                            class_name: Wtf8String::from(other.class_name().as_ref()),
                        }));
                    }
                }
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Iterative JSON / JSONC tokenizer, reader, and FVJ1 decoder (WTF-8 preserving)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
enum JsonTokKind {
    Punct(char),
    String(Wtf8String),
    Number { value: f64, raw: String },
    Bool(bool),
    Null,
    End,
}

#[derive(Clone, Debug)]
struct JsonTok {
    kind: JsonTokKind,
    text: String,
    loc: SyntaxLocation,
}

impl JsonTok {
    fn is_punct(&self, ch: char) -> bool {
        matches!(self.kind, JsonTokKind::Punct(c) if c == ch)
    }

    fn is_closer(&self) -> bool {
        matches!(self.kind, JsonTokKind::Punct(']' | '}'))
    }
}

struct JsonScanner {
    cps: Vec<u32>,
    pos: usize,
    line: usize,
    col: usize,
    prev_cr: bool,
    allow_comments: bool,
}

impl JsonScanner {
    fn new(text: &Wtf8String, allow_comments: bool) -> Self {
        Self {
            cps: text.code_points().collect(),
            pos: 0,
            line: 1,
            col: 1,
            prev_cr: false,
            allow_comments,
        }
    }

    fn loc(&self) -> SyntaxLocation {
        SyntaxLocation {
            path: None,
            line: Some(self.line),
            column: Some(self.col),
        }
    }

    fn peek(&self) -> Option<u32> {
        self.cps.get(self.pos).copied()
    }

    fn peek_at(&self, offset: usize) -> Option<u32> {
        self.cps.get(self.pos + offset).copied()
    }

    fn bump(&mut self) -> Option<u32> {
        let cp = *self.cps.get(self.pos)?;
        self.pos += 1;
        if cp == b'\n' as u32 && self.prev_cr {
            self.prev_cr = false;
        } else if cp == b'\r' as u32 {
            self.line += 1;
            self.col = 1;
            self.prev_cr = true;
        } else if cp == b'\n' as u32 {
            self.line += 1;
            self.col = 1;
            self.prev_cr = false;
        } else {
            self.col += 1;
            self.prev_cr = false;
        }
        Some(cp)
    }

    fn starts_with_ascii(&self, s: &str) -> bool {
        let bytes = s.as_bytes();
        if self.pos + bytes.len() > self.cps.len() {
            return false;
        }
        bytes
            .iter()
            .enumerate()
            .all(|(i, &b)| self.cps[self.pos + i] == b as u32)
    }

    fn skip_ws(&mut self) -> Result<(), SyntaxError> {
        loop {
            while let Some(cp) = self.peek() {
                if matches!(cp, 0x20 | 0x09 | 0x0a | 0x0d) {
                    self.bump();
                } else {
                    break;
                }
            }
            if !self.allow_comments {
                return Ok(());
            }
            if self.peek() == Some(b'/' as u32) && self.peek_at(1) == Some(b'/' as u32) {
                self.bump();
                self.bump();
                while let Some(cp) = self.peek() {
                    if cp == b'\n' as u32 || cp == b'\r' as u32 {
                        break;
                    }
                    self.bump();
                }
                continue;
            }
            if self.peek() == Some(b'/' as u32) && self.peek_at(1) == Some(b'*' as u32) {
                let start_loc = self.loc();
                self.bump();
                self.bump();
                let mut closed = false;
                while let Some(cp) = self.bump() {
                    if cp == b'*' as u32 && self.peek() == Some(b'/' as u32) {
                        self.bump();
                        closed = true;
                        break;
                    }
                }
                if !closed {
                    return Err(SyntaxError::new("Unterminated block comment.", start_loc));
                }
                continue;
            }
            return Ok(());
        }
    }

    fn next_token(&mut self) -> Result<JsonTok, SyntaxError> {
        self.skip_ws()?;
        let loc = self.loc();
        let Some(cp) = self.peek() else {
            return Ok(JsonTok {
                kind: JsonTokKind::End,
                text: String::new(),
                loc,
            });
        };
        match cp {
            0x5b | 0x5d | 0x7b | 0x7d | 0x3a | 0x2c => {
                self.bump();
                let ch = cp as u8 as char;
                Ok(JsonTok {
                    kind: JsonTokKind::Punct(ch),
                    text: ch.to_string(),
                    loc,
                })
            }
            0x22 => self.read_string(loc),
            0x2d | 0x30..=0x39 => self.read_number(loc),
            _ if cp < 0x80 && (cp as u8).is_ascii_alphabetic() => self.read_word(loc),
            _ => {
                let shown = format_unexpected_cp(cp);
                Err(SyntaxError::new(
                    format!("Unexpected character: `{shown}`."),
                    loc,
                ))
            }
        }
    }

    fn read_string(&mut self, start_loc: SyntaxLocation) -> Result<JsonTok, SyntaxError> {
        self.bump(); // opening `"`
        let mut buf = Wtf8Buf::new();
        let mut raw_units = 1usize; // opening `"`
        while let Some(cp) = self.peek() {
            if cp == b'"' as u32 {
                self.bump();
                raw_units += 1;
                if raw_units > MAX_STRING_LENGTH {
                    return Err(SyntaxError::token_too_long(MAX_STRING_LENGTH, start_loc));
                }
                let s = buf.into_string();
                let text = format!("\"{}\"", content_of_wtf8(&s));
                return Ok(JsonTok {
                    kind: JsonTokKind::String(s),
                    text,
                    loc: start_loc,
                });
            }
            if cp < 0x20 {
                let err_loc = self.loc();
                return Err(SyntaxError::new(
                    format!(
                        "Unescaped control character in string: `{}`.",
                        format_unexpected_cp(cp)
                    ),
                    err_loc,
                ));
            }
            if cp == b'\\' as u32 {
                let esc_loc = self.loc();
                self.bump();
                let Some(esc) = self.bump() else {
                    return Err(SyntaxError::new("Unterminated string.", start_loc));
                };
                raw_units += 1 + if esc > 0xffff { 2 } else { 1 };
                match esc {
                    0x22 => buf.push_char('"'),
                    0x5c => buf.push_char('\\'),
                    0x2f => buf.push_char('/'),
                    0x62 => buf.push_char('\u{0008}'),
                    0x66 => buf.push_char('\u{000c}'),
                    0x6e => buf.push_char('\n'),
                    0x72 => buf.push_char('\r'),
                    0x74 => buf.push_char('\t'),
                    0x75 => {
                        let unit = self.read_hex4(esc_loc.clone())?;
                        raw_units += 4;
                        // Combine JSON UTF-16 surrogate pairs `\uD8xx\uDCxx` into one scalar,
                        // preserving lone surrogates in WTF-8!
                        if (0xd800..=0xdbff).contains(&unit)
                            && self.peek() == Some(b'\\' as u32)
                            && self.peek_at(1) == Some(b'u' as u32)
                        {
                            let saved = (self.pos, self.line, self.col, self.prev_cr);
                            self.bump();
                            self.bump();
                            if let Ok(low) = self.read_hex4(esc_loc.clone())
                                && (0xdc00..=0xdfff).contains(&low)
                            {
                                raw_units += 6;
                                if raw_units > MAX_STRING_LENGTH {
                                    return Err(SyntaxError::token_too_long(
                                        MAX_STRING_LENGTH,
                                        start_loc,
                                    ));
                                }
                                let combined = 0x10000 + ((unit - 0xd800) << 10) + (low - 0xdc00);
                                let _ = buf.push_code_point(combined);
                                continue;
                            }
                            self.pos = saved.0;
                            self.line = saved.1;
                            self.col = saved.2;
                            self.prev_cr = saved.3;
                        }
                        let _ = buf.push_code_point(unit);
                    }
                    other => {
                        return Err(SyntaxError::new(
                            format!(
                                "Invalid escape sequence: `\\{}`.",
                                format_unexpected_cp(other)
                            ),
                            esc_loc,
                        ));
                    }
                }
                if raw_units > MAX_STRING_LENGTH {
                    return Err(SyntaxError::token_too_long(MAX_STRING_LENGTH, start_loc));
                }
            } else {
                self.bump();
                raw_units += if cp > 0xffff { 2 } else { 1 };
                if raw_units > MAX_STRING_LENGTH {
                    return Err(SyntaxError::token_too_long(MAX_STRING_LENGTH, start_loc));
                }
                let _ = buf.push_code_point(cp);
            }
        }
        Err(SyntaxError::new("Unterminated string.", start_loc))
    }

    fn read_hex4(&mut self, err_loc: SyntaxLocation) -> Result<u32, SyntaxError> {
        let mut val = 0u32;
        for _ in 0..4 {
            let Some(cp) = self.bump() else {
                return Err(SyntaxError::new(
                    "Invalid Unicode escape: expected four hex digits.",
                    err_loc,
                ));
            };
            let digit = match cp {
                0x30..=0x39 => cp - 0x30,
                0x41..=0x46 => cp - 0x41 + 10,
                0x61..=0x66 => cp - 0x61 + 10,
                _ => {
                    return Err(SyntaxError::new(
                        "Invalid Unicode escape: expected four hex digits.",
                        err_loc,
                    ));
                }
            };
            val = (val << 4) | digit;
        }
        Ok(val)
    }

    fn read_number(&mut self, start_loc: SyntaxLocation) -> Result<JsonTok, SyntaxError> {
        let mut raw = String::new();
        if self.peek() == Some(b'-' as u32) {
            self.bump();
            raw.push('-');
        }
        match self.peek() {
            Some(0x30) => {
                self.bump();
                raw.push('0');
                if matches!(self.peek(), Some(0x30..=0x39)) {
                    return Err(SyntaxError::new(
                        "Leading zero not allowed in JSON number.",
                        start_loc,
                    ));
                }
            }
            Some(0x31..=0x39) => {
                while let Some(d @ 0x30..=0x39) = self.peek() {
                    self.bump();
                    raw.push(d as u8 as char);
                }
            }
            _ => {
                return Err(SyntaxError::new(
                    format!("Invalid number: `{raw}`."),
                    start_loc,
                ));
            }
        }
        if self.peek() == Some(b'.' as u32) {
            self.bump();
            raw.push('.');
            if !matches!(self.peek(), Some(0x30..=0x39)) {
                return Err(SyntaxError::new(
                    format!("Invalid number: `{raw}`."),
                    start_loc,
                ));
            }
            while let Some(d @ 0x30..=0x39) = self.peek() {
                self.bump();
                raw.push(d as u8 as char);
            }
        }
        if matches!(self.peek(), Some(0x65 | 0x45)) {
            let e = self.bump().unwrap() as u8 as char;
            raw.push(e);
            if matches!(self.peek(), Some(0x2b | 0x2d)) {
                raw.push(self.bump().unwrap() as u8 as char);
            }
            if !matches!(self.peek(), Some(0x30..=0x39)) {
                return Err(SyntaxError::new(
                    format!("Invalid number: `{raw}`."),
                    start_loc,
                ));
            }
            while let Some(d @ 0x30..=0x39) = self.peek() {
                self.bump();
                raw.push(d as u8 as char);
            }
        }
        let val: f64 = raw.parse().map_err(|_| {
            SyntaxError::new(format!("Invalid number: `{raw}`."), start_loc.clone())
        })?;
        if !val.is_finite() {
            return Err(SyntaxError::new(
                format!("Number out of range: `{raw}`."),
                start_loc,
            ));
        }
        Ok(JsonTok {
            text: raw.clone(),
            kind: JsonTokKind::Number { value: val, raw },
            loc: start_loc,
        })
    }

    fn read_word(&mut self, start_loc: SyntaxLocation) -> Result<JsonTok, SyntaxError> {
        let mut word = String::new();
        while let Some(cp) = self.peek() {
            if cp < 0x80 && ((cp as u8).is_ascii_alphanumeric() || cp == b'_' as u32) {
                self.bump();
                word.push(cp as u8 as char);
            } else {
                break;
            }
        }
        let kind = match word.as_str() {
            "true" => JsonTokKind::Bool(true),
            "false" => JsonTokKind::Bool(false),
            "null" => JsonTokKind::Null,
            _ => {
                return Err(SyntaxError::new(
                    format!("Unexpected word: `{word}`."),
                    start_loc,
                ));
            }
        };
        Ok(JsonTok {
            kind,
            text: word,
            loc: start_loc,
        })
    }
}

fn format_unexpected_cp(cp: u32) -> String {
    if (0xd800..=0xdfff).contains(&cp) || cp < 0x20 || cp == 0x7f {
        format!("\\u{{{cp:x}}}")
    } else if let Some(ch) = char::from_u32(cp) {
        let mut s = String::new();
        s.push(ch);
        visible_of(&s)
    } else {
        format!("\\u{{{cp:x}}}")
    }
}

#[derive(Debug)]
enum JsonNode {
    Null,
    Bool(bool),
    Number { value: f64, raw: String },
    String(Wtf8String),
    Array(Vec<LocatedNode>),
    Object(Vec<(Wtf8String, SyntaxLocation, LocatedNode)>),
}

impl Drop for JsonNode {
    fn drop(&mut self) {
        let mut stack: Vec<JsonNode> = Vec::new();
        drain_json_node(self, &mut stack);
        while let Some(mut cur) = stack.pop() {
            drain_json_node(&mut cur, &mut stack);
        }
    }
}

fn drain_json_node(node: &mut JsonNode, stack: &mut Vec<JsonNode>) {
    match node {
        JsonNode::Array(items) => {
            for item in std::mem::take(items) {
                stack.push(item.node);
            }
        }
        JsonNode::Object(entries) => {
            for (_, _, v) in std::mem::take(entries) {
                stack.push(v.node);
            }
        }
        _ => {}
    }
}

#[derive(Debug)]
struct LocatedNode {
    node: JsonNode,
    loc: SyntaxLocation,
}

enum ReadFrame {
    Array {
        loc: SyntaxLocation,
        items: Vec<LocatedNode>,
    },
    Object {
        loc: SyntaxLocation,
        entries: Vec<(Wtf8String, SyntaxLocation, LocatedNode)>,
        seen_keys: HashSet<Wtf8String>,
        pending_key: Option<(Wtf8String, SyntaxLocation)>,
    },
}

fn json_mismatch(tok: &JsonTok, what: &str) -> SyntaxError {
    match tok.kind {
        JsonTokKind::End => SyntaxError::expected(what, tok.loc.clone()),
        _ => SyntaxError::unexpected_token(&tok.text, what, tok.loc.clone()),
    }
}

fn read_json_node(scanner: &mut JsonScanner, max_depth: usize) -> Result<LocatedNode, SyntaxError> {
    let mut stack: Vec<ReadFrame> = Vec::new();
    let mut pending_tok = Some(scanner.next_token()?);

    loop {
        let tok = pending_tok.take().expect("next token");
        let mut finished: Option<LocatedNode> = match tok.kind {
            JsonTokKind::Null => Some(LocatedNode {
                node: JsonNode::Null,
                loc: tok.loc,
            }),
            JsonTokKind::Bool(b) => Some(LocatedNode {
                node: JsonNode::Bool(b),
                loc: tok.loc,
            }),
            JsonTokKind::Number { value, raw } => Some(LocatedNode {
                node: JsonNode::Number { value, raw },
                loc: tok.loc,
            }),
            JsonTokKind::String(s) => Some(LocatedNode {
                node: JsonNode::String(s),
                loc: tok.loc,
            }),
            JsonTokKind::Punct('[') => {
                if stack.len() >= max_depth {
                    return Err(SyntaxError::nesting_too_deep(MAX_DEPTH, tok.loc));
                }
                let next = scanner.next_token()?;
                if next.is_punct(']') {
                    Some(LocatedNode {
                        node: JsonNode::Array(Vec::new()),
                        loc: tok.loc,
                    })
                } else {
                    stack.push(ReadFrame::Array {
                        loc: tok.loc,
                        items: Vec::new(),
                    });
                    pending_tok = Some(next);
                    continue;
                }
            }
            JsonTokKind::Punct('{') => {
                if stack.len() >= max_depth {
                    return Err(SyntaxError::nesting_too_deep(MAX_DEPTH, tok.loc));
                }
                let next = scanner.next_token()?;
                if next.is_punct('}') {
                    Some(LocatedNode {
                        node: JsonNode::Object(Vec::new()),
                        loc: tok.loc,
                    })
                } else {
                    let JsonTokKind::String(key) = next.kind else {
                        return Err(json_mismatch(&next, "a string key"));
                    };
                    let key_loc = next.loc;
                    let colon = scanner.next_token()?;
                    if !colon.is_punct(':') {
                        return Err(json_mismatch(&colon, "`:`"));
                    }
                    let mut seen_keys = HashSet::new();
                    seen_keys.insert(key.clone());
                    stack.push(ReadFrame::Object {
                        loc: tok.loc,
                        entries: Vec::new(),
                        seen_keys,
                        pending_key: Some((key, key_loc)),
                    });
                    pending_tok = Some(scanner.next_token()?);
                    continue;
                }
            }
            _ => {
                if stack.is_empty() && tok.is_closer() {
                    return Err(SyntaxError::unmatched_closer(&tok.text, tok.loc));
                }
                return Err(json_mismatch(&tok, "a value"));
            }
        };

        while let Some(val) = finished.take() {
            let Some(frame) = stack.last_mut() else {
                return Ok(val);
            };
            match frame {
                ReadFrame::Array { items, .. } => {
                    items.push(val);
                    let sep = scanner.next_token()?;
                    if sep.is_punct(']') {
                        let Some(ReadFrame::Array { loc, items }) = stack.pop() else {
                            unreachable!()
                        };
                        finished = Some(LocatedNode {
                            node: JsonNode::Array(items),
                            loc,
                        });
                    } else if sep.is_punct(',') {
                        pending_tok = Some(scanner.next_token()?);
                        break;
                    } else {
                        return Err(json_mismatch(&sep, "`,` or `]`"));
                    }
                }
                ReadFrame::Object {
                    entries,
                    seen_keys,
                    pending_key,
                    ..
                } => {
                    let (k, kl) = pending_key.take().expect("pending key");
                    entries.push((k, kl, val));
                    let sep = scanner.next_token()?;
                    if sep.is_punct('}') {
                        let Some(ReadFrame::Object { loc, entries, .. }) = stack.pop() else {
                            unreachable!()
                        };
                        finished = Some(LocatedNode {
                            node: JsonNode::Object(entries),
                            loc,
                        });
                    } else if sep.is_punct(',') {
                        let key_tok = scanner.next_token()?;
                        let JsonTokKind::String(key) = key_tok.kind else {
                            return Err(json_mismatch(&key_tok, "a string key"));
                        };
                        if !seen_keys.insert(key.clone()) {
                            return Err(SyntaxError::duplicate_key(&key, key_tok.loc));
                        }
                        let colon = scanner.next_token()?;
                        if !colon.is_punct(':') {
                            return Err(json_mismatch(&colon, "`:`"));
                        }
                        *pending_key = Some((key, key_tok.loc));
                        pending_tok = Some(scanner.next_token()?);
                        break;
                    } else {
                        return Err(json_mismatch(&sep, "`,` or `}`"));
                    }
                }
            }
        }
    }
}

fn parse_json_value(text: &Wtf8String, allow_comments: bool) -> Result<Value, SyntaxError> {
    let mut scanner = JsonScanner::new(text, allow_comments);
    scanner.skip_ws()?;
    if scanner.peek().is_none() {
        return Err(SyntaxError::no_value(scanner.loc()));
    }
    let root = read_json_node(&mut scanner, MAX_DEPTH)?;
    let trailing = scanner.next_token()?;
    if !matches!(trailing.kind, JsonTokKind::End) {
        return Err(if trailing.is_closer() {
            SyntaxError::unmatched_closer(&trailing.text, trailing.loc)
        } else {
            SyntaxError::unexpected_token_after(&trailing.text, "the value", trailing.loc)
        });
    }
    decode_plain_json_node(root.node)
}

enum PlainDecodeFrame {
    Array {
        items: std::vec::IntoIter<LocatedNode>,
        builder: FabricArrayBuilder,
    },
    Object {
        entries: std::vec::IntoIter<(Wtf8String, SyntaxLocation, LocatedNode)>,
        map: BTreeMap<Wtf8String, Value>,
        pending_key: Option<Wtf8String>,
    },
}

fn decode_plain_json_node(root: JsonNode) -> Result<Value, SyntaxError> {
    let mut stack: Vec<PlainDecodeFrame> = Vec::new();
    let mut current = Some(root);

    loop {
        let mut cur_node = current.take().expect("node");
        let mut produced: Option<Value> = match &mut cur_node {
            JsonNode::Null => Some(Value::Null),
            JsonNode::Bool(b) => Some(Value::Boolean(*b)),
            JsonNode::Number { value, .. } => Some(Value::Float(*value)),
            JsonNode::String(s) => Some(Value::String(std::mem::take(s))),
            JsonNode::Array(items) => {
                stack.push(PlainDecodeFrame::Array {
                    items: std::mem::take(items).into_iter(),
                    builder: FabricArrayBuilder::new(),
                });
                None
            }
            JsonNode::Object(entries) => {
                stack.push(PlainDecodeFrame::Object {
                    entries: std::mem::take(entries).into_iter(),
                    map: BTreeMap::new(),
                    pending_key: None,
                });
                None
            }
        };

        loop {
            if let Some(val) = produced.take() {
                let Some(top) = stack.last_mut() else {
                    return Ok(val);
                };
                match top {
                    PlainDecodeFrame::Array { builder, .. } => {
                        builder.push_value(val).map_err(|_| {
                            SyntaxError::new("Array too long.", SyntaxLocation::default())
                        })?;
                    }
                    PlainDecodeFrame::Object {
                        map, pending_key, ..
                    } => {
                        let k = pending_key.take().expect("pending key");
                        map.insert(k, val);
                    }
                }
            }

            let Some(top) = stack.last_mut() else {
                unreachable!("returned when produced at empty stack")
            };
            match top {
                PlainDecodeFrame::Array { items, .. } => {
                    if let Some(next_node) = items.next() {
                        current = Some(next_node.node);
                        break;
                    }
                    let Some(PlainDecodeFrame::Array { builder, .. }) = stack.pop() else {
                        unreachable!()
                    };
                    produced = Some(Value::Array(builder.build()));
                }
                PlainDecodeFrame::Object {
                    entries,
                    pending_key,
                    ..
                } => {
                    if let Some((k, kloc, next_node)) = entries.next() {
                        if k.code_point_len() > MAX_SYMBOL_LENGTH {
                            return Err(SyntaxError::symbol_too_long(MAX_SYMBOL_LENGTH, kloc));
                        }
                        *pending_key = Some(k);
                        current = Some(next_node.node);
                        break;
                    }
                    let Some(PlainDecodeFrame::Object { map, .. }) = stack.pop() else {
                        unreachable!()
                    };
                    produced = Some(Value::Record(
                        FabricRecord::from_map(map).expect("keys checked"),
                    ));
                }
            }
        }
    }
}

fn parse_fvj1_value(text: &Wtf8String) -> Result<Value, SyntaxError> {
    let mut scanner = JsonScanner::new(text, false);
    scanner.skip_ws()?;
    if scanner.peek().is_none() {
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
    let root = read_json_node(&mut scanner, MAX_FVJ1_JSON_DEPTH)?;
    let trailing = scanner.next_token()?;
    if !matches!(trailing.kind, JsonTokKind::End) {
        return Err(if trailing.is_closer() {
            SyntaxError::unmatched_closer(&trailing.text, trailing.loc)
        } else {
            SyntaxError::unexpected_token_after(&trailing.text, "the value", trailing.loc)
        });
    }
    decode_fvj1_node(root.node, root.loc)
}

enum Fvj1DecodeFrame {
    Array {
        items: std::vec::IntoIter<LocatedNode>,
        builder: FabricArrayBuilder,
        literal: bool,
    },
    Record {
        entries: std::vec::IntoIter<(Wtf8String, SyntaxLocation, LocatedNode)>,
        map: BTreeMap<Wtf8String, Value>,
        pending_key: Option<Wtf8String>,
        literal: bool,
    },
    Pickle {
        tag: Wtf8String,
    },
    MessageArgs {
        name: Wtf8String,
        keywords_node: Option<LocatedNode>,
    },
    MessageKeywords {
        name: Wtf8String,
        args: FabricArray,
    },
}

fn decode_fvj1_base64url(s: &Wtf8String, loc: SyntaxLocation) -> Result<Vec<u8>, SyntaxError> {
    let Some(raw) = s.as_str() else {
        return Err(SyntaxError::new("Invalid base64url string.", loc));
    };
    let trimmed = raw.trim_end_matches('=');
    let pad = raw.len() - trimmed.len();
    if pad != 0 && (pad > 2 || !(trimmed.len() + pad).is_multiple_of(4)) {
        return Err(SyntaxError::new("Invalid base64url padding.", loc));
    }
    decode_base64url(trimmed).map_err(|_| SyntaxError::new("Invalid base64url string.", loc))
}

fn decode_fvj1_int(state: &mut JsonNode, loc: SyntaxLocation) -> Result<Value, SyntaxError> {
    let JsonNode::String(s) = state else {
        return Err(SyntaxError::new(
            "Expected a base64url string for integer state.",
            loc,
        ));
    };
    let bytes = decode_fvj1_base64url(s, loc.clone())?;
    if bytes.len() as u64 * 8 > MAX_INT_BITS + 8 {
        return Err(SyntaxError::int_too_large(MAX_INT_BITS, loc));
    }
    let bi = decode_twos_complement(&bytes)
        .map_err(|_| SyntaxError::new("Invalid two's-complement integer encoding.", loc.clone()))?;
    Value::checked_int(bi).map_err(|_| SyntaxError::int_too_large(MAX_INT_BITS, loc))
}

fn decode_fvj1_node(root: JsonNode, root_loc: SyntaxLocation) -> Result<Value, SyntaxError> {
    let mut stack: Vec<Fvj1DecodeFrame> = Vec::new();
    let mut current: Option<(JsonNode, bool, SyntaxLocation)> = Some((root, false, root_loc));

    loop {
        let (mut cur_node, literal, loc) = current.take().expect("node");
        let mut produced: Option<Value> = match &mut cur_node {
            JsonNode::Null => Some(Value::Null),
            JsonNode::Bool(b) => Some(Value::Boolean(*b)),
            JsonNode::Number { value, .. } => Some(Value::Float(*value)),
            JsonNode::String(s) => Some(Value::String(std::mem::take(s))),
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
                let reserved_idx = entries
                    .iter()
                    .position(|(k, _, _)| k.as_bytes().starts_with(b"/"));
                if let Some(ridx) = reserved_idx {
                    if entries.len() != 1 {
                        let (k, kl, _) = &entries[ridx];
                        return Err(SyntaxError::new(
                            format!(
                                "Reserved FVJ1 key `{}` cannot appear alongside other keys.",
                                content_of_wtf8(k)
                            ),
                            kl.clone(),
                        ));
                    }
                    let (key, kloc, mut val_located) = entries.pop().unwrap();
                    let val_loc = val_located.loc;
                    let val_node = &mut val_located.node;
                    match key.as_str() {
                        Some("/") => {
                            return Err(SyntaxError::new("Empty FVJ1 tag `/`.", kloc));
                        }
                        Some("/hole") => {
                            return Err(SyntaxError::new(
                                "FVJ1 `/hole` is only allowed inside an array.",
                                kloc,
                            ));
                        }
                        Some("/object") => {
                            let JsonNode::Object(ref mut inner) = *val_node else {
                                return Err(SyntaxError::new(
                                    "FVJ1 `/object` value must be an object.",
                                    loc,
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
                                return Err(SyntaxError::new(
                                    "FVJ1 `Undefined@1` state must be `null`.",
                                    loc,
                                ));
                            }
                            Some(Value::Undefined)
                        }
                        Some("/Symbol@1") => {
                            let JsonNode::String(ref mut s) = *val_node else {
                                return Err(SyntaxError::new(
                                    "FVJ1 `Symbol@1` state must be a string.",
                                    loc,
                                ));
                            };
                            let s = std::mem::take(s);
                            if s.code_point_len() > MAX_SYMBOL_LENGTH {
                                return Err(SyntaxError::symbol_too_long(MAX_SYMBOL_LENGTH, loc));
                            }
                            Some(Value::symbol(s).expect("checked length"))
                        }
                        Some("/SpecialNumber@1") => {
                            let JsonNode::String(ref s) = *val_node else {
                                return Err(SyntaxError::new(
                                    "FVJ1 `SpecialNumber@1` state must be a string.",
                                    loc,
                                ));
                            };
                            let f = match s.as_str() {
                                Some("NaN") => f64::NAN,
                                Some("+Infinity") => f64::INFINITY,
                                Some("-Infinity") => f64::NEG_INFINITY,
                                Some("-0") => -0.0,
                                _ => {
                                    return Err(SyntaxError::new(
                                        "Invalid FVJ1 `SpecialNumber@1` state.",
                                        loc,
                                    ));
                                }
                            };
                            Some(Value::Float(f))
                        }
                        Some("/BigInt@1") => Some(decode_fvj1_int(val_node, loc)?),
                        Some("/Bytes@1") => {
                            let JsonNode::String(ref s) = *val_node else {
                                return Err(SyntaxError::new(
                                    "FVJ1 `Bytes@1` state must be a string.",
                                    loc,
                                ));
                            };
                            let bytes = decode_fvj1_base64url(s, loc)?;
                            Some(Value::blob(bytes))
                        }
                        Some("/Hash@1") => {
                            let JsonNode::Object(ref mut obj) = *val_node else {
                                return Err(SyntaxError::new(
                                    "FVJ1 `Hash@1` state must be an object.",
                                    loc,
                                ));
                            };
                            let mut hash_str = None;
                            let mut tag_str = None;
                            for (k, _, mut v) in std::mem::take(obj) {
                                match k.as_str() {
                                    Some("hash") => {
                                        if let JsonNode::String(ref mut s) = v.node {
                                            hash_str = Some(std::mem::take(s));
                                        }
                                    }
                                    Some("tag") => {
                                        if let JsonNode::String(ref mut s) = v.node {
                                            tag_str = Some(std::mem::take(s));
                                        }
                                    }
                                    _ => {
                                        return Err(SyntaxError::new(
                                            "Unexpected property in FVJ1 `Hash@1` state.",
                                            loc,
                                        ));
                                    }
                                }
                            }
                            let (Some(hs), Some(ts)) = (hash_str, tag_str) else {
                                return Err(SyntaxError::new("Invalid FVJ1 `Hash@1` state.", loc));
                            };
                            if !ts.as_str().is_some_and(is_tag) {
                                return Err(SyntaxError::new(
                                    "Invalid hash tag in FVJ1 `Hash@1`.",
                                    loc,
                                ));
                            }
                            let bytes = decode_fvj1_base64url(&hs, loc.clone())?;
                            Some(
                                Value::hash(ts, bytes)
                                    .map_err(|_| SyntaxError::new("Invalid `Hash@1`.", loc))?,
                            )
                        }
                        Some("/Message@1") => {
                            let JsonNode::Object(ref mut obj) = *val_node else {
                                return Err(SyntaxError::new(
                                    "FVJ1 `Message@1` state must be an object.",
                                    loc,
                                ));
                            };
                            let mut args_node = None;
                            let mut kw_node = None;
                            let mut name_str = None;
                            for (k, _, mut v) in std::mem::take(obj) {
                                match k.as_str() {
                                    Some("args") if matches!(v.node, JsonNode::Array(_)) => {
                                        args_node = Some(v);
                                    }
                                    Some("keywords") if matches!(v.node, JsonNode::Object(_)) => {
                                        kw_node = Some(v);
                                    }
                                    Some("name") => {
                                        if let JsonNode::String(ref mut s) = v.node {
                                            name_str = Some(std::mem::take(s));
                                        }
                                    }
                                    _ => {
                                        return Err(SyntaxError::new(
                                            "Unexpected property in FVJ1 `Message@1` state.",
                                            loc,
                                        ));
                                    }
                                }
                            }
                            let (Some(args), Some(kw), Some(msg_name)) =
                                (args_node, kw_node, name_str)
                            else {
                                return Err(SyntaxError::new(
                                    "Invalid FVJ1 `Message@1` state.",
                                    loc,
                                ));
                            };
                            if msg_name.code_point_len() > MAX_SYMBOL_LENGTH {
                                return Err(SyntaxError::symbol_too_long(MAX_SYMBOL_LENGTH, loc));
                            }
                            if stack.len() >= MAX_DEPTH {
                                return Err(SyntaxError::nesting_too_deep(MAX_DEPTH, loc));
                            }
                            stack.push(Fvj1DecodeFrame::MessageArgs {
                                name: msg_name,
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
                                let Value::Int(n) = decode_fvj1_int(val_node, loc.clone())? else {
                                    unreachable!("decode_fvj1_int always returns Value::Int")
                                };
                                Some(
                                    Value::quant(Wtf8String::from(unit), QuantNumber::Int(n))
                                        .map_err(|_| SyntaxError::new("Invalid quant.", loc))?,
                                )
                            } else {
                                if !is_type_tag(tag) {
                                    return Err(SyntaxError::new(
                                        format!("`{other}` is not a valid FVJ1 type tag."),
                                        kloc,
                                    ));
                                }
                                if stack.len() >= MAX_DEPTH {
                                    return Err(SyntaxError::nesting_too_deep(MAX_DEPTH, loc));
                                }
                                stack.push(Fvj1DecodeFrame::Pickle {
                                    tag: Wtf8String::from(tag),
                                });
                                let inner = std::mem::replace(val_node, JsonNode::Null);
                                current = Some((inner, false, val_loc));
                                continue;
                            }
                        }
                        None => {
                            return Err(SyntaxError::new(
                                format!(
                                    "`{}` is not a valid FVJ1 type tag.",
                                    content_of_wtf8(&key)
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
                            SyntaxError::new("Array too long.", SyntaxLocation::default())
                        })?;
                    }
                    Fvj1DecodeFrame::Record {
                        map, pending_key, ..
                    } => {
                        let k = pending_key.take().expect("pending key");
                        map.insert(k, val);
                    }
                    Fvj1DecodeFrame::Pickle { .. } => {
                        let Some(Fvj1DecodeFrame::Pickle { tag }) = stack.pop() else {
                            unreachable!()
                        };
                        produced = Some(Value::pickle(tag, val).expect("type tag fits symbol"));
                        continue;
                    }
                    Fvj1DecodeFrame::MessageArgs { .. } => {
                        let Some(Fvj1DecodeFrame::MessageArgs {
                            name,
                            mut keywords_node,
                        }) = stack.pop()
                        else {
                            unreachable!()
                        };
                        let Value::Array(arr) = val else {
                            unreachable!("MessageArgs decodes Array")
                        };
                        if arr.size() != arr.len() {
                            return Err(SyntaxError::new(
                                "FVJ1 `Message@1` args may not contain holes.",
                                SyntaxLocation::default(),
                            ));
                        }
                        let kw_node = keywords_node.take().expect("keywords node");
                        stack.push(Fvj1DecodeFrame::MessageKeywords { name, args: arr });
                        current = Some((kw_node.node, false, kw_node.loc));
                        break;
                    }
                    Fvj1DecodeFrame::MessageKeywords { .. } => {
                        let Some(Fvj1DecodeFrame::MessageKeywords { name, args }) = stack.pop()
                        else {
                            unreachable!()
                        };
                        let Value::Record(kw) = val else {
                            unreachable!("MessageKeywords decodes Record")
                        };
                        produced = Some(Value::Message(
                            FabricMessage::new(name, args, kw).map_err(|_| {
                                SyntaxError::new("Invalid Message@1.", SyntaxLocation::default())
                            })?,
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
                            && ents[0].0.as_str() == Some("/hole")
                        {
                            let JsonNode::Number { ref raw, .. } = ents[0].2.node else {
                                return Err(SyntaxError::new(
                                    "FVJ1 `/hole` count must be a positive integer.",
                                    ents[0].1.clone(),
                                ));
                            };
                            let count: u64 =
                                raw.parse().ok().filter(|&n| n >= 1).ok_or_else(|| {
                                    SyntaxError::new(
                                        "FVJ1 `/hole` count must be a positive integer.",
                                        ents[0].1.clone(),
                                    )
                                })?;
                            if count
                                > (MAX_ARRAY_LENGTH as u64).saturating_sub(builder.len() as u64)
                            {
                                return Err(SyntaxError::new("Array too long.", ents[0].1.clone()));
                            }
                            builder.push_holes(count).map_err(|_| {
                                SyntaxError::new("Array too long.", ents[0].1.clone())
                            })?;
                            continue;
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
