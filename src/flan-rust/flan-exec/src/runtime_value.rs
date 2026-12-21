//! Runtime values combining pure data ([`Value`]) and identity-bearing objects
//! (`Iota`, `Class`, `Intrinsics`, `OutputStream`).

use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::io::Write;
use std::sync::{Arc, Mutex};

use flan_data_model::{
    ArrayItem, FabricArray, FabricArrayBuilder, FabricRecord, IntraCompare, MAX_ARRAY_LENGTH,
    MAX_COMPARE_DEPTH, Problem, RuntimeError, Value,
};
use flan_fval1::{FormatMode, Layout, OutputSink, SpanKind, TextSink, write_value};
use flan_util::{Wtf8String, is_identifier};
use num_bigint::BigInt;

/// An identity-bearing `Iota` value with a unique sequence number and optional
/// name.
#[derive(Clone, Debug)]
pub struct IotaObject {
    /// Monotonic sequence number.
    pub id: u64,
    /// Optional human-readable name (e.g., `"stdout"`).
    pub name: Option<Wtf8String>,
}

/// Built-in Flan classes available in the universal prelude and runtime.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum BuiltinClass {
    /// `Any`
    Any,
    /// `Value`
    Value,
    /// `Object`
    Object,
    /// `Class`
    Class,
    /// `Iota`
    Iota,
    /// `Error`
    Error,
    /// `Function`
    Function,
    /// `OutputStream`
    OutputStream,
    /// `Intrinsics`
    Intrinsics,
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

impl BuiltinClass {
    /// The 19 built-in classes exposed in the universal prelude (matching
    /// `UniversalPrelude.CLASS_NAMES`).
    pub const PRELUDE: &[Self] = &[
        Self::Any,
        Self::Value,
        Self::Object,
        Self::Array,
        Self::Blob,
        Self::Boolean,
        Self::Float,
        Self::Hash,
        Self::Int,
        Self::Message,
        Self::Null,
        Self::Pickle,
        Self::Quant,
        Self::Record,
        Self::String,
        Self::Symbol,
        Self::Undefined,
        Self::Error,
        Self::Function,
    ];

    /// Returns the class's Flan name.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Any => "Any",
            Self::Value => "Value",
            Self::Object => "Object",
            Self::Class => "Class",
            Self::Iota => "Iota",
            Self::Error => "Error",
            Self::Function => "Function",
            Self::OutputStream => "OutputStream",
            Self::Intrinsics => "Intrinsics",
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

    /// Returns the built-in sequence number for this class object.
    pub const fn id(self) -> u64 {
        self as u64 + 1
    }

    /// Returns this class's superclass, or `None` for `Any`.
    pub const fn superclass(self) -> Option<Self> {
        match self {
            Self::Any => None,
            Self::Value | Self::Object | Self::Iota => Some(Self::Any),
            Self::Class | Self::Error | Self::Function | Self::OutputStream | Self::Intrinsics => {
                Some(Self::Object)
            }
            Self::Array
            | Self::Blob
            | Self::Boolean
            | Self::Float
            | Self::Hash
            | Self::Int
            | Self::Message
            | Self::Null
            | Self::Pickle
            | Self::Quant
            | Self::Record
            | Self::String
            | Self::Symbol
            | Self::Undefined => Some(Self::Value),
        }
    }

    /// Returns the `BuiltinClass` for a [`flan_data_model::ValueType`].
    pub const fn from_value_type(vt: flan_data_model::ValueType) -> Self {
        match vt {
            flan_data_model::ValueType::Array => Self::Array,
            flan_data_model::ValueType::Blob => Self::Blob,
            flan_data_model::ValueType::Boolean => Self::Boolean,
            flan_data_model::ValueType::Float => Self::Float,
            flan_data_model::ValueType::Hash => Self::Hash,
            flan_data_model::ValueType::Int => Self::Int,
            flan_data_model::ValueType::Message => Self::Message,
            flan_data_model::ValueType::Null => Self::Null,
            flan_data_model::ValueType::Pickle => Self::Pickle,
            flan_data_model::ValueType::Quant => Self::Quant,
            flan_data_model::ValueType::Record => Self::Record,
            flan_data_model::ValueType::String => Self::String,
            flan_data_model::ValueType::Symbol => Self::Symbol,
            flan_data_model::ValueType::Undefined => Self::Undefined,
        }
    }
}

struct OutputStreamState {
    closed: bool,
    is_terminal: bool,
    columns: Option<usize>,
    writer: Box<dyn Write + Send>,
}

/// Handle to a Flan `OutputStream` (`stdout`, `stderr`, or an in-memory buffer
/// for tests).
#[derive(Clone)]
pub struct OutputStreamHandle {
    id: u64,
    name: Wtf8String,
    state: Arc<Mutex<OutputStreamState>>,
}

impl std::fmt::Debug for OutputStreamHandle {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OutputStreamHandle")
            .field("id", &self.id)
            .field("name", &self.name)
            .finish()
    }
}

impl OutputStreamHandle {
    /// Creates an output stream wrapping any `Write + Send` sink.
    pub fn new(
        id: u64,
        name: impl Into<Wtf8String>,
        writer: Box<dyn Write + Send>,
        is_terminal: bool,
        columns: Option<usize>,
    ) -> Self {
        Self {
            id,
            name: name.into(),
            state: Arc::new(Mutex::new(OutputStreamState {
                closed: false,
                is_terminal,
                columns,
                writer,
            })),
        }
    }

    /// Returns this stream's unique sequence number.
    pub const fn id(&self) -> u64 {
        self.id
    }

    /// Returns this stream's name (`stdout`, `stderr`, etc.).
    pub fn name(&self) -> &Wtf8String {
        &self.name
    }

    /// Returns whether this stream targets a terminal.
    pub fn is_terminal(&self) -> bool {
        self.state
            .lock()
            .expect("stream mutex not poisoned")
            .is_terminal
    }

    /// Returns the terminal column width, if known.
    pub fn columns(&self) -> Option<usize> {
        self.state
            .lock()
            .expect("stream mutex not poisoned")
            .columns
    }

    /// Closes this stream so further writes return [`Problem::StreamClosed`].
    pub fn close(&self) {
        self.state.lock().expect("stream mutex not poisoned").closed = true;
    }

    /// Writes raw bytes to this stream, failing if closed.
    pub fn write_bytes(&self, bytes: &[u8]) -> Result<(), RuntimeError> {
        let mut guard = self.state.lock().expect("stream mutex not poisoned");
        if guard.closed {
            return Err(RuntimeError::new(Problem::StreamClosed {
                object_name: Some(self.name.clone()),
                kind: Wtf8String::from("output"),
            }));
        }
        let _ = guard.writer.write_all(bytes);
        let _ = guard.writer.flush();
        Ok(())
    }
}

/// Sparse runtime array holding at least one non-data [`RuntimeValue`].
#[derive(Clone, Debug)]
pub struct SparseRuntimeArray {
    len: usize,
    entries: Box<[(usize, RuntimeValue)]>,
}

impl SparseRuntimeArray {
    /// Total length including holes.
    pub const fn len(&self) -> usize {
        self.len
    }

    /// Number of present (non-hole) elements.
    pub const fn size(&self) -> usize {
        self.entries.len()
    }

    /// Present `(index, &RuntimeValue)` entries in ascending index order.
    pub fn entries(&self) -> &[(usize, RuntimeValue)] {
        &self.entries
    }

    /// Looks up the element at `index`, returning `None` for out-of-bounds or
    /// holes.
    pub fn get(&self, index: usize) -> Option<&RuntimeValue> {
        self.entries
            .binary_search_by_key(&index, |(i, _)| *i)
            .ok()
            .map(|pos| &self.entries[pos].1)
    }
}

/// Builder for arrays of [`RuntimeValue`] that collapses to a pure
/// [`FabricArray`] whenever all present elements are [`RuntimeValue::Data`].
#[derive(Default)]
pub(crate) struct RuntimeArrayBuilder {
    len: usize,
    entries: Vec<(usize, RuntimeValue)>,
    all_data: bool,
}

impl RuntimeArrayBuilder {
    pub(crate) fn new() -> Self {
        Self {
            len: 0,
            entries: Vec::new(),
            all_data: true,
        }
    }

    pub(crate) fn push(&mut self, value: RuntimeValue) -> Result<(), RuntimeError> {
        if self.len >= MAX_ARRAY_LENGTH {
            return Err(RuntimeError::array_too_long());
        }
        if !matches!(value, RuntimeValue::Data(_)) {
            self.all_data = false;
        }
        self.entries.push((self.len, value));
        self.len += 1;
        Ok(())
    }

    pub(crate) fn push_holes(&mut self, count: usize) -> Result<(), RuntimeError> {
        let new_len = self
            .len
            .checked_add(count)
            .filter(|&n| n <= MAX_ARRAY_LENGTH)
            .ok_or_else(RuntimeError::array_too_long)?;
        self.len = new_len;
        Ok(())
    }

    pub(crate) fn extend_from_runtime(&mut self, arr: &RuntimeValue) -> Result<(), RuntimeError> {
        match arr {
            RuntimeValue::Data(Value::Array(a)) => {
                let new_len = self
                    .len
                    .checked_add(a.len())
                    .filter(|&n| n <= MAX_ARRAY_LENGTH)
                    .ok_or_else(RuntimeError::array_too_long)?;
                let base = self.len;
                for item in a.items() {
                    if let ArrayItem::Value { index, value } = item {
                        self.entries
                            .push((base + index, RuntimeValue::Data(value.clone())));
                    }
                }
                self.len = new_len;
                Ok(())
            }
            RuntimeValue::RuntimeArray(a) => {
                let new_len = self
                    .len
                    .checked_add(a.len())
                    .filter(|&n| n <= MAX_ARRAY_LENGTH)
                    .ok_or_else(RuntimeError::array_too_long)?;
                let base = self.len;
                for (index, val) in a.entries() {
                    if !matches!(val, RuntimeValue::Data(_)) {
                        self.all_data = false;
                    }
                    self.entries.push((base + *index, val.clone()));
                }
                self.len = new_len;
                Ok(())
            }
            _ => unreachable!("extend_from_runtime expects an Array"),
        }
    }

    pub(crate) fn finish(self) -> Result<RuntimeValue, RuntimeError> {
        if self.all_data {
            let mut builder = FabricArrayBuilder::new();
            let mut cursor = 0usize;
            for (index, val) in self.entries {
                if index > cursor {
                    builder.push_holes((index - cursor) as u64)?;
                }
                let RuntimeValue::Data(v) = val else {
                    unreachable!()
                };
                builder.push_value(v)?;
                cursor = index + 1;
            }
            if self.len > cursor {
                builder.push_holes((self.len - cursor) as u64)?;
            }
            Ok(RuntimeValue::Data(Value::Array(builder.build())))
        } else {
            Ok(RuntimeValue::RuntimeArray(Arc::new(SparseRuntimeArray {
                len: self.len,
                entries: self.entries.into_boxed_slice(),
            })))
        }
    }
}

/// A value produced during Flan evaluation.
///
/// Pure interchange data values stay wrapped in [`RuntimeValue::Data`];
/// containers that hold at least one identity-bearing object use the runtime
/// container variants so `stdout`, `Int`, `intrinsics.iota()`, etc. can live
/// inside arrays, records, and pickles.
#[derive(Clone, Debug)]
pub enum RuntimeValue {
    /// Any pure interchange data value.
    Data(Value),
    /// An `Iota` value.
    Iota(IotaObject),
    /// A built-in `Class` object.
    Class(BuiltinClass),
    /// The `intrinsics` object.
    Intrinsics(u64),
    /// An `OutputStream` object (`stdout`, `stderr`).
    OutputStream(OutputStreamHandle),
    /// An array containing at least one identity-bearing object.
    RuntimeArray(Arc<SparseRuntimeArray>),
    /// A record containing at least one identity-bearing object.
    RuntimeRecord(Arc<BTreeMap<Wtf8String, RuntimeValue>>),
    /// A pickle whose payload contains at least one identity-bearing object.
    RuntimePickle(Arc<(Wtf8String, RuntimeValue)>),
}

impl RuntimeValue {
    /// Builds a record from runtime entries, collapsing to `Data(Value::Record)`
    /// whenever every entry value is pure data.
    pub fn from_record_map(map: BTreeMap<Wtf8String, RuntimeValue>) -> Result<Self, RuntimeError> {
        for key in map.keys() {
            if key.code_point_len() > flan_data_model::MAX_SYMBOL_LENGTH {
                return Err(RuntimeError::symbol_too_long());
            }
        }
        let all_data = map.values().all(|v| matches!(v, RuntimeValue::Data(_)));
        if all_data {
            let data_map: BTreeMap<Wtf8String, Value> = map
                .into_iter()
                .map(|(k, v)| match v {
                    RuntimeValue::Data(dv) => (k, dv),
                    _ => unreachable!(),
                })
                .collect();
            Ok(Self::Data(Value::Record(FabricRecord::from_map(data_map)?)))
        } else {
            Ok(Self::RuntimeRecord(Arc::new(map)))
        }
    }

    /// Builds a pickle from a tag and runtime payload, collapsing to
    /// `Data(Value::Pickle)` when the payload is pure data.
    pub fn from_pickle(tag: Wtf8String, payload: RuntimeValue) -> Result<Self, RuntimeError> {
        if tag.code_point_len() > flan_data_model::MAX_SYMBOL_LENGTH {
            return Err(RuntimeError::symbol_too_long());
        }
        match payload {
            RuntimeValue::Data(v) => Ok(Self::Data(Value::pickle(tag, v)?)),
            other => Ok(Self::RuntimePickle(Arc::new((tag, other)))),
        }
    }

    /// Returns this value's [`BuiltinClass`].
    pub const fn builtin_class(&self) -> BuiltinClass {
        match self {
            Self::Data(v) => BuiltinClass::from_value_type(v.value_type()),
            Self::Iota(_) => BuiltinClass::Iota,
            Self::Class(_) => BuiltinClass::Class,
            Self::Intrinsics(_) => BuiltinClass::Intrinsics,
            Self::OutputStream(_) => BuiltinClass::OutputStream,
            Self::RuntimeArray(_) => BuiltinClass::Array,
            Self::RuntimeRecord(_) => BuiltinClass::Record,
            Self::RuntimePickle(_) => BuiltinClass::Pickle,
        }
    }

    /// Returns this value's Flan class name.
    pub const fn class_name(&self) -> &'static str {
        self.builtin_class().name()
    }

    /// Returns `true` if this value is an identity-bearing `Object` (not data
    /// and not `Iota`).
    pub const fn is_object(&self) -> bool {
        matches!(
            self,
            Self::Class(_) | Self::Intrinsics(_) | Self::OutputStream(_)
        )
    }

    /// Returns this object's `Iota` if it is an `Object` (not data, not `Iota`).
    pub fn object_iota(&self) -> Option<IotaObject> {
        match self {
            Self::Class(cls) => Some(IotaObject {
                id: cls.id(),
                name: Some(Wtf8String::from(cls.name())),
            }),
            Self::Intrinsics(id) => Some(IotaObject {
                id: *id,
                name: Some(Wtf8String::from("intrinsics")),
            }),
            Self::OutputStream(s) => Some(IotaObject {
                id: s.id(),
                name: Some(s.name().clone()),
            }),
            _ => None,
        }
    }

    /// Returns the object ordering key `(class_name, class_seq, obj_seq)`.
    fn object_order_key(&self) -> Option<(&'static str, u64, u64)> {
        match self {
            Self::Class(cls) => Some(("Class", BuiltinClass::Class.id(), cls.id())),
            Self::Intrinsics(id) => Some(("Intrinsics", BuiltinClass::Intrinsics.id(), *id)),
            Self::OutputStream(s) => {
                Some(("OutputStream", BuiltinClass::OutputStream.id(), s.id()))
            }
            _ => None,
        }
    }

    /// Inter-type equality (`:==:`).
    pub fn data_equals(&self, other: &Self) -> Result<bool, RuntimeError> {
        self.data_equals_depth(other, 0)
    }

    fn data_equals_depth(&self, other: &Self, depth: usize) -> Result<bool, RuntimeError> {
        if std::ptr::eq(self, other) {
            return Ok(true);
        }
        match (self, other) {
            (Self::Data(a), Self::Data(b)) => a.data_equals(b),
            (Self::Iota(a), Self::Iota(b)) => Ok(a.id == b.id),
            (Self::Class(a), Self::Class(b)) => Ok(a == b),
            (Self::Intrinsics(a), Self::Intrinsics(b)) => Ok(a == b),
            (Self::OutputStream(a), Self::OutputStream(b)) => Ok(a.id() == b.id()),
            (Self::RuntimeArray(a), Self::RuntimeArray(b)) => {
                if Arc::ptr_eq(a, b) {
                    return Ok(true);
                }
                let next = depth + 1;
                check_depth(next)?;
                if a.len() != b.len() || a.size() != b.size() {
                    return Ok(false);
                }
                for ((ia, va), (ib, vb)) in a.entries().iter().zip(b.entries().iter()) {
                    if ia != ib || !va.data_equals_depth(vb, next)? {
                        return Ok(false);
                    }
                }
                Ok(true)
            }
            (Self::RuntimeRecord(a), Self::RuntimeRecord(b)) => {
                if Arc::ptr_eq(a, b) {
                    return Ok(true);
                }
                let next = depth + 1;
                check_depth(next)?;
                if a.len() != b.len() {
                    return Ok(false);
                }
                for ((ka, va), (kb, vb)) in a.iter().zip(b.iter()) {
                    if ka != kb || !va.data_equals_depth(vb, next)? {
                        return Ok(false);
                    }
                }
                Ok(true)
            }
            (Self::RuntimePickle(a), Self::RuntimePickle(b)) => {
                if Arc::ptr_eq(a, b) {
                    return Ok(true);
                }
                let next = depth + 1;
                check_depth(next)?;
                if a.0 != b.0 {
                    return Ok(false);
                }
                a.1.data_equals_depth(&b.1, next)
            }
            (Self::Data(Value::Array(a)), Self::RuntimeArray(b)) => {
                let next = depth + 1;
                check_depth(next)?;
                if a.len() != b.len() || a.size() != b.size() {
                    return Ok(false);
                }
                for (ib, vb) in b.entries() {
                    let Some(va) = a.get(*ib) else {
                        return Ok(false);
                    };
                    if !Self::Data(va.clone()).data_equals_depth(vb, next)? {
                        return Ok(false);
                    }
                }
                Ok(true)
            }
            (Self::RuntimeArray(_), Self::Data(Value::Array(_))) => {
                other.data_equals_depth(self, depth)
            }
            (Self::Data(Value::Record(a)), Self::RuntimeRecord(b)) => {
                let next = depth + 1;
                check_depth(next)?;
                if a.len() != b.len() {
                    return Ok(false);
                }
                for ((ka, va), (kb, vb)) in a.iter().zip(b.iter()) {
                    if ka != kb || !Self::Data(va.clone()).data_equals_depth(vb, next)? {
                        return Ok(false);
                    }
                }
                Ok(true)
            }
            (Self::RuntimeRecord(_), Self::Data(Value::Record(_))) => {
                other.data_equals_depth(self, depth)
            }
            (Self::Data(Value::Pickle(a)), Self::RuntimePickle(b)) => {
                let next = depth + 1;
                check_depth(next)?;
                if a.tag() != &b.0 {
                    return Ok(false);
                }
                Self::Data(a.payload().clone()).data_equals_depth(&b.1, next)
            }
            (Self::RuntimePickle(_), Self::Data(Value::Pickle(_))) => {
                other.data_equals_depth(self, depth)
            }
            _ => Ok(false),
        }
    }

    /// Inter-type total order (`:<=>:`).
    pub fn data_compare(&self, other: &Self) -> Result<Ordering, RuntimeError> {
        self.data_compare_depth(other, 0)
    }

    fn data_compare_depth(&self, other: &Self, depth: usize) -> Result<Ordering, RuntimeError> {
        if std::ptr::eq(self, other) {
            return Ok(Ordering::Equal);
        }
        match (self.object_order_key(), other.object_order_key()) {
            (Some(k1), Some(k2)) => return Ok(k1.cmp(&k2)),
            (Some(_), None) => return Ok(Ordering::Greater),
            (None, Some(_)) => return Ok(Ordering::Less),
            (None, None) => {}
        }

        match (self, other) {
            (Self::Data(a), Self::Data(b)) => return a.data_compare(b),
            (Self::Iota(a), Self::Iota(b)) => return Ok(a.id.cmp(&b.id)),
            (Self::RuntimeArray(a), Self::RuntimeArray(b)) => {
                if Arc::ptr_eq(a, b) {
                    return Ok(Ordering::Equal);
                }
                let next = depth + 1;
                check_depth(next)?;
                return compare_sparse_runtime_arrays(a, b, next);
            }
            (Self::RuntimeRecord(a), Self::RuntimeRecord(b)) => {
                if Arc::ptr_eq(a, b) {
                    return Ok(Ordering::Equal);
                }
                let next = depth + 1;
                check_depth(next)?;
                for ((ka, va), (kb, vb)) in a.iter().zip(b.iter()) {
                    let kord = ka.cmp(kb);
                    if kord != Ordering::Equal {
                        return Ok(kord);
                    }
                    let vord = va.data_compare_depth(vb, next)?;
                    if vord != Ordering::Equal {
                        return Ok(vord);
                    }
                }
                return Ok(a.len().cmp(&b.len()));
            }
            (Self::RuntimePickle(a), Self::RuntimePickle(b)) => {
                if Arc::ptr_eq(a, b) {
                    return Ok(Ordering::Equal);
                }
                let next = depth + 1;
                check_depth(next)?;
                let tord = a.0.cmp(&b.0);
                if tord != Ordering::Equal {
                    return Ok(tord);
                }
                return a.1.data_compare_depth(&b.1, next);
            }
            (Self::Data(Value::Array(a)), Self::RuntimeArray(b)) => {
                let next = depth + 1;
                check_depth(next)?;
                return compare_data_and_runtime_array(a, b, next);
            }
            (Self::RuntimeArray(_), Self::Data(Value::Array(_))) => {
                return Ok(other.data_compare_depth(self, depth)?.reverse());
            }
            (Self::Data(Value::Record(a)), Self::RuntimeRecord(b)) => {
                let next = depth + 1;
                check_depth(next)?;
                for ((ka, va), (kb, vb)) in a.iter().zip(b.iter()) {
                    let kord = ka.cmp(kb);
                    if kord != Ordering::Equal {
                        return Ok(kord);
                    }
                    let vord = Self::Data(va.clone()).data_compare_depth(vb, next)?;
                    if vord != Ordering::Equal {
                        return Ok(vord);
                    }
                }
                return Ok(a.len().cmp(&b.len()));
            }
            (Self::RuntimeRecord(_), Self::Data(Value::Record(_))) => {
                return Ok(other.data_compare_depth(self, depth)?.reverse());
            }
            (Self::Data(Value::Pickle(a)), Self::RuntimePickle(b)) => {
                let next = depth + 1;
                check_depth(next)?;
                let tord = a.tag().cmp(&b.0);
                if tord != Ordering::Equal {
                    return Ok(tord);
                }
                return Self::Data(a.payload().clone()).data_compare_depth(&b.1, next);
            }
            (Self::RuntimePickle(_), Self::Data(Value::Pickle(_))) => {
                return Ok(other.data_compare_depth(self, depth)?.reverse());
            }
            _ => {}
        }

        // Different non-object types: alphabetical by class name.
        Ok(self.class_name().cmp(other.class_name()))
    }

    /// Intra-type equality (`==`).
    pub fn intra_equals(&self, other: &Self) -> Result<bool, RuntimeError> {
        if self.is_object() && other.is_object() {
            return self.data_equals(other);
        }
        if self.builtin_class() != other.builtin_class() {
            return Err(RuntimeError::new(Problem::ComparedClassesDiffer {
                first_class_name: Wtf8String::from(self.class_name()),
                second_class_name: Wtf8String::from(other.class_name()),
            }));
        }
        match (self, other) {
            (Self::Data(a), Self::Data(b)) => a.intra_equals(b),
            _ => self.data_equals(other),
        }
    }

    /// Intra-type quaternary comparison (`<=>`).
    pub fn intra_compare(&self, other: &Self) -> Result<IntraCompare, RuntimeError> {
        if self.is_object() && other.is_object() {
            return Ok(self.data_compare(other)?.into());
        }
        if self.builtin_class() != other.builtin_class() {
            return Err(RuntimeError::new(Problem::ComparedClassesDiffer {
                first_class_name: Wtf8String::from(self.class_name()),
                second_class_name: Wtf8String::from(other.class_name()),
            }));
        }
        match (self, other) {
            (Self::Data(a), Self::Data(b)) => a.intra_compare(b),
            _ => Ok(self.data_compare(other)?.into()),
        }
    }
}

fn compare_sparse_runtime_arrays(
    a: &SparseRuntimeArray,
    b: &SparseRuntimeArray,
    depth: usize,
) -> Result<Ordering, RuntimeError> {
    let min_len = a.len().min(b.len());
    let mut ai = 0usize;
    let mut bi = 0usize;
    let ae = a.entries();
    let be = b.entries();

    loop {
        let next_a = ae.get(ai).filter(|(idx, _)| *idx < min_len);
        let next_b = be.get(bi).filter(|(idx, _)| *idx < min_len);
        match (next_a, next_b) {
            (None, None) => return Ok(a.len().cmp(&b.len())),
            (Some(_), None) => return Ok(Ordering::Greater),
            (None, Some(_)) => return Ok(Ordering::Less),
            (Some((ia, va)), Some((ib, vb))) => match ia.cmp(ib) {
                Ordering::Less => return Ok(Ordering::Greater),
                Ordering::Greater => return Ok(Ordering::Less),
                Ordering::Equal => {
                    let ord = va.data_compare_depth(vb, depth)?;
                    if ord != Ordering::Equal {
                        return Ok(ord);
                    }
                    ai += 1;
                    bi += 1;
                }
            },
        }
    }
}

fn compare_data_and_runtime_array(
    a: &FabricArray,
    b: &SparseRuntimeArray,
    depth: usize,
) -> Result<Ordering, RuntimeError> {
    let min_len = a.len().min(b.len());
    let mut a_iter = a.items().filter_map(|item| match item {
        ArrayItem::Value { index, value } if index < min_len => Some((index, value)),
        _ => None,
    });
    let mut bi = 0usize;
    let be = b.entries();
    let mut next_a = a_iter.next();

    loop {
        let next_b = be.get(bi).filter(|(idx, _)| *idx < min_len);
        match (next_a, next_b) {
            (None, None) => return Ok(a.len().cmp(&b.len())),
            (Some(_), None) => return Ok(Ordering::Greater),
            (None, Some(_)) => return Ok(Ordering::Less),
            (Some((ia, va)), Some((ib, vb))) => match ia.cmp(ib) {
                Ordering::Less => return Ok(Ordering::Greater),
                Ordering::Greater => return Ok(Ordering::Less),
                Ordering::Equal => {
                    let ord = RuntimeValue::Data(va.clone()).data_compare_depth(vb, depth)?;
                    if ord != Ordering::Equal {
                        return Ok(ord);
                    }
                    next_a = a_iter.next();
                    bi += 1;
                }
            },
        }
    }
}

fn check_depth(depth: usize) -> Result<(), RuntimeError> {
    if depth > MAX_COMPARE_DEPTH {
        return Err(RuntimeError::new(Problem::ComparedTooDeep {
            max: BigInt::from(MAX_COMPARE_DEPTH),
        }));
    }
    Ok(())
}

/// Writes `value` to `sink` in FVAL1 or `debug` format.
pub fn write_runtime_value(
    value: &RuntimeValue,
    layout: Layout,
    mode: FormatMode,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    write_runtime_inner(value, layout, mode, 0, 0, sink)
}

/// Renders `value` as canonical `debug` text.
pub fn stringify_runtime_debug(
    value: &RuntimeValue,
    layout: Layout,
) -> Result<String, RuntimeError> {
    let mut sink = TextSink::new();
    write_runtime_value(value, layout, FormatMode::Debug, &mut sink)?;
    Ok(sink.into_string())
}

/// Renders `value` as canonical FVAL1 text (rejecting identity-bearing objects).
pub fn stringify_runtime_fval1(
    value: &RuntimeValue,
    layout: Layout,
    prefixed: bool,
) -> Result<String, RuntimeError> {
    let mut sink = TextSink::new();
    write_runtime_value(value, layout, FormatMode::Fval1 { prefixed }, &mut sink)?;
    Ok(sink.into_string())
}

fn write_runtime_inner(
    value: &RuntimeValue,
    layout: Layout,
    mode: FormatMode,
    indent_level: usize,
    depth: usize,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    let indented = layout == Layout::Indented;
    match value {
        RuntimeValue::Data(v) => write_value(v, layout, mode, sink),
        RuntimeValue::Iota(iota) => {
            write_identity_object("Iota", iota.name.as_ref(), iota.id, mode, sink)
        }
        RuntimeValue::Class(cls) => {
            let name = Wtf8String::from(cls.name());
            write_identity_object("Class", Some(&name), cls.id(), mode, sink)
        }
        RuntimeValue::Intrinsics(id) => {
            let name = Wtf8String::from("intrinsics");
            write_identity_object("Intrinsics", Some(&name), *id, mode, sink)
        }
        RuntimeValue::OutputStream(s) => {
            write_identity_object("OutputStream", Some(s.name()), s.id(), mode, sink)
        }
        RuntimeValue::RuntimeArray(arr) => {
            if matches!(mode, FormatMode::Fval1 { .. }) {
                for (_, elem) in arr.entries() {
                    if !matches!(elem, RuntimeValue::Data(_)) {
                        return Err(RuntimeError::new(Problem::ClassNotWritable {
                            format_name: Wtf8String::from("fval1"),
                            class_name: Wtf8String::from(elem.class_name()),
                        }));
                    }
                }
            }
            let next_depth = depth + 1;
            if next_depth > MAX_COMPARE_DEPTH && matches!(mode, FormatMode::Fval1 { .. }) {
                return Err(RuntimeError::new(Problem::WrittenTooDeep {
                    max: BigInt::from(MAX_COMPARE_DEPTH),
                }));
            }
            if arr.len() == 0 {
                sink.emit(SpanKind::Delimiter, "[]");
                return Ok(());
            }
            sink.emit(SpanKind::Delimiter, "[");
            if indented {
                sink.emit(SpanKind::Whitespace, "\n");
            }
            let child_indent = "  ".repeat(indent_level + 1);
            let mut cursor = 0usize;
            let mut first = true;
            let emit_sep = |sink: &mut dyn OutputSink, first: &mut bool| {
                if !*first {
                    sink.emit(SpanKind::Punctuation, ",");
                    if indented {
                        sink.emit(SpanKind::Whitespace, "\n");
                    }
                }
                *first = false;
                if indented {
                    sink.emit(SpanKind::Whitespace, &child_indent);
                }
            };
            let emit_holes = |sink: &mut dyn OutputSink, count: usize| {
                sink.emit(SpanKind::Keyword, "hole");
                if count > 1 {
                    if indented {
                        sink.emit(SpanKind::Whitespace, " ");
                    }
                    sink.emit(SpanKind::Punctuation, "*");
                    if indented {
                        sink.emit(SpanKind::Whitespace, " ");
                    }
                    sink.emit(SpanKind::Int, &count.to_string());
                }
            };
            for (index, elem) in arr.entries() {
                if *index > cursor {
                    emit_sep(sink, &mut first);
                    emit_holes(sink, *index - cursor);
                }
                emit_sep(sink, &mut first);
                write_runtime_inner(elem, layout, mode, indent_level + 1, next_depth, sink)?;
                cursor = *index + 1;
            }
            if arr.len() > cursor {
                emit_sep(sink, &mut first);
                emit_holes(sink, arr.len() - cursor);
            }
            if indented {
                sink.emit(SpanKind::Whitespace, "\n");
                sink.emit(SpanKind::Whitespace, &"  ".repeat(indent_level));
            }
            sink.emit(SpanKind::Delimiter, "]");
            Ok(())
        }
        RuntimeValue::RuntimeRecord(map) => {
            if matches!(mode, FormatMode::Fval1 { .. }) {
                for v in map.values() {
                    if !matches!(v, RuntimeValue::Data(_)) {
                        return Err(RuntimeError::new(Problem::ClassNotWritable {
                            format_name: Wtf8String::from("fval1"),
                            class_name: Wtf8String::from(v.class_name()),
                        }));
                    }
                }
            }
            let next_depth = depth + 1;
            if next_depth > MAX_COMPARE_DEPTH && matches!(mode, FormatMode::Fval1 { .. }) {
                return Err(RuntimeError::new(Problem::WrittenTooDeep {
                    max: BigInt::from(MAX_COMPARE_DEPTH),
                }));
            }
            if map.is_empty() {
                sink.emit(SpanKind::Delimiter, "{}");
                return Ok(());
            }
            sink.emit(SpanKind::Delimiter, "{");
            if indented {
                sink.emit(SpanKind::Whitespace, "\n");
            }
            let child_indent = "  ".repeat(indent_level + 1);
            for (idx, (k, v)) in map.iter().enumerate() {
                if indented {
                    sink.emit(SpanKind::Whitespace, &child_indent);
                }
                let key_text = match k.as_str() {
                    Some(s) if is_identifier(s) => s.to_string(),
                    _ => format!("{:?}", k.to_string_lossy()),
                };
                sink.emit(SpanKind::Key, &key_text);
                sink.emit(SpanKind::Punctuation, ":");
                if indented {
                    sink.emit(SpanKind::Whitespace, " ");
                }
                write_runtime_inner(v, layout, mode, indent_level + 1, next_depth, sink)?;
                if idx + 1 < map.len() {
                    sink.emit(SpanKind::Punctuation, ",");
                }
                if indented {
                    sink.emit(SpanKind::Whitespace, "\n");
                }
            }
            if indented {
                sink.emit(SpanKind::Whitespace, &"  ".repeat(indent_level));
            }
            sink.emit(SpanKind::Delimiter, "}");
            Ok(())
        }
        RuntimeValue::RuntimePickle(inner) => {
            if matches!(mode, FormatMode::Fval1 { .. }) {
                return Err(RuntimeError::new(Problem::ClassNotWritable {
                    format_name: Wtf8String::from("fval1"),
                    class_name: Wtf8String::from(inner.1.class_name()),
                }));
            }
            let (tag, payload) = inner.as_ref();
            let tag_text = match tag.as_str() {
                Some(s) if flan_util::is_unquoted_pickle_tag(s) => s.to_string(),
                _ => format!("{:?}", tag.to_string_lossy()),
            };
            sink.emit(SpanKind::Type, &format!("#{tag_text}"));
            if matches!(
                payload,
                RuntimeValue::RuntimeArray(_)
                    | RuntimeValue::RuntimeRecord(_)
                    | RuntimeValue::Data(Value::Array(_) | Value::Record(_))
            ) {
                if indented {
                    sink.emit(SpanKind::Whitespace, " ");
                }
                write_runtime_inner(payload, layout, mode, indent_level, depth + 1, sink)
            } else {
                sink.emit(SpanKind::Delimiter, "(");
                write_runtime_inner(payload, layout, mode, indent_level, depth + 1, sink)?;
                sink.emit(SpanKind::Delimiter, ")");
                Ok(())
            }
        }
    }
}

fn write_identity_object(
    class_name: &'static str,
    iota_name: Option<&Wtf8String>,
    id: u64,
    mode: FormatMode,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    if matches!(mode, FormatMode::Fval1 { .. }) {
        return Err(RuntimeError::new(Problem::ClassNotWritable {
            format_name: Wtf8String::from("fval1"),
            class_name: Wtf8String::from(class_name),
        }));
    }
    sink.emit(SpanKind::Type, &format!("#{class_name}"));
    sink.emit(SpanKind::Delimiter, "(");
    match iota_name {
        Some(name) => match name.as_str() {
            Some(s) if is_identifier(s) => sink.emit(SpanKind::Symbol, s),
            _ => sink.emit(SpanKind::String, &format!("{:?}", name.to_string_lossy())),
        },
        None => sink.emit(SpanKind::Int, &id.to_string()),
    }
    sink.emit(SpanKind::Delimiter, ")");
    Ok(())
}
