//! Public-protocol streaming readers over `Forwarder` streams for `fval1`,
//! `fvj1`, `json`, `jsonc`, `string`, and `flanCode`, based on the JS
//! reference's `StreamProtocol`, `ValueStreamReader.readNextPublic`,
//! `SeparatedStringReader.#readPublic`, and `TerminatedStringReader.readPublic`.
//!
//! All reads invoke public methods (`get location`, `mark`, `readSome`,
//! `readBytes`, `rewind`, `release`) directly through [`ForwarderHost`], with
//! active marks rooted for GC and released promptly once the parser's rewind
//! floor moves past each chunk.

use std::sync::Arc;

use flan_data_model::{Problem, RuntimeError, Value};
use flan_fval1::{ByteChunkSource, FIRST_PIECE_SIZE, STREAM_BLOCK_SIZE, StreamOrigin};
use flan_util::{Wtf8String, content_of_wtf8};

use crate::heap::BreakerId;
use crate::problem_err;
use crate::runtime_value::{DataFormatKind, ErrorObject, RuntimeValue};
use crate::session::EvalError;
use crate::streams::{StreamMarkHandle, stream_object_name};
use crate::vats::ForwarderHandle;

use super::reader::{
    FormatReaderHandle, ReaderKind, TextCollector, index_of_break, map_stream_parse_error,
    parse_flan_code_text, parse_value_next, parse_value_one,
};

/// Maximum nesting depth of re-entrant `Forwarder` stream reads on the native /
/// WASM stack before raising `EngineFailure { kind: "stackOverflow" }`.
///
/// Measured per-level stack usage for `fval1.reader(s).read()` multi-chunk
/// nesting: kept well below a 1 MiB thread / WASM stack in both debug and
/// release builds.
pub(crate) const MAX_FORWARDER_READ_DEPTH: usize = 24;

/// Maximum integer accepted in a public `location` record (`Number.MAX_SAFE_INTEGER`).
const MAX_SAFE_LOCATION: i64 = 9_007_199_254_740_991;

/// Outcome of one synchronous subcall made through [`ForwarderHost`].
pub(crate) enum SubcallOutcome {
    Value(Option<RuntimeValue>),
    LackOfLocation,
    Error(Arc<ErrorObject>),
    Break {
        id: BreakerId,
        val: Option<RuntimeValue>,
    },
    EndedVat(Option<EvalError>),
    RootFatal(EvalError),
}

/// Host bridge allowing `Forwarder` stream readers to invoke forwarder methods
/// and register active values as GC roots on the running VM.
pub(crate) trait ForwarderHost {
    fn call_forwarder(
        &mut self,
        fwd: ForwarderHandle,
        method: &str,
        args: Vec<RuntimeValue>,
        allow_missing_location: bool,
    ) -> SubcallOutcome;

    fn roots_len(&self) -> usize;
    fn push_root(&mut self, val: RuntimeValue);
    fn truncate_roots(&mut self, len: usize);
    fn is_caller_ended(&self) -> bool;
    fn is_interrupted(&self) -> bool;
}

/// Failure leaving a `Forwarder` stream read to be settled by the VM.
pub(crate) enum PendingFailure {
    Error(Arc<ErrorObject>),
    Runtime(RuntimeError),
    Break {
        id: BreakerId,
        val: Option<RuntimeValue>,
    },
    EndedVat(Option<EvalError>),
    RootFatal(EvalError),
}

impl PendingFailure {
    fn is_vat_ending_or_fatal(&self) -> bool {
        matches!(
            self,
            Self::Break { .. } | Self::EndedVat(_) | Self::RootFatal(_)
        )
    }

    fn from_subcall_err(outcome: SubcallOutcome) -> Self {
        match outcome {
            SubcallOutcome::Value(_) | SubcallOutcome::LackOfLocation => {
                unreachable!("not an error outcome")
            }
            SubcallOutcome::Error(e) => Self::Error(e),
            SubcallOutcome::Break { id, val } => Self::Break { id, val },
            SubcallOutcome::EndedVat(h) => Self::EndedVat(h),
            SubcallOutcome::RootFatal(e) => Self::RootFatal(e),
        }
    }
}

/// Validated mark handle returned by a `Forwarder` stream's `.mark()`.
#[derive(Clone)]
enum PublicMark {
    Local(StreamMarkHandle),
    Forwarder(ForwarderHandle),
}

impl PublicMark {
    fn to_runtime_value(&self) -> RuntimeValue {
        match self {
            Self::Local(m) => RuntimeValue::StreamMark(m.clone()),
            Self::Forwarder(f) => RuntimeValue::Forwarder(f.clone()),
        }
    }

    fn rewind(&self, host: &mut dyn ForwarderHost) -> Result<(), PendingFailure> {
        match self {
            Self::Local(m) => m.rewind().map_err(PendingFailure::Runtime),
            Self::Forwarder(f) => match host.call_forwarder(f.clone(), "rewind", Vec::new(), false)
            {
                SubcallOutcome::Value(_) => Ok(()),
                other => Err(PendingFailure::from_subcall_err(other)),
            },
        }
    }

    fn call_release(&self, host: &mut dyn ForwarderHost) -> Result<(), PendingFailure> {
        match self {
            Self::Local(m) => {
                m.release();
                Ok(())
            }
            Self::Forwarder(f) => {
                match host.call_forwarder(f.clone(), "release", Vec::new(), false) {
                    SubcallOutcome::Value(_) => Ok(()),
                    other => Err(PendingFailure::from_subcall_err(other)),
                }
            }
        }
    }

    /// Releases this mark per `StreamProtocol.release`: when `failure` is
    /// `Some`, a normal language error from `.release()` is swallowed so the
    /// primary failure propagates, while a non-Flan failure (non-local break,
    /// vat ending, or fatal error) is never dropped.
    fn release(
        &self,
        host: &mut dyn ForwarderHost,
        failure: Option<&PendingFailure>,
    ) -> Result<(), PendingFailure> {
        if host.is_caller_ended() {
            return Ok(());
        }
        match self.call_release(host) {
            Ok(()) => Ok(()),
            Err(e) => {
                if failure.is_none()
                    || (!failure.unwrap().is_vat_ending_or_fatal() && e.is_vat_ending_or_fatal())
                {
                    Err(e)
                } else {
                    Ok(())
                }
            }
        }
    }

    fn release_on_err(
        &self,
        host: &mut dyn ForwarderHost,
        err: PendingFailure,
        saved_roots: Option<usize>,
    ) -> PendingFailure {
        let out = match self.release(host, Some(&err)) {
            Ok(()) => err,
            Err(rel_e) => rel_e,
        };
        if let Some(len) = saved_roots {
            host.truncate_roots(len);
        }
        out
    }

    fn release_and_truncate(
        &self,
        host: &mut dyn ForwarderHost,
        saved_roots: usize,
    ) -> Result<(), PendingFailure> {
        let res = self.release(host, None);
        host.truncate_roots(saved_roots);
        res
    }
}

// ---------------------------------------------------------------------------
// Public protocol validators & callers (`StreamProtocol`)
// ---------------------------------------------------------------------------

fn got_text(val: Option<&RuntimeValue>) -> String {
    match val {
        None => "`void`".to_string(),
        Some(v) => format!(
            "a value of class `{}`",
            content_of_wtf8(&v.class_name_wtf8())
        ),
    }
}

fn method_result_err(
    method_name: &str,
    expected: impl Into<String>,
    actual: impl Into<String>,
) -> RuntimeError {
    problem_err(Problem::MethodResult {
        method_name: Wtf8String::from(method_name),
        expected: Wtf8String::from(expected.into()),
        actual: Wtf8String::from(actual.into()),
    })
}

pub(crate) fn is_lack_of_location_problem(pickle: &flan_data_model::FabricPickle) -> bool {
    let Value::Record(ref rec) = *pickle.payload() else {
        return false;
    };
    match pickle.tag().as_str() {
        Some("core.problem.ClassLacksMethod@1") => matches!(
            rec.get(&Wtf8String::from("name")),
            Some(Value::Symbol(s)) if s.as_str() == Some("get location")
        ),
        Some("core.problem.ObjectLacksMethod@1") => {
            matches!(
                rec.get(&Wtf8String::from("form")),
                Some(Value::Symbol(s)) if s.as_str() == Some("getter")
            ) && matches!(
                rec.get(&Wtf8String::from("name")),
                Some(Value::Symbol(s)) if s.as_str() == Some("location")
            )
        }
        _ => false,
    }
}

fn record_field_int(rec: &RuntimeValue, key: &str) -> Option<i64> {
    let wk = Wtf8String::from(key);
    match rec {
        RuntimeValue::Data(Value::Record(map)) => match map.get(&wk) {
            Some(Value::Int(n)) => i64::try_from(n.as_bigint()).ok(),
            _ => None,
        },
        RuntimeValue::RuntimeRecord(map) => match map.get(&wk) {
            Some(RuntimeValue::Data(Value::Int(n))) => i64::try_from(n.as_bigint()).ok(),
            _ => None,
        },
        _ => None,
    }
}

fn record_field_is_int(rec: &RuntimeValue, key: &str) -> bool {
    let wk = Wtf8String::from(key);
    match rec {
        RuntimeValue::Data(Value::Record(map)) => matches!(map.get(&wk), Some(Value::Int(_))),
        RuntimeValue::RuntimeRecord(map) => {
            matches!(map.get(&wk), Some(RuntimeValue::Data(Value::Int(_))))
        }
        _ => false,
    }
}

fn validate_location(raw: Option<&RuntimeValue>) -> Result<StreamOrigin, RuntimeError> {
    let expected = "a `Record` with `byte`, `line`, and `column`";
    let Some(val) = raw else {
        return Err(method_result_err("get location", expected, got_text(None)));
    };
    if !matches!(
        val,
        RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_)
    ) {
        return Err(method_result_err(
            "get location",
            expected,
            got_text(Some(val)),
        ));
    }
    if !record_field_is_int(val, "byte")
        || !record_field_is_int(val, "line")
        || !record_field_is_int(val, "column")
    {
        return Err(method_result_err(
            "get location",
            expected,
            "a `Record` with non-`Int` fields",
        ));
    }
    let (Some(byte), Some(line), Some(column)) = (
        record_field_int(val, "byte"),
        record_field_int(val, "line"),
        record_field_int(val, "column"),
    ) else {
        return Err(method_result_err(
            "get location",
            expected,
            "a `Record` with out-of-range fields",
        ));
    };
    if !(0..=MAX_SAFE_LOCATION).contains(&byte)
        || !(1..=MAX_SAFE_LOCATION).contains(&line)
        || !(1..=MAX_SAFE_LOCATION).contains(&column)
    {
        return Err(method_result_err(
            "get location",
            expected,
            "a `Record` with out-of-range fields",
        ));
    }
    Ok(StreamOrigin {
        byte: byte as usize,
        line: line as usize,
        column: column as usize,
        after_cr: false,
    })
}

fn validate_mark(raw: Option<&RuntimeValue>) -> Result<PublicMark, RuntimeError> {
    match raw {
        Some(RuntimeValue::StreamMark(m)) => Ok(PublicMark::Local(m.clone())),
        Some(RuntimeValue::Forwarder(f)) => Ok(PublicMark::Forwarder(f.clone())),
        other => Err(method_result_err("mark", "a `StreamMark`", got_text(other))),
    }
}

fn validate_read_some(
    raw: Option<RuntimeValue>,
    max_bytes: usize,
) -> Result<Option<Vec<u8>>, RuntimeError> {
    let Some(val) = raw else {
        return Ok(None);
    };
    let RuntimeValue::Data(Value::Blob(ref bytes)) = val else {
        return Err(method_result_err(
            "readSome",
            "a `Blob` or `void`",
            got_text(Some(&val)),
        ));
    };
    if bytes.is_empty() {
        return Err(method_result_err(
            "readSome",
            "a non-empty `Blob` or `void`",
            "an empty `Blob`",
        ));
    }
    if bytes.len() > max_bytes {
        return Err(method_result_err(
            "readSome",
            format!("a `Blob` of at most {max_bytes} bytes"),
            format!("a `Blob` of {} bytes", bytes.len()),
        ));
    }
    Ok(Some(bytes.to_vec()))
}

fn validate_read_bytes_exact(raw: Option<RuntimeValue>, count: usize) -> Result<(), RuntimeError> {
    let Some(val) = raw else {
        return Err(method_result_err(
            "readBytes",
            format!("a `Blob` of {count} bytes"),
            got_text(None),
        ));
    };
    let RuntimeValue::Data(Value::Blob(ref bytes)) = val else {
        return Err(method_result_err(
            "readBytes",
            format!("a `Blob` of {count} bytes"),
            got_text(Some(&val)),
        ));
    };
    if bytes.len() != count {
        return Err(method_result_err(
            "readBytes",
            format!("a `Blob` of {count} bytes"),
            format!("a `Blob` of {} bytes", bytes.len()),
        ));
    }
    Ok(())
}

fn call_get_location(
    fwd: &ForwarderHandle,
    host: &mut dyn ForwarderHost,
) -> Result<StreamOrigin, PendingFailure> {
    match host.call_forwarder(fwd.clone(), "get location", Vec::new(), false) {
        SubcallOutcome::Value(val) => {
            validate_location(val.as_ref()).map_err(PendingFailure::Runtime)
        }
        other => Err(PendingFailure::from_subcall_err(other)),
    }
}

fn call_get_location_else_default(
    fwd: &ForwarderHandle,
    host: &mut dyn ForwarderHost,
) -> Result<StreamOrigin, PendingFailure> {
    match host.call_forwarder(fwd.clone(), "get location", Vec::new(), true) {
        SubcallOutcome::Value(val) => {
            validate_location(val.as_ref()).map_err(PendingFailure::Runtime)
        }
        SubcallOutcome::LackOfLocation => Ok(StreamOrigin::default()),
        other => Err(PendingFailure::from_subcall_err(other)),
    }
}

fn call_mark(
    fwd: &ForwarderHandle,
    host: &mut dyn ForwarderHost,
) -> Result<PublicMark, PendingFailure> {
    match host.call_forwarder(fwd.clone(), "mark", Vec::new(), false) {
        SubcallOutcome::Value(val) => {
            let mark = validate_mark(val.as_ref()).map_err(PendingFailure::Runtime)?;
            host.push_root(mark.to_runtime_value());
            Ok(mark)
        }
        other => Err(PendingFailure::from_subcall_err(other)),
    }
}

fn call_read_some(
    fwd: &ForwarderHandle,
    max_bytes: usize,
    host: &mut dyn ForwarderHost,
) -> Result<Option<Vec<u8>>, PendingFailure> {
    let arg = RuntimeValue::Data(Value::int(max_bytes as i64));
    match host.call_forwarder(fwd.clone(), "readSome", vec![arg], false) {
        SubcallOutcome::Value(val) => {
            validate_read_some(val, max_bytes).map_err(PendingFailure::Runtime)
        }
        other => Err(PendingFailure::from_subcall_err(other)),
    }
}

fn call_read_bytes_exact(
    fwd: &ForwarderHandle,
    count: usize,
    host: &mut dyn ForwarderHost,
) -> Result<(), PendingFailure> {
    let arg = RuntimeValue::Data(Value::int(count as i64));
    match host.call_forwarder(fwd.clone(), "readBytes", vec![arg], false) {
        SubcallOutcome::Value(val) => {
            validate_read_bytes_exact(val, count).map_err(PendingFailure::Runtime)
        }
        other => Err(PendingFailure::from_subcall_err(other)),
    }
}

fn detect_after_cr(
    fwd: &ForwarderHandle,
    origin: StreamOrigin,
    first_bytes: &[u8],
    host: &mut dyn ForwarderHost,
) -> Result<bool, PendingFailure> {
    if origin.byte == 0 || origin.column != 1 || first_bytes.first() != Some(&b'\n') {
        return Ok(false);
    }
    let after = call_get_location(fwd, host)?;
    let mut breaks = 1usize;
    for i in 1..first_bytes.len() {
        let b = first_bytes[i];
        if b == b'\r' || (b == b'\n' && first_bytes[i - 1] != b'\r') {
            breaks += 1;
        }
    }
    Ok(after.line < origin.line + breaks)
}

fn sentinel_err() -> RuntimeError {
    problem_err(Problem::EngineFailure {
        kind: Wtf8String::from("other"),
        message: Some(Wtf8String::from("forwarder stream stop")),
    })
}

// ---------------------------------------------------------------------------
// Whole-stream reading (`.readToEnd(fwd)`)
// ---------------------------------------------------------------------------

struct WholeForwarderSource<'a> {
    fwd: ForwarderHandle,
    host: &'a mut dyn ForwarderHost,
    pulled_first: Option<Option<Vec<u8>>>,
    err: Option<PendingFailure>,
}

impl ByteChunkSource for WholeForwarderSource<'_> {
    fn next_chunk(
        &mut self,
        _offset: usize,
        max_bytes: usize,
    ) -> Result<Option<Vec<u8>>, RuntimeError> {
        if self.err.is_some() {
            return Err(sentinel_err());
        }
        if let Some(first) = self.pulled_first.take() {
            return Ok(first);
        }
        if self.host.is_interrupted() {
            self.err = Some(PendingFailure::RootFatal(EvalError::Interrupted));
            return Err(sentinel_err());
        }
        match call_read_some(&self.fwd, max_bytes, self.host) {
            Ok(opt) => Ok(opt),
            Err(failure) => {
                self.err = Some(failure);
                Err(sentinel_err())
            }
        }
    }
}

fn read_whole_text(
    fwd: &ForwarderHandle,
    format_name: &'static str,
    host: &mut dyn ForwarderHost,
) -> Result<(String, StreamOrigin), PendingFailure> {
    let mut origin = call_get_location_else_default(fwd, host)?;
    let mut collector = TextCollector::with_format(origin, fwd.source_name(), format_name);
    let mut first = true;
    loop {
        if host.is_interrupted() {
            return Err(PendingFailure::RootFatal(EvalError::Interrupted));
        }
        let Some(bytes) = call_read_some(fwd, STREAM_BLOCK_SIZE, host)? else {
            let text = collector.finish().map_err(PendingFailure::Runtime)?;
            return Ok((text, origin));
        };
        if first {
            first = false;
            if detect_after_cr(fwd, origin, &bytes, host)? {
                origin.after_cr = true;
                collector.set_after_cr();
            }
        }
        collector.append(&bytes).map_err(PendingFailure::Runtime)?;
    }
}

/// Reads the whole rest of `fwd` in format `df` (`.readToEnd(fwd)`).
pub(crate) fn read_to_end(
    df: DataFormatKind,
    fwd: ForwarderHandle,
    host: &mut dyn ForwarderHost,
) -> Result<Option<RuntimeValue>, PendingFailure> {
    let saved_roots = host.roots_len();
    host.push_root(RuntimeValue::Forwarder(fwd.clone()));
    let res = read_to_end_inner(df, fwd, host);
    host.truncate_roots(saved_roots);
    res
}

fn read_to_end_inner(
    df: DataFormatKind,
    fwd: ForwarderHandle,
    host: &mut dyn ForwarderHost,
) -> Result<Option<RuntimeValue>, PendingFailure> {
    match df {
        DataFormatKind::String => read_whole_text(&fwd, DataFormatKind::String.name(), host)
            .map(|(text, _)| Some(RuntimeValue::Data(Value::String(Wtf8String::from(text))))),
        DataFormatKind::FlanCode => {
            let (text, origin) = read_whole_text(&fwd, DataFormatKind::FlanCode.name(), host)?;
            parse_flan_code_text(&text, fwd.source_name(), origin)
                .map(|val| Some(RuntimeValue::Data(val)))
                .map_err(|e| match e {
                    EvalError::Runtime(re) => PendingFailure::Runtime(re),
                    other => PendingFailure::RootFatal(other),
                })
        }
        DataFormatKind::Fval1
        | DataFormatKind::Fvj1
        | DataFormatKind::Json
        | DataFormatKind::Jsonc => {
            let mut origin = call_get_location_else_default(&fwd, host)?;
            let pulled_first = if origin.byte > 0 && origin.column == 1 {
                let first = call_read_some(&fwd, STREAM_BLOCK_SIZE, host)?;
                if let Some(ref bytes) = first {
                    origin.after_cr = detect_after_cr(&fwd, origin, bytes, host)?;
                }
                Some(first)
            } else {
                None
            };
            let mut src = WholeForwarderSource {
                fwd: fwd.clone(),
                host,
                pulled_first,
                err: None,
            };
            let parsed = parse_value_one(df, &mut src, origin);
            if let Some(failure) = src.err.take() {
                Err(failure)
            } else {
                match parsed {
                    Ok(val) => Ok(Some(RuntimeValue::Data(val))),
                    Err(e) => Err(PendingFailure::Runtime(map_stream_parse_error(
                        e,
                        df.name(),
                        fwd.source_name(),
                    ))),
                }
            }
        }
        DataFormatKind::Debug => unreachable!("debug has no readToEnd"),
    }
}

// ---------------------------------------------------------------------------
// Series & split reading (`FormatReader.read()`)
// ---------------------------------------------------------------------------

struct MarkChunk {
    mark: PublicMark,
    raw_start: usize,
    raw_end: usize,
    decoded_start: usize,
    decoded_end: usize,
}

struct SeriesForwarderSource<'a> {
    fwd: ForwarderHandle,
    host: &'a mut dyn ForwarderHost,
    pending_first: Option<(PublicMark, Vec<u8>)>,
    chunks: Vec<MarkChunk>,
    raw_at: usize,
    decoded_at: usize,
    utf8_pending: [u8; 4],
    utf8_pending_len: usize,
    err: Option<PendingFailure>,
}

impl SeriesForwarderSource<'_> {
    /// Tracks decoded UTF-8 byte progress across raw chunks so
    /// `release_before` knows when a chunk ended mid-UTF-8 codepoint.
    fn record_chunk(&mut self, mark: PublicMark, bytes: &[u8]) {
        let raw_start = self.raw_at;
        let raw_end = raw_start + bytes.len();
        let decoded_start = self.decoded_at;

        let mut slice = bytes;
        if self.utf8_pending_len > 0 {
            let take = (4 - self.utf8_pending_len).min(slice.len());
            let mut tmp = [0u8; 4];
            tmp[..self.utf8_pending_len]
                .copy_from_slice(&self.utf8_pending[..self.utf8_pending_len]);
            tmp[self.utf8_pending_len..self.utf8_pending_len + take]
                .copy_from_slice(&slice[..take]);
            let total = self.utf8_pending_len + take;
            match std::str::from_utf8(&tmp[..total]) {
                Ok(_) => {
                    self.decoded_at += total;
                    self.utf8_pending_len = 0;
                    slice = &slice[take..];
                }
                Err(e) => {
                    let good = e.valid_up_to();
                    if good > 0 {
                        let used_from_slice = good - self.utf8_pending_len;
                        self.decoded_at += good;
                        self.utf8_pending_len = 0;
                        slice = &slice[used_from_slice..];
                    } else if e.error_len().is_none() {
                        self.utf8_pending[..total].copy_from_slice(&tmp[..total]);
                        self.utf8_pending_len = total;
                        slice = &[];
                    } else {
                        self.utf8_pending_len = 0;
                        slice = &[];
                    }
                }
            }
        }
        if !slice.is_empty() {
            match std::str::from_utf8(slice) {
                Ok(_) => {
                    self.decoded_at += slice.len();
                }
                Err(e) => {
                    let good = e.valid_up_to();
                    self.decoded_at += good;
                    if e.error_len().is_none() {
                        let rem = &slice[good..];
                        self.utf8_pending[..rem.len()].copy_from_slice(rem);
                        self.utf8_pending_len = rem.len();
                    }
                }
            }
        }

        self.raw_at = raw_end;
        self.chunks.push(MarkChunk {
            mark,
            raw_start,
            raw_end,
            decoded_start,
            decoded_end: self.decoded_at,
        });
    }

    fn release_remaining(&mut self, mut failure: Option<PendingFailure>) -> Option<PendingFailure> {
        if let Some((first_mark, _)) = self.pending_first.take()
            && let Err(e) = first_mark.release(self.host, failure.as_ref())
        {
            return Some(e);
        }
        let chunks = std::mem::take(&mut self.chunks);
        for c in chunks {
            if let Err(e) = c.mark.release(self.host, failure.as_ref()) {
                if failure.is_none() {
                    return Some(e);
                }
                failure = Some(e);
                break;
            }
        }
        failure
    }
}

impl ByteChunkSource for SeriesForwarderSource<'_> {
    fn release_before(&mut self, byte_floor: usize) {
        if self.err.is_some() || self.chunks.len() <= 1 {
            return;
        }
        let mut drop_count = 0usize;
        while drop_count + 1 < self.chunks.len() {
            let c = &self.chunks[drop_count];
            let next = &self.chunks[drop_count + 1];
            let safe = if c.decoded_end == c.raw_end {
                c.decoded_end <= byte_floor
            } else {
                next.decoded_start < byte_floor
            };
            if !safe {
                break;
            }
            let mark = c.mark.clone();
            if let Err(e) = mark.release(self.host, None) {
                // Keep `chunks[drop_count]` in `self.chunks`? No, JS's
                // `releaseBeforeFloor` splices after the loop so a throw on
                // `c.mark.release()` exits early; drop the already-released
                // marks before `drop_count` and stop.
                if drop_count > 0 {
                    self.chunks.drain(..drop_count);
                }
                self.err = Some(e);
                return;
            }
            drop_count += 1;
        }
        if drop_count > 0 {
            self.chunks.drain(..drop_count);
        }
    }

    fn next_chunk(
        &mut self,
        _offset: usize,
        max_bytes: usize,
    ) -> Result<Option<Vec<u8>>, RuntimeError> {
        if self.err.is_some() {
            return Err(sentinel_err());
        }
        if let Some((first_mark, first_bytes)) = self.pending_first.take() {
            self.record_chunk(first_mark, &first_bytes);
            return Ok(Some(first_bytes));
        }
        if self.host.is_interrupted() {
            self.err = Some(PendingFailure::RootFatal(EvalError::Interrupted));
            return Err(sentinel_err());
        }
        let mark = match call_mark(&self.fwd, self.host) {
            Ok(m) => m,
            Err(e) => {
                self.err = Some(e);
                return Err(sentinel_err());
            }
        };
        let bytes = match call_read_some(&self.fwd, max_bytes, self.host) {
            Ok(opt) => opt,
            Err(e) => {
                self.err = Some(mark.release_on_err(self.host, e, None));
                return Err(sentinel_err());
            }
        };
        let Some(bytes) = bytes else {
            if let Err(e) = mark.release(self.host, None) {
                self.err = Some(e);
                return Err(sentinel_err());
            }
            return Ok(None);
        };
        self.record_chunk(mark, &bytes);
        Ok(Some(bytes))
    }
}

fn read_series_value(
    df: DataFormatKind,
    fwd: &ForwarderHandle,
    host: &mut dyn ForwarderHost,
) -> Result<Option<Value>, PendingFailure> {
    let mut origin = call_get_location(fwd, host)?;
    let first_mark = call_mark(fwd, host)?;
    let first_bytes = call_read_some(fwd, FIRST_PIECE_SIZE, host)
        .map_err(|e| first_mark.release_on_err(host, e, None))?;
    let Some(first_bytes) = first_bytes else {
        first_mark.release(host, None)?;
        return Ok(None);
    };
    origin.after_cr = detect_after_cr(fwd, origin, &first_bytes, host)
        .map_err(|e| first_mark.release_on_err(host, e, None))?;

    let mut src = SeriesForwarderSource {
        fwd: fwd.clone(),
        host,
        pending_first: Some((first_mark, first_bytes)),
        chunks: Vec::new(),
        raw_at: 0,
        decoded_at: 0,
        utf8_pending: [0; 4],
        utf8_pending_len: 0,
        err: None,
    };

    let parsed = parse_value_next(df, &mut src, origin);
    if let Some(err) = src.err.take() {
        let final_err = src.release_remaining(Some(err)).expect("had error");
        return Err(final_err);
    }

    let (val, consumed) = match parsed {
        Ok(pair) => pair,
        Err(e) => {
            let failure =
                PendingFailure::Runtime(map_stream_parse_error(e, df.name(), fwd.source_name()));
            let final_err = src.release_remaining(Some(failure)).expect("had error");
            return Err(final_err);
        }
    };

    if let Some(last) = src.chunks.last()
        && consumed < last.raw_end
    {
        let target_idx = src
            .chunks
            .iter()
            .rposition(|c| c.raw_start <= consumed)
            .unwrap_or(0);
        let target_mark = src.chunks[target_idx].mark.clone();
        let advance = consumed - src.chunks[target_idx].raw_start;
        if let Err(e) = target_mark.rewind(src.host) {
            let final_err = src.release_remaining(Some(e)).expect("had error");
            return Err(final_err);
        }
        if advance > 0
            && let Err(e) = call_read_bytes_exact(fwd, advance, src.host)
        {
            let final_err = src.release_remaining(Some(e)).expect("had error");
            return Err(final_err);
        }
    }

    if let Some(err) = src.release_remaining(None) {
        return Err(err);
    }
    Ok(val)
}

fn read_separated_string(
    reader: &FormatReaderHandle,
    fwd: &ForwarderHandle,
    newline: bool,
    host: &mut dyn ForwarderHost,
) -> Result<Option<String>, PendingFailure> {
    let (owed, mut after_cr) = reader.separated_state();
    if !owed {
        return Ok(None);
    }
    let origin = call_get_location(fwd, host)?;
    let mut collector = TextCollector::new(origin, fwd.source_name());
    let mut piece = FIRST_PIECE_SIZE;
    let mut first = true;

    loop {
        if host.is_interrupted() {
            return Err(PendingFailure::RootFatal(EvalError::Interrupted));
        }
        let mark_roots = host.roots_len();
        let active_mark = call_mark(fwd, host)?;
        let bytes = call_read_some(fwd, piece, host)
            .map_err(|e| active_mark.release_on_err(host, e, Some(mark_roots)))?;

        let Some(bytes) = bytes else {
            active_mark.release_and_truncate(host, mark_roots)?;
            reader.set_separated_state(false, false);
            return collector
                .finish()
                .map(Some)
                .map_err(PendingFailure::Runtime);
        };

        piece = (piece * 2).min(STREAM_BLOCK_SIZE);

        let mut start = 0usize;
        if after_cr {
            after_cr = false;
            reader.set_separated_state(true, false);
            if bytes[0] == b'\n' {
                start = 1;
                collector.skip_byte();
                if bytes.len() == 1 {
                    first = false;
                    active_mark.release_and_truncate(host, mark_roots)?;
                    continue;
                }
            }
        }

        if first {
            first = false;
            if start == 0
                && detect_after_cr(fwd, origin, &bytes, host)
                    .map_err(|e| active_mark.release_on_err(host, e, Some(mark_roots)))?
            {
                collector.set_after_cr();
            }
        }

        let search = &bytes[start..];
        let Some(rel_at) = index_of_break(search, newline) else {
            active_mark.release_and_truncate(host, mark_roots)?;
            collector.append(search).map_err(PendingFailure::Runtime)?;
            continue;
        };

        let at = start + rel_at;
        let consumed = at + 1;
        let saw_cr = newline && bytes[at] == b'\r';

        let text = collector
            .append(&bytes[start..at])
            .and_then(|()| collector.finish())
            .map_err(|re| {
                active_mark.release_on_err(host, PendingFailure::Runtime(re), Some(mark_roots))
            })?;

        if consumed < bytes.len() {
            active_mark
                .rewind(host)
                .and_then(|()| call_read_bytes_exact(fwd, consumed, host))
                .map_err(|e| active_mark.release_on_err(host, e, Some(mark_roots)))?;
        }

        active_mark.release_and_truncate(host, mark_roots)?;
        reader.set_separated_state(true, saw_cr);
        return Ok(Some(text));
    }
}

fn read_terminated_string(
    fwd: &ForwarderHandle,
    newline: bool,
    host: &mut dyn ForwarderHost,
) -> Result<Option<String>, PendingFailure> {
    let origin = call_get_location(fwd, host)?;
    let mut collector = TextCollector::new(origin, fwd.source_name());
    let mut piece = FIRST_PIECE_SIZE;
    let mut first = true;

    loop {
        if host.is_interrupted() {
            return Err(PendingFailure::RootFatal(EvalError::Interrupted));
        }
        let mark_roots = host.roots_len();
        let active_mark = call_mark(fwd, host)?;
        let bytes = call_read_some(fwd, piece, host)
            .map_err(|e| active_mark.release_on_err(host, e, Some(mark_roots)))?;

        let Some(bytes) = bytes else {
            active_mark.release_and_truncate(host, mark_roots)?;
            return if collector.has_content() {
                collector
                    .finish()
                    .map(Some)
                    .map_err(PendingFailure::Runtime)
            } else {
                Ok(None)
            };
        };

        if first {
            first = false;
            if detect_after_cr(fwd, origin, &bytes, host)
                .map_err(|e| active_mark.release_on_err(host, e, Some(mark_roots)))?
            {
                collector.set_after_cr();
            }
        }

        piece = (piece * 2).min(STREAM_BLOCK_SIZE);

        let Some(at) = index_of_break(&bytes, newline) else {
            active_mark.release_and_truncate(host, mark_roots)?;
            collector.append(&bytes).map_err(PendingFailure::Runtime)?;
            continue;
        };

        let is_cr = newline && bytes[at] == b'\r';
        if is_cr && at + 1 == bytes.len() {
            active_mark.release_and_truncate(host, mark_roots)?;
            collector.append(&bytes).map_err(PendingFailure::Runtime)?;

            let peek_roots = host.roots_len();
            let peek_mark = call_mark(fwd, host)?;
            let next = call_read_some(fwd, 1, host)
                .map_err(|e| peek_mark.release_on_err(host, e, Some(peek_roots)))?;
            if let Some(ref next_bytes) = next
                && next_bytes[0] == b'\n'
            {
                peek_mark.release_and_truncate(host, peek_roots)?;
                collector
                    .append(next_bytes)
                    .map_err(PendingFailure::Runtime)?;
            } else {
                if next.is_some() {
                    peek_mark
                        .rewind(host)
                        .map_err(|e| peek_mark.release_on_err(host, e, Some(peek_roots)))?;
                }
                peek_mark.release_and_truncate(host, peek_roots)?;
            }
            return collector
                .finish()
                .map(Some)
                .map_err(PendingFailure::Runtime);
        }

        let is_pair = is_cr && bytes[at + 1] == b'\n';
        let consumed = at + if is_pair { 2 } else { 1 };
        collector.append(&bytes[..consumed]).map_err(|re| {
            active_mark.release_on_err(host, PendingFailure::Runtime(re), Some(mark_roots))
        })?;
        if consumed < bytes.len() {
            active_mark
                .rewind(host)
                .and_then(|()| call_read_bytes_exact(fwd, consumed, host))
                .map_err(|e| active_mark.release_on_err(host, e, Some(mark_roots)))?;
        }
        active_mark.release_and_truncate(host, mark_roots)?;
        return collector
            .finish()
            .map(Some)
            .map_err(PendingFailure::Runtime);
    }
}

/// Reads the next item from a `FormatReader` backed by a `Forwarder` stream.
pub(crate) fn read_format_reader(
    reader: FormatReaderHandle,
    host: &mut dyn ForwarderHost,
) -> Result<Option<RuntimeValue>, PendingFailure> {
    let fwd = reader
        .forwarder_stream()
        .expect("read_format_reader called for Forwarder reader")
        .clone();
    if reader.is_aborted() {
        return Err(PendingFailure::Runtime(problem_err(
            Problem::StreamReadStopped {
                object_name: fwd.iota_name().and_then(stream_object_name),
                kind: Wtf8String::from("reader"),
            },
        )));
    }
    let saved_roots = host.roots_len();
    host.push_root(RuntimeValue::FormatReader(reader.clone()));
    host.push_root(RuntimeValue::Forwarder(fwd.clone()));
    let res = match reader.kind() {
        ReaderKind::Value(df) => {
            read_series_value(df, &fwd, host).map(|opt| opt.map(RuntimeValue::Data))
        }
        ReaderKind::StringSeparated { newline } => {
            read_separated_string(&reader, &fwd, newline, host)
                .map(|opt| opt.map(|s| RuntimeValue::Data(Value::String(Wtf8String::from(s)))))
        }
        ReaderKind::StringTerminated { newline } => read_terminated_string(&fwd, newline, host)
            .map(|opt| opt.map(|s| RuntimeValue::Data(Value::String(Wtf8String::from(s))))),
    };
    host.truncate_roots(saved_roots);
    if matches!(res, Err(PendingFailure::RootFatal(EvalError::Interrupted))) {
        reader.mark_aborted();
    }
    res
}
