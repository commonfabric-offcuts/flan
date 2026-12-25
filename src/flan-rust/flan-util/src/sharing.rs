//! When a slice of an immutable value shares the storage of what it is a slice
//! of, and when it is a copy.
//!
//! This is for a piece of a string or of a `blob`, each of which is a
//! [tree](crate::tree) of pieces, and whose pieces may be long. An array is a tree too,
//! but its pieces are short, so it needs no rule.
//!
//! A program which goes through such a value by taking the rest of it again and again
//! (`x = x[1..]`) must not copy all the rest each time. So a slice of at least half of a
//! storage shares it, and has a start and an end of its own; any other is a copy, and so is
//! any small one. Then:
//!
//! * A slice keeps at most twice as many items in memory as it shows, however
//!   many there were in the value it came from.
//! * Going through a whole value copies little more than its length in all:
//!   first half of it, once that half is left, and then half of that, and so on.
//!
//! The half is of the _storage_, and not of the value which is sliced. That
//! value may be a slice itself, and slices of slices would otherwise keep more
//! and more which none of them shows.

/// The most items in a slice which is always a copy.
const SMALL: usize = 16;

/// Returns `true` if a slice which shows `shown` items of a storage of `stored`
/// items is to share it, and `false` if it is to be a copy.
pub const fn shares_storage(shown: usize, stored: usize) -> bool {
    shown > SMALL && shown >= stored.div_ceil(2)
}

#[cfg(test)]
mod tests {
    use super::{SMALL, shares_storage};

    #[test]
    fn shares_at_least_half_but_nothing_small() {
        for stored in 0..SMALL * 4 {
            for shown in 0..=stored {
                let expected = shown > SMALL && shown * 2 >= stored;
                assert_eq!(shares_storage(shown, stored), expected);
            }
        }
    }
}
