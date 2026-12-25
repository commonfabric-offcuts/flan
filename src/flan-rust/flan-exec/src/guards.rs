//! Built-in `core:guards` constructors (`exact`, `union`, `oneOf`, `arrayOf`,
//! `from`) and helper utilities, based on the JS reference's `FabricGuards` and
//! `FabricGuard`.

use std::collections::BTreeMap;

use flan_data_model::{Problem, Value};
use flan_util::{FlanStringAtom, Span, content_of_string, format_span_location, list_of};
use num_bigint::{BigInt, Sign};

use crate::heap::{GuardHandle, GuardKind, SessionHeap};
use crate::methods::record_map;
use crate::problem_err;
use crate::runtime_value::{BuiltinFn, ClassObject, RuntimeValue};
use crate::session::EvalError;
use crate::system_iotas;
use crate::vats::VatId;

/// Maximum safe integer for span `start` and `length` (`2^53 - 1`), matching
/// `FabricGuards.#parseSpan`.
const MAX_SAFE_SPAN_INT: u64 = (1u64 << 53) - 1;

const EXACT_NAME: &str = "(exact guard)";
const UNION_NAME: &str = "(union guard)";
const ARRAY_NAME: &str = "(array guard)";
const PREDICATE_NAME: &str = "(predicate guard)";

/// Calls one of the five `core:guards` constructor functions.
pub(crate) fn call_guard_constructor(
    func: BuiltinFn,
    args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
    heap: &mut SessionHeap,
    vat_id: VatId,
    alloc_iota: &mut impl FnMut() -> i64,
) -> Result<RuntimeValue, EvalError> {
    let name = func.name();
    let max_arity = match func {
        BuiltinFn::GuardsArrayOf | BuiltinFn::GuardsExact | BuiltinFn::GuardsFrom => Some(1),
        BuiltinFn::GuardsOneOf | BuiltinFn::GuardsUnion => None,
        _ => unreachable!("non-guard builtin passed to call_guard_constructor"),
    };
    check_guard_arity(name, 1, max_arity, args.len())?;
    check_guard_keywords(name, keywords)?;

    match func {
        BuiltinFn::GuardsExact => {
            let (explicit_name, span) = parse_keywords(keywords)?;
            let gh = make_exact(&args[0], explicit_name, span, heap, vat_id, alloc_iota)?;
            Ok(RuntimeValue::Guard(gh))
        }
        BuiltinFn::GuardsUnion => {
            for (i, member) in args.iter().enumerate() {
                if !is_guard(member, heap) {
                    return Err(EvalError::Runtime(problem_err(Problem::ArgWrongValue {
                        callee: FlanStringAtom::from("function"),
                        name: FlanStringAtom::from("union"),
                        index: BigInt::from(i + 1),
                        expected: FlanStringAtom::from("a guard"),
                        actual: FlanStringAtom::from(format!(
                            "a value of class `{}`",
                            content_of_string(&member.class_name_atom())
                        )),
                    })));
                }
            }
            let (explicit_name, span) = parse_keywords(keywords)?;
            make_union(args, explicit_name, span, heap, vat_id, alloc_iota)
        }
        BuiltinFn::GuardsOneOf => {
            let (explicit_name, span) = parse_keywords(keywords)?;
            let gh = make_one_of(args, explicit_name, span, heap, vat_id, alloc_iota)?;
            Ok(RuntimeValue::Guard(gh))
        }
        BuiltinFn::GuardsArrayOf => {
            if !is_guard(&args[0], heap) {
                return Err(EvalError::Runtime(problem_err(Problem::ArgWrongValue {
                    callee: FlanStringAtom::from("function"),
                    name: FlanStringAtom::from("arrayOf"),
                    index: BigInt::from(1),
                    expected: FlanStringAtom::from("a guard"),
                    actual: FlanStringAtom::from(format!(
                        "a value of class `{}`",
                        content_of_string(&args[0].class_name_atom())
                    )),
                })));
            }
            let (explicit_name, span) = parse_keywords(keywords)?;
            let gh = make_array_of(&args[0], explicit_name, span, heap, vat_id, alloc_iota)?;
            Ok(RuntimeValue::Guard(gh))
        }
        BuiltinFn::GuardsFrom => {
            check_callable(&args[0], heap)?;
            let (explicit_name, span) = parse_keywords(keywords)?;
            let gh = make_from(&args[0], explicit_name, span, heap, vat_id, alloc_iota)?;
            Ok(RuntimeValue::Guard(gh))
        }
        _ => unreachable!("non-guard builtin passed to call_guard_constructor"),
    }
}

/// Returns `true` if `value` structurally satisfies the guard protocol
/// (`FabricGuard.isGuard`).
pub(crate) fn is_guard(value: &RuntimeValue, heap: &SessionHeap) -> bool {
    match value {
        RuntimeValue::Class(_) | RuntimeValue::Guard(_) | RuntimeValue::Forwarder(_) => true,
        RuntimeValue::UserObject(oh) => {
            let mt = &heap.user_class(oh.class.id).method_table;
            mt.contains_key(&FlanStringAtom::from("accepts"))
                && mt.contains_key(&FlanStringAtom::from("assertAccepts"))
        }
        _ => false,
    }
}

fn check_callable(value: &RuntimeValue, heap: &SessionHeap) -> Result<(), EvalError> {
    let op_call = FlanStringAtom::from("op ()");
    let not_callable_err = || -> EvalError {
        EvalError::Runtime(problem_err(Problem::ArgWrongValue {
            callee: FlanStringAtom::from("function"),
            name: FlanStringAtom::from("from"),
            index: BigInt::from(1),
            expected: FlanStringAtom::from("a value which can be called"),
            actual: FlanStringAtom::from(format!(
                "a value of class `{}`",
                content_of_string(&value.class_name_atom())
            )),
        }))
    };
    match value {
        RuntimeValue::Function(_)
        | RuntimeValue::BuiltinFn(_)
        | RuntimeValue::HostFn(_)
        | RuntimeValue::Forwarder(_) => Ok(()),
        RuntimeValue::UserObject(oh) => {
            let obj = heap.user_object(oh.id);
            if !obj.ready {
                return Err(EvalError::Runtime(
                    problem_err(Problem::ObjectNotReady {
                        class_name: oh.class.name.clone(),
                        is_static: None,
                    })
                    .ending_run(),
                ));
            }
            if heap
                .user_class(oh.class.id)
                .method_table
                .contains_key(&op_call)
            {
                Ok(())
            } else {
                Err(not_callable_err())
            }
        }
        RuntimeValue::Class(ClassObject::UserClass(uh)) => {
            let cls = heap.user_class(uh.id);
            if !cls.ready {
                return Err(EvalError::Runtime(
                    problem_err(Problem::ObjectNotReady {
                        class_name: uh.name.clone(),
                        is_static: Some(true),
                    })
                    .ending_run(),
                ));
            }
            if cls.static_method_table.contains_key(&op_call) {
                Ok(())
            } else {
                Err(not_callable_err())
            }
        }
        _ => Err(not_callable_err()),
    }
}

fn check_guard_arity(
    name: &'static str,
    min: usize,
    max: Option<usize>,
    actual: usize,
) -> Result<(), EvalError> {
    if actual < min || max.is_some_and(|m| actual > m) {
        return Err(EvalError::Runtime(problem_err(Problem::ArgCount {
            callee: FlanStringAtom::from("function"),
            name: Some(FlanStringAtom::from(name)),
            min: BigInt::from(min),
            max: max.map(BigInt::from),
            actual: BigInt::from(actual),
        })));
    }
    Ok(())
}

fn check_guard_keywords(
    name: &'static str,
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
) -> Result<(), EvalError> {
    let unknown: Vec<FlanStringAtom> = keywords
        .keys()
        .filter(|k| !matches!(k.as_ascii(), Some("name" | "span")))
        .cloned()
        .collect();
    if !unknown.is_empty() {
        return Err(EvalError::Runtime(problem_err(Problem::KeywordUnknown {
            callee: FlanStringAtom::from("function"),
            name: Some(FlanStringAtom::from(name)),
            keys: unknown,
        })));
    }
    Ok(())
}

fn parse_keywords(
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
) -> Result<(Option<FlanStringAtom>, Option<Span>), EvalError> {
    let name = match keywords.get(&FlanStringAtom::from("name")) {
        None => None,
        Some(RuntimeValue::Data(Value::Symbol(s))) => Some(s.as_atom().clone()),
        Some(RuntimeValue::Data(Value::String(s))) => Some(s.to_atom()),
        Some(other) => {
            return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                subject: FlanStringAtom::from("keyword"),
                key: FlanStringAtom::from("name"),
                expected: vec![
                    FlanStringAtom::from("Symbol"),
                    FlanStringAtom::from("String"),
                ],
                class_name: other.class_name_atom(),
            })));
        }
    };

    let span = match keywords.get(&FlanStringAtom::from("span")) {
        None => None,
        Some(v) => Some(parse_span(v)?),
    };

    Ok((name, span))
}

fn parse_span(value: &RuntimeValue) -> Result<Span, EvalError> {
    if !matches!(
        value,
        RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_)
    ) {
        return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
            subject: FlanStringAtom::from("keyword"),
            key: FlanStringAtom::from("span"),
            expected: vec![FlanStringAtom::from("Record")],
            class_name: value.class_name_atom(),
        })));
    }
    let map = record_map(value);

    let bad_keys: Vec<&FlanStringAtom> = map
        .keys()
        .filter(|k| !matches!(k.as_ascii(), Some("path" | "start" | "length")))
        .collect();
    if !bad_keys.is_empty() {
        let list = list_of(&bad_keys, "and");
        let why = if bad_keys.len() == 1 {
            format!("It has an unknown key, {list}.")
        } else {
            format!("It has unknown keys, {list}.")
        };
        return Err(EvalError::Runtime(problem_err(
            Problem::OptionNotWellFormed {
                subject: FlanStringAtom::from("keyword"),
                key: FlanStringAtom::from("span"),
                expected: FlanStringAtom::from("a span record"),
                why: FlanStringAtom::from(why),
            },
        )));
    }

    let mut path: Option<String> = None;
    let mut start: Option<usize> = None;
    let mut length: Option<usize> = None;

    for (key, field_val) in &map {
        match key.as_ascii() {
            Some("path") => {
                let RuntimeValue::Data(Value::String(s)) = field_val else {
                    return Err(EvalError::Runtime(problem_err(
                        Problem::OptionNotWellFormed {
                            subject: FlanStringAtom::from("keyword"),
                            key: FlanStringAtom::from("span"),
                            expected: FlanStringAtom::from("a span record"),
                            why: FlanStringAtom::from("`path` must be a `string`."),
                        },
                    )));
                };
                path = Some(s.to_string_lossy().into_owned());
            }
            Some(k @ ("start" | "length")) => {
                let RuntimeValue::Data(Value::Int(n)) = field_val else {
                    return Err(EvalError::Runtime(problem_err(
                        Problem::OptionNotWellFormed {
                            subject: FlanStringAtom::from("keyword"),
                            key: FlanStringAtom::from("span"),
                            expected: FlanStringAtom::from("a span record"),
                            why: FlanStringAtom::from(format!(
                                "`{k}` must be an `int`, not negative."
                            )),
                        },
                    )));
                };
                let v = n.as_bigint();
                if v.sign() == Sign::Minus {
                    return Err(EvalError::Runtime(problem_err(
                        Problem::OptionNotWellFormed {
                            subject: FlanStringAtom::from("keyword"),
                            key: FlanStringAtom::from("span"),
                            expected: FlanStringAtom::from("a span record"),
                            why: FlanStringAtom::from(format!(
                                "`{k}` must be an `int`, not negative."
                            )),
                        },
                    )));
                }
                let max_big = BigInt::from(MAX_SAFE_SPAN_INT);
                if v > &max_big {
                    return Err(EvalError::Runtime(problem_err(
                        Problem::OptionNotWellFormed {
                            subject: FlanStringAtom::from("keyword"),
                            key: FlanStringAtom::from("span"),
                            expected: FlanStringAtom::from("a span record"),
                            why: FlanStringAtom::from(format!(
                                "`{k}` too large: more than {MAX_SAFE_SPAN_INT}."
                            )),
                        },
                    )));
                }
                let num = usize::try_from(v).expect("span count <= 2^53 - 1 fits in usize");
                if k == "start" {
                    start = Some(num);
                } else {
                    length = Some(num);
                }
            }
            _ => unreachable!("unknown span keys already checked"),
        }
    }

    Ok(Span {
        path,
        start,
        length,
    })
}

fn span_location(span: Option<&Span>) -> Option<FlanStringAtom> {
    let sp = span?;
    let loc = format_span_location(None, None, sp)?;
    if loc.is_empty() {
        None
    } else {
        Some(FlanStringAtom::from(loc))
    }
}

fn resolve_naming(
    explicit_name: Option<FlanStringAtom>,
    span: Option<Span>,
    inherited_name: Option<FlanStringAtom>,
    kind_name: &'static str,
) -> Result<(FlanStringAtom, Option<FlanStringAtom>, Option<Span>), EvalError> {
    let (guard_name, iota_name, guard_span) = if let Some(name) = explicit_name {
        (name.clone(), Some(name), None)
    } else if let Some(loc) = span_location(span.as_ref()) {
        (loc.clone(), Some(loc), span)
    } else if let Some(inh) = inherited_name {
        (inh.clone(), Some(inh), None)
    } else {
        (FlanStringAtom::from(kind_name), None, None)
    };
    // Validate symbol length (mirrors `new FabricSymbol(guardName)`).
    Value::symbol(guard_name.clone()).map_err(EvalError::Runtime)?;
    Ok((guard_name, iota_name, guard_span))
}

fn make_exact(
    value: &RuntimeValue,
    explicit_name: Option<FlanStringAtom>,
    span: Option<Span>,
    heap: &mut SessionHeap,
    vat_id: VatId,
    alloc_iota: &mut impl FnMut() -> i64,
) -> Result<GuardHandle, EvalError> {
    let (guard_name, iota_name, guard_span) =
        resolve_naming(explicit_name, span, None, EXACT_NAME)?;
    let iota = alloc_iota();
    Ok(heap.alloc_guard(
        iota,
        vat_id,
        guard_name,
        iota_name,
        guard_span,
        GuardKind::Exact(value.clone()),
    ))
}

fn make_union(
    members: &[RuntimeValue],
    explicit_name: Option<FlanStringAtom>,
    span: Option<Span>,
    heap: &mut SessionHeap,
    vat_id: VatId,
    alloc_iota: &mut impl FnMut() -> i64,
) -> Result<RuntimeValue, EvalError> {
    let mut flat: Vec<RuntimeValue> = Vec::new();
    let mut seen_exacts: Vec<RuntimeValue> = Vec::new();

    for member in members {
        let parts: Vec<RuntimeValue> = match member {
            RuntimeValue::Guard(gh) => match &heap.guard(gh.id).kind {
                GuardKind::Union(ms) => ms.clone(),
                _ => vec![member.clone()],
            },
            _ => vec![member.clone()],
        };

        for part in parts {
            if flat.iter().any(|existing| existing.same_identity(&part)) {
                continue;
            }
            if let RuntimeValue::Guard(gh) = &part
                && let GuardKind::Exact(exact_val) = &heap.guard(gh.id).kind
            {
                let mut dup = false;
                for seen in &seen_exacts {
                    if seen.data_equals(exact_val).map_err(EvalError::Runtime)? {
                        dup = true;
                        break;
                    }
                }
                if dup {
                    continue;
                }
                seen_exacts.push(exact_val.clone());
            }
            flat.push(part);
        }
    }

    let has_naming = explicit_name.is_some() || span_location(span.as_ref()).is_some();
    if !has_naming {
        if flat.len() == 1 {
            return Ok(flat.into_iter().next().expect("checked len == 1"));
        }
        for member in members {
            if let RuntimeValue::Guard(gh) = member
                && let GuardKind::Union(existing) = &heap.guard(gh.id).kind
                && existing.len() == flat.len()
                && existing.iter().zip(&flat).all(|(a, b)| a.same_identity(b))
            {
                return Ok(member.clone());
            }
        }
    }

    let (guard_name, iota_name, guard_span) =
        resolve_naming(explicit_name, span, None, UNION_NAME)?;
    let iota = alloc_iota();
    let gh = heap.alloc_guard(
        iota,
        vat_id,
        guard_name,
        iota_name,
        guard_span,
        GuardKind::Union(flat),
    );
    Ok(RuntimeValue::Guard(gh))
}

fn make_one_of(
    values: &[RuntimeValue],
    explicit_name: Option<FlanStringAtom>,
    span: Option<Span>,
    heap: &mut SessionHeap,
    vat_id: VatId,
    alloc_iota: &mut impl FnMut() -> i64,
) -> Result<GuardHandle, EvalError> {
    let mut unique: Vec<RuntimeValue> = Vec::new();
    for val in values {
        let mut dup = false;
        for seen in &unique {
            if seen.data_equals(val).map_err(EvalError::Runtime)? {
                dup = true;
                break;
            }
        }
        if !dup {
            unique.push(val.clone());
        }
    }

    if unique.len() == 1 {
        return make_exact(&unique[0], explicit_name, span, heap, vat_id, alloc_iota);
    }

    // Internal exact guards unreachable by any program use `INTERNAL_ID` so
    // they consume no vat iota sequence numbers.
    let mut exacts = Vec::with_capacity(unique.len());
    for val in unique {
        let gh = heap.alloc_guard(
            system_iotas::INTERNAL_ID,
            vat_id,
            FlanStringAtom::from(EXACT_NAME),
            None,
            None,
            GuardKind::Exact(val),
        );
        exacts.push(RuntimeValue::Guard(gh));
    }

    let u = make_union(&exacts, explicit_name, span, heap, vat_id, alloc_iota)?;
    let RuntimeValue::Guard(ref gh) = u else {
        unreachable!("make_union of >= 2 distinct exact guards always returns a Guard");
    };
    Ok(gh.clone())
}

fn make_array_of(
    element: &RuntimeValue,
    explicit_name: Option<FlanStringAtom>,
    span: Option<Span>,
    heap: &mut SessionHeap,
    vat_id: VatId,
    alloc_iota: &mut impl FnMut() -> i64,
) -> Result<GuardHandle, EvalError> {
    let (guard_name, iota_name, guard_span) =
        resolve_naming(explicit_name, span, None, ARRAY_NAME)?;
    let iota = alloc_iota();
    Ok(heap.alloc_guard(
        iota,
        vat_id,
        guard_name,
        iota_name,
        guard_span,
        GuardKind::ArrayOf(element.clone()),
    ))
}

fn make_from(
    predicate: &RuntimeValue,
    explicit_name: Option<FlanStringAtom>,
    span: Option<Span>,
    heap: &mut SessionHeap,
    vat_id: VatId,
    alloc_iota: &mut impl FnMut() -> i64,
) -> Result<GuardHandle, EvalError> {
    // Only inherit a name from a `Function`; a callable user object's `iota`
    // name is its class's name, which would read like that class guard.
    let inherited = match predicate {
        RuntimeValue::Function(fh) => fh.name.clone(),
        RuntimeValue::BuiltinFn(bf) => Some(FlanStringAtom::from(bf.name())),
        RuntimeValue::HostFn(hf) => Some(hf.name().clone()),
        _ => None,
    };
    let (guard_name, iota_name, guard_span) =
        resolve_naming(explicit_name, span, inherited, PREDICATE_NAME)?;
    let iota = alloc_iota();
    Ok(heap.alloc_guard(
        iota,
        vat_id,
        guard_name,
        iota_name,
        guard_span,
        GuardKind::From(predicate.clone()),
    ))
}
