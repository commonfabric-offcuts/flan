//! Immutable Flan `message` values (`#.name(arg1, arg2, key: val)`).

use std::sync::Arc;

use flan_util::{MAX_SYMBOL_LENGTH, RuntimeError, Wtf8String};

use crate::record::FabricRecord;
use crate::value::Value;

/// An immutable Flan `message`: a method name (a symbol, up to
/// [`MAX_SYMBOL_LENGTH`] code points), positional arguments, and keyword
/// arguments.
#[derive(Clone, Debug)]
pub struct FabricMessage {
    name: Wtf8String,
    args: Arc<[Value]>,
    keywords: FabricRecord,
}

impl FabricMessage {
    /// Creates a new [`FabricMessage`], validating that `name` fits within
    /// [`MAX_SYMBOL_LENGTH`] code points.
    pub fn new(
        name: Wtf8String,
        args: Vec<Value>,
        keywords: FabricRecord,
    ) -> Result<Self, RuntimeError> {
        if name.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(RuntimeError::new(format!(
                "Symbol too long: {} code points (max {MAX_SYMBOL_LENGTH}).",
                name.code_point_len()
            )));
        }
        Ok(Self {
            name,
            args: Arc::from(args),
            keywords,
        })
    }

    /// Returns the message's method name.
    pub fn name(&self) -> &Wtf8String {
        &self.name
    }

    /// Returns the positional arguments.
    pub fn args(&self) -> &[Value] {
        &self.args
    }

    /// Returns the keyword arguments as a [`FabricRecord`].
    pub fn keywords(&self) -> &FabricRecord {
        &self.keywords
    }

    /// Drains owned child values when this message is uniquely owned (used by
    /// `Value`'s iterative `Drop`).
    pub(crate) fn drain_unique_values(&mut self) -> Vec<Value> {
        let mut out = Vec::new();
        if let Some(slice) = Arc::get_mut(&mut self.args) {
            for slot in slice.iter_mut() {
                out.push(std::mem::replace(slot, Value::Null));
            }
        }
        out.extend(std::mem::take(&mut self.keywords).into_unique_values());
        out
    }
}
