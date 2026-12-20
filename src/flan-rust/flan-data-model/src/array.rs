//! Immutable Flan `array` values, supporting holes (`None`).

use std::sync::Arc;

use crate::value::{Value, drop_array_slice};

/// An immutable Flan `array`: an ordered sequence of slots, each either a
/// present [`Value`] or a hole (`None`).
#[derive(Clone, Debug)]
pub struct FabricArray {
    elements: Option<Arc<Box<[Option<Value>]>>>,
}

impl FabricArray {
    /// Creates an empty array.
    pub fn empty() -> Self {
        Self {
            elements: Some(Arc::new(Box::from([]))),
        }
    }

    /// Creates an array from a `Vec<Option<Value>>`, where `None` is a hole.
    pub fn from_slots(slots: Vec<Option<Value>>) -> Self {
        if slots.is_empty() {
            return Self::empty();
        }
        Self {
            elements: Some(Arc::new(slots.into_boxed_slice())),
        }
    }

    /// Creates a dense array with no holes from a `Vec<Value>`.
    pub fn from_values(values: Vec<Value>) -> Self {
        if values.is_empty() {
            return Self::empty();
        }
        let slots: Vec<Option<Value>> = values.into_iter().map(Some).collect();
        Self {
            elements: Some(Arc::new(slots.into_boxed_slice())),
        }
    }

    /// Returns the array's length, holes included.
    pub fn len(&self) -> usize {
        self.as_slots().len()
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
        self.elements.as_deref().map_or(&[], |boxed| boxed)
    }

    /// Returns `true` if `self` and `other` share the same underlying storage.
    pub(crate) fn ptr_eq(&self, other: &Self) -> bool {
        match (&self.elements, &other.elements) {
            (Some(a), Some(b)) => Arc::ptr_eq(a, b),
            _ => false,
        }
    }

    /// Returns `true` if this handle is the sole owner of its backing storage.
    pub(crate) fn is_unique(&self) -> bool {
        self.elements
            .as_ref()
            .is_some_and(|arc| Arc::strong_count(arc) == 1 && Arc::weak_count(arc) == 0)
    }

    /// Moves out the owned slice if this is the sole handle, leaving `self`
    /// empty so its `Drop` is a no-op.
    pub(crate) fn into_unique_inner(mut self) -> Option<Box<[Option<Value>]>> {
        let arc = self.elements.take()?;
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
        if let Some(arc) = self.elements.take()
            && let Some(boxed) = Arc::into_inner(arc)
        {
            drop_array_slice(boxed);
        }
    }
}
