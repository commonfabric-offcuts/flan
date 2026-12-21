//! Immutable Flan `array` values, supporting holes (`None`).

use std::sync::Arc;

use crate::value::{Value, drop_array_inner};

#[derive(Debug)]
pub(crate) struct ArrayInner {
    pub(crate) slots: Box<[Option<Value>]>,
    pub(crate) size: usize,
}

/// An immutable Flan `array`: an ordered sequence of slots, each either a
/// present [`Value`] or a hole (`None`).
#[derive(Clone, Debug)]
pub struct FabricArray {
    inner: Option<Arc<ArrayInner>>,
}

impl FabricArray {
    /// Creates an empty array.
    pub fn empty() -> Self {
        Self {
            inner: Some(Arc::new(ArrayInner {
                slots: Box::from([]),
                size: 0,
            })),
        }
    }

    /// Creates an array from a `Vec<Option<Value>>`, where `None` is a hole.
    pub fn from_slots(slots: Vec<Option<Value>>) -> Self {
        if slots.is_empty() {
            return Self::empty();
        }
        let size = slots.iter().filter(|slot| slot.is_some()).count();
        Self {
            inner: Some(Arc::new(ArrayInner {
                slots: slots.into_boxed_slice(),
                size,
            })),
        }
    }

    /// Creates a dense array with no holes from a `Vec<Value>`.
    pub fn from_values(values: Vec<Value>) -> Self {
        if values.is_empty() {
            return Self::empty();
        }
        let size = values.len();
        let slots: Vec<Option<Value>> = values.into_iter().map(Some).collect();
        Self {
            inner: Some(Arc::new(ArrayInner {
                slots: slots.into_boxed_slice(),
                size,
            })),
        }
    }

    /// Returns the array's length, holes included.
    pub fn len(&self) -> usize {
        self.as_slots().len()
    }

    /// Returns the number of present elements (excluding holes).
    pub fn size(&self) -> usize {
        self.inner.as_deref().map_or(0, |inner| inner.size)
    }

    /// Returns `true` if the array has length 0.
    pub fn is_empty(&self) -> bool {
        self.as_slots().is_empty()
    }

    /// Returns the element at `index`, or `None` if `index` is out of bounds
    /// or holds a hole.
    pub fn get(&self, index: usize) -> Option<&Value> {
        self.as_slots().get(index).and_then(Option::as_ref)
    }

    /// Iterates over all slots (`Some(&Value)` or `None` for a hole).
    pub fn iter(&self) -> impl Iterator<Item = Option<&Value>> {
        self.as_slots().iter().map(Option::as_ref)
    }

    /// Returns the underlying slice of slots.
    pub fn as_slots(&self) -> &[Option<Value>] {
        self.inner.as_deref().map_or(&[], |inner| &inner.slots)
    }

    /// Returns `true` if `self` and `other` share the same underlying storage.
    pub(crate) fn ptr_eq(&self, other: &Self) -> bool {
        match (&self.inner, &other.inner) {
            (Some(a), Some(b)) => Arc::ptr_eq(a, b),
            _ => false,
        }
    }

    /// Moves out the owned inner struct if this is the sole handle, leaving
    /// `self` empty so its `Drop` is a no-op.
    pub(crate) fn into_unique_inner(mut self) -> Option<ArrayInner> {
        let arc = self.inner.take()?;
        Arc::into_inner(arc)
    }
}

impl Default for FabricArray {
    fn default() -> Self {
        Self::empty()
    }
}

impl Drop for FabricArray {
    fn drop(&mut self) {
        if let Some(arc) = self.inner.take()
            && let Some(inner) = Arc::into_inner(arc)
        {
            drop_array_inner(inner);
        }
    }
}
