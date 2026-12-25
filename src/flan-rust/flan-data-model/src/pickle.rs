//! Immutable Flan `pickle` values (`#Tag@1(payload)`).

use std::fmt;
use std::sync::Arc;

use flan_util::FlanStringAtom;

use crate::problem::{MAX_SYMBOL_LENGTH, RuntimeError};
use crate::value::{Value, drop_pickle_inner, fmt_pickle_debug};

pub(crate) struct PickleInner {
    pub(crate) tag: FlanStringAtom,
    pub(crate) payload: Value,
}

/// An immutable Flan `pickle`: a tag symbol (up to [`MAX_SYMBOL_LENGTH`] code
/// points) paired with a payload [`Value`].
#[derive(Clone)]
pub struct FabricPickle {
    inner: Option<Arc<PickleInner>>,
}

impl fmt::Debug for FabricPickle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt_pickle_debug(self, f)
    }
}

impl FabricPickle {
    /// Creates a new [`FabricPickle`], validating that `tag` fits within
    /// [`MAX_SYMBOL_LENGTH`] code points.
    pub fn new(tag: impl Into<FlanStringAtom>, payload: Value) -> Result<Self, RuntimeError> {
        let tag = tag.into();
        if tag.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(RuntimeError::symbol_too_long());
        }
        Ok(Self {
            inner: Some(Arc::new(PickleInner { tag, payload })),
        })
    }

    /// Returns the pickle's tag.
    pub fn tag(&self) -> &FlanStringAtom {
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
