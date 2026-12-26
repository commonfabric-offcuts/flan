//! Core [`Value`] enum covering all 15 types of the Flan interchange data
//! model, along with data-model equality (`:==:`), total order (`:<=>:`), and
//! intra-type comparisons (`==`, `<=>`).

use std::cmp::Ordering;
use std::collections::{BTreeMap, btree_map};
use std::fmt;
use std::ops::Deref;
use std::sync::Arc;

use flan_util::tree::{Parts, Tree};
use flan_util::{FlanString, FlanStringAtom};
use num_bigint::BigInt;

use crate::array::{
    ArrayElements, ArrayItem, ArrayPiece, FabricArray, PairElement, pair_element_keys,
};
use crate::blob::FabricBlob;
use crate::form_part::FormPart;
use crate::message::{FabricMessage, MessageInner};
use crate::pickle::{FabricPickle, PickleInner};
use crate::problem::{MAX_COMPARE_DEPTH, MAX_INT_BITS, MAX_SYMBOL_LENGTH, Problem, RuntimeError};
use crate::record::FabricRecord;

/// The 15 types of the Flan interchange data model, ordered in the manual's
/// canonical cross-type order (alphabetical by class name).
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Hash)]
pub enum ValueType {
    /// `Array`
    Array,
    /// `Blob`
    Blob,
    /// `Boolean`
    Boolean,
    /// `Char`
    Char,
    /// `Float`
    Float,
    /// `Hash`
    Hash,
    /// `Int`
    Int,
    /// `Message`
    Message,
    /// `Null`
    Null,
    /// `Pickle`
    Pickle,
    /// `Quant`
    Quant,
    /// `Record`
    Record,
    /// `String`
    String,
    /// `Symbol`
    Symbol,
    /// `Undefined`
    Undefined,
}

impl ValueType {
    /// Returns the Flan class name for this data model type.
    pub const fn class_name(self) -> &'static str {
        match self {
            Self::Array => "Array",
            Self::Blob => "Blob",
            Self::Boolean => "Boolean",
            Self::Char => "Char",
            Self::Float => "Float",
            Self::Hash => "Hash",
            Self::Int => "Int",
            Self::Message => "Message",
            Self::Null => "Null",
            Self::Pickle => "Pickle",
            Self::Quant => "Quant",
            Self::Record => "Record",
            Self::String => "String",
            Self::Symbol => "Symbol",
            Self::Undefined => "Undefined",
        }
    }
}

/// A validated Flan `int` whose magnitude fits within [`MAX_INT_BITS`] bits.
#[derive(Clone, Debug, Eq, PartialEq, Ord, PartialOrd, Hash)]
pub struct FabricInt(BigInt);

impl FabricInt {
    /// Creates a [`FabricInt`], enforcing [`MAX_INT_BITS`] on `n`'s magnitude.
    pub fn new(n: BigInt) -> Result<Self, RuntimeError> {
        if n.bits() > MAX_INT_BITS {
            return Err(RuntimeError::int_too_large());
        }
        Ok(Self(n))
    }

    /// Returns the underlying [`BigInt`].
    pub fn as_bigint(&self) -> &BigInt {
        &self.0
    }

    /// Consumes this integer and returns the underlying [`BigInt`].
    pub fn into_bigint(self) -> BigInt {
        self.0
    }
}

impl Deref for FabricInt {
    type Target = BigInt;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl fmt::Display for FabricInt {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.fmt(f)
    }
}

macro_rules! impl_fabric_int_from_primitive {
    ($($t:ty),* $(,)?) => {
        $(
            impl From<$t> for FabricInt {
                fn from(n: $t) -> Self {
                    Self(BigInt::from(n))
                }
            }
        )*
    };
}

impl_fabric_int_from_primitive!(
    i8, i16, i32, i64, i128, isize, u8, u16, u32, u64, u128, usize
);

/// A validated Flan `symbol` of at most [`MAX_SYMBOL_LENGTH`] Unicode code
/// points.
#[derive(Clone, Debug, Eq, PartialEq, Ord, PartialOrd, Hash)]
pub struct FabricSymbol(FlanStringAtom);

impl FabricSymbol {
    /// Creates a [`FabricSymbol`], enforcing [`MAX_SYMBOL_LENGTH`].
    pub fn new(s: impl Into<FlanStringAtom>) -> Result<Self, RuntimeError> {
        let s = s.into();
        if s.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(RuntimeError::symbol_too_long());
        }
        Ok(Self(s))
    }

    /// Returns the underlying [`FlanStringAtom`].
    pub fn as_atom(&self) -> &FlanStringAtom {
        &self.0
    }

    /// Consumes this symbol and returns the underlying [`FlanStringAtom`].
    pub fn into_atom(self) -> FlanStringAtom {
        self.0
    }
}

impl Deref for FabricSymbol {
    type Target = FlanStringAtom;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

/// A validated Flan `char`: one Unicode code point, any surrogate among them.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Hash)]
pub struct FabricChar(u32);

impl FabricChar {
    /// The greatest code point.
    pub const MAX: u32 = 0x10_ffff;

    /// Creates a [`FabricChar`] of a code point, or returns `None` if `value` isn't one.
    pub const fn new(value: u32) -> Option<Self> {
        if value <= Self::MAX {
            Some(Self(value))
        } else {
            None
        }
    }

    /// Returns the elements of a text, each of its code points in order.
    pub fn all_of(text: &FlanString) -> impl Iterator<Item = Self> {
        text.code_points().map(Self)
    }

    /// Returns the element at an index of a text, or `None` if there is none.
    pub fn at(text: &FlanString, index: usize) -> Option<Self> {
        text.code_point_at(index).map(Self)
    }

    /// Creates a [`FabricChar`] of an integer, or returns `None` if it isn't a code point.
    pub fn from_int(value: &BigInt) -> Option<Self> {
        Self::new(u32::try_from(value).ok()?)
    }

    /// Creates a [`FabricChar`] of the whole of a text, or returns `None` if that isn't one code
    /// point.
    pub fn from_text(text: &FlanString) -> Option<Self> {
        if text.code_point_len() == 1 {
            Self::new(text.code_point_at(0)?)
        } else {
            None
        }
    }

    /// Creates the [`FabricChar`] of what the form `#char(...)` has in its parentheses: an `int`
    /// which is a code point, or a `string` or a `symbol` of just one. Of anything else, returns
    /// the problem which it is.
    pub fn from_content(content: &Value) -> Result<Self, Box<Problem>> {
        let wrong_length = |type_name: &str, length: usize| {
            Box::new(Problem::CharWrongLength {
                type_name: FlanStringAtom::from(type_name),
                length: BigInt::from(length),
            })
        };
        match content {
            Value::Int(n) => Self::from_int(n).ok_or_else(|| {
                Box::new(Problem::CodePointOutOfRange {
                    value: n.as_bigint().clone(),
                })
            }),
            Value::String(s) => {
                Self::from_text(s).ok_or_else(|| wrong_length("string", s.code_point_len()))
            }
            Value::Symbol(s) => {
                Self::from_text(s).ok_or_else(|| wrong_length("symbol", s.code_point_len()))
            }
            other => Err(FormPart::CharContent.wrong_class(other.class_name())),
        }
    }

    /// Returns the code point.
    pub const fn code_point(self) -> u32 {
        self.0
    }

    /// Returns the text of just this code point.
    pub fn to_text(self) -> FlanStringAtom {
        FlanStringAtom::from_code_point(self.0).expect("a `char` is a code point")
    }
}

/// The numeric payload of a `quant` value: either an `int` or a `float`.
#[derive(Clone, Debug)]
pub enum QuantNumber {
    /// A validated arbitrary-precision integer value.
    Int(FabricInt),
    /// An IEEE 754 binary64 floating-point value.
    Float(f64),
}

impl QuantNumber {
    /// Creates a [`QuantNumber::Int`] from a validated [`FabricInt`] or
    /// fixed-width Rust integer.
    pub fn int(n: impl Into<FabricInt>) -> Self {
        Self::Int(n.into())
    }

    /// Creates a [`QuantNumber::Int`], enforcing [`MAX_INT_BITS`].
    pub fn checked_int(n: BigInt) -> Result<Self, RuntimeError> {
        Ok(Self::Int(FabricInt::new(n)?))
    }

    /// Returns the [`ValueType`] of the underlying number (`Float` or `Int`).
    pub const fn value_type(&self) -> ValueType {
        match self {
            Self::Float(_) => ValueType::Float,
            Self::Int(_) => ValueType::Int,
        }
    }

    /// Data-model equality (`nan == nan`, `-0.0 != 0.0`, `int != float`).
    pub fn data_equals(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Int(a), Self::Int(b)) => a == b,
            (Self::Float(a), Self::Float(b)) => float_data_equals(*a, *b),
            _ => false,
        }
    }

    /// Data-model total order (`Float` before `Int`, `-0.0` before `0.0`,
    /// `nan` after `+infinity`).
    pub fn data_compare(&self, other: &Self) -> Ordering {
        match (self, other) {
            (Self::Float(a), Self::Float(b)) => float_data_compare(*a, *b),
            (Self::Int(a), Self::Int(b)) => a.cmp(b),
            (Self::Float(_), Self::Int(_)) => Ordering::Less,
            (Self::Int(_), Self::Float(_)) => Ordering::Greater,
        }
    }
}

/// Quaternary result of an intra-type comparison (`<=>`).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum IntraCompare {
    /// Left is before right (`@"<"`).
    Less,
    /// Left equals right (`@"=="`).
    Equal,
    /// Left is after right (`@">"`).
    Greater,
    /// Values are unordered (for `nan` or a `quant` with `nan`; `void`).
    Unordered,
}

impl From<Ordering> for IntraCompare {
    fn from(ord: Ordering) -> Self {
        match ord {
            Ordering::Less => Self::Less,
            Ordering::Equal => Self::Equal,
            Ordering::Greater => Self::Greater,
        }
    }
}

/// A value of the Flan interchange data model.
#[derive(Clone)]
pub enum Value {
    /// `null`
    Null,
    /// `undefined`
    Undefined,
    /// `boolean` (`true` or `false`)
    Boolean(bool),
    /// Validated `int` (at most [`MAX_INT_BITS`] magnitude bits)
    Int(FabricInt),
    /// IEEE 754 binary64 `float`
    Float(f64),
    /// Validated `char` (one code point)
    Char(FabricChar),
    /// `string` (code point sequence)
    String(FlanString),
    /// Validated `symbol` (at most [`MAX_SYMBOL_LENGTH`] code points)
    Symbol(FabricSymbol),
    /// `blob` (immutable byte sequence)
    Blob(FabricBlob),
    /// `hash` (algorithm tag and payload bytes)
    Hash {
        /// Algorithm tag.
        tag: FabricSymbol,
        /// Hash payload bytes.
        payload: Arc<[u8]>,
    },
    /// `quant` (unit symbol and `int` or `float` value)
    Quant {
        /// Unit name.
        unit: FabricSymbol,
        /// Numeric value.
        value: QuantNumber,
    },
    /// `array` (elements and holes)
    Array(FabricArray),
    /// `record` (code-point-sorted symbol keys to values)
    Record(FabricRecord),
    /// `pickle` (tag symbol and payload value)
    Pickle(FabricPickle),
    /// `message` (method name, positional args, keyword args)
    Message(FabricMessage),
}

impl Value {
    /// Creates a `Value::Int` from a validated [`FabricInt`] or fixed-width
    /// Rust integer.
    pub fn int(n: impl Into<FabricInt>) -> Self {
        Self::Int(n.into())
    }

    /// Creates a `Value::Int`, enforcing [`MAX_INT_BITS`] on the integer's
    /// magnitude.
    pub fn checked_int(n: BigInt) -> Result<Self, RuntimeError> {
        Ok(Self::Int(FabricInt::new(n)?))
    }

    /// Creates a `Value::String` from text of any type.
    pub fn string(s: impl Into<FlanString>) -> Self {
        Self::String(s.into())
    }

    /// Creates a `Value::Symbol`, enforcing [`MAX_SYMBOL_LENGTH`].
    pub fn symbol(s: impl Into<FlanStringAtom>) -> Result<Self, RuntimeError> {
        Ok(Self::Symbol(FabricSymbol::new(s)?))
    }

    /// Creates a `Value::Blob` from bytes.
    pub fn blob(bytes: impl Into<Arc<[u8]>>) -> Self {
        Self::Blob(FabricBlob::new(bytes))
    }

    /// Creates a `Value::Hash`, enforcing [`MAX_SYMBOL_LENGTH`] on `tag`.
    pub fn hash(
        tag: impl Into<FlanStringAtom>,
        payload: impl Into<Arc<[u8]>>,
    ) -> Result<Self, RuntimeError> {
        Ok(Self::Hash {
            tag: FabricSymbol::new(tag)?,
            payload: payload.into(),
        })
    }

    /// Creates a `Value::Quant`, enforcing [`MAX_SYMBOL_LENGTH`] on `unit`.
    pub fn quant(
        unit: impl Into<FlanStringAtom>,
        value: QuantNumber,
    ) -> Result<Self, RuntimeError> {
        Ok(Self::Quant {
            unit: FabricSymbol::new(unit)?,
            value,
        })
    }

    /// Creates a `Value::Pickle`, enforcing [`MAX_SYMBOL_LENGTH`] on `tag`.
    pub fn pickle(tag: impl Into<FlanStringAtom>, payload: Value) -> Result<Self, RuntimeError> {
        Ok(Self::Pickle(FabricPickle::new(tag, payload)?))
    }

    /// Creates a `Value::Message`.
    pub fn message(msg: FabricMessage) -> Self {
        Self::Message(msg)
    }

    /// Returns this value's [`ValueType`].
    pub const fn value_type(&self) -> ValueType {
        match self {
            Self::Array(_) => ValueType::Array,
            Self::Blob(_) => ValueType::Blob,
            Self::Boolean(_) => ValueType::Boolean,
            Self::Char(_) => ValueType::Char,
            Self::Float(_) => ValueType::Float,
            Self::Hash { .. } => ValueType::Hash,
            Self::Int(_) => ValueType::Int,
            Self::Message(_) => ValueType::Message,
            Self::Null => ValueType::Null,
            Self::Pickle(_) => ValueType::Pickle,
            Self::Quant { .. } => ValueType::Quant,
            Self::Record(_) => ValueType::Record,
            Self::String(_) => ValueType::String,
            Self::Symbol(_) => ValueType::Symbol,
            Self::Undefined => ValueType::Undefined,
        }
    }

    /// Returns this value's Flan class name (e.g., `"Int"`, `"Record"`).
    pub const fn class_name(&self) -> &'static str {
        self.value_type().class_name()
    }

    /// Checks that this value is an `array`, or converts to one as the coercion operator does it
    /// (`x as Array`), or returns the problem which converting it would be.
    pub fn check_converts_to_array(&self) -> Result<(), Box<Problem>> {
        match self {
            Self::Array(_) | Self::Blob(_) | Self::Record(_) | Self::String(_) => Ok(()),
            _ => Err(self.not_convertible("Array")),
        }
    }

    /// Checks that this value is a `record`, or converts to one as the coercion operator does it
    /// (`x as Record`), or returns the problem which converting it would be.
    pub fn check_converts_to_record(&self) -> Result<(), Box<Problem>> {
        match self {
            Self::Record(_) => Ok(()),
            Self::Array(array) => pair_element_keys(array.items().map(|item| match item {
                ArrayItem::Value { value, .. } => Ok(PairElement::of(value)),
                ArrayItem::Holes { index, .. } => Err(index),
            }))
            .map(drop),
            _ => Err(self.not_convertible("Record")),
        }
    }

    fn not_convertible(&self, to_class_name: &str) -> Box<Problem> {
        Box::new(Problem::NotConvertible {
            class_name: FlanStringAtom::from(self.class_name()),
            to_class_name: FlanStringAtom::from(to_class_name),
        })
    }

    /// Returns `true` if `self` and `other` have the exact same value identity
    /// without traversing container contents.
    ///
    /// Used by identity-preserving `.map()` implementations so returning an
    /// element unchanged reuses the original container handle (avoiding
    /// unnecessary copies and never performing a structural comparison that
    /// could fail with `ComparedTooDeep`).
    pub fn same_identity(&self, other: &Self) -> bool {
        match self {
            Self::Null => matches!(other, Self::Null),
            Self::Undefined => matches!(other, Self::Undefined),
            Self::Boolean(x) => matches!(other, Self::Boolean(y) if x == y),
            Self::Char(x) => matches!(other, Self::Char(y) if x == y),
            Self::Int(x) => matches!(other, Self::Int(y) if x == y),
            Self::Float(x) => matches!(other, Self::Float(y) if float_data_equals(*x, *y)),
            Self::String(x) => matches!(other, Self::String(y) if x == y),
            Self::Symbol(x) => matches!(other, Self::Symbol(y) if x == y),
            Self::Blob(x) => matches!(other, Self::Blob(y) if x.ptr_eq(y)),
            Self::Hash {
                tag: t1,
                payload: p1,
            } => matches!(
                other,
                Self::Hash {
                    tag: t2,
                    payload: p2,
                } if t1 == t2 && Arc::ptr_eq(p1, p2)
            ),
            Self::Quant {
                unit: u1,
                value: v1,
            } => matches!(
                other,
                Self::Quant {
                    unit: u2,
                    value: v2,
                } if u1 == u2 && v1.data_equals(v2)
            ),
            Self::Array(x) => matches!(other, Self::Array(y) if x.ptr_eq(y)),
            Self::Record(x) => matches!(other, Self::Record(y) if x.ptr_eq(y)),
            Self::Pickle(x) => matches!(other, Self::Pickle(y) if x.ptr_eq(y)),
            Self::Message(x) => matches!(other, Self::Message(y) if x.ptr_eq(y)),
        }
    }

    /// Data-model equality (`:==:`).
    ///
    /// Never fails for values of different types (`false`), treats `nan` as
    /// equal to `nan`, `-0.0` as distinct from `0.0`, treats identical or
    /// shared values as equal at any depth, and enforces the 512-level nesting
    /// limit iteratively without overflowing the call stack.
    pub fn data_equals(&self, other: &Self) -> Result<bool, RuntimeError> {
        data_equals_iter(self, other, 0)
    }

    /// Data-model equality starting at an existing nesting `depth` (used when
    /// comparing pure data subtrees nested inside runtime containers).
    pub fn data_equals_from_depth(&self, other: &Self, depth: usize) -> Result<bool, RuntimeError> {
        data_equals_iter(self, other, depth)
    }

    /// Data-model total order (`:<=>:`).
    ///
    /// Orders values of different types by class name, orders `-0.0` before
    /// `0.0` and `nan` after `+infinity`, treats identical or shared values as
    /// equal at any depth, and enforces the 512-level nesting limit iteratively
    /// without overflowing the call stack.
    pub fn data_compare(&self, other: &Self) -> Result<Ordering, RuntimeError> {
        data_compare_iter(self, other, 0)
    }

    /// Data-model total order starting at an existing nesting `depth` (used
    /// when comparing pure data subtrees nested inside runtime containers).
    pub fn data_compare_from_depth(
        &self,
        other: &Self,
        depth: usize,
    ) -> Result<Ordering, RuntimeError> {
        data_compare_iter(self, other, depth)
    }

    /// Intra-type equality (`==`).
    ///
    /// Returns a [`RuntimeError`] if `self` and `other` have different types
    /// (or for `quant`, different units or mismatched `int`/`float` payload).
    /// Uses IEEE 754 semantics for top-level `float` and float `quant` values,
    /// and data-model equality for container elements.
    pub fn intra_equals(&self, other: &Self) -> Result<bool, RuntimeError> {
        if self.value_type() != other.value_type() {
            return Err(cannot_compare_classes_error(
                self.class_name(),
                other.class_name(),
            ));
        }
        match (self, other) {
            (Self::Float(a), Self::Float(b)) => Ok(*a == *b),
            (
                Self::Quant {
                    unit: u1,
                    value: v1,
                },
                Self::Quant {
                    unit: u2,
                    value: v2,
                },
            ) => {
                if u1 != u2 {
                    return Err(RuntimeError::try_new(Problem::ComparedUnitsDiffer {
                        first: u1.as_atom().clone(),
                        second: u2.as_atom().clone(),
                    })
                    .expect("validated quant units fit within MAX_SYMBOL_LENGTH"));
                }
                match (v1, v2) {
                    (QuantNumber::Int(a), QuantNumber::Int(b)) => Ok(a == b),
                    (QuantNumber::Float(a), QuantNumber::Float(b)) => Ok(*a == *b),
                    (a, b) => Err(cannot_compare_classes_error(
                        a.value_type().class_name(),
                        b.value_type().class_name(),
                    )),
                }
            }
            _ => self.data_equals(other),
        }
    }

    /// Intra-type quaternary comparison (`<=>`).
    ///
    /// Returns [`IntraCompare::Unordered`] for IEEE 754 `nan` comparisons on
    /// top-level `float` and float `quant` values; returns a [`RuntimeError`]
    /// on mismatched types or mismatched `quant` units/number types.
    pub fn intra_compare(&self, other: &Self) -> Result<IntraCompare, RuntimeError> {
        if self.value_type() != other.value_type() {
            return Err(cannot_compare_classes_error(
                self.class_name(),
                other.class_name(),
            ));
        }
        match (self, other) {
            (Self::Float(a), Self::Float(b)) => Ok(float_intra_compare(*a, *b)),
            (
                Self::Quant {
                    unit: u1,
                    value: v1,
                },
                Self::Quant {
                    unit: u2,
                    value: v2,
                },
            ) => {
                if u1 != u2 {
                    return Err(RuntimeError::try_new(Problem::ComparedUnitsDiffer {
                        first: u1.as_atom().clone(),
                        second: u2.as_atom().clone(),
                    })
                    .expect("validated quant units fit within MAX_SYMBOL_LENGTH"));
                }
                match (v1, v2) {
                    (QuantNumber::Int(a), QuantNumber::Int(b)) => Ok(a.cmp(b).into()),
                    (QuantNumber::Float(a), QuantNumber::Float(b)) => {
                        Ok(float_intra_compare(*a, *b))
                    }
                    (a, b) => Err(cannot_compare_classes_error(
                        a.value_type().class_name(),
                        b.value_type().class_name(),
                    )),
                }
            }
            _ => Ok(self.data_compare(other)?.into()),
        }
    }
}

/// Data-model equality for `f64`: `nan == nan`, `-0.0 != 0.0`.
#[inline]
fn float_data_equals(a: f64, b: f64) -> bool {
    if a.is_nan() && b.is_nan() {
        return true;
    }
    a.to_bits() == b.to_bits()
}

/// Data-model total order for `f64`: `-infinity < ... < -0.0 < 0.0 < ... <
/// +infinity < nan`.
#[inline]
fn float_data_compare(a: f64, b: f64) -> Ordering {
    if float_data_equals(a, b) {
        return Ordering::Equal;
    }
    if a.is_nan() {
        return Ordering::Greater;
    }
    if b.is_nan() {
        return Ordering::Less;
    }
    if a < b {
        Ordering::Less
    } else if a > b {
        Ordering::Greater
    } else if a.is_sign_negative() {
        Ordering::Less
    } else {
        Ordering::Greater
    }
}

/// Intra-type IEEE 754 comparison for `f64`.
#[inline]
fn float_intra_compare(a: f64, b: f64) -> IntraCompare {
    if a < b {
        IntraCompare::Less
    } else if a > b {
        IntraCompare::Greater
    } else if a == b {
        IntraCompare::Equal
    } else {
        IntraCompare::Unordered
    }
}

fn check_compare_depth(depth: usize) -> Result<(), RuntimeError> {
    if depth > MAX_COMPARE_DEPTH {
        return Err(RuntimeError::try_new(Problem::ComparedTooDeep {
            max: BigInt::from(MAX_COMPARE_DEPTH),
        })
        .expect("MAX_COMPARE_DEPTH fits within MAX_INT_BITS"));
    }
    Ok(())
}

fn cannot_compare_classes_error(
    first_class_name: &'static str,
    second_class_name: &'static str,
) -> RuntimeError {
    RuntimeError::try_new(Problem::ComparedClassesDiffer {
        first_class_name: FlanStringAtom::from(first_class_name),
        second_class_name: FlanStringAtom::from(second_class_name),
    })
    .expect("built-in class names fit within MAX_SYMBOL_LENGTH")
}

// ---------------------------------------------------------------------------
// Iterative `Debug` formatting for values and containers
// ---------------------------------------------------------------------------

enum DebugTask<'a> {
    Str(&'static str),
    Value(&'a Value),
    ArrayItems {
        iter: crate::array::ArrayItems<'a>,
        first: bool,
    },
    RecordEntries {
        iter: btree_map::Iter<'a, FlanStringAtom, Value>,
        first: bool,
    },
    Array(&'a FabricArray),
    Record(&'a FabricRecord),
    Pickle(&'a FabricPickle),
    Message(&'a FabricMessage),
}

fn run_debug_tasks(mut stack: Vec<DebugTask<'_>>, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    while let Some(task) = stack.pop() {
        match task {
            DebugTask::Str(s) => f.write_str(s)?,
            DebugTask::Value(v) => match v {
                Value::Null => f.write_str("Null")?,
                Value::Undefined => f.write_str("Undefined")?,
                Value::Boolean(b) => write!(f, "Boolean({b:?})")?,
                Value::Char(c) => write!(f, "Char({c:?})")?,
                Value::Int(n) => write!(f, "Int({n:?})")?,
                Value::Float(x) => write!(f, "Float({x:?})")?,
                Value::String(s) => write!(f, "String({s:?})")?,
                Value::Symbol(s) => write!(f, "Symbol({s:?})")?,
                Value::Blob(b) => write!(f, "Blob({b:?})")?,
                Value::Hash { tag, payload } => {
                    write!(f, "Hash {{ tag: {tag:?}, payload: {payload:?} }}")?;
                }
                Value::Quant { unit, value } => {
                    write!(f, "Quant {{ unit: {unit:?}, value: {value:?} }}")?;
                }
                Value::Array(a) => {
                    f.write_str("Array(")?;
                    stack.push(DebugTask::Str(")"));
                    stack.push(DebugTask::Array(a));
                }
                Value::Record(r) => {
                    f.write_str("Record(")?;
                    stack.push(DebugTask::Str(")"));
                    stack.push(DebugTask::Record(r));
                }
                Value::Pickle(p) => {
                    f.write_str("Pickle(")?;
                    stack.push(DebugTask::Str(")"));
                    stack.push(DebugTask::Pickle(p));
                }
                Value::Message(m) => {
                    f.write_str("Message(")?;
                    stack.push(DebugTask::Str(")"));
                    stack.push(DebugTask::Message(m));
                }
            },
            DebugTask::Array(a) => {
                f.write_str("FabricArray([")?;
                stack.push(DebugTask::Str("])"));
                stack.push(DebugTask::ArrayItems {
                    iter: a.items(),
                    first: true,
                });
            }
            DebugTask::ArrayItems { mut iter, first } => {
                if let Some(item) = iter.next() {
                    if !first {
                        f.write_str(", ")?;
                    }
                    match item {
                        crate::array::ArrayItem::Value { value, .. } => {
                            stack.push(DebugTask::ArrayItems { iter, first: false });
                            stack.push(DebugTask::Value(value));
                        }
                        crate::array::ArrayItem::Holes { count, .. } => {
                            if count == 1 {
                                f.write_str("hole")?;
                            } else {
                                write!(f, "hole * {count}")?;
                            }
                            stack.push(DebugTask::ArrayItems { iter, first: false });
                        }
                    }
                }
            }
            DebugTask::Record(r) => {
                f.write_str("FabricRecord({")?;
                stack.push(DebugTask::Str("})"));
                stack.push(DebugTask::RecordEntries {
                    iter: r.btree_iter(),
                    first: true,
                });
            }
            DebugTask::RecordEntries { mut iter, first } => {
                if let Some((k, v)) = iter.next() {
                    if !first {
                        f.write_str(", ")?;
                    }
                    write!(f, "{k:?}: ")?;
                    stack.push(DebugTask::RecordEntries { iter, first: false });
                    stack.push(DebugTask::Value(v));
                }
            }
            DebugTask::Pickle(p) => {
                write!(f, "FabricPickle {{ tag: {:?}, payload: ", p.tag())?;
                stack.push(DebugTask::Str(" }"));
                stack.push(DebugTask::Value(p.payload()));
            }
            DebugTask::Message(m) => {
                write!(f, "FabricMessage {{ name: {:?}, args: ", m.name())?;
                stack.push(DebugTask::Str(" }"));
                stack.push(DebugTask::Record(m.keywords()));
                stack.push(DebugTask::Str(", keywords: "));
                stack.push(DebugTask::Array(m.args()));
            }
        }
    }
    Ok(())
}

impl fmt::Debug for Value {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_debug_tasks(vec![DebugTask::Value(self)], f)
    }
}

pub(crate) fn fmt_array_debug(a: &FabricArray, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    run_debug_tasks(vec![DebugTask::Array(a)], f)
}

pub(crate) fn fmt_record_debug(r: &FabricRecord, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    run_debug_tasks(vec![DebugTask::Record(r)], f)
}

pub(crate) fn fmt_pickle_debug(p: &FabricPickle, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    run_debug_tasks(vec![DebugTask::Pickle(p)], f)
}

pub(crate) fn fmt_message_debug(m: &FabricMessage, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    run_debug_tasks(vec![DebugTask::Message(m)], f)
}

// ---------------------------------------------------------------------------
// Cursor-based iterative drop for container types
// ---------------------------------------------------------------------------

enum DropFrame {
    /// A run of an array's elements, of which those from `index` on are left.
    Elements { values: Box<[Value]>, index: usize },
    /// Parts of an array which are left, the first of them last.
    ArrayParts(Vec<Tree<ArrayPiece>>),
    Record {
        iter: btree_map::IntoIter<FlanStringAtom, Value>,
    },
    Message {
        args: Option<FabricArray>,
        keywords: Option<FabricRecord>,
    },
}

/// Returns whether a value holds others, and so has to be dropped by a frame.
fn is_container(value: &Value) -> bool {
    matches!(
        value,
        Value::Array(_) | Value::Record(_) | Value::Pickle(_) | Value::Message(_)
    )
}

/// Returns the frame which drops what an array is made of, or drops it and returns
/// `None` if there is no container in it.
fn array_drop_frame(parts: Parts<ArrayPiece>) -> Option<DropFrame> {
    match parts {
        Parts::Leaf(ArrayPiece::Elements(values)) => values
            .iter()
            .any(is_container)
            .then_some(DropFrame::Elements { values, index: 0 }),
        Parts::Leaf(ArrayPiece::Holes(_)) => None,
        Parts::Pair(left, right) => Some(DropFrame::ArrayParts(vec![right, left])),
    }
}

pub(crate) fn drop_array_parts(parts: Parts<ArrayPiece>) {
    if let Some(frame) = array_drop_frame(parts) {
        drain_drop_stack(vec![frame]);
    }
}

pub(crate) fn drop_record_map(map: BTreeMap<FlanStringAtom, Value>) {
    drain_drop_stack(vec![DropFrame::Record {
        iter: map.into_iter(),
    }]);
}

pub(crate) fn drop_pickle_inner(inner: PickleInner) {
    if let Some(frame) = take_unique_frame(inner.payload) {
        drain_drop_stack(vec![frame]);
    }
}

pub(crate) fn drop_message_inner(inner: MessageInner) {
    drain_drop_stack(vec![DropFrame::Message {
        args: Some(inner.args),
        keywords: Some(inner.keywords),
    }]);
}

/// Unwraps a uniquely-owned container into a [`DropFrame`], peeling chains of
/// uniquely-owned `Pickle`s in place. Leaves and shared containers are dropped
/// directly without pushing onto the drop stack.
fn take_unique_frame(mut val: Value) -> Option<DropFrame> {
    loop {
        match val {
            Value::Array(a) => {
                return a.into_unique_inner().and_then(array_drop_frame);
            }
            Value::Record(r) => {
                return r.into_unique_inner().map(|map| DropFrame::Record {
                    iter: map.into_iter(),
                });
            }
            Value::Pickle(p) => {
                if let Some(inner) = p.into_unique_inner() {
                    val = inner.payload;
                    continue;
                }
                return None;
            }
            Value::Message(m) => {
                return m.into_unique_inner().map(|inner| DropFrame::Message {
                    args: Some(inner.args),
                    keywords: Some(inner.keywords),
                });
            }
            _ => return None,
        }
    }
}

fn drain_drop_stack(mut stack: Vec<DropFrame>) {
    while let Some(frame) = stack.last_mut() {
        let next_frame = match frame {
            DropFrame::Elements { values, index } => {
                let mut child = None;
                while child.is_none()
                    && let Some(at) = values[*index..].iter().position(is_container)
                {
                    let val = std::mem::replace(&mut values[*index + at], Value::Null);
                    *index += at + 1;
                    child = take_unique_frame(val);
                }
                child
            }
            DropFrame::ArrayParts(trees) => {
                let mut child = None;
                while child.is_none()
                    && let Some(tree) = trees.pop()
                {
                    match tree.into_unique() {
                        Some(Parts::Pair(left, right)) => trees.extend([right, left]),
                        Some(leaf) => child = array_drop_frame(leaf),
                        None => {}
                    }
                }
                child
            }
            DropFrame::Record { iter } => {
                let mut child = None;
                for (_key, val) in iter.by_ref() {
                    if let Some(next) = take_unique_frame(val) {
                        child = Some(next);
                        break;
                    }
                }
                child
            }
            DropFrame::Message { args, keywords } => {
                if let Some(a) = args.take() {
                    if let Some(frame) = a.into_unique_inner().and_then(array_drop_frame) {
                        Some(frame)
                    } else {
                        continue;
                    }
                } else if let Some(k) = keywords.take() {
                    if let Some(map) = k.into_unique_inner() {
                        Some(DropFrame::Record {
                            iter: map.into_iter(),
                        })
                    } else {
                        continue;
                    }
                } else {
                    None
                }
            }
        };

        if let Some(next) = next_frame {
            stack.push(next);
        } else {
            stack.pop();
        }
    }
}

// ---------------------------------------------------------------------------
// Streaming iterative comparisons (`:==:` and `:<=>:`)
// ---------------------------------------------------------------------------

enum EqFrame<'a> {
    Array {
        /// The elements which are left of each.
        a: ArrayElements<'a>,
        b: ArrayElements<'a>,
        /// All of the second, to look in where its next element isn't at the index of
        /// the first's.
        whole_b: &'a FabricArray,
        depth: usize,
    },
    Record {
        a: btree_map::Iter<'a, FlanStringAtom, Value>,
        b: btree_map::Iter<'a, FlanStringAtom, Value>,
        depth: usize,
    },
    MessageKeywords {
        a_kw: &'a FabricRecord,
        b_kw: &'a FabricRecord,
        msg_depth: usize,
    },
}

fn data_equals_iter(
    root_a: &Value,
    root_b: &Value,
    initial_depth: usize,
) -> Result<bool, RuntimeError> {
    let mut frames: Vec<EqFrame<'_>> = Vec::new();
    let mut a = root_a;
    let mut b = root_b;
    let mut depth = initial_depth;

    loop {
        if !std::ptr::eq(a, b) {
            match (a, b) {
                (Value::Null, Value::Null) | (Value::Undefined, Value::Undefined) => {}
                (Value::Boolean(x), Value::Boolean(y)) => {
                    if x != y {
                        return Ok(false);
                    }
                }
                (Value::Char(x), Value::Char(y)) => {
                    if x != y {
                        return Ok(false);
                    }
                }
                (Value::Int(x), Value::Int(y)) => {
                    if x != y {
                        return Ok(false);
                    }
                }
                (Value::Float(x), Value::Float(y)) => {
                    if !float_data_equals(*x, *y) {
                        return Ok(false);
                    }
                }
                (Value::String(x), Value::String(y)) => {
                    if x != y {
                        return Ok(false);
                    }
                }
                (Value::Symbol(x), Value::Symbol(y)) => {
                    if x != y {
                        return Ok(false);
                    }
                }
                (Value::Blob(x), Value::Blob(y)) => {
                    if x != y {
                        return Ok(false);
                    }
                }
                (
                    Value::Hash {
                        tag: t1,
                        payload: p1,
                    },
                    Value::Hash {
                        tag: t2,
                        payload: p2,
                    },
                ) => {
                    if t1 != t2 || p1 != p2 {
                        return Ok(false);
                    }
                }
                (
                    Value::Quant {
                        unit: u1,
                        value: v1,
                    },
                    Value::Quant {
                        unit: u2,
                        value: v2,
                    },
                ) => {
                    if u1 != u2 || !v1.data_equals(v2) {
                        return Ok(false);
                    }
                }
                (Value::Array(x), Value::Array(y)) => {
                    if !x.ptr_eq(y) {
                        let next = depth + 1;
                        check_compare_depth(next)?;
                        if x.len() != y.len() || x.size() != y.size() {
                            return Ok(false);
                        }
                        frames.push(EqFrame::Array {
                            a: x.elements(),
                            b: y.elements(),
                            whole_b: y,
                            depth: next,
                        });
                    }
                }
                (Value::Record(x), Value::Record(y)) => {
                    if !x.ptr_eq(y) {
                        let next = depth + 1;
                        check_compare_depth(next)?;
                        if x.len() != y.len() {
                            return Ok(false);
                        }
                        frames.push(EqFrame::Record {
                            a: x.btree_iter(),
                            b: y.btree_iter(),
                            depth: next,
                        });
                    }
                }
                (Value::Pickle(x), Value::Pickle(y)) => {
                    if !x.ptr_eq(y) {
                        let next = depth + 1;
                        check_compare_depth(next)?;
                        if x.tag() != y.tag() {
                            return Ok(false);
                        }
                        a = x.payload();
                        b = y.payload();
                        depth = next;
                        continue;
                    }
                }
                (Value::Message(x), Value::Message(y)) => {
                    if !x.ptr_eq(y) {
                        let msg_depth = depth + 1;
                        check_compare_depth(msg_depth)?;
                        if x.name() != y.name() {
                            return Ok(false);
                        }
                        frames.push(EqFrame::MessageKeywords {
                            a_kw: x.keywords(),
                            b_kw: y.keywords(),
                            msg_depth,
                        });
                        if !x.args().ptr_eq(y.args()) {
                            let args_depth = msg_depth + 1;
                            check_compare_depth(args_depth)?;
                            if x.args().len() != y.args().len() {
                                return Ok(false);
                            }
                            frames.push(EqFrame::Array {
                                a: x.args().elements(),
                                b: y.args().elements(),
                                whole_b: y.args(),
                                depth: args_depth,
                            });
                        }
                    }
                }
                _ => return Ok(false),
            }
        }

        // Advance to the next pending pair in the active container frame.
        let mut next_pair = None;
        while let Some(frame) = frames.last_mut() {
            match frame {
                EqFrame::Array {
                    a: left_a,
                    b: left_b,
                    whole_b,
                    depth: d,
                } => {
                    // Walk the present elements only. Equal `len` and `size`
                    // guarantee that every hole matches if every present element
                    // of one has an equal element at the same index in the other.
                    left_a.skip_shared(left_b);
                    if let Some((idx, v1)) = left_a.next() {
                        let v2 = match left_b.next() {
                            Some((i, v2)) if i == idx => Some(v2),
                            _ => whole_b.get(idx),
                        };
                        match v2 {
                            Some(v2) => {
                                next_pair = Some((v1, v2, *d));
                                break;
                            }
                            None => return Ok(false),
                        }
                    }
                    frames.pop();
                }
                EqFrame::Record {
                    a: ia,
                    b: ib,
                    depth: d,
                } => {
                    if let (Some((k1, v1)), Some((k2, v2))) = (ia.next(), ib.next()) {
                        if k1 != k2 {
                            return Ok(false);
                        }
                        next_pair = Some((v1, v2, *d));
                        break;
                    }
                    frames.pop();
                }
                EqFrame::MessageKeywords {
                    a_kw,
                    b_kw,
                    msg_depth,
                } => {
                    let (ak, bk, md) = (*a_kw, *b_kw, *msg_depth);
                    frames.pop();
                    if ak.ptr_eq(bk) {
                        continue;
                    }
                    let kw_depth = md + 1;
                    check_compare_depth(kw_depth)?;
                    if ak.len() != bk.len() {
                        return Ok(false);
                    }
                    frames.push(EqFrame::Record {
                        a: ak.btree_iter(),
                        b: bk.btree_iter(),
                        depth: kw_depth,
                    });
                }
            }
        }

        match next_pair {
            Some((na, nb, nd)) => {
                a = na;
                b = nb;
                depth = nd;
            }
            None => return Ok(true),
        }
    }
}

enum CmpFrame<'a> {
    Array {
        /// The elements which are left of each, and its length.
        a: (ArrayElements<'a>, usize),
        b: (ArrayElements<'a>, usize),
        depth: usize,
    },
    Record {
        a: btree_map::Iter<'a, FlanStringAtom, Value>,
        b: btree_map::Iter<'a, FlanStringAtom, Value>,
        depth: usize,
    },
    MessageKeywords {
        a_kw: &'a FabricRecord,
        b_kw: &'a FabricRecord,
        msg_depth: usize,
    },
}

fn data_compare_iter(
    root_a: &Value,
    root_b: &Value,
    initial_depth: usize,
) -> Result<Ordering, RuntimeError> {
    let mut frames: Vec<CmpFrame<'_>> = Vec::new();
    let mut a = root_a;
    let mut b = root_b;
    let mut depth = initial_depth;

    loop {
        if !std::ptr::eq(a, b) {
            let type_ord = a.value_type().cmp(&b.value_type());
            if type_ord != Ordering::Equal {
                return Ok(type_ord);
            }

            match (a, b) {
                (Value::Null, Value::Null) | (Value::Undefined, Value::Undefined) => {}
                (Value::Boolean(x), Value::Boolean(y)) => {
                    let ord = x.cmp(y);
                    if ord != Ordering::Equal {
                        return Ok(ord);
                    }
                }
                (Value::Int(x), Value::Int(y)) => {
                    let ord = x.cmp(y);
                    if ord != Ordering::Equal {
                        return Ok(ord);
                    }
                }
                (Value::Char(x), Value::Char(y)) => {
                    let ord = x.cmp(y);
                    if ord != Ordering::Equal {
                        return Ok(ord);
                    }
                }
                (Value::Float(x), Value::Float(y)) => {
                    let ord = float_data_compare(*x, *y);
                    if ord != Ordering::Equal {
                        return Ok(ord);
                    }
                }
                (Value::String(x), Value::String(y)) => {
                    let ord = x.cmp(y);
                    if ord != Ordering::Equal {
                        return Ok(ord);
                    }
                }
                (Value::Symbol(x), Value::Symbol(y)) => {
                    let ord = x.cmp(y);
                    if ord != Ordering::Equal {
                        return Ok(ord);
                    }
                }
                (Value::Blob(x), Value::Blob(y)) => {
                    let ord = x.cmp(y);
                    if ord != Ordering::Equal {
                        return Ok(ord);
                    }
                }
                (
                    Value::Hash {
                        tag: t1,
                        payload: p1,
                    },
                    Value::Hash {
                        tag: t2,
                        payload: p2,
                    },
                ) => {
                    let ord = t1.cmp(t2).then_with(|| p1.as_ref().cmp(p2.as_ref()));
                    if ord != Ordering::Equal {
                        return Ok(ord);
                    }
                }
                (
                    Value::Quant {
                        unit: u1,
                        value: v1,
                    },
                    Value::Quant {
                        unit: u2,
                        value: v2,
                    },
                ) => {
                    let ord = u1.cmp(u2).then_with(|| v1.data_compare(v2));
                    if ord != Ordering::Equal {
                        return Ok(ord);
                    }
                }
                (Value::Array(x), Value::Array(y)) => {
                    if !x.ptr_eq(y) {
                        let next = depth + 1;
                        check_compare_depth(next)?;
                        frames.push(CmpFrame::Array {
                            a: (x.elements(), x.len()),
                            b: (y.elements(), y.len()),
                            depth: next,
                        });
                    }
                }
                (Value::Record(x), Value::Record(y)) => {
                    if !x.ptr_eq(y) {
                        let next = depth + 1;
                        check_compare_depth(next)?;
                        frames.push(CmpFrame::Record {
                            a: x.btree_iter(),
                            b: y.btree_iter(),
                            depth: next,
                        });
                    }
                }
                (Value::Pickle(x), Value::Pickle(y)) => {
                    if !x.ptr_eq(y) {
                        let next = depth + 1;
                        check_compare_depth(next)?;
                        let tag_ord = x.tag().cmp(y.tag());
                        if tag_ord != Ordering::Equal {
                            return Ok(tag_ord);
                        }
                        a = x.payload();
                        b = y.payload();
                        depth = next;
                        continue;
                    }
                }
                (Value::Message(x), Value::Message(y)) => {
                    if !x.ptr_eq(y) {
                        let msg_depth = depth + 1;
                        check_compare_depth(msg_depth)?;
                        let name_ord = x.name().cmp(y.name());
                        if name_ord != Ordering::Equal {
                            return Ok(name_ord);
                        }
                        frames.push(CmpFrame::MessageKeywords {
                            a_kw: x.keywords(),
                            b_kw: y.keywords(),
                            msg_depth,
                        });
                        if !x.args().ptr_eq(y.args()) {
                            let args_depth = msg_depth + 1;
                            check_compare_depth(args_depth)?;
                            frames.push(CmpFrame::Array {
                                a: (x.args().elements(), x.args().len()),
                                b: (y.args().elements(), y.args().len()),
                                depth: args_depth,
                            });
                        }
                    }
                }
                _ => unreachable!("same ValueType already checked"),
            }
        }

        // Advance to the next pending pair in the active container frame.
        let mut next_pair = None;
        while let Some(frame) = frames.last_mut() {
            match frame {
                CmpFrame::Array {
                    a: (left_a, a_len),
                    b: (left_b, b_len),
                    depth: d,
                } => {
                    let min_len = *a_len.min(b_len);
                    left_a.skip_shared(left_b);
                    let next_a = left_a.next().filter(|(i, _)| *i < min_len);
                    let next_b = left_b.next().filter(|(i, _)| *i < min_len);
                    match (next_a, next_b) {
                        (Some((ia, va)), Some((ib, vb))) => match ia.cmp(&ib) {
                            Ordering::Equal => {
                                next_pair = Some((va, vb, *d));
                                break;
                            }
                            // `ia < ib` means that one has an element where the other
                            // has a hole, and a hole orders before any value.
                            Ordering::Less => return Ok(Ordering::Greater),
                            Ordering::Greater => return Ok(Ordering::Less),
                        },
                        (Some(_), None) => return Ok(Ordering::Greater),
                        (None, Some(_)) => return Ok(Ordering::Less),
                        (None, None) => {
                            let len_ord = a_len.cmp(&b_len);
                            if len_ord != Ordering::Equal {
                                return Ok(len_ord);
                            }
                            frames.pop();
                        }
                    }
                }
                CmpFrame::Record {
                    a: ia,
                    b: ib,
                    depth: d,
                } => match (ia.next(), ib.next()) {
                    (Some((k1, v1)), Some((k2, v2))) => {
                        let key_ord = k1.cmp(k2);
                        if key_ord != Ordering::Equal {
                            return Ok(key_ord);
                        }
                        next_pair = Some((v1, v2, *d));
                        break;
                    }
                    (None, Some(_)) => return Ok(Ordering::Less),
                    (Some(_), None) => return Ok(Ordering::Greater),
                    (None, None) => {
                        frames.pop();
                    }
                },
                CmpFrame::MessageKeywords {
                    a_kw,
                    b_kw,
                    msg_depth,
                } => {
                    let (ak, bk, md) = (*a_kw, *b_kw, *msg_depth);
                    frames.pop();
                    if ak.ptr_eq(bk) {
                        continue;
                    }
                    let kw_depth = md + 1;
                    check_compare_depth(kw_depth)?;
                    frames.push(CmpFrame::Record {
                        a: ak.btree_iter(),
                        b: bk.btree_iter(),
                        depth: kw_depth,
                    });
                }
            }
        }

        match next_pair {
            Some((na, nb, nd)) => {
                a = na;
                b = nb;
                depth = nd;
            }
            None => return Ok(Ordering::Equal),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cmp::Ordering;
    use std::collections::BTreeMap;

    use flan_util::FlanStringAtom;
    use num_bigint::BigInt;

    use super::{FabricChar, IntraCompare, QuantNumber, Value};
    use crate::array::{ArrayItem, FabricArray, FabricArrayBuilder};
    use crate::message::FabricMessage;
    use crate::problem::{MAX_ARRAY_LENGTH, MAX_COMPARE_DEPTH, MAX_INT_BITS, MAX_SYMBOL_LENGTH};
    use crate::record::FabricRecord;

    fn nested_arrays(depth: usize, leaf: Value) -> Value {
        let mut v = leaf;
        for _ in 0..depth {
            v = Value::Array(FabricArray::from_values(vec![v]).unwrap());
        }
        v
    }

    #[test]
    fn a_value_is_at_most_40_bytes() {
        assert!(size_of::<Value>() <= 40, "{}", size_of::<Value>());
    }

    #[test]
    fn arrays_with_holes_in_other_places_are_not_equal() {
        let one = Some(Value::int(1));
        let slots = [
            vec![one.clone(), None],
            vec![None, one.clone()],
            vec![one.clone(), None, one.clone(), None],
            vec![one.clone(), None, None, one.clone()],
            vec![None, one.clone(), one, None],
        ];
        let arrays = slots.map(|slots| Value::Array(FabricArray::from_slots(slots).unwrap()));
        for (i, a) in arrays.iter().enumerate() {
            for (j, b) in arrays.iter().enumerate() {
                assert_eq!(a.data_equals(b).unwrap(), i == j, "{a:?} and {b:?}");
            }
        }
    }

    #[test]
    fn compares_arrays_which_share_storage() {
        // Each is as another but for one slot, or for its end.
        let whole = FabricArray::from_values((0..200).map(Value::int)).unwrap();
        let slot = |n: Option<i32>| FabricArray::from_slots(vec![n.map(Value::int)]).unwrap();
        let mut arrays = vec![whole.clone(), whole.slice(0, 199), whole.slice(0, 64)];
        for i in [0, 1, 31, 32, 100, 199] {
            for n in [None, Some(-1), Some(1000)] {
                arrays.push(whole.with_slots(i, &slot(n)).unwrap());
            }
        }

        // The same, with nothing shared.
        let slots_of = |array: &FabricArray| -> Vec<Option<Value>> {
            (0..array.len()).map(|i| array.get(i).cloned()).collect()
        };
        for (i, a) in arrays.iter().enumerate() {
            for (j, b) in arrays.iter().enumerate() {
                let apart = Value::Array(FabricArray::from_slots(slots_of(b)).unwrap());
                let (a, b) = (Value::Array(a.clone()), Value::Array(b.clone()));
                assert_eq!(a.data_equals(&b).unwrap(), i == j);
                assert_eq!(a.data_equals(&apart).unwrap(), i == j);
                let order = a.data_compare(&b).unwrap();
                assert_eq!(order, a.data_compare(&apart).unwrap());
                assert_eq!(order, b.data_compare(&a).unwrap().reverse());
                assert_eq!(order == Ordering::Equal, i == j);
            }
        }
    }

    #[test]
    fn cross_type_order_matches_manual() {
        let samples = vec![
            Value::Array(FabricArray::empty()),
            Value::blob(vec![]),
            Value::Boolean(false),
            Value::Float(0.0),
            Value::hash("fid1", vec![]).unwrap(),
            Value::int(0),
            Value::message(
                FabricMessage::new(
                    FlanStringAtom::from("m"),
                    FabricArray::empty(),
                    FabricRecord::empty(),
                )
                .unwrap(),
            ),
            Value::Null,
            Value::pickle("Tag@1", Value::Null).unwrap(),
            Value::quant("m", QuantNumber::int(0)).unwrap(),
            Value::Record(FabricRecord::empty()),
            Value::string(""),
            Value::symbol("a").unwrap(),
            Value::Undefined,
        ];

        for i in 0..samples.len() {
            assert_eq!(
                samples[i].data_compare(&samples[i]).unwrap(),
                Ordering::Equal
            );
            assert!(samples[i].data_equals(&samples[i]).unwrap());
            for j in (i + 1)..samples.len() {
                assert_eq!(
                    samples[i].data_compare(&samples[j]).unwrap(),
                    Ordering::Less,
                    "{} should be before {}",
                    samples[i].class_name(),
                    samples[j].class_name()
                );
                assert_eq!(
                    samples[j].data_compare(&samples[i]).unwrap(),
                    Ordering::Greater
                );
                assert!(!samples[i].data_equals(&samples[j]).unwrap());
                assert!(samples[i].intra_equals(&samples[j]).is_err());
                assert!(samples[i].intra_compare(&samples[j]).is_err());
            }
        }
    }

    #[test]
    fn float_data_vs_intra_comparisons() {
        let neg_zero = Value::Float(-0.0);
        let pos_zero = Value::Float(0.0);
        let nan = Value::Float(f64::NAN);
        let inf = Value::Float(f64::INFINITY);
        let neg_inf = Value::Float(f64::NEG_INFINITY);

        // Data-model equality and total order.
        assert!(!neg_zero.data_equals(&pos_zero).unwrap());
        assert_eq!(neg_zero.data_compare(&pos_zero).unwrap(), Ordering::Less);
        assert!(nan.data_equals(&nan).unwrap());
        assert_eq!(inf.data_compare(&nan).unwrap(), Ordering::Less);
        assert_eq!(neg_inf.data_compare(&neg_zero).unwrap(), Ordering::Less);

        // Intra-type IEEE 754 comparisons (even when compared with self).
        assert!(neg_zero.intra_equals(&pos_zero).unwrap());
        assert_eq!(
            neg_zero.intra_compare(&pos_zero).unwrap(),
            IntraCompare::Equal
        );
        assert!(!nan.intra_equals(&nan).unwrap());
        assert_eq!(nan.intra_compare(&nan).unwrap(), IntraCompare::Unordered);
        assert_eq!(
            nan.intra_compare(&pos_zero).unwrap(),
            IntraCompare::Unordered
        );

        // Inside containers, intra-type falls back to data-model semantics.
        let arr_nan = Value::Array(FabricArray::from_values(vec![Value::Float(f64::NAN)]).unwrap());
        assert!(arr_nan.intra_equals(&arr_nan).unwrap());
        let arr_nz = Value::Array(FabricArray::from_values(vec![Value::Float(-0.0)]).unwrap());
        let arr_pz = Value::Array(FabricArray::from_values(vec![Value::Float(0.0)]).unwrap());
        assert_eq!(arr_nz.intra_compare(&arr_pz).unwrap(), IntraCompare::Less);
    }

    #[test]
    fn array_holes_and_record_key_order() {
        let hole_arr =
            Value::Array(FabricArray::from_slots(vec![None, Some(Value::int(1))]).unwrap());
        let undef_arr =
            Value::Array(FabricArray::from_values(vec![Value::Undefined, Value::int(1)]).unwrap());
        assert!(!hole_arr.data_equals(&undef_arr).unwrap());
        assert_eq!(hole_arr.data_compare(&undef_arr).unwrap(), Ordering::Less);

        let mut map = BTreeMap::new();
        map.insert(FlanStringAtom::from("b"), Value::int(2));
        map.insert(FlanStringAtom::from("a"), Value::int(1));
        let rec = FabricRecord::from_map(map).unwrap();
        let keys: Vec<&str> = rec.keys().map(|k| k.as_ascii().unwrap()).collect();
        assert_eq!(keys, vec!["a", "b"]);
    }

    #[test]
    fn a_char_is_one_code_point() {
        for cp in [0, 0x61, 0xd83d, 0xde00, 0xffff, 0x1f600, FabricChar::MAX] {
            let c = FabricChar::new(cp).unwrap();
            assert_eq!(c.code_point(), cp);
            assert_eq!(FabricChar::from_int(&BigInt::from(cp)), Some(c));
            assert_eq!(FabricChar::from_text(&c.to_text()), Some(c));
        }

        assert_eq!(FabricChar::new(FabricChar::MAX + 1), None);
        assert_eq!(FabricChar::from_int(&BigInt::from(-1)), None);
        assert_eq!(FabricChar::from_int(&(BigInt::from(1) << 70)), None);
        for cps in [vec![], vec![0x61, 0x62], vec![0xd83d, 0xde00]] {
            let text = FlanStringAtom::from_code_points(cps).unwrap();
            assert_eq!(FabricChar::from_text(&text), None);
        }
    }

    #[test]
    fn char_comparisons() {
        let char_of = |cp| Value::Char(FabricChar::new(cp).unwrap());

        assert!(char_of(0x61).data_equals(&char_of(0x61)).unwrap());
        assert!(!char_of(0x61).data_equals(&Value::string("a")).unwrap());
        assert!(!char_of(0x61).data_equals(&Value::int(0x61)).unwrap());
        assert!(char_of(0x61).intra_equals(&Value::string("a")).is_err());
        assert_eq!(
            char_of(0xffff).intra_compare(&char_of(0x10000)).unwrap(),
            IntraCompare::Less
        );
        // By the classes' names: `Boolean`, `Char`, `Float`.
        assert_eq!(
            Value::Boolean(true).data_compare(&char_of(0)).unwrap(),
            Ordering::Less
        );
        assert_eq!(
            char_of(0x10ffff).data_compare(&Value::Float(0.0)).unwrap(),
            Ordering::Less
        );
    }

    #[test]
    fn quant_comparisons() {
        let q_f_nz = Value::quant("m", QuantNumber::Float(-0.0)).unwrap();
        let q_f_pz = Value::quant("m", QuantNumber::Float(0.0)).unwrap();
        let q_f_nan = Value::quant("m", QuantNumber::Float(f64::NAN)).unwrap();
        let q_i = Value::quant("m", QuantNumber::int(0)).unwrap();
        let q_other_unit = Value::quant("s", QuantNumber::int(0)).unwrap();

        assert!(!q_f_nz.data_equals(&q_f_pz).unwrap());
        assert!(q_f_nz.intra_equals(&q_f_pz).unwrap());
        assert!(!q_f_nan.intra_equals(&q_f_nan).unwrap());
        assert_eq!(
            q_f_nan.intra_compare(&q_f_pz).unwrap(),
            IntraCompare::Unordered
        );
        assert_eq!(q_f_pz.data_compare(&q_i).unwrap(), Ordering::Less);
        assert!(q_f_pz.intra_compare(&q_i).is_err());
        assert!(q_i.intra_compare(&q_other_unit).is_err());
    }

    #[test]
    fn enforces_symbol_limit_nesting_limit_and_self_comparison() {
        assert!(Value::symbol("a".repeat(MAX_SYMBOL_LENGTH)).is_ok());
        assert!(Value::symbol("a".repeat(MAX_SYMBOL_LENGTH + 1)).is_err());

        // Depth 512 succeeds for distinct trees.
        let at_limit_a = nested_arrays(MAX_COMPARE_DEPTH, Value::int(1));
        let at_limit_b = nested_arrays(MAX_COMPARE_DEPTH, Value::int(1));
        assert!(at_limit_a.data_equals(&at_limit_b).unwrap());
        assert_eq!(
            at_limit_a.data_compare(&at_limit_b).unwrap(),
            Ordering::Equal
        );

        // Depth 513 compared with itself (or shared via Arc) must NOT error.
        let deep = nested_arrays(MAX_COMPARE_DEPTH + 1, Value::int(1));
        assert!(deep.data_equals(&deep).unwrap());
        assert_eq!(deep.data_compare(&deep).unwrap(), Ordering::Equal);
        assert!(deep.intra_equals(&deep).unwrap());
        assert_eq!(deep.intra_compare(&deep).unwrap(), IntraCompare::Equal);

        let wrapped_a = Value::Array(FabricArray::from_values(vec![deep.clone()]).unwrap());
        let wrapped_b = Value::Array(FabricArray::from_values(vec![deep.clone()]).unwrap());
        assert!(wrapped_a.data_equals(&wrapped_b).unwrap());
        assert_eq!(wrapped_a.data_compare(&wrapped_b).unwrap(), Ordering::Equal);

        // Two distinct depth-513 trees must fail with `ComparedTooDeep` (ends_run).
        let deep_other = nested_arrays(MAX_COMPARE_DEPTH + 1, Value::int(1));
        let eq_err = deep.data_equals(&deep_other).unwrap_err();
        assert_eq!(
            eq_err.problem().tag().as_ascii(),
            Some("core.problem.ComparedTooDeep@1")
        );
        assert!(eq_err.ends_run());
        assert!(deep.data_compare(&deep_other).is_err());

        // Array `:==:` checks length and non-hole element count (`size`) first,
        // then walks left's present elements, skipping left's holes.
        // `[deep, hole] :==: [deep', 1]` has different sizes -> `false`, no error.
        let arr_size_a =
            Value::Array(FabricArray::from_slots(vec![Some(deep.clone()), None]).unwrap());
        let arr_size_b = Value::Array(
            FabricArray::from_slots(vec![Some(deep_other.clone()), Some(Value::int(1))]).unwrap(),
        );
        assert!(!arr_size_a.data_equals(&arr_size_b).unwrap());

        // `[hole, deep, 1] :==: [1, deep', hole]` has matching len & size (3, 2);
        // index 0 is skipped (hole on left), so index 1 hits `ComparedTooDeep`.
        let arr_hole_a = Value::Array(
            FabricArray::from_slots(vec![None, Some(deep.clone()), Some(Value::int(1))]).unwrap(),
        );
        let arr_hole_b = Value::Array(
            FabricArray::from_slots(vec![Some(Value::int(1)), Some(deep_other.clone()), None])
                .unwrap(),
        );
        assert!(arr_hole_a.data_equals(&arr_hole_b).is_err());

        // Records are compared in canonical key order: `{a: deep, b: 1}` vs
        // `{a: deep_other, b: 2}` visits `a` before `b` and fails on depth.
        let mut r1 = BTreeMap::new();
        r1.insert(FlanStringAtom::from("a"), deep.clone());
        r1.insert(FlanStringAtom::from("b"), Value::int(1));
        let mut r2 = BTreeMap::new();
        r2.insert(FlanStringAtom::from("a"), deep_other.clone());
        r2.insert(FlanStringAtom::from("b"), Value::int(2));
        let rec1 = Value::Record(FabricRecord::from_map(r1).unwrap());
        let rec2 = Value::Record(FabricRecord::from_map(r2).unwrap());
        assert!(rec1.data_equals(&rec2).is_err());
        assert!(rec1.data_compare(&rec2).is_err());

        // A 0-arg message still counts its argument list as a nesting level:
        // 511 outer arrays + 1 message + 1 args list = 513 -> error.
        let msg_a = Value::message(
            FabricMessage::new(
                FlanStringAtom::from("m"),
                FabricArray::empty(),
                FabricRecord::empty(),
            )
            .unwrap(),
        );
        let msg_b = Value::message(
            FabricMessage::new(
                FlanStringAtom::from("m"),
                FabricArray::empty(),
                FabricRecord::empty(),
            )
            .unwrap(),
        );
        let deep_msg_a = nested_arrays(MAX_COMPARE_DEPTH - 1, msg_a);
        let deep_msg_b = nested_arrays(MAX_COMPARE_DEPTH - 1, msg_b);
        assert!(deep_msg_a.data_equals(&deep_msg_b).is_err());
        assert!(deep_msg_a.data_compare(&deep_msg_b).is_err());

        // `FabricMessage::args` returns the stored `FabricArray` directly, so
        // `m.args :==: m.args` (and messages sharing the same `FabricArray`)
        // short-circuit past the nesting limit.
        let shared_args = FabricArray::from_values(vec![deep.clone()]).unwrap();
        let m1 = FabricMessage::new(
            FlanStringAtom::from("m"),
            shared_args.clone(),
            FabricRecord::empty(),
        )
        .unwrap();
        let m2 = FabricMessage::new(
            FlanStringAtom::from("m"),
            shared_args,
            FabricRecord::empty(),
        )
        .unwrap();
        let args_a = Value::Array(m1.args().clone());
        let args_b = Value::Array(m1.args().clone());
        assert!(args_a.data_equals(&args_b).unwrap());
        assert!(Value::message(m1).data_equals(&Value::message(m2)).unwrap());

        // Messages with no keywords share a single empty `FabricRecord`, so
        // two `#.m(a)` messages sharing `a` inside 511 outer arrays short-
        // circuit both `args` and `keywords` past the nesting limit.
        let shared_short_args = FabricArray::from_values(vec![Value::int(1)]).unwrap();
        let shared_msg_a = Value::message(
            FabricMessage::new(
                FlanStringAtom::from("m"),
                shared_short_args.clone(),
                FabricRecord::empty(),
            )
            .unwrap(),
        );
        let shared_msg_b = Value::message(
            FabricMessage::new(
                FlanStringAtom::from("m"),
                shared_short_args,
                FabricRecord::empty(),
            )
            .unwrap(),
        );
        let wrapped_msg_a = nested_arrays(MAX_COMPARE_DEPTH - 1, shared_msg_a);
        let wrapped_msg_b = nested_arrays(MAX_COMPARE_DEPTH - 1, shared_msg_b);
        assert!(wrapped_msg_a.data_equals(&wrapped_msg_b).unwrap());
        assert_eq!(
            wrapped_msg_a.data_compare(&wrapped_msg_b).unwrap(),
            Ordering::Equal
        );

        // `FabricMessage::new` rejects argument arrays containing holes.
        let with_hole = FabricArray::from_slots(vec![Some(Value::int(1)), None]).unwrap();
        let hole_err =
            FabricMessage::new(FlanStringAtom::from("m"), with_hole, FabricRecord::empty())
                .unwrap_err();
        assert_eq!(
            hole_err.problem().tag().as_ascii(),
            Some("core.problem.ArgsHaveHole@1")
        );
    }

    #[test]
    fn iterative_container_drop_handles_deep_structures() {
        let deep_arr = nested_arrays(1_000_000, Value::int(0));
        drop(deep_arr);

        let mut deep_pickle = Value::Null;
        for _ in 0..1_000_000 {
            deep_pickle = Value::pickle("P@1", deep_pickle).unwrap();
        }
        drop(deep_pickle);

        let mut deep_rec = Value::Null;
        for _ in 0..1_000_000 {
            let mut m = BTreeMap::new();
            m.insert(FlanStringAtom::from("k"), deep_rec);
            deep_rec = Value::Record(FabricRecord::from_map(m).unwrap());
        }
        drop(deep_rec);

        let mut deep_msg = Value::Null;
        for _ in 0..1_000_000 {
            deep_msg = Value::message(
                FabricMessage::new(
                    FlanStringAtom::from("m"),
                    FabricArray::from_values(vec![deep_msg]).unwrap(),
                    FabricRecord::empty(),
                )
                .unwrap(),
            );
        }
        drop(deep_msg);
    }

    #[test]
    fn iterative_debug_handles_million_deep_values_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let mut v = Value::Null;
                for _ in 0..1_000_000 {
                    v = Value::Array(FabricArray::from_values(vec![v]).unwrap());
                }
                let formatted = format!("{v:?}");
                assert!(formatted.starts_with("Array(FabricArray([Array("));
                assert!(formatted.contains("Null]))"));
                assert!(formatted.ends_with("]))]))"));
                drop(v);
            })
            .unwrap();
        handle.join().unwrap();
    }

    #[test]
    fn sparse_hole_runs_and_array_and_int_limits() {
        // An array of `2^32 - 1` holes uses O(1) time and memory.
        let mut max_holes = FabricArrayBuilder::new();
        max_holes.push_holes(MAX_ARRAY_LENGTH as u64).unwrap();
        let max_arr = max_holes.build();
        assert_eq!(max_arr.len(), MAX_ARRAY_LENGTH);
        assert_eq!(max_arr.size(), 0);
        assert_eq!(max_arr.first_hole(), Some(0));
        let items: Vec<_> = max_arr.items().collect();
        assert_eq!(items.len(), 1);
        assert!(matches!(
            items[0],
            ArrayItem::Holes {
                index: 0,
                count
            } if count == MAX_ARRAY_LENGTH
        ));

        // Exceeding `2^32 - 1` returns `ArrayTooLong` (`ends_run == true`).
        let mut too_long = FabricArrayBuilder::new();
        let err = too_long
            .push_holes(MAX_ARRAY_LENGTH as u64 + 1)
            .unwrap_err();
        assert!(err.ends_run());
        assert_eq!(
            err.message().as_ref().and_then(FlanStringAtom::as_ascii),
            Some("Array too long: more than 4294967295 elements.")
        );

        // Comparing sparse arrays with billion-hole runs settles in O(1).
        let mut b1 = FabricArrayBuilder::new();
        b1.push_holes(1_000_000_000).unwrap();
        b1.push_value(Value::int(1)).unwrap();
        let mut b2 = FabricArrayBuilder::new();
        b2.push_holes(1_000_000_000).unwrap();
        b2.push_value(Value::int(2)).unwrap();
        let mut b3 = FabricArrayBuilder::new();
        b3.push_holes(999_999_999).unwrap();
        b3.push_value(Value::int(1)).unwrap();
        b3.push_holes(1).unwrap();

        let v1 = Value::Array(b1.build());
        let v2 = Value::Array(b2.build());
        let v3 = Value::Array(b3.build());
        let vmax = Value::Array(max_arr);

        assert!(v1.data_equals(&v1.clone()).unwrap());
        assert!(!v1.data_equals(&v2).unwrap());
        assert_eq!(v1.data_compare(&v2).unwrap(), Ordering::Less);
        // At index 999_999_999, `v1` has a hole and `v3` has `1` -> `v1 < v3`.
        assert_eq!(v1.data_compare(&v3).unwrap(), Ordering::Less);
        assert_eq!(vmax.data_compare(&v1).unwrap(), Ordering::Less);

        // `Value::checked_int` enforces `MAX_INT_BITS` (524,288 bits).
        let at_limit = (BigInt::from(1u8) << MAX_INT_BITS) - 1u8;
        let neg_at_limit = -&at_limit;
        assert!(Value::checked_int(at_limit).is_ok());
        assert!(Value::checked_int(neg_at_limit).is_ok());

        let over_limit = BigInt::from(1u8) << MAX_INT_BITS;
        let err = Value::checked_int(over_limit.clone()).unwrap_err();
        assert!(err.ends_run());
        assert_eq!(
            err.message().as_ref().and_then(FlanStringAtom::as_ascii),
            Some("`int` too large: more than 524288 bits.")
        );
        assert!(Value::checked_int(-over_limit).is_err());
    }
}
