//! Generalized UTF-8 string representation for Flan `string` and `symbol`
//! values.
//!
//! A Flan string is a sequence of Unicode code points (`0..=0x10ffff`),
//! surrogates (`0xd800..=0xdfff`) included, with no code point changed by what
//! is beside it. A Rust [`String`] cannot hold surrogates, so we encode strings
//! as _generalized UTF-8_ (a superset of UTF-8 in which every surrogate takes
//! its 3-byte UTF-8-like encoding, and a lead surrogate directly before a trail
//! surrogate stays two 3-byte sequences rather than merging — unlike strict
//! WTF-8, which forbids a split surrogate pair).
//!
//! Because generalized UTF-8 preserves code point order in byte order (a
//! supplementary scalar value is 4 bytes, `F0..F4`, while a split surrogate
//! pair is two 3-byte sequences starting with `ED`), [`Wtf8String`]'s `Ord`
//! implementation compares raw bytes directly and matches Flan's code-point
//! ordering for strings, symbols, and sorted record keys.

use std::borrow::Cow;
use std::cmp::Ordering;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::sync::{Arc, LazyLock, OnceLock};

/// First surrogate code point (`U+D800`).
const SURROGATE_START: u32 = 0xd800;

/// Last surrogate code point (`U+DFFF`).
const SURROGATE_END: u32 = 0xdfff;

/// Highest valid Unicode code point (`U+10FFFF`).
pub const MAX_CODE_POINT: u32 = 0x10_ffff;

/// Returns the number of UTF-16 code units encoded in a well-formed UTF-8 or
/// WTF-8 byte slice (1 per 1..=3-byte sequence, 2 per 4-byte sequence).
pub fn wtf8_utf16_len(bytes: &[u8]) -> usize {
    if bytes.is_ascii() {
        return bytes.len();
    }

    // A chunk is short enough that a `u8` holds its count, at most 2 for each
    // byte, which lets the compiler count many bytes at a time.
    let mut units = 0usize;
    for chunk in bytes.chunks(127) {
        let mut chunk_units = 0u8;
        for &b in chunk {
            chunk_units += u8::from((b & 0xc0) != 0x80) + u8::from(b >= 0xf0);
        }
        units += usize::from(chunk_units);
    }
    units
}

/// Returns `true` if a well-formed UTF-8 or WTF-8 byte slice encodes more than
/// `max` UTF-16 code units, with an O(1) short-circuit whenever `bytes.len() <= max`
/// (since UTF-16 length never exceeds WTF-8 byte length).
pub fn exceeds_utf16_len(bytes: &[u8], max: usize) -> bool {
    bytes.len() > max && wtf8_utf16_len(bytes) > max
}

/// Returns `true` if `pos` is a valid WTF-8 code-point boundary in `bytes`.
#[inline]
pub fn is_wtf8_boundary(bytes: &[u8], pos: usize) -> bool {
    pos <= bytes.len() && (pos == bytes.len() || (bytes[pos] & 0xc0) != 0x80)
}

/// Decodes one well-formed WTF-8 code point starting at byte offset `pos`,
/// returning `(code_point, next_byte_offset)` or `None` if `pos` is at/past
/// the end of `bytes` or does not begin a valid WTF-8 sequence.
#[inline]
pub fn decode_wtf8_next(bytes: &[u8], pos: usize) -> Option<(u32, usize)> {
    let b0 = *bytes.get(pos)?;
    if b0 < 0x80 {
        return Some((u32::from(b0), pos + 1));
    }
    if (0xc2..=0xdf).contains(&b0) {
        let b1 = *bytes.get(pos + 1)?;
        if (b1 & 0xc0) != 0x80 {
            return None;
        }
        let cp = ((u32::from(b0 & 0x1f)) << 6) | u32::from(b1 & 0x3f);
        return Some((cp, pos + 2));
    }
    if (0xe0..=0xef).contains(&b0) {
        let b1 = *bytes.get(pos + 1)?;
        let b2 = *bytes.get(pos + 2)?;
        if (b1 & 0xc0) != 0x80 || (b2 & 0xc0) != 0x80 {
            return None;
        }
        if b0 == 0xe0 && b1 < 0xa0 {
            return None;
        }
        let cp =
            ((u32::from(b0 & 0x0f)) << 12) | ((u32::from(b1 & 0x3f)) << 6) | u32::from(b2 & 0x3f);
        return Some((cp, pos + 3));
    }
    if (0xf0..=0xf4).contains(&b0) {
        let b1 = *bytes.get(pos + 1)?;
        let b2 = *bytes.get(pos + 2)?;
        let b3 = *bytes.get(pos + 3)?;
        if (b1 & 0xc0) != 0x80 || (b2 & 0xc0) != 0x80 || (b3 & 0xc0) != 0x80 {
            return None;
        }
        if (b0 == 0xf0 && b1 < 0x90) || (b0 == 0xf4 && b1 >= 0x90) {
            return None;
        }
        let cp = ((u32::from(b0 & 0x07)) << 18)
            | ((u32::from(b1 & 0x3f)) << 12)
            | ((u32::from(b2 & 0x3f)) << 6)
            | u32::from(b3 & 0x3f);
        return Some((cp, pos + 4));
    }
    None
}

/// Error returned when a `u32` exceeds [`MAX_CODE_POINT`].
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct InvalidCodePoint(pub u32);

impl fmt::Display for InvalidCodePoint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "code point out of range: 0x{:x}", self.0)
    }
}

impl std::error::Error for InvalidCodePoint {}

/// Mutable builder for a [`Wtf8String`].
///
/// Stores generalized UTF-8: every code point (`0..=0x10ffff`), surrogates
/// included, is encoded directly without merging adjacent lead and trail
/// surrogates.
#[derive(Clone, Default, Eq, PartialEq, Ord, PartialOrd, Hash)]
pub struct Wtf8Buf {
    bytes: Vec<u8>,
}

impl Wtf8Buf {
    /// Creates an empty buffer.
    pub fn new() -> Self {
        Self { bytes: Vec::new() }
    }

    /// Creates an empty buffer with at least the specified byte capacity.
    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            bytes: Vec::with_capacity(capacity),
        }
    }

    /// Returns the number of encoded WTF-8 bytes.
    pub fn byte_len(&self) -> usize {
        self.bytes.len()
    }

    /// Returns `true` if the buffer is empty.
    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    /// Returns the raw WTF-8 bytes.
    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Appends a valid UTF-8 string slice.
    ///
    /// A valid `&str` cannot start with a trail surrogate, so appending its
    /// bytes preserves the WTF-8 invariant directly.
    pub fn push_str(&mut self, s: &str) {
        self.bytes.extend_from_slice(s.as_bytes());
    }

    /// Appends a Unicode scalar value.
    pub fn push_char(&mut self, c: char) {
        let mut buf = [0u8; 4];
        self.bytes
            .extend_from_slice(c.encode_utf8(&mut buf).as_bytes());
    }

    /// Appends a single Unicode code point (`0..=0x10ffff`), surrogates
    /// included, without merging adjacent surrogates.
    pub fn push_code_point(&mut self, cp: u32) -> Result<(), InvalidCodePoint> {
        if cp > MAX_CODE_POINT {
            return Err(InvalidCodePoint(cp));
        }

        encode_code_point(cp, &mut self.bytes);
        Ok(())
    }

    /// Appends another [`Wtf8String`] without merging surrogates across the
    /// boundary.
    pub fn push_wtf8(&mut self, other: &Wtf8String) {
        self.bytes.extend_from_slice(other.as_bytes());
    }

    /// Finishes building and returns an immutable [`Wtf8String`].
    pub fn into_string(self) -> Wtf8String {
        Wtf8String::from_valid_vec(self.bytes)
    }
}

impl From<&str> for Wtf8Buf {
    fn from(s: &str) -> Self {
        Self {
            bytes: s.as_bytes().to_vec(),
        }
    }
}

impl From<String> for Wtf8Buf {
    fn from(s: String) -> Self {
        Self {
            bytes: s.into_bytes(),
        }
    }
}

impl fmt::Debug for Wtf8Buf {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt_wtf8_debug(&self.bytes, f)
    }
}

/// Stride in code points between byte-offset checkpoints in a non-ASCII
/// [`Wtf8String`]'s code-point index.
const INDEX_STRIDE: usize = 32;

/// Maximum byte length stored inline inside [`Wtf8Inner`] without a separate
/// boxed slice or code-point index allocation. Matches the size of the `Heap`
/// variant so no bytes are wasted.
const INLINE_CAP: usize = 39;

/// Immutable code-point index for a long [`Wtf8String`].
enum CodePointIndex {
    /// Every byte is ASCII (`0x00..=0x7f`), so code-point index equals byte
    /// offset with no checkpoint table.
    Ascii,
    /// Non-ASCII string: `cp_len` total code points and `offsets[k]` storing
    /// the byte offset of code point `k * INDEX_STRIDE`.
    Checkpoints {
        cp_len: usize,
        offsets: Box<[usize]>,
    },
}

impl CodePointIndex {
    fn build(bytes: &[u8]) -> Self {
        if bytes.is_ascii() {
            return Self::Ascii;
        }
        let mut offsets = Vec::with_capacity(bytes.len() / INDEX_STRIDE + 1);
        let mut pos = 0usize;
        let mut cp_idx = 0usize;
        while pos < bytes.len() {
            if cp_idx.is_multiple_of(INDEX_STRIDE) {
                offsets.push(pos);
            }
            pos += sequence_len(bytes[pos]);
            cp_idx += 1;
        }
        Self::Checkpoints {
            cp_len: cp_idx,
            offsets: offsets.into_boxed_slice(),
        }
    }
}

enum Wtf8Inner {
    Inline {
        len: u8,
        buf: [u8; INLINE_CAP],
    },
    Heap {
        bytes: Box<[u8]>,
        /// The index, made when it is first needed.
        index: OnceLock<CodePointIndex>,
    },
}

impl Wtf8Inner {
    #[inline]
    fn as_bytes(&self) -> &[u8] {
        match self {
            Self::Inline { len, buf } => &buf[..usize::from(*len)],
            Self::Heap { bytes, .. } => bytes,
        }
    }
}

static EMPTY_WTF8: LazyLock<Wtf8String> = LazyLock::new(|| Wtf8String {
    inner: Arc::new(Wtf8Inner::Inline {
        len: 0,
        buf: [0; INLINE_CAP],
    }),
});

static ASCII_WTF8: LazyLock<[Wtf8String; 128]> = LazyLock::new(|| {
    std::array::from_fn(|b| {
        let mut buf = [0u8; INLINE_CAP];
        buf[0] = b as u8;
        Wtf8String {
            inner: Arc::new(Wtf8Inner::Inline { len: 1, buf }),
        }
    })
});

/// An immutable generalized UTF-8 string holding zero or more Unicode code
/// points, surrogates (including split surrogate pairs) included.
///
/// Cloning is O(1) via reference-counted storage. Ordering (`Ord`) compares raw
/// generalized UTF-8 bytes, which equals code point lexicographical order. A
/// long string has a code-point index, shared by its clones, so that `text[i]`
/// and finding the ends of `text[a..b]` are O(1). It is made when it is first
/// needed: a string which is only written, or joined to another, has none.
#[derive(Clone)]
pub struct Wtf8String {
    inner: Arc<Wtf8Inner>,
}

impl Wtf8String {
    /// Creates an empty [`Wtf8String`] without allocating.
    pub fn empty() -> Self {
        EMPTY_WTF8.clone()
    }

    /// Creates a one-code-point [`Wtf8String`] for an ASCII byte (`0..128`)
    /// without allocating.
    #[inline]
    pub fn from_ascii_byte(byte: u8) -> Self {
        debug_assert!(byte < 0x80);
        ASCII_WTF8[usize::from(byte & 0x7f)].clone()
    }

    /// Creates a one-code-point [`Wtf8String`] from `cp` (`0..=0x10ffff`).
    pub fn from_code_point(cp: u32) -> Result<Self, InvalidCodePoint> {
        if cp > MAX_CODE_POINT {
            return Err(InvalidCodePoint(cp));
        }
        if cp < 0x80 {
            return Ok(Self::from_ascii_byte(cp as u8));
        }
        let mut buf = [0u8; INLINE_CAP];
        let len = encode_code_point_into(cp, &mut buf);
        Ok(Self {
            inner: Arc::new(Wtf8Inner::Inline {
                len: len as u8,
                buf,
            }),
        })
    }

    /// Internal constructor from an already-validated WTF-8 byte slice.
    fn from_valid_bytes(bytes: &[u8]) -> Self {
        if bytes.is_empty() {
            return Self::empty();
        }
        if bytes.len() == 1 && bytes[0] < 0x80 {
            return Self::from_ascii_byte(bytes[0]);
        }
        if bytes.len() <= INLINE_CAP {
            let mut buf = [0u8; INLINE_CAP];
            buf[..bytes.len()].copy_from_slice(bytes);
            return Self {
                inner: Arc::new(Wtf8Inner::Inline {
                    len: bytes.len() as u8,
                    buf,
                }),
            };
        }
        Self {
            inner: Arc::new(Wtf8Inner::Heap {
                bytes: Box::from(bytes),
                index: OnceLock::new(),
            }),
        }
    }

    /// Internal constructor from an already-validated WTF-8 byte vector,
    /// avoiding an extra copy for long strings.
    fn from_valid_vec(bytes: Vec<u8>) -> Self {
        if bytes.is_empty() {
            return Self::empty();
        }
        if bytes.len() == 1 && bytes[0] < 0x80 {
            return Self::from_ascii_byte(bytes[0]);
        }
        if bytes.len() <= INLINE_CAP {
            let mut buf = [0u8; INLINE_CAP];
            buf[..bytes.len()].copy_from_slice(&bytes);
            return Self {
                inner: Arc::new(Wtf8Inner::Inline {
                    len: bytes.len() as u8,
                    buf,
                }),
            };
        }
        Self {
            inner: Arc::new(Wtf8Inner::Heap {
                bytes: bytes.into_boxed_slice(),
                index: OnceLock::new(),
            }),
        }
    }

    /// Creates a [`Wtf8String`] from a sequence of Unicode code points without
    /// merging adjacent surrogates.
    ///
    /// Returns [`InvalidCodePoint`] if any item exceeds `0x10ffff`.
    pub fn from_code_points(iter: impl IntoIterator<Item = u32>) -> Result<Self, InvalidCodePoint> {
        let mut buf = Wtf8Buf::new();
        for cp in iter {
            buf.push_code_point(cp)?;
        }
        Ok(buf.into_string())
    }

    /// Returns the raw WTF-8 bytes.
    #[inline]
    pub fn as_bytes(&self) -> &[u8] {
        self.inner.as_bytes()
    }

    /// Returns the number of encoded WTF-8 bytes.
    #[inline]
    pub fn byte_len(&self) -> usize {
        self.as_bytes().len()
    }

    /// Returns `true` if the string contains no code points.
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.as_bytes().is_empty()
    }

    /// Returns `Some(&str)` if the string contains no surrogates (that is, it
    /// is valid UTF-8), or `None` if it contains any surrogate.
    pub fn as_str(&self) -> Option<&str> {
        std::str::from_utf8(self.as_bytes()).ok()
    }

    /// Returns `true` if the string contains a lead surrogate
    /// (`0xd800..=0xdbff`) directly followed by a trail surrogate
    /// (`0xdc00..=0xdfff`).
    pub fn has_split_surrogate_pair(&self) -> bool {
        let bytes = self.as_bytes();
        let mut i = 0;
        while i + 6 <= bytes.len() {
            let Some(rel) = bytes[i..bytes.len() - 5].iter().position(|&b| b == 0xed) else {
                return false;
            };
            let pos = i + rel;
            if (0xa0..=0xaf).contains(&bytes[pos + 1])
                && bytes[pos + 3] == 0xed
                && (0xb0..=0xbf).contains(&bytes[pos + 4])
            {
                return true;
            }
            i = pos + 3;
        }
        false
    }

    /// Returns an iterator over the string's Unicode code points (`u32`).
    pub fn code_points(&self) -> Wtf8CodePoints<'_> {
        Wtf8CodePoints {
            bytes: self.as_bytes(),
            pos: 0,
        }
    }

    /// Returns an iterator over the string's Unicode code points starting at
    /// `byte_offset`, or `None` if `byte_offset` is not a valid code-point
    /// boundary.
    pub fn code_points_from(&self, byte_offset: usize) -> Option<Wtf8CodePoints<'_>> {
        let bytes = self.as_bytes();
        if !is_wtf8_boundary(bytes, byte_offset) {
            return None;
        }
        Some(Wtf8CodePoints {
            bytes,
            pos: byte_offset,
        })
    }

    /// Returns the number of Unicode code points in the string (O(1) on long
    /// strings).
    pub fn code_point_len(&self) -> usize {
        match &*self.inner {
            Wtf8Inner::Inline { len, buf } => {
                let bytes = &buf[..usize::from(*len)];
                if bytes.is_ascii() {
                    bytes.len()
                } else {
                    bytes.iter().filter(|&&b| (b & 0xc0) != 0x80).count()
                }
            }
            Wtf8Inner::Heap { bytes, index } => {
                match index.get_or_init(|| CodePointIndex::build(bytes)) {
                    CodePointIndex::Ascii => bytes.len(),
                    CodePointIndex::Checkpoints { cp_len, .. } => *cp_len,
                }
            }
        }
    }

    /// Returns the number of UTF-16 code units in the string (1 for BMP code
    /// points and unpaired surrogates, 2 for supplementary scalar values).
    pub fn utf16_len(&self) -> usize {
        wtf8_utf16_len(self.as_bytes())
    }

    /// Returns the byte offset of the `index`-th Unicode code point, or
    /// `self.byte_len()` if `index >= self.code_point_len()` (O(1)).
    pub fn byte_offset_of_code_point(&self, index: usize) -> usize {
        match &*self.inner {
            Wtf8Inner::Inline { len, buf } => {
                let bytes = &buf[..usize::from(*len)];
                if bytes.is_ascii() {
                    return index.min(bytes.len());
                }
                let mut pos = 0usize;
                let mut cp = 0usize;
                while pos < bytes.len() && cp < index {
                    pos += sequence_len(bytes[pos]);
                    cp += 1;
                }
                pos
            }
            Wtf8Inner::Heap { bytes, index: idx } => {
                match idx.get_or_init(|| CodePointIndex::build(bytes)) {
                    CodePointIndex::Ascii => index.min(bytes.len()),
                    CodePointIndex::Checkpoints { cp_len, offsets } => {
                        if index >= *cp_len {
                            return bytes.len();
                        }
                        let mut pos = offsets[index / INDEX_STRIDE];
                        for _ in 0..(index % INDEX_STRIDE) {
                            pos += sequence_len(bytes[pos]);
                        }
                        pos
                    }
                }
            }
        }
    }

    /// Returns the 0-based code-point index corresponding to a valid WTF-8
    /// `byte_offset` (clamped to `self.byte_len()`).
    ///
    /// O(1) for ASCII strings and O(log N) for non-ASCII long strings.
    pub fn code_point_index_of_byte(&self, byte_offset: usize) -> usize {
        match &*self.inner {
            Wtf8Inner::Inline { len, buf } => {
                let bytes = &buf[..usize::from(*len)];
                let target = byte_offset.min(bytes.len());
                if bytes.is_ascii() {
                    return target;
                }
                let mut pos = 0usize;
                let mut cp = 0usize;
                while pos < target {
                    pos += sequence_len(bytes[pos]);
                    cp += 1;
                }
                cp
            }
            Wtf8Inner::Heap { bytes, index: idx } => {
                let target = byte_offset.min(bytes.len());
                match idx.get_or_init(|| CodePointIndex::build(bytes)) {
                    CodePointIndex::Ascii => target,
                    CodePointIndex::Checkpoints { cp_len, offsets } => {
                        if target == bytes.len() {
                            return *cp_len;
                        }
                        let block = offsets
                            .partition_point(|&off| off <= target)
                            .saturating_sub(1);
                        let mut pos = offsets[block];
                        let mut cp = block * INDEX_STRIDE;
                        while pos < target {
                            pos += sequence_len(bytes[pos]);
                            cp += 1;
                        }
                        cp
                    }
                }
            }
        }
    }

    /// Returns the code point at the given 0-based code-point index, or `None`
    /// if `index` is out of bounds.
    ///
    /// O(1).
    pub fn code_point_at(&self, index: usize) -> Option<u32> {
        let bytes = self.as_bytes();
        let pos = self.byte_offset_of_code_point(index);
        if pos >= bytes.len() {
            return None;
        }
        Some(decode_one(&bytes[pos..]).0)
    }

    /// Returns the single-code-point [`Wtf8String`] at the given 0-based
    /// code-point index, or `None` if `index` is out of bounds.
    ///
    /// O(1), and allocation-free for ASCII code points.
    pub fn code_point_string_at(&self, index: usize) -> Option<Self> {
        let bytes = self.as_bytes();
        let pos = self.byte_offset_of_code_point(index);
        if pos >= bytes.len() {
            return None;
        }
        let first = bytes[pos];
        if first < 0x80 {
            return Some(Self::from_ascii_byte(first));
        }
        let len = sequence_len(first);
        Some(Self::from_valid_bytes(&bytes[pos..pos + len]))
    }

    /// Returns a slice spanning `[start..end)` in code-point indices, clamped
    /// to the string's length (returning an empty string if `start >= end`).
    pub fn slice_code_points(&self, start: usize, end: usize) -> Self {
        if start >= end {
            return Self::empty();
        }
        let bytes = self.as_bytes();
        let start_byte = self.byte_offset_of_code_point(start);
        if start_byte >= bytes.len() {
            return Self::empty();
        }
        let end_byte = self.byte_offset_of_code_point(end);
        if start_byte >= end_byte {
            return Self::empty();
        }
        Self::from_valid_bytes(&bytes[start_byte..end_byte])
    }

    /// Concatenates `self` and `other` without merging surrogates across the
    /// boundary.
    pub fn concat(&self, other: &Self) -> Self {
        if self.is_empty() {
            return other.clone();
        }
        if other.is_empty() {
            return self.clone();
        }

        let mut buf = Wtf8Buf::with_capacity(self.byte_len() + other.byte_len());
        buf.bytes.extend_from_slice(self.as_bytes());
        buf.push_wtf8(other);
        buf.into_string()
    }

    /// Returns a UTF-8 string view, replacing any unpaired surrogate with
    /// `U+FFFD` (replacement character).
    pub fn to_string_lossy(&self) -> Cow<'_, str> {
        if let Some(s) = self.as_str() {
            return Cow::Borrowed(s);
        }

        let mut out = String::with_capacity(self.byte_len());
        for cp in self.code_points() {
            match char::from_u32(cp) {
                Some(c) => out.push(c),
                None => out.push('\u{fffd}'),
            }
        }
        Cow::Owned(out)
    }
}

impl PartialEq for Wtf8String {
    #[inline]
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.inner, &other.inner) || self.as_bytes() == other.as_bytes()
    }
}

impl Eq for Wtf8String {}

impl PartialOrd for Wtf8String {
    #[inline]
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Wtf8String {
    #[inline]
    fn cmp(&self, other: &Self) -> Ordering {
        if Arc::ptr_eq(&self.inner, &other.inner) {
            Ordering::Equal
        } else {
            self.as_bytes().cmp(other.as_bytes())
        }
    }
}

impl Hash for Wtf8String {
    #[inline]
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.as_bytes().hash(state);
    }
}

impl Default for Wtf8String {
    fn default() -> Self {
        Self::empty()
    }
}

impl From<&str> for Wtf8String {
    fn from(s: &str) -> Self {
        Self::from_valid_bytes(s.as_bytes())
    }
}

impl From<String> for Wtf8String {
    fn from(s: String) -> Self {
        Self::from_valid_vec(s.into_bytes())
    }
}

impl From<Wtf8Buf> for Wtf8String {
    fn from(buf: Wtf8Buf) -> Self {
        buf.into_string()
    }
}

impl PartialEq<str> for Wtf8String {
    #[inline]
    fn eq(&self, other: &str) -> bool {
        self.as_bytes() == other.as_bytes()
    }
}

impl PartialEq<&str> for Wtf8String {
    #[inline]
    fn eq(&self, other: &&str) -> bool {
        self.as_bytes() == other.as_bytes()
    }
}

impl fmt::Debug for Wtf8String {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt_wtf8_debug(self.as_bytes(), f)
    }
}

/// Iterator over the Unicode code points (`u32`) of a [`Wtf8String`].
#[derive(Clone, Debug)]
pub struct Wtf8CodePoints<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl Iterator for Wtf8CodePoints<'_> {
    type Item = u32;

    fn next(&mut self) -> Option<u32> {
        if self.pos >= self.bytes.len() {
            return None;
        }
        let (cp, len) = decode_one(&self.bytes[self.pos..]);
        self.pos += len;
        Some(cp)
    }
}

/// Returns `true` if `cp` is any UTF-16 surrogate (`0xd800..=0xdfff`).
#[inline]
pub const fn is_surrogate(cp: u32) -> bool {
    cp >= SURROGATE_START && cp <= SURROGATE_END
}

/// Encodes a single code point (`0..=0x10ffff`) into `buf`, returning the
/// number of bytes written (`1..=4`).
fn encode_code_point_into(cp: u32, buf: &mut [u8]) -> usize {
    match cp {
        0x0000..=0x007f => {
            buf[0] = cp as u8;
            1
        }
        0x0080..=0x07ff => {
            buf[0] = 0xc0 | ((cp >> 6) as u8);
            buf[1] = 0x80 | ((cp & 0x3f) as u8);
            2
        }
        0x0800..=0xffff => {
            buf[0] = 0xe0 | ((cp >> 12) as u8);
            buf[1] = 0x80 | (((cp >> 6) & 0x3f) as u8);
            buf[2] = 0x80 | ((cp & 0x3f) as u8);
            3
        }
        0x1_0000..=0x10_ffff => {
            buf[0] = 0xf0 | ((cp >> 18) as u8);
            buf[1] = 0x80 | (((cp >> 12) & 0x3f) as u8);
            buf[2] = 0x80 | (((cp >> 6) & 0x3f) as u8);
            buf[3] = 0x80 | ((cp & 0x3f) as u8);
            4
        }
        _ => unreachable!("caller checked cp <= MAX_CODE_POINT"),
    }
}

/// Encodes a single code point (`0..=0x10ffff`) as 1 to 4 WTF-8 bytes.
fn encode_code_point(cp: u32, out: &mut Vec<u8>) {
    let mut buf = [0u8; 4];
    let len = encode_code_point_into(cp, &mut buf);
    out.extend_from_slice(&buf[..len]);
}

/// Returns the WTF-8 byte length of a code point from its leading byte.
#[inline]
const fn sequence_len(first: u8) -> usize {
    if first < 0x80 {
        1
    } else if first < 0xe0 {
        2
    } else if first < 0xf0 {
        3
    } else {
        4
    }
}

/// Decodes the first code point from a non-empty valid WTF-8 byte slice.
#[inline]
fn decode_one(bytes: &[u8]) -> (u32, usize) {
    let b0 = bytes[0];
    if b0 < 0x80 {
        (u32::from(b0), 1)
    } else if b0 < 0xe0 {
        let cp = (u32::from(b0 & 0x1f) << 6) | u32::from(bytes[1] & 0x3f);
        (cp, 2)
    } else if b0 < 0xf0 {
        let cp = (u32::from(b0 & 0x0f) << 12)
            | (u32::from(bytes[1] & 0x3f) << 6)
            | u32::from(bytes[2] & 0x3f);
        (cp, 3)
    } else {
        let cp = (u32::from(b0 & 0x07) << 18)
            | (u32::from(bytes[1] & 0x3f) << 12)
            | (u32::from(bytes[2] & 0x3f) << 6)
            | u32::from(bytes[3] & 0x3f);
        (cp, 4)
    }
}

/// Formats generalized UTF-8 bytes for `Debug`, escaping surrogates as
/// `\u{xxxx}`.
fn fmt_wtf8_debug(bytes: &[u8], f: &mut fmt::Formatter<'_>) -> fmt::Result {
    f.write_str("\"")?;
    let mut pos = 0;
    while pos < bytes.len() {
        let (cp, len) = decode_one(&bytes[pos..]);
        pos += len;
        match char::from_u32(cp) {
            Some(c) => {
                for esc in c.escape_debug() {
                    write!(f, "{esc}")?;
                }
            }
            None => {
                write!(f, "\\u{{{cp:x}}}")?;
            }
        }
    }
    f.write_str("\"")
}

#[cfg(test)]
mod tests {
    use super::{InvalidCodePoint, MAX_CODE_POINT, Wtf8Buf, Wtf8String};

    #[test]
    fn empty_and_utf8_round_trip() {
        let empty = Wtf8String::empty();
        assert!(empty.is_empty());
        assert_eq!(empty.code_point_len(), 0);
        assert_eq!(empty.as_str(), Some(""));

        let text = Wtf8String::from("héllo 😀");
        assert_eq!(text.as_str(), Some("héllo 😀"));
        assert_eq!(text.code_point_len(), 7);
        assert_eq!(text.code_point_at(1), Some('é' as u32));
        assert_eq!(text.code_point_at(6), Some(0x1f600));
        assert_eq!(text.code_point_at(7), None);
    }

    #[test]
    fn unpaired_surrogates_round_trip() {
        let s = Wtf8String::from_code_points([0x61, 0xd800, 0x62, 0xdfff, 0x63]).unwrap();
        assert_eq!(s.as_str(), None);
        assert_eq!(s.code_point_len(), 5);
        assert_eq!(
            s.code_points().collect::<Vec<_>>(),
            vec![0x61, 0xd800, 0x62, 0xdfff, 0x63]
        );
        assert_eq!(s.to_string_lossy(), "a\u{fffd}b\u{fffd}c");
        assert_eq!(format!("{s:?}"), "\"a\\u{d800}b\\u{dfff}c\"");
    }

    #[test]
    fn preserves_split_lead_and_trail_surrogates() {
        let s = Wtf8String::from_code_points([0xd83d, 0xde00, 0xdc00, 0xd800]).unwrap();
        assert_eq!(
            s.code_points().collect::<Vec<_>>(),
            vec![0xd83d, 0xde00, 0xdc00, 0xd800]
        );
        assert_eq!(s.code_point_len(), 4);
        assert_eq!(s.as_str(), None);
        assert!(s.has_split_surrogate_pair());
        assert_ne!(
            s,
            Wtf8String::from_code_points([0x1f600, 0xdc00, 0xd800]).unwrap()
        );
    }

    #[test]
    fn concat_keeps_surrogate_pair_split_across_boundary() {
        let lead = Wtf8String::from_code_points([0x61, 0xd83d]).unwrap();
        let trail = Wtf8String::from_code_points([0xde00, 0x62]).unwrap();
        let joined = lead.concat(&trail);
        assert_eq!(joined.as_str(), None);
        assert_eq!(
            joined.code_points().collect::<Vec<_>>(),
            vec![0x61, 0xd83d, 0xde00, 0x62]
        );
        assert_eq!(joined.code_point_len(), 4);
        assert!(joined.has_split_surrogate_pair());
        assert_ne!(joined, Wtf8String::from("a😀b"));

        // Reversed order has no split pair.
        let reversed = trail.concat(&lead);
        assert_eq!(
            reversed.code_points().collect::<Vec<_>>(),
            vec![0xde00, 0x62, 0x61, 0xd83d]
        );
        assert!(!reversed.has_split_surrogate_pair());
    }

    #[test]
    fn detects_split_surrogate_pairs() {
        assert!(!Wtf8String::empty().has_split_surrogate_pair());
        assert!(!Wtf8String::from("hello 😀").has_split_surrogate_pair());
        assert!(
            !Wtf8String::from_code_points([0xd83d])
                .unwrap()
                .has_split_surrogate_pair()
        );
        assert!(
            !Wtf8String::from_code_points([0xde00])
                .unwrap()
                .has_split_surrogate_pair()
        );
        assert!(
            !Wtf8String::from_code_points([0xde00, 0xd83d])
                .unwrap()
                .has_split_surrogate_pair()
        );
        assert!(
            !Wtf8String::from_code_points([0xd83d, 0xffff, 0xde00])
                .unwrap()
                .has_split_surrogate_pair()
        );
        assert!(
            !Wtf8String::from_code_points([0xd7ff, 0xdc00])
                .unwrap()
                .has_split_surrogate_pair()
        );
        assert!(
            !Wtf8String::from_code_points([0xdbff, 0xe000])
                .unwrap()
                .has_split_surrogate_pair()
        );
        assert!(
            Wtf8String::from_code_points([0xd800, 0xdc00])
                .unwrap()
                .has_split_surrogate_pair()
        );
        assert!(
            Wtf8String::from_code_points([0xdbff, 0xdfff])
                .unwrap()
                .has_split_surrogate_pair()
        );
        assert!(
            Wtf8String::from_code_points([0xd7ff, 0xd83d, 0xd83d, 0xde00])
                .unwrap()
                .has_split_surrogate_pair()
        );
    }

    #[test]
    fn rejects_out_of_range_code_point() {
        let mut buf = Wtf8Buf::new();
        assert_eq!(
            buf.push_code_point(MAX_CODE_POINT + 1),
            Err(InvalidCodePoint(0x11_0000))
        );
        assert!(buf.push_code_point(MAX_CODE_POINT).is_ok());

        // Infinite iterator (`size_hint().0 == usize::MAX`) must reject the
        // first invalid item immediately without allocating based on the hint.
        assert_eq!(
            Wtf8String::from_code_points(std::iter::repeat(0x11_0000)),
            Err(InvalidCodePoint(0x11_0000))
        );
    }

    #[test]
    fn byte_order_matches_code_point_order() {
        let cps = [
            0x0000, 0x007f, 0x0080, 0x07ff, 0x0800, 0xd7ff, 0xd800, 0xdbff, 0xdc00, 0xdfff, 0xe000,
            0xffff, 0x1_0000, 0x1f600, 0x10_ffff,
        ];
        let strings: Vec<Wtf8String> = cps
            .iter()
            .map(|&cp| Wtf8String::from_code_points([cp]).unwrap())
            .collect();

        for i in 0..strings.len() {
            for j in 0..strings.len() {
                assert_eq!(
                    strings[i].cmp(&strings[j]),
                    cps[i].cmp(&cps[j]),
                    "comparing U+{:04x} and U+{:04x}",
                    cps[i],
                    cps[j]
                );
            }
        }
    }

    #[test]
    fn slices_by_code_point() {
        let s = Wtf8String::from_code_points([0x61, 0x1f600, 0xd800, 0x62]).unwrap();
        assert_eq!(
            s.slice_code_points(1, 3).code_points().collect::<Vec<_>>(),
            vec![0x1f600, 0xd800]
        );
        assert_eq!(s.slice_code_points(0, 10), s);
        assert_eq!(s.slice_code_points(2, 2), Wtf8String::empty());
        assert_eq!(s.slice_code_points(3, 1), Wtf8String::empty());
    }

    #[test]
    fn counts_utf16_units_at_every_length() {
        // Text of each width of code point, split surrogate pairs, and a mix.
        let patterns: [&[u32]; 6] = [
            &[0x61],
            &[0xe9],
            &[0x4e2d],
            &[0x1f600],
            &[0xd83d, 0xde00],
            &[0x61, 0x1f600, 0xe9, 0xd83d, 0xde00, 0x4e2d, 0x1f600],
        ];

        for pattern in patterns {
            for len in 0..300 {
                let cps: Vec<u32> = pattern.iter().copied().cycle().take(len).collect();
                let expected: usize = cps.iter().map(|&cp| 1 + usize::from(cp > 0xffff)).sum();
                let text = Wtf8String::from_code_points(cps).unwrap();
                assert_eq!(text.utf16_len(), expected, "{pattern:x?} to {len}");
            }
        }
    }

    #[test]
    fn indexed_long_ascii_and_unicode_strings() {
        assert_eq!(
            std::mem::size_of::<Wtf8String>(),
            std::mem::size_of::<usize>()
        );

        // Long ASCII string (> INLINE_CAP): every index/offset/slice is exact.
        let ascii_raw: String = (0..256)
            .map(|i| char::from((b'a') + (i % 26) as u8))
            .collect();
        let ascii = Wtf8String::from(ascii_raw.as_str());
        assert_eq!(ascii.code_point_len(), 256);
        for (i, ch) in ascii_raw.chars().enumerate() {
            assert_eq!(ascii.byte_offset_of_code_point(i), i);
            assert_eq!(ascii.code_point_index_of_byte(i), i);
            assert_eq!(ascii.code_point_at(i), Some(ch as u32));
            assert_eq!(
                ascii.code_point_string_at(i),
                Some(Wtf8String::from_code_point(ch as u32).unwrap())
            );
        }
        assert_eq!(ascii.code_point_at(256), None);
        assert_eq!(ascii.code_point_string_at(256), None);
        assert_eq!(ascii.byte_offset_of_code_point(300), 256);
        assert_eq!(ascii.code_point_index_of_byte(300), 256);
        assert_eq!(ascii.slice_code_points(10, 70), &ascii_raw[10..70]);

        // Long mixed non-ASCII + unpaired-surrogate string spanning multiple
        // INDEX_STRIDE checkpoints (1-, 2-, 3-, and 4-byte WTF-8 sequences).
        let pattern: [u32; 5] = [b'x' as u32, 0x00e9, 0x4e2d, 0xd800, 0x1f600];
        let mut expected_cps = Vec::new();
        for _ in 0..40 {
            expected_cps.extend_from_slice(&pattern);
        }
        // Keep trailing unpaired surrogate separated from next lead by 'x'.
        let mixed = Wtf8String::from_code_points(expected_cps.iter().copied()).unwrap();
        assert_eq!(mixed.code_point_len(), expected_cps.len());

        let mut expected_byte = 0usize;
        for (i, &cp) in expected_cps.iter().enumerate() {
            assert_eq!(mixed.byte_offset_of_code_point(i), expected_byte);
            assert_eq!(mixed.code_point_index_of_byte(expected_byte), i);
            assert_eq!(mixed.code_point_at(i), Some(cp));
            assert_eq!(
                mixed.code_point_string_at(i),
                Some(Wtf8String::from_code_point(cp).unwrap())
            );
            expected_byte += match cp {
                0..=0x7f => 1,
                0x80..=0x7ff => 2,
                0x800..=0xffff => 3,
                _ => 4,
            };
        }
        assert_eq!(expected_byte, mixed.byte_len());
        assert_eq!(
            mixed.byte_offset_of_code_point(expected_cps.len()),
            mixed.byte_len()
        );
        assert_eq!(
            mixed.code_point_index_of_byte(mixed.byte_len()),
            expected_cps.len()
        );
        assert_eq!(mixed.code_point_at(expected_cps.len()), None);
        assert_eq!(mixed.code_point_string_at(expected_cps.len()), None);

        // Slice across multiple checkpoint blocks.
        let slice = mixed.slice_code_points(31, 133);
        assert_eq!(
            slice.code_points().collect::<Vec<_>>(),
            expected_cps[31..133]
        );
    }
}
