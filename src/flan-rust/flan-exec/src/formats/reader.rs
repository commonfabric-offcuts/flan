//! `FormatReader` and streaming whole/series/split readers for `fval1`, `fvj1`,
//! `json`, `jsonc`, and `string`, based on the JS reference's
//! `FabricFormatReader`, `WholeStreamReader`, `SeparatedStringReader`,
//! `TerminatedStringReader`, `ValueStreamReader`, and `TextCollector`.

use std::borrow::Cow;
use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, Mutex};

use flan_ast::core_ast::core_program_to_value_with_path;
use flan_data_model::{MAX_STRING_LENGTH, Problem, RuntimeError, Value};
use flan_fval1::{
    STREAM_BLOCK_SIZE, StreamOrigin, StreamParseError, SyntaxError, SyntaxLocation,
    parse_next_from_stream, parse_one_from_stream,
};
use flan_parse::{
    CoreCheckOptions, ParseError, ParseMode, ParseOptions, check_core_syntax_with_origin,
    lower_program, parse_program_with_options, prelude_scope_bindings,
};
use flan_util::{LineTally, Wtf8String, exceeds_utf16_len};
use num_bigint::BigInt;

use crate::problem_err;
use crate::runtime_value::DataFormatKind;
use crate::session::EvalError;
use crate::streams::{
    InputStreamHandle, RewindableChunkSource, RewindableInputStreamHandle, WholeChunkSource,
    stream_object_name,
};
use crate::vats::{ForwarderHandle, VatId};

use super::fvj1::{parse_fvj1_next_from_stream, parse_fvj1_one_from_stream};
use super::json::{parse_json_next_from_stream, parse_json_one_from_stream};

/// Either a plain `InputStream` or a `RewindableInputStream` passed to `.readToEnd()`.
pub(crate) enum AnyInputStream<'a> {
    Plain(&'a InputStreamHandle),
    Rewindable(&'a RewindableInputStreamHandle),
}

impl<'a> AnyInputStream<'a> {
    pub(crate) fn source_name(&self) -> &'a Wtf8String {
        match self {
            Self::Plain(s) => s.source_name(),
            Self::Rewindable(s) => s.source_name(),
        }
    }
}

/// Tags a [`SyntaxError`] with `format_name` and the stream's optional raw
/// `Wtf8String` path.
pub(super) fn tag_syntax_error(
    err: SyntaxError,
    format_name: &'static str,
    raw_path: Option<&Wtf8String>,
) -> RuntimeError {
    err.into_runtime_error_with_path(Some(format_name), raw_path)
        .expect("static format name fits MAX_SYMBOL_LENGTH")
}

/// Maps a [`StreamParseError`] into a [`RuntimeError`] tagged with `format_name`
/// and optional `raw_path`.
pub(super) fn map_stream_parse_error(
    err: StreamParseError,
    format_name: &'static str,
    raw_path: Option<&Wtf8String>,
) -> RuntimeError {
    match err {
        StreamParseError::Syntax(s) => tag_syntax_error(s, format_name, raw_path),
        StreamParseError::Runtime(r) => r,
    }
}

// ---------------------------------------------------------------------------
// TextCollector (incremental UTF-8 validation + LineTally + MAX_STRING_LENGTH)
// ---------------------------------------------------------------------------

pub(super) struct TextCollector<'a> {
    path: Option<Cow<'a, Wtf8String>>,
    format_name: &'static str,
    origin_byte: usize,
    decoded_bytes: usize,
    utf16_len: usize,
    tally: LineTally,
    pending: [u8; 4],
    pending_len: usize,
    has_content: bool,
    /// Whether the decoding stopped at an invalid sequence, just past `out`.
    stopped: bool,
    out: String,
}

impl<'a> TextCollector<'a> {
    pub(super) fn new(origin: StreamOrigin, path: Option<&'a Wtf8String>) -> Self {
        Self::with_format(origin, path, "string")
    }

    pub(super) fn with_format(
        origin: StreamOrigin,
        path: Option<&'a Wtf8String>,
        format_name: &'static str,
    ) -> Self {
        Self {
            path: path.map(Cow::Borrowed),
            format_name,
            origin_byte: origin.byte,
            decoded_bytes: 0,
            utf16_len: 0,
            tally: LineTally::starting_at(origin.line, origin.column, origin.after_cr),
            pending: [0; 4],
            pending_len: 0,
            has_content: false,
            stopped: false,
            out: String::new(),
        }
    }

    pub(super) fn set_after_cr(&mut self) {
        self.tally = LineTally::starting_at(self.tally.line(), self.tally.column(), true);
    }

    pub(super) fn has_content(&self) -> bool {
        self.has_content
    }

    pub(super) fn skip_byte(&mut self) {
        self.origin_byte += 1;
    }

    fn push_valid(&mut self, text: &str) -> Result<(), RuntimeError> {
        if text.is_empty() {
            return Ok(());
        }
        let units: usize = text.chars().map(char::len_utf16).sum();
        self.utf16_len = self.utf16_len.saturating_add(units);
        if self.utf16_len > MAX_STRING_LENGTH {
            return Err(problem_err(Problem::TextTooLong {
                max: BigInt::from(MAX_STRING_LENGTH),
            }));
        }
        self.tally.add_str(text);
        self.decoded_bytes += text.len();
        self.out.push_str(text);
        Ok(())
    }

    fn invalid_utf8_err(&self) -> RuntimeError {
        let offset = self.origin_byte + self.decoded_bytes;
        let syn = SyntaxError::new(
            format!("Invalid UTF-8 byte sequence at byte {offset}."),
            SyntaxLocation {
                path: None,
                line: Some(self.tally.line()),
                column: Some(self.tally.column()),
            },
        );
        tag_syntax_error(syn, self.format_name, self.path.as_deref())
    }

    pub(super) fn append(&mut self, slice: &[u8]) -> Result<(), RuntimeError> {
        self.append_of_whole(slice)?;
        if self.stopped {
            return Err(self.invalid_utf8_err());
        }
        Ok(())
    }

    /// Appends a slice of an input which is read to its end whatever is in it:
    /// as [`Self::append`] does, but the error for an invalid sequence waits
    /// for [`Self::finish`]. The bytes after one are let go.
    pub(super) fn append_of_whole(&mut self, mut slice: &[u8]) -> Result<(), RuntimeError> {
        if slice.is_empty() || self.stopped {
            return Ok(());
        }
        self.has_content = true;
        if self.pending_len > 0 {
            let take = (4 - self.pending_len).min(slice.len());
            let mut tmp = [0u8; 4];
            tmp[..self.pending_len].copy_from_slice(&self.pending[..self.pending_len]);
            tmp[self.pending_len..self.pending_len + take].copy_from_slice(&slice[..take]);
            let total = self.pending_len + take;
            match std::str::from_utf8(&tmp[..total]) {
                Ok(s) => {
                    self.pending_len = 0;
                    self.push_valid(s)?;
                    slice = &slice[take..];
                }
                Err(e) => {
                    let good = e.valid_up_to();
                    if good > 0 {
                        let s = std::str::from_utf8(&tmp[..good]).expect("valid UTF-8 prefix");
                        let used_from_slice = good - self.pending_len;
                        self.pending_len = 0;
                        self.push_valid(s)?;
                        slice = &slice[used_from_slice..];
                    } else if e.error_len().is_none() {
                        self.pending[..total].copy_from_slice(&tmp[..total]);
                        self.pending_len = total;
                        return Ok(());
                    } else {
                        self.stopped = true;
                        return Ok(());
                    }
                }
            }
        }

        if slice.is_empty() {
            return Ok(());
        }
        match std::str::from_utf8(slice) {
            Ok(valid) => self.push_valid(valid),
            Err(e) => {
                let good = e.valid_up_to();
                if good > 0 {
                    let s = std::str::from_utf8(&slice[..good]).expect("valid UTF-8 prefix");
                    self.push_valid(s)?;
                }
                if e.error_len().is_none() {
                    let rem = &slice[good..];
                    self.pending[..rem.len()].copy_from_slice(rem);
                    self.pending_len = rem.len();
                    Ok(())
                } else {
                    self.stopped = true;
                    Ok(())
                }
            }
        }
    }

    pub(super) fn finish(self) -> Result<String, RuntimeError> {
        if self.stopped || (self.pending_len > 0) {
            return Err(self.invalid_utf8_err());
        }
        Ok(self.out)
    }
}

/// Decodes a single complete UTF-8 slice for the fast path of split string
/// readers, enforcing `MAX_STRING_LENGTH` and computing exact error location
/// from `origin` if invalid.
fn decode_single_slice(
    origin: StreamOrigin,
    skipped_lf: bool,
    slice: &[u8],
    path: &Wtf8String,
) -> Result<String, RuntimeError> {
    match std::str::from_utf8(slice) {
        Ok(text) => {
            if exceeds_utf16_len(text.as_bytes(), MAX_STRING_LENGTH) {
                return Err(problem_err(Problem::TextTooLong {
                    max: BigInt::from(MAX_STRING_LENGTH),
                }));
            }
            Ok(text.to_string())
        }
        Err(e) => {
            let good = e.valid_up_to();
            let valid_prefix = std::str::from_utf8(&slice[..good]).expect("valid UTF-8 prefix");
            let mut tally = LineTally::starting_at(
                origin.line,
                origin.column,
                if skipped_lf { false } else { origin.after_cr },
            );
            tally.add_str(valid_prefix);
            let offset = origin.byte + usize::from(skipped_lf) + good;
            let syn = SyntaxError::new(
                format!("Invalid UTF-8 byte sequence at byte {offset}."),
                SyntaxLocation {
                    path: None,
                    line: Some(tally.line()),
                    column: Some(tally.column()),
                },
            );
            Err(tag_syntax_error(syn, "string", Some(path)))
        }
    }
}

/// Finds the first break byte (`\n` or `\r` when `newline`, else `0x00`).
pub(super) fn index_of_break(bytes: &[u8], newline: bool) -> Option<usize> {
    if newline {
        bytes.iter().position(|&b| b == b'\n' || b == b'\r')
    } else {
        bytes.iter().position(|&b| b == 0x00)
    }
}

// ---------------------------------------------------------------------------
// Whole-stream reading (`.readToEnd()`)
// ---------------------------------------------------------------------------

/// Reads the whole rest of `stream` as UTF-8 text, for the format of the given
/// name, producing the text and where in the stream it starts. The input is
/// read to its end even past an invalid byte sequence, unless its text is
/// longer than a string can be.
pub(crate) fn read_whole_text(
    stream: AnyInputStream<'_>,
    format_name: &'static str,
) -> Result<(String, StreamOrigin), EvalError> {
    let path = stream.source_name();
    let origin = match stream {
        AnyInputStream::Plain(s) => {
            s.check_open()?;
            StreamOrigin::default()
        }
        AnyInputStream::Rewindable(s) => s.checked_origin()?,
    };
    let mut collector = TextCollector::with_format(origin, Some(path), format_name);
    loop {
        let chunk = match stream {
            AnyInputStream::Plain(s) => s.read_some(STREAM_BLOCK_SIZE)?,
            AnyInputStream::Rewindable(s) => s.read_some(STREAM_BLOCK_SIZE)?,
        };
        let Some(bytes) = chunk else {
            return Ok((collector.finish()?, origin));
        };
        collector.append_of_whole(&bytes)?;
    }
}

/// Parses already-decoded UTF-8 `text` as a Flan program (`flanCode.readToEnd`)
/// with optional stream `path` and `origin`.
pub(super) fn parse_flan_code_text(
    text: &str,
    path: Option<&Wtf8String>,
    origin: StreamOrigin,
) -> Result<Value, EvalError> {
    let format_name = DataFormatKind::FlanCode.name();
    let wrap_parse_err = |e: ParseError| match e {
        ParseError::Syntax(syn) => EvalError::Runtime(tag_syntax_error(*syn, format_name, path)),
        ParseError::Runtime(r) => EvalError::Runtime(r),
        ParseError::Unsupported(u) => EvalError::Unsupported(u),
    };

    let path_lossy = path.map(Wtf8String::to_string_lossy);
    let prelude_scope = prelude_scope_bindings(&[]);
    let empty_top = HashMap::new();
    let opts = ParseOptions {
        keep_docs: false,
        origin,
        bound_inside: None,
    };

    let program = parse_program_with_options(
        text,
        path_lossy.as_deref(),
        ParseMode::Program,
        &prelude_scope,
        &empty_top,
        opts,
    )
    .map_err(wrap_parse_err)?;
    let core_prog = lower_program(&program, &[], None);
    check_core_syntax_with_origin(
        &core_prog,
        text,
        path_lossy.as_deref(),
        CoreCheckOptions::default(),
        &[],
        origin,
    )
    .map_err(wrap_parse_err)?;
    let val = core_program_to_value_with_path(&core_prog, path)?;
    Ok(val)
}

/// Reads the whole rest of `stream` as one Flan program (`flanCode.readToEnd`).
pub(crate) fn read_whole_flan_code(stream: AnyInputStream<'_>) -> Result<Value, EvalError> {
    let path = stream.source_name();
    let (text, origin) = read_whole_text(stream, DataFormatKind::FlanCode.name())?;
    parse_flan_code_text(&text, Some(path), origin)
}

/// Parses one whole value in `df` from `src` starting at `origin`.
pub(super) fn parse_value_one(
    df: DataFormatKind,
    src: &mut dyn flan_fval1::ByteChunkSource,
    origin: StreamOrigin,
) -> Result<Value, StreamParseError> {
    match df {
        DataFormatKind::Fval1 => parse_one_from_stream(src, None, origin),
        DataFormatKind::Json => parse_json_one_from_stream(src, origin, false),
        DataFormatKind::Jsonc => parse_json_one_from_stream(src, origin, true),
        DataFormatKind::Fvj1 => parse_fvj1_one_from_stream(src, origin),
        DataFormatKind::Debug | DataFormatKind::FlanCode | DataFormatKind::String => {
            unreachable!("parse_value_one only called for value formats")
        }
    }
}

/// Parses the next value in a series of `df` from `src` starting at `origin`,
/// returning `(Option<Value>, consumed_bytes)`.
pub(super) fn parse_value_next(
    df: DataFormatKind,
    src: &mut dyn flan_fval1::ByteChunkSource,
    origin: StreamOrigin,
) -> Result<(Option<Value>, usize), StreamParseError> {
    match df {
        DataFormatKind::Fval1 => parse_next_from_stream(src, None, origin),
        DataFormatKind::Json => parse_json_next_from_stream(src, origin, false),
        DataFormatKind::Jsonc => parse_json_next_from_stream(src, origin, true),
        DataFormatKind::Fvj1 => parse_fvj1_next_from_stream(src, origin),
        DataFormatKind::Debug | DataFormatKind::FlanCode | DataFormatKind::String => {
            unreachable!("parse_value_next only called for value formats")
        }
    }
}

/// Reads the whole rest of `stream` as exactly one value in `df`
/// (`fval1`/`fvj1`/`json`/`jsonc` `.readToEnd`).
pub(crate) fn read_whole_value(
    df: DataFormatKind,
    stream: AnyInputStream<'_>,
) -> Result<Value, EvalError> {
    let path = stream.source_name();
    let origin = match stream {
        AnyInputStream::Plain(s) => {
            s.check_open()?;
            StreamOrigin::default()
        }
        AnyInputStream::Rewindable(s) => s.checked_origin()?,
    };
    let mut src = match stream {
        AnyInputStream::Plain(s) => WholeChunkSource::plain(s),
        AnyInputStream::Rewindable(s) => WholeChunkSource::rewindable(s),
    };
    let res = parse_value_one(df, &mut src, origin);
    if src.is_reader_gone() {
        return Err(EvalError::ReaderGone);
    }
    if src.is_interrupted() {
        return Err(EvalError::Interrupted);
    }
    res.map_err(|e| EvalError::Runtime(map_stream_parse_error(e, df.name(), Some(path))))
}

// ---------------------------------------------------------------------------
// FormatReaderHandle (`.reader()` -> `.read()`)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum ReaderKind {
    Value(DataFormatKind),
    StringSeparated { newline: bool },
    StringTerminated { newline: bool },
}

/// Underlying stream held by a [`FormatReaderHandle`].
#[derive(Clone)]
pub(crate) enum ReaderStream {
    Rewindable(RewindableInputStreamHandle),
    Forwarder(ForwarderHandle),
}

struct FormatReaderState {
    kind: ReaderKind,
    stream: Option<RewindableInputStreamHandle>,
    /// For `StringSeparated`: whether a string is still owed before returning `void`.
    owed: bool,
    /// For `StringSeparated`: whether the last separator consumed was `\r`.
    after_cr: bool,
    /// Whether a read of this reader was stopped partway by an interrupt.
    aborted: bool,
}

impl FormatReaderState {
    fn rewindable(&self) -> &RewindableInputStreamHandle {
        self.stream
            .as_ref()
            .expect("same-vat read only called for RewindableInputStream reader")
    }

    fn read_next(&mut self) -> Result<Option<Value>, EvalError> {
        if self.aborted {
            return Err(EvalError::Runtime(problem_err(
                Problem::StreamReadStopped {
                    object_name: stream_object_name(self.rewindable().name()),
                    kind: Wtf8String::from("reader"),
                },
            )));
        }
        let res = match self.kind {
            ReaderKind::Value(df) => self.read_value(df),
            ReaderKind::StringSeparated { newline } => self
                .read_separated(newline)
                .map(|opt| opt.map(|s| Value::String(Wtf8String::from(s)))),
            ReaderKind::StringTerminated { newline } => self
                .read_terminated(newline)
                .map(|opt| opt.map(|s| Value::String(Wtf8String::from(s)))),
        };
        if matches!(res, Err(EvalError::Interrupted)) {
            self.aborted = true;
            self.rewindable().abort_from_interrupt();
        }
        res
    }

    fn read_value(&mut self, df: DataFormatKind) -> Result<Option<Value>, EvalError> {
        let stream = self.rewindable();
        let origin = stream.checked_origin()?;
        let path = stream.source_name();
        let mut src = RewindableChunkSource::new(stream);
        let res = parse_value_next(df, &mut src, origin);
        if src.is_reader_gone() {
            return Err(EvalError::ReaderGone);
        }
        if src.is_interrupted() {
            return Err(EvalError::Interrupted);
        }
        let (val, consumed) =
            res.map_err(|e| EvalError::Runtime(map_stream_parse_error(e, df.name(), Some(path))))?;
        self.rewindable().consume(consumed);
        Ok(val)
    }

    fn read_separated(&mut self, newline: bool) -> Result<Option<String>, EvalError> {
        if !self.owed {
            return Ok(None);
        }
        let stream = self.rewindable().clone();
        stream.check_open()?;
        let path = stream.source_name().clone();
        let Some(first) = stream.peek_at(0, STREAM_BLOCK_SIZE)? else {
            self.after_cr = false;
            self.owed = false;
            return Ok(Some(String::new()));
        };

        let mut start = 0usize;
        let mut skipped = false;
        if self.after_cr && first[0] == b'\n' {
            start = 1;
            skipped = true;
        }

        let first_search = &first[start..];
        if !first_search.is_empty()
            && let Some(rel_at) = index_of_break(first_search, newline)
        {
            let at = start + rel_at;
            let consumed = at + 1;
            let saw_cr = newline && first[at] == b'\r';
            let slice = &first[start..at];
            let text = if slice.is_empty() {
                String::new()
            } else {
                let origin = stream.checked_origin()?;
                match decode_single_slice(origin, skipped, slice, &path) {
                    Ok(t) => t,
                    Err(e) => {
                        self.after_cr = false;
                        return Err(EvalError::Runtime(e));
                    }
                }
            };
            stream.consume(consumed);
            self.owed = true;
            self.after_cr = saw_cr;
            return Ok(Some(text));
        }

        let mut origin = stream.checked_origin()?;
        if skipped {
            origin.after_cr = false;
        }
        let mut collector = TextCollector::new(origin, Some(&path));
        self.after_cr = false;
        if skipped {
            collector.skip_byte();
        }
        collector.append(first_search)?;
        stream.consume(first.len());

        loop {
            let Some(chunk) = stream.peek_at(0, STREAM_BLOCK_SIZE)? else {
                self.owed = false;
                return collector.finish().map(Some).map_err(EvalError::Runtime);
            };
            let Some(at) = index_of_break(&chunk, newline) else {
                collector.append(&chunk)?;
                stream.consume(chunk.len());
                continue;
            };
            let consumed = at + 1;
            let saw_cr = newline && chunk[at] == b'\r';
            collector.append(&chunk[..at])?;
            let result = collector.finish()?;
            stream.consume(consumed);
            self.owed = true;
            self.after_cr = saw_cr;
            return Ok(Some(result));
        }
    }

    fn read_terminated(&mut self, newline: bool) -> Result<Option<String>, EvalError> {
        let stream = self.rewindable().clone();
        stream.check_open()?;
        let path = stream.source_name().clone();
        let Some(first) = stream.peek_at(0, STREAM_BLOCK_SIZE)? else {
            return Ok(None);
        };

        let first_at = index_of_break(&first, newline);
        if let Some(at) = first_at {
            let is_cr = newline && first[at] == b'\r';
            if !is_cr || at + 1 < first.len() {
                let is_pair = is_cr && first[at + 1] == b'\n';
                let consumed = at + if is_pair { 2 } else { 1 };
                let origin = stream.checked_origin()?;
                let text = decode_single_slice(origin, false, &first[..consumed], &path)?;
                stream.consume(consumed);
                return Ok(Some(text));
            }
        }

        let origin = stream.checked_origin()?;
        let mut collector = TextCollector::new(origin, Some(&path));
        let mut view = first;
        let mut at_opt = first_at;

        loop {
            match at_opt {
                None => {
                    collector.append(&view)?;
                    stream.consume(view.len());
                }
                Some(at) => {
                    let is_cr = newline && view[at] == b'\r';
                    if is_cr && at + 1 == view.len() {
                        collector.append(&view)?;
                        stream.consume(view.len());
                        if let Some(next) = stream.peek_at(0, 1)?
                            && next[0] == b'\n'
                        {
                            collector.append(&next)?;
                            stream.consume(1);
                        }
                        return collector.finish().map(Some).map_err(EvalError::Runtime);
                    }
                    let is_pair = is_cr && view[at + 1] == b'\n';
                    let consumed = at + if is_pair { 2 } else { 1 };
                    collector.append(&view[..consumed])?;
                    stream.consume(consumed);
                    return collector.finish().map(Some).map_err(EvalError::Runtime);
                }
            }

            let Some(next_view) = stream.peek_at(0, STREAM_BLOCK_SIZE)? else {
                return collector.finish().map(Some).map_err(EvalError::Runtime);
            };
            at_opt = index_of_break(&next_view, newline);
            view = next_view;
        }
    }
}

struct FormatReaderInner {
    id: i64,
    vat_id: VatId,
    kind: ReaderKind,
    stream_ref: ReaderStream,
    state: Mutex<FormatReaderState>,
}

/// Handle to a Flan `FormatReader` returned by `format.reader(...)`.
#[derive(Clone)]
pub struct FormatReaderHandle {
    inner: Arc<FormatReaderInner>,
}

impl fmt::Debug for FormatReaderHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("FormatReaderHandle")
            .field("id", &self.inner.id)
            .finish()
    }
}

impl FormatReaderHandle {
    /// Creates a `FormatReader` for a value format (`fval1`, `fvj1`, `json`, `jsonc`)
    /// over a same-vat `RewindableInputStream`.
    pub fn for_value(id: i64, format: DataFormatKind, stream: RewindableInputStreamHandle) -> Self {
        let vat_id = stream.vat_id();
        Self::for_value_in_vat(id, vat_id, format, stream)
    }

    /// Creates a `FormatReader` for a value format in `vat_id` over a
    /// `RewindableInputStream`.
    pub(crate) fn for_value_in_vat(
        id: i64,
        vat_id: VatId,
        format: DataFormatKind,
        stream: RewindableInputStreamHandle,
    ) -> Self {
        let kind = ReaderKind::Value(format);
        Self {
            inner: Arc::new(FormatReaderInner {
                id,
                vat_id,
                kind,
                stream_ref: ReaderStream::Rewindable(stream.clone()),
                state: Mutex::new(FormatReaderState {
                    kind,
                    stream: Some(stream),
                    owed: false,
                    after_cr: false,
                    aborted: false,
                }),
            }),
        }
    }

    /// Creates a `FormatReader` for a value format in `vat_id` over a `Forwarder`.
    pub(crate) fn for_value_forwarder(
        id: i64,
        vat_id: VatId,
        format: DataFormatKind,
        fwd: ForwarderHandle,
    ) -> Self {
        let kind = ReaderKind::Value(format);
        Self {
            inner: Arc::new(FormatReaderInner {
                id,
                vat_id,
                kind,
                stream_ref: ReaderStream::Forwarder(fwd),
                state: Mutex::new(FormatReaderState {
                    kind,
                    stream: None,
                    owed: false,
                    after_cr: false,
                    aborted: false,
                }),
            }),
        }
    }

    /// Creates a `FormatReader` for a `string` split mode over a same-vat
    /// `RewindableInputStream`.
    pub fn for_string(
        id: i64,
        stream: RewindableInputStreamHandle,
        newline: bool,
        terminated: bool,
    ) -> Self {
        let vat_id = stream.vat_id();
        Self::for_string_in_vat(id, vat_id, stream, newline, terminated)
    }

    /// Creates a `FormatReader` for a `string` split mode in `vat_id` over a
    /// `RewindableInputStream`.
    pub(crate) fn for_string_in_vat(
        id: i64,
        vat_id: VatId,
        stream: RewindableInputStreamHandle,
        newline: bool,
        terminated: bool,
    ) -> Self {
        let kind = if terminated {
            ReaderKind::StringTerminated { newline }
        } else {
            ReaderKind::StringSeparated { newline }
        };
        Self {
            inner: Arc::new(FormatReaderInner {
                id,
                vat_id,
                kind,
                stream_ref: ReaderStream::Rewindable(stream.clone()),
                state: Mutex::new(FormatReaderState {
                    kind,
                    stream: Some(stream),
                    owed: !terminated,
                    after_cr: false,
                    aborted: false,
                }),
            }),
        }
    }

    /// Creates a `FormatReader` for a `string` split mode in `vat_id` over a
    /// `Forwarder`.
    pub(crate) fn for_string_forwarder(
        id: i64,
        vat_id: VatId,
        fwd: ForwarderHandle,
        newline: bool,
        terminated: bool,
    ) -> Self {
        let kind = if terminated {
            ReaderKind::StringTerminated { newline }
        } else {
            ReaderKind::StringSeparated { newline }
        };
        Self {
            inner: Arc::new(FormatReaderInner {
                id,
                vat_id,
                kind,
                stream_ref: ReaderStream::Forwarder(fwd),
                state: Mutex::new(FormatReaderState {
                    kind,
                    stream: None,
                    owed: !terminated,
                    after_cr: false,
                    aborted: false,
                }),
            }),
        }
    }

    /// Returns this reader's unique sequence number.
    pub fn id(&self) -> i64 {
        self.inner.id
    }

    /// Returns the vat that owns this reader handle.
    pub fn vat_id(&self) -> VatId {
        self.inner.vat_id
    }

    /// Returns the underlying stream held by this reader (for GC tracing and
    /// forwarder dispatch).
    pub(crate) fn stream_ref(&self) -> &ReaderStream {
        &self.inner.stream_ref
    }

    /// Returns `true` if this reader reads through a `Forwarder` stream.
    pub(crate) fn is_forwarder(&self) -> bool {
        matches!(self.inner.stream_ref, ReaderStream::Forwarder(_))
    }

    /// Returns the forwarder stream if this reader wraps a `Forwarder`.
    pub(crate) fn forwarder_stream(&self) -> Option<&ForwarderHandle> {
        match &self.inner.stream_ref {
            ReaderStream::Forwarder(f) => Some(f),
            ReaderStream::Rewindable(_) => None,
        }
    }

    pub(super) fn kind(&self) -> ReaderKind {
        self.inner.kind
    }

    pub(super) fn is_aborted(&self) -> bool {
        self.inner
            .state
            .lock()
            .expect("format reader mutex not poisoned")
            .aborted
    }

    pub(crate) fn mark_aborted(&self) {
        self.inner
            .state
            .lock()
            .expect("format reader mutex not poisoned")
            .aborted = true;
    }

    pub(super) fn separated_state(&self) -> (bool, bool) {
        let st = self
            .inner
            .state
            .lock()
            .expect("format reader mutex not poisoned");
        (st.owed, st.after_cr)
    }

    pub(super) fn set_separated_state(&self, owed: bool, after_cr: bool) {
        let mut st = self
            .inner
            .state
            .lock()
            .expect("format reader mutex not poisoned");
        st.owed = owed;
        st.after_cr = after_cr;
    }

    /// Reads the next value or string of the series, or `None` (`void`) at EOF.
    pub fn read(&self) -> Result<Option<Value>, EvalError> {
        self.inner
            .state
            .lock()
            .expect("format reader mutex not poisoned")
            .read_next()
    }
}
