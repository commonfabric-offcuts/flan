//! The text of Flan `string` and `symbol` values, and of names.
//!
//! A Flan string is a sequence of Unicode code points (`0..=0x10ffff`),
//! surrogates (`0xd800..=0xdfff`) included, with no code point changed by what
//! is beside it, and it is indexed by them. So a Rust [`String`] cannot hold
//! one: it has no surrogates, and finding its `n`th code point takes a walk.
//! [`Wtf8Text`] holds one of two forms instead, and each is an array of the code
//! points:
//!
//! * Text of ASCII alone is a byte for each code point, and so is also a `str`.
//! * Any other text is a `u32` for each code point.
//!
//! The idea is that of Python's strings
//! ([PEP 393](https://peps.python.org/pep-0393/)), with two widths.
//!
//! The one exception is a slice which shares the storage of what it is a slice of
//! (see [`sharing`](crate::sharing)): it isn't looked at, and so may be held as
//! `u32`s though it is all ASCII. Otherwise, how long a slice takes would go by
//! where in the text its wide characters are. There are two types for that:
//!
//! * [`Wtf8Text`] is any text. The strings of a program are of it.
//! * [`Wtf8String`] is always in the form which its code points call for, and is
//!   what names are. So just it can be had as a `str`, for comparing with a name
//!   of the system's own.
//!
//! Outside the program, text is _generalized UTF-8_: UTF-8, but for each
//! surrogate taking the 3 bytes which its number would. (Unlike strict WTF-8, it
//! has a split surrogate pair, as two such sequences.) What reads or writes
//! text goes between that and the forms here. Source text, which a lexer goes
//! through byte by byte, stays in it.

use std::borrow::{Borrow, Cow};
use std::cmp::Ordering;
use std::fmt;
use std::hash::{Hash, Hasher};
use std::ops::{Deref, Range};
use std::slice;
use std::sync::{Arc, LazyLock};

use crate::sharing::shares_storage;

/// First surrogate code point (`U+D800`).
const SURROGATE_START: u32 = 0xd800;

/// Last surrogate code point (`U+DFFF`).
const SURROGATE_END: u32 = 0xdfff;

/// Highest valid Unicode code point (`U+10FFFF`).
pub const MAX_CODE_POINT: u32 = 0x10_ffff;

/// How many code points are in a piece of [`Wtf8Text::utf8_pieces`], in the wide
/// form.
const PIECE_LEN: usize = 4096;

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

/// Mutable builder for a [`Wtf8String`]. It begins in the ASCII form, and
/// widens once, at the first code point which isn't ASCII.
#[derive(Clone)]
pub struct Wtf8Buf {
    form: BufForm,
}

#[derive(Clone)]
enum BufForm {
    /// ASCII alone.
    Ascii(String),
    /// Text with a code point in it which isn't ASCII.
    Wide(Vec<u32>),
}

impl Wtf8Buf {
    /// Creates an empty buffer.
    pub fn new() -> Self {
        Self::with_capacity(0)
    }

    /// Creates an empty buffer with room for `capacity` ASCII characters.
    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            form: BufForm::Ascii(String::with_capacity(capacity)),
        }
    }

    /// Returns `true` if the buffer is empty.
    pub fn is_empty(&self) -> bool {
        match &self.form {
            BufForm::Ascii(text) => text.is_empty(),
            BufForm::Wide(_) => false,
        }
    }

    /// Appends a `str`.
    pub fn push_str(&mut self, s: &str) {
        match &mut self.form {
            BufForm::Ascii(text) if s.is_ascii() => text.push_str(s),
            _ => {
                let wide = self.widen();
                wide.reserve(s.chars().count());
                wide.extend(s.chars().map(u32::from));
            }
        }
    }

    /// Appends a Unicode scalar value.
    pub fn push_char(&mut self, c: char) {
        match &mut self.form {
            BufForm::Ascii(text) if c.is_ascii() => text.push(c),
            _ => self.widen().push(u32::from(c)),
        }
    }

    /// Appends a single Unicode code point (`0..=0x10ffff`), surrogates
    /// included.
    pub fn push_code_point(&mut self, cp: u32) -> Result<(), InvalidCodePoint> {
        match char::from_u32(cp) {
            Some(c) => self.push_char(c),
            None if is_surrogate(cp) => self.widen().push(cp),
            None => return Err(InvalidCodePoint(cp)),
        }
        Ok(())
    }

    /// Appends other text.
    pub fn push_wtf8(&mut self, other: &Wtf8Text) {
        match (&mut self.form, other.form()) {
            (BufForm::Ascii(text), TextForm::Ascii(more)) => text.push_str(as_str(more)),
            (BufForm::Ascii(text), TextForm::Wide(more)) if is_all_ascii(more) => {
                text.extend(more.iter().map(|&cp| char::from(cp as u8)));
            }
            _ => self.widen().extend_from_slice(&other.to_wide()),
        }
    }

    /// Appends well-formed generalized UTF-8, such as a run of source text.
    pub fn push_utf8_bytes(&mut self, bytes: &[u8]) {
        if let Ok(s) = std::str::from_utf8(bytes) {
            self.push_str(s);
            return;
        }

        let wide = self.widen();
        let mut pos = 0;
        while let Some((cp, next)) = decode_wtf8_next(bytes, pos) {
            wide.push(cp);
            pos = next;
        }
        debug_assert_eq!(pos, bytes.len());
    }

    /// Finishes building and returns an immutable [`Wtf8String`].
    pub fn into_string(self) -> Wtf8String {
        match self.form {
            BufForm::Ascii(text) => Wtf8String::from_ascii(text),
            BufForm::Wide(cps) => Wtf8String::from_wide(cps),
        }
    }

    /// Goes to the wide form, if not in it already. It is for a caller which is
    /// about to append something which isn't ASCII.
    fn widen(&mut self) -> &mut Vec<u32> {
        if let BufForm::Ascii(text) = &self.form {
            let mut cps = Vec::with_capacity(text.capacity());
            cps.extend(text.bytes().map(u32::from));
            self.form = BufForm::Wide(cps);
        }

        match &mut self.form {
            BufForm::Ascii(_) => unreachable!("widened above"),
            BufForm::Wide(cps) => cps,
        }
    }
}

impl From<&str> for Wtf8Buf {
    fn from(s: &str) -> Self {
        let mut buf = Self::with_capacity(s.len());
        buf.push_str(s);
        buf
    }
}

impl Default for Wtf8Buf {
    fn default() -> Self {
        Self::new()
    }
}

impl fmt::Debug for Wtf8Buf {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Debug::fmt(&self.clone().into_string(), f)
    }
}

/// How a [`Wtf8Text`] is stored.
enum Storage {
    /// ASCII of at most [`SHORT_MAX`] characters. Most names are this short, and so
    /// need no allocation but that of the [`Arc`].
    Short(ShortText),
    /// Longer ASCII.
    Ascii(Box<str>),
    /// The code points of text in which at least one isn't ASCII.
    Wide(Box<[u32]>),
    /// Part of another text, whose storage it shares. (Its indexes are `u32`s so
    /// that it takes no more room than the others.)
    Slice {
        /// The storage which holds it, [`Storage::Ascii`] or [`Storage::Wide`].
        whole: Arc<Storage>,
        /// The index in `whole` of its first code point.
        start: u32,
        /// The index in `whole` after its last code point.
        end: u32,
    },
}

/// Storage of short text. Two compare as these fields do, in this order.
#[derive(Eq, Ord, PartialEq, PartialOrd)]
struct ShortText {
    /// The text, with zeros after it.
    bytes: [u8; SHORT_MAX],
    /// Its length.
    len: u8,
}

impl ShortText {
    fn as_bytes(&self) -> &[u8] {
        &self.bytes[..usize::from(self.len)]
    }
}

/// The length of the longest [`Storage::Short`]. On a 64-bit machine, it is as much
/// as fits in the room which the other two take.
const SHORT_MAX: usize = 22;

/// The code points of a [`Wtf8Text`], in the one of the two forms which it is
/// held in.
enum TextForm<'a> {
    /// ASCII alone.
    Ascii(&'a [u8]),
    /// Text in which at least one code point isn't ASCII, or a slice of such.
    Wide(&'a [u32]),
}

impl Storage {
    /// Returns the code points of a slice which shares this storage.
    #[inline(never)]
    fn slice_form(&self, range: Range<usize>) -> TextForm<'_> {
        match self {
            Self::Ascii(text) => TextForm::Ascii(&text.as_bytes()[range]),
            Self::Wide(cps) => TextForm::Wide(&cps[range]),
            Self::Short(_) | Self::Slice { .. } => {
                unreachable!("only longer text is shared, and is shared whole")
            }
        }
    }
}

static EMPTY: LazyLock<Wtf8String> = LazyLock::new(|| Wtf8String::new_ascii(""));

static ASCII_CHARS: LazyLock<[Wtf8String; 128]> = LazyLock::new(|| {
    std::array::from_fn(|b| Wtf8String::new_ascii(char::from(b as u8).to_string()))
});

/// Immutable text of zero or more Unicode code points, surrogates (split
/// surrogate pairs included) among them. The strings of a program are of this
/// type.
///
/// See the [module](self) for how it is held. Cloning is O(1), by reference
/// counting, and so are the length and finding a code point by its index. Order
/// (`Ord`) is by code point.
///
/// A slice may share the storage of what it is a slice of, and then isn't looked
/// at: so it may be held as `u32`s though it is all ASCII. Equality, order, and
/// hashing go by the code points, however they are held. What needs the text as a
/// `str` needs a [`Wtf8String`] (see [`Self::to_one_form`]).
#[derive(Clone)]
pub struct Wtf8Text {
    storage: Arc<Storage>,
}

impl Wtf8Text {
    /// Returns the code points as they are held.
    #[inline]
    fn form(&self) -> TextForm<'_> {
        match &*self.storage {
            Storage::Short(text) => TextForm::Ascii(text.as_bytes()),
            Storage::Ascii(text) => TextForm::Ascii(text.as_bytes()),
            Storage::Wide(cps) => TextForm::Wide(cps),
            Storage::Slice { whole, start, end } => {
                whole.slice_form(*start as usize..*end as usize)
            }
        }
    }

    /// Returns the text as a `str` if it is held as ASCII, or `None` if it is held
    /// as wide.
    #[inline]
    fn held_as_ascii(&self) -> Option<&str> {
        match &*self.storage {
            Storage::Short(text) => Some(as_str(text.as_bytes())),
            Storage::Ascii(text) => Some(text),
            Storage::Wide(_) => None,
            Storage::Slice { whole, start, end } => match &**whole {
                Storage::Ascii(text) => Some(&text[*start as usize..*end as usize]),
                _ => None,
            },
        }
    }

    /// Returns this text as a [`Wtf8String`], which is a copy only if this is a
    /// slice of wide text and is all ASCII.
    pub fn to_one_form(&self) -> Wtf8String {
        match (&*self.storage, self.form()) {
            (Storage::Slice { .. }, TextForm::Wide(cps)) if is_all_ascii(cps) => {
                Wtf8String::from_wide_or_ascii(cps)
            }
            _ => Wtf8String(self.clone()),
        }
    }

    /// Returns the text in UTF-8, or `None` if it has a surrogate in it.
    pub fn to_utf8(&self) -> Option<Cow<'_, str>> {
        if let Some(text) = self.held_as_ascii() {
            return Some(Cow::Borrowed(text));
        }
        let mut out = String::with_capacity(self.utf8_len());
        for cp in self.code_points() {
            out.push(char::from_u32(cp)?);
        }
        Some(Cow::Owned(out))
    }

    /// Returns the text in UTF-8, with `U+FFFD` (replacement character) for each
    /// surrogate.
    pub fn to_string_lossy(&self) -> Cow<'_, str> {
        if let Some(text) = self.held_as_ascii() {
            return Cow::Borrowed(text);
        }
        let mut out = String::with_capacity(self.utf8_len());
        out.extend(
            self.code_points()
                .map(|cp| char::from_u32(cp).unwrap_or('\u{fffd}')),
        );
        Cow::Owned(out)
    }

    /// Returns the text in generalized UTF-8.
    pub fn to_utf8_bytes(&self) -> Cow<'_, [u8]> {
        match self.form() {
            TextForm::Ascii(text) => Cow::Borrowed(text),
            TextForm::Wide(cps) => Cow::Owned(encoded(cps)),
        }
    }

    /// Returns the text in generalized UTF-8, in pieces, for writing or hashing it
    /// without a copy of the whole.
    pub fn utf8_pieces(&self) -> impl Iterator<Item = Cow<'_, [u8]>> {
        let (ascii, wide) = match self.form() {
            TextForm::Ascii(text) => (Some(text), &[][..]),
            TextForm::Wide(cps) => (None, cps),
        };
        let wide_pieces = wide.chunks(PIECE_LEN).map(|cps| Cow::Owned(encoded(cps)));
        ascii.map(Cow::Borrowed).into_iter().chain(wide_pieces)
    }

    /// Returns how many bytes the text takes in generalized UTF-8.
    pub fn utf8_len(&self) -> usize {
        match self.form() {
            TextForm::Ascii(text) => text.len(),
            TextForm::Wide(cps) => encoded_len(cps),
        }
    }

    /// Returns the number of UTF-16 code units in the string (1 for BMP code
    /// points and surrogates, 2 for supplementary scalar values).
    pub fn utf16_len(&self) -> usize {
        match self.form() {
            TextForm::Ascii(text) => text.len(),
            TextForm::Wide(cps) => cps.len() + cps.iter().filter(|&&cp| cp > 0xffff).count(),
        }
    }

    /// Returns `true` if the string contains no code points.
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.code_point_len() == 0
    }

    /// Returns the number of Unicode code points in the string.
    #[inline]
    pub fn code_point_len(&self) -> usize {
        match self.form() {
            TextForm::Ascii(text) => text.len(),
            TextForm::Wide(cps) => cps.len(),
        }
    }

    /// Returns an iterator over the string's Unicode code points (`u32`).
    pub fn code_points(&self) -> Wtf8CodePoints<'_> {
        match self.form() {
            TextForm::Ascii(text) => Wtf8CodePoints::Ascii(text.iter()),
            TextForm::Wide(cps) => Wtf8CodePoints::Wide(cps.iter()),
        }
    }

    /// Returns the code point at the given 0-based code-point index, or `None`
    /// if `index` is out of bounds.
    #[inline]
    pub fn code_point_at(&self, index: usize) -> Option<u32> {
        match self.form() {
            TextForm::Ascii(text) => text.get(index).map(|&b| u32::from(b)),
            TextForm::Wide(cps) => cps.get(index).copied(),
        }
    }

    /// Like [`Self::code_point_at`], but returns the code point as a
    /// [`Wtf8String`].
    pub fn code_point_string_at(&self, index: usize) -> Option<Wtf8String> {
        self.code_point_at(index)
            .map(|cp| Wtf8String::from_code_point(cp).expect("text holds valid code points"))
    }

    /// Returns a slice spanning `[start..end)` in code-point indices, clamped
    /// to the text's length (returning an empty text if `start >= end`). It shares
    /// this one's storage where [that is right](crate::sharing), unless it is
    /// short.
    pub fn slice_code_points(&self, start: usize, end: usize) -> Self {
        let end = end.min(self.code_point_len());
        let start = start.min(end);
        if let Some(slice) = self.shared_slice(start, end) {
            return slice;
        }
        if let Some(text) = self.held_as_ascii() {
            Wtf8String::from_ascii(&text[start..end]).into()
        } else {
            Wtf8String::from_wide_or_ascii(&self.to_wide()[start..end]).into()
        }
    }

    /// Makes a slice which shares this text's storage, or returns `None` if it is
    /// to be a copy.
    fn shared_slice(&self, start: usize, end: usize) -> Option<Self> {
        let (whole, offset) = match &*self.storage {
            Storage::Slice { whole, start, .. } => (whole, *start as usize),
            _ => (&self.storage, 0),
        };
        let whole_len = match &**whole {
            Storage::Ascii(text) => text.len(),
            Storage::Wide(cps) => cps.len(),
            Storage::Short(_) | Storage::Slice { .. } => return None,
        };
        let len = end - start;
        if len <= SHORT_MAX || !shares_storage(len, whole_len) || u32::try_from(whole_len).is_err()
        {
            return None;
        }

        Some(Self {
            storage: Arc::new(Storage::Slice {
                whole: Arc::clone(whole),
                start: (offset + start) as u32,
                end: (offset + end) as u32,
            }),
        })
    }

    /// Returns `true` if the string starts with `prefix`.
    pub fn starts_with(&self, prefix: &str) -> bool {
        let mut cps = self.code_points();
        prefix.chars().all(|c| cps.next() == Some(u32::from(c)))
    }

    /// Returns `true` if `part` is in the string at code-point index `at`.
    pub fn has_at(&self, part: &Self, at: usize) -> bool {
        match (self.form(), part.form()) {
            (TextForm::Ascii(text), TextForm::Ascii(part)) => has_seq_at(text, part, at),
            (TextForm::Ascii(text), TextForm::Wide(part)) => {
                is_all_ascii(part) && has_seq_at(text, &narrowed(part), at)
            }
            (TextForm::Wide(cps), _) => has_seq_at(cps, &part.to_wide(), at),
        }
    }

    /// Finds the first place at or after code-point index `from` where `needle`
    /// is. (An empty one is at `from`.)
    pub fn locate(&self, needle: &Self, from: usize) -> Option<usize> {
        match (self.form(), needle.form()) {
            (TextForm::Ascii(text), TextForm::Ascii(needle)) => locate_seq(text, needle, from),
            (TextForm::Ascii(_), TextForm::Wide(cps)) if !is_all_ascii(cps) => None,
            (TextForm::Ascii(text), TextForm::Wide(needle)) => {
                locate_seq(text, &narrowed(needle), from)
            }
            (TextForm::Wide(cps), _) => locate_seq(cps, &needle.to_wide(), from),
        }
    }

    /// Finds the last place at or before code-point index `from` where `needle`
    /// is. (An empty one is at `from`.)
    pub fn locate_last(&self, needle: &Self, from: usize) -> Option<usize> {
        match (self.form(), needle.form()) {
            (TextForm::Ascii(text), TextForm::Ascii(needle)) => locate_last_seq(text, needle, from),
            (TextForm::Ascii(_), TextForm::Wide(cps)) if !is_all_ascii(cps) => None,
            (TextForm::Ascii(text), TextForm::Wide(needle)) => {
                locate_last_seq(text, &narrowed(needle), from)
            }
            (TextForm::Wide(cps), _) => locate_last_seq(cps, &needle.to_wide(), from),
        }
    }

    /// Returns `true` if the string contains a lead surrogate
    /// (`0xd800..=0xdbff`) directly followed by a trail surrogate
    /// (`0xdc00..=0xdfff`).
    pub fn has_split_surrogate_pair(&self) -> bool {
        match self.form() {
            TextForm::Ascii(_) => false,
            TextForm::Wide(cps) => cps.windows(2).any(|pair| {
                (0xd800..=0xdbff).contains(&pair[0]) && (0xdc00..=0xdfff).contains(&pair[1])
            }),
        }
    }

    /// Returns the code points as an array, whichever the form.
    fn to_wide(&self) -> Cow<'_, [u32]> {
        match self.form() {
            TextForm::Ascii(text) => Cow::Owned(text.iter().map(|&b| u32::from(b)).collect()),
            TextForm::Wide(cps) => Cow::Borrowed(cps),
        }
    }
}

/// Immutable text which is always held in the form which its code points call
/// for: as ASCII, if it all is. Names are of this type, and so is any text which
/// is made, but for a slice of other text.
///
/// It is a [`Wtf8Text`], which it dereferences to, with the one thing more which
/// that can't do: give its text as a `str`, at no cost.
#[derive(Clone, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct Wtf8String(Wtf8Text);

impl Wtf8String {
    /// Creates an empty [`Wtf8String`] without allocating.
    pub fn empty() -> Self {
        EMPTY.clone()
    }

    /// Creates a one-code-point [`Wtf8String`] from `cp` (`0..=0x10ffff`),
    /// without allocating if it is ASCII.
    pub fn from_code_point(cp: u32) -> Result<Self, InvalidCodePoint> {
        if cp > MAX_CODE_POINT {
            Err(InvalidCodePoint(cp))
        } else if let Some(ascii) = ASCII_CHARS.get(cp as usize) {
            Ok(ascii.clone())
        } else {
            Ok(Self::from_wide(vec![cp]))
        }
    }

    /// Creates a [`Wtf8String`] from a sequence of Unicode code points.
    ///
    /// Returns [`InvalidCodePoint`] if any item exceeds `0x10ffff`.
    pub fn from_code_points(iter: impl IntoIterator<Item = u32>) -> Result<Self, InvalidCodePoint> {
        let mut buf = Wtf8Buf::new();
        for cp in iter {
            buf.push_code_point(cp)?;
        }
        Ok(buf.into_string())
    }

    /// Creates a [`Wtf8String`] from well-formed generalized UTF-8.
    pub fn from_utf8_bytes(bytes: &[u8]) -> Self {
        let mut buf = Wtf8Buf::new();
        buf.push_utf8_bytes(bytes);
        buf.into_string()
    }

    /// Makes the ASCII form, always as a new allocation.
    fn new_ascii<T: AsRef<str> + Into<Box<str>>>(text: T) -> Self {
        let short = text.as_ref().as_bytes();
        let storage = if short.len() <= SHORT_MAX {
            let mut bytes = [0; SHORT_MAX];
            bytes[..short.len()].copy_from_slice(short);
            Storage::Short(ShortText {
                bytes,
                len: short.len() as u8,
            })
        } else {
            Storage::Ascii(text.into())
        };
        Self(Wtf8Text {
            storage: Arc::new(storage),
        })
    }

    /// Makes the ASCII form, or shares it if the text is short enough.
    fn from_ascii<T: AsRef<str> + Into<Box<str>>>(text: T) -> Self {
        debug_assert!(text.as_ref().is_ascii());
        match text.as_ref().as_bytes() {
            [] => Self::empty(),
            [b] => ASCII_CHARS[usize::from(*b)].clone(),
            _ => Self::new_ascii(text),
        }
    }

    /// Makes the wide form, for code points of which at least one isn't ASCII.
    fn from_wide(cps: impl Into<Box<[u32]>>) -> Self {
        let cps = cps.into();
        debug_assert!(!cps.iter().all(|&cp| is_ascii(cp)));
        Self(Wtf8Text {
            storage: Arc::new(Storage::Wide(cps)),
        })
    }

    /// Copies code points, in the form which they call for.
    fn from_wide_or_ascii(cps: &[u32]) -> Self {
        if is_all_ascii(cps) {
            Self::from_ascii(
                cps.iter()
                    .map(|&cp| char::from(cp as u8))
                    .collect::<String>(),
            )
        } else {
            Self::from_wide(cps)
        }
    }

    /// Returns the text as a `str` if it is all ASCII, or `None` if any of it
    /// isn't. This is for comparing with a name, or for taking apart text whose
    /// syntax is ASCII. For any text which UTF-8 can encode, see
    /// [`Wtf8Text::to_utf8`].
    ///
    /// `None` is of any other text, and not of no text. So where there may be no
    /// name, say, `name.and_then(|n| n.as_ascii())` takes one which isn't ASCII for
    /// none.
    #[inline]
    pub fn as_ascii(&self) -> Option<&str> {
        // Of text in the one form, what is held as wide isn't all ASCII.
        self.0.held_as_ascii()
    }

    /// Returns what follows `prefix`, or `None` if the text does not start with
    /// it.
    pub fn strip_prefix(&self, prefix: &str) -> Option<Self> {
        self.starts_with(prefix).then(|| {
            self.slice_code_points(prefix.chars().count(), self.code_point_len())
                .to_one_form()
        })
    }
}

impl Deref for Wtf8String {
    type Target = Wtf8Text;

    #[inline]
    fn deref(&self) -> &Wtf8Text {
        &self.0
    }
}

impl fmt::Debug for Wtf8String {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

impl PartialEq<str> for Wtf8String {
    #[inline]
    fn eq(&self, other: &str) -> bool {
        self.0 == *other
    }
}

impl PartialEq<&str> for Wtf8String {
    #[inline]
    fn eq(&self, other: &&str) -> bool {
        self.0 == **other
    }
}

impl Borrow<Wtf8Text> for Wtf8String {
    /// A map with keys of this type can be asked for any text, since equality,
    /// order, and hashing are those of [`Wtf8Text`].
    fn borrow(&self) -> &Wtf8Text {
        self
    }
}

impl AsRef<Wtf8Text> for Wtf8String {
    fn as_ref(&self) -> &Wtf8Text {
        self
    }
}

impl AsRef<Wtf8Text> for Wtf8Text {
    fn as_ref(&self) -> &Wtf8Text {
        self
    }
}

impl From<Wtf8String> for Wtf8Text {
    fn from(text: Wtf8String) -> Self {
        text.0
    }
}

impl From<Wtf8Text> for Wtf8String {
    fn from(text: Wtf8Text) -> Self {
        text.to_one_form()
    }
}

impl From<&str> for Wtf8Text {
    fn from(text: &str) -> Self {
        Wtf8String::from(text).into()
    }
}

impl From<String> for Wtf8Text {
    fn from(text: String) -> Self {
        Wtf8String::from(text).into()
    }
}

impl PartialEq for Wtf8Text {
    /// Compares the code points, however each is held.
    #[inline]
    fn eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.storage, &other.storage)
            || match (&*self.storage, &*other.storage) {
                (Storage::Short(a), Storage::Short(b)) => a == b,
                _ => match (self.form(), other.form()) {
                    (TextForm::Ascii(a), TextForm::Ascii(b)) => a == b,
                    (TextForm::Wide(a), TextForm::Wide(b)) => a == b,
                    (TextForm::Ascii(a), TextForm::Wide(b))
                    | (TextForm::Wide(b), TextForm::Ascii(a)) => {
                        a.len() == b.len() && a.iter().zip(b).all(|(&a, &b)| u32::from(a) == b)
                    }
                },
            }
    }
}

impl Eq for Wtf8Text {}

impl Hash for Wtf8Text {
    /// Hashes the code points alone, and not how they are held: ASCII is hashed
    /// alike in both forms.
    #[inline]
    fn hash<H: Hasher>(&self, state: &mut H) {
        match self.form() {
            TextForm::Ascii(text) => text.hash(state),
            TextForm::Wide(cps) if is_all_ascii(cps) => narrowed(cps).hash(state),
            TextForm::Wide(cps) => cps.hash(state),
        }
    }
}

impl PartialOrd for Wtf8Text {
    #[inline]
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for Wtf8Text {
    #[inline]
    fn cmp(&self, other: &Self) -> Ordering {
        if let (Storage::Short(a), Storage::Short(b)) = (&*self.storage, &*other.storage) {
            return a.cmp(b);
        }
        match (self.form(), other.form()) {
            (TextForm::Ascii(a), TextForm::Ascii(b)) => a.cmp(b),
            (TextForm::Wide(a), TextForm::Wide(b)) => a.cmp(b),
            _ => self.code_points().cmp(other.code_points()),
        }
    }
}

impl Default for Wtf8String {
    fn default() -> Self {
        Self::empty()
    }
}

impl Default for Wtf8Text {
    fn default() -> Self {
        Wtf8String::empty().into()
    }
}

impl From<&str> for Wtf8String {
    fn from(s: &str) -> Self {
        if s.is_ascii() {
            Self::from_ascii(s)
        } else {
            let mut buf = Wtf8Buf::new();
            buf.push_str(s);
            buf.into_string()
        }
    }
}

impl From<String> for Wtf8String {
    fn from(s: String) -> Self {
        if s.is_ascii() {
            Self::from_ascii(s)
        } else {
            Self::from(s.as_str())
        }
    }
}

impl From<Wtf8Buf> for Wtf8String {
    fn from(buf: Wtf8Buf) -> Self {
        buf.into_string()
    }
}

impl PartialEq<str> for Wtf8Text {
    #[inline]
    fn eq(&self, other: &str) -> bool {
        match self.form() {
            TextForm::Ascii(text) => text == other.as_bytes(),
            TextForm::Wide(_) => self.code_points().eq(other.chars().map(u32::from)),
        }
    }
}

impl PartialEq<&str> for Wtf8Text {
    #[inline]
    fn eq(&self, other: &&str) -> bool {
        *self == **other
    }
}

impl fmt::Debug for Wtf8Text {
    /// Writes the text as a Rust string literal, with surrogates as `\u{xxxx}`.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("\"")?;
        for cp in self.code_points() {
            match char::from_u32(cp) {
                Some(c) => write!(f, "{}", c.escape_debug())?,
                None => write!(f, "\\u{{{cp:x}}}")?,
            }
        }
        f.write_str("\"")
    }
}

/// Iterator over the Unicode code points (`u32`) of a [`Wtf8Text`].
#[derive(Clone, Debug)]
pub enum Wtf8CodePoints<'a> {
    /// Over text which is held as ASCII.
    Ascii(slice::Iter<'a, u8>),
    /// Over text which is held as wide, which may be all ASCII.
    Wide(slice::Iter<'a, u32>),
}

impl Iterator for Wtf8CodePoints<'_> {
    type Item = u32;

    #[inline]
    fn next(&mut self) -> Option<u32> {
        match self {
            Self::Ascii(bytes) => bytes.next().map(|&b| u32::from(b)),
            Self::Wide(cps) => cps.next().copied(),
        }
    }

    fn size_hint(&self) -> (usize, Option<usize>) {
        match self {
            Self::Ascii(bytes) => bytes.size_hint(),
            Self::Wide(cps) => cps.size_hint(),
        }
    }
}

/// Returns `true` if `part` is in `items` at index `at`.
fn has_seq_at<T: PartialEq>(items: &[T], part: &[T], at: usize) -> bool {
    items.get(at..).is_some_and(|rest| rest.starts_with(part))
}

impl DoubleEndedIterator for Wtf8CodePoints<'_> {
    #[inline]
    fn next_back(&mut self) -> Option<u32> {
        match self {
            Self::Ascii(bytes) => bytes.next_back().map(|&b| u32::from(b)),
            Self::Wide(cps) => cps.next_back().copied(),
        }
    }
}

/// Finds the first place at or after index `from` of `items` where `needle` is.
/// (An empty one is at `from`.)
pub fn locate_seq<T: PartialEq>(items: &[T], needle: &[T], from: usize) -> Option<usize> {
    if needle.is_empty() {
        return Some(from);
    }
    items
        .get(from..)?
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|i| from + i)
}

/// Finds the last place at or before index `from` of `items` where `needle` is.
/// (An empty one is at `from`.)
pub fn locate_last_seq<T: PartialEq>(items: &[T], needle: &[T], from: usize) -> Option<usize> {
    if needle.is_empty() {
        return Some(from);
    }
    let end = from.saturating_add(needle.len()).min(items.len());
    items[..end]
        .windows(needle.len())
        .rposition(|w| w == needle)
}

/// Returns `true` if `cp` is any UTF-16 surrogate (`0xd800..=0xdfff`).
#[inline]
pub const fn is_surrogate(cp: u32) -> bool {
    cp >= SURROGATE_START && cp <= SURROGATE_END
}

/// Returns `true` if `cp` is ASCII.
#[inline]
const fn is_ascii(cp: u32) -> bool {
    cp < 0x80
}

/// Returns `true` if code points are all ASCII.
fn is_all_ascii(cps: &[u32]) -> bool {
    cps.iter().all(|&cp| is_ascii(cp))
}

/// Returns code points which are all ASCII as bytes.
fn narrowed(cps: &[u32]) -> Vec<u8> {
    cps.iter().map(|&cp| cp as u8).collect()
}

/// Returns text which is held as ASCII as a `str`.
#[inline]
fn as_str(ascii: &[u8]) -> &str {
    str::from_utf8(ascii).expect("held as ASCII")
}

/// Returns how many bytes code points take in generalized UTF-8.
fn encoded_len(cps: &[u32]) -> usize {
    cps.iter()
        .map(|&cp| 1 + usize::from(cp > 0x7f) + usize::from(cp > 0x7ff) + usize::from(cp > 0xffff))
        .sum()
}

/// Encodes code points in generalized UTF-8.
fn encoded(cps: &[u32]) -> Vec<u8> {
    // The byte which has the 6 bits of `cp` from bit `shift` up, after the first.
    let rest = |cp: u32, shift: u32| 0x80 | ((cp >> shift) & 0x3f) as u8;

    let mut out = Vec::with_capacity(encoded_len(cps));
    for &cp in cps {
        match cp {
            0x0000..=0x007f => out.push(cp as u8),
            0x0080..=0x07ff => out.extend([0xc0 | (cp >> 6) as u8, rest(cp, 0)]),
            0x0800..=0xffff => {
                out.extend([0xe0 | (cp >> 12) as u8, rest(cp, 6), rest(cp, 0)]);
            }
            _ => out.extend([
                0xf0 | (cp >> 18) as u8,
                rest(cp, 12),
                rest(cp, 6),
                rest(cp, 0),
            ]),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use std::cmp::Ordering;
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};

    use super::{
        InvalidCodePoint, MAX_CODE_POINT, PIECE_LEN, SHORT_MAX, Storage, TextForm, Wtf8Buf,
        Wtf8String, Wtf8Text,
    };

    /// Code points of each length in UTF-8, and surrogates.
    const SAMPLES: [u32; 6] = [0x61, 0x62, 0x161, 0xd83d, 0xde00, 0x1f600];

    fn text(cps: &[u32]) -> Wtf8String {
        Wtf8String::from_code_points(cps.iter().copied()).unwrap()
    }

    fn cps_of(text: &Wtf8Text) -> Vec<u32> {
        text.code_points().collect()
    }

    fn hash_of(text: &Wtf8Text) -> u64 {
        let mut hasher = DefaultHasher::new();
        text.hash(&mut hasher);
        hasher.finish()
    }

    /// Every sequence of up to `max_len` of [`SAMPLES`].
    fn all_samples(max_len: usize) -> Vec<Vec<u32>> {
        let mut all = vec![vec![]];
        let mut start = 0;
        for _ in 0..max_len {
            let end = all.len();
            for i in start..end {
                for cp in SAMPLES {
                    all.push([all[i].as_slice(), &[cp]].concat());
                }
            }
            start = end;
        }
        all
    }

    #[test]
    fn empty_and_utf8_round_trip() {
        let empty = Wtf8String::empty();
        assert!(empty.is_empty());
        assert_eq!(empty.code_point_len(), 0);
        assert_eq!(empty.as_ascii(), Some(""));

        let text = Wtf8String::from("héllo 😀");
        assert_eq!(text.as_ascii(), None);
        assert_eq!(text.to_utf8().as_deref(), Some("héllo 😀"));
        assert_eq!(text.to_string_lossy(), "héllo 😀");
        assert_eq!(text.code_point_len(), 7);
        assert_eq!(text.code_point_at(1), Some('é' as u32));
        assert_eq!(text.code_point_at(6), Some(0x1f600));
        assert_eq!(text.code_point_at(7), None);
    }

    #[test]
    fn unpaired_surrogates_round_trip() {
        let s = Wtf8String::from_code_points([0x61, 0xd800, 0x62, 0xdfff, 0x63]).unwrap();
        assert_eq!(s.to_utf8(), None);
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
        assert_eq!(s.to_utf8(), None);
        assert!(s.has_split_surrogate_pair());
        assert_ne!(
            s,
            Wtf8String::from_code_points([0x1f600, 0xdc00, 0xd800]).unwrap()
        );
    }

    #[test]
    fn equal_texts_have_one_form_however_made() {
        for cps in all_samples(4) {
            let is_ascii = cps.iter().all(|&cp| cp < 0x80);
            let expected = text(&cps);
            let utf8 = expected.to_utf8().map(|s| s.into_owned());

            let mut by_text = Wtf8Buf::new();
            for &cp in &cps {
                by_text.push_wtf8(&Wtf8String::from_code_point(cp).unwrap());
            }

            // A slice of wide text, which may have only ASCII in it.
            let wrapped = [&[0x4e2d], cps.as_slice(), &[0x4e2d]].concat();

            let mut made = vec![
                by_text.into_string(),
                Wtf8String::from_utf8_bytes(&expected.to_utf8_bytes()),
                text(&wrapped).slice_code_points(1, 1 + cps.len()).into(),
                text(&wrapped[..=cps.len()])
                    .slice_code_points(1, usize::MAX)
                    .into(),
            ];
            if let Some(utf8) = utf8 {
                let mut by_char = Wtf8Buf::new();
                utf8.chars().for_each(|c| by_char.push_char(c));
                let mut by_str = Wtf8Buf::new();
                by_str.push_str(&utf8);

                assert_eq!(expected, utf8.as_str());
                made.extend([
                    Wtf8String::from(utf8.as_str()),
                    Wtf8String::from(utf8),
                    by_char.into_string(),
                    by_str.into_string(),
                ]);
            }

            for one in made {
                assert_eq!(one, expected);
                assert_eq!(hash_of(&one), hash_of(&expected));
                assert_eq!(cps_of(&one), cps);
                assert_eq!(one.as_ascii().is_some(), is_ascii, "{one:?}");
            }
        }
    }

    /// Whether a text is a slice which shares its storage.
    fn is_shared(text: &Wtf8Text) -> bool {
        matches!(&*text.storage, Storage::Slice { .. })
    }

    #[test]
    fn slices_of_slices_are_as_text_made_otherwise() {
        // Each text has a run of ASCII which is long enough to be shared, and two
        // code points before it and two after, each of every kind. It is cut at
        // each of those.
        const KINDS: [u32; 5] = [0, 0x61, 0x7f, 0x80, 0x1f600];
        const RUN: usize = SHORT_MAX + 1;
        const LEN: usize = 2 + RUN + 2;
        let cuts = |from: usize, to: usize| {
            let places = [0, 1, 2, 2 + RUN, 3 + RUN, LEN];
            let within = places.into_iter().filter(move |&i| i >= from && i <= to);
            within
                .clone()
                .flat_map(move |i| within.clone().filter(move |&j| j >= i).map(move |j| (i, j)))
        };
        let (mut shared, mut copied, mut wide_ascii) = (0, 0, 0);

        for n in 0..KINDS.len().pow(4) {
            let kind = |i: u32| KINDS[n / KINDS.len().pow(i) % KINDS.len()];
            let mut cps = vec![0x62; LEN];
            (cps[0], cps[1], cps[LEN - 2], cps[LEN - 1]) = (kind(0), kind(1), kind(2), kind(3));
            let whole = text(&cps);

            for (start, end) in cuts(0, LEN) {
                let one = whole.slice_code_points(start, end);
                for (from, to) in cuts(start, end) {
                    let two = one.slice_code_points(from - start, to - start);
                    let part = &cps[from..to];
                    let expected = text(part);
                    let is_ascii = part.iter().all(|&cp| cp < 0x80);

                    assert!(two == *expected && *expected == two, "{two:?}");
                    assert_eq!(two == *whole, *part == cps);
                    assert_eq!(hash_of(&two), hash_of(&expected));
                    assert_eq!(two.cmp(&expected), Ordering::Equal);
                    assert_eq!(two.cmp(&whole), part.cmp(&cps));
                    assert_eq!((*whole).cmp(&two), cps.as_slice().cmp(part));
                    assert_eq!(cps_of(&two), part);
                    assert_eq!(two.code_point_len(), part.len());
                    assert_eq!(two.utf8_len(), expected.utf8_len());
                    assert_eq!(two.utf16_len(), expected.utf16_len());
                    assert_eq!(two.to_utf8_bytes(), expected.to_utf8_bytes());
                    assert_eq!(two.to_utf8(), expected.to_utf8());

                    let name = two.to_one_form();
                    assert_eq!(name, expected);
                    assert_eq!(name.as_ascii(), expected.as_ascii());
                    assert_eq!(name.as_ascii().is_some(), is_ascii);

                    for before in ["a", "é"] {
                        let mut buf = Wtf8Buf::from(before);
                        buf.push_wtf8(&two);
                        let mut other = Wtf8Buf::from(before);
                        other.push_wtf8(&expected);
                        let (joined, other) = (buf.into_string(), other.into_string());
                        assert_eq!(joined, other);
                        assert_eq!(joined.as_ascii(), other.as_ascii());
                    }

                    // What it is looked for in: text which has it, and is all ASCII
                    // if it is; and text which has the low byte of each of its
                    // code points instead.
                    let around = text(&[&[0x78], part, &[0x79]].concat());
                    let low_bytes: Vec<u32> = part.iter().map(|&cp| cp & 0xff).collect();
                    let low_bytes = text(&low_bytes);
                    for hay in [&*whole, &one, &around, &low_bytes] {
                        let last = hay.code_point_len();
                        assert_eq!(hay.locate(&two, 0), hay.locate(&expected, 0));
                        assert_eq!(
                            hay.locate_last(&two, last),
                            hay.locate_last(&expected, last)
                        );
                        for at in [0, 1] {
                            assert_eq!(hay.has_at(&two, at), hay.has_at(&expected, at));
                        }
                    }
                    assert_eq!(around.locate(&two, 1), Some(1));
                    assert_eq!(around.locate_last(&two, 1), Some(1));
                    assert!(around.has_at(&two, 1));
                    assert_eq!(low_bytes.has_at(&two, 0), low_bytes == expected);

                    if is_shared(&two) {
                        shared += 1;
                        wide_ascii +=
                            usize::from(is_ascii && matches!(two.form(), TextForm::Wide(_)));
                    } else {
                        copied += 1;
                    }
                }
            }
        }

        assert!(shared > 1000 && copied > 1000 && wide_ascii > 1000);
    }

    #[test]
    fn taking_the_rest_again_and_again_copies_less_than_the_whole() {
        for last in ['z', '猫'] {
            let mut rest = Wtf8String::from(format!("{}{last}", "a".repeat(9999)));
            let mut copied = 0;
            while !rest.is_empty() {
                let next = rest.slice_code_points(1, usize::MAX);
                if !is_shared(&next) && next.code_point_len() > SHORT_MAX {
                    copied += next.code_point_len();
                }
                rest = next.into();
            }
            assert!((5000..10_000).contains(&copied), "{copied}");
        }
    }

    #[test]
    fn slices_which_share_storage_are_equal_only_if_their_text_is() {
        for wide in ["", "é"] {
            let whole = Wtf8String::from(format!("{}{wide}", "a".repeat(50)));
            for (from, to) in [
                (0, 40),
                (1, 41),
                (0, 41),
                (1, 40),
                (0, 51),
                (1, 51),
                (2, 51),
            ] {
                for (start, end) in [
                    (0, 40),
                    (1, 41),
                    (0, 41),
                    (1, 40),
                    (0, 51),
                    (1, 51),
                    (2, 51),
                ] {
                    let a = whole.slice_code_points(from, to);
                    let b = whole.slice_code_points(start, end);
                    assert_eq!(a == b, cps_of(&a) == cps_of(&b));
                    assert_eq!(a.cmp(&b), cps_of(&a).cmp(&cps_of(&b)));
                }
            }
        }
    }

    #[test]
    fn a_slice_keeps_at_most_twice_what_it_shows() {
        let mut rest = Wtf8String::from("abcdefghij".repeat(100));
        while !rest.is_empty() {
            let kept = match &*rest.storage {
                Storage::Slice { whole, .. } => match &**whole {
                    Storage::Ascii(text) => text.len(),
                    _ => panic!("ASCII is shared as ASCII"),
                },
                _ => rest.code_point_len(),
            };
            assert!(kept <= 2 * rest.code_point_len());
            rest = rest.slice_code_points(0, rest.code_point_len() - 1).into();
        }
    }

    #[test]
    fn joins_halves_without_making_a_pair() {
        let mut buf = Wtf8Buf::from("a");
        buf.push_wtf8(&text(&[0xd83d]));
        buf.push_wtf8(&text(&[0xde00]));
        buf.push_wtf8(&Wtf8String::from("b"));
        let joined = buf.into_string();
        assert_eq!(cps_of(&joined), [0x61, 0xd83d, 0xde00, 0x62]);
        assert!(joined.has_split_surrogate_pair());
        assert_ne!(joined, Wtf8String::from("a😀b"));
    }

    #[test]
    fn encodes_in_pieces_and_whole() {
        let long: Vec<u32> = SAMPLES
            .into_iter()
            .cycle()
            .take(PIECE_LEN * 2 + 5)
            .collect();
        let mut samples = all_samples(3);
        samples.push(long);

        for cps in samples {
            let text = text(&cps);
            let whole = text.to_utf8_bytes();
            let pieces: Vec<u8> = text.utf8_pieces().flat_map(|p| p.into_owned()).collect();
            assert_eq!(pieces, *whole);
            assert_eq!(text.utf8_len(), whole.len());
            assert_eq!(Wtf8String::from_utf8_bytes(&whole), text);
            if let Some(utf8) = text.to_utf8() {
                assert_eq!(utf8.as_bytes(), &*whole);
            }
        }

        assert_eq!(
            *text(&[0xd83d, 0xde00]).to_utf8_bytes(),
            [0xed, 0xa0, 0xbd, 0xed, 0xb8, 0x80]
        );
    }

    #[test]
    fn measures_and_encodes_the_ends_of_each_length_as_rust_does() {
        for c in "\0\u{7f}\u{80}\u{7ff}\u{800}\u{ffff}\u{10000}\u{10ffff}".chars() {
            let text = text(&[u32::from(c)]);
            assert_eq!(*text.to_utf8_bytes(), *c.to_string().as_bytes());
            assert_eq!(text.utf8_len(), c.len_utf8());
            assert_eq!(text.utf16_len(), c.len_utf16());
        }
    }

    #[test]
    fn finds_parts_as_an_array_does() {
        let needles = all_samples(2);

        for cps in all_samples(4) {
            let hay = text(&cps);
            for part in &needles {
                let needle = text(part);
                let has_at = |at: usize| cps[at..].starts_with(part);
                for from in 0..=cps.len() {
                    assert_eq!(hay.has_at(&needle, from), has_at(from));
                    assert_eq!(
                        hay.locate(&needle, from),
                        (from..=cps.len()).find(|&at| has_at(at))
                    );
                    assert_eq!(
                        hay.locate_last(&needle, from),
                        (0..=from).rev().find(|&at| has_at(at))
                    );
                }
            }
        }
    }

    #[test]
    fn takes_off_an_ascii_prefix() {
        for (rest, name) in [("size", "get size"), ("é", "get é"), ("", "get ")] {
            let name = Wtf8String::from(name);
            assert_eq!(name.strip_prefix("get "), Some(Wtf8String::from(rest)));
        }
        assert_eq!(
            text(&[0x61, 0xd800]).strip_prefix("a"),
            Some(text(&[0xd800]))
        );
        assert_eq!(Wtf8String::from("get").strip_prefix("get "), None);
        assert_eq!(Wtf8String::from("é").strip_prefix("get "), None);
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
    fn order_is_by_code_point_across_the_forms() {
        let samples = all_samples(3);
        for a in &samples {
            for b in &samples {
                assert_eq!(text(a).cmp(&text(b)), a.cmp(b), "{a:x?} and {b:x?}");
            }
        }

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
        assert_eq!(s.slice_code_points(0, 10), *s);
        assert!(s.slice_code_points(2, 2).is_empty());
        assert!(s.slice_code_points(3, 1).is_empty());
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
    fn indexes_by_code_point() {
        for cps in all_samples(4) {
            let text = text(&cps);
            assert_eq!(text.code_point_len(), cps.len());
            for i in 0..=cps.len() {
                assert_eq!(text.code_point_at(i), cps.get(i).copied());
                assert_eq!(
                    text.code_point_string_at(i).map(|one| cps_of(&one)),
                    cps.get(i).map(|&cp| vec![cp])
                );
            }
        }
    }

    #[test]
    fn stores_equal_ascii_alike_at_every_length() {
        let long = "0123456789abcdef".repeat(4);

        for len in 0..=long.len() {
            let expected = Wtf8String::from(&long[..len]);
            let mut buf = Wtf8Buf::new();
            long[..len].chars().for_each(|c| buf.push_char(c));

            for one in [
                Wtf8String::from(long[..len].to_owned()),
                Wtf8String::from(long.as_str())
                    .slice_code_points(0, len)
                    .into(),
                Wtf8String::from(format!("{long}é"))
                    .slice_code_points(0, len)
                    .into(),
                buf.into_string(),
            ] {
                assert_eq!(one, expected);
                assert_eq!(hash_of(&one), hash_of(&expected));
                assert_eq!(one.as_ascii(), Some(&long[..len]));
                assert_eq!(one.code_point_len(), len);
                assert_eq!(
                    one.cmp(&Wtf8String::from(long.as_str())),
                    len.cmp(&long.len())
                );
            }
        }
    }

    #[test]
    fn nul_at_the_end_of_short_text_is_part_of_it() {
        let texts = ["", "\0", "\0\0", "a", "a\0", "a\0\0", "a\0b", "a\u{1}", "b"];
        for (i, a) in texts.iter().enumerate() {
            for (j, b) in texts.iter().enumerate() {
                let (a, b) = (Wtf8String::from(*a), Wtf8String::from(*b));
                assert_eq!(a == b, i == j, "{a:?} and {b:?}");
                assert_eq!(a.cmp(&b), i.cmp(&j), "{a:?} and {b:?}");
            }
        }
    }

    #[test]
    fn a_handle_is_one_pointer_and_storage_no_larger_than_the_text_in_it() {
        assert_eq!(size_of::<Wtf8String>(), size_of::<usize>());
        assert_eq!(size_of::<Storage>(), SHORT_MAX + 2);
    }
}
