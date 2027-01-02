//! Unified host standard-stream policy (`stdout` and `stderr`), based on the
//! JS implementation's `StandardStreams` (`src/flan-js/cli-common/export/StandardStreams.js`)
//! and `OutputBuffer`.
//!
//! * In batch mode, `stdout` text writes are held back in a batch buffer and
//!   flushed before any `stderr` write, before any `writeBytes` call, when the
//!   batch buffer fills, and at the end of the run.
//! * A write or flush that finds the reader of `stdout` or `stderr` gone
//!   (`EPIPE`) delivers any write waiting on the other healthy stream first,
//!   then ends the run quietly with exit status `141` (`READER_GONE_STATUS`).
//! * Any other write or flush failure surfaces as `StreamWriteError::Failed`,
//!   which becomes catchable `core.problem.IoFailed@1` at a call, or
//!   an unlocated error message on `stderr` with exit status `1` if found at
//!   end-of-run flush.

use std::fs::{File, OpenOptions};
use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use flan::exec::{
    ByteSource, CallId, CloseError, FileKind, FileOpenError, FileOpener, HeldOutput, IoTarget,
    StreamReadError, StreamWriteError, StreamWriter, current_call, io_error_to_stream_error,
    io_failure_message, note_output, note_output_of_call_from, running_call_of,
};
use flan::tty::{Palette, RenderWidth, Rgb, StreamFacts, StreamStyles};
use flan::util::FlanString;

use crate::errno::path_to_os;
use crate::limited_files::{LimitedFiles, kind_at};

/// Shared per-stream default style provider backed by a [`StreamStyles`] mutex.
pub trait StyleProvider: Send + Sync {
    /// Resolves both stdout and stderr styles up front (before raw mode / banner).
    fn warm(&self);

    /// Returns resolved `(Option<Palette>, RenderWidth)` for `stdout`.
    fn stdout_style(&self) -> (Option<Palette>, RenderWidth);

    /// Resolves stream default `(Option<Palette>, RenderWidth)` for a program write.
    fn defaults_for(
        &self,
        is_stdout: bool,
        explicit_palette: bool,
        explicit_width: Option<RenderWidth>,
    ) -> (Option<Palette>, RenderWidth);
}

impl<Q: FnMut() -> Option<Rgb> + Send> StyleProvider for Mutex<StreamStyles<Q>> {
    fn warm(&self) {
        self.lock().expect("styles mutex not poisoned").warm();
    }

    fn stdout_style(&self) -> (Option<Palette>, RenderWidth) {
        self.lock()
            .expect("styles mutex not poisoned")
            .stdout_style()
    }

    fn defaults_for(
        &self,
        is_stdout: bool,
        explicit_palette: bool,
        explicit_width: Option<RenderWidth>,
    ) -> (Option<Palette>, RenderWidth) {
        self.lock()
            .expect("styles mutex not poisoned")
            .defaults_for(is_stdout, explicit_palette, explicit_width)
    }
}

#[cfg(not(unix))]
use std::io::Write;

/// Exit status when the reader of `stdout` or `stderr` goes away (`128 + 13`).
pub const READER_GONE_STATUS: u8 = 141;

/// Exit status when an end-of-run write or flush fails.
pub const WRITE_FAILED_STATUS: u8 = 1;

/// Exit status when something couldn't be closed, which no call of the program's told it of.
pub const CLOSE_FAILED_STATUS: u8 = 1;

/// Batch buffer size for held-back output text in batch mode (64 KiB).
pub const STDOUT_BATCH_LIMIT: usize = 65_536;

/// Shared flag tracking whether the current interactive session entry wrote
/// output whose last byte was not `\n` (`FlanRepl.#wrotePartialLine`).
#[derive(Clone, Default)]
pub struct PartialLineFlag(Arc<AtomicBool>);

impl PartialLineFlag {
    /// Clears the partial-line flag.
    pub fn reset(&self) {
        self.0.store(false, Ordering::SeqCst);
    }

    /// Returns `true` if the last non-empty write did not end with `\n`.
    pub fn is_partial(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }

    /// Updates the flag from a chunk of bytes written to the session output.
    pub fn note_bytes(&self, bytes: &[u8]) {
        if !bytes.is_empty() {
            self.0.store(!bytes.ends_with(b"\n"), Ordering::SeqCst);
        }
    }
}

/// Low-level synchronous descriptor write abstraction so `StandardStreams` can
/// write directly to Unix fds 1 and 2 in production and to mock sinks in tests.
pub trait RawFdIo: Send {
    /// Writes all `bytes` to `fd` (`1` for stdout, `2` for stderr).
    fn write_fd(&mut self, fd: i32, bytes: &[u8]) -> Result<(), StreamWriteError>;

    /// Writes `bytes` to `fd`, stopping early with [`StreamWriteError::Interrupted`]
    /// if an interrupt arrives during an interactive evaluation or result print.
    /// Returns the number of bytes actually written before stopping on error.
    fn write_fd_interruptible(
        &mut self,
        fd: i32,
        bytes: &[u8],
    ) -> Result<(), (usize, StreamWriteError)> {
        self.write_fd(fd, bytes).map_err(|e| (0, e))
    }

    /// Closes `fd`, as the last thing the process does with it. By default, it does nothing.
    fn close_fd(&mut self, _fd: i32) -> Result<(), CloseError> {
        Ok(())
    }
}

/// Production host I/O writing directly to OS file descriptors 1 and 2 so
/// `EBADF` and `EPIPE` are never swallowed or turned into panics by Rust's
/// `std::io::stdout` / `eprintln!`.
pub struct ProcessFdIo;

impl RawFdIo for ProcessFdIo {
    fn write_fd(&mut self, fd: i32, bytes: &[u8]) -> Result<(), StreamWriteError> {
        #[cfg(unix)]
        {
            write_all_unix_fd(fd, bytes)
        }
        #[cfg(not(unix))]
        {
            let res = if fd == 1 {
                let mut out = std::io::stdout().lock();
                out.write_all(bytes).and_then(|()| out.flush())
            } else {
                let mut err = std::io::stderr().lock();
                err.write_all(bytes).and_then(|()| err.flush())
            };
            res.map_err(io_error_to_stream_error)
        }
    }

    fn write_fd_interruptible(
        &mut self,
        fd: i32,
        bytes: &[u8],
    ) -> Result<(), (usize, StreamWriteError)> {
        #[cfg(unix)]
        {
            write_all_unix_fd_interruptible(fd, bytes)
        }
        #[cfg(not(unix))]
        {
            self.write_fd(fd, bytes).map_err(|e| (0, e))
        }
    }

    #[cfg(unix)]
    fn close_fd(&mut self, fd: i32) -> Result<(), CloseError> {
        // SAFETY: nothing is written to the descriptor after this.
        if unsafe { libc::close(fd) } == 0 {
            return Ok(());
        }
        result_of_close(&io::Error::last_os_error())
    }
}

#[cfg(unix)]
fn write_all_unix_fd(fd: i32, mut bytes: &[u8]) -> Result<(), StreamWriteError> {
    while !bytes.is_empty() {
        // SAFETY: `bytes.as_ptr()` is valid for `bytes.len()` bytes; `libc::write`
        // writes up to that many bytes to `fd`.
        let n = unsafe { libc::write(fd, bytes.as_ptr().cast(), bytes.len()) };
        if n > 0 {
            bytes = &bytes[n as usize..];
            continue;
        }
        if n == 0 {
            return Err(StreamWriteError::failed("EIO"));
        }
        let err = std::io::Error::last_os_error();
        if err.kind() == std::io::ErrorKind::Interrupted {
            continue;
        }
        if err.kind() == std::io::ErrorKind::WouldBlock {
            std::thread::sleep(std::time::Duration::from_millis(1));
            continue;
        }
        return Err(io_error_to_stream_error(err));
    }
    Ok(())
}

#[cfg(unix)]
fn write_all_unix_fd_interruptible(fd: i32, bytes: &[u8]) -> Result<(), (usize, StreamWriteError)> {
    let mut written = 0usize;
    while written < bytes.len() {
        if crate::terminal::is_io_interrupted() {
            return Err((written, StreamWriteError::Interrupted));
        }
        let rest = &bytes[written..];
        // SAFETY: `rest.as_ptr()` is valid for `rest.len()` bytes.
        let n = unsafe { libc::write(fd, rest.as_ptr().cast(), rest.len()) };
        if n > 0 {
            written += n as usize;
            continue;
        }
        if n == 0 {
            return Err((written, StreamWriteError::failed("EIO")));
        }
        let err = std::io::Error::last_os_error();
        if err.kind() == std::io::ErrorKind::Interrupted {
            if crate::terminal::is_io_interrupted() {
                return Err((written, StreamWriteError::Interrupted));
            }
            continue;
        }
        if err.kind() == std::io::ErrorKind::WouldBlock {
            std::thread::sleep(std::time::Duration::from_millis(1));
            continue;
        }
        return Err((written, io_error_to_stream_error(err)));
    }
    Ok(())
}

/// Low-level synchronous write abstraction for an opened result file (used by
/// `fvi`'s `openResultFile`, backed by an OS [`File`] in production and mock
/// sinks in tests).
pub trait RawFileIo: Send {
    /// Writes all `bytes` to the result file. Any write failure (including
    /// `EPIPE`) is returned as [`StreamWriteError::Failed`], never
    /// [`StreamWriteError::ReaderGone`].
    fn write_all_bytes(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError>;

    /// Closes the file. By default, that is only to drop it.
    fn close(self: Box<Self>) -> Result<(), CloseError> {
        Ok(())
    }
}

/// Production [`RawFileIo`] backed by a real OS [`File`].
pub struct OsRawFile(pub File);

impl RawFileIo for OsRawFile {
    fn write_all_bytes(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        #[cfg(unix)]
        {
            use std::os::unix::io::AsRawFd;
            write_all_file_fd(self.0.as_raw_fd(), bytes)
        }
        #[cfg(not(unix))]
        {
            use std::io::Write;
            self.0
                .write_all(bytes)
                .and_then(|()| self.0.flush())
                .map_err(|e| StreamWriteError::from_io(&e))
        }
    }

    fn close(self: Box<Self>) -> Result<(), CloseError> {
        close_file(self.0)
    }
}

/// Target of the last non-empty write to a terminal stream.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum PartialTarget {
    Stdout,
    Stderr,
    ResultFile,
}

/// Tracks the last non-empty program write to a terminal stream outside an
/// interactive session (`cli-common`'s `PartialLine`), so an error message can
/// start on a line of its own there.
struct BatchPartialLine {
    stdout_is_tty: bool,
    stderr_is_tty: bool,
    result_file_is_tty: bool,
    allow_terminal: bool,
    last_target: Option<PartialTarget>,
}

impl BatchPartialLine {
    fn new(stdout_is_tty: bool, stderr_is_tty: bool, allow_terminal: bool) -> Self {
        Self {
            stdout_is_tty,
            stderr_is_tty,
            result_file_is_tty: false,
            allow_terminal,
            last_target: None,
        }
    }

    fn note_target(&mut self, target: PartialTarget, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        let is_tty = match target {
            PartialTarget::Stdout => self.stdout_is_tty,
            PartialTarget::Stderr => self.stderr_is_tty,
            PartialTarget::ResultFile => self.result_file_is_tty,
        };
        if !is_tty {
            return;
        }
        self.last_target = if bytes.ends_with(b"\n") {
            None
        } else {
            Some(target)
        };
    }

    fn note(&mut self, fd: i32, bytes: &[u8]) {
        let target = if fd == 1 {
            PartialTarget::Stdout
        } else {
            PartialTarget::Stderr
        };
        self.note_target(target, bytes);
    }

    fn take_target(&mut self) -> Option<PartialTarget> {
        if self.allow_terminal {
            self.last_target.take()
        } else {
            None
        }
    }
}

/// Active target of the single held-back output buffer.
enum HeldTarget {
    Stdout,
    File {
        path: String,
        file: Option<Box<dyn RawFileIo>>,
    },
}

struct StreamsInner {
    io: Box<dyn RawFdIo>,
    hold_stdout: bool,
    held_target: HeldTarget,
    stdout_buf: Vec<u8>,
    /// The parts of `stdout_buf` which were printed in different calls into vats, each
    /// where it starts, and in which call. Each call but the first is inside the one
    /// before it.
    held_parts: Vec<(CallId, usize)>,
    /// The failures which are yet to be raised, each with the call whose text it's of.
    held_failures: Vec<(CallId, StreamWriteError)>,
    partial: Option<PartialLineFlag>,
    batch_partial: Option<BatchPartialLine>,
    stdout_closed: bool,
    stderr_closed: bool,
    /// Whether anything has been written to `stdout`, and to `stderr`.
    written: [bool; 2],
    /// Whether a write has found the reader of `stdout` or `stderr` gone.
    reader_gone: bool,
    /// The messages of the failures to close files which are to be reported at the end, in
    /// order.
    unhandled: Vec<String>,
    /// Whether [`StandardStreams::end`] has been called.
    is_ended: bool,
}

/// Gets what a write to one of the standard streams is on.
fn target_of_fd(fd: i32) -> IoTarget {
    IoTarget::Stream(if fd == 1 { "stdout" } else { "stderr" }.into())
}

/// Gets the error of a write to the result file at `path`, for which a reader's going away
/// is a failure like any other.
fn result_file_error(path: &str, err: StreamWriteError) -> StreamWriteError {
    match err {
        StreamWriteError::ReaderGone => StreamWriteError::failed("EPIPE"),
        other => other,
    }
    .on(IoTarget::File(path.into()))
}

impl StreamsInner {
    /// Notes a write of `bytes` to `fd`, and the failure it had, if it had one.
    fn note_write(&mut self, fd: i32, bytes: &[u8], failure: Option<&StreamWriteError>) {
        self.written[usize::from(fd == 2)] |= !bytes.is_empty();
        self.reader_gone |= matches!(failure, Some(StreamWriteError::ReaderGone));
    }

    fn write_fd_tagged(&mut self, fd: i32, bytes: &[u8]) -> Result<(), StreamWriteError> {
        if fd == 2 && self.stderr_closed {
            return Ok(());
        }
        let result = self.io.write_fd(fd, bytes);
        self.note_write(fd, bytes, result.as_ref().err());
        result.map_err(|e| e.on(target_of_fd(fd)))
    }

    fn write_fd_interruptible(
        &mut self,
        fd: i32,
        bytes: &[u8],
    ) -> Result<(), (usize, StreamWriteError)> {
        let result = self.io.write_fd_interruptible(fd, bytes);
        self.note_write(fd, bytes, result.as_ref().err().map(|(_, e)| e));
        result
    }

    /// Closes `stdout` or `stderr`, and gives the message of the failure, if there is one. It
    /// is no failure if the stream was never open, and nothing was written to it.
    fn close_fd(&mut self, fd: i32) -> Option<String> {
        let error = self.io.close_fd(fd).err()?;
        let is_written = self.written[usize::from(fd == 2)];
        if error.code.as_deref() == Some("EBADF") && !is_written {
            return None;
        }
        Some(io_failure_message(
            "close",
            error.code,
            Some(target_of_fd(fd)),
        ))
    }

    /// Holds text which is printed in the current call into a vat, or outside any, and
    /// writes out all that's held if there is enough. Output is written out before a call
    /// into a vat returns, if anything was printed in it, so whatever is held is of the
    /// current call, or of those which that is inside.
    fn hold(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        if bytes.is_empty() {
            return Ok(());
        }
        let call = current_call();
        if self.held_parts.last().is_none_or(|&(last, _)| last != call) {
            self.begin_held_part(call)?;
        }
        self.stdout_buf.extend_from_slice(bytes);
        if self.stdout_buf.len() >= STDOUT_BATCH_LIMIT {
            self.flush_held_before(1, &[])?;
        }
        Ok(())
    }

    /// Gets ready to hold text of another call than the last text which is held, if any is.
    /// A failure of the call's which is yet to be raised is raised now.
    fn begin_held_part(&mut self, call: CallId) -> Result<(), StreamWriteError> {
        if let Some(failure) = self.take_held_failure(call) {
            return Err(failure);
        }
        match self.held_parts.last_mut() {
            Some((last, _)) if running_call_of(*last) == call => *last = call,
            _ => self.held_parts.push((call, self.stdout_buf.len())),
        }
        note_output();
        Ok(())
    }

    /// Takes the failures of a call which are yet to be raised, and returns the first.
    fn take_held_failure(&mut self, call: CallId) -> Option<StreamWriteError> {
        let mut first = None;
        self.held_failures.retain_mut(|(of, failure)| {
            let is_other = running_call_of(*of) != call;
            if !is_other && first.is_none() {
                first = Some(failure.clone());
            }
            is_other
        });
        first
    }

    /// Writes out what is held. Text of calls which the current one is inside is written by
    /// itself, and a failure to do that is kept, for the call which it's of.
    fn flush_held_before(
        &mut self,
        waiting_fd: i32,
        waiting_bytes: &[u8],
    ) -> Result<(), StreamWriteError> {
        if self.stdout_buf.is_empty() && self.held_failures.is_empty() {
            return Ok(());
        }
        let current = current_call();
        let failure = self.take_held_failure(current);
        let held = std::mem::take(&mut self.stdout_buf);
        let parts = std::mem::take(&mut self.held_parts);
        let mut at = 0;
        while at < held.len() {
            // What is from here on and of the same call.
            let call_at = |start: usize| {
                let after = parts.partition_point(|&(_, other)| other <= start);
                running_call_of(parts[after - 1].0)
            };
            let call = call_at(at);
            let end = parts
                .iter()
                .map(|&(_, start)| start)
                .find(|&start| start > at && call_at(start) != call)
                .unwrap_or(held.len());
            match self.write_held(&held[at..end], waiting_fd, waiting_bytes) {
                Err(failure @ StreamWriteError::Failed { .. }) if call != current => {
                    self.held_failures.push((call, failure));
                    note_output_of_call_from(call);
                }
                result => result?,
            }
            at = end;
        }
        failure.map_or(Ok(()), Err)
    }

    fn write_held(
        &mut self,
        held: &[u8],
        waiting_fd: i32,
        waiting_bytes: &[u8],
    ) -> Result<(), StreamWriteError> {
        match &mut self.held_target {
            HeldTarget::Stdout => match self.write_fd_tagged(1, held) {
                Ok(()) => Ok(()),
                Err(StreamWriteError::ReaderGone) => {
                    // Deliver what the waiting write to the other healthy stream
                    // was about to write before ending with status 141, unless the
                    // program already closed `stderr`.
                    if waiting_fd != 1
                        && !(waiting_fd == 2 && self.stderr_closed)
                        && !waiting_bytes.is_empty()
                    {
                        let _ = self.io.write_fd(waiting_fd, waiting_bytes);
                    }
                    Err(StreamWriteError::ReaderGone)
                }
                Err(e) => Err(e),
            },
            HeldTarget::File { path, file } => {
                let Some(f) = file.as_mut() else {
                    return Err(result_file_error(path, StreamWriteError::failed("EBADF")));
                };
                f.write_all_bytes(held)
                    .map_err(|e| result_file_error(path, e))
            }
        }
    }

    fn write_result_file_text(
        &mut self,
        bytes: &[u8],
        note_batch_partial: bool,
    ) -> Result<(), StreamWriteError> {
        if matches!(self.held_target, HeldTarget::Stdout) {
            return self.write_text_inner(1, bytes, note_batch_partial);
        }
        self.hold(bytes)?;
        if note_batch_partial && let Some(ref mut bp) = self.batch_partial {
            bp.note_target(PartialTarget::ResultFile, bytes);
        }
        Ok(())
    }

    fn write_result_file_bytes(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        if matches!(self.held_target, HeldTarget::Stdout) {
            return self.write_bytes_interruptible(1, bytes);
        }
        self.flush_held_before(0, &[])?;
        if let HeldTarget::File { path, file } = &mut self.held_target {
            let Some(f) = file.as_mut() else {
                return Err(result_file_error(path, StreamWriteError::failed("EBADF")));
            };
            f.write_all_bytes(bytes)
                .map_err(|e| result_file_error(path, e))?;
        }
        if let Some(ref mut bp) = self.batch_partial {
            bp.note_target(PartialTarget::ResultFile, bytes);
        }
        Ok(())
    }

    /// Closes the result file, if there is one. If it can't be closed, that is noted, to be
    /// reported at the end.
    fn close_held_file(&mut self) {
        if let HeldTarget::File { path, file } = &mut self.held_target
            && let Some(file) = file.take()
            && let Err(error) = file.close()
        {
            let target = IoTarget::File(path.as_str().into());
            self.unhandled
                .push(io_failure_message("close", error.code, Some(target)));
        }
    }

    fn note_batch_partial(&mut self, fd: i32, bytes: &[u8]) {
        if let Some(ref mut bp) = self.batch_partial {
            bp.note(fd, bytes);
        }
    }

    fn write_text_interruptible(&mut self, fd: i32, bytes: &[u8]) -> Result<(), StreamWriteError> {
        if fd == 1 && self.hold_stdout {
            return self.write_text_inner(fd, bytes, true);
        }
        if fd == 2 && self.stderr_closed {
            self.flush_held_before(2, &[])?;
            return Ok(());
        }
        self.flush_held_before(fd, bytes)?;
        match self.write_fd_interruptible(fd, bytes) {
            Ok(()) => {
                if let Some(ref flag) = self.partial {
                    flag.note_bytes(bytes);
                }
                self.note_batch_partial(fd, bytes);
                Ok(())
            }
            Err((written, err)) => {
                if let Some(ref flag) = self.partial {
                    flag.note_bytes(&bytes[..written]);
                }
                Err(err.on(target_of_fd(fd)))
            }
        }
    }

    fn write_bytes_interruptible(&mut self, fd: i32, bytes: &[u8]) -> Result<(), StreamWriteError> {
        if fd == 2 && self.stderr_closed {
            self.flush_held_before(2, &[])?;
            return Ok(());
        }
        self.flush_held_before(fd, bytes)?;
        match self.write_fd_interruptible(fd, bytes) {
            Ok(()) => {
                if let Some(ref flag) = self.partial {
                    flag.note_bytes(bytes);
                }
                self.note_batch_partial(fd, bytes);
                Ok(())
            }
            Err((written, err)) => {
                if let Some(ref flag) = self.partial {
                    flag.note_bytes(&bytes[..written]);
                }
                Err(err.on(target_of_fd(fd)))
            }
        }
    }

    fn write_text_inner(
        &mut self,
        fd: i32,
        bytes: &[u8],
        note_batch_partial: bool,
    ) -> Result<(), StreamWriteError> {
        if fd == 2 && self.stderr_closed {
            self.flush_held_before(2, &[])?;
            return Ok(());
        }
        if let Some(ref flag) = self.partial {
            flag.note_bytes(bytes);
        }
        if fd == 1 && self.hold_stdout {
            self.hold(bytes)?;
            if note_batch_partial {
                self.note_batch_partial(fd, bytes);
            }
            return Ok(());
        }
        self.flush_held_before(fd, bytes)?;
        self.write_fd_tagged(fd, bytes)?;
        if note_batch_partial {
            self.note_batch_partial(fd, bytes);
        }
        Ok(())
    }

    fn write_text(&mut self, fd: i32, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.write_text_inner(fd, bytes, true)
    }

    fn flush(&mut self) -> Result<(), StreamWriteError> {
        self.flush_held_before(1, &[])
    }

    /// Reports a write which failed, and which no call of the program's found, on
    /// `stderr`, and returns the status for the run. What can't be written of that is
    /// left unwritten.
    fn report_write_failure(&mut self, target: Option<IoTarget>, code: Option<String>) -> u8 {
        let target = target.unwrap_or_else(|| target_of_fd(1));
        let msg = format!("{}\n", io_failure_message("write", code, Some(target)));
        match self.write_fd_tagged(2, msg.as_bytes()) {
            Err(StreamWriteError::ReaderGone) => READER_GONE_STATUS,
            _ => WRITE_FAILED_STATUS,
        }
    }

    /// Writes a newline to the last terminal stream left partway through a line, unless
    /// that isn't to be done, or `stderr` is closed. If the write fails, the line is
    /// still to be ended.
    fn end_partial_line(&mut self) -> Result<(), StreamWriteError> {
        if self.stderr_closed {
            return Ok(());
        }
        let Some(target) = self
            .batch_partial
            .as_mut()
            .and_then(BatchPartialLine::take_target)
        else {
            return Ok(());
        };
        let ended = match target {
            PartialTarget::Stdout => self.write_text_inner(1, b"\n", false),
            PartialTarget::Stderr => self.write_text_inner(2, b"\n", false),
            PartialTarget::ResultFile => self.write_result_file_text(b"\n", false),
        };
        if ended.is_err()
            && let Some(ref mut partial) = self.batch_partial
        {
            partial.last_target = Some(target);
        }
        ended
    }
}

/// Shared handle coordinating `stdout` and `stderr` across the host CLI and
/// the Flan session's `stdout` / `stderr` grants.
#[derive(Clone)]
pub struct StandardStreams {
    inner: Arc<Mutex<StreamsInner>>,
}

/// Outcome of a batch run prior to flushing held-back `stdout`, keeping an
/// explicit `intrinsics.exit.break(141)` distinct from `EPIPE` (`ReaderGone`)
/// until after [`StandardStreams::finish_run`] flushes buffered output.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RunStatus {
    /// Normal completion or explicit exit code (must still flush held `stdout`).
    Exit(u8),
    /// A write already failed with `EPIPE` (`ReaderGone`).
    ReaderGone,
}

impl StandardStreams {
    /// Creates standard streams over the real process fds 1 and 2.
    pub fn process(hold_stdout: bool, partial: Option<PartialLineFlag>) -> Self {
        Self::with_io(Box::new(ProcessFdIo), hold_stdout, partial)
    }

    /// Creates standard streams over a custom [`RawFdIo`] (for tests).
    pub fn with_io(
        io: Box<dyn RawFdIo>,
        hold_stdout: bool,
        partial: Option<PartialLineFlag>,
    ) -> Self {
        Self {
            inner: Arc::new(Mutex::new(StreamsInner {
                io,
                hold_stdout,
                held_target: HeldTarget::Stdout,
                stdout_buf: Vec::new(),
                held_parts: Vec::new(),
                held_failures: Vec::new(),
                partial,
                batch_partial: None,
                stdout_closed: false,
                stderr_closed: false,
                written: [false; 2],
                reader_gone: false,
                unhandled: Vec::new(),
                is_ended: false,
            })),
        }
    }

    /// Enables tracking of partial terminal lines for non-session runs
    /// (`PartialLine`), so an uncaught error message starts on a line of its
    /// own at a terminal (unless `allow_terminal` is `false`, as for
    /// `--tty=none`).
    pub fn with_batch_partial(
        self,
        stdout_is_tty: bool,
        stderr_is_tty: bool,
        allow_terminal: bool,
    ) -> Self {
        self.inner
            .lock()
            .expect("streams mutex not poisoned")
            .batch_partial = Some(BatchPartialLine::new(
            stdout_is_tty,
            stderr_is_tty,
            allow_terminal,
        ));
        self
    }

    /// Notes that the program closed `stdout`.
    pub fn close_stdout(&self) {
        self.inner
            .lock()
            .expect("streams mutex not poisoned")
            .stdout_closed = true;
    }

    /// Returns whether the program has closed `stdout` for this run.
    pub fn is_stdout_closed(&self) -> bool {
        self.inner
            .lock()
            .expect("streams mutex not poisoned")
            .stdout_closed
    }

    /// Notes that the program closed `stderr`: subsequent tool writes to
    /// `stderr` write nothing and do not fail.
    pub fn close_stderr(&self) {
        self.inner
            .lock()
            .expect("streams mutex not poisoned")
            .stderr_closed = true;
    }

    /// Returns whether the program has closed `stderr` for this run.
    pub fn is_stderr_closed(&self) -> bool {
        self.inner
            .lock()
            .expect("streams mutex not poisoned")
            .stderr_closed
    }

    /// Returns a [`StreamWriter`] handle targeting `stdout` (`fd = 1`).
    pub fn stdout_grant(&self) -> Box<dyn StreamWriter> {
        Box::new(GrantStreamWriter {
            streams: self.clone(),
            fd: 1,
            styles: None,
        })
    }

    /// Returns a [`StreamWriter`] handle targeting `stderr` (`fd = 2`).
    pub fn stderr_grant(&self) -> Box<dyn StreamWriter> {
        Box::new(GrantStreamWriter {
            streams: self.clone(),
            fd: 2,
            styles: None,
        })
    }

    /// Returns a [`StreamWriter`] handle targeting `stdout` (`fd = 1`) backed by
    /// the run's shared [`StyleProvider`].
    pub fn stdout_grant_styled(&self, styles: Arc<dyn StyleProvider>) -> Box<dyn StreamWriter> {
        Box::new(GrantStreamWriter {
            streams: self.clone(),
            fd: 1,
            styles: Some(styles),
        })
    }

    /// Returns a [`StreamWriter`] handle targeting `stderr` (`fd = 2`) backed by
    /// the run's shared [`StyleProvider`]. Closing the program's `stderr` closes
    /// `stderr` for the tool too.
    pub fn stderr_grant_styled(&self, styles: Arc<dyn StyleProvider>) -> Box<dyn StreamWriter> {
        Box::new(GrantStreamWriter {
            streams: self.clone(),
            fd: 2,
            styles: Some(styles),
        })
    }

    /// Writes text to `stdout` (buffered if `hold_stdout` is enabled).
    pub fn write_stdout_text(&self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.inner
            .lock()
            .expect("streams mutex not poisoned")
            .write_text(1, bytes)
    }

    /// Writes text to `stdout` interruptibly (checking for `SIGINT` when an
    /// interactive `InterruptScope` is active).
    pub fn write_stdout_text_interruptible(&self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.inner
            .lock()
            .expect("streams mutex not poisoned")
            .write_text_interruptible(1, bytes)
    }

    /// Writes text to `stderr`, flushing any held-back `stdout` first (and
    /// still delivering `bytes` to `stderr` if flushing `stdout` hits `EPIPE`).
    pub fn write_stderr_text(&self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.inner
            .lock()
            .expect("streams mutex not poisoned")
            .write_text(2, bytes)
    }

    /// Switches held-back batch output to `fvi`'s opened result file (or keeps
    /// `stdout` held when `file` is `None`, corresponding to path `"-"`), after
    /// flushing any previously held `stdout` text. Updates `batch_partial`'s
    /// terminal allowance (`!not_terminal`) and result-file TTY status.
    pub fn attach_result_file(
        &self,
        path: String,
        file: Option<(Box<dyn RawFileIo>, bool)>,
        not_terminal: bool,
    ) -> Result<Box<dyn StreamWriter>, StreamWriteError> {
        let mut guard = self.inner.lock().expect("streams mutex not poisoned");
        guard.flush()?;
        let is_stdout_target = file.is_none();
        let file_is_tty = file.as_ref().is_some_and(|&(_, is_tty)| is_tty);
        if let Some((raw_file, _)) = file {
            guard.hold_stdout = false;
            guard.held_target = HeldTarget::File {
                path,
                file: Some(raw_file),
            };
        }
        if let Some(ref mut bp) = guard.batch_partial {
            bp.allow_terminal = !not_terminal;
            bp.result_file_is_tty = file_is_tty;
        }
        drop(guard);
        Ok(Box::new(ResultFileStreamWriter {
            streams: self.clone(),
            is_stdout_target,
        }))
    }

    /// Writes a message of the tool's own to `stderr`, such as that of the error which
    /// ends the run, with a `\n` after it, once any held-back output is written out. If
    /// that fails, other than for a reader gone, the message is still written, and then
    /// the failure is reported after it. An `Err` has the status for the run.
    pub fn write_stderr_line(&self, line: &str) -> Result<(), u8> {
        self.write_message(line, false)
    }

    /// Does what [`Self::write_stderr_line`] does, after ending the line which the
    /// program's last write to a terminal left partway through, if it did, outside a
    /// session (unless `--tty=none` is in effect, or `stderr` is closed, since no
    /// message will follow).
    pub fn write_stderr_line_of_its_own(&self, line: &str) -> Result<(), u8> {
        self.write_message(line, true)
    }

    fn write_message(&self, line: &str, ends_partial: bool) -> Result<(), u8> {
        let mut msg = Vec::with_capacity(line.len() + 1);
        msg.extend_from_slice(line.as_bytes());
        msg.push(b'\n');
        let mut guard = self.inner.lock().expect("streams mutex not poisoned");

        let mut failure = guard.flush_held_before(2, &msg);
        if ends_partial && !matches!(failure, Err(StreamWriteError::ReaderGone)) {
            // Where the line is one of `stdout`'s, its end is held back too.
            let ended = guard
                .end_partial_line()
                .and_then(|()| guard.flush_held_before(2, &msg));
            if failure.is_ok() || matches!(ended, Err(StreamWriteError::ReaderGone)) {
                failure = ended;
            }
        }
        if matches!(failure, Err(StreamWriteError::ReaderGone)) {
            return Err(READER_GONE_STATUS);
        }

        match guard.write_text_inner(2, &msg, false) {
            Ok(()) | Err(StreamWriteError::Interrupted) => {}
            Err(StreamWriteError::ReaderGone) => return Err(READER_GONE_STATUS),
            Err(StreamWriteError::Failed { .. }) => return Err(WRITE_FAILED_STATUS),
        }
        match failure {
            Err(StreamWriteError::Failed { target, code }) => {
                Err(guard.report_write_failure(target, code))
            }
            _ => Ok(()),
        }
    }

    /// Writes a newline to the last terminal stream left partway through a line
    /// (unless disallowed or `stderr` is closed), returning the raw
    /// [`StreamWriteError`] for Flan callers (`fviMain`'s `endPartialLine()`).
    pub fn end_partial_line_raw(&self) -> Result<(), StreamWriteError> {
        self.inner
            .lock()
            .expect("streams mutex not poisoned")
            .end_partial_line()
    }

    /// Flushes any held-back `stdout` text before an input read, propagating
    /// any write failure so the read raises `IoFailed` (or ends with
    /// status `141` on `EPIPE`) instead of silently dropping buffered text.
    pub fn flush_stdout_before_read(&self) -> Result<(), StreamWriteError> {
        self.inner
            .lock()
            .expect("streams mutex not poisoned")
            .flush()
    }

    /// Flushes any held-back `stdout` at the end of a run, mapping `EPIPE` to
    /// `141` and any other write failure to an unlocated message on `stderr`
    /// with exit status `1`.
    ///
    /// Keeps [`RunStatus::ReaderGone`] distinct from [`RunStatus::Exit(141)`]
    /// so an explicit `intrinsics.exit.break(141)` still flushes buffered
    /// `stdout` (including output written in `finally` blocks) on a healthy
    /// pipe and still surfaces a final write error such as `EBADF`.
    ///
    /// Then it closes the result file, if there is one, and does what [`Self::end`] does.
    pub fn finish_run(&self, status: RunStatus) -> u8 {
        let current_status = match status {
            RunStatus::ReaderGone => return READER_GONE_STATUS,
            RunStatus::Exit(code) => code,
        };
        let mut guard = self.inner.lock().expect("streams mutex not poisoned");
        let out_status = match guard.flush() {
            Ok(()) => current_status,
            Err(StreamWriteError::ReaderGone) => READER_GONE_STATUS,
            Err(StreamWriteError::Interrupted) => current_status,
            Err(StreamWriteError::Failed { target, code }) => {
                guard.report_write_failure(target, code)
            }
        };
        guard.close_held_file();
        drop(guard);
        self.end(out_status)
    }

    /// Notes the messages of errors which no call of the program's raised, such as failures to
    /// close files, for [`Self::end`] to report.
    pub fn note_unhandled(&self, messages: Vec<String>) {
        self.inner
            .lock()
            .expect("streams mutex not poisoned")
            .unhandled
            .extend(messages);
    }

    /// Returns whether a write has found the reader of `stdout` or `stderr` gone.
    pub fn is_reader_gone(&self) -> bool {
        self.inner
            .lock()
            .expect("streams mutex not poisoned")
            .reader_gone
    }

    /// Ends the process's output, once all else is done: reports the failures to close files
    /// ([`Self::note_unhandled`]), each on a line of its own on `stderr`, and then
    /// closes `stdout` and `stderr`, since a host may tell of a failed write only then. What
    /// can't be written of that is left unwritten. Nothing is to be written after this.
    ///
    /// If `stdout` can't be closed, that is reported too. If `stderr` can't, there's nowhere
    /// to. Returns the exit status, given what it is so far: `1` if anything couldn't be
    /// closed. Another call does nothing, and returns the status which it is given.
    pub fn end(&self, status: u8) -> u8 {
        let failures = {
            let mut guard = self.inner.lock().expect("streams mutex not poisoned");
            if std::mem::replace(&mut guard.is_ended, true) {
                return status;
            }
            std::mem::take(&mut guard.unhandled)
        };
        // These come first, since `stdout` may have a line to end before them.
        for failure in &failures {
            if self.is_reader_gone() {
                break;
            }
            let _ = self.write_stderr_line_of_its_own(failure);
        }
        let mut guard = self.inner.lock().expect("streams mutex not poisoned");
        if guard.reader_gone {
            return READER_GONE_STATUS;
        }
        let of_stdout = guard.close_fd(1);
        if let Some(message) = &of_stdout {
            let _ = guard.write_fd_tagged(2, format!("{message}\n").as_bytes());
            if guard.reader_gone {
                return READER_GONE_STATUS;
            }
        }
        let of_stderr = guard.close_fd(2);
        if failures.is_empty() && of_stdout.is_none() && of_stderr.is_none() {
            status
        } else {
            CLOSE_FAILED_STATUS
        }
    }
}

impl HeldOutput for StandardStreams {
    fn write_out(&self) -> Result<(), StreamWriteError> {
        self.inner
            .lock()
            .expect("streams mutex not poisoned")
            .flush()
    }
}

struct ResultFileStreamWriter {
    streams: StandardStreams,
    is_stdout_target: bool,
}

impl StreamWriter for ResultFileStreamWriter {
    fn write_text(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.streams
            .inner
            .lock()
            .expect("streams mutex not poisoned")
            .write_result_file_text(bytes, true)
    }

    fn write_bytes(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.streams
            .inner
            .lock()
            .expect("streams mutex not poisoned")
            .write_result_file_bytes(bytes)
    }

    fn flush(&mut self) -> Result<(), StreamWriteError> {
        self.streams
            .inner
            .lock()
            .expect("streams mutex not poisoned")
            .flush()
    }

    fn is_closed(&self) -> bool {
        self.is_stdout_target && self.streams.is_stdout_closed()
    }
}

struct GrantStreamWriter {
    streams: StandardStreams,
    fd: i32,
    styles: Option<Arc<dyn StyleProvider>>,
}

impl StreamWriter for GrantStreamWriter {
    fn write_text(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.streams
            .inner
            .lock()
            .expect("streams mutex not poisoned")
            .write_text_interruptible(self.fd, bytes)
    }

    fn write_bytes(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.streams
            .inner
            .lock()
            .expect("streams mutex not poisoned")
            .write_bytes_interruptible(self.fd, bytes)
    }

    fn flush(&mut self) -> Result<(), StreamWriteError> {
        if self.fd == 1 {
            self.streams
                .inner
                .lock()
                .expect("streams mutex not poisoned")
                .flush()
        } else {
            Ok(())
        }
    }

    fn close(&mut self) -> Result<(), CloseError> {
        if self.fd == 1 {
            self.streams.close_stdout();
        } else if self.fd == 2 {
            self.streams.close_stderr();
        }
        Ok(())
    }

    fn default_print_style(
        &mut self,
        explicit_palette: bool,
        explicit_width: Option<RenderWidth>,
    ) -> (Option<Palette>, RenderWidth) {
        if let Some(ref styles) = self.styles {
            styles.defaults_for(self.fd == 1, explicit_palette, explicit_width)
        } else {
            (None, explicit_width.unwrap_or(RenderWidth::Unlimited))
        }
    }
}

/// Host `stdin` [`ByteSource`] reading from process fd 0, flushing held-back
/// `stdout` before each read and delivering any pending terminal query input
/// first.
pub struct ProcessStdinSource<P: FnMut() -> Vec<u8> + Send> {
    streams: StandardStreams,
    pending: std::collections::VecDeque<u8>,
    take_pending: P,
}

impl<P: FnMut() -> Vec<u8> + Send> ProcessStdinSource<P> {
    /// Creates a `stdin` byte source backed by `streams` and `take_pending`.
    pub fn new(streams: StandardStreams, take_pending: P) -> Self {
        Self {
            streams,
            pending: std::collections::VecDeque::new(),
            take_pending,
        }
    }
}

impl<P: FnMut() -> Vec<u8> + Send> ByteSource for ProcessStdinSource<P> {
    fn read(&mut self, buf: &mut [u8]) -> Result<usize, StreamReadError> {
        self.streams
            .flush_stdout_before_read()
            .map_err(StreamReadError::FlushWrite)?;
        if buf.is_empty() {
            return Ok(0);
        }
        let extra = (self.take_pending)();
        if !extra.is_empty() {
            self.pending.extend(extra);
        }
        if !self.pending.is_empty() {
            let take = buf.len().min(self.pending.len());
            for slot in &mut buf[..take] {
                *slot = self.pending.pop_front().expect("pending byte");
            }
            return Ok(take);
        }
        #[cfg(unix)]
        {
            read_some_unix_fd(libc::STDIN_FILENO, buf)
        }
        #[cfg(not(unix))]
        {
            use std::io::Read;
            loop {
                match io::stdin().read(buf) {
                    Ok(n) => return Ok(n),
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(e) => return Err(StreamReadError::from_io(&e)),
                }
            }
        }
    }
}

#[cfg(unix)]
fn read_some_unix_fd(fd: i32, buf: &mut [u8]) -> Result<usize, StreamReadError> {
    loop {
        crate::terminal::wait_to_read_unless_interrupted(fd);
        if crate::terminal::is_io_interrupted() {
            return Err(StreamReadError::Interrupted);
        }
        // SAFETY: `buf` is valid for `buf.len()` writable bytes.
        let n = unsafe { libc::read(fd, buf.as_mut_ptr().cast(), buf.len()) };
        if n >= 0 {
            return Ok(n as usize);
        }
        let err = io::Error::last_os_error();
        if err.kind() == io::ErrorKind::Interrupted {
            if crate::terminal::is_io_interrupted() {
                return Err(StreamReadError::Interrupted);
            }
            continue;
        }
        if err.kind() == io::ErrorKind::WouldBlock {
            std::thread::sleep(std::time::Duration::from_millis(1));
            continue;
        }
        return Err(StreamReadError::from_io(&err));
    }
}

#[cfg(unix)]
fn write_all_file_fd(fd: i32, mut bytes: &[u8]) -> Result<(), StreamWriteError> {
    while !bytes.is_empty() {
        if crate::terminal::is_io_interrupted() {
            return Err(StreamWriteError::Interrupted);
        }
        // SAFETY: `bytes.as_ptr()` is valid for `bytes.len()` bytes.
        let n = unsafe { libc::write(fd, bytes.as_ptr().cast(), bytes.len()) };
        if n > 0 {
            bytes = &bytes[n as usize..];
            continue;
        }
        if n == 0 {
            return Err(StreamWriteError::failed("EIO"));
        }
        let err = io::Error::last_os_error();
        if err.kind() == io::ErrorKind::Interrupted {
            if crate::terminal::is_io_interrupted() {
                return Err(StreamWriteError::Interrupted);
            }
            continue;
        }
        if err.kind() == io::ErrorKind::WouldBlock {
            std::thread::sleep(std::time::Duration::from_millis(1));
            continue;
        }
        return Err(StreamWriteError::from_io(&err));
    }
    Ok(())
}

/// Closes a file. Dropping it would too, but without telling whether that failed.
///
/// Whether or not it fails, the descriptor isn't to be closed again, since its number may be
/// another file's from then on.
pub fn close_file(file: File) -> Result<(), CloseError> {
    #[cfg(unix)]
    {
        use std::os::unix::io::IntoRawFd;
        // SAFETY: `into_raw_fd()` gives up the descriptor, so nothing else closes it.
        if unsafe { libc::close(file.into_raw_fd()) } == 0 {
            return Ok(());
        }
        result_of_close(&io::Error::last_os_error())
    }
    #[cfg(not(unix))]
    {
        // WASI's interface for files has no result for a close.
        drop(file);
        Ok(())
    }
}

/// Gets the result of a close for which the host gave an error. One which was interrupted,
/// or which goes on without us, is done as far as we're concerned, and isn't a failure. The
/// JS implementation's host has it so too.
#[cfg(unix)]
fn result_of_close(error: &io::Error) -> Result<(), CloseError> {
    match error.raw_os_error() {
        Some(libc::EINTR | libc::EINPROGRESS) => Ok(()),
        _ => Err(CloseError::from_io(error)),
    }
}

/// Opened host output file together with its terminal facts (`is_terminal`,
/// `columns`), as used for `fvi`'s result file (`openResultFile`).
pub struct OpenedOutputFile {
    /// The underlying OS file handle.
    pub file: File,
    /// True terminal facts for the opened descriptor (for example, `/dev/tty`).
    pub facts: StreamFacts,
}

/// Opens a host file for writing (creating if absent, truncating unless
/// `append` is `true`) and detects whether it targets a terminal.
pub fn open_output_file(
    path: &FlanString,
    append: bool,
) -> Result<OpenedOutputFile, FileOpenError> {
    let os_path = path_to_os(path);
    let file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(!append)
        .append(append)
        .open(os_path)
        .map_err(|e| FileOpenError::from_io(&e))?;
    let facts = crate::terminal::file_terminal_facts(&file);
    Ok(OpenedOutputFile { file, facts })
}

/// Host [`FileOpener`] opening real OS files for the `fileSystem` grant, or those of
/// them which are within some limits.
pub struct OsFileOpener {
    streams: StandardStreams,
    /// The limits, if there are any.
    limits: Option<LimitedFiles>,
}

impl OsFileOpener {
    /// Creates a file opener whose reads flush held-back output on `streams`.
    pub fn new(streams: StandardStreams) -> Self {
        Self {
            streams,
            limits: None,
        }
    }
}

/// Makes the error of a failure with a host's error code.
fn failure(code: String) -> FileOpenError {
    FileOpenError::new(Some(code))
}

/// Makes the error of a failure of the host's.
fn os_failure(error: io::Error) -> FileOpenError {
    FileOpenError::from_io(&error)
}

/// Gets the text of a path, for the limits to check. A handle never gives an opener a
/// path which has none.
fn text_of(path: &FlanString) -> Result<String, FileOpenError> {
    path.to_utf8()
        .map(|text| text.to_string())
        .ok_or_else(|| failure("EILSEQ".to_string()))
}

impl FileOpener for OsFileOpener {
    fn open_read(&self, path: &FlanString) -> Result<Box<dyn ByteSource>, FileOpenError> {
        let file = match &self.limits {
            None => File::open(path_to_os(path)).map_err(os_failure)?,
            Some(limits) => limits.open_read(&text_of(path)?).map_err(failure)?,
        };
        Ok(Box::new(OsFileReader {
            file: Some(file),
            streams: self.streams.clone(),
            #[cfg(unix)]
            pending: std::collections::VecDeque::new(),
        }))
    }

    fn open_write(
        &self,
        path: &FlanString,
        append: bool,
    ) -> Result<Box<dyn StreamWriter>, FileOpenError> {
        let file = match &self.limits {
            None => open_output_file(path, append)?.file,
            Some(limits) => limits
                .open_write(&text_of(path)?, append)
                .map_err(failure)?,
        };
        Ok(Box::new(OsFileWriter { file: Some(file) }))
    }

    fn kind_of(&self, path: &FlanString) -> Result<Option<FileKind>, FileOpenError> {
        match &self.limits {
            None => kind_at(path_to_os(path)).map_err(os_failure),
            Some(limits) => limits.kind_of(&text_of(path)?).map_err(failure),
        }
    }

    fn sub_directory(
        &self,
        path: &FlanString,
        follow_links: bool,
    ) -> Result<Arc<dyn FileOpener>, FileOpenError> {
        let path = text_of(path)?;
        let limits = match &self.limits {
            None => LimitedFiles::new(&path, follow_links),
            Some(limits) => limits.sub_directory(&path, follow_links),
        };
        Ok(Arc::new(Self {
            streams: self.streams.clone(),
            limits: Some(limits.map_err(failure)?),
        }))
    }
}

struct OsFileReader {
    file: Option<File>,
    streams: StandardStreams,
    #[cfg(unix)]
    pending: std::collections::VecDeque<u8>,
}

impl ByteSource for OsFileReader {
    fn read(&mut self, buf: &mut [u8]) -> Result<usize, StreamReadError> {
        self.streams
            .flush_stdout_before_read()
            .map_err(StreamReadError::FlushWrite)?;
        let Some(ref mut file) = self.file else {
            return Err(StreamReadError::failed("EBADF"));
        };
        if buf.is_empty() {
            return Ok(0);
        }
        #[cfg(unix)]
        {
            use std::os::unix::io::AsRawFd;
            let fd = file.as_raw_fd();
            if crate::terminal::reads_terminal(fd) {
                let extra = crate::terminal::take_terminal_input();
                if !extra.is_empty() {
                    self.pending.extend(extra);
                }
                if !self.pending.is_empty() {
                    let take = buf.len().min(self.pending.len());
                    for slot in &mut buf[..take] {
                        *slot = self.pending.pop_front().expect("pending byte");
                    }
                    return Ok(take);
                }
            }
            read_some_unix_fd(fd, buf)
        }
        #[cfg(not(unix))]
        {
            use std::io::Read;
            loop {
                match file.read(buf) {
                    Ok(n) => return Ok(n),
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(e) => return Err(StreamReadError::from_io(&e)),
                }
            }
        }
    }

    fn close(&mut self) -> Result<(), CloseError> {
        self.file.take().map_or(Ok(()), close_file)
    }
}

struct OsFileWriter {
    file: Option<File>,
}

impl StreamWriter for OsFileWriter {
    fn write_text(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.write_bytes(bytes)
    }

    fn write_bytes(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        let Some(ref mut file) = self.file else {
            return Err(StreamWriteError::failed("EBADF"));
        };
        #[cfg(unix)]
        {
            use std::os::unix::io::AsRawFd;
            write_all_file_fd(file.as_raw_fd(), bytes)
        }
        #[cfg(not(unix))]
        {
            use std::io::Write;
            file.write_all(bytes)
                .map_err(|e| StreamWriteError::from_io(&e))
        }
    }

    fn flush(&mut self) -> Result<(), StreamWriteError> {
        Ok(())
    }

    fn close(&mut self) -> Result<(), CloseError> {
        self.file.take().map_or(Ok(()), close_file)
    }
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use flan::exec::{CloseError, FileKind, FileOpener, StreamWriteError};
    use flan::tty::{Palette, RenderWidth, StreamFacts};
    use flan::util::FlanString;

    use super::{
        CLOSE_FAILED_STATUS, OsFileOpener, READER_GONE_STATUS, RawFdIo, RunStatus, StandardStreams,
        StyleProvider, WRITE_FAILED_STATUS, result_of_close, target_of_fd,
    };
    use crate::grants::make_session;

    #[derive(Clone, Default)]
    struct MockIoState {
        stdout: Vec<u8>,
        stderr: Vec<u8>,
        stdout_err: Option<StreamWriteError>,
        stderr_err: Option<StreamWriteError>,
        /// The error code with which each stream can't be closed, by descriptor.
        close_codes: Vec<(i32, &'static str)>,
        /// The descriptors which were closed, in order.
        closes: Vec<i32>,
    }

    struct MockIo(Arc<Mutex<MockIoState>>);

    impl RawFdIo for MockIo {
        fn close_fd(&mut self, fd: i32) -> Result<(), CloseError> {
            let mut st = self.0.lock().unwrap();
            st.closes.push(fd);
            match st.close_codes.iter().find(|(of, _)| *of == fd) {
                None => Ok(()),
                Some((_, code)) => Err(CloseError {
                    code: Some(code.to_string()),
                }),
            }
        }

        fn write_fd(&mut self, fd: i32, bytes: &[u8]) -> Result<(), StreamWriteError> {
            let mut st = self.0.lock().unwrap();
            if fd == 1 {
                if let Some(ref e) = st.stdout_err {
                    return Err(e.clone());
                }
                st.stdout.extend_from_slice(bytes);
                Ok(())
            } else {
                if let Some(ref e) = st.stderr_err {
                    return Err(e.clone());
                }
                st.stderr.extend_from_slice(bytes);
                Ok(())
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_opener_tells_what_is_at_a_path() {
        let io = Box::new(MockIo(Arc::default()));
        let opener = OsFileOpener::new(StandardStreams::with_io(io, true, None));
        let kind_of = |path: &str| {
            opener
                .kind_of(&FlanString::from(path))
                .map_err(|e| e.code.expect("a host's code"))
        };
        let this_file = concat!(env!("CARGO_MANIFEST_DIR"), "/src/streams.rs");

        assert_eq!(kind_of(this_file), Ok(Some(FileKind::File)));
        assert_eq!(kind_of("/"), Ok(Some(FileKind::Directory)));
        assert_eq!(kind_of("/dev/null"), Ok(Some(FileKind::Other)));
        for nothing in ["", "/no-such-file", "/dev/null/x"] {
            assert_eq!(kind_of(nothing), Ok(None), "{nothing}");
        }
        assert_eq!(kind_of(&format!("{this_file}/")), Ok(None));
        assert_eq!(kind_of("a\0b"), Err("EINVAL".to_string()));
        assert_eq!(kind_of(&"x".repeat(5000)), Err("ENAMETOOLONG".to_string()));
    }

    /// Runs a program which has `vat()`, which makes a vat of a text, and returns the
    /// writes to `stdout`, each by itself, and what is written to `stderr`. Every write to
    /// `stdout` which has an `!` in it fails.
    fn run_with_vats(program: &str) -> (Vec<String>, String) {
        #[derive(Default)]
        struct Log {
            writes: Vec<String>,
            stderr: String,
        }

        struct LogIo(Arc<Mutex<Log>>);

        impl RawFdIo for LogIo {
            fn write_fd(&mut self, fd: i32, bytes: &[u8]) -> Result<(), StreamWriteError> {
                let mut log = self.0.lock().unwrap();
                let text = String::from_utf8(bytes.to_vec()).unwrap();
                if fd == 2 {
                    log.stderr.push_str(&text);
                } else if text.contains('!') {
                    return Err(StreamWriteError::failed("EBADF"));
                } else {
                    log.writes.push(text);
                }
                Ok(())
            }
        }

        let log = Arc::new(Mutex::new(Log::default()));
        let streams = StandardStreams::with_io(Box::new(LogIo(Arc::clone(&log))), true, None);
        let plain = StreamFacts {
            is_terminal: false,
            columns: None,
        };
        let mut session = make_session(
            false,
            true,
            plain,
            plain,
            &streams,
            Arc::new(NoStyles),
            Vec::new(),
            Vec::new(),
            std::collections::BTreeMap::new(),
        );
        let program = format!(
            "fn vat(text) => vats.make(dataFormats.flanCode.parse(text), \
             grant: {{ :stderr, :stdout }}).init(); {program}"
        );
        session
            .eval(&program, Some("test"), flan::ParseMode::Eval)
            .unwrap();
        assert_eq!(streams.finish_run(RunStatus::Exit(0)), 0);
        let log = log.lock().unwrap();
        (log.writes.clone(), log.stderr.clone())
    }

    struct NoStyles;

    impl StyleProvider for NoStyles {
        fn warm(&self) {}

        fn stdout_style(&self) -> (Option<Palette>, RenderWidth) {
            (None, RenderWidth::Unlimited)
        }

        fn defaults_for(
            &self,
            _is_stdout: bool,
            _explicit_palette: bool,
            explicit_width: Option<RenderWidth>,
        ) -> (Option<Palette>, RenderWidth) {
            (None, explicit_width.unwrap_or(RenderWidth::Unlimited))
        }
    }

    #[test]
    fn what_a_vat_printed_is_written_as_the_call_returns_and_otherwise_held() {
        let (writes, _) = run_with_vats(
            r#"
            const silent = vat("=> fn () => 1")
            const print  = vat("=> fn (text) { stdout.printStr(text) }")
            stdout.printStr("a")
            silent()
            stdout.printStr("b")
            silent()
            print("c")
            silent()
            print("d")
            stdout.printStr("e")
            silent()
            "#,
        );
        assert_eq!(writes, ["abc", "d", "e"]);
    }

    #[test]
    fn a_failure_to_write_is_of_the_vat_which_printed_or_of_the_call_into_it() {
        let (writes, stderr) = run_with_vats(
            r#"
            const print = vat("=> fn (text) { stdout.printStr(text) }")
            const other = vat("=> fn () { stderr.printStr(\"in \") }")
            const both  = vat("""
              => fn (text) {
                stdout.printStr(text)
                stderr.printStr("in ")
              }
              """)
            let notes = ""
            fn note(func) {
              const result = try { func(); => "ok" } catch (e) { => e.problem.payload[@code] }
              notes = `${notes}${result} `
            }
            note(fn () { print("a!") })
            stdout.printStr("b!")
            note(fn () { other() })
            note(fn () { other() })
            stdout.printStr("c!")
            note(fn () { both("d") })
            stdout.printStr("e")
            note(fn () { both("f!") })
            stderr.printStr(notes)
            "#,
        );
        assert_eq!(writes, ["d", "e"]);
        assert_eq!(stderr, "in in in @EBADF @EBADF ok @EBADF @EBADF ");
    }

    #[test]
    fn held_stdout_epipe_delivers_waiting_stderr_and_exits_141() {
        let state = Arc::new(Mutex::new(MockIoState {
            stdout_err: Some(StreamWriteError::ReaderGone),
            ..Default::default()
        }));
        let streams = StandardStreams::with_io(Box::new(MockIo(state.clone())), true, None);
        // Buffered in batch mode — succeeds until flushed.
        streams.write_stdout_text(b"x\n").unwrap();
        assert!(state.lock().unwrap().stdout.is_empty());

        // Writing to stderr flushes stdout, hits EPIPE, still delivers stderr,
        // and reports status 141.
        assert_eq!(streams.write_stderr_line("after"), Err(READER_GONE_STATUS));
        assert_eq!(state.lock().unwrap().stderr, b"after\n");
    }

    #[test]
    fn held_stdout_ebadf_reports_unlocated_message_at_finish_run() {
        let state = Arc::new(Mutex::new(MockIoState {
            stdout_err: Some(StreamWriteError::failed("EBADF")),
            ..Default::default()
        }));
        let streams = StandardStreams::with_io(Box::new(MockIo(state.clone())), true, None);
        streams.write_stdout_text(b"x\n").unwrap();
        let status = streams.finish_run(RunStatus::Exit(0));
        assert_eq!(status, WRITE_FAILED_STATUS);
        assert_eq!(
            String::from_utf8(state.lock().unwrap().stderr.clone()).unwrap(),
            "Cannot write to `stdout`: EBADF.\n"
        );
    }

    #[test]
    fn held_stdout_ebadf_before_stderr_write_blames_stdout_and_reports_unlocated_error() {
        let state = Arc::new(Mutex::new(MockIoState {
            stdout_err: Some(StreamWriteError::failed("EBADF")),
            ..Default::default()
        }));
        let streams = StandardStreams::with_io(Box::new(MockIo(state.clone())), true, None);
        streams.write_stdout_text(b"x\n").unwrap();

        // A stderr grant write flushing held stdout returns a failure attributed to `stdout`.
        assert_eq!(
            streams.stderr_grant().write_text(b"y\n"),
            Err(StreamWriteError::failed_on(target_of_fd(1), "EBADF"))
        );

        // A message of the tool's own is still written, and then the unlocated stdout failure.
        streams.write_stdout_text(b"x\n").unwrap();
        assert_eq!(
            streams.write_stderr_line("program error"),
            Err(WRITE_FAILED_STATUS)
        );
        assert_eq!(
            String::from_utf8(state.lock().unwrap().stderr.clone()).unwrap(),
            "program error\nCannot write to `stdout`: EBADF.\n"
        );
    }

    #[test]
    fn message_of_its_own_line_is_written_where_held_stdout_fails() {
        let state = Arc::new(Mutex::new(MockIoState {
            stdout_err: Some(StreamWriteError::failed("ENOSPC")),
            ..Default::default()
        }));
        let streams = StandardStreams::with_io(Box::new(MockIo(state.clone())), true, None)
            .with_batch_partial(false, true, true);
        streams.stderr_grant().write_text(b"part").unwrap();

        // If ending the line fails, the line is still to be ended.
        streams.write_stdout_text(b"x\n").unwrap();
        assert_eq!(
            streams.end_partial_line_raw(),
            Err(StreamWriteError::failed_on(target_of_fd(1), "ENOSPC"))
        );

        streams.write_stdout_text(b"y\n").unwrap();
        assert_eq!(
            streams.write_stderr_line_of_its_own("program error"),
            Err(WRITE_FAILED_STATUS)
        );
        assert_eq!(
            String::from_utf8(state.lock().unwrap().stderr.clone()).unwrap(),
            "part\nprogram error\nCannot write to `stdout`: ENOSPC.\n"
        );
    }

    #[test]
    fn stderr_ebadf_flushes_stdout_first_and_returns_write_failed_status() {
        let state = Arc::new(Mutex::new(MockIoState {
            stderr_err: Some(StreamWriteError::failed("EBADF")),
            ..Default::default()
        }));
        let streams = StandardStreams::with_io(Box::new(MockIo(state.clone())), true, None);
        streams.write_stdout_text(b"x\n").unwrap();
        assert_eq!(
            streams.write_stderr_text(b"y\n"),
            Err(StreamWriteError::failed_on(target_of_fd(2), "EBADF"))
        );
        assert_eq!(state.lock().unwrap().stdout, b"x\n");
        // Diagnostic line on broken stderr returns status 1 (not 141 or 2).
        assert_eq!(streams.write_stderr_line("err"), Err(WRITE_FAILED_STATUS));
    }

    #[test]
    fn write_bytes_flushes_and_fails_immediately() {
        let state = Arc::new(Mutex::new(MockIoState {
            stdout_err: Some(StreamWriteError::failed("EBADF")),
            ..Default::default()
        }));
        let streams = StandardStreams::with_io(Box::new(MockIo(state)), true, None);
        let mut grant = streams.stdout_grant();
        assert_eq!(
            grant.write_bytes(b"A\n"),
            Err(StreamWriteError::failed_on(target_of_fd(1), "EBADF"))
        );
    }

    #[test]
    fn finish_run_distinguishes_explicit_exit_141_from_reader_gone() {
        // 1. Healthy pipe + explicit Exit(141): flushes held stdout and returns 141.
        let state1 = Arc::new(Mutex::new(MockIoState::default()));
        let streams1 = StandardStreams::with_io(Box::new(MockIo(state1.clone())), true, None);
        streams1.write_stdout_text(b"before").unwrap();
        assert_eq!(streams1.finish_run(RunStatus::Exit(141)), 141);
        assert_eq!(state1.lock().unwrap().stdout, b"before");
        assert!(state1.lock().unwrap().stderr.is_empty());

        // 2. Closed pipe (EPIPE) + explicit Exit(141): returns 141 quietly.
        let state2 = Arc::new(Mutex::new(MockIoState {
            stdout_err: Some(StreamWriteError::ReaderGone),
            ..Default::default()
        }));
        let streams2 = StandardStreams::with_io(Box::new(MockIo(state2.clone())), true, None);
        streams2.write_stdout_text(b"before").unwrap();
        assert_eq!(streams2.finish_run(RunStatus::Exit(141)), 141);
        assert!(state2.lock().unwrap().stderr.is_empty());

        // 3. Failed final write (EBADF) + explicit Exit(141): reports error and exits 1.
        let state3 = Arc::new(Mutex::new(MockIoState {
            stdout_err: Some(StreamWriteError::failed("EBADF")),
            ..Default::default()
        }));
        let streams3 = StandardStreams::with_io(Box::new(MockIo(state3.clone())), true, None);
        streams3.write_stdout_text(b"before").unwrap();
        assert_eq!(
            streams3.finish_run(RunStatus::Exit(141)),
            WRITE_FAILED_STATUS
        );
        assert_eq!(
            String::from_utf8(state3.lock().unwrap().stderr.clone()).unwrap(),
            "Cannot write to `stdout`: EBADF.\n"
        );

        // 4. ReaderGone skips flush and returns 141 quietly.
        let state4 = Arc::new(Mutex::new(MockIoState {
            stdout_err: Some(StreamWriteError::failed("EBADF")),
            ..Default::default()
        }));
        let streams4 = StandardStreams::with_io(Box::new(MockIo(state4.clone())), true, None);
        streams4.write_stdout_text(b"ignored").unwrap();
        assert_eq!(streams4.finish_run(RunStatus::ReaderGone), 141);
        assert!(state4.lock().unwrap().stderr.is_empty());
    }

    #[test]
    fn batch_partial_line_tracks_only_terminal_streams_and_respects_tty_none() {
        // Stdout is a terminal, stderr is not: a write to stderr neither counts
        // nor resets stdout's partial line; empty writes also do not reset.
        let state = Arc::new(Mutex::new(MockIoState::default()));
        let streams = StandardStreams::with_io(Box::new(MockIo(state.clone())), true, None)
            .with_batch_partial(true, false, true);
        streams.stdout_grant().write_text(b"abc").unwrap();
        streams.stdout_grant().write_text(b"").unwrap();
        streams.stderr_grant().write_text(b"log\n").unwrap();
        assert_eq!(streams.write_stderr_line_of_its_own("err"), Ok(()));
        assert_eq!(state.lock().unwrap().stdout, b"abc\n");
        assert_eq!(state.lock().unwrap().stderr, b"log\nerr\n");

        // Stderr is the last terminal stream written: newline goes to stderr.
        let state2 = Arc::new(Mutex::new(MockIoState::default()));
        let streams2 = StandardStreams::with_io(Box::new(MockIo(state2.clone())), true, None)
            .with_batch_partial(true, true, true);
        streams2.stdout_grant().write_text(b"a\n").unwrap();
        streams2.stderr_grant().write_text(b"b").unwrap();
        assert_eq!(streams2.write_stderr_line_of_its_own("err"), Ok(()));
        assert_eq!(state2.lock().unwrap().stdout, b"a\n");
        assert_eq!(state2.lock().unwrap().stderr, b"b\nerr\n");

        // With `--tty=none` (`allow_terminal = false`), no newline is written.
        let state3 = Arc::new(Mutex::new(MockIoState::default()));
        let streams3 = StandardStreams::with_io(Box::new(MockIo(state3.clone())), true, None)
            .with_batch_partial(true, true, false);
        streams3.stdout_grant().write_text(b"abc").unwrap();
        assert_eq!(streams3.write_stderr_line_of_its_own("err"), Ok(()));
        assert_eq!(state3.lock().unwrap().stdout, b"abc");
        assert_eq!(state3.lock().unwrap().stderr, b"err\n");

        // Once `stderr` is closed, nothing is written on either stream, since no
        // message is.
        let state4 = Arc::new(Mutex::new(MockIoState::default()));
        let streams4 = StandardStreams::with_io(Box::new(MockIo(state4.clone())), true, None)
            .with_batch_partial(true, true, true);
        streams4.stdout_grant().write_text(b"a").unwrap();
        streams4
            .stderr_grant()
            .close()
            .expect("it isn't the host's to close");
        assert_eq!(streams4.write_stderr_line_of_its_own("err"), Ok(()));
        assert_eq!(streams4.finish_run(RunStatus::Exit(1)), 1);
        assert_eq!(state4.lock().unwrap().stdout, b"a");
        assert!(state4.lock().unwrap().stderr.is_empty());
    }

    #[test]
    fn flush_stdout_before_read_propagates_ebadf_and_epipe() {
        let state_ebadf = Arc::new(Mutex::new(MockIoState {
            stdout_err: Some(StreamWriteError::failed("EBADF")),
            ..Default::default()
        }));
        let streams_ebadf = StandardStreams::with_io(Box::new(MockIo(state_ebadf)), true, None);
        streams_ebadf.write_stdout_text(b"a").unwrap();
        assert_eq!(
            streams_ebadf.flush_stdout_before_read(),
            Err(StreamWriteError::failed_on(target_of_fd(1), "EBADF"))
        );
        // Held text was dropped on failure, so a second flush is a no-op.
        assert_eq!(streams_ebadf.flush_stdout_before_read(), Ok(()));

        let state_epipe = Arc::new(Mutex::new(MockIoState {
            stdout_err: Some(StreamWriteError::ReaderGone),
            ..Default::default()
        }));
        let streams_epipe = StandardStreams::with_io(Box::new(MockIo(state_epipe)), true, None);
        streams_epipe.write_stdout_text(b"a").unwrap();
        assert_eq!(
            streams_epipe.flush_stdout_before_read(),
            Err(StreamWriteError::ReaderGone)
        );
    }

    #[test]
    fn flush_held_before_does_not_write_waiting_stderr_when_closed() {
        let state = Arc::new(Mutex::new(MockIoState {
            stdout_err: Some(StreamWriteError::ReaderGone),
            ..Default::default()
        }));
        let streams = StandardStreams::with_io(Box::new(MockIo(state.clone())), true, None);
        streams.write_stdout_text(b"held").unwrap();
        streams.close_stderr();
        let res = streams
            .inner
            .lock()
            .unwrap()
            .flush_held_before(2, b"waiting\n");
        assert_eq!(res, Err(StreamWriteError::ReaderGone));
        assert!(
            state.lock().unwrap().stderr.is_empty(),
            "waiting stderr bytes must not be written when stderr is closed"
        );
    }

    #[test]
    #[cfg(unix)]
    fn a_close_which_is_interrupted_or_goes_on_without_us_is_no_failure() {
        let result_of = |number| result_of_close(&std::io::Error::from_raw_os_error(number));
        assert_eq!(result_of(libc::EINTR), Ok(()));
        assert_eq!(result_of(libc::EINPROGRESS), Ok(()));
        let code = result_of(libc::EIO).expect_err("it's a failure").code;
        assert_eq!(code.as_deref(), Some("EIO"));
    }

    /// Makes streams whose closes fail with the given codes.
    fn streams_closing(
        close_codes: &[(i32, &'static str)],
    ) -> (StandardStreams, Arc<Mutex<MockIoState>>) {
        let state = Arc::new(Mutex::new(MockIoState {
            close_codes: close_codes.to_vec(),
            ..MockIoState::default()
        }));
        let io = Box::new(MockIo(Arc::clone(&state)));
        (StandardStreams::with_io(io, true, None), state)
    }

    #[test]
    fn the_end_reports_what_could_not_be_closed_and_closes_both_streams_once() {
        let messages = ["Cannot close `x`: EIO.", "Cannot close `y`: EIO."].map(String::from);
        let (streams, state) = streams_closing(&[]);
        streams.write_stdout_text(b"a\n").unwrap();
        streams.note_unhandled(messages.to_vec());
        assert_eq!(streams.finish_run(RunStatus::Exit(3)), CLOSE_FAILED_STATUS);
        assert_eq!(streams.end(3), 3, "another call does nothing");
        let state = state.lock().unwrap();
        assert_eq!(state.stdout, b"a\n");
        let messages = "Cannot close `x`: EIO.\nCannot close `y`: EIO.\n";
        assert_eq!(state.stderr, messages.as_bytes());
        assert_eq!(state.closes, [1, 2]);
    }

    #[test]
    fn the_end_has_status_1_where_a_standard_stream_cannot_be_closed() {
        for (codes, written, status, message) in [
            (&[][..], "x", 3, ""),
            (&[(1, "EIO")], "", 1, "Cannot close `stdout`: EIO.\n"),
            (&[(2, "EIO")], "", 1, ""),
            // It was never open.
            (&[(1, "EBADF"), (2, "EBADF")], "", 3, ""),
            (&[(1, "EBADF")], "x", 1, "Cannot close `stdout`: EBADF.\n"),
        ] {
            let (streams, state) = streams_closing(codes);
            streams.write_stdout_text(written.as_bytes()).unwrap();
            assert_eq!(streams.finish_run(RunStatus::Exit(3)), status, "{codes:?}");
            let state = state.lock().unwrap();
            assert_eq!(state.stderr, message.as_bytes(), "{codes:?}");
            assert_eq!(state.closes, [1, 2], "{codes:?}");
        }
    }

    #[test]
    fn the_end_writes_and_closes_nothing_once_a_reader_has_gone() {
        let (streams, state) = streams_closing(&[]);
        state.lock().unwrap().stdout_err = Some(StreamWriteError::ReaderGone);
        streams.write_stdout_text(b"x").unwrap();
        streams.note_unhandled(vec!["Cannot close `x`.".to_string()]);
        assert_eq!(streams.finish_run(RunStatus::Exit(0)), READER_GONE_STATUS);
        let state = state.lock().unwrap();
        assert!(state.stderr.is_empty() && state.closes.is_empty());
    }
}
