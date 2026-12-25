//! Immutable Flan `message` values (`#.name(arg1, arg2, key: val)`).

use std::fmt;
use std::sync::{Arc, OnceLock};

use flan_util::FlanStringAtom;
use num_bigint::BigInt;

use crate::array::FabricArray;
use crate::problem::{MAX_SYMBOL_LENGTH, Problem, RuntimeError};
use crate::record::FabricRecord;
use crate::value::{drop_message_inner, fmt_message_debug};

pub(crate) struct MessageInner {
    pub(crate) name: FlanStringAtom,
    pub(crate) args: FabricArray,
    pub(crate) keywords: FabricRecord,
}

/// An immutable Flan `message`: a method name (a symbol, up to
/// [`MAX_SYMBOL_LENGTH`] code points), positional arguments (a hole-free
/// [`FabricArray`]), and keyword arguments.
#[derive(Clone)]
pub struct FabricMessage {
    inner: Option<Arc<MessageInner>>,
}

impl fmt::Debug for FabricMessage {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt_message_debug(self, f)
    }
}

fn shared_no_keywords() -> FabricRecord {
    static NO_KEYWORDS: OnceLock<FabricRecord> = OnceLock::new();
    NO_KEYWORDS.get_or_init(FabricRecord::empty).clone()
}

impl FabricMessage {
    /// Creates a new [`FabricMessage`], validating that `name` fits within
    /// [`MAX_SYMBOL_LENGTH`] code points and that `args` has no holes.
    ///
    /// Every message with no keyword arguments shares a single empty
    /// [`FabricRecord`] instance, matching `FabricMessage.#NO_KEYWORDS` in the
    /// reference implementation.
    pub fn new(
        name: FlanStringAtom,
        args: FabricArray,
        keywords: FabricRecord,
    ) -> Result<Self, RuntimeError> {
        if name.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(RuntimeError::symbol_too_long());
        }
        if let Some(hole) = args.first_hole() {
            return Err(RuntimeError::try_new(Problem::ArgsHaveHole {
                index: BigInt::from(hole),
            })
            .expect("array hole index fits within MAX_INT_BITS"));
        }
        let keywords = if keywords.is_empty() {
            shared_no_keywords()
        } else {
            keywords
        };
        Ok(Self {
            inner: Some(Arc::new(MessageInner {
                name,
                args,
                keywords,
            })),
        })
    }

    /// Creates a new [`FabricMessage`], preserving an explicitly supplied
    /// `keywords` record (even when empty) and sharing the canonical empty
    /// record only when `keywords` is `None`.
    pub fn new_preserving_keywords(
        name: FlanStringAtom,
        args: FabricArray,
        keywords: Option<FabricRecord>,
    ) -> Result<Self, RuntimeError> {
        if name.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(RuntimeError::symbol_too_long());
        }
        if let Some(hole) = args.first_hole() {
            return Err(RuntimeError::try_new(Problem::ArgsHaveHole {
                index: BigInt::from(hole),
            })
            .expect("array hole index fits within MAX_INT_BITS"));
        }
        let keywords = keywords.unwrap_or_else(shared_no_keywords);
        Ok(Self {
            inner: Some(Arc::new(MessageInner {
                name,
                args,
                keywords,
            })),
        })
    }

    /// Returns the shared empty keywords [`FabricRecord`] used when a message
    /// has no keyword arguments.
    pub fn shared_no_keywords() -> FabricRecord {
        shared_no_keywords()
    }

    fn inner_ref(&self) -> &MessageInner {
        self.inner
            .as_deref()
            .expect("live FabricMessage always holds inner storage")
    }

    /// Returns the message's method name.
    pub fn name(&self) -> &FlanStringAtom {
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
