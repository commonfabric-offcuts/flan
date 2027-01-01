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
    ArrayItem, ArrayItems, FabricArray, FabricBlob, FabricMessage, FabricPickle, FabricRecord,
    Problem, QuantNumber, RuntimeError, Value, format_float, render_problem_message,
};
use flan_util::{
    FlanString, FlanStringAtom, LineLocator, encode_base64url, encode_hex, is_identifier, is_tag,
    is_type_tag, is_unquoted_key, is_unquoted_pickle_tag, is_unquoted_tag, visible_of,
};
use num_bigint::BigInt;

use crate::escape::{finish_escape_run, format_quoted_string, push_escaped_code_point};
use crate::output::{LimitSink, OutputSink, OutputSpan, SpanKind, SpanSink, TextSink};
use crate::syntax_error::MAX_DEPTH;

/// Bytes per line for indented `blob` values (`#0x[...]`).
const BLOB_BYTES_PER_LINE: usize = 32;

/// Hex characters per group in indented `blob` values (4 bytes = 8 hex digits).
const BLOB_HEX_GROUP: usize = 8;

/// Base64url characters per line for indented `hash` values.
const HASH_CHARS_PER_LINE: usize = 48;

/// Minimum number of quotes opening and closing a multi-line string.
const MIN_MULTILINE_QUOTES: usize = 3;

/// The code point of a line break in a string.
const NEWLINE: u32 = '\n' as u32;

/// Default indentation width in spaces.
const INDENT_STEP: usize = 2;

/// Default `maxDepth` limit for `debug` output (`DebugStringifier.defaultLimitsOf`).
pub const DEFAULT_DEBUG_MAX_DEPTH: usize = 50;

/// Default `maxItems` limit for `debug` output (`DebugStringifier.defaultLimitsOf`).
pub const DEFAULT_DEBUG_MAX_ITEMS: usize = 100;

/// Default `maxLength` limit for `debug` output (`DebugStringifier.defaultLimitsOf`).
pub const DEFAULT_DEBUG_MAX_LENGTH: usize = 1000;

/// Default `maxText` limit for compact `debug` output (`DebugStringifier.defaultLimitsOf`).
pub const DEFAULT_DEBUG_MAX_TEXT: usize = 100_000;

/// Default `maxLines` limit for indented `debug` output (`DebugStringifier.defaultLimitsOf`).
pub const DEFAULT_DEBUG_MAX_LINES: usize = 1000;

/// Limits past which the `debug` output form cuts large values short
/// (`CutLimits` in JS). Each limit is `Some(n)` for a positive integer limit
/// or `None` for no limit (`@none`).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct DebugLimits {
    /// Maximum levels of container nesting (arrays, records, pickles, and
    /// object states count as one level; messages count as two).
    pub max_depth: Option<usize>,
    /// Maximum items per array (each run of holes counts as one), record,
    /// object state, or message (positional and keyword arguments together).
    pub max_items: Option<usize>,
    /// Maximum code points per string or bytes per `blob`.
    pub max_length: Option<usize>,
    /// Maximum code points of the whole text.
    pub max_text: Option<usize>,
    /// Maximum lines of the whole text (indented layout only).
    pub max_lines: Option<usize>,
}

impl DebugLimits {
    /// Default `debug` limits for `layout` (`DebugStringifier.defaultLimitsOf`):
    /// compact caps the whole text at `maxText: 100000` with no line limit, and
    /// indented caps it at `maxLines: 1000` with no code-point limit.
    pub const fn default_for(layout: Layout) -> Self {
        match layout {
            Layout::Compact => Self {
                max_depth: Some(DEFAULT_DEBUG_MAX_DEPTH),
                max_items: Some(DEFAULT_DEBUG_MAX_ITEMS),
                max_length: Some(DEFAULT_DEBUG_MAX_LENGTH),
                max_text: Some(DEFAULT_DEBUG_MAX_TEXT),
                max_lines: None,
            },
            Layout::Indented => Self {
                max_depth: Some(DEFAULT_DEBUG_MAX_DEPTH),
                max_items: Some(DEFAULT_DEBUG_MAX_ITEMS),
                max_length: Some(DEFAULT_DEBUG_MAX_LENGTH),
                max_text: None,
                max_lines: Some(DEFAULT_DEBUG_MAX_LINES),
            },
        }
    }

    /// Unlimited `debug` output: cuts nothing (`CutLimits.NONE`).
    pub const NONE: Self = Self {
        max_depth: None,
        max_items: None,
        max_length: None,
        max_text: None,
        max_lines: None,
    };
}

/// Runs `write` against `sink`, wrapping `sink` in a [`LimitSink`] when `mode`
/// is [`FormatMode::Debug`] and either `limits.max_text` or `limits.max_lines`
/// is set. Call this once around a whole top-level `debug` write, never around
/// nested subtrees.
pub fn with_debug_limit_sink<E>(
    layout: Layout,
    mode: FormatMode,
    limits: DebugLimits,
    sink: &mut dyn OutputSink,
    write: impl FnOnce(&mut dyn OutputSink) -> Result<(), E>,
) -> Result<(), E> {
    if matches!(mode, FormatMode::Debug)
        && (limits.max_text.is_some() || limits.max_lines.is_some())
    {
        let mut limited = LimitSink::new(sink, limits.max_text, limits.max_lines);
        let res = write(&mut limited);
        if res.is_ok() {
            limited.finish_with_mark(layout == Layout::Indented);
        }
        res
    } else {
        write(sink)
    }
}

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

/// Stringifies `value` in the `debug` output form with default cut limits for
/// `layout`.
pub fn stringify_debug(value: &Value, layout: Layout) -> Result<String, RuntimeError> {
    stringify_debug_with_limits(value, layout, DebugLimits::default_for(layout))
}

/// Stringifies `value` in the `debug` output form with explicit `limits`.
pub fn stringify_debug_with_limits(
    value: &Value,
    layout: Layout,
    limits: DebugLimits,
) -> Result<String, RuntimeError> {
    let mut sink = TextSink::new();
    with_debug_limit_sink(layout, FormatMode::Debug, limits, &mut sink, |sink| {
        write_value_at_indent_step_and_depth_with_limits(
            value,
            layout,
            FormatMode::Debug,
            0,
            INDENT_STEP,
            0,
            limits,
            sink,
        )
    })?;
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

/// Emits `value` as `debug` [`OutputSpan`]s with default cut limits for
/// `layout`.
pub fn spans_debug(value: &Value, layout: Layout) -> Result<Vec<OutputSpan>, RuntimeError> {
    spans_debug_with_limits(value, layout, DebugLimits::default_for(layout))
}

/// Emits `value` as `debug` [`OutputSpan`]s with explicit `limits`.
pub fn spans_debug_with_limits(
    value: &Value,
    layout: Layout,
    limits: DebugLimits,
) -> Result<Vec<OutputSpan>, RuntimeError> {
    let mut sink = SpanSink::new();
    with_debug_limit_sink(layout, FormatMode::Debug, limits, &mut sink, |sink| {
        write_value_at_indent_step_and_depth_with_limits(
            value,
            layout,
            FormatMode::Debug,
            0,
            INDENT_STEP,
            0,
            limits,
            sink,
        )
    })?;
    Ok(sink.into_spans())
}

/// Returns the human-readable message for a problem [`FabricPickle`], matching
/// `core:errors`'s `messageOf()`.
///
/// Uses [`render_problem_message`] when `problem` is a well-formed catalog
/// problem, and otherwise falls back to its compact `debug` representation
/// with non-graphic characters escaped via [`flan_util::visible_of`].
pub fn message_of(problem: &FabricPickle) -> FlanStringAtom {
    if let Some(msg) = render_problem_message(problem) {
        return msg;
    }
    let value = Value::Pickle(problem.clone());
    let text =
        stringify_debug(&value, Layout::Compact).expect("debug writer is infallible for any Value");
    FlanStringAtom::from(visible_of(&text))
}

/// Formats a [`RuntimeError`] with its span resolved by `locator`, that of the
/// source whose path is `source_path` (or `<path>@<start>+<length>` when `locator` is
/// `None` or the span isn't in it), using [`message_of`] so
/// arbitrary problem pickles render in compact `debug` form and leaving out
/// the outer span for self-located problems.
pub fn format_runtime_error(
    err: &RuntimeError,
    locator: Option<&LineLocator<'_>>,
    source_path: Option<&FlanStringAtom>,
) -> String {
    let msg = message_of(err.problem()).to_string_lossy().into_owned();
    match err.format_location(locator, source_path) {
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
/// [`MAX_DEPTH`] across the boundary), using [`DebugLimits::default_for`] for
/// `debug` mode (including whole-text limits).
pub fn write_value_at_indent_step_and_depth(
    value: &Value,
    layout: Layout,
    mode: FormatMode,
    indent_level: usize,
    indent_step: usize,
    initial_depth: usize,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    let limits = DebugLimits::default_for(layout);
    with_debug_limit_sink(layout, mode, limits, sink, |sink| {
        write_value_at_indent_step_and_depth_with_limits(
            value,
            layout,
            mode,
            indent_level,
            indent_step,
            initial_depth,
            limits,
            sink,
        )
    })
}

/// Writes `value` into `sink` in the chosen `layout` and `mode`, starting at
/// `indent_level`, `indent_step` spaces per level, and `initial_depth`, applying
/// per-part `limits` (`max_depth`, `max_items`, `max_length`) when `mode` is
/// [`FormatMode::Debug`].
///
/// Does not wrap `sink` in a [`LimitSink`] so callers that write pure data
/// subtrees inside a larger `debug` write (such as `flan-exec`) share a single
/// outer whole-text limit. Top-level callers should wrap with
/// [`with_debug_limit_sink`].
#[allow(clippy::too_many_arguments)]
pub fn write_value_at_indent_step_and_depth_with_limits(
    value: &Value,
    layout: Layout,
    mode: FormatMode,
    indent_level: usize,
    indent_step: usize,
    initial_depth: usize,
    limits: DebugLimits,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    let indented = layout == Layout::Indented;
    if let FormatMode::Fval1 { prefixed: true } = mode {
        sink.emit(SpanKind::Prefix, "fval1:");
        if indented {
            sink.emit(SpanKind::Whitespace, " ");
        }
    }

    let cuts = matches!(mode, FormatMode::Debug);
    let max_depth = match mode {
        FormatMode::Fval1 { .. } => Some(MAX_DEPTH),
        FormatMode::Debug => limits.max_depth,
    };
    let max_items = if cuts { limits.max_items } else { None };
    let max_length = if cuts { limits.max_length } else { None };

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
                    cuts,
                    max_depth,
                    max_length,
                    sink,
                    &mut stack,
                )?;
            }
            WriteStep::ArrayIter {
                mut iter,
                indent_level,
                next_depth,
                first,
                count,
                total_size,
            } => {
                if let Some(item) = iter.next() {
                    if !first {
                        sink.emit(SpanKind::Punctuation, ",");
                    }
                    let inner = indent_level + 1;
                    if indented {
                        sink.newline(&indent_str_step(inner, indent_step));
                    }
                    if max_items.is_some_and(|m| count >= m) {
                        write_cut(total_size, indented, sink);
                        if indented {
                            sink.newline(&indent_str_step(indent_level, indent_step));
                        }
                        sink.emit(SpanKind::Delimiter, "]");
                        continue;
                    }
                    stack.push(WriteStep::ArrayIter {
                        iter,
                        indent_level,
                        next_depth,
                        first: false,
                        count: count + 1,
                        total_size,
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
                count,
                total_size,
            } => {
                if let Some((k, v)) = iter.next() {
                    if !first {
                        sink.emit(SpanKind::Punctuation, ",");
                    }
                    let inner = indent_level + 1;
                    if indented {
                        sink.newline(&indent_str_step(inner, indent_step));
                    }
                    if max_items.is_some_and(|m| count >= m) {
                        write_cut(total_size, indented, sink);
                        if indented {
                            sink.newline(&indent_str_step(indent_level, indent_step));
                        }
                        sink.emit(SpanKind::Delimiter, "}");
                        continue;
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
                        count: count + 1,
                        total_size,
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
                count,
                total_size,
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
                    if max_items.is_some_and(|m| count >= m) {
                        write_cut(total_size, indented, sink);
                        if indented {
                            sink.newline(&indent_str_step(indent_level, indent_step));
                        }
                        sink.emit(SpanKind::Delimiter, ")");
                        continue;
                    }
                    stack.push(WriteStep::MessageIter {
                        args,
                        keywords,
                        indent_level,
                        args_depth,
                        first: false,
                        count: count + 1,
                        total_size,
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
                    if max_items.is_some_and(|m| count >= m) {
                        write_cut(total_size, indented, sink);
                        if indented {
                            sink.newline(&indent_str_step(indent_level, indent_step));
                        }
                        sink.emit(SpanKind::Delimiter, ")");
                        continue;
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
                        count: count + 1,
                        total_size,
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

/// Emits a `debug` cut marker (`... size <size>` when indented, `...size <size>`
/// when compact) as a single [`SpanKind::Keyword`] span (`Fval1Writer.#cut`).
pub fn write_cut(size: usize, indented: bool, sink: &mut dyn OutputSink) {
    let text = if indented {
        format!("... size {size}")
    } else {
        format!("...size {size}")
    };
    sink.emit(SpanKind::Keyword, &text);
}

/// Emits a container cut by `maxDepth` on a single line
/// (`Fval1Writer.#cutContainer`). An empty container is written without a cut
/// marker; an indented `{ ... size N }` gets inner spaces.
pub fn write_cut_container(
    open: &'static str,
    is_empty: bool,
    size: usize,
    close: &'static str,
    indented: bool,
    sink: &mut dyn OutputSink,
) {
    let space = indented && open == "{";
    sink.emit(SpanKind::Delimiter, open);
    if !is_empty {
        if space {
            sink.emit(SpanKind::Whitespace, " ");
        }
        write_cut(size, indented, sink);
        if space {
            sink.emit(SpanKind::Whitespace, " ");
        }
    }
    sink.emit(SpanKind::Delimiter, close);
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
        count: usize,
        total_size: usize,
    },
    RecordIter {
        iter: btree_map::Iter<'a, FlanStringAtom, Value>,
        indent_level: usize,
        next_depth: usize,
        first: bool,
        count: usize,
        total_size: usize,
    },
    MessageIter {
        args: ArrayItems<'a>,
        keywords: btree_map::Iter<'a, FlanStringAtom, Value>,
        indent_level: usize,
        args_depth: usize,
        first: bool,
        count: usize,
        total_size: usize,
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
    cuts: bool,
    max_depth: Option<usize>,
    max_length: Option<usize>,
    sink: &mut dyn OutputSink,
    stack: &mut Vec<WriteStep<'a>>,
) -> Result<(), RuntimeError> {
    match value {
        Value::Null => sink.emit(SpanKind::Null, "null"),
        Value::Undefined => sink.emit(SpanKind::Null, "undefined"),
        Value::Boolean(b) => sink.emit(SpanKind::Boolean, if *b { "true" } else { "false" }),
        Value::Char(c) => {
            sink.emit(SpanKind::Keyword, "#char");
            sink.emit(SpanKind::Delimiter, "(");
            sink.emit(
                SpanKind::String,
                &format_quoted_string(&c.to_text(), indented),
            );
            sink.emit(SpanKind::Delimiter, ")");
        }
        Value::Int(n) => sink.emit(SpanKind::Int, &n.to_string()),
        Value::Float(x) => sink.emit(SpanKind::Float, &format_float(*x)),
        Value::String(s) => {
            let cut_len = max_length.and_then(|m| {
                let total = s.code_point_len();
                (total > m).then_some((m, total))
            });
            let shown: std::borrow::Cow<'_, FlanString> = match cut_len {
                Some((m, _)) => std::borrow::Cow::Owned(s.slice_code_points(0, m)),
                None => std::borrow::Cow::Borrowed(s),
            };
            if indented && shown.code_points().any(|cp| cp == NEWLINE) {
                // A multi-line string that is the whole value (depth 0 and
                // indent level 0) has no extra indentation; one inside any
                // container (including a runtime container that starts data
                // writing at indent level 1+) is indented one level further.
                let content_indent = if depth == 0 && indent_level == 0 {
                    0
                } else {
                    indent_level + 1
                };
                write_multiline_string(&shown, content_indent, indent_step, sink);
            } else {
                sink.emit(SpanKind::String, &format_quoted_string(&shown, indented));
            }
            if let Some((_, total)) = cut_len {
                sink.emit(SpanKind::Delimiter, "(");
                write_cut(total, indented, sink);
                sink.emit(SpanKind::Delimiter, ")");
            }
        }
        Value::Symbol(s) => {
            sink.emit(SpanKind::Symbol, &format_symbol(s, indented));
        }
        Value::Blob(bytes) => {
            write_blob(bytes, indent_level, indent_step, indented, max_length, sink)
        }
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
            if let Some(limit) = max_depth
                && next_depth > limit
            {
                if cuts {
                    write_cut_container("[", arr.is_empty(), arr.size(), "]", indented, sink);
                    return Ok(());
                }
                return Err(written_too_deep(limit));
            }
            push_array(arr, indent_level, next_depth, indented, sink, stack);
        }
        Value::Record(rec) => {
            let next_depth = depth + 1;
            if let Some(limit) = max_depth
                && next_depth > limit
            {
                if cuts {
                    write_cut_container("{", rec.is_empty(), rec.len(), "}", indented, sink);
                    return Ok(());
                }
                return Err(written_too_deep(limit));
            }
            push_record(rec, indent_level, next_depth, indented, sink, stack);
        }
        Value::Pickle(pickle) => {
            let next_depth = depth + 1;
            if let Some(limit) = max_depth
                && next_depth > limit
            {
                if cuts {
                    let tag_text = format_tag(pickle.tag(), TagKind::Pickle, indented, mode)?;
                    sink.emit(SpanKind::Type, &format!("#{tag_text}"));
                    sink.emit(SpanKind::Delimiter, "(");
                    sink.emit(SpanKind::Keyword, "...");
                    sink.emit(SpanKind::Delimiter, ")");
                    return Ok(());
                }
                return Err(written_too_deep(limit));
            }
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
            if let Some(limit) = max_depth
                && (msg_depth > limit || args_depth > limit)
            {
                if cuts {
                    let total = msg.args().len() + msg.keywords().len();
                    sink.emit(
                        SpanKind::Type,
                        &format!("#.{}", format_name(msg.name(), indented)),
                    );
                    write_cut_container("(", total == 0, total, ")", indented, sink);
                    return Ok(());
                }
                return Err(written_too_deep(limit));
            }
            push_message(msg, indent_level, args_depth, indented, sink, stack);
        }
    }
    Ok(())
}

fn written_too_deep(limit: usize) -> RuntimeError {
    RuntimeError::try_new(Problem::WrittenTooDeep {
        max: BigInt::from(limit),
    })
    .expect("MAX_DEPTH fits within MAX_INT_BITS")
}

fn indent_str_step(level: usize, step: usize) -> String {
    " ".repeat(level * step)
}

fn format_symbol(s: &FlanStringAtom, spaced: bool) -> String {
    if let Some(utf8) = s.as_ascii()
        && is_unquoted_tag(utf8)
    {
        return format!("@{utf8}");
    }
    format!("@{}", format_quoted_string(s, spaced))
}

/// Formats a record key or object name (`Fval1Writer.#keyText`).
pub fn format_key(k: &FlanStringAtom, spaced: bool) -> String {
    if let Some(utf8) = k.as_ascii()
        && is_unquoted_key(utf8)
    {
        return utf8.to_string();
    }
    format_quoted_string(k, spaced)
}

/// Formats an identifier or quoted name (`Fval1Writer.#nameText`).
pub fn format_name(name: &FlanStringAtom, spaced: bool) -> String {
    if let Some(utf8) = name.as_ascii()
        && is_identifier(utf8)
    {
        return utf8.to_string();
    }
    format_quoted_string(name, spaced)
}

/// Formats a pickle or hash/quant tag in `debug` form (`DebugStringifier.#tagText`).
pub fn format_debug_tag(tag: &FlanStringAtom, is_pickle: bool, spaced: bool) -> String {
    if let Some(utf8) = tag.as_ascii() {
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
    tag: &FlanStringAtom,
    kind: TagKind,
    spaced: bool,
    mode: FormatMode,
) -> Result<String, RuntimeError> {
    match mode {
        FormatMode::Fval1 { .. } => {
            if let Some(utf8) = tag.as_ascii() {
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
                    format_name: FlanStringAtom::from("fval1"),
                    kind: FlanStringAtom::from("pickle"),
                    tag: tag.clone(),
                })
                .expect("validated pickle tag fits within MAX_SYMBOL_LENGTH")),
                TagKind::Hash => Err(RuntimeError::try_new(Problem::TagNotWritable {
                    format_name: FlanStringAtom::from("fval1"),
                    kind: FlanStringAtom::from("hash"),
                    tag: tag.clone(),
                })
                .expect("validated hash tag fits within MAX_SYMBOL_LENGTH")),
                TagKind::QuantUnit => Err(RuntimeError::try_new(Problem::QuantUnitNotWritable {
                    format_name: FlanStringAtom::from("fval1"),
                    unit: tag.clone(),
                })
                .expect("validated quant unit fits within MAX_SYMBOL_LENGTH")),
            }
        }
        FormatMode::Debug => {
            if let Some(utf8) = tag.as_ascii() {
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
    blob: &FabricBlob,
    indent_level: usize,
    indent_step: usize,
    indented: bool,
    max_length: Option<usize>,
    sink: &mut dyn OutputSink,
) {
    let shown_len = match max_length {
        Some(m) => blob.len().min(m),
        None => blob.len(),
    };
    let is_cut = shown_len < blob.len();
    // Before a long one is copied to have its bytes side by side.
    let shown = blob.slice(0, shown_len);
    let shown = &*shown.to_bytes();

    sink.emit(SpanKind::Keyword, "#0x");
    sink.emit(SpanKind::Delimiter, "[");
    if blob.is_empty() {
        sink.emit(SpanKind::Delimiter, "]");
        return;
    }

    if !indented {
        if !shown.is_empty() {
            sink.emit(SpanKind::Blob, &encode_hex(shown));
        }
        if is_cut {
            write_cut(blob.len(), false, sink);
        }
        sink.emit(SpanKind::Delimiter, "]");
        return;
    }

    if shown.len() <= BLOB_BYTES_PER_LINE {
        let hex = encode_hex(shown);
        let mut i = 0;
        while i < hex.len() {
            if sink.should_stop() {
                return;
            }
            if i != 0 {
                sink.emit(SpanKind::Whitespace, " ");
            }
            let end = (i + BLOB_HEX_GROUP).min(hex.len());
            sink.emit(SpanKind::Blob, &hex[i..end]);
            i = end;
        }
        if is_cut {
            sink.emit(SpanKind::Whitespace, " ");
            write_cut(blob.len(), true, sink);
        }
        sink.emit(SpanKind::Delimiter, "]");
        return;
    }

    let inner = indent_str_step(indent_level + 1, indent_step);
    for line_bytes in shown.chunks(BLOB_BYTES_PER_LINE) {
        if sink.should_stop() {
            return;
        }
        sink.newline(&inner);
        let hex = encode_hex(line_bytes);
        let mut i = 0;
        while i < hex.len() {
            if sink.should_stop() {
                return;
            }
            if i != 0 {
                sink.emit(SpanKind::Whitespace, " ");
            }
            let end = (i + BLOB_HEX_GROUP).min(hex.len());
            sink.emit(SpanKind::Blob, &hex[i..end]);
            i = end;
        }
    }
    if is_cut {
        sink.newline(&inner);
        write_cut(blob.len(), true, sink);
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
            if sink.should_stop() {
                return;
            }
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
    sink.emit(SpanKind::Delimiter, "(");
    sink.emit(SpanKind::Type, unit_text);
    sink.emit(SpanKind::Punctuation, ":");
    if indented {
        sink.emit(SpanKind::Whitespace, " ");
    }
    match qval {
        QuantNumber::Int(n) => sink.emit(SpanKind::Int, &n.to_string()),
        QuantNumber::Float(x) => sink.emit(SpanKind::Float, &format_float(*x)),
    }
    sink.emit(SpanKind::Delimiter, ")");
}

fn write_multiline_string(
    s: &FlanString,
    content_indent_level: usize,
    indent_step: usize,
    sink: &mut dyn OutputSink,
) {
    let quote_count = multiline_quote_count(s);
    let quotes = "\"".repeat(quote_count);
    let indentation = indent_str_step(content_indent_level, indent_step);

    sink.emit(SpanKind::String, &quotes);

    let last = s.code_point_len().checked_sub(1);
    let ends_with_newline = last.and_then(|at| s.code_point_at(at)) == Some(NEWLINE);

    let mut line = String::new();
    let mut in_u_run = false;

    for cp in s.code_points() {
        if cp == NEWLINE {
            if sink.should_stop() {
                return;
            }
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
fn multiline_quote_count(s: &FlanString) -> usize {
    let mut count = MIN_MULTILINE_QUOTES;
    let mut cps = s.code_points().peekable();

    loop {
        while cps.next_if_eq(&u32::from(' ')).is_some() {}
        cps.next_if_eq(&u32::from('-'));

        let mut quotes = 0;
        while cps.next_if_eq(&u32::from('"')).is_some() {
            quotes += 1;
        }
        count = count.max(quotes + 1);

        if !cps.any(|cp| cp == NEWLINE) {
            return count;
        }
    }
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
        count: 0,
        total_size: arr.size(),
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
        count: 0,
        total_size: rec.len(),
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

    let total_size = msg.args().len() + msg.keywords().len();
    if total_size == 0 {
        sink.emit(SpanKind::Delimiter, ")");
        return;
    }

    stack.push(WriteStep::MessageIter {
        args: msg.args().items(),
        keywords: msg.keywords().iter(),
        indent_level,
        args_depth,
        first: true,
        count: 0,
        total_size,
    });
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use flan_data_model::{FabricPickle, FabricRecord, Problem, RuntimeError, Value};
    use flan_util::FlanStringAtom;

    use super::message_of;

    #[test]
    fn message_of_renders_catalog_and_falls_back_to_compact_debug() {
        // Catalog problem renders its message.
        let sym_err = RuntimeError::symbol_too_long();
        assert_eq!(
            message_of(sym_err.problem()).as_ascii(),
            Some("`symbol` too long: more than 1024 code points.")
        );

        // Catalog problem preserves lone surrogates in WTF-8.
        let lone_lead = FlanStringAtom::from_code_points([0xd800]).unwrap();
        let unit_err = RuntimeError::try_new(Problem::ComparedUnitsDiffer {
            first: lone_lead.clone(),
            second: FlanStringAtom::from("s"),
        })
        .unwrap();
        assert_eq!(
            message_of(unit_err.problem()).as_ascii(),
            Some("Cannot compare quants of different units: `\\u{d800}`, `s`.")
        );

        // Unknown pickle falls back to compact `debug` form with non-graphic
        // characters escaped via `visible_of`.
        let mut oops = BTreeMap::new();
        let weird =
            FlanStringAtom::from_code_points([0x1b, 0x9b, 0x2028, 0xfeff, 0x09, 0xd800]).unwrap();
        oops.insert(FlanStringAtom::from("why"), Value::string(weird));
        let user_pickle = FabricPickle::new(
            "my.Oops@1",
            Value::Record(FabricRecord::from_map(oops).unwrap()),
        )
        .unwrap();
        assert_eq!(
            message_of(&user_pickle).as_ascii(),
            Some("#my.Oops@1{why:\"\\e\\u{9b,2028,feff}\\t\\u{d800}\"}")
        );

        // Unknown pickle with a lone surrogate escapes it without U+FFFD.
        let mut surr = BTreeMap::new();
        surr.insert(FlanStringAtom::from("s"), Value::string(lone_lead));
        let surr_pickle = FabricPickle::new(
            "my.Oops@1",
            Value::Record(FabricRecord::from_map(surr).unwrap()),
        )
        .unwrap();
        assert_eq!(
            message_of(&surr_pickle).as_ascii(),
            Some("#my.Oops@1{s:\"\\u{d800}\"}")
        );

        // Malformed catalog pickle falls back to compact `debug` form.
        let malformed = FabricPickle::new(
            "core.problem.SymbolTooLong@1",
            Value::Record(FabricRecord::empty()),
        )
        .unwrap();
        assert_eq!(
            message_of(&malformed).as_ascii(),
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
            map.insert(FlanStringAtom::from(format!("k{i:05}")), Value::int(i));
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
        assert_eq!(checked, 222);
    }

    #[test]
    fn message_of_falls_back_when_not_well_formed_lacks_column() {
        let mut fields = BTreeMap::new();
        fields.insert(FlanStringAtom::from("message"), Value::string("Oops."));
        fields.insert(FlanStringAtom::from("line"), Value::int(1));
        let pickle = FabricPickle::new(
            "core.problem.NotWellFormed@1",
            Value::Record(FabricRecord::from_map(fields).unwrap()),
        )
        .unwrap();
        assert_eq!(
            message_of(&pickle).as_ascii(),
            Some("#core.problem.NotWellFormed@1{line:1,message:\"Oops.\"}")
        );
    }

    #[test]
    fn writes_long_multiline_strings_and_surrogate_line_boundaries_in_linear_time() {
        use crate::{Layout, parse_value, stringify_fval1};

        // Lone surrogates and control runs on either side of `\n` stay
        // separated per line and round-trip cleanly.
        let boundary = FlanStringAtom::from_code_points([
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
        let val = Value::string(boundary.clone());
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
        let long_trailing = Value::string(FlanStringAtom::from_code_points(cps.clone()).unwrap());
        let rendered_trailing = stringify_fval1(&long_trailing, Layout::Indented, false).unwrap();
        assert!(
            parse_value(&rendered_trailing, None)
                .unwrap()
                .data_equals(&long_trailing)
                .unwrap()
        );

        cps.pop(); // drop final '\n' to test `-"""` terminator as well
        let long_no_trailing = Value::string(FlanStringAtom::from_code_points(cps).unwrap());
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

    #[test]
    fn debug_limits_cut_containers_strings_and_blobs_with_keyword_spans() {
        use super::{
            DebugLimits, Layout, SpanKind, spans_debug_with_limits, stringify_debug_with_limits,
        };
        use crate::parser::parse_value;

        let depth1 = DebugLimits {
            max_depth: Some(1),
            ..DebugLimits::NONE
        };
        let v = parse_value(
            "[[1, 2], [hole * 5], { a: 1 }, #T@1(1), [], {}, #.m(1, k: 2), #.n()]",
            None,
        )
        .unwrap();
        assert_eq!(
            stringify_debug_with_limits(&v, Layout::Compact, depth1).unwrap(),
            "[[...size 2],[...size 0],{...size 1},#T@1(...),[],{},#.m(...size 2),#.n()]"
        );
        assert_eq!(
            stringify_debug_with_limits(&v, Layout::Indented, depth1).unwrap(),
            "[\n  [... size 2],\n  [... size 0],\n  { ... size 1 },\n  #T@1(...),\n  [],\n  {},\n  #.m(... size 2),\n  #.n()\n]"
        );

        let items2 = DebugLimits {
            max_items: Some(2),
            ..DebugLimits::NONE
        };
        let holes_arr = parse_value("[hole * 5, 1, 2]", None).unwrap();
        assert_eq!(
            stringify_debug_with_limits(&holes_arr, Layout::Compact, items2).unwrap(),
            "[hole*5,1,...size 2]"
        );
        let msg = parse_value("#.m(1, 2, b: 4, a: 3)", None).unwrap();
        assert_eq!(
            stringify_debug_with_limits(&msg, Layout::Compact, items2).unwrap(),
            "#.m(1,2,...size 4)"
        );

        let len3 = DebugLimits {
            max_length: Some(3),
            ..DebugLimits::NONE
        };
        let emoji = parse_value("\"漢😀字x\"", None).unwrap();
        assert_eq!(
            stringify_debug_with_limits(&emoji, Layout::Compact, len3).unwrap(),
            "\"漢😀字\"(...size 4)"
        );
        let ml = parse_value("\"ab\\ncd\"", None).unwrap();
        assert_eq!(
            stringify_debug_with_limits(&ml, Layout::Indented, len3).unwrap(),
            "\"\"\"\nab\n\"\"\"(... size 5)"
        );
        let len2 = DebugLimits {
            max_length: Some(2),
            ..DebugLimits::NONE
        };
        assert_eq!(
            stringify_debug_with_limits(&ml, Layout::Indented, len2).unwrap(),
            "\"ab\"(... size 5)"
        );

        let blob43 = Value::blob((0u8..43u8).collect::<Vec<_>>());
        let len32 = DebugLimits {
            max_length: Some(32),
            ..DebugLimits::NONE
        };
        assert_eq!(
            stringify_debug_with_limits(&blob43, Layout::Indented, len32).unwrap(),
            "#0x[00010203 04050607 08090a0b 0c0d0e0f 10111213 14151617 18191a1b 1c1d1e1f ... size 43]"
        );
        let len34 = DebugLimits {
            max_length: Some(34),
            ..DebugLimits::NONE
        };
        assert_eq!(
            stringify_debug_with_limits(&blob43, Layout::Indented, len34).unwrap(),
            "#0x[\n  00010203 04050607 08090a0b 0c0d0e0f 10111213 14151617 18191a1b 1c1d1e1f\n  2021\n  ... size 43\n]"
        );

        // Cut markers are emitted as single `SpanKind::Keyword` spans.
        let spans = spans_debug_with_limits(
            &parse_value("[\"ab\", 2, 3]", None).unwrap(),
            Layout::Compact,
            DebugLimits {
                max_items: Some(1),
                max_length: Some(1),
                ..DebugLimits::NONE
            },
        )
        .unwrap();
        let kw_spans: Vec<&str> = spans
            .iter()
            .filter(|s| s.kind == SpanKind::Keyword)
            .map(|s| s.text.as_str())
            .collect();
        assert_eq!(kw_spans, vec!["...size 2", "...size 3"]);

        // Whole-text `max_text` and `max_lines` emit a single `Keyword` mark.
        let text_spans = spans_debug_with_limits(
            &parse_value("[1, 22, 333]", None).unwrap(),
            Layout::Compact,
            DebugLimits {
                max_text: Some(6),
                ..DebugLimits::NONE
            },
        )
        .unwrap();
        assert_eq!(
            text_spans.last().unwrap(),
            &crate::output::OutputSpan::new(SpanKind::Keyword, "...cut at 6 characters")
        );
        let line_spans = spans_debug_with_limits(
            &parse_value("[1, 2, 3]", None).unwrap(),
            Layout::Indented,
            DebugLimits {
                max_lines: Some(2),
                ..DebugLimits::NONE
            },
        )
        .unwrap();
        assert_eq!(
            line_spans.last().unwrap(),
            &crate::output::OutputSpan::new(SpanKind::Keyword, "... cut at 2 lines")
        );
    }
}
