//! Immutable Flan `record` values backed by a [`BTreeMap`] keyed by
//! [`Wtf8String`].
//!
//! Because [`Wtf8String`] orders by raw WTF-8 bytes (which equals Unicode code
//! point order), iterating a [`FabricRecord`] always yields properties in
//! canonical key order, and using `BTreeMap` avoids `HashMap`'s random-state
//! dependency in WASM builds.

use std::collections::BTreeMap;
use std::sync::Arc;

use flan_util::{MAX_SYMBOL_LENGTH, RuntimeError, Wtf8String};

use crate::value::Value;

/// An immutable Flan `record`: a map from symbol keys (stored as
/// [`Wtf8String`], at most [`MAX_SYMBOL_LENGTH`] code points each) to
/// [`Value`]s, ordered by key code points.
#[derive(Clone, Debug)]
pub struct FabricRecord {
    entries: Arc<BTreeMap<Wtf8String, Value>>,
}

impl FabricRecord {
    /// Creates an empty record.
    pub fn empty() -> Self {
        Self {
            entries: Arc::new(BTreeMap::new()),
        }
    }

    /// Creates a record from an already-validated `BTreeMap`.
    ///
    /// Returns an error if any key exceeds [`MAX_SYMBOL_LENGTH`] code points.
    pub fn from_map(map: BTreeMap<Wtf8String, Value>) -> Result<Self, RuntimeError> {
        for key in map.keys() {
            if key.code_point_len() > MAX_SYMBOL_LENGTH {
                return Err(RuntimeError::new(format!(
                    "Symbol too long: {} code points (max {MAX_SYMBOL_LENGTH}).",
                    key.code_point_len()
                )));
            }
        }
        Ok(Self {
            entries: Arc::new(map),
        })
    }

    /// Returns the number of properties in the record.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Returns `true` if the record has no properties.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Looks up a property by [`Wtf8String`] key.
    pub fn get(&self, key: &Wtf8String) -> Option<&Value> {
        self.entries.get(key)
    }

    /// Looks up a property by UTF-8 `&str` key.
    pub fn get_str(&self, key: &str) -> Option<&Value> {
        self.entries.get(&Wtf8String::from(key))
    }

    /// Returns `true` if the record contains `key`.
    pub fn contains_key(&self, key: &Wtf8String) -> bool {
        self.entries.contains_key(key)
    }

    /// Iterates over `(key, value)` pairs in canonical code-point key order.
    pub fn iter(&self) -> impl Iterator<Item = (&Wtf8String, &Value)> {
        self.entries.iter()
    }

    /// Iterates over keys in canonical code-point order.
    pub fn keys(&self) -> impl Iterator<Item = &Wtf8String> {
        self.entries.keys()
    }

    /// Iterates over values in canonical key order.
    pub fn values(&self) -> impl Iterator<Item = &Value> {
        self.entries.values()
    }

    /// Returns a reference to the backing `BTreeMap`.
    pub fn as_map(&self) -> &BTreeMap<Wtf8String, Value> {
        &self.entries
    }

    /// Consumes the record and extracts its owned values if this is the sole
    /// reference (used by `Value`'s iterative `Drop`).
    pub(crate) fn into_unique_values(self) -> Vec<Value> {
        match Arc::into_inner(self.entries) {
            Some(map) => map.into_values().collect(),
            None => Vec::new(),
        }
    }
}

impl Default for FabricRecord {
    fn default() -> Self {
        Self::empty()
    }
}
