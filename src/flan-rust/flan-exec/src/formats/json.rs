//! Pure iterative JSON and JSONC tokenizer, reader, plain decoder, and writer
//! (WTF-8 preserving), ported from the JS reference's `BaseJsonTokenizer`,
//! `JsonStringTokenizer`, `JsoncTokenizer`, `JsonReader`, `BaseJsonParser`,
//! and `JsonWriter`.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashSet};

use flan_data_model::{
    ArrayItem, FabricArray, FabricArrayBuilder, FabricRecord, MAX_STRING_LENGTH, MAX_SYMBOL_LENGTH,
    Problem, RuntimeError, Value,
};
use flan_fval1::{
    ByteChunkSource, FIRST_PIECE_SIZE, Layout, MAX_DEPTH, OutputSink, STREAM_BLOCK_SIZE, SpanKind,
    StreamOrigin, StreamParseError, StreamUtf8Buf, SyntaxError, SyntaxLocation,
};
use flan_util::{
    FlanString, FlanStringAtom, FlanStringAtomBuf, decode_wtf8_next, visible_of_wtf8_bytes,
};
use num_bigint::BigInt;

use crate::problem_err;
use crate::runtime_array::ArrayView;
use crate::runtime_value::{RuntimeValue, ValueRef};

/// Borrowed reference to a pure or runtime value during JSON / FVJ1 writing.
#[derive(Clone, Copy)]
pub(super) enum ValRef<'a> {
    Runtime(&'a RuntimeValue),
    Data(&'a Value),
    DataArray(&'a FabricArray),
    DataRecord(&'a FabricRecord),
}

impl<'a> From<ValueRef<'a>> for ValRef<'a> {
    fn from(value: ValueRef<'a>) -> Self {
        match value {
            ValueRef::Runtime(value) => Self::Runtime(value),
            ValueRef::Data(value) => Self::Data(value),
        }
    }
}

/// Formats a finite `f64` as a JSON number (preserving `-0` for plain JSON).
pub(super) fn json_float_text(x: f64) -> String {
    if x == 0.0 && x.is_sign_negative() {
        return "-0".to_string();
    }
    let mut buf = ryu_js::Buffer::new();
    buf.format_finite(x).to_string()
}

/// Formats a string as a JSON string literal (`"` and `\` escaped, control
/// characters U+0000..=U+001F as `\b`/`\f`/`\n`/`\r`/`\t` or `\u00xx`, lone
/// surrogates as `\uxxxx`, all other code points literal).
///
/// Returns [`Problem::SplitSurrogatePairNotWritable`] when `s` contains a split
/// surrogate pair, because JSON would read the adjacent `\u` escapes back as
/// a single supplementary code point.
pub(super) fn json_string_text(
    s: &FlanString,
    format_name: &'static str,
) -> Result<String, RuntimeError> {
    if s.has_split_surrogate_pair() {
        return Err(problem_err(Problem::SplitSurrogatePairNotWritable {
            format_name: FlanStringAtom::from(format_name),
        }));
    }
    let mut out = String::with_capacity(s.code_point_len() + 2);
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
    Ok(out)
}

// ---------------------------------------------------------------------------
// Iterative JSON / JSONC writer (`JsonWriter`)
// ---------------------------------------------------------------------------

enum JsonWriteTask<'a> {
    Val {
        val: ValRef<'a>,
        indent_level: usize,
        depth: usize,
    },
    Key(&'a FlanStringAtom),
    Emit(SpanKind, Cow<'static, str>),
    Hole,
}

pub(super) fn write_json_value(
    value: &RuntimeValue,
    layout: Layout,
    indent_step: usize,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    let indented = layout == Layout::Indented;
    let indent_unit = " ".repeat(indent_step);
    let mut stack: Vec<JsonWriteTask<'_>> = vec![JsonWriteTask::Val {
        val: ValRef::Runtime(value),
        indent_level: 0,
        depth: 0,
    }];

    while let Some(task) = stack.pop() {
        if sink.should_stop() {
            return Ok(());
        }
        match task {
            JsonWriteTask::Emit(kind, text) => sink.emit(kind, &text),
            JsonWriteTask::Key(k) => sink.emit(SpanKind::Key, &json_string_text(k, "json")?),
            JsonWriteTask::Hole => return Err(problem_err(Problem::JsonHolesNotWritable {})),
            JsonWriteTask::Val {
                val,
                indent_level,
                depth,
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
                        sink.emit(SpanKind::String, &json_string_text(s, "json")?);
                    }
                    ValRef::Data(Value::Float(f)) => {
                        if !f.is_finite() {
                            let which = if f.is_nan() {
                                "nan"
                            } else if *f > 0.0 {
                                "infinity"
                            } else {
                                "-infinity"
                            };
                            return Err(problem_err(Problem::JsonFloatNotWritable {
                                text: FlanStringAtom::from(which),
                            }));
                        }
                        sink.emit(SpanKind::Float, &json_float_text(*f));
                    }
                    ValRef::Data(Value::Array(arr)) | ValRef::DataArray(arr) => {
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
                                    ArrayItem::Value { .. } => count += 1,
                                    ArrayItem::Holes { .. } => break,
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
                            // The error is found where an element would be, so what
                            // comes before an element is written first.
                            stack.push(JsonWriteTask::Hole);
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
                        for i in (0..prefix_len).rev() {
                            let elem = arr.get(i).expect("dense prefix array element");
                            if i + 1 < len {
                                stack.push(JsonWriteTask::Emit(
                                    SpanKind::Punctuation,
                                    Cow::Borrowed(","),
                                ));
                            }
                            stack.push(JsonWriteTask::Val {
                                val: ValRef::Data(elem),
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
                    ValRef::Runtime(RuntimeValue::RuntimeArray(arr)) => {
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
                        let has_hole = arr.size() != len;
                        // A hole is an error, so nothing after the first one is
                        // ever written.
                        let elements = ArrayView::Runtime(arr).dense_elements();
                        let elements: Vec<_> = elements.map_while(Result::ok).collect();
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
                            // The error is found where an element would be, so what
                            // comes before an element is written first.
                            stack.push(JsonWriteTask::Hole);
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
                        for (i, elem) in elements.into_iter().enumerate().rev() {
                            if i + 1 < len {
                                stack.push(JsonWriteTask::Emit(
                                    SpanKind::Punctuation,
                                    Cow::Borrowed(","),
                                ));
                            }
                            stack.push(JsonWriteTask::Val {
                                val: ValRef::from(elem),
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
                    ValRef::Data(Value::Record(rec)) | ValRef::DataRecord(rec) => {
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
                                val: ValRef::Data(v),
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
                            stack.push(JsonWriteTask::Key(k));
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
                    ValRef::Runtime(RuntimeValue::RuntimeRecord(map)) => {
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
                                val: ValRef::Runtime(v),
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
                            stack.push(JsonWriteTask::Key(k));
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
                    ValRef::Data(other) => {
                        return Err(problem_err(Problem::ClassNotWritable {
                            format_name: FlanStringAtom::from("json"),
                            class_name: FlanStringAtom::from(other.class_name()),
                        }));
                    }
                    ValRef::Runtime(other) => {
                        return Err(problem_err(Problem::ClassNotWritable {
                            format_name: FlanStringAtom::from("json"),
                            class_name: FlanStringAtom::from(other.class_name().as_ref()),
                        }));
                    }
                }
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Iterative JSON / JSONC tokenizer and reader (WTF-8 preserving, zero-copy)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub(super) enum JsonTokKind {
    Punct(char),
    String(FlanStringAtom),
    Number { value: f64, raw: String },
    Bool(bool),
    Null,
    End,
}

#[derive(Clone, Debug)]
pub(super) struct JsonTok {
    pub(super) kind: JsonTokKind,
    pub(super) start: usize,
    pub(super) end: usize,
    pub(super) loc: SyntaxLocation,
}

impl JsonTok {
    pub(super) fn is_punct(&self, ch: char) -> bool {
        matches!(self.kind, JsonTokKind::Punct(c) if c == ch)
    }

    pub(super) fn is_closer(&self) -> bool {
        matches!(self.kind, JsonTokKind::Punct(']' | '}'))
    }
}

enum JsonSource<'a> {
    Slice(&'a [u8]),
    Stream(Box<StreamUtf8Buf<'a>>),
}

pub(super) struct JsonScanner<'a> {
    source: JsonSource<'a>,
    pos: usize,
    token_start: Option<usize>,
    line: usize,
    col: usize,
    prev_cr: bool,
    allow_comments: bool,
}

impl<'a> JsonScanner<'a> {
    /// Creates a scanner over well-formed generalized UTF-8.
    pub(super) fn new(text: &'a [u8], allow_comments: bool) -> Self {
        Self {
            source: JsonSource::Slice(text),
            pos: 0,
            token_start: None,
            line: 1,
            col: 1,
            prev_cr: false,
            allow_comments,
        }
    }

    pub(super) fn from_stream(stream: StreamUtf8Buf<'a>, allow_comments: bool) -> Self {
        let origin = stream.origin();
        Self {
            source: JsonSource::Stream(Box::new(stream)),
            pos: 0,
            token_start: None,
            line: origin.line,
            col: origin.column,
            prev_cr: origin.after_cr,
            allow_comments,
        }
    }

    #[inline]
    pub(super) fn pos(&self) -> usize {
        self.pos
    }

    pub(super) fn take_stream_error(&mut self) -> Option<StreamParseError> {
        match &mut self.source {
            JsonSource::Slice(_) => None,
            JsonSource::Stream(s) => s.take_error(),
        }
    }

    #[inline]
    fn bytes(&self) -> &[u8] {
        match &self.source {
            JsonSource::Slice(b) => b,
            JsonSource::Stream(s) => s.bytes(),
        }
    }

    #[inline]
    fn ensure_at(&mut self, idx: usize) -> bool {
        let floor = self.token_start.unwrap_or(self.pos).min(self.pos);
        match &mut self.source {
            JsonSource::Slice(b) => idx < b.len(),
            JsonSource::Stream(s) => {
                s.set_rewind_floor(floor);
                s.ensure_at(idx)
            }
        }
    }

    pub(super) fn token_visible(&self, tok: &JsonTok) -> String {
        visible_of_wtf8_bytes(&self.bytes()[tok.start..tok.end])
    }

    pub(super) fn loc(&self) -> SyntaxLocation {
        SyntaxLocation {
            path: None,
            line: Some(self.line),
            column: Some(self.col),
        }
    }

    #[inline]
    pub(super) fn peek_byte(&mut self) -> Option<u8> {
        let pos = self.pos;
        if self.ensure_at(pos) {
            Some(self.bytes()[pos])
        } else {
            None
        }
    }

    #[inline]
    fn peek_byte_at(&mut self, offset: usize) -> Option<u8> {
        let idx = self.pos.checked_add(offset)?;
        if self.ensure_at(idx) {
            Some(self.bytes()[idx])
        } else {
            None
        }
    }

    #[inline]
    pub(super) fn starts_with_ascii(&mut self, s: &str) -> bool {
        let pos = self.pos;
        match &mut self.source {
            JsonSource::Slice(b) => b[pos..].starts_with(s.as_bytes()),
            JsonSource::Stream(st) => st.starts_with_at(pos, s.as_bytes()),
        }
    }

    #[inline]
    pub(super) fn bump(&mut self) -> Option<u32> {
        if !self.ensure_at(self.pos) {
            return None;
        }
        let (cp, next) = decode_wtf8_next(self.bytes(), self.pos)?;
        self.pos = next;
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

    pub(super) fn skip_ws(&mut self) -> Result<(), SyntaxError> {
        loop {
            while let Some(b) = self.peek_byte() {
                if matches!(b, b' ' | b'\t' | b'\n' | b'\r') {
                    self.bump();
                } else {
                    break;
                }
            }
            if !self.allow_comments {
                return Ok(());
            }
            if self.peek_byte() == Some(b'/') && self.peek_byte_at(1) == Some(b'/') {
                self.bump();
                self.bump();
                while let Some(b) = self.peek_byte() {
                    if b == b'\n' || b == b'\r' {
                        break;
                    }
                    self.bump();
                }
                continue;
            }
            if self.peek_byte() == Some(b'/') && self.peek_byte_at(1) == Some(b'*') {
                let start_loc = self.loc();
                self.bump();
                self.bump();
                let mut closed = false;
                while let Some(cp) = self.bump() {
                    if cp == b'*' as u32 && self.peek_byte() == Some(b'/') {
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

    pub(super) fn next_token(&mut self) -> Result<JsonTok, SyntaxError> {
        self.skip_ws()?;
        let start = self.pos;
        let loc = self.loc();
        let Some(b) = self.peek_byte() else {
            return Ok(JsonTok {
                kind: JsonTokKind::End,
                start,
                end: start,
                loc,
            });
        };
        self.token_start = Some(start);
        let res = match b {
            b'[' | b']' | b'{' | b'}' | b':' | b',' => {
                self.bump();
                Ok(JsonTok {
                    kind: JsonTokKind::Punct(b as char),
                    start,
                    end: self.pos,
                    loc,
                })
            }
            b'"' => self.read_string(start, loc),
            b'-' | b'0'..=b'9' => self.read_number(start, loc),
            b'a'..=b'z' | b'A'..=b'Z' => self.read_word(start, loc),
            _ => {
                let (cp, _) = decode_wtf8_next(self.bytes(), start).expect("valid WTF-8");
                let shown = format_visible_cp(cp);
                Err(SyntaxError::new(
                    format!("Unexpected character: `{shown}`."),
                    loc,
                ))
            }
        };
        self.token_start = None;
        res
    }

    fn read_string(
        &mut self,
        start_byte: usize,
        start_loc: SyntaxLocation,
    ) -> Result<JsonTok, SyntaxError> {
        self.bump(); // opening `"`
        let mut buf = FlanStringAtomBuf::new();
        let mut raw_units = 1usize; // opening `"`
        loop {
            let Some(b) = self.peek_byte() else {
                // Match `JsonStringTokenizer.#scanStop`: EOF inside string is
                // located at the end of the text, not the opening quote.
                return Err(SyntaxError::new("Unterminated string.", self.loc()));
            };
            if b == b'"' {
                self.bump();
                raw_units += 1;
                if raw_units > MAX_STRING_LENGTH {
                    return Err(SyntaxError::token_too_long(MAX_STRING_LENGTH, start_loc));
                }
                return Ok(JsonTok {
                    kind: JsonTokKind::String(buf.into_atom()),
                    start: start_byte,
                    end: self.pos,
                    loc: start_loc,
                });
            }
            if b < 0x20 {
                // Match `JsonStringTokenizer.#scanChars` and
                // `docs/flan/errors.md:784`.
                return Err(SyntaxError::new(
                    "Control character in a string must be escaped.",
                    self.loc(),
                ));
            }
            if b == b'\\' {
                let esc_loc = self.loc();
                self.bump();
                let Some(esc) = self.bump() else {
                    // Match `JsonStringTokenizer.#scanEscape`: EOF right after
                    // `\` is located at the backslash.
                    return Err(SyntaxError::new("Unterminated string.", esc_loc));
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
                        // Match `JsonStringTokenizer.#scanTrail`: a `\u` escape
                        // of a lead surrogate directly followed by a `\u`
                        // escape of a trail surrogate combines into the
                        // supplementary code point; anything else (including a
                        // raw trail surrogate or a malformed `\u`) is left in
                        // place so its own position and splitting are kept.
                        if (0xd800..=0xdbff).contains(&unit)
                            && self.peek_byte() == Some(b'\\')
                            && self.peek_byte_at(1) == Some(b'u')
                            && let Some(trail) = self.peek_hex4_at(2)
                            && (0xdc00..=0xdfff).contains(&trail)
                        {
                            for _ in 0..6 {
                                self.bump();
                            }
                            raw_units += 6;
                            let combined = 0x1_0000 + ((unit - 0xd800) << 10) + (trail - 0xdc00);
                            let _ = buf.push_code_point(combined);
                        } else {
                            let _ = buf.push_code_point(unit);
                        }
                    }
                    other => {
                        return Err(SyntaxError::new(
                            format!("Invalid escape: `\\{}`.", format_visible_cp(other)),
                            esc_loc,
                        ));
                    }
                }
                if raw_units > MAX_STRING_LENGTH {
                    return Err(SyntaxError::token_too_long(MAX_STRING_LENGTH, start_loc));
                }
                continue;
            }
            let cp = self.bump().expect("non-empty WTF-8");
            raw_units += if cp > 0xffff { 2 } else { 1 };
            if raw_units > MAX_STRING_LENGTH {
                return Err(SyntaxError::token_too_long(MAX_STRING_LENGTH, start_loc));
            }
            let _ = buf.push_code_point(cp);
        }
    }

    fn peek_hex4_at(&mut self, offset: usize) -> Option<u32> {
        let mut val = 0u32;
        for i in 0..4 {
            let b = self.peek_byte_at(offset + i)?;
            let digit = match b {
                b'0'..=b'9' => u32::from(b - b'0'),
                b'A'..=b'F' => u32::from(b - b'A' + 10),
                b'a'..=b'f' => u32::from(b - b'a' + 10),
                _ => return None,
            };
            val = (val << 4) | digit;
        }
        Some(val)
    }

    fn read_hex4(&mut self, err_loc: SyntaxLocation) -> Result<u32, SyntaxError> {
        let mut val = 0u32;
        for _ in 0..4 {
            let Some(b) = self.peek_byte() else {
                return Err(SyntaxError::new(
                    "Invalid `\\u` escape; four hex digits must follow.",
                    err_loc,
                ));
            };
            let digit = match b {
                b'0'..=b'9' => u32::from(b - b'0'),
                b'A'..=b'F' => u32::from(b - b'A' + 10),
                b'a'..=b'f' => u32::from(b - b'a' + 10),
                _ => {
                    return Err(SyntaxError::new(
                        "Invalid `\\u` escape; four hex digits must follow.",
                        err_loc,
                    ));
                }
            };
            self.bump();
            val = (val << 4) | digit;
        }
        Ok(val)
    }

    /// Scans the maximal run of JSON number characters `[-+.0-9eE]*` and then
    /// checks the JSON number grammar (`BaseJsonTokenizer.#scanNumber`).
    fn read_number(
        &mut self,
        start_byte: usize,
        start_loc: SyntaxLocation,
    ) -> Result<JsonTok, SyntaxError> {
        while let Some(b) = self.peek_byte() {
            if matches!(b, b'-' | b'+' | b'.' | b'0'..=b'9' | b'e' | b'E') {
                self.bump();
            } else {
                break;
            }
        }
        let end = self.pos;
        let raw_str =
            std::str::from_utf8(&self.bytes()[start_byte..end]).expect("JSON number run is ASCII");
        if !is_valid_json_number(raw_str) {
            return Err(SyntaxError::new(
                format!("Invalid number: `{raw_str}`."),
                start_loc,
            ));
        }
        let val: f64 = raw_str.parse().map_err(|_| {
            SyntaxError::new(format!("Invalid number: `{raw_str}`."), start_loc.clone())
        })?;
        if !val.is_finite() {
            return Err(SyntaxError::new(
                format!("Number out of range: `{raw_str}`."),
                start_loc,
            ));
        }
        Ok(JsonTok {
            kind: JsonTokKind::Number {
                value: val,
                raw: raw_str.to_string(),
            },
            start: start_byte,
            end,
            loc: start_loc,
        })
    }

    fn read_word(
        &mut self,
        start_byte: usize,
        start_loc: SyntaxLocation,
    ) -> Result<JsonTok, SyntaxError> {
        while let Some(b) = self.peek_byte() {
            if b.is_ascii_alphanumeric() || b == b'_' {
                self.bump();
            } else {
                break;
            }
        }
        let end = self.pos;
        let word =
            std::str::from_utf8(&self.bytes()[start_byte..end]).expect("JSON word run is ASCII");
        let kind = match word {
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
            start: start_byte,
            end,
            loc: start_loc,
        })
    }
}

/// Checks `^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][-+]?[0-9]+)?$`.
fn is_valid_json_number(s: &str) -> bool {
    let b = s.as_bytes();
    let mut i = 0usize;
    if b.get(i) == Some(&b'-') {
        i += 1;
    }
    match b.get(i) {
        Some(b'0') => i += 1,
        Some(b'1'..=b'9') => {
            i += 1;
            while matches!(b.get(i), Some(b'0'..=b'9')) {
                i += 1;
            }
        }
        _ => return false,
    }
    if b.get(i) == Some(&b'.') {
        i += 1;
        if !matches!(b.get(i), Some(b'0'..=b'9')) {
            return false;
        }
        while matches!(b.get(i), Some(b'0'..=b'9')) {
            i += 1;
        }
    }
    if matches!(b.get(i), Some(b'e' | b'E')) {
        i += 1;
        if matches!(b.get(i), Some(b'+' | b'-')) {
            i += 1;
        }
        if !matches!(b.get(i), Some(b'0'..=b'9')) {
            return false;
        }
        while matches!(b.get(i), Some(b'0'..=b'9')) {
            i += 1;
        }
    }
    i == b.len()
}

pub(super) fn format_visible_cp(cp: u32) -> String {
    let mut buf = flan_util::FlanStringAtomBuf::new();
    let _ = buf.push_code_point(cp);
    flan_util::visible_of_string(&buf.into_atom())
}

pub(super) struct LocatedNode {
    pub(super) node: JsonNode,
    pub(super) loc: SyntaxLocation,
}

pub(super) enum JsonNode {
    Null,
    Bool(bool),
    Number { value: f64, raw: String },
    String(FlanStringAtom),
    Array(Vec<LocatedNode>),
    Object(Vec<(FlanStringAtom, SyntaxLocation, LocatedNode)>),
}

impl Drop for JsonNode {
    fn drop(&mut self) {
        let mut stack = Vec::new();
        drain_json_node(self, &mut stack);
        while let Some(mut node) = stack.pop() {
            drain_json_node(&mut node, &mut stack);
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
            for (_, _, val) in std::mem::take(entries) {
                stack.push(val.node);
            }
        }
        _ => {}
    }
}

enum ReadFrame {
    Array {
        loc: SyntaxLocation,
        items: Vec<LocatedNode>,
    },
    Object {
        loc: SyntaxLocation,
        entries: Vec<(FlanStringAtom, SyntaxLocation, LocatedNode)>,
        seen_keys: HashSet<FlanStringAtom>,
        pending_key: Option<(FlanStringAtom, SyntaxLocation)>,
    },
}

fn json_mismatch(scanner: &JsonScanner<'_>, tok: &JsonTok, what: &str) -> SyntaxError {
    match tok.kind {
        JsonTokKind::End => SyntaxError::expected(what, tok.loc.clone()),
        _ => SyntaxError::new(
            format!(
                "Unexpected token `{}`; expected {what}.",
                scanner.token_visible(tok)
            ),
            tok.loc.clone(),
        ),
    }
}

pub(super) fn trailing_token_error(scanner: &JsonScanner<'_>, tok: JsonTok) -> SyntaxError {
    let shown = scanner.token_visible(&tok);
    if tok.is_closer() {
        SyntaxError::new(format!("Unmatched `{shown}`."), tok.loc)
    } else {
        SyntaxError::new(
            format!("Unexpected token `{shown}` after the value."),
            tok.loc,
        )
    }
}

pub(super) fn read_json_node(
    scanner: &mut JsonScanner<'_>,
    max_depth: usize,
) -> Result<LocatedNode, SyntaxError> {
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
                        return Err(json_mismatch(scanner, &next, "a string key"));
                    };
                    let key_loc = next.loc;
                    let colon = scanner.next_token()?;
                    if !colon.is_punct(':') {
                        return Err(json_mismatch(scanner, &colon, "`:`"));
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
                    let shown = scanner.token_visible(&tok);
                    return Err(SyntaxError::new(format!("Unmatched `{shown}`."), tok.loc));
                }
                return Err(json_mismatch(scanner, &tok, "a value"));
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
                        return Err(json_mismatch(scanner, &sep, "`,` or `]`"));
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
                            return Err(json_mismatch(scanner, &key_tok, "a string key"));
                        };
                        if !seen_keys.insert(key.clone()) {
                            return Err(SyntaxError::duplicate_key(&key, key_tok.loc));
                        }
                        let colon = scanner.next_token()?;
                        if !colon.is_punct(':') {
                            return Err(json_mismatch(scanner, &colon, "`:`"));
                        }
                        *pending_key = Some((key, key_tok.loc));
                        pending_tok = Some(scanner.next_token()?);
                        break;
                    } else {
                        return Err(json_mismatch(scanner, &sep, "`,` or `}`"));
                    }
                }
            }
        }
    }
}

pub(super) fn parse_json_value(text: &[u8], allow_comments: bool) -> Result<Value, SyntaxError> {
    let mut scanner = JsonScanner::new(text, allow_comments);
    scanner.skip_ws()?;
    if scanner.peek_byte().is_none() {
        return Err(SyntaxError::no_value(scanner.loc()));
    }
    let root = read_json_node(&mut scanner, MAX_DEPTH)?;
    let trailing = scanner.next_token()?;
    if !matches!(trailing.kind, JsonTokKind::End) {
        return Err(trailing_token_error(&scanner, trailing));
    }
    decode_plain_json_node(root.node)
}

pub(super) fn parse_json_next_from_stream(
    source: &mut dyn ByteChunkSource,
    origin: StreamOrigin,
    allow_comments: bool,
) -> Result<(Option<Value>, usize), StreamParseError> {
    let stream = StreamUtf8Buf::new(source, None, origin, FIRST_PIECE_SIZE);
    let mut scanner = JsonScanner::from_stream(stream, allow_comments);
    let res = (|| -> Result<Option<Value>, SyntaxError> {
        scanner.skip_ws()?;
        if scanner.peek_byte().is_none() {
            return Ok(None);
        }
        let root = read_json_node(&mut scanner, MAX_DEPTH)?;
        Ok(Some(decode_plain_json_node(root.node)?))
    })();
    if let Some(err) = scanner.take_stream_error() {
        return Err(err);
    }
    Ok((res?, scanner.pos()))
}

pub(super) fn parse_json_one_from_stream(
    source: &mut dyn ByteChunkSource,
    origin: StreamOrigin,
    allow_comments: bool,
) -> Result<Value, StreamParseError> {
    let stream = StreamUtf8Buf::new(source, None, origin, STREAM_BLOCK_SIZE);
    let mut scanner = JsonScanner::from_stream(stream, allow_comments);
    let res = (|| -> Result<Value, SyntaxError> {
        scanner.skip_ws()?;
        if scanner.peek_byte().is_none() {
            return Err(SyntaxError::no_value(scanner.loc()));
        }
        let root = read_json_node(&mut scanner, MAX_DEPTH)?;
        let trailing = scanner.next_token()?;
        if !matches!(trailing.kind, JsonTokKind::End) {
            return Err(trailing_token_error(&scanner, trailing));
        }
        decode_plain_json_node(root.node)
    })();
    if let Some(err) = scanner.take_stream_error() {
        return Err(err);
    }
    Ok(res?)
}

enum PlainDecodeFrame {
    Array {
        items: std::vec::IntoIter<LocatedNode>,
        builder: FabricArrayBuilder,
    },
    Object {
        entries: std::vec::IntoIter<(FlanStringAtom, SyntaxLocation, LocatedNode)>,
        map: BTreeMap<FlanStringAtom, Value>,
        pending_key: Option<FlanStringAtom>,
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
            JsonNode::String(s) => Some(Value::string(std::mem::take(s))),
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
                            SyntaxError::array_too_long(
                                flan_data_model::MAX_ARRAY_LENGTH,
                                SyntaxLocation::default(),
                            )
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
