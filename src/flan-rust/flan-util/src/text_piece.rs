//! The pieces of a [`FlanString`](crate::FlanString), and what each holds its code
//! points as.
//!
//! A piece is an array of its code points, in one of two forms: a byte for each, if
//! it is all ASCII, and so also a `str`; or else a `u32` for each. (The idea is that
//! of Python's strings, [PEP 393](https://peps.python.org/pep-0393/), with two
//! widths.) The forms are of the pieces, and not of the whole text, so that one
//! which isn't ASCII has no bearing on the others.
//!
//! Text which is made at once is one piece, however long, so that what reads,
//! writes, or indexes it goes over one array. Text which is made of other texts has
//! theirs, but those of which two next to each other fit in [`MAX_PIECE`] are copied
//! into one. And a part of a piece is a view of it, or else a copy, by the rule of
//! [`sharing`](crate::sharing).

use std::borrow::Cow;
use std::cmp::Ordering;
use std::ops::Range;
use std::slice;

use crate::flan_string::{locate_last_seq, locate_seq};
use crate::sharing::shares_storage;
use crate::tree::{Leaf, Tree};

/// The most code points in a piece which is made by joining others.
///
/// With longer ones, finding a code point by its index takes fewer steps; with
/// shorter ones, there is less to copy for each text made of another. We tried 256,
/// 1024, and 4096, and there was little between them.
pub(crate) const MAX_PIECE: usize = 1024;

/// The most characters in a [`TextPiece::Short`]. On a 64-bit machine, it is as many
/// as fit in the room which the others take.
pub(crate) const MAX_SHORT: usize = 22;

/// A piece of text.
pub(crate) enum TextPiece {
    /// ASCII of at most [`MAX_SHORT`] characters. Most names are this short, and so
    /// need no allocation but that of the [`Tree`].
    Short(ShortText),
    /// Longer ASCII.
    Ascii(Box<str>),
    /// The code points of text in which at least one isn't ASCII.
    Wide(Box<[u32]>),
    /// Part of another piece, whose storage it shares. It isn't looked at, or how
    /// long making one takes would go by where in the text its wide characters are.
    /// So it may be held as wide though it is all ASCII. (Its indexes are `u32`s so
    /// that it takes no more room than the others.)
    View {
        /// The piece which it is part of. That is not a view itself.
        whole: Tree<TextPiece>,
        /// The index in `whole` of its first code point.
        start: u32,
        /// The index in `whole` after its last code point.
        end: u32,
    },
}

/// Short text. Two compare as these fields do, in this order.
#[derive(Eq, Ord, PartialEq, PartialOrd)]
pub(crate) struct ShortText {
    /// The text, with zeros after it.
    bytes: [u8; MAX_SHORT],
    /// Its length.
    len: u8,
}

impl ShortText {
    fn as_bytes(&self) -> &[u8] {
        &self.bytes[..usize::from(self.len)]
    }
}

impl TextPiece {
    /// Makes a piece of text which is all ASCII.
    pub(crate) fn from_ascii<T: AsRef<str> + Into<Box<str>>>(text: T) -> Self {
        let short = text.as_ref().as_bytes();
        debug_assert!(short.is_ascii());
        if short.len() > MAX_SHORT {
            return Self::Ascii(text.into());
        }
        let mut bytes = [0; MAX_SHORT];
        bytes[..short.len()].copy_from_slice(short);
        Self::Short(ShortText {
            bytes,
            len: short.len() as u8,
        })
    }

    /// Makes a piece which is a copy of some code points, in the form which they
    /// call for.
    pub(crate) fn from_code_points(cps: &[u32]) -> Self {
        if is_all_ascii(cps) {
            let text: String = cps.iter().map(|&cp| char::from(cp as u8)).collect();
            Self::from_ascii(text)
        } else {
            Self::Wide(cps.into())
        }
    }

    /// Returns the code points, as they are held.
    #[inline]
    pub(crate) fn run(&self) -> TextRun<'_> {
        match self {
            Self::Short(text) => TextRun::Ascii(text.as_bytes()),
            Self::Ascii(text) => TextRun::Ascii(text.as_bytes()),
            Self::Wide(cps) => TextRun::Wide(cps),
            Self::View { whole, start, end } => Self::run_in(whole, *start as usize..*end as usize),
        }
    }

    /// Returns part of the code points of a piece. It is a function of its own since
    /// [`Self::run`] would otherwise call itself, and so not be inlined, which is felt in
    /// all text though little of it is a view.
    #[inline(never)]
    fn run_in(whole: &Tree<Self>, range: Range<usize>) -> TextRun<'_> {
        whole.leaf_at(0).0.run().part(range)
    }

    /// Returns the text as a `str` if it is held as ASCII, or `None` if it is held as
    /// wide.
    #[inline]
    pub(crate) fn held_as_ascii(&self) -> Option<&str> {
        match self {
            Self::Short(text) => Some(as_str(text.as_bytes())),
            Self::Ascii(text) => Some(text),
            Self::Wide(_) => None,
            Self::View { whole, start, end } => {
                Self::held_as_ascii_in(whole, *start as usize..*end as usize)
            }
        }
    }

    /// Returns part of a piece as a `str` if it is held as ASCII. It is a function of its
    /// own for the same reason.
    #[inline(never)]
    fn held_as_ascii_in(whole: &Tree<Self>, range: Range<usize>) -> Option<&str> {
        Some(&whole.leaf_at(0).0.held_as_ascii()?[range])
    }

    /// Returns `true` if the text is held in the form which its code points call for.
    pub(crate) fn is_in_its_form(&self) -> bool {
        match (self, self.run()) {
            (Self::View { .. }, TextRun::Wide(cps)) => !is_all_ascii(cps),
            _ => true,
        }
    }
}

impl Leaf for TextPiece {
    #[inline]
    fn len(&self) -> usize {
        match self {
            Self::Short(text) => usize::from(text.len),
            Self::Ascii(text) => text.len(),
            Self::Wide(cps) => cps.len(),
            Self::View { start, end, .. } => (end - start) as usize,
        }
    }

    fn joined(&self, after: &Self) -> Option<Self> {
        let len = self.len() + after.len();
        if len > MAX_PIECE {
            return None;
        }
        Some(match (self.held_as_ascii(), after.held_as_ascii()) {
            (Some(a), Some(b)) => Self::from_ascii([a, b].concat()),
            _ => {
                let mut cps = Vec::with_capacity(len);
                self.run().push_to(&mut cps);
                after.run().push_to(&mut cps);
                Self::from_code_points(&cps)
            }
        })
    }

    fn part(&self, this: &Tree<Self>, range: Range<usize>) -> Self {
        let (whole, offset) = match self {
            Self::View { whole, start, .. } => (whole, *start as usize),
            _ => (this, 0),
        };
        if shares_storage(range.len(), whole.len()) {
            // Neither index is more than a tree's length can be.
            return Self::View {
                whole: whole.clone(),
                start: (offset + range.start) as u32,
                end: (offset + range.end) as u32,
            };
        }
        match (self.held_as_ascii(), self.run()) {
            (Some(text), _) => Self::from_ascii(&text[range]),
            (None, run) => Self::from_code_points(&run.part(range).to_wide()),
        }
    }
}

/// Code points which are next to each other in memory, as they are held.
#[derive(Clone, Copy)]
pub(crate) enum TextRun<'a> {
    /// ASCII alone.
    Ascii(&'a [u8]),
    /// Any text. It is all ASCII only in a [`TextPiece::View`].
    Wide(&'a [u32]),
}

impl<'a> TextRun<'a> {
    /// Returns the number of code points.
    #[inline]
    pub(crate) fn len(self) -> usize {
        match self {
            Self::Ascii(text) => text.len(),
            Self::Wide(cps) => cps.len(),
        }
    }

    /// Returns the code point at `index`, or `None` if that's past the end.
    #[inline]
    pub(crate) fn get(self, index: usize) -> Option<u32> {
        match self {
            Self::Ascii(text) => text.get(index).map(|&b| u32::from(b)),
            Self::Wide(cps) => cps.get(index).copied(),
        }
    }

    /// Returns part of it.
    #[inline]
    pub(crate) fn part(self, range: Range<usize>) -> Self {
        match self {
            Self::Ascii(text) => Self::Ascii(&text[range]),
            Self::Wide(cps) => Self::Wide(&cps[range]),
        }
    }

    /// Returns an iterator over the code points.
    pub(crate) fn code_points(self) -> RunCodePoints<'a> {
        match self {
            Self::Ascii(text) => RunCodePoints::Ascii(text.iter()),
            Self::Wide(cps) => RunCodePoints::Wide(cps.iter()),
        }
    }

    /// Returns the code points as an array of `u32`s.
    pub(crate) fn to_wide(self) -> Cow<'a, [u32]> {
        match self {
            Self::Ascii(text) => Cow::Owned(text.iter().map(|&b| u32::from(b)).collect()),
            Self::Wide(cps) => Cow::Borrowed(cps),
        }
    }

    /// Appends the code points to an array of them.
    pub(crate) fn push_to(self, out: &mut Vec<u32>) {
        match self {
            Self::Ascii(text) => out.extend(text.iter().map(|&b| u32::from(b))),
            Self::Wide(cps) => out.extend_from_slice(cps),
        }
    }

    /// Returns the number of UTF-16 code units which it takes.
    pub(crate) fn utf16_len(self) -> usize {
        match self {
            Self::Ascii(text) => text.len(),
            Self::Wide(cps) => cps.len() + cps.iter().filter(|&&cp| cp > 0xffff).count(),
        }
    }

    /// Finds the first place where `needle` is. That must not be all ASCII and held
    /// as wide.
    pub(crate) fn locate(self, needle: Self) -> Option<usize> {
        self.locate_by(
            needle,
            |t, n| locate_seq(t, n, 0),
            |t, n| locate_seq(t, n, 0),
        )
    }

    /// Finds the last place where `needle` is. What [`Self::locate`] requires of `needle`, this
    /// does too.
    pub(crate) fn locate_last(self, needle: Self) -> Option<usize> {
        self.locate_by(
            needle,
            |t, n| locate_last_seq(t, n, t.len()),
            |t, n| locate_last_seq(t, n, t.len()),
        )
    }

    /// Finds `needle` by a function for each form.
    fn locate_by(
        self,
        needle: Self,
        in_ascii: impl Fn(&[u8], &[u8]) -> Option<usize>,
        in_wide: impl Fn(&[u32], &[u32]) -> Option<usize>,
    ) -> Option<usize> {
        match (self, needle) {
            _ if needle.len() > self.len() => None,
            (Self::Ascii(text), Self::Ascii(needle)) => in_ascii(text, needle),
            (Self::Ascii(_), Self::Wide(_)) => None,
            (Self::Wide(cps), _) => in_wide(cps, &needle.to_wide()),
        }
    }
}

impl PartialEq for TextRun<'_> {
    /// Compares the code points, however each is held.
    #[inline]
    fn eq(&self, other: &Self) -> bool {
        match (*self, *other) {
            (Self::Ascii(a), Self::Ascii(b)) => a == b,
            (Self::Wide(a), Self::Wide(b)) => a == b,
            (Self::Ascii(a), Self::Wide(b)) | (Self::Wide(b), Self::Ascii(a)) => {
                a.len() == b.len() && a.iter().zip(b).all(|(&a, &b)| u32::from(a) == b)
            }
        }
    }
}

impl Eq for TextRun<'_> {}

impl PartialOrd for TextRun<'_> {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for TextRun<'_> {
    /// Compares the code points, however each is held.
    #[inline]
    fn cmp(&self, other: &Self) -> Ordering {
        match (*self, *other) {
            (Self::Ascii(a), Self::Ascii(b)) => a.cmp(b),
            (Self::Wide(a), Self::Wide(b)) => a.cmp(b),
            (a, b) => a.code_points().cmp(b.code_points()),
        }
    }
}

/// Iterator over the code points of a [`TextRun`].
#[derive(Clone, Debug)]
pub(crate) enum RunCodePoints<'a> {
    /// Over ASCII.
    Ascii(slice::Iter<'a, u8>),
    /// Over any text.
    Wide(slice::Iter<'a, u32>),
}

impl Iterator for RunCodePoints<'_> {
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

/// Returns `true` if code points are all ASCII.
pub(crate) fn is_all_ascii(cps: &[u32]) -> bool {
    cps.iter().all(|&cp| cp < 0x80)
}

/// Returns text which is held as ASCII as a `str`.
#[inline]
pub(crate) fn as_str(ascii: &[u8]) -> &str {
    str::from_utf8(ascii).expect("held as ASCII")
}
