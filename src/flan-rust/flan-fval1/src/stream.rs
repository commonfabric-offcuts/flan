//! Incremental UTF-8 byte buffering for streaming format parsers (`fval1`,
//! `json`, `jsonc`, and `fvj1`).
//!
//! Pulls chunks lazily on demand from a [`ByteChunkSource`] (doubling the
//! requested chunk size from `256` up to `65536` bytes), validates UTF-8
//! incrementally across chunk boundaries, and defers reporting an invalid
//! UTF-8 sequence until the caller actually attempts to inspect the byte at
//! that offset so valid values followed by arbitrary binary bytes succeed
//! without triggering premature decoding errors.

use flan_data_model::RuntimeError;
use flan_util::{FlanStringAtom, LineTally};

use crate::syntax_error::{SyntaxError, SyntaxLocation};

/// Initial chunk size pulled by series readers (`StreamProtocol.FIRST_PIECE_SIZE`).
pub const FIRST_PIECE_SIZE: usize = 256;

/// Maximum chunk size pulled once ramped up (`StreamProtocol.BLOCK_SIZE`).
pub const STREAM_BLOCK_SIZE: usize = 65_536;

/// Starting stream position for accurate error reporting when parsing a slice
/// of an input stream that may already have been partially read.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StreamOrigin {
    /// 0-based byte offset from the start of the stream (or rewindable wrapper).
    pub byte: usize,
    /// 1-based line number.
    pub line: usize,
    /// 1-based column number (in Unicode code points).
    pub column: usize,
    /// Whether the byte immediately before `byte` was `\r` (`0x0d`).
    pub after_cr: bool,
}

impl Default for StreamOrigin {
    fn default() -> Self {
        Self {
            byte: 0,
            line: 1,
            column: 1,
            after_cr: false,
        }
    }
}

/// Source of raw byte chunks for incremental streaming format parsers.
pub trait ByteChunkSource {
    /// Pulls the next chunk of raw bytes starting `offset` bytes from the start
    /// of this read, returning `Ok(None)` at EOF or `Err(RuntimeError)` on a
    /// stream error (`StreamClosed`, `StreamReadFailed`, `MarkLimitExceeded`).
    fn next_chunk(
        &mut self,
        offset: usize,
        max_bytes: usize,
    ) -> Result<Option<Vec<u8>>, RuntimeError>;

    /// Notifies the source that the parser will never rewind before
    /// `byte_floor` (decoded UTF-8 byte offset from the start of the read),
    /// allowing rolling-mark sources to release earlier marks promptly.
    fn release_before(&mut self, _byte_floor: usize) {}
}

/// Error returned while parsing from a [`ByteChunkSource`].
#[derive(Clone, Debug)]
pub enum StreamParseError {
    /// Input was not well-formed UTF-8 or violated the format's syntax.
    Syntax(SyntaxError),
    /// Reading from the underlying stream failed (closed, I/O error, or mark limit).
    Runtime(RuntimeError),
}

impl From<SyntaxError> for StreamParseError {
    fn from(err: SyntaxError) -> Self {
        Self::Syntax(err)
    }
}

impl From<RuntimeError> for StreamParseError {
    fn from(err: RuntimeError) -> Self {
        Self::Runtime(err)
    }
}

/// Incremental UTF-8 buffer backed by a [`ByteChunkSource`].
///
/// Maintains a contiguous valid-UTF-8 byte buffer (`buf`) that grows lazily as
/// offsets are requested. If an invalid UTF-8 byte sequence is encountered in a
/// pulled chunk, its valid prefix is appended to `buf` and the error offset is
/// recorded in `pending_utf8_err`; the error is only latched into `stream_err`
/// if the caller requests a byte at or past that offset.
pub struct StreamUtf8Buf<'a> {
    source: &'a mut dyn ByteChunkSource,
    origin: StreamOrigin,
    path: Option<&'a FlanStringAtom>,
    buf: Vec<u8>,
    pending: [u8; 4],
    pending_len: usize,
    fed: usize,
    piece: usize,
    rewind_floor: usize,
    eof: bool,
    pending_utf8_err: Option<usize>,
    stream_err: Option<StreamParseError>,
}

impl<'a> StreamUtf8Buf<'a> {
    /// Creates a streaming UTF-8 buffer starting at `origin`.
    pub fn new(
        source: &'a mut dyn ByteChunkSource,
        path: Option<&'a FlanStringAtom>,
        origin: StreamOrigin,
        initial_piece: usize,
    ) -> Self {
        Self {
            source,
            origin,
            path,
            buf: Vec::new(),
            pending: [0; 4],
            pending_len: 0,
            fed: 0,
            piece: initial_piece.clamp(1, STREAM_BLOCK_SIZE),
            rewind_floor: 0,
            eof: false,
            pending_utf8_err: None,
            stream_err: None,
        }
    }

    /// Updates the earliest decoded UTF-8 byte offset the parser may still
    /// rewind to, forwarded to [`ByteChunkSource::release_before`] before
    /// pulling subsequent chunks.
    #[inline]
    pub fn set_rewind_floor(&mut self, floor: usize) {
        self.rewind_floor = floor;
    }

    /// Returns the starting [`StreamOrigin`].
    #[inline]
    pub const fn origin(&self) -> StreamOrigin {
        self.origin
    }

    /// Returns the valid UTF-8 bytes decoded so far.
    #[inline]
    pub fn bytes(&self) -> &[u8] {
        &self.buf
    }

    /// Returns whether a stream or UTF-8 error has been latched.
    #[inline]
    pub fn has_error(&self) -> bool {
        self.stream_err.is_some()
    }

    /// Takes any latched stream or UTF-8 error.
    #[inline]
    pub fn take_error(&mut self) -> Option<StreamParseError> {
        self.stream_err.take()
    }

    /// Computes a [`SyntaxLocation`] for `byte_offset` within `self.buf`,
    /// starting from `self.origin`.
    #[cold]
    pub fn location_at(&self, byte_offset: usize) -> SyntaxLocation {
        let mut end = byte_offset.min(self.buf.len());
        let text = std::str::from_utf8(&self.buf).expect("StreamUtf8Buf holds valid UTF-8");
        while end > 0 && !text.is_char_boundary(end) {
            end -= 1;
        }
        let mut tally =
            LineTally::starting_at(self.origin.line, self.origin.column, self.origin.after_cr);
        tally.add_str(&text[..end]);
        let pos = tally.position();
        SyntaxLocation {
            path: self.path.cloned(),
            line: Some(pos.line),
            column: Some(pos.column),
        }
    }

    /// Ensures that byte index `idx` is present in `self.buf`, pulling chunks
    /// lazily if needed. Returns `true` if `idx < self.buf.len()`, or `false`
    /// on EOF or error (with any error latched in `self.stream_err`).
    #[inline]
    pub fn ensure_at(&mut self, idx: usize) -> bool {
        if idx < self.buf.len() {
            return true;
        }
        self.ensure_slow(idx)
    }

    /// Returns the byte at `idx`, pulling chunks lazily if needed.
    #[inline]
    pub fn byte_at(&mut self, idx: usize) -> Option<u8> {
        if self.ensure_at(idx) {
            Some(self.buf[idx])
        } else {
            None
        }
    }

    /// Returns `true` if the bytes starting at `pos` match ASCII/UTF-8 `prefix`,
    /// pulling only enough bytes to decide.
    pub fn starts_with_at(&mut self, pos: usize, prefix: &[u8]) -> bool {
        for (i, &expected) in prefix.iter().enumerate() {
            let Some(actual) = self.byte_at(pos + i) else {
                return false;
            };
            if actual != expected {
                return false;
            }
        }
        true
    }

    #[cold]
    fn ensure_slow(&mut self, idx: usize) -> bool {
        if self.stream_err.is_some() {
            return false;
        }
        while idx >= self.buf.len() {
            if let Some(err_off) = self.pending_utf8_err {
                let loc = self.location_at(err_off);
                self.stream_err = Some(StreamParseError::Syntax(SyntaxError::invalid_utf8(
                    self.origin.byte + err_off,
                    loc,
                )));
                return false;
            }
            if self.eof {
                return false;
            }
            self.source.release_before(self.rewind_floor);
            match self.source.next_chunk(self.fed, self.piece) {
                Err(re) => {
                    self.stream_err = Some(StreamParseError::Runtime(re));
                    return false;
                }
                Ok(None) => {
                    self.eof = true;
                    if self.pending_len > 0 {
                        self.pending_utf8_err = Some(self.buf.len());
                        continue;
                    }
                    return false;
                }
                Ok(Some(chunk)) => {
                    if chunk.is_empty() {
                        continue;
                    }
                    self.fed += chunk.len();
                    self.piece = (self.piece * 2).min(STREAM_BLOCK_SIZE);
                    self.decode_chunk(&chunk);
                }
            }
        }
        true
    }

    fn decode_chunk(&mut self, chunk: &[u8]) {
        let mut slice = chunk;
        if self.pending_len > 0 {
            let take = (4 - self.pending_len).min(slice.len());
            let mut tmp = [0u8; 4];
            tmp[..self.pending_len].copy_from_slice(&self.pending[..self.pending_len]);
            tmp[self.pending_len..self.pending_len + take].copy_from_slice(&slice[..take]);
            let total = self.pending_len + take;
            match std::str::from_utf8(&tmp[..total]) {
                Ok(s) => {
                    self.buf.extend_from_slice(s.as_bytes());
                    self.pending_len = 0;
                    slice = &slice[take..];
                }
                Err(e) => {
                    let good = e.valid_up_to();
                    if good > 0 {
                        debug_assert!(good > self.pending_len);
                        self.buf.extend_from_slice(&tmp[..good]);
                        let used_from_chunk = good - self.pending_len;
                        self.pending_len = 0;
                        slice = &slice[used_from_chunk..];
                    } else if e.error_len().is_none() {
                        self.pending[..total].copy_from_slice(&tmp[..total]);
                        self.pending_len = total;
                        return;
                    } else {
                        self.pending_len = 0;
                        self.pending_utf8_err = Some(self.buf.len());
                        return;
                    }
                }
            }
        }

        if slice.is_empty() {
            return;
        }
        match std::str::from_utf8(slice) {
            Ok(valid) => self.buf.extend_from_slice(valid.as_bytes()),
            Err(e) => {
                let good = e.valid_up_to();
                if good > 0 {
                    self.buf.extend_from_slice(&slice[..good]);
                }
                if e.error_len().is_none() {
                    let rem = &slice[good..];
                    self.pending[..rem.len()].copy_from_slice(rem);
                    self.pending_len = rem.len();
                } else {
                    self.pending_utf8_err = Some(self.buf.len());
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use flan_data_model::Value;

    use crate::{
        ByteChunkSource, StreamOrigin, StreamParseError, parse_next_from_stream,
        parse_one_from_stream,
    };

    struct ChunkListSource {
        chunks: Vec<Vec<u8>>,
        calls: usize,
        offset_consumed: usize,
    }

    impl ChunkListSource {
        fn new(chunks: Vec<Vec<u8>>) -> Self {
            Self {
                chunks,
                calls: 0,
                offset_consumed: 0,
            }
        }
    }

    impl ByteChunkSource for ChunkListSource {
        fn next_chunk(
            &mut self,
            offset: usize,
            _max_bytes: usize,
        ) -> Result<Option<Vec<u8>>, flan_data_model::RuntimeError> {
            assert_eq!(offset, self.offset_consumed);
            if self.calls >= self.chunks.len() {
                return Ok(None);
            }
            let c = self.chunks[self.calls].clone();
            self.calls += 1;
            self.offset_consumed += c.len();
            Ok(Some(c))
        }
    }

    #[test]
    fn streaming_fval1_handles_split_utf8_and_deferred_invalid_bytes() {
        // 3-byte UTF-8 `€` (e2 82 ac) split 1 byte per chunk inside a string,
        // followed immediately by invalid UTF-8 bytes that must NOT trigger
        // because the string closes before them.
        let mut src = ChunkListSource::new(vec![
            vec![b'"', 0xe2],
            vec![0x82],
            vec![0xac, b'"', 0xff, 0x00],
        ]);
        let (val, consumed) =
            parse_next_from_stream(&mut src, Some(&"pipe".into()), StreamOrigin::default())
                .unwrap();
        assert!(
            val.expect("string value")
                .data_equals(&Value::string("€"))
                .unwrap()
        );
        assert_eq!(consumed, 5);
        assert_eq!(src.calls, 3);

        // Truncated UTF-8 at EOF reports exact byte offset and line/column from origin.
        let mut trunc = ChunkListSource::new(vec![vec![b'\n', b'a', 0xe2, 0x82]]);
        let origin = StreamOrigin {
            byte: 10,
            line: 2,
            column: 1,
            after_cr: true,
        };
        let err = parse_one_from_stream(&mut trunc, Some(&"in".into()), origin).unwrap_err();
        let StreamParseError::Syntax(syn) = err else {
            panic!("expected syntax error");
        };
        // Leading `\n` completes preceding `\r`, so `a` is at 2:1 and 0xe2 is at 2:2 (byte 12).
        assert_eq!(syn.message, "Invalid UTF-8 byte sequence at byte 12.");
        assert_eq!(syn.location.line, Some(2));
        assert_eq!(syn.location.column, Some(2));
    }

    #[test]
    fn streaming_fval1_returns_value_immediately_on_slow_pipe() {
        // Chunk 1 has "123 ", chunk 2 would only arrive later on a slow pipe.
        let mut src = ChunkListSource::new(vec![b"123 ".to_vec(), b"456".to_vec()]);
        let (val, consumed) =
            parse_next_from_stream(&mut src, Some(&"pipe".into()), StreamOrigin::default())
                .unwrap();
        assert!(
            val.expect("int value")
                .data_equals(&Value::int(123))
                .unwrap()
        );
        assert_eq!(consumed, 3);
        assert_eq!(src.calls, 1, "must not pull chunk 2 before returning 123");
    }
}
