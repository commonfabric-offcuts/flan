//! Iterative canonical FVAL1 and `debug` writers for [`Value`], ported from
//! the JavaScript reference's `Fval1Stringifier` / `Fval1Writer`
//! (`src/flan-js/codec-fval1/`) and `DebugStringifier`
//! (`src/flan-js/codec-debug/`).
//!
//! Uses an explicit work stack with one resumable iterator per open container
//! so deep values (up to [`MAX_DEPTH`] in FVAL1 and unbounded in `debug`) never
//! overflow the thread stack and wide containers stream without collecting
//! their entries up front.

use std::collections::btree_map;

use flan_data_model::{
    ArrayItem, ArrayItems, FabricArray, FabricMessage, FabricPickle, FabricRecord, Problem,
    QuantNumber, RuntimeError, Value, format_float, render_problem_message,
};
use flan_util::{
    Wtf8String, encode_base64url, encode_hex, is_identifier, is_tag, is_type_tag, is_unquoted_key,
    is_unquoted_pickle_tag, is_unquoted_tag, visible_of,
};
use num_bigint::BigInt;

use crate::escape::{finish_escape_run, format_quoted_string, push_escaped_code_point};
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
/// `indent_level` with default 2-space indentation.
pub fn write_value_at_indent(
    value: &Value,
    layout: Layout,
    mode: FormatMode,
    indent_level: usize,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    write_value_at_indent_step(value, layout, mode, indent_level, INDENT_STEP, sink)
}

/// Writes `value` into `sink` in the chosen `layout` and `mode`, starting at
/// `indent_level` with `indent_step` spaces per indentation level.
pub fn write_value_at_indent_step(
    value: &Value,
    layout: Layout,
    mode: FormatMode,
    indent_level: usize,
    indent_step: usize,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    write_value_at_indent_step_and_depth(value, layout, mode, indent_level, indent_step, 0, sink)
}

/// Writes `value` into `sink` in the chosen `layout` and `mode`, starting at
/// `indent_level`, `indent_step` spaces per level, and an existing container
/// nesting depth `initial_depth` (so mixed runtime/data trees enforce
/// [`MAX_DEPTH`] across the boundary).
pub fn write_value_at_indent_step_and_depth(
    value: &Value,
    layout: Layout,
    mode: FormatMode,
    indent_level: usize,
    indent_step: usize,
    initial_depth: usize,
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
        depth: initial_depth,
    }];

    while let Some(step) = stack.pop() {
        if sink.should_stop() {
            return Ok(());
        }
        match step {
            WriteStep::Emit(kind, text) => sink.emit(kind, text),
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
            WriteStep::ArrayIter {
                mut iter,
                indent_level,
                next_depth,
                first,
            } => {
                if let Some(item) = iter.next() {
                    if !first {
                        sink.emit(SpanKind::Punctuation, ",");
                    }
                    let inner = indent_level + 1;
                    if indented {
                        sink.newline(&indent_str_step(inner, indent_step));
                    }
                    stack.push(WriteStep::ArrayIter {
                        iter,
                        indent_level,
                        next_depth,
                        first: false,
                    });
                    match item {
                        ArrayItem::Value { value: v, .. } => stack.push(WriteStep::Value {
                            value: v,
                            indent_level: inner,
                            depth: next_depth,
                        }),
                        ArrayItem::Holes { count: n, .. } => write_holes(n, indented, sink),
                    }
                } else {
                    if indented {
                        sink.newline(&indent_str_step(indent_level, indent_step));
                    }
                    sink.emit(SpanKind::Delimiter, "]");
                }
            }
            WriteStep::RecordIter {
                mut iter,
                indent_level,
                next_depth,
                first,
            } => {
                if let Some((k, v)) = iter.next() {
                    if !first {
                        sink.emit(SpanKind::Punctuation, ",");
                    }
                    let inner = indent_level + 1;
                    if indented {
                        sink.newline(&indent_str_step(inner, indent_step));
                    }
                    sink.emit(SpanKind::Key, &format_key(k, indented));
                    sink.emit(SpanKind::Punctuation, ":");
                    if indented {
                        sink.emit(SpanKind::Whitespace, " ");
                    }
                    stack.push(WriteStep::RecordIter {
                        iter,
                        indent_level,
                        next_depth,
                        first: false,
                    });
                    stack.push(WriteStep::Value {
                        value: v,
                        indent_level: inner,
                        depth: next_depth,
                    });
                } else {
                    if indented {
                        sink.newline(&indent_str_step(indent_level, indent_step));
                    }
                    sink.emit(SpanKind::Delimiter, "}");
                }
            }
            WriteStep::MessageIter {
                mut args,
                mut keywords,
                indent_level,
                args_depth,
                first,
            } => {
                let next_pos = loop {
                    match args.next() {
                        Some(ArrayItem::Value { value, .. }) => break Some(value),
                        Some(ArrayItem::Holes { .. }) => continue,
                        None => break None,
                    }
                };
                if let Some(v) = next_pos {
                    if !first {
                        sink.emit(SpanKind::Punctuation, ",");
                    }
                    let inner = indent_level + 1;
                    if indented {
                        sink.newline(&indent_str_step(inner, indent_step));
                    }
                    stack.push(WriteStep::MessageIter {
                        args,
                        keywords,
                        indent_level,
                        args_depth,
                        first: false,
                    });
                    stack.push(WriteStep::Value {
                        value: v,
                        indent_level: inner,
                        depth: args_depth,
                    });
                } else if let Some((k, v)) = keywords.next() {
                    if !first {
                        sink.emit(SpanKind::Punctuation, ",");
                    }
                    let inner = indent_level + 1;
                    if indented {
                        sink.newline(&indent_str_step(inner, indent_step));
                    }
                    sink.emit(SpanKind::Key, &format_name(k, indented));
                    sink.emit(SpanKind::Punctuation, ":");
                    if indented {
                        sink.emit(SpanKind::Whitespace, " ");
                    }
                    stack.push(WriteStep::MessageIter {
                        args,
                        keywords,
                        indent_level,
                        args_depth,
                        first: false,
                    });
                    stack.push(WriteStep::Value {
                        value: v,
                        indent_level: inner,
                        depth: args_depth,
                    });
                } else {
                    if indented {
                        sink.newline(&indent_str_step(indent_level, indent_step));
                    }
                    sink.emit(SpanKind::Delimiter, ")");
                }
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
    ArrayIter {
        iter: ArrayItems<'a>,
        indent_level: usize,
        next_depth: usize,
        first: bool,
    },
    RecordIter {
        iter: btree_map::Iter<'a, Wtf8String, Value>,
        indent_level: usize,
        next_depth: usize,
        first: bool,
    },
    MessageIter {
        args: ArrayItems<'a>,
        keywords: btree_map::Iter<'a, Wtf8String, Value>,
        indent_level: usize,
        args_depth: usize,
        first: bool,
    },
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
        return Err(RuntimeError::try_new(Problem::WrittenTooDeep {
            max: BigInt::from(limit),
        })
        .expect("MAX_DEPTH fits within MAX_INT_BITS"));
    }
    Ok(())
}

fn indent_str_step(level: usize, step: usize) -> String {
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
                TagKind::Pickle => Err(RuntimeError::try_new(Problem::TagNotWritable {
                    format_name: Wtf8String::from("fval1"),
                    kind: Wtf8String::from("pickle"),
                    tag: tag.clone(),
                })
                .expect("validated pickle tag fits within MAX_SYMBOL_LENGTH")),
                TagKind::Hash => Err(RuntimeError::try_new(Problem::TagNotWritable {
                    format_name: Wtf8String::from("fval1"),
                    kind: Wtf8String::from("hash"),
                    tag: tag.clone(),
                })
                .expect("validated hash tag fits within MAX_SYMBOL_LENGTH")),
                TagKind::QuantUnit => Err(RuntimeError::try_new(Problem::QuantUnitNotWritable {
                    format_name: Wtf8String::from("fval1"),
                    unit: tag.clone(),
                })
                .expect("validated quant unit fits within MAX_SYMBOL_LENGTH")),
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

    let inner = indent_str_step(indent_level + 1, indent_step);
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
    sink.newline(&indent_str_step(indent_level, indent_step));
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
        let inner = indent_str_step(indent_level + 1, indent_step);
        let mut i = 0;
        while i < encoded.len() {
            sink.newline(&inner);
            let end = (i + HASH_CHARS_PER_LINE).min(encoded.len());
            sink.emit(SpanKind::Blob, &encoded[i..end]);
            i = end;
        }
        sink.newline(&indent_str_step(indent_level, indent_step));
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
    let indentation = indent_str_step(content_indent_level, indent_step);

    sink.emit(SpanKind::String, &quotes);

    let ends_with_newline = s.as_bytes().last() == Some(&b'\n');

    let mut line = String::new();
    let mut in_u_run = false;

    for cp in s.code_points() {
        if cp == b'\n' as u32 {
            finish_escape_run(&mut line, &mut in_u_run);
            if line.is_empty() {
                sink.newline("");
            } else {
                sink.newline(&indentation);
                sink.emit(SpanKind::String, &line);
                line.clear();
            }
        } else {
            push_escaped_code_point(&mut line, &mut in_u_run, cp, true, false);
        }
    }

    finish_escape_run(&mut line, &mut in_u_run);
    if !ends_with_newline && !line.is_empty() {
        sink.newline(&indentation);
        sink.emit(SpanKind::String, &line);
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
    _indented: bool,
    sink: &mut dyn OutputSink,
    stack: &mut Vec<WriteStep<'a>>,
) {
    sink.emit(SpanKind::Delimiter, "[");
    if arr.is_empty() {
        sink.emit(SpanKind::Delimiter, "]");
        return;
    }
    stack.push(WriteStep::ArrayIter {
        iter: arr.items(),
        indent_level,
        next_depth,
        first: true,
    });
}

fn push_record<'a>(
    rec: &'a FabricRecord,
    indent_level: usize,
    next_depth: usize,
    _indented: bool,
    sink: &mut dyn OutputSink,
    stack: &mut Vec<WriteStep<'a>>,
) {
    sink.emit(SpanKind::Delimiter, "{");
    if rec.is_empty() {
        sink.emit(SpanKind::Delimiter, "}");
        return;
    }
    stack.push(WriteStep::RecordIter {
        iter: rec.iter(),
        indent_level,
        next_depth,
        first: true,
    });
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

    if msg.args().is_empty() && msg.keywords().is_empty() {
        sink.emit(SpanKind::Delimiter, ")");
        return;
    }

    stack.push(WriteStep::MessageIter {
        args: msg.args().items(),
        keywords: msg.keywords().iter(),
        indent_level,
        args_depth,
        first: true,
    });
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
        let unit_err = RuntimeError::try_new(Problem::ComparedUnitsDiffer {
            first: lone_lead.clone(),
            second: Wtf8String::from("s"),
        })
        .unwrap();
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

    #[test]
    fn streams_wide_shallow_containers_to_discarding_sink() {
        struct CountingDiscardSink {
            bytes: usize,
            spans: usize,
        }
        impl crate::output::OutputSink for CountingDiscardSink {
            fn emit(&mut self, _kind: crate::output::SpanKind, text: &str) {
                self.bytes += text.len();
                self.spans += 1;
            }
            fn newline(&mut self, indent: &str) {
                self.bytes += 1 + indent.len();
                self.spans += 1 + usize::from(!indent.is_empty());
            }
        }

        let mut map = BTreeMap::new();
        for i in 0..50_000usize {
            map.insert(Wtf8String::from(format!("k{i:05}")), Value::int(i));
        }
        let rec = Value::Record(FabricRecord::from_map(map).unwrap());
        let mut sink = CountingDiscardSink { bytes: 0, spans: 0 };
        super::write_value(
            &rec,
            super::Layout::Compact,
            super::FormatMode::Fval1 { prefixed: false },
            &mut sink,
        )
        .unwrap();
        assert!(sink.bytes > 500_000);
        assert!(sink.spans >= 200_000);
    }

    #[test]
    fn matches_js_span_kinds_and_text_fixture() {
        use super::{Layout, spans_debug, spans_fval1};
        use crate::parser::parse_value;

        fn parse_json_str(s: &str) -> String {
            let bytes = s.as_bytes();
            assert!(bytes.len() >= 2 && bytes[0] == b'"' && bytes[bytes.len() - 1] == b'"');
            let mut out = String::new();
            let mut i = 1;
            while i + 1 < bytes.len() {
                if bytes[i] == b'\\' {
                    i += 1;
                    match bytes[i] {
                        b'"' => out.push('"'),
                        b'\\' => out.push('\\'),
                        b'n' => out.push('\n'),
                        b'r' => out.push('\r'),
                        b't' => out.push('\t'),
                        b'u' => {
                            let hex = &s[i + 1..i + 5];
                            let cp = u32::from_str_radix(hex, 16).unwrap();
                            out.push(char::from_u32(cp).unwrap());
                            i += 4;
                        }
                        other => panic!("unexpected escape \\{}", other as char),
                    }
                    i += 1;
                } else {
                    let ch = s[i..s.len() - 1].chars().next().unwrap();
                    out.push(ch);
                    i += ch.len_utf8();
                }
            }
            out
        }

        struct SpanCase {
            mode: String,
            src: String,
            expected: Vec<(String, String)>,
        }
        const FIXTURE: &str = include_str!("js_spans_fixture.txt");
        let mut cur_case: Option<SpanCase> = None;
        let mut checked = 0usize;

        let check_case = |mode: &str, src: &str, expected: &[(String, String)]| {
            let val = parse_value(src, None).unwrap_or_else(|e| panic!("parse `{src}`: {e}"));
            let actual = match mode {
                "fval1-compact" => spans_fval1(&val, Layout::Compact, false).unwrap(),
                "fval1-indented" => spans_fval1(&val, Layout::Indented, false).unwrap(),
                "fval1-compact-prefixed" => spans_fval1(&val, Layout::Compact, true).unwrap(),
                "fval1-indented-prefixed" => spans_fval1(&val, Layout::Indented, true).unwrap(),
                "debug-compact" => spans_debug(&val, Layout::Compact).unwrap(),
                "debug-indented" => spans_debug(&val, Layout::Indented).unwrap(),
                other => panic!("unknown mode {other}"),
            };
            let span_kind_name = |k: crate::output::SpanKind| -> &'static str {
                use crate::output::SpanKind;
                match k {
                    SpanKind::Punctuation => "punctuation",
                    SpanKind::Delimiter => "delimiter",
                    SpanKind::Key => "key",
                    SpanKind::String => "string",
                    SpanKind::Int => "int",
                    SpanKind::Float => "float",
                    SpanKind::Boolean => "boolean",
                    SpanKind::Null => "null",
                    SpanKind::Type => "type",
                    SpanKind::Keyword => "keyword",
                    SpanKind::Blob => "blob",
                    SpanKind::Symbol => "symbol",
                    SpanKind::Prefix => "prefix",
                    SpanKind::Indent => "indent",
                    SpanKind::Whitespace => "whitespace",
                    SpanKind::Continuation => "continuation",
                    SpanKind::RightMargin => "rightMargin",
                    SpanKind::Border => "border",
                }
            };
            let actual_pairs: Vec<(String, String)> = actual
                .into_iter()
                .map(|sp| (span_kind_name(sp.kind).to_string(), sp.text))
                .collect();
            assert_eq!(actual_pairs, expected, "span mismatch for {mode} `{src}`");
        };

        for raw in FIXTURE.lines() {
            let line = raw.trim();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            if let Some(rest) = line.strip_prefix("CASE ") {
                if let Some(case) = cur_case.take() {
                    check_case(&case.mode, &case.src, &case.expected);
                    checked += 1;
                }
                let (mode, json_src) = rest.split_once(' ').unwrap();
                cur_case = Some(SpanCase {
                    mode: mode.to_string(),
                    src: parse_json_str(json_src),
                    expected: Vec::new(),
                });
            } else if let Some(rest) = line.strip_prefix("SPAN ") {
                let (kind, json_text) = rest.split_once(' ').unwrap();
                cur_case
                    .as_mut()
                    .unwrap()
                    .expected
                    .push((kind.to_string(), parse_json_str(json_text)));
            } else {
                panic!("unexpected fixture line: {line}");
            }
        }
        if let Some(case) = cur_case.take() {
            check_case(&case.mode, &case.src, &case.expected);
            checked += 1;
        }
        assert_eq!(checked, 204);
    }

    #[test]
    fn message_of_falls_back_when_not_well_formed_lacks_column() {
        let mut fields = BTreeMap::new();
        fields.insert(Wtf8String::from("message"), Value::string("Oops."));
        fields.insert(Wtf8String::from("line"), Value::int(1));
        let pickle = FabricPickle::new(
            "core.problem.NotWellFormed@1",
            Value::Record(FabricRecord::from_map(fields).unwrap()),
        )
        .unwrap();
        assert_eq!(
            message_of(&pickle).as_str(),
            Some("#core.problem.NotWellFormed@1{line:1,message:\"Oops.\"}")
        );
    }

    #[test]
    fn writes_long_multiline_strings_and_surrogate_line_boundaries_in_linear_time() {
        use crate::{Layout, parse_value, stringify_fval1};

        // Lone surrogates and control runs on either side of `\n` stay
        // separated per line and round-trip cleanly.
        let boundary = Wtf8String::from_code_points([
            0xd800,
            b'\n' as u32,
            0xdc00,
            0x01,
            b'\n' as u32,
            b'\n' as u32,
            0x1f600,
            0xd83d,
        ])
        .unwrap();
        let val = Value::String(boundary.clone());
        let rendered = stringify_fval1(&val, Layout::Indented, false).unwrap();
        assert_eq!(
            rendered,
            "\"\"\"\n\\u{d800}\n\\u{dc00, 1}\n\n😀\\u{d83d}\n-\"\"\""
        );
        assert!(
            parse_value(&rendered, None)
                .unwrap()
                .data_equals(&val)
                .unwrap()
        );

        // 4,000-line string (trailing newline and non-trailing newline) writes
        // identically to line-by-line escaping and round-trips cleanly.
        let mut cps = Vec::with_capacity(4_000 * 4);
        for i in 0..4_000u32 {
            if i % 3 == 0 {
                cps.push(0xd800);
            } else {
                cps.push(b'x' as u32);
            }
            if i % 5 == 0 {
                cps.push(0x1f600);
            }
            cps.push(b'\n' as u32);
        }
        let long_trailing = Value::String(Wtf8String::from_code_points(cps.clone()).unwrap());
        let rendered_trailing = stringify_fval1(&long_trailing, Layout::Indented, false).unwrap();
        assert!(
            parse_value(&rendered_trailing, None)
                .unwrap()
                .data_equals(&long_trailing)
                .unwrap()
        );

        cps.pop(); // drop final '\n' to test `-"""` terminator as well
        let long_no_trailing = Value::String(Wtf8String::from_code_points(cps).unwrap());
        let rendered_no_trailing =
            stringify_fval1(&long_no_trailing, Layout::Indented, false).unwrap();
        assert!(rendered_no_trailing.ends_with("-\"\"\""));
        assert!(
            parse_value(&rendered_no_trailing, None)
                .unwrap()
                .data_equals(&long_no_trailing)
                .unwrap()
        );
    }
}
