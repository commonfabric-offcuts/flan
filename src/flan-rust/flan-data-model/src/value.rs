//! Core [`Value`] enum covering all 14 types of the Flan interchange data
//! model, along with data-model equality (`:==:`), total order (`:<=>:`), and
//! intra-type comparisons (`==`, `<=>`).

use std::cmp::Ordering;
use std::collections::{BTreeMap, btree_map};
use std::sync::Arc;

use flan_util::Wtf8String;
use num_bigint::BigInt;

use crate::array::FabricArray;
use crate::message::{FabricMessage, MessageInner};
use crate::pickle::{FabricPickle, PickleInner};
use crate::problem::{MAX_COMPARE_DEPTH, MAX_SYMBOL_LENGTH, Problem, RuntimeError};
use crate::record::FabricRecord;

/// The 14 types of the Flan interchange data model, ordered in the manual's
/// canonical cross-type order (alphabetical by class name).
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Hash)]
pub enum ValueType {
    /// `Array`
    Array,
    /// `Blob`
    Blob,
    /// `Boolean`
    Boolean,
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

/// The numeric payload of a `quant` value: either an `int` or a `float`.
#[derive(Clone, Debug)]
pub enum QuantNumber {
    /// An arbitrary-precision integer value.
    Int(BigInt),
    /// An IEEE 754 binary64 floating-point value.
    Float(f64),
}

impl QuantNumber {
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
#[derive(Clone, Debug)]
pub enum Value {
    /// `null`
    Null,
    /// `undefined`
    Undefined,
    /// `boolean` (`true` or `false`)
    Boolean(bool),
    /// Arbitrary-precision `int`
    Int(BigInt),
    /// IEEE 754 binary64 `float`
    Float(f64),
    /// `string` (WTF-8 code point sequence)
    String(Wtf8String),
    /// `symbol` (WTF-8 code point sequence, at most [`MAX_SYMBOL_LENGTH`] code
    /// points)
    Symbol(Wtf8String),
    /// `blob` (immutable byte sequence)
    Blob(Arc<[u8]>),
    /// `hash` (algorithm tag and payload bytes)
    Hash {
        /// Algorithm tag.
        tag: Wtf8String,
        /// Hash payload bytes.
        payload: Arc<[u8]>,
    },
    /// `quant` (unit symbol and `int` or `float` value)
    Quant {
        /// Unit name.
        unit: Wtf8String,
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
    /// Creates a `Value::Int` from any integer convertible into [`BigInt`].
    pub fn int(n: impl Into<BigInt>) -> Self {
        Self::Int(n.into())
    }

    /// Creates a `Value::String` from a [`Wtf8String`] or `&str`.
    pub fn string(s: impl Into<Wtf8String>) -> Self {
        Self::String(s.into())
    }

    /// Creates a `Value::Symbol`, enforcing [`MAX_SYMBOL_LENGTH`].
    pub fn symbol(s: impl Into<Wtf8String>) -> Result<Self, RuntimeError> {
        let s = s.into();
        if s.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(RuntimeError::symbol_too_long());
        }
        Ok(Self::Symbol(s))
    }

    /// Creates a `Value::Blob` from bytes.
    pub fn blob(bytes: impl Into<Arc<[u8]>>) -> Self {
        Self::Blob(bytes.into())
    }

    /// Creates a `Value::Hash`, enforcing [`MAX_SYMBOL_LENGTH`] on `tag`.
    pub fn hash(
        tag: impl Into<Wtf8String>,
        payload: impl Into<Arc<[u8]>>,
    ) -> Result<Self, RuntimeError> {
        let tag = tag.into();
        if tag.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(RuntimeError::symbol_too_long());
        }
        Ok(Self::Hash {
            tag,
            payload: payload.into(),
        })
    }

    /// Creates a `Value::Quant`, enforcing [`MAX_SYMBOL_LENGTH`] on `unit`.
    pub fn quant(unit: impl Into<Wtf8String>, value: QuantNumber) -> Result<Self, RuntimeError> {
        let unit = unit.into();
        if unit.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(RuntimeError::symbol_too_long());
        }
        Ok(Self::Quant { unit, value })
    }

    /// Creates a `Value::Pickle`, enforcing [`MAX_SYMBOL_LENGTH`] on `tag`.
    pub fn pickle(tag: impl Into<Wtf8String>, payload: Value) -> Result<Self, RuntimeError> {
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

    /// Data-model equality (`:==:`).
    ///
    /// Never fails for values of different types (`false`), treats `nan` as
    /// equal to `nan`, `-0.0` as distinct from `0.0`, treats identical or
    /// shared values as equal at any depth, and enforces the 512-level nesting
    /// limit iteratively without overflowing the call stack.
    pub fn data_equals(&self, other: &Self) -> Result<bool, RuntimeError> {
        data_equals_iter(self, other)
    }

    /// Data-model total order (`:<=>:`).
    ///
    /// Orders values of different types by class name, orders `-0.0` before
    /// `0.0` and `nan` after `+infinity`, treats identical or shared values as
    /// equal at any depth, and enforces the 512-level nesting limit iteratively
    /// without overflowing the call stack.
    pub fn data_compare(&self, other: &Self) -> Result<Ordering, RuntimeError> {
        data_compare_iter(self, other)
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
                    return Err(RuntimeError::new(Problem::ComparedUnitsDiffer {
                        first: u1.clone(),
                        second: u2.clone(),
                    }));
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
                    return Err(RuntimeError::new(Problem::ComparedUnitsDiffer {
                        first: u1.clone(),
                        second: u2.clone(),
                    }));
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
pub fn float_data_equals(a: f64, b: f64) -> bool {
    if a.is_nan() && b.is_nan() {
        return true;
    }
    a.to_bits() == b.to_bits()
}

/// Data-model total order for `f64`: `-infinity < ... < -0.0 < 0.0 < ... <
/// +infinity < nan`.
#[inline]
pub fn float_data_compare(a: f64, b: f64) -> Ordering {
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
        return Err(RuntimeError::new(Problem::ComparedTooDeep {
            max: MAX_COMPARE_DEPTH,
        }));
    }
    Ok(())
}

fn cannot_compare_classes_error(
    first_class_name: &'static str,
    second_class_name: &'static str,
) -> RuntimeError {
    RuntimeError::new(Problem::ComparedClassesDiffer {
        first_class_name,
        second_class_name,
    })
}

// ---------------------------------------------------------------------------
// Iterative drop for container types (without `impl Drop for Value`)
// ---------------------------------------------------------------------------

enum DropWork {
    Array(Box<[Option<Value>]>),
    Record(BTreeMap<Wtf8String, Value>),
    Pickle(PickleInner),
    Message(MessageInner),
}

pub(crate) fn drop_array_slice(mut slice: Box<[Option<Value>]>) {
    let mut stack = Vec::new();
    for slot in slice.iter_mut() {
        if let Some(val) = slot.as_mut() {
            push_unique_container(val, &mut stack);
        }
    }
    drop(slice);
    drain_drop_stack(stack);
}

pub(crate) fn drop_record_map(mut map: BTreeMap<Wtf8String, Value>) {
    let mut stack = Vec::new();
    for val in map.values_mut() {
        push_unique_container(val, &mut stack);
    }
    drop(map);
    drain_drop_stack(stack);
}

pub(crate) fn drop_pickle_inner(mut inner: PickleInner) {
    let mut stack = Vec::new();
    push_unique_container(&mut inner.payload, &mut stack);
    drop(inner);
    drain_drop_stack(stack);
}

pub(crate) fn drop_message_inner(mut inner: MessageInner) {
    let mut stack = Vec::new();
    if let Some(args) = Arc::get_mut(&mut inner.args) {
        for val in args.iter_mut() {
            push_unique_container(val, &mut stack);
        }
    }
    if inner.keywords.is_unique()
        && let Some(map) = std::mem::take(&mut inner.keywords).into_unique_inner()
    {
        stack.push(DropWork::Record(map));
    }
    drop(inner);
    drain_drop_stack(stack);
}

/// If `val` is a uniquely-owned container, detaches its unwrapped backing
/// storage onto `stack` and leaves `Value::Null` in place. Leaf values and
/// shared containers are left untouched and dropped in place without heap
/// queueing.
fn push_unique_container(val: &mut Value, stack: &mut Vec<DropWork>) {
    let is_unique = match val {
        Value::Array(a) => a.is_unique(),
        Value::Record(r) => r.is_unique(),
        Value::Pickle(p) => p.is_unique(),
        Value::Message(m) => m.is_unique(),
        _ => return,
    };
    if !is_unique {
        return;
    }
    let work = match std::mem::replace(val, Value::Null) {
        Value::Array(a) => a.into_unique_inner().map(DropWork::Array),
        Value::Record(r) => r.into_unique_inner().map(DropWork::Record),
        Value::Pickle(p) => p.into_unique_inner().map(DropWork::Pickle),
        Value::Message(m) => m.into_unique_inner().map(DropWork::Message),
        _ => None,
    };
    if let Some(item) = work {
        stack.push(item);
    }
}

fn drain_drop_stack(mut stack: Vec<DropWork>) {
    while let Some(work) = stack.pop() {
        match work {
            DropWork::Array(mut slice) => {
                for slot in slice.iter_mut() {
                    if let Some(val) = slot.as_mut() {
                        push_unique_container(val, &mut stack);
                    }
                }
            }
            DropWork::Record(mut map) => {
                for val in map.values_mut() {
                    push_unique_container(val, &mut stack);
                }
            }
            DropWork::Pickle(mut inner) => {
                push_unique_container(&mut inner.payload, &mut stack);
            }
            DropWork::Message(mut inner) => {
                if let Some(args) = Arc::get_mut(&mut inner.args) {
                    for val in args.iter_mut() {
                        push_unique_container(val, &mut stack);
                    }
                }
                if inner.keywords.is_unique()
                    && let Some(map) = std::mem::take(&mut inner.keywords).into_unique_inner()
                {
                    stack.push(DropWork::Record(map));
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Streaming iterative comparisons (`:==:` and `:<=>:`)
// ---------------------------------------------------------------------------

enum EqFrame<'a> {
    Array {
        a: &'a [Option<Value>],
        b: &'a [Option<Value>],
        index: usize,
        depth: usize,
    },
    Slice {
        a: &'a [Value],
        b: &'a [Value],
        index: usize,
        depth: usize,
    },
    Record {
        a: btree_map::Iter<'a, Wtf8String, Value>,
        b: btree_map::Iter<'a, Wtf8String, Value>,
        depth: usize,
    },
    MessageKeywords {
        a_kw: &'a FabricRecord,
        b_kw: &'a FabricRecord,
        msg_depth: usize,
    },
}

fn data_equals_iter(root_a: &Value, root_b: &Value) -> Result<bool, RuntimeError> {
    let mut frames: Vec<EqFrame<'_>> = Vec::new();
    let mut a = root_a;
    let mut b = root_b;
    let mut depth = 0usize;

    loop {
        if !std::ptr::eq(a, b) {
            match (a, b) {
                (Value::Null, Value::Null) | (Value::Undefined, Value::Undefined) => {}
                (Value::Boolean(x), Value::Boolean(y)) => {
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
                (Value::String(x), Value::String(y)) | (Value::Symbol(x), Value::Symbol(y)) => {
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
                        if x.len() != y.len() {
                            return Ok(false);
                        }
                        frames.push(EqFrame::Array {
                            a: x.as_slots(),
                            b: y.as_slots(),
                            index: 0,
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
                            a: x.iter(),
                            b: y.iter(),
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
                        if !x.args_ptr_eq(y) {
                            let args_depth = msg_depth + 1;
                            check_compare_depth(args_depth)?;
                            if x.args().len() != y.args().len() {
                                return Ok(false);
                            }
                            frames.push(EqFrame::Slice {
                                a: x.args(),
                                b: y.args(),
                                index: 0,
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
                    a: sa,
                    b: sb,
                    index,
                    depth: d,
                } => {
                    while *index < sa.len() {
                        let i = *index;
                        *index += 1;
                        match (&sa[i], &sb[i]) {
                            (None, None) => {}
                            (Some(v1), Some(v2)) => {
                                next_pair = Some((v1, v2, *d));
                                break;
                            }
                            _ => return Ok(false),
                        }
                    }
                    if next_pair.is_some() {
                        break;
                    }
                    frames.pop();
                }
                EqFrame::Slice {
                    a: sa,
                    b: sb,
                    index,
                    depth: d,
                } => {
                    if *index < sa.len() {
                        let i = *index;
                        *index += 1;
                        next_pair = Some((&sa[i], &sb[i], *d));
                        break;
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
                        a: ak.iter(),
                        b: bk.iter(),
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
        a: &'a [Option<Value>],
        b: &'a [Option<Value>],
        index: usize,
        depth: usize,
    },
    Slice {
        a: &'a [Value],
        b: &'a [Value],
        index: usize,
        depth: usize,
    },
    Record {
        a: btree_map::Iter<'a, Wtf8String, Value>,
        b: btree_map::Iter<'a, Wtf8String, Value>,
        depth: usize,
    },
    MessageKeywords {
        a_kw: &'a FabricRecord,
        b_kw: &'a FabricRecord,
        msg_depth: usize,
    },
}

fn data_compare_iter(root_a: &Value, root_b: &Value) -> Result<Ordering, RuntimeError> {
    let mut frames: Vec<CmpFrame<'_>> = Vec::new();
    let mut a = root_a;
    let mut b = root_b;
    let mut depth = 0usize;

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
                (Value::Float(x), Value::Float(y)) => {
                    let ord = float_data_compare(*x, *y);
                    if ord != Ordering::Equal {
                        return Ok(ord);
                    }
                }
                (Value::String(x), Value::String(y)) | (Value::Symbol(x), Value::Symbol(y)) => {
                    let ord = x.cmp(y);
                    if ord != Ordering::Equal {
                        return Ok(ord);
                    }
                }
                (Value::Blob(x), Value::Blob(y)) => {
                    let ord = x.as_ref().cmp(y.as_ref());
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
                            a: x.as_slots(),
                            b: y.as_slots(),
                            index: 0,
                            depth: next,
                        });
                    }
                }
                (Value::Record(x), Value::Record(y)) => {
                    if !x.ptr_eq(y) {
                        let next = depth + 1;
                        check_compare_depth(next)?;
                        frames.push(CmpFrame::Record {
                            a: x.iter(),
                            b: y.iter(),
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
                        if !x.args_ptr_eq(y) {
                            let args_depth = msg_depth + 1;
                            check_compare_depth(args_depth)?;
                            frames.push(CmpFrame::Slice {
                                a: x.args(),
                                b: y.args(),
                                index: 0,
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
                    a: sa,
                    b: sb,
                    index,
                    depth: d,
                } => {
                    let min_len = sa.len().min(sb.len());
                    while *index < min_len {
                        let i = *index;
                        *index += 1;
                        match (&sa[i], &sb[i]) {
                            (None, None) => {}
                            (None, Some(_)) => return Ok(Ordering::Less),
                            (Some(_), None) => return Ok(Ordering::Greater),
                            (Some(v1), Some(v2)) => {
                                next_pair = Some((v1, v2, *d));
                                break;
                            }
                        }
                    }
                    if next_pair.is_some() {
                        break;
                    }
                    let len_ord = sa.len().cmp(&sb.len());
                    if len_ord != Ordering::Equal {
                        return Ok(len_ord);
                    }
                    frames.pop();
                }
                CmpFrame::Slice {
                    a: sa,
                    b: sb,
                    index,
                    depth: d,
                } => {
                    let min_len = sa.len().min(sb.len());
                    if *index < min_len {
                        let i = *index;
                        *index += 1;
                        next_pair = Some((&sa[i], &sb[i], *d));
                        break;
                    }
                    let len_ord = sa.len().cmp(&sb.len());
                    if len_ord != Ordering::Equal {
                        return Ok(len_ord);
                    }
                    frames.pop();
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
                        a: ak.iter(),
                        b: bk.iter(),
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

    use flan_util::Wtf8String;
    use num_bigint::BigInt;

    use super::{IntraCompare, QuantNumber, Value};
    use crate::array::FabricArray;
    use crate::message::FabricMessage;
    use crate::problem::{MAX_COMPARE_DEPTH, MAX_SYMBOL_LENGTH, Problem};
    use crate::record::FabricRecord;

    fn nested_arrays(depth: usize, leaf: Value) -> Value {
        let mut v = leaf;
        for _ in 0..depth {
            v = Value::Array(FabricArray::from_values(vec![v]));
        }
        v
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
                FabricMessage::new(Wtf8String::from("m"), vec![], FabricRecord::empty()).unwrap(),
            ),
            Value::Null,
            Value::pickle("Tag@1", Value::Null).unwrap(),
            Value::quant("m", QuantNumber::Int(BigInt::from(0))).unwrap(),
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
        let arr_nan = Value::Array(FabricArray::from_values(vec![Value::Float(f64::NAN)]));
        assert!(arr_nan.intra_equals(&arr_nan).unwrap());
        let arr_nz = Value::Array(FabricArray::from_values(vec![Value::Float(-0.0)]));
        let arr_pz = Value::Array(FabricArray::from_values(vec![Value::Float(0.0)]));
        assert_eq!(arr_nz.intra_compare(&arr_pz).unwrap(), IntraCompare::Less);
    }

    #[test]
    fn array_holes_and_record_key_order() {
        let hole_arr = Value::Array(FabricArray::from_slots(vec![None, Some(Value::int(1))]));
        let undef_arr = Value::Array(FabricArray::from_values(vec![
            Value::Undefined,
            Value::int(1),
        ]));
        assert!(!hole_arr.data_equals(&undef_arr).unwrap());
        assert_eq!(hole_arr.data_compare(&undef_arr).unwrap(), Ordering::Less);

        let mut map = BTreeMap::new();
        map.insert(Wtf8String::from("b"), Value::int(2));
        map.insert(Wtf8String::from("a"), Value::int(1));
        let rec = FabricRecord::from_map(map).unwrap();
        let keys: Vec<&str> = rec.keys().map(|k| k.as_str().unwrap()).collect();
        assert_eq!(keys, vec!["a", "b"]);
    }

    #[test]
    fn quant_comparisons() {
        let q_f_nz = Value::quant("m", QuantNumber::Float(-0.0)).unwrap();
        let q_f_pz = Value::quant("m", QuantNumber::Float(0.0)).unwrap();
        let q_f_nan = Value::quant("m", QuantNumber::Float(f64::NAN)).unwrap();
        let q_i = Value::quant("m", QuantNumber::Int(BigInt::from(0))).unwrap();
        let q_other_unit = Value::quant("s", QuantNumber::Int(BigInt::from(0))).unwrap();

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

        let wrapped_a = Value::Array(FabricArray::from_values(vec![deep.clone()]));
        let wrapped_b = Value::Array(FabricArray::from_values(vec![deep.clone()]));
        assert!(wrapped_a.data_equals(&wrapped_b).unwrap());
        assert_eq!(wrapped_a.data_compare(&wrapped_b).unwrap(), Ordering::Equal);

        // Two distinct depth-513 trees must fail with `ComparedTooDeep` (ends_run).
        let deep_other = nested_arrays(MAX_COMPARE_DEPTH + 1, Value::int(1));
        let eq_err = deep.data_equals(&deep_other).unwrap_err();
        assert_eq!(
            eq_err.problem(),
            &Problem::ComparedTooDeep {
                max: MAX_COMPARE_DEPTH
            }
        );
        assert!(eq_err.ends_run());
        assert!(deep.data_compare(&deep_other).is_err());

        // Records are compared in canonical key order: `{a: deep, b: 1}` vs
        // `{a: deep_other, b: 2}` visits `a` before `b` and fails on depth.
        let mut r1 = BTreeMap::new();
        r1.insert(Wtf8String::from("a"), deep.clone());
        r1.insert(Wtf8String::from("b"), Value::int(1));
        let mut r2 = BTreeMap::new();
        r2.insert(Wtf8String::from("a"), deep_other.clone());
        r2.insert(Wtf8String::from("b"), Value::int(2));
        let rec1 = Value::Record(FabricRecord::from_map(r1).unwrap());
        let rec2 = Value::Record(FabricRecord::from_map(r2).unwrap());
        assert!(rec1.data_equals(&rec2).is_err());
        assert!(rec1.data_compare(&rec2).is_err());

        // A 0-arg message still counts its argument list as a nesting level:
        // 511 outer arrays + 1 message + 1 args list = 513 -> error.
        let msg_a = Value::message(
            FabricMessage::new(Wtf8String::from("m"), vec![], FabricRecord::empty()).unwrap(),
        );
        let msg_b = Value::message(
            FabricMessage::new(Wtf8String::from("m"), vec![], FabricRecord::empty()).unwrap(),
        );
        let deep_msg_a = nested_arrays(MAX_COMPARE_DEPTH - 1, msg_a);
        let deep_msg_b = nested_arrays(MAX_COMPARE_DEPTH - 1, msg_b);
        assert!(deep_msg_a.data_equals(&deep_msg_b).is_err());
        assert!(deep_msg_a.data_compare(&deep_msg_b).is_err());

        // Moving fields out of `Value` in a match works (no `impl Drop for Value`).
        let moved = match Value::string("ok") {
            Value::String(s) => s,
            _ => unreachable!(),
        };
        assert_eq!(moved.as_str(), Some("ok"));
    }

    #[test]
    fn iterative_container_drop_handles_deep_structures() {
        let deep_arr = nested_arrays(2000, Value::int(0));
        drop(deep_arr);

        let mut deep_pickle = Value::Null;
        for _ in 0..2000 {
            deep_pickle = Value::pickle("P@1", deep_pickle).unwrap();
        }
        drop(deep_pickle);

        let mut deep_rec = Value::Null;
        for _ in 0..2000 {
            let mut m = BTreeMap::new();
            m.insert(Wtf8String::from("k"), deep_rec);
            deep_rec = Value::Record(FabricRecord::from_map(m).unwrap());
        }
        drop(deep_rec);

        let mut deep_msg = Value::Null;
        for _ in 0..2000 {
            deep_msg = Value::message(
                FabricMessage::new(Wtf8String::from("m"), vec![deep_msg], FabricRecord::empty())
                    .unwrap(),
            );
        }
        drop(deep_msg);
    }
}
