//! Immutable Flan `record` values backed by a [`BTreeMap`] keyed by
//! [`FlanStringAtom`].
//!
//! Because [`FlanStringAtom`] orders by Unicode code point, storing entries in a
//! [`BTreeMap`] keeps properties in canonical key order.

use std::collections::BTreeMap;
use std::collections::btree_map;
use std::fmt;
use std::sync::Arc;

use flan_util::{FlanString, FlanStringAtom};

use crate::problem::{MAX_SYMBOL_LENGTH, RuntimeError};
use crate::value::{Value, drop_record_map, fmt_record_debug};

/// An immutable Flan `record`: a map from symbol keys (stored as
/// [`FlanStringAtom`], at most [`MAX_SYMBOL_LENGTH`] code points each) to
/// [`Value`]s, ordered by key code points.
#[derive(Clone)]
pub struct FabricRecord {
    entries: Option<Arc<BTreeMap<FlanStringAtom, Value>>>,
}

impl fmt::Debug for FabricRecord {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt_record_debug(self, f)
    }
}

impl FabricRecord {
    /// Creates an empty record.
    pub fn empty() -> Self {
        Self {
            entries: Some(Arc::new(BTreeMap::new())),
        }
    }

    /// Creates a record from a `BTreeMap`, validating that every key fits
    /// within [`MAX_SYMBOL_LENGTH`] code points.
    pub fn from_map(map: BTreeMap<FlanStringAtom, Value>) -> Result<Self, RuntimeError> {
        for key in map.keys() {
            if key.code_point_len() > MAX_SYMBOL_LENGTH {
                return Err(RuntimeError::symbol_too_long());
            }
        }
        Ok(Self {
            entries: Some(Arc::new(map)),
        })
    }

    /// Copies the record's properties into a map.
    pub fn to_map(&self) -> BTreeMap<FlanStringAtom, Value> {
        self.entries.as_deref().cloned().unwrap_or_default()
    }

    /// Returns the number of properties in the record.
    pub fn len(&self) -> usize {
        self.entries.as_deref().map_or(0, BTreeMap::len)
    }

    /// Returns `true` if the record has no properties.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Looks up a property by its key.
    pub fn get(&self, key: &FlanString) -> Option<&Value> {
        self.entries.as_deref().and_then(|map| map.get(key))
    }

    /// Iterates over `(key, value)` pairs in canonical code-point key order.
    pub fn iter(&self) -> btree_map::Iter<'_, FlanStringAtom, Value> {
        self.btree_iter()
    }

    /// Returns the underlying `BTreeMap` iterator for crate-internal traversal
    /// frames.
    pub(crate) fn btree_iter(&self) -> btree_map::Iter<'_, FlanStringAtom, Value> {
        match self.entries.as_deref() {
            Some(map) => map.iter(),
            None => btree_map::Iter::default(),
        }
    }

    /// Iterates over keys in canonical code-point order.
    pub fn keys(&self) -> impl Iterator<Item = &FlanStringAtom> {
        self.iter().map(|(k, _)| k)
    }

    /// Iterates over values in canonical key order.
    pub fn values(&self) -> impl Iterator<Item = &Value> {
        self.iter().map(|(_, v)| v)
    }

    /// Returns `true` if `self` and `other` share the same underlying storage.
    pub(crate) fn ptr_eq(&self, other: &Self) -> bool {
        match (&self.entries, &other.entries) {
            (Some(a), Some(b)) => Arc::ptr_eq(a, b),
            _ => false,
        }
    }

    /// Moves out the owned map if this is the sole handle, leaving `self`
    /// empty so its `Drop` is a no-op.
    pub(crate) fn into_unique_inner(mut self) -> Option<BTreeMap<FlanStringAtom, Value>> {
        let arc = self.entries.take()?;
        Arc::into_inner(arc)
    }
}

impl Default for FabricRecord {
    fn default() -> Self {
        Self::empty()
    }
}

impl Drop for FabricRecord {
    fn drop(&mut self) {
        if let Some(arc) = self.entries.take()
            && let Some(map) = Arc::into_inner(arc)
        {
            drop_record_map(map);
        }
    }
}
