//! Arrays at run time: those with an object among their elements, and one way to look at
//! and to work on an array of either kind.
//!
//! An array which is all data is always a [`FabricArray`]. Any other is a
//! [`RuntimeArrayObject`], which is a [tree](flan_util::tree) of pieces too. A piece of that
//! is a short run of elements with an object among them, or it is a whole array of data. So
//! where one object is put on a long array of data and taken off again, that array is one
//! piece all the while, and nothing in it is copied or looked at.
//!
//! Two pieces of data which are next to each other always make one, so a tree with no
//! object in it is one piece of data. That's how [`value_of`], which is all that makes a
//! value of a tree, tells which kind of array it is.

use std::collections::HashSet;
use std::iter;
use std::mem;
use std::ops::Range;

use flan_data_model::array::MAX_PIECE;
use flan_data_model::{
    ArrayElements as DataElements, FabricArray, FabricArrayBuilder, MAX_ARRAY_LENGTH, RuntimeError,
    Value,
};
use flan_util::tree::{Leaf, Parts, Tree};

use crate::runtime_value::{
    RuntimeContainer, RuntimeValue, ValueRef, drop_contents, move_container,
};

/// A piece of an array which has an object among its elements.
pub(crate) enum ObjectPiece {
    /// A run of at most [`MAX_PIECE`] elements, at least one of which isn't data.
    Mixed(Box<[RuntimeValue]>),
    /// Any number of elements which are all data, and of holes.
    Data(FabricArray),
}

impl ObjectPiece {
    /// Makes a piece of at most [`MAX_PIECE`] elements.
    fn of_run(values: Vec<RuntimeValue>) -> Self {
        if values.iter().any(is_object) {
            Self::Mixed(values.into())
        } else {
            Self::data_of(values)
        }
    }

    /// Makes a piece of elements which are all data.
    fn data_of(values: impl IntoIterator<Item = RuntimeValue>) -> Self {
        let values = values.into_iter().map(|value| match value {
            RuntimeValue::Data(value) => value,
            _ => unreachable!("the elements are all data"),
        });
        Self::Data(FabricArray::from_values(values).expect("a piece is no longer than an array"))
    }

    /// Puts its elements at the end of `values`.
    fn copy_to(&self, values: &mut Vec<RuntimeValue>) {
        match self {
            Self::Mixed(run) => values.extend_from_slice(run),
            Self::Data(array) => values.extend(
                array
                    .elements()
                    .map(|(_, value)| RuntimeValue::Data(value.clone())),
            ),
        }
    }
}

impl Leaf for ObjectPiece {
    fn len(&self) -> usize {
        match self {
            Self::Mixed(values) => values.len(),
            Self::Data(array) => array.len(),
        }
    }

    /// Returns the number of elements, not counting holes.
    fn size(&self) -> usize {
        match self {
            Self::Mixed(values) => values.len(),
            Self::Data(array) => array.size(),
        }
    }

    /// Two pieces of data are always joined, and any others are if they make one run of
    /// elements which isn't too long.
    fn joined(&self, after: &Self) -> Option<Self> {
        if let (Self::Data(a), Self::Data(b)) = (self, after) {
            let array = a.join(b).expect("a tree is no longer than an array may be");
            return Some(Self::Data(array));
        }
        let len = self.len() + after.len();
        (len <= MAX_PIECE && self.size() + after.size() == len).then(|| {
            let mut values = Vec::with_capacity(len);
            self.copy_to(&mut values);
            after.copy_to(&mut values);
            Self::Mixed(values.into())
        })
    }

    fn part(&self, _: &Tree<Self>, range: Range<usize>) -> Self {
        match self {
            Self::Mixed(values) => Self::of_run(values[range].to_vec()),
            Self::Data(array) => Self::Data(array.slice(range.start, range.end)),
        }
    }
}

/// An array which has at least one element which isn't data.
#[derive(Clone)]
pub struct RuntimeArrayObject {
    /// What is in the array. It is `None` only once it has been taken, to be dropped.
    tree: Option<Tree<ObjectPiece>>,
}

impl RuntimeArrayObject {
    fn tree(&self) -> &Tree<ObjectPiece> {
        self.tree.as_ref().expect("an array in use has a tree")
    }

    /// Returns the array's length, holes included.
    pub fn len(&self) -> usize {
        self.tree().len()
    }

    /// Returns `true` if the array has length 0, which none does.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Returns the number of elements, not counting holes.
    pub fn size(&self) -> usize {
        self.tree().size()
    }

    /// Returns `true` if `self` and `other` are the same array, and not just equal ones, or
    /// ones which share storage.
    pub(crate) fn ptr_eq(&self, other: &Self) -> bool {
        self.tree().ptr_eq(other.tree())
    }

    /// Returns an address which no other array has for as long as this one is in use.
    pub(crate) fn address(&self) -> usize {
        self.tree().address()
    }

    /// Returns an iterator over the elements which aren't data.
    pub(crate) fn objects(&self) -> impl Iterator<Item = &RuntimeValue> {
        self.tree().leaves().flat_map(|piece| {
            let values: &[RuntimeValue] = match piece {
                ObjectPiece::Mixed(values) => values,
                ObjectPiece::Data(_) => &[],
            };
            values.iter().filter(|value| is_object(value))
        })
    }

    /// Returns this array with other values in place of those which [`Self::objects`]
    /// gives, one for each of them.
    pub(crate) fn with_objects(
        &self,
        with: impl IntoIterator<Item = RuntimeValue>,
    ) -> RuntimeValue {
        let mut with = with.into_iter();
        let mut changed = |value: &RuntimeValue| match value {
            RuntimeValue::Data(_) => value.clone(),
            _ => with.next().expect("there is a value for each object"),
        };
        let pieces = self.tree().leaves().map(|piece| match piece {
            ObjectPiece::Mixed(values) => {
                ObjectPiece::of_run(values.iter().map(&mut changed).collect())
            }
            ObjectPiece::Data(array) => ObjectPiece::Data(array.clone()),
        });
        let tree = pieces.map(Tree::leaf).reduce(|a, b| a.join(&b));
        value_of(tree.expect("an array has a piece"))
    }

    /// Puts on `found` each element which could hold on to something in the heap, for the
    /// collector to look at. Many arrays may share most of their storage, as when a program
    /// keeps each one of those which it made on the way to a long one. So this visits the parts of
    /// the tree, and skips those which `seen` has.
    pub(crate) fn trace<'a>(
        &'a self,
        seen: &mut HashSet<usize>,
        found: &mut Vec<&'a RuntimeValue>,
    ) {
        trace_tree(self.tree(), seen, found);
    }
}

/// Does [`RuntimeArrayObject::trace`] for a part of an array's tree.
fn trace_tree<'a>(
    tree: &'a Tree<ObjectPiece>,
    seen: &mut HashSet<usize>,
    found: &mut Vec<&'a RuntimeValue>,
) {
    // A part with a single handle is reached only once, so it needn't be in
    // `seen`.
    if tree.is_shared() && !seen.insert(tree.address()) {
        return;
    }
    if let Some((left, right)) = tree.as_pair() {
        trace_tree(left, seen, found);
        trace_tree(right, seen, found);
    } else if let Some(ObjectPiece::Mixed(values)) = tree.as_leaf() {
        found.extend(values.iter().filter(|value| value.needs_gc_trace()));
    }
}

impl RuntimeContainer for RuntimeArrayObject {
    fn move_containers(&mut self, stack: &mut Vec<RuntimeValue>) {
        /// Moves those in a part of the tree which nothing else shares.
        fn move_from(tree: Tree<ObjectPiece>, stack: &mut Vec<RuntimeValue>) {
            match tree.into_unique() {
                Some(Parts::Pair(left, right)) => {
                    move_from(left, stack);
                    move_from(right, stack);
                }
                Some(Parts::Leaf(ObjectPiece::Mixed(mut values))) => {
                    for value in &mut values {
                        move_container(value, stack);
                    }
                }
                Some(Parts::Leaf(ObjectPiece::Data(_))) | None => {}
            }
        }

        if let Some(tree) = self.tree.take() {
            move_from(tree, stack);
        }
    }
}

impl Drop for RuntimeArrayObject {
    fn drop(&mut self) {
        drop_contents(self);
    }
}

/// Returns `true` if a value isn't data, so that an array with it isn't either.
fn is_object(value: &RuntimeValue) -> bool {
    !matches!(value, RuntimeValue::Data(_))
}

/// Makes the array which a tree is of, of whichever kind is right. It is never the same by
/// identity as one which the tree was made of.
fn value_of(tree: Tree<ObjectPiece>) -> RuntimeValue {
    if let Some(ObjectPiece::Data(array)) = tree.as_leaf() {
        let array = array.clone();
        // With the piece gone, the array may be one of its own already.
        drop(tree);
        return RuntimeValue::Data(Value::Array(array.apart()));
    }
    let tree = Some(tree.apart());
    RuntimeValue::RuntimeArray(RuntimeArrayObject { tree })
}

/// Makes an array of the given elements, returning `ArrayTooLong` if there are more than
/// [`MAX_ARRAY_LENGTH`].
pub(crate) fn array_of(values: &[RuntimeValue]) -> Result<RuntimeValue, RuntimeError> {
    if !values.iter().any(is_object) {
        let array = FabricArray::from_values(values.iter().map(|value| match value {
            RuntimeValue::Data(value) => value.clone(),
            _ => unreachable!("the elements are all data"),
        }))?;
        return Ok(RuntimeValue::Data(Value::Array(array)));
    } else if values.len() <= MAX_PIECE {
        return Ok(value_of(Tree::leaf(ObjectPiece::Mixed(values.into()))));
    }
    let mut builder = RuntimeArrayBuilder::new();
    for value in values {
        builder.push(value.clone())?;
    }
    builder.finish()
}

/// An array of either kind.
#[derive(Clone, Copy)]
pub(crate) enum ArrayView<'a> {
    Data(&'a FabricArray),
    Runtime(&'a RuntimeArrayObject),
}

impl<'a> ArrayView<'a> {
    /// Looks at a value as an array, or returns `None` if it isn't one.
    pub(crate) fn of(value: &'a RuntimeValue) -> Option<Self> {
        match value {
            RuntimeValue::Data(Value::Array(array)) => Some(Self::Data(array)),
            RuntimeValue::RuntimeArray(array) => Some(Self::Runtime(array)),
            _ => None,
        }
    }

    /// Looks at a value which is known to be an array.
    pub(crate) fn of_array(value: &'a RuntimeValue) -> Self {
        Self::of(value).expect("the value is an array")
    }

    /// Returns the length, holes included.
    pub(crate) fn len(self) -> usize {
        match self {
            Self::Data(array) => array.len(),
            Self::Runtime(array) => array.len(),
        }
    }

    /// Returns the number of elements, not counting holes.
    pub(crate) fn size(self) -> usize {
        match self {
            Self::Data(array) => array.size(),
            Self::Runtime(array) => array.size(),
        }
    }

    /// Returns the element at `index`, or `None` if that is a hole or is past the end.
    pub(crate) fn get(self, index: usize) -> Option<ValueRef<'a>> {
        let (array, index) = match self {
            Self::Data(array) => (array, index),
            Self::Runtime(array) => match array.tree().leaf_at(index) {
                (ObjectPiece::Mixed(values), start) => {
                    return values.get(index - start).map(ValueRef::of);
                }
                (ObjectPiece::Data(array), start) => (array, index - start),
            },
        };
        array.get(index).map(ValueRef::Data)
    }

    /// Returns an iterator over the elements, each with its index.
    pub(crate) fn elements(self) -> ArrayElements<'a> {
        self.elements_from(0)
    }

    /// Returns an iterator over the elements at index `from` and after it.
    pub(crate) fn elements_from(self, from: usize) -> ArrayElements<'a> {
        match self {
            Self::Data(array) => ArrayElements {
                tree: None,
                start: 0,
                end: array.len(),
                piece: PieceElements::Data(array.elements_from(from)),
            },
            Self::Runtime(array) => ArrayElements::between_pieces(Some(array.tree()), from),
        }
    }

    /// Returns an iterator over the elements of an array which is to have no holes. If it
    /// has one, then what the iterator gives last is an error, the index of the first.
    pub(crate) fn dense_elements(self) -> impl Iterator<Item = Result<ValueRef<'a>, usize>> {
        let (mut elements, len) = (self.elements(), self.len());
        let mut index = 0;
        iter::from_fn(move || {
            if index >= len {
                return None;
            }
            let at = index;
            Some(match elements.next() {
                Some((i, value)) if i == at => {
                    index += 1;
                    Ok(value)
                }
                _ => {
                    index = len;
                    Err(at)
                }
            })
        })
    }

    /// Returns the elements of an array which is to have no holes, or the index of the
    /// first hole if it has one.
    pub(crate) fn to_dense_vec(self) -> Result<Vec<RuntimeValue>, usize> {
        self.check_dense()?;
        Ok(self.elements().map(|(_, value)| value.to_value()).collect())
    }

    /// Checks that there are no holes. If there are, the error is the index of the first.
    pub(crate) fn check_dense(self) -> Result<(), usize> {
        if self.size() == self.len() {
            return Ok(());
        }
        self.dense_elements().try_for_each(|slot| slot.map(|_| ()))
    }

    /// Returns a tree of the array.
    fn to_tree(self) -> Tree<ObjectPiece> {
        match self {
            Self::Data(array) => Tree::leaf(ObjectPiece::Data(array.clone())),
            Self::Runtime(array) => array.tree().clone(),
        }
    }

    /// Returns the elements and holes in `from..to`, as an array of its own.
    pub(crate) fn slice(self, from: usize, to: usize) -> RuntimeValue {
        match self {
            Self::Data(array) => RuntimeValue::Data(Value::Array(array.slice(from, to))),
            Self::Runtime(array) => value_of(array.tree().slice(from, to)),
        }
    }

    /// Returns the elements and holes of this array and then of another, or `ArrayTooLong`
    /// if that would exceed [`MAX_ARRAY_LENGTH`].
    pub(crate) fn join(self, after: ArrayView<'_>) -> Result<RuntimeValue, RuntimeError> {
        if let (Self::Data(a), ArrayView::Data(b)) = (self, after) {
            return Ok(RuntimeValue::Data(Value::Array(a.join(b)?)));
        }
        if after.len() > MAX_ARRAY_LENGTH - self.len() {
            return Err(RuntimeError::array_too_long());
        }
        Ok(value_of(self.to_tree().join(&after.to_tree())))
    }

    /// Returns this array with the elements and holes of `slots` in place of what is at
    /// `from` and after it. If `from` is past the end, there are holes from the end up to it.
    /// Returns `ArrayTooLong` if that would exceed [`MAX_ARRAY_LENGTH`].
    pub(crate) fn with_slots(
        self,
        from: usize,
        slots: ArrayView<'_>,
    ) -> Result<RuntimeValue, RuntimeError> {
        if let (Self::Data(array), ArrayView::Data(slots)) = (self, slots) {
            let array = array.with_slots(from, slots)?;
            return Ok(RuntimeValue::Data(Value::Array(array)));
        }
        if from > MAX_ARRAY_LENGTH || slots.len() > MAX_ARRAY_LENGTH - from {
            return Err(RuntimeError::array_too_long());
        }

        // If we only replace elements within one piece, its length doesn't change. If there is
        // still an object in it, then it still can't be one with a piece beside it.
        let (tree, to) = (self.to_tree(), from + slots.len());
        if let (ObjectPiece::Mixed(values), start) = tree.leaf_at(from)
            && to <= start + values.len()
            && slots.size() == slots.len()
        {
            let mut values = values.clone();
            for (value, (_, new)) in values[from - start..].iter_mut().zip(slots.elements()) {
                *value = new.to_value();
            }
            if values.iter().any(is_object) {
                return Ok(value_of(tree.with_leaf(from, ObjectPiece::Mixed(values))));
            }
        }

        let len = tree.len();
        let mut before = tree.slice(0, from.min(len));
        if from > len {
            before = before.join(&Tree::leaf(ObjectPiece::Data(FabricArray::holes(
                from - len,
            )?)));
        }
        let after = tree.slice(to.min(len), len);
        Ok(value_of(before.join(&slots.to_tree()).join(&after)))
    }
}

/// Iterator over the elements of an array of either kind, each with its index.
///
/// It is on the machine's stack while a program's function is called with each element, so its size
/// adds to the stack which each such call takes.
pub(crate) struct ArrayElements<'a> {
    /// The tree of an array which has an object. Another is as one piece.
    tree: Option<&'a Tree<ObjectPiece>>,
    /// The index in the array where the piece which it's in starts.
    start: usize,
    /// The index where that piece ends.
    end: usize,
    /// What is left of that piece.
    piece: PieceElements<'a>,
}

/// Iterator over the elements of one piece, by their indexes in that.
enum PieceElements<'a> {
    Mixed {
        /// The elements which are left.
        values: &'a [RuntimeValue],
        /// The index of the first of them.
        index: usize,
    },
    Data(DataElements<'a>),
}

impl<'a> ArrayElements<'a> {
    /// Makes one which is at `index` and isn't in a piece yet.
    fn between_pieces(tree: Option<&'a Tree<ObjectPiece>>, index: usize) -> Self {
        Self {
            tree,
            start: index,
            end: index,
            piece: PieceElements::Mixed {
                values: &[],
                index: 0,
            },
        }
    }

    /// Goes from the end of one piece into the next, at the index where it is. Returns
    /// `false` if there is no other.
    fn enter_piece(&mut self) -> bool {
        let Some(tree) = self.tree.filter(|tree| self.end < tree.len()) else {
            return false;
        };
        let (piece, start) = tree.leaf_at(self.end);
        let index = self.end - start;
        self.start = start;
        self.end = start + piece.len();
        self.piece = match piece {
            ObjectPiece::Mixed(values) => PieceElements::Mixed {
                values: &values[index..],
                index,
            },
            ObjectPiece::Data(array) => PieceElements::Data(array.elements_from(index)),
        };
        true
    }

    /// Returns the index up to which it has gone.
    fn index(&self) -> usize {
        self.start
            + match &self.piece {
                PieceElements::Mixed { index, .. } => *index,
                PieceElements::Data(elements) => elements.index(),
            }
    }

    /// Passes over what comes next in both this and `other` if it is the same storage at the
    /// same place, as most of an array made out of another is.
    pub(crate) fn skip_shared(&mut self, other: &mut Self) {
        loop {
            let index = self.index();
            if index != other.index() {
                return;
            }

            // At the end of a piece of each, there may be whole pieces which both have.
            if let (Some(tree), Some(other_tree)) = (self.tree, other.tree)
                && index == self.end
                && index == other.end
            {
                let next = index + tree.shared_at(index, other_tree, index);
                *self = Self::between_pieces(Some(tree), next);
                *other = Self::between_pieces(Some(other_tree), next);
            }

            // In a piece of data of each, there may be a part of those which both have.
            if let (PieceElements::Data(a), PieceElements::Data(b)) =
                (&mut self.piece, &mut other.piece)
            {
                a.skip_shared_anywhere(b);
            }

            if self.index() == index {
                return;
            }
        }
    }
}

impl<'a> Iterator for ArrayElements<'a> {
    type Item = (usize, ValueRef<'a>);

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            let found = match &mut self.piece {
                PieceElements::Mixed { values, index } => {
                    values.split_first().map(|(value, rest)| {
                        *values = rest;
                        *index += 1;
                        (*index - 1, ValueRef::of(value))
                    })
                }
                PieceElements::Data(elements) => elements
                    .next()
                    .map(|(index, value)| (index, ValueRef::Data(value))),
            };
            if let Some((index, value)) = found {
                return Some((self.start + index, value));
            }
            if !self.enter_piece() {
                return None;
            }
        }
    }
}

/// Builder for arrays of either kind. It holds plain data for as long as every element put in
/// it is data, so that making an array of data copies no value into a [`RuntimeValue`] and
/// back.
pub(crate) enum RuntimeArrayBuilder {
    /// Elements which are all data, and holes.
    Data(FabricArrayBuilder),
    /// Any elements, once there has been one which isn't data, and holes.
    Runtime {
        /// The length so far.
        len: usize,
        /// The pieces before `last`. No two in a row could be one.
        pieces: Vec<ObjectPiece>,
        /// The elements after them, fewer than [`MAX_PIECE`].
        last: Vec<RuntimeValue>,
    },
}

impl RuntimeArrayBuilder {
    /// Creates an empty builder.
    pub(crate) fn new() -> Self {
        Self::Data(FabricArrayBuilder::new())
    }

    /// Creates an empty builder with room for `size` elements, not counting
    /// holes, while they are all data.
    pub(crate) fn with_capacity(size: usize) -> Self {
        Self::Data(FabricArrayBuilder::with_capacity(size))
    }

    /// Returns the length so far, holes included.
    pub(crate) fn len(&self) -> usize {
        match self {
            Self::Data(builder) => builder.len(),
            Self::Runtime { len, .. } => *len,
        }
    }

    /// Appends one element.
    pub(crate) fn push(&mut self, value: RuntimeValue) -> Result<(), RuntimeError> {
        let len = self.len();
        if len >= MAX_ARRAY_LENGTH {
            return Err(RuntimeError::array_too_long());
        }
        let value = match (&mut *self, value) {
            (Self::Data(builder), RuntimeValue::Data(value)) => return builder.push_value(value),
            (_, value) => value,
        };
        if let Self::Data(builder) = self {
            let (before, last) = mem::take(builder).into_unfinished();
            *self = Self::Runtime {
                len,
                pieces: before.into_iter().map(ObjectPiece::Data).collect(),
                last: last.into_iter().map(RuntimeValue::Data).collect(),
            };
        }
        if let Self::Runtime { len, pieces, last } = self {
            *len += 1;
            last.push(value);
            if last.len() == MAX_PIECE {
                finish_last(pieces, last);
            }
        }
        Ok(())
    }

    /// Appends `count` holes.
    pub(crate) fn push_holes(&mut self, count: usize) -> Result<(), RuntimeError> {
        if count > MAX_ARRAY_LENGTH - self.len() {
            return Err(RuntimeError::array_too_long());
        }
        match self {
            Self::Data(builder) => builder.push_holes(count as u64)?,
            Self::Runtime { .. } if count == 0 => {}
            Self::Runtime { len, pieces, last } => {
                *len += count;
                finish_last(pieces, last);
                push_piece(pieces, ObjectPiece::Data(FabricArray::holes(count)?));
            }
        }
        Ok(())
    }

    /// Finishes building, and returns the array.
    pub(crate) fn finish(self) -> Result<RuntimeValue, RuntimeError> {
        Ok(match self {
            Self::Data(builder) => RuntimeValue::Data(Value::Array(builder.build())),
            Self::Runtime { pieces, last, .. } if pieces.is_empty() => {
                // As most arrays are.
                value_of(Tree::leaf(ObjectPiece::of_run(last)))
            }
            Self::Runtime {
                mut pieces,
                mut last,
                ..
            } => {
                finish_last(&mut pieces, &mut last);
                value_of(Tree::from_leaves(pieces).expect("there is an element"))
            }
        })
    }
}

/// Makes a piece of the last elements of a builder, if there are any, and puts it after those
/// which are before them.
fn finish_last(pieces: &mut Vec<ObjectPiece>, last: &mut Vec<RuntimeValue>) {
    if !last.is_empty() {
        // This leaves `last` its room, as there is most often more to come.
        push_piece(pieces, ObjectPiece::of_run(last.split_off(0)));
    }
}

/// Puts a piece after the others of a builder.
fn push_piece(pieces: &mut Vec<ObjectPiece>, piece: ObjectPiece) {
    match pieces.last_mut() {
        Some(last) if let Some(joined) = last.joined(&piece) => *last = joined,
        _ => pieces.push(piece),
    }
}

#[cfg(test)]
mod tests {
    use std::cmp::Ordering;

    use super::*;
    use crate::runtime_value::IotaObject;
    use crate::runtime_value::tests::{for_each_sequence, test_intrinsics};
    use crate::vats::VatId;

    /// What a test's array is to have at an index.
    #[derive(Clone, Copy, Debug, Eq, PartialEq)]
    enum Slot {
        Hole,
        Data(i64),
        Object(i64),
    }

    impl Slot {
        /// Returns the element, or `None` for a hole.
        fn value(self) -> Option<RuntimeValue> {
            match self {
                Self::Hole => None,
                Self::Data(n) => Some(RuntimeValue::Data(Value::int(n))),
                Self::Object(id) => Some(RuntimeValue::Iota(IotaObject {
                    id,
                    vat_id: VatId::ROOT,
                    name: None,
                    origin: None,
                })),
            }
        }

        /// Returns the slot which an element is of.
        fn of(value: ValueRef<'_>) -> Self {
            match value {
                ValueRef::Data(Value::Int(n)) => {
                    Self::Data(i64::try_from(n.as_bigint()).expect("a small number"))
                }
                ValueRef::Runtime(RuntimeValue::Iota(iota)) => Self::Object(iota.id),
                _ => unreachable!("not an element of a test's"),
            }
        }
    }

    /// Makes an array of the given slots, one at a time.
    fn array_of(slots: &[Slot]) -> RuntimeValue {
        let mut builder = RuntimeArrayBuilder::new();
        for slot in slots {
            match slot.value() {
                Some(value) => builder.push(value).unwrap(),
                None => builder.push_holes(1).unwrap(),
            }
        }
        assert_eq!(builder.len(), slots.len());
        builder.finish().unwrap()
    }

    /// Returns a number less than the one it's given, by chance, but the same ones each
    /// time a test is run.
    fn chance() -> impl FnMut(usize) -> usize {
        let mut state = 54321u32;
        move |n| {
            state = state.wrapping_mul(1_103_515_245).wrapping_add(12345);
            (state >> 8) as usize % n
        }
    }

    /// Checks that an array has the given slots, by each way there is to look at one, and that its
    /// storage has the form which it must have.
    fn check(array: &RuntimeValue, slots: &[Slot]) {
        let view = ArrayView::of_array(array);
        let elements: Vec<(usize, Slot)> = slots
            .iter()
            .copied()
            .enumerate()
            .filter(|(_, slot)| *slot != Slot::Hole)
            .collect();
        let hole = slots.iter().position(|slot| *slot == Slot::Hole);

        assert_eq!((view.len(), view.size()), (slots.len(), elements.len()));
        for i in 0..=slots.len() {
            let expected = slots.get(i).filter(|slot| **slot != Slot::Hole);
            assert_eq!(view.get(i).map(Slot::of), expected.copied());
        }
        for from in [0, 1, slots.len() / 3, slots.len(), slots.len() + 1] {
            let got = view.elements_from(from).map(|(i, v)| (i, Slot::of(v)));
            assert!(got.eq(elements.iter().copied().filter(|(i, _)| *i >= from)));
        }
        let dense: Vec<_> = view
            .dense_elements()
            .map(|slot| slot.map(Slot::of))
            .collect();
        let before = slots[..hole.unwrap_or(slots.len())].iter().copied().map(Ok);
        assert!(dense.into_iter().eq(before.chain(hole.map(Err))));
        assert_eq!(view.check_dense().err(), hole);
        assert_eq!(view.to_dense_vec().map(|v| v.len()).err(), hole);

        // It's an array of data just when nothing in it is an object.
        let objects = slots.iter().filter(|slot| matches!(slot, Slot::Object(_)));
        let RuntimeValue::RuntimeArray(array) = array else {
            assert_eq!(objects.count(), 0);
            return;
        };
        assert!(
            array
                .objects()
                .map(|v| Slot::of(ValueRef::of(v)))
                .eq(objects.copied())
        );
        assert!(array.objects().count() > 0);

        // Its pieces are no longer than they may be, nor more than are needed.
        let pieces: Vec<&ObjectPiece> = array.tree().leaves().collect();
        for piece in &pieces {
            assert!(!piece.is_empty());
            if let ObjectPiece::Mixed(values) = piece {
                assert!(values.len() <= MAX_PIECE && values.iter().any(is_object));
            }
        }
        for pair in pieces.windows(2) {
            let has_data = pair.iter().map(|p| matches!(p, ObjectPiece::Data(_)));
            assert!(!has_data.clone().all(|is_data| is_data));
            let (len, size) = pair.iter().fold((0, 0), |(len, size), piece| {
                (len + piece.len(), size + piece.size())
            });
            assert!(len > MAX_PIECE || size < len);
        }
    }

    #[test]
    fn is_as_a_list_of_slots_after_anything() {
        let mut chance = chance();
        let mut all = vec![(array_of(&[]), vec![])];
        let mut with_objects = 0;

        for i in 0..20_000 {
            let (array, slots) = &all[chance(all.len())];
            let view = ArrayView::of_array(array);
            let from = chance(slots.len() + 1);
            let to = from + chance(slots.len() + 1 - from);
            let (other, other_slots) = &all[chance(all.len())];
            let made = match chance(10) {
                0 | 1 => (view.slice(from, to), slots[from..to].to_vec()),
                2 | 3 => {
                    // It may be past the end, and be of many slots or of just one.
                    let from = from + chance(3);
                    let most = [1, 2 * MAX_PIECE][chance(2)];
                    let count = chance(other_slots.len().min(most) + 1);
                    let to = from + count;
                    let mut slots = slots.clone();
                    slots.resize(slots.len().max(to), Slot::Hole);
                    slots[from..to].copy_from_slice(&other_slots[..count]);
                    let new = ArrayView::of_array(other).slice(0, count);
                    let made = view.with_slots(from, ArrayView::of_array(&new)).unwrap();
                    (made, slots)
                }
                4 => {
                    let RuntimeValue::RuntimeArray(array) = array else {
                        continue;
                    };
                    // Some of the objects give way to data.
                    let mut slots = slots.clone();
                    let mut with = Vec::new();
                    for slot in &mut slots {
                        if let Slot::Object(n) = slot {
                            *slot = [Slot::Object(*n + 1), Slot::Data(*n)][chance(2)];
                            with.extend(slot.value());
                        }
                    }
                    (array.with_objects(with), slots)
                }
                5 | 6 => {
                    // Runs of each kind, each of up to three pieces' size, or much less.
                    let most = [3, 3 * MAX_PIECE][chance(2)];
                    let mut slots = Vec::new();
                    for _ in 0..1 + chance(5) {
                        let slot = [Slot::Hole, Slot::Data(i), Slot::Object(i)][chance(3)];
                        slots.extend(vec![slot; chance(most)]);
                    }
                    (array_of(&slots), slots)
                }
                _ => {
                    if slots.len() + other_slots.len() > 500 {
                        continue;
                    }
                    let made = view.join(ArrayView::of_array(other)).unwrap();
                    (made, [&slots[..], other_slots].concat())
                }
            };
            check(&made.0, &made.1);
            with_objects += usize::from(matches!(made.0, RuntimeValue::RuntimeArray(_)));

            // Two arrays which may share storage, against the same without any.
            let plain = array_of(other_slots);
            let is_equal = made.0.data_equals(other).unwrap();
            assert_eq!(is_equal, made.1 == *other_slots);
            assert_eq!(is_equal, other.data_equals(&made.0).unwrap());
            let order = made.0.data_compare(other).unwrap();
            assert_eq!(order, made.0.data_compare(&plain).unwrap());
            assert_eq!(order.reverse(), other.data_compare(&made.0).unwrap());
            assert_eq!(is_equal, order == Ordering::Equal);

            let place = chance(200);
            if place < all.len() {
                all[place] = made;
            } else {
                all.push(made);
            }
        }
        assert!(with_objects > 5_000, "{with_objects}");
    }

    #[test]
    fn makes_every_short_array_out_of_others() {
        // Each slot stands for a run of them. Whether two or three of the slots are put into one
        // piece depends on the length of the runs.
        let kinds = [Slot::Hole, Slot::Data(1), Slot::Object(1)];
        for run in [1, MAX_PIECE / 2] {
            let mut all = Vec::new();
            for len in 0..=3 {
                for_each_sequence(&kinds, len, |sequence| {
                    let slots = sequence.iter().flat_map(|slot| vec![**slot; run]);
                    let slots: Vec<Slot> = slots.collect();
                    all.push((array_of(&slots), slots));
                });
            }
            for (array, slots) in &all {
                check(array, slots);
                let view = ArrayView::of_array(array);
                for (other, other_slots) in &all {
                    let other = ArrayView::of_array(other);
                    let joined = [&slots[..], other_slots].concat();
                    let made = view.join(other).unwrap();
                    check(&made, &joined);
                    for (from, to) in (0..=6).flat_map(|to| (0..=to).map(move |from| (from, to))) {
                        let (from, to) = (from * run, to * run);
                        if to <= joined.len() {
                            let slice = ArrayView::of_array(&made).slice(from, to);
                            check(&slice, &joined[from..to]);
                        }
                    }
                    for from in (0..=4).map(|from| from * run) {
                        let to = from + other_slots.len();
                        let mut slots = slots.clone();
                        slots.resize(slots.len().max(to), Slot::Hole);
                        slots[from..to].copy_from_slice(other_slots);
                        check(&view.with_slots(from, other).unwrap(), &slots);
                    }
                }
            }
        }
    }

    #[test]
    fn makes_an_array_of_given_elements() {
        for len in 0..=2 * MAX_PIECE + 1 {
            for object in 0..=len {
                // The last has no object in it.
                let slots: Vec<Slot> = (0..len)
                    .map(|i| [Slot::Data(1), Slot::Object(1)][usize::from(i == object)])
                    .collect();
                let values: Vec<RuntimeValue> = slots.iter().filter_map(|s| s.value()).collect();
                check(&super::array_of(&values).unwrap(), &slots);
            }
        }
    }

    #[test]
    fn what_is_made_of_an_array_is_an_array_of_its_own() {
        let objects = array_of(&[Slot::Object(1); 3 * MAX_PIECE]);
        let data = array_of(&[Slot::Data(1); 3 * MAX_PIECE]);
        let empty = array_of(&[]);
        for whole in [&objects, &data] {
            let view = ArrayView::of_array(whole);
            assert!(whole.same_identity(&whole.clone()));
            for len in [1, MAX_PIECE, 2 * MAX_PIECE, 3 * MAX_PIECE] {
                let one = view.slice(0, len);
                assert!(!one.same_identity(&view.slice(0, len)));
                assert!(!one.same_identity(whole));
            }
            let put = ArrayView::of_array(&empty).with_slots(0, view).unwrap();
            assert!(!put.same_identity(whole));

            // Nor is one which is a whole piece of another.
            for both in [&objects, &data].map(|other| view.join(ArrayView::of_array(other))) {
                let both = both.unwrap();
                for _ in 0..2 {
                    let first = ArrayView::of_array(&both).slice(0, 3 * MAX_PIECE);
                    assert!(!first.same_identity(whole));
                }
            }
        }
    }

    #[test]
    fn an_array_of_data_is_shared_by_one_with_an_object_put_on_it() {
        const LEN: usize = 100 * MAX_PIECE;
        let data = array_of(&[Slot::Data(1); LEN]);
        let object = array_of(&[Slot::Object(1)]);
        let (data, object) = (ArrayView::of_array(&data), ArrayView::of_array(&object));
        let address = |view: ArrayView<'_>, index| match view.get(index) {
            Some(ValueRef::Data(value)) => std::ptr::from_ref(value),
            _ => unreachable!("the element is data"),
        };

        for (both, start) in [(data.join(object), 0), (object.join(data), 1)] {
            let both = both.unwrap();
            let RuntimeValue::RuntimeArray(array) = &both else {
                unreachable!("an array with an object");
            };
            assert_eq!(array.tree().leaves().count(), 2);
            let again = ArrayView::of_array(&both).slice(start, start + LEN);
            for i in 0..LEN {
                assert_eq!(
                    address(data, i),
                    address(ArrayView::of_array(&both), start + i)
                );
                assert_eq!(address(data, i), address(ArrayView::of_array(&again), i));
            }
        }
    }

    #[test]
    fn comparing_passes_over_what_two_arrays_share() {
        const RUN: usize = 100 * MAX_PIECE;
        // Long runs of data with objects between them, and nothing but objects.
        let mut slots = vec![Slot::Data(1); 4 * RUN];
        for i in [0, RUN, RUN + 1, 3 * RUN, 4 * RUN - 1] {
            slots[i] = Slot::Object(1);
        }
        for slots in [slots, vec![Slot::Object(1); 4 * RUN]] {
            let array = array_of(&slots);
            let new = array_of(&[Slot::Data(2)]);
            for at in (0..slots.len())
                .step_by(MAX_PIECE - 1)
                .chain([RUN, RUN + 1])
            {
                let changed = ArrayView::of_array(&array)
                    .with_slots(at, ArrayView::of_array(&new))
                    .unwrap();

                let mut a = ArrayView::of_array(&array).elements();
                let mut b = ArrayView::of_array(&changed).elements();
                let mut looks = 0;
                loop {
                    a.skip_shared(&mut b);
                    let (Some((i, x)), Some((j, y))) = (a.next(), b.next()) else {
                        break;
                    };
                    assert_eq!(i, j);
                    assert_eq!(Slot::of(x), slots[i]);
                    assert_eq!(Slot::of(x) == Slot::of(y), i != at);
                    looks += 1;
                }
                assert!((1..=12 * MAX_PIECE).contains(&looks), "{looks} at {at}");
            }
        }
    }

    #[test]
    fn what_two_arrays_share_at_different_places_is_not_passed_over() {
        // The arrays of each case differ only in where the hole is. In one case, the arrays are all
        // data.
        let cases = [
            (Slot::Data(1), Slot::Data(2)),
            (Slot::Data(1), Slot::Object(2)),
            (Slot::Object(1), Slot::Object(2)),
        ];
        for (run, end) in cases {
            let run = array_of(&vec![run; 3 * MAX_PIECE]);
            let (hole, end) = (array_of(&[Slot::Hole]), array_of(&[end]));
            let joined = |parts: [&RuntimeValue; 3]| {
                parts.into_iter().fold(array_of(&[]), |before, part| {
                    let part = ArrayView::of_array(part);
                    ArrayView::of_array(&before).join(part).unwrap()
                })
            };
            let first = joined([&hole, &run, &end]);
            let last = joined([&run, &hole, &end]);
            assert!(!first.data_equals(&last).unwrap());
            assert!(!last.data_equals(&first).unwrap());
            // A hole is before any element.
            assert_eq!(first.data_compare(&last).unwrap(), Ordering::Less);
            assert_eq!(last.data_compare(&first).unwrap(), Ordering::Greater);
        }
    }

    #[test]
    fn the_collector_goes_over_what_arrays_share_once() {
        const LEN: i64 = 2_000;
        let mut versions = vec![array_of(&[Slot::Object(0)])];
        for i in 1..LEN {
            let last = ArrayView::of_array(versions.last().unwrap());
            let more = [Slot::Data(i), Slot::Object(i)];
            versions.push(last.join(ArrayView::of_array(&array_of(&more))).unwrap());
        }

        let (mut seen, mut found) = (HashSet::new(), Vec::new());
        for version in &versions {
            if let RuntimeValue::RuntimeArray(array) = version {
                array.trace(&mut seen, &mut found);
            }
        }
        // Each version has a piece of its own, which its last elements are in.
        assert!(found.len() <= LEN as usize * MAX_PIECE, "{}", found.len());
        let ids: HashSet<i64> = found
            .iter()
            .map(|value| match value {
                RuntimeValue::Iota(iota) => iota.id,
                _ => unreachable!("data holds nothing to mark"),
            })
            .collect();
        assert_eq!(ids.len(), LEN as usize);

        // A part with more than one handle is skipped when it's reached again.
        found.clear();
        let last = versions.last().unwrap().clone();
        for array in [&last, versions.last().unwrap()] {
            if let RuntimeValue::RuntimeArray(array) = array {
                array.trace(&mut seen, &mut found);
            }
        }
        assert!(found.len() <= MAX_PIECE, "{}", found.len());
    }

    #[test]
    fn has_a_limit_on_its_length() {
        for value in [RuntimeValue::Data(Value::int(1)), test_intrinsics()] {
            let mut builder = RuntimeArrayBuilder::new();
            builder.push(value.clone()).unwrap();
            assert!(builder.push_holes(MAX_ARRAY_LENGTH).is_err());
            assert!(builder.push_holes(usize::MAX).is_err());
            builder.push_holes(MAX_ARRAY_LENGTH - 1).unwrap();
            builder.push_holes(0).unwrap();
            assert!(builder.push_holes(1).is_err());
            assert!(builder.push(RuntimeValue::Data(Value::int(2))).is_err());
            assert!(builder.push(test_intrinsics()).is_err());
            assert_eq!(builder.len(), MAX_ARRAY_LENGTH);

            let most = builder.finish().unwrap();
            let most = ArrayView::of_array(&most);
            let one = array_of(&[Slot::Object(1)]);
            let one = ArrayView::of_array(&one);
            let none = FabricArray::empty();
            assert!(most.join(one).is_err() && one.join(most).is_err());
            assert!(one.with_slots(MAX_ARRAY_LENGTH, one).is_err());
            assert!(
                one.with_slots(MAX_ARRAY_LENGTH + 1, ArrayView::Data(&none))
                    .is_err()
            );
            let changed = most.with_slots(MAX_ARRAY_LENGTH - 1, one).unwrap();
            let changed = ArrayView::of_array(&changed);
            assert_eq!((changed.len(), changed.size()), (MAX_ARRAY_LENGTH, 2));
            assert_eq!(changed.elements().count(), 2);
            let longest = one.with_slots(MAX_ARRAY_LENGTH, ArrayView::Data(&none));
            assert_eq!(
                ArrayView::of_array(&longest.unwrap()).len(),
                MAX_ARRAY_LENGTH
            );
        }
    }
}
