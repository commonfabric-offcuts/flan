//! Iterative continuation-stack `StreamProtocol` and streaming
//! whole/series/split readers over `Forwarder` streams, based on the JS
//! reference's `StreamProtocol`, `WholeStreamReader`, `SeparatedStringReader`,
//! `TerminatedStringReader`, and `ValueStreamReader`.
//!
//! Every cross-vat protocol call (`get location`, `mark`, `readSome`,
//! `readBytes`, `rewind`, `release`) runs on the active VM's continuation stack
//! (`Cont::ForwarderRead`), using O(1) native Rust stack space even under
//! deeply nested cross-vat stream callbacks and keeping all active stream,
//! mark, reader, and pending-error handles visible as GC roots.
//!
//! For multi-chunk value reads (`fval1`, `fvj1`, `json`, `jsonc`), single-chunk
//! values parse immediately with zero re-entry; multi-chunk values pull extra
//! chunks linearly via [`ForwarderHost`] at low nesting depth (`< 4`) and fall
//! back to continuation-stack chunk buffering at higher depth so native stack
//! usage is strictly O(1) while huge values remain O(N).

use std::sync::Arc;

use flan_data_model::{FabricInt, Problem, RuntimeError, Value};
use flan_fval1::{
    ByteChunkSource, FIRST_PIECE_SIZE, STREAM_BLOCK_SIZE, StreamOrigin, parse_next_from_stream,
    parse_one_from_stream,
};
use flan_util::message_text::content_of as message_text_content;
use flan_util::{Span, Wtf8String};

use crate::heap::{BreakerId, GcMarker};
use crate::problem_err;
use crate::runtime_value::{DataFormatKind, ErrorObject, RawStackFrame, RuntimeValue};
use crate::session::EvalError;
use crate::streams::{StreamMarkHandle, stream_object_name};
use crate::vats::{ForwarderHandle, VatId};

use super::fvj1::{parse_fvj1_next_from_stream, parse_fvj1_one_from_stream};
use super::json::{parse_json_next_from_stream, parse_json_one_from_stream};
use super::reader::{
    FormatReaderHandle, ReaderKind, TextCollector, index_of_break, map_stream_parse_error,
    parse_flan_code_text,
};

const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

/// Maximum nested synchronous multi-chunk value parses before switching to
/// continuation-stack chunk buffering (keeps native stack strictly O(1)).
pub(crate) const MAX_SYNC_VALUE_PARSE_DEPTH: usize = 4;

/// Outcome of a re-entrant forwarder method call executed on the active VM
/// during a multi-chunk value parse.
pub(crate) enum SubcallOutcome {
    Value(Option<RuntimeValue>),
    Error(Arc<ErrorObject>),
    Break {
        id: BreakerId,
        val: Option<RuntimeValue>,
    },
    EndedVat(Option<EvalError>),
    RootFatal(EvalError),
}

/// Bridge to the active VM used only during low-depth multi-chunk value parses.
pub(crate) trait ForwarderHost {
    fn call_forwarder(
        &mut self,
        fwd: ForwarderHandle,
        method: &str,
        args: Vec<RuntimeValue>,
    ) -> SubcallOutcome;
    fn roots_len(&self) -> usize;
    fn push_root(&mut self, val: RuntimeValue);
    fn truncate_roots(&mut self, len: usize);
    fn is_caller_ended(&self) -> bool;
}

/// Failure queued while `ForwarderReadCont` releases active marks before
/// unwinding out of the read.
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
        matches!(self, Self::EndedVat(_) | Self::RootFatal(_))
    }

    fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
        match self {
            Self::Error(err) => marker.mark_value(&RuntimeValue::Error(Arc::clone(err))),
            Self::Break { id, val } => {
                marker.mark_breaker(*id);
                marker.mark_opt_value(val);
            }
            Self::Runtime(_) | Self::EndedVat(_) | Self::RootFatal(_) => {}
        }
    }
}

/// Action requested by [`ForwarderReadCont`] from the VM loop.
pub(crate) enum ForwarderStep {
    /// Invoke `method` on `target` (`Forwarder`) and resume `cont` with result.
    CallForwarder {
        cont: Box<ForwarderReadCont>,
        target: ForwarderHandle,
        method: &'static str,
        args: Vec<RuntimeValue>,
    },
    /// Parse a multi-chunk value synchronously at low nesting depth (`< 4`) so
    /// large streams stay strictly O(N).
    ParseValueMultiChunk { cont: Box<ForwarderReadCont> },
    /// Read completed normally with `val`.
    Done(Option<RuntimeValue>),
    /// Propagate a failure after all active marks have been released.
    Fail {
        failure: PendingFailure,
        method_name: Wtf8String,
        call_span: Span,
        outer_for_call: Vec<RawStackFrame>,
    },
}

#[derive(Clone)]
enum PublicMark {
    Local(StreamMarkHandle),
    Remote(ForwarderHandle),
}

impl PublicMark {
    fn to_runtime_value(&self) -> RuntimeValue {
        match self {
            Self::Local(m) => RuntimeValue::StreamMark(m.clone()),
            Self::Remote(f) => RuntimeValue::Forwarder(f.clone()),
        }
    }

    fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
        marker.mark_value(&self.to_runtime_value());
    }
}

struct MarkChunk {
    mark: PublicMark,
    bytes: Vec<u8>,
    raw_start: usize,
    raw_end: usize,
}

enum ReadMode {
    WholeText {
        format_name: &'static str,
        parse_flan: bool,
        origin: StreamOrigin,
        collector: Option<TextCollector<'static>>,
        first: bool,
        pending_first_bytes: Option<Vec<u8>>,
    },
    WholeValue {
        df: DataFormatKind,
        origin: StreamOrigin,
        chunks: Vec<Vec<u8>>,
        eof: bool,
        piece: usize,
        pending_first_bytes: Option<Vec<u8>>,
    },
    SeriesValue {
        df: DataFormatKind,
        origin: StreamOrigin,
        chunks: Vec<MarkChunk>,
        eof: bool,
        piece: usize,
        raw_at: usize,
        pending_mark: Option<PublicMark>,
        pending_first_bytes: Option<Vec<u8>>,
        parsed_val: Option<Value>,
        rewind_advance: usize,
    },
    Separated {
        newline: bool,
        origin: StreamOrigin,
        collector: Option<TextCollector<'static>>,
        piece: usize,
        first: bool,
        after_cr: bool,
        active_mark: Option<PublicMark>,
        pending_bytes: Option<Vec<u8>>,
        pending_start: usize,
        pending_result: Option<String>,
        pending_saw_cr: bool,
        pending_consumed: usize,
    },
    Terminated {
        newline: bool,
        origin: StreamOrigin,
        collector: Option<TextCollector<'static>>,
        piece: usize,
        first: bool,
        active_mark: Option<PublicMark>,
        pending_bytes: Option<Vec<u8>>,
        pending_result: Option<String>,
        pending_consumed: usize,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum WaitOp {
    GetLocationElseDefault,
    GetLocationRequired,
    DetectAfterCr,
    Mark,
    ReadSome,
    PeekLfMark,
    PeekLfRead,
    PeekLfRewind,
    Rewind,
    ReadBytes,
    ReleaseThenContinue,
    ReleaseAll,
}

/// Heap-allocated continuation state for any `Forwarder` stream read.
pub(crate) struct ForwarderReadCont {
    pub(crate) caller_vat: VatId,
    pub(crate) fwd: ForwarderHandle,
    pub(crate) reader: Option<FormatReaderHandle>,
    pub(crate) method_name: Wtf8String,
    pub(crate) call_span: Span,
    pub(crate) outer_for_call: Vec<RawStackFrame>,
    pub(crate) sub_for_call: Vec<RawStackFrame>,
    mode: ReadMode,
    wait: WaitOp,
    release_queue: Vec<PublicMark>,
    pending_return: Option<Option<RuntimeValue>>,
    pending_failure: Option<PendingFailure>,
    /// Next step to take after `WaitOp::ReleaseThenContinue` completes.
    after_release: Option<AfterRelease>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum AfterRelease {
    ContinueLoop,
    ReturnString,
    ReturnNone,
    PeekLf,
    FinishSeriesEof,
}

fn got_text(val: Option<&RuntimeValue>) -> String {
    match val {
        None => "`void`".to_string(),
        Some(v) => format!(
            "a value of class `{}`",
            message_text_content(v.class_name().as_ref())
        ),
    }
}

fn method_result_err(
    method: &str,
    expected: impl Into<String>,
    actual: impl Into<String>,
) -> RuntimeError {
    problem_err(Problem::MethodResult {
        method_name: Wtf8String::from(method),
        expected: Wtf8String::from(expected.into()),
        actual: Wtf8String::from(actual.into()),
    })
}

fn is_lack_of_location(err: &ErrorObject) -> bool {
    let RuntimeValue::Data(Value::Pickle(pickle)) = &err.problem else {
        return false;
    };
    let Value::Record(rec) = pickle.payload() else {
        return false;
    };
    let sym_field = |key: &str| -> Option<&str> {
        match rec.get(&Wtf8String::from(key)) {
            Some(Value::Symbol(s)) => s.as_str(),
            _ => None,
        }
    };
    match pickle.tag().as_str() {
        Some("core.problem.ClassLacksMethod@1") => sym_field("name") == Some("get location"),
        Some("core.problem.ObjectLacksMethod@1") => {
            sym_field("form") == Some("getter") && sym_field("name") == Some("location")
        }
        _ => false,
    }
}

fn record_field_int(rec: &RuntimeValue, key: &str) -> Option<i64> {
    let key_w = Wtf8String::from(key);
    match rec {
        RuntimeValue::Data(Value::Record(r)) => match r.get(&key_w) {
            Some(Value::Int(n)) => i64::try_from(n.as_bigint()).ok(),
            _ => None,
        },
        RuntimeValue::RuntimeRecord(r) => match r.get(&key_w) {
            Some(RuntimeValue::Data(Value::Int(n))) => i64::try_from(n.as_bigint()).ok(),
            _ => None,
        },
        _ => None,
    }
}

fn record_field_is_int(rec: &RuntimeValue, key: &str) -> bool {
    let key_w = Wtf8String::from(key);
    match rec {
        RuntimeValue::Data(Value::Record(r)) => matches!(r.get(&key_w), Some(Value::Int(_))),
        RuntimeValue::RuntimeRecord(r) => {
            matches!(r.get(&key_w), Some(RuntimeValue::Data(Value::Int(_))))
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
    let byte = record_field_int(val, "byte");
    let line = record_field_int(val, "line");
    let column = record_field_int(val, "column");
    let (Some(b), Some(l), Some(c)) = (byte, line, column) else {
        return Err(method_result_err(
            "get location",
            expected,
            "a `Record` with out-of-range fields",
        ));
    };
    if !(0..=MAX_SAFE_INTEGER).contains(&b)
        || !(1..=MAX_SAFE_INTEGER).contains(&l)
        || !(1..=MAX_SAFE_INTEGER).contains(&c)
    {
        return Err(method_result_err(
            "get location",
            expected,
            "a `Record` with out-of-range fields",
        ));
    }
    Ok(StreamOrigin {
        byte: b as usize,
        line: l as usize,
        column: c as usize,
        after_cr: false,
    })
}

fn validate_mark(raw: Option<&RuntimeValue>) -> Result<PublicMark, RuntimeError> {
    match raw {
        Some(RuntimeValue::StreamMark(m)) => Ok(PublicMark::Local(m.clone())),
        Some(RuntimeValue::Forwarder(f)) => Ok(PublicMark::Remote(f.clone())),
        other => Err(method_result_err("mark", "a `StreamMark`", got_text(other))),
    }
}

fn validate_read_some(
    raw: Option<&RuntimeValue>,
    max_bytes: usize,
) -> Result<Option<Vec<u8>>, RuntimeError> {
    match raw {
        None => Ok(None),
        Some(RuntimeValue::Data(Value::Blob(b))) => {
            if b.is_empty() {
                Err(method_result_err(
                    "readSome",
                    "a non-empty `Blob` or `void`",
                    "an empty `Blob`",
                ))
            } else if b.len() > max_bytes {
                Err(method_result_err(
                    "readSome",
                    format!("a `Blob` of at most {max_bytes} bytes"),
                    format!("a `Blob` of {} bytes", b.len()),
                ))
            } else {
                Ok(Some(b.to_vec()))
            }
        }
        other => Err(method_result_err(
            "readSome",
            "a `Blob` or `void`",
            got_text(other),
        )),
    }
}

fn validate_read_bytes_exact(raw: Option<&RuntimeValue>, count: usize) -> Result<(), RuntimeError> {
    match raw {
        Some(RuntimeValue::Data(Value::Blob(b))) if b.len() == count => Ok(()),
        Some(RuntimeValue::Data(Value::Blob(b))) => Err(method_result_err(
            "readBytes",
            format!("a `Blob` of {count} bytes"),
            format!("a `Blob` of {} bytes", b.len()),
        )),
        other => Err(method_result_err(
            "readBytes",
            format!("a `Blob` of {count} bytes"),
            got_text(other),
        )),
    }
}

fn needs_detect_after_cr(origin: StreamOrigin, first_bytes: &[u8]) -> bool {
    origin.byte > 0 && origin.column == 1 && !first_bytes.is_empty() && first_bytes[0] == b'\n'
}

fn compute_after_cr(origin: StreamOrigin, after: StreamOrigin, first_bytes: &[u8]) -> bool {
    let mut breaks = 1usize;
    for i in 1..first_bytes.len() {
        let b = first_bytes[i];
        if b == b'\r' || (b == b'\n' && first_bytes[i - 1] != b'\r') {
            breaks += 1;
        }
    }
    after.line < origin.line.saturating_add(breaks)
}

/// Sentinel error returned by [`BufferedChunkSource`] when the parser needs
/// another chunk that has not been pulled yet.
fn need_more_sentinel() -> RuntimeError {
    problem_err(Problem::StreamReadFailed {
        object_name: None,
        why: Wtf8String::from("__need_more__"),
    })
}

struct BufferedChunkSource<'a> {
    chunks: &'a [Vec<u8>],
    idx: usize,
    eof: bool,
    need_more: Option<usize>,
}

impl ByteChunkSource for BufferedChunkSource<'_> {
    fn next_chunk(
        &mut self,
        _offset: usize,
        max_bytes: usize,
    ) -> Result<Option<Vec<u8>>, RuntimeError> {
        if self.idx < self.chunks.len() {
            let chunk = self.chunks[self.idx].clone();
            self.idx += 1;
            return Ok(Some(chunk));
        }
        if self.eof {
            return Ok(None);
        }
        self.need_more = Some(max_bytes);
        Err(need_more_sentinel())
    }
}

struct BufferedSeriesSource<'a> {
    chunks: &'a [MarkChunk],
    idx: usize,
    eof: bool,
    need_more: Option<usize>,
}

impl ByteChunkSource for BufferedSeriesSource<'_> {
    fn next_chunk(
        &mut self,
        _offset: usize,
        max_bytes: usize,
    ) -> Result<Option<Vec<u8>>, RuntimeError> {
        if self.idx < self.chunks.len() {
            let chunk = self.chunks[self.idx].bytes.clone();
            self.idx += 1;
            return Ok(Some(chunk));
        }
        if self.eof {
            return Ok(None);
        }
        self.need_more = Some(max_bytes);
        Err(need_more_sentinel())
    }
}

impl ForwarderReadCont {
    /// Starts a `DataFormat.readToEnd(fwd)` operation.
    pub(crate) fn start_read_to_end(
        caller_vat: VatId,
        df: DataFormatKind,
        fwd: ForwarderHandle,
        method_name: Wtf8String,
        call_span: Span,
        outer_for_call: Vec<RawStackFrame>,
        sub_for_call: Vec<RawStackFrame>,
    ) -> ForwarderStep {
        let mode = match df {
            DataFormatKind::String => ReadMode::WholeText {
                format_name: "string",
                parse_flan: false,
                origin: StreamOrigin::default(),
                collector: None,
                first: true,
                pending_first_bytes: None,
            },
            DataFormatKind::FlanCode => ReadMode::WholeText {
                format_name: DataFormatKind::FlanCode.name(),
                parse_flan: true,
                origin: StreamOrigin::default(),
                collector: None,
                first: true,
                pending_first_bytes: None,
            },
            DataFormatKind::Fval1
            | DataFormatKind::Fvj1
            | DataFormatKind::Json
            | DataFormatKind::Jsonc => ReadMode::WholeValue {
                df,
                origin: StreamOrigin::default(),
                chunks: Vec::new(),
                eof: false,
                piece: STREAM_BLOCK_SIZE,
                pending_first_bytes: None,
            },
            DataFormatKind::Debug => unreachable!(),
        };
        let target = fwd.clone();
        let cont = Box::new(Self {
            caller_vat,
            fwd,
            reader: None,
            method_name,
            call_span,
            outer_for_call,
            sub_for_call,
            mode,
            wait: WaitOp::GetLocationElseDefault,
            release_queue: Vec::new(),
            pending_return: None,
            pending_failure: None,
            after_release: None,
        });
        ForwarderStep::CallForwarder {
            cont,
            target,
            method: "get location",
            args: Vec::new(),
        }
    }

    /// Starts a `FormatReader.read()` operation over a `Forwarder` stream.
    pub(crate) fn start_format_reader_read(
        caller_vat: VatId,
        reader: FormatReaderHandle,
        method_name: Wtf8String,
        call_span: Span,
        outer_for_call: Vec<RawStackFrame>,
        sub_for_call: Vec<RawStackFrame>,
    ) -> ForwarderStep {
        let fwd = reader
            .forwarder_stream()
            .expect("ForwarderReadCont requires Forwarder stream")
            .clone();
        if reader.is_aborted() {
            return ForwarderStep::Fail {
                failure: PendingFailure::Runtime(problem_err(Problem::StreamReadStopped {
                    object_name: fwd.iota_name().and_then(stream_object_name),
                    kind: Wtf8String::from("reader"),
                })),
                method_name,
                call_span,
                outer_for_call,
            };
        }
        let mode = match reader.kind() {
            ReaderKind::Value(df) => ReadMode::SeriesValue {
                df,
                origin: StreamOrigin::default(),
                chunks: Vec::new(),
                eof: false,
                piece: FIRST_PIECE_SIZE,
                raw_at: 0,
                pending_mark: None,
                pending_first_bytes: None,
                parsed_val: None,
                rewind_advance: 0,
            },
            ReaderKind::StringSeparated { newline } => {
                let (owed, after_cr) = reader.separated_state();
                if !owed {
                    return ForwarderStep::Done(None);
                }
                ReadMode::Separated {
                    newline,
                    origin: StreamOrigin::default(),
                    collector: None,
                    piece: FIRST_PIECE_SIZE,
                    first: true,
                    after_cr,
                    active_mark: None,
                    pending_bytes: None,
                    pending_start: 0,
                    pending_result: None,
                    pending_saw_cr: false,
                    pending_consumed: 0,
                }
            }
            ReaderKind::StringTerminated { newline } => ReadMode::Terminated {
                newline,
                origin: StreamOrigin::default(),
                collector: None,
                piece: FIRST_PIECE_SIZE,
                first: true,
                active_mark: None,
                pending_bytes: None,
                pending_result: None,
                pending_consumed: 0,
            },
        };
        let target = fwd.clone();
        let cont = Box::new(Self {
            caller_vat,
            fwd,
            reader: Some(reader),
            method_name,
            call_span,
            outer_for_call,
            sub_for_call,
            mode,
            wait: WaitOp::GetLocationRequired,
            release_queue: Vec::new(),
            pending_return: None,
            pending_failure: None,
            after_release: None,
        });
        ForwarderStep::CallForwarder {
            cont,
            target,
            method: "get location",
            args: Vec::new(),
        }
    }

    /// Traces every GC-managed handle held across in-flight forwarder calls.
    pub(crate) fn trace_gc(&self, marker: &mut GcMarker<'_, '_>) {
        marker.mark_vat_id(self.caller_vat);
        marker.mark_value(&RuntimeValue::Forwarder(self.fwd.clone()));
        if let Some(ref r) = self.reader {
            marker.mark_value(&RuntimeValue::FormatReader(r.clone()));
        }
        for m in &self.release_queue {
            m.trace_gc(marker);
        }
        if let Some(Some(ref v)) = self.pending_return {
            marker.mark_value(v);
        }
        if let Some(ref f) = self.pending_failure {
            f.trace_gc(marker);
        }
        match &self.mode {
            ReadMode::SeriesValue {
                chunks,
                pending_mark,
                ..
            } => {
                for c in chunks {
                    c.mark.trace_gc(marker);
                }
                if let Some(m) = pending_mark {
                    m.trace_gc(marker);
                }
            }
            ReadMode::Separated { active_mark, .. } | ReadMode::Terminated { active_mark, .. } => {
                if let Some(m) = active_mark {
                    m.trace_gc(marker);
                }
            }
            ReadMode::WholeText { .. } | ReadMode::WholeValue { .. } => {}
        }
    }

    fn collect_all_marks_into_queue(&mut self) {
        match &mut self.mode {
            ReadMode::SeriesValue {
                chunks,
                pending_mark,
                ..
            } => {
                if let Some(m) = pending_mark.take() {
                    self.release_queue.push(m);
                }
                for c in std::mem::take(chunks) {
                    self.release_queue.push(c.mark);
                }
            }
            ReadMode::Separated { active_mark, .. } | ReadMode::Terminated { active_mark, .. } => {
                if let Some(m) = active_mark.take() {
                    self.release_queue.push(m);
                }
            }
            ReadMode::WholeText { .. } | ReadMode::WholeValue { .. } => {}
        }
    }

    fn finish_with_failure(self: Box<Self>, failure: PendingFailure) -> ForwarderStep {
        ForwarderStep::Fail {
            failure,
            method_name: self.method_name,
            call_span: self.call_span,
            outer_for_call: self.outer_for_call,
        }
    }

    fn start_release_all(
        mut self: Box<Self>,
        ret: Option<Option<RuntimeValue>>,
        failure: Option<PendingFailure>,
        caller_ended: bool,
    ) -> ForwarderStep {
        self.pending_return = ret;
        if let Some(f) = failure {
            self.pending_failure = Some(f);
        }
        self.collect_all_marks_into_queue();
        self.advance_release_all(caller_ended)
    }

    fn advance_release_all(mut self: Box<Self>, caller_ended: bool) -> ForwarderStep {
        if caller_ended
            || self
                .pending_failure
                .as_ref()
                .is_some_and(PendingFailure::is_vat_ending_or_fatal)
        {
            self.release_queue.clear();
            let f = self
                .pending_failure
                .take()
                .unwrap_or(PendingFailure::EndedVat(None));
            return self.finish_with_failure(f);
        }
        while !self.release_queue.is_empty() {
            let mark = self.release_queue.remove(0);
            match mark {
                PublicMark::Local(m) => m.release(),
                PublicMark::Remote(f) => {
                    self.wait = WaitOp::ReleaseAll;
                    return ForwarderStep::CallForwarder {
                        cont: self,
                        target: f,
                        method: "release",
                        args: Vec::new(),
                    };
                }
            }
        }
        if let Some(f) = self.pending_failure.take() {
            return self.finish_with_failure(f);
        }
        ForwarderStep::Done(self.pending_return.take().unwrap_or(None))
    }

    fn release_single_and_continue(
        mut self: Box<Self>,
        mark: PublicMark,
        after: AfterRelease,
        caller_ended: bool,
        sync_parse_depth: usize,
    ) -> ForwarderStep {
        match mark {
            PublicMark::Local(m) => {
                m.release();
                self.after_release = Some(after);
                self.resume_after_release(caller_ended, sync_parse_depth)
            }
            PublicMark::Remote(f) => {
                self.wait = WaitOp::ReleaseThenContinue;
                self.after_release = Some(after);
                ForwarderStep::CallForwarder {
                    cont: self,
                    target: f,
                    method: "release",
                    args: Vec::new(),
                }
            }
        }
    }

    /// Handles a catchable error or non-local break unwinding into this
    /// continuation.
    pub(crate) fn on_unwind_error(
        mut self: Box<Self>,
        err: Arc<ErrorObject>,
        caller_ended: bool,
        sync_parse_depth: usize,
    ) -> ForwarderStep {
        if self.wait == WaitOp::GetLocationElseDefault && is_lack_of_location(&err) {
            return self.on_origin_ready(StreamOrigin::default(), caller_ended, sync_parse_depth);
        }
        if self.wait == WaitOp::ReleaseAll {
            // Ordinary error during mark release while already failing is dropped;
            // if the read itself succeeded (`pending_failure.is_none()`), record it.
            if self.pending_failure.is_none() {
                self.pending_failure = Some(PendingFailure::Error(err));
            }
            return self.advance_release_all(caller_ended);
        }
        self.start_release_all(None, Some(PendingFailure::Error(err)), caller_ended)
    }

    /// Handles a non-local `Breaker` unwinding into this continuation.
    pub(crate) fn on_unwind_break(
        mut self: Box<Self>,
        id: BreakerId,
        val: Option<RuntimeValue>,
        caller_ended: bool,
    ) -> ForwarderStep {
        if self.wait == WaitOp::ReleaseAll {
            if self.pending_failure.is_none() {
                self.pending_failure = Some(PendingFailure::Break { id, val });
            }
            return self.advance_release_all(caller_ended);
        }
        self.start_release_all(None, Some(PendingFailure::Break { id, val }), caller_ended)
    }

    /// Resumes after a forwarder method call returned normally with `val`.
    pub(crate) fn on_value(
        mut self: Box<Self>,
        val: Option<RuntimeValue>,
        caller_ended: bool,
        sync_parse_depth: usize,
    ) -> ForwarderStep {
        match self.wait {
            WaitOp::GetLocationElseDefault | WaitOp::GetLocationRequired => {
                match validate_location(val.as_ref()) {
                    Ok(origin) => self.on_origin_ready(origin, caller_ended, sync_parse_depth),
                    Err(re) => self.start_release_all(
                        None,
                        Some(PendingFailure::Runtime(re)),
                        caller_ended,
                    ),
                }
            }
            WaitOp::DetectAfterCr => match validate_location(val.as_ref()) {
                Ok(after) => self.on_after_cr_location(after, caller_ended, sync_parse_depth),
                Err(re) => {
                    self.start_release_all(None, Some(PendingFailure::Runtime(re)), caller_ended)
                }
            },
            WaitOp::Mark => match validate_mark(val.as_ref()) {
                Ok(mark) => self.on_mark_ready(mark),
                Err(re) => {
                    self.start_release_all(None, Some(PendingFailure::Runtime(re)), caller_ended)
                }
            },
            WaitOp::ReadSome => {
                let piece = self.current_piece_size();
                match validate_read_some(val.as_ref(), piece) {
                    Ok(bytes_opt) => self.on_read_some(bytes_opt, caller_ended, sync_parse_depth),
                    Err(re) => self.start_release_all(
                        None,
                        Some(PendingFailure::Runtime(re)),
                        caller_ended,
                    ),
                }
            }
            WaitOp::PeekLfMark => match validate_mark(val.as_ref()) {
                Ok(mark) => {
                    if let ReadMode::Terminated { active_mark, .. } = &mut self.mode {
                        *active_mark = Some(mark);
                    }
                    self.wait = WaitOp::PeekLfRead;
                    let target = self.fwd.clone();
                    ForwarderStep::CallForwarder {
                        cont: self,
                        target,
                        method: "readSome",
                        args: vec![RuntimeValue::Data(Value::Int(FabricInt::from(1i64)))],
                    }
                }
                Err(re) => {
                    self.start_release_all(None, Some(PendingFailure::Runtime(re)), caller_ended)
                }
            },
            WaitOp::PeekLfRead => match validate_read_some(val.as_ref(), 1) {
                Ok(Some(next_bytes)) => {
                    if next_bytes[0] == b'\n' {
                        let mark = match &mut self.mode {
                            ReadMode::Terminated {
                                collector,
                                active_mark,
                                ..
                            } => {
                                if let Err(re) =
                                    collector.as_mut().expect("collector").append(&next_bytes)
                                {
                                    return self.start_release_all(
                                        None,
                                        Some(PendingFailure::Runtime(re)),
                                        caller_ended,
                                    );
                                }
                                active_mark.take().expect("peek mark")
                            }
                            _ => unreachable!(),
                        };
                        self.release_single_and_continue(
                            mark,
                            AfterRelease::ReturnString,
                            caller_ended,
                            sync_parse_depth,
                        )
                    } else {
                        let mark = match &self.mode {
                            ReadMode::Terminated { active_mark, .. } => {
                                active_mark.clone().expect("peek mark")
                            }
                            _ => unreachable!(),
                        };
                        match mark {
                            PublicMark::Local(m) => {
                                if let Err(re) = m.rewind() {
                                    return self.start_release_all(
                                        None,
                                        Some(PendingFailure::Runtime(re)),
                                        caller_ended,
                                    );
                                }
                                let active = match &mut self.mode {
                                    ReadMode::Terminated { active_mark, .. } => {
                                        active_mark.take().expect("peek mark")
                                    }
                                    _ => unreachable!(),
                                };
                                self.release_single_and_continue(
                                    active,
                                    AfterRelease::ReturnString,
                                    caller_ended,
                                    sync_parse_depth,
                                )
                            }
                            PublicMark::Remote(f) => {
                                self.wait = WaitOp::PeekLfRewind;
                                ForwarderStep::CallForwarder {
                                    cont: self,
                                    target: f,
                                    method: "rewind",
                                    args: Vec::new(),
                                }
                            }
                        }
                    }
                }
                Ok(None) => {
                    let mark = match &mut self.mode {
                        ReadMode::Terminated { active_mark, .. } => {
                            active_mark.take().expect("peek mark")
                        }
                        _ => unreachable!(),
                    };
                    self.release_single_and_continue(
                        mark,
                        AfterRelease::ReturnString,
                        caller_ended,
                        sync_parse_depth,
                    )
                }
                Err(re) => {
                    self.start_release_all(None, Some(PendingFailure::Runtime(re)), caller_ended)
                }
            },
            WaitOp::PeekLfRewind => {
                let mark = match &mut self.mode {
                    ReadMode::Terminated { active_mark, .. } => {
                        active_mark.take().expect("peek mark")
                    }
                    _ => unreachable!(),
                };
                self.release_single_and_continue(
                    mark,
                    AfterRelease::ReturnString,
                    caller_ended,
                    sync_parse_depth,
                )
            }
            WaitOp::Rewind => {
                let advance = match &self.mode {
                    ReadMode::SeriesValue { rewind_advance, .. } => *rewind_advance,
                    ReadMode::Separated {
                        pending_consumed, ..
                    }
                    | ReadMode::Terminated {
                        pending_consumed, ..
                    } => *pending_consumed,
                    _ => unreachable!(),
                };
                if advance > 0 {
                    self.wait = WaitOp::ReadBytes;
                    let target = self.fwd.clone();
                    ForwarderStep::CallForwarder {
                        cont: self,
                        target,
                        method: "readBytes",
                        args: vec![RuntimeValue::Data(Value::Int(FabricInt::from(
                            advance as i64,
                        )))],
                    }
                } else {
                    self.finish_after_rewind_and_advance(caller_ended)
                }
            }
            WaitOp::ReadBytes => {
                let count = match &self.mode {
                    ReadMode::SeriesValue { rewind_advance, .. } => *rewind_advance,
                    ReadMode::Separated {
                        pending_consumed, ..
                    }
                    | ReadMode::Terminated {
                        pending_consumed, ..
                    } => *pending_consumed,
                    _ => unreachable!(),
                };
                match validate_read_bytes_exact(val.as_ref(), count) {
                    Ok(()) => self.finish_after_rewind_and_advance(caller_ended),
                    Err(re) => self.start_release_all(
                        None,
                        Some(PendingFailure::Runtime(re)),
                        caller_ended,
                    ),
                }
            }
            WaitOp::ReleaseThenContinue => {
                self.resume_after_release(caller_ended, sync_parse_depth)
            }
            WaitOp::ReleaseAll => self.advance_release_all(caller_ended),
        }
    }

    fn current_piece_size(&self) -> usize {
        match &self.mode {
            ReadMode::WholeText { .. } => STREAM_BLOCK_SIZE,
            ReadMode::WholeValue { piece, .. }
            | ReadMode::SeriesValue { piece, .. }
            | ReadMode::Separated { piece, .. }
            | ReadMode::Terminated { piece, .. } => *piece,
        }
    }

    fn on_origin_ready(
        mut self: Box<Self>,
        origin: StreamOrigin,
        caller_ended: bool,
        sync_parse_depth: usize,
    ) -> ForwarderStep {
        let path_owned = self.fwd.iota_name().cloned();
        match &mut self.mode {
            ReadMode::WholeText {
                format_name,
                origin: orig_slot,
                collector,
                ..
            } => {
                *orig_slot = origin;
                *collector = Some(TextCollector::with_format_owned(
                    origin,
                    path_owned,
                    format_name,
                ));
                self.wait = WaitOp::ReadSome;
                let target = self.fwd.clone();
                ForwarderStep::CallForwarder {
                    cont: self,
                    target,
                    method: "readSome",
                    args: vec![RuntimeValue::Data(Value::Int(FabricInt::from(
                        STREAM_BLOCK_SIZE as i64,
                    )))],
                }
            }
            ReadMode::WholeValue {
                origin: orig_slot, ..
            } => {
                *orig_slot = origin;
                self.wait = WaitOp::ReadSome;
                let target = self.fwd.clone();
                ForwarderStep::CallForwarder {
                    cont: self,
                    target,
                    method: "readSome",
                    args: vec![RuntimeValue::Data(Value::Int(FabricInt::from(
                        STREAM_BLOCK_SIZE as i64,
                    )))],
                }
            }
            ReadMode::SeriesValue {
                origin: orig_slot, ..
            } => {
                *orig_slot = origin;
                self.wait = WaitOp::Mark;
                let target = self.fwd.clone();
                ForwarderStep::CallForwarder {
                    cont: self,
                    target,
                    method: "mark",
                    args: Vec::new(),
                }
            }
            ReadMode::Separated {
                origin: orig_slot,
                collector,
                ..
            }
            | ReadMode::Terminated {
                origin: orig_slot,
                collector,
                ..
            } => {
                *orig_slot = origin;
                *collector = Some(TextCollector::with_format_owned(
                    origin, path_owned, "string",
                ));
                let _ = (caller_ended, sync_parse_depth);
                self.wait = WaitOp::Mark;
                let target = self.fwd.clone();
                ForwarderStep::CallForwarder {
                    cont: self,
                    target,
                    method: "mark",
                    args: Vec::new(),
                }
            }
        }
    }

    fn on_mark_ready(mut self: Box<Self>, mark: PublicMark) -> ForwarderStep {
        let piece = match &mut self.mode {
            ReadMode::SeriesValue {
                pending_mark,
                piece,
                ..
            } => {
                *pending_mark = Some(mark);
                *piece
            }
            ReadMode::Separated {
                active_mark, piece, ..
            }
            | ReadMode::Terminated {
                active_mark, piece, ..
            } => {
                *active_mark = Some(mark);
                *piece
            }
            _ => unreachable!(),
        };
        self.wait = WaitOp::ReadSome;
        let target = self.fwd.clone();
        ForwarderStep::CallForwarder {
            cont: self,
            target,
            method: "readSome",
            args: vec![RuntimeValue::Data(Value::Int(FabricInt::from(
                piece as i64,
            )))],
        }
    }

    fn on_read_some(
        mut self: Box<Self>,
        bytes_opt: Option<Vec<u8>>,
        caller_ended: bool,
        sync_parse_depth: usize,
    ) -> ForwarderStep {
        match &mut self.mode {
            ReadMode::WholeText {
                parse_flan,
                origin,
                collector,
                first,
                pending_first_bytes,
                ..
            } => {
                let Some(bytes) = bytes_opt else {
                    let text = match collector.take().expect("collector").finish() {
                        Ok(t) => t,
                        Err(re) => {
                            return self.finish_with_failure(PendingFailure::Runtime(re));
                        }
                    };
                    if *parse_flan {
                        let path = self.fwd.iota_name();
                        let orig = *origin;
                        return match parse_flan_code_text(&text, path, orig) {
                            Ok(val) => ForwarderStep::Done(Some(RuntimeValue::Data(val))),
                            Err(EvalError::Runtime(re)) => {
                                self.finish_with_failure(PendingFailure::Runtime(re))
                            }
                            Err(other) => {
                                self.finish_with_failure(PendingFailure::RootFatal(other))
                            }
                        };
                    }
                    return ForwarderStep::Done(Some(RuntimeValue::Data(Value::String(
                        Wtf8String::from(text),
                    ))));
                };
                if *first {
                    *first = false;
                    if needs_detect_after_cr(*origin, &bytes) {
                        *pending_first_bytes = Some(bytes);
                        self.wait = WaitOp::DetectAfterCr;
                        let target = self.fwd.clone();
                        return ForwarderStep::CallForwarder {
                            cont: self,
                            target,
                            method: "get location",
                            args: Vec::new(),
                        };
                    }
                }
                if let Err(re) = collector.as_mut().expect("collector").append(&bytes) {
                    return self.finish_with_failure(PendingFailure::Runtime(re));
                }
                self.wait = WaitOp::ReadSome;
                let target = self.fwd.clone();
                ForwarderStep::CallForwarder {
                    cont: self,
                    target,
                    method: "readSome",
                    args: vec![RuntimeValue::Data(Value::Int(FabricInt::from(
                        STREAM_BLOCK_SIZE as i64,
                    )))],
                }
            }
            ReadMode::WholeValue {
                origin,
                chunks,
                eof,
                pending_first_bytes,
                ..
            } => {
                let Some(bytes) = bytes_opt else {
                    *eof = true;
                    return self.try_parse_whole_value(caller_ended, sync_parse_depth);
                };
                if chunks.is_empty() && needs_detect_after_cr(*origin, &bytes) {
                    *pending_first_bytes = Some(bytes);
                    self.wait = WaitOp::DetectAfterCr;
                    let target = self.fwd.clone();
                    return ForwarderStep::CallForwarder {
                        cont: self,
                        target,
                        method: "get location",
                        args: Vec::new(),
                    };
                }
                chunks.push(bytes);
                self.try_parse_whole_value(caller_ended, sync_parse_depth)
            }
            ReadMode::SeriesValue {
                origin,
                chunks,
                eof,
                piece,
                raw_at,
                pending_mark,
                pending_first_bytes,
                ..
            } => {
                let mark = pending_mark.take().expect("pending_mark");
                let Some(bytes) = bytes_opt else {
                    if chunks.is_empty() {
                        return self.release_single_and_continue(
                            mark,
                            AfterRelease::ReturnNone,
                            caller_ended,
                            sync_parse_depth,
                        );
                    }
                    *eof = true;
                    return self.release_single_and_continue(
                        mark,
                        AfterRelease::FinishSeriesEof,
                        caller_ended,
                        sync_parse_depth,
                    );
                };
                if chunks.is_empty() && needs_detect_after_cr(*origin, &bytes) {
                    *pending_mark = Some(mark);
                    *pending_first_bytes = Some(bytes);
                    self.wait = WaitOp::DetectAfterCr;
                    let target = self.fwd.clone();
                    return ForwarderStep::CallForwarder {
                        cont: self,
                        target,
                        method: "get location",
                        args: Vec::new(),
                    };
                }
                let raw_start = *raw_at;
                let raw_end = raw_start + bytes.len();
                *raw_at = raw_end;
                *piece = (*piece * 2).min(STREAM_BLOCK_SIZE);
                chunks.push(MarkChunk {
                    mark,
                    bytes,
                    raw_start,
                    raw_end,
                });
                self.try_parse_series_value(caller_ended, sync_parse_depth)
            }
            ReadMode::Separated {
                origin,
                collector,
                piece,
                first,
                after_cr,
                active_mark,
                pending_bytes,
                pending_start,
                ..
            } => {
                let Some(bytes) = bytes_opt else {
                    let mark = active_mark.take().expect("active_mark");
                    if let Some(ref r) = self.reader {
                        r.set_separated_state(false, false);
                    }
                    return self.release_single_and_continue(
                        mark,
                        AfterRelease::ReturnString,
                        caller_ended,
                        sync_parse_depth,
                    );
                };
                *piece = (*piece * 2).min(STREAM_BLOCK_SIZE);
                let mut start = 0usize;
                if *after_cr {
                    *after_cr = false;
                    if let Some(ref r) = self.reader {
                        r.set_separated_state(true, false);
                    }
                    if bytes[0] == b'\n' {
                        start = 1;
                        collector.as_mut().expect("collector").skip_byte();
                        if bytes.len() == 1 {
                            *first = false;
                            let mark = active_mark.take().expect("active_mark");
                            return self.release_single_and_continue(
                                mark,
                                AfterRelease::ContinueLoop,
                                caller_ended,
                                sync_parse_depth,
                            );
                        }
                    }
                }
                if *first {
                    *first = false;
                    if start == 0 && needs_detect_after_cr(*origin, &bytes) {
                        *pending_bytes = Some(bytes);
                        *pending_start = start;
                        self.wait = WaitOp::DetectAfterCr;
                        let target = self.fwd.clone();
                        return ForwarderStep::CallForwarder {
                            cont: self,
                            target,
                            method: "get location",
                            args: Vec::new(),
                        };
                    }
                }
                self.process_separated_bytes(bytes, start, caller_ended, sync_parse_depth)
            }
            ReadMode::Terminated {
                origin,
                collector,
                piece,
                first,
                active_mark,
                pending_bytes,
                ..
            } => {
                let Some(bytes) = bytes_opt else {
                    let mark = active_mark.take().expect("active_mark");
                    let has_content = collector.as_ref().expect("collector").has_content();
                    let after = if has_content {
                        AfterRelease::ReturnString
                    } else {
                        AfterRelease::ReturnNone
                    };
                    return self.release_single_and_continue(
                        mark,
                        after,
                        caller_ended,
                        sync_parse_depth,
                    );
                };
                *piece = (*piece * 2).min(STREAM_BLOCK_SIZE);
                if *first {
                    *first = false;
                    if needs_detect_after_cr(*origin, &bytes) {
                        *pending_bytes = Some(bytes);
                        self.wait = WaitOp::DetectAfterCr;
                        let target = self.fwd.clone();
                        return ForwarderStep::CallForwarder {
                            cont: self,
                            target,
                            method: "get location",
                            args: Vec::new(),
                        };
                    }
                }
                self.process_terminated_bytes(bytes, caller_ended, sync_parse_depth)
            }
        }
    }

    fn on_after_cr_location(
        mut self: Box<Self>,
        after: StreamOrigin,
        caller_ended: bool,
        sync_parse_depth: usize,
    ) -> ForwarderStep {
        match &mut self.mode {
            ReadMode::WholeText {
                origin,
                collector,
                pending_first_bytes,
                ..
            } => {
                let bytes = pending_first_bytes.take().expect("pending_first_bytes");
                if compute_after_cr(*origin, after, &bytes) {
                    origin.after_cr = true;
                    collector.as_mut().expect("collector").set_after_cr();
                }
                if let Err(re) = collector.as_mut().expect("collector").append(&bytes) {
                    return self.finish_with_failure(PendingFailure::Runtime(re));
                }
                self.wait = WaitOp::ReadSome;
                let target = self.fwd.clone();
                ForwarderStep::CallForwarder {
                    cont: self,
                    target,
                    method: "readSome",
                    args: vec![RuntimeValue::Data(Value::Int(FabricInt::from(
                        STREAM_BLOCK_SIZE as i64,
                    )))],
                }
            }
            ReadMode::WholeValue {
                origin,
                chunks,
                pending_first_bytes,
                ..
            } => {
                let bytes = pending_first_bytes.take().expect("pending_first_bytes");
                origin.after_cr = compute_after_cr(*origin, after, &bytes);
                chunks.push(bytes);
                self.try_parse_whole_value(caller_ended, sync_parse_depth)
            }
            ReadMode::SeriesValue {
                origin,
                chunks,
                piece,
                raw_at,
                pending_mark,
                pending_first_bytes,
                ..
            } => {
                let mark = pending_mark.take().expect("pending_mark");
                let bytes = pending_first_bytes.take().expect("pending_first_bytes");
                origin.after_cr = compute_after_cr(*origin, after, &bytes);
                let raw_start = *raw_at;
                let raw_end = raw_start + bytes.len();
                *raw_at = raw_end;
                *piece = (*piece * 2).min(STREAM_BLOCK_SIZE);
                chunks.push(MarkChunk {
                    mark,
                    bytes,
                    raw_start,
                    raw_end,
                });
                self.try_parse_series_value(caller_ended, sync_parse_depth)
            }
            ReadMode::Separated {
                origin,
                collector,
                pending_bytes,
                pending_start,
                ..
            } => {
                let bytes = pending_bytes.take().expect("pending_bytes");
                let start = *pending_start;
                if compute_after_cr(*origin, after, &bytes) {
                    collector.as_mut().expect("collector").set_after_cr();
                }
                self.process_separated_bytes(bytes, start, caller_ended, sync_parse_depth)
            }
            ReadMode::Terminated {
                origin,
                collector,
                pending_bytes,
                ..
            } => {
                let bytes = pending_bytes.take().expect("pending_bytes");
                if compute_after_cr(*origin, after, &bytes) {
                    collector.as_mut().expect("collector").set_after_cr();
                }
                self.process_terminated_bytes(bytes, caller_ended, sync_parse_depth)
            }
        }
    }

    fn process_separated_bytes(
        mut self: Box<Self>,
        bytes: Vec<u8>,
        start: usize,
        caller_ended: bool,
        sync_parse_depth: usize,
    ) -> ForwarderStep {
        let ReadMode::Separated {
            newline,
            collector,
            active_mark,
            pending_result,
            pending_saw_cr,
            pending_consumed,
            ..
        } = &mut self.mode
        else {
            unreachable!();
        };
        let search = &bytes[start..];
        let Some(rel_at) = index_of_break(search, *newline) else {
            if let Err(re) = collector.as_mut().expect("collector").append(search) {
                return self.start_release_all(
                    None,
                    Some(PendingFailure::Runtime(re)),
                    caller_ended,
                );
            }
            let mark = active_mark.take().expect("active_mark");
            return self.release_single_and_continue(
                mark,
                AfterRelease::ContinueLoop,
                caller_ended,
                sync_parse_depth,
            );
        };
        let at = start + rel_at;
        let consumed = at + 1;
        let saw_cr = *newline && bytes[at] == b'\r';
        if let Err(re) = collector
            .as_mut()
            .expect("collector")
            .append(&bytes[start..at])
        {
            return self.start_release_all(None, Some(PendingFailure::Runtime(re)), caller_ended);
        }
        let result = match collector.take().expect("collector").finish() {
            Ok(s) => s,
            Err(re) => {
                return self.start_release_all(
                    None,
                    Some(PendingFailure::Runtime(re)),
                    caller_ended,
                );
            }
        };
        *pending_result = Some(result);
        *pending_saw_cr = saw_cr;
        *pending_consumed = consumed;

        if consumed < bytes.len() {
            let mark = active_mark.clone().expect("active_mark");
            return self.start_rewind(mark, caller_ended);
        }
        self.finish_after_rewind_and_advance(caller_ended)
    }

    fn process_terminated_bytes(
        mut self: Box<Self>,
        bytes: Vec<u8>,
        caller_ended: bool,
        sync_parse_depth: usize,
    ) -> ForwarderStep {
        let ReadMode::Terminated {
            newline,
            collector,
            active_mark,
            pending_result,
            pending_consumed,
            ..
        } = &mut self.mode
        else {
            unreachable!();
        };
        let Some(at) = index_of_break(&bytes, *newline) else {
            if let Err(re) = collector.as_mut().expect("collector").append(&bytes) {
                return self.start_release_all(
                    None,
                    Some(PendingFailure::Runtime(re)),
                    caller_ended,
                );
            }
            let mark = active_mark.take().expect("active_mark");
            return self.release_single_and_continue(
                mark,
                AfterRelease::ContinueLoop,
                caller_ended,
                sync_parse_depth,
            );
        };
        let is_cr = *newline && bytes[at] == b'\r';
        if is_cr && at + 1 == bytes.len() {
            if let Err(re) = collector.as_mut().expect("collector").append(&bytes) {
                return self.start_release_all(
                    None,
                    Some(PendingFailure::Runtime(re)),
                    caller_ended,
                );
            }
            let mark = active_mark.take().expect("active_mark");
            return self.release_single_and_continue(
                mark,
                AfterRelease::PeekLf,
                caller_ended,
                sync_parse_depth,
            );
        }
        let is_pair = is_cr && bytes[at + 1] == b'\n';
        let consumed = at + if is_pair { 2 } else { 1 };
        if let Err(re) = collector
            .as_mut()
            .expect("collector")
            .append(&bytes[..consumed])
        {
            return self.start_release_all(None, Some(PendingFailure::Runtime(re)), caller_ended);
        }
        let result = match collector.take().expect("collector").finish() {
            Ok(s) => s,
            Err(re) => {
                return self.start_release_all(
                    None,
                    Some(PendingFailure::Runtime(re)),
                    caller_ended,
                );
            }
        };
        *pending_result = Some(result);
        *pending_consumed = consumed;

        if consumed < bytes.len() {
            let mark = active_mark.clone().expect("active_mark");
            return self.start_rewind(mark, caller_ended);
        }
        self.finish_after_rewind_and_advance(caller_ended)
    }

    fn start_rewind(mut self: Box<Self>, mark: PublicMark, caller_ended: bool) -> ForwarderStep {
        match mark {
            PublicMark::Local(m) => {
                if let Err(re) = m.rewind() {
                    return self.start_release_all(
                        None,
                        Some(PendingFailure::Runtime(re)),
                        caller_ended,
                    );
                }
                self.wait = WaitOp::Rewind;
                self.on_value(None, caller_ended, MAX_SYNC_VALUE_PARSE_DEPTH)
            }
            PublicMark::Remote(f) => {
                self.wait = WaitOp::Rewind;
                ForwarderStep::CallForwarder {
                    cont: self,
                    target: f,
                    method: "rewind",
                    args: Vec::new(),
                }
            }
        }
    }

    fn finish_after_rewind_and_advance(mut self: Box<Self>, caller_ended: bool) -> ForwarderStep {
        let ret = match &mut self.mode {
            ReadMode::SeriesValue { parsed_val, .. } => parsed_val.take().map(RuntimeValue::Data),
            ReadMode::Separated {
                pending_result,
                pending_saw_cr,
                ..
            } => {
                let s = pending_result.take().expect("pending_result");
                let saw_cr = *pending_saw_cr;
                if let Some(ref r) = self.reader {
                    r.set_separated_state(true, saw_cr);
                }
                Some(RuntimeValue::Data(Value::String(Wtf8String::from(s))))
            }
            ReadMode::Terminated { pending_result, .. } => {
                let s = pending_result.take().expect("pending_result");
                Some(RuntimeValue::Data(Value::String(Wtf8String::from(s))))
            }
            _ => unreachable!(),
        };
        self.start_release_all(Some(ret), None, caller_ended)
    }

    fn resume_after_release(
        mut self: Box<Self>,
        caller_ended: bool,
        sync_parse_depth: usize,
    ) -> ForwarderStep {
        match self.after_release.take().expect("after_release") {
            AfterRelease::ContinueLoop => {
                self.wait = WaitOp::Mark;
                let target = self.fwd.clone();
                ForwarderStep::CallForwarder {
                    cont: self,
                    target,
                    method: "mark",
                    args: Vec::new(),
                }
            }
            AfterRelease::ReturnNone => ForwarderStep::Done(None),
            AfterRelease::ReturnString => {
                let collector = match &mut self.mode {
                    ReadMode::Separated { collector, .. }
                    | ReadMode::Terminated { collector, .. } => {
                        collector.take().expect("collector")
                    }
                    _ => unreachable!(),
                };
                match collector.finish() {
                    Ok(s) => ForwarderStep::Done(Some(RuntimeValue::Data(Value::String(
                        Wtf8String::from(s),
                    )))),
                    Err(re) => self.finish_with_failure(PendingFailure::Runtime(re)),
                }
            }
            AfterRelease::PeekLf => {
                self.wait = WaitOp::PeekLfMark;
                let target = self.fwd.clone();
                ForwarderStep::CallForwarder {
                    cont: self,
                    target,
                    method: "mark",
                    args: Vec::new(),
                }
            }
            AfterRelease::FinishSeriesEof => {
                self.try_parse_series_value(caller_ended, sync_parse_depth)
            }
        }
    }

    fn try_parse_whole_value(
        mut self: Box<Self>,
        caller_ended: bool,
        sync_parse_depth: usize,
    ) -> ForwarderStep {
        let (df, origin, eof, chunks_len) = match &self.mode {
            ReadMode::WholeValue {
                df,
                origin,
                chunks,
                eof,
                ..
            } => (*df, *origin, *eof, chunks.len()),
            _ => unreachable!(),
        };
        let (parse_res, need_more) = {
            let ReadMode::WholeValue { chunks, .. } = &self.mode else {
                unreachable!();
            };
            let mut src = BufferedChunkSource {
                chunks,
                idx: 0,
                eof,
                need_more: None,
            };
            let res = match df {
                DataFormatKind::Fval1 => parse_one_from_stream(&mut src, None, origin),
                DataFormatKind::Json => parse_json_one_from_stream(&mut src, origin, false),
                DataFormatKind::Jsonc => parse_json_one_from_stream(&mut src, origin, true),
                DataFormatKind::Fvj1 => parse_fvj1_one_from_stream(&mut src, origin),
                _ => unreachable!(),
            };
            (res, src.need_more)
        };
        if let Some(_want) = need_more {
            if chunks_len >= 1 && sync_parse_depth < MAX_SYNC_VALUE_PARSE_DEPTH {
                return ForwarderStep::ParseValueMultiChunk { cont: self };
            }
            self.wait = WaitOp::ReadSome;
            let target = self.fwd.clone();
            return ForwarderStep::CallForwarder {
                cont: self,
                target,
                method: "readSome",
                args: vec![RuntimeValue::Data(Value::Int(FabricInt::from(
                    STREAM_BLOCK_SIZE as i64,
                )))],
            };
        }
        let _ = caller_ended;
        match parse_res {
            Ok(val) => ForwarderStep::Done(Some(RuntimeValue::Data(val))),
            Err(e) => {
                let re = map_stream_parse_error(e, df.name(), self.fwd.iota_name());
                self.finish_with_failure(PendingFailure::Runtime(re))
            }
        }
    }

    fn try_parse_series_value(
        mut self: Box<Self>,
        caller_ended: bool,
        sync_parse_depth: usize,
    ) -> ForwarderStep {
        let (df, origin, eof, chunks_len) = match &self.mode {
            ReadMode::SeriesValue {
                df,
                origin,
                chunks,
                eof,
                ..
            } => (*df, *origin, *eof, chunks.len()),
            _ => unreachable!(),
        };
        let (parse_res, need_more) = {
            let ReadMode::SeriesValue { chunks, .. } = &self.mode else {
                unreachable!();
            };
            let mut src = BufferedSeriesSource {
                chunks,
                idx: 0,
                eof,
                need_more: None,
            };
            let res = match df {
                DataFormatKind::Fval1 => parse_next_from_stream(&mut src, None, origin),
                DataFormatKind::Json => parse_json_next_from_stream(&mut src, origin, false),
                DataFormatKind::Jsonc => parse_json_next_from_stream(&mut src, origin, true),
                DataFormatKind::Fvj1 => parse_fvj1_next_from_stream(&mut src, origin),
                _ => unreachable!(),
            };
            (res, src.need_more)
        };
        if let Some(_want) = need_more {
            if chunks_len >= 1 && sync_parse_depth < MAX_SYNC_VALUE_PARSE_DEPTH {
                return ForwarderStep::ParseValueMultiChunk { cont: self };
            }
            self.wait = WaitOp::Mark;
            let target = self.fwd.clone();
            return ForwarderStep::CallForwarder {
                cont: self,
                target,
                method: "mark",
                args: Vec::new(),
            };
        }
        match parse_res {
            Ok((val, consumed_bytes)) => {
                self.finish_series_parse(val, consumed_bytes, caller_ended)
            }
            Err(e) => {
                let re = map_stream_parse_error(e, df.name(), self.fwd.iota_name());
                self.start_release_all(None, Some(PendingFailure::Runtime(re)), caller_ended)
            }
        }
    }

    fn finish_series_parse(
        mut self: Box<Self>,
        val: Option<Value>,
        consumed_bytes: usize,
        caller_ended: bool,
    ) -> ForwarderStep {
        let ReadMode::SeriesValue {
            chunks,
            parsed_val,
            rewind_advance,
            ..
        } = &mut self.mode
        else {
            unreachable!();
        };
        *parsed_val = val;
        if let Some(last_chunk) = chunks.last()
            && consumed_bytes < last_chunk.raw_end
        {
            let mut target_idx = 0usize;
            for (i, c) in chunks.iter().enumerate().rev() {
                if c.raw_start <= consumed_bytes {
                    target_idx = i;
                    break;
                }
            }
            *rewind_advance = consumed_bytes - chunks[target_idx].raw_start;
            let target_mark = chunks[target_idx].mark.clone();
            return self.start_rewind(target_mark, caller_ended);
        }
        self.finish_after_rewind_and_advance(caller_ended)
    }

    /// Executes a multi-chunk value parse linearly via [`ForwarderHost`] (only
    /// invoked when `sync_parse_depth < MAX_SYNC_VALUE_PARSE_DEPTH`).
    pub(crate) fn run_sync_multi_chunk_parse(
        mut self: Box<Self>,
        host: &mut dyn ForwarderHost,
    ) -> ForwarderStep {
        let roots_base = host.roots_len();
        host.push_root(RuntimeValue::Forwarder(self.fwd.clone()));
        if let Some(ref r) = self.reader {
            host.push_root(RuntimeValue::FormatReader(r.clone()));
        }

        match &mut self.mode {
            ReadMode::WholeValue {
                df, origin, chunks, ..
            } => {
                let df = *df;
                let origin = *origin;
                let pre_chunks = std::mem::take(chunks);
                let mut src = SyncWholeChunkSource {
                    host,
                    fwd: &self.fwd,
                    pre_chunks,
                    pre_idx: 0,
                    err: None,
                };
                let parse_res = match df {
                    DataFormatKind::Fval1 => parse_one_from_stream(&mut src, None, origin),
                    DataFormatKind::Json => parse_json_one_from_stream(&mut src, origin, false),
                    DataFormatKind::Jsonc => parse_json_one_from_stream(&mut src, origin, true),
                    DataFormatKind::Fvj1 => parse_fvj1_one_from_stream(&mut src, origin),
                    _ => unreachable!(),
                };
                let src_err = src.err.take();
                host.truncate_roots(roots_base);
                if let Some(f) = src_err {
                    self.finish_with_failure(f)
                } else {
                    match parse_res {
                        Ok(val) => ForwarderStep::Done(Some(RuntimeValue::Data(val))),
                        Err(e) => {
                            let re = map_stream_parse_error(e, df.name(), self.fwd.iota_name());
                            self.finish_with_failure(PendingFailure::Runtime(re))
                        }
                    }
                }
            }
            ReadMode::SeriesValue {
                df,
                origin,
                chunks,
                raw_at,
                ..
            } => {
                let df = *df;
                let origin = *origin;
                let existing = std::mem::take(chunks);
                for c in &existing {
                    host.push_root(c.mark.to_runtime_value());
                }
                let mut src = SyncSeriesChunkSource {
                    host,
                    fwd: &self.fwd,
                    pre_len: existing.len(),
                    pre_idx: 0,
                    chunks: existing,
                    raw_at: *raw_at,
                    err: None,
                };
                let parse_res = match df {
                    DataFormatKind::Fval1 => parse_next_from_stream(&mut src, None, origin),
                    DataFormatKind::Json => parse_json_next_from_stream(&mut src, origin, false),
                    DataFormatKind::Jsonc => parse_json_next_from_stream(&mut src, origin, true),
                    DataFormatKind::Fvj1 => parse_fvj1_next_from_stream(&mut src, origin),
                    _ => unreachable!(),
                };
                let src_err = src.err.take();
                let new_chunks = src.chunks;
                let new_raw_at = src.raw_at;
                let caller_ended = host.is_caller_ended();
                host.truncate_roots(roots_base);
                if let ReadMode::SeriesValue {
                    chunks: slot,
                    raw_at: raw_slot,
                    ..
                } = &mut self.mode
                {
                    *slot = new_chunks;
                    *raw_slot = new_raw_at;
                }
                if let Some(f) = src_err {
                    self.start_release_all(None, Some(f), caller_ended)
                } else {
                    match parse_res {
                        Ok((val, consumed_bytes)) => {
                            self.finish_series_parse(val, consumed_bytes, caller_ended)
                        }
                        Err(e) => {
                            let re = map_stream_parse_error(e, df.name(), self.fwd.iota_name());
                            self.start_release_all(
                                None,
                                Some(PendingFailure::Runtime(re)),
                                caller_ended,
                            )
                        }
                    }
                }
            }
            _ => unreachable!("ParseValueMultiChunk only for WholeValue / SeriesValue"),
        }
    }
}

struct SyncWholeChunkSource<'a> {
    host: &'a mut dyn ForwarderHost,
    fwd: &'a ForwarderHandle,
    pre_chunks: Vec<Vec<u8>>,
    pre_idx: usize,
    err: Option<PendingFailure>,
}

impl ByteChunkSource for SyncWholeChunkSource<'_> {
    fn next_chunk(
        &mut self,
        _offset: usize,
        _max_bytes: usize,
    ) -> Result<Option<Vec<u8>>, RuntimeError> {
        if self.pre_idx < self.pre_chunks.len() {
            let b = std::mem::take(&mut self.pre_chunks[self.pre_idx]);
            self.pre_idx += 1;
            return Ok(Some(b));
        }
        let arg = RuntimeValue::Data(Value::Int(FabricInt::from(STREAM_BLOCK_SIZE as i64)));
        match self
            .host
            .call_forwarder(self.fwd.clone(), "readSome", vec![arg])
        {
            SubcallOutcome::Value(v) => match validate_read_some(v.as_ref(), STREAM_BLOCK_SIZE) {
                Ok(opt) => Ok(opt),
                Err(re) => {
                    self.err = Some(PendingFailure::Runtime(re));
                    Err(need_more_sentinel())
                }
            },
            SubcallOutcome::Error(e) => {
                self.err = Some(PendingFailure::Error(e));
                Err(need_more_sentinel())
            }
            SubcallOutcome::Break { id, val } => {
                self.err = Some(PendingFailure::Break { id, val });
                Err(need_more_sentinel())
            }
            SubcallOutcome::EndedVat(e) => {
                self.err = Some(PendingFailure::EndedVat(e));
                Err(need_more_sentinel())
            }
            SubcallOutcome::RootFatal(e) => {
                self.err = Some(PendingFailure::RootFatal(e));
                Err(need_more_sentinel())
            }
        }
    }
}

struct SyncSeriesChunkSource<'a> {
    host: &'a mut dyn ForwarderHost,
    fwd: &'a ForwarderHandle,
    pre_len: usize,
    pre_idx: usize,
    chunks: Vec<MarkChunk>,
    raw_at: usize,
    err: Option<PendingFailure>,
}

impl ByteChunkSource for SyncSeriesChunkSource<'_> {
    fn next_chunk(
        &mut self,
        _offset: usize,
        max_bytes: usize,
    ) -> Result<Option<Vec<u8>>, RuntimeError> {
        if self.pre_idx < self.pre_len {
            let b = self.chunks[self.pre_idx].bytes.clone();
            self.pre_idx += 1;
            return Ok(Some(b));
        }
        let mark = match self
            .host
            .call_forwarder(self.fwd.clone(), "mark", Vec::new())
        {
            SubcallOutcome::Value(v) => match validate_mark(v.as_ref()) {
                Ok(m) => m,
                Err(re) => {
                    self.err = Some(PendingFailure::Runtime(re));
                    return Err(need_more_sentinel());
                }
            },
            SubcallOutcome::Error(e) => {
                self.err = Some(PendingFailure::Error(e));
                return Err(need_more_sentinel());
            }
            SubcallOutcome::Break { id, val } => {
                self.err = Some(PendingFailure::Break { id, val });
                return Err(need_more_sentinel());
            }
            SubcallOutcome::EndedVat(e) => {
                self.err = Some(PendingFailure::EndedVat(e));
                return Err(need_more_sentinel());
            }
            SubcallOutcome::RootFatal(e) => {
                self.err = Some(PendingFailure::RootFatal(e));
                return Err(need_more_sentinel());
            }
        };
        self.host.push_root(mark.to_runtime_value());

        let arg = RuntimeValue::Data(Value::Int(FabricInt::from(max_bytes as i64)));
        let bytes_opt = match self
            .host
            .call_forwarder(self.fwd.clone(), "readSome", vec![arg])
        {
            SubcallOutcome::Value(v) => match validate_read_some(v.as_ref(), max_bytes) {
                Ok(opt) => opt,
                Err(re) => {
                    self.chunks.push(MarkChunk {
                        mark,
                        bytes: Vec::new(),
                        raw_start: self.raw_at,
                        raw_end: self.raw_at,
                    });
                    self.err = Some(PendingFailure::Runtime(re));
                    return Err(need_more_sentinel());
                }
            },
            SubcallOutcome::Error(e) => {
                self.chunks.push(MarkChunk {
                    mark,
                    bytes: Vec::new(),
                    raw_start: self.raw_at,
                    raw_end: self.raw_at,
                });
                self.err = Some(PendingFailure::Error(e));
                return Err(need_more_sentinel());
            }
            SubcallOutcome::Break { id, val } => {
                self.chunks.push(MarkChunk {
                    mark,
                    bytes: Vec::new(),
                    raw_start: self.raw_at,
                    raw_end: self.raw_at,
                });
                self.err = Some(PendingFailure::Break { id, val });
                return Err(need_more_sentinel());
            }
            SubcallOutcome::EndedVat(e) => {
                self.chunks.push(MarkChunk {
                    mark,
                    bytes: Vec::new(),
                    raw_start: self.raw_at,
                    raw_end: self.raw_at,
                });
                self.err = Some(PendingFailure::EndedVat(e));
                return Err(need_more_sentinel());
            }
            SubcallOutcome::RootFatal(e) => {
                self.chunks.push(MarkChunk {
                    mark,
                    bytes: Vec::new(),
                    raw_start: self.raw_at,
                    raw_end: self.raw_at,
                });
                self.err = Some(PendingFailure::RootFatal(e));
                return Err(need_more_sentinel());
            }
        };

        let Some(bytes) = bytes_opt else {
            // Release EOF mark immediately (or via chunks queue on cleanup).
            if let PublicMark::Local(m) = mark {
                m.release();
            } else if let PublicMark::Remote(f) = mark {
                match self.host.call_forwarder(f, "release", Vec::new()) {
                    SubcallOutcome::Value(_) => {}
                    SubcallOutcome::Error(e) => {
                        self.err = Some(PendingFailure::Error(e));
                        return Err(need_more_sentinel());
                    }
                    SubcallOutcome::Break { id, val } => {
                        self.err = Some(PendingFailure::Break { id, val });
                        return Err(need_more_sentinel());
                    }
                    SubcallOutcome::EndedVat(e) => {
                        self.err = Some(PendingFailure::EndedVat(e));
                        return Err(need_more_sentinel());
                    }
                    SubcallOutcome::RootFatal(e) => {
                        self.err = Some(PendingFailure::RootFatal(e));
                        return Err(need_more_sentinel());
                    }
                }
            }
            return Ok(None);
        };

        let raw_start = self.raw_at;
        let raw_end = raw_start + bytes.len();
        self.raw_at = raw_end;
        self.chunks.push(MarkChunk {
            mark,
            bytes: Vec::new(),
            raw_start,
            raw_end,
        });
        Ok(Some(bytes))
    }
}
