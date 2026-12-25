//! Runtime values combining pure data ([`Value`]) and identity-bearing objects
//! (`Iota`, `Class`/metaclass, `Intrinsics`, `OutputStream`), based on the JS
//! reference's `FabricClass`, `FabricObject`, `FabricIota`, and `Fval1Writer`.

use std::borrow::Cow;
use std::cmp::Ordering;
use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::io::{self, Write};
use std::mem;
use std::ops::Range;
use std::slice;
use std::sync::{Arc, Mutex};

use flan_data_model::{
    ArrayItem, FabricArray, FabricArrayBuilder, FabricMessage, FabricPickle, FabricRecord,
    IntraCompare, MAX_ARRAY_LENGTH, MAX_COMPARE_DEPTH, MAX_SYMBOL_LENGTH, Problem, RuntimeError,
    Value,
};
use flan_fval1::internal::{
    format_debug_tag, format_key, format_name, with_debug_limit_sink, write_cut_container,
    write_value_at_indent_step_and_depth_with_limits,
};
use flan_fval1::{DebugLimits, FormatMode, Layout, OutputSink, SpanKind, TextSink};
use flan_tty::{Palette, RenderWidth};
use flan_util::{FlanStringAtom, Span, content_of_string, last_in, shares_storage};
use num_bigint::BigInt;

use crate::formats::reader::FormatReaderHandle;
use crate::heap::{
    BreakerHandle, BreakerId, FuncHandle, FuncId, GuardHandle, GuardId, SessionHeap,
    UserClassHandle, UserClassId, UserObjectHandle, UserObjectId,
};
use crate::problem_err;
use crate::session::EvalError;
use crate::streams::{
    FileSystemHandle, InputStreamHandle, RewindableInputStreamHandle, StreamMarkHandle,
    stream_object_name,
};
use crate::system_iotas;
use crate::vats::{ForwarderHandle, VatId, VatObjHandle, VatsHandle};

/// An identity-bearing `Iota` value with a unique sequence number and optional
/// name.
#[derive(Clone, Debug)]
pub struct IotaObject {
    /// Monotonic sequence number (negative for shared built-ins, non-negative
    /// for vat-allocated iotas).
    pub id: i64,
    /// Optional human-readable name (e.g., `"stdout"`).
    pub name: Option<FlanStringAtom>,
    /// Vat that owns this `Iota`, or [`VatId::SHARED`] for a built-in shared
    /// by every vat.
    pub vat_id: VatId,
    /// Original `(origin_vat, origin_id)` when this `Iota` is a cross-vat
    /// stand-in, or `None` for a native or shared `Iota`.
    pub origin: Option<Box<(VatId, i64)>>,
}

impl IotaObject {
    /// Constructs a vat-owned native `Iota`.
    pub const fn in_vat(id: i64, vat_id: VatId, name: Option<FlanStringAtom>) -> Self {
        Self {
            id,
            name,
            vat_id,
            origin: None,
        }
    }

    /// Constructs a shared built-in `Iota` (crosses as itself across all vats).
    pub const fn shared(id: i64, name: Option<FlanStringAtom>) -> Self {
        Self {
            id,
            name,
            vat_id: VatId::SHARED,
            origin: None,
        }
    }

    /// Constructs a stand-in `Iota` in `vat_id` standing for
    /// `(origin_vat, origin_id)`.
    pub fn stand_in(
        id: i64,
        vat_id: VatId,
        name: Option<FlanStringAtom>,
        origin_vat: VatId,
        origin_id: i64,
    ) -> Self {
        Self {
            id,
            name,
            vat_id,
            origin: Some(Box::new((origin_vat, origin_id))),
        }
    }

    /// Returns `true` if this `Iota` belongs to a built-in shared by every vat.
    #[inline]
    pub const fn is_shared(&self) -> bool {
        self.vat_id.0 == VatId::SHARED.0
    }

    /// Returns the original `(origin_vat, origin_id)` if this `Iota` is a
    /// cross-vat stand-in.
    #[inline]
    pub fn origin(&self) -> Option<(VatId, i64)> {
        self.origin.as_deref().copied()
    }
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
    /// `Breaker`
    Breaker,
    /// `DataFormat`
    DataFormat,
    /// `DebugFormat`
    DebugFormat,
    /// `Debugger`
    Debugger,
    /// `DebuggerFormat`
    DebuggerFormat,
    /// `FileSystem`
    FileSystem,
    /// `FlanCodeFormat`
    FlanCodeFormat,
    /// `FormatReader`
    FormatReader,
    /// `Forwarder`
    Forwarder,
    /// `Function`
    Function,
    /// `Guard`
    Guard,
    /// `InputStream`
    InputStream,
    /// `OutputStream`
    OutputStream,
    /// `Intrinsics`
    Intrinsics,
    /// `RewindableInputStream`
    RewindableInputStream,
    /// `StreamMark`
    StreamMark,
    /// `StringFormat`
    StringFormat,
    /// `Terminal`
    Terminal,
    /// `ValueFormat`
    ValueFormat,
    /// `Vat`
    Vat,
    /// `Vats`
    Vats,
}

impl BuiltinClass {
    /// All 41 built-in classes exposed in `core:base` (matching `CoreSources.#BASE`).
    pub const ALL: &[Self] = &[
        Self::Any,
        Self::Array,
        Self::Blob,
        Self::Boolean,
        Self::Breaker,
        Self::Class,
        Self::DataFormat,
        Self::DebugFormat,
        Self::Debugger,
        Self::DebuggerFormat,
        Self::Error,
        Self::FileSystem,
        Self::FlanCodeFormat,
        Self::Float,
        Self::FormatReader,
        Self::Forwarder,
        Self::Function,
        Self::Guard,
        Self::Hash,
        Self::InputStream,
        Self::Int,
        Self::Intrinsics,
        Self::Iota,
        Self::Message,
        Self::Null,
        Self::Object,
        Self::OutputStream,
        Self::Pickle,
        Self::Quant,
        Self::Record,
        Self::RewindableInputStream,
        Self::StreamMark,
        Self::String,
        Self::StringFormat,
        Self::Symbol,
        Self::Terminal,
        Self::Undefined,
        Self::Value,
        Self::ValueFormat,
        Self::Vat,
        Self::Vats,
    ];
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
            Self::Breaker => "Breaker",
            Self::DataFormat => "DataFormat",
            Self::DebugFormat => "DebugFormat",
            Self::Debugger => "Debugger",
            Self::DebuggerFormat => "DebuggerFormat",
            Self::FileSystem => "FileSystem",
            Self::FlanCodeFormat => "FlanCodeFormat",
            Self::FormatReader => "FormatReader",
            Self::Forwarder => "Forwarder",
            Self::Function => "Function",
            Self::Guard => "Guard",
            Self::InputStream => "InputStream",
            Self::OutputStream => "OutputStream",
            Self::Intrinsics => "Intrinsics",
            Self::RewindableInputStream => "RewindableInputStream",
            Self::StreamMark => "StreamMark",
            Self::StringFormat => "StringFormat",
            Self::Terminal => "Terminal",
            Self::ValueFormat => "ValueFormat",
            Self::Vat => "Vat",
            Self::Vats => "Vats",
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

    /// Returns the sequence number of this built-in class.
    pub fn id(self) -> i64 {
        system_iotas::class_id(self.name())
    }

    /// Returns the sequence number of this class's metaclass.
    pub fn metaclass_id(self) -> i64 {
        system_iotas::metaclass_id(self.name())
    }

    /// Returns this class's superclass, or `None` for `Any`.
    pub const fn superclass(self) -> Option<Self> {
        match self {
            Self::Any => None,
            Self::Value | Self::Object | Self::Iota => Some(Self::Any),
            Self::Class
            | Self::DataFormat
            | Self::Debugger
            | Self::Error
            | Self::FileSystem
            | Self::FormatReader
            | Self::Forwarder
            | Self::Breaker
            | Self::Function
            | Self::Guard
            | Self::InputStream
            | Self::OutputStream
            | Self::Intrinsics
            | Self::StreamMark
            | Self::Terminal
            | Self::Vat
            | Self::Vats => Some(Self::Object),
            Self::DebugFormat
            | Self::DebuggerFormat
            | Self::FlanCodeFormat
            | Self::StringFormat
            | Self::ValueFormat => Some(Self::DataFormat),
            Self::RewindableInputStream => Some(Self::InputStream),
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

/// A built-in or user-defined class or its Smalltalk-style metaclass
/// (`FabricClass` / `FabricUserClass`).
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ClassObject {
    /// A built-in class (`Any`, `Int`, `OutputStream`, `Class`, etc.).
    Class(BuiltinClass),
    /// The metaclass of a built-in class (`metaclass Int`, `metaclass Any`, ...).
    Metaclass(BuiltinClass),
    /// A user-defined class created by a `class` statement or expression.
    UserClass(UserClassHandle),
    /// The metaclass of a user-defined class (`metaclass Point`, ...).
    UserMetaclass(UserClassHandle),
}

impl Drop for ClassObject {
    fn drop(&mut self) {
        let mut cur = match self {
            Self::UserClass(h) | Self::UserMetaclass(h) => h.take_superclass_if_unique(),
            Self::Class(_) | Self::Metaclass(_) => None,
        };
        while let Some(mut next) = cur {
            cur = match &mut next {
                Self::UserClass(h) | Self::UserMetaclass(h) => h.take_superclass_if_unique(),
                Self::Class(_) | Self::Metaclass(_) => None,
            };
        }
    }
}

impl ClassObject {
    /// Returns this class's own name (`"Int"`, `"Point"`, `"metaclass Int"`,
    /// etc.) as UTF-8 (lossy only for unpaired-surrogate user class names).
    pub fn name(&self) -> Cow<'static, str> {
        match self {
            Self::Class(c) => Cow::Borrowed(c.name()),
            Self::Metaclass(c) => Cow::Owned(format!("metaclass {}", c.name())),
            Self::UserClass(h) => Cow::Owned(h.name.to_string_lossy().into_owned()),
            Self::UserMetaclass(h) => Cow::Owned(h.meta_name.to_string_lossy().into_owned()),
        }
    }

    /// Returns this class's own name exactly, unpaired surrogates included.
    pub fn name_atom(&self) -> FlanStringAtom {
        match self {
            Self::Class(c) => FlanStringAtom::from(c.name()),
            Self::Metaclass(c) => FlanStringAtom::from(format!("metaclass {}", c.name())),
            Self::UserClass(h) => h.name.clone(),
            Self::UserMetaclass(h) => h.meta_name.clone(),
        }
    }

    /// Returns the name of this class's `iota`, or `None` for an anonymous
    /// user class or metaclass.
    pub fn iota_name(&self) -> Option<FlanStringAtom> {
        match self {
            Self::Class(c) => Some(FlanStringAtom::from(c.name())),
            Self::Metaclass(c) => Some(FlanStringAtom::from(format!("metaclass {}", c.name()))),
            Self::UserClass(h) => h.iota_name.clone(),
            Self::UserMetaclass(h) => h.meta_iota_name.clone(),
        }
    }

    /// Returns this class's class (`C.class` = `metaclass C`;
    /// `(metaclass C).class` = `Class`).
    pub fn class_of(&self) -> Self {
        match self {
            Self::Class(c) => Self::Metaclass(*c),
            Self::Metaclass(_) | Self::UserMetaclass(_) => Self::Class(BuiltinClass::Class),
            Self::UserClass(h) => Self::UserMetaclass(h.clone()),
        }
    }

    /// Returns the name of this class's class (`"metaclass Int"` for `Int`;
    /// `"Class"` for `metaclass Int`).
    pub fn class_name(&self) -> Cow<'static, str> {
        self.class_of().name()
    }

    /// Returns the name of this class's class exactly, unpaired surrogates included.
    pub fn class_name_atom(&self) -> FlanStringAtom {
        self.class_of().name_atom()
    }

    /// Returns this class's superclass (`None` only for `Any`;
    /// `(metaclass Any).superclass` = `Class`).
    pub fn superclass(&self) -> Option<Self> {
        match self {
            Self::Class(c) => c.superclass().map(Self::Class),
            Self::Metaclass(BuiltinClass::Any) => Some(Self::Class(BuiltinClass::Class)),
            Self::Metaclass(c) => c.superclass().map(Self::Metaclass),
            Self::UserClass(h) => Some((*h.superclass).clone()),
            Self::UserMetaclass(h) => Some(h.superclass.class_of()),
        }
    }

    /// Returns this class's sequence number.
    pub fn iota_id(&self) -> i64 {
        match self {
            Self::Class(c) => c.id(),
            Self::Metaclass(c) => c.metaclass_id(),
            Self::UserClass(h) => h.iota,
            Self::UserMetaclass(h) => h.meta_iota,
        }
    }

    /// Returns whether `val` is an instance of `self` (`val instanceof self`).
    pub fn is_instance(&self, val: &RuntimeValue) -> bool {
        let mut cur = Some(val.class_object());
        while let Some(c) = cur {
            if self == &c {
                return true;
            }
            cur = c.superclass();
        }
        false
    }

    /// Returns this class's [`IotaObject`].
    pub fn iota(&self) -> IotaObject {
        match self {
            Self::Class(_) | Self::Metaclass(_) => {
                IotaObject::shared(self.iota_id(), self.iota_name())
            }
            Self::UserClass(h) => IotaObject::in_vat(h.iota, h.vat_id, h.iota_name.clone()),
            Self::UserMetaclass(h) => {
                IotaObject::in_vat(h.meta_iota, h.vat_id, h.meta_iota_name.clone())
            }
        }
    }
}

/// Error returned by a host [`StreamWriter`] when writing or flushing fails.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StreamWriteError {
    /// The stream's reader has gone away (`EPIPE`): ends the run at once,
    /// quietly, with exit status 141.
    ReaderGone,
    /// Writing was interrupted by the host (for example, `Ctrl-C` in an
    /// interactive session).
    Interrupted,
    /// Any other host write or flush failure, reported as catchable
    /// `core.problem.StreamWriteFailed@1 { objectName?, why }`.
    ///
    /// When `stream` is `Some(name)` (for example, `"stdout"` when flushing
    /// held-back stdout fails during a write to `stderr`), it overrides the
    /// target handle's own name so the error blames the failing stream.
    Failed {
        /// Optional name of the stream whose write or flush failed.
        stream: Option<String>,
        /// Host error code or reason string (e.g., `"EBADF"`).
        why: String,
    },
}

impl StreamWriteError {
    /// Creates a [`StreamWriteError::Failed`] without overriding the stream
    /// name.
    pub fn failed(why: impl Into<String>) -> Self {
        Self::Failed {
            stream: None,
            why: why.into(),
        }
    }

    /// Creates a [`StreamWriteError::Failed`] attributed to a specific stream
    /// name (such as `"stdout"` or `"stderr"`).
    pub fn failed_on(stream: impl Into<String>, why: impl Into<String>) -> Self {
        Self::Failed {
            stream: Some(stream.into()),
            why: why.into(),
        }
    }
}

/// Host sink backing an [`OutputStreamHandle`].
pub trait StreamWriter: Send {
    /// Writes text from `printStr` / `printValue` (a host may buffer `stdout`
    /// until flushed before another stream write or end-of-run).
    fn write_text(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError>;

    /// Writes raw bytes from `writeBytes` immediately (flushing any held-back
    /// output first when needed).
    fn write_bytes(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.write_text(bytes)?;
        self.flush()
    }

    /// Flushes any buffered output.
    fn flush(&mut self) -> Result<(), StreamWriteError>;

    /// Closes the underlying descriptor/file if owned. Default is a no-op
    /// (standard streams keep their OS descriptors open).
    fn close(&mut self) {}

    /// Returns whether the underlying host stream has been closed externally
    /// (for example, `fvi`'s `-` result file once `stdout` is closed).
    fn is_closed(&self) -> bool {
        false
    }

    /// Resolves default `(Option<Palette>, RenderWidth)` for value writes when
    /// the caller omits `palette` and/or `width`. Default returns no palette
    /// and unlimited width (matching a non-terminal stream with no `--tty`).
    fn default_print_style(
        &mut self,
        _explicit_palette: bool,
        explicit_width: Option<RenderWidth>,
    ) -> (Option<Palette>, RenderWidth) {
        (None, explicit_width.unwrap_or(RenderWidth::Unlimited))
    }
}

/// Maps a standard POSIX errno number to its symbolic code name when known.
fn posix_errno_name(code: i32) -> Option<&'static str> {
    match code {
        1 => Some("EPERM"),
        5 => Some("EIO"),
        6 => Some("ENXIO"),
        9 => Some("EBADF"),
        11 => Some("EAGAIN"),
        12 => Some("ENOMEM"),
        13 => Some("EACCES"),
        22 => Some("EINVAL"),
        27 => Some("EFBIG"),
        28 => Some("ENOSPC"),
        30 => Some("EROFS"),
        32 => Some("EPIPE"),
        #[cfg(target_os = "macos")]
        35 => Some("EAGAIN"),
        #[cfg(target_os = "macos")]
        69 => Some("EDQUOT"),
        #[cfg(not(target_os = "macos"))]
        122 => Some("EDQUOT"),
        _ => None,
    }
}

/// Converts a [`std::io::Error`] from a host write or flush into a
/// [`StreamWriteError`].
pub fn io_error_to_stream_error(err: io::Error) -> StreamWriteError {
    if err.kind() == io::ErrorKind::BrokenPipe || err.raw_os_error() == Some(32) {
        return StreamWriteError::ReaderGone;
    }
    if let Some(code) = err.raw_os_error() {
        if let Some(name) = posix_errno_name(code) {
            return StreamWriteError::failed(name);
        }
        return StreamWriteError::failed(format!("ERRNO_{code}"));
    }
    let msg = err.to_string();
    let why = if msg.is_empty() {
        "write failed".to_string()
    } else {
        msg
    };
    StreamWriteError::failed(why)
}

/// Adapts any [`Write`] + [`Send`] sink into a [`StreamWriter`], surfacing
/// both write and flush failures.
pub struct IoStreamWriter<W: Write + Send>(pub W);

impl<W: Write + Send + 'static> IoStreamWriter<W> {
    /// Boxes `writer` as a `Box<dyn StreamWriter>`.
    pub fn boxed(writer: W) -> Box<dyn StreamWriter> {
        Box::new(Self(writer))
    }
}

impl<W: Write + Send> StreamWriter for IoStreamWriter<W> {
    fn write_text(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.0.write_all(bytes).map_err(io_error_to_stream_error)?;
        self.0.flush().map_err(io_error_to_stream_error)
    }

    fn write_bytes(&mut self, bytes: &[u8]) -> Result<(), StreamWriteError> {
        self.0.write_all(bytes).map_err(io_error_to_stream_error)?;
        self.0.flush().map_err(io_error_to_stream_error)
    }

    fn flush(&mut self) -> Result<(), StreamWriteError> {
        self.0.flush().map_err(io_error_to_stream_error)
    }
}

struct OutputStreamState {
    closed: bool,
    is_terminal: bool,
    columns: Option<usize>,
    writer: Box<dyn StreamWriter>,
}

/// Handle to a Flan `OutputStream` (`stdout`, `stderr`, or an in-memory buffer
/// for tests).
#[derive(Clone)]
pub struct OutputStreamHandle {
    id: i64,
    uid: u64,
    vat_id: VatId,
    name: FlanStringAtom,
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
        name: impl Into<FlanStringAtom>,
        writer: Box<dyn Write + Send>,
        is_terminal: bool,
        columns: Option<usize>,
    ) -> Self {
        Self::with_stream_writer(
            id,
            name,
            Box::new(IoStreamWriter(writer)),
            is_terminal,
            columns,
        )
    }

    /// Creates an output stream backed by a custom [`StreamWriter`].
    pub fn with_stream_writer(
        id: i64,
        name: impl Into<FlanStringAtom>,
        writer: Box<dyn StreamWriter>,
        is_terminal: bool,
        columns: Option<usize>,
    ) -> Self {
        Self::with_stream_writer_in_vat(id, VatId::ROOT, name, writer, is_terminal, columns)
    }

    /// Creates an output stream owned by `vat_id` backed by a custom
    /// [`StreamWriter`].
    pub(crate) fn with_stream_writer_in_vat(
        id: i64,
        vat_id: VatId,
        name: impl Into<FlanStringAtom>,
        writer: Box<dyn StreamWriter>,
        is_terminal: bool,
        columns: Option<usize>,
    ) -> Self {
        Self {
            id,
            uid: 0,
            vat_id,
            name: name.into(),
            state: Arc::new(Mutex::new(OutputStreamState {
                closed: false,
                is_terminal,
                columns,
                writer,
            })),
        }
    }

    /// Remakes this output stream in another vat, sharing the underlying
    /// [`OutputStreamState`] (writer, closed state, terminal metadata).
    pub(crate) fn remake(&self, id: i64, uid: u64, vat_id: VatId) -> Self {
        Self {
            id,
            uid,
            vat_id,
            name: self.name.clone(),
            state: Arc::clone(&self.state),
        }
    }

    /// Returns this stream's unique sequence number.
    pub const fn id(&self) -> i64 {
        self.id
    }

    /// Returns this handle's disambiguating UID (non-zero for internal remakes).
    pub const fn uid(&self) -> u64 {
        self.uid
    }

    /// Returns the vat that owns this stream handle.
    pub const fn vat_id(&self) -> VatId {
        self.vat_id
    }

    /// Returns this stream's name (`stdout`, `stderr`, etc.).
    pub fn name(&self) -> &FlanStringAtom {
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
        let mut guard = self.state.lock().expect("stream mutex not poisoned");
        if !guard.closed {
            guard.closed = true;
            guard.writer.close();
        }
    }

    /// Returns whether this stream has been closed.
    pub fn is_closed(&self) -> bool {
        let guard = self.state.lock().expect("stream mutex not poisoned");
        guard.closed || guard.writer.is_closed()
    }

    /// Resolves the stream's default `(Option<Palette>, RenderWidth)` for a
    /// formatted write, failing with [`Problem::StreamClosed`] if the stream is
    /// already closed (without querying any terminal).
    pub(crate) fn resolve_default_style(
        &self,
        explicit_palette: bool,
        explicit_width: Option<RenderWidth>,
    ) -> Result<(Option<Palette>, RenderWidth), EvalError> {
        let mut guard = self.state.lock().expect("stream mutex not poisoned");
        if guard.closed || guard.writer.is_closed() {
            return Err(EvalError::Runtime(problem_err(Problem::StreamClosed {
                object_name: stream_object_name(&self.name),
                kind: FlanStringAtom::from("output"),
            })));
        }
        Ok(guard
            .writer
            .default_print_style(explicit_palette, explicit_width))
    }

    /// Fails with [`Problem::StreamClosed`] if this stream has been closed.
    pub fn check_open(&self) -> Result<(), EvalError> {
        let guard = self.state.lock().expect("stream mutex not poisoned");
        if guard.closed || guard.writer.is_closed() {
            return Err(EvalError::Runtime(problem_err(Problem::StreamClosed {
                object_name: stream_object_name(&self.name),
                kind: FlanStringAtom::from("output"),
            })));
        }
        Ok(())
    }

    fn map_write_error(&self, err: StreamWriteError) -> EvalError {
        match err {
            StreamWriteError::ReaderGone => EvalError::ReaderGone,
            StreamWriteError::Interrupted => EvalError::Interrupted,
            StreamWriteError::Failed { stream, why } => {
                let why = if why.is_empty() {
                    "write failed".to_string()
                } else {
                    why
                };
                let raw_name = stream
                    .map(FlanStringAtom::from)
                    .unwrap_or_else(|| self.name.clone());
                EvalError::Runtime(problem_err(Problem::StreamWriteFailed {
                    object_name: stream_object_name(&raw_name),
                    why: FlanStringAtom::from(why),
                }))
            }
        }
    }

    /// Writes text from `printStr` / `printValue` to this stream, failing if
    /// closed or if the host write/flush fails.
    pub fn print_str(&self, bytes: &[u8]) -> Result<(), EvalError> {
        let mut guard = self.state.lock().expect("stream mutex not poisoned");
        if guard.closed || guard.writer.is_closed() {
            return Err(EvalError::Runtime(problem_err(Problem::StreamClosed {
                object_name: stream_object_name(&self.name),
                kind: FlanStringAtom::from("output"),
            })));
        }
        guard
            .writer
            .write_text(bytes)
            .map_err(|e| self.map_write_error(e))
    }

    /// Writes raw bytes from `writeBytes` to this stream, failing if closed or
    /// if the host write/flush fails.
    pub fn write_bytes(&self, bytes: &[u8]) -> Result<(), EvalError> {
        let mut guard = self.state.lock().expect("stream mutex not poisoned");
        if guard.closed || guard.writer.is_closed() {
            return Err(EvalError::Runtime(problem_err(Problem::StreamClosed {
                object_name: stream_object_name(&self.name),
                kind: FlanStringAtom::from("output"),
            })));
        }
        guard
            .writer
            .write_bytes(bytes)
            .map_err(|e| self.map_write_error(e))
    }

    /// Flushes any buffered bytes on this stream.
    pub fn flush(&self) -> Result<(), EvalError> {
        let mut guard = self.state.lock().expect("stream mutex not poisoned");
        guard.writer.flush().map_err(|e| self.map_write_error(e))
    }
}

/// Runtime array, which may have holes, holding at least one element which isn't
/// data. A slice of one shares its storage, where [that is
/// right](flan_util::sharing).
pub struct SparseRuntimeArray {
    /// The storage: elements in the order of their indexes, each with its index.
    stored: Arc<Vec<(usize, RuntimeValue)>>,
    /// Which elements of `stored` are in this array, by position.
    shown: Range<usize>,
    /// How much more the index of each is in `stored` than in this array.
    start: usize,
    /// The length, holes included.
    len: usize,
    /// The position in `stored` of the last element in this array which isn't
    /// data.
    last_object: usize,
}

impl SparseRuntimeArray {
    /// Creates an array from its elements, at least one of which isn't data, in
    /// the order of their indexes.
    fn new(len: usize, entries: Vec<(usize, RuntimeValue)>) -> Self {
        let last_object = entries
            .iter()
            .rposition(|(_, value)| !matches!(value, RuntimeValue::Data(_)))
            .expect("not all data");
        Self {
            shown: 0..entries.len(),
            stored: Arc::new(entries),
            start: 0,
            len,
            last_object,
        }
    }

    /// Total length including holes.
    pub const fn len(&self) -> usize {
        self.len
    }

    /// Returns `true` if the array has zero length.
    pub const fn is_empty(&self) -> bool {
        self.len == 0
    }

    /// Number of present (non-hole) elements.
    pub fn size(&self) -> usize {
        self.shown.len()
    }

    /// Present `(index, &RuntimeValue)` entries in ascending index order.
    pub fn entries(&self) -> RuntimeEntries<'_> {
        self.entries_from(0)
    }

    /// The part of [`entries`](Self::entries) at or after index `from`, found
    /// by binary search.
    pub fn entries_from(&self, from: usize) -> RuntimeEntries<'_> {
        RuntimeEntries {
            stored: self.stored[self.position(from)..self.shown.end].iter(),
            start: self.start,
        }
    }

    /// Returns the `pos`-th present entry, not counting holes, or `None` if there
    /// are no more than `pos`.
    pub fn present_at(&self, pos: usize) -> Option<(usize, &RuntimeValue)> {
        self.stored[self.shown.clone()]
            .get(pos)
            .map(|(index, value)| (index - self.start, value))
    }

    /// Looks up the element at `index`, returning `None` for out-of-bounds or
    /// holes.
    pub fn get(&self, index: usize) -> Option<&RuntimeValue> {
        self.entries_from(index)
            .next()
            .filter(|(i, _)| *i == index)
            .map(|(_, value)| value)
    }

    /// Returns the elements and holes in `from..to`, as an array.
    pub(crate) fn slice(&self, from: usize, to: usize) -> Result<RuntimeValue, RuntimeError> {
        let shown = self.position(from)..self.position(to);
        let last_object = last_in(
            &self.stored,
            shown.clone(),
            self.last_object,
            |(_, value)| !matches!(value, RuntimeValue::Data(_)),
        );

        if let Some(last_object) = last_object
            && shares_storage(shown.len(), self.stored.len())
        {
            return Ok(RuntimeValue::RuntimeArray(Arc::new(Self {
                stored: Arc::clone(&self.stored),
                shown,
                start: self.start + from,
                len: to - from,
                last_object,
            })));
        }

        let mut builder = RuntimeArrayBuilder::with_capacity(shown.len());
        for (index, value) in self.entries_from(from).take(shown.len()) {
            builder.push_holes(index - from - builder.len())?;
            builder.push(value.clone())?;
        }
        builder.push_holes(to - from - builder.len())?;
        builder.finish()
    }

    /// Returns the position in `stored` of the first element at or after `index`
    /// in this array, or the end of this array's.
    fn position(&self, index: usize) -> usize {
        let shown = &self.stored[self.shown.clone()];
        self.shown.start + shown.partition_point(|(i, _)| i - self.start < index)
    }
}

/// Iterator over the elements of a [`SparseRuntimeArray`], each with its index.
#[derive(Clone)]
pub struct RuntimeEntries<'a> {
    stored: slice::Iter<'a, (usize, RuntimeValue)>,
    start: usize,
}

impl<'a> Iterator for RuntimeEntries<'a> {
    type Item = (usize, &'a RuntimeValue);

    fn next(&mut self) -> Option<Self::Item> {
        let (index, value) = self.stored.next()?;
        Some((index - self.start, value))
    }

    fn size_hint(&self) -> (usize, Option<usize>) {
        self.stored.size_hint()
    }
}

impl ExactSizeIterator for RuntimeEntries<'_> {}

impl RuntimeContainer for SparseRuntimeArray {
    fn move_containers(&mut self, stack: &mut Vec<RuntimeValue>) {
        // What another slice shares is dropped with the last which does.
        for (_, value) in Arc::get_mut(&mut self.stored).into_iter().flatten() {
            move_container(value, stack);
        }
    }
}

impl Drop for SparseRuntimeArray {
    fn drop(&mut self) {
        drop_contents(self);
    }
}

/// Builder for arrays of [`RuntimeValue`]. It holds plain data for as long as
/// every element put in it is data, so that making one array of data from
/// another copies no value into a [`RuntimeValue`] and back.
pub(crate) enum RuntimeArrayBuilder {
    /// Elements which are all data.
    Data(FabricArrayBuilder),
    /// Elements of any kind, once one which isn't data has been put in, each with
    /// its index.
    Runtime {
        len: usize,
        entries: Vec<(usize, RuntimeValue)>,
    },
}

impl RuntimeArrayBuilder {
    /// Creates an empty builder.
    pub(crate) fn new() -> Self {
        Self::Data(FabricArrayBuilder::new())
    }

    /// Creates an empty builder with room for `size` elements, not counting
    /// holes, while they are all data.
    pub(crate) fn with_capacity(size: usize) -> Self {
        Self::Data(FabricArrayBuilder::with_capacity(size))
    }

    /// Returns the length so far, holes included.
    pub(crate) fn len(&self) -> usize {
        match self {
            Self::Data(builder) => builder.len(),
            Self::Runtime { len, .. } => *len,
        }
    }

    /// Appends one element.
    pub(crate) fn push(&mut self, value: RuntimeValue) -> Result<(), RuntimeError> {
        let len = self.len();
        if len >= MAX_ARRAY_LENGTH {
            return Err(RuntimeError::array_too_long());
        }
        match (&mut *self, value) {
            (Self::Data(builder), RuntimeValue::Data(value)) => builder.push_value(value)?,
            (Self::Data(builder), value) => {
                let mut entries: Vec<_> = mem::take(builder)
                    .into_entries()
                    .into_iter()
                    .map(|(i, v)| (i, RuntimeValue::Data(v)))
                    .collect();
                entries.push((len, value));
                *self = Self::Runtime {
                    len: len + 1,
                    entries,
                };
            }
            (Self::Runtime { len, entries }, value) => {
                entries.push((*len, value));
                *len += 1;
            }
        }
        Ok(())
    }

    /// Appends `count` holes.
    pub(crate) fn push_holes(&mut self, count: usize) -> Result<(), RuntimeError> {
        match self {
            Self::Data(builder) => builder.push_holes(count as u64)?,
            Self::Runtime { len, .. } => {
                *len = len
                    .checked_add(count)
                    .filter(|&n| n <= MAX_ARRAY_LENGTH)
                    .ok_or_else(RuntimeError::array_too_long)?;
            }
        }
        Ok(())
    }

    /// Appends the elements and holes of `arr`.
    pub(crate) fn extend_from_runtime(&mut self, arr: &RuntimeValue) -> Result<(), RuntimeError> {
        match arr {
            RuntimeValue::Data(Value::Array(a)) => {
                for item in a.items() {
                    match item {
                        ArrayItem::Value { value, .. } => {
                            self.push(RuntimeValue::Data(value.clone()))?;
                        }
                        ArrayItem::Holes { count, .. } => self.push_holes(count)?,
                    }
                }
            }
            RuntimeValue::RuntimeArray(a) => {
                let start = self.len();
                for (index, value) in a.entries() {
                    self.push_holes(start + index - self.len())?;
                    self.push(value.clone())?;
                }
                self.push_holes(start + a.len() - self.len())?;
            }
            _ => unreachable!("extend_from_runtime expects an Array"),
        }
        Ok(())
    }

    /// Makes an array of length `len` from its elements by index.
    pub(crate) fn from_sparse_map(
        len: usize,
        map: BTreeMap<usize, RuntimeValue>,
    ) -> Result<RuntimeValue, RuntimeError> {
        let mut builder = Self::new();
        for (index, value) in map {
            builder.push_holes(index - builder.len())?;
            builder.push(value)?;
        }
        builder.push_holes(len - builder.len())?;
        builder.finish()
    }

    /// Finishes building, and returns the array.
    pub(crate) fn finish(self) -> Result<RuntimeValue, RuntimeError> {
        Ok(match self {
            Self::Data(builder) => RuntimeValue::Data(Value::Array(builder.build())),
            Self::Runtime { len, entries } => {
                RuntimeValue::RuntimeArray(Arc::new(SparseRuntimeArray::new(len, entries)))
            }
        })
    }
}

/// Runtime `Record` holding at least one non-data [`RuntimeValue`]: a map,
/// which it dereferences to.
#[derive(Clone)]
pub struct RuntimeRecordObject(BTreeMap<FlanStringAtom, RuntimeValue>);

impl RuntimeRecordObject {
    /// Wraps a map of a record's properties.
    pub(crate) fn new(map: BTreeMap<FlanStringAtom, RuntimeValue>) -> Self {
        Self(map)
    }

    /// Copies the map of the record's properties.
    pub(crate) fn to_map(&self) -> BTreeMap<FlanStringAtom, RuntimeValue> {
        self.0.clone()
    }
}

impl std::ops::Deref for RuntimeRecordObject {
    type Target = BTreeMap<FlanStringAtom, RuntimeValue>;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl RuntimeContainer for RuntimeRecordObject {
    fn move_containers(&mut self, stack: &mut Vec<RuntimeValue>) {
        for value in self.0.values_mut() {
            move_container(value, stack);
        }
    }
}

impl Drop for RuntimeRecordObject {
    fn drop(&mut self) {
        drop_contents(self);
    }
}

/// Builder for records of [`RuntimeValue`]. It holds plain data for as long as
/// every value put in it is data, so that making one record of data from
/// another copies no value into a [`RuntimeValue`] and back.
pub(crate) enum RuntimeRecordBuilder {
    /// Properties which are all data.
    Data(BTreeMap<FlanStringAtom, Value>),
    /// Properties of any kind, once one which isn't data has been put in.
    Runtime(BTreeMap<FlanStringAtom, RuntimeValue>),
}

impl RuntimeRecordBuilder {
    /// Creates an empty builder.
    pub(crate) fn new() -> Self {
        Self::Data(BTreeMap::new())
    }

    /// Creates a builder which starts with the properties of `record`.
    pub(crate) fn from_record(record: &RuntimeValue) -> Self {
        match record {
            RuntimeValue::Data(Value::Record(r)) => Self::Data(r.to_map()),
            RuntimeValue::RuntimeRecord(r) => Self::Runtime(r.to_map()),
            _ => unreachable!("from_record expects a Record"),
        }
    }

    /// Puts in one property, in place of any which has the same key.
    pub(crate) fn insert(&mut self, key: FlanStringAtom, value: RuntimeValue) {
        match (&mut *self, value) {
            (Self::Data(map), RuntimeValue::Data(value)) => {
                map.insert(key, value);
            }
            (Self::Data(map), value) => {
                let mut map: BTreeMap<_, _> = mem::take(map)
                    .into_iter()
                    .map(|(k, v)| (k, RuntimeValue::Data(v)))
                    .collect();
                map.insert(key, value);
                *self = Self::Runtime(map);
            }
            (Self::Runtime(map), value) => {
                map.insert(key, value);
            }
        }
    }

    /// Puts in each property of `record`.
    pub(crate) fn extend_from_runtime(&mut self, record: &RuntimeValue) {
        match record {
            RuntimeValue::Data(Value::Record(r)) => {
                for (key, value) in r.iter() {
                    self.insert(key.clone(), RuntimeValue::Data(value.clone()));
                }
            }
            RuntimeValue::RuntimeRecord(r) => {
                for (key, value) in r.iter() {
                    self.insert(key.clone(), value.clone());
                }
            }
            _ => unreachable!("extend_from_runtime expects a Record"),
        }
    }

    /// Returns the number of properties.
    pub(crate) fn len(&self) -> usize {
        match self {
            Self::Data(map) => map.len(),
            Self::Runtime(map) => map.len(),
        }
    }

    /// Returns whether there is a property of the given key.
    pub(crate) fn contains_key(&self, key: &FlanStringAtom) -> bool {
        match self {
            Self::Data(map) => map.contains_key(key),
            Self::Runtime(map) => map.contains_key(key),
        }
    }

    /// Takes out the property of the given key, if there is one.
    pub(crate) fn remove(&mut self, key: &FlanStringAtom) {
        match self {
            Self::Data(map) => {
                map.remove(key);
            }
            Self::Runtime(map) => {
                map.remove(key);
            }
        }
    }

    /// Finishes building, and returns the record: of plain data if every value
    /// left in it is data.
    pub(crate) fn finish(self) -> Result<RuntimeValue, RuntimeError> {
        match self {
            Self::Data(map) => {
                let record = FabricRecord::from_map(map)?;
                Ok(RuntimeValue::Data(Value::Record(record)))
            }
            Self::Runtime(map) => RuntimeValue::from_record_map(map),
        }
    }
}

/// Runtime `Pickle` whose payload contains at least one identity-bearing
/// object.
#[derive(Clone)]
pub struct RuntimePickleObject {
    /// The pickle's tag.
    pub tag: FlanStringAtom,
    /// The pickle's payload.
    pub payload: RuntimeValue,
}

impl RuntimeContainer for RuntimePickleObject {
    fn move_containers(&mut self, stack: &mut Vec<RuntimeValue>) {
        move_container(&mut self.payload, stack);
    }
}

impl Drop for RuntimePickleObject {
    fn drop(&mut self) {
        drop_contents(self);
    }
}

/// Runtime `Message` whose arguments or keywords contain at least one
/// identity-bearing object.
///
/// Stores the original dense `Array` (`args`) and `Record` (`keywords`)
/// containers so container identity is preserved through `intrinsics.message`
/// construction and `.args`/`.keywords` reads.
#[derive(Clone)]
pub struct RuntimeMessageObject {
    /// Message method name.
    pub name: FlanStringAtom,
    /// Dense positional arguments container (`Data(Value::Array)` or
    /// `RuntimeArray`).
    pub args: RuntimeValue,
    /// Keyword arguments container (`Data(Value::Record)` or `RuntimeRecord`).
    pub keywords: RuntimeValue,
}

impl RuntimeMessageObject {
    /// Returns the number of positional arguments.
    pub fn args_len(&self) -> usize {
        match &self.args {
            RuntimeValue::Data(Value::Array(a)) => a.len(),
            RuntimeValue::RuntimeArray(a) => a.len(),
            _ => unreachable!("RuntimeMessageObject.args is always an Array"),
        }
    }

    /// Returns the number of keyword arguments.
    pub fn keywords_len(&self) -> usize {
        match &self.keywords {
            RuntimeValue::Data(Value::Record(r)) => r.len(),
            RuntimeValue::RuntimeRecord(r) => r.len(),
            _ => unreachable!("RuntimeMessageObject.keywords is always a Record"),
        }
    }

    /// Clones positional arguments into a dense `Vec<RuntimeValue>` (for
    /// `target(*message)` dispatch).
    pub(crate) fn args_vec(&self) -> Vec<RuntimeValue> {
        match &self.args {
            RuntimeValue::Data(Value::Array(a)) => a
                .items()
                .filter_map(|it| match it {
                    ArrayItem::Value { value, .. } => Some(RuntimeValue::Data(value.clone())),
                    ArrayItem::Holes { .. } => None,
                })
                .collect(),
            RuntimeValue::RuntimeArray(a) => a.entries().map(|(_, v)| v.clone()).collect(),
            _ => unreachable!("RuntimeMessageObject.args is always an Array"),
        }
    }

    /// Clones keyword arguments into a `BTreeMap` (for `target(*message)`
    /// dispatch).
    pub(crate) fn keywords_map(&self) -> BTreeMap<FlanStringAtom, RuntimeValue> {
        match &self.keywords {
            RuntimeValue::Data(Value::Record(r)) => r
                .iter()
                .map(|(k, v)| (k.clone(), RuntimeValue::Data(v.clone())))
                .collect(),
            RuntimeValue::RuntimeRecord(r) => r.to_map(),
            _ => unreachable!("RuntimeMessageObject.keywords is always a Record"),
        }
    }
}

impl RuntimeContainer for RuntimeMessageObject {
    fn move_containers(&mut self, stack: &mut Vec<RuntimeValue>) {
        move_container(&mut self.args, stack);
        move_container(&mut self.keywords, stack);
    }
}

impl Drop for RuntimeMessageObject {
    fn drop(&mut self) {
        drop_contents(self);
    }
}

/// A single captured stack frame (`{ builtIn?, name?, span }`) on an
/// [`ErrorObject`].
#[derive(Clone, Debug)]
pub struct RawStackFrame {
    /// Span of the expression or call site in this frame.
    pub span: Option<Span>,
    /// Function or method name, or `None` for anonymous functions, class code,
    /// and top-level frames.
    pub name: Option<FlanStringAtom>,
    /// Whether this frame is of a built-in method, built-in function, or
    /// system Flan function.
    pub built_in: bool,
}

/// Representation of an [`ErrorObject`]'s stack: either raw captured frames
/// (materialized lazily by `.stack`) or a validated user-provided `Array`.
#[derive(Clone, Debug)]
pub enum ErrorStack {
    /// Captured VM stack frames, innermost first.
    Raw(Vec<RawStackFrame>),
    /// Explicitly supplied stack `Array` (already validated).
    Value(FabricArray),
}

/// Runtime `Error` object (`BuiltinClass::Error`, superclass `Object`).
///
/// Drops arbitrarily deep `.cause` chains iteratively so releasing a
/// 100,000-deep chain cannot overflow a 1 MiB stack.
#[derive(Clone, Debug)]
pub struct ErrorObject {
    /// Unique monotonic `iota` sequence number.
    pub iota: i64,
    /// Vat that owns this `Error`.
    pub vat_id: VatId,
    /// Underlying problem pickle (`e.problem`: `Data(Value::Pickle)` or
    /// `RuntimePickle`).
    pub problem: RuntimeValue,
    /// Optional wrapped cause error (`e.cause`).
    pub cause: Option<Arc<ErrorObject>>,
    /// Captured or explicitly supplied stack (`e.stack`).
    pub stack: ErrorStack,
    /// Lazily materialized `.stack` array for [`ErrorStack::Raw`] so repeated
    /// reads of `e.stack` return the exact same `Array` value (`Arc` identity).
    cached_stack: std::sync::OnceLock<FabricArray>,
}

impl ErrorObject {
    /// Constructs a new [`ErrorObject`] in [`VatId::ROOT`].
    pub fn new(
        iota: i64,
        problem: RuntimeValue,
        cause: Option<Arc<ErrorObject>>,
        stack: ErrorStack,
    ) -> Self {
        Self::in_vat(iota, VatId::ROOT, problem, cause, stack)
    }

    /// Constructs a new [`ErrorObject`] owned by `vat_id`.
    pub fn in_vat(
        iota: i64,
        vat_id: VatId,
        problem: RuntimeValue,
        cause: Option<Arc<ErrorObject>>,
        stack: ErrorStack,
    ) -> Self {
        Self {
            iota,
            vat_id,
            problem,
            cause,
            stack,
            cached_stack: std::sync::OnceLock::new(),
        }
    }
}

impl RuntimeContainer for ErrorObject {
    fn move_containers(&mut self, stack: &mut Vec<RuntimeValue>) {
        move_container(&mut self.problem, stack);
        stack.extend(self.cause.take().map(RuntimeValue::Error));
    }
}

impl Drop for ErrorObject {
    fn drop(&mut self) {
        drop_contents(self);
    }
}

/// Maximum safe integer for span `start` and `length` (`2^53 - 1`), matching
/// `FabricError.spanOfValue`.
const MAX_SAFE_SPAN_INT: u64 = (1u64 << 53) - 1;

/// Projects a `Data(Value::Pickle)` or `RuntimePickle` whose payload is a
/// record into a pure-data [`FabricPickle`] containing all pure-data fields
/// (ignoring any extra runtime-only properties such as `extra: Int`), so the
/// shared catalog renderer handles both representations identically.
pub(crate) fn project_problem_pickle(problem: &RuntimeValue) -> Option<FabricPickle> {
    match problem {
        RuntimeValue::Data(Value::Pickle(p)) => Some(p.clone()),
        RuntimeValue::RuntimePickle(rp) => {
            let RuntimeValue::RuntimeRecord(map) = &rp.payload else {
                return None;
            };
            let mut data_map = BTreeMap::new();
            for (k, v) in map.iter() {
                if let RuntimeValue::Data(dv) = v {
                    data_map.insert(k.clone(), dv.clone());
                }
            }
            let rec = FabricRecord::from_map(data_map).ok()?;
            FabricPickle::new(rp.tag.clone(), Value::Record(rec)).ok()
        }
        _ => None,
    }
}

/// Renders a problem pickle (`Data(Value::Pickle)` or `RuntimePickle`) through
/// the shared problem catalog, returning `None` if it is unknown or missing
/// required pure-data fields.
#[allow(dead_code)]
pub(crate) fn render_runtime_problem_message(problem: &RuntimeValue) -> Option<FlanStringAtom> {
    let projected = project_problem_pickle(problem)?;
    flan_data_model::render_problem_message(&projected)
}

/// Reportable stack frame span preserving `path` as it is (including unpaired
/// surrogates) so user-supplied paths are never corrupted by `to_string_lossy`.
pub(crate) struct FirstFrameSpan {
    pub(crate) path: Option<FlanStringAtom>,
    pub(crate) start: Option<usize>,
    pub(crate) length: Option<usize>,
}

impl FirstFrameSpan {
    fn as_utf8_span(&self) -> Option<Span> {
        let path = match &self.path {
            None => None,
            Some(p) => Some(p.to_utf8()?.into_owned()),
        };
        Some(Span {
            path,
            start: self.start,
            length: self.length,
        })
    }

    fn format_location(&self, text: Option<&str>, default_path: Option<&str>) -> Option<String> {
        if let Some(sp) = self.as_utf8_span() {
            return flan_util::format_span_location(text, default_path, &sp)
                .filter(|s| !s.is_empty());
        }
        // Path contains unpaired surrogates (cannot match UTF-8 source text):
        // escape via `visible_of_string` and append `@start[+length]`.
        let mut out = self
            .path
            .as_ref()
            .map(|path| flan_util::visible_of_string(path))
            .unwrap_or_default();
        if let Some(start) = self.start {
            out.push('@');
            out.push_str(&start.to_string());
            if let Some(len) = self.length
                && len > 0
            {
                out.push('+');
                out.push_str(&len.to_string());
            }
        }
        if out.is_empty() { None } else { Some(out) }
    }
}

impl ErrorObject {
    /// Returns whether this error's problem carries its own location (such as
    /// `NotWellFormed`), so an error report omits any outer span location.
    pub fn is_self_located(&self) -> bool {
        match &self.problem {
            RuntimeValue::Data(Value::Pickle(p)) => flan_data_model::is_self_located_tag(p.tag()),
            RuntimeValue::RuntimePickle(p) => flan_data_model::is_self_located_tag(&p.tag),
            _ => false,
        }
    }

    /// Returns the span of the first stack frame which is not built in
    /// (`FabricError#reportSpan`), or `None` if there is no such frame, its
    /// span is empty, or this error's problem carries its own location.
    pub(crate) fn report_frame_span(&self) -> Option<FirstFrameSpan> {
        if self.is_self_located() {
            return None;
        }
        match &self.stack {
            ErrorStack::Raw(frames) => {
                let first = frames.iter().find(|f| !f.built_in)?;
                let sp = first.span.as_ref()?;
                if sp.path.is_none() && sp.start.is_none() && sp.length.is_none() {
                    None
                } else {
                    Some(FirstFrameSpan {
                        path: sp.path.as_deref().map(FlanStringAtom::from),
                        start: sp.start,
                        length: sp.length,
                    })
                }
            }
            ErrorStack::Value(arr) => {
                let built_in_key = FlanStringAtom::from("builtIn");
                let span_key = FlanStringAtom::from("span");
                for item in arr.items() {
                    let ArrayItem::Value { value, .. } = item else {
                        continue;
                    };
                    let Value::Record(frame_rec) = value else {
                        return None;
                    };
                    if frame_rec.get(&built_in_key).is_some() {
                        continue;
                    }
                    let Value::Record(span_rec) = frame_rec.get(&span_key)? else {
                        return None;
                    };
                    let path = match span_rec.get(&FlanStringAtom::from("path")) {
                        Some(Value::String(s)) => Some(s.to_atom()),
                        _ => None,
                    };
                    let start = match span_rec.get(&FlanStringAtom::from("start")) {
                        Some(Value::Int(n)) => u64::try_from(n.as_bigint())
                            .ok()
                            .filter(|&v| v <= MAX_SAFE_SPAN_INT)
                            .and_then(|v| usize::try_from(v).ok()),
                        _ => None,
                    };
                    let length = match span_rec.get(&FlanStringAtom::from("length")) {
                        Some(Value::Int(n)) => u64::try_from(n.as_bigint())
                            .ok()
                            .filter(|&v| v <= MAX_SAFE_SPAN_INT)
                            .and_then(|v| usize::try_from(v).ok()),
                        _ => None,
                    };
                    return if path.is_none() && start.is_none() && length.is_none() {
                        None
                    } else {
                        Some(FirstFrameSpan {
                            path,
                            start,
                            length,
                        })
                    };
                }
                None
            }
        }
    }

    /// Returns the UTF-8 span of the first non-built-in stack frame, if any
    /// (`FabricError#reportSpan`), returning `None` if the frame's path
    /// contains unpaired surrogates or the problem is self-located.
    pub fn first_span(&self) -> Option<Span> {
        self.report_frame_span()?.as_utf8_span()
    }

    /// Converts this `Error` into a [`RuntimeError`] when its problem is a
    /// pure-data [`FabricPickle`] AND its display span (if needed) has a valid
    /// UTF-8 path; otherwise returns `None` so callers format it via
    /// [`ErrorObject::format_uncaught`] without losing runtime fields or WTF-8
    /// surrogates.
    pub fn to_runtime_error(&self) -> Option<RuntimeError> {
        let RuntimeValue::Data(Value::Pickle(ref p)) = self.problem else {
            return None;
        };
        let mut err = RuntimeError::thrown(p.clone());
        if let Some(frame_span) = self.report_frame_span() {
            let sp = frame_span.as_utf8_span()?;
            err = err.with_span(sp);
        }
        Some(err)
    }

    /// Formats this uncaught `Error` using the shared problem catalog (for
    /// both pure-data pickles and runtime pickles with extra non-data fields),
    /// falling back to the compact `debug` form wrapped in `visible_of`,
    /// prefixed with the first non-built-in stack frame's location (preserving
    /// WTF-8 paths).
    pub fn format_uncaught(&self, text: Option<&str>, default_path: Option<&str>) -> String {
        if let Some(projected) = project_problem_pickle(&self.problem) {
            let err = RuntimeError::thrown(projected);
            if let Some(catalog_msg) = err.message() {
                let msg = catalog_msg.to_string_lossy().into_owned();
                if err.is_self_located() {
                    return match err.format_location(text, default_path) {
                        Some(loc) => format!("{loc}: {msg}"),
                        None => msg,
                    };
                }
                if let Some(frame_span) = self.report_frame_span()
                    && let Some(loc) = frame_span.format_location(text, default_path)
                {
                    return format!("{loc}: {msg}");
                }
                return msg;
            }
        }
        let compact =
            stringify_runtime_debug(&self.problem, flan_fval1::Layout::Compact).unwrap_or_default();
        let msg = flan_util::visible_of(&compact);
        if let Some(frame_span) = self.report_frame_span()
            && let Some(loc) = frame_span.format_location(text, default_path)
        {
            return format!("{loc}: {msg}");
        }
        msg
    }

    /// Returns the leading prefix of raw stack frames that belong to the
    /// system (`built_in == true`), innermost first, or an empty slice for a
    /// user-supplied stack value.
    pub(crate) fn built_in_frames(&self) -> &[RawStackFrame] {
        match &self.stack {
            ErrorStack::Raw(frames) => {
                let end = frames
                    .iter()
                    .position(|f| !f.built_in)
                    .unwrap_or(frames.len());
                &frames[..end]
            }
            ErrorStack::Value(_) => &[],
        }
    }

    /// Returns a copy of this `Error` with a new `iota`, `vat_id`, and `cause`
    /// (used when an internal-iota `Error` escapes system Flan or a cross-vat
    /// boundary into a vat).
    pub(crate) fn with_iota_in_vat(
        &self,
        iota: i64,
        vat_id: VatId,
        cause: Option<Arc<ErrorObject>>,
    ) -> Arc<ErrorObject> {
        Arc::new(ErrorObject::in_vat(
            iota,
            vat_id,
            self.problem.clone(),
            cause,
            self.stack.clone(),
        ))
    }

    /// Returns `.stack` as a pure data `Value::Array`, caching the
    /// materialized array for [`ErrorStack::Raw`] so repeated reads return the
    /// exact same value (`Arc` identity).
    pub fn stack_value(&self) -> Value {
        match &self.stack {
            ErrorStack::Value(arr) => Value::Array(arr.clone()),
            ErrorStack::Raw(frames) => {
                let arr = self.cached_stack.get_or_init(|| {
                    let mut out = Vec::with_capacity(frames.len());
                    for f in frames {
                        let mut span_map = BTreeMap::new();
                        if let Some(ref sp) = f.span {
                            if let Some(len) = sp.length {
                                span_map.insert(FlanStringAtom::from("length"), Value::int(len));
                            }
                            if let Some(ref p) = sp.path {
                                span_map.insert(
                                    FlanStringAtom::from("path"),
                                    Value::string(p.as_str()),
                                );
                            }
                            if let Some(start) = sp.start {
                                span_map.insert(FlanStringAtom::from("start"), Value::int(start));
                            }
                        }
                        let span_rec = Value::Record(
                            FabricRecord::from_map(span_map)
                                .expect("span keys fit MAX_SYMBOL_LENGTH"),
                        );
                        let mut frame_map = BTreeMap::new();
                        if f.built_in {
                            frame_map.insert(FlanStringAtom::from("builtIn"), Value::Boolean(true));
                        }
                        if let Some(ref name) = f.name
                            && let Ok(sym) = Value::symbol(name.clone())
                        {
                            frame_map.insert(FlanStringAtom::from("name"), sym);
                        }
                        frame_map.insert(FlanStringAtom::from("span"), span_rec);
                        out.push(Value::Record(
                            FabricRecord::from_map(frame_map)
                                .expect("frame keys fit MAX_SYMBOL_LENGTH"),
                        ));
                    }
                    FabricArray::from_values(out).expect("stack frames fit MAX_ARRAY_LENGTH")
                });
                Value::Array(arr.clone())
            }
        }
    }
}

/// Validates a user-supplied `stack` array (`FabricError.stackProblemElseNull`),
/// returning the pure [`FabricArray`] if well-formed or the exact error
/// sentence describing the first defect.
pub fn validate_stack_array(val: &RuntimeValue) -> Result<FabricArray, String> {
    let check_frame = |frame: &RuntimeValue, index: usize| -> Result<(), String> {
        let entries: Vec<(&FlanStringAtom, Cow<'_, RuntimeValue>)> = match frame {
            RuntimeValue::Data(Value::Record(r)) => r
                .iter()
                .map(|(k, v)| (k, Cow::Owned(RuntimeValue::Data(v.clone()))))
                .collect(),
            RuntimeValue::RuntimeRecord(m) => {
                m.iter().map(|(k, v)| (k, Cow::Borrowed(v))).collect()
            }
            _ => {
                return Err(format!(
                    "Its element at index {index} must be a `Record`; got a value of class `{}`.",
                    content_of_string(&FlanStringAtom::from(frame.class_name().as_ref()))
                ));
            }
        };

        let unknown: Vec<&FlanStringAtom> = entries
            .iter()
            .map(|(k, _)| *k)
            .filter(|k| !matches!(k.as_ascii(), Some("builtIn" | "name" | "span")))
            .collect();
        if !unknown.is_empty() {
            let list = flan_util::list_of(&unknown, "and");
            return Err(if unknown.len() == 1 {
                format!("Its element at index {index} has an unknown key, {list}.")
            } else {
                format!("Its element at index {index} has unknown keys, {list}.")
            });
        }

        let mut has_span = false;
        for (key, value) in &entries {
            match key.as_ascii() {
                Some("builtIn") => {
                    if !matches!(value.as_ref(), RuntimeValue::Data(Value::Boolean(true))) {
                        let got = match value.as_ref() {
                            RuntimeValue::Data(Value::Boolean(false)) => "`false`".to_string(),
                            other => format!(
                                "a value of class `{}`",
                                content_of_string(&FlanStringAtom::from(
                                    other.class_name().as_ref()
                                ))
                            ),
                        };
                        return Err(format!(
                            "The `builtIn` of its element at index {index} must be `true`; got {got}."
                        ));
                    }
                }
                Some("name") => {
                    if !matches!(value.as_ref(), RuntimeValue::Data(Value::Symbol(_))) {
                        return Err(format!(
                            "The `name` of its element at index {index} must be a `Symbol`; got a value of class `{}`.",
                            content_of_string(&FlanStringAtom::from(value.class_name().as_ref()))
                        ));
                    }
                }
                Some("span") => {
                    let span_entries: Vec<(&FlanStringAtom, Cow<'_, RuntimeValue>)> = match value
                        .as_ref()
                    {
                        RuntimeValue::Data(Value::Record(r)) => r
                            .iter()
                            .map(|(k, v)| (k, Cow::Owned(RuntimeValue::Data(v.clone()))))
                            .collect(),
                        RuntimeValue::RuntimeRecord(m) => {
                            m.iter().map(|(k, v)| (k, Cow::Borrowed(v))).collect()
                        }
                        _ => {
                            return Err(format!(
                                "The `span` of its element at index {index} must be a `Record`; got a value of class `{}`.",
                                content_of_string(&FlanStringAtom::from(
                                    value.class_name().as_ref()
                                ))
                            ));
                        }
                    };
                    let unknown_span: Vec<&FlanStringAtom> = span_entries
                        .iter()
                        .map(|(k, _)| *k)
                        .filter(|k| !matches!(k.as_ascii(), Some("length" | "path" | "start")))
                        .collect();
                    if !unknown_span.is_empty() {
                        let list = flan_util::list_of(&unknown_span, "and");
                        return Err(if unknown_span.len() == 1 {
                            format!(
                                "The `span` of its element at index {index} has an unknown key, {list}."
                            )
                        } else {
                            format!(
                                "The `span` of its element at index {index} has unknown keys, {list}."
                            )
                        });
                    }
                    for (field, field_val) in &span_entries {
                        let expected_cls = match field.as_ascii() {
                            Some("length" | "start") => "Int",
                            Some("path") => "String",
                            _ => unreachable!("unknown span keys already checked"),
                        };
                        let actual_cls = field_val.class_name();
                        if actual_cls.as_ref() != expected_cls {
                            let article = if expected_cls == "Int" { "an" } else { "a" };
                            return Err(format!(
                                "The `{}` of the `span` of its element at index {index} must be {article} `{expected_cls}`; got a value of class `{}`.",
                                field.as_ascii().expect("known ASCII span field"),
                                content_of_string(&FlanStringAtom::from(actual_cls.as_ref()))
                            ));
                        }
                    }
                    has_span = true;
                }
                _ => unreachable!("unknown frame keys already checked"),
            }
        }

        if !has_span {
            return Err(format!("Its element at index {index} has no `span`."));
        }
        Ok(())
    };

    match val {
        RuntimeValue::Data(Value::Array(arr)) => {
            for item in arr.items() {
                match item {
                    ArrayItem::Holes { index, .. } => {
                        return Err(format!("It has a hole at index {index}."));
                    }
                    ArrayItem::Value { index, value } => {
                        check_frame(&RuntimeValue::Data(value.clone()), index)?;
                    }
                }
            }
            Ok(arr.clone())
        }
        RuntimeValue::RuntimeArray(arr) => {
            let mut cursor = 0usize;
            for (index, elem) in arr.entries() {
                if index > cursor {
                    return Err(format!("It has a hole at index {cursor}."));
                }
                check_frame(elem, index)?;
                cursor = index + 1;
            }
            if arr.len() > cursor {
                return Err(format!("It has a hole at index {cursor}."));
            }
            unreachable!("validated stack array has only data values")
        }
        _ => unreachable!("validate_stack_array expects an Array"),
    }
}

/// Built-in data format objects exported by `core:dataFormats` (matching
/// `FabricDataFormats`).
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum DataFormatKind {
    /// `debug` (`DebugFormat`, write-only).
    Debug,
    /// `flanCode` (`FlanCodeFormat`, read-only).
    FlanCode,
    /// `fval1` (`ValueFormat`, read/write).
    Fval1,
    /// `fvj1` (`ValueFormat`, read/write).
    Fvj1,
    /// `json` (`ValueFormat`, read/write).
    Json,
    /// `jsonc` (`ValueFormat`, read/write).
    Jsonc,
    /// `string` (`StringFormat`, read-only).
    String,
}

impl DataFormatKind {
    /// All seven built-in data formats in canonical name order.
    pub const ALL: &[Self] = &[
        Self::Debug,
        Self::FlanCode,
        Self::Fval1,
        Self::Fvj1,
        Self::Json,
        Self::Jsonc,
        Self::String,
    ];

    /// Returns this format's Flan name.
    pub const fn name(self) -> &'static str {
        match self {
            Self::Debug => "debug",
            Self::FlanCode => "flanCode",
            Self::Fval1 => "fval1",
            Self::Fvj1 => "fvj1",
            Self::Json => "json",
            Self::Jsonc => "jsonc",
            Self::String => "string",
        }
    }

    /// Returns this format's built-in class (`DebugFormat`, `FlanCodeFormat`,
    /// `ValueFormat`, or `StringFormat`).
    pub const fn class(self) -> BuiltinClass {
        match self {
            Self::Debug => BuiltinClass::DebugFormat,
            Self::FlanCode => BuiltinClass::FlanCodeFormat,
            Self::Fval1 | Self::Fvj1 | Self::Json | Self::Jsonc => BuiltinClass::ValueFormat,
            Self::String => BuiltinClass::StringFormat,
        }
    }

    /// Returns this format's sequence number.
    pub fn iota_id(self) -> i64 {
        system_iotas::id_of(match self {
            Self::Debug => "core:dataFormats.debug",
            Self::FlanCode => "core:dataFormats.flanCode",
            Self::Fval1 => "core:dataFormats.fval1",
            Self::Fvj1 => "core:dataFormats.fvj1",
            Self::Json => "core:dataFormats.json",
            Self::Jsonc => "core:dataFormats.jsonc",
            Self::String => "core:dataFormats.string",
        })
    }
}

/// Built-in function objects exported by `core:errors`, `core:guards`, and
/// `core:tty`.
/// Context passed to a host callback function ([`HostFnHandle`]) when invoked
/// from Flan code, allowing it to allocate root-vat [`OutputStreamHandle`]s.
pub struct HostFnContext<'a> {
    vats: &'a mut crate::vats::VatTable,
}

impl<'a> HostFnContext<'a> {
    pub(crate) fn new(vats: &'a mut crate::vats::VatTable) -> Self {
        Self { vats }
    }

    /// Allocates a new [`OutputStreamHandle`] owned by [`VatId::ROOT`] with a
    /// fresh sequential iota.
    pub fn alloc_output_stream(
        &mut self,
        name: impl Into<FlanStringAtom>,
        writer: Box<dyn StreamWriter>,
        is_terminal: bool,
        columns: Option<usize>,
    ) -> OutputStreamHandle {
        let id = self.vats.root_mut().alloc_iota_id();
        OutputStreamHandle::with_stream_writer_in_vat(
            id,
            VatId::ROOT,
            name,
            writer,
            is_terminal,
            columns,
        )
    }
}

/// Callback signature for a [`HostFnHandle`].
pub type HostFnCallback = dyn Fn(&[RuntimeValue], &mut HostFnContext<'_>) -> Result<Option<RuntimeValue>, EvalError>
    + Send
    + Sync;

struct HostFnInner {
    id: i64,
    vat_id: VatId,
    name: FlanStringAtom,
    arity: usize,
    callback: Box<HostFnCallback>,
}

/// Handle to a host-supplied `Function` granted to a system Flan program
/// (such as `fviMain`'s `openResultFile`, `setStreamDefaults`, `noteContext`,
/// and `endPartialLine`).
#[derive(Clone)]
pub struct HostFnHandle(Arc<HostFnInner>);

impl fmt::Debug for HostFnHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HostFnHandle")
            .field("id", &self.0.id)
            .field("name", &self.0.name)
            .field("arity", &self.0.arity)
            .finish()
    }
}

impl HostFnHandle {
    /// Creates a new host function handle owned by `vat_id`.
    pub(crate) fn new(
        id: i64,
        vat_id: VatId,
        name: FlanStringAtom,
        arity: usize,
        callback: Box<HostFnCallback>,
    ) -> Self {
        Self(Arc::new(HostFnInner {
            id,
            vat_id,
            name,
            arity,
            callback,
        }))
    }

    /// Returns this function's iota sequence ID.
    pub fn id(&self) -> i64 {
        self.0.id
    }

    /// Returns the vat that owns this function.
    pub fn vat_id(&self) -> VatId {
        self.0.vat_id
    }

    /// Returns this function's name.
    pub fn name(&self) -> &FlanStringAtom {
        &self.0.name
    }

    /// Returns the exact positional argument count required by this function.
    pub fn arity(&self) -> usize {
        self.0.arity
    }

    /// Invokes the underlying host callback with positional arguments.
    pub(crate) fn invoke(
        &self,
        args: &[RuntimeValue],
        ctx: &mut HostFnContext<'_>,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        (self.0.callback)(args, ctx)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum BuiltinFn {
    /// `core:errors.locationOf`
    ErrorsLocationOf,
    /// `core:errors.messageOf`
    ErrorsMessageOf,
    /// `core:guards.arrayOf`
    GuardsArrayOf,
    /// `core:guards.exact`
    GuardsExact,
    /// `core:guards.from`
    GuardsFrom,
    /// `core:guards.oneOf`
    GuardsOneOf,
    /// `core:guards.union`
    GuardsUnion,
    /// `core:tty.modeOf`
    TtyModeOf,
}

impl BuiltinFn {
    /// Returns this function's Flan name.
    pub const fn name(self) -> &'static str {
        match self {
            Self::ErrorsLocationOf => "locationOf",
            Self::ErrorsMessageOf => "messageOf",
            Self::GuardsArrayOf => "arrayOf",
            Self::GuardsExact => "exact",
            Self::GuardsFrom => "from",
            Self::GuardsOneOf => "oneOf",
            Self::GuardsUnion => "union",
            Self::TtyModeOf => "modeOf",
        }
    }

    /// Returns the import source which declares this built-in function.
    pub const fn source(self) -> &'static str {
        match self {
            Self::ErrorsLocationOf | Self::ErrorsMessageOf => "core:errors",
            Self::GuardsArrayOf
            | Self::GuardsExact
            | Self::GuardsFrom
            | Self::GuardsOneOf
            | Self::GuardsUnion => "core:guards",
            Self::TtyModeOf => "core:tty",
        }
    }

    /// Returns this function's sequence number.
    pub fn iota_id(self) -> i64 {
        system_iotas::id_of(match self {
            Self::ErrorsLocationOf => "core:errors.locationOf",
            Self::ErrorsMessageOf => "core:errors.messageOf",
            Self::GuardsArrayOf => "core:guards.arrayOf",
            Self::GuardsExact => "core:guards.exact",
            Self::GuardsFrom => "core:guards.from",
            Self::GuardsOneOf => "core:guards.oneOf",
            Self::GuardsUnion => "core:guards.union",
            Self::TtyModeOf => "core:tty.modeOf",
        })
    }
}

/// A `Debugger` grant object (`debugger`), rendering values in `debug` form
/// with user-defined objects' instance state.
#[derive(Clone, Debug)]
pub struct DebuggerHandle {
    id: i64,
    uid: u64,
    vat_id: VatId,
    format_id: i64,
    format_uid: u64,
}

impl DebuggerHandle {
    /// Creates a new `Debugger` handle with its own iota ID and its format's
    /// iota ID.
    pub const fn new(id: i64, format_id: i64) -> Self {
        Self::in_vat(id, VatId::ROOT, format_id)
    }

    /// Creates a new `Debugger` handle owned by `vat_id`.
    pub const fn in_vat(id: i64, vat_id: VatId, format_id: i64) -> Self {
        Self {
            id,
            uid: 0,
            vat_id,
            format_id,
            format_uid: 0,
        }
    }

    /// Remakes a `Debugger` handle in another vat with explicit IDs and UIDs.
    pub(crate) const fn remake(
        id: i64,
        uid: u64,
        format_id: i64,
        format_uid: u64,
        vat_id: VatId,
    ) -> Self {
        Self {
            id,
            uid,
            vat_id,
            format_id,
            format_uid,
        }
    }

    /// Returns this debugger's iota sequence ID.
    pub const fn id(&self) -> i64 {
        self.id
    }

    /// Returns this handle's disambiguating UID (non-zero for internal remakes).
    pub const fn uid(&self) -> u64 {
        self.uid
    }

    /// Returns the vat that owns this debugger handle.
    pub const fn vat_id(&self) -> VatId {
        self.vat_id
    }

    /// Returns this debugger's [`DebuggerFormatHandle`] (always the same
    /// identity for a given `Debugger`).
    pub const fn format(&self) -> DebuggerFormatHandle {
        DebuggerFormatHandle {
            id: self.format_id,
            uid: self.format_uid,
            vat_id: self.vat_id,
            debugger_id: self.id,
            debugger_uid: self.uid,
        }
    }
}

/// A `DebuggerFormat` object (`debugger.format`), a `DataFormat` whose
/// `.write()` renders values in `debug` form with object state.
#[derive(Clone, Debug)]
pub struct DebuggerFormatHandle {
    id: i64,
    uid: u64,
    vat_id: VatId,
    debugger_id: i64,
    debugger_uid: u64,
}

impl DebuggerFormatHandle {
    /// Returns this format's iota sequence ID.
    pub const fn id(&self) -> i64 {
        self.id
    }

    /// Returns this handle's disambiguating UID (non-zero for internal remakes).
    pub const fn uid(&self) -> u64 {
        self.uid
    }

    /// Returns the vat that owns this debugger format handle.
    pub const fn vat_id(&self) -> VatId {
        self.vat_id
    }

    /// Returns the owning [`DebuggerHandle`] of this format.
    pub(crate) const fn debugger(&self) -> DebuggerHandle {
        DebuggerHandle {
            id: self.debugger_id,
            uid: self.debugger_uid,
            vat_id: self.vat_id,
            format_id: self.id,
            format_uid: self.uid,
        }
    }
}

/// Host capability backing the `terminal` grant (`TerminalFacility` in JS).
///
/// Neither method ever fails: no controlling terminal, no reply, or an
/// unintelligible reply simply yields `false` / `None`.
pub trait TerminalFacility: Send + Sync {
    /// Returns whether the process has a controlling terminal (e.g. `/dev/tty`
    /// can be opened).
    fn is_present(&self) -> bool;

    /// Queries the controlling terminal for its background color as 8-bit
    /// `(r, g, b)` components, or `None` if unavailable or unanswered.
    fn query_background(&self) -> Option<(u8, u8, u8)>;
}

/// Default [`TerminalFacility`] when no controlling terminal is provided.
#[derive(Clone, Copy, Debug, Default)]
pub struct NoTerminalFacility;

impl TerminalFacility for NoTerminalFacility {
    fn is_present(&self) -> bool {
        false
    }

    fn query_background(&self) -> Option<(u8, u8, u8)> {
        None
    }
}

struct TerminalInner {
    id: i64,
    uid: u64,
    vat_id: VatId,
    facility: Option<Arc<dyn TerminalFacility>>,
    present: std::sync::OnceLock<bool>,
}

/// A `Terminal` grant object (`terminal`), giving access to the controlling
/// terminal's presence and background-color query.
#[derive(Clone)]
pub struct TerminalHandle {
    inner: Arc<TerminalInner>,
}

impl fmt::Debug for TerminalHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TerminalHandle")
            .field("id", &self.inner.id)
            .finish()
    }
}

impl TerminalHandle {
    /// Creates a new `Terminal` handle with its iota sequence ID and optional
    /// host [`TerminalFacility`].
    pub fn new(id: i64, facility: Option<Arc<dyn TerminalFacility>>) -> Self {
        Self::in_vat(id, VatId::ROOT, facility)
    }

    /// Creates a new `Terminal` handle owned by `vat_id`.
    pub fn in_vat(id: i64, vat_id: VatId, facility: Option<Arc<dyn TerminalFacility>>) -> Self {
        Self {
            inner: Arc::new(TerminalInner {
                id,
                uid: 0,
                vat_id,
                facility,
                present: std::sync::OnceLock::new(),
            }),
        }
    }

    /// Remakes this `Terminal` handle in another vat sharing the underlying
    /// host [`TerminalFacility`] with a fresh `is_present` cache.
    pub(crate) fn remake(&self, id: i64, uid: u64, vat_id: VatId) -> Self {
        Self {
            inner: Arc::new(TerminalInner {
                id,
                uid,
                vat_id,
                facility: self.inner.facility.clone(),
                present: std::sync::OnceLock::new(),
            }),
        }
    }

    /// Returns this terminal object's iota sequence ID.
    pub fn id(&self) -> i64 {
        self.inner.id
    }

    /// Returns this handle's disambiguating UID (non-zero for internal remakes).
    pub fn uid(&self) -> u64 {
        self.inner.uid
    }

    /// Returns the vat that owns this terminal handle.
    pub fn vat_id(&self) -> VatId {
        self.inner.vat_id
    }

    /// Returns whether there is a controlling terminal, found the first time
    /// this is called and cached for the rest of the vat's life.
    pub fn is_present(&self) -> bool {
        *self
            .inner
            .present
            .get_or_init(|| self.inner.facility.as_ref().is_some_and(|f| f.is_present()))
    }

    /// Asks the controlling terminal for its background color as `"#rrggbb"`
    /// (lowercase hex), or `None` (`void`) when absent or unanswered.
    pub fn query_background(&self) -> Option<String> {
        if !self.is_present() {
            return None;
        }
        let (r, g, b) = self.inner.facility.as_ref()?.query_background()?;
        Some(format!("#{r:02x}{g:02x}{b:02x}"))
    }
}

/// A value produced during Flan evaluation.
///
/// Pure interchange data values stay wrapped in [`RuntimeValue::Data`];
/// containers that hold at least one identity-bearing object use the runtime
/// container variants so `stdout`, `Int`, `intrinsics.iota()`, functions,
/// breakers, errors, etc. can live inside arrays, records, pickles, and
/// messages.
#[derive(Clone)]
pub enum RuntimeValue {
    /// Any pure interchange data value.
    Data(Value),
    /// An `Iota` value.
    Iota(IotaObject),
    /// A built-in `Class` or metaclass object.
    Class(ClassObject),
    /// An `intrinsics` object: either a vat's own (`id >= 0`, `exit: Some(_)`,
    /// with `.iota()` and `.exit`) or the shared standard `core:intrinsics`
    /// (`exit: None`, lacking `.iota()` and
    /// `.exit`).
    Intrinsics {
        /// Monotonic iota ID of `intrinsics`.
        id: i64,
        /// Owning vat (`VatId::ROOT` when shared standard `core:intrinsics`).
        vat_id: VatId,
        /// The vat's `exit` breaker (`intrinsics.exit`), or `None` for the
        /// shared standard `core:intrinsics`.
        exit: Option<BreakerHandle>,
    },
    /// A shared built-in `DataFormat` object from `core:dataFormats`.
    DataFormat(DataFormatKind),
    /// A shared built-in `Function` object from `core:errors` or `core:tty`.
    BuiltinFn(BuiltinFn),
    /// A host-supplied `Function` granted to a system Flan program.
    HostFn(HostFnHandle),
    /// An `OutputStream` object (`stdout`, `stderr`, or an opened write file).
    OutputStream(OutputStreamHandle),
    /// An `InputStream` object (`stdin`, or an opened read file).
    InputStream(InputStreamHandle),
    /// A `RewindableInputStream` object wrapping an `InputStream`.
    RewindableInputStream(RewindableInputStreamHandle),
    /// A `StreamMark` object created by `RewindableInputStream.mark()`.
    StreamMark(StreamMarkHandle),
    /// A `FileSystem` grant object (`fileSystem`).
    FileSystem(FileSystemHandle),
    /// A `Debugger` grant object (`debugger`).
    Debugger(DebuggerHandle),
    /// A `DebuggerFormat` object (`debugger.format`).
    DebuggerFormat(DebuggerFormatHandle),
    /// A `Terminal` grant object (`terminal`).
    Terminal(TerminalHandle),
    /// A `Vats` grant object (`vats`).
    Vats(VatsHandle),
    /// A `Vat` controller handle object.
    Vat(VatObjHandle),
    /// A `Forwarder` object standing for an object of another vat.
    Forwarder(ForwarderHandle),
    /// A `FormatReader` object created by `DataFormat.reader()`.
    FormatReader(FormatReaderHandle),
    /// A user-defined `Function` closure stored in the session heap.
    Function(FuncHandle),
    /// A `Breaker` object stored in the session heap.
    Breaker(BreakerHandle),
    /// An `Error` object.
    Error(Arc<ErrorObject>),
    /// An instance of a user-defined class stored in the session heap.
    UserObject(UserObjectHandle),
    /// A built-in `Guard` created by `core:guards` stored in the session heap.
    Guard(GuardHandle),
    /// An array containing at least one identity-bearing object.
    RuntimeArray(Arc<SparseRuntimeArray>),
    /// A record containing at least one identity-bearing object.
    RuntimeRecord(Arc<RuntimeRecordObject>),
    /// A pickle whose payload contains at least one identity-bearing object.
    RuntimePickle(Arc<RuntimePickleObject>),
    /// A message whose arguments or keywords contain at least one
    /// identity-bearing object.
    RuntimeMessage(Arc<RuntimeMessageObject>),
}

impl fmt::Debug for SparseRuntimeArray {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt_runtime_array_debug(self, f)
    }
}

impl fmt::Debug for RuntimeMessageObject {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut stack = vec![
            RuntimeDebugStep::Str(" }"),
            RuntimeDebugStep::Val(&self.keywords),
            RuntimeDebugStep::Str(", keywords: "),
            RuntimeDebugStep::Val(&self.args),
            RuntimeDebugStep::Str(", args: "),
        ];
        write!(f, "RuntimeMessageObject {{ name: {:?}", self.name)?;
        drive_runtime_debug_stack(&mut stack, f)
    }
}

impl fmt::Debug for RuntimeValue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt_runtime_value_debug(self, f)
    }
}

impl RuntimeValue {
    /// Returns `true` if `self` and `other` have the exact same value identity
    /// without performing a structural comparison.
    ///
    /// Covers every [`RuntimeValue`] variant (including shared data containers,
    /// `intrinsics`, and `OutputStream` handles) so `.map()` preserves original
    /// container identity whenever every callback returns its input unchanged.
    pub(crate) fn same_identity(&self, other: &Self) -> bool {
        match self {
            Self::Data(x) => matches!(other, Self::Data(y) if x.same_identity(y)),
            Self::Iota(x) => matches!(other, Self::Iota(y) if x.id == y.id),
            Self::Class(x) => matches!(other, Self::Class(y) if x == y),
            Self::Intrinsics { id: x, .. } => {
                matches!(other, Self::Intrinsics { id: y, .. } if x == y)
            }
            Self::DataFormat(x) => matches!(other, Self::DataFormat(y) if x == y),
            Self::BuiltinFn(x) => matches!(other, Self::BuiltinFn(y) if x == y),
            Self::HostFn(x) => {
                matches!(other, Self::HostFn(y) if x.id() == y.id() && x.vat_id() == y.vat_id())
            }
            Self::OutputStream(x) => {
                matches!(other, Self::OutputStream(y) if x.id == y.id && x.uid == y.uid && x.vat_id == y.vat_id)
            }
            Self::InputStream(x) => {
                matches!(other, Self::InputStream(y) if x.id() == y.id() && x.uid() == y.uid() && x.vat_id() == y.vat_id())
            }
            Self::RewindableInputStream(x) => {
                matches!(other, Self::RewindableInputStream(y) if x.id() == y.id() && x.vat_id() == y.vat_id())
            }
            Self::StreamMark(x) => {
                matches!(other, Self::StreamMark(y) if x.id() == y.id() && x.vat_id() == y.vat_id())
            }
            Self::FileSystem(x) => {
                matches!(other, Self::FileSystem(y) if x.id() == y.id() && x.uid() == y.uid() && x.vat_id() == y.vat_id())
            }
            Self::Debugger(x) => {
                matches!(other, Self::Debugger(y) if x.id() == y.id() && x.uid() == y.uid() && x.vat_id() == y.vat_id())
            }
            Self::DebuggerFormat(x) => {
                matches!(other, Self::DebuggerFormat(y) if x.id() == y.id() && x.uid() == y.uid() && x.vat_id() == y.vat_id())
            }
            Self::Terminal(x) => {
                matches!(other, Self::Terminal(y) if x.id() == y.id() && x.uid() == y.uid() && x.vat_id() == y.vat_id())
            }
            Self::Vats(x) => {
                matches!(other, Self::Vats(y) if x.id() == y.id() && x.uid() == y.uid() && x.vat_id() == y.vat_id())
            }
            Self::Vat(x) => {
                matches!(other, Self::Vat(y) if x.id() == y.id() && x.uid() == y.uid() && x.vat_id() == y.vat_id())
            }
            Self::Forwarder(x) => {
                matches!(other, Self::Forwarder(y) if x.uid() == y.uid())
            }
            Self::FormatReader(x) => {
                matches!(other, Self::FormatReader(y) if x.id() == y.id() && x.vat_id() == y.vat_id())
            }
            Self::Function(x) => matches!(other, Self::Function(y) if x.id == y.id),
            Self::Breaker(x) => matches!(other, Self::Breaker(y) if x.id == y.id),
            Self::Error(x) => matches!(other, Self::Error(y) if Arc::ptr_eq(x, y)),
            Self::UserObject(x) => matches!(other, Self::UserObject(y) if x == y),
            Self::Guard(x) => matches!(other, Self::Guard(y) if x == y),
            Self::RuntimeArray(x) => {
                matches!(other, Self::RuntimeArray(y) if Arc::ptr_eq(x, y))
            }
            Self::RuntimeRecord(x) => {
                matches!(other, Self::RuntimeRecord(y) if Arc::ptr_eq(x, y))
            }
            Self::RuntimePickle(x) => {
                matches!(other, Self::RuntimePickle(y) if Arc::ptr_eq(x, y))
            }
            Self::RuntimeMessage(x) => {
                matches!(other, Self::RuntimeMessage(y) if Arc::ptr_eq(x, y))
            }
        }
    }
}

fn fmt_runtime_array_debug(arr: &SparseRuntimeArray, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    let mut stack = vec![
        RuntimeDebugStep::Str("] }"),
        RuntimeDebugStep::ArrayEntries {
            iter: arr.entries(),
            first: true,
        },
        RuntimeDebugStep::Str(", entries: ["),
    ];
    write!(f, "SparseRuntimeArray {{ len: {}", arr.len)?;
    drive_runtime_debug_stack(&mut stack, f)
}

fn fmt_runtime_value_debug(root: &RuntimeValue, f: &mut fmt::Formatter<'_>) -> fmt::Result {
    let mut stack: Vec<RuntimeDebugStep<'_>> = vec![RuntimeDebugStep::Val(root)];
    drive_runtime_debug_stack(&mut stack, f)
}

enum RuntimeDebugStep<'a> {
    Val(&'a RuntimeValue),
    Error(&'a ErrorObject),
    Str(&'static str),
    ArrayEntries {
        iter: RuntimeEntries<'a>,
        first: bool,
    },
    RecordEntries {
        iter: std::collections::btree_map::Iter<'a, FlanStringAtom, RuntimeValue>,
        first: bool,
    },
}

fn drive_runtime_debug_stack(
    stack: &mut Vec<RuntimeDebugStep<'_>>,
    f: &mut fmt::Formatter<'_>,
) -> fmt::Result {
    while let Some(step) = stack.pop() {
        match step {
            RuntimeDebugStep::Str(s) => f.write_str(s)?,
            RuntimeDebugStep::Val(val) => match val {
                RuntimeValue::Data(v) => write!(f, "Data({v:?})")?,
                RuntimeValue::Iota(i) => write!(f, "Iota({i:?})")?,
                RuntimeValue::Class(c) => write!(f, "Class({c:?})")?,
                RuntimeValue::Intrinsics { id, exit, .. } => {
                    write!(f, "Intrinsics {{ id: {id:?}, exit: {exit:?} }}")?
                }
                RuntimeValue::OutputStream(s) => write!(f, "OutputStream({s:?})")?,
                RuntimeValue::InputStream(s) => write!(f, "InputStream({s:?})")?,
                RuntimeValue::RewindableInputStream(s) => {
                    write!(f, "RewindableInputStream({s:?})")?
                }
                RuntimeValue::StreamMark(m) => write!(f, "StreamMark({m:?})")?,
                RuntimeValue::FileSystem(fs) => write!(f, "FileSystem({fs:?})")?,
                RuntimeValue::Debugger(d) => write!(f, "Debugger({d:?})")?,
                RuntimeValue::DebuggerFormat(df) => write!(f, "DebuggerFormat({df:?})")?,
                RuntimeValue::Terminal(t) => write!(f, "Terminal({t:?})")?,
                RuntimeValue::Vats(v) => write!(f, "Vats({v:?})")?,
                RuntimeValue::Vat(v) => write!(f, "Vat({v:?})")?,
                RuntimeValue::Forwarder(fwd) => write!(f, "Forwarder({fwd:?})")?,
                RuntimeValue::FormatReader(r) => write!(f, "FormatReader({r:?})")?,
                RuntimeValue::Function(fh) => write!(f, "Function({fh:?})")?,
                RuntimeValue::Breaker(bh) => write!(f, "Breaker({bh:?})")?,
                RuntimeValue::DataFormat(df) => write!(f, "DataFormat({df:?})")?,
                RuntimeValue::BuiltinFn(bf) => write!(f, "BuiltinFn({bf:?})")?,
                RuntimeValue::HostFn(hf) => write!(f, "HostFn({hf:?})")?,
                RuntimeValue::UserObject(oh) => write!(f, "UserObject({oh:?})")?,
                RuntimeValue::Guard(gh) => write!(f, "Guard({gh:?})")?,
                RuntimeValue::Error(err) => {
                    stack.push(RuntimeDebugStep::Str(")"));
                    stack.push(RuntimeDebugStep::Error(err));
                    stack.push(RuntimeDebugStep::Str("Error("));
                }
                RuntimeValue::RuntimeArray(arr) => {
                    write!(f, "RuntimeArray(SparseRuntimeArray {{ len: {}", arr.len)?;
                    stack.push(RuntimeDebugStep::Str("] })"));
                    stack.push(RuntimeDebugStep::ArrayEntries {
                        iter: arr.entries(),
                        first: true,
                    });
                    stack.push(RuntimeDebugStep::Str(", entries: ["));
                }
                RuntimeValue::RuntimeRecord(map) => {
                    f.write_str("RuntimeRecord({")?;
                    stack.push(RuntimeDebugStep::Str("})"));
                    stack.push(RuntimeDebugStep::RecordEntries {
                        iter: map.iter(),
                        first: true,
                    });
                }
                RuntimeValue::RuntimePickle(inner) => {
                    write!(f, "RuntimePickle(({:?}, ", inner.tag)?;
                    stack.push(RuntimeDebugStep::Str("))"));
                    stack.push(RuntimeDebugStep::Val(&inner.payload));
                }
                RuntimeValue::RuntimeMessage(msg) => {
                    write!(
                        f,
                        "RuntimeMessage(RuntimeMessageObject {{ name: {:?}",
                        msg.name
                    )?;
                    stack.push(RuntimeDebugStep::Str(" })"));
                    stack.push(RuntimeDebugStep::Val(&msg.keywords));
                    stack.push(RuntimeDebugStep::Str(", keywords: "));
                    stack.push(RuntimeDebugStep::Val(&msg.args));
                    stack.push(RuntimeDebugStep::Str(", args: "));
                }
            },
            RuntimeDebugStep::Error(err) => {
                write!(f, "ErrorObject {{ iota: {}, problem: ", err.iota)?;
                stack.push(RuntimeDebugStep::Str(" }"));
                if let Some(ref cause) = err.cause {
                    stack.push(RuntimeDebugStep::Str(")"));
                    stack.push(RuntimeDebugStep::Error(cause));
                    stack.push(RuntimeDebugStep::Str(", cause: Some("));
                }
                stack.push(RuntimeDebugStep::Val(&err.problem));
            }
            RuntimeDebugStep::ArrayEntries { mut iter, first } => {
                if let Some((idx, elem)) = iter.next() {
                    if !first {
                        f.write_str(", ")?;
                    }
                    write!(f, "({idx}, ")?;
                    stack.push(RuntimeDebugStep::ArrayEntries { iter, first: false });
                    stack.push(RuntimeDebugStep::Str(")"));
                    stack.push(RuntimeDebugStep::Val(elem));
                }
            }
            RuntimeDebugStep::RecordEntries { mut iter, first } => {
                if let Some((k, v)) = iter.next() {
                    if !first {
                        f.write_str(", ")?;
                    }
                    write!(f, "{k:?}: ")?;
                    stack.push(RuntimeDebugStep::RecordEntries { iter, first: false });
                    stack.push(RuntimeDebugStep::Val(v));
                }
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Iterative drop for container types
// ---------------------------------------------------------------------------

/// What holds runtime values, and so can nest to any depth. Each is dropped by
/// [`drop_contents`], as the data model's containers are by code of their own,
/// so that no depth of nesting overflows the thread's stack.
trait RuntimeContainer {
    /// Moves each container directly inside this one onto `stack`.
    fn move_containers(&mut self, stack: &mut Vec<RuntimeValue>);
}

/// Moves `value` onto `stack`, if it could be a [`RuntimeContainer`], leaving
/// `null` in its place. Data holds no runtime values, so it stays.
fn move_container(value: &mut RuntimeValue, stack: &mut Vec<RuntimeValue>) {
    if !matches!(value, RuntimeValue::Data(_)) {
        stack.push(mem::replace(value, RuntimeValue::Data(Value::Null)));
    }
}

/// Drops what is inside a container which is being dropped, with a stack of its
/// own in place of recursion.
fn drop_contents(container: &mut impl RuntimeContainer) {
    /// Empties a container which nothing else shares, so that dropping it drops
    /// nothing more.
    fn empty_unshared<T: RuntimeContainer>(container: Arc<T>, stack: &mut Vec<RuntimeValue>) {
        if let Some(mut container) = Arc::into_inner(container) {
            container.move_containers(stack);
        }
    }

    let mut stack = Vec::new();
    container.move_containers(&mut stack);
    while let Some(value) = stack.pop() {
        match value {
            RuntimeValue::Error(e) => empty_unshared(e, &mut stack),
            RuntimeValue::RuntimeArray(a) => empty_unshared(a, &mut stack),
            RuntimeValue::RuntimeRecord(r) => empty_unshared(r, &mut stack),
            RuntimeValue::RuntimePickle(p) => empty_unshared(p, &mut stack),
            RuntimeValue::RuntimeMessage(m) => empty_unshared(m, &mut stack),
            _ => {}
        }
    }
}

impl RuntimeValue {
    /// Returns the shared standard `core:intrinsics` object (belonging to no
    /// vat, without `.iota()` or `.exit`).
    pub fn standard_intrinsics() -> Self {
        Self::Intrinsics {
            id: system_iotas::id_of("core:intrinsics.intrinsics"),
            vat_id: VatId::ROOT,
            exit: None,
        }
    }

    /// Builds a record from runtime entries, collapsing to `Data(Value::Record)`
    /// whenever every entry value is pure data.
    pub fn from_record_map(
        map: BTreeMap<FlanStringAtom, RuntimeValue>,
    ) -> Result<Self, RuntimeError> {
        for key in map.keys() {
            if key.code_point_len() > flan_data_model::MAX_SYMBOL_LENGTH {
                return Err(RuntimeError::symbol_too_long());
            }
        }
        let all_data = map.values().all(|v| matches!(v, RuntimeValue::Data(_)));
        if all_data {
            let data_map: BTreeMap<FlanStringAtom, Value> = map
                .into_iter()
                .map(|(k, v)| match v {
                    RuntimeValue::Data(dv) => (k, dv),
                    _ => unreachable!(),
                })
                .collect();
            Ok(Self::Data(Value::Record(FabricRecord::from_map(data_map)?)))
        } else {
            Ok(Self::RuntimeRecord(Arc::new(RuntimeRecordObject::new(map))))
        }
    }

    /// Builds a pickle from a tag and runtime payload, collapsing to
    /// `Data(Value::Pickle)` when the payload is pure data.
    pub fn from_pickle(tag: FlanStringAtom, payload: RuntimeValue) -> Result<Self, RuntimeError> {
        if tag.code_point_len() > flan_data_model::MAX_SYMBOL_LENGTH {
            return Err(RuntimeError::symbol_too_long());
        }
        match payload {
            RuntimeValue::Data(v) => Ok(Self::Data(Value::pickle(tag, v)?)),
            payload => Ok(Self::RuntimePickle(Arc::new(RuntimePickleObject {
                tag,
                payload,
            }))),
        }
    }

    /// Builds a message from already-validated dense `Array` (`args`) and
    /// `Record` (`keywords`, defaulting to the empty record when `None`),
    /// preserving the exact supplied containers (`Arc` identity) through
    /// construction and `.args`/`.keywords` reads.
    pub fn from_message_containers(
        name: FlanStringAtom,
        args: RuntimeValue,
        keywords: Option<RuntimeValue>,
    ) -> Result<Self, RuntimeError> {
        if name.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(RuntimeError::symbol_too_long());
        }
        match (args, keywords) {
            (RuntimeValue::Data(Value::Array(a)), None) => {
                let msg = FabricMessage::new_preserving_keywords(name, a, None)?;
                Ok(Self::Data(Value::Message(msg)))
            }
            (RuntimeValue::Data(Value::Array(a)), Some(RuntimeValue::Data(Value::Record(r)))) => {
                let msg = FabricMessage::new_preserving_keywords(name, a, Some(r))?;
                Ok(Self::Data(Value::Message(msg)))
            }
            (
                args @ (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)),
                keywords,
            ) => {
                let keywords = match keywords {
                    None => RuntimeValue::Data(Value::Record(FabricMessage::shared_no_keywords())),
                    Some(
                        r @ (RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_)),
                    ) => r,
                    _ => {
                        unreachable!("from_message_containers requires validated Array and Record")
                    }
                };
                Ok(Self::RuntimeMessage(Arc::new(RuntimeMessageObject {
                    name,
                    args,
                    keywords,
                })))
            }
            _ => unreachable!("from_message_containers requires validated Array and Record"),
        }
    }

    /// Builds a message from name, dense positional arguments, and keyword
    /// arguments, collapsing to `Data(Value::Message)` when every argument and
    /// keyword value is pure data.
    pub fn from_message(
        name: FlanStringAtom,
        args: Vec<RuntimeValue>,
        keywords: BTreeMap<FlanStringAtom, RuntimeValue>,
    ) -> Result<Self, RuntimeError> {
        if name.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(RuntimeError::symbol_too_long());
        }
        if args.len() > MAX_ARRAY_LENGTH {
            return Err(RuntimeError::array_too_long());
        }
        let mut arr_builder = RuntimeArrayBuilder::new();
        for arg in args {
            arr_builder.push(arg)?;
        }
        let args_val = arr_builder.finish()?;
        let kw_val = RuntimeValue::from_record_map(keywords)?;
        Self::from_message_containers(name, args_val, Some(kw_val))
    }

    /// Returns `true` if this value may transitively reference heap-allocated
    /// handles (`Function`, `Breaker`, `Intrinsics`, runtime containers) or
    /// carries a per-vat [`IdentityKey`](crate::vats::IdentityKey) whose
    /// cross-vat weak-table entries must stay live while the value is reachable
    /// (including `Iota` and vat-owned capabilities referenced only from a
    /// compiled constant pool).
    pub(crate) fn needs_gc_trace(&self) -> bool {
        !matches!(
            self,
            Self::Data(_)
                | Self::Class(ClassObject::Class(_) | ClassObject::Metaclass(_))
                | Self::Intrinsics { exit: None, .. }
                | Self::DataFormat(_)
                | Self::BuiltinFn(_)
        ) && !matches!(self, Self::Iota(io) if io.is_shared())
    }

    /// Returns this value's class object (`get class`).
    pub fn class_object(&self) -> ClassObject {
        match self {
            Self::Data(v) => ClassObject::Class(BuiltinClass::from_value_type(v.value_type())),
            Self::Iota(_) => ClassObject::Class(BuiltinClass::Iota),
            Self::Class(cls) => cls.class_of(),
            Self::Intrinsics { .. } => ClassObject::Class(BuiltinClass::Intrinsics),
            Self::DataFormat(df) => ClassObject::Class(df.class()),
            Self::BuiltinFn(_) | Self::HostFn(_) => ClassObject::Class(BuiltinClass::Function),
            Self::OutputStream(_) => ClassObject::Class(BuiltinClass::OutputStream),
            Self::InputStream(_) => ClassObject::Class(BuiltinClass::InputStream),
            Self::RewindableInputStream(_) => {
                ClassObject::Class(BuiltinClass::RewindableInputStream)
            }
            Self::StreamMark(_) => ClassObject::Class(BuiltinClass::StreamMark),
            Self::FileSystem(_) => ClassObject::Class(BuiltinClass::FileSystem),
            Self::Debugger(_) => ClassObject::Class(BuiltinClass::Debugger),
            Self::DebuggerFormat(_) => ClassObject::Class(BuiltinClass::DebuggerFormat),
            Self::Terminal(_) => ClassObject::Class(BuiltinClass::Terminal),
            Self::Vats(_) => ClassObject::Class(BuiltinClass::Vats),
            Self::Vat(_) => ClassObject::Class(BuiltinClass::Vat),
            Self::Forwarder(_) => ClassObject::Class(BuiltinClass::Forwarder),
            Self::FormatReader(_) => ClassObject::Class(BuiltinClass::FormatReader),
            Self::Function(_) => ClassObject::Class(BuiltinClass::Function),
            Self::Breaker(_) => ClassObject::Class(BuiltinClass::Breaker),
            Self::Error(_) => ClassObject::Class(BuiltinClass::Error),
            Self::UserObject(oh) => ClassObject::UserClass(oh.class.clone()),
            Self::Guard(_) => ClassObject::Class(BuiltinClass::Guard),
            Self::RuntimeArray(_) => ClassObject::Class(BuiltinClass::Array),
            Self::RuntimeRecord(_) => ClassObject::Class(BuiltinClass::Record),
            Self::RuntimePickle(_) => ClassObject::Class(BuiltinClass::Pickle),
            Self::RuntimeMessage(_) => ClassObject::Class(BuiltinClass::Message),
        }
    }

    /// Returns this value's Flan class name (for `Class` objects, this is
    /// `"metaclass <Name>"`; for metaclasses, `"Class"`).
    pub fn class_name(&self) -> Cow<'static, str> {
        self.class_object().name()
    }

    /// Returns this value's Flan class name exactly, unpaired surrogates included.
    pub fn class_name_atom(&self) -> FlanStringAtom {
        self.class_object().name_atom()
    }

    /// Returns the runtime type tag used by `BaseFabricValue.typeName`
    /// (`"object"` for all `Object`s, `"iota"` for `Iota`, or the data type's
    /// class name).
    pub const fn type_key(&self) -> &'static str {
        match self {
            Self::Data(v) => BuiltinClass::from_value_type(v.value_type()).name(),
            Self::Iota(_) => "Iota",
            Self::Class(_)
            | Self::Intrinsics { .. }
            | Self::DataFormat(_)
            | Self::BuiltinFn(_)
            | Self::HostFn(_)
            | Self::OutputStream(_)
            | Self::InputStream(_)
            | Self::RewindableInputStream(_)
            | Self::StreamMark(_)
            | Self::FileSystem(_)
            | Self::Debugger(_)
            | Self::DebuggerFormat(_)
            | Self::Terminal(_)
            | Self::Vats(_)
            | Self::Vat(_)
            | Self::Forwarder(_)
            | Self::FormatReader(_)
            | Self::Function(_)
            | Self::Breaker(_)
            | Self::Error(_)
            | Self::UserObject(_)
            | Self::Guard(_) => "Object",
            Self::RuntimeArray(_) => "Array",
            Self::RuntimeRecord(_) => "Record",
            Self::RuntimePickle(_) => "Pickle",
            Self::RuntimeMessage(_) => "Message",
        }
    }

    /// Returns `true` if this value is an identity-bearing `Object` (not data
    /// and not `Iota`).
    pub const fn is_object(&self) -> bool {
        matches!(
            self,
            Self::Class(_)
                | Self::Intrinsics { .. }
                | Self::DataFormat(_)
                | Self::BuiltinFn(_)
                | Self::HostFn(_)
                | Self::OutputStream(_)
                | Self::InputStream(_)
                | Self::RewindableInputStream(_)
                | Self::StreamMark(_)
                | Self::FileSystem(_)
                | Self::Debugger(_)
                | Self::DebuggerFormat(_)
                | Self::Terminal(_)
                | Self::Vats(_)
                | Self::Vat(_)
                | Self::Forwarder(_)
                | Self::FormatReader(_)
                | Self::Function(_)
                | Self::Breaker(_)
                | Self::Error(_)
                | Self::UserObject(_)
                | Self::Guard(_)
        )
    }

    /// Returns this object's human-readable name (for `ObjectLacksMethod`), or
    /// `None` if not a named object.
    pub fn object_name(&self) -> Option<FlanStringAtom> {
        match self {
            Self::Class(cls) => cls.iota_name(),
            Self::Intrinsics { .. } => Some(FlanStringAtom::from("intrinsics")),
            Self::DataFormat(df) => Some(FlanStringAtom::from(df.name())),
            Self::BuiltinFn(bf) => Some(FlanStringAtom::from(bf.name())),
            Self::HostFn(hf) => Some(hf.name().clone()),
            Self::OutputStream(s) => Some(s.name().clone()),
            Self::InputStream(s) => Some(s.name().clone()),
            Self::RewindableInputStream(s) => Some(s.name().clone()),
            Self::FileSystem(_) => Some(FlanStringAtom::from("fileSystem")),
            Self::Debugger(_) => Some(FlanStringAtom::from("debugger")),
            Self::DebuggerFormat(_) => Some(FlanStringAtom::from("debuggerFormat")),
            Self::Terminal(_) => Some(FlanStringAtom::from("terminal")),
            Self::Vats(_) => Some(FlanStringAtom::from("vats")),
            Self::Forwarder(fwd) => fwd.iota_name().cloned(),
            Self::Function(f) => f.name.clone(),
            Self::Breaker(b) => b.iota_name.clone(),
            Self::UserObject(oh) => oh.class.iota_name.clone(),
            Self::Guard(gh) => gh.iota_name.clone(),
            _ => None,
        }
    }

    /// Returns this object's `Iota` if it is an `Object` (not data, not `Iota`).
    pub fn object_iota(&self) -> Option<IotaObject> {
        match self {
            Self::Class(cls) => Some(cls.iota()),
            Self::Intrinsics { id, vat_id, exit } => {
                let name = Some(FlanStringAtom::from("intrinsics"));
                if exit.is_some() {
                    Some(IotaObject::in_vat(*id, *vat_id, name))
                } else {
                    Some(IotaObject::shared(*id, name))
                }
            }
            Self::DataFormat(df) => Some(IotaObject::shared(
                df.iota_id(),
                Some(FlanStringAtom::from(df.name())),
            )),
            Self::BuiltinFn(bf) => Some(IotaObject::shared(
                bf.iota_id(),
                Some(FlanStringAtom::from(bf.name())),
            )),
            Self::HostFn(hf) => Some(IotaObject::in_vat(
                hf.id(),
                hf.vat_id(),
                Some(hf.name().clone()),
            )),
            Self::OutputStream(s) => Some(IotaObject::in_vat(
                s.id(),
                s.vat_id(),
                Some(s.name().clone()),
            )),
            Self::InputStream(s) => Some(IotaObject::in_vat(
                s.id(),
                s.vat_id(),
                Some(s.name().clone()),
            )),
            Self::RewindableInputStream(s) => Some(IotaObject::in_vat(
                s.id(),
                s.vat_id(),
                Some(s.name().clone()),
            )),
            Self::StreamMark(m) => Some(IotaObject::in_vat(m.id(), m.vat_id(), None)),
            Self::FileSystem(fs) => Some(IotaObject::in_vat(
                fs.id(),
                fs.vat_id(),
                Some(FlanStringAtom::from("fileSystem")),
            )),
            Self::Debugger(d) => Some(IotaObject::in_vat(
                d.id(),
                d.vat_id(),
                Some(FlanStringAtom::from("debugger")),
            )),
            Self::DebuggerFormat(df) => Some(IotaObject::in_vat(
                df.id(),
                df.vat_id(),
                Some(FlanStringAtom::from("debuggerFormat")),
            )),
            Self::Terminal(t) => Some(IotaObject::in_vat(
                t.id(),
                t.vat_id(),
                Some(FlanStringAtom::from("terminal")),
            )),
            Self::Vats(v) => Some(IotaObject::in_vat(
                v.id(),
                v.vat_id(),
                Some(FlanStringAtom::from("vats")),
            )),
            Self::Vat(v) => Some(IotaObject::in_vat(v.id(), v.vat_id(), None)),
            Self::Forwarder(fwd) => Some(IotaObject::in_vat(
                fwd.id(),
                fwd.vat_id(),
                fwd.iota_name().cloned(),
            )),
            Self::FormatReader(r) => Some(IotaObject::in_vat(r.id(), r.vat_id(), None)),
            Self::Function(f) => Some(IotaObject::in_vat(f.iota, f.vat_id, f.name.clone())),
            Self::Breaker(b) => Some(IotaObject::in_vat(b.iota, b.vat_id, b.iota_name.clone())),
            Self::Error(e) => Some(IotaObject::in_vat(e.iota, e.vat_id, None)),
            Self::UserObject(oh) => Some(IotaObject::in_vat(
                oh.iota,
                oh.vat_id,
                oh.class.iota_name.clone(),
            )),
            Self::Guard(gh) => Some(IotaObject::in_vat(gh.iota, gh.vat_id, gh.iota_name.clone())),
            _ => None,
        }
    }

    /// Returns the object ordering key `(class_name, class_iota_id, self_iota_id)`
    /// matching `FabricObject._impl_compare`.
    fn object_order_key(&self) -> Option<(FlanStringAtom, i64, i64)> {
        match self {
            Self::Class(cls) => Some((
                cls.class_name_atom(),
                cls.class_of().iota_id(),
                cls.iota_id(),
            )),
            Self::Intrinsics { id, .. } => Some((
                FlanStringAtom::from("Intrinsics"),
                BuiltinClass::Intrinsics.id(),
                *id,
            )),
            Self::DataFormat(df) => Some((
                FlanStringAtom::from(df.class().name()),
                df.class().id(),
                df.iota_id(),
            )),
            Self::BuiltinFn(bf) => Some((
                FlanStringAtom::from("Function"),
                BuiltinClass::Function.id(),
                bf.iota_id(),
            )),
            Self::HostFn(hf) => Some((
                FlanStringAtom::from("Function"),
                BuiltinClass::Function.id(),
                hf.id(),
            )),
            Self::OutputStream(s) => Some((
                FlanStringAtom::from("OutputStream"),
                BuiltinClass::OutputStream.id(),
                s.id(),
            )),
            Self::InputStream(s) => Some((
                FlanStringAtom::from("InputStream"),
                BuiltinClass::InputStream.id(),
                s.id(),
            )),
            Self::RewindableInputStream(s) => Some((
                FlanStringAtom::from("RewindableInputStream"),
                BuiltinClass::RewindableInputStream.id(),
                s.id(),
            )),
            Self::StreamMark(m) => Some((
                FlanStringAtom::from("StreamMark"),
                BuiltinClass::StreamMark.id(),
                m.id(),
            )),
            Self::FileSystem(fs) => Some((
                FlanStringAtom::from("FileSystem"),
                BuiltinClass::FileSystem.id(),
                fs.id(),
            )),
            Self::Debugger(d) => Some((
                FlanStringAtom::from("Debugger"),
                BuiltinClass::Debugger.id(),
                d.id(),
            )),
            Self::DebuggerFormat(df) => Some((
                FlanStringAtom::from("DebuggerFormat"),
                BuiltinClass::DebuggerFormat.id(),
                df.id(),
            )),
            Self::Terminal(t) => Some((
                FlanStringAtom::from("Terminal"),
                BuiltinClass::Terminal.id(),
                t.id(),
            )),
            Self::Vats(v) => Some((
                FlanStringAtom::from("Vats"),
                BuiltinClass::Vats.id(),
                v.id(),
            )),
            Self::Vat(v) => Some((FlanStringAtom::from("Vat"), BuiltinClass::Vat.id(), v.id())),
            Self::Forwarder(fwd) => Some((
                FlanStringAtom::from("Forwarder"),
                BuiltinClass::Forwarder.id(),
                fwd.id(),
            )),
            Self::FormatReader(r) => Some((
                FlanStringAtom::from("FormatReader"),
                BuiltinClass::FormatReader.id(),
                r.id(),
            )),
            Self::Function(f) => Some((
                FlanStringAtom::from("Function"),
                BuiltinClass::Function.id(),
                f.iota,
            )),
            Self::Breaker(b) => Some((
                FlanStringAtom::from("Breaker"),
                BuiltinClass::Breaker.id(),
                b.iota,
            )),
            Self::Error(e) => Some((
                FlanStringAtom::from("Error"),
                BuiltinClass::Error.id(),
                e.iota,
            )),
            Self::UserObject(oh) => Some((oh.class.name.clone(), oh.class.iota, oh.iota)),
            Self::Guard(gh) => Some((
                FlanStringAtom::from("Guard"),
                BuiltinClass::Guard.id(),
                gh.iota,
            )),
            _ => None,
        }
    }

    /// Inter-type equality (`:==:`).
    pub fn data_equals(&self, other: &Self) -> Result<bool, RuntimeError> {
        data_equals_iter(CmpVal::Runtime(self), CmpVal::Runtime(other))
    }

    /// Inter-type total order (`:<=>:`).
    pub fn data_compare(&self, other: &Self) -> Result<Ordering, RuntimeError> {
        data_compare_iter(CmpVal::Runtime(self), CmpVal::Runtime(other))
    }

    /// Intra-type equality (`==`).
    pub fn intra_equals(&self, other: &Self) -> Result<bool, RuntimeError> {
        if self.type_key() != other.type_key() {
            return Err(problem_err(Problem::ComparedClassesDiffer {
                first_class_name: FlanStringAtom::from(self.class_name().as_ref()),
                second_class_name: FlanStringAtom::from(other.class_name().as_ref()),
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
            return Err(problem_err(Problem::ComparedClassesDiffer {
                first_class_name: FlanStringAtom::from(self.class_name().as_ref()),
                second_class_name: FlanStringAtom::from(other.class_name().as_ref()),
            }));
        }
        match (self, other) {
            (Self::Data(a), Self::Data(b)) => a.intra_compare(b),
            _ => Ok(self.data_compare(other)?.into()),
        }
    }
}

#[derive(Clone, Copy)]
enum CmpVal<'a> {
    Runtime(&'a RuntimeValue),
    Data(&'a Value),
}

impl<'a> CmpVal<'a> {
    #[inline]
    fn normalize(self) -> Self {
        match self {
            Self::Runtime(RuntimeValue::Data(v)) => Self::Data(v),
            other => other,
        }
    }

    fn class_name(self) -> Cow<'static, str> {
        match self {
            Self::Data(v) => Cow::Borrowed(v.class_name()),
            Self::Runtime(r) => r.class_name(),
        }
    }

    fn object_order_key(self) -> Option<(FlanStringAtom, i64, i64)> {
        match self {
            Self::Data(_) => None,
            Self::Runtime(r) => r.object_order_key(),
        }
    }
}

#[derive(Clone, Copy)]
enum ArrayView<'a> {
    Data(&'a FabricArray),
    Runtime(&'a SparseRuntimeArray),
}

impl<'a> ArrayView<'a> {
    fn len(self) -> usize {
        match self {
            Self::Data(a) => a.len(),
            Self::Runtime(a) => a.len(),
        }
    }

    fn present_at(self, pos: usize) -> Option<(usize, CmpVal<'a>)> {
        match self {
            Self::Data(a) => a.present_at(pos).map(|(i, v)| (i, CmpVal::Data(v))),
            Self::Runtime(a) => a.present_at(pos).map(|(i, v)| (i, CmpVal::Runtime(v))),
        }
    }

    fn get(self, index: usize) -> Option<CmpVal<'a>> {
        match self {
            Self::Data(a) => a.get(index).map(CmpVal::Data),
            Self::Runtime(a) => a.get(index).map(CmpVal::Runtime),
        }
    }
}

enum RecordIter<'a> {
    Data(std::collections::btree_map::Iter<'a, FlanStringAtom, Value>),
    Runtime(std::collections::btree_map::Iter<'a, FlanStringAtom, RuntimeValue>),
}

impl<'a> RecordIter<'a> {
    fn next_entry(&mut self) -> Option<(&'a FlanStringAtom, CmpVal<'a>)> {
        match self {
            Self::Data(it) => it.next().map(|(k, v)| (k, CmpVal::Data(v))),
            Self::Runtime(it) => it.next().map(|(k, v)| (k, CmpVal::Runtime(v))),
        }
    }
}

enum RtEqFrame<'a> {
    Array {
        a: ArrayView<'a>,
        b: ArrayView<'a>,
        pos: usize,
        depth: usize,
    },
    Record {
        a: RecordIter<'a>,
        b: RecordIter<'a>,
        depth: usize,
    },
    Pair {
        a: CmpVal<'a>,
        b: CmpVal<'a>,
        depth: usize,
    },
}

fn data_equals_iter(root_a: CmpVal<'_>, root_b: CmpVal<'_>) -> Result<bool, RuntimeError> {
    let mut frames: Vec<RtEqFrame<'_>> = Vec::new();
    let mut a = root_a;
    let mut b = root_b;
    let mut depth = 0usize;

    loop {
        let na = a.normalize();
        let nb = b.normalize();

        match (na, nb) {
            (CmpVal::Data(x), CmpVal::Data(y)) => {
                if !x.data_equals_from_depth(y, depth)? {
                    return Ok(false);
                }
            }
            (CmpVal::Runtime(x), CmpVal::Runtime(y)) if std::ptr::eq(x, y) => {}
            (CmpVal::Runtime(RuntimeValue::Iota(x)), CmpVal::Runtime(RuntimeValue::Iota(y))) => {
                if x.id != y.id {
                    return Ok(false);
                }
            }
            (CmpVal::Runtime(RuntimeValue::Class(x)), CmpVal::Runtime(RuntimeValue::Class(y))) => {
                if x != y {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::Intrinsics { id: x, .. }),
                CmpVal::Runtime(RuntimeValue::Intrinsics { id: y, .. }),
            ) => {
                if x != y {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::DataFormat(x)),
                CmpVal::Runtime(RuntimeValue::DataFormat(y)),
            ) => {
                if x != y {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::BuiltinFn(x)),
                CmpVal::Runtime(RuntimeValue::BuiltinFn(y)),
            ) => {
                if x != y {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::HostFn(x)),
                CmpVal::Runtime(RuntimeValue::HostFn(y)),
            ) => {
                if x.id() != y.id() || x.vat_id() != y.vat_id() {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::OutputStream(x)),
                CmpVal::Runtime(RuntimeValue::OutputStream(y)),
            ) => {
                if x.id() != y.id() {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::InputStream(x)),
                CmpVal::Runtime(RuntimeValue::InputStream(y)),
            ) => {
                if x.id() != y.id() {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::RewindableInputStream(x)),
                CmpVal::Runtime(RuntimeValue::RewindableInputStream(y)),
            ) => {
                if x.id() != y.id() {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::StreamMark(x)),
                CmpVal::Runtime(RuntimeValue::StreamMark(y)),
            ) => {
                if x.id() != y.id() {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::FileSystem(x)),
                CmpVal::Runtime(RuntimeValue::FileSystem(y)),
            ) => {
                if x.id() != y.id() {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::Debugger(x)),
                CmpVal::Runtime(RuntimeValue::Debugger(y)),
            ) => {
                if x.id() != y.id() {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::DebuggerFormat(x)),
                CmpVal::Runtime(RuntimeValue::DebuggerFormat(y)),
            ) => {
                if x.id() != y.id() {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::Terminal(x)),
                CmpVal::Runtime(RuntimeValue::Terminal(y)),
            ) => {
                if x.id() != y.id() || x.uid() != y.uid() {
                    return Ok(false);
                }
            }
            (CmpVal::Runtime(RuntimeValue::Vats(x)), CmpVal::Runtime(RuntimeValue::Vats(y))) => {
                if x.id() != y.id() || x.uid() != y.uid() {
                    return Ok(false);
                }
            }
            (CmpVal::Runtime(RuntimeValue::Vat(x)), CmpVal::Runtime(RuntimeValue::Vat(y))) => {
                if x.id() != y.id() || x.uid() != y.uid() {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::Forwarder(x)),
                CmpVal::Runtime(RuntimeValue::Forwarder(y)),
            ) => {
                if x.uid() != y.uid() {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::FormatReader(x)),
                CmpVal::Runtime(RuntimeValue::FormatReader(y)),
            ) => {
                if x.id() != y.id() {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::Function(x)),
                CmpVal::Runtime(RuntimeValue::Function(y)),
            ) => {
                if x.iota != y.iota {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::Breaker(x)),
                CmpVal::Runtime(RuntimeValue::Breaker(y)),
            ) => {
                if x.iota != y.iota {
                    return Ok(false);
                }
            }
            (CmpVal::Runtime(RuntimeValue::Error(x)), CmpVal::Runtime(RuntimeValue::Error(y))) => {
                if x.iota != y.iota {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::UserObject(x)),
                CmpVal::Runtime(RuntimeValue::UserObject(y)),
            ) => {
                if x.iota != y.iota {
                    return Ok(false);
                }
            }
            (CmpVal::Runtime(RuntimeValue::Guard(x)), CmpVal::Runtime(RuntimeValue::Guard(y))) => {
                if x != y {
                    return Ok(false);
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::RuntimeMessage(x)),
                CmpVal::Runtime(RuntimeValue::RuntimeMessage(y)),
            ) => {
                if !Arc::ptr_eq(x, y) {
                    let msg_depth = depth + 1;
                    check_depth(msg_depth)?;
                    if x.name != y.name
                        || x.args_len() != y.args_len()
                        || x.keywords_len() != y.keywords_len()
                    {
                        return Ok(false);
                    }
                    if x.keywords_len() > 0 {
                        frames.push(RtEqFrame::Pair {
                            a: CmpVal::Runtime(&x.keywords),
                            b: CmpVal::Runtime(&y.keywords),
                            depth: msg_depth,
                        });
                    }
                    if x.args_len() > 0 {
                        frames.push(RtEqFrame::Pair {
                            a: CmpVal::Runtime(&x.args),
                            b: CmpVal::Runtime(&y.args),
                            depth: msg_depth,
                        });
                    }
                }
            }
            (CmpVal::Data(Value::Message(x)), CmpVal::Runtime(RuntimeValue::RuntimeMessage(y))) => {
                let msg_depth = depth + 1;
                check_depth(msg_depth)?;
                if x.name() != &y.name
                    || x.args().len() != y.args_len()
                    || x.keywords().len() != y.keywords_len()
                {
                    return Ok(false);
                }
                if y.args_len() > 0 {
                    match &y.args {
                        RuntimeValue::Data(Value::Array(ya)) => {
                            if !Value::Array(x.args().clone())
                                .data_equals_from_depth(&Value::Array(ya.clone()), msg_depth)?
                            {
                                return Ok(false);
                            }
                        }
                        RuntimeValue::RuntimeArray(ya) => {
                            let inner_depth = msg_depth + 1;
                            check_depth(inner_depth)?;
                            frames.push(RtEqFrame::Array {
                                a: ArrayView::Data(x.args()),
                                b: ArrayView::Runtime(ya),
                                pos: 0,
                                depth: inner_depth,
                            });
                        }
                        _ => unreachable!(),
                    }
                }
                if y.keywords_len() > 0 {
                    match &y.keywords {
                        RuntimeValue::Data(Value::Record(yk)) => {
                            if !Value::Record(x.keywords().clone())
                                .data_equals_from_depth(&Value::Record(yk.clone()), msg_depth)?
                            {
                                return Ok(false);
                            }
                        }
                        RuntimeValue::RuntimeRecord(yk) => {
                            let inner_depth = msg_depth + 1;
                            check_depth(inner_depth)?;
                            let pos = if y.args_len() > 0
                                && matches!(&y.args, RuntimeValue::RuntimeArray(_))
                            {
                                frames.len() - 1
                            } else {
                                frames.len()
                            };
                            frames.insert(
                                pos,
                                RtEqFrame::Record {
                                    a: RecordIter::Data(x.keywords().iter()),
                                    b: RecordIter::Runtime(yk.iter()),
                                    depth: inner_depth,
                                },
                            );
                        }
                        _ => unreachable!(),
                    }
                }
            }
            (CmpVal::Runtime(RuntimeValue::RuntimeMessage(x)), CmpVal::Data(Value::Message(y))) => {
                let msg_depth = depth + 1;
                check_depth(msg_depth)?;
                if &x.name != y.name()
                    || x.args_len() != y.args().len()
                    || x.keywords_len() != y.keywords().len()
                {
                    return Ok(false);
                }
                if x.args_len() > 0 {
                    match &x.args {
                        RuntimeValue::Data(Value::Array(xa)) => {
                            if !Value::Array(xa.clone()).data_equals_from_depth(
                                &Value::Array(y.args().clone()),
                                msg_depth,
                            )? {
                                return Ok(false);
                            }
                        }
                        RuntimeValue::RuntimeArray(xa) => {
                            let inner_depth = msg_depth + 1;
                            check_depth(inner_depth)?;
                            frames.push(RtEqFrame::Array {
                                a: ArrayView::Runtime(xa),
                                b: ArrayView::Data(y.args()),
                                pos: 0,
                                depth: inner_depth,
                            });
                        }
                        _ => unreachable!(),
                    }
                }
                if x.keywords_len() > 0 {
                    match &x.keywords {
                        RuntimeValue::Data(Value::Record(xk)) => {
                            if !Value::Record(xk.clone()).data_equals_from_depth(
                                &Value::Record(y.keywords().clone()),
                                msg_depth,
                            )? {
                                return Ok(false);
                            }
                        }
                        RuntimeValue::RuntimeRecord(xk) => {
                            let inner_depth = msg_depth + 1;
                            check_depth(inner_depth)?;
                            let pos = if x.args_len() > 0
                                && matches!(&x.args, RuntimeValue::RuntimeArray(_))
                            {
                                frames.len() - 1
                            } else {
                                frames.len()
                            };
                            frames.insert(
                                pos,
                                RtEqFrame::Record {
                                    a: RecordIter::Runtime(xk.iter()),
                                    b: RecordIter::Data(y.keywords().iter()),
                                    depth: inner_depth,
                                },
                            );
                        }
                        _ => unreachable!(),
                    }
                }
            }
            (
                CmpVal::Runtime(RuntimeValue::RuntimeArray(x)),
                CmpVal::Runtime(RuntimeValue::RuntimeArray(y)),
            ) => {
                if !Arc::ptr_eq(x, y) {
                    let next = depth + 1;
                    check_depth(next)?;
                    if x.len() != y.len() || x.size() != y.size() {
                        return Ok(false);
                    }
                    frames.push(RtEqFrame::Array {
                        a: ArrayView::Runtime(x),
                        b: ArrayView::Runtime(y),
                        pos: 0,
                        depth: next,
                    });
                }
            }
            (CmpVal::Data(Value::Array(x)), CmpVal::Runtime(RuntimeValue::RuntimeArray(y))) => {
                let next = depth + 1;
                check_depth(next)?;
                if x.len() != y.len() || x.size() != y.size() {
                    return Ok(false);
                }
                frames.push(RtEqFrame::Array {
                    a: ArrayView::Data(x),
                    b: ArrayView::Runtime(y),
                    pos: 0,
                    depth: next,
                });
            }
            (CmpVal::Runtime(RuntimeValue::RuntimeArray(x)), CmpVal::Data(Value::Array(y))) => {
                let next = depth + 1;
                check_depth(next)?;
                if x.len() != y.len() || x.size() != y.size() {
                    return Ok(false);
                }
                frames.push(RtEqFrame::Array {
                    a: ArrayView::Runtime(x),
                    b: ArrayView::Data(y),
                    pos: 0,
                    depth: next,
                });
            }
            (
                CmpVal::Runtime(RuntimeValue::RuntimeRecord(x)),
                CmpVal::Runtime(RuntimeValue::RuntimeRecord(y)),
            ) => {
                if !Arc::ptr_eq(x, y) {
                    let next = depth + 1;
                    check_depth(next)?;
                    if x.len() != y.len() {
                        return Ok(false);
                    }
                    frames.push(RtEqFrame::Record {
                        a: RecordIter::Runtime(x.iter()),
                        b: RecordIter::Runtime(y.iter()),
                        depth: next,
                    });
                }
            }
            (CmpVal::Data(Value::Record(x)), CmpVal::Runtime(RuntimeValue::RuntimeRecord(y))) => {
                let next = depth + 1;
                check_depth(next)?;
                if x.len() != y.len() {
                    return Ok(false);
                }
                frames.push(RtEqFrame::Record {
                    a: RecordIter::Data(x.iter()),
                    b: RecordIter::Runtime(y.iter()),
                    depth: next,
                });
            }
            (CmpVal::Runtime(RuntimeValue::RuntimeRecord(x)), CmpVal::Data(Value::Record(y))) => {
                let next = depth + 1;
                check_depth(next)?;
                if x.len() != y.len() {
                    return Ok(false);
                }
                frames.push(RtEqFrame::Record {
                    a: RecordIter::Runtime(x.iter()),
                    b: RecordIter::Data(y.iter()),
                    depth: next,
                });
            }
            (
                CmpVal::Runtime(RuntimeValue::RuntimePickle(x)),
                CmpVal::Runtime(RuntimeValue::RuntimePickle(y)),
            ) => {
                if !Arc::ptr_eq(x, y) {
                    let next = depth + 1;
                    check_depth(next)?;
                    if x.tag != y.tag {
                        return Ok(false);
                    }
                    a = CmpVal::Runtime(&x.payload);
                    b = CmpVal::Runtime(&y.payload);
                    depth = next;
                    continue;
                }
            }
            (CmpVal::Data(Value::Pickle(x)), CmpVal::Runtime(RuntimeValue::RuntimePickle(y))) => {
                let next = depth + 1;
                check_depth(next)?;
                if x.tag() != &y.tag {
                    return Ok(false);
                }
                a = CmpVal::Data(x.payload());
                b = CmpVal::Runtime(&y.payload);
                depth = next;
                continue;
            }
            (CmpVal::Runtime(RuntimeValue::RuntimePickle(x)), CmpVal::Data(Value::Pickle(y))) => {
                let next = depth + 1;
                check_depth(next)?;
                if &x.tag != y.tag() {
                    return Ok(false);
                }
                a = CmpVal::Runtime(&x.payload);
                b = CmpVal::Data(y.payload());
                depth = next;
                continue;
            }
            _ => return Ok(false),
        }

        let mut next_pair = None;
        while let Some(frame) = frames.last_mut() {
            match frame {
                RtEqFrame::Array {
                    a: av,
                    b: bv,
                    pos,
                    depth: d,
                } => {
                    // Walk the first array's present elements by index (skipping
                    // its holes). At each index, a hole in the second array
                    // means they differ; otherwise compare the two elements.
                    let p = *pos;
                    if let Some((ia, va)) = av.present_at(p) {
                        let Some(vb) = bv.get(ia) else {
                            return Ok(false);
                        };
                        *pos = p + 1;
                        next_pair = Some((va, vb, *d));
                        break;
                    }
                    frames.pop();
                }
                RtEqFrame::Record {
                    a: ai,
                    b: bi,
                    depth: d,
                } => {
                    if let (Some((ka, va)), Some((kb, vb))) = (ai.next_entry(), bi.next_entry()) {
                        if ka != kb {
                            return Ok(false);
                        }
                        next_pair = Some((va, vb, *d));
                        break;
                    }
                    frames.pop();
                }
                RtEqFrame::Pair {
                    a: pa,
                    b: pb,
                    depth: d,
                } => {
                    let pair = (*pa, *pb, *d);
                    frames.pop();
                    next_pair = Some(pair);
                    break;
                }
            }
        }

        match next_pair {
            Some((next_a, next_b, next_d)) => {
                a = next_a;
                b = next_b;
                depth = next_d;
            }
            None => return Ok(true),
        }
    }
}

enum RtCmpFrame<'a> {
    Array {
        a: ArrayView<'a>,
        b: ArrayView<'a>,
        pos_a: usize,
        pos_b: usize,
        depth: usize,
    },
    Record {
        a: RecordIter<'a>,
        b: RecordIter<'a>,
        depth: usize,
    },
    Pair {
        a: CmpVal<'a>,
        b: CmpVal<'a>,
        depth: usize,
    },
}

fn data_compare_iter(root_a: CmpVal<'_>, root_b: CmpVal<'_>) -> Result<Ordering, RuntimeError> {
    let mut frames: Vec<RtCmpFrame<'_>> = Vec::new();
    let mut a = root_a;
    let mut b = root_b;
    let mut depth = 0usize;

    loop {
        let na = a.normalize();
        let nb = b.normalize();

        match (na.object_order_key(), nb.object_order_key()) {
            (Some(k1), Some(k2)) => {
                let ord = k1.cmp(&k2);
                if ord != Ordering::Equal {
                    return Ok(ord);
                }
            }
            (Some(_), None) => return Ok(Ordering::Greater),
            (None, Some(_)) => return Ok(Ordering::Less),
            (None, None) => match (na, nb) {
                (CmpVal::Data(x), CmpVal::Data(y)) => {
                    let ord = x.data_compare_from_depth(y, depth)?;
                    if ord != Ordering::Equal {
                        return Ok(ord);
                    }
                }
                (CmpVal::Runtime(x), CmpVal::Runtime(y)) if std::ptr::eq(x, y) => {}
                (
                    CmpVal::Runtime(RuntimeValue::Iota(x)),
                    CmpVal::Runtime(RuntimeValue::Iota(y)),
                ) => {
                    let ord = x.id.cmp(&y.id);
                    if ord != Ordering::Equal {
                        return Ok(ord);
                    }
                }
                (
                    CmpVal::Runtime(RuntimeValue::RuntimeArray(x)),
                    CmpVal::Runtime(RuntimeValue::RuntimeArray(y)),
                ) => {
                    if !Arc::ptr_eq(x, y) {
                        let next = depth + 1;
                        check_depth(next)?;
                        frames.push(RtCmpFrame::Array {
                            a: ArrayView::Runtime(x),
                            b: ArrayView::Runtime(y),
                            pos_a: 0,
                            pos_b: 0,
                            depth: next,
                        });
                    }
                }
                (CmpVal::Data(Value::Array(x)), CmpVal::Runtime(RuntimeValue::RuntimeArray(y))) => {
                    let next = depth + 1;
                    check_depth(next)?;
                    frames.push(RtCmpFrame::Array {
                        a: ArrayView::Data(x),
                        b: ArrayView::Runtime(y),
                        pos_a: 0,
                        pos_b: 0,
                        depth: next,
                    });
                }
                (CmpVal::Runtime(RuntimeValue::RuntimeArray(x)), CmpVal::Data(Value::Array(y))) => {
                    let next = depth + 1;
                    check_depth(next)?;
                    frames.push(RtCmpFrame::Array {
                        a: ArrayView::Runtime(x),
                        b: ArrayView::Data(y),
                        pos_a: 0,
                        pos_b: 0,
                        depth: next,
                    });
                }
                (
                    CmpVal::Runtime(RuntimeValue::RuntimeRecord(x)),
                    CmpVal::Runtime(RuntimeValue::RuntimeRecord(y)),
                ) => {
                    if !Arc::ptr_eq(x, y) {
                        let next = depth + 1;
                        check_depth(next)?;
                        frames.push(RtCmpFrame::Record {
                            a: RecordIter::Runtime(x.iter()),
                            b: RecordIter::Runtime(y.iter()),
                            depth: next,
                        });
                    }
                }
                (
                    CmpVal::Data(Value::Record(x)),
                    CmpVal::Runtime(RuntimeValue::RuntimeRecord(y)),
                ) => {
                    let next = depth + 1;
                    check_depth(next)?;
                    frames.push(RtCmpFrame::Record {
                        a: RecordIter::Data(x.iter()),
                        b: RecordIter::Runtime(y.iter()),
                        depth: next,
                    });
                }
                (
                    CmpVal::Runtime(RuntimeValue::RuntimeRecord(x)),
                    CmpVal::Data(Value::Record(y)),
                ) => {
                    let next = depth + 1;
                    check_depth(next)?;
                    frames.push(RtCmpFrame::Record {
                        a: RecordIter::Runtime(x.iter()),
                        b: RecordIter::Data(y.iter()),
                        depth: next,
                    });
                }
                (
                    CmpVal::Runtime(RuntimeValue::RuntimePickle(x)),
                    CmpVal::Runtime(RuntimeValue::RuntimePickle(y)),
                ) => {
                    if !Arc::ptr_eq(x, y) {
                        let next = depth + 1;
                        check_depth(next)?;
                        let tord = x.tag.cmp(&y.tag);
                        if tord != Ordering::Equal {
                            return Ok(tord);
                        }
                        a = CmpVal::Runtime(&x.payload);
                        b = CmpVal::Runtime(&y.payload);
                        depth = next;
                        continue;
                    }
                }
                (
                    CmpVal::Data(Value::Pickle(x)),
                    CmpVal::Runtime(RuntimeValue::RuntimePickle(y)),
                ) => {
                    let next = depth + 1;
                    check_depth(next)?;
                    let tord = x.tag().cmp(&y.tag);
                    if tord != Ordering::Equal {
                        return Ok(tord);
                    }
                    a = CmpVal::Data(x.payload());
                    b = CmpVal::Runtime(&y.payload);
                    depth = next;
                    continue;
                }
                (
                    CmpVal::Runtime(RuntimeValue::RuntimePickle(x)),
                    CmpVal::Data(Value::Pickle(y)),
                ) => {
                    let next = depth + 1;
                    check_depth(next)?;
                    let tord = x.tag.cmp(y.tag());
                    if tord != Ordering::Equal {
                        return Ok(tord);
                    }
                    a = CmpVal::Runtime(&x.payload);
                    b = CmpVal::Data(y.payload());
                    depth = next;
                    continue;
                }
                (
                    CmpVal::Runtime(RuntimeValue::RuntimeMessage(x)),
                    CmpVal::Runtime(RuntimeValue::RuntimeMessage(y)),
                ) => {
                    if !Arc::ptr_eq(x, y) {
                        let msg_depth = depth + 1;
                        check_depth(msg_depth)?;
                        let nord = x.name.cmp(&y.name);
                        if nord != Ordering::Equal {
                            return Ok(nord);
                        }
                        if x.keywords_len() > 0 || y.keywords_len() > 0 {
                            frames.push(RtCmpFrame::Pair {
                                a: CmpVal::Runtime(&x.keywords),
                                b: CmpVal::Runtime(&y.keywords),
                                depth: msg_depth,
                            });
                        }
                        if x.args_len() > 0 || y.args_len() > 0 {
                            frames.push(RtCmpFrame::Pair {
                                a: CmpVal::Runtime(&x.args),
                                b: CmpVal::Runtime(&y.args),
                                depth: msg_depth,
                            });
                        }
                    }
                }
                (
                    CmpVal::Data(Value::Message(x)),
                    CmpVal::Runtime(RuntimeValue::RuntimeMessage(y)),
                ) => {
                    let msg_depth = depth + 1;
                    check_depth(msg_depth)?;
                    let nord = x.name().cmp(&y.name);
                    if nord != Ordering::Equal {
                        return Ok(nord);
                    }
                    let inner_depth = msg_depth + 1;
                    if !x.keywords().is_empty() || y.keywords_len() > 0 {
                        match &y.keywords {
                            RuntimeValue::Data(Value::Record(yk)) => {
                                check_depth(inner_depth)?;
                                frames.push(RtCmpFrame::Record {
                                    a: RecordIter::Data(x.keywords().iter()),
                                    b: RecordIter::Data(yk.iter()),
                                    depth: inner_depth,
                                });
                            }
                            RuntimeValue::RuntimeRecord(yk) => {
                                check_depth(inner_depth)?;
                                frames.push(RtCmpFrame::Record {
                                    a: RecordIter::Data(x.keywords().iter()),
                                    b: RecordIter::Runtime(yk.iter()),
                                    depth: inner_depth,
                                });
                            }
                            _ => unreachable!(),
                        }
                    }
                    if !x.args().is_empty() || y.args_len() > 0 {
                        match &y.args {
                            RuntimeValue::Data(Value::Array(ya)) => {
                                let ord = Value::Array(x.args().clone()).data_compare_from_depth(
                                    &Value::Array(ya.clone()),
                                    msg_depth,
                                )?;
                                if ord != Ordering::Equal {
                                    return Ok(ord);
                                }
                            }
                            RuntimeValue::RuntimeArray(ya) => {
                                check_depth(inner_depth)?;
                                frames.push(RtCmpFrame::Array {
                                    a: ArrayView::Data(x.args()),
                                    b: ArrayView::Runtime(ya),
                                    pos_a: 0,
                                    pos_b: 0,
                                    depth: inner_depth,
                                });
                            }
                            _ => unreachable!(),
                        }
                    }
                }
                (
                    CmpVal::Runtime(RuntimeValue::RuntimeMessage(x)),
                    CmpVal::Data(Value::Message(y)),
                ) => {
                    let msg_depth = depth + 1;
                    check_depth(msg_depth)?;
                    let nord = x.name.cmp(y.name());
                    if nord != Ordering::Equal {
                        return Ok(nord);
                    }
                    let inner_depth = msg_depth + 1;
                    if x.keywords_len() > 0 || !y.keywords().is_empty() {
                        match &x.keywords {
                            RuntimeValue::Data(Value::Record(xk)) => {
                                check_depth(inner_depth)?;
                                frames.push(RtCmpFrame::Record {
                                    a: RecordIter::Data(xk.iter()),
                                    b: RecordIter::Data(y.keywords().iter()),
                                    depth: inner_depth,
                                });
                            }
                            RuntimeValue::RuntimeRecord(xk) => {
                                check_depth(inner_depth)?;
                                frames.push(RtCmpFrame::Record {
                                    a: RecordIter::Runtime(xk.iter()),
                                    b: RecordIter::Data(y.keywords().iter()),
                                    depth: inner_depth,
                                });
                            }
                            _ => unreachable!(),
                        }
                    }
                    if x.args_len() > 0 || !y.args().is_empty() {
                        match &x.args {
                            RuntimeValue::Data(Value::Array(xa)) => {
                                let ord = Value::Array(xa.clone()).data_compare_from_depth(
                                    &Value::Array(y.args().clone()),
                                    msg_depth,
                                )?;
                                if ord != Ordering::Equal {
                                    return Ok(ord);
                                }
                            }
                            RuntimeValue::RuntimeArray(xa) => {
                                check_depth(inner_depth)?;
                                frames.push(RtCmpFrame::Array {
                                    a: ArrayView::Runtime(xa),
                                    b: ArrayView::Data(y.args()),
                                    pos_a: 0,
                                    pos_b: 0,
                                    depth: inner_depth,
                                });
                            }
                            _ => unreachable!(),
                        }
                    }
                }
                _ => {
                    let ord = na.class_name().as_ref().cmp(nb.class_name().as_ref());
                    if ord != Ordering::Equal {
                        return Ok(ord);
                    }
                }
            },
        }

        let mut next_pair = None;
        while let Some(frame) = frames.last_mut() {
            match frame {
                RtCmpFrame::Array {
                    a: av,
                    b: bv,
                    pos_a,
                    pos_b,
                    depth: d,
                } => {
                    let min_len = av.len().min(bv.len());
                    let next_a = av.present_at(*pos_a).filter(|(idx, _)| *idx < min_len);
                    let next_b = bv.present_at(*pos_b).filter(|(idx, _)| *idx < min_len);
                    match (next_a, next_b) {
                        (None, None) => {
                            let ord = av.len().cmp(&bv.len());
                            if ord != Ordering::Equal {
                                return Ok(ord);
                            }
                            frames.pop();
                        }
                        (Some(_), None) => return Ok(Ordering::Greater),
                        (None, Some(_)) => return Ok(Ordering::Less),
                        (Some((ia, va)), Some((ib, vb))) => match ia.cmp(&ib) {
                            Ordering::Less => return Ok(Ordering::Greater),
                            Ordering::Greater => return Ok(Ordering::Less),
                            Ordering::Equal => {
                                *pos_a += 1;
                                *pos_b += 1;
                                next_pair = Some((va, vb, *d));
                                break;
                            }
                        },
                    }
                }
                RtCmpFrame::Record {
                    a: ai,
                    b: bi,
                    depth: d,
                } => match (ai.next_entry(), bi.next_entry()) {
                    (None, None) => {
                        frames.pop();
                    }
                    (Some(_), None) => return Ok(Ordering::Greater),
                    (None, Some(_)) => return Ok(Ordering::Less),
                    (Some((ka, va)), Some((kb, vb))) => {
                        let kord = ka.cmp(kb);
                        if kord != Ordering::Equal {
                            return Ok(kord);
                        }
                        next_pair = Some((va, vb, *d));
                        break;
                    }
                },
                RtCmpFrame::Pair {
                    a: pa,
                    b: pb,
                    depth: d,
                } => {
                    let pair = (*pa, *pb, *d);
                    frames.pop();
                    next_pair = Some(pair);
                    break;
                }
            }
        }

        match next_pair {
            Some((next_a, next_b, next_d)) => {
                a = next_a;
                b = next_b;
                depth = next_d;
            }
            None => return Ok(Ordering::Equal),
        }
    }
}

fn check_depth(depth: usize) -> Result<(), RuntimeError> {
    if depth > MAX_COMPARE_DEPTH {
        return Err(problem_err(Problem::ComparedTooDeep {
            max: BigInt::from(MAX_COMPARE_DEPTH),
        }));
    }
    Ok(())
}

/// Renders `value` as canonical `debug` text with default cut limits for
/// `layout`.
pub fn stringify_runtime_debug(
    value: &RuntimeValue,
    layout: Layout,
) -> Result<String, RuntimeError> {
    stringify_runtime_debug_with_limits(value, layout, DebugLimits::default_for(layout))
}

/// Renders `value` as canonical `debug` text with explicit `limits`.
pub fn stringify_runtime_debug_with_limits(
    value: &RuntimeValue,
    layout: Layout,
    limits: DebugLimits,
) -> Result<String, RuntimeError> {
    let mut sink = TextSink::new();
    write_runtime_value_with_indent_step_and_state_and_limits(
        value,
        layout,
        FormatMode::Debug,
        2,
        None,
        limits,
        &mut sink,
    )?;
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

/// Identity key for `debug` label tracking (`ObjectWalk`), distinguishing an
/// `Iota` from the object whose `iota` it is, disambiguating internal remade
/// capabilities and `Forwarder` handles by `uid`, and agreeing with
/// [`RuntimeValue::same_identity`].
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
enum IdentityKey {
    Iota(VatId, i64),
    BuiltinClass(BuiltinClass),
    BuiltinMetaclass(BuiltinClass),
    SharedObject(i64),
    UserClass(UserClassId),
    UserMetaclass(UserClassId),
    UserObject(UserObjectId),
    Func(FuncId),
    Breaker(BreakerId),
    Guard(GuardId),
    Error(usize),
    Capability(VatId, i64, u64),
    Forwarder(u64),
}

impl RuntimeValue {
    fn identity_key(&self) -> Option<IdentityKey> {
        match self {
            Self::Data(_)
            | Self::RuntimeArray(_)
            | Self::RuntimeRecord(_)
            | Self::RuntimePickle(_)
            | Self::RuntimeMessage(_) => None,
            Self::Iota(iota) => Some(IdentityKey::Iota(iota.vat_id, iota.id)),
            Self::Class(ClassObject::Class(c)) => Some(IdentityKey::BuiltinClass(*c)),
            Self::Class(ClassObject::Metaclass(c)) => Some(IdentityKey::BuiltinMetaclass(*c)),
            Self::Class(ClassObject::UserClass(h)) => Some(IdentityKey::UserClass(h.id)),
            Self::Class(ClassObject::UserMetaclass(h)) => Some(IdentityKey::UserMetaclass(h.id)),
            Self::Intrinsics { id, vat_id, exit } => {
                if exit.is_some() {
                    Some(IdentityKey::Capability(*vat_id, *id, 0))
                } else {
                    Some(IdentityKey::SharedObject(*id))
                }
            }
            Self::DataFormat(df) => Some(IdentityKey::SharedObject(df.iota_id())),
            Self::BuiltinFn(bf) => Some(IdentityKey::SharedObject(bf.iota_id())),
            Self::HostFn(hf) => Some(IdentityKey::Capability(hf.vat_id(), hf.id(), 0)),
            Self::OutputStream(s) => Some(IdentityKey::Capability(s.vat_id(), s.id(), s.uid())),
            Self::InputStream(s) => Some(IdentityKey::Capability(s.vat_id(), s.id(), s.uid())),
            Self::RewindableInputStream(s) => Some(IdentityKey::Capability(s.vat_id(), s.id(), 0)),
            Self::StreamMark(m) => Some(IdentityKey::Capability(m.vat_id(), m.id(), 0)),
            Self::FileSystem(fs) => Some(IdentityKey::Capability(fs.vat_id(), fs.id(), fs.uid())),
            Self::Debugger(d) => Some(IdentityKey::Capability(d.vat_id(), d.id(), d.uid())),
            Self::DebuggerFormat(df) => {
                Some(IdentityKey::Capability(df.vat_id(), df.id(), df.uid()))
            }
            Self::Terminal(t) => Some(IdentityKey::Capability(t.vat_id(), t.id(), t.uid())),
            Self::Vats(v) => Some(IdentityKey::Capability(v.vat_id(), v.id(), v.uid())),
            Self::Vat(v) => Some(IdentityKey::Capability(v.vat_id(), v.id(), v.uid())),
            Self::Forwarder(fwd) => Some(IdentityKey::Forwarder(fwd.uid())),
            Self::FormatReader(r) => Some(IdentityKey::Capability(r.vat_id(), r.id(), 0)),
            Self::Function(f) => Some(IdentityKey::Func(f.id)),
            Self::Breaker(b) => Some(IdentityKey::Breaker(b.id)),
            Self::Error(e) => Some(IdentityKey::Error(Arc::as_ptr(e) as usize)),
            Self::UserObject(oh) => Some(IdentityKey::UserObject(oh.id)),
            Self::Guard(gh) => Some(IdentityKey::Guard(gh.id)),
        }
    }
}

/// Pointer identity of an `Arc`-backed runtime container for depth-aware
/// memoization in [`ObjectWalk`].
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
enum ContainerPtr {
    Array(usize),
    Record(usize),
    Pickle(usize),
    Message(usize),
}

/// Depth- and limit-aware iterative walk over a [`RuntimeValue`] before the
/// first identity-bearing value is written in `debug` form (`ObjectWalk.js`).
struct ObjectWalk<'a> {
    repeated: HashSet<IdentityKey>,
    states: HashMap<IdentityKey, Vec<(FlanStringAtom, &'a RuntimeValue)>>,
}

impl<'a> ObjectWalk<'a> {
    fn run(
        root: &'a RuntimeValue,
        state_heap: Option<&'a SessionHeap>,
        limits: DebugLimits,
        sink: &dyn OutputSink,
    ) -> Self {
        let mut seen: HashSet<IdentityKey> = HashSet::new();
        let mut repeated: HashSet<IdentityKey> = HashSet::new();
        let mut states: HashMap<IdentityKey, Vec<(FlanStringAtom, &'a RuntimeValue)>> =
            HashMap::new();
        let mut opened_depths: HashMap<ContainerPtr, (usize, Option<usize>)> = HashMap::new();
        let mut pending: Vec<(&'a RuntimeValue, usize)> = Vec::new();

        if !matches!(root, RuntimeValue::Data(_)) {
            pending.push((root, 0));
        }

        let note_opened = |opened: &mut HashMap<ContainerPtr, (usize, Option<usize>)>,
                           ptr: ContainerPtr,
                           depth: usize|
         -> bool {
            let at = if limits.max_depth.is_none() { 0 } else { depth };
            match opened.entry(ptr) {
                Entry::Vacant(e) => {
                    e.insert((at, None));
                    true
                }
                Entry::Occupied(mut e) => {
                    let (least, next) = *e.get();
                    if next.is_some_and(|n| at >= n) {
                        return false;
                    }
                    e.insert((least.min(at), Some(least.max(at))));
                    true
                }
            }
        };

        let mut parts: Vec<&'a RuntimeValue> = Vec::new();

        while let Some((val, depth)) = pending.pop() {
            if sink.should_stop() {
                break;
            }
            if let Some(key) = val.identity_key() {
                if !seen.insert(key) {
                    repeated.insert(key);
                    continue;
                }
                if let Some(heap) = state_heap {
                    let state_entries = match val {
                        RuntimeValue::UserObject(oh) => {
                            Some(collect_user_object_state(oh.id, heap))
                        }
                        RuntimeValue::Class(ClassObject::UserClass(uh)) => {
                            collect_user_class_state(uh.id, heap)
                        }
                        _ => None,
                    };
                    if let Some(entries) = state_entries {
                        let inner = depth + 1;
                        if limits.max_depth.is_none_or(|m| inner <= m) {
                            let take = limits
                                .max_items
                                .map_or(entries.len(), |m| entries.len().min(m));
                            for (_, v) in entries[..take].iter().rev() {
                                if !matches!(v, RuntimeValue::Data(_)) {
                                    pending.push((v, inner));
                                }
                            }
                        }
                        states.insert(key, entries);
                    }
                }
                continue;
            }

            parts.clear();
            match val {
                RuntimeValue::Data(_) => {}
                RuntimeValue::RuntimeArray(arr) => {
                    let inner = depth + 1;
                    if limits.max_depth.is_some_and(|m| inner > m)
                        || !note_opened(
                            &mut opened_depths,
                            ContainerPtr::Array(Arc::as_ptr(arr) as usize),
                            depth,
                        )
                    {
                        continue;
                    }
                    let mut count = 0usize;
                    let mut cursor = 0usize;
                    for (index, elem) in arr.entries() {
                        if index > cursor {
                            if limits.max_items.is_some_and(|m| count >= m) {
                                break;
                            }
                            count += 1;
                        }
                        if limits.max_items.is_some_and(|m| count >= m) {
                            break;
                        }
                        count += 1;
                        if !matches!(elem, RuntimeValue::Data(_)) {
                            parts.push(elem);
                        }
                        cursor = index + 1;
                    }
                    for v in parts.drain(..).rev() {
                        pending.push((v, inner));
                    }
                }
                RuntimeValue::RuntimeRecord(map) => {
                    let inner = depth + 1;
                    if limits.max_depth.is_some_and(|m| inner > m)
                        || !note_opened(
                            &mut opened_depths,
                            ContainerPtr::Record(Arc::as_ptr(map) as usize),
                            depth,
                        )
                    {
                        continue;
                    }
                    for (count, v) in map.values().enumerate() {
                        if limits.max_items.is_some_and(|m| count >= m) {
                            break;
                        }
                        if !matches!(v, RuntimeValue::Data(_)) {
                            parts.push(v);
                        }
                    }
                    for v in parts.drain(..).rev() {
                        pending.push((v, inner));
                    }
                }
                RuntimeValue::RuntimePickle(pickle) => {
                    let inner = depth + 1;
                    if limits.max_depth.is_some_and(|m| inner > m)
                        || !note_opened(
                            &mut opened_depths,
                            ContainerPtr::Pickle(Arc::as_ptr(pickle) as usize),
                            depth,
                        )
                    {
                        continue;
                    }
                    let payload = &pickle.payload;
                    if !matches!(payload, RuntimeValue::Data(_)) {
                        pending.push((payload, inner));
                    }
                }
                RuntimeValue::RuntimeMessage(msg) => {
                    let inner = depth + 2;
                    if limits.max_depth.is_some_and(|m| inner > m)
                        || !note_opened(
                            &mut opened_depths,
                            ContainerPtr::Message(Arc::as_ptr(msg) as usize),
                            depth,
                        )
                    {
                        continue;
                    }
                    let mut count = 0usize;
                    match &msg.args {
                        RuntimeValue::Data(Value::Array(a)) => {
                            count = limits.max_items.map_or(a.len(), |m| a.len().min(m));
                        }
                        RuntimeValue::RuntimeArray(a) => {
                            for (_, arg) in a.entries() {
                                if limits.max_items.is_some_and(|m| count >= m) {
                                    break;
                                }
                                count += 1;
                                if !matches!(arg, RuntimeValue::Data(_)) {
                                    parts.push(arg);
                                }
                            }
                        }
                        _ => unreachable!(),
                    }
                    if limits.max_items.is_none_or(|m| count < m)
                        && let RuntimeValue::RuntimeRecord(r) = &msg.keywords
                    {
                        for v in r.values() {
                            if limits.max_items.is_some_and(|m| count >= m) {
                                break;
                            }
                            count += 1;
                            if !matches!(v, RuntimeValue::Data(_)) {
                                parts.push(v);
                            }
                        }
                    }
                    for v in parts.drain(..).rev() {
                        pending.push((v, inner));
                    }
                }
                _ => unreachable!("identity-bearing variants handled above"),
            }
        }

        Self { repeated, states }
    }
}

fn collect_user_object_state<'a>(
    oid: UserObjectId,
    heap: &'a SessionHeap,
) -> Vec<(FlanStringAtom, &'a RuntimeValue)> {
    let obj = heap.user_object(oid);
    let mut entries: BTreeMap<FlanStringAtom, &'a RuntimeValue> = BTreeMap::new();
    for (i, lvl) in obj.levels.iter().enumerate() {
        let cls_name = &heap.user_class(lvl.class_id).handle.name;
        for (vname, cid) in &lvl.var_cells {
            if let Some(ref v) = heap.cell(*cid).value {
                let repeated_below = obj.levels[i + 1..]
                    .iter()
                    .any(|below| below.var_cells.iter().any(|(n, _)| n == vname));
                let key = if repeated_below {
                    let mut kb = flan_util::FlanStringAtomBuf::new();
                    kb.push_string(cls_name);
                    kb.push_str(".");
                    kb.push_string(vname);
                    kb.into_atom()
                } else {
                    vname.clone()
                };
                entries.insert(key, v);
            }
        }
    }
    entries.into_iter().collect()
}

fn collect_user_class_state<'a>(
    cid: UserClassId,
    heap: &'a SessionHeap,
) -> Option<Vec<(FlanStringAtom, &'a RuntimeValue)>> {
    let cls_entry = heap.user_class(cid);
    let has_static_vars = cls_entry
        .static_levels
        .iter()
        .any(|lvl| !lvl.var_cells.is_empty());
    if !has_static_vars {
        return None;
    }
    let mut entries: BTreeMap<FlanStringAtom, &'a RuntimeValue> = BTreeMap::new();
    for (i, lvl) in cls_entry.static_levels.iter().enumerate() {
        let lvl_cls_name = &heap.user_class(lvl.class_id).handle.name;
        for (vname, cell_id) in &lvl.var_cells {
            if let Some(ref v) = heap.cell(*cell_id).value {
                let repeated_below = cls_entry.static_levels[i + 1..]
                    .iter()
                    .any(|below| below.var_cells.iter().any(|(n, _)| n == vname));
                let key = if repeated_below {
                    let mut kb = flan_util::FlanStringAtomBuf::new();
                    kb.push_string(lvl_cls_name);
                    kb.push_str(".");
                    kb.push_string(vname);
                    kb.into_atom()
                } else {
                    vname.clone()
                };
                entries.insert(key, v);
            }
        }
    }
    Some(entries.into_iter().collect())
}

enum WriteTask<'a> {
    Value {
        val: &'a RuntimeValue,
        indent_level: usize,
        depth: usize,
    },
    DataValue {
        val: &'a Value,
        indent_level: usize,
        depth: usize,
    },
    Emit(SpanKind, Cow<'static, str>),
}

/// Iteratively writes `value` in `debug` format to `sink`.
pub fn write_runtime_debug(
    value: &RuntimeValue,
    layout: Layout,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    write_runtime_value(value, layout, FormatMode::Debug, sink)
}

/// Iteratively writes `value` to `sink` in FVAL1 or `debug` format using the
/// default 2-space indent step.
pub(crate) fn write_runtime_value(
    value: &RuntimeValue,
    layout: Layout,
    mode: FormatMode,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    write_runtime_value_with_indent_step_and_state(value, layout, mode, 2, None, sink)
}

/// Iteratively writes `value` to `sink` in FVAL1 or `debug` format with the
/// given `indent_step` (spaces per level, 1..=16), delegating pure data
/// subtrees to `flan_fval1`'s writer.
pub(crate) fn write_runtime_value_with_indent_step(
    value: &RuntimeValue,
    layout: Layout,
    mode: FormatMode,
    indent_step: usize,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    write_runtime_value_with_indent_step_and_state(value, layout, mode, indent_step, None, sink)
}

/// Iteratively writes `value` to `sink` in FVAL1 or `debug` format, optionally
/// including user-object state records when `state_heap` is `Some` (for host
/// result rendering in `flan` / `debugger.inspect`), using
/// [`DebugLimits::default_for`] for `debug` output.
pub(crate) fn write_runtime_value_with_indent_step_and_state(
    value: &RuntimeValue,
    layout: Layout,
    mode: FormatMode,
    indent_step: usize,
    state_heap: Option<&SessionHeap>,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    write_runtime_value_with_indent_step_and_state_and_limits(
        value,
        layout,
        mode,
        indent_step,
        state_heap,
        DebugLimits::default_for(layout),
        sink,
    )
}

/// Iteratively writes `value` to `sink` in FVAL1 or `debug` format with
/// explicit [`DebugLimits`] (applied when `mode` is [`FormatMode::Debug`]).
pub(crate) fn write_runtime_value_with_indent_step_and_state_and_limits(
    value: &RuntimeValue,
    layout: Layout,
    mode: FormatMode,
    indent_step: usize,
    state_heap: Option<&SessionHeap>,
    limits: DebugLimits,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    with_debug_limit_sink(layout, mode, limits, sink, |sink| {
        write_runtime_value_inner(value, layout, mode, indent_step, state_heap, limits, sink)
    })
}

fn write_runtime_value_inner(
    value: &RuntimeValue,
    layout: Layout,
    mode: FormatMode,
    indent_step: usize,
    state_heap: Option<&SessionHeap>,
    limits: DebugLimits,
    sink: &mut dyn OutputSink,
) -> Result<(), RuntimeError> {
    let indented = layout == Layout::Indented;
    let indent_unit = " ".repeat(indent_step);
    let child_mode = match mode {
        FormatMode::Fval1 { .. } => FormatMode::Fval1 { prefixed: false },
        FormatMode::Debug => FormatMode::Debug,
    };
    let is_debug = matches!(mode, FormatMode::Debug);
    let check_write_depth = matches!(mode, FormatMode::Fval1 { .. });
    let max_depth = if is_debug { limits.max_depth } else { None };
    let max_items = if is_debug { limits.max_items } else { None };
    if let FormatMode::Fval1 { prefixed: true } = mode {
        sink.emit(SpanKind::Prefix, "fval1:");
        if indented {
            sink.emit(SpanKind::Whitespace, " ");
        }
    }

    let mut walk: Option<ObjectWalk<'_>> = None;
    let mut labels: HashMap<IdentityKey, usize> = HashMap::new();
    let mut stack: Vec<WriteTask<'_>> = vec![WriteTask::Value {
        val: value,
        indent_level: 0,
        depth: 0,
    }];

    let cut_text = |size: usize| -> String {
        if indented {
            format!("... size {size}")
        } else {
            format!("...size {size}")
        }
    };

    while let Some(task) = stack.pop() {
        if sink.should_stop() {
            return Ok(());
        }
        match task {
            WriteTask::Emit(kind, text) => sink.emit(kind, &text),
            WriteTask::DataValue {
                val,
                indent_level,
                depth,
            } => {
                write_value_at_indent_step_and_depth_with_limits(
                    val,
                    layout,
                    child_mode,
                    indent_level,
                    indent_step,
                    depth,
                    limits,
                    sink,
                )?;
            }
            WriteTask::Value {
                val,
                indent_level,
                depth,
            } => {
                if let Some(key) = val.identity_key() {
                    if !is_debug {
                        return Err(problem_err(Problem::ClassNotWritable {
                            format_name: FlanStringAtom::from("fval1"),
                            class_name: val.class_name_atom(),
                        }));
                    }
                    let w = walk
                        .get_or_insert_with(|| ObjectWalk::run(value, state_heap, limits, sink));
                    if sink.should_stop() {
                        return Ok(());
                    }
                    if w.repeated.contains(&key) {
                        if let Some(&label) = labels.get(&key) {
                            sink.emit(SpanKind::Keyword, &format!("#{label}"));
                            continue;
                        }
                        let label = labels.len() + 1;
                        labels.insert(key, label);
                        sink.emit(SpanKind::Keyword, &format!("#{label}="));
                    }
                    write_runtime_identity(val, indented, sink);
                    if let Some(entries) = w.states.remove(&key) {
                        sink.emit(SpanKind::Whitespace, " ");
                        let total = entries.len();
                        let next_depth = depth + 1;
                        if max_depth.is_some_and(|m| next_depth > m) {
                            write_cut_container("{", total == 0, total, "}", indented, sink);
                            continue;
                        }
                        if total == 0 {
                            sink.emit(SpanKind::Delimiter, "{");
                            sink.emit(SpanKind::Delimiter, "}");
                            continue;
                        }
                        sink.emit(SpanKind::Delimiter, "{");
                        if indented {
                            sink.emit(SpanKind::Whitespace, "\n");
                        }
                        let child_indent = if indented {
                            indent_unit.repeat(indent_level + 1)
                        } else {
                            String::new()
                        };
                        let close_indent = if indented {
                            indent_unit.repeat(indent_level)
                        } else {
                            String::new()
                        };
                        stack.push(WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
                        if indented {
                            stack.push(WriteTask::Emit(SpanKind::Indent, Cow::Owned(close_indent)));
                        }
                        let is_cut = max_items.is_some_and(|m| total > m);
                        let shown = if is_cut {
                            max_items.expect("checked Some")
                        } else {
                            total
                        };
                        if is_cut {
                            if indented {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Whitespace,
                                    Cow::Borrowed("\n"),
                                ));
                            }
                            stack.push(WriteTask::Emit(
                                SpanKind::Keyword,
                                Cow::Owned(cut_text(total)),
                            ));
                            if indented {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Indent,
                                    Cow::Owned(child_indent.clone()),
                                ));
                            }
                        }
                        for (idx, (k, v)) in entries.into_iter().take(shown).enumerate().rev() {
                            if indented {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Whitespace,
                                    Cow::Borrowed("\n"),
                                ));
                            }
                            if idx + 1 < shown || is_cut {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Punctuation,
                                    Cow::Borrowed(","),
                                ));
                            }
                            stack.push(WriteTask::Value {
                                val: v,
                                indent_level: indent_level + 1,
                                depth: next_depth,
                            });
                            if indented {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Whitespace,
                                    Cow::Borrowed(" "),
                                ));
                            }
                            stack.push(WriteTask::Emit(SpanKind::Punctuation, Cow::Borrowed(":")));
                            stack.push(WriteTask::Emit(
                                SpanKind::Key,
                                Cow::Owned(format_key(&k, indented)),
                            ));
                            if indented {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Indent,
                                    Cow::Owned(child_indent.clone()),
                                ));
                            }
                        }
                    }
                    continue;
                }

                match val {
                    RuntimeValue::Data(v) => {
                        write_value_at_indent_step_and_depth_with_limits(
                            v,
                            layout,
                            child_mode,
                            indent_level,
                            indent_step,
                            depth,
                            limits,
                            sink,
                        )?;
                    }
                    RuntimeValue::RuntimeMessage(msg) => {
                        let msg_depth = depth + 1;
                        let args_depth = depth + 2;
                        if check_write_depth
                            && (msg_depth > MAX_COMPARE_DEPTH || args_depth > MAX_COMPARE_DEPTH)
                        {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_COMPARE_DEPTH),
                            }));
                        }
                        let total = msg.args_len() + msg.keywords_len();
                        if max_depth.is_some_and(|m| args_depth > m) {
                            sink.emit(
                                SpanKind::Type,
                                &format!("#.{}", format_name(&msg.name, indented)),
                            );
                            write_cut_container("(", total == 0, total, ")", indented, sink);
                            continue;
                        }
                        sink.emit(
                            SpanKind::Type,
                            &format!("#.{}", format_name(&msg.name, indented)),
                        );
                        sink.emit(SpanKind::Delimiter, "(");
                        if total == 0 {
                            sink.emit(SpanKind::Delimiter, ")");
                            continue;
                        }
                        if indented {
                            sink.emit(SpanKind::Whitespace, "\n");
                        }
                        let child_indent = if indented {
                            indent_unit.repeat(indent_level + 1)
                        } else {
                            String::new()
                        };
                        let close_indent = if indented {
                            indent_unit.repeat(indent_level)
                        } else {
                            String::new()
                        };

                        stack.push(WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed(")")));
                        if indented {
                            stack.push(WriteTask::Emit(SpanKind::Indent, Cow::Owned(close_indent)));
                            stack.push(WriteTask::Emit(SpanKind::Whitespace, Cow::Borrowed("\n")));
                        }

                        let is_cut = max_items.is_some_and(|m| total > m);
                        let shown = if is_cut {
                            max_items.expect("checked Some")
                        } else {
                            total
                        };
                        let pos_len = msg.args_len();
                        let shown_pos = pos_len.min(shown);
                        let shown_kw = shown.saturating_sub(shown_pos);

                        if is_cut {
                            stack.push(WriteTask::Emit(
                                SpanKind::Keyword,
                                Cow::Owned(cut_text(total)),
                            ));
                            if indented {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Indent,
                                    Cow::Owned(child_indent.clone()),
                                ));
                            }
                        }

                        let mut idx = shown;
                        let push_sep = |stack: &mut Vec<WriteTask<'_>>, idx: &mut usize| {
                            *idx -= 1;
                            if *idx + 1 < shown || is_cut {
                                if indented {
                                    stack.push(WriteTask::Emit(
                                        SpanKind::Whitespace,
                                        Cow::Borrowed("\n"),
                                    ));
                                }
                                stack.push(WriteTask::Emit(
                                    SpanKind::Punctuation,
                                    Cow::Borrowed(","),
                                ));
                            }
                        };
                        let push_kw_key = |stack: &mut Vec<WriteTask<'_>>, k: &FlanStringAtom| {
                            if indented {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Whitespace,
                                    Cow::Borrowed(" "),
                                ));
                            }
                            stack.push(WriteTask::Emit(SpanKind::Punctuation, Cow::Borrowed(":")));
                            stack.push(WriteTask::Emit(
                                SpanKind::Key,
                                Cow::Owned(format_name(k, indented)),
                            ));
                            if indented {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Indent,
                                    Cow::Owned(child_indent.clone()),
                                ));
                            }
                        };
                        if shown_kw > 0 {
                            match &msg.keywords {
                                RuntimeValue::Data(Value::Record(r)) => {
                                    let kws: Vec<(&FlanStringAtom, &Value)> =
                                        r.iter().take(shown_kw).collect();
                                    for (k, v) in kws.into_iter().rev() {
                                        push_sep(&mut stack, &mut idx);
                                        stack.push(WriteTask::DataValue {
                                            val: v,
                                            indent_level: indent_level + 1,
                                            depth: args_depth,
                                        });
                                        push_kw_key(&mut stack, k);
                                    }
                                }
                                RuntimeValue::RuntimeRecord(r) => {
                                    let kws: Vec<(&FlanStringAtom, &RuntimeValue)> =
                                        r.iter().take(shown_kw).collect();
                                    for (k, v) in kws.into_iter().rev() {
                                        push_sep(&mut stack, &mut idx);
                                        stack.push(WriteTask::Value {
                                            val: v,
                                            indent_level: indent_level + 1,
                                            depth: args_depth,
                                        });
                                        push_kw_key(&mut stack, k);
                                    }
                                }
                                _ => unreachable!(),
                            }
                        }
                        if shown_pos > 0 {
                            match &msg.args {
                                RuntimeValue::Data(Value::Array(a)) => {
                                    let vals: Vec<&Value> = a
                                        .items()
                                        .filter_map(|it| match it {
                                            ArrayItem::Value { value, .. } => Some(value),
                                            ArrayItem::Holes { .. } => None,
                                        })
                                        .take(shown_pos)
                                        .collect();
                                    for arg in vals.into_iter().rev() {
                                        push_sep(&mut stack, &mut idx);
                                        stack.push(WriteTask::DataValue {
                                            val: arg,
                                            indent_level: indent_level + 1,
                                            depth: args_depth,
                                        });
                                        if indented {
                                            stack.push(WriteTask::Emit(
                                                SpanKind::Indent,
                                                Cow::Owned(child_indent.clone()),
                                            ));
                                        }
                                    }
                                }
                                RuntimeValue::RuntimeArray(a) => {
                                    let args: Vec<_> = a.entries().take(shown_pos).collect();
                                    for (_, arg) in args.into_iter().rev() {
                                        push_sep(&mut stack, &mut idx);
                                        stack.push(WriteTask::Value {
                                            val: arg,
                                            indent_level: indent_level + 1,
                                            depth: args_depth,
                                        });
                                        if indented {
                                            stack.push(WriteTask::Emit(
                                                SpanKind::Indent,
                                                Cow::Owned(child_indent.clone()),
                                            ));
                                        }
                                    }
                                }
                                _ => unreachable!(),
                            }
                        }
                    }
                    RuntimeValue::RuntimeArray(arr) => {
                        let next_depth = depth + 1;
                        if check_write_depth && next_depth > MAX_COMPARE_DEPTH {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_COMPARE_DEPTH),
                            }));
                        }
                        let total_size = arr.size();
                        if max_depth.is_some_and(|m| next_depth > m) {
                            write_cut_container(
                                "[",
                                arr.is_empty(),
                                total_size,
                                "]",
                                indented,
                                sink,
                            );
                            continue;
                        }
                        if arr.is_empty() {
                            sink.emit(SpanKind::Delimiter, "[");
                            sink.emit(SpanKind::Delimiter, "]");
                            continue;
                        }
                        sink.emit(SpanKind::Delimiter, "[");
                        if indented {
                            sink.emit(SpanKind::Whitespace, "\n");
                        }
                        let child_indent = if indented {
                            indent_unit.repeat(indent_level + 1)
                        } else {
                            String::new()
                        };
                        let close_indent = if indented {
                            indent_unit.repeat(indent_level)
                        } else {
                            String::new()
                        };

                        // Collect up to `max_items` array pieces in order,
                        // stopping early with a cut piece if another item
                        // follows.
                        let mut pieces: Vec<Vec<WriteTask<'_>>> = Vec::new();
                        let mut cursor = 0usize;
                        let mut is_cut = false;
                        let push_hole_piece =
                            |pieces: &mut Vec<Vec<WriteTask<'_>>>, count: usize| {
                                let mut p = Vec::new();
                                p.push(WriteTask::Emit(SpanKind::Keyword, Cow::Borrowed("hole")));
                                if count > 1 {
                                    if indented {
                                        p.push(WriteTask::Emit(
                                            SpanKind::Whitespace,
                                            Cow::Borrowed(" "),
                                        ));
                                    }
                                    p.push(WriteTask::Emit(
                                        SpanKind::Punctuation,
                                        Cow::Borrowed("*"),
                                    ));
                                    if indented {
                                        p.push(WriteTask::Emit(
                                            SpanKind::Whitespace,
                                            Cow::Borrowed(" "),
                                        ));
                                    }
                                    p.push(WriteTask::Emit(
                                        SpanKind::Int,
                                        Cow::Owned(count.to_string()),
                                    ));
                                }
                                pieces.push(p);
                            };

                        for (index, elem) in arr.entries() {
                            if index > cursor {
                                if max_items.is_some_and(|m| pieces.len() >= m) {
                                    is_cut = true;
                                    break;
                                }
                                push_hole_piece(&mut pieces, index - cursor);
                            }
                            if max_items.is_some_and(|m| pieces.len() >= m) {
                                is_cut = true;
                                break;
                            }
                            pieces.push(vec![WriteTask::Value {
                                val: elem,
                                indent_level: indent_level + 1,
                                depth: next_depth,
                            }]);
                            cursor = index + 1;
                        }
                        if !is_cut && arr.len() > cursor {
                            if max_items.is_some_and(|m| pieces.len() >= m) {
                                is_cut = true;
                            } else {
                                push_hole_piece(&mut pieces, arr.len() - cursor);
                            }
                        }
                        if is_cut {
                            pieces.push(vec![WriteTask::Emit(
                                SpanKind::Keyword,
                                Cow::Owned(cut_text(total_size)),
                            )]);
                        }

                        stack.push(WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("]")));
                        if indented {
                            stack.push(WriteTask::Emit(SpanKind::Indent, Cow::Owned(close_indent)));
                            stack.push(WriteTask::Emit(SpanKind::Whitespace, Cow::Borrowed("\n")));
                        }
                        let total_pieces = pieces.len();
                        for (idx, piece) in pieces.into_iter().enumerate().rev() {
                            if idx + 1 < total_pieces {
                                if indented {
                                    stack.push(WriteTask::Emit(
                                        SpanKind::Whitespace,
                                        Cow::Borrowed("\n"),
                                    ));
                                }
                                stack.push(WriteTask::Emit(
                                    SpanKind::Punctuation,
                                    Cow::Borrowed(","),
                                ));
                            }
                            for step in piece.into_iter().rev() {
                                stack.push(step);
                            }
                            if indented {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Indent,
                                    Cow::Owned(child_indent.clone()),
                                ));
                            }
                        }
                    }
                    RuntimeValue::RuntimeRecord(map) => {
                        let next_depth = depth + 1;
                        if check_write_depth && next_depth > MAX_COMPARE_DEPTH {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_COMPARE_DEPTH),
                            }));
                        }
                        let total = map.len();
                        if max_depth.is_some_and(|m| next_depth > m) {
                            write_cut_container("{", total == 0, total, "}", indented, sink);
                            continue;
                        }
                        if total == 0 {
                            sink.emit(SpanKind::Delimiter, "{");
                            sink.emit(SpanKind::Delimiter, "}");
                            continue;
                        }
                        sink.emit(SpanKind::Delimiter, "{");
                        if indented {
                            sink.emit(SpanKind::Whitespace, "\n");
                        }
                        let child_indent = if indented {
                            indent_unit.repeat(indent_level + 1)
                        } else {
                            String::new()
                        };
                        let close_indent = if indented {
                            indent_unit.repeat(indent_level)
                        } else {
                            String::new()
                        };

                        stack.push(WriteTask::Emit(SpanKind::Delimiter, Cow::Borrowed("}")));
                        if indented {
                            stack.push(WriteTask::Emit(SpanKind::Indent, Cow::Owned(close_indent)));
                        }
                        let is_cut = max_items.is_some_and(|m| total > m);
                        let shown = if is_cut {
                            max_items.expect("checked Some")
                        } else {
                            total
                        };
                        if is_cut {
                            if indented {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Whitespace,
                                    Cow::Borrowed("\n"),
                                ));
                            }
                            stack.push(WriteTask::Emit(
                                SpanKind::Keyword,
                                Cow::Owned(cut_text(total)),
                            ));
                            if indented {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Indent,
                                    Cow::Owned(child_indent.clone()),
                                ));
                            }
                        }
                        let entries: Vec<(&FlanStringAtom, &RuntimeValue)> =
                            map.iter().take(shown).collect();
                        for (idx, (k, v)) in entries.into_iter().enumerate().rev() {
                            if indented {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Whitespace,
                                    Cow::Borrowed("\n"),
                                ));
                            }
                            if idx + 1 < shown || is_cut {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Punctuation,
                                    Cow::Borrowed(","),
                                ));
                            }
                            stack.push(WriteTask::Value {
                                val: v,
                                indent_level: indent_level + 1,
                                depth: next_depth,
                            });
                            if indented {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Whitespace,
                                    Cow::Borrowed(" "),
                                ));
                            }
                            stack.push(WriteTask::Emit(SpanKind::Punctuation, Cow::Borrowed(":")));
                            stack.push(WriteTask::Emit(
                                SpanKind::Key,
                                Cow::Owned(format_key(k, indented)),
                            ));
                            if indented {
                                stack.push(WriteTask::Emit(
                                    SpanKind::Indent,
                                    Cow::Owned(child_indent.clone()),
                                ));
                            }
                        }
                    }
                    RuntimeValue::RuntimePickle(inner) => {
                        let next_depth = depth + 1;
                        if check_write_depth && next_depth > MAX_COMPARE_DEPTH {
                            return Err(problem_err(Problem::WrittenTooDeep {
                                max: BigInt::from(MAX_COMPARE_DEPTH),
                            }));
                        }
                        let RuntimePickleObject { tag, payload } = inner.as_ref();
                        let tag_text = format_debug_tag(tag, true, indented);
                        sink.emit(SpanKind::Type, &format!("#{tag_text}"));
                        if max_depth.is_some_and(|m| next_depth > m) {
                            sink.emit(SpanKind::Delimiter, "(");
                            sink.emit(SpanKind::Keyword, "...");
                            sink.emit(SpanKind::Delimiter, ")");
                            continue;
                        }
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
                    _ => unreachable!("identity-bearing variants handled above"),
                }
            }
        }
    }
    Ok(())
}

fn write_runtime_identity(val: &RuntimeValue, indented: bool, sink: &mut dyn OutputSink) {
    match val {
        RuntimeValue::Iota(iota) => {
            emit_identity_str("Iota", iota.name.as_ref(), iota.id, indented, sink);
        }
        RuntimeValue::Class(cls) => {
            let iota_name = cls.iota_name();
            emit_identity_str("Class", iota_name.as_ref(), cls.iota_id(), indented, sink);
        }
        RuntimeValue::Intrinsics { id, .. } => {
            let name = FlanStringAtom::from("intrinsics");
            emit_identity_str("Intrinsics", Some(&name), *id, indented, sink);
        }
        RuntimeValue::DataFormat(df) => {
            let name = FlanStringAtom::from(df.name());
            emit_identity_str(df.class().name(), Some(&name), df.iota_id(), indented, sink);
        }
        RuntimeValue::BuiltinFn(bf) => {
            let name = FlanStringAtom::from(bf.name());
            emit_identity_str("Function", Some(&name), bf.iota_id(), indented, sink);
        }
        RuntimeValue::HostFn(hf) => {
            emit_identity_str("Function", Some(hf.name()), hf.id(), indented, sink);
        }
        RuntimeValue::OutputStream(s) => {
            emit_identity_str("OutputStream", Some(s.name()), s.id(), indented, sink);
        }
        RuntimeValue::InputStream(s) => {
            emit_identity_str("InputStream", Some(s.name()), s.id(), indented, sink);
        }
        RuntimeValue::RewindableInputStream(s) => {
            emit_identity_str(
                "RewindableInputStream",
                Some(s.name()),
                s.id(),
                indented,
                sink,
            );
        }
        RuntimeValue::StreamMark(m) => {
            emit_identity_str("StreamMark", None, m.id(), indented, sink);
        }
        RuntimeValue::FileSystem(fs) => {
            let name = FlanStringAtom::from("fileSystem");
            emit_identity_str("FileSystem", Some(&name), fs.id(), indented, sink);
        }
        RuntimeValue::Debugger(d) => {
            let name = FlanStringAtom::from("debugger");
            emit_identity_str("Debugger", Some(&name), d.id(), indented, sink);
        }
        RuntimeValue::DebuggerFormat(df) => {
            let name = FlanStringAtom::from("debuggerFormat");
            emit_identity_str("DebuggerFormat", Some(&name), df.id(), indented, sink);
        }
        RuntimeValue::Terminal(t) => {
            let name = FlanStringAtom::from("terminal");
            emit_identity_str("Terminal", Some(&name), t.id(), indented, sink);
        }
        RuntimeValue::Vats(v) => {
            let name = FlanStringAtom::from("vats");
            emit_identity_str("Vats", Some(&name), v.id(), indented, sink);
        }
        RuntimeValue::Vat(v) => {
            emit_identity_str("Vat", None, v.id(), indented, sink);
        }
        RuntimeValue::Forwarder(fwd) => {
            emit_identity_str("Forwarder", fwd.iota_name(), fwd.id(), indented, sink);
        }
        RuntimeValue::FormatReader(r) => {
            emit_identity_str("FormatReader", None, r.id(), indented, sink);
        }
        RuntimeValue::Function(f) => {
            emit_identity_str("Function", f.name.as_ref(), f.iota, indented, sink);
        }
        RuntimeValue::Breaker(b) => {
            emit_identity_str("Breaker", b.iota_name.as_ref(), b.iota, indented, sink);
        }
        RuntimeValue::Error(e) => {
            emit_identity_str("Error", None, e.iota, indented, sink);
        }
        RuntimeValue::Guard(gh) => {
            emit_identity_str("Guard", gh.iota_name.as_ref(), gh.iota, indented, sink);
        }
        RuntimeValue::UserObject(oh) => {
            emit_identity_atom(&oh.class.name, None, oh.iota, indented, sink);
        }
        _ => unreachable!("non-identity variant passed to write_runtime_identity"),
    }
}

fn emit_identity_str(
    class_name: &'static str,
    iota_name: Option<&FlanStringAtom>,
    id: i64,
    indented: bool,
    sink: &mut dyn OutputSink,
) {
    let class_name = FlanStringAtom::from(class_name);
    emit_identity_atom(&class_name, iota_name, id, indented, sink);
}

fn emit_identity_atom(
    class_name: &FlanStringAtom,
    iota_name: Option<&FlanStringAtom>,
    id: i64,
    indented: bool,
    sink: &mut dyn OutputSink,
) {
    sink.emit(
        SpanKind::Type,
        &format!("#{}", format_name(class_name, indented)),
    );
    sink.emit(SpanKind::Delimiter, "(");
    match iota_name {
        Some(name) => sink.emit(SpanKind::Symbol, &format_key(name, indented)),
        None => sink.emit(SpanKind::Int, &id.to_string()),
    }
    sink.emit(SpanKind::Delimiter, ")");
}

#[cfg(test)]
mod tests {
    use std::cmp::Ordering;

    use flan_data_model::{FabricArray, FabricArrayBuilder, IntraCompare, MAX_ARRAY_LENGTH, Value};
    use std::sync::Arc;

    use flan_fval1::Layout;
    use flan_util::FlanStringAtom;

    use super::{
        BuiltinClass, ClassObject, ErrorObject, ErrorStack, RuntimeArrayBuilder,
        RuntimeRecordBuilder, RuntimeValue, SparseRuntimeArray, stringify_runtime_debug,
    };
    use crate::heap::{BreakerHandle, BreakerId};
    use crate::methods::record_map;

    fn test_intrinsics() -> RuntimeValue {
        RuntimeValue::Intrinsics {
            id: 0,
            vat_id: crate::vats::VatId::ROOT,
            exit: Some(BreakerHandle {
                id: BreakerId(0),
                iota: 1,
                vat_id: crate::vats::VatId::ROOT,
                iota_name: Some(FlanStringAtom::from("exit")),
            }),
        }
    }

    /// Runs `body` on a thread with a stack of 1 MiB.
    fn on_1mib_stack(body: impl FnOnce() + Send + 'static) {
        std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(body)
            .expect("spawn 1 MiB thread")
            .join()
            .expect("1 MiB thread finished cleanly");
    }

    /// Each way in which one runtime value can be directly inside another.
    #[derive(Clone, Copy, Debug)]
    enum Nesting {
        ArrayElement,
        RecordValue,
        PicklePayload,
        MessageArg,
        MessageKeyword,
        ErrorProblem,
        ErrorCause,
        ArraySlice,
    }

    impl Nesting {
        const ALL: [Self; 8] = [
            Self::ArrayElement,
            Self::RecordValue,
            Self::PicklePayload,
            Self::MessageArg,
            Self::MessageKeyword,
            Self::ErrorProblem,
            Self::ErrorCause,
            Self::ArraySlice,
        ];

        /// Puts `val` inside a new container, in this way. For a cause, `val`
        /// is first made the problem of an error, unless it is an error.
        fn wrap(self, val: RuntimeValue) -> RuntimeValue {
            let array_of = |val, more| {
                let mut b = RuntimeArrayBuilder::new();
                b.push(val).unwrap();
                for _ in 0..more {
                    b.push(RuntimeValue::Data(Value::Null)).unwrap();
                }
                b.finish().unwrap()
            };
            let record_of = |val| {
                RuntimeValue::from_record_map([(FlanStringAtom::from("k"), val)].into()).unwrap()
            };
            let error_of = |problem, cause| {
                let stack = ErrorStack::Raw(Vec::new());
                Arc::new(ErrorObject::new(10, problem, cause, stack))
            };
            let message_of = |args, keywords| {
                RuntimeValue::from_message_containers(FlanStringAtom::from("m"), args, keywords)
                    .unwrap()
            };
            let no_args = || RuntimeValue::Data(Value::Array(FabricArray::empty()));

            match self {
                Self::ArrayElement => array_of(val, 0),
                Self::RecordValue => record_of(val),
                Self::PicklePayload => {
                    RuntimeValue::from_pickle(FlanStringAtom::from("P@1"), val).unwrap()
                }
                Self::MessageArg => message_of(array_of(val, 0), None),
                Self::MessageKeyword => message_of(no_args(), Some(record_of(val))),
                Self::ErrorProblem => RuntimeValue::Error(error_of(val, None)),
                Self::ArraySlice => {
                    let RuntimeValue::RuntimeArray(array) = array_of(val, 18) else {
                        unreachable!("an array of what isn't data");
                    };
                    let slice = array.slice(0, 18).unwrap();
                    assert!(
                        matches!(&slice, RuntimeValue::RuntimeArray(a) if a.stored.len() == 19)
                    );
                    slice
                }
                Self::ErrorCause => {
                    let cause = match val {
                        RuntimeValue::Error(e) => e,
                        other => error_of(other, None),
                    };
                    let problem = RuntimeValue::Data(Value::Null);
                    RuntimeValue::Error(error_of(problem, Some(cause)))
                }
            }
        }
    }

    #[test]
    fn drops_each_kind_of_deep_nesting_on_1mib_stack() {
        on_1mib_stack(|| {
            for nesting in Nesting::ALL {
                let mut val = test_intrinsics();
                for _ in 0..100_000 {
                    val = nesting.wrap(val);
                }
                drop(val);
            }
        });
    }

    #[test]
    fn drops_deep_mixtures_of_nesting_on_1mib_stack() {
        on_1mib_stack(|| {
            // Each kind of nesting comes directly inside each kind, itself
            // included, in stretches long enough to overflow if any one pair
            // were dropped by recursion.
            for outer in Nesting::ALL {
                for inner in Nesting::ALL {
                    let mut val = test_intrinsics();
                    for _ in 0..20_000 {
                        val = outer.wrap(inner.wrap(val));
                    }
                    drop(val);
                }
            }
        });
    }

    #[test]
    fn drops_deep_data_inside_deep_runtime_containers_on_1mib_stack() {
        on_1mib_stack(|| {
            let deep_data = || {
                let mut data = Value::int(1);
                for _ in 0..50_000 {
                    data = Value::Array(FabricArray::from_values(vec![data]).unwrap());
                }
                RuntimeValue::Data(data)
            };
            let mut val = test_intrinsics();
            for i in 0..100_000 {
                // Data at the top, the middle, and the bottom, beside what nests.
                if i % 50_000 == 0 {
                    let mut b = RuntimeArrayBuilder::new();
                    b.push(deep_data()).unwrap();
                    b.push(val).unwrap();
                    b.push(deep_data()).unwrap();
                    val = b.finish().unwrap();
                }
                val = Nesting::ALL[i % Nesting::ALL.len()].wrap(val);
            }
            drop(val);
            drop(Nesting::ErrorProblem.wrap(deep_data()));
        });
    }

    #[test]
    fn dropping_a_container_leaves_what_it_shares() {
        for outer in Nesting::ALL {
            for inner in Nesting::ALL {
                let shared = inner.wrap(test_intrinsics());
                let before = format!("{shared:?}");
                let held = outer.wrap(shared.clone());
                let held_before = format!("{held:?}");

                drop(held.clone());
                assert_eq!(format!("{held:?}"), held_before, "{outer:?} of {inner:?}");
                drop(held);
                assert_eq!(format!("{shared:?}"), before, "{outer:?} of {inner:?}");
            }
        }
    }

    /// Calls `check` with every sequence of `len` of the given `ops`.
    fn for_each_sequence<T>(ops: &[T], len: u32, check: impl Fn(&[&T])) {
        for n in 0..ops.len().pow(len) {
            let sequence: Vec<&T> = (0..len)
                .map(|i| &ops[n / ops.len().pow(i) % ops.len()])
                .collect();
            check(&sequence);
        }
    }

    #[test]
    fn record_builder_makes_plain_data_just_when_all_is_data() {
        #[derive(Debug)]
        enum Op {
            Insert(&'static str, RuntimeValue),
            Extend(RuntimeValue),
            Remove(&'static str),
        }

        let one = || RuntimeValue::Data(Value::int(1));
        let two = || RuntimeValue::Data(Value::int(2));
        let object = || RuntimeValue::Class(ClassObject::Class(BuiltinClass::Int));
        let record_of = |properties: &[(&str, RuntimeValue)]| {
            let map = properties
                .iter()
                .map(|(k, v)| (FlanStringAtom::from(*k), v.clone()))
                .collect();
            RuntimeValue::from_record_map(map).unwrap()
        };
        let ops = [
            Op::Insert("a", one()),
            Op::Insert("a", object()),
            Op::Insert("b", object()),
            Op::Extend(record_of(&[("a", two()), ("c", one())])),
            Op::Extend(record_of(&[("b", two()), ("c", object())])),
            Op::Remove("a"),
            Op::Remove("c"),
        ];
        let starts = [
            record_of(&[]),
            record_of(&[("a", two()), ("b", one())]),
            record_of(&[("a", object()), ("b", one())]),
        ];

        for start in starts {
            for_each_sequence(&ops, 4, |sequence| {
                let mut builder = RuntimeRecordBuilder::from_record(&start);
                let mut expected = record_map(&start);
                for op in sequence {
                    match op {
                        Op::Insert(key, value) => {
                            builder.insert(FlanStringAtom::from(*key), value.clone());
                            expected.insert(FlanStringAtom::from(*key), value.clone());
                        }
                        Op::Extend(record) => {
                            builder.extend_from_runtime(record);
                            expected.extend(record_map(record));
                        }
                        Op::Remove(key) => {
                            builder.remove(&FlanStringAtom::from(*key));
                            expected.remove(&FlanStringAtom::from(*key));
                        }
                    }
                }

                // The debug form shows which kind of record it is.
                let expected = RuntimeValue::from_record_map(expected).unwrap();
                let got = builder.finish().unwrap();
                assert_eq!(
                    format!("{got:?}"),
                    format!("{expected:?}"),
                    "{start:?} then {sequence:?}"
                );
            });
        }
    }

    #[test]
    fn array_builder_makes_plain_data_just_when_all_is_data() {
        #[derive(Debug)]
        enum Op {
            Push(RuntimeValue),
            PushHoles(usize),
            Extend(Vec<Option<RuntimeValue>>),
        }

        let one = || RuntimeValue::Data(Value::int(1));
        let two = || RuntimeValue::Data(Value::int(2));
        let object = || RuntimeValue::Class(ClassObject::Class(BuiltinClass::Int));
        /// Makes an array of the given slots without the builder.
        fn array_of(slots: &[Option<RuntimeValue>]) -> RuntimeValue {
            let data: Option<Vec<Option<Value>>> = slots
                .iter()
                .map(|slot| match slot {
                    None => Some(None),
                    Some(RuntimeValue::Data(v)) => Some(Some(v.clone())),
                    Some(_) => None,
                })
                .collect();
            match data {
                Some(data) => {
                    RuntimeValue::Data(Value::Array(FabricArray::from_slots(data).unwrap()))
                }
                None => RuntimeValue::RuntimeArray(Arc::new(SparseRuntimeArray::new(
                    slots.len(),
                    slots
                        .iter()
                        .enumerate()
                        .filter_map(|(i, slot)| Some((i, slot.clone()?)))
                        .collect(),
                ))),
            }
        }
        let ops = [
            Op::Push(one()),
            Op::Push(object()),
            Op::PushHoles(0),
            Op::PushHoles(2),
            Op::Extend(vec![]),
            Op::Extend(vec![Some(one()), Some(two())]),
            Op::Extend(vec![None, Some(two()), None]),
            Op::Extend(vec![None, Some(object()), None, Some(one()), None]),
        ];

        for_each_sequence(&ops, 4, |sequence| {
            let mut builder = RuntimeArrayBuilder::new();
            let mut slots: Vec<Option<RuntimeValue>> = Vec::new();
            for op in sequence {
                match op {
                    Op::Push(value) => {
                        builder.push(value.clone()).unwrap();
                        slots.push(Some(value.clone()));
                    }
                    Op::PushHoles(count) => {
                        builder.push_holes(*count).unwrap();
                        slots.extend(vec![None; *count]);
                    }
                    Op::Extend(more) => {
                        builder.extend_from_runtime(&array_of(more)).unwrap();
                        slots.extend(more.iter().cloned());
                    }
                }
                assert_eq!(builder.len(), slots.len(), "{sequence:?}");
            }

            // The debug form shows which kind of array it is.
            let expected = format!("{:?}", array_of(&slots));
            let got = builder.finish().unwrap();
            assert_eq!(format!("{got:?}"), expected, "{sequence:?}");

            let by_index = slots
                .iter()
                .enumerate()
                .filter_map(|(i, slot)| Some((i, slot.clone()?)))
                .collect();
            let got = RuntimeArrayBuilder::from_sparse_map(slots.len(), by_index).unwrap();
            assert_eq!(format!("{got:?}"), expected, "{sequence:?}, by index");
        });
    }

    #[test]
    fn slices_of_slices_are_as_arrays_made_otherwise() {
        // Each array has a run of data which is long enough to be shared, and two
        // slots before it and two after, each of any kind. It is cut at each of
        // those.
        const RUN: usize = 17;
        const LEN: usize = 2 + RUN + 2;
        let cuts = |from: usize| (from..=LEN).filter(|&i| i <= 2 || i >= 2 + RUN);
        let one = Some(RuntimeValue::Data(Value::int(1)));
        let slots = [
            None,
            Some(RuntimeValue::Data(Value::int(2))),
            Some(RuntimeValue::Class(ClassObject::Class(BuiltinClass::Int))),
        ];
        let array_of = |slots: &[&Option<RuntimeValue>]| {
            let mut builder = RuntimeArrayBuilder::new();
            for slot in slots {
                match slot {
                    None => builder.push_holes(1).unwrap(),
                    Some(value) => builder.push(value.clone()).unwrap(),
                }
            }
            builder.finish().unwrap()
        };
        let slice = |array: &RuntimeValue, from, to| match array {
            RuntimeValue::Data(Value::Array(a)) => {
                RuntimeValue::Data(Value::Array(a.slice(from, to)))
            }
            RuntimeValue::RuntimeArray(a) => a.slice(from, to).unwrap(),
            _ => unreachable!("an array"),
        };
        let shared = std::cell::Cell::new(0);

        for_each_sequence(&slots, 4, |ends| {
            let slots = [&ends[..2], &[&one; RUN], &ends[2..]].concat();
            let whole = array_of(&slots);
            for (start, end) in cuts(0).flat_map(|i| cuts(i).map(move |j| (i, j))) {
                let first = slice(&whole, start, end);
                for (from, to) in cuts(start).flat_map(|i| cuts(i).map(move |j| (i, j))) {
                    if to > end {
                        continue;
                    }
                    let two = slice(&first, from - start, to - start);
                    let expected = array_of(&slots[from..to]);

                    // The debug form shows which kind of array it is.
                    assert_eq!(format!("{two:?}"), format!("{expected:?}"));
                    assert!(two.data_equals(&expected).unwrap());
                    let (RuntimeValue::RuntimeArray(two), RuntimeValue::RuntimeArray(expected)) =
                        (&two, &expected)
                    else {
                        continue;
                    };
                    if two.stored.len() > two.size() {
                        shared.set(shared.get() + 1);
                    }
                    assert_eq!(two.size(), expected.size());
                    for i in [0, 1, 2, to - from] {
                        let show = |v: Option<&RuntimeValue>| format!("{v:?}");
                        assert_eq!(show(two.get(i)), show(expected.get(i)));
                        assert_eq!(
                            format!("{:?}", two.present_at(i)),
                            format!("{:?}", expected.present_at(i))
                        );
                        assert_eq!(
                            format!("{:?}", two.entries_from(i).collect::<Vec<_>>()),
                            format!("{:?}", expected.entries_from(i).collect::<Vec<_>>())
                        );
                    }
                }
            }
        });

        assert!(shared.get() > 500, "{}", shared.get());
    }

    #[test]
    fn a_slice_keeps_at_most_twice_the_elements_it_shows() {
        let mut builder = RuntimeArrayBuilder::new();
        for _ in 0..100 {
            builder.push(test_intrinsics()).unwrap();
        }
        let mut rest = builder.finish().unwrap();
        while let RuntimeValue::RuntimeArray(array) = &rest {
            assert!(array.stored.len() <= 2 * array.size());
            rest = array.slice(1, array.len()).unwrap();
        }
    }

    #[test]
    fn array_builder_stops_at_the_longest_length() {
        for value in [RuntimeValue::Data(Value::int(1)), test_intrinsics()] {
            let mut builder = RuntimeArrayBuilder::new();
            builder.push(value.clone()).unwrap();
            assert!(builder.push_holes(MAX_ARRAY_LENGTH).is_err());
            assert!(builder.push_holes(usize::MAX).is_err());
            builder.push_holes(MAX_ARRAY_LENGTH - 1).unwrap();
            builder.push_holes(0).unwrap();
            assert!(builder.push_holes(1).is_err());
            assert!(builder.push(RuntimeValue::Data(Value::int(2))).is_err());
            assert!(builder.push(test_intrinsics()).is_err());
            assert_eq!(builder.len(), MAX_ARRAY_LENGTH);
        }
    }

    #[test]
    fn compares_deep_mixed_containers_iteratively_with_single_depth_limit() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                // Two separate 400-deep pure data arrays wrapped in 200 runtime array
                // levels exceed the 512-level comparison limit (combined depth 600).
                let make_data_chain = |n: usize| {
                    let mut v = Value::int(1);
                    for _ in 0..n {
                        let mut b = FabricArrayBuilder::new();
                        b.push_value(v).unwrap();
                        v = Value::Array(b.build());
                    }
                    RuntimeValue::Data(v)
                };
                let mut a = make_data_chain(400);
                let mut b = make_data_chain(400);
                for _ in 0..200 {
                    let mut ba = RuntimeArrayBuilder::new();
                    ba.push(a).unwrap();
                    ba.push(test_intrinsics()).unwrap();
                    a = ba.finish().unwrap();

                    let mut bb = RuntimeArrayBuilder::new();
                    bb.push(b).unwrap();
                    bb.push(test_intrinsics()).unwrap();
                    b = bb.finish().unwrap();
                }
                let err_eq = a.data_equals(&b).unwrap_err();
                assert!(
                    err_eq
                        .message()
                        .unwrap()
                        .as_ascii()
                        .unwrap()
                        .contains("more than 512 levels")
                );
                let err_cmp = a.data_compare(&b).unwrap_err();
                assert!(
                    err_cmp
                        .message()
                        .unwrap()
                        .as_ascii()
                        .unwrap()
                        .contains("more than 512 levels")
                );
                assert!(a.intra_equals(&b).is_err());
                assert!(a.intra_compare(&b).is_err());

                // 300-deep mixed `[...1...]` vs `[...Int...]` succeeds on 1 MiB stack.
                let mut left = RuntimeValue::Data(Value::int(1));
                let mut right = RuntimeValue::Class(ClassObject::Class(BuiltinClass::Int));
                for _ in 0..300 {
                    let mut bl = RuntimeArrayBuilder::new();
                    bl.push(left).unwrap();
                    left = bl.finish().unwrap();
                    let mut br = RuntimeArrayBuilder::new();
                    br.push(right).unwrap();
                    right = br.finish().unwrap();
                }
                assert_eq!(left.data_compare(&right).unwrap(), Ordering::Less);
                assert_eq!(left.intra_compare(&right).unwrap(), IntraCompare::Less);
            })
            .expect("spawn 1 MiB thread");
        handle
            .join()
            .expect("1 MiB thread compared deep runtime containers cleanly");
    }

    #[test]
    fn compact_printing_deep_runtime_container_is_linear() {
        let mut val = test_intrinsics();
        for _ in 0..20_000 {
            let mut b = RuntimeArrayBuilder::new();
            b.push(val).unwrap();
            val = b.finish().unwrap();
        }
        let cut = stringify_runtime_debug(&val, Layout::Compact).unwrap();
        assert_eq!(
            cut,
            format!("{}...size 1{}", "[".repeat(51), "]".repeat(51))
        );
        let full = super::stringify_runtime_debug_with_limits(
            &val,
            Layout::Compact,
            flan_fval1::DebugLimits::NONE,
        )
        .unwrap();
        assert_eq!(full.len(), 20_000 * 2 + "#Intrinsics(intrinsics)".len());
    }
}
