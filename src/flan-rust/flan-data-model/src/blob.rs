//! Immutable Flan `blob` values.

use std::fmt;
use std::ops::{Deref, Range};
use std::sync::Arc;

use flan_util::shares_storage;

/// An immutable Flan `blob`: a sequence of bytes, which it dereferences to. A
/// slice of one shares its storage, where [that is right](flan_util::sharing).
#[derive(Clone)]
pub struct FabricBlob {
    /// The storage.
    stored: Arc<[u8]>,
    /// Which bytes of `stored` are in this `blob`.
    shown: Range<usize>,
}

impl FabricBlob {
    /// Creates a `blob` of the given bytes.
    pub fn new(bytes: impl Into<Arc<[u8]>>) -> Self {
        let stored = bytes.into();
        Self {
            shown: 0..stored.len(),
            stored,
        }
    }

    /// Returns the bytes in `from..to`, as a `blob`.
    pub fn slice(&self, from: usize, to: usize) -> Self {
        if shares_storage(to - from, self.stored.len()) {
            Self {
                stored: Arc::clone(&self.stored),
                shown: self.shown.start + from..self.shown.start + to,
            }
        } else {
            Self::new(&self[from..to])
        }
    }

    /// Returns the bytes in an [`Arc`] of just them, copying them only if this
    /// `blob` is part of a larger storage.
    pub fn to_arc(&self) -> Arc<[u8]> {
        if self.len() == self.stored.len() {
            Arc::clone(&self.stored)
        } else {
            Arc::from(&**self)
        }
    }

    /// Returns `true` if `self` and `other` are the same part of the same
    /// storage, and so equal without a look at the bytes.
    pub(crate) fn ptr_eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.stored, &other.stored) && self.shown == other.shown
    }
}

impl Deref for FabricBlob {
    type Target = [u8];

    fn deref(&self) -> &[u8] {
        &self.stored[self.shown.clone()]
    }
}

impl fmt::Debug for FabricBlob {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        (**self).fmt(f)
    }
}

#[cfg(test)]
mod tests {
    use super::FabricBlob;

    #[test]
    fn only_the_same_part_of_a_storage_is_the_same_blob() {
        let whole = FabricBlob::new([1; 40]);
        assert!(whole.slice(0, 30).ptr_eq(&whole.slice(0, 30)));
        assert!(!whole.slice(0, 30).ptr_eq(&whole.slice(1, 31)));
        assert!(!whole.slice(0, 30).ptr_eq(&whole.slice(0, 31)));
        assert!(!whole.slice(0, 30).ptr_eq(&whole));
    }

    #[test]
    fn slices_of_slices_are_as_blobs_made_otherwise() {
        let bytes: Vec<u8> = (0..40).collect();
        let whole = FabricBlob::new(bytes.clone());
        let (mut shared, mut copied) = (0, 0);

        for start in (0..=bytes.len()).step_by(3) {
            for end in (start..=bytes.len()).step_by(2) {
                let one = whole.slice(start, end);
                for from in (0..=end - start).step_by(2) {
                    for to in (from..=end - start).step_by(3) {
                        let two = one.slice(from, to);
                        let expected = &bytes[start + from..start + to];
                        assert_eq!(*two, *expected);
                        assert_eq!(*two.to_arc(), *expected);
                        assert!(two.stored.len() <= 2 * two.len() + 1);
                        if two.stored.len() > two.len() {
                            shared += 1;
                        } else {
                            copied += 1;
                        }
                    }
                }
            }
        }

        assert!(shared > 100 && copied > 100, "{shared} and {copied}");
    }
}
