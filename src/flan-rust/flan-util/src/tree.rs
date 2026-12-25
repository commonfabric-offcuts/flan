//! An immutable sequence as a balanced tree of small pieces, which values share.
//!
//! Everything is made of two operations: [`Tree::join`], of two trees, and
//! [`Tree::slice`]. Each takes time in proportion to the _depth_ of the tree, that
//! is, to the logarithm of the length, and what it makes shares all but a few
//! pieces with what it was given. So it doesn't matter how a sequence is taken apart
//! or put together: from either end, in the middle, or from one base again and
//! again. A slice also keeps none of the pieces in memory which it doesn't show. One
//! which it shows just a part of is for the type of the leaves to see to, by
//! [`Leaf::part`]: a slice may have a copy of that part, or a view of the whole.
//!
//! The pieces are the leaves. Two which are next to each other are always too large
//! to be one, by [`Leaf::joined`]. So where that makes leaves of up to `n` items, there
//! are more than half of `n` in each on average, and a sequence of up to `n` is one
//! leaf. The tree above them is an AVL tree: the heights of the two parts of a node
//! differ by at most one. The deepest there can be, of [`MAX_LEN`] items, is under 50,
//! so recursion over a tree takes little stack. (That is of the tree itself. An item
//! may hold another sequence, and so on, without a limit.)

use std::iter;
use std::ops::Range;
use std::sync::Arc;

/// The most items which a sequence can have.
pub const MAX_LEN: usize = u32::MAX as usize;

/// A piece of a sequence.
pub trait Leaf: Sized {
    /// Returns the number of items in it.
    fn len(&self) -> usize;

    /// Returns the number of its items which count for [`Tree::size`]. None do, if a
    /// type doesn't say otherwise.
    fn size(&self) -> usize {
        0
    }

    /// Returns `true` if it has no items.
    fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Makes one leaf of this and the one after it, or returns `None` if that would
    /// be too large. Where it is, so is what any longer leaf would make in place of
    /// either.
    fn joined(&self, after: &Self) -> Option<Self>;

    /// Makes a leaf of part of it, which is a copy, or is a view of it. For a view to
    /// hold on to, `this` is the tree which is just this leaf.
    fn part(&self, this: &Tree<Self>, range: Range<usize>) -> Self;
}

/// An immutable sequence of up to [`MAX_LEN`] items, in leaves of the type `L`.
/// Cloning one is O(1).
pub struct Tree<L>(Arc<Node<L>>);

/// What a [`Tree`] is. (Its counts are `u32`s so that a node of two trees takes
/// little more room than one of a leaf, which every short sequence is.)
enum Node<L> {
    Leaf(L),
    Pair {
        left: Tree<L>,
        right: Tree<L>,
        len: u32,
        size: u32,
        height: u8,
    },
}

/// What a tree is made of (see [`Tree::into_unique`]).
pub enum Parts<L> {
    /// It is one leaf.
    Leaf(L),
    /// It is one tree and then another.
    Pair(Tree<L>, Tree<L>),
}

impl<L> Clone for Tree<L> {
    fn clone(&self) -> Self {
        Self(Arc::clone(&self.0))
    }
}

impl<L: Leaf> Tree<L> {
    /// Makes a sequence of one leaf.
    pub fn leaf(leaf: L) -> Self {
        Self(Arc::new(Node::Leaf(leaf)))
    }

    /// Makes a sequence of the given leaves, no two of which in a row may be such
    /// that [`Leaf::joined`] makes one of them, and which have at most [`MAX_LEN`]
    /// items in all. Returns `None` if there are none.
    pub fn from_leaves(leaves: Vec<L>) -> Option<Self> {
        let mut trees: Vec<Self> = leaves.into_iter().map(Self::leaf).collect();
        while trees.len() > 1 {
            let mut pairs = Vec::with_capacity(trees.len().div_ceil(2));
            let mut rest = trees.into_iter();
            while let Some(left) = rest.next() {
                pairs.push(match rest.next() {
                    Some(right) => link(left, right),
                    None => left,
                });
            }
            trees = pairs;
        }
        trees.pop()
    }

    /// Returns the number of items.
    pub fn len(&self) -> usize {
        match &*self.0 {
            Node::Leaf(leaf) => leaf.len(),
            Node::Pair { len, .. } => *len as usize,
        }
    }

    /// Returns `true` if there are no items.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Returns the number of items which count, by [`Leaf::size`].
    pub fn size(&self) -> usize {
        match &*self.0 {
            Node::Leaf(leaf) => leaf.size(),
            Node::Pair { size, .. } => *size as usize,
        }
    }

    /// Returns `true` if this and `other` are one tree, and not just equal ones.
    pub fn ptr_eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    /// Returns how many levels there are above the lowest leaf.
    fn height(&self) -> u8 {
        match &*self.0 {
            Node::Leaf(_) => 0,
            Node::Pair { height, .. } => *height,
        }
    }

    /// Returns the leaf which this is, or `None` if it is more than one.
    pub fn as_leaf(&self) -> Option<&L> {
        match &*self.0 {
            Node::Leaf(leaf) => Some(leaf),
            Node::Pair { .. } => None,
        }
    }

    /// Finds the leaf which holds the item at `index`, and the index in the
    /// sequence of that leaf's first item. Past the end, it's the last leaf.
    pub fn leaf_at(&self, index: usize) -> (&L, usize) {
        let (mut tree, mut start) = (self, 0);
        loop {
            match &*tree.0 {
                Node::Leaf(leaf) => return (leaf, start),
                Node::Pair { left, right, .. } => {
                    if index < start + left.len() {
                        tree = left;
                    } else {
                        start += left.len();
                        tree = right;
                    }
                }
            }
        }
    }

    /// Finds the leaf which holds the `pos`th of the items which count, by
    /// [`Leaf::size`]; the index in the sequence of that leaf's first item; and how
    /// many which count are before the leaf. Past the end, it's the last leaf.
    pub fn leaf_with(&self, pos: usize) -> (&L, usize, usize) {
        let (mut tree, mut start, mut before) = (self, 0, 0);
        loop {
            match &*tree.0 {
                Node::Leaf(leaf) => return (leaf, start, before),
                Node::Pair { left, right, .. } => {
                    if pos < before + left.size() {
                        tree = left;
                    } else {
                        start += left.len();
                        before += left.size();
                        tree = right;
                    }
                }
            }
        }
    }

    /// Returns how many items there are from `index` on which are in one part of both
    /// this tree and `other`, at the same place in each; or `0` if none are known to
    /// be. There may be more of them after those.
    pub fn shared_at(&self, other: &Self, index: usize) -> usize {
        let (mut a, mut b) = (self.part_at(index), other.part_at(index));
        while let (Some(part), Some(other_part)) = (a, b) {
            if part.ptr_eq(other_part) {
                return part.len();
            } else if part.len() >= other_part.len() {
                a = part.first_part();
            } else {
                b = other_part.first_part();
            }
        }
        0
    }

    /// Returns the largest part of the tree which starts at `index`, if one does.
    fn part_at(&self, index: usize) -> Option<&Self> {
        let (mut tree, mut start) = (self, 0);
        while start < index {
            let Node::Pair { left, right, .. } = &*tree.0 else {
                return None;
            };
            if index < start + left.len() {
                tree = left;
            } else {
                start += left.len();
                tree = right;
            }
        }
        Some(tree)
    }

    /// Returns the first of the two parts of a tree which isn't one leaf.
    fn first_part(&self) -> Option<&Self> {
        match &*self.0 {
            Node::Leaf(_) => None,
            Node::Pair { left, .. } => Some(left),
        }
    }

    /// Returns an iterator over the leaves.
    pub fn leaves(&self) -> impl Iterator<Item = &L> {
        let mut index = 0;
        iter::from_fn(move || {
            (index < self.len()).then(|| {
                let (leaf, start) = self.leaf_at(index);
                index = start + leaf.len();
                leaf
            })
        })
    }

    /// Goes through this sequence, from `index` on, and `other`, side by side, up to
    /// where either ends. Each step gives a part of a leaf of this one, and a part of
    /// one of the other which is as long.
    pub fn leaves_beside<'a>(
        &'a self,
        index: usize,
        other: &'a Self,
    ) -> impl Iterator<Item = [(&'a L, Range<usize>); 2]> {
        let len = other.len().min(self.len() - index);
        let mut at = 0;
        iter::from_fn(move || {
            (at < len).then(|| {
                let (a, a_start) = self.leaf_at(index + at);
                let (b, b_start) = other.leaf_at(at);
                let (a_from, b_from) = (index + at - a_start, at - b_start);
                let count = (a.len() - a_from).min(b.len() - b_from);
                at += count;
                [(a, a_from..a_from + count), (b, b_from..b_from + count)]
            })
        })
    }

    /// Finds the first place at or after index `from` where some `count` items are,
    /// which the caller knows. (If there are none of them, it is `from`.) `in_part`
    /// finds the first place in a part of a leaf where they are, as an index in that
    /// part. `is_at` tells whether they are at a place, which it's given as a leaf and an
    /// index in that, for a look at the first of them, and then as an index in this
    /// sequence.
    pub fn locate(
        &self,
        count: usize,
        from: usize,
        in_part: impl Fn(&L, Range<usize>) -> Option<usize>,
        is_at: impl Fn(&L, usize, usize) -> bool,
    ) -> Option<usize> {
        if count == 0 {
            return Some(from);
        }
        let last = self.len().checked_sub(count)?;
        let mut from = from;
        while from <= last {
            let (leaf, start) = self.leaf_at(from);
            let end = start + leaf.len();
            if let Some(found) = in_part(leaf, from - start..leaf.len()) {
                return Some(from + found);
            }
            // They may begin in this leaf and go on past its end.
            let first = from.max((end + 1).saturating_sub(count));
            if let Some(found) = (first..end.min(last + 1)).find(|&at| is_at(leaf, at - start, at))
            {
                return Some(found);
            }
            from = end;
        }
        None
    }

    /// Like [`Self::locate`], but finds the last place at or before index `from`, and
    /// so does `in_part`.
    pub fn locate_last(
        &self,
        count: usize,
        from: usize,
        in_part: impl Fn(&L, Range<usize>) -> Option<usize>,
        is_at: impl Fn(&L, usize, usize) -> bool,
    ) -> Option<usize> {
        if count == 0 {
            return Some(from);
        }
        let last = self.len().checked_sub(count)?;
        // They begin before this.
        let mut end = from.min(last) + 1;
        while end > 0 {
            let (leaf, start) = self.leaf_at(end - 1);
            // They may begin in this leaf and go on past its end.
            let first = start.max((start + leaf.len() + 1).saturating_sub(count));
            if let Some(found) = (first..end).rev().find(|&at| is_at(leaf, at - start, at)) {
                return Some(found);
            }
            let part = 0..leaf.len().min(end - start + count - 1);
            if let Some(found) = in_part(leaf, part) {
                return Some(start + found);
            }
            end = start;
        }
        None
    }

    /// Makes a sequence with `leaf` in place of the one which holds the item at
    /// `index`, or in place of the last if that's past the end. The leaves beside it
    /// must still be such that [`Leaf::joined`] makes no one leaf of it and either.
    pub fn with_leaf(&self, index: usize, leaf: L) -> Self {
        match &*self.0 {
            Node::Leaf(_) => Self::leaf(leaf),
            Node::Pair { left, right, .. } => {
                let mid = left.len();
                if index < mid {
                    pair(left.with_leaf(index, leaf), right.clone())
                } else {
                    pair(left.clone(), right.with_leaf(index - mid, leaf))
                }
            }
        }
    }

    /// Makes a sequence of this one's items and then another's.
    ///
    /// # Panics
    ///
    /// Panics if that is more than [`MAX_LEN`].
    pub fn join(&self, after: &Self) -> Self {
        assert!(
            after.len() <= MAX_LEN - self.len(),
            "a sequence has at most `MAX_LEN` items"
        );
        if self.is_empty() {
            return after.clone();
        } else if after.is_empty() {
            return self.clone();
        }

        // The leaves which meet may make one. It takes no other leaf in: each of
        // the two was too large already to be one with the leaf on its other side.
        let (last, last_start) = self.leaf_at(self.len());
        let (first, _) = after.leaf_at(0);
        let Some(leaf) = last.joined(first) else {
            return link(self.clone(), after.clone());
        };

        if first.len() == after.len() {
            self.with_leaf(last_start, leaf)
        } else if last_start == 0 {
            after.with_leaf(0, leaf)
        } else {
            let rest = after.slice(first.len(), after.len());
            link(self.with_leaf(last_start, leaf), rest)
        }
    }

    /// Makes a sequence of the items in `from..to`, which must be in this one. It
    /// may be a part of this very tree (see [`Self::apart`]).
    pub fn slice(&self, from: usize, to: usize) -> Self {
        if from == 0 && to == self.len() {
            return self.clone();
        }
        match &*self.0 {
            Node::Leaf(leaf) => Self::leaf(leaf.part(self, from..to)),
            Node::Pair { left, right, .. } => {
                let mid = left.len();
                if to <= mid {
                    left.slice(from, to)
                } else if from >= mid {
                    right.slice(from - mid, to - mid)
                } else {
                    let (before, after) = (left.slice(from, mid), right.slice(0, to - mid));
                    if before.height() == 0 || after.height() == 0 {
                        before.join(&after)
                    } else {
                        // Each is cut at its other end, if at all, so the leaves which
                        // meet are as they were, and too large to be one.
                        link(before, after)
                    }
                }
            }
        }
    }

    /// Makes this a tree which nothing else has any handle of, so that
    /// [`Self::ptr_eq`] is `false` of it and any other. Its parts may be shared.
    pub fn apart(self) -> Self {
        if Arc::strong_count(&self.0) == 1 {
            return self;
        }
        match &*self.0 {
            Node::Leaf(leaf) => Self::leaf(leaf.part(&self, 0..leaf.len())),
            Node::Pair { left, right, .. } => pair(left.clone(), right.clone()),
        }
    }

    /// Takes the tree to pieces if this is the only handle of it, or else drops the
    /// handle and returns `None`. It is for dropping items without recursion, where
    /// they may hold other sequences.
    pub fn into_unique(self) -> Option<Parts<L>> {
        Some(match Arc::into_inner(self.0)? {
            Node::Leaf(leaf) => Parts::Leaf(leaf),
            Node::Pair { left, right, .. } => Parts::Pair(left, right),
        })
    }

    /// Returns the two parts of a tree which isn't one leaf.
    fn parts(&self) -> (Self, Self) {
        match &*self.0 {
            Node::Leaf(_) => unreachable!("a taller tree is not one leaf"),
            Node::Pair { left, right, .. } => (left.clone(), right.clone()),
        }
    }
}

/// Makes a node of two trees whose heights differ by at most one.
fn pair<L: Leaf>(left: Tree<L>, right: Tree<L>) -> Tree<L> {
    debug_assert!(left.height().abs_diff(right.height()) <= 1);
    // Neither count is more than `MAX_LEN`.
    Tree(Arc::new(Node::Pair {
        len: (left.len() + right.len()) as u32,
        size: (left.size() + right.size()) as u32,
        height: 1 + left.height().max(right.height()),
        left,
        right,
    }))
}

/// Makes a tree of two of any heights, whose leaves which meet are too large to be
/// one. It goes down the near side of the taller one to a part which is about as low
/// as the other, joins the two there, and balances each node on the way back up.
fn link<L: Leaf>(left: Tree<L>, right: Tree<L>) -> Tree<L> {
    if left.height() > right.height() + 1 {
        let (a, b) = left.parts();
        balanced(a, link(b, right))
    } else if right.height() > left.height() + 1 {
        let (b, c) = right.parts();
        balanced(link(left, b), c)
    } else {
        pair(left, right)
    }
}

/// Makes a tree of two whose heights differ by at most two, by a rotation if they
/// differ by that much.
fn balanced<L: Leaf>(left: Tree<L>, right: Tree<L>) -> Tree<L> {
    if left.height() > right.height() + 1 {
        let (a, b) = left.parts();
        if b.height() > a.height() {
            let (b, c) = b.parts();
            pair(pair(a, b), pair(c, right))
        } else {
            pair(a, pair(b, right))
        }
    } else if right.height() > left.height() + 1 {
        let (b, c) = right.parts();
        if b.height() > c.height() {
            let (a, b) = b.parts();
            pair(pair(left, a), pair(b, c))
        } else {
            pair(pair(left, b), c)
        }
    } else {
        pair(left, right)
    }
}

#[cfg(test)]
mod tests {
    use std::rc::Rc;

    use super::*;

    /// The most items in a test's leaf.
    const MAX_LEAF: usize = 4;

    /// A test's items: numbers, of which the odd ones count for the size.
    type Numbers = Vec<u32>;

    impl Leaf for Numbers {
        fn len(&self) -> usize {
            self.len()
        }

        fn size(&self) -> usize {
            self.iter().filter(|&n| n % 2 == 1).count()
        }

        fn joined(&self, after: &Self) -> Option<Self> {
            (self.len() + after.len() <= MAX_LEAF).then(|| [&self[..], after].concat())
        }

        fn part(&self, _: &Tree<Self>, range: Range<usize>) -> Self {
            self[range].to_vec()
        }
    }

    /// Checks that a tree is as it's to be, and holds the given items.
    fn check(tree: &Tree<Numbers>, expected: &[u32]) {
        /// Puts the leaves of a tree in `leaves`, and returns its height.
        fn walk(tree: &Tree<Numbers>, leaves: &mut Vec<Numbers>) -> u8 {
            let height = match &*tree.0 {
                Node::Leaf(leaf) => {
                    leaves.push(leaf.clone());
                    0
                }
                Node::Pair { left, right, .. } => {
                    let heights = (walk(left, leaves), walk(right, leaves));
                    assert!(heights.0.abs_diff(heights.1) <= 1);
                    assert_eq!(tree.len(), left.len() + right.len());
                    assert_eq!(tree.size(), left.size() + right.size());
                    1 + heights.0.max(heights.1)
                }
            };
            assert_eq!(tree.height(), height);
            height
        }

        let mut leaves = Vec::new();
        walk(tree, &mut leaves);
        assert_eq!(leaves.concat(), expected);
        assert!(leaves.windows(2).all(|w| w[0].joined(&w[1]).is_none()));

        let mut odd = 0;
        for (i, n) in expected.iter().enumerate() {
            let (leaf, start) = tree.leaf_at(i);
            assert_eq!(leaf[i - start], *n);
            if n % 2 == 1 {
                let (leaf, start, before) = tree.leaf_with(odd);
                let at = leaf.iter().enumerate().filter(|(_, n)| *n % 2 == 1);
                assert_eq!(at.map(|(at, _)| start + at).nth(odd - before), Some(i));
                odd += 1;
            }
        }
    }

    /// Returns a function which gives a number less than the one it's given, by
    /// chance, but the same ones each time the test is run.
    fn chance() -> impl FnMut(usize) -> usize {
        let mut state = 12345u32;
        move |n| {
            state = state.wrapping_mul(1_103_515_245).wrapping_add(12345);
            (state >> 8) as usize % n
        }
    }

    #[test]
    fn is_as_a_vector_after_anything() {
        let mut chance = chance();
        let mut all = vec![(Tree::leaf(vec![1]), vec![1u32])];
        let mut highest = 0;

        for i in 0..20_000 {
            let (tree, vec) = &all[chance(all.len())];
            let from = chance(vec.len());
            let to = from + 1 + chance(vec.len() - from);
            let made = match chance(5) {
                0 => {
                    let one = Tree::leaf(vec![i]);
                    (tree.join(&one), [&vec[..], &[i]].concat())
                }
                1 => (tree.slice(from, to), vec[from..to].to_vec()),
                2 => {
                    let (leaf, start) = tree.leaf_at(from);
                    let (mut leaf, mut vec) = (leaf.clone(), vec.clone());
                    leaf[from - start] = i;
                    vec[from] = i;
                    (tree.with_leaf(from, leaf), vec)
                }
                _ => {
                    let (other, other_vec) = &all[chance(all.len())];
                    if vec.len() + other_vec.len() > 1000 {
                        continue;
                    }
                    (tree.join(other), [&vec[..], other_vec].concat())
                }
            };
            check(&made.0, &made.1);
            highest = highest.max(made.0.height());

            let place = chance(200);
            if place < all.len() {
                all[place] = made;
            } else {
                all.push(made);
            }
        }

        assert!(highest >= 8, "{highest}");
    }

    #[test]
    fn joins_trees_of_any_two_heights() {
        // Each is made one leaf at a time, from one side or the other, and so leans.
        let made = |leaves: u32, at_end: bool| {
            let (mut tree, mut vec) = (Tree::leaf(vec![]), vec![]);
            for i in 0..leaves {
                let leaf: Numbers = (i * 4..i * 4 + 3).collect();
                let one = Tree::leaf(leaf.clone());
                if at_end {
                    (tree, vec) = (tree.join(&one), [vec, leaf].concat());
                } else {
                    (tree, vec) = (one.join(&tree), [leaf, vec].concat());
                }
            }
            (tree, vec)
        };
        let all: Vec<_> = (0..70)
            .flat_map(|n| [made(n, true), made(n, false)])
            .collect();

        for (a, a_vec) in &all {
            check(a, a_vec);
            for (b, b_vec) in &all {
                check(&a.join(b), &[&a_vec[..], b_vec].concat());
            }
        }
    }

    #[test]
    fn makes_a_tree_of_leaves() {
        for count in 0..100u32 {
            let leaves: Vec<Numbers> = (0..count).map(|i| vec![i; 3]).collect();
            match Tree::from_leaves(leaves.clone()) {
                None => assert_eq!(count, 0),
                Some(tree) => check(&tree, &leaves.concat()),
            }
        }
    }

    /// A leaf which can say how many handles there are of its items.
    impl Leaf for Vec<Rc<()>> {
        fn len(&self) -> usize {
            self.len()
        }

        fn size(&self) -> usize {
            self.len()
        }

        fn joined(&self, after: &Self) -> Option<Self> {
            (self.len() + after.len() <= MAX_LEAF).then(|| [&self[..], after].concat())
        }

        fn part(&self, _: &Tree<Self>, range: Range<usize>) -> Self {
            self[range].to_vec()
        }
    }

    #[test]
    fn a_slice_keeps_only_what_it_shows() {
        for (from, to) in (0..=40).flat_map(|to| (0..=to).map(move |from| (from, to))) {
            let items: Vec<Rc<()>> = (0..40).map(|_| Rc::new(())).collect();
            let leaves = items.chunks(3).map(<[_]>::to_vec).collect();
            let slice = Tree::from_leaves(leaves).unwrap().slice(from, to);

            assert_eq!(slice.len(), to - from);
            for (i, item) in items.iter().enumerate() {
                let kept = (from..to).contains(&i);
                assert_eq!(Rc::strong_count(item), 1 + usize::from(kept));
            }
        }
    }

    #[test]
    fn apart_is_of_its_own() {
        let whole = Tree::from_leaves((0..32u32).map(|i| vec![i; 3]).collect()).unwrap();
        let numbers = |tree: &Tree<Numbers>| -> Numbers {
            (0..tree.len())
                .map(|i| tree.leaf_at(i).0[i - tree.leaf_at(i).1])
                .collect()
        };

        // The first is all of it, the second a part of the tree, the third one leaf.
        for to in [96, 48, 3] {
            let slice = whole.slice(0, to);
            assert!(slice.ptr_eq(&whole.slice(0, to)));
            let apart = whole.slice(0, to).apart();
            assert!(!apart.ptr_eq(&slice));
            check(&apart, &numbers(&slice));

            // It isn't made again if it's of its own already.
            let address = Arc::as_ptr(&apart.0);
            assert_eq!(Arc::as_ptr(&apart.apart().0), address);
        }
    }

    /// Finds what two trees share by [`Tree::shared_at`], and checks that it's the
    /// same in both. Returns how many items that is, and how many looks it took.
    fn shared(a: &Tree<Numbers>, b: &Tree<Numbers>) -> (usize, usize) {
        let (mut index, mut found, mut looks) = (0, 0, 0);
        while index < a.len().min(b.len()) {
            let count = a.shared_at(b, index);
            for i in index..index + count {
                let ((leaf, start), (other, other_start)) = (a.leaf_at(i), b.leaf_at(i));
                assert_eq!(leaf[i - start], other[i - other_start]);
            }
            looks += 1;
            found += count;
            index += count.max(1);
        }
        (found, looks)
    }

    #[test]
    fn finds_what_trees_share() {
        const LEN: usize = 3 * 200;
        let leaves = (0..200u32).map(|i| vec![i; 3]).collect();
        let whole = Tree::from_leaves(leaves).unwrap();
        let other = Tree::from_leaves((0..200u32).map(|i| vec![i; 3]).collect()).unwrap();

        assert_eq!(shared(&whole, &whole), (LEN, 1));
        assert_eq!(shared(&whole, &other), (0, LEN));
        assert_eq!(whole.shared_at(&whole, LEN), 0);

        for i in 0..LEN {
            // All but the one leaf, in about a look for each level on either side.
            let changed = whole.with_leaf(i, vec![1000; 3]);
            let (found, looks) = shared(&whole, &changed);
            assert_eq!(found, LEN - 3);
            assert!(looks <= 3 + 2 * usize::from(whole.height()), "{looks}");

            // Of the first part, all but the leaf which is cut, and the one before it if
            // the two make one; of the last, nothing, since it's at another place.
            assert!(i - shared(&whole, &whole.slice(0, i)).0 <= MAX_LEAF);
            assert_eq!(
                shared(&whole, &whole.slice(i, LEN)).0,
                if i == 0 { LEN } else { 0 }
            );
        }
    }

    /// A leaf of nothing but a length.
    struct Run(usize);

    impl Leaf for Run {
        fn len(&self) -> usize {
            self.0
        }

        fn size(&self) -> usize {
            self.0
        }

        fn joined(&self, _: &Self) -> Option<Self> {
            None
        }

        fn part(&self, _: &Tree<Self>, range: Range<usize>) -> Self {
            Self(range.len())
        }
    }

    #[test]
    fn holds_as_many_items_as_can_be() {
        let most = Tree::leaf(Run(MAX_LEN - 1)).join(&Tree::leaf(Run(1)));
        assert_eq!((most.len(), most.size()), (MAX_LEN, MAX_LEN));
        assert_eq!(most.leaf_at(MAX_LEN - 1).1, MAX_LEN - 1);
        assert_eq!(most.slice(1, MAX_LEN).len(), MAX_LEN - 1);
        assert_eq!(most.join(&Tree::leaf(Run(0))).len(), MAX_LEN);
    }

    #[test]
    fn joins_nothing_as_nothing() {
        let (none, some) = (Tree::leaf(Run(0)), Tree::leaf(Run(3)));
        assert!(none.join(&none).is_empty());
        assert!(none.join(&some).ptr_eq(&some));
        assert!(some.join(&none).ptr_eq(&some));
    }

    #[test]
    #[should_panic(expected = "MAX_LEN")]
    fn refuses_more_items_than_can_be() {
        let _ = Tree::leaf(Run(MAX_LEN)).join(&Tree::leaf(Run(1)));
    }
}
