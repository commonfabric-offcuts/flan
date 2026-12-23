//! `FormatReader` and streaming whole/series/split readers for `fval1`, `fvj1`,
//! `json`, `jsonc`, and `string`, based on the JS reference's
//! `FabricFormatReader`, `WholeStreamReader`, `SeparatedStringReader`,
//! `TerminatedStringReader`, `ValueStreamReader`, and `TextCollector`.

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
use crate::vats::VatId;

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

/// Tags a [`SyntaxError`] with `format_name` and the stream's raw `Wtf8String` path.
fn tag_syntax_error(
    err: SyntaxError,
    format_name: &'static str,
    raw_path: &Wtf8String,
) -> RuntimeError {
    err.into_runtime_error_with_path(Some(format_name), Some(raw_path))
        .expect("static format name fits MAX_SYMBOL_LENGTH")
}

/// Maps a [`StreamParseError`] into a [`RuntimeError`] tagged with `format_name`
/// and `raw_path`.
fn map_stream_parse_error(
    err: StreamParseError,
    format_name: &'static str,
    raw_path: &Wtf8String,
) -> RuntimeError {
    match err {
        StreamParseError::Syntax(s) => tag_syntax_error(s, format_name, raw_path),
        StreamParseError::Runtime(r) => r,
    }
}

// ---------------------------------------------------------------------------
// TextCollector (incremental UTF-8 validation + LineTally + MAX_STRING_LENGTH)
// ---------------------------------------------------------------------------

struct TextCollector<'a> {
    path: &'a Wtf8String,
    format_name: &'static str,
    origin_byte: usize,
    decoded_bytes: usize,
    utf16_len: usize,
    tally: LineTally,
    pending: [u8; 4],
    pending_len: usize,
    out: String,
}

impl<'a> TextCollector<'a> {
    fn new(origin: StreamOrigin, path: &'a Wtf8String) -> Self {
        Self::with_format(origin, path, "string")
    }

    fn with_format(origin: StreamOrigin, path: &'a Wtf8String, format_name: &'static str) -> Self {
        Self {
            path,
            format_name,
            origin_byte: origin.byte,
            decoded_bytes: 0,
            utf16_len: 0,
            tally: LineTally::starting_at(origin.line, origin.column, origin.after_cr),
            pending: [0; 4],
            pending_len: 0,
            out: String::new(),
        }
    }

    fn skip_byte(&mut self) {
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
        tag_syntax_error(syn, self.format_name, self.path)
    }

    fn append(&mut self, mut slice: &[u8]) -> Result<(), RuntimeError> {
        if slice.is_empty() {
            return Ok(());
        }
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
                        self.pending_len = 0;
                        return Err(self.invalid_utf8_err());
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
                    Err(self.invalid_utf8_err())
                }
            }
        }
    }

    fn finish(self) -> Result<String, RuntimeError> {
        if self.pending_len > 0 {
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
            Err(tag_syntax_error(syn, "string", path))
        }
    }
}

/// Finds the first break byte (`\n` or `\r` when `newline`, else `0x00`).
fn index_of_break(bytes: &[u8], newline: bool) -> Option<usize> {
    if newline {
        bytes.iter().position(|&b| b == b'\n' || b == b'\r')
    } else {
        bytes.iter().position(|&b| b == 0x00)
    }
}

// ---------------------------------------------------------------------------
// Whole-stream reading (`.readToEnd()`)
// ---------------------------------------------------------------------------

/// Reads the whole rest of `stream` as one UTF-8 string (`string.readToEnd`).
pub(crate) fn read_whole_text(stream: AnyInputStream<'_>) -> Result<String, EvalError> {
    let path = stream.source_name();
    let origin = match stream {
        AnyInputStream::Plain(s) => {
            s.check_open()?;
            StreamOrigin::default()
        }
        AnyInputStream::Rewindable(s) => s.checked_origin()?,
    };
    let mut collector = TextCollector::new(origin, path);
    loop {
        let chunk = match stream {
            AnyInputStream::Plain(s) => s.read_some(STREAM_BLOCK_SIZE)?,
            AnyInputStream::Rewindable(s) => s.read_some(STREAM_BLOCK_SIZE)?,
        };
        let Some(bytes) = chunk else {
            return collector.finish().map_err(EvalError::Runtime);
        };
        collector.append(&bytes)?;
    }
}

/// Reads the whole rest of `stream` as one Flan program (`flanCode.readToEnd`).
pub(crate) fn read_whole_flan_code(stream: AnyInputStream<'_>) -> Result<Value, EvalError> {
    let path = stream.source_name();
    let origin = match stream {
        AnyInputStream::Plain(s) => {
            s.check_open()?;
            StreamOrigin::default()
        }
        AnyInputStream::Rewindable(s) => s.checked_origin()?,
    };
    let mut collector = TextCollector::with_format(origin, path, DataFormatKind::FlanCode.name());
    let text = loop {
        let chunk = match stream {
            AnyInputStream::Plain(s) => s.read_some(STREAM_BLOCK_SIZE)?,
            AnyInputStream::Rewindable(s) => s.read_some(STREAM_BLOCK_SIZE)?,
        };
        let Some(bytes) = chunk else {
            break collector.finish().map_err(EvalError::Runtime)?;
        };
        collector.append(&bytes)?;
    };

    let format_name = DataFormatKind::FlanCode.name();
    let wrap_parse_err = |e: ParseError| match e {
        ParseError::Syntax(syn) => EvalError::Runtime(tag_syntax_error(*syn, format_name, path)),
        ParseError::Runtime(r) => EvalError::Runtime(r),
        ParseError::Unsupported(u) => EvalError::Unsupported(u),
    };

    let path_lossy = path.to_string_lossy();
    let prelude_scope = prelude_scope_bindings(&[]);
    let empty_top = HashMap::new();
    let opts = ParseOptions {
        keep_docs: false,
        origin,
        bound_inside: None,
    };

    let program = parse_program_with_options(
        &text,
        Some(&path_lossy),
        ParseMode::Program,
        &prelude_scope,
        &empty_top,
        opts,
    )
    .map_err(wrap_parse_err)?;
    let core_prog = lower_program(&program, &[], None);
    check_core_syntax_with_origin(
        &core_prog,
        &text,
        Some(&path_lossy),
        CoreCheckOptions::default(),
        &[],
        origin,
    )
    .map_err(wrap_parse_err)?;
    let val = core_program_to_value_with_path(&core_prog, Some(path))?;
    Ok(val)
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
    let res = match df {
        DataFormatKind::Fval1 => parse_one_from_stream(&mut src, None, origin),
        DataFormatKind::Json => parse_json_one_from_stream(&mut src, origin, false),
        DataFormatKind::Jsonc => parse_json_one_from_stream(&mut src, origin, true),
        DataFormatKind::Fvj1 => parse_fvj1_one_from_stream(&mut src, origin),
        DataFormatKind::Debug | DataFormatKind::FlanCode | DataFormatKind::String => {
            unreachable!("read_whole_value only called for value formats")
        }
    };
    if src.is_reader_gone() {
        return Err(EvalError::ReaderGone);
    }
    if src.is_interrupted() {
        return Err(EvalError::Interrupted);
    }
    res.map_err(|e| EvalError::Runtime(map_stream_parse_error(e, df.name(), path)))
}

// ---------------------------------------------------------------------------
// FormatReaderHandle (`.reader()` -> `.read()`)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ReaderKind {
    Value(DataFormatKind),
    StringSeparated { newline: bool },
    StringTerminated { newline: bool },
}

struct FormatReaderState {
    kind: ReaderKind,
    stream: RewindableInputStreamHandle,
    /// For `StringSeparated`: whether a string is still owed before returning `void`.
    owed: bool,
    /// For `StringSeparated`: whether the last separator consumed was `\r`.
    after_cr: bool,
    /// Whether a read of this reader was stopped partway by an interrupt.
    aborted: bool,
}

impl FormatReaderState {
    fn read_next(&mut self) -> Result<Option<Value>, EvalError> {
        if self.aborted {
            return Err(EvalError::Runtime(problem_err(
                Problem::StreamReadStopped {
                    object_name: stream_object_name(self.stream.name()),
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
            self.stream.abort_from_interrupt();
        }
        res
    }

    fn read_value(&mut self, df: DataFormatKind) -> Result<Option<Value>, EvalError> {
        let origin = self.stream.checked_origin()?;
        let path = self.stream.source_name();
        let mut src = RewindableChunkSource::new(&self.stream);
        let res = match df {
            DataFormatKind::Fval1 => parse_next_from_stream(&mut src, None, origin),
            DataFormatKind::Json => parse_json_next_from_stream(&mut src, origin, false),
            DataFormatKind::Jsonc => parse_json_next_from_stream(&mut src, origin, true),
            DataFormatKind::Fvj1 => parse_fvj1_next_from_stream(&mut src, origin),
            DataFormatKind::Debug | DataFormatKind::FlanCode | DataFormatKind::String => {
                unreachable!("ReaderKind::Value only holds value formats")
            }
        };
        if src.is_reader_gone() {
            return Err(EvalError::ReaderGone);
        }
        if src.is_interrupted() {
            return Err(EvalError::Interrupted);
        }
        let (val, consumed) =
            res.map_err(|e| EvalError::Runtime(map_stream_parse_error(e, df.name(), path)))?;
        self.stream.consume(consumed);
        Ok(val)
    }

    fn read_separated(&mut self, newline: bool) -> Result<Option<String>, EvalError> {
        if !self.owed {
            return Ok(None);
        }
        self.stream.check_open()?;
        let path = self.stream.source_name().clone();
        let Some(first) = self.stream.peek_at(0, STREAM_BLOCK_SIZE)? else {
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
                let origin = self.stream.checked_origin()?;
                match decode_single_slice(origin, skipped, slice, &path) {
                    Ok(t) => t,
                    Err(e) => {
                        self.after_cr = false;
                        return Err(EvalError::Runtime(e));
                    }
                }
            };
            self.stream.consume(consumed);
            self.owed = true;
            self.after_cr = saw_cr;
            return Ok(Some(text));
        }

        let mut origin = self.stream.checked_origin()?;
        if skipped {
            origin.after_cr = false;
        }
        let mut collector = TextCollector::new(origin, &path);
        self.after_cr = false;
        if skipped {
            collector.skip_byte();
        }
        collector.append(first_search)?;
        self.stream.consume(first.len());

        loop {
            let Some(chunk) = self.stream.peek_at(0, STREAM_BLOCK_SIZE)? else {
                self.owed = false;
                return collector.finish().map(Some).map_err(EvalError::Runtime);
            };
            let Some(at) = index_of_break(&chunk, newline) else {
                collector.append(&chunk)?;
                self.stream.consume(chunk.len());
                continue;
            };
            let consumed = at + 1;
            let saw_cr = newline && chunk[at] == b'\r';
            collector.append(&chunk[..at])?;
            let result = collector.finish()?;
            self.stream.consume(consumed);
            self.owed = true;
            self.after_cr = saw_cr;
            return Ok(Some(result));
        }
    }

    fn read_terminated(&mut self, newline: bool) -> Result<Option<String>, EvalError> {
        self.stream.check_open()?;
        let path = self.stream.source_name().clone();
        let Some(first) = self.stream.peek_at(0, STREAM_BLOCK_SIZE)? else {
            return Ok(None);
        };

        let first_at = index_of_break(&first, newline);
        if let Some(at) = first_at {
            let is_cr = newline && first[at] == b'\r';
            if !is_cr || at + 1 < first.len() {
                let is_pair = is_cr && first[at + 1] == b'\n';
                let consumed = at + if is_pair { 2 } else { 1 };
                let origin = self.stream.checked_origin()?;
                let text = decode_single_slice(origin, false, &first[..consumed], &path)?;
                self.stream.consume(consumed);
                return Ok(Some(text));
            }
        }

        let origin = self.stream.checked_origin()?;
        let mut collector = TextCollector::new(origin, &path);
        let mut view = first;
        let mut at_opt = first_at;

        loop {
            match at_opt {
                None => {
                    collector.append(&view)?;
                    self.stream.consume(view.len());
                }
                Some(at) => {
                    let is_cr = newline && view[at] == b'\r';
                    if is_cr && at + 1 == view.len() {
                        collector.append(&view)?;
                        self.stream.consume(view.len());
                        if let Some(next) = self.stream.peek_at(0, 1)?
                            && next[0] == b'\n'
                        {
                            collector.append(&next)?;
                            self.stream.consume(1);
                        }
                        return collector.finish().map(Some).map_err(EvalError::Runtime);
                    }
                    let is_pair = is_cr && view[at + 1] == b'\n';
                    let consumed = at + if is_pair { 2 } else { 1 };
                    collector.append(&view[..consumed])?;
                    self.stream.consume(consumed);
                    return collector.finish().map(Some).map_err(EvalError::Runtime);
                }
            }

            let Some(next_view) = self.stream.peek_at(0, STREAM_BLOCK_SIZE)? else {
                return collector.finish().map(Some).map_err(EvalError::Runtime);
            };
            at_opt = index_of_break(&next_view, newline);
            view = next_view;
        }
    }
}

/// Handle to a Flan `FormatReader` returned by `format.reader(...)`.
#[derive(Clone)]
pub struct FormatReaderHandle {
    id: i64,
    vat_id: VatId,
    state: Arc<Mutex<FormatReaderState>>,
}

impl fmt::Debug for FormatReaderHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("FormatReaderHandle")
            .field("id", &self.id)
            .finish()
    }
}

impl FormatReaderHandle {
    /// Creates a `FormatReader` for a value format (`fval1`, `fvj1`, `json`, `jsonc`).
    pub fn for_value(id: i64, format: DataFormatKind, stream: RewindableInputStreamHandle) -> Self {
        let vat_id = stream.vat_id();
        Self {
            id,
            vat_id,
            state: Arc::new(Mutex::new(FormatReaderState {
                kind: ReaderKind::Value(format),
                stream,
                owed: false,
                after_cr: false,
                aborted: false,
            })),
        }
    }

    /// Creates a `FormatReader` for a `string` split mode.
    pub fn for_string(
        id: i64,
        stream: RewindableInputStreamHandle,
        newline: bool,
        terminated: bool,
    ) -> Self {
        let vat_id = stream.vat_id();
        let kind = if terminated {
            ReaderKind::StringTerminated { newline }
        } else {
            ReaderKind::StringSeparated { newline }
        };
        Self {
            id,
            vat_id,
            state: Arc::new(Mutex::new(FormatReaderState {
                kind,
                stream,
                owed: !terminated,
                after_cr: false,
                aborted: false,
            })),
        }
    }

    /// Returns this reader's unique sequence number.
    pub const fn id(&self) -> i64 {
        self.id
    }

    /// Returns the vat that owns this reader handle.
    pub const fn vat_id(&self) -> VatId {
        self.vat_id
    }

    /// Reads the next value or string of the series, or `None` (`void`) at EOF.
    pub fn read(&self) -> Result<Option<Value>, EvalError> {
        self.state
            .lock()
            .expect("format reader mutex not poisoned")
            .read_next()
    }
}
