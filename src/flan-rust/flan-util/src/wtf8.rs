//! WTF-8 string representation for Flan `string` and `symbol` values.
//!
//! A Flan string is a sequence of Unicode code points (`0..=0x10ffff`),
//! unpaired surrogates (`0xd800..=0xdfff`) included. A Rust [`String`] cannot
//! hold unpaired surrogates, so we encode strings as well-formed WTF-8 (a
//! superset of UTF-8 in which unpaired surrogates take their 3-byte UTF-8-like
//! encoding, and adjacent lead and trail surrogates always merge into a single
//! 4-byte supplementary scalar value).
//!
//! Because WTF-8 preserves code point order in byte order, [`Wtf8String`]'s
//! `Ord` implementation compares raw bytes directly and matches Flan's
//! code-point ordering for strings, symbols, and sorted record keys.

use std::borrow::Cow;
use std::fmt;
use std::sync::Arc;

/// First surrogate code point (`U+D800`).
const SURROGATE_START: u32 = 0xd800;

/// First trail (low) surrogate code point (`U+DC00`).
const TRAIL_SURROGATE_START: u32 = 0xdc00;

/// Last surrogate code point (`U+DFFF`).
const SURROGATE_END: u32 = 0xdfff;

/// Highest valid Unicode code point (`U+10FFFF`).
pub const MAX_CODE_POINT: u32 = 0x10_ffff;

/// Returns the number of UTF-16 code units encoded in a well-formed UTF-8 or
/// WTF-8 byte slice (1 per 1..=3-byte sequence, 2 per 4-byte sequence).
pub fn wtf8_utf16_len(bytes: &[u8]) -> usize {
    let mut units = 0usize;
    for &b in bytes {
        if (b & 0xc0) != 0x80 {
            units += 1 + usize::from(b >= 0xf0);
        }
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
/// Maintains the WTF-8 well-formedness invariant: whenever a lead surrogate
/// (`0xd800..=0xdbff`) is followed by a trail surrogate (`0xdc00..=0xdfff`),
/// the pair is combined into a single supplementary scalar value.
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

    /// Appends a single Unicode code point (`0..=0x10ffff`), unpaired
    /// surrogates included.
    ///
    /// If the buffer ends with a lead surrogate and `cp` is a trail surrogate,
    /// they are merged into the corresponding supplementary scalar value.
    pub fn push_code_point(&mut self, cp: u32) -> Result<(), InvalidCodePoint> {
        if cp > MAX_CODE_POINT {
            return Err(InvalidCodePoint(cp));
        }

        if is_trail_surrogate(cp)
            && let Some(lead) = trailing_lead_surrogate(&self.bytes)
        {
            let combined = combine_surrogates(lead, cp);
            self.bytes.truncate(self.bytes.len() - 3);
            self.push_char(combined);
            return Ok(());
        }

        encode_code_point(cp, &mut self.bytes);
        Ok(())
    }

    /// Appends another [`Wtf8String`], merging a surrogate pair across the
    /// boundary if one forms.
    pub fn push_wtf8(&mut self, other: &Wtf8String) {
        let other_bytes = other.as_bytes();
        if other_bytes.is_empty() {
            return;
        }

        if let Some(lead) = trailing_lead_surrogate(&self.bytes)
            && let Some(trail) = leading_trail_surrogate(other_bytes)
        {
            let combined = combine_surrogates(lead, trail);
            self.bytes.truncate(self.bytes.len() - 3);
            self.push_char(combined);
            self.bytes.extend_from_slice(&other_bytes[3..]);
            return;
        }

        self.bytes.extend_from_slice(other_bytes);
    }

    /// Finishes building and returns an immutable [`Wtf8String`].
    pub fn into_string(self) -> Wtf8String {
        Wtf8String {
            bytes: Arc::from(self.bytes),
        }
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

/// An immutable WTF-8 string holding zero or more Unicode code points,
/// unpaired surrogates included.
///
/// Cloning is O(1) via reference-counted byte storage. Ordering (`Ord`)
/// compares raw WTF-8 bytes, which equals code point lexicographical order.
#[derive(Clone, Eq, PartialEq, Ord, PartialOrd, Hash)]
pub struct Wtf8String {
    bytes: Arc<[u8]>,
}

impl Wtf8String {
    /// Creates an empty [`Wtf8String`].
    pub fn empty() -> Self {
        Self {
            bytes: Arc::from([]),
        }
    }

    /// Creates a [`Wtf8String`] from a sequence of Unicode code points.
    ///
    /// Adjacent lead and trail surrogates merge into supplementary scalar
    /// values. Returns [`InvalidCodePoint`] if any item exceeds `0x10ffff`.
    pub fn from_code_points(iter: impl IntoIterator<Item = u32>) -> Result<Self, InvalidCodePoint> {
        let mut buf = Wtf8Buf::new();
        for cp in iter {
            buf.push_code_point(cp)?;
        }
        Ok(buf.into_string())
    }

    /// Returns the raw WTF-8 bytes.
    pub fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }

    /// Returns the number of encoded WTF-8 bytes.
    pub fn byte_len(&self) -> usize {
        self.bytes.len()
    }

    /// Returns `true` if the string contains no code points.
    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    /// Returns `Some(&str)` if the string contains no unpaired surrogates
    /// (that is, it is valid UTF-8), or `None` if it contains any unpaired
    /// surrogate.
    pub fn as_str(&self) -> Option<&str> {
        std::str::from_utf8(&self.bytes).ok()
    }

    /// Returns an iterator over the string's Unicode code points (`u32`).
    pub fn code_points(&self) -> Wtf8CodePoints<'_> {
        Wtf8CodePoints {
            bytes: &self.bytes,
            pos: 0,
        }
    }

    /// Returns an iterator over the string's Unicode code points starting at
    /// `byte_offset`, or `None` if `byte_offset` is not a valid code-point
    /// boundary.
    pub fn code_points_from(&self, byte_offset: usize) -> Option<Wtf8CodePoints<'_>> {
        if !is_wtf8_boundary(&self.bytes, byte_offset) {
            return None;
        }
        Some(Wtf8CodePoints {
            bytes: &self.bytes,
            pos: byte_offset,
        })
    }

    /// Returns the number of Unicode code points in the string.
    pub fn code_point_len(&self) -> usize {
        // Every code point starts with a byte that is not a UTF-8 continuation
        // byte (`10xxxxxx`, i.e., `0x80..=0xbf`).
        self.bytes.iter().filter(|&&b| (b & 0xc0) != 0x80).count()
    }

    /// Returns the number of UTF-16 code units in the string (1 for BMP code
    /// points and unpaired surrogates, 2 for supplementary scalar values).
    pub fn utf16_len(&self) -> usize {
        wtf8_utf16_len(&self.bytes)
    }

    /// Returns the code point at the given 0-based code-point index, or `None`
    /// if `index` is out of bounds.
    #[cfg(test)]
    pub(crate) fn code_point_at(&self, index: usize) -> Option<u32> {
        self.code_points().nth(index)
    }

    /// Returns a slice spanning `[start..end)` in code-point indices, clamped
    /// to the string's length (returning an empty string if `start >= end`).
    pub fn slice_code_points(&self, start: usize, end: usize) -> Self {
        if start >= end {
            return Self::empty();
        }

        let mut start_byte = self.bytes.len();
        let mut end_byte = self.bytes.len();
        let mut cp_idx = 0usize;
        let mut pos = 0usize;

        while pos < self.bytes.len() {
            if cp_idx == start {
                start_byte = pos;
            }
            if cp_idx == end {
                end_byte = pos;
                break;
            }
            pos += sequence_len(self.bytes[pos]);
            cp_idx += 1;
        }

        if start_byte >= end_byte {
            return Self::empty();
        }

        Self {
            bytes: Arc::from(&self.bytes[start_byte..end_byte]),
        }
    }

    /// Concatenates `self` and `other`, merging a surrogate pair across the
    /// boundary if one forms.
    pub fn concat(&self, other: &Self) -> Self {
        if self.is_empty() {
            return other.clone();
        }
        if other.is_empty() {
            return self.clone();
        }

        let mut buf = Wtf8Buf::with_capacity(self.byte_len() + other.byte_len());
        buf.bytes.extend_from_slice(&self.bytes);
        buf.push_wtf8(other);
        buf.into_string()
    }

    /// Returns a UTF-8 string view, replacing any unpaired surrogate with
    /// `U+FFFD` (replacement character).
    pub fn to_string_lossy(&self) -> Cow<'_, str> {
        if let Some(s) = self.as_str() {
            return Cow::Borrowed(s);
        }

        let mut out = String::with_capacity(self.bytes.len());
        for cp in self.code_points() {
            match char::from_u32(cp) {
                Some(c) => out.push(c),
                None => out.push('\u{fffd}'),
            }
        }
        Cow::Owned(out)
    }
}

impl Default for Wtf8String {
    fn default() -> Self {
        Self::empty()
    }
}

impl From<&str> for Wtf8String {
    fn from(s: &str) -> Self {
        if s.is_empty() {
            return Self::empty();
        }
        Self {
            bytes: Arc::from(s.as_bytes()),
        }
    }
}

impl From<String> for Wtf8String {
    fn from(s: String) -> Self {
        if s.is_empty() {
            return Self::empty();
        }
        Self {
            bytes: Arc::from(s.into_bytes()),
        }
    }
}

impl From<Wtf8Buf> for Wtf8String {
    fn from(buf: Wtf8Buf) -> Self {
        buf.into_string()
    }
}

impl PartialEq<str> for Wtf8String {
    fn eq(&self, other: &str) -> bool {
        self.bytes.as_ref() == other.as_bytes()
    }
}

impl PartialEq<&str> for Wtf8String {
    fn eq(&self, other: &&str) -> bool {
        self.bytes.as_ref() == other.as_bytes()
    }
}

impl fmt::Debug for Wtf8String {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt_wtf8_debug(&self.bytes, f)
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

/// Returns `true` if `cp` is a trail (low) surrogate (`0xdc00..=0xdfff`).
#[inline]
const fn is_trail_surrogate(cp: u32) -> bool {
    cp >= TRAIL_SURROGATE_START && cp <= SURROGATE_END
}

/// Returns `true` if `cp` is any UTF-16 surrogate (`0xd800..=0xdfff`).
#[inline]
pub const fn is_surrogate(cp: u32) -> bool {
    cp >= SURROGATE_START && cp <= SURROGATE_END
}

/// Combines a lead surrogate and a trail surrogate into a supplementary scalar
/// value.
#[inline]
fn combine_surrogates(lead: u32, trail: u32) -> char {
    let scalar = 0x1_0000 + ((lead - SURROGATE_START) << 10) + (trail - TRAIL_SURROGATE_START);
    // The arithmetic above always yields a value in `0x10000..=0x10ffff`.
    char::from_u32(scalar).expect("surrogate pair combines to a valid scalar value")
}

/// Encodes a single code point (`0..=0x10ffff`) as 1 to 4 WTF-8 bytes.
fn encode_code_point(cp: u32, out: &mut Vec<u8>) {
    match cp {
        0x0000..=0x007f => {
            out.push(cp as u8);
        }
        0x0080..=0x07ff => {
            out.push(0xc0 | ((cp >> 6) as u8));
            out.push(0x80 | ((cp & 0x3f) as u8));
        }
        0x0800..=0xffff => {
            out.push(0xe0 | ((cp >> 12) as u8));
            out.push(0x80 | (((cp >> 6) & 0x3f) as u8));
            out.push(0x80 | ((cp & 0x3f) as u8));
        }
        0x1_0000..=0x10_ffff => {
            out.push(0xf0 | ((cp >> 18) as u8));
            out.push(0x80 | (((cp >> 12) & 0x3f) as u8));
            out.push(0x80 | (((cp >> 6) & 0x3f) as u8));
            out.push(0x80 | ((cp & 0x3f) as u8));
        }
        _ => unreachable!("caller checked cp <= MAX_CODE_POINT"),
    }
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

/// Returns the trailing lead surrogate if `bytes` ends with a 3-byte encoded
/// lead surrogate (`ED A0..AF 80..BF`).
#[inline]
fn trailing_lead_surrogate(bytes: &[u8]) -> Option<u32> {
    let len = bytes.len();
    if len < 3 {
        return None;
    }
    let b0 = bytes[len - 3];
    let b1 = bytes[len - 2];
    let b2 = bytes[len - 1];
    if b0 == 0xed && (0xa0..=0xaf).contains(&b1) {
        let cp = (u32::from(b0 & 0x0f) << 12) | (u32::from(b1 & 0x3f) << 6) | u32::from(b2 & 0x3f);
        Some(cp)
    } else {
        None
    }
}

/// Returns the leading trail surrogate if `bytes` begins with a 3-byte encoded
/// trail surrogate (`ED B0..BF 80..BF`).
#[inline]
fn leading_trail_surrogate(bytes: &[u8]) -> Option<u32> {
    if bytes.len() < 3 {
        return None;
    }
    let b0 = bytes[0];
    let b1 = bytes[1];
    let b2 = bytes[2];
    if b0 == 0xed && (0xb0..=0xbf).contains(&b1) {
        let cp = (u32::from(b0 & 0x0f) << 12) | (u32::from(b1 & 0x3f) << 6) | u32::from(b2 & 0x3f);
        Some(cp)
    } else {
        None
    }
}

/// Formats WTF-8 bytes for `Debug`, escaping unpaired surrogates as `\u{xxxx}`.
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
    fn merges_lead_and_trail_surrogates_like_flan() {
        // Matches `conformance/fval1/types/string/string-conversions/source-11.fval`:
        // `"\u{d83d, de00}\u{dc00}\u{d800}"` -> `"😀\u{dc00,d800}"`.
        let s = Wtf8String::from_code_points([0xd83d, 0xde00, 0xdc00, 0xd800]).unwrap();
        assert_eq!(
            s.code_points().collect::<Vec<_>>(),
            vec![0x1f600, 0xdc00, 0xd800]
        );
        assert_eq!(s.code_point_len(), 3);
    }

    #[test]
    fn concat_merges_surrogate_pair_across_boundary() {
        let lead = Wtf8String::from_code_points([0x61, 0xd83d]).unwrap();
        let trail = Wtf8String::from_code_points([0xde00, 0x62]).unwrap();
        let joined = lead.concat(&trail);
        assert_eq!(joined.as_str(), Some("a😀b"));
        assert_eq!(joined.code_point_len(), 3);

        // Reversed order does not merge.
        let reversed = trail.concat(&lead);
        assert_eq!(
            reversed.code_points().collect::<Vec<_>>(),
            vec![0xde00, 0x62, 0x61, 0xd83d]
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
}
