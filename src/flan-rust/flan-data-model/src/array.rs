//! Immutable Flan `array` values, supporting holes (`None`).
//!
//! Storage is encapsulated behind [`FabricArray`] so a sparse representation
//! for very long hole runs can replace the flat `Vec<Option<Value>>` without
//! changing callers.

use std::sync::Arc;

use crate::value::Value;

/// An immutable Flan `array`: an ordered sequence of slots, each either a
/// present [`Value`] or a hole (`None`).
#[derive(Clone, Debug)]
pub struct FabricArray {
    elements: Arc<[Option<Value>]>,
}

impl FabricArray {
    /// Creates an empty array.
    pub fn empty() -> Self {
        Self {
            elements: Arc::from([]),
        }
    }

    /// Creates an array from a `Vec<Option<Value>>`, where `None` is a hole.
    pub fn from_slots(slots: Vec<Option<Value>>) -> Self {
        if slots.is_empty() {
            return Self::empty();
        }
        Self {
            elements: Arc::from(slots),
        }
    }

    /// Creates a dense array with no holes from a `Vec<Value>`.
    pub fn from_values(values: Vec<Value>) -> Self {
        if values.is_empty() {
            return Self::empty();
        }
        let slots: Vec<Option<Value>> = values.into_iter().map(Some).collect();
        Self {
            elements: Arc::from(slots),
        }
    }

    /// Returns the array's length, holes included.
    pub fn len(&self) -> usize {
        self.elements.len()
    }

    /// Returns `true` if the array has length 0.
    pub fn is_empty(&self) -> bool {
        self.elements.is_empty()
    }

    /// Returns the number of present (non-hole) elements (`.size` in Flan).
    pub fn present_count(&self) -> usize {
        self.elements.iter().filter(|slot| slot.is_some()).count()
    }

    /// Returns `true` if the array contains at least one hole.
    pub fn has_holes(&self) -> bool {
        self.elements.iter().any(Option::is_none)
    }

    /// Returns the element at `index`, or `None` if `index` is out of bounds
    /// or holds a hole.
    pub fn get(&self, index: usize) -> Option<&Value> {
        self.elements.get(index).and_then(Option::as_ref)
    }

    /// Returns `true` if `index` is within bounds and holds a hole.
    pub fn is_hole(&self, index: usize) -> bool {
        matches!(self.elements.get(index), Some(None))
    }

    /// Iterates over all slots (`Some(&Value)` or `None` for a hole).
    pub fn iter(&self) -> impl Iterator<Item = Option<&Value>> {
        self.elements.iter().map(Option::as_ref)
    }

    /// Returns the underlying slice of slots.
    pub fn as_slots(&self) -> &[Option<Value>] {
        &self.elements
    }

    /// Consumes the array and extracts its owned child values if this is the
    /// sole reference (used by `Value`'s iterative `Drop`).
    pub(crate) fn into_unique_values(self) -> Vec<Value> {
        // `Arc<[T]>` has no `into_inner` into a `Vec`, so we only drain when
        // uniquely owned via `Arc::get_mut`.
        let mut arc = self.elements;
        let Some(slice) = Arc::get_mut(&mut arc) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for slot in slice.iter_mut() {
            if let Some(val) = slot.take() {
                out.push(val);
            }
        }
        out
    }
}

impl Default for FabricArray {
    fn default() -> Self {
        Self::empty()
    }
}
