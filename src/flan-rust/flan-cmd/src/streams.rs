//! Unified host standard-stream policy (`stdout` and `stderr`), based on the
//! JS reference's `StandardStreams` (`src/flan-js/cli-common/export/StandardStreams.js`)
//! and `OutputBuffer`.
//!
//! * In batch mode, `stdout` text writes are held back in a batch buffer and
//!   flushed before any `stderr` write, before any `writeBytes` call, when the
//!   batch buffer fills, and at the end of the run.
//! * A write or flush that finds the reader of `stdout` or `stderr` gone
//!   (`EPIPE`) delivers any write waiting on the other healthy stream first,
//!   then ends the run quietly with exit status `141` (`READER_GONE_STATUS`).
//! * Any other write or flush failure surfaces as `StreamWriteError::Failed`,
//!   which becomes catchable `core.problem.StreamWriteFailed@1` at a call, or
//!   an unlocated error message on `stderr` with exit status `1` if found at
//!   end-of-run flush.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use flan::exec::{StreamWriteError, StreamWriter, io_error_to_stream_error};

#[cfg(not(unix))]
use std::io::Write;

/// Exit status when the reader of `stdout` or `stderr` goes away (`128 + 13`).
pub const READER_GONE_STATUS: u8 = 141;

/// Exit status when an end-of-run write or flush fails.
pub const WRITE_FAILED_STATUS: u8 = 1;

/// Batch buffer size for held-back `stdout` text in batch mode (64 KiB).
const STDOUT_BATCH_LIMIT: usize = 65_536;

/// Shared flag tracking whether the current interactive session entry wrote
/// output whose last byte was not `\n` (`FlanRepl.#wrotePartialLine`).
#[derive(Clone, Default)]
pub struct PartialLineFlag(Arc<AtomicBool>);

impl PartialLineFlag {
    pub fn reset(&self) {
        self.0.store(false, Ordering::SeqCst);
    }

    pub fn is_partial(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }

    pub fn note_bytes(&self, bytes: &[u8]) {
        if !bytes.is_empty() {
            self.0.store(!bytes.ends_with(b"\n"), Ordering::SeqCst);
        }
    }
}

/// Low-level synchronous descriptor write abstraction so `StandardStreams` can
/// write directly to Unix fds 1 and 2 in production and to mock sinks in tests.
pub trait RawFdIo: Send {
    fn write_fd(&mut self, fd: i32, bytes: &[u8]) -> Result<(), StreamWriteError>;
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
            return Err(StreamWriteError::Failed("EIO".to_string()));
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

struct StreamsInner {
    io: Box<dyn RawFdIo>,
    hold_stdout: bool,
    stdout_buf: Vec<u8>,
    partial: Option<PartialLineFlag>,
}

impl StreamsInner {
    fn flush_held_before(
        &mut self,
        waiting_fd: i32,
        waiting_bytes: &[u8],
    ) -> Result<(), StreamWriteError> {
        if self.stdout_buf.is_empty() {
            return Ok(());
        }
        let held = std::mem::take(&mut self.stdout_buf);
        match self.io.write_fd(1, &held) {
            Ok(()) => Ok(()),
            Err(StreamWriteError::ReaderGone) => {
                // Deliver what the waiting write to the other healthy stream
                // was about to write before ending with status 141.
                if waiting_fd != 1 && !waiting_bytes.is_empty() {
                    let _ = self.io.write_fd(waiting_fd, waiting_bytes);
                }
                Err(StreamWriteError::ReaderGone)
            }
            Err(e) => Err(e),
        }
    }

    fn write_text(&mut self, fd: i32, bytes: &[u8]) -> Result<(), StreamWriteError> {
        if let Some(ref flag) = self.partial {
            flag.note_bytes(bytes);
        }
        if fd == 1 && self.hold_stdout {
            self.stdout_buf.extend_from_slice(bytes);
            if self.stdout_buf.len() >= STDOUT_BATCH_LIMIT {
                return self.flush_held_before(1, &[]);
            }
            return Ok(());
        }
        self.flush_held_before(fd, bytes)?;
        self.io.write_fd(fd, bytes)
    }

    fn write_bytes(&mut self, fd: i32, bytes: &[u8]) -> Result<(), StreamWriteError> {
        if let Some(ref flag) = self.partial {
            flag.note_bytes(bytes);
        }
        self.flush_held_before(fd, bytes)?;
        self.io.write_fd(fd, bytes)
    }

    fn flush(&mut self) -> Result<(), StreamWriteError> {
        self.flush_held_before(1, &[])
    }

    fn write_stderr_direct(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.io.write_fd(2, bytes)
    }
}

/// Shared handle coordinating `stdout` and `stderr` across the host CLI and
/// the Flan session's `stdout` / `stderr` grants.
#[derive(Clone)]
pub struct StandardStreams {
    inner: Arc<Mutex<StreamsInner>>,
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
                stdout_buf: Vec::new(),
                partial,
            })),
        }
    }

    /// Returns a [`StreamWriter`] handle targeting `stdout` (`fd = 1`).
    pub fn stdout_grant(&self) -> Box<dyn StreamWriter> {
        Box::new(GrantStreamWriter {
            streams: self.clone(),
            fd: 1,
        })
    }

    /// Returns a [`StreamWriter`] handle targeting `stderr` (`fd = 2`).
    pub fn stderr_grant(&self) -> Box<dyn StreamWriter> {
        Box::new(GrantStreamWriter {
            streams: self.clone(),
            fd: 2,
        })
    }

    /// Writes text to `stdout` (buffered if `hold_stdout` is enabled).
    pub fn write_stdout_text(&self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.inner
            .lock()
            .expect("streams mutex not poisoned")
            .write_text(1, bytes)
    }

    /// Writes text to `stderr`, flushing any held-back `stdout` first (and
    /// still delivering `bytes` to `stderr` if flushing `stdout` hits `EPIPE`).
    pub fn write_stderr_text(&self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.inner
            .lock()
            .expect("streams mutex not poisoned")
            .write_text(2, bytes)
    }

    /// Writes a diagnostic/error line to `stderr` (with trailing `\n`),
    /// returning `Err(READER_GONE_STATUS)` on `EPIPE` and swallowing any other
    /// write failure on `stderr` (since the diagnostic has nowhere else to go).
    pub fn write_stderr_line(&self, line: &str) -> Result<(), u8> {
        let mut msg = Vec::with_capacity(line.len() + 1);
        msg.extend_from_slice(line.as_bytes());
        msg.push(b'\n');
        match self.write_stderr_text(&msg) {
            Ok(()) | Err(StreamWriteError::Failed(_)) => Ok(()),
            Err(StreamWriteError::ReaderGone) => Err(READER_GONE_STATUS),
        }
    }

    /// Flushes any held-back `stdout` at the end of a run, mapping `EPIPE` to
    /// `141` and any other write failure to an unlocated message on `stderr`
    /// with exit status `1`.
    pub fn finish_run(&self, current_status: u8) -> u8 {
        if current_status == READER_GONE_STATUS {
            return READER_GONE_STATUS;
        }
        let mut guard = self.inner.lock().expect("streams mutex not poisoned");
        match guard.flush() {
            Ok(()) => current_status,
            Err(StreamWriteError::ReaderGone) => READER_GONE_STATUS,
            Err(StreamWriteError::Failed(why)) => {
                let msg = format!("Cannot write to `stdout`: {why}.\n");
                match guard.write_stderr_direct(msg.as_bytes()) {
                    Err(StreamWriteError::ReaderGone) => READER_GONE_STATUS,
                    _ => WRITE_FAILED_STATUS,
                }
            }
        }
    }
}

struct GrantStreamWriter {
    streams: StandardStreams,
    fd: i32,
}

impl StreamWriter for GrantStreamWriter {
    fn write_text(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.streams
            .inner
            .lock()
            .expect("streams mutex not poisoned")
            .write_text(self.fd, bytes)
    }

    fn write_bytes(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.streams
            .inner
            .lock()
            .expect("streams mutex not poisoned")
            .write_bytes(self.fd, bytes)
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
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use flan::exec::StreamWriteError;

    use super::{READER_GONE_STATUS, RawFdIo, StandardStreams, WRITE_FAILED_STATUS};

    #[derive(Clone, Default)]
    struct MockIoState {
        stdout: Vec<u8>,
        stderr: Vec<u8>,
        stdout_err: Option<StreamWriteError>,
        stderr_err: Option<StreamWriteError>,
    }

    struct MockIo(Arc<Mutex<MockIoState>>);

    impl RawFdIo for MockIo {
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
            stdout_err: Some(StreamWriteError::Failed("EBADF".to_string())),
            ..Default::default()
        }));
        let streams = StandardStreams::with_io(Box::new(MockIo(state.clone())), true, None);
        streams.write_stdout_text(b"x\n").unwrap();
        let status = streams.finish_run(0);
        assert_eq!(status, WRITE_FAILED_STATUS);
        assert_eq!(
            String::from_utf8(state.lock().unwrap().stderr.clone()).unwrap(),
            "Cannot write to `stdout`: EBADF.\n"
        );
    }

    #[test]
    fn stderr_ebadf_flushes_stdout_first_and_swallows_secondary_stderr_error() {
        let state = Arc::new(Mutex::new(MockIoState {
            stderr_err: Some(StreamWriteError::Failed("EBADF".to_string())),
            ..Default::default()
        }));
        let streams = StandardStreams::with_io(Box::new(MockIo(state.clone())), true, None);
        streams.write_stdout_text(b"x\n").unwrap();
        assert_eq!(
            streams.write_stderr_text(b"y\n"),
            Err(StreamWriteError::Failed("EBADF".to_string()))
        );
        assert_eq!(state.lock().unwrap().stdout, b"x\n");
        // Diagnostic line on broken stderr does not panic or return 141.
        assert_eq!(streams.write_stderr_line("err"), Ok(()));
    }

    #[test]
    fn write_bytes_flushes_and_fails_immediately() {
        let state = Arc::new(Mutex::new(MockIoState {
            stdout_err: Some(StreamWriteError::Failed("EBADF".to_string())),
            ..Default::default()
        }));
        let streams = StandardStreams::with_io(Box::new(MockIo(state)), true, None);
        let mut grant = streams.stdout_grant();
        assert_eq!(
            grant.write_bytes(b"A\n"),
            Err(StreamWriteError::Failed("EBADF".to_string()))
        );
    }
}
