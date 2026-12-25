//! Immutable Flan `blob` values.
//!
//! A `blob` is a [tree](flan_util::tree) of pieces, each an array of bytes. One which
//! is made at once is one piece, however long, so that what reads, writes, or
//! indexes it goes over one array. One which is made of others has theirs, but those
//! of which two next to each other fit in [`MAX_PIECE`] are copied into one. And a
//! part of a piece is a view of it, or else a copy, by the rule of
//! [`sharing`](flan_util::sharing). This is how a string is held too.

use std::borrow::Cow;
use std::cmp::Ordering;
use std::fmt;
use std::ops::Range;
use std::sync::Arc;

use flan_util::tree::{Leaf, Tree};
use flan_util::{locate_last_seq, locate_seq, shares_storage};

use crate::problem::{MAX_BLOB_LENGTH, RuntimeError};

/// The most bytes in a piece which is made by joining others.
const MAX_PIECE: usize = 1024;

/// A piece of a `blob`.
struct BlobPiece {
    /// The storage.
    stored: Arc<[u8]>,
    /// Which bytes of `stored` are in this piece.
    shown: Range<usize>,
}

impl BlobPiece {
    fn new(stored: Arc<[u8]>) -> Self {
        Self {
            shown: 0..stored.len(),
            stored,
        }
    }

    fn bytes(&self) -> &[u8] {
        &self.stored[self.shown.clone()]
    }
}

impl Leaf for BlobPiece {
    fn len(&self) -> usize {
        self.shown.len()
    }

    fn joined(&self, after: &Self) -> Option<Self> {
        (self.len() + after.len() <= MAX_PIECE)
            .then(|| Self::new([self.bytes(), after.bytes()].concat().into()))
    }

    fn part(&self, _: &Tree<Self>, range: Range<usize>) -> Self {
        if shares_storage(range.len(), self.stored.len()) {
            Self {
                stored: Arc::clone(&self.stored),
                shown: self.shown.start + range.start..self.shown.start + range.end,
            }
        } else {
            Self::new(self.bytes()[range].into())
        }
    }
}

/// An immutable Flan `blob`: a sequence of bytes. Cloning is O(1). Finding a byte by
/// its index, a slice, and joining two each take time in proportion to the logarithm
/// of the length at most.
#[derive(Clone)]
pub struct FabricBlob {
    tree: Tree<BlobPiece>,
}

impl FabricBlob {
    /// Creates a `blob` of the given bytes.
    pub fn new(bytes: impl Into<Arc<[u8]>>) -> Self {
        Self {
            tree: Tree::leaf(BlobPiece::new(bytes.into())),
        }
    }

    /// Returns the number of bytes.
    pub fn len(&self) -> usize {
        self.tree.len()
    }

    /// Returns `true` if there are no bytes.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Returns the byte at `index`, or `None` if that's past the end.
    pub fn get(&self, index: usize) -> Option<u8> {
        let (piece, start) = self.tree.leaf_at(index);
        piece.bytes().get(index - start).copied()
    }

    /// Returns the bytes, in pieces, for going through them without a copy.
    pub fn pieces(&self) -> impl Iterator<Item = &[u8]> {
        self.tree.leaves().map(BlobPiece::bytes)
    }

    /// Returns the bytes side by side, which is a copy only if they are held in more
    /// than one piece.
    pub fn to_bytes(&self) -> Cow<'_, [u8]> {
        match self.tree.as_leaf() {
            Some(piece) => Cow::Borrowed(piece.bytes()),
            None => Cow::Owned(self.pieces().collect::<Vec<_>>().concat()),
        }
    }

    /// Returns the bytes in `from..to`, as a `blob`. It is one of its own, and never
    /// the same by [identity](crate::Value::same_identity) as another.
    pub fn slice(&self, from: usize, to: usize) -> Self {
        Self {
            tree: self.tree.slice(from, to).apart(),
        }
    }

    /// Returns the bytes of this `blob` and then of another, returning `BlobTooLong` if
    /// that would exceed [`MAX_BLOB_LENGTH`].
    pub fn join(&self, after: &Self) -> Result<Self, RuntimeError> {
        if after.len() > MAX_BLOB_LENGTH - self.len() {
            return Err(RuntimeError::blob_too_long());
        }
        Ok(Self {
            tree: self.tree.join(&after.tree),
        })
    }

    /// Returns `true` if the bytes of `part` are in this `blob` at index `at`.
    pub fn has_at(&self, part: &Self, at: usize) -> bool {
        at <= self.len()
            && part.len() <= self.len() - at
            && self.pieces_beside(at, part).all(|[a, b]| a == b)
    }

    /// Finds the first place at or after index `from` where the bytes of `needle` are.
    /// (If it has none, that is `from`.)
    pub fn locate(&self, needle: &Self, from: usize) -> Option<usize> {
        let bytes = needle.to_bytes();
        self.tree.locate(
            needle.len(),
            from,
            |piece, range| locate_seq(&piece.bytes()[range], &bytes, 0),
            |piece, i, at| piece.bytes()[i] == bytes[0] && self.has_at(needle, at),
        )
    }

    /// Finds the last place at or before index `from` where the bytes of `needle` are.
    /// (If it has none, that is `from`.)
    pub fn locate_last(&self, needle: &Self, from: usize) -> Option<usize> {
        let bytes = needle.to_bytes();
        self.tree.locate_last(
            needle.len(),
            from,
            |piece, range| {
                let part = &piece.bytes()[range];
                locate_last_seq(part, &bytes, part.len())
            },
            |piece, i, at| piece.bytes()[i] == bytes[0] && self.has_at(needle, at),
        )
    }

    /// Returns an iterator over runs of the same lengths in this `blob`, from `index`
    /// on, and in `other`, up to where either ends.
    fn pieces_beside<'a>(
        &'a self,
        index: usize,
        other: &'a Self,
    ) -> impl Iterator<Item = [&'a [u8]; 2]> {
        let beside = self.tree.leaves_beside(index, &other.tree);
        beside.map(|both| both.map(|(piece, range)| &piece.bytes()[range]))
    }

    /// Returns `true` if `self` and `other` are the same `blob`, and not just equal ones,
    /// or ones which share storage.
    pub(crate) fn ptr_eq(&self, other: &Self) -> bool {
        self.tree.ptr_eq(&other.tree)
    }
}

impl PartialEq for FabricBlob {
    fn eq(&self, other: &Self) -> bool {
        self.ptr_eq(other) || (self.len() == other.len() && self.has_at(other, 0))
    }
}

impl Eq for FabricBlob {}

impl PartialOrd for FabricBlob {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for FabricBlob {
    fn cmp(&self, other: &Self) -> Ordering {
        self.pieces_beside(0, other)
            .map(|[a, b]| a.cmp(b))
            .find(|order| order.is_ne())
            .unwrap_or_else(|| self.len().cmp(&other.len()))
    }
}

impl fmt::Debug for FabricBlob {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.to_bytes().fmt(f)
    }
}

#[cfg(test)]
mod tests {
    use super::{FabricBlob, MAX_BLOB_LENGTH, MAX_PIECE};

    #[test]
    fn a_slice_is_the_same_as_no_other_blob() {
        let long = FabricBlob::new([1; MAX_PIECE + 1]);
        let whole = long.join(&long).unwrap();
        assert!(whole.ptr_eq(&whole.clone()));
        for (from, to) in [(0, 30), (0, MAX_PIECE + 1), (5, 2 * MAX_PIECE)] {
            let slice = whole.slice(from, to);
            assert!(slice.ptr_eq(&slice.clone()));
            assert!(!slice.ptr_eq(&whole.slice(from, to)));
            assert!(!slice.ptr_eq(&whole));
        }
    }

    #[test]
    fn views_are_joined_by_what_they_show() {
        let whole = FabricBlob::new((0..40).collect::<Vec<u8>>());
        let (a, b) = (whole.slice(3, 38), whole.slice(0, 25));
        assert!(
            [&a, &b]
                .iter()
                .all(|blob| blob.tree.as_leaf().unwrap().stored.len() == 40)
        );
        let expected: Vec<u8> = (3..38).chain(0..25).collect();
        assert_eq!(*a.join(&b).unwrap().to_bytes(), expected);
    }

    #[test]
    fn long_blobs_with_one_byte_changed_are_not_equal() {
        let bytes: Vec<u8> = (0..5 * MAX_PIECE).map(|i| 1 + (i % 3) as u8).collect();
        let whole = FabricBlob::new(bytes.clone());
        for at in (0..bytes.len()).step_by(MAX_PIECE / 3) {
            let changed = [0, 9].map(|byte| {
                let mut bytes = bytes.clone();
                bytes[at] = byte;
                let before = whole.slice(0, at).join(&FabricBlob::new([byte])).unwrap();
                let made = before.join(&whole.slice(at + 1, bytes.len())).unwrap();
                (made, bytes)
            });
            for (a, a_bytes) in &changed {
                assert_eq!(a.cmp(&whole), a_bytes.cmp(&bytes));
                for (b, b_bytes) in &changed {
                    assert_eq!(a == b, a_bytes == b_bytes);
                    assert_eq!(a.cmp(b), a_bytes.cmp(b_bytes));
                }
            }
        }
    }

    #[test]
    fn a_slice_keeps_at_most_twice_what_it_shows() {
        let mut rest = FabricBlob::new([1; 5000]);
        while !rest.is_empty() {
            let piece = rest.tree.as_leaf().unwrap();
            assert!(piece.stored.len() <= 2 * rest.len());
            rest = rest.slice(1, rest.len());
        }
    }

    #[test]
    fn joins_as_many_bytes_as_can_be() {
        let mut half = FabricBlob::new([1; 1 << 16]);
        while half.len() < 1 << 31 {
            half = half.join(&half).unwrap();
        }
        let most = half.join(&half.slice(1, half.len())).unwrap();
        assert_eq!(most.len(), MAX_BLOB_LENGTH);
        assert_eq!(most.get(MAX_BLOB_LENGTH - 1), Some(1));
        assert!(most.join(&FabricBlob::new([1])).is_err());
        assert!(half.join(&half).is_err());
        assert!(most.join(&FabricBlob::new([])).unwrap() == most);
    }

    #[test]
    fn up_to_a_piece_is_one_piece_however_made() {
        let one = FabricBlob::new([1]);
        let (mut by_end, mut by_start) = (FabricBlob::new([]), FabricBlob::new([]));
        for len in 1..=MAX_PIECE + 1 {
            (by_end, by_start) = (by_end.join(&one).unwrap(), one.join(&by_start).unwrap());
            assert_eq!(by_end, by_start);
            for made in [&by_end, &by_start] {
                assert_eq!(made.len(), len);
                assert_eq!(made.tree.as_leaf().is_some(), len <= MAX_PIECE);
            }
        }
    }

    /// Checks that a `blob` does all that one made at once of `bytes` does, by itself and
    /// with each of `others`, which come with their bytes too.
    fn check(blob: &FabricBlob, bytes: &[u8], others: &[(&FabricBlob, &[u8])]) {
        assert_eq!(blob.len(), bytes.len());
        assert_eq!(blob.is_empty(), bytes.is_empty());
        assert_eq!(*blob.to_bytes(), *bytes);
        assert_eq!(blob.pieces().collect::<Vec<_>>().concat(), bytes);
        assert_eq!(format!("{blob:?}"), format!("{bytes:?}"));
        for at in [0, 1, bytes.len() / 2, bytes.len()] {
            assert_eq!(blob.get(at), bytes.get(at).copied());
        }

        let whole = FabricBlob::new(bytes);
        for (hay, hay_bytes) in others.iter().chain(&[(&whole, bytes)]) {
            assert_eq!(blob == *hay, bytes == *hay_bytes);
            assert_eq!(blob.cmp(hay), bytes.cmp(hay_bytes));
            assert_eq!(hay.cmp(&blob), hay_bytes.cmp(&bytes));

            let len = hay_bytes.len();
            let has_at = |at: usize| hay_bytes[at..].starts_with(bytes);
            for at in [0, 1, len / 2, len].map(|at| at.min(len)) {
                assert_eq!(hay.has_at(blob, at), has_at(at));
                assert_eq!(hay.locate(blob, at), (at..=len).find(|&at| has_at(at)));
                assert_eq!(
                    hay.locate_last(blob, at),
                    (0..=at).rev().find(|&at| has_at(at))
                );
            }
        }
    }

    #[test]
    fn is_as_an_array_of_its_bytes_after_anything() {
        // A number less than the one given, by chance, but the same each time.
        let mut state = 12345u32;
        let mut chance = move |n: usize| {
            state = state.wrapping_mul(1_103_515_245).wrapping_add(12345);
            (state >> 8) as usize % n
        };
        let mut all: Vec<(FabricBlob, Vec<u8>)> = vec![(FabricBlob::new([]), vec![])];
        let (mut in_pieces, mut across) = (0, 0);

        for _ in 0..3000 {
            let (one, one_bytes) = all[chance(all.len())].clone();
            let (two, two_bytes) = all[chance(all.len())].clone();
            let from = chance(one.len() + 1);
            let to = from + chance(one.len() - from + 1);
            let (made, bytes) = match chance(4) {
                // One made at once, in which the same few bytes come again.
                0 => {
                    let most = [30, MAX_PIECE + 200][chance(2)];
                    let (len, kinds) = (chance(most), 1 + chance(3));
                    let bytes: Vec<u8> = (0..len).map(|_| chance(kinds) as u8).collect();
                    (FabricBlob::new(bytes.clone()), bytes)
                }
                1 => (one.slice(from, to), one_bytes[from..to].to_vec()),
                _ => (
                    one.join(&two).unwrap(),
                    [one_bytes.clone(), two_bytes.clone()].concat(),
                ),
            };
            if bytes.len() > 6 * MAX_PIECE {
                continue;
            }

            check(&made, &bytes, &[(&one, &one_bytes), (&two, &two_bytes)]);
            let seam = made.pieces().next().map_or(0, <[u8]>::len);
            let (from, to) = if seam < made.len() && chance(2) == 0 {
                // A few bytes across the end of the first piece.
                across += 1;
                (
                    seam - chance(5.min(seam)),
                    (seam + chance(5)).min(made.len()),
                )
            } else {
                let from = chance(made.len() + 1);
                (from, from + chance(made.len() - from + 1))
            };
            check(&made.slice(from, to), &bytes[from..to], &[(&made, &bytes)]);

            in_pieces += usize::from(made.tree.as_leaf().is_none());
            let place = chance(40);
            if place < all.len() {
                all[place] = (made, bytes);
            } else {
                all.push((made, bytes));
            }
        }

        assert!(in_pieces > 300 && across > 200, "{in_pieces} and {across}");
    }
}
