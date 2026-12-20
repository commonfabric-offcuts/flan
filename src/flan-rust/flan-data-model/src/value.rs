//! Core [`Value`] enum covering all 14 types of the Flan interchange data
//! model, along with data-model equality (`:==:`), total order (`:<=>:`), and
//! intra-type comparisons (`==`, `<=>`).

use std::cmp::Ordering;
use std::sync::Arc;

use flan_util::{FormatLimits, MAX_SYMBOL_LENGTH, RuntimeError, Wtf8String};
use num_bigint::BigInt;

use crate::array::FabricArray;
use crate::message::FabricMessage;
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
    /// Values are unordered (for `nan` or a `quant` with `nan`; `@"?"`).
    Unordered,
}

impl IntraCompare {
    /// Returns the Flan symbol string for this ordering (`"<"`, `"=="`, `">"`,
    /// or `"?"`).
    pub const fn as_symbol_str(self) -> &'static str {
        match self {
            Self::Less => "<",
            Self::Equal => "==",
            Self::Greater => ">",
            Self::Unordered => "?",
        }
    }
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
    Pickle {
        /// Pickle tag.
        tag: Wtf8String,
        /// Payload value.
        payload: Arc<Value>,
    },
    /// `message` (method name, positional args, keyword args)
    Message(Arc<FabricMessage>),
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
            return Err(symbol_too_long_error(s.code_point_len()));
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
            return Err(symbol_too_long_error(tag.code_point_len()));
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
            return Err(symbol_too_long_error(unit.code_point_len()));
        }
        Ok(Self::Quant { unit, value })
    }

    /// Creates a `Value::Pickle`, enforcing [`MAX_SYMBOL_LENGTH`] on `tag`.
    pub fn pickle(tag: impl Into<Wtf8String>, payload: Value) -> Result<Self, RuntimeError> {
        let tag = tag.into();
        if tag.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(symbol_too_long_error(tag.code_point_len()));
        }
        Ok(Self::Pickle {
            tag,
            payload: Arc::new(payload),
        })
    }

    /// Creates a `Value::Message`.
    pub fn message(msg: FabricMessage) -> Self {
        Self::Message(Arc::new(msg))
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
            Self::Pickle { .. } => ValueType::Pickle,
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

    /// Returns the terminal display width in columns for a `Value::String`, or
    /// `None` for any other type.
    pub fn string_display_width(&self) -> Option<usize> {
        match self {
            Self::String(s) => Some(flan_text_width::display_width(&s.to_string_lossy())),
            _ => None,
        }
    }

    /// Data-model equality (`:==:`).
    ///
    /// Never fails for values of different types (`false`), treats `nan` as
    /// equal to `nan`, `-0.0` as distinct from `0.0`, and enforces the 512-level
    /// nesting limit iteratively without overflowing the call stack.
    pub fn data_equals(&self, other: &Self) -> Result<bool, RuntimeError> {
        data_equals_iter(self, other)
    }

    /// Data-model total order (`:<=>:`).
    ///
    /// Orders values of different types by class name, orders `-0.0` before
    /// `0.0` and `nan` after `+infinity`, and enforces the 512-level nesting
    /// limit iteratively without overflowing the call stack.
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
                    return Err(RuntimeError::new(format!(
                        "Cannot compare `quant` values with different units: `{}` and `{}`.",
                        u1.to_string_lossy(),
                        u2.to_string_lossy()
                    )));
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
                    return Err(RuntimeError::new(format!(
                        "Cannot compare `quant` values with different units: `{}` and `{}`.",
                        u1.to_string_lossy(),
                        u2.to_string_lossy()
                    )));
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
    if depth > FormatLimits::MAX_DEPTH {
        return Err(RuntimeError::new(format!(
            "Cannot compare the values: nesting too deep: more than {} levels.",
            FormatLimits::MAX_DEPTH
        )));
    }
    Ok(())
}

fn symbol_too_long_error(len: usize) -> RuntimeError {
    RuntimeError::new(format!(
        "Symbol too long: {len} code points (max {MAX_SYMBOL_LENGTH})."
    ))
}

fn cannot_compare_classes_error(left: &str, right: &str) -> RuntimeError {
    RuntimeError::new(format!(
        "Cannot compare a value of class `{left}` and one of class `{right}`."
    ))
}

impl Drop for Value {
    fn drop(&mut self) {
        if !matches!(
            self,
            Self::Array(_) | Self::Record(_) | Self::Pickle { .. } | Self::Message(_)
        ) {
            return;
        }
        let mut stack = Vec::new();
        take_children(self, &mut stack);
        while let Some(mut val) = stack.pop() {
            take_children(&mut val, &mut stack);
        }
    }
}

/// Detaches direct child [`Value`]s from a uniquely owned container `val` and
/// pushes them onto `stack`, leaving `val` holding empty/null placeholders so
/// its own drop does not recurse.
fn take_children(val: &mut Value, stack: &mut Vec<Value>) {
    match val {
        Value::Array(arr) => stack.extend(std::mem::take(arr).into_unique_values()),
        Value::Record(rec) => stack.extend(std::mem::take(rec).into_unique_values()),
        Value::Pickle { payload, .. } => {
            if let Some(inner) = Arc::get_mut(payload) {
                stack.push(std::mem::replace(inner, Value::Null));
            }
        }
        Value::Message(msg) => {
            if let Some(inner) = Arc::get_mut(msg) {
                stack.extend(inner.drain_unique_values());
            }
        }
        _ => {}
    }
}

fn data_equals_iter(root_a: &Value, root_b: &Value) -> Result<bool, RuntimeError> {
    let mut stack = vec![(root_a, root_b, 0usize)];

    while let Some((a, b, depth)) = stack.pop() {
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
                let next = depth + 1;
                check_compare_depth(next)?;
                if x.len() != y.len() {
                    return Ok(false);
                }
                for (s1, s2) in x.as_slots().iter().zip(y.as_slots().iter()).rev() {
                    match (s1, s2) {
                        (None, None) => {}
                        (Some(v1), Some(v2)) => stack.push((v1, v2, next)),
                        _ => return Ok(false),
                    }
                }
            }
            (Value::Record(x), Value::Record(y)) => {
                let next = depth + 1;
                check_compare_depth(next)?;
                if x.len() != y.len() {
                    return Ok(false);
                }
                for ((k1, v1), (k2, v2)) in x.iter().zip(y.iter()) {
                    if k1 != k2 {
                        return Ok(false);
                    }
                    stack.push((v1, v2, next));
                }
            }
            (
                Value::Pickle {
                    tag: t1,
                    payload: p1,
                },
                Value::Pickle {
                    tag: t2,
                    payload: p2,
                },
            ) => {
                let next = depth + 1;
                check_compare_depth(next)?;
                if t1 != t2 {
                    return Ok(false);
                }
                stack.push((p1, p2, next));
            }
            (Value::Message(x), Value::Message(y)) => {
                // A message is one level, and its argument lists are another.
                let msg_depth = depth + 1;
                check_compare_depth(msg_depth)?;
                if x.name() != y.name()
                    || x.args().len() != y.args().len()
                    || x.keywords().len() != y.keywords().len()
                {
                    return Ok(false);
                }
                let args_depth = msg_depth + 1;
                if !x.args().is_empty() || !x.keywords().is_empty() {
                    check_compare_depth(args_depth)?;
                }
                for ((k1, v1), (k2, v2)) in x.keywords().iter().zip(y.keywords().iter()) {
                    if k1 != k2 {
                        return Ok(false);
                    }
                    stack.push((v1, v2, args_depth));
                }
                for (v1, v2) in x.args().iter().zip(y.args().iter()).rev() {
                    stack.push((v1, v2, args_depth));
                }
            }
            _ => return Ok(false),
        }
    }

    Ok(true)
}

enum CompareTask<'a> {
    Values(&'a Value, &'a Value, usize),
    Order(Ordering),
}

fn data_compare_iter(root_a: &Value, root_b: &Value) -> Result<Ordering, RuntimeError> {
    let mut stack = vec![CompareTask::Values(root_a, root_b, 0)];

    while let Some(task) = stack.pop() {
        let (a, b, depth) = match task {
            CompareTask::Order(Ordering::Equal) => continue,
            CompareTask::Order(ord) => return Ok(ord),
            CompareTask::Values(a, b, depth) => (a, b, depth),
        };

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
                let next = depth + 1;
                check_compare_depth(next)?;
                stack.push(CompareTask::Order(x.len().cmp(&y.len())));
                for (s1, s2) in x.as_slots().iter().zip(y.as_slots().iter()).rev() {
                    match (s1, s2) {
                        (None, None) => {}
                        (None, Some(_)) => stack.push(CompareTask::Order(Ordering::Less)),
                        (Some(_), None) => stack.push(CompareTask::Order(Ordering::Greater)),
                        (Some(v1), Some(v2)) => stack.push(CompareTask::Values(v1, v2, next)),
                    }
                }
            }
            (Value::Record(x), Value::Record(y)) => {
                let next = depth + 1;
                check_compare_depth(next)?;
                stack.push(CompareTask::Order(x.len().cmp(&y.len())));
                let pairs: Vec<_> = x.iter().zip(y.iter()).collect();
                for ((k1, v1), (k2, v2)) in pairs.into_iter().rev() {
                    stack.push(CompareTask::Values(v1, v2, next));
                    stack.push(CompareTask::Order(k1.cmp(k2)));
                }
            }
            (
                Value::Pickle {
                    tag: t1,
                    payload: p1,
                },
                Value::Pickle {
                    tag: t2,
                    payload: p2,
                },
            ) => {
                let next = depth + 1;
                check_compare_depth(next)?;
                let tag_ord = t1.cmp(t2);
                if tag_ord != Ordering::Equal {
                    return Ok(tag_ord);
                }
                stack.push(CompareTask::Values(p1, p2, next));
            }
            (Value::Message(x), Value::Message(y)) => {
                let msg_depth = depth + 1;
                check_compare_depth(msg_depth)?;
                let name_ord = x.name().cmp(y.name());
                if name_ord != Ordering::Equal {
                    return Ok(name_ord);
                }
                let args_depth = msg_depth + 1;
                if !x.args().is_empty()
                    || !y.args().is_empty()
                    || !x.keywords().is_empty()
                    || !y.keywords().is_empty()
                {
                    check_compare_depth(args_depth)?;
                }
                stack.push(CompareTask::Order(
                    x.keywords().len().cmp(&y.keywords().len()),
                ));
                let kw_pairs: Vec<_> = x.keywords().iter().zip(y.keywords().iter()).collect();
                for ((k1, v1), (k2, v2)) in kw_pairs.into_iter().rev() {
                    stack.push(CompareTask::Values(v1, v2, args_depth));
                    stack.push(CompareTask::Order(k1.cmp(k2)));
                }
                stack.push(CompareTask::Order(x.args().len().cmp(&y.args().len())));
                for (v1, v2) in x.args().iter().zip(y.args().iter()).rev() {
                    stack.push(CompareTask::Values(v1, v2, args_depth));
                }
            }
            _ => unreachable!("same ValueType already checked"),
        }
    }

    Ok(Ordering::Equal)
}

#[cfg(test)]
mod tests {
    use std::cmp::Ordering;
    use std::collections::BTreeMap;

    use flan_util::{FormatLimits, MAX_SYMBOL_LENGTH, Wtf8String};
    use num_bigint::BigInt;

    use super::{IntraCompare, QuantNumber, Value};
    use crate::array::FabricArray;
    use crate::message::FabricMessage;
    use crate::record::FabricRecord;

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

        // Intra-type IEEE 754 comparisons.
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
    fn enforces_symbol_limit_and_nesting_limit() {
        assert!(Value::symbol("a".repeat(MAX_SYMBOL_LENGTH)).is_ok());
        assert!(Value::symbol("a".repeat(MAX_SYMBOL_LENGTH + 1)).is_err());

        let mut at_limit = Value::int(1);
        for _ in 0..FormatLimits::MAX_DEPTH {
            at_limit = Value::Array(FabricArray::from_values(vec![at_limit]));
        }
        assert!(at_limit.data_equals(&at_limit).unwrap());
        assert_eq!(at_limit.data_compare(&at_limit).unwrap(), Ordering::Equal);

        let past_limit = Value::Array(FabricArray::from_values(vec![at_limit]));
        assert!(past_limit.data_equals(&past_limit).is_err());
        assert!(past_limit.data_compare(&past_limit).is_err());

        // Dropping a very deeply nested value also works iteratively.
        let mut very_deep = Value::int(0);
        for _ in 0..2000 {
            very_deep = Value::Array(FabricArray::from_values(vec![very_deep]));
        }
        drop(very_deep);

        assert_eq!(Value::string("漢字").string_display_width(), Some(4));
        assert_eq!(Value::int(1).string_display_width(), None);
    }
}
