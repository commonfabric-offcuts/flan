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
use std::sync::{Arc, Mutex, OnceLock};

use flan_data_model::{FabricPickle, Problem, RuntimeError};
use flan_util::FlanStringAtom;

use crate::heap::{BreakerId, FuncId, GuardId, UserClassId, UserObjectId};
use crate::runtime_value::{ClassObject, IotaObject, RawStackFrame, RuntimeValue};
use crate::streams::FileSystemHandle;
use crate::system_iotas;
use crate::system_modules::ModuleLibrary;
use crate::vat_code::VatCode;
use crate::vat_messages::{Supervision, VatMessage, VatMessages};

/// Strictly monotonic identifier of a vat within one host run.
///
/// Never reused once allocated: a stand-in [`IotaObject`] carrying an ended
/// vat's `(VatId, i64)` can never collide with a newly created vat.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Hash, Ord, PartialOrd)]
pub struct VatId(pub u64);

impl VatId {
    /// The host/session root vat.
    pub const ROOT: Self = Self(0);

    /// Sentinel [`VatId`] for shared built-in `Iota`s that cross as themselves
    /// across all vats.
    pub const SHARED: Self = Self(u64::MAX);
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
    /// The number of the vat's `Loader`, once that's asked for.
    loader_id: Arc<OnceLock<i64>>,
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
            loader_id: Arc::default(),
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

    /// Returns this vat's `Loader`, the same object each time, taking its number when
    /// it's first asked for.
    pub(crate) fn loader(&self, alloc_iota: impl FnOnce() -> i64) -> LoaderHandle {
        LoaderHandle {
            id: *self.loader_id.get_or_init(alloc_iota),
            uid: 0,
            vat_id: self.vat_id,
            target_vat: self.target_vat,
            is_for_files: false,
        }
    }

    /// Returns this vat's `Loader`, if it has been asked for.
    pub(crate) fn made_loader(&self) -> Option<LoaderHandle> {
        self.loader_id.get().map(|&id| self.loader(|| id))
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

    /// Returns a stable pointer identity for this handle's `children_cache`
    /// (used by GC to deduplicate traversal).
    #[inline]
    pub(crate) fn cache_ptr(&self) -> usize {
        Arc::as_ptr(&self.children_cache) as usize
    }

    /// Snapshots all currently cached child `VatObjHandle`s for GC marking.
    pub(crate) fn cached_children(&self) -> Vec<VatObjHandle> {
        let cache = self
            .children_cache
            .lock()
            .expect("vat children_cache mutex not poisoned");
        cache.values().cloned().collect()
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
    iota_name: Option<FlanStringAtom>,
    origin_vat: VatId,
    source_name: Option<FlanStringAtom>,
}

impl ForwarderHandle {
    /// Creates a new `Forwarder` handle in `vat_id` standing for an object of
    /// `origin_vat`.
    pub(crate) fn new(
        id: i64,
        uid: u64,
        vat_id: VatId,
        iota_name: Option<FlanStringAtom>,
        origin_vat: VatId,
        source_name: Option<FlanStringAtom>,
    ) -> Self {
        Self {
            id,
            uid,
            vat_id,
            iota_name,
            origin_vat,
            source_name,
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
    pub fn iota_name(&self) -> Option<&FlanStringAtom> {
        self.iota_name.as_ref()
    }

    /// Returns the vat that owns the object this forwarder stands for.
    pub const fn origin_vat(&self) -> VatId {
        self.origin_vat
    }

    /// Returns the name by which text read through this forwarder is located:
    /// that of the forwarded stream's source when forwarding an input stream,
    /// and otherwise the forwarder's own name, if it has one.
    pub fn source_name(&self) -> Option<&FlanStringAtom> {
        self.source_name.as_ref().or(self.iota_name.as_ref())
    }
}

/// A `Loader` object, which adds code to a vat (`Vat.loader`).
#[derive(Clone, Copy, Debug)]
pub struct LoaderHandle {
    id: i64,
    uid: u64,
    vat_id: VatId,
    target_vat: VatId,
    /// Whether it's for system Flan to give the vat the code which is in files.
    is_for_files: bool,
}

impl LoaderHandle {
    /// Creates the one with which system Flan gives a vat the code which is in files. No
    /// program can reach it, so it has no number.
    pub(crate) const fn for_files(uid: u64, vat_id: VatId, target_vat: VatId) -> Self {
        Self {
            id: system_iotas::INTERNAL_ID,
            uid,
            vat_id,
            target_vat,
            is_for_files: true,
        }
    }

    /// Returns whether this is for the code which is in files. Then it also takes the
    /// program of a file which is no project's, which it tells by the path.
    pub(crate) const fn is_for_files(self) -> bool {
        self.is_for_files
    }

    /// Returns this object's iota sequence ID.
    pub const fn id(self) -> i64 {
        self.id
    }

    /// Returns this handle's disambiguating UID.
    pub const fn uid(self) -> u64 {
        self.uid
    }

    /// Makes this again in another vat, for the same vat as before.
    pub(crate) const fn remake(self, id: i64, uid: u64, vat_id: VatId) -> Self {
        Self {
            id,
            uid,
            vat_id,
            target_vat: self.target_vat,
            is_for_files: self.is_for_files,
        }
    }

    /// Returns the vat which this object is of.
    pub const fn vat_id(self) -> VatId {
        self.vat_id
    }

    /// Returns the vat which this adds code to.
    pub const fn target_vat(self) -> VatId {
        self.target_vat
    }
}

/// Initialization lifecycle state of a vat.
#[derive(Clone, Copy, Eq, PartialEq)]
pub(crate) enum VatInitState {
    /// Child vat created by `vats.make` whose `.init(...)` has not been called
    /// yet.
    Pending,
    /// Root vat or child vat whose `.init(...)` has already started/completed.
    Started,
}

/// Why a vat has ended: the problem pickle, rendered reason text, and optional
/// captured stack (non-empty only for `ends_run` errors).
#[derive(Clone, Debug)]
pub(crate) struct VatEnding {
    pub(crate) pickle: FabricPickle,
    pub(crate) reason: FlanStringAtom,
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

    /// Returns whether the vat's controller ended it, or ended with it.
    fn is_by_controller(&self) -> bool {
        self.pickle.tag().as_ascii() == Some("core.problem.EndedByController@1")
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
    /// `Intrinsics`), keyed by `(owner_vat, iota_id, uid)` where `uid` is `0`
    /// for normal capabilities (`iota_id != INTERNAL_ID`) and a unique non-zero
    /// identifier when `iota_id == INTERNAL_ID`.
    Capability(VatId, i64, u64),
    /// `Forwarder` handle identified by its session-unique monotonic `uid`.
    Forwarder(u64),
    /// Standalone or object-owned `Iota` keyed by `(owner_vat, iota_id)`.
    ///
    /// Kept live during GC whenever an `Iota` of `(owner_vat, iota_id)`, a
    /// stand-in `Iota` whose `origin` is `(owner_vat, iota_id)`, or the object
    /// carrying that `iota` is reachable, so stand-in `iota` sequence numbers
    /// never depend on when GC runs.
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
            RuntimeValue::Loader(l) => Some(Self::Capability(l.vat_id(), l.id(), l.uid())),
            RuntimeValue::HostFn(h) => Some(Self::Capability(h.vat_id(), h.id(), 0)),
            RuntimeValue::Forwarder(f) => Some(Self::Forwarder(f.uid())),
            RuntimeValue::Intrinsics {
                id,
                vat_id,
                exit: Some(_),
            } => Some(Self::Capability(*vat_id, *id, 0)),
            RuntimeValue::Iota(io) if !io.is_shared() => Some(Self::Iota(io.vat_id, io.id)),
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

    /// Returns `true` if this key identifies an arena-allocated object whose
    /// liveness is tracked directly by [`SessionHeap`](crate::heap::SessionHeap)'s
    /// mark arrays rather than a separate `HashSet`.
    #[inline]
    pub(crate) const fn is_arena(self) -> bool {
        matches!(
            self,
            Self::Func(_)
                | Self::Breaker(_)
                | Self::UserClass(_)
                | Self::UserMetaclass(_)
                | Self::UserObject(_)
                | Self::Guard(_)
        )
    }

    /// Returns the [`IdentityKey::Iota`] for an object's own `.iota`, if it
    /// has a non-shared, non-internal vat iota.
    #[allow(dead_code)]
    pub(crate) fn iota_key_of(val: &RuntimeValue) -> Option<Self> {
        let (vat_id, id) = match val {
            RuntimeValue::Iota(io) if !io.is_shared() => (io.vat_id, io.id),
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
            RuntimeValue::Loader(l) => (l.vat_id(), l.id()),
            RuntimeValue::HostFn(h) => (h.vat_id(), h.id()),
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
    /// Whether what this is the state of is a host, rather than a vat. A host is
    /// never blocked.
    pub(crate) is_host: bool,
    /// Whether it waits on a call which it made into another vat.
    pub(crate) is_blocked: bool,
    pub(crate) module_records: HashMap<String, RuntimeValue>,
    pub(crate) file_system: Option<FileSystemHandle>,
    pub(crate) extra_file_systems: Vec<FileSystemHandle>,
    pub(crate) vats_handle: Option<VatsHandle>,
    pub(crate) extra_vats: Vec<VatsHandle>,
    /// Snapshot of all `VatsHandle`s kept after this vat ends so `.children`
    /// and `.reap()` keep working on ended vats.
    pub(crate) ended_vats: Vec<VatsHandle>,
    pub(crate) init_state: VatInitState,
    /// The vat's code, if another vat made it.
    pub(crate) code: Option<Box<VatCode>>,
    pub(crate) ending: Option<VatEnding>,
    pub(crate) released: bool,
    /// The vat, or the host, which made this one.
    pub(crate) maker: Option<VatId>,
    /// The supervisor which this vat was made with, if any, until it ends.
    pub(crate) supervision: Option<Box<Supervision>>,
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
    /// capabilities, in the order they were opened, and gives the failures, in that order.
    pub(crate) fn close_opened_files(&self) -> Vec<RuntimeError> {
        FileSystemHandle::close_all_of(self.file_system.iter().chain(&self.extra_file_systems))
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
    /// opened files when this vat ends, returning child `VatId`s to end next. Adds to
    /// `failures` each failure to close a file.
    pub(crate) fn release_on_end(&mut self, failures: &mut Vec<RuntimeError>) -> Vec<VatId> {
        if self.released {
            return Vec::new();
        }
        self.released = true;
        failures.append(&mut self.close_opened_files());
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
        self.extra_file_systems = Vec::new();
        self.init_state = VatInitState::Started;
        self.code = None;
        self.locals = HashMap::new();
        self.origins = HashMap::new();
        self.iota_locals = HashMap::new();
        self.module_records = HashMap::new();
        children
    }
}

/// Compact bitset indexed by arena slot `u32`, sized only up to the largest
/// ephemeron key of that arena kind (empty when no ephemeron uses that kind).
#[derive(Default)]
pub(crate) struct IdBitset {
    words: Vec<u64>,
}

impl IdBitset {
    #[inline]
    fn set(&mut self, id: u32) {
        let word = (id as usize) >> 6;
        if word >= self.words.len() {
            self.words.resize(word + 1, 0);
        }
        self.words[word] |= 1u64 << (id & 63);
    }

    #[inline]
    pub(crate) fn contains(&self, id: u32) -> bool {
        let word = (id as usize) >> 6;
        word < self.words.len() && (self.words[word] & (1u64 << (id & 63))) != 0
    }
}

/// 1024-bit (128-byte) exact-no-false-negative Bloom filter used to skip
/// `HashSet` lookups for non-arena keys (`Iota`, `Error`) on the GC mark path
/// when weak tables are small.
#[derive(Clone, Copy, Default)]
pub(crate) struct KeyBloom {
    bits: [u64; 16],
}

impl KeyBloom {
    #[inline]
    fn hash_pair(a: u64, b: u64) -> (usize, usize) {
        let h1 = (a.wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ b).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        let h2 = (h1 ^ (h1 >> 30)).wrapping_mul(0x94D0_49BB_1331_11EB);
        ((h1 >> 54) as usize, (h2 >> 54) as usize)
    }

    #[inline]
    fn insert_pair(&mut self, a: u64, b: u64) {
        let (b1, b2) = Self::hash_pair(a, b);
        self.bits[b1 >> 6] |= 1u64 << (b1 & 63);
        self.bits[b2 >> 6] |= 1u64 << (b2 & 63);
    }

    #[inline]
    fn might_contain_pair(&self, a: u64, b: u64) -> bool {
        let (b1, b2) = Self::hash_pair(a, b);
        ((self.bits[b1 >> 6] & (1u64 << (b1 & 63))) != 0)
            && ((self.bits[b2 >> 6] & (1u64 << (b2 & 63))) != 0)
    }
}

enum EphemeronTargets<'v> {
    One(&'v RuntimeValue),
    Many(Vec<&'v RuntimeValue>),
}

impl<'v> EphemeronTargets<'v> {
    fn push(&mut self, val: &'v RuntimeValue) {
        match self {
            Self::One(first) => {
                let first = *first;
                *self = Self::Many(vec![first, val]);
            }
            Self::Many(vec) => vec.push(val),
        }
    }

    fn extend_into(self, out: &mut Vec<&'v RuntimeValue>) -> usize {
        match self {
            Self::One(v) => {
                out.push(v);
                1
            }
            Self::Many(vec) => {
                let n = vec.len();
                out.extend(vec);
                n
            }
        }
    }
}

/// Per-GC weak-table index and fast-path filters built once from [`VatTable`]
/// at the start of a collection.
///
/// Only keys actually present in some live vat's weak tables are tracked; arena
/// keys use [`SessionHeap`](crate::heap::SessionHeap)'s existing mark arrays
/// for sweep liveness and compact bitsets for ephemeron firing, while non-arena
/// keys (`Iota`, `Error`, `Capability`) live in a shrinking `pending_non_arena`
/// set guarded by L1 Bloom filters.
pub(crate) struct GcWeakState<'v> {
    /// `true` while any unfired ephemeron or unmarked non-arena weak key remains.
    pub(crate) active: bool,
    /// `true` if any weak entry existed when this state was built (so sweep
    /// needs to visit the weak tables).
    pub(crate) had_entries: bool,
    /// Ephemeron activations keyed by `locals` / `origins` key.
    ephemerons: HashMap<IdentityKey, EphemeronTargets<'v>>,
    /// Non-arena weak keys not yet proved live (only shrinks during mark).
    pub(crate) pending_non_arena: HashSet<IdentityKey>,
    func_eph_bits: IdBitset,
    breaker_eph_bits: IdBitset,
    user_class_eph_bits: IdBitset,
    user_object_eph_bits: IdBitset,
    guard_eph_bits: IdBitset,
    pub(crate) has_iota_keys: bool,
    iota_bloom: KeyBloom,
    pub(crate) has_error_keys: bool,
    error_bloom: KeyBloom,
    pub(crate) has_cap_keys: bool,
    pub(crate) has_fwd_keys: bool,
    /// Total ephemeron-table operations performed (for linear-scaling tests).
    pub(crate) ephemeron_ops: usize,
}

impl<'v> GcWeakState<'v> {
    /// Returns an empty inactive state with zero heap allocations.
    pub(crate) fn empty() -> Self {
        Self {
            active: false,
            had_entries: false,
            ephemerons: HashMap::new(),
            pending_non_arena: HashSet::new(),
            func_eph_bits: IdBitset::default(),
            breaker_eph_bits: IdBitset::default(),
            user_class_eph_bits: IdBitset::default(),
            user_object_eph_bits: IdBitset::default(),
            guard_eph_bits: IdBitset::default(),
            has_iota_keys: false,
            iota_bloom: KeyBloom::default(),
            has_error_keys: false,
            error_bloom: KeyBloom::default(),
            has_cap_keys: false,
            has_fwd_keys: false,
            ephemeron_ops: 0,
        }
    }

    fn register_non_arena(&mut self, key: IdentityKey) {
        if self.pending_non_arena.insert(key) {
            match key {
                IdentityKey::Iota(vat_id, id) => {
                    self.has_iota_keys = true;
                    self.iota_bloom.insert_pair(vat_id.0, id as u64);
                }
                IdentityKey::Error(addr) => {
                    self.has_error_keys = true;
                    self.error_bloom.insert_pair(addr as u64, 0);
                }
                IdentityKey::Capability(..) => {
                    self.has_cap_keys = true;
                }
                IdentityKey::Forwarder(_) => {
                    self.has_fwd_keys = true;
                }
                _ => {}
            }
        }
    }

    fn register_ephemeron_key(&mut self, key: IdentityKey) {
        match key {
            IdentityKey::Func(id) => self.func_eph_bits.set(id.0),
            IdentityKey::Breaker(id) => self.breaker_eph_bits.set(id.0),
            IdentityKey::UserClass(id) | IdentityKey::UserMetaclass(id) => {
                self.user_class_eph_bits.set(id.0);
            }
            IdentityKey::UserObject(id) => self.user_object_eph_bits.set(id.0),
            IdentityKey::Guard(id) => self.guard_eph_bits.set(id.0),
            non_arena => self.register_non_arena(non_arena),
        }
    }

    #[cold]
    fn fire_arena_key(&mut self, key: IdentityKey, ephemeron_stack: &mut Vec<&'v RuntimeValue>) {
        self.ephemeron_ops += 1;
        if let Some(vals) = self.ephemerons.remove(&key) {
            self.ephemeron_ops += vals.extend_into(ephemeron_stack);
            if self.ephemerons.is_empty() && self.pending_non_arena.is_empty() {
                self.active = false;
            }
        }
    }

    #[cold]
    fn mark_non_arena_key(
        &mut self,
        key: IdentityKey,
        ephemeron_stack: &mut Vec<&'v RuntimeValue>,
    ) {
        self.ephemeron_ops += 1;
        if self.pending_non_arena.remove(&key) {
            if let Some(vals) = self.ephemerons.remove(&key) {
                self.ephemeron_ops += vals.extend_into(ephemeron_stack);
            }
            if self.pending_non_arena.is_empty() {
                self.has_iota_keys = false;
                self.has_error_keys = false;
                self.has_cap_keys = false;
                self.has_fwd_keys = false;
                if self.ephemerons.is_empty() {
                    self.active = false;
                }
            }
        }
    }

    #[inline]
    pub(crate) fn maybe_fire_func(
        &mut self,
        id: FuncId,
        ephemeron_stack: &mut Vec<&'v RuntimeValue>,
    ) {
        if self.func_eph_bits.contains(id.0) {
            self.fire_arena_key(IdentityKey::Func(id), ephemeron_stack);
        }
    }

    #[inline]
    pub(crate) fn maybe_fire_breaker(
        &mut self,
        id: BreakerId,
        ephemeron_stack: &mut Vec<&'v RuntimeValue>,
    ) {
        if self.breaker_eph_bits.contains(id.0) {
            self.fire_arena_key(IdentityKey::Breaker(id), ephemeron_stack);
        }
    }

    #[inline]
    pub(crate) fn maybe_fire_user_class(
        &mut self,
        id: UserClassId,
        ephemeron_stack: &mut Vec<&'v RuntimeValue>,
    ) {
        if self.user_class_eph_bits.contains(id.0) {
            self.fire_arena_key(IdentityKey::UserClass(id), ephemeron_stack);
            self.fire_arena_key(IdentityKey::UserMetaclass(id), ephemeron_stack);
        }
    }

    #[inline]
    pub(crate) fn maybe_fire_user_object(
        &mut self,
        id: UserObjectId,
        ephemeron_stack: &mut Vec<&'v RuntimeValue>,
    ) {
        if self.user_object_eph_bits.contains(id.0) {
            self.fire_arena_key(IdentityKey::UserObject(id), ephemeron_stack);
        }
    }

    #[inline]
    pub(crate) fn maybe_fire_guard(
        &mut self,
        id: GuardId,
        ephemeron_stack: &mut Vec<&'v RuntimeValue>,
    ) {
        if self.guard_eph_bits.contains(id.0) {
            self.fire_arena_key(IdentityKey::Guard(id), ephemeron_stack);
        }
    }

    #[inline]
    pub(crate) fn mark_iota(
        &mut self,
        vat_id: VatId,
        id: i64,
        ephemeron_stack: &mut Vec<&'v RuntimeValue>,
    ) {
        if self.has_iota_keys
            && id != system_iotas::INTERNAL_ID
            && self.iota_bloom.might_contain_pair(vat_id.0, id as u64)
        {
            self.mark_non_arena_key(IdentityKey::Iota(vat_id, id), ephemeron_stack);
        }
    }

    #[inline]
    pub(crate) fn mark_error(&mut self, addr: usize, ephemeron_stack: &mut Vec<&'v RuntimeValue>) {
        if self.has_error_keys && self.error_bloom.might_contain_pair(addr as u64, 0) {
            self.mark_non_arena_key(IdentityKey::Error(addr), ephemeron_stack);
        }
    }

    #[inline]
    pub(crate) fn mark_capability(
        &mut self,
        vat_id: VatId,
        id: i64,
        uid: u64,
        ephemeron_stack: &mut Vec<&'v RuntimeValue>,
    ) {
        if self.has_cap_keys {
            self.mark_non_arena_key(IdentityKey::Capability(vat_id, id, uid), ephemeron_stack);
        }
    }

    #[inline]
    pub(crate) fn mark_forwarder(&mut self, uid: u64, ephemeron_stack: &mut Vec<&'v RuntimeValue>) {
        if self.has_fwd_keys {
            self.mark_non_arena_key(IdentityKey::Forwarder(uid), ephemeron_stack);
        }
    }
}

/// Registry of all vats sharing one [`SessionHeap`](crate::heap::SessionHeap).
///
/// Owned by [`Session`](crate::Session) alongside `SessionHeap` (never global).
pub(crate) struct VatTable {
    next_vat_id: u64,
    next_uid: u64,
    weak_allocs_since_gc: usize,
    vats: HashMap<VatId, VatState>,
    /// Shared embedded (and optional test-override) system Flan module text
    /// library used by all vats in this session.
    module_library: ModuleLibrary,
    /// Maps each remade object (built-in capability or `Error`) to the vat its
    /// original belongs to (cleared at sweep when the remade object dies).
    remade_origin: HashMap<IdentityKey, VatId>,
    /// Number of ended vats currently still in `vats` (used for O(1) skip of
    /// ended-vat reachability tracking when no vats have ended).
    ended_vat_count: usize,
    /// What the system has to tell supervisors, if there is anything.
    pub(crate) messages: Option<Box<VatMessages>>,
    /// Failures to close files which no call raised, in order, for the host to take.
    close_failures: Vec<RuntimeError>,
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
                is_host: false,
                is_blocked: false,
                module_records: HashMap::new(),
                file_system: Some(file_system),
                extra_file_systems: Vec::new(),
                vats_handle,
                extra_vats: Vec::new(),
                ended_vats: Vec::new(),
                init_state: VatInitState::Started,
                code: None,
                ending: None,
                released: false,
                maker: None,
                supervision: None,
                locals: HashMap::new(),
                origins: HashMap::new(),
                iota_locals: HashMap::new(),
            },
        );
        Self {
            next_vat_id: 1,
            next_uid: 1,
            weak_allocs_since_gc: 0,
            vats,
            module_library: ModuleLibrary::embedded(),
            remade_origin: HashMap::new(),
            ended_vat_count: 0,
            messages: None,
            close_failures: Vec::new(),
        }
    }

    /// Number of ended vats currently retained in the table.
    #[inline]
    pub(crate) fn ended_vat_count(&self) -> usize {
        self.ended_vat_count
    }

    /// Total number of vats currently retained in the table (including root and
    /// unreaped ended vats).
    #[inline]
    pub(crate) fn vat_count(&self) -> usize {
        self.vats.len()
    }

    /// Notes a vat-table mutation (such as reaping a child vat) toward the GC
    /// allocation threshold so tight make/end/reap loops collect promptly.
    pub(crate) fn note_weak_alloc(&mut self) {
        self.weak_allocs_since_gc = self.weak_allocs_since_gc.saturating_add(1);
    }

    /// Allocates a fresh non-zero handle UID within this session (for
    /// `Forwarder` handles and internally crossed capability remakes).
    pub(crate) fn alloc_uid(&mut self) -> u64 {
        let uid = self.next_uid;
        self.next_uid = uid.checked_add(1).expect("handle UID counter fits in u64");
        uid
    }

    /// Number of weak crossing-table insertions since the last GC cycle.
    #[inline]
    pub(crate) fn weak_allocs_since_gc(&self) -> usize {
        self.weak_allocs_since_gc
    }

    /// Returns `true` if any live vat holds any weak crossing-table entry or
    /// `remade_origin` is non-empty.
    #[inline]
    pub(crate) fn has_weak_entries(&self) -> bool {
        if !self.remade_origin.is_empty() {
            return true;
        }
        self.vats.values().any(|v| {
            !v.is_ended()
                && (!v.locals.is_empty() || !v.origins.is_empty() || !v.iota_locals.is_empty())
        })
    }

    /// Total number of live weak crossing-table entries across all live vats
    /// (used to size the post-GC allocation threshold).
    pub(crate) fn total_weak_entries(&self) -> usize {
        let mut total = self.remade_origin.len();
        for vat in self.vats.values() {
            if !vat.is_ended() {
                total += vat.locals.len() + vat.origins.len() + vat.iota_locals.len();
            }
        }
        total
    }

    /// Borrows the shared system Flan [`ModuleLibrary`].
    pub(crate) fn module_library(&self) -> &ModuleLibrary {
        &self.module_library
    }

    /// Replaces the system Flan [`ModuleLibrary`] with test overrides and
    /// clears any previously cached module records across all vats.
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
                is_host: false,
                is_blocked: false,
                module_records: HashMap::new(),
                file_system: None,
                extra_file_systems: Vec::new(),
                vats_handle: None,
                extra_vats: Vec::new(),
                ended_vats: Vec::new(),
                init_state: VatInitState::Started,
                code: None,
                ending: None,
                released: false,
                maker: None,
                supervision: None,
                locals: HashMap::new(),
                origins: HashMap::new(),
                iota_locals: HashMap::new(),
            },
        );
        self.weak_allocs_since_gc = self.weak_allocs_since_gc.saturating_add(1);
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

    /// Notes whether a vat waits on a call which it made into another.
    pub(crate) fn set_blocked(&mut self, id: VatId, is_blocked: bool) {
        if let Some(vat) = self.vats.get_mut(&id) {
            vat.is_blocked = is_blocked;
        }
    }

    /// Returns whether a vat is blocked, and so takes no call. A host never is.
    pub(crate) fn is_blocked(&self, id: VatId) -> bool {
        self.vats
            .get(&id)
            .is_some_and(|v| v.is_blocked && !v.is_host)
    }

    /// Marks `id` as ended by interrupt without releasing children yet (Pass 1
    /// of interactive `Ctrl-C` child ending).
    pub(crate) fn mark_interrupted(&mut self, id: VatId) {
        if let Some(vat) = self.vats.get_mut(&id)
            && vat.ending.is_none()
        {
            vat.ending = Some(VatEnding::new(Problem::EndedByInterrupt {}, Vec::new()));
            self.ended_vat_count += 1;
        }
    }

    /// Iterates over what the code of live vats which others made has, for GC root
    /// marking.
    pub(crate) fn iter_code_roots(&self) -> impl Iterator<Item = &RuntimeValue> {
        let live = self.vats.values().filter(|vat| !vat.is_ended());
        live.filter_map(|vat| vat.code.as_ref())
            .flat_map(|code| code.values())
    }

    /// Iterates over what is held for the sake of supervisors, for GC root marking: each
    /// supervisor of a vat which hasn't ended, and what there is to tell.
    pub(crate) fn iter_supervision_roots(&self) -> impl Iterator<Item = &RuntimeValue> {
        let supervisions = self
            .vats
            .values()
            .filter_map(|vat| vat.supervision.as_ref());
        let messages = self.messages.iter();
        supervisions
            .flat_map(|supervision| [&supervision.supervisor, &supervision.vat])
            .chain(messages.flat_map(|messages| messages.values()))
    }

    /// Ends `id` (if present and not already ended) and releases its resources
    /// and crossing tables, returning child `VatId`s to end with
    /// `EndedByController`. Adds to `failures` each failure to close a file. Tells
    /// its supervisor, if it has one, unless its controller ended it.
    pub(crate) fn end_vat_single(
        &mut self,
        id: VatId,
        ending: VatEnding,
        failures: &mut Vec<RuntimeError>,
    ) -> Vec<VatId> {
        let Some(vat) = self.vats.get_mut(&id) else {
            return Vec::new();
        };
        if vat.ending.is_none() {
            vat.ending = Some(ending);
            self.ended_vat_count += 1;
        }
        let children = vat.release_on_end(failures);
        let news = vat.supervision.take().and_then(|supervision| {
            let ending = vat.ending.as_ref().filter(|e| !e.is_by_controller())?;
            let reason =
                RuntimeValue::Data(flan_data_model::Value::Pickle(ending.end_reason().clone()));
            Some(VatMessage::of_ending(*supervision, vat.maker?, reason))
        });
        if let Some(messages) = &mut self.messages {
            messages.drop_for(id);
        }
        if let Some(message) = news
            && !self.is_ended(message.to)
        {
            self.messages.get_or_insert_default().send(message);
        }
        self.drop_messages_if_done();
        children
    }

    /// Lets go of `messages` if there is nothing more to do with it.
    pub(crate) fn drop_messages_if_done(&mut self) {
        self.messages.take_if(|messages| messages.is_done());
    }

    /// Gets the vat, or the host, which made a vat.
    pub(crate) fn maker_of(&self, id: VatId) -> Option<VatId> {
        self.get(id)?.maker
    }

    /// Ends `id` (if present and not already ended) and releases its resources.
    #[cfg(test)]
    pub(crate) fn end_vat(&mut self, id: VatId, ending: VatEnding) {
        let _ = self.end_vat_single(id, ending, &mut Vec::new());
    }

    /// Removes a reaped and unreferenced vat slot. Its [`VatId`] is never reused.
    #[allow(dead_code)]
    pub(crate) fn remove_vat(&mut self, id: VatId) {
        debug_assert_ne!(id, VatId::ROOT, "root vat is never removed");
        if let Some(removed) = self.vats.remove(&id)
            && removed.is_ended()
        {
            self.ended_vat_count = self.ended_vat_count.saturating_sub(1);
        }
    }

    /// Removes every ended vat that is no longer reachable from `VatId::ROOT`,
    /// any live vat handle (`VatObjHandle`), `Forwarder`, `VatsHandle`, active
    /// call frame, or their unreaped `.children` trees.
    pub(crate) fn sweep_unreachable_ended_vats(&mut self, root_live_vats: &HashSet<VatId>) {
        if self.ended_vat_count == 0 {
            return;
        }
        let mut reachable: HashSet<VatId> = HashSet::with_capacity(root_live_vats.len() + 2);
        let mut queue: Vec<VatId> = Vec::with_capacity(root_live_vats.len() + 2);
        queue.push(VatId::ROOT);
        for &vid in root_live_vats {
            queue.push(vid);
        }
        // Any non-ended vat and its children are always reachable.
        for (&vid, state) in &self.vats {
            if !state.is_ended() {
                queue.push(vid);
            }
        }
        while let Some(vid) = queue.pop() {
            if !reachable.insert(vid) {
                continue;
            }
            if let Some(state) = self.vats.get(&vid) {
                for cid in state.children_ids() {
                    if !reachable.contains(&cid) {
                        queue.push(cid);
                    }
                }
            }
        }
        let dead: Vec<VatId> = self
            .vats
            .iter()
            .filter_map(|(&vid, state)| {
                (vid != VatId::ROOT && state.is_ended() && !reachable.contains(&vid)).then_some(vid)
            })
            .collect();
        for vid in dead {
            self.remove_vat(vid);
        }
        if self.vats.capacity() > 64 && self.vats.len() * 4 < self.vats.capacity() {
            self.vats.shrink_to_fit();
        }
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
            self.weak_allocs_since_gc = self.weak_allocs_since_gc.saturating_add(1);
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
            self.weak_allocs_since_gc = self.weak_allocs_since_gc.saturating_add(1);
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
            self.weak_allocs_since_gc = self.weak_allocs_since_gc.saturating_add(1);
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
            self.weak_allocs_since_gc = self.weak_allocs_since_gc.saturating_add(1);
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

    /// Passes on failures to close files which no call raises, as where a vat which another
    /// made ended by itself, for the host to take and report
    /// ([`Self::take_close_failures`]).
    pub(crate) fn pass_on(&mut self, mut failures: Vec<RuntimeError>) {
        self.close_failures.append(&mut failures);
    }

    /// Takes the failures which were passed on, in the order the files were closed.
    pub(crate) fn take_close_failures(&mut self) -> Vec<RuntimeError> {
        std::mem::take(&mut self.close_failures)
    }

    /// Iterates all live vats' exit breaker IDs for GC root marking.
    pub(crate) fn iter_live_exit_breakers(&self) -> impl Iterator<Item = BreakerId> + '_ {
        self.vats
            .values()
            .filter(|v| !v.is_ended())
            .map(|v| v.exit_breaker_id)
    }

    /// Builds the per-GC O(E) weak-table index and fast-path filters for
    /// linear-time ephemeron firing. Returns an empty inactive state with zero
    /// allocations when no live vat has any weak entries.
    pub(crate) fn build_gc_weak_state(&self) -> GcWeakState<'_> {
        if !self.has_weak_entries() {
            return GcWeakState::empty();
        }
        let mut state = GcWeakState::empty();
        state.had_entries = true;
        let total_eph: usize = self
            .vats
            .values()
            .filter(|v| !v.is_ended())
            .map(|v| v.locals.len() + v.origins.len())
            .sum();
        if total_eph > 0 {
            state.ephemerons.reserve(total_eph);
        }
        for vat in self.vats.values() {
            if vat.is_ended() {
                continue;
            }
            for (&key, entry) in &vat.locals {
                state.ephemeron_ops += 1;
                state
                    .ephemerons
                    .entry(key)
                    .and_modify(|t| t.push(&entry.value))
                    .or_insert(EphemeronTargets::One(&entry.value));
                state.register_ephemeron_key(key);
            }
            for (&key, entry) in &vat.origins {
                state.ephemeron_ops += 1;
                state
                    .ephemerons
                    .entry(key)
                    .and_modify(|t| t.push(&entry.value))
                    .or_insert(EphemeronTargets::One(&entry.value));
                state.register_ephemeron_key(key);
            }
            for &(ov, oid) in vat.iota_locals.keys() {
                state.ephemeron_ops += 1;
                state.register_non_arena(IdentityKey::Iota(ov, oid));
            }
        }
        for &key in self.remade_origin.keys() {
            state.ephemeron_ops += 1;
            if !key.is_arena() {
                state.register_non_arena(key);
            }
        }
        state.active = !state.ephemerons.is_empty() || !state.pending_non_arena.is_empty();
        state
    }

    /// Prunes every weak crossing entry whose key was not marked live during
    /// the preceding mark phase, checking arena keys directly against the
    /// heap's mark arrays and non-arena keys against `pending_non_arena`.
    /// Returns the number of weak entries inspected.
    pub(crate) fn sweep_with_arena_marks(
        &mut self,
        had_entries: bool,
        pending_non_arena: &HashSet<IdentityKey>,
        is_arena_live: impl Fn(IdentityKey) -> bool,
    ) -> usize {
        self.weak_allocs_since_gc = 0;
        if !had_entries {
            return 0;
        }
        let is_live = |key: IdentityKey| -> bool {
            if key.is_arena() {
                is_arena_live(key)
            } else {
                !pending_non_arena.contains(&key)
            }
        };
        let mut scanned = 0usize;
        for vat in self.vats.values_mut() {
            if vat.is_ended() {
                continue;
            }
            scanned += vat.locals.len() + vat.origins.len() + vat.iota_locals.len();
            vat.locals.retain(|key, _| is_live(*key));
            vat.origins.retain(|key, _| is_live(*key));
            vat.iota_locals
                .retain(|&(ov, oid), _| !pending_non_arena.contains(&IdentityKey::Iota(ov, oid)));
        }
        scanned += self.remade_origin.len();
        self.remade_origin.retain(|key, _| is_live(*key));
        scanned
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

    use flan_ast::core_ast::{CoreExpr, CoreProgram};
    use flan_data_model::{Problem, Value};
    use flan_parse::{
        CoreCheckOptions, ParseMode, check_core_program, lower_program, lower_repl_program,
        parse_program, prelude_scope_bindings, vat_program_of,
    };
    use flan_util::{FlanStringAtom, LineLocator};

    use super::*;
    use crate::compile::{CompileEnv, IotaPlan, compile_core_program};
    use crate::heap::{FuncEntry, SessionHeap, TestGcMode};
    use crate::runtime_value::{
        BuiltinClass, ClassObject, DebuggerHandle, ErrorObject, ErrorStack, IoStreamWriter,
        IotaObject, OutputStreamHandle, RuntimeValue,
    };
    use crate::source::SourceEntry;
    use crate::stack::{on_evaluator_stack, spawn_evaluator};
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
            Arc::new(SourceEntry {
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
            guards: Default::default(),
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
    fn an_error_keeps_which_vat_its_stack_is_of_in_each_vat_it_crosses_into() {
        let (mut heap, mut vats) = make_heap_and_vats();
        let ids: Vec<VatId> = (1..=4)
            .map(|n| {
                let exit = heap.alloc_exit_breaker(1, VatId(n));
                vats.create_child(exit.id, false)
            })
            .collect();
        let (first, second) = (ids[0], ids[1]);
        let error_in = |vat_id, cause| {
            Arc::new(ErrorObject::in_vat(
                50,
                vat_id,
                RuntimeValue::Data(Value::int(1)),
                cause,
                ErrorStack::Raw(Vec::new()),
            ))
        };
        let crossed = |error: &Arc<ErrorObject>, from, to, vats: &mut VatTable| {
            let error = RuntimeValue::Error(Arc::clone(error));
            match crate::vat_crossing::cross_value(&error, from, to, vats, None) {
                RuntimeValue::Error(crossed) => crossed,
                _ => panic!("an error crosses as one"),
            }
        };

        let error = error_in(first, None);
        let passed = crossed(&error, first, second, &mut vats);
        let around = error_in(second, Some(Arc::clone(&passed)));
        assert_eq!(error.stack_vat, first);
        assert_eq!(passed.stack_vat, first);
        assert!(error.has_own_stack() && !passed.has_own_stack());

        // It's made again from the original while there is one, and once the first vat has
        // ended, from what the second has.
        let third = crossed(&passed, second, ids[2], &mut vats);
        assert_eq!(third.stack_vat, first);
        crate::vat_crossing::end_vat_tree(
            &mut vats,
            &mut heap,
            first,
            VatEnding::new(Problem::EndedByController {}, Vec::new()),
        );
        let again = crossed(&around, second, ids[3], &mut vats);
        assert_eq!(again.stack_vat, second);
        assert_eq!(again.cause.as_ref().expect("it has one").stack_vat, first);
    }

    #[test]
    fn ephemeron_chain_scales_linearly_at_10k_and_40k() {
        let code = make_dummy_code();

        let run_chain = |n: usize| -> (usize, usize) {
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

            heap.collect_garbage_with_vats(&mut vats, |marker| {
                marker.mark_value(&root);
            });
            let trace_steps = heap.last_gc_trace_steps();
            let eph_ops = heap.last_gc_ephemeron_ops();

            // Every link in the chain must stay live.
            assert_eq!(vats.weak_table_counts(vat_b).0, n);
            assert_eq!(heap.live_counts().0, n + 1);

            // Dropping the root must sweep the entire chain in one cycle.
            drop(root);
            heap.collect_garbage_with_vats(&mut vats, |_| {});
            assert_eq!(vats.weak_table_counts(vat_b).0, 0);
            assert_eq!(heap.live_counts().0, 0);

            (trace_steps, eph_ops)
        };

        let (steps_10k, ops_10k) = run_chain(10_000);
        let (steps_40k, ops_40k) = run_chain(40_000);

        // 4x chain length must produce ~4x trace steps and ~4x ephemeron ops (a
        // quadratic scanner takes ~16x). They are counted, not timed, since the
        // time of a run depends on what else the machine is doing.
        assert!(
            steps_40k <= steps_10k * 5,
            "expected linear trace scaling (~4x): 10k={steps_10k}, 40k={steps_40k}"
        );
        assert!(
            steps_40k >= steps_10k * 3,
            "expected proportional trace steps: 10k={steps_10k}, 40k={steps_40k}"
        );
        assert!(
            ops_40k <= ops_10k * 5,
            "expected linear ephemeron-op scaling (~4x): 10k={ops_10k}, 40k={ops_40k}"
        );
        assert!(
            ops_40k >= ops_10k * 3,
            "expected proportional ephemeron ops: 10k={ops_10k}, 40k={ops_40k}"
        );
    }

    #[test]
    fn desugared_top_level_program_assigns_fixed_iotas_and_ownless_functions() {
        let src = "const x = 42\nx";
        let prelude_scope = prelude_scope_bindings(&[]);
        let empty_scope = HashMap::new();
        let surface = parse_program(
            src,
            Some(&"top.flan".into()),
            ParseMode::TopLevel,
            &prelude_scope,
            &empty_scope,
        )
        .expect("parse topLevel");
        let core_program = lower_program(&surface, &[], Some(None));
        check_core_program(
            &core_program,
            src,
            Some(&"top.flan".into()),
            CoreCheckOptions::default(),
            &prelude_scope,
            &empty_scope,
            &empty_scope,
        )
        .expect("check topLevel");

        let vat_prog = vat_program_of(core_program).expect("vat_program_of");
        assert!(vat_prog.is_top_level);
        let plan = IotaPlan::for_desugaring(&vat_prog);

        // Compile the desugared program with its IotaPlan.
        let mut prelude_vals = HashMap::new();
        for &cls in BuiltinClass::PRELUDE {
            prelude_vals.insert(
                FlanStringAtom::from(cls.name()),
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
            Arc::new(SourceEntry {
                path: Some("top.flan".into()),
                text: Some(LineLocator::of_owned(src.to_string())),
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

        // Verify that an ownless function doesn't bind its name inside its body:
        // that calling one named `f` whose body refers to `f` throws
        // `UnboundVariable`, whereas without an `IotaPlan` which has it as
        // ownless, `f` is the function itself.
        let make_own_ref_prog = || CoreProgram {
            project: None,
            imports: Vec::new(),
            module_exports: Vec::new(),
            body: Box::new(CoreExpr::var_ref(FlanStringAtom::from("f"), None)),
            exports: Vec::new(),
            doc: None,
            span: None,
            deferred_class_problems: Vec::new(),
            deferred_unused_problems: Vec::new(),
        };
        let run_init_body = |use_plan: bool| -> Result<Option<RuntimeValue>, crate::EvalError> {
            let plain_vat = vat_program_of(make_own_ref_prog()).expect("plain vat_program_of");
            let mut body = *plain_vat.program.body;
            let CoreExpr::Function(ref mut f) = body else {
                unreachable!();
            };
            f.name = Some(FlanStringAtom::from("f"));
            // Wrap `(init_fn)()` so `Vm::run_root` actually invokes the init fn.
            let call_init = CoreProgram {
                project: None,
                imports: Vec::new(),
                module_exports: Vec::new(),
                body: Box::new(flan_ast::core_ast::CoreExpr::call_of(
                    body,
                    "op ()",
                    Vec::new(),
                    Vec::new(),
                    None,
                )),
                exports: Vec::new(),
                doc: None,
                span: None,
                deferred_class_problems: Vec::new(),
                deferred_unused_problems: Vec::new(),
            };
            // Re-point plan to the moved init_fn inside `call_init.body`.
            let moved_init_ptr = match call_init.body.as_ref() {
                CoreExpr::Call(c) => match c.target.as_ref() {
                    CoreExpr::Function(f) => f.as_ref() as *const flan_ast::core_ast::CoreFunction,
                    _ => unreachable!(),
                },
                _ => unreachable!(),
            };
            let mut moved_plan = IotaPlan::default();
            moved_plan.ownless_fns.insert(moved_init_ptr);
            let test_env = CompileEnv {
                imports: &empty_grants,
                prelude: &prelude_vals,
                grants: &empty_grants,
                top_level: &empty_top,
                auto_last_value: false,
                last_value: None,
                is_repl: false,
                top_block_depth: 0,
                module_iota_source: None,
                module_exports: None,
                iota_plan: if use_plan { Some(&moved_plan) } else { None },
            };
            let compiled = compile_core_program(
                &call_init,
                Arc::new(SourceEntry {
                    path: None,
                    text: None,
                }),
                &test_env,
            );
            let (mut h, mut v) = make_heap_and_vats();
            Vm::run_root(
                compiled,
                &mut h,
                &mut v,
                VatId::ROOT,
                false,
                &empty_top,
                &None,
                &[],
                None,
                None,
            )
            .map(|r| r.value)
        };
        // With ownless plan: `f` is unbound.
        let ownless_err =
            run_init_body(true).expect_err("an ownless function must not bind its name");
        let crate::EvalError::Runtime(re) = ownless_err else {
            panic!("expected Runtime UnboundVariable, got {ownless_err:?}");
        };
        assert_eq!(
            re.problem().tag().as_ascii(),
            Some("core.problem.UnboundVariable@1")
        );
        // Without ownless plan: an ordinary function binds its name to itself.
        let normal_val = run_init_body(false)
            .expect("an ordinary function binds its name")
            .expect("non-void");
        assert!(matches!(normal_val, RuntimeValue::Function(_)));
    }

    #[test]
    fn stand_in_iota_keeps_origin_live_across_third_vat_gc() {
        let (mut heap, mut vats) = make_heap_and_vats();
        let exit_b = heap.alloc_exit_breaker(1, VatId(1));
        let vat_b = vats.create_child(exit_b.id, false);
        let exit_c = heap.alloc_exit_breaker(1, VatId(2));
        let vat_c = vats.create_child(exit_c.id, false);

        // Original iota `(ROOT, 77)` has stand-ins in vat B and vat C.
        let stand_in_b = IotaObject::stand_in(4, vat_b, None, VatId::ROOT, 77);
        let stand_in_c = IotaObject::stand_in(9, vat_c, None, VatId::ROOT, 77);
        vats.insert_iota_local(vat_b, VatId::ROOT, 77, stand_in_b.clone());
        vats.insert_iota_local(vat_c, VatId::ROOT, 77, stand_in_c);

        // Root ONLY B's stand-in (neither the original in ROOT nor C's stand-in):
        // marking B's stand-in must mark `(ROOT, 77)`, keeping BOTH entries live.
        let root_b = RuntimeValue::Iota(stand_in_b);
        heap.collect_garbage_with_vats(&mut vats, |marker| {
            marker.mark_value(&root_b);
        });
        assert_eq!(
            vats.lookup_iota_local(vat_b, VatId::ROOT, 77).map(|i| i.id),
            Some(4)
        );
        assert_eq!(
            vats.lookup_iota_local(vat_c, VatId::ROOT, 77).map(|i| i.id),
            Some(9)
        );

        // Once B's stand-in is dropped too, both entries are swept.
        drop(root_b);
        heap.collect_garbage_with_vats(&mut vats, |_| {});
        assert_eq!(vats.weak_table_counts(vat_b).2, 0);
        assert_eq!(vats.weak_table_counts(vat_c).2, 0);
    }

    #[test]
    fn constant_pool_capabilities_kept_live_across_gc() {
        let (mut heap, mut vats) = make_heap_and_vats();
        let exit_b = heap.alloc_exit_breaker(1, VatId(1));
        let vat_b = vats.create_child(exit_b.id, false);

        let out_stream = RuntimeValue::OutputStream(OutputStreamHandle::with_stream_writer_in_vat(
            2,
            VatId::ROOT,
            "stdout",
            IoStreamWriter::boxed(Box::new(Vec::new())),
            false,
            None,
        ));
        let fs = RuntimeValue::FileSystem(FileSystemHandle::new_in_vat(
            4,
            VatId::ROOT,
            Arc::new(NoFileOpener),
        ));
        let dbg = RuntimeValue::Debugger(DebuggerHandle::in_vat(5, VatId::ROOT, 6));
        let term = RuntimeValue::Terminal(crate::runtime_value::TerminalHandle::in_vat(
            7,
            VatId::ROOT,
            None,
        ));
        let iota = RuntimeValue::Iota(IotaObject::in_vat(8, VatId::ROOT, None));

        // Compile code referencing these capabilities ONLY via `grants` (const_pool).
        let prelude_scope = prelude_scope_bindings(&[]);
        let mut grants_scope = HashMap::new();
        let mut grants_vals = HashMap::new();
        for (name, val) in [
            ("stdout", out_stream.clone()),
            ("fileSystem", fs.clone()),
            ("debugger", dbg.clone()),
            ("terminal", term.clone()),
            ("myIota", iota.clone()),
        ] {
            let k = FlanStringAtom::from(name);
            grants_scope.insert(
                k.clone(),
                flan_parse::BindingInfo {
                    kind: flan_parse::BindingKind::Prelude,
                },
            );
            grants_vals.insert(k, val);
        }
        let surface = parse_program(
            "fn f() => [stdout, fileSystem, debugger, terminal, myIota]\n=> f",
            None,
            ParseMode::Program,
            &prelude_scope,
            &grants_scope,
        )
        .expect("parse");
        let core_prog = lower_program(&surface, &[], None);
        let empty_vals = HashMap::new();
        let empty_top = HashMap::new();
        let env = CompileEnv {
            imports: &empty_vals,
            prelude: &empty_vals,
            grants: &grants_vals,
            top_level: &empty_top,
            auto_last_value: false,
            last_value: None,
            is_repl: false,
            top_block_depth: 0,
            module_iota_source: None,
            module_exports: None,
            iota_plan: None,
        };
        let code = compile_core_program(
            &core_prog,
            Arc::new(SourceEntry {
                path: None,
                text: None,
            }),
            &env,
        );

        // Insert crossing entries for every capability and its iota into vat_b.
        for (idx, val) in [out_stream, fs, dbg, term, iota].into_iter().enumerate() {
            vats.insert_local(vat_b, val, RuntimeValue::Data(Value::int(idx as i64)));
        }
        for orig_id in [2i64, 4, 5, 6, 7, 8] {
            vats.insert_iota_local(
                vat_b,
                VatId::ROOT,
                orig_id,
                IotaObject::stand_in(100 + orig_id, vat_b, None, VatId::ROOT, orig_id),
            );
        }

        // Root ONLY `code` (the compiled constant pool): every capability and
        // its iota (including `debugger.format`'s iota 6) must survive GC.
        heap.collect_garbage_with_vats(&mut vats, |marker| {
            marker.mark_code_unit(&code);
        });
        assert_eq!(vats.weak_table_counts(vat_b), (5, 0, 6));

        // Dropping `code` sweeps all of them.
        drop(code);
        heap.collect_garbage_with_vats(&mut vats, |_| {});
        assert_eq!(vats.weak_table_counts(vat_b), (0, 0, 0));
    }

    #[test]
    fn origins_ephemeron_keeps_origin_object_alive() {
        let (mut heap, mut vats) = make_heap_and_vats();
        let code = make_dummy_code();
        let exit_a = heap.alloc_exit_breaker(1, VatId(1));
        let vat_a = vats.create_child(exit_a.id, false);
        let exit_b = heap.alloc_exit_breaker(1, VatId(2));
        let vat_b = vats.create_child(exit_b.id, false);

        // Origin function in vat A captures a mutable Cell; stand-in in vat B
        // maps to origin ONLY via `vat_a.origins`.
        let cell = heap.alloc_cell(Some(RuntimeValue::Data(Value::int(99))), None);
        let origin_fh = heap.alloc_func(FuncEntry {
            code: Rc::clone(&code),
            func_idx: crate::compile::FuncCodeId(0),
            iota_id: 10,
            vat_id: vat_a,
            name: None,
            captures: vec![crate::heap::CaptureSlot::Cell(cell)],
            guards: Default::default(),
            deferred_guards: None,
        });
        let origin_val = RuntimeValue::Function(origin_fh);
        let stand_in = RuntimeValue::Error(Arc::new(ErrorObject::in_vat(
            20,
            vat_b,
            RuntimeValue::Data(Value::int(1)),
            None,
            ErrorStack::Raw(Vec::new()),
        )));
        vats.insert_origin(vat_a, stand_in.clone(), origin_val);

        // Root ONLY `stand_in`: `origins` ephemeron must keep `origin_val` and
        // its captured `cell` alive.
        heap.collect_garbage_with_vats(&mut vats, |marker| {
            marker.mark_value(&stand_in);
        });
        assert_eq!(vats.weak_table_counts(vat_a).1, 1);
        assert_eq!(heap.live_counts().0, 1); // FuncEntry survived
        assert_eq!(heap.live_counts().1, 1); // captured Cell survived

        // Drop `stand_in`: `origins` entry, `origin_val`, and `cell` all die.
        drop(stand_in);
        heap.collect_garbage_with_vats(&mut vats, |_| {});
        assert_eq!(vats.weak_table_counts(vat_a).1, 0);
        assert_eq!(heap.live_counts().0, 0);
        assert_eq!(heap.live_counts().1, 0);
    }

    #[test]
    fn non_root_vat_exit_breaker_and_module_records_are_gc_roots() {
        let (mut heap, mut vats) = make_heap_and_vats();
        let code = make_dummy_code();
        let exit_b = heap.alloc_exit_breaker(1, VatId(1));
        let vat_b = vats.create_child(exit_b.id, false);

        // Cache a module record holding a function in non-root `vat_b`.
        let mod_fn = alloc_dummy_func(&mut heap, &code, 33, vat_b);
        vats.get_mut(vat_b)
            .expect("vat_b")
            .module_records
            .insert("core:test".to_string(), mod_fn);

        // GC with empty external roots must keep both `exit_b` (2 live breakers:
        // root + vat_b) and `mod_fn` (1 live func) alive.
        heap.collect_garbage_with_vats(&mut vats, |_| {});
        assert_eq!(heap.live_counts().0, 1, "vat_b module func must survive");
        assert_eq!(
            heap.live_breaker_count(),
            2,
            "vat_b exit breaker must survive"
        );

        // Ending `vat_b` clears its module records and stops rooting its exit
        // breaker; next GC sweeps both.
        vats.end_vat(
            vat_b,
            VatEnding::new(Problem::EndedByController {}, Vec::new()),
        );
        heap.collect_garbage_with_vats(&mut vats, |_| {});
        assert_eq!(heap.live_counts().0, 0);
        assert_eq!(heap.live_breaker_count(), 1);
    }

    #[test]
    fn weak_table_insertions_alone_trigger_gc_threshold() {
        let (mut heap, mut vats) = make_heap_and_vats();
        let exit_b = heap.alloc_exit_breaker(1, VatId(1));
        let vat_b = vats.create_child(exit_b.id, false);
        // Run one initial GC so `allocs_since_gc == 0` and threshold is 1024.
        heap.collect_garbage_with_vats(&mut vats, |_| {});
        assert!(!heap.should_gc_with_vats(&vats));

        // Insert 1,100 `iota_locals` entries with zero arena allocations.
        for i in 0..1_100i64 {
            vats.insert_iota_local(
                vat_b,
                VatId::ROOT,
                i + 100,
                IotaObject::stand_in(i + 100, vat_b, None, VatId::ROOT, i + 100),
            );
        }
        assert!(
            heap.should_gc_with_vats(&vats),
            "weak table insertions alone must trigger GC"
        );

        // After collection, the counter resets and unrooted entries are swept.
        heap.collect_garbage_with_vats(&mut vats, |_| {});
        assert!(!heap.should_gc_with_vats(&vats));
        assert_eq!(vats.weak_table_counts(vat_b).2, 0);
    }

    #[test]
    fn runtime_value_and_iota_object_sizes_stay_compact() {
        assert!(
            std::mem::size_of::<IotaObject>() <= 32,
            "IotaObject grew too large: {} bytes",
            std::mem::size_of::<IotaObject>()
        );
        assert!(
            std::mem::size_of::<RuntimeValue>() <= 64,
            "RuntimeValue grew too large: {} bytes",
            std::mem::size_of::<RuntimeValue>()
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

        // Trigger interrupt shortly after entering `faceG[@call](faceM[@spin])`, so `vatM` (the parent) is the innermost call, inside that of its child `vatG`.
        // Without Pass 1 (`mark_interrupted`), ending `vatM` first would overwrite
        // `vatG` with `EndedByController` instead of `EndedByInterrupt`.
        let flag_thread = Arc::clone(&flag);
        let handle = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(20));
            flag_thread.store(true, Ordering::Relaxed);
        });
        let err = session
            .eval(
                "faceG[@call](faceM[@spin])",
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
    fn vat_depth_caps() {
        let handle = spawn_evaluator(|| {
                let mut session = crate::Session::with_streams(
                    Box::new(Vec::new()),
                    false,
                    None,
                    Box::new(Vec::new()),
                    false,
                    None,
                );
                let src = r#"
const childProg = dataFormats.flanCode.parse("fn main() => fn solo(n) => n == 0 ? 0 : 1 + solo(n - 1)")
const solo = vats.make(childProg).init()
const soloOk = solo(450)
const soloOverflow = try { solo(600) } catch (e) { => [e.problem.tag, e.cause.problem.tag] }

=> [soloOk, soloOverflow]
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
                    "[450,[@core.problem.VatEnded@1,@core.problem.EngineFailure@1]]"
                );
            })
            .expect("the thread starts");
        handle
            .join()
            .expect("thread succeeded without stack overflow");
    }

    #[test]
    fn outermost_desugaring_call_ends_stack_for_main_and_top_level() {
        on_evaluator_stack(|| {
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

// A spanless AST for `const main = fn () { throw #a.b {} }; => main()` is a
// plain program (not `fn main`), so its outer top-level frame must NOT be
// dropped.
fn stripSpans(v) {
  if (v instanceof Array) { return v.map(fn (-, x) => stripSpans(x)) }
  if (v instanceof Record) {
    let out = {}
    v.forEach(fn (k, x) { if (k != @span) { out = { ...out, (k): stripSpans(x) } } })
    return out
  }
  if (v instanceof Pickle) { return intrinsics.pickleFrom(v.tag, stripSpans(v.payload)) }
  return v
}
const spanlessConstMain = stripSpans(dataFormats.flanCode.parse("const main = fn () { throw #a.b {} }; => main()"))
const vConstMain = vats.make(spanlessConstMain)
const constMainNames = try { vConstMain.init() } catch (e) { => e.stack.map(fn (unused i, f) => f[@name] ?? "<none>") }

=> [mainNames, guardNames, topNames, constMainNames]
"#;
            let val = session
                .eval(src, None, ParseMode::Eval)
                .expect("eval")
                .expect("non-void");
            let rendered = session
                .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
                .expect("stringify");
            // Each desugared outermost call (`main`, `check`, top-level body) ends
            // the stack; the spanless plain `const main` keeps its outer frame.
            assert_eq!(
                rendered,
                r#"[[@helper,@main],[@check],[@helper,"<none>"],["<none>","<none>"]]"#
            );
        });
    }

    #[test]
    fn stand_in_iota_and_constant_pool_grant_programs_identical_under_forced_vs_disabled_gc() {
        let id_prog = r#"
import { flanCode } from core:dataFormats
const child = vats.make(flanCode.parse("""
  fn main() {
    let saved = [0]
    fn f(op, ?i) {
      if (op == @keep) { saved = [i] }
      if (op == @give) { return saved[0] }
      return [i == saved[0], saved[0].sequence, i.sequence]
    }
    return f
  }
  """))
const f = child.init()
f(@keep, intrinsics.iota())
let n = 0
while (n < 200) { n = (fn (x) => x + 1)(n) }
const g = f(@give)
=> f(@same, g)
"#;
        let std_prog = r#"
import { flanCode } from core:dataFormats
const child = vats.make(flanCode.parse("import { Iota } from core:base; fn main() => fn (s) => (s instanceof Iota ? s : s.iota).sequence"))
const f = child.init()
const n1 = f(stdout)
let i = 0
while (i < 200) { i = (fn (x) => x + 1)(i) }
const n2 = f(stdout)
const n3 = f(stdout.iota)
let j = 0
while (j < 200) { j = (fn (x) => x + 1)(j) }
const n4 = f(stdout.iota)
=> [n1, n2, n3, n4]
"#;
        let run = |src: &str, mode: TestGcMode| -> String {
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

        for (src, expected) in [(id_prog, "[true,4,4]"), (std_prog, "[4,4,5,5]")] {
            assert_eq!(run(src, TestGcMode::Disabled), expected);
            assert_eq!(run(src, TestGcMode::ForceEveryAlloc), expected);
            assert_eq!(run(src, TestGcMode::Normal), expected);
        }
    }

    #[test]
    fn forwarder_boundary_errors_use_caller_stack_and_callee_throws_keep_callee_stack() {
        let mut session = crate::Session::with_streams(
            Box::new(Vec::new()),
            false,
            None,
            Box::new(Vec::new()),
            false,
            None,
        );
        let src = r#"
import { flanCode } from core:dataFormats
fn f(x) => x
const child = vats.make(flanCode.parse("""
  fn f(a, b) => a + b
  fn one(x) => x
  fn twoInt(unused i, x :: Int) => x
  class K {
    public m(x :: Int) => x
    public boom() { throw #my.e@1 {} }
  }
  fn main() {
    let brk = null
    block b { brk = breaker b }
    return [f, new K(), brk, one, twoInt, intrinsics]
  }
""", path: "kid"))
const face = child.init()
fn caller(thunk) => try { thunk() } catch (e) { => e.stack }
fn hasStart(frame) => frame[@span][@start]?

const localOp = caller(fn () => f."op instanceof from"(1))
const localInfix = caller(fn () => 1 instanceof f)
const fwdMissing = caller(fn () => face[0][0])
const fwdInfix = caller(fn () => 1 instanceof face[0])
const fwdIntrinsicsInfix = caller(fn () => 1 instanceof face[5])
const fwdDirectOp = caller(fn () => face[0]."op instanceof from"(1))
const fwdArity = caller(fn () => face[0](1))
const fwdGuard = caller(fn () => face[1].m("bad"))
const fwdMapArity = caller(fn () => [1].map(face[3]))
const fwdMapGuard = caller(fn () => ["bad"].map(face[4]))
const fwdBreaker = caller(fn () => face[2].break(1))
const fwdBoom = caller(fn () => face[1].boom())

// Boundary errors allocate an Error iota only in the calling vat, not in the
// object's vat (`[1, 2]`).
const iotaVat = vats.make(flanCode.parse("fn main() => [fn (x) => x, fn () => intrinsics.iota().sequence]")).init()
const before = [iotaVat[1](), intrinsics.iota().sequence]
unused const boundaryErr = try { => iotaVat[0]() } catch (e) { => e }
const after = [iotaVat[1](), intrinsics.iota().sequence]
const iotaDeltasOk = ((after[0] - before[0]) == 1) && ((after[1] - before[1]) == 2)

=> [
  // Local direct `op instanceof from` has no built-in frame; `instanceof` has `infix instanceof`.
  localOp.length == 3 && !((localOp[0][@builtIn]?) ?? false),
  localInfix[0][@builtIn]? == true && localInfix[0][@name] == @"infix instanceof",
  // Forwarder boundary errors carry the caller's stack with non-empty call span.
  fwdMissing.length == 3 && !((fwdMissing[0][@builtIn]?) ?? false) && hasStart(fwdMissing[0]) && fwdMissing[1][@name] == @caller,
  fwdInfix.length == 4 && fwdInfix[0][@builtIn]? == true && fwdInfix[0][@name] == @"infix instanceof" && hasStart(fwdInfix[1]) && fwdInfix[2][@name] == @caller,
  fwdIntrinsicsInfix.length == 4 && fwdIntrinsicsInfix[0][@builtIn]? == true && fwdIntrinsicsInfix[0][@name] == @"infix instanceof" && hasStart(fwdIntrinsicsInfix[1]) && fwdIntrinsicsInfix[2][@name] == @caller,
  fwdDirectOp.length == 3 && !((fwdDirectOp[0][@builtIn]?) ?? false) && hasStart(fwdDirectOp[0]) && fwdDirectOp[1][@name] == @caller,
  fwdArity.length == 3 && !((fwdArity[0][@builtIn]?) ?? false) && hasStart(fwdArity[0]) && fwdArity[1][@name] == @caller,
  fwdGuard.length == 3 && !((fwdGuard[0][@builtIn]?) ?? false) && hasStart(fwdGuard[0]) && fwdGuard[1][@name] == @caller,
  fwdMapArity.length == 4 && fwdMapArity[0][@builtIn]? == true && fwdMapArity[0][@name] == @map && hasStart(fwdMapArity[1]) && fwdMapArity[2][@name] == @caller,
  fwdMapGuard.length == 4 && fwdMapGuard[0][@builtIn]? == true && fwdMapGuard[0][@name] == @map && hasStart(fwdMapGuard[1]) && fwdMapGuard[2][@name] == @caller,
  // Built-in method on target object behind forwarder: built-in frame then caller's stack with call span.
  fwdBreaker.length == 4 && fwdBreaker[0][@builtIn]? == true && fwdBreaker[0][@name] == @break && hasStart(fwdBreaker[1]) && fwdBreaker[2][@name] == @caller,
  // Error raised inside callee Flan code keeps callee's stack with none of the caller's frames.
  fwdBoom.length == 1 && fwdBoom[0][@name] == @boom && fwdBoom[0][@span][@path] == "kid",
  iotaDeltasOk
]
"#;
        let val = session
            .eval(src, None, ParseMode::Program)
            .expect("eval")
            .expect("non-void");
        let rendered = session
            .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
            .expect("stringify");
        assert_eq!(
            rendered,
            "[true,true,true,true,true,true,true,true,true,true,true,true,true]"
        );
    }

    #[test]
    fn outermost_desugaring_call_ends_stack_in_main_and_top_level() {
        let compile_and_get_init =
            |src: &str, mode: ParseMode, heap: &mut SessionHeap, vats: &mut VatTable| {
                let prelude_scope = prelude_scope_bindings(&[]);
                let empty_scope = HashMap::new();
                let surface = parse_program(
                    src,
                    Some(&"p.flan".into()),
                    mode,
                    &prelude_scope,
                    &empty_scope,
                )
                .expect("parse");
                let core_program = lower_program(
                    &surface,
                    &[],
                    if mode == ParseMode::TopLevel {
                        Some(None)
                    } else {
                        None
                    },
                );
                check_core_program(
                    &core_program,
                    src,
                    Some(&"p.flan".into()),
                    CoreCheckOptions::default(),
                    &prelude_scope,
                    &empty_scope,
                    &empty_scope,
                )
                .expect("check");
                let vat_prog = vat_program_of(core_program).expect("vat_program_of");
                let plan = IotaPlan::for_desugaring(&vat_prog);
                let mut prelude_vals = HashMap::new();
                for &cls in BuiltinClass::PRELUDE {
                    prelude_vals.insert(
                        FlanStringAtom::from(cls.name()),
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
                    Arc::new(SourceEntry {
                        path: Some("p.flan".into()),
                        text: Some(LineLocator::of_owned(src.to_string())),
                    }),
                    &env,
                );
                Vm::run_root(
                    code,
                    heap,
                    vats,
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
                .expect("init fn")
            };

        let run_driver = |driver_src: &str,
                          grants: HashMap<FlanStringAtom, RuntimeValue>,
                          heap: &mut SessionHeap,
                          vats: &mut VatTable| {
            let prelude_scope = prelude_scope_bindings(&[]);
            let grant_scope: HashMap<FlanStringAtom, flan_parse::BindingInfo> = grants
                .keys()
                .map(|k| {
                    (
                        k.clone(),
                        flan_parse::BindingInfo {
                            kind: flan_parse::BindingKind::Prelude,
                        },
                    )
                })
                .collect();
            let surface = parse_program(
                driver_src,
                Some(&"driver.flan".into()),
                ParseMode::Program,
                &prelude_scope,
                &grant_scope,
            )
            .expect("parse driver");
            let core_program = lower_program(&surface, &[], None);
            let empty_top = HashMap::new();
            let empty_vals = HashMap::new();
            let env = CompileEnv {
                imports: &empty_vals,
                prelude: &empty_vals,
                grants: &grants,
                top_level: &empty_top,
                auto_last_value: false,
                last_value: None,
                is_repl: false,
                top_block_depth: 0,
                module_iota_source: None,
                module_exports: None,
                iota_plan: None,
            };
            let code = compile_core_program(
                &core_program,
                Arc::new(SourceEntry {
                    path: Some("driver.flan".into()),
                    text: Some(LineLocator::of_owned(driver_src.to_string())),
                }),
                &env,
            );
            Vm::run_root(
                code,
                heap,
                vats,
                VatId::ROOT,
                false,
                &empty_top,
                &None,
                &[],
                None,
                None,
            )
            .expect("eval driver")
            .value
            .expect("driver value")
        };

        let (mut heap, mut vats) = make_heap_and_vats();

        // 1. `fn main`: stack captured inside `helper` called from `main` ends
        //    at `main`, omitting both the desugared `init` frame and `driver`.
        let main_init = compile_and_get_init(
            "fn helper() { throw #my.e@1 {} }\nfn main() => try { helper() } catch (e) { => e.stack.map(fn (unused i, f) => f[@name] ?? \"<none>\") }",
            ParseMode::Program,
            &mut heap,
            &mut vats,
        );
        let mut g1 = HashMap::new();
        g1.insert(FlanStringAtom::from("initFn"), main_init);
        let main_val = run_driver(
            "fn outer() => initFn()\n=> outer()",
            g1,
            &mut heap,
            &mut vats,
        );
        let RuntimeValue::Data(ref main_data) = main_val else {
            panic!("expected Data array, got {main_val:?}");
        };
        assert_eq!(
            flan_fval1::stringify_fval1(main_data, flan_fval1::Layout::Compact, false)
                .expect("stringify"),
            "[@helper,@main]"
        );

        // 2. `@topLevel`: stack captured inside `helper` called from the
        //    top-level body ends at the anonymous body, omitting `VatFace.run`
        //    and `outer`.
        let top_init_throw = compile_and_get_init(
            "fn helper() { throw #my.e@1 {} }; helper()",
            ParseMode::TopLevel,
            &mut heap,
            &mut vats,
        );
        let out_stream = RuntimeValue::OutputStream(OutputStreamHandle::with_stream_writer_in_vat(
            50,
            VatId::ROOT,
            "stdout",
            IoStreamWriter::boxed(Box::new(Vec::new())),
            false,
            None,
        ));
        let mut g2 = HashMap::new();
        g2.insert(FlanStringAtom::from("initFn"), top_init_throw);
        g2.insert(FlanStringAtom::from("out"), out_stream);
        g2.insert(
            FlanStringAtom::from("fmt"),
            RuntimeValue::DataFormat(crate::DataFormatKind::Fval1),
        );
        let top_val = run_driver(
            "fn outer() { const face = initFn(resultFile: out, format: fmt); return try { face.run() } catch (e) { => e.stack.map(fn (unused i, f) => f[@name] ?? \"<none>\") } }\n=> outer()",
            g2,
            &mut heap,
            &mut vats,
        );
        let RuntimeValue::Data(ref top_data) = top_val else {
            panic!("expected Data array, got {top_val:?}");
        };
        assert_eq!(
            flan_fval1::stringify_fval1(top_data, flan_fval1::Layout::Compact, false)
                .expect("stringify"),
            r#"[@helper,"<none>"]"#
        );
    }

    #[test]
    fn vats_make_loading_system_module_preserves_caller_gc_roots() {
        let src = r#"
import { flanCode } from core:dataFormats
const p = flanCode.parse("import { parse } from core:options\n=> parse")
fn go(n) {
  const mine = fn () => n
  vats.make(p)
  return mine()
}
let i = 0
while (i < 200 && go(i) == i) { i += 1 }
=> i
"#;
        for mode in [TestGcMode::Normal, TestGcMode::ForceEveryAlloc] {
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
            let rendered = session
                .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
                .expect("stringify");
            assert_eq!(rendered, "200", "failed under {mode:?}");
        }
    }

    #[test]
    fn what_a_made_vat_has_is_kept_until_it_is_initialized() {
        // Nothing else holds what crossed into the vat, or its arguments as its program
        // is evaluated.
        let src = r#"
import { flanCode } from core:dataFormats
const p = flanCode.parse("import { parse } from core:options\nfn main(a, :b) => [f(), a(), b(), parse.class.name]")
const giver = vats.make(flanCode.parse("=> fn (n) => fn () => [n]")).init()
fn pad(n) { let i = 0; while (i < n) { i = (fn (x) => x + 1)(i) } }
fn made(n) => vats.make(p, grant: { f: giver(n) })
let i = 0
let bad = 0
while (i < 10) {
  const all = [made(i), made(i + 1)]
  pad(50)
  const r = all[1].init(giver(i + 2), b: giver(i + 3))
  if (r != [[i + 1], [i + 2], [i + 3], @Function]) { bad += 1 }
  i += 1
}
=> bad
"#;
        for mode in [TestGcMode::Normal, TestGcMode::ForceEveryAlloc] {
            let sink = || Box::new(Vec::new());
            let mut session =
                crate::Session::with_streams(sink(), false, None, sink(), false, None);
            session.set_gc_mode_for_test(mode);
            let val = session.eval(src, None, ParseMode::Program);
            let val = val.expect("eval").expect("non-void");
            let text = session
                .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
                .expect("stringify");
            assert_eq!(text, "0", "failed under {mode:?}");
        }
    }

    #[test]
    fn what_a_vats_modules_make_is_kept_as_it_is_initialized() {
        // The modules collect as they're evaluated, when nothing else holds the vat's grant,
        // its arguments, or what an earlier module exports.
        let src = r#"
import { flanCode } from core:dataFormats
const pad = "fn pad(n) { let i = 0; while (i < n) { i = (fn (x) => x + 1)(i) } }; pad(50); "
const p = flanCode.parse("import { x } from module:a; import { y } from module:b; import { parse } from core:options\nfn main(a) => [f(), a(), x(), y(), parse.class.name]")
const ma = flanCode.parse(`${pad}const one = [1]; export const x = fn () => one`, form: @module)
const mb = flanCode.parse(`import { x } from module:a; ${pad}export const y = fn () => [x()]`, form: @module)
const giver = vats.make(flanCode.parse("=> fn (n) => fn () => [n]")).init()
let i = 0
let bad = 0
while (i < 5) {
  const v = vats.make(grant: { f: giver(i) })
  const loader = v.loader
  loader.addProgram(p)
  loader.addName("a", @file)
  loader.addModule("a", ma)
  loader.addName("b", @file)
  loader.addModule("b", mb)
  if (v.init(giver(i + 1)) != [[i], [i + 1], [1], [[1]], @Function]) { bad += 1 }
  i += 1
}
=> bad
"#;
        for mode in [TestGcMode::Normal, TestGcMode::ForceEveryAlloc] {
            let sink = || Box::new(Vec::new());
            let mut session =
                crate::Session::with_streams(sink(), false, None, sink(), false, None);
            session.set_gc_mode_for_test(mode);
            let val = session.eval(src, None, ParseMode::Program);
            let val = val
                .map_err(|e| session.format_error(&e, Some(src), None))
                .expect("eval")
                .expect("non-void");
            let text = session
                .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
                .expect("stringify");
            assert_eq!(text, "0", "failed under {mode:?}");
        }
    }

    #[test]
    fn a_loader_keeps_what_is_known_of_a_vat_which_ended() {
        // Its maker has reaped the vat, and nothing else holds that.
        let src = r#"
import { flanCode } from core:dataFormats
fn pad(n) { let i = 0; while (i < n) { i = (fn (x) => x + 1)(i) } }
fn loaderOf() {
  const maker = vats.make(flanCode.parse("vats.make(p)"), grant: { :vats, p: flanCode.parse("intrinsics.exit.break(3)") })
  maker.init()
  const v = maker.children[0]
  try { v.init() } catch { }
  maker.reap(v)
  return v.loader
}
const loader = loaderOf()
pad(100)
=> try { => loader.addName("a", @file) } catch (e) { => e.cause.problem }
"#;
        for mode in [TestGcMode::Normal, TestGcMode::ForceEveryAlloc] {
            let sink = || Box::new(Vec::new());
            let mut session =
                crate::Session::with_streams(sink(), false, None, sink(), false, None);
            session.set_gc_mode_for_test(mode);
            let val = session.eval(src, None, ParseMode::Program);
            let val = val
                .map_err(|e| session.format_error(&e, Some(src), None))
                .expect("eval")
                .expect("non-void");
            let text = session
                .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
                .expect("stringify");
            assert_eq!(
                text, "#core.problem.Exited@1{status:3}",
                "failed under {mode:?}"
            );
        }
    }

    #[test]
    fn vat_children_cache_traced_as_gc_root() {
        let src = r#"
import { flanCode } from core:dataFormats
fn pad(n) { let i = 0; while (i < n) { i = (fn (x) => x + 1)(i) } }
const seqOf = vats.make(flanCode.parse("fn main() => fn (s) => s.iota.sequence")).init()
const v = vats.make(flanCode.parse("=> vats.make(p)"), grant: { :vats, p: flanCode.parse("=> 1") })
v.init()
const a = seqOf(v.children[0])
pad(200)
const b = seqOf(v.children[0])
=> [a, b]
"#;
        for mode in [
            TestGcMode::Disabled,
            TestGcMode::Normal,
            TestGcMode::ForceEveryAlloc,
        ] {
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
            let rendered = session
                .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
                .expect("stringify");
            assert_eq!(rendered, "[4,4]", "failed under {mode:?}");
        }
    }

    #[test]
    fn reaped_vats_freed_by_gc_while_held_handles_keep_end_reason() {
        let (mut heap, mut vats) = make_heap_and_vats();

        // Create, end, and reap 50 child vats without holding handles; GC must
        // reclaim every single one from `VatTable`.
        let root_vh = VatsHandle::new_in_vat(9, VatId::ROOT, false);
        vats.root_mut().vats_handle = Some(root_vh.clone());
        for _ in 0..50 {
            let cid = vats.peek_next_vat_id();
            let exit = heap.alloc_exit_breaker(1, cid);
            vats.create_child(exit.id, false);
            root_vh.push_child(cid);
            vats.end_vat(
                cid,
                VatEnding::new(Problem::EndedByController {}, Vec::new()),
            );
            vats.root().reap_child(cid);
        }
        assert_eq!(vats.vat_count(), 51);
        heap.collect_garbage_with_vats(&mut vats, |_| {});
        assert_eq!(
            vats.vat_count(),
            1,
            "unreachable reaped vats must be swept from VatTable"
        );

        // Now create a vat whose `VatObjHandle` AND a `Forwarder` are still
        // held after reaping: GC must keep its VatState alive so `.endReason`
        // and `VatEnded` cause remain intact, then sweep it once both handles
        // are dropped.
        let kept_id = vats.peek_next_vat_id();
        let exit = heap.alloc_exit_breaker(1, kept_id);
        vats.create_child(exit.id, false);
        root_vh.push_child(kept_id);
        vats.end_vat(
            kept_id,
            VatEnding::new(
                Problem::Exited {
                    status: num_bigint::BigInt::from(7),
                },
                Vec::new(),
            ),
        );
        vats.root().reap_child(kept_id);
        let held_vat = RuntimeValue::Vat(VatObjHandle::new(10, VatId::ROOT, kept_id));
        let held_fwd = RuntimeValue::Forwarder(ForwarderHandle::new(
            11,
            99,
            VatId::ROOT,
            None,
            kept_id,
            None,
        ));

        // Root only `held_vat`: kept_id survives GC with its Exited(7) endReason.
        heap.collect_garbage_with_vats(&mut vats, |m| {
            m.mark_value(&held_vat);
        });
        assert_eq!(vats.vat_count(), 2);
        assert_eq!(
            vats.get(kept_id)
                .and_then(|v| v.ending.as_ref())
                .map(|e| e.end_reason().tag().as_ascii()),
            Some(Some("core.problem.Exited@1"))
        );

        // Root only `held_fwd`: kept_id still survives GC so calling `held_fwd`
        // still reports Exited(7).
        heap.collect_garbage_with_vats(&mut vats, |m| {
            m.mark_value(&held_fwd);
        });
        assert_eq!(vats.vat_count(), 2);

        // Root neither: kept_id is swept cleanly.
        heap.collect_garbage_with_vats(&mut vats, |_| {});
        assert_eq!(vats.vat_count(), 1);
    }

    #[test]
    fn unwinding_error_keeps_crossing_identity_across_gc_in_finally() {
        for (mode, iters) in [
            (TestGcMode::Disabled, 5_000),
            (TestGcMode::Normal, 5_000),
            (TestGcMode::ForceEveryAlloc, 200),
        ] {
            let src = format!(
                r#"
import {{ flanCode }} from core:dataFormats
const child = vats.make(flanCode.parse("fn main() => fn (g) {{ try {{ g() }} finally {{ let i = 0; while (i < {iters}) {{ i = (fn (x) => x + 1)(i) }} }} }}")).init()
const before = intrinsics.iota().sequence
=> try {{
  child(fn () {{ throw #my.e@1 {{}} }})
}} catch (e) {{
  => [e.iota.sequence - before, intrinsics.iota().sequence - before]
}}
"#
            );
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
                .eval(&src, None, ParseMode::Program)
                .expect("eval")
                .expect("non-void");
            let rendered = session
                .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
                .expect("stringify");
            assert_eq!(
                rendered, "[2,3]",
                "unwinding error identity differed under {mode:?}"
            );
        }
    }

    #[test]
    fn forwarder_format_reader_gc_roots_stream_marks_and_identities_under_forced_gc() {
        let src = r#"
import { flanCode } from core:dataFormats

const srcObj = vats.make(flanCode.parse("""
class Mark {
  let released = 0
  public rewind() {}
  public release() { released += 1 }
}

class Source {
  let chunks = [#0x[313020], #0x[3230]]
  let marks = []
  public "get location"() => { byte: 0, line: 1, column: 1 }
  public mark() {
    let i = 0
    while (i < 30) { i = (fn (x) => x + 1)(i) }
    const m = new Mark()
    marks = [...marks, m]
    return m
  }
  public readSome(unused max) {
    let i = 0
    while (i < 30) { i = (fn (x) => x + 1)(i) }
    if (chunks.length == 0) { return }
    const next = chunks[0]
    chunks = chunks[1..]
    return next
  }
  public readBytes(n) => (n == 2) ? #0x[3130] : #0x[3230]
  public markCount() => marks.length
}
=> new Source()
""")).init()

const child = vats.make(flanCode.parse("""
  import { fval1 } from core:dataFormats
  fn main() => fn (src) {
    let s = src
    const r = fval1.reader(s)
    // Drop the direct reference to `s`; only `r` keeps the Forwarder alive.
    s = 0
    let i = 0
    while (i < 60) { i = (fn (x) => x + 1)(i) }
    const a = r.read()
    const b = r.read()
    const c = r.read() ?? @eof
    return [a, b, c, intrinsics.iota().sequence]
  }
""")).init()

const res = child(srcObj)
=> [res, srcObj.markCount(), intrinsics.iota().sequence]
"#;
        let mut results = Vec::new();
        for mode in [
            TestGcMode::Disabled,
            TestGcMode::Normal,
            TestGcMode::ForceEveryAlloc,
        ] {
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
            let rendered = session
                .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
                .expect("stringify");
            results.push((mode, rendered));
        }
        assert_eq!(
            results[0].1, results[1].1,
            "Disabled vs Normal differed: {:?}",
            results
        );
        assert_eq!(
            results[0].1, results[2].1,
            "Disabled vs ForceEveryAlloc differed: {:?}",
            results
        );
        assert!(
            results[0].1.starts_with("[[10,20,@eof,"),
            "unexpected result: {}",
            results[0].1
        );
    }

    #[test]
    fn forwarder_stream_cleanup_and_location_fallback() {
        let src = r#"
import { flanCode } from core:dataFormats

const owner = vats.make(flanCode.parse("""
let log = []
class ThrowMark {
  public release() {
    log = [...log, @releaseThrow]
    throw #app.ReleaseErr@1 {}
  }
}
class ThrowSource {
  public "get location"() => { byte: 0, line: 1, column: 1 }
  public mark() => new ThrowMark()
  public readSome(unused n) {
    log = [...log, @readThrow]
    throw #app.ReadErr@1 {}
  }
}
class NoLoc {
  let done = false
  public readSome(unused n) {
    if (done) { return }
    done = true
    return #0x[3432]
  }
}
class BadLoc {
  public "get location"() => [][@x]
  public readSome(unused n) => ?void
}
=> {
  badLoc:      new BadLoc(),
  log:         fn () => log,
  noLoc:       fn () => new NoLoc(),
  throwSource: new ThrowSource()
}
""")).init()

const child = vats.make(flanCode.parse("""
  import { fval1 } from core:dataFormats
  fn main() => {
    whole: fn (s) => try { => fval1.readToEnd(s) } catch (e) { => e.problem.tag },
    series: fn (s) => try { => fval1.reader(s).read() } catch (e) { => e.problem.tag }
  }
""")).init()

=> [
  child[@series](owner[@throwSource]),
  child[@whole](owner[@noLoc]()),
  child[@series](owner[@noLoc]()),
  child[@whole](owner[@badLoc]),
  owner[@log]()
]
"#;
        let mut session = crate::Session::with_streams(
            Box::new(Vec::new()),
            false,
            None,
            Box::new(Vec::new()),
            false,
            None,
        );
        let val = session
            .eval(src, None, ParseMode::Program)
            .expect("eval")
            .expect("non-void");
        let rendered = session
            .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
            .expect("stringify");
        assert_eq!(
            rendered,
            "[@app.ReadErr@1,42,@core.problem.ObjectLacksMethod@1,@core.problem.IndexNotInt@1,[@readThrow,@releaseThrow]]"
        );
    }

    #[test]
    fn passed_on_errors_locate_at_caller_and_keep_callee_program_stacks() {
        let src = r#"
import { flanCode } from core:dataFormats

const tProg = flanCode.parse("""
  import { flanCode } from core:dataFormats
  import { arrayOf } from core:guards
  import { parse } from core:options

  fn vatOf(text) => vats.make(flanCode.parse(text))

  const deadEndVat = vatOf("=> fn () => 1")
  const deadEnd = deadEndVat.init()
  deadEndVat.end()

  const failedVat = vatOf("=> [1][@x]")
  try { failedVat.init() } catch {}

  const doneVat = vatOf("=> 1")
  doneVat.init()

  fn main() {
    fn fromProgramCall() => deadEnd(1)
    fn fromProgramParse() => parse(5, [])
    fn fromProgramInit() => failedVat.init()
    fn iotaSeq() => intrinsics.iota().sequence
    return {
      :deadEnd,
      :failedVat,
      :doneVat,
      :parse,
      guard: arrayOf(Int),
      noAssert: fn (x) => x,
      :fromProgramCall,
      :fromProgramParse,
      :fromProgramInit,
      :iotaSeq
    }
  }
""", path: "t.flan")
const t = vats.make(tProg, grant: { :vats }).init()

const kProg = flanCode.parse("""
  fn frameSummary(e) => e.stack.map(fn (-, f) =>
    f[@builtIn]? ? `*${(f[@name] ?? @"-").string}` : `${(f[@name] ?? @"-").string}@${f[@span][@path] ?? "none"}`)
  fn cap(f) => try { f(); => [@none] } catch (e) { => [e.problem.tag, frameSummary(e)] }
  fn main() {
    const deadEnd = t[@deadEnd]
    const guard = t[@guard]
    const noAssert = t[@noAssert]
    const failedVat = t[@failedVat]
    const doneVat = t[@doneVat]
    const parseFn = t[@parse]
    const fromProgramCall = t[@fromProgramCall]
    const fromProgramParse = t[@fromProgramParse]
    const fromProgramInit = t[@fromProgramInit]
    const iotaSeq = t[@iotaSeq]
    fn kCall() => deadEnd(1)
    fn kGet() => deadEnd.nope
    fn kInst() => 1 instanceof deadEnd
    fn kAs() => 1 as deadEnd
    fn kMap() => [1].map(deadEnd)
    fn kOp() => deadEnd + 1
    fn kNew() => new (deadEnd)(1)
    fn kGuardDead() => (fn (x :: deadEnd) => x)(1)
    fn kGuardRefuse() => (fn (x :: guard) => x)(1)
    fn kGuardMissing() => (fn (x :: noAssert) => x)(1)
    fn kInitEnded() => failedVat.init()
    fn kInitAlready() => doneVat.init()
    fn kParse() => parseFn(5, [])
    fn kProgCall() => fromProgramCall()
    fn kProgParse() => fromProgramParse()
    fn kProgInit() => fromProgramInit()
    return fn () {
      const tBefore = iotaSeq()
      const kBefore = intrinsics.iota().sequence
      try { kCall() } catch (unused e) {}
      const kAfterCall = intrinsics.iota().sequence - kBefore
      const tAfterCall = iotaSeq() - tBefore
      return {
        cCall: cap(kCall),
        :kAfterCall,
        :tAfterCall,
        cGet: cap(kGet),
        cInst: cap(kInst),
        cAs: cap(kAs),
        cMap: cap(kMap),
        cOp: cap(kOp),
        cNew: cap(kNew),
        cGuardDead: cap(kGuardDead),
        cGuardRefuse: cap(kGuardRefuse),
        cGuardMissing: cap(kGuardMissing),
        cInitEnded: cap(kInitEnded),
        cInitAlready: cap(kInitAlready),
        cParse: cap(kParse),
        cProgCall: cap(kProgCall),
        cProgParse: cap(kProgParse),
        cProgInit: cap(kProgInit)
      }
    }
  }
""", path: "k.flan")
const run = vats.make(kProg, grant: { :t }).init()
const res = run()
// Check only the leading built-in + first user frame of each result.
fn head(r) {
  const frames = r[1]
  let out = [r[0]]
  let i = 0
  while (i < frames.length) {
    out = [...out, frames[i]]
    if (frames[i][0] != #char("*")) { break }
    i += 1
  }
  return out
}
=> {
  kAfterCall: res[@kAfterCall],
  tAfterCall: res[@tAfterCall],
  cCall: head(res[@cCall]),
  cGet: head(res[@cGet]),
  cInst: head(res[@cInst]),
  cAs: head(res[@cAs]),
  cMap: head(res[@cMap]),
  cOp: head(res[@cOp]),
  cNew: head(res[@cNew]),
  cGuardDead: head(res[@cGuardDead]),
  cGuardRefuse: head(res[@cGuardRefuse]),
  cGuardMissing: head(res[@cGuardMissing]),
  cInitEnded: head(res[@cInitEnded]),
  cInitAlready: head(res[@cInitAlready]),
  cParseLast: [res[@cParse][0], res[@cParse][1][res[@cParse][1].length - 4], res[@cParse][1][res[@cParse][1].length - 3]],
  cProgCall: head(res[@cProgCall]),
  cProgParse: [res[@cProgParse][0], res[@cProgParse][1][res[@cProgParse][1].length - 1]],
  cProgInit: head(res[@cProgInit])
}
"#;
        let mut session = crate::Session::with_streams(
            Box::new(Vec::new()),
            false,
            None,
            Box::new(Vec::new()),
            false,
            None,
        );
        let val = session
            .eval(src, None, ParseMode::Program)
            .expect("eval")
            .expect("non-void");
        let rendered = session
            .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
            .expect("stringify");
        assert_eq!(
            rendered,
            concat!(
                "{",
                "cAs:[@core.problem.VatEnded@1,\"*infix as\",\"kAs@k.flan\"],",
                "cCall:[@core.problem.VatEnded@1,\"*op ()\",\"kCall@k.flan\"],",
                "cGet:[@core.problem.VatEnded@1,\"*get nope\",\"kGet@k.flan\"],",
                "cGuardDead:[@core.problem.VatEnded@1,\"kGuardDead@k.flan\"],",
                "cGuardMissing:[@core.problem.ObjectLacksMethod@1,\"kGuardMissing@k.flan\"],",
                "cGuardRefuse:[@core.problem.NotAccepted@1,\"kGuardRefuse@k.flan\"],",
                "cInitAlready:[@core.problem.VatAlreadyInitialized@1,\"*init\",\"kInitAlready@k.flan\"],",
                "cInitEnded:[@core.problem.VatEnded@1,\"*init\",\"kInitEnded@k.flan\"],",
                "cInst:[@core.problem.VatEnded@1,\"*infix instanceof\",\"kInst@k.flan\"],",
                "cMap:[@core.problem.VatEnded@1,\"*map\",\"kMap@k.flan\"],",
                "cNew:[@core.problem.VatEnded@1,\"*op new\",\"kNew@k.flan\"],",
                "cOp:[@core.problem.VatEnded@1,\"*infix +\",\"kOp@k.flan\"],",
                "cParseLast:[@core.problem.ArgNotWellFormed@1,\"*parse\",\"kParse@k.flan\"],",
                "cProgCall:[@core.problem.VatEnded@1,\"*op ()\",\"fromProgramCall@t.flan\"],",
                "cProgInit:[@core.problem.VatEnded@1,\"*init\",\"fromProgramInit@t.flan\"],",
                "cProgParse:[@core.problem.ArgNotWellFormed@1,\"fromProgramParse@t.flan\"],",
                "kAfterCall:3,",
                "tAfterCall:1",
                "}"
            )
        );
    }

    #[test]
    fn forwarder_stream_nested_reads_bounded() {
        let run = || {
            // Each stream's `readSome` reads the next one, of another vat, before it
            // yields any bytes, or after a first chunk (`isLate`). Both must hit
            // `MAX_FORWARDER_READ_DEPTH` cleanly before overflowing a 1 MiB
            // native stack or WASI stack.
            let src = r#"
import { flanCode, fval1 } from core:dataFormats

const program = flanCode.parse("""
  import { fval1 } from core:dataFormats

  class Mark {
    public rewind() {}
    public release() {}
  }

  class Link {
    let step = 0
    public "get location"() => { byte: 0, line: 1, column: 1 }
    public mark() => new Mark()
    public readSome(-) {
      step += 1
      if (isLate && (step == 1)) { return #0x[5b] }
      if (next instanceof Object) { fval1.reader(next).read() }
      return isLate ? #0x[5d] : #0x[5b5d]
    }
  }

  => new Link()
""")

// Reads through a number of streams, each of which reads the next.
fn readThrough(count, isLate) {
  let next = @none
  let i    = 0
  while (i < count) {
    next = vats.make(program, grant: { :isLate, :next }).init()
    i += 1
  }
  return try { => fval1.reader(next).read() } catch (e) {
    => [e.problem.tag, e.cause.problem.tag]
  }
}

=> [
  readThrough(24, false), readThrough(25, false),
  readThrough(24, true), readThrough(25, true)
]
"#;
            let mut session = crate::Session::with_streams(
                Box::new(Vec::new()),
                false,
                None,
                Box::new(Vec::new()),
                false,
                None,
            );
            let val = session
                .eval(src, None, ParseMode::Program)
                .expect("eval")
                .expect("non-void");
            let rendered = session
                .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
                .expect("stringify");
            assert_eq!(
                rendered,
                "[[],[@core.problem.VatEnded@1,@core.problem.EngineFailure@1],[],[@core.problem.VatEnded@1,@core.problem.EngineFailure@1]]"
            );
        };
        #[cfg(target_arch = "wasm32")]
        run();
        #[cfg(not(target_arch = "wasm32"))]
        {
            let handle = crate::stack::spawn_evaluator(run).expect("spawn 1MiB thread");
            handle
                .join()
                .expect("1MiB thread completed without stack overflow");
        }
    }

    #[test]
    fn unreaped_ended_vats_grow_gc_threshold_geometrically() {
        let src = r#"
import { flanCode } from core:dataFormats
const p = flanCode.parse("=> 1")
let i = 0
while (i < 10000) {
  vats.make(p).end()
  i += 1
}
=> i
"#;
        let mut session = crate::Session::with_streams(
            Box::new(Vec::new()),
            false,
            None,
            Box::new(Vec::new()),
            false,
            None,
        );
        let val = session
            .eval(src, None, ParseMode::Program)
            .expect("eval")
            .expect("non-void");
        let rendered = session
            .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
            .expect("stringify");
        assert_eq!(rendered, "10000");
        // With retained vats counted toward `gc_threshold`, 10,000 unreaped
        // ended vats trigger O(log N) collections instead of O(N) collections.
        let gc_count = session.gc_count_for_test();
        assert!(
            gc_count <= 10,
            "expected O(log N) collections for 10,000 unreaped ended vats, got {gc_count}"
        );
    }

    #[test]
    fn vats_make_grant_marked_while_loading_system_module() {
        let src = r#"
import { flanCode } from core:dataFormats
const p = flanCode.parse("import { parse } from core:options\nfn main() => [f(), o.x(), parse.class.name]")
const given = vats.make(flanCode.parse("""
  class C { const a; constructor(b) { a = b }; public x() => a }
  => fn (n) => { f: fn () => n, o: new C([n]) }
""")).init()
let i = 0
let bad = 0
while (i < 20) {
  const n = i
  const r = vats.make(p, grant: given(n)).init()
  if (r[0] != n || r[1][0] != n || r[2] != @Function) { bad += 1 }
  i += 1
}
=> bad
"#;
        for mode in [TestGcMode::Normal, TestGcMode::ForceEveryAlloc] {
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
            let rendered = session
                .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
                .expect("stringify");
            assert_eq!(rendered, "0", "failed under {mode:?}");
        }
    }

    #[test]
    fn ended_vat_kept_in_table_while_call_into_it_is_in_progress() {
        // Both a Flan-function call into `c` and a built-in `Guard.accepts`
        // call on a forwarder to `c` (which has no
        // `CallFrame` of `c`) must keep `c` in `VatTable` across
        // GC after `c` is ended by its controller and reaped, while the call is
        // still active, waiting on one into that controller.
        let src = r#"
import { flanCode } from core:dataFormats

// `c` is of `m`, which is of `g`.
const g = vats.make(flanCode.parse("""
  let m = 0
  fn reap() { m.reap(m.children[0]) }

  m = vats.make(mProg, grant: { :reap, :vats })
  => m.init()
"""), grant: {
  mProg: flanCode.parse("""
    let made = 0

    fn pad(n) {
      let k = 0
      while (k < n) { k = (fn (x) => x + 1)(k) }
    }

    fn finish(unused x) {
      made.end()
      made = 0
      reap()
      pad(30)
      return true
    }

    => fn (p, name) {
      made = vats.make(p, grant: { :finish })
      return made.init()[name]
    }
  """),
  :vats
})
const mFace = g.init()

const cFnProg = flanCode.parse("=> { outer: fn () => finish(0) }")
const cGuardProg = flanCode.parse("""
  import guards from core:guards
  => { guard: guards.from(finish) }
""")

fn told(f) => try { f(); => @unexpected } catch (e) {
  => [e.problem.tag, e.cause.problem.tag]
}

=> [
  told(fn () => mFace(cFnProg, @outer)()),
  told(fn () => mFace(cGuardProg, @guard).accepts(1))
]
"#;
        for mode in [TestGcMode::Normal, TestGcMode::ForceEveryAlloc] {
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
            let rendered = session
                .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
                .expect("stringify");
            assert_eq!(
                rendered,
                "[[@core.problem.VatEnded@1,@core.problem.EndedByController@1],[@core.problem.VatEnded@1,@core.problem.EndedByController@1]]",
                "failed under {mode:?}"
            );
        }
    }

    #[test]
    fn call_depth_limits_fall_at_the_same_call_however_calls_come_and_go() {
        on_evaluator_stack(|| {
            const SRC: &str = r##"
import { flanCode, string } from core:dataFormats

const text = flanCode.parse("""
  class Stream {
    const n
    let isDone = false

    constructor(n) {}

    public readSome(-) {
      if (isDone) { return }
      isDone = true
      down(n)
      return #0x[61]
    }
  }

  fn down(n) => (n == 0) ? 0 : 1 + down(n - 1)
  fn fail(n) { if (n == 0) { throw #my.boom@1(null) }; return [fail(n - 1)] }
  fn dive(n, f, arg) => (n == 0) ? f(arg) : 1 + dive(n - 1, f, arg)

  => { :dive, :down, :fail, streamOf: fn (n) => new Stream(n) }
""")
const kid = vats.make(text).init()

fn down(n) => (n == 0) ? 0 : 1 + down(n - 1)
fn fail(n) { if (n == 0) { kid[@fail](21) }; return [fail(n - 1)] }
fn escape(n, b) { if (n == 0) { b.break() }; return [escape(n - 1, b)] }

// Calls and leaves other functions, here and in the other vat, and then goes down.
fn downAfter(n) {
  try { fail(21) } catch { }
  try { kid[@fail](20) } catch { }
  block b { escape(20, breaker b) }
  return down(n)
}

// Goes 451 frames deep in each of 8 more vats, and then on in `kid`.
fn through(n) {
  const link = flanCode.parse("""
    fn dive(n) => (n == 0) ? next(arg) : 1 + dive(n - 1)
    => fn (-) => dive(450)
    """)
  let next = kid[@down]
  [1, 2, 3, 4, 5, 6, 7, 8].forEach(fn (-, -) {
    next = vats.make(link, grant: { arg: n, :next }).init()
  })
  return next(n)
}

const go = fn (what, n) => ({
  down:      fn () => down(n),
  kidDown:   fn () => kid[@down](n),
  downAfter: fn () => downAfter(n),
  through:   fn () => through(n),
  read:      fn () => string.readToEnd(kid[@streamOf](n))
})[what]()
"##;
            // How deep each may go: with the vat's 512 frames, less those of what's around it
            // (for `down`, the program, `go`, and the function in it), and one for `n` of 0.
            for (what, most) in [
                ("down", 508),
                ("kidDown", 511),
                ("downAfter", 507),
                ("read", 510),
                // This one ends at the limit of 4096 frames for all vats
                // together.
                ("through", 475),
            ] {
                for (n, fits) in [(most, true), (most + 1, false)] {
                    let mut session = crate::Session::with_streams(
                        Box::new(Vec::new()),
                        false,
                        None,
                        Box::new(Vec::new()),
                        false,
                        None,
                    );
                    let src = format!("{SRC}\ngo(@{what}, {n})");
                    let res = session.eval(&src, None, ParseMode::Program);
                    match res {
                        Ok(_) => assert!(fits, "{what} to {n} goes past the limit"),
                        Err(err) => {
                            assert!(!fits, "{what} to {n}: {err}");
                            assert!(err.to_string().contains("the stack overflowed"), "{err}");
                        }
                    }
                }
            }
        });
    }

    #[test]
    fn stack_which_a_system_module_overflows_as_a_vat_is_made_is_its_makers() {
        on_evaluator_stack(|| {
            let sink = || Box::new(std::io::sink());
            let mut session =
                crate::Session::with_streams(sink(), false, None, sink(), false, None);
            session.set_module_overrides(HashMap::from([(
                ("core".to_string(), "tty".to_string()),
                "fn endless(n) => endless(n + 1) + 1\nexport const deep = endless(0)\n".to_string(),
            )]));
            let src = r#"
import { flanCode } from core:dataFormats

const maker = vats.make(flanCode.parse("""
  fn main() => fn () {
    try {
      vats.make(flanCode.parse("import { deep } from core:tty; => deep"))
    } catch (unused e) {
      return @caught
    }
  }
"""), grant: { :flanCode, :vats })
const make = maker.init()
const failed = try { => make() } catch (e) { => e.problem }
=> [failed, maker.ended, maker.endReason]
"#;
            let val = session.eval(src, None, ParseMode::Program);
            let val = val.expect("a value").expect("non-void");
            let text = session
                .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
                .unwrap();
            // The maker can't catch it. It ends, and that's what its caller finds.
            assert_eq!(
                text,
                "[#core.problem.VatEnded@1{reason:\"The engine failed: the stack overflowed.\"},\
                 true,#core.problem.EngineFailure@1{kind:@stackOverflow}]"
            );
        });
    }

    #[test]
    fn total_call_depth_limit_4096_enforced_across_vats() {
        // Exercises `MAX_TOTAL_CALL_DEPTH = 4096` cleanly below the per-vat
        // `MAX_CALL_DEPTH = 512` cap across:
        // a chain of vats, each some hundreds of frames deep in a call of the next,
        // the last of which goes past the limit by:
        // 1. A call through a forwarder.
        // 2. Its own recursion (`call_function`).
        // 3. A call of `v.init()` (`init_vat`).
        let handle = spawn_evaluator(|| {
                let src = r#"
import { flanCode } from core:dataFormats

// Each link's call has `depth + 2` frames in its vat before that of the next.
const linkProg = flanCode.parse("""
  fn dive(n) => (n == 0) ? next(0) : 1 + dive(n - 1)
  => fn (-) => dive(depth)
""")

fn chain(leaf) {
  let next = leaf
  let k    = 0
  while (k < 9) {
    next = vats.make(linkProg, grant: { depth: 450, :next }).init()
    k += 1
  }
  return next
}

const leafProg = flanCode.parse("""
  import { flanCode } from core:dataFormats

  const v = vats.make(flanCode.parse("fn main() => 0"))
  const f = vats.make(flanCode.parse("=> fn () => 0")).init()

  fn init(n) => (n == 0) ? v.init() : 1 + init(n - 1)
  fn forward(n) => (n == 0) ? f() : 1 + forward(n - 1)
  fn own(n) => (n == 0) ? 0 : 1 + own(n - 1)

  => fn (-) => { :forward, :init, :own }[what](n)
""")

fn go(what, n) {
  const leaf = vats.make(leafProg, grant: { :n, :vats, :what }).init()
  return try { => chain(leaf)(0) } catch (e) {
    => [e.problem.tag, e.cause.problem.tag]
  }
}

=> [
  go(@forward, 23), go(@forward, 24),
  go(@own, 24), go(@own, 25),
  go(@init, 22), go(@init, 23)
]
"#;
                let mut session = crate::Session::with_streams(
                    Box::new(Vec::new()),
                    false,
                    None,
                    Box::new(Vec::new()),
                    false,
                    None,
                );
                let val = session
                    .eval(src, None, ParseMode::Program)
                    .expect("eval")
                    .expect("non-void");
                let rendered = session
                    .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
                    .expect("stringify");
                assert_eq!(
                    rendered,
                    "[4073,[@core.problem.VatEnded@1,@core.problem.EngineFailure@1],4074,[@core.problem.VatEnded@1,@core.problem.EngineFailure@1],4072,[@core.problem.VatEnded@1,@core.problem.EngineFailure@1]]"
                );
            })
            .expect("spawn thread");
        handle.join().expect("thread completed");
    }

    #[test]
    fn forwarded_guard_assert_accepts_frames_match_js() {
        let src = r#"
import { flanCode } from core:dataFormats
import { arrayOf } from core:guards

class BadArity {
  public accepts() => true
  public assertAccepts(unused x) {}
}

const guards = vats.make(flanCode.parse("""
  import { flanCode } from core:dataFormats
  import { arrayOf } from core:guards

  const deadVat = vats.make(flanCode.parse("fn main() => fn () => 42"))
  const dead = deadVat.init()
  deadVat.end()
  => { arrayOfDead: arrayOf(dead), :dead, ints: arrayOf(Int), noAcc: fn (x) => x }
"""), grant: { :vats }).init()

const K = vats.make(flanCode.parse("""
  import { arrayOf, union, from } from core:guards
  fn names(f) => try { => f() } catch (e) { => e.stack.map(fn (-, x) => x[@name] ?? "-") }
  fn run(g, v) => {
    const_:   names(fn () { const x :: g = v; return x }),
    let_:     names(fn () { let x :: g = v; return x }),
    assign_:  names(fn () { let x :: ?g; x = v; return x }),
    result_:  names(fn () { return (fn () :: g => v)() }),
    arg_:     names(fn () { return (fn (x :: g) => x)(v) }),
    expl_:    names(fn () { return g.assertAccepts(v) }),
    arrArg:   names(fn () { const h = arrayOf(g); return (fn (x :: h) => x)([1]) }),
    arrConst: names(fn () { const h = arrayOf(g); const x :: h = [1]; return x }),
    uniArg:   names(fn () { const h = union(String, g); return (fn (x :: h) => x)(1) }),
    fromArg:  names(fn () { const h = from(g); return (fn (x :: h) => x)(1) })
  }
  fn main() => run
""")).init()

fn sameNames(f) => try { => f() } catch (e) { => e.stack.map(fn (-, x) => x[@name] ?? "-") }
const sameArrBadArity = sameNames(fn () {
  const h = arrayOf(new BadArity())
  return (fn (x :: h) => x)([1])
})

const rRefuse = K(guards[@ints], "a")
const rDead = K(guards[@dead], "a")
const rNoAcc = K(guards[@noAcc], "a")
const rThreeVat = K(guards[@arrayOfDead], [1])

=> [
  // Refusing forwarded guard: implicit checks omit `*assertAccepts`, explicit keeps it.
  rRefuse[@const_],
  rRefuse[@let_],
  rRefuse[@assign_],
  rRefuse[@result_],
  rRefuse[@arg_],
  rRefuse[@expl_],
  // Dead forwarded guard: `const`/`let`/assign/result/expl keep `*assertAccepts`, `arg` omits it.
  rDead[@const_],
  rDead[@let_],
  rDead[@assign_],
  rDead[@result_],
  rDead[@arg_],
  rDead[@expl_],
  // `arrayOf(g)` / `union(String, g)` / `from(g)` with failing forwarder `g`: keeps `*assertAccepts`.
  rNoAcc[@arrArg],
  rNoAcc[@arrConst],
  rNoAcc[@uniArg],
  rDead[@arrArg],
  rDead[@uniArg],
  rDead[@fromArg],
  // 3-vat `arrayOf(dead)`: `const`/explicit keep `*assertAccepts`, `arg` omits it.
  rThreeVat[@const_],
  rThreeVat[@arg_],
  rThreeVat[@expl_],
  // Same-vat `arrayOf(badArity)` still omits `*assertAccepts`.
  sameArrBadArity
]
"#;
        let mut session = crate::Session::with_streams(
            Box::new(Vec::new()),
            false,
            None,
            Box::new(Vec::new()),
            false,
            None,
        );
        let val = session
            .eval(src, None, ParseMode::Program)
            .expect("eval")
            .expect("non-void");
        let rendered = session
            .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
            .expect("stringify");
        let expected = concat!(
            "[",
            // rRefuse
            "[\"-\",@names,@run],",
            "[\"-\",@names,@run],",
            "[\"-\",@names,@run],",
            "[\"-\",\"-\",@names,@run],",
            "[\"-\",@names,@run],",
            "[@assertAccepts,\"-\",@names,@run],",
            // rDead
            "[@assertAccepts,\"-\",@names,@run],",
            "[@assertAccepts,\"-\",@names,@run],",
            "[@assertAccepts,\"-\",@names,@run],",
            "[@assertAccepts,\"-\",\"-\",@names,@run],",
            "[\"-\",@names,@run],",
            "[@assertAccepts,\"-\",@names,@run],",
            // rNoAcc + rDead inside arrayOf/union/from
            "[@assertAccepts,\"-\",@names,@run],",
            "[@assertAccepts,\"-\",@names,@run],",
            "[@assertAccepts,\"-\",@names,@run],",
            "[@assertAccepts,\"-\",@names,@run],",
            "[@assertAccepts,\"-\",@names,@run],",
            "[@assertAccepts,\"-\",@names,@run],",
            // rThreeVat
            "[@assertAccepts,\"-\",@names,@run],",
            "[\"-\",@names,@run],",
            "[@assertAccepts,\"-\",@names,@run],",
            // sameArrBadArity
            "[\"-\",@sameNames,\"-\"]",
            "]"
        );
        assert_eq!(rendered, expected);
    }

    #[test]
    fn forwarder_reader_interrupted_mid_multi_chunk_value_marked_stopped() {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicBool, Ordering};

        let flag = Arc::new(AtomicBool::new(false));
        let flag_reader = Arc::clone(&flag);
        let flag_trigger = Arc::clone(&flag);

        let mut session = crate::Session::with_streams(
            Box::new(Vec::new()),
            false,
            None,
            Box::new(Vec::new()),
            false,
            None,
        );
        session.set_interrupt_source(Some(crate::session::InterruptSource::Shared(flag_reader)));

        // Create a forwarder stream in a child vat that yields chunk 1 (`[1`),
        // then spins until the interrupt fires during chunk 2.
        let setup = r#"
import { flanCode, json } from core:dataFormats
const streamVat = vats.make(flanCode.parse("""
  class M {
    public rewind() {}
    public release() {}
  }
  class SlowStream {
    let n = 0
    public "get location"() => { byte: 0, line: 1, column: 1 }
    public mark() => new M()
    public readSome(unused max) {
      n += 1
      if (n == 1) { return #0x[5b31] }
      let i = 0
      while (true) { i += 1 }
    }
    public readBytes(unused k) => #0x[]
  }
  fn main() => new SlowStream()
"""))
const fwd = streamVat.init()
const r = json.reader(fwd)
"#;
        session
            .eval(setup, None, ParseMode::Repl)
            .expect("setup succeeds");

        // Trigger the interrupt from another thread shortly after `r.read()` starts
        // spinning inside chunk 2 of the multi-chunk JSON value.
        let trigger = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(30));
            flag_trigger.store(true, Ordering::SeqCst);
        });
        let res = session.eval("r.read()", None, ParseMode::Repl);
        trigger.join().expect("trigger joined");
        assert!(
            matches!(res, Err(crate::session::EvalError::Interrupted)),
            "expected Interrupted, got {res:?}"
        );

        // Clear the interrupt flag and read again: the reader must report
        // `StreamReadStopped` ("a read of it was stopped"), NOT `VatEnded`.
        flag.store(false, Ordering::SeqCst);
        let after = session
            .eval(
                r#"
import { messageOf } from core:errors
=> try { r.read(); => "ok" } catch (e) { => [e.problem.tag, messageOf(e)] }
"#,
                None,
                ParseMode::Repl,
            )
            .expect("after eval")
            .expect("non-void");
        let rendered = session
            .stringify_debug_with_state(&after, flan_fval1::Layout::Compact)
            .expect("stringify");
        assert!(
            rendered.contains("@core.problem.StreamReadStopped@1")
                && rendered.contains("a read of it was stopped. Make a new one."),
            "expected StreamReadStopped after Ctrl-C, got {rendered}"
        );
    }

    #[test]
    fn forwarder_stream_detects_preceding_cr_and_grows_piece_sizes() {
        let src = r#"
import { flanCode } from core:dataFormats

const owner = vats.make(flanCode.parse("""
class M {
  public rewind() {}
  public release() {}
}

// Stream starting immediately after a CR (byte 5, line 2, col 1), where the
// first byte is an LF followed by the invalid UTF-8 byte 0xff (or invalid JSON
// `~`). Because the LF completes the preceding CR LF, the line stays 2 and the
// error is at line 2, column 1 (not line 3, column 1).
class AfterCrStream {
  let chunks
  let at = 0
  constructor(cs) { chunks = cs }
  public "get location"() => (at == 0) ? { byte: 5, line: 2, column: 1 } : { byte: 5 + at, line: 2, column: 1 }
  public mark() => new M()
  public readSome(unused max) {
    if (chunks.length == 0) { return }
    const c = chunks[0]
    chunks = chunks[1..]
    at += c.length
    return c
  }
  public readBytes(unused n) => #0x[]
}

// Records every `max` argument passed to `readSome(max)` across 10 chunks.
class PieceStream {
  let left
  let seen = []
  constructor(cs) { left = cs }
  public "get seen"() => seen
  public "get location"() => { byte: 0, line: 1, column: 1 }
  public mark() => new M()
  public readSome(max) {
    seen = [...seen, max]
    if (left.length == 0) { return }
    const c = left[0]
    left = left[1..]
    return c
  }
  public readBytes(unused n) => #0x[]
}

=> { afterCr: fn (cs) => new AfterCrStream(cs), pieces: fn (cs) => new PieceStream(cs) }
""")).init()
const afterCr = owner[@afterCr]

const child = vats.make(flanCode.parse("""
  import { json, string } from core:dataFormats
  import { messageOf } from core:errors
  fn errMsg(f) => try { f(); => "ok" } catch (e) { => messageOf(e) }
  fn main() => {
    wholeJson: fn (s) => errMsg(fn () => json.readToEnd(s)),
    wholeStr:  fn (s) => errMsg(fn () => string.readToEnd(s)),
    seriesJson: fn (s) => errMsg(fn () => json.reader(s).read()),
    sepStr:    fn (s) => errMsg(fn () => string.reader(s, split: @nullSeparated).read()),
    termStr:   fn (s) => errMsg(fn () => string.reader(s, split: @nullTerminated).read()),
    runJson:   fn (s) => json.reader(s).read(),
    runSep:    fn (s) => string.reader(s).read(),
    runTerm:   fn (s) => string.reader(s, split: @newlineTerminated).read()
  }
""")).init()

const wholeJsonErr = child[@wholeJson](afterCr([#0x[0a7e]]))
const wholeStrErr = child[@wholeStr](afterCr([#0x[0aff]]))
const seriesJsonErr = child[@seriesJson](afterCr([#0x[0a7e]]))
const sepStrErr = child[@sepStr](afterCr([#0x[0aff]]))
const termStrErr = child[@termStr](afterCr([#0x[0aff]]))

const jsonChunks = [#0x[5b31], #0x[2c32], #0x[2c33], #0x[2c34], #0x[2c35], #0x[2c36], #0x[2c37], #0x[2c38], #0x[2c39], #0x[5d]]
const seenJson = owner[@pieces](jsonChunks)
child[@runJson](seenJson)
const strChunks = [#0x[61], #0x[62], #0x[63], #0x[64], #0x[65], #0x[66], #0x[67], #0x[68], #0x[69], #0x[0a]]
const seenSep = owner[@pieces](strChunks)
child[@runSep](seenSep)
const seenTerm = owner[@pieces](strChunks)
child[@runTerm](seenTerm)

=> [
  wholeJsonErr,
  wholeStrErr,
  seriesJsonErr,
  sepStrErr,
  termStrErr,
  seenJson.seen,
  seenSep.seen,
  seenTerm.seen
]
"#;
        let mut session = crate::Session::with_streams(
            Box::new(Vec::new()),
            false,
            None,
            Box::new(Vec::new()),
            false,
            None,
        );
        let val = session
            .eval(src, None, ParseMode::Program)
            .expect("eval")
            .expect("non-void");
        let rendered = session
            .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
            .expect("stringify");
        let expected_sizes = "[256,512,1024,2048,4096,8192,16384,32768,65536,65536]";
        assert_eq!(
            rendered,
            format!(
                "[\"AfterCrStream:2:1: Unexpected character: `~`.\",\"AfterCrStream:2:1: Invalid UTF-8 byte sequence at byte 6.\",\"AfterCrStream:2:1: Unexpected character: `~`.\",\"AfterCrStream:2:1: Invalid UTF-8 byte sequence at byte 6.\",\"AfterCrStream:2:1: Invalid UTF-8 byte sequence at byte 6.\",{expected_sizes},{expected_sizes},{expected_sizes}]"
            )
        );
    }

    #[test]
    fn forwarder_stream_releases_marks_early_and_newest_first_on_read_error() {
        let src = r#"
import { flanCode } from core:dataFormats

const owner = vats.make(flanCode.parse("""
let log = []
let marks = 0
class M {
  const n
  constructor(a) { n = a }
  public rewind() { log = [...log, `rewind${n}`] }
  public release() { log = [...log, `release${n}`] }
}
class S {
  let left
  let throwOnEmpty
  constructor(a, t) { left = a; throwOnEmpty = t }
  public "get location"() => { byte: 0, line: 1, column: 1 }
  public mark() { marks += 1; log = [...log, `mark${marks}`]; return new M(marks) }
  public readSome(unused max) {
    if (left.length == 0) {
      if (throwOnEmpty) { throw #boom@1 {} }
      return
    }
    const next = left[0]
    left = left[1..]
    return next
  }
  public readBytes(n) => (n == 1) ? #0x[5d] : #0x[]
}
class NoLoc {
  let done = false
  public readSome(unused max) {
    if (done) { return }
    done = true
    return #0x[3432]
  }
}
class Other {}
class ThrowsObjLacksLoc {
  public "get location"() => (new Other()).location
  public readSome(unused max) => ?void
}
=> {
  log:      fn () => log,
  noLoc:    new NoLoc(),
  stream:   fn (a, t) { marks = 0; log = []; return new S(a, t) },
  throwLoc: new ThrowsObjLacksLoc()
}
""")).init()
const stream = owner[@stream]
const log    = owner[@log]

const child = vats.make(flanCode.parse("""
  import { json, fval1 } from core:dataFormats
  fn main() => {
    read: fn (s) => try { => json.reader(s).read() } catch { => @err },
    wholeIota: fn (s) {
      const a = intrinsics.iota().sequence
      const v = fval1.readToEnd(s)
      const b = intrinsics.iota().sequence
      return [v, b - a]
    },
    wholeErr: fn (s) => try { => fval1.readToEnd(s) } catch (e) { => e.problem.tag }
  }
""")).init()

// 1. Early rolling mark release (`given/marks.flan`).
const v1 = child[@read](stream([#0x[5b31], #0x[2c32], #0x[2c33], #0x[5d5d]], false))
const log1 = log()

// 2. `readSome` throws on chunk 3: newest mark (`mark3`) released first.
const v2 = child[@read](stream([#0x[5b31], #0x[2c32]], true))
const log2 = log()

// 3. Syntax error on chunk 3: remaining marks released in order (`release2`, `release3`).
const v3 = child[@read](stream([#0x[5b31], #0x[2c32], #0x[2c7d]], false))
const log3 = log()

// 4. `get location` fallback consumes no caller iota, and does not swallow
//    `ObjectLacksMethod` thrown inside a user `get location` getter.
const noLocRes = child[@wholeIota](owner[@noLoc])
const userThrowRes = child[@wholeErr](owner[@throwLoc])

=> [v1, log1, v2, log2, v3, log3, noLocRes, userThrowRes]
"#;
        let mut session = crate::Session::with_streams(
            Box::new(Vec::new()),
            false,
            None,
            Box::new(Vec::new()),
            false,
            None,
        );
        let val = session
            .eval(src, None, ParseMode::Program)
            .expect("eval")
            .expect("non-void");
        let rendered = session
            .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
            .expect("stringify");
        assert_eq!(
            rendered,
            "[[1.0,2.0,3.0],[\"mark1\",\"mark2\",\"release1\",\"mark3\",\"release2\",\"mark4\",\"rewind4\",\"release3\",\"release4\"],@err,[\"mark1\",\"mark2\",\"release1\",\"mark3\",\"release3\",\"release2\"],@err,[\"mark1\",\"mark2\",\"release1\",\"mark3\",\"release2\",\"release3\"],[42,1],@core.problem.ObjectLacksMethod@1]"
        );
    }

    #[test]
    fn forwarder_stream_roots_nested_read_objects_under_forced_gc() {
        // Under ForceEveryAlloc, an outer `json.reader(s1).read()` invokes an
        // inner `json.reader(s2).read()` inside `s1.readSome()`, where neither
        // stream nor its marks are retained in any Flan variable after creation.
        let src = r#"
import { flanCode, json } from core:dataFormats

const makeInner = vats.make(flanCode.parse("""
let released = 0
class EphemeralMark {
  public rewind() {}
  public release() { released += 1 }
}

class InnerSource {
  let chunks = [#0x[5b3130], #0x[2c3230], #0x[5d]]
  public "get location"() => { byte: 0, line: 1, column: 1 }
  public mark() {
    let i = 0
    while (i < 10) { i = (fn (x) => x + 1)(i) }
    return new EphemeralMark()
  }
  public readSome(unused max) {
    let i = 0
    while (i < 10) { i = (fn (x) => x + 1)(i) }
    if (chunks.length == 0) { return }
    const c = chunks[0]
    chunks = chunks[1..]
    return c
  }
  public readBytes(unused n) => #0x[]
}
=> { make: fn () => new InnerSource(), released: fn () => released }
""")).init()

const outer = vats.make(flanCode.parse("""
import { json } from core:dataFormats

let released = 0
class EphemeralMark {
  public rewind() {}
  public release() { released += 1 }
}

class OuterSource {
  let step = 0
  let innerVal = 0
  public "get location"() => { byte: 0, line: 1, column: 1 }
  public mark() => new EphemeralMark()
  public readSome(unused max) {
    step += 1
    if (step == 1) { return #0x[5b31] }
    if (step == 2) {
      // Nested read made from inside the parser's `readSome`, passing a brand-new
      // unreferenced `InnerSource` whose marks and forwarders live only on the
      // host's GC root stack.
      innerVal = json.reader(makeInner()).read()
      return #0x[2c325d]
    }
    return
  }
  public readBytes(unused n) => #0x[]
  public getInner() => innerVal
  public "get released"() => released
}
=> new OuterSource()
"""), grant: { makeInner: makeInner[@make] }).init()

const outerVal = json.reader(outer).read()
=> [outerVal, outer.getInner(), outer.released + makeInner[@released]()]
"#;
        let mut session = crate::Session::with_streams(
            Box::new(Vec::new()),
            false,
            None,
            Box::new(Vec::new()),
            false,
            None,
        );
        session.set_gc_mode_for_test(crate::heap::TestGcMode::ForceEveryAlloc);
        let val = session
            .eval(src, None, ParseMode::Program)
            .expect("eval")
            .expect("non-void");
        let rendered = session
            .stringify_debug_with_state(&val, flan_fval1::Layout::Compact)
            .expect("stringify");
        assert_eq!(rendered, "[[1.0,2.0],[10.0,20.0],5]");
    }

    #[test]
    fn forwarder_stream_interrupt_in_reader_loop_ends_child_vat_and_stops_reader() {
        use std::sync::atomic::{AtomicBool, Ordering};

        struct EndlessSpaceSource {
            started: Arc<AtomicBool>,
        }

        impl crate::streams::ByteSource for EndlessSpaceSource {
            fn read(&mut self, buf: &mut [u8]) -> Result<usize, crate::streams::StreamReadError> {
                self.started.store(true, Ordering::Release);
                let take = buf.len().min(16);
                buf[..take].fill(b' ');
                Ok(take)
            }
        }

        let cases = [
            ("string_whole", "string", "string.readToEnd(s)"),
            ("fval1_whole", "fval1", "fval1.readToEnd(s)"),
            ("json_series", "json", "json.reader(s).read()"),
            ("string_sep", "string", "string.reader(s).read()"),
            (
                "string_term",
                "string",
                "string.reader(s, split: @newlineTerminated).read()",
            ),
        ];

        for (label, fmt_import, expr) in cases {
            let flag = Arc::new(AtomicBool::new(false));
            let started = Arc::new(AtomicBool::new(false));
            let mut session = crate::Session::with_grants(crate::session::HostGrants {
                stdin_source: Box::new(EndlessSpaceSource {
                    started: Arc::clone(&started),
                }),
                stdin_is_tty: false,
                stdin_closed: false,
                file_opener: Arc::new(crate::streams::NoFileOpener),
                stdout_writer: crate::runtime_value::IoStreamWriter::boxed(Box::new(Vec::new())),
                stdout_is_tty: false,
                stdout_cols: None,
                stderr_writer: crate::runtime_value::IoStreamWriter::boxed(Box::new(Vec::new())),
                stderr_is_tty: false,
                stderr_cols: None,
                terminal: None,
                args: Vec::new(),
                argv: Vec::new(),
                env: std::collections::BTreeMap::new(),
            });
            session.set_interrupt_source(Some(crate::session::InterruptSource::Shared(
                Arc::clone(&flag),
            )));

            let setup = format!(
                r#"
import {{ flanCode }} from core:dataFormats
const z = vats.make(flanCode.parse("""
  import {{ RewindableInputStream }} from core:base
  => new RewindableInputStream(raw)
"""), grant: {{ raw: stdin }}).init()
const v = vats.make(flanCode.parse("""
  import {{ {fmt_import} }} from core:dataFormats
  fn main() => fn (s) => {expr}
"""))
const f = v.init()
"#
            );
            session
                .eval(&setup, None, ParseMode::Repl)
                .unwrap_or_else(|e| panic!("{label}: setup failed: {e}"));

            let flag_ext = Arc::clone(&flag);
            let started_ext = Arc::clone(&started);
            let trigger = std::thread::spawn(move || {
                while !started_ext.load(Ordering::Acquire) {
                    std::thread::yield_now();
                }
                flag_ext.store(true, Ordering::SeqCst);
            });

            let res = session.eval("f(z)", None, ParseMode::Repl);
            trigger.join().expect("trigger joined");
            assert!(
                matches!(res, Err(crate::session::EvalError::Interrupted)),
                "{label}: expected Interrupted, got {res:?}"
            );

            // Reset interrupt flag and verify that the reading vat ended, and that
            // of the stream which it was reading.
            flag.store(false, Ordering::SeqCst);
            let check = session
                .eval(
                    "=> [v.ended, try { z.readBytes(1); => @ok } catch (e) { => e.problem.tag }]",
                    None,
                    ParseMode::Repl,
                )
                .unwrap_or_else(|e| panic!("{label}: post-interrupt check failed: {e}"))
                .expect("non-void");
            let rendered = session
                .stringify_debug_with_state(&check, flan_fval1::Layout::Compact)
                .expect("stringify");
            assert_eq!(
                rendered, "[true,@core.problem.VatEnded@1]",
                "{label}: both vats must end on reader-loop interrupt"
            );
        }

        // Also check interrupting a root-vat reader whose Forwarder points to a
        // child vat's RewindableInputStream: the reader itself must be marked
        // stopped (`StreamReadStopped`) after the interrupt.
        let flag = Arc::new(AtomicBool::new(false));
        let started = Arc::new(AtomicBool::new(false));
        let mut session = crate::Session::with_grants(crate::session::HostGrants {
            stdin_source: Box::new(EndlessSpaceSource {
                started: Arc::clone(&started),
            }),
            stdin_is_tty: false,
            stdin_closed: false,
            file_opener: Arc::new(crate::streams::NoFileOpener),
            stdout_writer: crate::runtime_value::IoStreamWriter::boxed(Box::new(Vec::new())),
            stdout_is_tty: false,
            stdout_cols: None,
            stderr_writer: crate::runtime_value::IoStreamWriter::boxed(Box::new(Vec::new())),
            stderr_is_tty: false,
            stderr_cols: None,
            terminal: None,
            args: Vec::new(),
            argv: Vec::new(),
            env: std::collections::BTreeMap::new(),
        });
        session.set_interrupt_source(Some(crate::session::InterruptSource::Shared(Arc::clone(
            &flag,
        ))));
        session
            .eval(
                r#"
import { flanCode, string } from core:dataFormats
const v = vats.make(flanCode.parse("""
  import { RewindableInputStream } from core:base
  fn main() => new RewindableInputStream(raw)
"""), grant: { raw: stdin })
const fwd = v.init()
const r = string.reader(fwd)
"#,
                None,
                ParseMode::Repl,
            )
            .expect("setup root reader");
        let flag_ext = Arc::clone(&flag);
        let started_ext = Arc::clone(&started);
        let trigger = std::thread::spawn(move || {
            while !started_ext.load(Ordering::Acquire) {
                std::thread::yield_now();
            }
            flag_ext.store(true, Ordering::SeqCst);
        });
        let res = session.eval("r.read()", None, ParseMode::Repl);
        trigger.join().expect("trigger joined");
        assert!(
            matches!(res, Err(crate::session::EvalError::Interrupted)),
            "root reader: expected Interrupted, got {res:?}"
        );
        flag.store(false, Ordering::SeqCst);
        let after = session
            .eval(
                r#"
=> try { r.read(); => @ok } catch (e) { => e.problem.tag }
"#,
                None,
                ParseMode::Repl,
            )
            .expect("after root reader")
            .expect("non-void");
        let rendered = session
            .stringify_debug_with_state(&after, flan_fval1::Layout::Compact)
            .expect("stringify");
        assert_eq!(rendered, "@core.problem.StreamReadStopped@1");
    }
}
