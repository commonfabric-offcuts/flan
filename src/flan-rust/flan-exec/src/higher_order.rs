//! Iterative state machine for higher-order collection visiting methods
//! (`forEach`, `map`, and `filter` on `Array` and `Record`; `forEach` and
//! `map` on `String` and `Blob`), driven by the VM continuation stack with
//! zero native recursion.

use std::collections::BTreeMap;
use std::sync::Arc;

use flan_data_model::{ArrayItem, Problem, Value};
use flan_util::{Span, Wtf8Buf, Wtf8String, content_of_wtf8, decode_wtf8_next};
use num_bigint::{BigInt, Sign};

use crate::heap::{GcMarker, SessionHeap};
use crate::methods::{
    array_len, array_size, check_no_keywords, check_positional_count, record_map,
};
use crate::problem_err;
use crate::runtime_value::{RuntimeArrayBuilder, RuntimeValue};
use crate::session::EvalError;
use crate::templates::MAX_STRING_UTF16_LEN;

enum CollectionIterKind {
    ArrayForEach {
        entries: Vec<(usize, RuntimeValue)>,
        pos: usize,
    },
    ArrayMap {
        source: RuntimeValue,
        len: usize,
        entries: Vec<(usize, RuntimeValue)>,
        pos: usize,
        builder: RuntimeArrayBuilder,
        next_cursor: usize,
        changed: bool,
    },
    ArrayFilter {
        source: RuntimeValue,
        source_dense: bool,
        entries: Vec<(usize, RuntimeValue)>,
        pos: usize,
        kept: RuntimeArrayBuilder,
        dropped_any: bool,
    },
    RecordForEach {
        entries: Vec<(Wtf8String, RuntimeValue)>,
        pos: usize,
    },
    RecordMap {
        source: RuntimeValue,
        entries: Vec<(Wtf8String, RuntimeValue)>,
        pos: usize,
        out: BTreeMap<Wtf8String, RuntimeValue>,
        changed: bool,
    },
    RecordFilter {
        source: RuntimeValue,
        entries: Vec<(Wtf8String, RuntimeValue)>,
        pos: usize,
        out: BTreeMap<Wtf8String, RuntimeValue>,
        dropped_any: bool,
    },
    StringForEach {
        source: Wtf8String,
        byte_pos: usize,
        cp_index: usize,
    },
    StringMap {
        source: Wtf8String,
        byte_pos: usize,
        cp_index: usize,
        cur_cp: u32,
        out: Wtf8Buf,
        out_u16_len: usize,
        changed: bool,
    },
    BlobForEach {
        source: Arc<[u8]>,
        pos: usize,
    },
    BlobMap {
        source: Arc<[u8]>,
        pos: usize,
        out: Vec<u8>,
        changed: bool,
    },
}

/// Active continuation state for a higher-order collection method call.
pub(crate) struct CollectionIterState {
    method_name: &'static str,
    callback: RuntimeValue,
    call_span: Span,
    kind: CollectionIterKind,
}

impl CollectionIterState {
    /// Returns the built-in method name (`"forEach"`, `"map"`, or `"filter"`).
    pub(crate) fn method_name(&self) -> &'static str {
        self.method_name
    }
}

/// One step of advancing a [`CollectionIterState`]: either finished with a
/// result value (`None` for `void`) or invoking the user callback with the
/// next element's arguments.
pub(crate) enum IterStep {
    Done(Option<RuntimeValue>),
    Call {
        method_name: &'static str,
        callback: RuntimeValue,
        args: Vec<RuntimeValue>,
        call_span: Span,
        state: Box<CollectionIterState>,
    },
}

impl CollectionIterState {
    /// Attempts to start a higher-order visiting method on `recv`, returning
    /// `Ok(None)` when `(recv, name)` is not a visiting method.
    pub(crate) fn try_start(
        recv: &RuntimeValue,
        name: &Wtf8String,
        pos_args: &[RuntimeValue],
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        call_span: &Span,
        heap: &SessionHeap,
    ) -> Result<Option<IterStep>, EvalError> {
        let m = name.as_str();
        let is_hof = matches!(
            (recv, m),
            (
                RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
                Some("forEach" | "map" | "filter"),
            ) | (
                RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
                Some("forEach" | "map" | "filter"),
            ) | (
                RuntimeValue::Data(Value::String(_)),
                Some("forEach" | "map")
            ) | (RuntimeValue::Data(Value::Blob(_)), Some("forEach" | "map"))
        );
        if !is_hof {
            return Ok(None);
        }

        check_positional_count(name, 1, Some(1), pos_args.len())
            .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
        check_no_keywords(name, keywords)
            .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;

        let callback = pos_args[0].clone();
        let not_callable_err = || -> EvalError {
            EvalError::Runtime(
                problem_err(Problem::ArgWrongValue {
                    callee: Wtf8String::from("method"),
                    name: name.clone(),
                    index: BigInt::from(1),
                    expected: Wtf8String::from("a value which can be called"),
                    actual: Wtf8String::from(format!(
                        "a value of class `{}`",
                        content_of_wtf8(&callback.class_name_wtf8())
                    )),
                })
                .with_span(call_span.clone()),
            )
        };
        match &callback {
            RuntimeValue::Function(_)
            | RuntimeValue::BuiltinFn(_)
            | RuntimeValue::HostFn(_)
            | RuntimeValue::Forwarder(_) => {}
            RuntimeValue::UserObject(oh) => {
                let obj = heap.user_object(oh.id);
                if !obj.ready {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::ObjectNotReady {
                            class_name: oh.class.name.clone(),
                            is_static: None,
                        })
                        .ending_run()
                        .with_span(call_span.clone()),
                    ));
                }
                if !heap
                    .user_class(oh.class.id)
                    .method_table
                    .contains_key(&Wtf8String::from("op ()"))
                {
                    return Err(not_callable_err());
                }
            }
            RuntimeValue::Class(crate::runtime_value::ClassObject::UserClass(uh)) => {
                let cls = heap.user_class(uh.id);
                if !cls.ready {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::ObjectNotReady {
                            class_name: uh.name.clone(),
                            is_static: Some(true),
                        })
                        .ending_run()
                        .with_span(call_span.clone()),
                    ));
                }
                if !cls
                    .static_method_table
                    .contains_key(&Wtf8String::from("op ()"))
                {
                    return Err(not_callable_err());
                }
            }
            _ => {
                return Err(not_callable_err());
            }
        }

        let kind = match (recv, m) {
            (
                RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
                Some("forEach"),
            ) => CollectionIterKind::ArrayForEach {
                entries: collect_array_entries(recv),
                pos: 0,
            },
            (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_), Some("map")) => {
                let len = array_len(recv);
                CollectionIterKind::ArrayMap {
                    source: recv.clone(),
                    len,
                    entries: collect_array_entries(recv),
                    pos: 0,
                    builder: RuntimeArrayBuilder::new(),
                    next_cursor: 0,
                    changed: false,
                }
            }
            (
                RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
                Some("filter"),
            ) => {
                let source_dense = array_len(recv) == array_size(recv);
                CollectionIterKind::ArrayFilter {
                    source: recv.clone(),
                    source_dense,
                    entries: collect_array_entries(recv),
                    pos: 0,
                    kept: RuntimeArrayBuilder::new(),
                    dropped_any: false,
                }
            }
            (
                RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
                Some("forEach"),
            ) => CollectionIterKind::RecordForEach {
                entries: record_map(recv).into_iter().collect(),
                pos: 0,
            },
            (
                RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
                Some("map"),
            ) => CollectionIterKind::RecordMap {
                source: recv.clone(),
                entries: record_map(recv).into_iter().collect(),
                pos: 0,
                out: BTreeMap::new(),
                changed: false,
            },
            (
                RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
                Some("filter"),
            ) => CollectionIterKind::RecordFilter {
                source: recv.clone(),
                entries: record_map(recv).into_iter().collect(),
                pos: 0,
                out: BTreeMap::new(),
                dropped_any: false,
            },
            (RuntimeValue::Data(Value::String(s)), Some("forEach")) => {
                CollectionIterKind::StringForEach {
                    source: s.clone(),
                    byte_pos: 0,
                    cp_index: 0,
                }
            }
            (RuntimeValue::Data(Value::String(s)), Some("map")) => CollectionIterKind::StringMap {
                source: s.clone(),
                byte_pos: 0,
                cp_index: 0,
                cur_cp: 0,
                out: Wtf8Buf::with_capacity(s.as_bytes().len()),
                out_u16_len: 0,
                changed: false,
            },
            (RuntimeValue::Data(Value::Blob(b)), Some("forEach")) => {
                CollectionIterKind::BlobForEach {
                    source: Arc::clone(b),
                    pos: 0,
                }
            }
            (RuntimeValue::Data(Value::Blob(b)), Some("map")) => CollectionIterKind::BlobMap {
                source: Arc::clone(b),
                pos: 0,
                out: Vec::with_capacity(b.len()),
                changed: false,
            },
            _ => unreachable!(),
        };

        let method_name: &'static str = match m {
            Some("forEach") => "forEach",
            Some("map") => "map",
            Some("filter") => "filter",
            _ => unreachable!(),
        };
        let state = Box::new(Self {
            method_name,
            callback,
            call_span: call_span.clone(),
            kind,
        });
        state.next_step().map(Some)
    }

    /// Traces all GC-reachable values retained by this continuation frame.
    pub(crate) fn mark_gc(&self, marker: &mut GcMarker<'_, '_>) {
        marker.mark_value(&self.callback);
        match &self.kind {
            CollectionIterKind::ArrayForEach { entries, .. } => {
                for (_, v) in entries {
                    marker.mark_value(v);
                }
            }
            CollectionIterKind::ArrayMap {
                source,
                entries,
                builder,
                ..
            } => {
                marker.mark_value(source);
                for (_, v) in entries {
                    marker.mark_value(v);
                }
                for v in builder.values_iter() {
                    marker.mark_value(v);
                }
            }
            CollectionIterKind::ArrayFilter {
                source,
                entries,
                kept,
                ..
            } => {
                marker.mark_value(source);
                for (_, v) in entries {
                    marker.mark_value(v);
                }
                for v in kept.values_iter() {
                    marker.mark_value(v);
                }
            }
            CollectionIterKind::RecordForEach { entries, .. } => {
                for (_, v) in entries {
                    marker.mark_value(v);
                }
            }
            CollectionIterKind::RecordMap {
                source,
                entries,
                out,
                ..
            }
            | CollectionIterKind::RecordFilter {
                source,
                entries,
                out,
                ..
            } => {
                marker.mark_value(source);
                for (_, v) in entries {
                    marker.mark_value(v);
                }
                for v in out.values() {
                    marker.mark_value(v);
                }
            }
            CollectionIterKind::StringForEach { .. }
            | CollectionIterKind::StringMap { .. }
            | CollectionIterKind::BlobForEach { .. }
            | CollectionIterKind::BlobMap { .. } => {}
        }
    }

    /// Advances to the next callback invocation or finishes the method call.
    pub(crate) fn next_step(mut self: Box<Self>) -> Result<IterStep, EvalError> {
        let next_args: Option<Vec<RuntimeValue>> = match &mut self.kind {
            CollectionIterKind::ArrayForEach { entries, pos } => {
                if *pos < entries.len() {
                    let (idx, elem) = &entries[*pos];
                    Some(vec![RuntimeValue::Data(Value::int(*idx)), elem.clone()])
                } else {
                    return Ok(IterStep::Done(None));
                }
            }
            CollectionIterKind::ArrayMap {
                source,
                len,
                entries,
                pos,
                builder,
                next_cursor,
                changed,
            } => {
                if *pos < entries.len() {
                    let (idx, elem) = &entries[*pos];
                    Some(vec![RuntimeValue::Data(Value::int(*idx)), elem.clone()])
                } else {
                    if *len > *next_cursor {
                        builder
                            .push_holes(*len - *next_cursor)
                            .map_err(|e| EvalError::Runtime(e.with_span(self.call_span.clone())))?;
                    }
                    let res = if *changed {
                        let b = std::mem::replace(builder, RuntimeArrayBuilder::new());
                        b.finish()
                            .map_err(|e| EvalError::Runtime(e.with_span(self.call_span.clone())))?
                    } else {
                        source.clone()
                    };
                    return Ok(IterStep::Done(Some(res)));
                }
            }
            CollectionIterKind::ArrayFilter {
                source,
                source_dense,
                entries,
                pos,
                kept,
                dropped_any,
            } => {
                if *pos < entries.len() {
                    let (idx, elem) = &entries[*pos];
                    Some(vec![RuntimeValue::Data(Value::int(*idx)), elem.clone()])
                } else {
                    let res = if !*dropped_any && *source_dense {
                        source.clone()
                    } else {
                        let b = std::mem::replace(kept, RuntimeArrayBuilder::new());
                        b.finish()
                            .map_err(|e| EvalError::Runtime(e.with_span(self.call_span.clone())))?
                    };
                    return Ok(IterStep::Done(Some(res)));
                }
            }
            CollectionIterKind::RecordForEach { entries, pos } => {
                if *pos < entries.len() {
                    let (k, v) = &entries[*pos];
                    let sym = Value::symbol(k.clone())
                        .map_err(|e| EvalError::Runtime(e.with_span(self.call_span.clone())))?;
                    Some(vec![RuntimeValue::Data(sym), v.clone()])
                } else {
                    return Ok(IterStep::Done(None));
                }
            }
            CollectionIterKind::RecordMap {
                source,
                entries,
                pos,
                out,
                changed,
            } => {
                if *pos < entries.len() {
                    let (k, v) = &entries[*pos];
                    let sym = Value::symbol(k.clone())
                        .map_err(|e| EvalError::Runtime(e.with_span(self.call_span.clone())))?;
                    Some(vec![RuntimeValue::Data(sym), v.clone()])
                } else {
                    let res = if *changed {
                        let map = std::mem::take(out);
                        RuntimeValue::from_record_map(map)
                            .map_err(|e| EvalError::Runtime(e.with_span(self.call_span.clone())))?
                    } else {
                        source.clone()
                    };
                    return Ok(IterStep::Done(Some(res)));
                }
            }
            CollectionIterKind::RecordFilter {
                source,
                entries,
                pos,
                out,
                dropped_any,
            } => {
                if *pos < entries.len() {
                    let (k, v) = &entries[*pos];
                    let sym = Value::symbol(k.clone())
                        .map_err(|e| EvalError::Runtime(e.with_span(self.call_span.clone())))?;
                    Some(vec![RuntimeValue::Data(sym), v.clone()])
                } else {
                    let res = if *dropped_any {
                        let map = std::mem::take(out);
                        RuntimeValue::from_record_map(map)
                            .map_err(|e| EvalError::Runtime(e.with_span(self.call_span.clone())))?
                    } else {
                        source.clone()
                    };
                    return Ok(IterStep::Done(Some(res)));
                }
            }
            CollectionIterKind::StringForEach {
                source,
                byte_pos,
                cp_index,
            } => {
                if let Some((cp, next)) = decode_wtf8_next(source.as_bytes(), *byte_pos) {
                    *byte_pos = next;
                    let idx = *cp_index;
                    *cp_index += 1;
                    let mut buf = Wtf8Buf::new();
                    buf.push_code_point(cp).expect("valid wtf8 cp");
                    Some(vec![
                        RuntimeValue::Data(Value::int(idx)),
                        RuntimeValue::Data(Value::String(buf.into_string())),
                    ])
                } else {
                    return Ok(IterStep::Done(None));
                }
            }
            CollectionIterKind::StringMap {
                source,
                byte_pos,
                cp_index,
                cur_cp,
                out,
                changed,
                ..
            } => {
                if let Some((cp, next)) = decode_wtf8_next(source.as_bytes(), *byte_pos) {
                    *byte_pos = next;
                    let idx = *cp_index;
                    *cp_index += 1;
                    *cur_cp = cp;
                    let mut buf = Wtf8Buf::new();
                    buf.push_code_point(cp).expect("valid wtf8 cp");
                    Some(vec![
                        RuntimeValue::Data(Value::int(idx)),
                        RuntimeValue::Data(Value::String(buf.into_string())),
                    ])
                } else {
                    let s = if *changed {
                        std::mem::take(out).into_string()
                    } else {
                        source.clone()
                    };
                    return Ok(IterStep::Done(Some(RuntimeValue::Data(Value::String(s)))));
                }
            }
            CollectionIterKind::BlobForEach { source, pos } => {
                if *pos < source.len() {
                    let idx = *pos;
                    let b = source[idx];
                    Some(vec![
                        RuntimeValue::Data(Value::int(idx)),
                        RuntimeValue::Data(Value::int(b as usize)),
                    ])
                } else {
                    return Ok(IterStep::Done(None));
                }
            }
            CollectionIterKind::BlobMap {
                source,
                pos,
                out,
                changed,
            } => {
                if *pos < source.len() {
                    let idx = *pos;
                    let b = source[idx];
                    Some(vec![
                        RuntimeValue::Data(Value::int(idx)),
                        RuntimeValue::Data(Value::int(b as usize)),
                    ])
                } else {
                    let res = if *changed {
                        Value::blob(std::mem::take(out))
                    } else {
                        Value::Blob(Arc::clone(source))
                    };
                    return Ok(IterStep::Done(Some(RuntimeValue::Data(res))));
                }
            }
        };

        let args = next_args.expect("early-returned when done");
        let method_name = self.method_name;
        let callback = self.callback.clone();
        let call_span = self.call_span.clone();
        Ok(IterStep::Call {
            method_name,
            callback,
            args,
            call_span,
            state: self,
        })
    }

    /// Incorporates one callback result `val` and advances to the next step.
    pub(crate) fn resume(
        mut self: Box<Self>,
        val: Option<RuntimeValue>,
    ) -> Result<IterStep, EvalError> {
        let call_span = self.call_span.clone();
        match &mut self.kind {
            CollectionIterKind::ArrayForEach { pos, .. } => {
                *pos += 1;
            }
            CollectionIterKind::ArrayMap {
                entries,
                pos,
                builder,
                next_cursor,
                changed,
                ..
            } => {
                let (idx, orig) = &entries[*pos];
                if *idx > *next_cursor {
                    builder
                        .push_holes(*idx - *next_cursor)
                        .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
                }
                match val {
                    Some(v) => {
                        if !*changed && !v.same_identity(orig) {
                            *changed = true;
                        }
                        builder
                            .push(v)
                            .map_err(|e| EvalError::Runtime(e.with_span(call_span)))?;
                    }
                    None => {
                        *changed = true;
                        builder
                            .push_holes(1)
                            .map_err(|e| EvalError::Runtime(e.with_span(call_span)))?;
                    }
                }
                *next_cursor = *idx + 1;
                *pos += 1;
            }
            CollectionIterKind::ArrayFilter {
                entries,
                pos,
                kept,
                dropped_any,
                ..
            } => {
                let keep = expect_filter_bool(val, &call_span)?;
                if keep {
                    let elem = entries[*pos].1.clone();
                    kept.push(elem)
                        .map_err(|e| EvalError::Runtime(e.with_span(call_span)))?;
                } else {
                    *dropped_any = true;
                }
                *pos += 1;
            }
            CollectionIterKind::RecordForEach { pos, .. } => {
                *pos += 1;
            }
            CollectionIterKind::RecordMap {
                entries,
                pos,
                out,
                changed,
                ..
            } => {
                let (k, orig) = &entries[*pos];
                match val {
                    Some(v) => {
                        if !*changed && !v.same_identity(orig) {
                            *changed = true;
                        }
                        out.insert(k.clone(), v);
                    }
                    None => {
                        *changed = true;
                    }
                }
                *pos += 1;
            }
            CollectionIterKind::RecordFilter {
                entries,
                pos,
                out,
                dropped_any,
                ..
            } => {
                let keep = expect_filter_bool(val, &call_span)?;
                if keep {
                    let (k, v) = &entries[*pos];
                    out.insert(k.clone(), v.clone());
                } else {
                    *dropped_any = true;
                }
                *pos += 1;
            }
            CollectionIterKind::StringForEach { .. } => {}
            CollectionIterKind::StringMap {
                cur_cp,
                out,
                out_u16_len,
                changed,
                ..
            } => {
                let new_cp = expect_map_code_point(val, &call_span)?;
                *out_u16_len = check_string_map_utf16_bound(*out_u16_len, new_cp, &call_span)?;
                if new_cp != *cur_cp {
                    *changed = true;
                }
                out.push_code_point(new_cp).expect("valid code point");
            }
            CollectionIterKind::BlobForEach { pos, .. } => {
                *pos += 1;
            }
            CollectionIterKind::BlobMap {
                source,
                pos,
                out,
                changed,
            } => {
                let byte = expect_map_byte(val, &call_span)?;
                if byte != source[*pos] {
                    *changed = true;
                }
                out.push(byte);
                *pos += 1;
            }
        }
        self.next_step()
    }
}

pub(crate) fn check_string_map_utf16_bound(
    cur_u16_len: usize,
    cp: u32,
    span: &Span,
) -> Result<usize, EvalError> {
    let add_u16 = if cp > 0xFFFF { 2 } else { 1 };
    let next = cur_u16_len.saturating_add(add_u16);
    if next > MAX_STRING_UTF16_LEN {
        return Err(EvalError::Runtime(
            problem_err(Problem::TextTooLong {
                max: BigInt::from(MAX_STRING_UTF16_LEN),
            })
            .with_span(span.clone()),
        ));
    }
    Ok(next)
}

fn collect_array_entries(arr: &RuntimeValue) -> Vec<(usize, RuntimeValue)> {
    match arr {
        RuntimeValue::Data(Value::Array(a)) => {
            let mut out = Vec::with_capacity(a.size());
            for item in a.items() {
                if let ArrayItem::Value { index, value } = item {
                    out.push((index, RuntimeValue::Data(value.clone())));
                }
            }
            out
        }
        RuntimeValue::RuntimeArray(a) => a.entries().to_vec(),
        _ => Vec::new(),
    }
}

fn expect_filter_bool(val: Option<RuntimeValue>, call_span: &Span) -> Result<bool, EvalError> {
    match val {
        Some(RuntimeValue::Data(Value::Boolean(b))) => Ok(b),
        None => Err(EvalError::Runtime(
            problem_err(Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("filter"),
                expected: Wtf8String::from("a `Boolean`"),
                actual: Wtf8String::from("`void`"),
            })
            .with_span(call_span.clone()),
        )),
        Some(other) => Err(EvalError::Runtime(
            problem_err(Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("filter"),
                expected: Wtf8String::from("a `Boolean`"),
                actual: Wtf8String::from(format!(
                    "a value of class `{}`",
                    content_of_wtf8(&Wtf8String::from(other.class_name().as_ref()))
                )),
            })
            .with_span(call_span.clone()),
        )),
    }
}

fn expect_map_code_point(val: Option<RuntimeValue>, call_span: &Span) -> Result<u32, EvalError> {
    let expected = Wtf8String::from("a one-code-point `string`");
    match val {
        None => Err(EvalError::Runtime(
            problem_err(Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("map"),
                expected,
                actual: Wtf8String::from("`void`"),
            })
            .with_span(call_span.clone()),
        )),
        Some(RuntimeValue::Data(Value::String(ref s))) => {
            let cp_len = s.code_point_len();
            if cp_len != 1 {
                return Err(EvalError::Runtime(
                    problem_err(Problem::GivenFunctionResult {
                        callee: Wtf8String::from("method"),
                        name: Wtf8String::from("map"),
                        expected,
                        actual: Wtf8String::from(format!("a `string` of {cp_len} code points")),
                    })
                    .with_span(call_span.clone()),
                ));
            }
            Ok(s.code_points().next().expect("checked 1 code point"))
        }
        Some(other) => Err(EvalError::Runtime(
            problem_err(Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("map"),
                expected,
                actual: Wtf8String::from(format!(
                    "a value of class `{}`",
                    content_of_wtf8(&Wtf8String::from(other.class_name().as_ref()))
                )),
            })
            .with_span(call_span.clone()),
        )),
    }
}

fn expect_map_byte(val: Option<RuntimeValue>, call_span: &Span) -> Result<u8, EvalError> {
    let expected = Wtf8String::from("an `int` from 0 to 255");
    match val {
        None => Err(EvalError::Runtime(
            problem_err(Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("map"),
                expected,
                actual: Wtf8String::from("`void`"),
            })
            .with_span(call_span.clone()),
        )),
        Some(RuntimeValue::Data(Value::Int(ref n))) => {
            let v = n.as_bigint();
            if v.sign() == Sign::Minus || v > &BigInt::from(255) {
                return Err(EvalError::Runtime(
                    problem_err(Problem::GivenFunctionResult {
                        callee: Wtf8String::from("method"),
                        name: Wtf8String::from("map"),
                        expected,
                        actual: Wtf8String::from(format!("`{v}`")),
                    })
                    .with_span(call_span.clone()),
                ));
            }
            Ok(u8::try_from(v).expect("0..=255 fits in u8"))
        }
        Some(other) => Err(EvalError::Runtime(
            problem_err(Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("map"),
                expected,
                actual: Wtf8String::from(format!(
                    "a value of class `{}`",
                    content_of_wtf8(&Wtf8String::from(other.class_name().as_ref()))
                )),
            })
            .with_span(call_span.clone()),
        )),
    }
}
