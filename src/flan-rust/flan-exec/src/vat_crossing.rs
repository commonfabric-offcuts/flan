//! Iterative cross-vat value crossing (`VatSides`), vat creation (`VatMaker`),
//! iterative vat-tree ending (`VatHandle.#release`), and `VatEnded` error
//! construction.
//!
//! All traversals (nested containers, `Error.cause` chains, and child-vat
//! trees) are explicitly iterative on heap work stacks so arbitrarily deep
//! values or vat hierarchies never overflow a 1 MiB Rust stack.

use std::collections::{BTreeMap, HashMap};
use std::sync::Arc;

use flan_ast::core_ast::AstError;
use flan_ast::{NotInProject, variable_text_of};
use flan_data_model::{FabricPickle, Problem, RuntimeError, Value};
use flan_parse::{
    BindingError, BindingInfo, BindingKind, ScopeBindings, check_core_bindings, check_no_project,
    first_use_spans, locating_span, program_from_value, vat_program_of,
};
use flan_util::{FlanString, FlanStringAtom, Span, name_text_of_atom};
use num_bigint::BigInt;

use crate::builtins::{builtin_core_record, is_known_core_source, lookup_source_binding};
use crate::heap::SessionHeap;
use crate::methods::record_map;
use crate::problem_err;
use crate::runtime_array::RuntimeArrayObject;
use crate::runtime_value::{
    BuiltinClass, ClassObject, ErrorObject, ErrorStack, IotaObject, RawStackFrame,
    RuntimeMessageObject, RuntimePickleObject, RuntimeRecordObject, RuntimeValue,
};
use crate::session::EvalError;
use crate::stand_ins::program_from_objects;
use crate::streams::FileSystemHandle;
use crate::system_iotas;
use crate::system_modules::{self, ModuleLoadStep, PendingModuleEval};
use crate::vat_code::VatCode;
use crate::vats::{
    ForwarderHandle, IdentityKey, VatEnding, VatId, VatInitState, VatObjHandle, VatTable,
    VatsHandle,
};

/// Temporary local crossing tables used when crossing arguments internally
/// (`VatSide.internally`, for top-level program `.init(resultFile:, format:, print:?)`).
///
/// Objects crossed internally consume no sequence numbers in the target vat
/// (`system_iotas::INTERNAL_ID`) and stay separate from the target vat's own
/// `locals` / `iota_locals` caches while still registering in `from.origins`.
#[derive(Default)]
pub(crate) struct InternalCrossing {
    locals: HashMap<IdentityKey, RuntimeValue>,
    iota_locals: HashMap<(VatId, i64), IotaObject>,
}

/// Allocates a new `(iota_id, uid)` pair in `to`: when `internal` is `true`,
/// returns `(INTERNAL_ID, vats.alloc_uid())`; otherwise allocates the next
/// sequential iota of `to` with `uid = 0`.
fn alloc_crossed_id(to: VatId, vats: &mut VatTable, internal: bool) -> (i64, u64) {
    if internal {
        (system_iotas::INTERNAL_ID, vats.alloc_uid())
    } else {
        let id = vats
            .get_mut(to)
            .expect("target vat present during crossing")
            .alloc_iota_id();
        (id, 0)
    }
}

fn lookup_local_value(
    to: VatId,
    key: IdentityKey,
    vats: &VatTable,
    internal: Option<&InternalCrossing>,
) -> Option<RuntimeValue> {
    if let Some(ic) = internal {
        ic.locals.get(&key).cloned()
    } else {
        vats.lookup_local(to, key).cloned()
    }
}

fn store_local_value(
    to: VatId,
    origin: RuntimeValue,
    local: RuntimeValue,
    vats: &mut VatTable,
    internal: Option<&mut InternalCrossing>,
) {
    if let Some(ic) = internal {
        if let Some(key) = IdentityKey::of_value(&origin) {
            ic.locals.insert(key, local);
        }
    } else {
        vats.insert_local(to, origin, local);
    }
}

/// Crosses a single `IotaObject` from `from` to `to` (matching `VatSides.#iotaFor`).
fn cross_iota(
    io: &IotaObject,
    to: VatId,
    vats: &mut VatTable,
    mut internal: Option<&mut InternalCrossing>,
) -> IotaObject {
    if io.is_shared() {
        return io.clone();
    }
    let (orig_vat, orig_id) = io.origin().unwrap_or((io.vat_id, io.id));
    if orig_vat == to {
        return IotaObject::in_vat(orig_id, to, io.name.clone());
    }
    if let Some(ref ic) = internal {
        if let Some(existing) = ic.iota_locals.get(&(orig_vat, orig_id)) {
            return existing.clone();
        }
    } else if let Some(existing) = vats.lookup_iota_local(to, orig_vat, orig_id) {
        return existing.clone();
    }
    let new_id = if internal.is_some() {
        system_iotas::INTERNAL_ID
    } else {
        vats.get_mut(to)
            .expect("target vat present during iota crossing")
            .alloc_iota_id()
    };
    let stand_in = IotaObject::stand_in(new_id, to, io.name.clone(), orig_vat, orig_id);
    if let Some(ref mut ic) = internal {
        ic.iota_locals.insert((orig_vat, orig_id), stand_in.clone());
    } else {
        vats.insert_iota_local(to, orig_vat, orig_id, stand_in.clone());
    }
    stand_in
}

/// Resolves whether `val` is a `Forwarder` or remade object whose origin vat is
/// still live, returning `(origin_vat, origin_value, was_forwarder)`.
fn resolve_origin(val: &RuntimeValue, vats: &VatTable) -> Option<(VatId, RuntimeValue, bool)> {
    let key = IdentityKey::of_value(val)?;
    match val {
        RuntimeValue::Forwarder(fwd) => {
            let origin_vat = fwd.origin_vat();
            let orig = vats.lookup_origin(origin_vat, key)?;
            Some((origin_vat, orig.clone(), true))
        }
        _ => {
            let origin_vat = vats.remade_origin_of(key)?;
            let orig = vats.lookup_origin(origin_vat, key)?;
            Some((origin_vat, orig.clone(), false))
        }
    }
}

/// Allocates or retrieves the `Forwarder` in `to` standing for `origin` of
/// `origin_vat`.
fn forwarder_for(
    origin: RuntimeValue,
    origin_vat: VatId,
    to: VatId,
    vats: &mut VatTable,
    internal: Option<&mut InternalCrossing>,
) -> RuntimeValue {
    let orig_key = IdentityKey::of_value(&origin).expect("forwardable object has IdentityKey");
    if let Some(existing) = lookup_local_value(to, orig_key, vats, internal.as_deref()) {
        return existing;
    }
    let name = origin.object_iota().and_then(|i| i.name);
    let source_name = match &origin {
        RuntimeValue::InputStream(s) => Some(s.source_name().clone()),
        RuntimeValue::RewindableInputStream(s) => Some(s.source_name().clone()),
        RuntimeValue::Forwarder(f) => f.source_name().cloned(),
        _ => None,
    };
    let id = if internal.is_some() {
        system_iotas::INTERNAL_ID
    } else {
        vats.get_mut(to)
            .expect("target vat present")
            .alloc_iota_id()
    };
    let uid = vats.alloc_uid();
    let fwd = RuntimeValue::Forwarder(ForwarderHandle::new(
        id,
        uid,
        to,
        name,
        origin_vat,
        source_name,
    ));
    vats.insert_origin(origin_vat, fwd.clone(), origin.clone());
    store_local_value(to, origin, fwd.clone(), vats, internal);
    fwd
}

/// Explicit container and `Error`-chain continuation frame for iterative
/// [`cross_value`].
enum CrossFrame {
    Array {
        cur_from: VatId,
        orig: RuntimeArrayObject,
        /// Its elements which aren't data. Data crosses as it is.
        objects: Vec<RuntimeValue>,
        /// What the first of those are on the other side.
        crossed: Vec<RuntimeValue>,
        changed: bool,
    },
    Record {
        cur_from: VatId,
        orig: Arc<RuntimeRecordObject>,
        entries: Vec<(FlanStringAtom, RuntimeValue)>,
        next_idx: usize,
        out: BTreeMap<FlanStringAtom, RuntimeValue>,
        changed: bool,
    },
    Pickle {
        orig: Arc<RuntimePickleObject>,
    },
    MessageArgs {
        cur_from: VatId,
        orig: Arc<RuntimeMessageObject>,
    },
    MessageKeywords {
        orig: Arc<RuntimeMessageObject>,
        crossed_args: RuntimeValue,
    },
    ErrorProblem {
        orig_from: VatId,
        orig: Arc<ErrorObject>,
        new_iota: i64,
    },
    ErrorCause {
        orig_from: VatId,
        orig: Arc<ErrorObject>,
        new_iota: i64,
        crossed_problem: RuntimeValue,
    },
}

enum CrossStep {
    Enter { val: RuntimeValue, cur_from: VatId },
    Done(RuntimeValue),
}

/// Iteratively crosses `value` from vat `from` to vat `to`, matching JS
/// `VatSides.cross` + `IdentityWalk.mapped`.
pub(crate) fn cross_value(
    value: &RuntimeValue,
    from: VatId,
    to: VatId,
    vats: &mut VatTable,
    mut internal: Option<&mut InternalCrossing>,
) -> RuntimeValue {
    if from == to || matches!(value, RuntimeValue::Data(_)) {
        return value.clone();
    }

    let mut frames: Vec<CrossFrame> = Vec::new();
    let mut step = CrossStep::Enter {
        val: value.clone(),
        cur_from: from,
    };

    loop {
        match step {
            CrossStep::Enter { val, cur_from } => {
                if cur_from == to || matches!(val, RuntimeValue::Data(_)) {
                    step = CrossStep::Done(val);
                    continue;
                }
                match val {
                    RuntimeValue::Data(_) => unreachable!(),
                    RuntimeValue::RuntimeArray(orig) => {
                        let objects: Vec<RuntimeValue> = orig.objects().cloned().collect();
                        step = CrossStep::Enter {
                            val: objects[0].clone(),
                            cur_from,
                        };
                        frames.push(CrossFrame::Array {
                            cur_from,
                            orig,
                            crossed: Vec::with_capacity(objects.len()),
                            objects,
                            changed: false,
                        });
                    }
                    RuntimeValue::RuntimeRecord(ref map) => {
                        let entries: Vec<(FlanStringAtom, RuntimeValue)> =
                            map.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
                        if entries.is_empty() {
                            step = CrossStep::Done(val);
                        } else {
                            let first_val = entries[0].1.clone();
                            frames.push(CrossFrame::Record {
                                cur_from,
                                orig: Arc::clone(map),
                                entries,
                                next_idx: 0,
                                out: BTreeMap::new(),
                                changed: false,
                            });
                            step = CrossStep::Enter {
                                val: first_val,
                                cur_from,
                            };
                        }
                    }
                    RuntimeValue::RuntimePickle(ref p) => {
                        let payload = p.payload.clone();
                        frames.push(CrossFrame::Pickle {
                            orig: Arc::clone(p),
                        });
                        step = CrossStep::Enter {
                            val: payload,
                            cur_from,
                        };
                    }
                    RuntimeValue::RuntimeMessage(ref m) => {
                        let args_val = m.args.clone();
                        frames.push(CrossFrame::MessageArgs {
                            cur_from,
                            orig: Arc::clone(m),
                        });
                        step = CrossStep::Enter {
                            val: args_val,
                            cur_from,
                        };
                    }
                    RuntimeValue::Iota(ref io) => {
                        let out = cross_iota(io, to, vats, internal.as_deref_mut());
                        step = CrossStep::Done(RuntimeValue::Iota(out));
                    }
                    RuntimeValue::Class(ClassObject::Class(_) | ClassObject::Metaclass(_))
                    | RuntimeValue::DataFormat(_)
                    | RuntimeValue::BuiltinFn(_)
                    | RuntimeValue::Intrinsics { exit: None, .. } => {
                        step = CrossStep::Done(val);
                    }
                    other => {
                        step = cross_object_step(
                            other,
                            cur_from,
                            to,
                            vats,
                            internal.as_deref_mut(),
                            &mut frames,
                        );
                    }
                }
            }
            CrossStep::Done(result) => {
                let Some(frame) = frames.pop() else {
                    return result;
                };
                match frame {
                    CrossFrame::Array {
                        cur_from,
                        orig,
                        objects,
                        mut crossed,
                        mut changed,
                    } => {
                        changed |= !result.same_identity(&objects[crossed.len()]);
                        crossed.push(result);

                        if let Some(next) = objects.get(crossed.len()) {
                            step = CrossStep::Enter {
                                val: next.clone(),
                                cur_from,
                            };
                            frames.push(CrossFrame::Array {
                                cur_from,
                                orig,
                                objects,
                                crossed,
                                changed,
                            });
                        } else {
                            step = CrossStep::Done(if changed {
                                orig.with_objects(crossed)
                            } else {
                                RuntimeValue::RuntimeArray(orig)
                            });
                        }
                    }
                    CrossFrame::Record {
                        cur_from,
                        orig,
                        entries,
                        next_idx,
                        mut out,
                        mut changed,
                    } => {
                        let (ref k, ref orig_v) = entries[next_idx];
                        if !result.same_identity(orig_v) {
                            changed = true;
                        }
                        out.insert(k.clone(), result);

                        let next = next_idx + 1;
                        if next < entries.len() {
                            let next_val = entries[next].1.clone();
                            frames.push(CrossFrame::Record {
                                cur_from,
                                orig,
                                entries,
                                next_idx: next,
                                out,
                                changed,
                            });
                            step = CrossStep::Enter {
                                val: next_val,
                                cur_from,
                            };
                        } else if !changed {
                            step = CrossStep::Done(RuntimeValue::RuntimeRecord(orig));
                        } else {
                            step = CrossStep::Done(
                                RuntimeValue::from_record_map(out)
                                    .expect("crossed record keys already validated"),
                            );
                        }
                    }
                    CrossFrame::Pickle { orig } => {
                        if result.same_identity(&orig.payload) {
                            step = CrossStep::Done(RuntimeValue::RuntimePickle(orig));
                        } else {
                            step = CrossStep::Done(
                                RuntimeValue::from_pickle(orig.tag.clone(), result)
                                    .expect("crossed pickle tag already validated"),
                            );
                        }
                    }
                    CrossFrame::MessageArgs { cur_from, orig } => {
                        let kw_val = orig.keywords.clone();
                        frames.push(CrossFrame::MessageKeywords {
                            orig,
                            crossed_args: result,
                        });
                        step = CrossStep::Enter {
                            val: kw_val,
                            cur_from,
                        };
                    }
                    CrossFrame::MessageKeywords { orig, crossed_args } => {
                        let crossed_kw = result;
                        if crossed_args.same_identity(&orig.args)
                            && crossed_kw.same_identity(&orig.keywords)
                        {
                            step = CrossStep::Done(RuntimeValue::RuntimeMessage(orig));
                        } else {
                            step = CrossStep::Done(
                                RuntimeValue::from_message_containers(
                                    orig.name.clone(),
                                    crossed_args,
                                    Some(crossed_kw),
                                )
                                .expect("crossed message containers already validated"),
                            );
                        }
                    }
                    CrossFrame::ErrorProblem {
                        orig_from,
                        orig,
                        new_iota,
                    } => {
                        if let Some(ref cause) = orig.cause {
                            let cause_val = RuntimeValue::Error(Arc::clone(cause));
                            frames.push(CrossFrame::ErrorCause {
                                orig_from,
                                orig,
                                new_iota,
                                crossed_problem: result,
                            });
                            step = CrossStep::Enter {
                                val: cause_val,
                                cur_from: orig_from,
                            };
                        } else {
                            let remade = finish_remade_error(
                                orig,
                                orig_from,
                                to,
                                new_iota,
                                result,
                                None,
                                vats,
                                internal.as_deref_mut(),
                            );
                            step = CrossStep::Done(remade);
                        }
                    }
                    CrossFrame::ErrorCause {
                        orig_from,
                        orig,
                        new_iota,
                        crossed_problem,
                    } => {
                        let RuntimeValue::Error(ref crossed_cause) = result else {
                            unreachable!("crossed Error cause is always an Error");
                        };
                        let remade = finish_remade_error(
                            orig,
                            orig_from,
                            to,
                            new_iota,
                            crossed_problem,
                            Some(Arc::clone(crossed_cause)),
                            vats,
                            internal.as_deref_mut(),
                        );
                        step = CrossStep::Done(remade);
                    }
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn finish_remade_error(
    orig: Arc<ErrorObject>,
    orig_from: VatId,
    to: VatId,
    new_iota: i64,
    crossed_problem: RuntimeValue,
    crossed_cause: Option<Arc<ErrorObject>>,
    vats: &mut VatTable,
    internal: Option<&mut InternalCrossing>,
) -> RuntimeValue {
    let remade = RuntimeValue::Error(Arc::new(
        ErrorObject::in_vat(
            new_iota,
            to,
            crossed_problem,
            crossed_cause,
            orig.stack.clone(),
        )
        .with_stack_of(orig.stack_vat),
    ));
    let orig_val = RuntimeValue::Error(orig);
    vats.note_remade_origin(&remade, orig_from);
    vats.insert_origin(orig_from, remade.clone(), orig_val.clone());
    store_local_value(to, orig_val, remade.clone(), vats, internal);
    remade
}

fn cross_object_step(
    object: RuntimeValue,
    from: VatId,
    to: VatId,
    vats: &mut VatTable,
    mut internal: Option<&mut InternalCrossing>,
    frames: &mut Vec<CrossFrame>,
) -> CrossStep {
    // 1. Unwrap or shortcut forwarders / remade objects whose origin vat is live.
    let (obj, obj_from) =
        if let Some((origin_vat, origin_val, was_forwarder)) = resolve_origin(&object, vats) {
            if origin_vat == to {
                return CrossStep::Done(origin_val);
            }
            if was_forwarder {
                return CrossStep::Done(forwarder_for(origin_val, origin_vat, to, vats, internal));
            }
            (origin_val, origin_vat)
        } else {
            (object, from)
        };

    // 2. Check existing local stand-in in `to`.
    if let Some(key) = IdentityKey::of_value(&obj)
        && let Some(existing) = lookup_local_value(to, key, vats, internal.as_deref())
    {
        return CrossStep::Done(existing);
    }

    let is_internal = internal.is_some();

    // 3. Dispatch by concrete object kind (matching `VatSides.#objectFor`).
    match obj {
        RuntimeValue::Error(ref err_arc) => {
            let (new_iota, _) = alloc_crossed_id(to, vats, is_internal);
            let problem = err_arc.problem.clone();
            frames.push(CrossFrame::ErrorProblem {
                orig_from: obj_from,
                orig: Arc::clone(err_arc),
                new_iota,
            });
            CrossStep::Enter {
                val: problem,
                cur_from: obj_from,
            }
        }
        RuntimeValue::OutputStream(ref s) => {
            let (id, uid) = alloc_crossed_id(to, vats, is_internal);
            let local = RuntimeValue::OutputStream(s.remake(id, uid, to));
            vats.note_remade_origin(&local, obj_from);
            vats.insert_origin(obj_from, local.clone(), obj.clone());
            store_local_value(to, obj, local.clone(), vats, internal);
            CrossStep::Done(local)
        }
        RuntimeValue::InputStream(ref s) => {
            let (id, uid) = alloc_crossed_id(to, vats, is_internal);
            let local = RuntimeValue::InputStream(s.remake(id, uid, to));
            vats.note_remade_origin(&local, obj_from);
            vats.insert_origin(obj_from, local.clone(), obj.clone());
            store_local_value(to, obj, local.clone(), vats, internal);
            CrossStep::Done(local)
        }
        RuntimeValue::Terminal(ref t) => {
            let (id, uid) = alloc_crossed_id(to, vats, is_internal);
            let local = RuntimeValue::Terminal(t.remake(id, uid, to));
            vats.note_remade_origin(&local, obj_from);
            vats.insert_origin(obj_from, local.clone(), obj.clone());
            store_local_value(to, obj, local.clone(), vats, internal);
            CrossStep::Done(local)
        }
        RuntimeValue::Loader(loader) => {
            let (id, uid) = alloc_crossed_id(to, vats, is_internal);
            let local = RuntimeValue::Loader(loader.remake(id, uid, to));
            vats.note_remade_origin(&local, obj_from);
            vats.insert_origin(obj_from, local.clone(), obj.clone());
            store_local_value(to, obj, local.clone(), vats, internal);
            CrossStep::Done(local)
        }
        RuntimeValue::Debugger(ref d) => {
            let (dbg_id, dbg_uid) = alloc_crossed_id(to, vats, is_internal);
            let (fmt_id, fmt_uid) = alloc_crossed_id(to, vats, is_internal);
            let remade_dbg =
                crate::runtime_value::DebuggerHandle::remake(dbg_id, dbg_uid, fmt_id, fmt_uid, to);
            let remade_fmt = RuntimeValue::DebuggerFormat(remade_dbg.format());
            let orig_fmt = RuntimeValue::DebuggerFormat(d.format());
            let local = RuntimeValue::Debugger(remade_dbg);

            vats.note_remade_origin(&remade_fmt, obj_from);
            vats.insert_origin(obj_from, remade_fmt.clone(), orig_fmt.clone());
            store_local_value(to, orig_fmt, remade_fmt, vats, internal.as_deref_mut());

            vats.note_remade_origin(&local, obj_from);
            vats.insert_origin(obj_from, local.clone(), obj.clone());
            store_local_value(to, obj, local.clone(), vats, internal);
            CrossStep::Done(local)
        }
        RuntimeValue::DebuggerFormat(ref df) => {
            let orig_dbg = RuntimeValue::Debugger(df.debugger());
            let crossed_dbg = cross_value(&orig_dbg, obj_from, to, vats, internal);
            let RuntimeValue::Debugger(ref remade_dbg) = crossed_dbg else {
                unreachable!("crossing Debugger always yields Debugger");
            };
            CrossStep::Done(RuntimeValue::DebuggerFormat(remade_dbg.format()))
        }
        RuntimeValue::FileSystem(ref fs) => {
            if let Some(own) = vats.get(to).and_then(|v| v.file_system.clone())
                && own.same_opener(fs)
            {
                let own_val = RuntimeValue::FileSystem(own);
                store_local_value(to, obj, own_val.clone(), vats, internal);
                return CrossStep::Done(own_val);
            }
            let (id, uid) = alloc_crossed_id(to, vats, is_internal);
            let remade = fs.remake(id, uid, to);
            if let Some(target_vat) = vats.get_mut(to) {
                target_vat.extra_file_systems.push(remade.clone());
            }
            let local = RuntimeValue::FileSystem(remade);
            vats.note_remade_origin(&local, obj_from);
            vats.insert_origin(obj_from, local.clone(), obj.clone());
            store_local_value(to, obj, local.clone(), vats, internal);
            CrossStep::Done(local)
        }
        RuntimeValue::Vats(ref vh) => {
            if let Some(own) = vats.get(to).and_then(|v| v.vats_handle.clone())
                && own.same_maker(vh)
            {
                let own_val = RuntimeValue::Vats(own);
                store_local_value(to, obj, own_val.clone(), vats, internal);
                return CrossStep::Done(own_val);
            }
            let (id, uid) = alloc_crossed_id(to, vats, is_internal);
            let remade = vh.remake(id, uid, to);
            if let Some(target_vat) = vats.get_mut(to) {
                target_vat.extra_vats.push(remade.clone());
            }
            let local = RuntimeValue::Vats(remade);
            vats.note_remade_origin(&local, obj_from);
            vats.insert_origin(obj_from, local.clone(), obj.clone());
            store_local_value(to, obj, local.clone(), vats, internal);
            CrossStep::Done(local)
        }
        other => CrossStep::Done(forwarder_for(other, obj_from, to, vats, internal)),
    }
}

/// Crosses positional arguments in order, followed by keyword arguments in
/// canonical key order (`VatSides.crossArgs`).
pub(crate) fn cross_args(
    args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
    from: VatId,
    to: VatId,
    vats: &mut VatTable,
    mut internal: Option<&mut InternalCrossing>,
) -> (Vec<RuntimeValue>, BTreeMap<FlanStringAtom, RuntimeValue>) {
    let in_args = args
        .iter()
        .map(|a| cross_value(a, from, to, vats, internal.as_deref_mut()))
        .collect();
    if keywords.is_empty() {
        return (in_args, BTreeMap::new());
    }
    let mut in_kw = BTreeMap::new();
    for (k, v) in keywords {
        let cv = cross_value(v, from, to, vats, internal.as_deref_mut());
        in_kw.insert(k.clone(), cv);
    }
    (in_args, in_kw)
}

/// Iteratively ends `root` (with `ending` if not already ended) and all of its
/// descendant vats (with `EndedByController`), finishing exit breakers, closing
/// opened files, and releasing crossing tables and init states. Gives the failures to close
/// files, in the order they were closed. None keeps anything else from being closed or ended.
#[must_use = "a failure which no call raises is to be passed on"]
pub(crate) fn end_vat_tree(
    vats: &mut VatTable,
    heap: &mut SessionHeap,
    root: VatId,
    ending: VatEnding,
) -> Vec<RuntimeError> {
    let mut failures = Vec::new();
    let mut stack: Vec<(VatId, Option<VatEnding>)> = vec![(root, Some(ending))];
    while let Some((vid, custom_ending)) = stack.pop() {
        if let Some(exit_bid) = vats.get(vid).map(|v| v.exit_breaker_id) {
            heap.finish_breaker(exit_bid);
        }
        let reason = custom_ending
            .unwrap_or_else(|| VatEnding::new(Problem::EndedByController {}, Vec::new()));
        let children = vats.end_vat_single(vid, reason, &mut failures);
        if vid != root
            && let Some(vat) = vats.get_mut(vid)
        {
            // What there is to tell is for the supervisor of the vat which all of these are beneath.
            vat.supervision = None;
        }
        for child in children.into_iter().rev() {
            stack.push((child, None));
        }
    }
    failures
}

/// Does for the root vat what the ending of any other does, without ending it, when a batch
/// host run finishes or an interactive session exits: closes the files which it opened, in
/// order, and then ends each of its children which isn't reaped. The failures are for the host.
pub(crate) fn release_root(vats: &mut VatTable, heap: &mut SessionHeap) {
    vats.end_messages();
    let failures = vats.root().close_opened_files();
    vats.report(failures);
    for child in vats.root().children_ids() {
        let ending = VatEnding::new(Problem::EndedByController {}, Vec::new());
        let failures = end_vat_tree(vats, heap, child, ending);
        vats.report(failures);
    }
}

/// Constructs the `VatBlocked` [`ErrorObject`] raised in `caller_vat` by a call
/// into a vat which is waiting on a call of its own, with an internal `iota` as
/// [`make_vat_ended_error`]'s has.
pub(crate) fn make_vat_blocked_error(
    caller_vat: VatId,
    caller_stack: Vec<RawStackFrame>,
) -> Arc<ErrorObject> {
    let problem = problem_err(Problem::VatBlocked {}).problem().clone();
    make_error_of_call(caller_vat, problem, caller_stack)
}

/// Makes the error of a problem which a call into a vat raises in the calling one, and which none
/// of the called one's code had a part in.
pub(crate) fn make_error_of_call(
    caller_vat: VatId,
    problem: FabricPickle,
    caller_stack: Vec<RawStackFrame>,
) -> Arc<ErrorObject> {
    Arc::new(ErrorObject::in_vat(
        system_iotas::INTERNAL_ID,
        caller_vat,
        RuntimeValue::Data(Value::Pickle(problem)),
        None,
        ErrorStack::Raw(caller_stack),
    ))
}

/// Constructs the `VatEnded` [`ErrorObject`] raised in `caller_vat` when
/// calling into an ended `callee_vat`, with its `cause` holding the ending
/// problem and optional `ends_run` stack.
///
/// Both errors carry `system_iotas::INTERNAL_ID` so `renumber_internal_error`
/// gives them consecutive caller iotas (`VatEnded` then `cause`) when entering
/// user code.
pub(crate) fn make_vat_ended_error(
    caller_vat: VatId,
    callee_vat: VatId,
    vats: &mut VatTable,
    caller_stack: Vec<RawStackFrame>,
) -> Arc<ErrorObject> {
    let (cause_pickle, reason_text, cause_stack) = if let Some(vat) = vats.get(callee_vat)
        && let Some(ref ending) = vat.ending
    {
        (
            ending.end_reason().clone(),
            ending.reason.clone(),
            ending.stack.clone(),
        )
    } else {
        let fallback = VatEnding::new(Problem::EndedByController {}, Vec::new());
        (fallback.pickle, fallback.reason, Vec::new())
    };

    let cause = Arc::new(
        ErrorObject::in_vat(
            system_iotas::INTERNAL_ID,
            caller_vat,
            RuntimeValue::Data(Value::Pickle(cause_pickle)),
            None,
            ErrorStack::Raw(cause_stack),
        )
        .with_stack_of(callee_vat),
    );
    let vat_ended_pickle = RuntimeError::try_new(Problem::VatEnded {
        reason: reason_text,
    })
    .expect("VatEnded fits catalog")
    .problem()
    .clone();

    Arc::new(ErrorObject::in_vat(
        system_iotas::INTERNAL_ID,
        caller_vat,
        RuntimeValue::Data(Value::Pickle(vat_ended_pickle)),
        Some(cause),
        ErrorStack::Raw(caller_stack),
    ))
}

/// The state of a `vats.make()` in progress. The evaluator that's running does each step, and
/// itself evaluates the modules in between, with no other `Vm`. So the evaluation around this stays
/// where the garbage collector finds it.
pub(crate) struct PendingVatMake {
    pub(crate) vats_handle: VatsHandle,
    pub(crate) caller_vat: VatId,
    pub(crate) child_id: VatId,
    pub(crate) is_system: bool,
    pub(crate) for_host: bool,
    pub(crate) grant_entries: BTreeMap<FlanStringAtom, RuntimeValue>,
    /// The program, or `None` if the vat is to be given one later.
    given: Option<GivenProgram>,
    pub(crate) prelude_vals: HashMap<FlanStringAtom, RuntimeValue>,
    pub(crate) resolved_imports: HashMap<FlanStringAtom, RuntimeValue>,
    pub(crate) next_import_idx: usize,
    pub(crate) next_binding_idx: usize,
}

impl PendingVatMake {
    /// Returns the values which it has, for the collector.
    pub(crate) fn held_values(&self) -> Vec<RuntimeValue> {
        let vals = self
            .grant_entries
            .values()
            .chain(self.prelude_vals.values());
        let vals = vals.chain(self.resolved_imports.values()).cloned();
        vals.chain([RuntimeValue::Vats(self.vats_handle.clone())])
            .collect()
    }
}

/// Next evaluation step required to finish [`PendingVatMake`] on the active VM.
pub(crate) enum VatMakeStep {
    /// Evaluate an uncached system Flan module on the active VM in `child_id`.
    EvalModule(PendingModuleEval),
    /// Nothing is left but [`finish_vat_make`], or the two parts of that.
    Ready,
}

/// The program of a `vats.make()`, checked and desugared, but for what it imports.
struct GivenProgram {
    vat_prog: flan_parse::VatProgram,
    span: Option<Span>,
    /// The first guard which is a `let`, which is reported after what's wrong with the
    /// imports (matching JS `VatMaker`).
    mutable_guard: Option<(FlanStringAtom, Option<Span>)>,
}

impl GivenProgram {
    /// Reads it from a value, and checks that each of its free names is granted.
    fn read(
        value: &RuntimeValue,
        grants: &BTreeMap<FlanStringAtom, RuntimeValue>,
    ) -> Result<Self, EvalError> {
        let error_of = |error: AstError| {
            EvalError::Runtime(problem_err(Problem::ArgNotWellFormed {
                callee: FlanStringAtom::from("method"),
                name: FlanStringAtom::from("make"),
                index: BigInt::from(1),
                expected: FlanStringAtom::from("a `Program`"),
                why: FlanStringAtom::from(error.message),
            }))
        };
        let given = match value {
            RuntimeValue::Data(value) => program_from_value(value),
            other => program_from_objects(other),
        };
        let given = given
            .and_then(|program| check_no_project(program, NotInProject::Vat))
            .map_err(error_of)?;

        // This takes the bindings before the desugaring takes the program, though what's
        // wrong with them comes after what's wrong with that.
        let empty = ScopeBindings::new();
        let kind = BindingKind::Grant;
        let grants = grants.keys().map(|k| (k.clone(), BindingInfo { kind }));
        let binding_check = check_core_bindings(&given, &empty, &grants.collect(), &empty);
        let span = given.span.clone();
        let vat_prog = vat_program_of(given).map_err(error_of)?;

        let mutable_guard = match binding_check {
            Ok(()) => None,
            Err(BindingError::UnboundVariable { id, span }) => {
                return Err(EvalError::Runtime(problem_err(Problem::UnboundVariable {
                    reference: FlanStringAtom::from(id.variable_text()),
                    span,
                })));
            }
            Err(BindingError::MutableGuard { name, span }) => Some((name, span)),
        };
        Ok(Self {
            vat_prog,
            span,
            mutable_guard,
        })
    }
}

/// Checks that the `grant` of a `vats.make()` is a record, if there is one.
pub(crate) fn check_grant(grant: Option<&RuntimeValue>) -> Result<(), EvalError> {
    match grant {
        None | Some(RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_)) => {
            Ok(())
        }
        Some(other) => Err(keyword_wrong_class("grant", "Record", other)),
    }
}

/// Makes the error of a keyword argument which isn't of its class.
/// Gets the supervisor which a vat is to be made with, if there is one.
pub(crate) fn supervisor_of(
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
) -> Result<Option<&RuntimeValue>, EvalError> {
    match keywords.get(&FlanStringAtom::from("supervisor")) {
        Some(value) if !value.is_object() => {
            Err(keyword_wrong_class("supervisor", "Object", value))
        }
        value => Ok(value),
    }
}

fn keyword_wrong_class(key: &str, expected: &str, value: &RuntimeValue) -> EvalError {
    EvalError::Runtime(problem_err(Problem::OptionWrongClass {
        subject: FlanStringAtom::from("keyword"),
        key: FlanStringAtom::from(key),
        expected: vec![FlanStringAtom::from(expected)],
        class_name: value.class_name(),
    }))
}

/// Gets the path which a `vats.make()` is given, if it's one, and what reaches the files, which
/// it takes just with a path.
pub(crate) fn file_system_for<'a>(
    program: Option<&'a RuntimeValue>,
    keywords: &'a BTreeMap<FlanStringAtom, RuntimeValue>,
) -> Result<Option<(&'a FlanString, &'a FileSystemHandle)>, EvalError> {
    const KEY: &str = "fileSystem";
    let name = FlanStringAtom::from("make");
    let callee = FlanStringAtom::from("method");
    let files = match keywords.get(&FlanStringAtom::from(KEY)) {
        None => None,
        Some(RuntimeValue::FileSystem(files)) => Some(files),
        Some(other) => return Err(keyword_wrong_class(KEY, "FileSystem", other)),
    };
    let problem = match (program, files) {
        (Some(RuntimeValue::Data(Value::String(path))), Some(files)) => {
            return Ok(Some((path, files)));
        }
        (Some(RuntimeValue::Data(Value::String(_))), None) => Problem::KeywordMissing {
            callee,
            name: Some(name),
            key: FlanStringAtom::from(KEY),
        },
        (_, None) => return Ok(None),
        (other, Some(_)) => Problem::ArgWrongValue {
            callee,
            name,
            index: BigInt::from(1),
            expected: FlanStringAtom::from(format!("a path, a `String`, with `{KEY}`")),
            actual: other.map_or_else(
                || FlanStringAtom::from("none"),
                |value| {
                    FlanStringAtom::from(format!(
                        "a value of class `{}`",
                        flan_util::lone_name_text_of_atom(&value.class_name())
                    ))
                },
            ),
        },
    };
    Err(EvalError::Runtime(problem_err(problem)))
}

/// Makes the error that a vat can't be made of what's at a path, given the record of what's
/// wrong: `why`, and the `problem` of the error itself, if there is one, which is the cause.
/// Neither has a number yet, as with [`make_vat_ended_error`].
pub(crate) fn make_vat_not_made_error(
    vat_id: VatId,
    path: &FlanString,
    failure: &BTreeMap<FlanStringAtom, RuntimeValue>,
    stack: Vec<RawStackFrame>,
) -> Arc<ErrorObject> {
    let make = |problem, cause, stack| {
        let id = system_iotas::INTERNAL_ID;
        Arc::new(ErrorObject::in_vat(
            id,
            vat_id,
            problem,
            cause,
            ErrorStack::Raw(stack),
        ))
    };
    let Some(RuntimeValue::Data(Value::String(why))) = failure.get(&FlanStringAtom::from("why"))
    else {
        unreachable!("`sys:vatFiles` says why");
    };
    let problem = RuntimeError::try_new(Problem::VatNotMade {
        path: FlanStringAtom::from(path.clone()),
        why: FlanStringAtom::from(why.clone()),
    });
    let problem = problem.expect("it fits the catalog").problem().clone();
    let cause = failure.get(&FlanStringAtom::from("problem"));
    let cause = cause.map(|problem| make(problem.clone(), None, stack.clone()));
    make(RuntimeValue::Data(Value::Pickle(problem)), cause, stack)
}

/// Validates `vats.make(program, grant: ?)` arguments, desugars `program`,
/// if there is one, checks free variables against `grant`, and creates the new
/// child vat slot ready to resolve imports on the active VM.
pub(crate) fn begin_vat_make(
    vats_handle: &VatsHandle,
    program_val: Option<&RuntimeValue>,
    grant_val: Option<&RuntimeValue>,
    caller_vat: VatId,
    for_host: bool,
    heap: &mut SessionHeap,
    vats: &mut VatTable,
) -> Result<PendingVatMake, EvalError> {
    // 1. Validate `grant:` keyword (if supplied) is a Record.
    check_grant(grant_val)?;
    let grant_entries = grant_val.map_or_else(BTreeMap::new, record_map);

    // 2. Read the program, if there is one yet.
    let given = program_val.map(|value| GivenProgram::read(value, &grant_entries));
    let given = given.transpose()?;

    if for_host && let Some(caller) = vats.get_mut(caller_vat) {
        caller.is_host = true;
    }

    // 3. Create child vat with its own exit breaker (`iota = 1`) and intrinsics (`iota = 0`).
    let is_system = vats_handle.is_system();
    let child_id = vats.peek_next_vat_id();
    let exit_breaker = heap.alloc_exit_breaker(1, child_id);
    let created_id = vats.create_child(exit_breaker.id, is_system);
    debug_assert_eq!(created_id, child_id);
    vats.get_mut(child_id).expect("just made").maker = Some(caller_vat);

    let mut prelude_vals: HashMap<FlanStringAtom, RuntimeValue> = HashMap::new();
    for &cls in BuiltinClass::PRELUDE {
        prelude_vals.insert(
            FlanStringAtom::from(cls.name()),
            RuntimeValue::Class(ClassObject::Class(cls)),
        );
    }
    prelude_vals.insert(
        FlanStringAtom::from("intrinsics"),
        RuntimeValue::Intrinsics {
            id: 0,
            vat_id: child_id,
            exit: Some(exit_breaker),
        },
    );

    Ok(PendingVatMake {
        vats_handle: vats_handle.clone(),
        caller_vat,
        child_id,
        is_system,
        for_host,
        grant_entries,
        given,
        prelude_vals,
        resolved_imports: HashMap::new(),
        next_import_idx: 0,
        next_binding_idx: 0,
    })
}

/// Cleans up a child vat whose `make()` failed before completion.
pub(crate) fn abort_vat_make(child_id: VatId, vats: &mut VatTable, heap: &mut SessionHeap) {
    let ending = VatEnding::new(Problem::EndedByController {}, Vec::new());
    let failures = end_vat_tree(vats, heap, child_id, ending);
    vats.pass_on(child_id, failures);
    vats.remove_vat(child_id);
}

/// Advances import resolution for `state`, returning either the next uncached
/// system Flan module to evaluate on the active VM or the compiled `init`
/// closure code once all imports are resolved and grants have crossed.
pub(crate) fn advance_vat_make(
    state: &mut PendingVatMake,
    vats: &mut VatTable,
    heap: &mut SessionHeap,
) -> Result<VatMakeStep, EvalError> {
    let Some(given) = &mut state.given else {
        return Ok(VatMakeStep::Ready);
    };
    let step_res = (|| -> Result<Option<PendingModuleEval>, EvalError> {
        while state.next_import_idx < given.vat_prog.program.imports.len() {
            let imp = &given.vat_prog.program.imports[state.next_import_idx];
            let imp_span = locating_span(imp.span.as_ref(), given.span.as_ref());
            if state.next_binding_idx == 0
                && !is_known_vat_import_source(&imp.source, state.is_system, vats)
            {
                let mut re = problem_err(Problem::ImportNoSource {
                    source: imp.source.clone(),
                    span: imp_span.clone(),
                });
                if state.for_host
                    && let Some(sp) = imp_span
                {
                    re = re.with_span(sp);
                }
                return Err(EvalError::Runtime(re));
            }

            while state.next_binding_idx < imp.bindings.len() {
                let b = &imp.bindings[state.next_binding_idx];
                match step_vat_import_binding(
                    &imp.source,
                    &b.key,
                    state.is_system,
                    vats,
                    state.child_id,
                )? {
                    VatImportStep::EvalModule(pending) => return Ok(Some(pending)),
                    VatImportStep::Resolved(Some(val)) => {
                        state.resolved_imports.insert(b.id.clone(), val);
                        state.next_binding_idx += 1;
                    }
                    VatImportStep::Resolved(None) => {
                        if let Some(ref ns) = imp.namespace {
                            let ref_span = first_use_spans(&given.vat_prog.program)
                                .remove(&b.id)
                                .or(imp_span);
                            let reference =
                                format!("{}.{}", variable_text_of(ns), name_text_of_atom(&b.key));
                            let mut re = problem_err(Problem::ImportNoNamespaceName {
                                reference: FlanStringAtom::from(reference),
                                name: b.key.clone(),
                                source: imp.source.clone(),
                                span: ref_span.clone(),
                            });
                            if state.for_host
                                && let Some(sp) = ref_span
                            {
                                re = re.with_span(sp);
                            }
                            return Err(EvalError::Runtime(re));
                        }
                        let mut re = problem_err(Problem::ImportNoName {
                            name: b.key.clone(),
                            source: imp.source.clone(),
                            span: imp_span.clone(),
                        });
                        if state.for_host
                            && let Some(sp) = imp_span
                        {
                            re = re.with_span(sp);
                        }
                        return Err(EvalError::Runtime(re));
                    }
                }
            }
            state.next_import_idx += 1;
            state.next_binding_idx = 0;
        }
        if let Some((ref_name, span)) = given.mutable_guard.take() {
            let mut re = problem_err(Problem::MutableGuard {
                reference: FlanStringAtom::from(variable_text_of(&ref_name)),
                span: span.clone(),
            });
            if state.for_host
                && let Some(sp) = span
            {
                re = re.with_span(sp);
            }
            return Err(EvalError::Runtime(re));
        }
        Ok(None)
    })();

    match step_res {
        Ok(Some(pending)) => return Ok(VatMakeStep::EvalModule(pending)),
        Ok(None) => {}
        Err(err) => {
            abort_vat_make(state.child_id, vats, heap);
            return Err(err);
        }
    }

    Ok(VatMakeStep::Ready)
}

/// Completes a `vats.make()`: gives the vat its grant and its program, if it has one, and gives
/// the vat which made it the `Vat` object of it.
pub(crate) fn finish_vat_make(state: PendingVatMake, vats: &mut VatTable) -> VatObjHandle {
    let (caller_vat, child_id) = (state.caller_vat, state.child_id);
    let vats_handle = ready_vat(state, vats);
    hand_over_vat(&vats_handle, caller_vat, child_id, vats)
}

/// Gives a vat which is being made its grant and its program, if it has one, so that code can be
/// added to it. Then [`hand_over_vat`] is left.
pub(crate) fn ready_vat(state: PendingVatMake, vats: &mut VatTable) -> VatsHandle {
    let PendingVatMake {
        vats_handle,
        caller_vat,
        child_id,
        grant_entries,
        given,
        prelude_vals,
        resolved_imports,
        ..
    } = state;

    // The whole of the grant crosses, in canonical key order: even an entry which the
    // program doesn't use takes its sequence numbers.
    let mut grants: HashMap<FlanStringAtom, RuntimeValue> = HashMap::new();
    for (name, value) in grant_entries {
        let crossed = cross_value(&value, caller_vat, child_id, vats, None);
        grants.insert(name, crossed);
    }

    let mut code = VatCode::new(grants, prelude_vals);
    if let Some(GivenProgram { vat_prog, span, .. }) = given {
        code.set_program(vat_prog, span.and_then(|span| span.path), resolved_imports);
    }
    if let Some(child_vat) = vats.get_mut(child_id) {
        child_vat.init_state = VatInitState::Pending;
        child_vat.code = Some(Box::new(code));
    }
    vats_handle
}

/// Gives the vat which made another the `Vat` object of that, and has it as its maker's child.
pub(crate) fn hand_over_vat(
    vats_handle: &VatsHandle,
    caller_vat: VatId,
    child_id: VatId,
    vats: &mut VatTable,
) -> VatObjHandle {
    vats_handle.push_child(child_id);
    let vat_obj_iota = vats
        .get_mut(caller_vat)
        .expect("caller vat present")
        .alloc_iota_id();
    VatObjHandle::new(vat_obj_iota, caller_vat, child_id)
}

pub(crate) enum VatImportStep {
    EvalModule(PendingModuleEval),
    Resolved(Option<RuntimeValue>),
}

fn is_known_vat_import_source(source: &FlanStringAtom, is_system: bool, vats: &VatTable) -> bool {
    if is_known_core_source(source) {
        return true;
    }
    if is_system
        && let Some(path) = source.as_ascii().and_then(|s| s.strip_prefix("sys:"))
        && !path.is_empty()
        && vats.module_library().has("sys", path)
    {
        return true;
    }
    false
}

pub(crate) fn step_vat_import_binding(
    source: &FlanStringAtom,
    key: &FlanStringAtom,
    is_system: bool,
    vats: &VatTable,
    child_vat: VatId,
) -> Result<VatImportStep, EvalError> {
    let Some(s) = source.as_ascii() else {
        return Ok(VatImportStep::Resolved(None));
    };
    if let Some(path) = s.strip_prefix("core:") {
        if path.is_empty() {
            let Some(k) = key.as_ascii() else {
                return Ok(VatImportStep::Resolved(None));
            };
            if vats.module_library().has("core", k) {
                return match system_modules::next_system_module_step("core", k, vats, child_vat)? {
                    ModuleLoadStep::Cached(rec) => Ok(VatImportStep::Resolved(Some(rec))),
                    ModuleLoadStep::EvalNext(pending) => Ok(VatImportStep::EvalModule(pending)),
                };
            }
            return Ok(VatImportStep::Resolved(builtin_core_record(k)));
        }
        if vats.module_library().has("core", path) {
            return match system_modules::next_system_module_step("core", path, vats, child_vat)? {
                ModuleLoadStep::Cached(rec) => {
                    Ok(VatImportStep::Resolved(lookup_source_binding(&rec, key)))
                }
                ModuleLoadStep::EvalNext(pending) => Ok(VatImportStep::EvalModule(pending)),
            };
        }
        return Ok(VatImportStep::Resolved(
            builtin_core_record(path).and_then(|rec| lookup_source_binding(&rec, key)),
        ));
    }
    if is_system
        && let Some(path) = s.strip_prefix("sys:")
        && vats.module_library().has("sys", path)
    {
        return match system_modules::next_system_module_step("sys", path, vats, child_vat)? {
            ModuleLoadStep::Cached(rec) => {
                Ok(VatImportStep::Resolved(lookup_source_binding(&rec, key)))
            }
            ModuleLoadStep::EvalNext(pending) => Ok(VatImportStep::EvalModule(pending)),
        };
    }
    Ok(VatImportStep::Resolved(None))
}
