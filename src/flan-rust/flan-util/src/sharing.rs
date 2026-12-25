//! When a slice of an immutable value shares the storage of what it is a slice
//! of, and when it is a copy.
//!
//! A program which goes through a string, an array, or a `blob` by taking the rest
//! of it again and again (`x = x[1..]`) must not copy all the rest each time. So
//! a slice of at least half of a storage shares it, and has a start and an end
//! of its own; any other is a copy, and so is any small one. Then:
//!
//! * A slice keeps at most twice as many items in memory as it shows, however
//!   many there were in the value it came from.
//! * Going through a whole value copies little more than its length in all:
//!   first half of it, once that half is left, and then half of that, and so on.
//!
//! The half is of the _storage_, and not of the value which is sliced. That
//! value may be a slice itself, and slices of slices would otherwise keep more
//! and more which none of them shows.
//!
//! The bound is on the number of items, and not on their size: an element of an
//! array which a slice hides may be large, and may itself be an array which hides
//! others. That is why a small slice is always a copy. A program may well keep
//! the end of each of many short arrays, the start of each being large (a state,
//! say, before some results), or build a new array out of the last one's end at
//! each step, which would keep every one there had been.
//!
//! An array which is all data is held in a form of its own, so a slice of any
//! other has to find out whether it has anything else in it. It mustn't look at
//! all of itself for that each time, either. So such a slice records where the
//! last such thing in it is, for [`last_in`] to go by.
//!
//! An array of data doesn't go by this rule, but is a [tree](crate::tree) of small
//! pieces. A string is a tree too, and so is a `blob`, whose pieces may be long, and
//! each piece goes by it.

use std::ops::Range;

/// The most items in a slice which is always a copy.
const SMALL: usize = 16;

/// Returns `true` if a slice which shows `shown` items of a storage of `stored`
/// items is to share it, and `false` if it is to be a copy.
pub const fn shares_storage(shown: usize, stored: usize) -> bool {
    shown > SMALL && shown >= stored.div_ceil(2)
}

/// Finds the index of the last of `items[range]` for which `is_sought` is true.
/// `known` is that of the last one before an end which `range` doesn't go past,
/// or, if that isn't known, any number not less than the end of `range`.
///
/// It looks at nothing if `known` is before the end of `range`. So where it is
/// recorded for each slice, going through a whole value by taking the rest again
/// and again, or by taking the last item off, looks at each item once at most.
pub fn last_in<T>(
    items: &[T],
    range: Range<usize>,
    known: usize,
    is_sought: impl Fn(&T) -> bool,
) -> Option<usize> {
    if known < range.end {
        (known >= range.start).then_some(known)
    } else {
        let last = items[range.clone()].iter().rposition(is_sought)?;
        Some(range.start + last)
    }
}

#[cfg(test)]
mod tests {
    use super::{SMALL, last_in, shares_storage};

    #[test]
    fn shares_at_least_half_but_nothing_small() {
        for stored in 0..SMALL * 4 {
            for shown in 0..=stored {
                let expected = shown > SMALL && shown * 2 >= stored;
                assert_eq!(shares_storage(shown, stored), expected);
            }
        }
    }

    #[test]
    fn finds_the_last_with_and_without_knowing_it() {
        const LEN: usize = 6;
        for sought in 0..1u32 << LEN {
            let items: Vec<bool> = (0..LEN).map(|i| sought & (1 << i) != 0).collect();
            let last = |range, known| last_in(&items, range, known, |&is_sought| is_sought);
            let last_before = |end: usize| (0..end).rfind(|&i| items[i]);
            for end in 0..=LEN {
                for start in 0..=end {
                    let expected = last_before(end).filter(|&i| i >= start);
                    for known_end in end..=LEN {
                        // A slice up to `known_end` which has one records it.
                        if let Some(known) = last_before(known_end) {
                            assert_eq!(last(start..end, known), expected);
                        }
                    }
                    assert_eq!(last(start..end, usize::MAX), expected);
                }
            }
        }
    }
}
