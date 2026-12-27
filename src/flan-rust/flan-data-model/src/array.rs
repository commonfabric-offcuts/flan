//! Immutable Flan `array` values with compact storage for dense arrays and
//! runs of holes.
//!
//! An array is a [tree](flan_util::tree) of pieces: short runs of elements, and runs
//! of holes of any length, which take no memory in proportion to it. So a slice, two
//! arrays put together, and an array with an element changed each take time in
//! proportion to the logarithm of the length, and share most of their storage with
//! what they were made of.

use std::collections::HashMap;
use std::fmt;
use std::mem;
use std::ops::Range;

use flan_util::FlanStringAtom;
use flan_util::tree::{Leaf, Parts, Tree};

use crate::problem::{MAX_ARRAY_LENGTH, Problem, RuntimeError};
use crate::value::{Value, drop_array_parts, fmt_array_debug};

/// What an element of an array is to the conversion of the array to a `record`, which takes a
/// `{ key, value }` record, as `record as Array` makes.
pub enum PairElement {
    /// One which is right, by its `key`.
    Pair(FlanStringAtom),
    /// A record of a `key` and a `value`, the `key` of which isn't a `symbol`.
    KeyNotSymbol,
    /// Anything else.
    NotPair,
}

impl PairElement {
    /// Returns what a value is to the conversion.
    pub fn of(value: &Value) -> Self {
        let Value::Record(record) = value else {
            return Self::NotPair;
        };
        match (
            record.get(&FlanStringAtom::from("key")),
            record.get(&FlanStringAtom::from("value")),
        ) {
            (Some(key), Some(_)) if record.len() == 2 => match key {
                Value::Symbol(key) => Self::Pair(key.as_atom().clone()),
                _ => Self::KeyNotSymbol,
            },
            _ => Self::NotPair,
        }
    }
}

/// Returns the keys of the record which an array converts to, in the array's order, given its
/// elements, a hole being an error with its index; or if the array doesn't convert, the problem
/// which that is.
pub fn pair_element_keys(
    elements: impl IntoIterator<Item = Result<PairElement, usize>>,
) -> Result<Vec<FlanStringAtom>, Box<Problem>> {
    let mut seen = HashMap::new();
    let mut keys = Vec::new();
    for (i, element) in elements.into_iter().enumerate() {
        let why = match element {
            Ok(PairElement::Pair(key)) => match seen.insert(key.clone(), i) {
                None => {
                    keys.push(key);
                    continue;
                }
                Some(first) => format!("elements {first} and {i} have the same `key`"),
            },
            Ok(PairElement::KeyNotSymbol) => {
                format!("the `key` of element {i} is not a `symbol`")
            }
            Ok(PairElement::NotPair) => {
                format!("element {i} is not a `{{ key, value }}` record")
            }
            Err(hole) => format!("element {hole} is a hole"),
        };
        return Err(Box::new(Problem::NotConvertibleExactly {
            class_name: FlanStringAtom::from("Array"),
            to_class_name: FlanStringAtom::from("Record"),
            why: FlanStringAtom::from(why),
        }));
    }
    Ok(keys)
}

/// The most elements in one piece of an array, here and in an array which holds objects too.
///
/// With longer ones, finding an element by its index takes fewer steps, and so does
/// going through all of an array; with shorter ones, there is less to copy for each
/// array made of another. In whole Flan programs, any limit from 16 to 64 does about as well as
/// another. At 128, the copying takes a noticeable part of the time.
pub const MAX_PIECE: usize = 32;

/// A piece of an array. A run of elements next to a run of holes is always a piece
/// of its own, however short, so that finding an element in it takes no search.
pub(crate) enum ArrayPiece {
    /// A run of at most [`MAX_PIECE`] elements.
    Elements(Box<[Value]>),
    /// A run of holes, of which this is the count.
    Holes(usize),
}

impl Leaf for ArrayPiece {
    fn len(&self) -> usize {
        match self {
            Self::Elements(values) => values.len(),
            Self::Holes(count) => *count,
        }
    }

    /// Returns the number of elements, not counting holes.
    fn size(&self) -> usize {
        match self {
            Self::Elements(values) => values.len(),
            Self::Holes(_) => 0,
        }
    }

    fn joined(&self, after: &Self) -> Option<Self> {
        match (self, after) {
            (Self::Elements(a), Self::Elements(b)) if a.len() + b.len() <= MAX_PIECE => {
                Some(Self::Elements(a.iter().chain(b).cloned().collect()))
            }
            (Self::Holes(a), Self::Holes(b)) => Some(Self::Holes(a + b)),
            _ => None,
        }
    }

    fn part(&self, _: &Tree<Self>, range: Range<usize>) -> Self {
        match self {
            Self::Elements(values) => Self::Elements(values[range].into()),
            Self::Holes(_) => Self::Holes(range.len()),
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
    /// What is in the array. It is `None` only once it has been taken, to be dropped.
    tree: Option<Tree<ArrayPiece>>,
}

impl fmt::Debug for FabricArray {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt_array_debug(self, f)
    }
}

impl FabricArray {
    fn new(tree: Tree<ArrayPiece>) -> Self {
        Self { tree: Some(tree) }
    }

    /// Makes an array of one piece.
    fn of_piece(piece: ArrayPiece) -> Self {
        Self::new(Tree::leaf(piece))
    }

    /// Creates an empty array.
    pub fn empty() -> Self {
        Self::of_piece(ArrayPiece::Elements(Box::from([])))
    }

    /// Creates an array of nothing but `count` holes, returning `ArrayTooLong` if that
    /// exceeds [`MAX_ARRAY_LENGTH`].
    pub fn holes(count: usize) -> Result<Self, RuntimeError> {
        if count == 0 {
            return Ok(Self::empty());
        } else if count > MAX_ARRAY_LENGTH {
            return Err(RuntimeError::array_too_long());
        }
        Ok(Self::of_piece(ArrayPiece::Holes(count)))
    }

    /// Creates an array from a `Vec<Option<Value>>`, where `None` is a hole,
    /// returning `ArrayTooLong` if `slots.len()` exceeds [`MAX_ARRAY_LENGTH`].
    pub fn from_slots(slots: Vec<Option<Value>>) -> Result<Self, RuntimeError> {
        let mut builder = FabricArrayBuilder::with_capacity(slots.len());
        for slot in slots {
            match slot {
                Some(value) => builder.push_value(value)?,
                None => builder.push_holes(1)?,
            }
        }
        Ok(builder.build())
    }

    /// Creates an array of the given values, with no holes, returning
    /// `ArrayTooLong` if there are more than [`MAX_ARRAY_LENGTH`].
    pub fn from_values(values: impl IntoIterator<Item = Value>) -> Result<Self, RuntimeError> {
        let values = values.into_iter();
        let mut builder = FabricArrayBuilder::with_capacity(values.size_hint().0);
        for value in values {
            builder.push_value(value)?;
        }
        Ok(builder.build())
    }

    fn tree(&self) -> &Tree<ArrayPiece> {
        self.tree.as_ref().expect("an array in use has a tree")
    }

    /// Returns the array's length, holes included.
    pub fn len(&self) -> usize {
        self.tree().len()
    }

    /// Returns the number of present elements (excluding holes).
    pub fn size(&self) -> usize {
        self.tree().size()
    }

    /// Returns `true` if the array has length 0.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Returns the element at `index`, or `None` if `index` is out of bounds
    /// or holds a hole.
    pub fn get(&self, index: usize) -> Option<&Value> {
        match self.tree().leaf_at(index) {
            (ArrayPiece::Elements(values), start) => values.get(index - start),
            (ArrayPiece::Holes(_), _) => None,
        }
    }

    /// Returns the index of the first hole in the array, or `None` if the
    /// array has no holes.
    pub fn first_hole(&self) -> Option<usize> {
        if self.size() == self.len() {
            return None;
        }
        let mut index = 0;
        loop {
            match self.tree().leaf_at(index) {
                (ArrayPiece::Elements(values), start) => index = start + values.len(),
                (ArrayPiece::Holes(_), start) => return Some(start),
            }
        }
    }

    /// Iterates over the array's elements and maximal runs of holes in index
    /// order, taking no more time for a run of holes than for an element.
    pub fn items(&self) -> ArrayItems<'_> {
        self.items_from(0)
    }

    /// Iterates like [`items`](Self::items), but starting at index `from`,
    /// without visiting what is before it. If `from` is inside a run of holes,
    /// the first item is just the rest of that run.
    pub fn items_from(&self, from: usize) -> ArrayItems<'_> {
        ArrayItems {
            tree: self.tree(),
            values: &[],
            cursor: from,
        }
    }

    /// Iterates over the elements alone, each with its index.
    pub fn elements(&self) -> ArrayElements<'_> {
        self.elements_from(0)
    }

    /// Iterates like [`elements`](Self::elements), but over just those at index `from`
    /// and after it.
    pub fn elements_from(&self, from: usize) -> ArrayElements<'_> {
        ArrayElements(self.items_from(from))
    }

    /// Returns the elements and holes in `from..to`, as an array. It is one of its
    /// own, and never the same by [identity](Value::same_identity) as another.
    pub fn slice(&self, from: usize, to: usize) -> Self {
        assert!(from <= to && to <= self.len());
        Self::new(self.tree().slice(from, to).apart())
    }

    /// Returns the elements and holes of this array and then of another, returning
    /// `ArrayTooLong` if that would exceed [`MAX_ARRAY_LENGTH`].
    pub fn join(&self, after: &Self) -> Result<Self, RuntimeError> {
        if after.len() > MAX_ARRAY_LENGTH - self.len() {
            return Err(RuntimeError::array_too_long());
        }
        Ok(Self::new(self.tree().join(after.tree())))
    }

    /// Returns this array with the elements and holes of `slots` in place of what is
    /// at `from` and after it. If `from` is past the end, there are holes from the end
    /// up to it. Returns `ArrayTooLong` if that would exceed [`MAX_ARRAY_LENGTH`].
    pub fn with_slots(&self, from: usize, slots: &Self) -> Result<Self, RuntimeError> {
        if from > MAX_ARRAY_LENGTH || slots.len() > MAX_ARRAY_LENGTH - from {
            return Err(RuntimeError::array_too_long());
        }

        // Elements in place of others in one piece leave each piece as long as it is.
        let (tree, to) = (self.tree(), from + slots.len());
        if let (ArrayPiece::Elements(values), start) = tree.leaf_at(from)
            && to <= start + values.len()
            && let (ArrayPiece::Elements(new), _) = slots.tree().leaf_at(0)
            && new.len() == slots.len()
        {
            let mut values = values.clone();
            values[from - start..to - start].clone_from_slice(new);
            let piece = ArrayPiece::Elements(values);
            return Ok(Self::new(tree.with_leaf(from, piece)));
        }

        let len = tree.len();
        let gap = Tree::leaf(ArrayPiece::Holes(from.saturating_sub(len)));
        let before = tree.slice(0, from.min(len)).join(&gap);
        let after = tree.slice(to.min(len), len);
        Ok(Self::new(before.join(slots.tree()).join(&after).apart()))
    }

    /// Makes this an array of its own, which isn't the same by
    /// [identity](Value::same_identity) as any other.
    pub fn apart(mut self) -> Self {
        let tree = self.tree.take().expect("an array in use has a tree");
        Self::new(tree.apart())
    }

    /// Returns `true` if `self` and `other` are the same array, and not just
    /// equal ones, or ones which share storage.
    pub(crate) fn ptr_eq(&self, other: &Self) -> bool {
        self.tree().ptr_eq(other.tree())
    }

    /// Moves out what the array is made of if this is the sole handle, leaving
    /// `self` empty so its `Drop` is a no-op.
    pub(crate) fn into_unique_inner(mut self) -> Option<Parts<ArrayPiece>> {
        self.tree.take()?.into_unique()
    }
}

impl Default for FabricArray {
    fn default() -> Self {
        Self::empty()
    }
}

impl Drop for FabricArray {
    fn drop(&mut self) {
        if let Some(parts) = self.tree.take().and_then(Tree::into_unique) {
            drop_array_parts(parts);
        }
    }
}

/// Resumable iterator over a [`FabricArray`]'s elements and hole runs.
pub struct ArrayItems<'a> {
    tree: &'a Tree<ArrayPiece>,
    /// The elements at `cursor` and after it, in the piece which it is in.
    values: &'a [Value],
    cursor: usize,
}

impl<'a> Iterator for ArrayItems<'a> {
    type Item = ArrayItem<'a>;

    fn next(&mut self) -> Option<Self::Item> {
        let index = self.cursor;
        if self.values.is_empty() {
            if index >= self.tree.len() {
                return None;
            }
            match self.tree.leaf_at(index) {
                (ArrayPiece::Elements(values), start) => self.values = &values[index - start..],
                (ArrayPiece::Holes(count), start) => {
                    self.cursor = start + count;
                    let count = self.cursor - index;
                    return Some(ArrayItem::Holes { index, count });
                }
            }
        }
        let (value, rest) = self.values.split_first()?;
        self.values = rest;
        self.cursor += 1;
        Some(ArrayItem::Value { index, value })
    }
}

/// Resumable iterator over a [`FabricArray`]'s elements, without its holes.
pub struct ArrayElements<'a>(ArrayItems<'a>);

impl ArrayElements<'_> {
    /// Returns the index up to which it has gone. What it gives next is at that index or
    /// after it.
    pub fn index(&self) -> usize {
        self.0.cursor
    }

    /// Passes over what comes next in both this and `other` if it is the same storage
    /// at the same index, as most of an array made out of another is.
    pub(crate) fn skip_shared(&mut self, other: &mut Self) {
        if self.index() == other.index() {
            self.skip_shared_anywhere(other);
        }
    }

    /// Like [`skip_shared`](Self::skip_shared), but wherever the two are in their arrays,
    /// which may be parts of longer ones.
    pub fn skip_shared_anywhere(&mut self, other: &mut Self) {
        let (a, b) = (&mut self.0, &mut other.0);
        while a.values.is_empty() && b.values.is_empty() {
            let count = a.tree.shared_at(a.cursor, b.tree, b.cursor);
            if count == 0 {
                break;
            }
            a.cursor += count;
            b.cursor += count;
        }
    }
}

impl<'a> Iterator for ArrayElements<'a> {
    type Item = (usize, &'a Value);

    fn next(&mut self) -> Option<Self::Item> {
        self.0.find_map(|item| match item {
            ArrayItem::Value { index, value } => Some((index, value)),
            ArrayItem::Holes { .. } => None,
        })
    }
}

/// Builder for [`FabricArray`] that enforces [`MAX_ARRAY_LENGTH`] and stores
/// sparse hole runs compactly (see [`push_holes`](Self::push_holes)).
#[derive(Default)]
pub struct FabricArrayBuilder {
    len: usize,
    /// The pieces before `last`. No two in a row are runs of holes.
    pieces: Vec<ArrayPiece>,
    /// The elements after them, fewer than [`MAX_PIECE`].
    last: Vec<Value>,
}

impl fmt::Debug for FabricArrayBuilder {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("FabricArrayBuilder")
            .field("len", &self.len)
            .finish_non_exhaustive()
    }
}

impl FabricArrayBuilder {
    /// Creates an empty builder.
    pub fn new() -> Self {
        Self::default()
    }

    /// Creates an empty builder for an array which is to have `size` elements, not
    /// counting holes.
    pub fn with_capacity(size: usize) -> Self {
        Self {
            len: 0,
            pieces: Vec::with_capacity(size / MAX_PIECE),
            last: Vec::with_capacity(size.min(MAX_PIECE)),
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
        if self.len >= MAX_ARRAY_LENGTH {
            return Err(RuntimeError::array_too_long());
        }
        self.len += 1;
        self.last.push(value);
        if self.last.len() == MAX_PIECE {
            // There is most often more to come.
            let last = mem::replace(&mut self.last, Vec::with_capacity(MAX_PIECE));
            self.pieces.push(ArrayPiece::Elements(last.into()));
        }
        Ok(())
    }

    /// Appends `count` consecutive holes in time and memory independent of
    /// `count`, returning `ArrayTooLong` if the array would exceed
    /// [`MAX_ARRAY_LENGTH`].
    pub fn push_holes(&mut self, count: u64) -> Result<(), RuntimeError> {
        if count == 0 {
            return Ok(());
        }
        let count = usize::try_from(count)
            .ok()
            .filter(|&count| count <= MAX_ARRAY_LENGTH - self.len)
            .ok_or_else(RuntimeError::array_too_long)?;
        self.len += count;
        self.finish_last();
        match self.pieces.last_mut() {
            Some(ArrayPiece::Holes(before)) => *before += count,
            _ => self.pieces.push(ArrayPiece::Holes(count)),
        }
        Ok(())
    }

    /// Makes a piece of the last elements, if there are any.
    fn finish_last(&mut self) {
        if !self.last.is_empty() {
            let last = mem::take(&mut self.last);
            self.pieces.push(ArrayPiece::Elements(last.into()));
        }
    }

    /// Gives up building, and returns what there is so far: an array, or `None` if that
    /// would be empty, and then the elements after it, fewer than [`MAX_PIECE`], which
    /// aren't in a piece yet.
    pub fn into_unfinished(self) -> (Option<FabricArray>, Vec<Value>) {
        (
            Tree::from_leaves(self.pieces).map(FabricArray::new),
            self.last,
        )
    }

    /// Finishes building and returns the immutable [`FabricArray`].
    pub fn build(mut self) -> FabricArray {
        if self.pieces.is_empty() {
            // As most arrays are.
            return FabricArray::of_piece(ArrayPiece::Elements(self.last.into()));
        }
        self.finish_last();
        FabricArray::new(Tree::from_leaves(self.pieces).expect("there are pieces"))
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use flan_util::FlanStringAtom;

    use super::*;
    use crate::message::FabricMessage;
    use crate::record::FabricRecord;

    /// Gets a comparable form of an item: its index, and its element or its
    /// count of holes.
    fn shown(item: ArrayItem<'_>) -> (usize, Result<String, usize>) {
        match item {
            ArrayItem::Value { index, value } => (index, Ok(format!("{value:?}"))),
            ArrayItem::Holes { index, count } => (index, Err(count)),
        }
    }

    /// The number which a test's element is.
    fn int_of(value: &Value) -> usize {
        match value {
            Value::Int(n) => usize::try_from(n.as_bigint()).expect("a small number"),
            _ => unreachable!("a test's elements are numbers"),
        }
    }

    fn holes(count: usize) -> FabricArray {
        FabricArray::holes(count).unwrap()
    }

    /// Checks that an array has the given slots, where a number is an element and
    /// `None` a hole, by each way there is to look at one.
    fn check(array: &FabricArray, slots: &[Option<usize>]) {
        let elements: Vec<(usize, usize)> = slots
            .iter()
            .enumerate()
            .filter_map(|(i, n)| Some((i, (*n)?)))
            .collect();

        assert_eq!((array.len(), array.size()), (slots.len(), elements.len()));
        assert_eq!(array.first_hole(), slots.iter().position(Option::is_none));
        for i in 0..=slots.len() {
            let expected = slots.get(i).copied().flatten();
            assert_eq!(array.get(i).map(int_of), expected);
        }

        // Its pieces are no longer than they may be, nor more than are needed.
        let (mut at, mut before) = (0, None::<&ArrayPiece>);
        while at < array.len() {
            let (piece, start) = array.tree().leaf_at(at);
            assert_eq!(start, at);
            match before {
                Some(ArrayPiece::Elements(_)) if piece.size() > 0 => {
                    assert!(before.map_or(0, Leaf::size) + piece.size() > MAX_PIECE);
                }
                Some(ArrayPiece::Holes(_)) => assert!(piece.size() > 0),
                _ => {}
            }
            assert!(!piece.is_empty() && piece.size() <= MAX_PIECE);
            (at, before) = (at + piece.len(), Some(piece));
        }

        for from in [0, slots.len() / 3, slots.len()] {
            let mut next = from;
            let mut after_hole = false;
            for item in array.items_from(from) {
                match item {
                    ArrayItem::Value { index, value } => {
                        assert_eq!((index, Some(int_of(value))), (next, slots[next]));
                        (next, after_hole) = (next + 1, false);
                    }
                    ArrayItem::Holes { index, count } => {
                        assert!(index == next && count > 0 && !after_hole);
                        assert!(slots[next..next + count].iter().all(Option::is_none));
                        (next, after_hole) = (next + count, true);
                    }
                }
            }
            assert_eq!(next, slots.len());

            let got = array.elements_from(from).map(|(i, v)| (i, int_of(v)));
            assert!(got.eq(elements.iter().copied().filter(|(i, _)| *i >= from)));
        }
    }

    #[test]
    fn is_as_a_list_of_slots_after_anything() {
        let mut state = 54321u32;
        let mut chance = move |n: usize| {
            state = state.wrapping_mul(1_103_515_245).wrapping_add(12345);
            (state >> 8) as usize % n
        };
        let mut all = vec![(FabricArray::empty(), vec![])];

        for i in 0..20_000usize {
            let (array, slots) = &all[chance(all.len())];
            let from = chance(slots.len() + 1);
            let to = from + chance(slots.len() + 1 - from);
            let made = match chance(8) {
                0 => (array.slice(from, to), slots[from..to].to_vec()),
                1 | 2 => {
                    // It may be past the end.
                    let from = from + chance(3);
                    let (new, new_slots) = &all[chance(all.len())];
                    let count = chance(new.len().min(2 * MAX_PIECE) + 1);
                    let to = from + count;
                    let mut slots = slots.clone();
                    slots.resize(slots.len().max(to).max(from), None);
                    slots[from..to].copy_from_slice(&new_slots[..count]);
                    let new = new.slice(0, count);
                    (array.with_slots(from, &new).unwrap(), slots)
                }
                3 => {
                    // Runs of elements and of holes, each of up to three pieces' size.
                    let runs = 1 + chance(4);
                    let mut slots = Vec::new();
                    for run in 0..runs {
                        let slot = ((run + i) % 2 == 0).then_some(i);
                        slots.extend(vec![slot; chance(3 * MAX_PIECE)]);
                    }
                    let values = slots.iter().map(|slot| slot.map(Value::int));
                    (FabricArray::from_slots(values.collect()).unwrap(), slots)
                }
                _ => {
                    let (after, after_slots) = &all[chance(all.len())];
                    if slots.len() + after_slots.len() > 500 {
                        continue;
                    }
                    let slots = [&slots[..], after_slots].concat();
                    (array.join(after).unwrap(), slots)
                }
            };
            check(&made.0, &made.1);

            let place = chance(200);
            if place < all.len() {
                all[place] = made;
            } else {
                all.push(made);
            }
        }
    }

    #[test]
    fn builds_what_it_is_given() {
        let mut builder = FabricArrayBuilder::new();
        let mut slots = Vec::new();
        for (elements, holes) in [
            (1, 1),
            (0, 5),
            (MAX_PIECE, 1),
            (2 * MAX_PIECE + 1, 3),
            (3, 0),
        ] {
            for _ in 0..elements {
                builder.push_value(Value::int(slots.len())).unwrap();
                slots.push(Some(slots.len()));
            }
            builder.push_holes(holes).unwrap();
            slots.resize(slots.len() + holes as usize, None);
        }
        assert_eq!(builder.len(), slots.len());

        let array = builder.build();
        check(&array, &slots);

        let mut builder = FabricArrayBuilder::new();
        for item in array.items() {
            match item {
                ArrayItem::Value { value, .. } => builder.push_value(value.clone()).unwrap(),
                ArrayItem::Holes { count, .. } => builder.push_holes(count as u64).unwrap(),
            }
        }
        let (before, last) = builder.into_unfinished();
        let (first_slots, last_slots) = slots.split_at(slots.len() - last.len());
        assert!(last.len() < MAX_PIECE);
        check(&before.unwrap(), first_slots);
        assert!(last.iter().map(|v| Some(int_of(v))).eq(last_slots.to_vec()));
        assert!(FabricArrayBuilder::new().into_unfinished().0.is_none());
    }

    #[test]
    fn has_a_limit_on_its_length() {
        let one = FabricArray::from_values(vec![Value::int(1)]).unwrap();
        let most = holes(MAX_ARRAY_LENGTH - 1).join(&one).unwrap();
        let too_long = |made: Result<FabricArray, RuntimeError>| {
            let tag = made.unwrap_err().problem().tag().clone();
            assert_eq!(tag.as_ascii(), Some("core.problem.ArrayTooLong@1"));
        };

        assert_eq!((most.len(), most.size()), (MAX_ARRAY_LENGTH, 1));
        too_long(most.join(&one));
        too_long(one.join(&most));
        too_long(most.join(&most));
        too_long(FabricArray::holes(MAX_ARRAY_LENGTH + 1));
        check(&holes(0), &[]);
        check(&holes(3), &[None; 3]);
        too_long(holes(MAX_ARRAY_LENGTH).join(&holes(1)));
        too_long(one.with_slots(MAX_ARRAY_LENGTH, &one));
        too_long(one.with_slots(MAX_ARRAY_LENGTH + 1, &holes(0)));
        too_long(one.with_slots(2, &holes(MAX_ARRAY_LENGTH - 1)));

        assert_eq!(
            most.join(&FabricArray::empty()).unwrap().len(),
            MAX_ARRAY_LENGTH
        );
        let last = MAX_ARRAY_LENGTH - 1;
        let both = one.with_slots(last, &holes(1)).unwrap();
        assert_eq!((both.len(), both.size()), (MAX_ARRAY_LENGTH, 1));
        let two = FabricArray::from_values(vec![Value::int(2)]).unwrap();
        let both = both.with_slots(last, &two).unwrap();
        assert_eq!((both.len(), both.size()), (MAX_ARRAY_LENGTH, 2));
        assert_eq!(both.get(last).map(int_of), Some(2));
        assert_eq!(both.first_hole(), Some(1));
        assert!(both.elements().map(|(i, _)| i).eq([0, last]));

        let rest = both.slice(1, MAX_ARRAY_LENGTH);
        assert_eq!((rest.len(), rest.size()), (last, 1));
        assert_eq!(rest.join(&one).unwrap().items().count(), 3);
        check(&both.slice(last - 1, last + 1), &[None, Some(2)]);
        check(
            &both.slice(5, 7).join(&one).unwrap(),
            &[None, None, Some(1)],
        );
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

    #[test]
    fn drops_deep_nesting_on_1mib_stack() {
        // Each array holds the one made before it, directly or in some other container. Each is of
        // many pieces, and has a hole on both sides of the one it holds, on one side, or on
        // neither.
        const LEN: usize = 3 * MAX_PIECE;
        std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let mut value = Value::Null;
                for i in 0..20_000 {
                    let mut slots = vec![Some(Value::Null); LEN];
                    let at = 1 + i % (LEN - 2);
                    slots[at] = Some(match i / 4 % 4 {
                        0 => value,
                        1 => Value::pickle("a", value).unwrap(),
                        2 => {
                            let args = FabricArray::from_values([value]).unwrap();
                            let name = FlanStringAtom::from("a");
                            let message = FabricMessage::new(name, args, FabricRecord::empty());
                            Value::Message(message.unwrap())
                        }
                        _ => {
                            let map = BTreeMap::from([(FlanStringAtom::from("a"), value)]);
                            Value::Record(FabricRecord::from_map(map).unwrap())
                        }
                    });
                    if i % 4 < 2 {
                        slots[at - 1] = None;
                    }
                    if i % 2 == 0 {
                        slots[at + 1] = None;
                    }
                    let array = FabricArray::from_slots(slots).unwrap();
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
        let whole = FabricArray::from_values(vec![Value::int(1); 4 * MAX_PIECE]).unwrap();
        for len in [0, 1, MAX_PIECE, 2 * MAX_PIECE, 3 * MAX_PIECE, 4 * MAX_PIECE] {
            let one = whole.slice(0, len);
            assert!(one.ptr_eq(&one.clone()));
            assert!(!one.ptr_eq(&whole.slice(0, len)));
            assert!(!one.ptr_eq(&whole));
            assert!(!one.slice(0, len).ptr_eq(&one));
            assert!(
                !FabricArray::empty()
                    .with_slots(0, &one)
                    .unwrap()
                    .ptr_eq(&one)
            );
        }
    }
}
