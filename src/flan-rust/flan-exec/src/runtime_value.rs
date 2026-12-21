//! Runtime values combining pure data ([`Value`]) and identity-bearing objects
//! (`Iota`, `Class`/metaclass, `Intrinsics`, `OutputStream`), based on the JS
//! reference's `FabricClass`, `FabricObject`, `FabricIota`, and `Fval1Writer`.

use std::borrow::Cow;
use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::io::Write;
use std::mem;
use std::sync::{Arc, Mutex};

use flan_data_model::{
    ArrayItem, FabricArray, FabricArrayBuilder, FabricRecord, IntraCompare, MAX_ARRAY_LENGTH,
    MAX_COMPARE_DEPTH, Problem, RuntimeError, Value,
};
use flan_fval1::{
    FormatMode, Layout, OutputSink, SpanKind, TextSink, format_debug_tag, format_key, format_name,
    write_value_at_indent,
};
use flan_util::Wtf8String;
use num_bigint::BigInt;

/// An identity-bearing `Iota` value with a unique sequence number and optional
/// name.
#[derive(Clone, Debug)]
pub struct IotaObject {
    /// Monotonic sequence number (negative for shared built-ins, non-negative
    /// for vat-allocated iotas).
    pub id: i64,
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
    /// `Message`
    Message,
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

    /// Returns the shared negative sequence number for this built-in class.
    pub const fn id(self) -> i64 {
        -((self as i64) * 2 + 1)
    }

    /// Returns the shared negative sequence number for this class's metaclass.
    pub const fn metaclass_id(self) -> i64 {
        -((self as i64) * 2 + 2)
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

/// A built-in class or its Smalltalk-style metaclass (`FabricClass`).
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum ClassObject {
    /// A built-in class (`Any`, `Int`, `OutputStream`, `Class`, etc.).
    Class(BuiltinClass),
    /// The metaclass of a built-in class (`metaclass Int`, `metaclass Any`, ...).
    Metaclass(BuiltinClass),
}

impl ClassObject {
    /// Returns this class's own name (`"Int"` or `"metaclass Int"`).
    pub fn name(self) -> Cow<'static, str> {
        match self {
            Self::Class(c) => Cow::Borrowed(c.name()),
            Self::Metaclass(c) => Cow::Owned(format!("metaclass {}", c.name())),
        }
    }

    /// Returns this class's class (`C.class` = `metaclass C`;
    /// `(metaclass C).class` = `Class`).
    pub const fn class_of(self) -> Self {
        match self {
            Self::Class(c) => Self::Metaclass(c),
            Self::Metaclass(_) => Self::Class(BuiltinClass::Class),
        }
    }

    /// Returns the name of this class's class (`"metaclass Int"` for `Int`;
    /// `"Class"` for `metaclass Int`).
    pub fn class_name(self) -> Cow<'static, str> {
        self.class_of().name()
    }

    /// Returns this class's superclass (`None` only for `Any`;
    /// `(metaclass Any).superclass` = `Class`).
    pub const fn superclass(self) -> Option<Self> {
        match self {
            Self::Class(c) => match c.superclass() {
                Some(sup) => Some(Self::Class(sup)),
                None => None,
            },
            Self::Metaclass(BuiltinClass::Any) => Some(Self::Class(BuiltinClass::Class)),
            Self::Metaclass(c) => match c.superclass() {
                Some(sup) => Some(Self::Metaclass(sup)),
                None => None,
            },
        }
    }

    /// Returns this class's shared sequence number.
    pub const fn iota_id(self) -> i64 {
        match self {
            Self::Class(c) => c.id(),
            Self::Metaclass(c) => c.metaclass_id(),
        }
    }

    /// Returns this class's [`IotaObject`].
    pub fn iota(self) -> IotaObject {
        IotaObject {
            id: self.iota_id(),
            name: Some(Wtf8String::from(self.name().as_ref())),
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
    id: i64,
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
        id: i64,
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
    pub const fn id(&self) -> i64 {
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
    entries: Vec<(usize, RuntimeValue)>,
}

impl SparseRuntimeArray {
    /// Total length including holes.
    pub const fn len(&self) -> usize {
        self.len
    }

    /// Number of present (non-hole) elements.
    pub fn size(&self) -> usize {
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

    pub(crate) fn from_sparse_map(
        len: usize,
        map: BTreeMap<usize, RuntimeValue>,
    ) -> Result<RuntimeValue, RuntimeError> {
        if len > MAX_ARRAY_LENGTH {
            return Err(RuntimeError::array_too_long());
        }
        let all_data = map.values().all(|v| matches!(v, RuntimeValue::Data(_)));
        let entries: Vec<(usize, RuntimeValue)> = map.into_iter().collect();
        let builder = Self {
            len,
            entries,
            all_data,
        };
        builder.finish()
    }

    pub(crate) fn finish(self) -> Result<RuntimeValue, RuntimeError> {
        if self.all_data {
            let mut builder = FabricArrayBuilder::new();
            let mut cursor = 0usize;
            for (index, val) in self.entries {
                if index > cursor {
                    builder.push_holes((index - cursor) as u64)?;
                }
                let RuntimeValue::Data(ref v) = val else {
                    unreachable!()
                };
                builder.push_value(v.clone())?;
                cursor = index + 1;
            }
            if self.len > cursor {
                builder.push_holes((self.len - cursor) as u64)?;
            }
            Ok(RuntimeValue::Data(Value::Array(builder.build())))
        } else {
            Ok(RuntimeValue::RuntimeArray(Arc::new(SparseRuntimeArray {
                len: self.len,
                entries: self.entries,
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
    /// A built-in `Class` or metaclass object.
    Class(ClassObject),
    /// The `intrinsics` object.
    Intrinsics(i64),
    /// An `OutputStream` object (`stdout`, `stderr`).
    OutputStream(OutputStreamHandle),
    /// An array containing at least one identity-bearing object.
    RuntimeArray(Arc<SparseRuntimeArray>),
    /// A record containing at least one identity-bearing object.
    RuntimeRecord(Arc<BTreeMap<Wtf8String, RuntimeValue>>),
    /// A pickle whose payload contains at least one identity-bearing object.
    RuntimePickle(Arc<(Wtf8String, RuntimeValue)>),
}

impl Drop for RuntimeValue {
    fn drop(&mut self) {
        let mut stack: Vec<RuntimeValue> = Vec::new();
        drain_runtime_children(self, &mut stack);
        while let Some(mut child) = stack.pop() {
            drain_runtime_children(&mut child, &mut stack);
        }
    }
}

fn drain_runtime_children(val: &mut RuntimeValue, stack: &mut Vec<RuntimeValue>) {
    match val {
        RuntimeValue::RuntimeArray(arc) => {
            if let Some(arr) = Arc::get_mut(arc) {
                for (_, elem) in mem::take(&mut arr.entries) {
                    stack.push(elem);
                }
            }
        }
        RuntimeValue::RuntimeRecord(arc) => {
            if let Some(map) = Arc::get_mut(arc) {
                for (_, v) in mem::take(map) {
                    stack.push(v);
                }
            }
        }
        RuntimeValue::RuntimePickle(arc) => {
            if let Some((_, payload)) = Arc::get_mut(arc) {
                stack.push(mem::replace(payload, RuntimeValue::Data(Value::Null)));
            }
        }
        _ => {}
    }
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
                    RuntimeValue::Data(ref dv) => (k, dv.clone()),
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
            RuntimeValue::Data(ref v) => Ok(Self::Data(Value::pickle(tag, v.clone())?)),
            other => Ok(Self::RuntimePickle(Arc::new((tag, other)))),
        }
    }

    /// Returns this value's class object (`get class`).
    pub const fn class_object(&self) -> ClassObject {
        match self {
            Self::Data(v) => ClassObject::Class(BuiltinClass::from_value_type(v.value_type())),
            Self::Iota(_) => ClassObject::Class(BuiltinClass::Iota),
            Self::Class(cls) => cls.class_of(),
            Self::Intrinsics(_) => ClassObject::Class(BuiltinClass::Intrinsics),
            Self::OutputStream(_) => ClassObject::Class(BuiltinClass::OutputStream),
            Self::RuntimeArray(_) => ClassObject::Class(BuiltinClass::Array),
            Self::RuntimeRecord(_) => ClassObject::Class(BuiltinClass::Record),
            Self::RuntimePickle(_) => ClassObject::Class(BuiltinClass::Pickle),
        }
    }

    /// Returns this value's Flan class name (for `Class` objects, this is
    /// `"metaclass <Name>"`; for metaclasses, `"Class"`).
    pub fn class_name(&self) -> Cow<'static, str> {
        self.class_object().name()
    }

    /// Returns the runtime type tag used by `BaseFabricValue.typeName`
    /// (`"object"` for all `Object`s, `"iota"` for `Iota`, or the data type's
    /// class name).
    pub const fn type_key(&self) -> &'static str {
        match self {
            Self::Data(v) => BuiltinClass::from_value_type(v.value_type()).name(),
            Self::Iota(_) => "Iota",
            Self::Class(_) | Self::Intrinsics(_) | Self::OutputStream(_) => "Object",
            Self::RuntimeArray(_) => "Array",
            Self::RuntimeRecord(_) => "Record",
            Self::RuntimePickle(_) => "Pickle",
        }
    }

    /// Returns `true` if this value is an identity-bearing `Object` (not data
    /// and not `Iota`).
    pub const fn is_object(&self) -> bool {
        matches!(
            self,
            Self::Class(_) | Self::Intrinsics(_) | Self::OutputStream(_)
        )
    }

    /// Returns this object's human-readable name (for `ObjectLacksMethod`), or
    /// `None` if not a named object.
    pub fn object_name(&self) -> Option<Wtf8String> {
        match self {
            Self::Class(cls) => Some(Wtf8String::from(cls.name().as_ref())),
            Self::Intrinsics(_) => Some(Wtf8String::from("intrinsics")),
            Self::OutputStream(s) => Some(s.name().clone()),
            _ => None,
        }
    }

    /// Returns this object's `Iota` if it is an `Object` (not data, not `Iota`).
    pub fn object_iota(&self) -> Option<IotaObject> {
        match self {
            Self::Class(cls) => Some(cls.iota()),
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

    /// Returns the object ordering key `(class_name, class_iota_id, self_iota_id)`
    /// matching `FabricObject._impl_compare`.
    fn object_order_key(&self) -> Option<(Cow<'static, str>, i64, i64)> {
        match self {
            Self::Class(cls) => Some((cls.class_name(), cls.class_of().iota_id(), cls.iota_id())),
            Self::Intrinsics(id) => Some((
                Cow::Borrowed("Intrinsics"),
                BuiltinClass::Intrinsics.id(),
                *id,
            )),
            Self::OutputStream(s) => Some((
                Cow::Borrowed("OutputStream"),
                BuiltinClass::OutputStream.id(),
                s.id(),
            )),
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
        Ok(self.class_name().as_ref().cmp(other.class_name().as_ref()))
    }

    /// Intra-type equality (`==`).
    pub fn intra_equals(&self, other: &Self) -> Result<bool, RuntimeError> {
        if self.type_key() != other.type_key() {
            return Err(RuntimeError::new(Problem::ComparedClassesDiffer {
                first_class_name: Wtf8String::from(self.class_name().as_ref()),
                second_class_name: Wtf8String::from(other.class_name().as_ref()),
            }));
        }
        match (self, other) {
            (Self::Data(a), Self::Data(b)) => a.intra_equals(b),
            _ => self.data_equals(other),
        }
    }

    /// Intra-type quaternary comparison (`<=>`).
    pub fn intra_compare(&self, other: &Self) -> Result<IntraCompare, RuntimeError> {
        if self.type_key() != other.type_key() {
            return Err(RuntimeError::new(Problem::ComparedClassesDiffer {
                first_class_name: Wtf8String::from(self.class_name().as_ref()),
                second_class_name: Wtf8String::from(other.class_name().as_ref()),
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

enum WriteTask<'a> {
    Value {
        val: &'a RuntimeValue,
        indent_level: usize,
        depth: usize,
    },
    Emit(SpanKind, Cow<'static, str>),
}

/// Iteratively writes `value` to `sink` in FVAL1 or `debug` format, delegating
/// pure data subtrees to [`flan_fval1::write_value_at_indent`].
pub(crate) fn write_runtime_value(
    value: &RuntimeValue,
    layout: Layout,
    mode: FormatMode,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    let indented = layout == Layout::Indented;
    let child_mode = match mode {
        FormatMode::Fval1 { .. } => FormatMode::Fval1 { prefixed: false },
        FormatMode::Debug => FormatMode::Debug,
    };
    let check_write_depth = matches!(mode, FormatMode::Fval1 { .. });
    if let FormatMode::Fval1 { prefixed: true } = mode {
        sink.emit(SpanKind::Prefix, "fval1:");
        if indented {
            sink.emit(SpanKind::Whitespace, " ");
        }
    }
    let mut stack: Vec<WriteTask<'_>> = vec![WriteTask::Value {
        val: value,
        indent_level: 0,
        depth: 0,
    }];

    while let Some(task) = stack.pop() {
        match task {
            WriteTask::Emit(kind, text) => sink.emit(kind, &text),
            WriteTask::Value {
                val,
                indent_level,
                depth,
            } => match val {
                RuntimeValue::Data(v) => {
                    write_value_at_indent(v, layout, child_mode, indent_level, sink)?;
                }
                RuntimeValue::Iota(iota) => {
                    write_identity_object(
                        "Iota",
                        iota.name.as_ref(),
                        iota.id,
                        mode,
                        indented,
                        sink,
                    )?;
                }
                RuntimeValue::Class(cls) => {
                    let name = Wtf8String::from(cls.name().as_ref());
                    write_identity_object(
                        "Class",
                        Some(&name),
                        cls.iota_id(),
                        mode,
                        indented,
                        sink,
                    )?;
                }
                RuntimeValue::Intrinsics(id) => {
                    let name = Wtf8String::from("intrinsics");
                    write_identity_object("Intrinsics", Some(&name), *id, mode, indented, sink)?;
                }
                RuntimeValue::OutputStream(s) => {
                    write_identity_object(
                        "OutputStream",
                        Some(s.name()),
                        s.id(),
                        mode,
                        indented,
                        sink,
                    )?;
                }
                RuntimeValue::RuntimeArray(arr) => {
                    let next_depth = depth + 1;
                    if check_write_depth && next_depth > MAX_COMPARE_DEPTH {
                        return Err(RuntimeError::new(Problem::WrittenTooDeep {
                            max: BigInt::from(MAX_COMPARE_DEPTH),
                        }));
                    }
                    if arr.len() == 0 {
                        sink.emit(SpanKind::Delimiter, "[]");
                        continue;
                    }
                    sink.emit(SpanKind::Delimiter, "[");
                    if indented {
                        sink.emit(SpanKind::Whitespace, "\n");
                    }
                    let child_indent = "  ".repeat(indent_level + 1);
                    let close_indent = "  ".repeat(indent_level);

                    // Collect array pieces in order, then push onto stack in reverse.
                    let mut pieces: Vec<Vec<WriteTask<'_>>> = Vec::new();
                    let mut cursor = 0usize;
                    let push_hole_piece = |pieces: &mut Vec<Vec<WriteTask<'_>>>, count: usize| {
                        let mut p = Vec::new();
                        p.push(WriteTask::Emit(SpanKind::Keyword, Cow::Borrowed("hole")));
                        if count > 1 {
                            if indented {
                                p.push(WriteTask::Emit(SpanKind::Whitespace, Cow::Borrowed(" ")));
                            }
                            p.push(WriteTask::Emit(SpanKind::Punctuation, Cow::Borrowed("*")));
                            if indented {
                                p.push(WriteTask::Emit(SpanKind::Whitespace, Cow::Borrowed(" ")));
                            }
                            p.push(WriteTask::Emit(
                                SpanKind::Int,
                                Cow::Owned(count.to_string()),
                            ));
                        }
                        pieces.push(p);
                    };

                    for (index, elem) in arr.entries() {
                        if *index > cursor {
                            push_hole_piece(&mut pieces, *index - cursor);
                        }
                        pieces.push(vec![WriteTask::Value {
                            val: elem,
                            indent_level: indent_level + 1,
                            depth: next_depth,
                        }]);
                        cursor = *index + 1;
                    }
                    if arr.len() > cursor {
                        push_hole_piece(&mut pieces, arr.len() - cursor);
                    }

                    stack.push(WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("]")));
                    if indented {
                        stack.push(WriteTask::Emit(
                            SpanKind::Whitespace,
                            Cow::Owned(close_indent),
                        ));
                        stack.push(WriteTask::Emit(SpanKind::Whitespace, Cow::Borrowed("\n")));
                    }
                    let total = pieces.len();
                    for (idx, piece) in pieces.into_iter().enumerate().rev() {
                        if idx + 1 < total {
                            if indented {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Whitespace,
                                    Cow::Borrowed("\n"),
                                ));
                            }
                            stack.push(WriteTask::Emit(SpanKind::Punctuation, Cow::Borrowed(",")));
                        }
                        for step in piece.into_iter().rev() {
                            stack.push(step);
                        }
                        if indented {
                            stack.push(WriteTask::Emit(
                                SpanKind::Whitespace,
                                Cow::Owned(child_indent.clone()),
                            ));
                        }
                    }
                }
                RuntimeValue::RuntimeRecord(map) => {
                    let next_depth = depth + 1;
                    if check_write_depth && next_depth > MAX_COMPARE_DEPTH {
                        return Err(RuntimeError::new(Problem::WrittenTooDeep {
                            max: BigInt::from(MAX_COMPARE_DEPTH),
                        }));
                    }
                    if map.is_empty() {
                        sink.emit(SpanKind::Delimiter, "{}");
                        continue;
                    }
                    sink.emit(SpanKind::Delimiter, "{");
                    if indented {
                        sink.emit(SpanKind::Whitespace, "\n");
                    }
                    let child_indent = "  ".repeat(indent_level + 1);
                    let close_indent = "  ".repeat(indent_level);

                    stack.push(WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
                    if indented {
                        stack.push(WriteTask::Emit(
                            SpanKind::Whitespace,
                            Cow::Owned(close_indent),
                        ));
                    }
                    let total = map.len();
                    for (idx, (k, v)) in map.iter().enumerate().rev() {
                        if indented {
                            stack.push(WriteTask::Emit(SpanKind::Whitespace, Cow::Borrowed("\n")));
                        }
                        if idx + 1 < total {
                            stack.push(WriteTask::Emit(SpanKind::Punctuation, Cow::Borrowed(",")));
                        }
                        stack.push(WriteTask::Value {
                            val: v,
                            indent_level: indent_level + 1,
                            depth: next_depth,
                        });
                        if indented {
                            stack.push(WriteTask::Emit(SpanKind::Whitespace, Cow::Borrowed(" ")));
                        }
                        stack.push(WriteTask::Emit(SpanKind::Punctuation, Cow::Borrowed(":")));
                        stack.push(WriteTask::Emit(
                            SpanKind::Key,
                            Cow::Owned(format_key(k, indented)),
                        ));
                        if indented {
                            stack.push(WriteTask::Emit(
                                SpanKind::Whitespace,
                                Cow::Owned(child_indent.clone()),
                            ));
                        }
                    }
                }
                RuntimeValue::RuntimePickle(inner) => {
                    let next_depth = depth + 1;
                    if check_write_depth && next_depth > MAX_COMPARE_DEPTH {
                        return Err(RuntimeError::new(Problem::WrittenTooDeep {
                            max: BigInt::from(MAX_COMPARE_DEPTH),
                        }));
                    }
                    let (tag, payload) = inner.as_ref();
                    let tag_text = format_debug_tag(tag, true, indented);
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
                        stack.push(WriteTask::Value {
                            val: payload,
                            indent_level,
                            depth: next_depth,
                        });
                    } else {
                        sink.emit(SpanKind::Delimiter, "(");
                        stack.push(WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed(")")));
                        stack.push(WriteTask::Value {
                            val: payload,
                            indent_level,
                            depth: next_depth,
                        });
                    }
                }
            },
        }
    }
    Ok(())
}

fn write_identity_object(
    class_name: &'static str,
    iota_name: Option<&Wtf8String>,
    id: i64,
    mode: FormatMode,
    indented: bool,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    if matches!(mode, FormatMode::Fval1 { .. }) {
        return Err(RuntimeError::new(Problem::ClassNotWritable {
            format_name: Wtf8String::from("fval1"),
            class_name: Wtf8String::from(class_name),
        }));
    }
    let class_wtf8 = Wtf8String::from(class_name);
    sink.emit(
        SpanKind::Type,
        &format!("#{}", format_name(&class_wtf8, indented)),
    );
    sink.emit(SpanKind::Delimiter, "(");
    match iota_name {
        Some(name) => sink.emit(SpanKind::Symbol, &format_key(name, indented)),
        None => sink.emit(SpanKind::Int, &id.to_string()),
    }
    sink.emit(SpanKind::Delimiter, ")");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{RuntimeArrayBuilder, RuntimeValue};

    #[test]
    fn drops_deep_runtime_containers_iteratively_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let mut val = RuntimeValue::Intrinsics(0);
                for _ in 0..200_000 {
                    let mut b = RuntimeArrayBuilder::new();
                    b.push(val).unwrap();
                    val = b.finish().unwrap();
                }
                drop(val);
            })
            .expect("spawn 1 MiB thread");
        handle
            .join()
            .expect("1 MiB thread dropped deep RuntimeArray cleanly");
    }
}
