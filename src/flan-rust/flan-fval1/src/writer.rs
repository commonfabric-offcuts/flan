//! Iterative canonical FVAL1 and `debug` writers for [`Value`].
//!
//! Uses an explicit work stack rather than call-stack recursion so deep values
//! (up to [`MAX_DEPTH`] in FVAL1 and unbounded in `debug`) never overflow the
//! thread stack.

use flan_data_model::{
    ArrayItem, FabricArray, FabricMessage, FabricPickle, FabricRecord, Problem, QuantNumber,
    RuntimeError, Value, format_float, render_problem_message,
};
use flan_util::{
    Wtf8String, encode_base64url, encode_hex, is_identifier, is_tag, is_type_tag, is_unquoted_key,
    is_unquoted_pickle_tag, is_unquoted_tag, visible_of,
};
use num_bigint::BigInt;

use crate::escape::{escape_multiline_line, format_quoted_string};
use crate::output::{OutputSink, OutputSpan, SpanKind, SpanSink, TextSink};
use crate::syntax_error::MAX_DEPTH;

/// Bytes per line for indented `blob` values (`#0x[...]`).
const BLOB_BYTES_PER_LINE: usize = 32;

/// Hex characters per group in indented `blob` values (4 bytes = 8 hex digits).
const BLOB_HEX_GROUP: usize = 8;

/// Base64url characters per line for indented `hash` values.
const HASH_CHARS_PER_LINE: usize = 48;

/// Minimum number of quotes opening and closing a multi-line string.
const MIN_MULTILINE_QUOTES: usize = 3;

/// Default indentation width in spaces.
const INDENT_STEP: usize = 2;

/// Output layout: indented (multi-line) or compact (single-line).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Layout {
    /// Human-readable multi-line layout with 2-space indentation.
    Indented,
    /// Single-line layout with minimal whitespace.
    Compact,
}

/// Output format mode: strict FVAL1 or write-anything `debug`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FormatMode {
    /// Strict FVAL1 syntax, optionally preceded by `fval1:`.
    Fval1 {
        /// Whether to emit the `fval1:` prefix before the value.
        prefixed: bool,
    },
    /// `debug` output form (FVAL1 where valid, plus non-FVAL1 tags).
    Debug,
}

/// Stringifies `value` as canonical FVAL1.
pub fn stringify_fval1(
    value: &Value,
    layout: Layout,
    prefixed: bool,
) -> Result<String, RuntimeError> {
    let mut sink = TextSink::new();
    write_value(value, layout, FormatMode::Fval1 { prefixed }, &mut sink)?;
    Ok(sink.into_string())
}

/// Stringifies `value` in the `debug` output form.
pub fn stringify_debug(value: &Value, layout: Layout) -> Result<String, RuntimeError> {
    let mut sink = TextSink::new();
    write_value(value, layout, FormatMode::Debug, &mut sink)?;
    Ok(sink.into_string())
}

/// Emits `value` as FVAL1 [`OutputSpan`]s.
pub fn spans_fval1(
    value: &Value,
    layout: Layout,
    prefixed: bool,
) -> Result<Vec<OutputSpan>, RuntimeError> {
    let mut sink = SpanSink::new();
    write_value(value, layout, FormatMode::Fval1 { prefixed }, &mut sink)?;
    Ok(sink.into_spans())
}

/// Emits `value` as `debug` [`OutputSpan`]s.
pub fn spans_debug(value: &Value, layout: Layout) -> Result<Vec<OutputSpan>, RuntimeError> {
    let mut sink = SpanSink::new();
    write_value(value, layout, FormatMode::Debug, &mut sink)?;
    Ok(sink.into_spans())
}

/// Returns the human-readable message for a problem [`FabricPickle`], matching
/// `core:errors`'s `messageOf()`.
///
/// Uses [`render_problem_message`] when `problem` is a well-formed catalog
/// problem, and otherwise falls back to its compact `debug` representation
/// with non-graphic characters escaped via [`flan_util::visible_of`].
pub fn message_of(problem: &FabricPickle) -> Wtf8String {
    if let Some(msg) = render_problem_message(problem) {
        return msg;
    }
    let value = Value::Pickle(problem.clone());
    let text =
        stringify_debug(&value, Layout::Compact).expect("debug writer is infallible for any Value");
    Wtf8String::from(visible_of(&text))
}

/// Formats a [`RuntimeError`] with its span resolved against `text` (or
/// `<path>@<start>+<length>` when `text` is `None`), using [`message_of`] so
/// arbitrary problem pickles render in compact `debug` form and leaving out
/// the outer span for self-located problems.
pub fn format_runtime_error(
    err: &RuntimeError,
    text: Option<&str>,
    default_path: Option<&str>,
) -> String {
    let msg = message_of(err.problem()).to_string_lossy().into_owned();
    match err.format_location(text, default_path) {
        Some(loc) => format!("{loc}: {msg}"),
        None => msg,
    }
}

/// Writes `value` into `sink` in the chosen `layout` and `mode`.
pub fn write_value(
    value: &Value,
    layout: Layout,
    mode: FormatMode,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    write_value_at_indent(value, layout, mode, 0, sink)
}

/// Writes `value` into `sink` in the chosen `layout` and `mode`, starting at
/// `indent_level` (for embedding pure data values inside runtime containers
/// without losing indentation).
pub fn write_value_at_indent(
    value: &Value,
    layout: Layout,
    mode: FormatMode,
    indent_level: usize,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    write_value_with_indent(value, layout, mode, indent_level, INDENT_STEP, sink)
}

/// Like [`write_value_at_indent`], using `indent_step` spaces per indentation
/// level.
pub fn write_value_with_indent(
    value: &Value,
    layout: Layout,
    mode: FormatMode,
    indent_level: usize,
    indent_step: usize,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    let indented = layout == Layout::Indented;
    if let FormatMode::Fval1 { prefixed: true } = mode {
        sink.emit(SpanKind::Prefix, "fval1:");
        if indented {
            sink.emit(SpanKind::Whitespace, " ");
        }
    }

    let max_depth = match mode {
        FormatMode::Fval1 { .. } => Some(MAX_DEPTH),
        FormatMode::Debug => None,
    };

    let mut stack = vec![WriteStep::Value {
        value,
        indent_level,
        depth: 0,
    }];

    while let Some(step) = stack.pop() {
        match step {
            WriteStep::Emit(kind, text) => sink.emit(kind, text),
            WriteStep::EmitOwned(kind, text) => sink.emit(kind, &text),
            WriteStep::Newline(level) => {
                let spaces = indent_str(level, indent_step);
                sink.newline(&spaces);
            }
            WriteStep::Holes(count) => write_holes(count, indented, sink),
            WriteStep::Value {
                value,
                indent_level,
                depth,
            } => {
                write_one(
                    value,
                    indent_level,
                    indent_step,
                    depth,
                    indented,
                    mode,
                    max_depth,
                    sink,
                    &mut stack,
                )?;
            }
        }
    }

    Ok(())
}

enum WriteStep<'a> {
    Value {
        value: &'a Value,
        indent_level: usize,
        depth: usize,
    },
    Emit(SpanKind, &'static str),
    EmitOwned(SpanKind, String),
    Newline(usize),
    Holes(usize),
}

#[derive(Clone, Copy)]
enum TagKind {
    Pickle,
    Hash,
    QuantUnit,
}

#[allow(clippy::too_many_arguments)]
fn write_one<'a>(
    value: &'a Value,
    indent_level: usize,
    indent_step: usize,
    depth: usize,
    indented: bool,
    mode: FormatMode,
    max_depth: Option<usize>,
    sink: &mut dyn OutputSink,
    stack: &mut Vec<WriteStep<'a>>,
) -> Result<(), RuntimeError> {
    match value {
        Value::Null => sink.emit(SpanKind::Null, "null"),
        Value::Undefined => sink.emit(SpanKind::Null, "undefined"),
        Value::Boolean(b) => sink.emit(SpanKind::Boolean, if *b { "true" } else { "false" }),
        Value::Int(n) => sink.emit(SpanKind::Int, &n.to_string()),
        Value::Float(x) => sink.emit(SpanKind::Float, &format_float(*x)),
        Value::String(s) => {
            if indented && s.as_bytes().contains(&b'\n') {
                // A multi-line string that is the whole value (depth 0 and
                // indent level 0) has no extra indentation; one inside any
                // container (including a runtime container that starts data
                // writing at indent level 1+) is indented one level further.
                let content_indent = if depth == 0 && indent_level == 0 {
                    0
                } else {
                    indent_level + 1
                };
                write_multiline_string(s, content_indent, indent_step, sink);
            } else {
                sink.emit(SpanKind::String, &format_quoted_string(s, indented));
            }
        }
        Value::Symbol(s) => {
            sink.emit(SpanKind::Symbol, &format_symbol(s, indented));
        }
        Value::Blob(bytes) => write_blob(bytes, indent_level, indent_step, indented, sink),
        Value::Hash { tag, payload } => {
            let tag_text = format_tag(tag, TagKind::Hash, indented, mode)?;
            write_hash(
                &tag_text,
                payload,
                indent_level,
                indent_step,
                indented,
                sink,
            );
        }
        Value::Quant { unit, value: qval } => {
            let unit_text = format_tag(unit, TagKind::QuantUnit, indented, mode)?;
            write_quant(&unit_text, qval, indented, sink);
        }
        Value::Array(arr) => {
            let next_depth = depth + 1;
            check_write_depth(next_depth, max_depth)?;
            push_array(arr, indent_level, next_depth, indented, sink, stack);
        }
        Value::Record(rec) => {
            let next_depth = depth + 1;
            check_write_depth(next_depth, max_depth)?;
            push_record(rec, indent_level, next_depth, indented, sink, stack);
        }
        Value::Pickle(pickle) => {
            let next_depth = depth + 1;
            check_write_depth(next_depth, max_depth)?;
            let tag_text = format_tag(pickle.tag(), TagKind::Pickle, indented, mode)?;
            let payload = pickle.payload();
            sink.emit(SpanKind::Type, &format!("#{tag_text}"));
            if matches!(payload, Value::Array(_) | Value::Record(_)) {
                if indented {
                    sink.emit(SpanKind::Whitespace, " ");
                }
                stack.push(WriteStep::Value {
                    value: payload,
                    indent_level,
                    depth: next_depth,
                });
            } else {
                sink.emit(SpanKind::Delimiter, "(");
                stack.push(WriteStep::Emit(SpanKind::Delimiter, ")"));
                stack.push(WriteStep::Value {
                    value: payload,
                    indent_level,
                    depth: next_depth,
                });
            }
        }
        Value::Message(msg) => {
            // Message is one level, and its argument list is another.
            let msg_depth = depth + 1;
            let args_depth = depth + 2;
            check_write_depth(msg_depth, max_depth)?;
            check_write_depth(args_depth, max_depth)?;
            push_message(msg, indent_level, args_depth, indented, sink, stack);
        }
    }
    Ok(())
}

fn check_write_depth(depth: usize, max_depth: Option<usize>) -> Result<(), RuntimeError> {
    if let Some(limit) = max_depth
        && depth > limit
    {
        return Err(RuntimeError::new(Problem::WrittenTooDeep {
            max: BigInt::from(limit),
        }));
    }
    Ok(())
}

fn indent_str(level: usize, step: usize) -> String {
    " ".repeat(level * step)
}

fn format_symbol(s: &Wtf8String, spaced: bool) -> String {
    if let Some(utf8) = s.as_str()
        && is_unquoted_tag(utf8)
    {
        return format!("@{utf8}");
    }
    format!("@{}", format_quoted_string(s, spaced))
}

/// Formats a record key or object name (`Fval1Writer.#keyText`).
pub fn format_key(k: &Wtf8String, spaced: bool) -> String {
    if let Some(utf8) = k.as_str()
        && is_unquoted_key(utf8)
    {
        return utf8.to_string();
    }
    format_quoted_string(k, spaced)
}

/// Formats an identifier or quoted name (`Fval1Writer.#nameText`).
pub fn format_name(name: &Wtf8String, spaced: bool) -> String {
    if let Some(utf8) = name.as_str()
        && is_identifier(utf8)
    {
        return utf8.to_string();
    }
    format_quoted_string(name, spaced)
}

/// Formats a pickle or hash/quant tag in `debug` form (`DebugStringifier.#tagText`).
pub fn format_debug_tag(tag: &Wtf8String, is_pickle: bool, spaced: bool) -> String {
    if let Some(utf8) = tag.as_str() {
        let unquoted = if is_pickle {
            is_unquoted_pickle_tag(utf8)
        } else {
            is_unquoted_tag(utf8)
        };
        if unquoted {
            return utf8.to_string();
        }
    }
    format_quoted_string(tag, spaced)
}

fn format_tag(
    tag: &Wtf8String,
    kind: TagKind,
    spaced: bool,
    mode: FormatMode,
) -> Result<String, RuntimeError> {
    match mode {
        FormatMode::Fval1 { .. } => {
            if let Some(utf8) = tag.as_str() {
                let valid = match kind {
                    TagKind::Pickle => is_type_tag(utf8),
                    TagKind::Hash | TagKind::QuantUnit => is_tag(utf8),
                };
                if valid {
                    return Ok(utf8.to_string());
                }
            }
            match kind {
                TagKind::Pickle => Err(RuntimeError::new(Problem::TagNotWritable {
                    format_name: Wtf8String::from("fval1"),
                    kind: Wtf8String::from("pickle"),
                    tag: tag.clone(),
                })),
                TagKind::Hash => Err(RuntimeError::new(Problem::TagNotWritable {
                    format_name: Wtf8String::from("fval1"),
                    kind: Wtf8String::from("hash"),
                    tag: tag.clone(),
                })),
                TagKind::QuantUnit => Err(RuntimeError::new(Problem::QuantUnitNotWritable {
                    format_name: Wtf8String::from("fval1"),
                    unit: tag.clone(),
                })),
            }
        }
        FormatMode::Debug => {
            if let Some(utf8) = tag.as_str() {
                let unquoted = match kind {
                    TagKind::Pickle => is_unquoted_pickle_tag(utf8),
                    TagKind::Hash | TagKind::QuantUnit => is_unquoted_tag(utf8),
                };
                if unquoted {
                    return Ok(utf8.to_string());
                }
            }
            Ok(format_quoted_string(tag, spaced))
        }
    }
}

fn write_holes(count: usize, indented: bool, sink: &mut dyn OutputSink) {
    sink.emit(SpanKind::Keyword, "hole");
    if count != 1 {
        if indented {
            sink.emit(SpanKind::Whitespace, " ");
        }
        sink.emit(SpanKind::Punctuation, "*");
        if indented {
            sink.emit(SpanKind::Whitespace, " ");
        }
        sink.emit(SpanKind::Int, &count.to_string());
    }
}

fn write_blob(
    bytes: &[u8],
    indent_level: usize,
    indent_step: usize,
    indented: bool,
    sink: &mut dyn OutputSink,
) {
    sink.emit(SpanKind::Keyword, "#0x");
    sink.emit(SpanKind::Delimiter, "[");
    if bytes.is_empty() {
        sink.emit(SpanKind::Delimiter, "]");
        return;
    }

    if !indented {
        sink.emit(SpanKind::Blob, &encode_hex(bytes));
        sink.emit(SpanKind::Delimiter, "]");
        return;
    }

    if bytes.len() <= BLOB_BYTES_PER_LINE {
        let hex = encode_hex(bytes);
        let mut i = 0;
        while i < hex.len() {
            if i != 0 {
                sink.emit(SpanKind::Whitespace, " ");
            }
            let end = (i + BLOB_HEX_GROUP).min(hex.len());
            sink.emit(SpanKind::Blob, &hex[i..end]);
            i = end;
        }
        sink.emit(SpanKind::Delimiter, "]");
        return;
    }

    let inner = indent_str(indent_level + 1, indent_step);
    for line_bytes in bytes.chunks(BLOB_BYTES_PER_LINE) {
        sink.newline(&inner);
        let hex = encode_hex(line_bytes);
        let mut i = 0;
        while i < hex.len() {
            if i != 0 {
                sink.emit(SpanKind::Whitespace, " ");
            }
            let end = (i + BLOB_HEX_GROUP).min(hex.len());
            sink.emit(SpanKind::Blob, &hex[i..end]);
            i = end;
        }
    }
    sink.newline(&indent_str(indent_level, indent_step));
    sink.emit(SpanKind::Delimiter, "]");
}

fn write_hash(
    tag_text: &str,
    payload: &[u8],
    indent_level: usize,
    indent_step: usize,
    indented: bool,
    sink: &mut dyn OutputSink,
) {
    let encoded = encode_base64url(payload);
    sink.emit(SpanKind::Keyword, "#base64");
    sink.emit(SpanKind::Delimiter, "[");
    sink.emit(SpanKind::Type, tag_text);
    sink.emit(SpanKind::Punctuation, ":");

    if !indented {
        if !encoded.is_empty() {
            sink.emit(SpanKind::Blob, &encoded);
        }
    } else if encoded.len() > HASH_CHARS_PER_LINE {
        let inner = indent_str(indent_level + 1, indent_step);
        let mut i = 0;
        while i < encoded.len() {
            sink.newline(&inner);
            let end = (i + HASH_CHARS_PER_LINE).min(encoded.len());
            sink.emit(SpanKind::Blob, &encoded[i..end]);
            i = end;
        }
        sink.newline(&indent_str(indent_level, indent_step));
    } else if !encoded.is_empty() {
        sink.emit(SpanKind::Whitespace, " ");
        sink.emit(SpanKind::Blob, &encoded);
    }

    sink.emit(SpanKind::Delimiter, "]");
}

fn write_quant(unit_text: &str, qval: &QuantNumber, indented: bool, sink: &mut dyn OutputSink) {
    sink.emit(SpanKind::Keyword, "#quant");
    sink.emit(SpanKind::Delimiter, "[");
    sink.emit(SpanKind::Type, unit_text);
    sink.emit(SpanKind::Punctuation, ":");
    if indented {
        sink.emit(SpanKind::Whitespace, " ");
    }
    match qval {
        QuantNumber::Int(n) => sink.emit(SpanKind::Int, &n.to_string()),
        QuantNumber::Float(x) => sink.emit(SpanKind::Float, &format_float(*x)),
    }
    sink.emit(SpanKind::Delimiter, "]");
}

fn write_multiline_string(
    s: &Wtf8String,
    content_indent_level: usize,
    indent_step: usize,
    sink: &mut dyn OutputSink,
) {
    let quote_count = multiline_quote_count(s);
    let quotes = "\"".repeat(quote_count);
    let indentation = indent_str(content_indent_level, indent_step);

    sink.emit(SpanKind::String, &quotes);

    let bytes = s.as_bytes();
    let ends_with_newline = bytes.last() == Some(&b'\n');

    let mut line_start_cp = 0usize;
    let total_cps = s.code_point_len();

    for (cp_idx, cp) in s.code_points().enumerate() {
        if cp == b'\n' as u32 {
            let line = s.slice_code_points(line_start_cp, cp_idx);
            let escaped = escape_multiline_line(&line, true);
            if escaped.is_empty() {
                sink.newline("");
            } else {
                sink.newline(&indentation);
                sink.emit(SpanKind::String, &escaped);
            }
            line_start_cp = cp_idx + 1;
        }
    }

    if !ends_with_newline && line_start_cp < total_cps {
        let line = s.slice_code_points(line_start_cp, total_cps);
        let escaped = escape_multiline_line(&line, true);
        if escaped.is_empty() {
            sink.newline("");
        } else {
            sink.newline(&indentation);
            sink.emit(SpanKind::String, &escaped);
        }
    }

    sink.newline(&indentation);
    if ends_with_newline {
        sink.emit(SpanKind::String, &quotes);
    } else {
        sink.emit(SpanKind::String, &format!("-{quotes}"));
    }
}

/// Computes the opening/closing quote count for a multi-line string: at least
/// 3, and strictly greater than any run of quotes starting a content line
/// (after optional spaces and an optional `-`).
fn multiline_quote_count(s: &Wtf8String) -> usize {
    let mut count = MIN_MULTILINE_QUOTES;
    let bytes = s.as_bytes();

    let mut pos = 0;
    while pos <= bytes.len() {
        let mut i = pos;
        while i < bytes.len() && bytes[i] == b' ' {
            i += 1;
        }
        if i < bytes.len() && bytes[i] == b'-' {
            i += 1;
        }
        let q_start = i;
        while i < bytes.len() && bytes[i] == b'"' {
            i += 1;
        }
        let q_len = i - q_start;
        if q_len >= count {
            count = q_len + 1;
        }

        match bytes[pos..].iter().position(|&b| b == b'\n') {
            Some(rel) => pos += rel + 1,
            None => break,
        }
    }

    count
}

fn push_array<'a>(
    arr: &'a FabricArray,
    indent_level: usize,
    next_depth: usize,
    indented: bool,
    sink: &mut dyn OutputSink,
    stack: &mut Vec<WriteStep<'a>>,
) {
    sink.emit(SpanKind::Delimiter, "[");
    if arr.is_empty() {
        sink.emit(SpanKind::Delimiter, "]");
        return;
    }

    let items: Vec<ArrayItem<'a>> = arr.items().collect();

    stack.push(WriteStep::Emit(SpanKind::Delimiter, "]"));
    if indented {
        stack.push(WriteStep::Newline(indent_level));
    }

    let inner = indent_level + 1;
    for (idx, item) in items.into_iter().enumerate().rev() {
        match item {
            ArrayItem::Value { value: v, .. } => stack.push(WriteStep::Value {
                value: v,
                indent_level: inner,
                depth: next_depth,
            }),
            ArrayItem::Holes { count: n, .. } => stack.push(WriteStep::Holes(n)),
        }
        if indented {
            stack.push(WriteStep::Newline(inner));
        }
        if idx != 0 {
            stack.push(WriteStep::Emit(SpanKind::Punctuation, ","));
        }
    }
}

fn push_record<'a>(
    rec: &'a FabricRecord,
    indent_level: usize,
    next_depth: usize,
    indented: bool,
    sink: &mut dyn OutputSink,
    stack: &mut Vec<WriteStep<'a>>,
) {
    sink.emit(SpanKind::Delimiter, "{");
    if rec.is_empty() {
        sink.emit(SpanKind::Delimiter, "}");
        return;
    }

    stack.push(WriteStep::Emit(SpanKind::Delimiter, "}"));
    if indented {
        stack.push(WriteStep::Newline(indent_level));
    }

    let inner = indent_level + 1;
    let entries: Vec<_> = rec.iter().collect();
    for (idx, (k, v)) in entries.into_iter().enumerate().rev() {
        stack.push(WriteStep::Value {
            value: v,
            indent_level: inner,
            depth: next_depth,
        });
        if indented {
            stack.push(WriteStep::Emit(SpanKind::Whitespace, " "));
        }
        stack.push(WriteStep::Emit(SpanKind::Punctuation, ":"));
        stack.push(WriteStep::EmitOwned(SpanKind::Key, format_key(k, indented)));
        if indented {
            stack.push(WriteStep::Newline(inner));
        }
        if idx != 0 {
            stack.push(WriteStep::Emit(SpanKind::Punctuation, ","));
        }
    }
}

fn push_message<'a>(
    msg: &'a FabricMessage,
    indent_level: usize,
    args_depth: usize,
    indented: bool,
    sink: &mut dyn OutputSink,
    stack: &mut Vec<WriteStep<'a>>,
) {
    sink.emit(
        SpanKind::Type,
        &format!("#.{}", format_name(msg.name(), indented)),
    );
    sink.emit(SpanKind::Delimiter, "(");

    let total = msg.args().len() + msg.keywords().len();
    if total == 0 {
        sink.emit(SpanKind::Delimiter, ")");
        return;
    }

    stack.push(WriteStep::Emit(SpanKind::Delimiter, ")"));
    if indented {
        stack.push(WriteStep::Newline(indent_level));
    }

    let inner = indent_level + 1;
    let kw_entries: Vec<_> = msg.keywords().iter().collect();
    let pos_len = msg.args().len();

    for (k_idx, (k, v)) in kw_entries.into_iter().enumerate().rev() {
        let overall = pos_len + k_idx;
        stack.push(WriteStep::Value {
            value: v,
            indent_level: inner,
            depth: args_depth,
        });
        if indented {
            stack.push(WriteStep::Emit(SpanKind::Whitespace, " "));
        }
        stack.push(WriteStep::Emit(SpanKind::Punctuation, ":"));
        stack.push(WriteStep::EmitOwned(
            SpanKind::Key,
            format_name(k, indented),
        ));
        if indented {
            stack.push(WriteStep::Newline(inner));
        }
        if overall != 0 {
            stack.push(WriteStep::Emit(SpanKind::Punctuation, ","));
        }
    }

    let pos_items: Vec<&'a Value> = msg
        .args()
        .items()
        .filter_map(|item| match item {
            ArrayItem::Value { value, .. } => Some(value),
            ArrayItem::Holes { .. } => None,
        })
        .collect();
    for (idx, v) in pos_items.into_iter().enumerate().rev() {
        stack.push(WriteStep::Value {
            value: v,
            indent_level: inner,
            depth: args_depth,
        });
        if indented {
            stack.push(WriteStep::Newline(inner));
        }
        if idx != 0 {
            stack.push(WriteStep::Emit(SpanKind::Punctuation, ","));
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use flan_data_model::{FabricPickle, FabricRecord, Problem, RuntimeError, Value};
    use flan_util::Wtf8String;

    use super::message_of;

    #[test]
    fn message_of_renders_catalog_and_falls_back_to_compact_debug() {
        // Catalog problem renders its message.
        let sym_err = RuntimeError::symbol_too_long();
        assert_eq!(
            message_of(sym_err.problem()).as_str(),
            Some("`symbol` too long: more than 1024 code points.")
        );

        // Catalog problem preserves lone surrogates in WTF-8.
        let lone_lead = Wtf8String::from_code_points([0xd800]).unwrap();
        let unit_err = RuntimeError::new(Problem::ComparedUnitsDiffer {
            first: lone_lead.clone(),
            second: Wtf8String::from("s"),
        });
        assert_eq!(
            message_of(unit_err.problem()).as_str(),
            Some("Cannot compare quants of different units: `\\u{d800}`, `s`.")
        );

        // Unknown pickle falls back to compact `debug` form with non-graphic
        // characters escaped via `visible_of`.
        let mut oops = BTreeMap::new();
        let weird =
            Wtf8String::from_code_points([0x1b, 0x9b, 0x2028, 0xfeff, 0x09, 0xd800]).unwrap();
        oops.insert(Wtf8String::from("why"), Value::String(weird));
        let user_pickle = FabricPickle::new(
            "my.Oops@1",
            Value::Record(FabricRecord::from_map(oops).unwrap()),
        )
        .unwrap();
        assert_eq!(
            message_of(&user_pickle).as_str(),
            Some("#my.Oops@1{why:\"\\e\\u{9b,2028,feff}\\t\\u{d800}\"}")
        );

        // Unknown pickle with a lone surrogate escapes it without U+FFFD.
        let mut surr = BTreeMap::new();
        surr.insert(Wtf8String::from("s"), Value::String(lone_lead));
        let surr_pickle = FabricPickle::new(
            "my.Oops@1",
            Value::Record(FabricRecord::from_map(surr).unwrap()),
        )
        .unwrap();
        assert_eq!(
            message_of(&surr_pickle).as_str(),
            Some("#my.Oops@1{s:\"\\u{d800}\"}")
        );

        // Malformed catalog pickle falls back to compact `debug` form.
        let malformed = FabricPickle::new(
            "core.problem.SymbolTooLong@1",
            Value::Record(FabricRecord::empty()),
        )
        .unwrap();
        assert_eq!(
            message_of(&malformed).as_str(),
            Some("#core.problem.SymbolTooLong@1{}")
        );
    }
}
