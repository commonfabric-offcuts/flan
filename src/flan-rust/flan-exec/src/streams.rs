//! Host input streams, rewindable input streams, stream marks, and the
//! `FileSystem` grant, based on the JS implementation's `InputStreamState`,
//! `FabricInputStream`, `ByteTally`, `RewindableState`,
//! `FabricRewindableInputStream`, `FabricStreamMark`, and `FabricFileSystem`.

use std::collections::VecDeque;
use std::fmt;
use std::io::{self, Read};
use std::sync::{Arc, Mutex};

use flan_data_model::{MAX_BLOB_LENGTH, MAX_SYMBOL_LENGTH, Problem, RuntimeError};
use flan_fval1::{ByteChunkSource, StreamOrigin};
use flan_util::{FlanString, FlanStringAtom};
use num_bigint::BigInt;

use crate::io_failure::{CloseError, IoTarget, errno_code_of, io_failed};
use crate::problem_err;
use crate::runtime_value::{OutputStreamHandle, StreamWriteError, StreamWriter};
use crate::session::EvalError;
use crate::vats::VatId;

/// Block size for `RewindableState` history ring (64 KiB).
const REWIND_BLOCK_SIZE: usize = 65_536;

/// Converts a stream name to an optional `Symbol`-sized `objectName` field for
/// stream problems (`StreamClosed`, `IoFailed`, `StreamReadStopped`).
pub(crate) fn stream_object_name(name: &FlanStringAtom) -> Option<FlanStringAtom> {
    if name.code_point_len() <= MAX_SYMBOL_LENGTH {
        Some(name.clone())
    } else {
        None
    }
}

/// Gets what an operation on a stream is on, by the stream's name, which is a file's path
/// for a file which a program opened.
pub(crate) fn target_of(name: &FlanStringAtom, is_file: bool) -> IoTarget {
    if is_file {
        IoTarget::File((**name).clone())
    } else {
        IoTarget::Stream(name.clone())
    }
}

/// How many bytes a plain input stream asks its source for at a time. It's the same in the
/// JS, as which reads ask the host for more is something which a program can find out.
const READ_BLOCK_SIZE: usize = 65_536;

/// Error returned by a host [`ByteSource`] when reading fails.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StreamReadError {
    /// Reading was interrupted by the host (for example, `Ctrl-C` in an
    /// interactive session).
    Interrupted,
    /// Any other host read failure, reported as `IoFailed`, which a program can catch.
    Failed {
        /// The host's error code (e.g., `"EIO"`, `"EBADF"`), if it gave one.
        code: Option<String>,
    },
    /// Flushing held-back output before a read failed, reported as
    /// `IoFailed` of the write (or `ReaderGone` / `Interrupted`), without doing
    /// the read.
    FlushWrite(StreamWriteError),
}

impl StreamReadError {
    /// Creates a read failure with the given error code.
    pub fn failed(code: impl Into<String>) -> Self {
        Self::Failed {
            code: Some(code.into()),
        }
    }

    /// Converts an [`io::Error`] into a [`StreamReadError`].
    pub fn from_io(err: &io::Error) -> Self {
        Self::Failed {
            code: errno_code_of(err),
        }
    }
}

/// Error returned by a host [`FileOpener`] when it cannot open a file, or tell
/// what is at a path.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FileOpenError {
    /// Optional host error code (e.g., `"ENOENT"`, `"EISDIR"`).
    pub code: Option<String>,
}

impl FileOpenError {
    /// Creates a failure with an optional error code.
    pub fn new(code: Option<String>) -> Self {
        Self {
            code: code.filter(|s| !s.is_empty()),
        }
    }

    /// Converts an [`io::Error`] into a [`FileOpenError`].
    pub fn from_io(err: &io::Error) -> Self {
        Self::new(errno_code_of(err))
    }
}

/// Host byte source backing an [`InputStreamHandle`].
pub trait ByteSource: Send {
    /// Reads some bytes into `buf` (blocking only until at least one byte or
    /// EOF arrives). Returns `Ok(0)` at EOF.
    fn read(&mut self, buf: &mut [u8]) -> Result<usize, StreamReadError>;

    /// Closes the underlying descriptor/resource if owned. Idempotent: whether or not it
    /// fails, a later call does nothing.
    fn close(&mut self) -> Result<(), CloseError> {
        Ok(())
    }
}

/// Empty byte source immediately returning EOF (used for default test sessions).
pub struct EmptyByteSource;

impl ByteSource for EmptyByteSource {
    fn read(&mut self, _buf: &mut [u8]) -> Result<usize, StreamReadError> {
        Ok(0)
    }
}

/// Adapts any [`Read`] + [`Send`] source into a [`ByteSource`].
pub struct IoByteSource<R: Read + Send>(pub R);

impl<R: Read + Send + 'static> IoByteSource<R> {
    /// Boxes `reader` as a `Box<dyn ByteSource>`.
    pub fn boxed(reader: R) -> Box<dyn ByteSource> {
        Box::new(Self(reader))
    }
}

impl<R: Read + Send> ByteSource for IoByteSource<R> {
    fn read(&mut self, buf: &mut [u8]) -> Result<usize, StreamReadError> {
        loop {
            match self.0.read(buf) {
                Ok(n) => return Ok(n),
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(StreamReadError::from_io(&e)),
            }
        }
    }
}

/// What there is at a path.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FileKind {
    /// An ordinary file.
    File,
    /// A directory.
    Directory,
    /// Anything else, such as a device or a pipe.
    Other,
}

impl FileKind {
    /// Returns the name by which a program knows the kind, that of a symbol.
    pub const fn name(self) -> &'static str {
        match self {
            Self::File => "file",
            Self::Directory => "directory",
            Self::Other => "other",
        }
    }
}

/// Host file-opening capability backing the `fileSystem` grant.
pub trait FileOpener: Send + Sync {
    /// Opens the file at `path` for reading.
    fn open_read(&self, path: &FlanString) -> Result<Box<dyn ByteSource>, FileOpenError>;

    /// Opens the file at `path` for writing (truncating unless `append` is
    /// `true`, creating the file if it does not exist).
    fn open_write(
        &self,
        path: &FlanString,
        append: bool,
    ) -> Result<Box<dyn StreamWriter>, FileOpenError>;

    /// Finds out what is at `path`, with symbolic links followed, or that there
    /// is nothing (`None`). This opens nothing.
    fn kind_of(&self, path: &FlanString) -> Result<Option<FileKind>, FileOpenError>;

    /// Makes an opener which takes the same paths, and reaches only what is at or
    /// under the directory at `path`, or with `follow_links`, what a link there
    /// leads to. See the reference's page on `FileSystem`.
    fn sub_directory(
        &self,
        path: &FlanString,
        follow_links: bool,
    ) -> Result<Arc<dyn FileOpener>, FileOpenError>;
}

/// A [`FileOpener`] which opens files only to read, by means of another. To open
/// one to write is always a failure with the code `EROFS`, whatever the path is, so
/// that the failure tells nothing of what is there. (A [`FileSystemHandle`] checks
/// for a path which no file can have before it calls its opener.)
struct ReadOnlyOpener(Arc<dyn FileOpener>);

impl FileOpener for ReadOnlyOpener {
    fn open_read(&self, path: &FlanString) -> Result<Box<dyn ByteSource>, FileOpenError> {
        self.0.open_read(path)
    }

    fn open_write(
        &self,
        _path: &FlanString,
        _append: bool,
    ) -> Result<Box<dyn StreamWriter>, FileOpenError> {
        Err(FileOpenError::new(Some("EROFS".to_string())))
    }

    fn kind_of(&self, path: &FlanString) -> Result<Option<FileKind>, FileOpenError> {
        self.0.kind_of(path)
    }

    fn sub_directory(
        &self,
        path: &FlanString,
        follow_links: bool,
    ) -> Result<Arc<dyn FileOpener>, FileOpenError> {
        Ok(Arc::new(Self(self.0.sub_directory(path, follow_links)?)))
    }
}

/// Default [`FileOpener`] used when a session is constructed without host file
/// system access (always fails with `EACCES`).
pub struct NoFileOpener;

impl FileOpener for NoFileOpener {
    fn open_read(&self, _path: &FlanString) -> Result<Box<dyn ByteSource>, FileOpenError> {
        Err(FileOpenError::new(Some("EACCES".to_string())))
    }

    fn open_write(
        &self,
        _path: &FlanString,
        _append: bool,
    ) -> Result<Box<dyn StreamWriter>, FileOpenError> {
        Err(FileOpenError::new(Some("EACCES".to_string())))
    }

    fn kind_of(&self, _path: &FlanString) -> Result<Option<FileKind>, FileOpenError> {
        Err(FileOpenError::new(Some("EACCES".to_string())))
    }

    fn sub_directory(
        &self,
        _path: &FlanString,
        _follow_links: bool,
    ) -> Result<Arc<dyn FileOpener>, FileOpenError> {
        Err(FileOpenError::new(Some("EACCES".to_string())))
    }
}

// ---------------------------------------------------------------------------
// InputStreamState & InputStreamHandle
// ---------------------------------------------------------------------------

/// The state of a plain input stream, which every stream made again from it in another vat
/// shares. It asks the source for a block of bytes at a time, and keeps those which are not
/// yet handed out, as the JS does (`InputStreamState`). So a read which those are enough
/// for doesn't ask the host for anything, nor have it write out what it holds back.
pub(crate) struct InputStreamState {
    source: Box<dyn ByteSource>,
    /// Bytes read from the source. Those from `start` on are not yet handed out.
    buffer: Vec<u8>,
    start: usize,
    source_name: Option<FlanStringAtom>,
    is_terminal: bool,
    /// Whether it's of a file which a program opened, and so is named by its path.
    is_file: bool,
    closed: bool,
    eof: bool,
}

impl InputStreamState {
    pub(crate) fn new(
        source: Box<dyn ByteSource>,
        source_name: Option<FlanStringAtom>,
        is_terminal: bool,
        closed: bool,
    ) -> Self {
        Self {
            source,
            buffer: Vec::new(),
            start: 0,
            source_name,
            is_terminal,
            is_file: false,
            closed,
            eof: false,
        }
    }

    pub(crate) fn source_name(&self) -> Option<&FlanStringAtom> {
        self.source_name.as_ref()
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.closed
    }

    pub(crate) fn is_terminal(&self) -> bool {
        self.is_terminal
    }

    /// Closes the stream, which `name` is the name of. What was read but not handed out is
    /// let go of. The stream is closed then even if the host fails.
    pub(crate) fn close(&mut self, name: &FlanStringAtom) -> Result<(), RuntimeError> {
        if self.closed {
            return Ok(());
        }
        self.closed = true;
        self.buffer = Vec::new();
        self.start = 0;
        self.source
            .close()
            .map_err(|e| io_failed("close", e.code, Some(target_of(name, self.is_file))))
    }

    pub(crate) fn check_open(&self, path: &FlanStringAtom) -> Result<(), RuntimeError> {
        if self.closed {
            return Err(problem_err(Problem::StreamClosed {
                object_name: stream_object_name(path),
                kind: FlanStringAtom::from("input"),
            }));
        }
        Ok(())
    }

    fn map_read_error(&self, name: &FlanStringAtom, err: StreamReadError) -> EvalError {
        match err {
            StreamReadError::Interrupted
            | StreamReadError::FlushWrite(StreamWriteError::Interrupted) => EvalError::Interrupted,
            StreamReadError::FlushWrite(StreamWriteError::ReaderGone) => EvalError::ReaderGone,
            StreamReadError::Failed { code } => {
                let target = target_of(name, self.is_file);
                EvalError::Runtime(io_failed("read", code, Some(target)))
            }
            StreamReadError::FlushWrite(StreamWriteError::Failed { target, code }) => {
                let target = target.unwrap_or_else(|| IoTarget::Stream("stdout".into()));
                EvalError::Runtime(io_failed("write", code, Some(target)))
            }
        }
    }

    /// Returns how many bytes are read and not yet handed out.
    fn available(&self) -> usize {
        self.buffer.len() - self.start
    }

    /// Reads from the source until at least `count` bytes are available, or the input ends,
    /// and returns whether that many are. If the source fails, what it gave before is kept.
    fn fill(&mut self, count: usize, path: &FlanStringAtom) -> Result<bool, EvalError> {
        while self.available() < count {
            if self.eof {
                return Ok(false);
            }
            if self.start >= self.available() {
                // So what this moves is never more than was handed out since the last time.
                self.buffer.drain(..self.start);
                self.start = 0;
            }
            let end = self.buffer.len();
            self.buffer.resize(end + READ_BLOCK_SIZE, 0);
            let result = self.source.read(&mut self.buffer[end..]);
            self.buffer.truncate(end + *result.as_ref().unwrap_or(&0));
            let n = result.map_err(|e| self.map_read_error(path, e))?;
            self.eof = n == 0;
        }
        Ok(true)
    }

    /// Hands out `count` bytes, which are available.
    fn take(&mut self, count: usize) -> Result<Vec<u8>, EvalError> {
        check_blob_len(count)?;
        let end = self.start + count;
        let bytes = if self.start == 0 && end == self.buffer.len() {
            std::mem::take(&mut self.buffer)
        } else {
            let bytes = self.buffer[self.start..end].to_vec();
            self.start = end;
            bytes
        };
        Ok(bytes)
    }

    pub(crate) fn read_byte(&mut self, path: &FlanStringAtom) -> Result<Option<u8>, EvalError> {
        self.check_open(path)?;
        if !self.fill(1, path)? {
            return Ok(None);
        }
        let byte = self.buffer[self.start];
        self.start += 1;
        Ok(Some(byte))
    }

    /// Reads up to `count` bytes (caller has checked open and `count > 0`).
    pub(crate) fn read_bytes(
        &mut self,
        count: usize,
        path: &FlanStringAtom,
    ) -> Result<Option<Vec<u8>>, EvalError> {
        self.check_open(path)?;
        // One byte more than a `blob` may have is enough to find that there are too many. It
        // saturates because the limit is `usize::MAX` where that is 32 bits, as in WASM.
        self.fill(count.min(MAX_BLOB_LENGTH.saturating_add(1)), path)?;
        match self.available() {
            0 => Ok(None),
            available => self.take(count.min(available)).map(Some),
        }
    }

    /// Hands out up to `max_bytes` of the bytes which are available, or if there are none,
    /// of those which one read from the source gives (caller has checked open and
    /// `max_bytes > 0`).
    pub(crate) fn read_some(
        &mut self,
        max_bytes: usize,
        path: &FlanStringAtom,
    ) -> Result<Option<Vec<u8>>, EvalError> {
        self.check_open(path)?;
        if !self.fill(1, path)? {
            return Ok(None);
        }
        self.take(max_bytes.min(self.available())).map(Some)
    }

    /// Reads all remaining bytes until EOF, returning an empty `Vec` at EOF.
    pub(crate) fn read_all(&mut self, path: &FlanStringAtom) -> Result<Vec<u8>, EvalError> {
        Ok(self.read_bytes(usize::MAX, path)?.unwrap_or_default())
    }
}

/// Reports `BlobTooLong` if a `blob` may not have `len` bytes. A reader of any number of
/// them checks once it has read more than may be.
fn check_blob_len(len: usize) -> Result<(), EvalError> {
    if len > MAX_BLOB_LENGTH {
        return Err(EvalError::Runtime(RuntimeError::blob_too_long()));
    }
    Ok(())
}

/// Handle to a Flan `InputStream` (`stdin` or an opened read file).
#[derive(Clone)]
pub struct InputStreamHandle {
    id: i64,
    uid: u64,
    vat_id: VatId,
    name: FlanStringAtom,
    source_name: FlanStringAtom,
    state: Arc<Mutex<InputStreamState>>,
}

impl fmt::Debug for InputStreamHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("InputStreamHandle")
            .field("id", &self.id)
            .field("name", &self.name)
            .finish()
    }
}

impl InputStreamHandle {
    /// Notes that the stream is of a file which a program opened, by its name.
    fn mark_as_file(&self) {
        self.state
            .lock()
            .expect("stream mutex not poisoned")
            .is_file = true;
    }

    /// Creates an open input stream backed by `source`.
    pub fn new(
        id: i64,
        name: impl Into<FlanStringAtom>,
        source: Box<dyn ByteSource>,
        is_terminal: bool,
    ) -> Self {
        Self::new_with_source_name(id, name, None, source, is_terminal)
    }

    /// Creates an open input stream backed by `source` with an optional
    /// distinct text source name (e.g., `"(stdin)"` for `stdin`).
    pub fn new_with_source_name(
        id: i64,
        name: impl Into<FlanStringAtom>,
        source_name: Option<FlanStringAtom>,
        source: Box<dyn ByteSource>,
        is_terminal: bool,
    ) -> Self {
        let name = name.into();
        let resolved_source_name = source_name.clone().unwrap_or_else(|| name.clone());
        Self {
            id,
            uid: 0,
            vat_id: VatId::ROOT,
            name,
            source_name: resolved_source_name,
            state: Arc::new(Mutex::new(InputStreamState::new(
                source,
                source_name,
                is_terminal,
                false,
            ))),
        }
    }

    /// Creates an open input stream owned by `vat_id`.
    pub(crate) fn new_in_vat(
        id: i64,
        vat_id: VatId,
        name: impl Into<FlanStringAtom>,
        source: Box<dyn ByteSource>,
        is_terminal: bool,
    ) -> Self {
        let name = name.into();
        Self {
            id,
            uid: 0,
            vat_id,
            source_name: name.clone(),
            name,
            state: Arc::new(Mutex::new(InputStreamState::new(
                source,
                None,
                is_terminal,
                false,
            ))),
        }
    }

    /// Creates an initially-closed input stream (used for `stdin` when `flan -`
    /// has already read the program from standard input).
    pub fn new_closed(id: i64, name: impl Into<FlanStringAtom>, is_terminal: bool) -> Self {
        Self::new_closed_with_source_name(id, name, None, is_terminal)
    }

    /// Creates an initially-closed input stream with an optional distinct text
    /// source name (e.g., `"(stdin)"` for `stdin`).
    pub fn new_closed_with_source_name(
        id: i64,
        name: impl Into<FlanStringAtom>,
        source_name: Option<FlanStringAtom>,
        is_terminal: bool,
    ) -> Self {
        let name = name.into();
        let resolved_source_name = source_name.clone().unwrap_or_else(|| name.clone());
        Self {
            id,
            uid: 0,
            vat_id: VatId::ROOT,
            name,
            source_name: resolved_source_name,
            state: Arc::new(Mutex::new(InputStreamState::new(
                Box::new(EmptyByteSource),
                source_name,
                is_terminal,
                true,
            ))),
        }
    }

    /// Remakes this input stream in another vat, sharing the underlying
    /// [`InputStreamState`] (buffered bytes, source name, EOF, and closed state).
    pub(crate) fn remake(&self, id: i64, uid: u64, vat_id: VatId) -> Self {
        let source_name = self
            .state
            .lock()
            .expect("input stream mutex not poisoned")
            .source_name()
            .cloned()
            .unwrap_or_else(|| self.name.clone());
        Self {
            id,
            uid,
            vat_id,
            name: self.name.clone(),
            source_name,
            state: Arc::clone(&self.state),
        }
    }

    /// Returns this stream's unique sequence number.
    pub const fn id(&self) -> i64 {
        self.id
    }

    /// Returns this handle's disambiguating UID (non-zero for internal remakes).
    pub const fn uid(&self) -> u64 {
        self.uid
    }

    /// Returns the vat that owns this stream handle.
    pub const fn vat_id(&self) -> VatId {
        self.vat_id
    }

    /// Returns this stream's own object name (`stdin`, a file path, etc.).
    pub fn name(&self) -> &FlanStringAtom {
        &self.name
    }

    /// Returns the name by which text read from this stream is located
    /// (`(stdin)` for standard input, otherwise the stream's own name).
    pub fn source_name(&self) -> &FlanStringAtom {
        &self.source_name
    }

    /// Returns whether this stream reads from a terminal.
    pub fn is_terminal(&self) -> bool {
        self.state
            .lock()
            .expect("input stream mutex not poisoned")
            .is_terminal()
    }

    /// Closes this stream (idempotent). It's closed then even if the host fails.
    pub fn close(&self) -> Result<(), RuntimeError> {
        self.state
            .lock()
            .expect("input stream mutex not poisoned")
            .close(&self.name)
    }

    /// Returns whether this stream has been closed.
    pub fn is_closed(&self) -> bool {
        self.state
            .lock()
            .expect("input stream mutex not poisoned")
            .is_closed()
    }

    /// Fails with `StreamClosed` if this stream is closed.
    pub fn check_open(&self) -> Result<(), RuntimeError> {
        self.state
            .lock()
            .expect("input stream mutex not poisoned")
            .check_open(&self.name)
    }

    /// Reads the next byte, or `None` at EOF.
    pub fn read_byte(&self) -> Result<Option<u8>, EvalError> {
        self.state
            .lock()
            .expect("input stream mutex not poisoned")
            .read_byte(&self.name)
    }

    /// Reads up to `count` bytes (caller validated `count > 0`), or `None` at EOF.
    pub fn read_bytes(&self, count: usize) -> Result<Option<Vec<u8>>, EvalError> {
        self.state
            .lock()
            .expect("input stream mutex not poisoned")
            .read_bytes(count, &self.name)
    }

    /// Reads some arrived bytes (1..=`max_bytes`, caller validated `max_bytes > 0`),
    /// or `None` at EOF.
    pub fn read_some(&self, max_bytes: usize) -> Result<Option<Vec<u8>>, EvalError> {
        self.state
            .lock()
            .expect("input stream mutex not poisoned")
            .read_some(max_bytes, &self.name)
    }

    /// Reads all remaining bytes until EOF.
    pub fn read_all(&self) -> Result<Vec<u8>, EvalError> {
        self.state
            .lock()
            .expect("input stream mutex not poisoned")
            .read_all(&self.name)
    }

    pub(crate) fn shared_state(&self) -> Arc<Mutex<InputStreamState>> {
        Arc::clone(&self.state)
    }
}

// ---------------------------------------------------------------------------
// ByteTally, RewindableState, RewindableInputStreamHandle, StreamMarkHandle
// ---------------------------------------------------------------------------

/// Byte-level 1-based line and column counter matching JS `ByteTally`:
/// counts `\r`, `\n`, and `\r\n` (even across chunk boundaries) as one line
/// break, and increments column on every non-UTF-8-continuation byte
/// `(b & 0xc0) != 0x80`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct ByteTally {
    pub(crate) line: usize,
    pub(crate) column: usize,
    pub(crate) after_cr: bool,
}

impl ByteTally {
    pub(crate) const fn new() -> Self {
        Self {
            line: 1,
            column: 1,
            after_cr: false,
        }
    }

    pub(crate) fn add_bytes(&mut self, bytes: &[u8]) {
        for &b in bytes {
            if self.after_cr && b == b'\n' {
                self.after_cr = false;
                continue;
            }
            if b == b'\r' {
                self.line += 1;
                self.column = 1;
                self.after_cr = true;
            } else if b == b'\n' {
                self.line += 1;
                self.column = 1;
                self.after_cr = false;
            } else {
                self.after_cr = false;
                if (b & 0xc0) != 0x80 {
                    self.column += 1;
                }
            }
        }
    }
}

/// Snapshot of `{ byte, line, column }` reported by `RewindableInputStream.location`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StreamLocation {
    /// 0-based byte offset from wrapper start.
    pub byte: usize,
    /// 1-based line number.
    pub line: usize,
    /// 1-based column number.
    pub column: usize,
}

#[derive(Clone, Copy, Debug)]
struct MarkRecord {
    id: u64,
    position: usize,
    tally: ByteTally,
    max_bytes: Option<usize>,
}

pub(crate) struct RewindableState {
    wrapped: Arc<Mutex<InputStreamState>>,
    blocks: VecDeque<Vec<u8>>,
    history_start: usize,
    history_end: usize,
    cursor: usize,
    tallied: usize,
    tally: ByteTally,
    marks: Vec<MarkRecord>,
    next_mark_id: u64,
    revision: u64,
    closed: bool,
    aborted: bool,
    closed_location: Option<StreamLocation>,
    ended: bool,
}

impl RewindableState {
    pub(crate) fn new(wrapped: Arc<Mutex<InputStreamState>>) -> Self {
        let already_closed = wrapped
            .lock()
            .expect("input stream mutex not poisoned")
            .is_closed();
        let mut state = Self {
            wrapped,
            blocks: VecDeque::new(),
            history_start: 0,
            history_end: 0,
            cursor: 0,
            tallied: 0,
            tally: ByteTally::new(),
            marks: Vec::new(),
            next_mark_id: 1,
            revision: 0,
            closed: false,
            aborted: false,
            closed_location: None,
            ended: false,
        };
        if already_closed {
            state.clear_on_close(false);
        }
        state
    }

    fn wrapped_is_closed(&self) -> bool {
        self.wrapped
            .lock()
            .expect("input stream mutex not poisoned")
            .is_closed()
    }

    pub(crate) fn is_closed(&self) -> bool {
        self.closed || self.wrapped_is_closed()
    }

    pub(crate) fn is_terminal(&self) -> bool {
        self.wrapped
            .lock()
            .expect("input stream mutex not poisoned")
            .is_terminal()
    }

    pub(crate) fn check_open(&mut self, path: &FlanStringAtom) -> Result<(), RuntimeError> {
        if self.is_closed() {
            if !self.closed {
                self.clear_on_close(false);
            }
            if self.aborted && !self.wrapped_is_closed() {
                return Err(problem_err(Problem::StreamReadStopped {
                    object_name: stream_object_name(path),
                    kind: FlanStringAtom::from("rewindable"),
                }));
            }
            return Err(problem_err(Problem::StreamClosed {
                object_name: stream_object_name(path),
                kind: FlanStringAtom::from("input"),
            }));
        }
        Ok(())
    }

    fn clear_on_close(&mut self, from_interrupt: bool) {
        if !from_interrupt {
            self.settle_tally();
        }
        self.closed_location = Some(StreamLocation {
            byte: self.cursor,
            line: self.tally.line,
            column: self.tally.column,
        });
        self.closed = true;
        if from_interrupt {
            self.aborted = true;
        }
        self.marks.clear();
        self.blocks.clear();
        self.history_start = self.cursor;
        self.history_end = self.cursor;
        self.revision = self.revision.wrapping_add(1);
    }

    pub(crate) fn close(&mut self, name: &FlanStringAtom) -> Result<(), RuntimeError> {
        if self.closed {
            return Ok(());
        }
        self.clear_on_close(false);
        self.wrapped
            .lock()
            .expect("input stream mutex not poisoned")
            .close(name)
    }

    pub(crate) fn abort_from_interrupt(&mut self) {
        if !self.closed {
            self.clear_on_close(true);
        }
    }

    fn settle_tally(&mut self) {
        while self.tallied < self.cursor {
            let slice = self.history_slice_at(self.tallied, self.cursor - self.tallied);
            debug_assert!(!slice.is_empty(), "untallied bytes must remain in history");
            let len = slice.len();
            let mut tally = self.tally;
            tally.add_bytes(slice);
            self.tally = tally;
            self.tallied += len;
        }
    }

    pub(crate) fn location(&mut self) -> StreamLocation {
        if self.wrapped_is_closed() && !self.closed {
            self.clear_on_close(false);
        }
        if let Some(loc) = self.closed_location {
            return loc;
        }
        self.settle_tally();
        StreamLocation {
            byte: self.cursor,
            line: self.tally.line,
            column: self.tally.column,
        }
    }

    pub(crate) fn origin(&mut self) -> StreamOrigin {
        self.settle_tally();
        StreamOrigin {
            byte: self.cursor,
            line: self.tally.line,
            column: self.tally.column,
            after_cr: self.tally.after_cr,
        }
    }

    fn history_slice_at(&self, abs: usize, max_len: usize) -> &[u8] {
        debug_assert!(abs >= self.history_start && abs < self.history_end);
        let rel = abs - self.history_start;
        let block_idx = rel / REWIND_BLOCK_SIZE;
        let in_block = rel % REWIND_BLOCK_SIZE;
        let block = &self.blocks[block_idx];
        let avail = block.len() - in_block;
        let take = avail.min(max_len);
        &block[in_block..in_block + take]
    }

    fn append_history(&mut self, mut data: &[u8]) {
        while !data.is_empty() {
            if self
                .blocks
                .back()
                .is_none_or(|b| b.len() == REWIND_BLOCK_SIZE)
            {
                self.blocks
                    .push_back(Vec::with_capacity(data.len().min(REWIND_BLOCK_SIZE)));
            }
            let tail = self.blocks.back_mut().expect("tail block exists");
            let space = REWIND_BLOCK_SIZE - tail.len();
            let take = space.min(data.len());
            tail.extend_from_slice(&data[..take]);
            self.history_end += take;
            data = &data[take..];
        }
    }

    fn trim_history(&mut self) {
        self.settle_tally();
        let mut floor = self.cursor;
        for m in &self.marks {
            if m.position < floor {
                floor = m.position;
            }
        }
        while let Some(front) = self.blocks.front() {
            if self.history_start + front.len() <= floor {
                let len = front.len();
                self.blocks.pop_front();
                self.history_start += len;
            } else {
                break;
            }
        }
    }

    fn effective_limit(&self) -> Option<(usize, usize)> {
        let mut best: Option<(usize, usize)> = None;
        for m in &self.marks {
            let Some(max_bytes) = m.max_bytes else {
                continue;
            };
            let ceil = m.position.saturating_add(max_bytes);
            best = match best {
                None => Some((ceil, max_bytes)),
                Some((bc, bm)) if ceil < bc || (ceil == bc && max_bytes < bm) => {
                    Some((ceil, max_bytes))
                }
                other => other,
            };
        }
        best
    }

    fn ensure_one_byte_at(&mut self, abs: usize, path: &FlanStringAtom) -> Result<bool, EvalError> {
        if abs < self.history_end {
            return Ok(true);
        }
        if self.ended {
            return Ok(false);
        }
        let res = self
            .wrapped
            .lock()
            .expect("input stream mutex not poisoned")
            .read_byte(path);
        let byte = match res {
            Ok(b) => b,
            Err(EvalError::Interrupted) => {
                self.abort_from_interrupt();
                return Err(EvalError::Interrupted);
            }
            Err(e) => return Err(e),
        };
        match byte {
            None => {
                self.ended = true;
                Ok(false)
            }
            Some(b) => {
                self.append_history(&[b]);
                Ok(true)
            }
        }
    }

    /// Peeks a non-empty chunk starting at absolute offset `abs` (at most
    /// `max_bytes` bytes), respecting active `maxBytes` limits, returning
    /// `Ok(None)` at EOF.
    fn view_at(
        &mut self,
        abs: usize,
        max_bytes: usize,
        path: &FlanStringAtom,
    ) -> Result<Option<Vec<u8>>, EvalError> {
        let effective_max = if let Some((ceil, limit_max)) = self.effective_limit() {
            if abs >= ceil {
                if self.ensure_one_byte_at(abs, path)? {
                    return Err(EvalError::Runtime(problem_err(
                        Problem::MarkLimitExceeded {
                            limit: BigInt::from(limit_max),
                        },
                    )));
                }
                return Ok(None);
            }
            max_bytes.min(ceil - abs)
        } else {
            max_bytes
        };

        if abs < self.history_end {
            return Ok(Some(self.history_slice_at(abs, effective_max).to_vec()));
        }
        if self.ended {
            return Ok(None);
        }
        let want = effective_max.min(REWIND_BLOCK_SIZE);
        let res = self
            .wrapped
            .lock()
            .expect("input stream mutex not poisoned")
            .read_some(want, path);
        let read_opt = match res {
            Ok(v) => v,
            Err(EvalError::Interrupted) => {
                self.abort_from_interrupt();
                return Err(EvalError::Interrupted);
            }
            Err(e) => return Err(e),
        };
        match read_opt {
            None => {
                self.ended = true;
                Ok(None)
            }
            Some(bytes) => {
                self.append_history(&bytes);
                Ok(Some(bytes))
            }
        }
    }

    pub(crate) fn peek_at(
        &mut self,
        offset: usize,
        max_bytes: usize,
        path: &FlanStringAtom,
    ) -> Result<Option<Vec<u8>>, EvalError> {
        self.check_open(path)?;
        let abs = self.cursor.saturating_add(offset);
        self.view_at(abs, max_bytes, path)
    }

    pub(crate) fn consume(&mut self, count: usize) {
        if count == 0 {
            return;
        }
        self.cursor += count;
        if self.marks.is_empty() {
            self.trim_history();
        }
    }

    fn tally_direct(&mut self, bytes: &[u8]) {
        self.settle_tally();
        self.tally.add_bytes(bytes);
        self.cursor += bytes.len();
        self.tallied = self.cursor;
        self.history_start = self.cursor;
        self.history_end = self.cursor;
    }

    pub(crate) fn read_byte(&mut self, path: &FlanStringAtom) -> Result<Option<u8>, EvalError> {
        self.check_open(path)?;
        if self.marks.is_empty() && self.cursor == self.history_end {
            let res = self
                .wrapped
                .lock()
                .expect("input stream mutex not poisoned")
                .read_byte(path);
            let opt = match res {
                Ok(v) => v,
                Err(EvalError::Interrupted) => {
                    self.abort_from_interrupt();
                    return Err(EvalError::Interrupted);
                }
                Err(e) => return Err(e),
            };
            return match opt {
                None => {
                    self.ended = true;
                    Ok(None)
                }
                Some(b) => {
                    self.tally_direct(&[b]);
                    Ok(Some(b))
                }
            };
        }
        let Some(chunk) = self.view_at(self.cursor, 1, path)? else {
            return Ok(None);
        };
        let b = chunk[0];
        self.consume(1);
        Ok(Some(b))
    }

    pub(crate) fn read_bytes(
        &mut self,
        limit: usize,
        path: &FlanStringAtom,
    ) -> Result<Option<Vec<u8>>, EvalError> {
        self.check_open(path)?;
        if self.marks.is_empty() && self.cursor == self.history_end {
            let res = self
                .wrapped
                .lock()
                .expect("input stream mutex not poisoned")
                .read_bytes(limit, path);
            let opt = match res {
                Ok(v) => v,
                Err(EvalError::Interrupted) => {
                    self.abort_from_interrupt();
                    return Err(EvalError::Interrupted);
                }
                Err(e) => return Err(e),
            };
            return match opt {
                None => {
                    self.ended = true;
                    Ok(None)
                }
                Some(bytes) => {
                    self.tally_direct(&bytes);
                    Ok(Some(bytes))
                }
            };
        }
        let Some(first) = self.view_at(self.cursor, limit, path)? else {
            return Ok(None);
        };
        if first.len() == limit {
            self.consume(limit);
            return Ok(Some(first));
        }
        let mut out = first;
        while out.len() < limit && out.len() <= MAX_BLOB_LENGTH {
            let Some(chunk) = self.view_at(self.cursor + out.len(), limit - out.len(), path)?
            else {
                break;
            };
            out.extend_from_slice(&chunk);
        }
        check_blob_len(out.len())?;
        self.consume(out.len());
        Ok(Some(out))
    }

    pub(crate) fn read_some(
        &mut self,
        limit: usize,
        path: &FlanStringAtom,
    ) -> Result<Option<Vec<u8>>, EvalError> {
        self.check_open(path)?;
        if self.marks.is_empty() && self.cursor == self.history_end {
            let res = self
                .wrapped
                .lock()
                .expect("input stream mutex not poisoned")
                .read_some(limit, path);
            let opt = match res {
                Ok(v) => v,
                Err(EvalError::Interrupted) => {
                    self.abort_from_interrupt();
                    return Err(EvalError::Interrupted);
                }
                Err(e) => return Err(e),
            };
            return match opt {
                None => {
                    self.ended = true;
                    Ok(None)
                }
                Some(bytes) => {
                    self.tally_direct(&bytes);
                    Ok(Some(bytes))
                }
            };
        }
        let Some(chunk) = self.view_at(self.cursor, limit, path)? else {
            return Ok(None);
        };
        self.consume(chunk.len());
        Ok(Some(chunk))
    }

    pub(crate) fn read_all(&mut self, path: &FlanStringAtom) -> Result<Vec<u8>, EvalError> {
        self.check_open(path)?;
        if self.marks.is_empty() && self.cursor == self.history_end {
            let res = self
                .wrapped
                .lock()
                .expect("input stream mutex not poisoned")
                .read_all(path);
            let bytes = match res {
                Ok(v) => v,
                Err(EvalError::Interrupted) => {
                    self.abort_from_interrupt();
                    return Err(EvalError::Interrupted);
                }
                Err(e) => return Err(e),
            };
            self.ended = true;
            self.tally_direct(&bytes);
            return Ok(bytes);
        }
        let mut out = Vec::new();
        while out.len() <= MAX_BLOB_LENGTH {
            let Some(chunk) = self.view_at(self.cursor + out.len(), REWIND_BLOCK_SIZE, path)?
            else {
                break;
            };
            out.extend_from_slice(&chunk);
        }
        check_blob_len(out.len())?;
        self.consume(out.len());
        Ok(out)
    }

    pub(crate) fn mark(
        &mut self,
        max_bytes: Option<usize>,
        path: &FlanStringAtom,
    ) -> Result<u64, RuntimeError> {
        self.check_open(path)?;
        self.settle_tally();
        let id = self.next_mark_id;
        self.next_mark_id += 1;
        self.marks.push(MarkRecord {
            id,
            position: self.cursor,
            tally: self.tally,
            max_bytes,
        });
        Ok(id)
    }

    pub(crate) fn is_mark_live(&mut self, mark_id: u64) -> bool {
        if self.wrapped_is_closed() && !self.closed {
            self.clear_on_close(false);
        }
        if self.closed {
            return false;
        }
        self.marks.iter().any(|m| m.id == mark_id)
    }

    pub(crate) fn rewind(
        &mut self,
        mark_id: u64,
        path: &FlanStringAtom,
    ) -> Result<(), RuntimeError> {
        self.check_open(path)?;
        let Some(&mark) = self.marks.iter().find(|m| m.id == mark_id) else {
            return Err(problem_err(Problem::MarkReleased {}));
        };
        self.cursor = mark.position;
        self.tally = mark.tally;
        self.tallied = mark.position;
        self.marks.retain(|m| m.position <= mark.position);
        self.revision = self.revision.wrapping_add(1);
        Ok(())
    }

    pub(crate) fn release(&mut self, mark_id: u64) {
        if self.wrapped_is_closed() && !self.closed {
            self.clear_on_close(false);
        }
        if self.closed {
            return;
        }
        let before = self.marks.len();
        self.marks.retain(|m| m.id != mark_id);
        if self.marks.len() != before {
            self.trim_history();
        }
    }
}

/// Handle to a Flan `RewindableInputStream`.
#[derive(Clone)]
pub struct RewindableInputStreamHandle {
    id: i64,
    vat_id: VatId,
    name: FlanStringAtom,
    source_name: FlanStringAtom,
    state: Arc<Mutex<RewindableState>>,
}

impl fmt::Debug for RewindableInputStreamHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("RewindableInputStreamHandle")
            .field("id", &self.id)
            .field("name", &self.name)
            .finish()
    }
}

impl RewindableInputStreamHandle {
    /// Wraps a plain [`InputStreamHandle`] with a new `RewindableState` and
    /// vat `iota` `id` named after the wrapped stream.
    pub fn wrap_input(id: i64, stream: &InputStreamHandle) -> Self {
        Self {
            id,
            vat_id: stream.vat_id(),
            name: stream.name().clone(),
            source_name: stream.source_name().clone(),
            state: Arc::new(Mutex::new(RewindableState::new(stream.shared_state()))),
        }
    }

    /// Wraps an existing [`RewindableInputStreamHandle`], sharing its
    /// `RewindableState` under a new vat `iota` `id`.
    pub fn wrap_rewindable(id: i64, stream: &Self) -> Self {
        Self {
            id,
            vat_id: stream.vat_id,
            name: stream.name.clone(),
            source_name: stream.source_name.clone(),
            state: Arc::clone(&stream.state),
        }
    }

    /// Returns this stream's unique sequence number.
    pub const fn id(&self) -> i64 {
        self.id
    }

    /// Returns the vat that owns this stream handle.
    pub const fn vat_id(&self) -> VatId {
        self.vat_id
    }

    /// Returns this stream's own object name (inherited from the wrapped stream).
    pub fn name(&self) -> &FlanStringAtom {
        &self.name
    }

    /// Returns the name by which text read from this stream is located
    /// (inherited from the wrapped stream).
    pub fn source_name(&self) -> &FlanStringAtom {
        &self.source_name
    }

    /// Returns whether this stream reads from a terminal.
    pub fn is_terminal(&self) -> bool {
        self.state
            .lock()
            .expect("rewindable mutex not poisoned")
            .is_terminal()
    }

    /// Returns `{ byte, line, column }` at the current cursor (or at close).
    pub fn location(&self) -> StreamLocation {
        self.state
            .lock()
            .expect("rewindable mutex not poisoned")
            .location()
    }

    /// Returns the current [`StreamOrigin`] (checks open first).
    pub(crate) fn checked_origin(&self) -> Result<StreamOrigin, RuntimeError> {
        let mut st = self.state.lock().expect("rewindable mutex not poisoned");
        st.check_open(&self.name)?;
        Ok(st.origin())
    }

    /// Closes this wrapper and its wrapped stream (idempotent). They're closed then even if
    /// the host fails.
    pub fn close(&self) -> Result<(), RuntimeError> {
        self.state
            .lock()
            .expect("rewindable mutex not poisoned")
            .close(&self.name)
    }

    /// Marks this wrapper closed after an interrupted read without closing the
    /// underlying plain stream.
    pub(crate) fn abort_from_interrupt(&self) {
        self.state
            .lock()
            .expect("rewindable mutex not poisoned")
            .abort_from_interrupt();
    }

    /// Fails with `StreamClosed` / `StreamReadStopped` if closed.
    pub fn check_open(&self) -> Result<(), RuntimeError> {
        self.state
            .lock()
            .expect("rewindable mutex not poisoned")
            .check_open(&self.name)
    }

    /// Reads the next byte, or `None` at EOF.
    pub fn read_byte(&self) -> Result<Option<u8>, EvalError> {
        self.state
            .lock()
            .expect("rewindable mutex not poisoned")
            .read_byte(&self.name)
    }

    /// Reads up to `count` bytes (caller validated `count > 0`), or `None` at EOF.
    pub fn read_bytes(&self, count: usize) -> Result<Option<Vec<u8>>, EvalError> {
        self.state
            .lock()
            .expect("rewindable mutex not poisoned")
            .read_bytes(count, &self.name)
    }

    /// Reads some arrived bytes (1..=`max_bytes`, caller validated `max_bytes > 0`),
    /// or `None` at EOF.
    pub fn read_some(&self, max_bytes: usize) -> Result<Option<Vec<u8>>, EvalError> {
        self.state
            .lock()
            .expect("rewindable mutex not poisoned")
            .read_some(max_bytes, &self.name)
    }

    /// Reads all remaining bytes until EOF.
    pub fn read_all(&self) -> Result<Vec<u8>, EvalError> {
        self.state
            .lock()
            .expect("rewindable mutex not poisoned")
            .read_all(&self.name)
    }

    /// Places a mark at the current cursor with optional `max_bytes` limit.
    pub fn mark(
        &self,
        mark_iota_id: i64,
        max_bytes: Option<usize>,
    ) -> Result<StreamMarkHandle, RuntimeError> {
        let mark_id = self
            .state
            .lock()
            .expect("rewindable mutex not poisoned")
            .mark(max_bytes, &self.name)?;
        Ok(StreamMarkHandle {
            id: mark_iota_id,
            vat_id: self.vat_id,
            mark_id,
            stream_name: self.name.clone(),
            state: Arc::clone(&self.state),
        })
    }

    pub(crate) fn peek_at(
        &self,
        offset: usize,
        max_bytes: usize,
    ) -> Result<Option<Vec<u8>>, EvalError> {
        self.state
            .lock()
            .expect("rewindable mutex not poisoned")
            .peek_at(offset, max_bytes, &self.name)
    }

    pub(crate) fn consume(&self, count: usize) {
        self.state
            .lock()
            .expect("rewindable mutex not poisoned")
            .consume(count);
    }
}

/// [`ByteChunkSource`] adapter pulling bytes from a [`RewindableInputStreamHandle`]
/// via `peek_at(offset, max_bytes)` without advancing its cursor until the
/// caller calls `consume(n)`.
pub(crate) struct RewindableChunkSource<'a> {
    stream: &'a RewindableInputStreamHandle,
    interrupted: bool,
    reader_gone: bool,
}

impl<'a> RewindableChunkSource<'a> {
    pub(crate) fn new(stream: &'a RewindableInputStreamHandle) -> Self {
        Self {
            stream,
            interrupted: false,
            reader_gone: false,
        }
    }

    pub(crate) const fn is_interrupted(&self) -> bool {
        self.interrupted
    }

    pub(crate) const fn is_reader_gone(&self) -> bool {
        self.reader_gone
    }
}

impl ByteChunkSource for RewindableChunkSource<'_> {
    fn next_chunk(
        &mut self,
        offset: usize,
        max_bytes: usize,
    ) -> Result<Option<Vec<u8>>, RuntimeError> {
        match self.stream.peek_at(offset, max_bytes) {
            Ok(chunk) => Ok(chunk),
            Err(EvalError::ReaderGone) => {
                self.reader_gone = true;
                let stdout = IoTarget::Stream("stdout".into());
                Err(io_failed("write", Some("EPIPE".to_string()), Some(stdout)))
            }
            Err(EvalError::Interrupted) => {
                self.interrupted = true;
                let target = IoTarget::Stream(self.stream.name().clone());
                Err(io_failed("read", Some("EINTR".to_string()), Some(target)))
            }
            Err(EvalError::Runtime(r)) => Err(r),
            Err(_) => unreachable!("peek_at only returns Runtime, Interrupted, or ReaderGone"),
        }
    }
}

/// [`ByteChunkSource`] adapter consuming chunks directly from a plain
/// [`InputStreamHandle`] or [`RewindableInputStreamHandle`] for `.readToEnd()`.
pub(crate) struct WholeChunkSource<'a> {
    kind: WholeChunkKind<'a>,
    interrupted: bool,
    reader_gone: bool,
}

enum WholeChunkKind<'a> {
    Plain(&'a InputStreamHandle),
    Rewindable(&'a RewindableInputStreamHandle),
}

impl<'a> WholeChunkSource<'a> {
    pub(crate) fn plain(stream: &'a InputStreamHandle) -> Self {
        Self {
            kind: WholeChunkKind::Plain(stream),
            interrupted: false,
            reader_gone: false,
        }
    }

    pub(crate) fn rewindable(stream: &'a RewindableInputStreamHandle) -> Self {
        Self {
            kind: WholeChunkKind::Rewindable(stream),
            interrupted: false,
            reader_gone: false,
        }
    }

    pub(crate) const fn is_interrupted(&self) -> bool {
        self.interrupted
    }

    pub(crate) const fn is_reader_gone(&self) -> bool {
        self.reader_gone
    }
}

impl ByteChunkSource for WholeChunkSource<'_> {
    fn next_chunk(
        &mut self,
        _offset: usize,
        max_bytes: usize,
    ) -> Result<Option<Vec<u8>>, RuntimeError> {
        let (res, name) = match self.kind {
            WholeChunkKind::Plain(s) => (s.read_some(max_bytes), s.name()),
            WholeChunkKind::Rewindable(s) => (s.read_some(max_bytes), s.name()),
        };
        match res {
            Ok(chunk) => Ok(chunk),
            Err(EvalError::ReaderGone) => {
                self.reader_gone = true;
                let stdout = IoTarget::Stream("stdout".into());
                Err(io_failed("write", Some("EPIPE".to_string()), Some(stdout)))
            }
            Err(EvalError::Interrupted) => {
                self.interrupted = true;
                let target = IoTarget::Stream(name.clone());
                Err(io_failed("read", Some("EINTR".to_string()), Some(target)))
            }
            Err(EvalError::Runtime(r)) => Err(r),
            Err(_) => unreachable!("read_some only returns Runtime, Interrupted, or ReaderGone"),
        }
    }
}

/// Handle to a Flan `StreamMark`.
#[derive(Clone)]
pub struct StreamMarkHandle {
    id: i64,
    vat_id: VatId,
    mark_id: u64,
    stream_name: FlanStringAtom,
    state: Arc<Mutex<RewindableState>>,
}

impl fmt::Debug for StreamMarkHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("StreamMarkHandle")
            .field("id", &self.id)
            .field("mark_id", &self.mark_id)
            .finish()
    }
}

impl StreamMarkHandle {
    /// Returns this mark's unique sequence number.
    pub const fn id(&self) -> i64 {
        self.id
    }

    /// Returns the vat that owns this mark handle.
    pub const fn vat_id(&self) -> VatId {
        self.vat_id
    }

    /// Returns whether this mark is still live (`isLive` getter).
    pub fn is_live(&self) -> bool {
        self.state
            .lock()
            .expect("rewindable mutex not poisoned")
            .is_mark_live(self.mark_id)
    }

    /// Rewinds the stream to this mark (keeping this mark live and invalidating
    /// marks strictly past its position).
    pub fn rewind(&self) -> Result<(), RuntimeError> {
        self.state
            .lock()
            .expect("rewindable mutex not poisoned")
            .rewind(self.mark_id, &self.stream_name)
    }

    /// Releases this mark (idempotent).
    pub fn release(&self) {
        self.state
            .lock()
            .expect("rewindable mutex not poisoned")
            .release(self.mark_id);
    }
}

// ---------------------------------------------------------------------------
// FileSystemHandle
// ---------------------------------------------------------------------------

enum OpenedFile {
    Input(InputStreamHandle),
    Output(OutputStreamHandle),
}

impl OpenedFile {
    fn close(&self) -> Result<(), RuntimeError> {
        match self {
            Self::Input(s) => s.close(),
            Self::Output(s) => s.close(),
        }
    }

    /// Gets the number of the stream, each of which takes its vat's next one as it's opened.
    fn id(&self) -> i64 {
        match self {
            Self::Input(s) => s.id(),
            Self::Output(s) => s.id(),
        }
    }
}

/// Closes each of some files, and gives the failures, in order.
fn close_in_order(files: Vec<OpenedFile>) -> Vec<RuntimeError> {
    files.iter().filter_map(|f| f.close().err()).collect()
}

/// Handle to a Flan `FileSystem` grant (`fileSystem`), tracking opened streams
/// so the host can close them at end-of-run or roll back streams opened during
/// an interrupted REPL entry.
#[derive(Clone)]
pub struct FileSystemHandle {
    id: i64,
    uid: u64,
    vat_id: VatId,
    opener: Arc<dyn FileOpener>,
    opened: Arc<Mutex<Vec<OpenedFile>>>,
}

impl fmt::Debug for FileSystemHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("FileSystemHandle")
            .field("id", &self.id)
            .finish()
    }
}

/// Gets the error code for a path which no file can have: `EILSEQ` for one with an
/// unpaired surrogate, `EINVAL` for any other with a NUL in it, and `ENOENT` for an
/// empty one, as POSIX has it. It is `None` for any other path.
fn code_of_bad_path(path: &FlanString) -> Option<&'static str> {
    match path.to_utf8() {
        None => Some("EILSEQ"),
        Some(text) if text.contains('\0') => Some("EINVAL"),
        Some(text) if text.is_empty() => Some("ENOENT"),
        Some(_) => None,
    }
}

/// Makes what gives the error of an operation on the file at a path for the failure of a
/// host's opener.
fn failure_at(operation: &str, path: &FlanString) -> impl Fn(FileOpenError) -> RuntimeError {
    move |error| io_failed(operation, error.code, Some(IoTarget::File(path.clone())))
}

impl FileSystemHandle {
    /// Creates a `FileSystem` handle with the given vat `iota` `id` and host
    /// [`FileOpener`].
    pub fn new(id: i64, opener: Arc<dyn FileOpener>) -> Self {
        Self::new_in_vat(id, VatId::ROOT, opener)
    }

    /// Creates a `FileSystem` handle owned by `vat_id`.
    pub(crate) fn new_in_vat(id: i64, vat_id: VatId, opener: Arc<dyn FileOpener>) -> Self {
        Self {
            id,
            uid: 0,
            vat_id,
            opener,
            opened: Arc::new(Mutex::new(Vec::new())),
        }
    }

    /// Remakes this `FileSystem` handle in another vat with its own list of
    /// opened files sharing the same host [`FileOpener`].
    pub(crate) fn remake(&self, id: i64, uid: u64, vat_id: VatId) -> Self {
        Self {
            id,
            uid,
            vat_id,
            opener: Arc::clone(&self.opener),
            opened: Arc::new(Mutex::new(Vec::new())),
        }
    }

    /// Makes a `FileSystem` handle of the same vat, with an opener which can do less
    /// than this one's. The two have one list of opened files, so whatever closes
    /// this one's closes the other's too.
    fn limited_to(&self, id: i64, opener: Arc<dyn FileOpener>) -> Self {
        Self {
            id,
            uid: 0,
            vat_id: self.vat_id,
            opener,
            opened: Arc::clone(&self.opened),
        }
    }

    /// Makes a `FileSystem` handle with the `iota` `id` which opens files only to
    /// read.
    pub fn read_only(&self, id: i64) -> Self {
        self.limited_to(id, Arc::new(ReadOnlyOpener(Arc::clone(&self.opener))))
    }

    /// Makes a `FileSystem` handle with the `iota` `id` which reaches only what is at
    /// or under the directory at `path` (see [`FileOpener::sub_directory`]). The
    /// failure is of a `stat`, as for [`Self::kind_of`].
    pub fn sub_directory(
        &self,
        path: &FlanString,
        follow_links: bool,
        id: i64,
    ) -> Result<Self, RuntimeError> {
        Self::check_path(path, "stat")?;
        let opener = self
            .opener
            .sub_directory(path, follow_links)
            .map_err(failure_at("stat", path))?;
        Ok(self.limited_to(id, opener))
    }

    /// Returns `true` if `other` wraps the exact same host [`FileOpener`].
    pub(crate) fn same_opener(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.opener, &other.opener)
    }

    /// Returns this grant's unique sequence number.
    pub const fn id(&self) -> i64 {
        self.id
    }

    /// Returns this handle's disambiguating UID (non-zero for internal remakes).
    pub const fn uid(&self) -> u64 {
        self.uid
    }

    /// Returns the vat that owns this `FileSystem` handle.
    pub const fn vat_id(&self) -> VatId {
        self.vat_id
    }

    /// Checks that `path` is one which a file can have, before any host call for
    /// `operation`. If it isn't, the failure is of that operation, with the code `EILSEQ`
    /// for a path with an unpaired surrogate, `EINVAL` for any other with a NUL in it, and
    /// `ENOENT` for an empty one.
    pub fn check_path(path: &FlanString, operation: &str) -> Result<(), RuntimeError> {
        match code_of_bad_path(path) {
            Some(code) => {
                let error = FileOpenError::new(Some(code.to_string()));
                Err(failure_at(operation, path)(error))
            }
            None => Ok(()),
        }
    }

    /// Opens `path` for reading, allocating a new [`InputStreamHandle`] with
    /// iota `stream_id` named `path`.
    pub fn open_read(
        &self,
        path: &FlanString,
        stream_id: i64,
    ) -> Result<InputStreamHandle, RuntimeError> {
        Self::check_path(path, "open")?;
        let source = self
            .opener
            .open_read(path)
            .map_err(failure_at("open", path))?;
        let handle =
            InputStreamHandle::new_in_vat(stream_id, self.vat_id, path.clone(), source, false);
        handle.mark_as_file();
        self.opened
            .lock()
            .expect("opened files mutex not poisoned")
            .push(OpenedFile::Input(handle.clone()));
        Ok(handle)
    }

    /// Opens `path` for writing (truncating unless `append`), allocating a new
    /// [`OutputStreamHandle`] with iota `stream_id` named `path`.
    pub fn open_write(
        &self,
        path: &FlanString,
        append: bool,
        stream_id: i64,
    ) -> Result<OutputStreamHandle, RuntimeError> {
        Self::check_path(path, "open")?;
        let writer = self
            .opener
            .open_write(path, append)
            .map_err(failure_at("open", path))?;
        let handle = OutputStreamHandle::with_stream_writer_in_vat(
            stream_id,
            self.vat_id,
            path.clone(),
            writer,
            false,
            None,
        );
        handle.mark_as_file();
        self.opened
            .lock()
            .expect("opened files mutex not poisoned")
            .push(OpenedFile::Output(handle.clone()));
        Ok(handle)
    }

    /// Finds out what is at `path`, or that there is nothing (`None`), opening
    /// nothing. The failure is of a `stat`. The host is not asked about a path which no
    /// file can have (see [`Self::check_path`]).
    pub fn kind_of(&self, path: &FlanString) -> Result<Option<FileKind>, RuntimeError> {
        // The code for an empty path is one which means that nothing is there.
        if path.is_empty() {
            return Ok(None);
        }
        Self::check_path(path, "stat")?;
        self.opener.kind_of(path).map_err(failure_at("stat", path))
    }

    /// Returns a watermark of currently tracked opened files (for REPL rollback).
    pub fn watermark(&self) -> usize {
        self.opened
            .lock()
            .expect("opened files mutex not poisoned")
            .len()
    }

    /// Closes and drops all files opened since `watermark`, and gives the failures, in
    /// order. One which can't be closed doesn't keep the rest from being closed.
    #[must_use = "a failure which no call raises is to be passed on"]
    pub fn close_since(&self, watermark: usize) -> Vec<RuntimeError> {
        close_in_order(self.take_since(watermark))
    }

    /// Closes all tracked open files (called when a program ends), and gives the failures, in
    /// order.
    #[must_use = "a failure which no call raises is to be passed on"]
    pub fn close_all(&self) -> Vec<RuntimeError> {
        self.close_since(0)
    }

    /// Closes all the files opened through any of several file systems of one vat, in the
    /// order they were opened, and gives the failures, in that order.
    pub(crate) fn close_all_of<'a>(
        file_systems: impl Iterator<Item = &'a Self>,
    ) -> Vec<RuntimeError> {
        let mut opened: Vec<OpenedFile> = file_systems.flat_map(|fs| fs.take_since(0)).collect();
        opened.sort_by_key(OpenedFile::id);
        close_in_order(opened)
    }

    fn take_since(&self, watermark: usize) -> Vec<OpenedFile> {
        let mut list = self.opened.lock().expect("opened files mutex not poisoned");
        let start = watermark.min(list.len());
        list.drain(start..).collect()
    }
}
