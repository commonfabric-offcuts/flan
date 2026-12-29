//! Iterative `.hash(@fid1 | @flan | @sha256)` evaluation over [`RuntimeValue`].
//!
//! Uses [`Fid1Writer`] and [`Sha256`] from `flan-data-model`, walking mixed
//! pure-data [`Value`] and runtime containers (`RuntimeArray`, `RuntimeRecord`,
//! `RuntimePickle`, `RuntimeMessage`) on one explicit heap stack so nesting
//! depth is bounded only by memory.

use std::collections::btree_map;

use flan_data_model::{
    ArrayItem, ArrayItems, DIRECT_STRING_MAX, FLAN_HASH_PREFIX, FabricRecord, Fid1Writer, Problem,
    QuantNumber, Sha256, Value, hash_tags, standard_quant_hash_tag,
};
use flan_util::{FlanString, FlanStringAtom};

use crate::problem_err;
use crate::runtime_array::{ArrayElements, ArrayView};
use crate::runtime_value::{RuntimeValue, ValueRef};
use crate::session::{EvalError, InterruptSource};

/// Chunk size (64 KiB) between interrupt checks when hashing large byte/text
/// payloads.
const INTERRUPT_CHUNK_BYTES: usize = 64 * 1024;

/// Evaluates `target.hash(algorithm)` for a validated symbol `algorithm`.
pub(crate) fn hash_runtime_value(
    target: &RuntimeValue,
    algorithm: &FlanStringAtom,
    interrupt: Option<&InterruptSource>,
) -> Result<Value, EvalError> {
    match algorithm.as_ascii() {
        Some("fid1") => hash_fid1_or_flan(target, false, interrupt),
        Some("flan") => hash_fid1_or_flan(target, true, interrupt),
        Some("sha256") => hash_sha256(target, interrupt),
        _ => Err(EvalError::Runtime(problem_err(
            Problem::HashAlgorithmUnknown {
                algorithm: algorithm.clone(),
            },
        ))),
    }
}

fn hash_sha256(
    target: &RuntimeValue,
    interrupt: Option<&InterruptSource>,
) -> Result<Value, EvalError> {
    let RuntimeValue::Data(Value::Blob(bytes)) = target else {
        return Err(EvalError::Runtime(problem_err(Problem::NotHashable {
            class_name: target.class_name_atom(),
            algorithm: FlanStringAtom::from("sha256"),
        })));
    };
    let mut hasher = Sha256::new();
    for piece in bytes.pieces() {
        update_checked(&mut hasher, piece, interrupt)?;
    }
    Value::hash("sha256", hasher.finalize().as_slice()).map_err(EvalError::Runtime)
}

/// Hashes `bytes`, checking now and then for an interruption.
fn update_checked(
    hasher: &mut Sha256,
    bytes: &[u8],
    interrupt: Option<&InterruptSource>,
) -> Result<(), EvalError> {
    for chunk in bytes.chunks(INTERRUPT_CHUNK_BYTES) {
        if interrupt.is_some_and(InterruptSource::is_set) {
            return Err(EvalError::Interrupted);
        }
        hasher.update(chunk);
    }
    Ok(())
}

fn write_string_checked(
    writer: &mut Fid1Writer<Sha256>,
    text: &FlanString,
    identity: bool,
    interrupt: Option<&InterruptSource>,
) -> Result<(), EvalError> {
    if !identity && text.has_split_surrogate_pair() {
        return Err(EvalError::Runtime(problem_err(
            Problem::SplitSurrogatePairNotHashable {
                algorithm: FlanStringAtom::from("fid1"),
            },
        )));
    }
    if text.utf8_len() <= DIRECT_STRING_MAX {
        writer.write_flan_string(text);
    } else {
        writer.write_byte(hash_tags::STRING_HASH);
        let mut hasher = Sha256::new();
        for piece in text.utf8_pieces() {
            update_checked(&mut hasher, &piece, interrupt)?;
        }
        writer.write_bytes(&hasher.finalize());
    }
    Ok(())
}

fn write_bytes_checked(
    writer: &mut Fid1Writer<Sha256>,
    bytes: &[u8],
    interrupt: Option<&InterruptSource>,
) -> Result<(), EvalError> {
    if bytes.len() <= INTERRUPT_CHUNK_BYTES || interrupt.is_none() {
        writer.write_bytes(bytes);
        return Ok(());
    }
    for chunk in bytes.chunks(INTERRUPT_CHUNK_BYTES) {
        if interrupt.is_some_and(InterruptSource::is_set) {
            return Err(EvalError::Interrupted);
        }
        writer.write_bytes(chunk);
    }
    Ok(())
}

fn hash_fid1_or_flan(
    root: &RuntimeValue,
    identity: bool,
    interrupt: Option<&InterruptSource>,
) -> Result<Value, EvalError> {
    enum Frame<'a> {
        DataArray(ArrayItems<'a>),
        DataRecord(btree_map::Iter<'a, FlanStringAtom, Value>),
        DataMessageKeywords(&'a FabricRecord),
        RuntimeArray {
            elements: ArrayElements<'a>,
            len: usize,
            /// The index after the last slot which is written.
            cursor: usize,
        },
        RuntimeRecord(btree_map::Iter<'a, FlanStringAtom, RuntimeValue>),
        RuntimeMessageKeywords(&'a RuntimeValue),
    }

    let mut writer = Fid1Writer::new(Sha256::new());
    if identity {
        writer.write_bytes(FLAN_HASH_PREFIX);
    }

    let mut stack: Vec<Frame<'_>> = Vec::new();
    let mut next: Option<ValueRef<'_>> = Some(ValueRef::Runtime(root));
    let mut steps: u32 = 0;

    loop {
        steps = steps.wrapping_add(1);
        if (steps & 4095) == 0 && interrupt.is_some_and(InterruptSource::is_set) {
            return Err(EvalError::Interrupted);
        }

        if let Some(item) = next.take() {
            match item {
                ValueRef::Runtime(RuntimeValue::Data(v)) | ValueRef::Data(v) => match v {
                    Value::Null => writer.write_byte(hash_tags::NULL),
                    Value::Undefined => writer.write_byte(hash_tags::UNDEFINED),
                    Value::Boolean(b) => {
                        writer.write_byte(hash_tags::BOOLEAN);
                        writer.write_byte(u8::from(*b));
                    }
                    Value::Char(c) => {
                        writer.write_tagged_i64(hash_tags::CHAR, i64::from(c.code_point()));
                    }
                    Value::Int(n) => writer.write_tagged_bigint(hash_tags::INT, n.as_bigint()),
                    Value::Float(f) => {
                        writer.write_byte(hash_tags::FLOAT);
                        writer.write_float64(*f);
                    }
                    Value::String(s) => write_string_checked(&mut writer, s, identity, interrupt)?,
                    Value::Symbol(s) => {
                        writer.write_byte(hash_tags::SYMBOL);
                        write_string_checked(&mut writer, s.as_atom(), identity, interrupt)?;
                    }
                    Value::Blob(bytes) => {
                        writer.write_byte(hash_tags::BLOB);
                        writer.write_leb128(bytes.len() as u64);
                        for piece in bytes.pieces() {
                            write_bytes_checked(&mut writer, piece, interrupt)?;
                        }
                    }
                    Value::Hash { tag, payload } => {
                        writer.write_byte(hash_tags::HASH);
                        write_string_checked(&mut writer, tag.as_atom(), identity, interrupt)?;
                        writer.write_leb128(payload.len() as u64);
                        write_bytes_checked(&mut writer, payload, interrupt)?;
                    }
                    Value::Quant { unit, value } => {
                        if let Some(unit_str) = unit.as_atom().as_ascii()
                            && let Some(tag) = standard_quant_hash_tag(unit_str)
                            && let QuantNumber::Int(n) = value
                        {
                            writer.write_tagged_bigint(tag, n.as_bigint());
                        } else {
                            writer.write_byte(hash_tags::QUANT);
                            write_string_checked(&mut writer, unit.as_atom(), identity, interrupt)?;
                            match value {
                                QuantNumber::Int(n) => {
                                    writer.write_tagged_bigint(hash_tags::INT, n.as_bigint());
                                }
                                QuantNumber::Float(f) => {
                                    writer.write_byte(hash_tags::FLOAT);
                                    writer.write_float64(*f);
                                }
                            }
                        }
                    }
                    Value::Array(arr) => {
                        writer.write_byte(hash_tags::ARRAY);
                        stack.push(Frame::DataArray(arr.items()));
                    }
                    Value::Record(rec) => {
                        writer.write_byte(hash_tags::RECORD);
                        stack.push(Frame::DataRecord(rec.iter()));
                    }
                    Value::Pickle(p) => {
                        writer.write_byte(hash_tags::PICKLE);
                        write_string_checked(&mut writer, p.tag(), identity, interrupt)?;
                        next = Some(ValueRef::Data(p.payload()));
                    }
                    Value::Message(m) => {
                        writer.write_byte(hash_tags::MESSAGE);
                        write_string_checked(&mut writer, m.name(), identity, interrupt)?;
                        stack.push(Frame::DataMessageKeywords(m.keywords()));
                        writer.write_byte(hash_tags::ARRAY);
                        stack.push(Frame::DataArray(m.args().items()));
                    }
                },
                ValueRef::Runtime(rv) => match rv {
                    RuntimeValue::Data(_) => unreachable!("handled in arm above"),
                    RuntimeValue::Iota(iota) => {
                        if !identity {
                            return Err(EvalError::Runtime(problem_err(Problem::NotHashable {
                                class_name: FlanStringAtom::from("Iota"),
                                algorithm: FlanStringAtom::from("fid1"),
                            })));
                        }
                        writer.write_iota(iota.id);
                    }
                    RuntimeValue::RuntimeArray(arr) => {
                        writer.write_byte(hash_tags::ARRAY);
                        stack.push(Frame::RuntimeArray {
                            elements: ArrayView::Runtime(arr).elements(),
                            len: arr.len(),
                            cursor: 0,
                        });
                    }
                    RuntimeValue::RuntimeRecord(rec) => {
                        writer.write_byte(hash_tags::RECORD);
                        stack.push(Frame::RuntimeRecord(rec.iter()));
                    }
                    RuntimeValue::RuntimePickle(p) => {
                        writer.write_byte(hash_tags::PICKLE);
                        write_string_checked(&mut writer, &p.tag, identity, interrupt)?;
                        next = Some(ValueRef::Runtime(&p.payload));
                    }
                    RuntimeValue::RuntimeMessage(m) => {
                        writer.write_byte(hash_tags::MESSAGE);
                        write_string_checked(&mut writer, &m.name, identity, interrupt)?;
                        stack.push(Frame::RuntimeMessageKeywords(&m.keywords));
                        next = Some(ValueRef::Runtime(&m.args));
                    }
                    RuntimeValue::Class(_)
                    | RuntimeValue::Intrinsics { .. }
                    | RuntimeValue::DataFormat(_)
                    | RuntimeValue::BuiltinFn(_)
                    | RuntimeValue::HostFn(_)
                    | RuntimeValue::OutputStream(_)
                    | RuntimeValue::InputStream(_)
                    | RuntimeValue::RewindableInputStream(_)
                    | RuntimeValue::StreamMark(_)
                    | RuntimeValue::FileSystem(_)
                    | RuntimeValue::FormatReader(_)
                    | RuntimeValue::Function(_)
                    | RuntimeValue::Breaker(_)
                    | RuntimeValue::Error(_)
                    | RuntimeValue::UserObject(_)
                    | RuntimeValue::Guard(_)
                    | RuntimeValue::Debugger(_)
                    | RuntimeValue::DebuggerFormat(_)
                    | RuntimeValue::Terminal(_)
                    | RuntimeValue::Vats(_)
                    | RuntimeValue::Vat(_)
                    | RuntimeValue::Loader(_)
                    | RuntimeValue::Forwarder(_) => {
                        if !identity {
                            return Err(EvalError::Runtime(problem_err(Problem::NotHashable {
                                class_name: rv.class_name_atom(),
                                algorithm: FlanStringAtom::from("fid1"),
                            })));
                        }
                        let iota = rv
                            .object_iota()
                            .expect("identity-bearing RuntimeValue variant always has an iota");
                        writer.write_object(iota.id);
                    }
                },
            }
            continue;
        }

        let Some(top) = stack.last_mut() else {
            break;
        };

        match top {
            Frame::DataMessageKeywords(rec) => {
                let rec = *rec;
                stack.pop();
                writer.write_byte(hash_tags::RECORD);
                stack.push(Frame::DataRecord(rec.iter()));
            }
            Frame::RuntimeMessageKeywords(kw_val) => {
                let kw_val = *kw_val;
                stack.pop();
                next = Some(ValueRef::Runtime(kw_val));
            }
            Frame::DataArray(items) => {
                let mut pushed = false;
                for item in items.by_ref() {
                    match item {
                        ArrayItem::Holes { count, .. } => {
                            writer.write_byte(hash_tags::HOLE);
                            writer.write_leb128(count as u64);
                        }
                        ArrayItem::Value { value, .. } => {
                            next = Some(ValueRef::Data(value));
                            pushed = true;
                            break;
                        }
                    }
                }
                if !pushed {
                    writer.write_byte(hash_tags::END);
                    stack.pop();
                }
            }
            Frame::DataRecord(iter) => {
                if let Some((key, value)) = iter.next() {
                    write_string_checked(&mut writer, key, identity, interrupt)?;
                    next = Some(ValueRef::Data(value));
                } else {
                    writer.write_byte(hash_tags::END);
                    stack.pop();
                }
            }
            Frame::RuntimeArray {
                elements,
                len,
                cursor,
            } => {
                let element = elements.next();
                let index = element.map_or(*len, |(index, _)| index);
                if index > *cursor {
                    writer.write_byte(hash_tags::HOLE);
                    writer.write_leb128((index - *cursor) as u64);
                }
                next = element.map(|(index, value)| {
                    *cursor = index + 1;
                    value
                });
                if next.is_none() {
                    writer.write_byte(hash_tags::END);
                    stack.pop();
                }
            }
            Frame::RuntimeRecord(iter) => {
                if let Some((key, value)) = iter.next() {
                    write_string_checked(&mut writer, key, identity, interrupt)?;
                    next = Some(ValueRef::Runtime(value));
                } else {
                    writer.write_byte(hash_tags::END);
                    stack.pop();
                }
            }
        }
    }

    let digest = writer.finish();
    let tag = if identity { "flan" } else { "fid1" };
    Value::hash(tag, digest.as_slice()).map_err(EvalError::Runtime)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::path::PathBuf;
    use std::sync::Arc;

    use flan_data_model::{FabricArray, Value, fid1_digest, fid1_stream};
    use flan_fval1::Layout;
    use flan_parse::ParseMode;
    use flan_util::{FlanStringAtom, encode_base64url};

    use super::*;
    use crate::formats::{parse_fvj1_for_test, parse_json_for_test};
    use crate::runtime_array::RuntimeArrayBuilder;
    use crate::runtime_value::{IotaObject, RuntimeMessageObject, stringify_runtime_debug};
    use crate::session::Session;

    fn to_hex(bytes: &[u8]) -> String {
        const HEX: &[u8; 16] = b"0123456789abcdef";
        let mut out = String::with_capacity(bytes.len() * 2);
        for &b in bytes {
            out.push(HEX[(b >> 4) as usize] as char);
            out.push(HEX[(b & 0x0f) as usize] as char);
        }
        out
    }

    #[test]
    fn matches_all_labs_hash_fixture_cases() {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../conformance/labs/hash-fixture.json");
        let text = std::fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("failed to read {}: {e}", path.display()));
        let root = parse_json_for_test(&FlanStringAtom::from(text), false)
            .expect("hash-fixture.json must parse");
        let Value::Record(root_rec) = root else {
            panic!("hash-fixture.json root must be a record");
        };
        let Some(Value::Array(cases)) = root_rec.get(&FlanStringAtom::from("cases")) else {
            panic!("hash-fixture.json must contain a cases array");
        };

        let key_name = FlanStringAtom::from("name");
        let key_text = FlanStringAtom::from("text");
        let key_hash = FlanStringAtom::from("hash");
        let key_patches = FlanStringAtom::from("patches");
        let key_unclaimed = FlanStringAtom::from("unclaimed");
        let key_refused = FlanStringAtom::from("refused");
        let key_stream = FlanStringAtom::from("stream");
        let key_digest = FlanStringAtom::from("digest");
        let key_string = FlanStringAtom::from("string");
        let alg_fid1 = FlanStringAtom::from("fid1");
        let labs_pickle_tags = ["Link@1", "Map@1", "Set@1", "Error@1", "Problematic@1"];

        let mut verified = 0usize;
        for item in cases.items() {
            let ArrayItem::Value { value, .. } = item else {
                continue;
            };
            let Value::Record(case_rec) = value else {
                panic!("each fixture case must be a record");
            };
            if case_rec.get(&key_patches).is_some() {
                continue;
            }
            if let Some(Value::Array(unclaimed)) = case_rec.get(&key_unclaimed) {
                let skips = unclaimed.items().any(|u| {
                    matches!(
                        u,
                        ArrayItem::Value { value: Value::String(s), .. }
                            if !s.to_atom().as_ascii().is_some_and(|t| labs_pickle_tags.contains(&t))
                    )
                });
                if skips {
                    continue;
                }
            }
            let Some(Value::Record(hash_rec)) = case_rec.get(&key_hash) else {
                panic!("fixture case missing hash record");
            };
            if hash_rec.get(&key_refused).is_some() {
                continue;
            }

            let name = match case_rec.get(&key_name) {
                Some(Value::String(s)) => s.to_string_lossy(),
                _ => "<unnamed>".into(),
            };
            let Some(Value::String(fvj1_text)) = case_rec.get(&key_text) else {
                panic!("fixture {name} missing text");
            };
            let Some(Value::String(want_stream)) = hash_rec.get(&key_stream) else {
                panic!("fixture {name} missing stream");
            };
            let Some(Value::String(want_digest)) = hash_rec.get(&key_digest) else {
                panic!("fixture {name} missing digest");
            };
            let Some(Value::String(want_string)) = hash_rec.get(&key_string) else {
                panic!("fixture {name} missing string");
            };

            let val = parse_fvj1_for_test(fvj1_text)
                .unwrap_or_else(|e| panic!("fixture {name} FVJ1 parse failed: {e:?}"));

            let got_stream = to_hex(&fid1_stream(&val).unwrap());
            assert_eq!(
                got_stream,
                want_stream.to_atom().as_ascii().unwrap(),
                "fid1 stream mismatch for fixture `{name}`"
            );

            let digest = fid1_digest(&val).unwrap();
            assert_eq!(
                to_hex(&digest),
                want_digest.to_atom().as_ascii().unwrap(),
                "fid1 digest mismatch for fixture `{name}`"
            );

            let got_string = format!("fid1:{}", encode_base64url(&digest));
            assert_eq!(
                got_string,
                want_string.to_atom().as_ascii().unwrap(),
                "fid1 base64url mismatch for fixture `{name}`"
            );

            let rt_hashed = hash_runtime_value(&RuntimeValue::Data(val), &alg_fid1, None)
                .unwrap_or_else(|e| panic!("runtime hash failed for `{name}`: {e:?}"));
            match rt_hashed {
                Value::Hash { tag, payload } => {
                    assert_eq!(tag.as_ascii(), Some("fid1"));
                    assert_eq!(&*payload, &digest);
                }
                other => panic!("expected Value::Hash, got {other:?}"),
            }

            verified += 1;
        }
        assert_eq!(
            verified, 144,
            "expected all 144 non-skipped labs hash fixtures to verify, got {verified}"
        );
    }

    #[test]
    fn hashes_algorithms_identity_objects_super_and_error_precedence() {
        let mut sess = Session::with_streams(
            Box::new(Vec::<u8>::new()),
            false,
            None,
            Box::new(Vec::<u8>::new()),
            false,
            None,
        );

        // Exact digests for fid1, flan, and sha256 plus user class & super.hash().
        let ok = sess
            .eval(
                r#"
                class Base {}
                class Sub extends Base {
                  public superHash(alg) => super.hash(alg)
                }
                const s = new Sub()
                const i = intrinsics.iota()
                const sparse = [hole * 1000000, 1]
                const rtArr = [hole * 5, i, hole * 3, stdout]
                const rtRec = { b: i, a: stdout }
                const rtPick = #T@1(i)
                const rtMsg = #.m(i, k: stdout)
                => [
                  (null).hash(@fid1),
                  (null).hash(@flan),
                  #0x[616263].hash(@sha256),
                  s.hash(@flan) == s.superHash(@flan),
                  s.hash(@flan) != Base.hash(@flan),
                  s.hash(@flan) != s.iota.hash(@flan),
                  i.hash(@flan) != i.sequence.hash(@flan),
                  sparse.hash(@fid1).tag,
                  rtArr.hash(@flan).tag,
                  rtRec.hash(@flan) == { a: stdout, b: i }.hash(@flan),
                  rtPick.hash(@flan).tag,
                  rtMsg.hash(@flan).tag,
                  rtMsg.hash(@flan) != #.m(i, k: stderr).hash(@flan)
                ]
                "#,
                Some("hash.flan"),
                ParseMode::Program,
            )
            .unwrap()
            .unwrap();
        assert_eq!(
            stringify_runtime_debug(&ok, Layout::Compact).unwrap(),
            concat!(
                "[",
                "#base64[fid1:Nqnn8clbgv-5l0PgxcTOldg8mkMKrFn4TvPL-rYUUGg],",
                "#base64[flan:_0lzX4ZApckNmUs1YJRVFYLLwKJlRujeWyXer-Go_xQ],",
                "#base64[sha256:ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0],",
                "true,true,true,true,@fid1,@flan,true,@flan,@flan,true",
                "]"
            )
        );

        // Error precedence: arity -> keywords -> arg 1 Symbol -> known algorithm -> class.
        let errs = sess
            .eval(
                r#"
                import { messageOf } from core:errors
                class Box {}
                const b = new Box()
                => [
                  try { => stdout.hash() } catch (e) { => [e.problem.tag, messageOf(e)] },
                  try { => stdout.hash(1, extra: 2) } catch (e) { => [e.problem.tag, messageOf(e)] },
                  try { => stdout.hash("fid1") } catch (e) { => [e.problem.tag, messageOf(e)] },
                  try { => stdout.hash(@md5) } catch (e) { => [e.problem.tag, messageOf(e)] },
                  try { => stdout.hash(@fid1) } catch (e) { => [e.problem.tag, messageOf(e)] },
                  try { => [1, stdout].hash(@fid1) } catch (e) { => [e.problem.tag, messageOf(e)] },
                  try { => { a: intrinsics.iota() }.hash(@fid1) } catch (e) { => [e.problem.tag, messageOf(e)] },
                  try { => #P@1(b).hash(@fid1) } catch (e) { => [e.problem.tag, messageOf(e)] },
                  try { => #.go(1, k: b).hash(@fid1) } catch (e) { => [e.problem.tag, messageOf(e)] },
                  try { => "abc".hash(@sha256) } catch (e) { => [e.problem.tag, messageOf(e)] },
                  try { => [1, b].hash(@sha256) } catch (e) { => [e.problem.tag, messageOf(e)] }
                ]
                "#,
                Some("hash-errs.flan"),
                ParseMode::Program,
            )
            .unwrap()
            .unwrap();
        assert_eq!(
            stringify_runtime_debug(&errs, Layout::Compact).unwrap(),
            concat!(
                "[",
                "[@core.problem.ArgCount@1,\"Method `.hash()` takes 1 argument; got 0.\"],",
                "[@core.problem.KeywordUnknown@1,\"Method `.hash()` does not take the keyword argument `extra`.\"],",
                "[@core.problem.ArgWrongClass@1,\"Argument 1 of `.hash()` must be a `Symbol`; got a value of class `String`.\"],",
                "[@core.problem.HashAlgorithmUnknown@1,\"Unknown hash algorithm: `md5`.\"],",
                "[@core.problem.NotHashable@1,\"Cannot hash a value of class `OutputStream` with `fid1`.\"],",
                "[@core.problem.NotHashable@1,\"Cannot hash a value of class `OutputStream` with `fid1`.\"],",
                "[@core.problem.NotHashable@1,\"Cannot hash a value of class `Iota` with `fid1`.\"],",
                "[@core.problem.NotHashable@1,\"Cannot hash a value of class `Box` with `fid1`.\"],",
                "[@core.problem.NotHashable@1,\"Cannot hash a value of class `Box` with `fid1`.\"],",
                "[@core.problem.NotHashable@1,\"Cannot hash a value of class `String` with `sha256`.\"],",
                "[@core.problem.NotHashable@1,\"Cannot hash a value of class `Array` with `sha256`.\"]",
                "]"
            )
        );
    }

    #[test]
    fn hashes_each_place_of_holes_beside_an_object_differently() {
        let counts = [0, 1, 2, 50, 100];
        let shapes: Vec<[usize; 3]> = (0..125)
            .map(|n| [counts[n / 25], counts[n / 5 % 5], counts[n % 5]])
            .collect();
        let hash_of = |[before, between, after]: [usize; 3]| {
            let mut builder = RuntimeArrayBuilder::new();
            let object = RuntimeValue::Iota(IotaObject::in_vat(1, crate::vats::VatId::ROOT, None));
            builder.push_holes(before).unwrap();
            builder.push(object).unwrap();
            builder.push_holes(between).unwrap();
            builder.push(RuntimeValue::Data(Value::int(1))).unwrap();
            builder.push_holes(after).unwrap();
            let array = builder.finish().unwrap();
            let hash = hash_runtime_value(&array, &FlanStringAtom::from("flan"), None).unwrap();
            format!("{hash:?}")
        };
        let hashes: std::collections::HashSet<String> =
            shapes.iter().map(|shape| hash_of(*shape)).collect();
        assert_eq!(hashes.len(), shapes.len());
    }

    #[test]
    fn hashes_deep_mixed_runtime_containers_iteratively_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .name("deep-rt-hash".into())
            .stack_size(1024 * 1024)
            .spawn(|| {
                let mut v =
                    RuntimeValue::Iota(IotaObject::in_vat(42, crate::vats::VatId::ROOT, None));
                for i in 0..40_000usize {
                    v = match i % 4 {
                        0 => {
                            let mut b = RuntimeArrayBuilder::new();
                            b.push(v).unwrap();
                            b.finish().unwrap()
                        }
                        1 => {
                            let mut map = BTreeMap::new();
                            map.insert(FlanStringAtom::from("k"), v);
                            RuntimeValue::from_record_map(map).unwrap()
                        }
                        2 => RuntimeValue::from_pickle(FlanStringAtom::from("P@1"), v).unwrap(),
                        _ => RuntimeValue::RuntimeMessage(Arc::new(RuntimeMessageObject {
                            name: FlanStringAtom::from("m"),
                            args: RuntimeValue::Data(Value::Array(FabricArray::empty())),
                            keywords: {
                                let mut map = BTreeMap::new();
                                map.insert(FlanStringAtom::from("a"), v);
                                RuntimeValue::from_record_map(map).unwrap()
                            },
                        })),
                    };
                }

                // `@flan` hashes the entire 40k-deep runtime container stack cleanly.
                let hashed = hash_runtime_value(&v, &FlanStringAtom::from("flan"), None)
                    .expect("flan hash succeeds on 40k-deep runtime containers");
                assert!(matches!(hashed, Value::Hash { .. }));

                // `@fid1` walks all 40k levels iteratively and reports `NotHashable` for `Iota`.
                let err = hash_runtime_value(&v, &FlanStringAtom::from("fid1"), None).unwrap_err();
                let EvalError::Runtime(re) = err else {
                    panic!("expected Runtime error, got {err:?}");
                };
                assert_eq!(
                    re.problem().tag().as_ascii(),
                    Some("core.problem.NotHashable@1")
                );
            })
            .expect("spawn thread");
        handle.join().expect("deep runtime hash thread panicked");
    }

    #[test]
    fn split_surrogate_pairs_hash_with_flan_and_are_refused_by_fid1() {
        let mut sess = Session::with_streams(
            Box::new(Vec::<u8>::new()),
            false,
            None,
            Box::new(Vec::<u8>::new()),
            false,
            None,
        );

        let res = sess
            .eval(
                r#"
                import { messageOf } from core:errors
                const why = fn (x) {
                  try {
                    x.hash(@fid1)
                    return @hashed
                  } catch (e) {
                    return [e.problem.tag, messageOf(e)]
                  }
                }
                const sp = "\u{d83d, de00}"
                => [
                  sp.hash(@flan),
                  sp.hash(@flan) == "😀".hash(@flan),
                  sp.hash(@flan) == "\u{d83d, ffff, de00}".hash(@flan),
                  why(sp),
                  why(@"\u{d83d, de00}"),
                  why({ "\u{d83d, de00}": 1 }),
                  why({ "\u{d83d, de00}": stdout }),
                  why(#."\u{d83d, de00}"()),
                  why(#."\u{d83d, de00}"(stdout)),
                  why(#.m("\u{d83d, de00}": 1)),
                  why(#"\u{d83d, de00}"(1)),
                  why(#"\u{d83d, de00}"(stdout)),
                  why(#0x["\u{d83d, de00}": 00]),
                  why(#quant("\u{d83d, de00}": 1)),
                  why(#quant("\u{d83d, de00}": 1.5)),
                  why("\u{d83d, ffff, de00}"),
                  why("\u{de00, d83d}")
                ]
                "#,
                Some("split-hash.flan"),
                ParseMode::Program,
            )
            .unwrap()
            .unwrap();

        let refusal = r#"[@core.problem.SplitSurrogatePairNotHashable@1,"Cannot hash a string with a split surrogate pair with `fid1`."]"#;
        let expected = format!(
            "[#base64[flan:Pr8pMkniewyxqcFfqGma9p0vUvTeYP8p8qzI0ysHzRU],false,false,{r},{r},{r},{r},{r},{r},{r},{r},{r},{r},{r},{r},@hashed,@hashed]",
            r = refusal
        );
        assert_eq!(
            stringify_runtime_debug(&res, Layout::Compact).unwrap(),
            expected
        );
    }
}
