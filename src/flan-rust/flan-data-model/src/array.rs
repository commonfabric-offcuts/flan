//! Immutable Flan `array` values with compact storage for dense arrays and
//! runs of holes.
//!
//! A dense array stores its elements contiguously as `Box<[Value]>`. An array
//! containing any hole stores its total length and only its present
//! `(index, Value)` pairs in sorted index order, so runs of holes up to
//! [`MAX_ARRAY_LENGTH`] (`2^32 - 1`) take no memory in proportion to their
//! length. A slice shares the storage of the array it is a slice of, where
//! [that is right](flan_util::sharing).

use std::fmt;
use std::ops::Range;
use std::sync::Arc;

use flan_util::shares_storage;

use crate::problem::{MAX_ARRAY_LENGTH, RuntimeError};
use crate::value::{Value, drop_array_storage, fmt_array_debug};

/// Internal storage of a [`FabricArray`].
pub(crate) enum ArrayStorage {
    /// Dense array with no holes: every index `0..values.len()` is present.
    Dense(Box<[Value]>),
    /// Sparse array with at least one hole: `entries` holds strictly
    /// increasing `(index, Value)` pairs with every `index < len`.
    Sparse {
        len: usize,
        entries: Box<[(usize, Value)]>,
    },
    /// Part of another array, whose storage it shares.
    Slice {
        /// The storage which holds it, `Dense` or `Sparse`.
        whole: Arc<ArrayStorage>,
        /// The index in `whole` of its first slot.
        start: u32,
        /// Its length, holes included.
        len: u32,
        /// Which elements of `whole` are in it, by position, not counting holes.
        shown: Range<u32>,
    },
}

impl ArrayStorage {
    /// Returns what is in the array.
    fn view(&self) -> ArrayView<'_> {
        match self {
            Self::Dense(values) => ArrayView::Dense(values),
            Self::Sparse { len, entries } => ArrayView::Sparse {
                start: 0,
                len: *len,
                entries,
            },
            Self::Slice {
                whole,
                start,
                len,
                shown,
            } => {
                let shown = shown.start as usize..shown.end as usize;
                match &**whole {
                    Self::Dense(values) => ArrayView::Dense(&values[shown]),
                    Self::Sparse { entries, .. } => ArrayView::Sparse {
                        start: *start as usize,
                        len: *len as usize,
                        entries: &entries[shown],
                    },
                    Self::Slice { .. } => unreachable!("a slice shares the storage of a whole"),
                }
            }
        }
    }
}

/// What is in an array, whether or not it is part of a larger one.
#[derive(Clone, Copy)]
enum ArrayView<'a> {
    /// An element in each slot.
    Dense(&'a [Value]),
    /// `len` slots, of which some may be holes. The index of each entry is
    /// `start` more than that of its slot.
    Sparse {
        start: usize,
        len: usize,
        entries: &'a [(usize, Value)],
    },
}

impl ArrayView<'_> {
    /// Returns the number of elements, not counting holes.
    fn size(&self) -> usize {
        match self {
            Self::Dense(values) => values.len(),
            Self::Sparse { entries, .. } => entries.len(),
        }
    }
}

/// One step yielded by [`FabricArray::items`]: either a present element or a
/// maximal run of consecutive holes.
#[derive(Clone, Copy, Debug)]
pub enum ArrayItem<'a> {
    /// A present element at `index`.
    Value {
        /// Zero-based element index.
        index: usize,
        /// The element value.
        value: &'a Value,
    },
    /// A maximal run of `count` (`>= 1`) consecutive holes starting at `index`.
    Holes {
        /// Zero-based starting index of the hole run.
        index: usize,
        /// Number of consecutive holes.
        count: usize,
    },
}

/// An immutable Flan `array`: an ordered sequence of up to
/// [`MAX_ARRAY_LENGTH`] slots, each either a present [`Value`] or a hole.
#[derive(Clone)]
pub struct FabricArray {
    storage: Option<Arc<ArrayStorage>>,
}

impl fmt::Debug for FabricArray {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt_array_debug(self, f)
    }
}

impl FabricArray {
    /// Creates an empty array.
    pub fn empty() -> Self {
        Self {
            storage: Some(Arc::new(ArrayStorage::Dense(Box::from([])))),
        }
    }

    /// Creates an array from a `Vec<Option<Value>>`, where `None` is a hole,
    /// returning `ArrayTooLong` if `slots.len()` exceeds [`MAX_ARRAY_LENGTH`].
    pub fn from_slots(slots: Vec<Option<Value>>) -> Result<Self, RuntimeError> {
        if slots.len() > MAX_ARRAY_LENGTH {
            return Err(RuntimeError::array_too_long());
        }
        if slots.is_empty() {
            return Ok(Self::empty());
        }
        let has_holes = slots.iter().any(Option::is_none);
        if !has_holes {
            let values: Vec<Value> = slots.into_iter().flatten().collect();
            return Self::from_values(values);
        }
        let len = slots.len();
        let entries: Vec<(usize, Value)> = slots
            .into_iter()
            .enumerate()
            .filter_map(|(i, slot)| slot.map(|v| (i, v)))
            .collect();
        Ok(Self {
            storage: Some(Arc::new(ArrayStorage::Sparse {
                len,
                entries: entries.into_boxed_slice(),
            })),
        })
    }

    /// Creates a dense array with no holes from a `Vec<Value>`, returning
    /// `ArrayTooLong` if `values.len()` exceeds [`MAX_ARRAY_LENGTH`].
    pub fn from_values(values: Vec<Value>) -> Result<Self, RuntimeError> {
        if values.len() > MAX_ARRAY_LENGTH {
            return Err(RuntimeError::array_too_long());
        }
        if values.is_empty() {
            return Ok(Self::empty());
        }
        Ok(Self {
            storage: Some(Arc::new(ArrayStorage::Dense(values.into_boxed_slice()))),
        })
    }

    fn view(&self) -> ArrayView<'_> {
        self.storage
            .as_ref()
            .map_or(ArrayView::Dense(&[]), |storage| storage.view())
    }

    /// Returns the array's length, holes included.
    pub fn len(&self) -> usize {
        match self.view() {
            ArrayView::Dense(values) => values.len(),
            ArrayView::Sparse { len, .. } => len,
        }
    }

    /// Returns the number of present elements (excluding holes).
    pub fn size(&self) -> usize {
        self.view().size()
    }

    /// Returns `true` if the array has length 0.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Returns the element at `index`, or `None` if `index` is out of bounds
    /// or holds a hole.
    pub fn get(&self, index: usize) -> Option<&Value> {
        match self.view() {
            ArrayView::Dense(values) => values.get(index),
            ArrayView::Sparse { start, entries, .. } => entries
                .binary_search_by_key(&index, |(i, _)| *i - start)
                .ok()
                .map(|pos| &entries[pos].1),
        }
    }

    /// Returns the index of the first hole in the array, or `None` if the
    /// array has no holes.
    pub fn first_hole(&self) -> Option<usize> {
        match self.view() {
            ArrayView::Dense(_) => None,
            ArrayView::Sparse {
                start,
                len,
                entries,
            } => {
                for (expected, (actual, _)) in entries.iter().enumerate() {
                    if *actual - start != expected {
                        return Some(expected);
                    }
                }
                if entries.len() < len {
                    Some(entries.len())
                } else {
                    None
                }
            }
        }
    }

    /// Iterates over the array's elements and maximal runs of holes in index
    /// order, taking O(1) time per run of holes regardless of its length.
    pub fn items(&self) -> ArrayItems<'_> {
        self.items_from(0)
    }

    /// Iterates like [`items`](Self::items), but starting at index `from`,
    /// without visiting what is before it. If `from` is inside a run of holes,
    /// the first item is just the rest of that run.
    pub fn items_from(&self, from: usize) -> ArrayItems<'_> {
        ArrayItems {
            view: self.view(),
            entry_pos: self.size_before(from),
            cursor: from,
        }
    }

    /// Returns how many elements are before index `index`.
    fn size_before(&self, index: usize) -> usize {
        match self.view() {
            ArrayView::Dense(_) => index,
            ArrayView::Sparse { start, entries, .. } => {
                entries.partition_point(|(i, _)| *i - start < index)
            }
        }
    }

    /// Returns the elements and holes in `from..to`, as an array, sharing this
    /// one's storage where [that is right](flan_util::sharing).
    pub fn slice(&self, from: usize, to: usize) -> Self {
        assert!(from <= to && to <= self.len());
        let Some(storage) = self.storage.as_ref().filter(|_| from < to) else {
            return Self::empty();
        };
        let shown = self.size_before(from)..self.size_before(to);
        let (whole, start, first) = match &**storage {
            ArrayStorage::Slice {
                whole,
                start,
                shown,
                ..
            } => (whole, *start as usize, shown.start as usize),
            _ => (storage, 0, 0),
        };
        let len = to - from;
        let has_holes = shown.len() < len;

        let storage = if shares_storage(shown.len(), whole.view().size()) {
            // Each of these is an array's index or length, and so fits.
            ArrayStorage::Slice {
                whole: Arc::clone(whole),
                start: (start + from) as u32,
                len: len as u32,
                shown: (first + shown.start) as u32..(first + shown.end) as u32,
            }
        } else {
            let entries = shown.map(|pos| {
                let (index, value) = self.present_at(pos).expect("in the array");
                (index - from, value.clone())
            });
            if has_holes {
                let entries = entries.collect();
                ArrayStorage::Sparse { len, entries }
            } else {
                ArrayStorage::Dense(entries.map(|(_, value)| value).collect())
            }
        };
        Self {
            storage: Some(Arc::new(storage)),
        }
    }

    /// Returns the `entry_pos`-th present `(index, &Value)` pair in index
    /// order, or `None` if `entry_pos >= self.size()`.
    pub fn present_at(&self, entry_pos: usize) -> Option<(usize, &Value)> {
        match self.view() {
            ArrayView::Dense(values) => values.get(entry_pos).map(|v| (entry_pos, v)),
            ArrayView::Sparse { start, entries, .. } => {
                entries.get(entry_pos).map(|(i, v)| (*i - start, v))
            }
        }
    }

    /// Returns `true` if `self` and `other` are the same array, and not just
    /// equal ones, or slices which share storage.
    pub(crate) fn ptr_eq(&self, other: &Self) -> bool {
        match (&self.storage, &other.storage) {
            (Some(a), Some(b)) => Arc::ptr_eq(a, b),
            _ => false,
        }
    }

    /// Moves out the owned storage if this is the sole handle, leaving `self`
    /// empty so its `Drop` is a no-op. Of a slice, it is the storage which the
    /// slice shares, if nothing else does.
    pub(crate) fn into_unique_inner(mut self) -> Option<ArrayStorage> {
        self.take_unique_inner()
    }

    fn take_unique_inner(&mut self) -> Option<ArrayStorage> {
        match Arc::into_inner(self.storage.take()?)? {
            ArrayStorage::Slice { whole, .. } => Arc::into_inner(whole),
            storage => Some(storage),
        }
    }
}

impl Default for FabricArray {
    fn default() -> Self {
        Self::empty()
    }
}

impl Drop for FabricArray {
    fn drop(&mut self) {
        if let Some(storage) = self.take_unique_inner() {
            drop_array_storage(storage);
        }
    }
}

/// Resumable iterator over a [`FabricArray`]'s elements and hole runs.
pub struct ArrayItems<'a> {
    view: ArrayView<'a>,
    entry_pos: usize,
    cursor: usize,
}

impl<'a> Iterator for ArrayItems<'a> {
    type Item = ArrayItem<'a>;

    fn next(&mut self) -> Option<Self::Item> {
        match self.view {
            ArrayView::Dense(values) => {
                let value = values.get(self.entry_pos)?;
                let index = self.entry_pos;
                self.entry_pos += 1;
                Some(ArrayItem::Value { index, value })
            }
            ArrayView::Sparse {
                start,
                len,
                entries,
            } => {
                let entry = entries.get(self.entry_pos);
                let index = entry.map_or(len, |(i, _)| *i - start);
                if self.cursor < index {
                    let holes = ArrayItem::Holes {
                        index: self.cursor,
                        count: index - self.cursor,
                    };
                    self.cursor = index;
                    Some(holes)
                } else if let Some((_, value)) = entry {
                    self.entry_pos += 1;
                    self.cursor = index + 1;
                    Some(ArrayItem::Value { index, value })
                } else {
                    None
                }
            }
        }
    }
}

/// Builder for [`FabricArray`] that enforces [`MAX_ARRAY_LENGTH`] and stores
/// sparse hole runs compactly (see [`push_holes`](Self::push_holes)).
#[derive(Debug, Default)]
pub struct FabricArrayBuilder {
    len: usize,
    state: BuilderState,
}

#[derive(Debug)]
enum BuilderState {
    Dense(Vec<Value>),
    Sparse(Vec<(usize, Value)>),
}

impl Default for BuilderState {
    fn default() -> Self {
        Self::Dense(Vec::new())
    }
}

impl FabricArrayBuilder {
    /// Creates an empty builder.
    pub fn new() -> Self {
        Self::default()
    }

    /// Creates an empty builder with room for `size` elements, not counting
    /// holes.
    pub fn with_capacity(size: usize) -> Self {
        Self {
            len: 0,
            state: BuilderState::Dense(Vec::with_capacity(size)),
        }
    }

    /// Returns the builder's current length, holes included.
    pub fn len(&self) -> usize {
        self.len
    }

    /// Returns `true` if no elements or holes have been added yet.
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// Appends a single element, returning `ArrayTooLong` if the array would
    /// exceed [`MAX_ARRAY_LENGTH`].
    pub fn push_value(&mut self, value: Value) -> Result<(), RuntimeError> {
        let Some(new_len) = (self.len as u64).checked_add(1) else {
            return Err(RuntimeError::array_too_long());
        };
        if new_len > MAX_ARRAY_LENGTH as u64 {
            return Err(RuntimeError::array_too_long());
        }
        let idx = self.len;
        self.len = new_len as usize;
        match &mut self.state {
            BuilderState::Dense(values) => values.push(value),
            BuilderState::Sparse(entries) => entries.push((idx, value)),
        }
        Ok(())
    }

    /// Appends `count` consecutive holes in time and memory independent of
    /// `count` (the first hole in a previously dense builder converts existing
    /// elements into sparse storage), returning `ArrayTooLong` if the array
    /// would exceed [`MAX_ARRAY_LENGTH`].
    pub fn push_holes(&mut self, count: u64) -> Result<(), RuntimeError> {
        if count == 0 {
            return Ok(());
        }
        let Some(new_len) = (self.len as u64).checked_add(count) else {
            return Err(RuntimeError::array_too_long());
        };
        if new_len > MAX_ARRAY_LENGTH as u64 {
            return Err(RuntimeError::array_too_long());
        }
        if let BuilderState::Dense(values) = &mut self.state {
            let entries = std::mem::take(values).into_iter().enumerate().collect();
            self.state = BuilderState::Sparse(entries);
        }
        self.len = new_len as usize;
        Ok(())
    }

    /// Gives up building, and returns the elements so far, each with its index.
    pub fn into_entries(self) -> Vec<(usize, Value)> {
        match self.state {
            BuilderState::Dense(values) => values.into_iter().enumerate().collect(),
            BuilderState::Sparse(entries) => entries,
        }
    }

    /// Finishes building and returns the immutable [`FabricArray`].
    pub fn build(self) -> FabricArray {
        if self.len == 0 {
            return FabricArray::empty();
        }
        let storage = match self.state {
            BuilderState::Dense(values) => ArrayStorage::Dense(values.into_boxed_slice()),
            BuilderState::Sparse(entries) => ArrayStorage::Sparse {
                len: self.len,
                entries: entries.into_boxed_slice(),
            },
        };
        FabricArray {
            storage: Some(Arc::new(storage)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Gets a comparable form of an item: its index, and its element or its
    /// count of holes.
    fn shown(item: ArrayItem<'_>) -> (usize, Result<String, usize>) {
        match item {
            ArrayItem::Value { index, value } => (index, Ok(format!("{value:?}"))),
            ArrayItem::Holes { index, count } => (index, Err(count)),
        }
    }

    #[test]
    fn a_slice_keeps_at_most_twice_the_elements_it_shows() {
        for holes in [0, 100] {
            let mut builder = FabricArrayBuilder::new();
            for i in 0..100 {
                builder.push_value(Value::int(i)).unwrap();
            }
            builder.push_holes(holes).unwrap();
            let mut rest = builder.build();
            while rest.size() > 0 {
                let storage = rest.storage.as_ref().unwrap();
                let kept = match &**storage {
                    ArrayStorage::Slice { whole, .. } => whole.view().size(),
                    storage => storage.view().size(),
                };
                assert!(kept <= 2 * rest.size(), "{kept} for {}", rest.size());
                rest = rest.slice(1, rest.len());
            }
        }
    }

    #[test]
    fn slices_arrays_as_long_as_can_be() {
        // One element, holes, and enough elements at the end to be shared.
        const LAST: usize = 20;
        let mut builder = FabricArrayBuilder::new();
        builder.push_value(Value::int(1)).unwrap();
        builder
            .push_holes((MAX_ARRAY_LENGTH - 1 - LAST) as u64)
            .unwrap();
        for i in 0..LAST {
            builder.push_value(Value::int(i)).unwrap();
        }
        let array = builder.build();

        let rest = array.slice(1, MAX_ARRAY_LENGTH);
        assert!(is_shared(&rest));
        assert_eq!(rest.len(), MAX_ARRAY_LENGTH - 1);
        assert_eq!(rest.present_at(0).unwrap().0, rest.len() - LAST);

        let last = rest.slice(rest.len() - LAST + 1, rest.len());
        assert!(is_shared(&last));
        assert_eq!((last.len(), last.first_hole()), (LAST - 1, None));
        assert_eq!(last.get(0).map(int_of), Some(int_of(&Value::int(1))));
    }

    #[test]
    fn items_from_gives_the_rest_of_the_items() {
        // Each array is given as its elements, with `0` for a hole.
        let arrays: [&[i64]; 6] = [
            &[],
            &[1, 2, 1, 3],
            &[0, 0, 0],
            &[0, 0, 1, 0, 0, 0, 2, 1, 0, 0],
            &[1, 0, 2],
            &[0, 1, 0, 0, 2],
        ];

        for slots in arrays {
            let array = FabricArray::from_slots(
                slots
                    .iter()
                    .map(|&n| (n != 0).then(|| Value::int(n)))
                    .collect(),
            )
            .unwrap();

            for from in 0..=slots.len() {
                let expected: Vec<_> = array
                    .items()
                    .filter_map(|item| match item {
                        ArrayItem::Holes { index, count } if index < from => {
                            let end = index + count;
                            (end > from).then(|| (from, Err(end - from)))
                        }
                        item => Some(shown(item)).filter(|(index, _)| *index >= from),
                    })
                    .collect();
                let got: Vec<_> = array.items_from(from).map(shown).collect();

                assert_eq!(got, expected, "{slots:?} from {from}");
            }
        }
    }

    /// Whether an array is a slice which shares its storage.
    fn is_shared(array: &FabricArray) -> bool {
        matches!(array.storage.as_deref(), Some(ArrayStorage::Slice { .. }))
    }

    #[test]
    fn slices_of_slices_are_as_arrays_made_otherwise() {
        // Each array has a run of elements which is long enough to be shared, and
        // three slots before it and three after, each with a hole or not. It is
        // cut at each of those.
        const RUN: usize = 17;
        const LEN: usize = 3 + RUN + 3;
        let cuts = |from: usize| (from..=LEN).filter(|&i| i <= 3 || i >= 3 + RUN);
        let (mut shared, mut copied) = (0, 0);

        for places in 0..1u32 << 6 {
            let is_element = |i: usize| match i {
                0..3 => places & (1 << i) != 0,
                i if i < 3 + RUN => true,
                i => places & (1 << (i - RUN)) != 0,
            };
            let slots: Vec<Option<Value>> = (0..LEN)
                .map(|i| is_element(i).then(|| Value::int(i)))
                .collect();
            let whole = FabricArray::from_slots(slots.clone()).unwrap();
            for (start, end) in cuts(0).flat_map(|i| cuts(i).map(move |j| (i, j))) {
                let one = whole.slice(start, end);
                for (from, to) in cuts(start).flat_map(|i| cuts(i).map(move |j| (i, j))) {
                    if to > end {
                        continue;
                    }
                    let two = one.slice(from - start, to - start);
                    let part = &slots[from..to];
                    let expected = FabricArray::from_slots(part.to_vec()).unwrap();

                    assert_eq!(two.len(), expected.len());
                    assert_eq!(two.size(), expected.size());
                    assert_eq!(two.first_hole(), expected.first_hole());
                    for i in 0..=part.len() {
                        assert_eq!(two.get(i).map(int_of), expected.get(i).map(int_of));
                        assert_eq!(
                            two.present_at(i).map(|(at, v)| (at, int_of(v))),
                            expected.present_at(i).map(|(at, v)| (at, int_of(v)))
                        );
                    }
                    for i in [0, 1, part.len() / 2, part.len()] {
                        let i = i.min(part.len());
                        assert!(
                            two.items_from(i)
                                .map(shown)
                                .eq(expected.items_from(i).map(shown))
                        );
                    }
                    if is_shared(&two) {
                        shared += 1;
                    } else {
                        copied += 1;
                    }
                }
            }
        }

        assert!(shared > 1000 && copied > 1000, "{shared} and {copied}");
    }

    /// The number which a test's element is.
    fn int_of(value: &Value) -> String {
        format!("{value:?}")
    }

    #[test]
    fn drops_deep_nesting_through_slices_on_1mib_stack() {
        std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let mut value = Value::Null;
                for i in 0..50_000 {
                    // The nested one is in a slice, or only in what it shares.
                    let mut elements = vec![Value::Null; 20];
                    elements[0] = value;
                    let array = FabricArray::from_values(elements).unwrap();
                    let array = if i % 1000 == 999 {
                        array.slice(1, 20)
                    } else {
                        array.slice(0, 19)
                    };
                    assert!(is_shared(&array));
                    value = Value::Array(array);
                }
                drop(value);
            })
            .expect("spawn 1 MiB thread")
            .join()
            .expect("1 MiB thread finished cleanly");
    }

    #[test]
    fn slices_are_arrays_of_their_own() {
        let whole = FabricArray::from_values(vec![Value::int(1); 20]).unwrap();
        let one = whole.slice(0, 18);
        assert!(is_shared(&one));
        assert!(one.ptr_eq(&one.clone()));
        assert!(!one.ptr_eq(&whole.slice(0, 18)));
        assert!(!whole.slice(0, 20).ptr_eq(&whole));
    }

    #[test]
    fn a_small_slice_hides_nothing() {
        // Each array holds the last one in a place which its slice leaves out.
        let mut value = Value::Null;
        for _ in 0..100 {
            let array = FabricArray::from_values(vec![value, Value::int(1)]).unwrap();
            let array = array.slice(1, 2);
            assert!(!is_shared(&array));
            value = Value::Array(array);
        }
    }
}
