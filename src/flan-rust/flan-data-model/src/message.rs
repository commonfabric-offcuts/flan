//! Immutable Flan `message` values (`#.name(arg1, arg2, key: val)`).

use std::sync::Arc;

use flan_util::Wtf8String;
use num_bigint::BigInt;

use crate::array::FabricArray;
use crate::problem::{MAX_SYMBOL_LENGTH, Problem, RuntimeError};
use crate::record::FabricRecord;
use crate::value::drop_message_inner;

#[derive(Debug)]
pub(crate) struct MessageInner {
    pub(crate) name: Wtf8String,
    pub(crate) args: FabricArray,
    pub(crate) keywords: FabricRecord,
}

/// An immutable Flan `message`: a method name (a symbol, up to
/// [`MAX_SYMBOL_LENGTH`] code points), positional arguments (a hole-free
/// [`FabricArray`]), and keyword arguments.
#[derive(Clone, Debug)]
pub struct FabricMessage {
    inner: Option<Arc<MessageInner>>,
}

impl FabricMessage {
    /// Creates a new [`FabricMessage`], validating that `name` fits within
    /// [`MAX_SYMBOL_LENGTH`] code points and that `args` has no holes.
    pub fn new(
        name: Wtf8String,
        args: FabricArray,
        keywords: FabricRecord,
    ) -> Result<Self, RuntimeError> {
        if name.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(RuntimeError::symbol_too_long());
        }
        if args.size() != args.len() {
            let hole = args
                .as_slots()
                .iter()
                .position(Option::is_none)
                .expect("size < len guarantees a hole");
            return Err(RuntimeError::new(Problem::ArgsHaveHole {
                index: BigInt::from(hole),
            }));
        }
        Ok(Self {
            inner: Some(Arc::new(MessageInner {
                name,
                args,
                keywords,
            })),
        })
    }

    fn inner_ref(&self) -> &MessageInner {
        self.inner
            .as_deref()
            .expect("live FabricMessage always holds inner storage")
    }

    /// Returns the message's method name.
    pub fn name(&self) -> &Wtf8String {
        &self.inner_ref().name
    }

    /// Returns the positional arguments as a [`FabricArray`].
    pub fn args(&self) -> &FabricArray {
        &self.inner_ref().args
    }

    /// Returns the keyword arguments as a [`FabricRecord`].
    pub fn keywords(&self) -> &FabricRecord {
        &self.inner_ref().keywords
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
    pub(crate) fn into_unique_inner(mut self) -> Option<MessageInner> {
        let arc = self.inner.take()?;
        Arc::into_inner(arc)
    }
}

impl Drop for FabricMessage {
    fn drop(&mut self) {
        if let Some(arc) = self.inner.take()
            && let Some(inner) = Arc::into_inner(arc)
        {
            drop_message_inner(inner);
        }
    }
}
