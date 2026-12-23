//! Per-vat runtime state ([`VatId`], [`VatState`], [`VatTable`]), cross-vat
//! identity keys ([`IdentityKey`]), and weak crossing tables integrated with
//! [`SessionHeap`](crate::heap::SessionHeap)'s linear-time ephemeron GC.
//!
//! All vats within a host run share one [`SessionHeap`] and one [`VatTable`]
//! owned together by [`Session`](crate::Session) (no global state). Each vat
//! receives a strictly monotonic [`VatId`] that is never reused; an id absent
//! from [`VatTable`] represents an ended vat.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::sync::{Arc, Mutex};

use flan_ast::core_ast::CoreProgram;
use flan_data_model::{FabricPickle, Problem, RuntimeError};
use flan_util::Wtf8String;

use crate::heap::{BreakerId, FuncId, GuardId, UserClassId, UserObjectId};
use crate::runtime_value::{ClassObject, IotaObject, RawStackFrame, RuntimeValue};
use crate::streams::FileSystemHandle;
use crate::system_iotas;
use crate::system_modules::ModuleLibrary;

/// Strictly monotonic identifier of a vat within one host run.
///
/// Never reused once allocated: a stand-in [`IotaObject`] carrying an ended
/// vat's `(VatId, i64)` can never collide with a newly created vat.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Hash, Ord, PartialOrd)]
pub struct VatId(pub u64);

impl VatId {
    /// The host/session root vat.
    pub const ROOT: Self = Self(0);
}

/// A `Vats` capability handle (`vats`) allowing a vat to create child vats.
#[derive(Clone)]
pub struct VatsHandle {
    id: i64,
    uid: u64,
    vat_id: VatId,
    is_system: bool,
    made: Arc<Mutex<Vec<VatId>>>,
}

impl fmt::Debug for VatsHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("VatsHandle")
            .field("id", &self.id)
            .field("vat_id", &self.vat_id)
            .finish()
    }
}

impl VatsHandle {
    /// Creates a `Vats` capability handle owned by `vat_id`.
    pub(crate) fn new_in_vat(id: i64, vat_id: VatId, is_system: bool) -> Self {
        Self {
            id,
            uid: 0,
            vat_id,
            is_system,
            made: Arc::new(Mutex::new(Vec::new())),
        }
    }

    /// Remakes this `Vats` capability in another vat with a fresh children list
    /// backed by the same maker kind (`is_system`).
    pub(crate) fn remake(&self, id: i64, uid: u64, vat_id: VatId) -> Self {
        Self {
            id,
            uid,
            vat_id,
            is_system: self.is_system,
            made: Arc::new(Mutex::new(Vec::new())),
        }
    }

    /// Returns this object's iota sequence ID.
    pub const fn id(&self) -> i64 {
        self.id
    }

    /// Returns this handle's disambiguating UID (non-zero for internal remakes).
    pub const fn uid(&self) -> u64 {
        self.uid
    }

    /// Returns the vat that owns this `Vats` handle.
    pub const fn vat_id(&self) -> VatId {
        self.vat_id
    }

    /// Returns whether vats created by this handle may import `sys:` sources.
    pub const fn is_system(&self) -> bool {
        self.is_system
    }

    /// Returns `true` if `other` shares the same vat-maker kind (`STANDARD` vs
    /// `SYSTEM`).
    pub const fn same_maker(&self, other: &Self) -> bool {
        self.is_system == other.is_system
    }

    /// Records a newly created child vat on this capability.
    pub(crate) fn push_child(&self, child: VatId) {
        self.made
            .lock()
            .expect("vats made mutex not poisoned")
            .push(child);
    }

    /// Returns a snapshot of all unreaped child vats made by this capability in
    /// creation order.
    pub(crate) fn made_children(&self) -> Vec<VatId> {
        self.made
            .lock()
            .expect("vats made mutex not poisoned")
            .clone()
    }

    /// Drops `child` from this capability's list of children (for `.reap()`).
    pub(crate) fn drop_child(&self, child: VatId) -> bool {
        let mut guard = self.made.lock().expect("vats made mutex not poisoned");
        if let Some(pos) = guard.iter().position(|&v| v == child) {
            guard.remove(pos);
            true
        } else {
            false
        }
    }
}

/// A `Vat` controller handle object belonging to a parent/controller vat and
/// controlling `target_vat`.
#[derive(Clone)]
pub struct VatObjHandle {
    id: i64,
    uid: u64,
    vat_id: VatId,
    target_vat: VatId,
    children_cache: Arc<Mutex<HashMap<VatId, VatObjHandle>>>,
}

impl fmt::Debug for VatObjHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("VatObjHandle")
            .field("id", &self.id)
            .field("vat_id", &self.vat_id)
            .field("target_vat", &self.target_vat)
            .finish()
    }
}

impl VatObjHandle {
    /// Creates a new `Vat` handle in `vat_id` controlling `target_vat`.
    pub(crate) fn new(id: i64, vat_id: VatId, target_vat: VatId) -> Self {
        Self {
            id,
            uid: 0,
            vat_id,
            target_vat,
            children_cache: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Returns this `Vat` object's iota sequence ID.
    pub const fn id(&self) -> i64 {
        self.id
    }

    /// Returns this handle's disambiguating UID.
    pub const fn uid(&self) -> u64 {
        self.uid
    }

    /// Returns the vat that owns this `Vat` handle object.
    pub const fn vat_id(&self) -> VatId {
        self.vat_id
    }

    /// Returns the [`VatId`] controlled by this `Vat` handle.
    pub const fn target_vat(&self) -> VatId {
        self.target_vat
    }

    /// Returns (creating and caching as needed) this controller's `Vat` handle
    /// for each child in `child_ids` in order, allocating new iotas in
    /// `self.vat_id`.
    pub(crate) fn resolve_children(
        &self,
        child_ids: &[VatId],
        alloc_iota: &mut impl FnMut() -> i64,
    ) -> Vec<VatObjHandle> {
        let mut cache = self
            .children_cache
            .lock()
            .expect("vat children_cache mutex not poisoned");
        let mut out = Vec::with_capacity(child_ids.len());
        for &cid in child_ids {
            let handle = cache
                .entry(cid)
                .or_insert_with(|| VatObjHandle::new(alloc_iota(), self.vat_id, cid))
                .clone();
            out.push(handle);
        }
        out
    }

    /// Drops a reaped child from this handle's cached `.children` map.
    pub(crate) fn drop_cached_child(&self, child_vat: VatId) {
        self.children_cache
            .lock()
            .expect("vat children_cache mutex not poisoned")
            .remove(&child_vat);
    }
}

/// A `Forwarder` object standing in `vat_id` for an object owned by
/// `origin_vat`.
///
/// The forwarded target object is stored only in `origin_vat.origins` (never
/// inside this handle), so ending `origin_vat` immediately releases the target
/// while keeping this `Forwarder` a valid object of `vat_id`.
#[derive(Clone, Debug)]
pub struct ForwarderHandle {
    id: i64,
    uid: u64,
    vat_id: VatId,
    iota_name: Option<Wtf8String>,
    origin_vat: VatId,
}

impl ForwarderHandle {
    /// Creates a new `Forwarder` handle in `vat_id` standing for an object of
    /// `origin_vat`.
    pub(crate) fn new(
        id: i64,
        uid: u64,
        vat_id: VatId,
        iota_name: Option<Wtf8String>,
        origin_vat: VatId,
    ) -> Self {
        Self {
            id,
            uid,
            vat_id,
            iota_name,
            origin_vat,
        }
    }

    /// Returns this forwarder's iota sequence ID.
    pub const fn id(&self) -> i64 {
        self.id
    }

    /// Returns this forwarder's globally unique handle UID within the session.
    pub const fn uid(&self) -> u64 {
        self.uid
    }

    /// Returns the vat that owns this forwarder object.
    pub const fn vat_id(&self) -> VatId {
        self.vat_id
    }

    /// Returns the forwarder's optional iota name (copied from its target).
    pub fn iota_name(&self) -> Option<&Wtf8String> {
        self.iota_name.as_ref()
    }

    /// Returns the vat that owns the object this forwarder stands for.
    pub const fn origin_vat(&self) -> VatId {
        self.origin_vat
    }
}

/// Initialization lifecycle state of a vat.
pub(crate) enum VatInitState {
    /// Child vat created by `vats.make` whose `.init(...)` has not been called
    /// yet.
    Pending {
        /// Original un-desugared program (used for `init_error` and
        /// `is_top_level`).
        program: Box<CoreProgram>,
        /// Evaluated init closure produced by running the desugared program.
        init_fn: RuntimeValue,
    },
    /// Root vat or child vat whose `.init(...)` has already started/completed.
    Started,
}

/// Why a vat has ended: the problem pickle, rendered reason text, and optional
/// captured stack (non-empty only for `ends_run` errors).
#[derive(Clone, Debug)]
pub(crate) struct VatEnding {
    pub(crate) pickle: FabricPickle,
    pub(crate) reason: Wtf8String,
    pub(crate) stack: Vec<RawStackFrame>,
}

impl VatEnding {
    pub(crate) fn new(problem: Problem, stack: Vec<RawStackFrame>) -> Self {
        let re = RuntimeError::try_new(problem).expect("vat ending problem fits catalog");
        Self::from_runtime_error(&re, stack)
    }

    pub(crate) fn from_runtime_error(re: &RuntimeError, stack: Vec<RawStackFrame>) -> Self {
        let reason = re.message().unwrap_or_else(|| re.problem().tag().clone());
        Self {
            pickle: re.problem().clone(),
            reason,
            stack,
        }
    }

    /// Returns the `core.problem.*@1` pickle for `vat.endReason`.
    pub(crate) fn end_reason(&self) -> &FabricPickle {
        &self.pickle
    }
}

/// Globally unique identity key for any crossable identity-bearing value
/// across all vats sharing a [`SessionHeap`].
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub(crate) enum IdentityKey {
    /// Arena-allocated `Function` closure.
    Func(FuncId),
    /// Arena-allocated user-defined `Class`.
    UserClass(UserClassId),
    /// Arena-allocated metaclass of a user-defined `Class`.
    UserMetaclass(UserClassId),
    /// Arena-allocated instance of a user-defined `Class`.
    UserObject(UserObjectId),
    /// Arena-allocated `Breaker`.
    Breaker(BreakerId),
    /// Arena-allocated built-in `Guard`.
    Guard(GuardId),
    /// `Arc<ErrorObject>` identified by its heap address (kept allocated by
    /// [`WeakEntry::key_holder`] until GC sweep removes unmarked entries).
    Error(usize),
    /// Vat-owned non-arena capability (`OutputStream`, `InputStream`,
    /// `RewindableInputStream`, `StreamMark`, `FormatReader`, `FileSystem`,
    /// `Debugger`, `DebuggerFormat`, `Terminal`, `Vats`, `Vat`, or vat
    /// `Intrinsics`), keyed by `(owner_vat, iota_id, uid)`.
    Capability(VatId, i64, u64),
    /// `Forwarder` handle identified by its session-unique monotonic `uid`.
    Forwarder(u64),
    /// Standalone or object-owned `Iota` keyed by `(owner_vat, iota_id)`.
    ///
    /// Kept live during GC whenever _either_ an `Iota` of `(owner_vat, iota_id)`
    /// _or_ the object carrying that iota is reachable, so stand-in `iota`
    /// sequence numbers never depend on when GC runs.
    Iota(VatId, i64),
}

impl IdentityKey {
    /// Returns the object's [`IdentityKey`], or `None` for pure data and
    /// shared built-ins that cross as themselves.
    pub(crate) fn of_value(val: &RuntimeValue) -> Option<Self> {
        match val {
            RuntimeValue::Function(fh) => Some(Self::Func(fh.id)),
            RuntimeValue::Breaker(bh) => Some(Self::Breaker(bh.id)),
            RuntimeValue::Guard(gh) => Some(Self::Guard(gh.id)),
            RuntimeValue::Class(ClassObject::UserClass(uh)) => Some(Self::UserClass(uh.id)),
            RuntimeValue::Class(ClassObject::UserMetaclass(uh)) => Some(Self::UserMetaclass(uh.id)),
            RuntimeValue::UserObject(oh) => Some(Self::UserObject(oh.id)),
            RuntimeValue::Error(arc) => Some(Self::Error(Arc::as_ptr(arc) as usize)),
            RuntimeValue::OutputStream(s) => Some(Self::Capability(s.vat_id(), s.id(), s.uid())),
            RuntimeValue::InputStream(s) => Some(Self::Capability(s.vat_id(), s.id(), s.uid())),
            RuntimeValue::RewindableInputStream(s) => Some(Self::Capability(s.vat_id(), s.id(), 0)),
            RuntimeValue::StreamMark(m) => Some(Self::Capability(m.vat_id(), m.id(), 0)),
            RuntimeValue::FormatReader(r) => Some(Self::Capability(r.vat_id(), r.id(), 0)),
            RuntimeValue::FileSystem(fs) => Some(Self::Capability(fs.vat_id(), fs.id(), fs.uid())),
            RuntimeValue::Debugger(d) => Some(Self::Capability(d.vat_id(), d.id(), d.uid())),
            RuntimeValue::DebuggerFormat(df) => {
                Some(Self::Capability(df.vat_id(), df.id(), df.uid()))
            }
            RuntimeValue::Terminal(t) => Some(Self::Capability(t.vat_id(), t.id(), t.uid())),
            RuntimeValue::Vats(v) => Some(Self::Capability(v.vat_id(), v.id(), v.uid())),
            RuntimeValue::Vat(v) => Some(Self::Capability(v.vat_id(), v.id(), v.uid())),
            RuntimeValue::Forwarder(f) => Some(Self::Forwarder(f.uid())),
            RuntimeValue::Intrinsics {
                id,
                vat_id,
                exit: Some(_),
            } => Some(Self::Capability(*vat_id, *id, 0)),
            RuntimeValue::Iota(io) if !io.is_shared => Some(Self::Iota(io.vat_id, io.id)),
            RuntimeValue::Data(_)
            | RuntimeValue::Iota(_)
            | RuntimeValue::Class(ClassObject::Class(_) | ClassObject::Metaclass(_))
            | RuntimeValue::Intrinsics { exit: None, .. }
            | RuntimeValue::DataFormat(_)
            | RuntimeValue::BuiltinFn(_)
            | RuntimeValue::RuntimeArray(_)
            | RuntimeValue::RuntimeRecord(_)
            | RuntimeValue::RuntimePickle(_)
            | RuntimeValue::RuntimeMessage(_) => None,
        }
    }

    /// Returns the [`IdentityKey::Iota`] for an object's own `.iota`, if it
    /// has a non-shared, non-internal vat iota.
    pub(crate) fn iota_key_of(val: &RuntimeValue) -> Option<Self> {
        let (vat_id, id) = match val {
            RuntimeValue::Iota(io) if !io.is_shared => (io.vat_id, io.id),
            RuntimeValue::Function(fh) => (fh.vat_id, fh.iota),
            RuntimeValue::Breaker(bh) => (bh.vat_id, bh.iota),
            RuntimeValue::Guard(gh) => (gh.vat_id, gh.iota),
            RuntimeValue::Class(ClassObject::UserClass(uh)) => (uh.vat_id, uh.iota),
            RuntimeValue::Class(ClassObject::UserMetaclass(uh)) => (uh.vat_id, uh.meta_iota),
            RuntimeValue::UserObject(oh) => (oh.vat_id, oh.iota),
            RuntimeValue::Error(e) => (e.vat_id, e.iota),
            RuntimeValue::OutputStream(s) => (s.vat_id(), s.id()),
            RuntimeValue::InputStream(s) => (s.vat_id(), s.id()),
            RuntimeValue::RewindableInputStream(s) => (s.vat_id(), s.id()),
            RuntimeValue::StreamMark(m) => (m.vat_id(), m.id()),
            RuntimeValue::FormatReader(r) => (r.vat_id(), r.id()),
            RuntimeValue::FileSystem(fs) => (fs.vat_id(), fs.id()),
            RuntimeValue::Debugger(d) => (d.vat_id(), d.id()),
            RuntimeValue::DebuggerFormat(df) => (df.vat_id(), df.id()),
            RuntimeValue::Terminal(t) => (t.vat_id(), t.id()),
            RuntimeValue::Vats(v) => (v.vat_id(), v.id()),
            RuntimeValue::Vat(v) => (v.vat_id(), v.id()),
            RuntimeValue::Forwarder(f) => (f.vat_id(), f.id()),
            RuntimeValue::Intrinsics {
                id,
                vat_id,
                exit: Some(_),
            } => (*vat_id, *id),
            _ => return None,
        };
        if id == system_iotas::INTERNAL_ID {
            None
        } else {
            Some(Self::Iota(vat_id, id))
        }
    }
}

/// One entry in a vat's weak crossing map (`locals` or `origins`).
///
/// Holds `key_holder` (untraced during GC marking!) so any `Arc`-backed key
/// (`Error`, stream, etc.) stays allocated at its address until GC sweep drops
/// unmarked entries, preventing address-reuse collisions between collections.
pub(crate) struct WeakEntry {
    /// Untraced key handle keeping `Arc`-backed addresses valid until sweep.
    #[allow(dead_code)]
    pub(crate) key_holder: RuntimeValue,
    /// Mapped value traced by GC once the entry's key is marked live.
    pub(crate) value: RuntimeValue,
}

/// Per-vat isolated runtime state inside [`VatTable`].
pub(crate) struct VatState {
    #[allow(dead_code)]
    pub(crate) id: VatId,
    pub(crate) next_iota_id: i64,
    pub(crate) exit_breaker_id: BreakerId,
    #[allow(dead_code)]
    pub(crate) is_system: bool,
    pub(crate) module_records: HashMap<String, RuntimeValue>,
    pub(crate) file_system: Option<FileSystemHandle>,
    pub(crate) extra_file_systems: Vec<FileSystemHandle>,
    pub(crate) vats_handle: Option<VatsHandle>,
    pub(crate) extra_vats: Vec<VatsHandle>,
    /// Snapshot of all `VatsHandle`s kept after this vat ends so `.children`
    /// and `.reap()` keep working on ended vats.
    pub(crate) ended_vats: Vec<VatsHandle>,
    pub(crate) init_state: VatInitState,
    pub(crate) ending: Option<VatEnding>,
    pub(crate) released: bool,
    /// Objects of other vats -> what stands for them in this vat.
    pub(crate) locals: HashMap<IdentityKey, WeakEntry>,
    /// Forwarders / remade objects in other vats -> original object in this vat.
    pub(crate) origins: HashMap<IdentityKey, WeakEntry>,
    /// Stand-in `Iota`s in this vat keyed by `(origin_vat, origin_iota_id)`.
    pub(crate) iota_locals: HashMap<(VatId, i64), IotaObject>,
}

impl VatState {
    /// Returns whether this vat has ended.
    pub(crate) fn is_ended(&self) -> bool {
        self.ending.is_some()
    }

    /// Allocates and returns this vat's next sequential `iota` number.
    pub(crate) fn alloc_iota_id(&mut self) -> i64 {
        let id = self.next_iota_id;
        self.next_iota_id = id.checked_add(1).expect("vat iota counter fits in i64");
        id
    }

    /// Closes all files opened through this vat's own and remade `fileSystem`
    /// capabilities.
    pub(crate) fn close_opened_files(&self) {
        if let Some(ref fs) = self.file_system {
            fs.close_all();
        }
        for fs in &self.extra_file_systems {
            fs.close_all();
        }
    }

    /// Collects all `VatsHandle`s that created children for this vat (both while
    /// live and after ending).
    pub(crate) fn all_vats_handles(&self) -> Vec<VatsHandle> {
        if self.released {
            return self.ended_vats.clone();
        }
        let mut out = Vec::new();
        if let Some(ref vh) = self.vats_handle {
            out.push(vh.clone());
        }
        out.extend(self.extra_vats.iter().cloned());
        out
    }

    /// Lists all unreaped child `VatId`s made by this vat in creation order.
    pub(crate) fn children_ids(&self) -> Vec<VatId> {
        let mut out = Vec::new();
        for vh in self.all_vats_handles() {
            out.extend(vh.made_children());
        }
        out
    }

    /// Drops `child` from every `VatsHandle` belonging to this vat.
    pub(crate) fn reap_child(&self, child: VatId) -> bool {
        let mut removed = false;
        for vh in self.all_vats_handles() {
            if vh.drop_child(child) {
                removed = true;
            }
        }
        removed
    }

    /// Releases all crossing tables, cached system modules, init state, and
    /// opened files when this vat ends, returning child `VatId`s to end next.
    pub(crate) fn release_on_end(&mut self) -> Vec<VatId> {
        if self.released {
            return Vec::new();
        }
        self.released = true;
        self.close_opened_files();
        let all_vats = {
            let mut out = Vec::new();
            if let Some(vh) = self.vats_handle.take() {
                out.push(vh);
            }
            out.append(&mut self.extra_vats);
            out
        };
        let mut children = Vec::new();
        for vh in &all_vats {
            children.extend(vh.made_children());
        }
        self.ended_vats = all_vats;
        self.file_system = None;
        self.extra_file_systems.clear();
        self.init_state = VatInitState::Started;
        self.locals.clear();
        self.origins.clear();
        self.iota_locals.clear();
        self.module_records.clear();
        children
    }
}

/// Registry of all vats sharing one [`SessionHeap`](crate::heap::SessionHeap).
///
/// Owned by [`Session`](crate::Session) alongside `SessionHeap` (never global).
pub(crate) struct VatTable {
    next_vat_id: u64,
    next_uid: u64,
    vats: HashMap<VatId, VatState>,
    /// Shared embedded (and optional test-override) system Flan module text
    /// library used by all vats in this session.
    module_library: ModuleLibrary,
    /// Maps each remade object (built-in capability or `Error`) to the vat its
    /// original belongs to (cleared at sweep when the remade object dies).
    remade_origin: HashMap<IdentityKey, VatId>,
}

impl VatTable {
    /// Creates a new table populated with the root host/session vat (`VatId::ROOT`).
    pub(crate) fn new_with_root(
        next_iota_id: i64,
        exit_breaker_id: BreakerId,
        file_system: FileSystemHandle,
        vats_handle: Option<VatsHandle>,
    ) -> Self {
        let mut vats = HashMap::new();
        vats.insert(
            VatId::ROOT,
            VatState {
                id: VatId::ROOT,
                next_iota_id,
                exit_breaker_id,
                is_system: false,
                module_records: HashMap::new(),
                file_system: Some(file_system),
                extra_file_systems: Vec::new(),
                vats_handle,
                extra_vats: Vec::new(),
                ended_vats: Vec::new(),
                init_state: VatInitState::Started,
                ending: None,
                released: false,
                locals: HashMap::new(),
                origins: HashMap::new(),
                iota_locals: HashMap::new(),
            },
        );
        Self {
            next_vat_id: 1,
            next_uid: 1,
            vats,
            module_library: ModuleLibrary::embedded(),
            remade_origin: HashMap::new(),
        }
    }

    /// Allocates a fresh non-zero handle UID within this session (for
    /// `Forwarder` handles and internally crossed capability remakes).
    pub(crate) fn alloc_uid(&mut self) -> u64 {
        let uid = self.next_uid;
        self.next_uid = uid.checked_add(1).expect("handle UID counter fits in u64");
        uid
    }

    /// Borrows the shared system Flan [`ModuleLibrary`].
    pub(crate) fn module_library(&self) -> &ModuleLibrary {
        &self.module_library
    }

    /// Replaces the system Flan [`ModuleLibrary`] with test overrides and
    /// clears any previously cached module records on the root vat.
    #[cfg(test)]
    pub(crate) fn set_module_overrides(&mut self, overrides: HashMap<(String, String), String>) {
        self.module_library = ModuleLibrary::with_overrides(overrides);
        for vat in self.vats.values_mut() {
            vat.module_records.clear();
        }
    }

    /// Allocates a new child vat with a fresh, never-reused [`VatId`].
    pub(crate) fn create_child(&mut self, exit_breaker_id: BreakerId, is_system: bool) -> VatId {
        let id = VatId(self.next_vat_id);
        self.next_vat_id = self
            .next_vat_id
            .checked_add(1)
            .expect("VatId counter fits in u64");
        self.vats.insert(
            id,
            VatState {
                id,
                next_iota_id: 2, // 0 = intrinsics, 1 = intrinsics.exit
                exit_breaker_id,
                is_system,
                module_records: HashMap::new(),
                file_system: None,
                extra_file_systems: Vec::new(),
                vats_handle: None,
                extra_vats: Vec::new(),
                ended_vats: Vec::new(),
                init_state: VatInitState::Started,
                ending: None,
                released: false,
                locals: HashMap::new(),
                origins: HashMap::new(),
                iota_locals: HashMap::new(),
            },
        );
        id
    }

    /// Returns the next [`VatId`] that `create_child` will allocate, so callers
    /// can stamp the child's exit breaker before inserting the child vat.
    pub(crate) const fn peek_next_vat_id(&self) -> VatId {
        VatId(self.next_vat_id)
    }

    /// Borrows the root vat state.
    pub(crate) fn root(&self) -> &VatState {
        self.vats
            .get(&VatId::ROOT)
            .expect("root vat always present")
    }

    /// Mutably borrows the root vat state.
    #[allow(dead_code)]
    pub(crate) fn root_mut(&mut self) -> &mut VatState {
        self.vats
            .get_mut(&VatId::ROOT)
            .expect("root vat always present")
    }

    /// Borrows a vat by id, or `None` if removed after reaping.
    #[allow(dead_code)]
    pub(crate) fn get(&self, id: VatId) -> Option<&VatState> {
        self.vats.get(&id)
    }

    /// Mutably borrows a vat by id, or `None` if removed after reaping.
    #[allow(dead_code)]
    pub(crate) fn get_mut(&mut self, id: VatId) -> Option<&mut VatState> {
        self.vats.get_mut(&id)
    }

    /// Returns `true` if `id` has ended or is no longer present in the table.
    #[allow(dead_code)]
    pub(crate) fn is_ended(&self, id: VatId) -> bool {
        self.vats.get(&id).is_none_or(VatState::is_ended)
    }

    /// Marks `id` as ended by interrupt without releasing children yet (Pass 1
    /// of interactive `Ctrl-C` child ending).
    pub(crate) fn mark_interrupted(&mut self, id: VatId) {
        if let Some(vat) = self.vats.get_mut(&id)
            && vat.ending.is_none()
        {
            vat.ending = Some(VatEnding::new(Problem::EndedByInterrupt {}, Vec::new()));
        }
    }

    /// Iterates all pending `init_fn` closures across live vats for GC root
    /// marking.
    pub(crate) fn iter_init_roots(&self) -> impl Iterator<Item = &RuntimeValue> {
        self.vats.values().filter_map(|v| {
            if v.is_ended() {
                return None;
            }
            match &v.init_state {
                VatInitState::Pending { init_fn, .. } => Some(init_fn),
                VatInitState::Started => None,
            }
        })
    }

    /// Ends `id` (if present and not already ended) and releases its resources
    /// and crossing tables, returning child `VatId`s to end with
    /// `EndedByController`.
    pub(crate) fn end_vat_single(&mut self, id: VatId, ending: VatEnding) -> Vec<VatId> {
        if let Some(vat) = self.vats.get_mut(&id) {
            if vat.ending.is_none() {
                vat.ending = Some(ending);
            }
            vat.release_on_end()
        } else {
            Vec::new()
        }
    }

    /// Ends `id` (if present and not already ended) and releases its resources.
    #[cfg(test)]
    pub(crate) fn end_vat(&mut self, id: VatId, ending: VatEnding) {
        let _ = self.end_vat_single(id, ending);
    }

    /// Removes a reaped and unreferenced vat slot. Its [`VatId`] is never reused.
    #[allow(dead_code)]
    pub(crate) fn remove_vat(&mut self, id: VatId) {
        debug_assert_ne!(id, VatId::ROOT, "root vat is never removed");
        self.vats.remove(&id);
    }

    /// Records `origin -> local` in `vat`'s weak `locals` map.
    #[allow(dead_code)]
    pub(crate) fn insert_local(&mut self, vat: VatId, origin: RuntimeValue, local: RuntimeValue) {
        if let Some(key) = IdentityKey::of_value(&origin)
            && let Some(state) = self.vats.get_mut(&vat)
            && !state.is_ended()
        {
            state.locals.insert(
                key,
                WeakEntry {
                    key_holder: origin,
                    value: local,
                },
            );
        }
    }

    /// Looks up what stands in `vat` for `key`.
    #[allow(dead_code)]
    pub(crate) fn lookup_local(&self, vat: VatId, key: IdentityKey) -> Option<&RuntimeValue> {
        self.vats
            .get(&vat)?
            .locals
            .get(&key)
            .map(|entry| &entry.value)
    }

    /// Records `stand_in -> origin` in `origin_vat`'s weak `origins` map.
    #[allow(dead_code)]
    pub(crate) fn insert_origin(
        &mut self,
        origin_vat: VatId,
        stand_in: RuntimeValue,
        origin: RuntimeValue,
    ) {
        if let Some(key) = IdentityKey::of_value(&stand_in)
            && let Some(state) = self.vats.get_mut(&origin_vat)
            && !state.is_ended()
        {
            state.origins.insert(
                key,
                WeakEntry {
                    key_holder: stand_in,
                    value: origin,
                },
            );
        }
    }

    /// Looks up the original object in `origin_vat` that `key` stands for.
    #[allow(dead_code)]
    pub(crate) fn lookup_origin(
        &self,
        origin_vat: VatId,
        key: IdentityKey,
    ) -> Option<&RuntimeValue> {
        self.vats
            .get(&origin_vat)?
            .origins
            .get(&key)
            .map(|entry| &entry.value)
    }

    /// Records a stand-in `IotaObject` in `vat` for `(origin_vat, origin_id)`.
    #[allow(dead_code)]
    pub(crate) fn insert_iota_local(
        &mut self,
        vat: VatId,
        origin_vat: VatId,
        origin_id: i64,
        local: IotaObject,
    ) {
        if let Some(state) = self.vats.get_mut(&vat)
            && !state.is_ended()
        {
            state.iota_locals.insert((origin_vat, origin_id), local);
        }
    }

    /// Looks up the stand-in `IotaObject` in `vat` for `(origin_vat, origin_id)`.
    #[allow(dead_code)]
    pub(crate) fn lookup_iota_local(
        &self,
        vat: VatId,
        origin_vat: VatId,
        origin_id: i64,
    ) -> Option<&IotaObject> {
        self.vats
            .get(&vat)?
            .iota_locals
            .get(&(origin_vat, origin_id))
    }

    /// Records the origin vat of a remade object (capability or `Error`).
    #[allow(dead_code)]
    pub(crate) fn note_remade_origin(&mut self, remade: &RuntimeValue, origin_vat: VatId) {
        if let Some(key) = IdentityKey::of_value(remade) {
            self.remade_origin.insert(key, origin_vat);
        }
    }

    /// Looks up the origin vat of a remade object.
    #[allow(dead_code)]
    pub(crate) fn remade_origin_of(&self, key: IdentityKey) -> Option<VatId> {
        self.remade_origin.get(&key).copied()
    }

    /// Iterates all cached system module root values across every live vat for
    /// GC root marking.
    pub(crate) fn iter_module_roots(&self) -> impl Iterator<Item = &RuntimeValue> {
        self.vats
            .values()
            .filter(|v| !v.is_ended())
            .flat_map(|v| v.module_records.values())
    }

    /// Closes all opened files across every vat (called when the host session
    /// drops).
    pub(crate) fn close_all_opened_files(&self) {
        for vat in self.vats.values() {
            vat.close_opened_files();
        }
    }

    /// Iterates all live vats' exit breaker IDs for GC root marking.
    pub(crate) fn iter_live_exit_breakers(&self) -> impl Iterator<Item = BreakerId> + '_ {
        self.vats
            .values()
            .filter(|v| !v.is_ended())
            .map(|v| v.exit_breaker_id)
    }

    /// Builds a per-GC O(E) index mapping each weak-table key to the values it
    /// activates when marked live, enabling linear-time ephemeron firing.
    pub(crate) fn build_ephemeron_index(&self) -> HashMap<IdentityKey, Vec<&RuntimeValue>> {
        let mut index: HashMap<IdentityKey, Vec<&RuntimeValue>> = HashMap::new();
        for vat in self.vats.values() {
            if vat.is_ended() {
                continue;
            }
            for (&key, entry) in &vat.locals {
                index.entry(key).or_default().push(&entry.value);
            }
            for (&key, entry) in &vat.origins {
                index.entry(key).or_default().push(&entry.value);
            }
        }
        index
    }

    /// Prunes every weak crossing entry whose key was not marked live during
    /// the preceding mark phase, dropping unmarked `key_holder` handles safely.
    pub(crate) fn sweep(&mut self, live_keys: &HashSet<IdentityKey>) {
        for vat in self.vats.values_mut() {
            if vat.is_ended() {
                continue;
            }
            vat.locals.retain(|key, _| live_keys.contains(key));
            vat.origins.retain(|key, _| live_keys.contains(key));
            vat.iota_locals
                .retain(|&(ov, oid), _| live_keys.contains(&IdentityKey::Iota(ov, oid)));
        }
        self.remade_origin.retain(|key, _| live_keys.contains(key));
    }

    /// Returns `(locals_len, origins_len, iota_locals_len)` for a vat (tests).
    #[cfg(test)]
    pub(crate) fn weak_table_counts(&self, vat: VatId) -> (usize, usize, usize) {
        self.vats.get(&vat).map_or((0, 0, 0), |v| {
            (v.locals.len(), v.origins.len(), v.iota_locals.len())
        })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::rc::Rc;
    use std::sync::Arc;
    use std::time::Instant;

    use flan_ast::core_ast::{CoreExpr, CoreProgram};
    use flan_data_model::{Problem, Value};
    use flan_parse::{
        CoreCheckOptions, ParseMode, check_core_program, lower_program, lower_repl_program,
        parse_program, prelude_scope_bindings, vat_program_of,
    };
    use flan_util::Wtf8String;

    use super::*;
    use crate::compile::{CompileEnv, IotaPlan, compile_core_program};
    use crate::heap::{FuncEntry, SessionHeap, TestGcMode};
    use crate::runtime_value::{
        BuiltinClass, ClassObject, DebuggerHandle, ErrorObject, ErrorStack, IoStreamWriter,
        IotaObject, OutputStreamHandle, RuntimeValue,
    };
    use crate::source::SourceEntry;
    use crate::streams::{FileSystemHandle, NoFileOpener};
    use crate::vm::Vm;

    fn make_heap_and_vats() -> (SessionHeap, VatTable) {
        let mut heap = SessionHeap::new();
        let exit = heap.alloc_exit_breaker(1, VatId::ROOT);
        let fs = FileSystemHandle::new(4, Arc::new(NoFileOpener));
        let vats = VatTable::new_with_root(10, exit.id, fs, None);
        (heap, vats)
    }

    fn make_dummy_code() -> Rc<crate::compile::CodeUnit> {
        let prelude_scope = prelude_scope_bindings(&[]);
        let empty_scope = HashMap::new();
        let surface = parse_program(
            "fn f() => 1\n=> f",
            None,
            ParseMode::Program,
            &prelude_scope,
            &empty_scope,
        )
        .expect("parse");
        let lowered = lower_repl_program(&surface, &[]);
        let empty_vals = HashMap::new();
        let empty_top = HashMap::new();
        let env = CompileEnv {
            imports: &empty_vals,
            prelude: &empty_vals,
            grants: &empty_vals,
            top_level: &empty_top,
            auto_last_value: false,
            last_value: None,
            is_repl: false,
            top_block_depth: lowered.top_block_depth,
            module_iota_source: None,
            module_exports: None,
            iota_plan: None,
        };
        compile_core_program(
            &lowered.program,
            Rc::new(SourceEntry {
                path: None,
                text: None,
            }),
            &env,
        )
    }

    fn alloc_dummy_func(
        heap: &mut SessionHeap,
        code: &Rc<crate::compile::CodeUnit>,
        iota_id: i64,
        vat_id: VatId,
    ) -> RuntimeValue {
        let fh = heap.alloc_func(FuncEntry {
            code: Rc::clone(code),
            func_idx: crate::compile::FuncCodeId(0),
            iota_id,
            vat_id,
            name: None,
            captures: Vec::new(),
            arg_guards: Vec::new(),
            result_guard: None,
            deferred_guards: None,
        });
        RuntimeValue::Function(fh)
    }

    #[test]
    fn monotonic_vat_id_never_reused_after_removal() {
        let (mut heap, mut vats) = make_heap_and_vats();

        let exit1 = heap.alloc_exit_breaker(1, VatId(1));
        let v1 = vats.create_child(exit1.id, false);
        assert_eq!(v1, VatId(1));
        assert!(!vats.is_ended(v1));

        let exit2 = heap.alloc_exit_breaker(1, VatId(2));
        let v2 = vats.create_child(exit2.id, false);
        assert_eq!(v2, VatId(2));

        // End and remove v1; its id must report ended and never be reused.
        vats.end_vat(v1, VatEnding::new(Problem::EndedByInterrupt {}, Vec::new()));
        assert!(vats.is_ended(v1));
        vats.remove_vat(v1);
        assert!(vats.is_ended(v1));
        assert!(vats.get(v1).is_none());

        let exit3 = heap.alloc_exit_breaker(1, VatId(3));
        let v3 = vats.create_child(exit3.id, false);
        assert_eq!(v3, VatId(3));
        assert_ne!(v3, v1);
        assert_ne!(v3, v2);
        assert!(!vats.is_ended(v3));
    }

    #[test]
    fn iota_stand_in_kept_live_by_owning_object_and_swept_when_unreachable() {
        let (mut heap, mut vats) = make_heap_and_vats();
        let code = make_dummy_code();

        let exit_a = heap.alloc_exit_breaker(1, VatId(1));
        let vat_a = vats.create_child(exit_a.id, false);
        let exit_b = heap.alloc_exit_breaker(1, VatId(2));
        let vat_b = vats.create_child(exit_b.id, false);

        // Object `o` in vat A, plus a Debugger (which owns DebuggerFormat),
        // plus a standalone Iota from `intrinsics.iota()`.
        let func_a = alloc_dummy_func(&mut heap, &code, 42, vat_a);
        let dbg_a = RuntimeValue::Debugger(DebuggerHandle::in_vat(100, vat_a, 101));
        let standalone_iota = RuntimeValue::Iota(IotaObject::in_vat(200, vat_a, None));

        // Record stand-in iotas in vat B for `func_a`, `dbg_a.format`, and `standalone_iota`.
        let stand_in_func = IotaObject::stand_in(10, vat_b, None, vat_a, 42);
        let stand_in_fmt = IotaObject::stand_in(11, vat_b, None, vat_a, 101);
        let stand_in_standalone = IotaObject::stand_in(12, vat_b, None, vat_a, 200);
        vats.insert_iota_local(vat_b, vat_a, 42, stand_in_func);
        vats.insert_iota_local(vat_b, vat_a, 101, stand_in_fmt);
        vats.insert_iota_local(vat_b, vat_a, 200, stand_in_standalone);

        // Run GC rooting ONLY `func_a`, `dbg_a`, and `standalone_iota` (NOT `func_a.iota`
        // or `dbg_a.format` directly): all three `iota_locals` entries must survive.
        heap.collect_garbage_with_vats(&mut vats, |marker| {
            marker.mark_value(&func_a);
            marker.mark_value(&dbg_a);
            marker.mark_value(&standalone_iota);
        });
        assert_eq!(vats.weak_table_counts(vat_b), (0, 0, 3));
        assert_eq!(
            vats.lookup_iota_local(vat_b, vat_a, 42).map(|i| i.id),
            Some(10)
        );
        assert_eq!(
            vats.lookup_iota_local(vat_b, vat_a, 101).map(|i| i.id),
            Some(11)
        );
        assert_eq!(
            vats.lookup_iota_local(vat_b, vat_a, 200).map(|i| i.id),
            Some(12)
        );

        // Now drop all three roots and run GC: every `iota_locals` entry must be swept.
        heap.collect_garbage_with_vats(&mut vats, |_| {});
        assert_eq!(vats.weak_table_counts(vat_b), (0, 0, 0));
    }

    #[test]
    fn iota_sequence_identical_under_forced_gc_vs_disabled_gc() {
        let src = "\
            const o = fn () => 1\n\
            const i1 = o.iota\n\
            const i2 = intrinsics.iota()\n\
            const c = class { public x() => 2 }\n\
            const inst = new c()\n\
            => [i1, i2, inst.iota, c.iota, c.class.iota]\n\
        ";
        let run_with_mode = |mode: TestGcMode| -> String {
            let mut session = crate::Session::with_streams(
                Box::new(Vec::new()),
                false,
                None,
                Box::new(Vec::new()),
                false,
                None,
            );
            session.set_gc_mode_for_test(mode);
            let val = session
                .eval(src, None, ParseMode::Program)
                .expect("eval")
                .expect("non-void");
            session
                .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
                .expect("stringify")
        };

        let with_forced = run_with_mode(TestGcMode::ForceEveryAlloc);
        let with_disabled = run_with_mode(TestGcMode::Disabled);
        assert_eq!(with_forced, with_disabled);
    }

    #[test]
    fn arc_backed_keys_stay_allocated_until_sweep_preventing_aba_reuse() {
        let (mut heap, mut vats) = make_heap_and_vats();
        let exit_a = heap.alloc_exit_breaker(1, VatId(1));
        let vat_a = vats.create_child(exit_a.id, false);
        let exit_b = heap.alloc_exit_breaker(1, VatId(2));
        let vat_b = vats.create_child(exit_b.id, false);

        let err_arc = Arc::new(ErrorObject::in_vat(
            50,
            vat_a,
            RuntimeValue::Data(Value::int(1)),
            None,
            ErrorStack::Raw(Vec::new()),
        ));
        let weak_err = Arc::downgrade(&err_arc);
        let old_addr = Arc::as_ptr(&err_arc) as usize;
        let err_val = RuntimeValue::Error(err_arc);

        let stream = OutputStreamHandle::with_stream_writer_in_vat(
            51,
            vat_a,
            "s",
            IoStreamWriter::boxed(Box::new(Vec::new())),
            false,
            None,
        );
        let stream_val = RuntimeValue::OutputStream(stream);

        vats.insert_local(
            vat_b,
            err_val,
            RuntimeValue::Data(Value::string("mapped-err")),
        );
        vats.insert_local(
            vat_b,
            stream_val,
            RuntimeValue::Data(Value::string("mapped-stream")),
        );

        // External `err_val` was moved into `WeakEntry::key_holder`; the Arc
        // remains allocated until GC sweeps it, so no new ErrorObject can reuse
        // its address before sweep.
        assert!(weak_err.upgrade().is_some());
        let fresh_err = Arc::new(ErrorObject::in_vat(
            52,
            vat_a,
            RuntimeValue::Data(Value::int(2)),
            None,
            ErrorStack::Raw(Vec::new()),
        ));
        assert_ne!(Arc::as_ptr(&fresh_err) as usize, old_addr);

        // GC without rooting `err_val` or `stream_val` sweeps both entries and
        // drops `key_holder`, releasing the old Arc cleanly.
        heap.collect_garbage_with_vats(&mut vats, |_| {});
        assert_eq!(vats.weak_table_counts(vat_b), (0, 0, 0));
        assert!(weak_err.upgrade().is_none());
    }

    #[test]
    fn ephemeron_chain_scales_linearly_at_10k_and_40k() {
        let code = make_dummy_code();

        let run_chain = |n: usize| -> (usize, u128) {
            let (mut heap, mut vats) = make_heap_and_vats();
            let exit_a = heap.alloc_exit_breaker(1, VatId(1));
            let vat_a = vats.create_child(exit_a.id, false);
            let exit_b = heap.alloc_exit_breaker(1, VatId(2));
            let vat_b = vats.create_child(exit_b.id, false);

            let mut nodes = Vec::with_capacity(n + 1);
            for i in 0..=n {
                nodes.push(alloc_dummy_func(&mut heap, &code, (i as i64) + 10, vat_a));
            }
            for i in 0..n {
                vats.insert_local(vat_b, nodes[i].clone(), nodes[i + 1].clone());
            }
            let root = nodes[0].clone();
            drop(nodes);

            let start = Instant::now();
            heap.collect_garbage_with_vats(&mut vats, |marker| {
                marker.mark_value(&root);
            });
            let elapsed_us = start.elapsed().as_micros();
            let trace_steps = heap.last_gc_trace_steps();

            // Every link in the chain must stay live.
            assert_eq!(vats.weak_table_counts(vat_b).0, n);
            assert_eq!(heap.live_counts().0, n + 1);

            // Dropping the root must sweep the entire chain in one cycle.
            drop(root);
            heap.collect_garbage_with_vats(&mut vats, |_| {});
            assert_eq!(vats.weak_table_counts(vat_b).0, 0);
            assert_eq!(heap.live_counts().0, 0);

            (trace_steps, elapsed_us)
        };

        let (steps_10k, _us_10k) = run_chain(10_000);
        let (steps_40k, _us_40k) = run_chain(40_000);

        // 4x chain length must produce ~4x trace steps (strictly linear, never ~16x).
        assert!(
            steps_40k <= steps_10k * 5,
            "expected linear scaling (~4x): 10k={steps_10k} steps, 40k={steps_40k} steps"
        );
        assert!(
            steps_40k >= steps_10k * 3,
            "expected proportional trace steps: 10k={steps_10k}, 40k={steps_40k}"
        );
    }

    #[test]
    fn desugared_top_level_program_assigns_fixed_iotas_and_ownless_functions() {
        let src = "const x = 42\nx";
        let prelude_scope = prelude_scope_bindings(&[]);
        let empty_scope = HashMap::new();
        let surface = parse_program(
            src,
            Some("top.flan"),
            ParseMode::TopLevel,
            &prelude_scope,
            &empty_scope,
        )
        .expect("parse topLevel");
        let core_program = lower_program(&surface, &[], Some(None));
        check_core_program(
            &core_program,
            src,
            Some("top.flan"),
            CoreCheckOptions::default(),
            &prelude_scope,
            &empty_scope,
            &empty_scope,
        )
        .expect("check topLevel");

        let vat_prog = vat_program_of(&core_program).expect("vat_program_of");
        assert!(vat_prog.is_top_level);
        let plan = IotaPlan::for_desugaring(&vat_prog);

        // Compile the desugared program with its IotaPlan.
        let mut prelude_vals = HashMap::new();
        for &cls in BuiltinClass::PRELUDE {
            prelude_vals.insert(
                Wtf8String::from(cls.name()),
                RuntimeValue::Class(ClassObject::Class(cls)),
            );
        }
        let mut resolved_imports = HashMap::new();
        for imp in &vat_prog.program.imports {
            for b in &imp.bindings {
                if let Some(v) = prelude_vals.get(&b.key) {
                    resolved_imports.insert(b.name.clone(), v.clone());
                }
            }
        }
        let empty_grants = HashMap::new();
        let empty_top = HashMap::new();
        let env = CompileEnv {
            imports: &resolved_imports,
            prelude: &prelude_vals,
            grants: &empty_grants,
            top_level: &empty_top,
            auto_last_value: false,
            last_value: None,
            is_repl: false,
            top_block_depth: 0,
            module_iota_source: None,
            module_exports: None,
            iota_plan: Some(&plan),
        };
        let code = compile_core_program(
            &vat_prog.program,
            Rc::new(SourceEntry {
                path: Some("top.flan".to_string()),
                text: Some(src.to_string()),
            }),
            &env,
        );

        // Verify init function and body function have fixed INTERNAL_ID and
        // emit / face class / face object carry their system_iotas IDs.
        let (mut heap, mut vats) = make_heap_and_vats();
        let init_val = Vm::run_root(
            Rc::clone(&code),
            &mut heap,
            &mut vats,
            VatId::ROOT,
            false,
            &empty_top,
            &None,
            &[],
            None,
            None,
        )
        .expect("eval init")
        .value
        .expect("init function");

        let RuntimeValue::Function(ref init_fh) = init_val else {
            panic!("expected init Function, got {init_val:?}");
        };
        assert_eq!(init_fh.iota, system_iotas::INTERNAL_ID);

        // Verify compiled functions/classes in `code` match `system_iotas` IDs.
        assert!(
            code.funcs
                .iter()
                .any(|f| f.iota_override == Some(system_iotas::id_of("vat emit")))
        );
        let face_cc = code
            .classes
            .iter()
            .find(|c| {
                c.iota_override
                    == Some((
                        system_iotas::id_of("vat face.class"),
                        system_iotas::id_of("vat face.class.class"),
                    ))
            })
            .expect("face class has fixed class & metaclass iotas");
        assert_eq!(
            face_cc.object_iota_override,
            Some(system_iotas::id_of("vat face"))
        );

        // Verify ownless init function does NOT bind `(anonymous)` inside its body:
        // a plain program whose body is a CoreProgram referencing `(anonymous)`
        // fails unbound check rather than capturing the init wrapper.
        let plain_prog = CoreProgram {
            imports: Vec::new(),
            body: Box::new(CoreExpr::var_ref(Wtf8String::from("(anonymous)"), None)),
            exports: Vec::new(),
            doc: None,
            span: None,
        };
        let plain_vat = vat_program_of(&plain_prog).expect("plain vat_program_of");
        let plain_plan = IotaPlan::for_desugaring(&plain_vat);
        assert!(
            plain_plan
                .ownless_fns
                .contains(&(plain_vat.init_fn() as *const _))
        );
    }

    #[test]
    fn cross_vat_iota_and_object_stand_in_sequences_identical_under_forced_vs_disabled_gc() {
        let src = r#"
const childProg = dataFormats.flanCode.parse("fn main() { fn f(x) => x.iota.sequence; fn fi(i) => i.sequence; return { :f, :fi } }")
const v = vats.make(childProg)
const face = v.init()
const o = fn () => 1
const i = intrinsics.iota()
const s1 = face[@f](o)
const s2 = face[@fi](o.iota)
const s3 = face[@fi](i)
const s4 = face[@f](o)
const s5 = face[@fi](o.iota)
const s6 = face[@fi](i)
=> [s1, s2, s3, s4, s5, s6, s1 == s4, s2 == s5, s3 == s6]
"#;
        let run_with_mode = |mode: TestGcMode| -> String {
            let mut session = crate::Session::with_streams(
                Box::new(Vec::new()),
                false,
                None,
                Box::new(Vec::new()),
                false,
                None,
            );
            session.set_gc_mode_for_test(mode);
            let val = session
                .eval(src, None, ParseMode::Eval)
                .expect("eval")
                .expect("non-void");
            session
                .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
                .expect("stringify")
        };

        let forced = run_with_mode(TestGcMode::ForceEveryAlloc);
        let disabled = run_with_mode(TestGcMode::Disabled);
        assert_eq!(forced, disabled);
        assert!(forced.ends_with(",true,true,true]"), "got {forced}");
    }

    #[test]
    fn repl_interrupt_marks_active_call_chain_interrupted_and_keeps_idle_sibling_alive() {
        use std::sync::atomic::{AtomicBool, Ordering};

        let flag = Arc::new(AtomicBool::new(false));
        let mut session = crate::Session::with_streams(
            Box::new(Vec::new()),
            false,
            None,
            Box::new(Vec::new()),
            false,
            None,
        );
        session.set_interrupt_source(Some(crate::InterruptSource::Shared(Arc::clone(&flag))));

        // Create sibling A (idle), child M, grandchild G, and idle great-grandchild H.
        let setup = r#"
const childProg = dataFormats.flanCode.parse("fn main() { fn spin() { while (true) {} }; fn call(f) => f(); fn makeChild(p) { const c = vats.make(p, grant: { :vats }); const face = c.init(); return { :c, :face } }; return { :spin, :call, :makeChild } }")
const vatA = vats.make(childProg, grant: { :vats })
const faceA = vatA.init()
const vatM = vats.make(childProg, grant: { :vats })
const faceM = vatM.init()
const gPair = faceM[@makeChild](childProg)
const faceG = gPair[@face]
const hPair = faceG[@makeChild](childProg)
const vatG = vatM.children[0]
const vatH = vatG.children[0]
"#;
        session
            .eval(setup, Some("entry1"), ParseMode::Repl)
            .expect("setup");

        // Trigger interrupt shortly after entering `faceM[@call](faceG[@spin])`.
        let flag_thread = Arc::clone(&flag);
        let handle = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(20));
            flag_thread.store(true, Ordering::Relaxed);
        });
        let err = session
            .eval(
                "faceM[@call](faceG[@spin])",
                Some("entry2"),
                ParseMode::Repl,
            )
            .expect_err("interrupted");
        handle.join().expect("thread join");
        assert!(matches!(err, crate::EvalError::Interrupted));

        // Reset interrupt flag and inspect vat states in the surviving REPL session.
        flag.store(false, Ordering::Relaxed);
        let check = session
            .eval(
                "=> [vatA.ended, vatM.ended, vatM.endReason.tag, vatG.ended, vatG.endReason.tag, vatH.ended, vatH.endReason.tag]",
                Some("entry3"),
                ParseMode::Repl,
            )
            .expect("check")
            .expect("non-void");
        let rendered = session
            .stringify_debug_with_state(&check, flan_fval1::Layout::Compact)
            .expect("stringify");
        assert_eq!(
            rendered,
            "[false,true,@core.problem.EndedByInterrupt@1,true,@core.problem.EndedByInterrupt@1,true,@core.problem.EndedByController@1]"
        );
    }

    #[test]
    fn cross_vat_ping_pong_and_single_vat_depth_caps_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let mut session = crate::Session::with_streams(
                    Box::new(Vec::new()),
                    false,
                    None,
                    Box::new(Vec::new()),
                    false,
                    None,
                );
                let src = r#"
const childProg = dataFormats.flanCode.parse("fn main() { fn ping(n, pong) => n == 0 ? 0 : pong(n - 1, ping); fn solo(n) => n == 0 ? 0 : 1 + solo(n - 1); return { :ping, :solo } }")
const v1 = vats.make(childProg)
const f1 = v1.init()
const v2 = vats.make(childProg)
const f2 = v2.init()
const soloOk = f1[@solo](450)
const soloOverflow = try { f1[@solo](600) } catch (e) { => [e.problem.tag, e.cause.problem.tag] }
const v3 = vats.make(childProg)
const f3 = v3.init()
const pingOverflow = try { f3[@ping](5000, f2[@ping]) } catch (e) { => [e.problem.tag, e.cause.problem.tag] }
=> [soloOk, soloOverflow, pingOverflow]
"#;
                let val = session
                    .eval(src, None, ParseMode::Eval)
                    .expect("eval")
                    .expect("non-void");
                let rendered = session
                    .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
                    .expect("stringify");
                assert_eq!(
                    rendered,
                    "[450,[@core.problem.VatEnded@1,@core.problem.EngineFailure@1],[@core.problem.VatEnded@1,@core.problem.EngineFailure@1]]"
                );
            })
            .expect("spawn 1 MiB thread");
        handle
            .join()
            .expect("thread succeeded without stack overflow");
    }

    #[test]
    fn outermost_desugaring_call_ends_stack_for_main_and_top_level() {
        let mut session = crate::Session::with_streams(
            Box::new(Vec::new()),
            false,
            None,
            Box::new(Vec::new()),
            false,
            None,
        );
        let src = r#"
const mainProg = dataFormats.flanCode.parse("fn helper() { throw #a.b {} }; fn main() => helper()")
const vMain = vats.make(mainProg)
const mainNames = try { vMain.init() } catch (e) { => e.stack.map(fn (unused i, f) => f[@name] ?? "<none>") }

const guardProg = dataFormats.flanCode.parse("import guards from core:guards; const g = guards.from(fn check(unused v) { throw #a.b {} }); fn main(x :: g) => x")
const vGuard = vats.make(guardProg)
const guardNames = try { vGuard.init(1) } catch (e) { => e.stack.map(fn (unused i, f) => f[@name] ?? "<none>") }

const topProg = dataFormats.flanCode.parse("fn helper() { throw #a.b {} }; helper()", form: @topLevel)
const vTop = vats.make(topProg)
const face = vTop.init(resultFile: stdout, format: dataFormats.fval1)
const topNames = try { face.run() } catch (e) { => e.stack.map(fn (unused i, f) => f[@name] ?? "<none>") }

=> [mainNames, guardNames, topNames]
"#;
        let val = session
            .eval(src, None, ParseMode::Eval)
            .expect("eval")
            .expect("non-void");
        let rendered = session
            .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
            .expect("stringify");
        // Each stack ends at the program's outermost frame (`main`, `check`,
        // or the top-level body) and omits the desugaring's `init` / `VatFace.run`.
        assert_eq!(rendered, r#"[[@helper,@main],[@check],[@helper,"<none>"]]"#);
    }
}
