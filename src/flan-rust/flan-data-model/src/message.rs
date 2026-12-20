//! Immutable Flan `message` values (`#.name(arg1, arg2, key: val)`).

use std::sync::Arc;

use flan_util::Wtf8String;

use crate::problem::{MAX_SYMBOL_LENGTH, RuntimeError};
use crate::record::FabricRecord;
use crate::value::{Value, drop_message_inner};

#[derive(Debug)]
pub(crate) struct MessageInner {
    pub(crate) name: Wtf8String,
    pub(crate) args: Arc<Box<[Value]>>,
    pub(crate) keywords: FabricRecord,
}

/// An immutable Flan `message`: a method name (a symbol, up to
/// [`MAX_SYMBOL_LENGTH`] code points), positional arguments, and keyword
/// arguments.
#[derive(Clone, Debug)]
pub struct FabricMessage {
    inner: Option<Arc<MessageInner>>,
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
            return Err(RuntimeError::symbol_too_long());
        }
        Ok(Self {
            inner: Some(Arc::new(MessageInner {
                name,
                args: Arc::new(args.into_boxed_slice()),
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

    /// Returns the positional arguments.
    pub fn args(&self) -> &[Value] {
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

    /// Returns `true` if `self` and `other` share the same positional argument
    /// storage.
    pub(crate) fn args_ptr_eq(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.inner_ref().args, &other.inner_ref().args)
    }

    /// Returns `true` if this handle is the sole owner of its backing storage.
    pub(crate) fn is_unique(&self) -> bool {
        self.inner
            .as_ref()
            .is_some_and(|arc| Arc::strong_count(arc) == 1 && Arc::weak_count(arc) == 0)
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
