//! Immutable Flan `pickle` values (`#Tag@1(payload)`).

use std::sync::Arc;

use flan_util::Wtf8String;

use crate::problem::{MAX_SYMBOL_LENGTH, RuntimeError};
use crate::value::{Value, drop_pickle_inner};

#[derive(Debug)]
pub(crate) struct PickleInner {
    pub(crate) tag: Wtf8String,
    pub(crate) payload: Value,
}

/// An immutable Flan `pickle`: a tag symbol (up to [`MAX_SYMBOL_LENGTH`] code
/// points) paired with a payload [`Value`].
#[derive(Clone, Debug)]
pub struct FabricPickle {
    inner: Option<Arc<PickleInner>>,
}

impl FabricPickle {
    /// Creates a new [`FabricPickle`], validating that `tag` fits within
    /// [`MAX_SYMBOL_LENGTH`] code points.
    pub fn new(tag: impl Into<Wtf8String>, payload: Value) -> Result<Self, RuntimeError> {
        let tag = tag.into();
        if tag.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(RuntimeError::symbol_too_long());
        }
        Ok(Self {
            inner: Some(Arc::new(PickleInner { tag, payload })),
        })
    }

    /// Returns the pickle's tag.
    pub fn tag(&self) -> &Wtf8String {
        &self
            .inner
            .as_deref()
            .expect("live FabricPickle always holds inner storage")
            .tag
    }

    /// Returns the pickle's payload value.
    pub fn payload(&self) -> &Value {
        &self
            .inner
            .as_deref()
            .expect("live FabricPickle always holds inner storage")
            .payload
    }

    /// Returns `true` if `self` and `other` share the same underlying storage.
    pub(crate) fn ptr_eq(&self, other: &Self) -> bool {
        match (&self.inner, &other.inner) {
            (Some(a), Some(b)) => Arc::ptr_eq(a, b),
            _ => false,
        }
    }

    /// Returns `true` if this handle is the sole owner of its backing storage.
    pub(crate) fn is_unique(&self) -> bool {
        self.inner
            .as_ref()
            .is_some_and(|arc| Arc::strong_count(arc) == 1 && Arc::weak_count(arc) == 0)
    }

    /// Moves out the owned payload container if this is the sole handle,
    /// leaving `self` empty so its `Drop` is a no-op.
    pub(crate) fn into_unique_inner(mut self) -> Option<PickleInner> {
        let arc = self.inner.take()?;
        Arc::into_inner(arc)
    }
}

impl Drop for FabricPickle {
    fn drop(&mut self) {
        if let Some(arc) = self.inner.take()
            && let Some(inner) = Arc::into_inner(arc)
        {
            drop_pickle_inner(inner);
        }
    }
}
