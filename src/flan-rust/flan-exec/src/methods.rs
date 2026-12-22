//! Built-in operators, getters, indexing, and core everyday methods for
//! [`RuntimeValue`], based on the JS reference's `MethodCaller`,
//! `FabricIntrinsics`, `FabricInt`, `FabricFloat`, `FabricArray`,
//! `FabricRecord`, `FabricString`, `FabricBlob`, `FabricClass`, and
//! `FabricOutputStream`.

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::hash::Hash;

use flan_ast::{BinaryOp, UnaryOp};
use flan_data_model::{
    ArrayItem, FabricArray, FabricArrayBuilder, IntraCompare, MAX_ARRAY_LENGTH, MAX_INT_BITS,
    MAX_STRING_LENGTH, Problem, QuantNumber, RuntimeError, Value,
};
use flan_util::{Span, Wtf8Buf, Wtf8String};
use num_bigint::{BigInt, Sign};

use crate::problem_err;
use crate::runtime_value::{
    BuiltinClass, ClassObject, IotaObject, RuntimeArrayBuilder, RuntimeValue,
};
use crate::session::{EvalError, InterruptSource};

/// Returns the missing-method error for `target` and method `name`, matching
/// `MethodCaller.#missingMethod` (producing `ObjectLacksMethod` for `Object`s
/// and `ClassLacksMethod`/`ClassLacksGetter`/`NotIndexable`/`NotCallable`/
/// `NotSliceable` for data types and `Iota`).
pub(crate) fn missing_method_error(target: &RuntimeValue, name: &Wtf8String) -> RuntimeError {
    if matches!(name.as_str(), Some("op new" | "op instanceof from")) {
        let operator = if name.as_str() == Some("op new") {
            "new"
        } else {
            "instanceof"
        };
        return problem_err(Problem::NotAClass {
            class_name: Wtf8String::from(target.class_name().as_ref()),
            operator: Wtf8String::from(operator),
        });
    }

    let (form, bare) = if name.as_bytes().starts_with(b"get ") {
        let mut bare_buf = Wtf8Buf::new();
        for cp in name.code_points().skip(4) {
            let _ = bare_buf.push_code_point(cp);
        }
        ("getter", Some(bare_buf.into_string()))
    } else {
        match name.as_str() {
            Some("op []") => ("bracket", None),
            Some("op ()") => ("call", None),
            Some("op [..]") | Some("op [..!]") => ("slice", Some(name.clone())),
            _ => ("method", Some(name.clone())),
        }
    };

    if target.is_object() {
        return problem_err(Problem::ObjectLacksMethod {
            form: Wtf8String::from(form),
            object_name: target.object_name(),
            name: bare,
        });
    }

    let class_name = Wtf8String::from(target.class_name().as_ref());
    match form {
        "getter" => problem_err(Problem::ClassLacksGetter {
            name: bare.expect("getter bare name"),
            class_name,
        }),
        "bracket" => problem_err(Problem::NotIndexable { class_name }),
        "call" => problem_err(Problem::NotCallable { class_name }),
        "slice" => problem_err(Problem::NotSliceable { class_name }),
        _ => problem_err(Problem::ClassLacksMethod {
            name: name.clone(),
            class_name,
        }),
    }
}

/// Returns `Some(msg)` if `(target, name)` is a real built-in Flan method or
/// getter that is not implemented yet in this core slice.
fn unsupported_builtin_method(_target: &RuntimeValue, name: &Wtf8String) -> Option<String> {
    let s = name.as_str()?;
    // Universal built-in methods outside this core slice.
    if s == "hash" {
        return Some(format!("Method `{s}` is not supported yet."));
    }
    None
}

/// Evaluates a unary prefix operator (`!`, `~`, `-`, `+`), matching
/// `LanguageParser.#parsePrefixRest` (`(operand)."op <op>"()`).
pub(crate) fn eval_unary(op: UnaryOp, val: &RuntimeValue) -> Result<RuntimeValue, RuntimeError> {
    match op {
        UnaryOp::Not => match val {
            RuntimeValue::Data(Value::Boolean(b)) => Ok(RuntimeValue::Data(Value::Boolean(!b))),
            _ => Err(missing_method_error(val, &Wtf8String::from("op !"))),
        },
        UnaryOp::BitNot => match val {
            RuntimeValue::Data(Value::Int(n)) => {
                let res = -n.as_bigint() - BigInt::from(1);
                Ok(RuntimeValue::Data(Value::checked_int(res)?))
            }
            _ => Err(missing_method_error(val, &Wtf8String::from("op ~"))),
        },
        UnaryOp::Neg => match val {
            RuntimeValue::Data(Value::Int(n)) => {
                Ok(RuntimeValue::Data(Value::checked_int(-n.as_bigint())?))
            }
            RuntimeValue::Data(Value::Float(x)) => Ok(RuntimeValue::Data(Value::Float(-x))),
            _ => Err(missing_method_error(val, &Wtf8String::from("op -"))),
        },
        UnaryOp::Pos => match val {
            RuntimeValue::Data(Value::Int(n)) => Ok(RuntimeValue::Data(Value::Int(n.clone()))),
            RuntimeValue::Data(Value::Float(x)) => Ok(RuntimeValue::Data(Value::Float(*x))),
            _ => Err(missing_method_error(val, &Wtf8String::from("op +"))),
        },
    }
}

/// Evaluates a non-short-circuiting binary operator (arithmetic, bitwise,
/// coercion, instanceof, or comparison), matching `FabricIntrinsics`.
///
/// Returns `Ok(None)` for `<=>` on unordered `nan` values (`void`).
pub(crate) fn eval_binary(
    op: BinaryOp,
    left: &RuntimeValue,
    right: &RuntimeValue,
) -> Result<Option<RuntimeValue>, RuntimeError> {
    match op {
        BinaryOp::Add => eval_arith(left, right, "op +", "add", int_add, |a, b| a + b).map(Some),
        BinaryOp::Sub => {
            eval_arith(left, right, "op -", "subtract", int_sub, |a, b| a - b).map(Some)
        }
        BinaryOp::Mul => {
            eval_arith(left, right, "op *", "multiply", int_mul, |a, b| a * b).map(Some)
        }
        BinaryOp::Div => eval_arith(left, right, "op /", "divide", int_div, |a, b| a / b).map(Some),
        BinaryOp::Rem => eval_arith(
            left,
            right,
            "op %",
            "take the remainder of",
            int_rem,
            |a, b| a % b,
        )
        .map(Some),
        BinaryOp::Pow => {
            eval_arith(left, right, "op **", "exponentiate", int_pow, js_pow).map(Some)
        }
        BinaryOp::BitAnd => {
            eval_int_binary(left, right, "op &", "bitwise-and", int_bit_and).map(Some)
        }
        BinaryOp::BitOr => eval_int_binary(left, right, "op |", "bitwise-or", int_bit_or).map(Some),
        BinaryOp::BitXor => {
            eval_int_binary(left, right, "op ^", "bitwise-xor", int_bit_xor).map(Some)
        }
        BinaryOp::Shl => eval_int_binary(left, right, "op <<", "shift", int_shl).map(Some),
        BinaryOp::Shr => eval_int_binary(left, right, "op >>", "shift", int_shr).map(Some),
        BinaryOp::As => eval_as(left, right).map(Some),
        BinaryOp::InstanceOf => {
            eval_instanceof(left, right).map(|b| Some(RuntimeValue::Data(Value::Boolean(b))))
        }
        BinaryOp::DataEq => Ok(Some(RuntimeValue::Data(Value::Boolean(
            left.data_equals(right)?,
        )))),
        BinaryOp::DataNe => Ok(Some(RuntimeValue::Data(Value::Boolean(
            !left.data_equals(right)?,
        )))),
        BinaryOp::DataLt => Ok(Some(RuntimeValue::Data(Value::Boolean(
            left.data_compare(right)? == Ordering::Less,
        )))),
        BinaryOp::DataLe => Ok(Some(RuntimeValue::Data(Value::Boolean(
            left.data_compare(right)? != Ordering::Greater,
        )))),
        BinaryOp::DataGt => Ok(Some(RuntimeValue::Data(Value::Boolean(
            left.data_compare(right)? == Ordering::Greater,
        )))),
        BinaryOp::DataGe => Ok(Some(RuntimeValue::Data(Value::Boolean(
            left.data_compare(right)? != Ordering::Less,
        )))),
        BinaryOp::DataCmp => Ok(Some(ordering_symbol(left.data_compare(right)?))),
        BinaryOp::Eq => Ok(Some(RuntimeValue::Data(Value::Boolean(
            left.intra_equals(right)?,
        )))),
        BinaryOp::Ne => Ok(Some(RuntimeValue::Data(Value::Boolean(
            !left.intra_equals(right)?,
        )))),
        BinaryOp::Lt => Ok(Some(RuntimeValue::Data(Value::Boolean(
            left.intra_compare(right)? == IntraCompare::Less,
        )))),
        BinaryOp::Le => Ok(Some(RuntimeValue::Data(Value::Boolean(matches!(
            left.intra_compare(right)?,
            IntraCompare::Less | IntraCompare::Equal
        ))))),
        BinaryOp::Gt => Ok(Some(RuntimeValue::Data(Value::Boolean(
            left.intra_compare(right)? == IntraCompare::Greater,
        )))),
        BinaryOp::Ge => Ok(Some(RuntimeValue::Data(Value::Boolean(matches!(
            left.intra_compare(right)?,
            IntraCompare::Greater | IntraCompare::Equal
        ))))),
        BinaryOp::Cmp => Ok(intra_compare_symbol(left.intra_compare(right)?)),
        BinaryOp::And | BinaryOp::Or => {
            unreachable!("&& and || short-circuit in vm.rs")
        }
    }
}

fn eval_int_binary(
    left: &RuntimeValue,
    right: &RuntimeValue,
    method: &'static str,
    verb: &'static str,
    int_fn: fn(&BigInt, &BigInt) -> Result<BigInt, RuntimeError>,
) -> Result<RuntimeValue, RuntimeError> {
    match left {
        RuntimeValue::Data(Value::Int(a)) => match right {
            RuntimeValue::Data(Value::Int(b)) => {
                Ok(RuntimeValue::Data(Value::checked_int(int_fn(a, b)?)?))
            }
            _ => Err(problem_err(Problem::OperandClassesDiffer {
                verb: Wtf8String::from(verb),
                first_class_name: Wtf8String::from("Int"),
                second_class_name: Wtf8String::from(right.class_name().as_ref()),
            })),
        },
        _ => Err(problem_err(Problem::ClassLacksMethod {
            name: Wtf8String::from(method),
            class_name: Wtf8String::from(left.class_name().as_ref()),
        })),
    }
}

fn int_bit_and(a: &BigInt, b: &BigInt) -> Result<BigInt, RuntimeError> {
    let out = a & b;
    check_int_bits(&out)?;
    Ok(out)
}

fn int_bit_or(a: &BigInt, b: &BigInt) -> Result<BigInt, RuntimeError> {
    let out = a | b;
    check_int_bits(&out)?;
    Ok(out)
}

fn int_bit_xor(a: &BigInt, b: &BigInt) -> Result<BigInt, RuntimeError> {
    let out = a ^ b;
    check_int_bits(&out)?;
    Ok(out)
}

fn int_shift_left(a: &BigInt, amount: &BigInt) -> Result<BigInt, RuntimeError> {
    if a.sign() == Sign::NoSign || amount.sign() == Sign::NoSign {
        return Ok(a.clone());
    }
    let bits = a.bits();
    if amount.sign() == Sign::Minus {
        let rshift = -amount;
        if rshift >= BigInt::from(bits) {
            return Ok(BigInt::from(if a.sign() == Sign::Minus { -1 } else { 0 }));
        }
        let s: usize = rshift.try_into().expect("fits in usize since < bits");
        return Ok(a >> s);
    }
    if *amount >= BigInt::from(MAX_INT_BITS) {
        return Err(RuntimeError::int_too_large());
    }
    let s: usize = amount
        .try_into()
        .map_err(|_| RuntimeError::int_too_large())?;
    if bits.saturating_add(s as u64) > MAX_INT_BITS {
        return Err(RuntimeError::int_too_large());
    }
    let out = a << s;
    check_int_bits(&out)?;
    Ok(out)
}

fn int_shl(a: &BigInt, b: &BigInt) -> Result<BigInt, RuntimeError> {
    int_shift_left(a, b)
}

fn int_shr(a: &BigInt, b: &BigInt) -> Result<BigInt, RuntimeError> {
    int_shift_left(a, &-b)
}

/// Evaluates `val instanceof cls` (`FabricIntrinsics."infix instanceof"`).
pub(crate) fn eval_instanceof(
    val: &RuntimeValue,
    cls: &RuntimeValue,
) -> Result<bool, RuntimeError> {
    match cls {
        RuntimeValue::Class(c) => Ok(c.is_instance(val)),
        other => Err(problem_err(Problem::NotAClass {
            class_name: Wtf8String::from(other.class_name().as_ref()),
            operator: Wtf8String::from("instanceof"),
        })),
    }
}

/// Evaluates `val as cls` (`Coercion.coerce`).
pub(crate) fn eval_as(
    val: &RuntimeValue,
    cls: &RuntimeValue,
) -> Result<RuntimeValue, RuntimeError> {
    let RuntimeValue::Class(target) = cls else {
        return Err(problem_err(Problem::AsTargetNotClass {
            class_name: cls.class_name_wtf8(),
        }));
    };
    if target.is_instance(val) {
        return Ok(val.clone());
    }
    if let Some(converted) = eval_op_as(val, target)? {
        if !target.is_instance(&converted) {
            return Err(problem_err(Problem::AsWrongResult {
                method_name: Wtf8String::from("op as"),
                to_class_name: target.name_wtf8(),
                class_name: converted.class_name_wtf8(),
            }));
        }
        return Ok(converted);
    }
    Err(problem_err(Problem::NotConvertible {
        class_name: val.class_name_wtf8(),
        to_class_name: target.name_wtf8(),
    }))
}

/// Evaluates the built-in `val."op as"(target)` method (returning `Ok(None)`
/// for `void` / no conversion).
pub(crate) fn eval_op_as(
    val: &RuntimeValue,
    target: &ClassObject,
) -> Result<Option<RuntimeValue>, RuntimeError> {
    let ClassObject::Class(to_cls) = *target else {
        return Ok(None);
    };
    match (val, to_cls) {
        (RuntimeValue::Data(Value::Int(n)), BuiltinClass::Float) => {
            let f = bigint_to_f64_exact(n.as_bigint())?;
            Ok(Some(RuntimeValue::Data(Value::Float(f))))
        }
        (RuntimeValue::Data(Value::Float(x)), BuiltinClass::Int) => {
            if !x.is_finite() {
                return Err(problem_err(Problem::NotConvertibleExactly {
                    class_name: Wtf8String::from("Float"),
                    to_class_name: Wtf8String::from("Int"),
                    why: Wtf8String::from("it is not finite"),
                }));
            }
            if x.fract() != 0.0 {
                return Err(problem_err(Problem::NotConvertibleExactly {
                    class_name: Wtf8String::from("Float"),
                    to_class_name: Wtf8String::from("Int"),
                    why: Wtf8String::from("it is not integral"),
                }));
            }
            let n = f64_integral_to_bigint(*x);
            Ok(Some(RuntimeValue::Data(Value::checked_int(n)?)))
        }
        (RuntimeValue::Data(Value::String(s)), BuiltinClass::Array) => {
            let mut elems = Vec::with_capacity(s.code_point_len());
            for cp in s.code_points() {
                let mut buf = Wtf8Buf::new();
                let _ = buf.push_code_point(cp);
                elems.push(Value::String(buf.into_string()));
            }
            Ok(Some(RuntimeValue::Data(Value::Array(
                FabricArray::from_values(elems)?,
            ))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), BuiltinClass::Array) => {
            let elems: Vec<Value> = bytes.iter().map(|&b| Value::int(b)).collect();
            Ok(Some(RuntimeValue::Data(Value::Array(
                FabricArray::from_values(elems)?,
            ))))
        }
        (RuntimeValue::Data(Value::Record(rec)), BuiltinClass::Array) => {
            let mut elems = Vec::with_capacity(rec.len());
            for (k, v) in rec.iter() {
                let mut entry = BTreeMap::new();
                entry.insert(Wtf8String::from("key"), Value::symbol(k.clone())?);
                entry.insert(Wtf8String::from("value"), v.clone());
                elems.push(Value::Record(flan_data_model::FabricRecord::from_map(
                    entry,
                )?));
            }
            Ok(Some(RuntimeValue::Data(Value::Array(
                FabricArray::from_values(elems)?,
            ))))
        }
        (RuntimeValue::RuntimeRecord(map), BuiltinClass::Array) => {
            let mut builder = RuntimeArrayBuilder::new();
            for (k, v) in map.iter() {
                let mut entry = BTreeMap::new();
                entry.insert(
                    Wtf8String::from("key"),
                    RuntimeValue::Data(Value::symbol(k.clone())?),
                );
                entry.insert(Wtf8String::from("value"), v.clone());
                builder.push(RuntimeValue::from_record_map(entry)?)?;
            }
            Ok(Some(builder.finish()?))
        }
        (
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
            BuiltinClass::Blob,
        ) => {
            let (len, map) = array_sparse_map(val);
            let mut bytes = Vec::with_capacity(map.len());
            for i in 0..len {
                let Some(elem) = map.get(&i) else {
                    return Err(array_as_err("Blob", format!("element {i} is a hole")));
                };
                let RuntimeValue::Data(Value::Int(n)) = elem else {
                    return Err(array_as_err(
                        "Blob",
                        format!("element {i} is not an `int` from 0 to 255"),
                    ));
                };
                let Ok(b) = u8::try_from(n.as_bigint()) else {
                    return Err(array_as_err(
                        "Blob",
                        format!("element {i} is not an `int` from 0 to 255"),
                    ));
                };
                bytes.push(b);
            }
            Ok(Some(RuntimeValue::Data(Value::Blob(bytes.into()))))
        }
        (
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
            BuiltinClass::String,
        ) => {
            let (len, map) = array_sparse_map(val);
            let mut buf = Wtf8Buf::new();
            let mut utf16_len = 0usize;
            for i in 0..len {
                let Some(elem) = map.get(&i) else {
                    return Err(array_as_err("String", format!("element {i} is a hole")));
                };
                let RuntimeValue::Data(Value::String(s)) = elem else {
                    return Err(array_as_err(
                        "String",
                        format!("element {i} is not a one-code-point `string`"),
                    ));
                };
                if s.code_point_len() != 1 {
                    return Err(array_as_err(
                        "String",
                        format!("element {i} is not a one-code-point `string`"),
                    ));
                }
                let add = s.utf16_len();
                if utf16_len + add > MAX_STRING_LENGTH {
                    return Err(problem_err(Problem::TextTooLong {
                        max: BigInt::from(MAX_STRING_LENGTH),
                    }));
                }
                utf16_len += add;
                buf.push_wtf8(s);
            }
            Ok(Some(RuntimeValue::Data(Value::String(buf.into_string()))))
        }
        (
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
            BuiltinClass::Record,
        ) => {
            let (len, map) = array_sparse_map(val);
            let mut seen: HashMap<Wtf8String, usize> = HashMap::new();
            let mut out = BTreeMap::new();
            let key_sym = Wtf8String::from("key");
            let val_sym = Wtf8String::from("value");
            for i in 0..len {
                let Some(elem) = map.get(&i) else {
                    return Err(array_as_err("Record", format!("element {i} is a hole")));
                };
                let (k_val, v_val) = match elem {
                    RuntimeValue::Data(Value::Record(r)) if r.len() == 2 => {
                        match (r.get(&key_sym), r.get(&val_sym)) {
                            (Some(k), Some(v)) => {
                                (RuntimeValue::Data(k.clone()), RuntimeValue::Data(v.clone()))
                            }
                            _ => {
                                return Err(array_as_err(
                                    "Record",
                                    format!("element {i} is not a `{{ key, value }}` record"),
                                ));
                            }
                        }
                    }
                    RuntimeValue::RuntimeRecord(r) if r.len() == 2 => {
                        match (r.get(&key_sym), r.get(&val_sym)) {
                            (Some(k), Some(v)) => (k.clone(), v.clone()),
                            _ => {
                                return Err(array_as_err(
                                    "Record",
                                    format!("element {i} is not a `{{ key, value }}` record"),
                                ));
                            }
                        }
                    }
                    _ => {
                        return Err(array_as_err(
                            "Record",
                            format!("element {i} is not a `{{ key, value }}` record"),
                        ));
                    }
                };
                let RuntimeValue::Data(Value::Symbol(ref sym)) = k_val else {
                    return Err(array_as_err(
                        "Record",
                        format!("the `key` of element {i} is not a `symbol`"),
                    ));
                };
                let name = sym.as_wtf8().clone();
                if let Some(&first) = seen.get(&name) {
                    return Err(array_as_err(
                        "Record",
                        format!("elements {first} and {i} have the same `key`"),
                    ));
                }
                seen.insert(name.clone(), i);
                out.insert(name, v_val);
            }
            Ok(Some(RuntimeValue::from_record_map(out)?))
        }
        _ => Ok(None),
    }
}

fn array_as_err(to_class: &str, why: String) -> RuntimeError {
    problem_err(Problem::NotConvertibleExactly {
        class_name: Wtf8String::from("Array"),
        to_class_name: Wtf8String::from(to_class),
        why: Wtf8String::from(why),
    })
}

fn bigint_to_f64_exact(n: &BigInt) -> Result<f64, RuntimeError> {
    if n.sign() == Sign::NoSign {
        return Ok(0.0);
    }
    let abs = if n.sign() == Sign::Minus {
        -n
    } else {
        n.clone()
    };
    let bits = abs.bits();
    if bits > 1024 {
        return Err(problem_err(Problem::NotConvertibleExactly {
            class_name: Wtf8String::from("Int"),
            to_class_name: Wtf8String::from("Float"),
            why: Wtf8String::from("it is too large to be exact"),
        }));
    }
    if bits > 53 {
        let trailing = abs.trailing_zeros().unwrap_or(0);
        if bits - trailing > 53 {
            return Err(problem_err(Problem::NotConvertibleExactly {
                class_name: Wtf8String::from("Int"),
                to_class_name: Wtf8String::from("Float"),
                why: Wtf8String::from("it is too large to be exact"),
            }));
        }
    }
    let shift = bits.saturating_sub(53);
    let mantissa: u64 = (&abs >> (shift as usize))
        .try_into()
        .expect("top 53 bits fit in u64");
    let mut val = (mantissa as f64) * 2.0f64.powi(shift as i32);
    if n.sign() == Sign::Minus {
        val = -val;
    }
    if !val.is_finite() {
        return Err(problem_err(Problem::NotConvertibleExactly {
            class_name: Wtf8String::from("Int"),
            to_class_name: Wtf8String::from("Float"),
            why: Wtf8String::from("it is too large to be exact"),
        }));
    }
    Ok(val)
}

fn f64_integral_to_bigint(x: f64) -> BigInt {
    if x == 0.0 {
        return BigInt::from(0);
    }
    let bits = x.to_bits();
    let neg = (bits >> 63) != 0;
    let exp = ((bits >> 52) & 0x7ff) as i32 - 1023;
    let frac = bits & ((1u64 << 52) - 1);
    let mant = (1u64 << 52) | frac;
    let shift = exp - 52;
    let mag = if shift >= 0 {
        BigInt::from(mant) << (shift as usize)
    } else {
        BigInt::from(mant >> ((-shift) as u32))
    };
    if neg { -mag } else { mag }
}

/// Validates that `val` is a dense `Array` (containing no holes) without
/// copying elements. Assumes the caller already checked that `val` is an
/// `Array`.
fn check_dense_array_no_holes(val: &RuntimeValue) -> Result<(), RuntimeError> {
    match val {
        RuntimeValue::Data(Value::Array(arr)) => {
            if arr.size() == arr.len() {
                return Ok(());
            }
            for item in arr.items() {
                if let ArrayItem::Holes { index, .. } = item {
                    return Err(problem_err(Problem::ArgsHaveHole {
                        index: BigInt::from(index),
                    }));
                }
            }
            Ok(())
        }
        RuntimeValue::RuntimeArray(arr) => {
            if arr.size() == arr.len() {
                return Ok(());
            }
            let mut cursor = 0usize;
            for (idx, _) in arr.entries() {
                if *idx > cursor {
                    return Err(problem_err(Problem::ArgsHaveHole {
                        index: BigInt::from(cursor),
                    }));
                }
                cursor = *idx + 1;
            }
            if arr.len() > cursor {
                return Err(problem_err(Problem::ArgsHaveHole {
                    index: BigInt::from(cursor),
                }));
            }
            Ok(())
        }
        _ => unreachable!("caller verified Array class"),
    }
}

/// Extracts all elements from a dense `Array` (`Value::Array` or
/// `RuntimeArray`), rejecting holes with [`Problem::ArgsHaveHole`] and
/// non-arrays with [`Problem::PartWrongClass`].
/// Validates that `val` is an `Array` with no holes without cloning elements
/// (preserving original array identity for `#.m(...a)` and `intrinsics.message`).
pub(crate) fn check_dense_array_args(val: &RuntimeValue) -> Result<(), RuntimeError> {
    match val {
        RuntimeValue::Data(Value::Array(arr)) => {
            if arr.size() == arr.len() {
                return Ok(());
            }
            for item in arr.items() {
                if let ArrayItem::Holes { index, .. } = item {
                    return Err(problem_err(Problem::ArgsHaveHole {
                        index: BigInt::from(index),
                    }));
                }
            }
            Ok(())
        }
        RuntimeValue::RuntimeArray(arr) => {
            if arr.size() == arr.len() {
                return Ok(());
            }
            let mut cursor = 0usize;
            for (idx, _) in arr.entries() {
                if *idx > cursor {
                    return Err(problem_err(Problem::ArgsHaveHole {
                        index: BigInt::from(cursor),
                    }));
                }
                cursor = *idx + 1;
            }
            if arr.len() > cursor {
                return Err(problem_err(Problem::ArgsHaveHole {
                    index: BigInt::from(cursor),
                }));
            }
            Ok(())
        }
        other => Err(problem_err(Problem::PartWrongClass {
            part: Wtf8String::from("arguments"),
            expected: vec![Wtf8String::from("Array")],
            class_name: Wtf8String::from(other.class_name().as_ref()),
        })),
    }
}

pub(crate) fn extract_dense_array_args(
    val: &RuntimeValue,
) -> Result<Vec<RuntimeValue>, RuntimeError> {
    match val {
        RuntimeValue::Data(Value::Array(arr)) => {
            let mut out = Vec::with_capacity(arr.size());
            for item in arr.items() {
                match item {
                    ArrayItem::Value { value, .. } => out.push(RuntimeValue::Data(value.clone())),
                    ArrayItem::Holes { index, .. } => {
                        return Err(problem_err(Problem::ArgsHaveHole {
                            index: BigInt::from(index),
                        }));
                    }
                }
            }
            Ok(out)
        }
        RuntimeValue::RuntimeArray(arr) => {
            let mut out = Vec::with_capacity(arr.size());
            let mut cursor = 0usize;
            for (idx, elem) in arr.entries() {
                if *idx > cursor {
                    return Err(problem_err(Problem::ArgsHaveHole {
                        index: BigInt::from(cursor),
                    }));
                }
                out.push(elem.clone());
                cursor = *idx + 1;
            }
            if arr.len() > cursor {
                return Err(problem_err(Problem::ArgsHaveHole {
                    index: BigInt::from(cursor),
                }));
            }
            Ok(out)
        }
        other => Err(problem_err(Problem::PartWrongClass {
            part: Wtf8String::from("arguments"),
            expected: vec![Wtf8String::from("Array")],
            class_name: Wtf8String::from(other.class_name().as_ref()),
        })),
    }
}

fn eval_arith(
    left: &RuntimeValue,
    right: &RuntimeValue,
    method: &'static str,
    verb: &'static str,
    int_fn: fn(&BigInt, &BigInt) -> Result<BigInt, RuntimeError>,
    float_fn: fn(f64, f64) -> f64,
) -> Result<RuntimeValue, RuntimeError> {
    match left {
        RuntimeValue::Data(Value::Int(a)) => match right {
            RuntimeValue::Data(Value::Int(b)) => {
                Ok(RuntimeValue::Data(Value::checked_int(int_fn(a, b)?)?))
            }
            _ => Err(problem_err(Problem::OperandClassesDiffer {
                verb: Wtf8String::from(verb),
                first_class_name: Wtf8String::from("Int"),
                second_class_name: Wtf8String::from(right.class_name().as_ref()),
            })),
        },
        RuntimeValue::Data(Value::Float(a)) => match right {
            RuntimeValue::Data(Value::Float(b)) => {
                Ok(RuntimeValue::Data(Value::Float(float_fn(*a, *b))))
            }
            _ => Err(problem_err(Problem::OperandClassesDiffer {
                verb: Wtf8String::from(verb),
                first_class_name: Wtf8String::from("Float"),
                second_class_name: Wtf8String::from(right.class_name().as_ref()),
            })),
        },
        // `FabricIntrinsics.#callBinary` always reports `ClassLacksMethod`
        // (even for `Object` receivers such as `stdout` or `Int`).
        _ => Err(problem_err(Problem::ClassLacksMethod {
            name: Wtf8String::from(method),
            class_name: Wtf8String::from(left.class_name().as_ref()),
        })),
    }
}

/// ECMA-262 `Number::exponentiate` (JS `**`), matching `FabricFloat`.
fn js_pow(base: f64, exp: f64) -> f64 {
    flan_util::float_pow(base, exp)
}

/// Sterbenz-safe ECMA-262 `Math.round`, matching `FabricFloat._model_round`.
fn js_round(x: f64) -> f64 {
    if !x.is_finite() || x == 0.0 {
        return x;
    }
    if (-0.5..0.0).contains(&x) {
        return -0.0;
    }
    let fl = x.floor();
    if x - fl >= 0.5 { fl + 1.0 } else { fl }
}

fn check_int_bits(val: &BigInt) -> Result<(), RuntimeError> {
    if val.bits() > MAX_INT_BITS {
        return Err(RuntimeError::int_too_large());
    }
    Ok(())
}

fn int_add(a: &BigInt, b: &BigInt) -> Result<BigInt, RuntimeError> {
    let out = a + b;
    check_int_bits(&out)?;
    Ok(out)
}

fn int_sub(a: &BigInt, b: &BigInt) -> Result<BigInt, RuntimeError> {
    let out = a - b;
    check_int_bits(&out)?;
    Ok(out)
}

fn int_mul(a: &BigInt, b: &BigInt) -> Result<BigInt, RuntimeError> {
    let ab = a.bits();
    let bb = b.bits();
    if ab != 0 && bb != 0 && ab.saturating_add(bb).saturating_sub(1) > MAX_INT_BITS {
        return Err(RuntimeError::int_too_large());
    }
    let out = a * b;
    check_int_bits(&out)?;
    Ok(out)
}

fn int_div(a: &BigInt, b: &BigInt) -> Result<BigInt, RuntimeError> {
    if b.sign() == Sign::NoSign {
        return Err(problem_err(Problem::DivisionByZero {}));
    }
    Ok(a / b)
}

fn int_rem(a: &BigInt, b: &BigInt) -> Result<BigInt, RuntimeError> {
    if b.sign() == Sign::NoSign {
        return Err(problem_err(Problem::DivisionByZero {}));
    }
    Ok(a % b)
}

fn int_pow(base: &BigInt, exp: &BigInt) -> Result<BigInt, RuntimeError> {
    if exp.sign() == Sign::Minus {
        return Err(problem_err(Problem::NegativeExponent {
            exponent: exp.clone(),
        }));
    }
    if exp.sign() == Sign::NoSign {
        return Ok(BigInt::from(1));
    }
    if base.sign() == Sign::NoSign || *base == BigInt::from(1) {
        return Ok(base.clone());
    }
    if *base == BigInt::from(-1) {
        return Ok(BigInt::from(if exp.bit(0) { -1 } else { 1 }));
    }
    if *exp >= BigInt::from(MAX_INT_BITS) {
        return Err(RuntimeError::int_too_large());
    }
    let exp_u32: u32 = exp.try_into().map_err(|_| RuntimeError::int_too_large())?;
    let base_min_bits = base.bits().saturating_sub(1);
    if (exp_u32 as u64).saturating_mul(base_min_bits) > MAX_INT_BITS {
        return Err(RuntimeError::int_too_large());
    }
    let out = base.pow(exp_u32);
    check_int_bits(&out)?;
    Ok(out)
}

fn ordering_symbol(ord: Ordering) -> RuntimeValue {
    let s = match ord {
        Ordering::Less => "<",
        Ordering::Equal => "==",
        Ordering::Greater => ">",
    };
    RuntimeValue::Data(Value::symbol(s).expect("ordering symbol fits within MAX_SYMBOL_LENGTH"))
}

fn intra_compare_symbol(cmp: IntraCompare) -> Option<RuntimeValue> {
    match cmp {
        IntraCompare::Less => Some(RuntimeValue::Data(
            Value::symbol("<").expect("ordering symbol fits within MAX_SYMBOL_LENGTH"),
        )),
        IntraCompare::Equal => Some(RuntimeValue::Data(
            Value::symbol("==").expect("ordering symbol fits within MAX_SYMBOL_LENGTH"),
        )),
        IntraCompare::Greater => Some(RuntimeValue::Data(
            Value::symbol(">").expect("ordering symbol fits within MAX_SYMBOL_LENGTH"),
        )),
        IntraCompare::Unordered => None,
    }
}

/// Evaluates `target[key]`. Returns `Ok(None)` (`void`) when index/key is absent.
pub(crate) fn eval_index(
    target: &RuntimeValue,
    key: &RuntimeValue,
) -> Result<Option<RuntimeValue>, RuntimeError> {
    match target {
        RuntimeValue::Data(Value::Array(arr)) => {
            let idx = expect_index_int(key)?;
            Ok(idx
                .and_then(|i| arr.get(i))
                .cloned()
                .map(RuntimeValue::Data))
        }
        RuntimeValue::RuntimeArray(arr) => {
            let idx = expect_index_int(key)?;
            Ok(idx.and_then(|i| arr.get(i)).cloned())
        }
        RuntimeValue::Data(Value::String(s)) => {
            let idx = expect_index_int(key)?;
            Ok(idx.and_then(|i| s.code_points().nth(i)).map(|cp| {
                let mut buf = Wtf8Buf::new();
                let _ = buf.push_code_point(cp);
                RuntimeValue::Data(Value::String(buf.into_string()))
            }))
        }
        RuntimeValue::Data(Value::Blob(bytes)) => {
            let idx = expect_index_int(key)?;
            Ok(idx
                .and_then(|i| bytes.get(i))
                .map(|&b| RuntimeValue::Data(Value::int(b))))
        }
        RuntimeValue::Data(Value::Record(rec)) => {
            let k = expect_record_key(key)?;
            Ok(rec.get(k).cloned().map(RuntimeValue::Data))
        }
        RuntimeValue::RuntimeRecord(map) => {
            let k = expect_record_key(key)?;
            Ok(map.get(k).cloned())
        }
        _ => Err(missing_method_error(target, &Wtf8String::from("op []"))),
    }
}

fn expect_index_int(key: &RuntimeValue) -> Result<Option<usize>, RuntimeError> {
    match key {
        RuntimeValue::Data(Value::Int(n)) => {
            if n.sign() == Sign::Minus {
                return Ok(None);
            }
            Ok(usize::try_from(n.as_bigint()).ok())
        }
        _ => Err(problem_err(Problem::IndexNotInt {
            class_name: Wtf8String::from(key.class_name().as_ref()),
        })),
    }
}

fn expect_record_key(key: &RuntimeValue) -> Result<&Wtf8String, RuntimeError> {
    match key {
        RuntimeValue::Data(Value::Symbol(s)) => Ok(s.as_wtf8()),
        RuntimeValue::Data(Value::String(s)) => Ok(s),
        _ => Err(problem_err(Problem::RecordKeyWrongClass {
            class_name: Wtf8String::from(key.class_name().as_ref()),
        })),
    }
}

/// Evaluates a getter access `target.name`.
pub(crate) fn eval_getter(
    target: &RuntimeValue,
    name: &Wtf8String,
) -> Result<Option<RuntimeValue>, EvalError> {
    if name.as_str() == Some("class") {
        return Ok(Some(RuntimeValue::Class(target.class_object())));
    }
    if name.as_str() == Some("iota")
        && let Some(iota) = target.object_iota()
    {
        return Ok(Some(RuntimeValue::Iota(iota)));
    }

    match (target, name.as_str()) {
        (RuntimeValue::Iota(iota), Some("name")) => Ok(iota
            .name
            .clone()
            .map(|n| RuntimeValue::Data(Value::String(n)))),
        (RuntimeValue::Iota(iota), Some("sequence")) => {
            Ok(Some(RuntimeValue::Data(Value::int(iota.id))))
        }
        (RuntimeValue::Class(cls), Some("name")) => {
            Ok(Some(RuntimeValue::Data(Value::symbol(cls.name_wtf8())?)))
        }
        (RuntimeValue::Class(cls), Some("superclass")) => {
            Ok(cls.superclass().map(RuntimeValue::Class))
        }
        (RuntimeValue::Intrinsics { .. }, Some("Array")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Array),
        ))),
        (RuntimeValue::Intrinsics { .. }, Some("Any")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Any),
        ))),
        (RuntimeValue::Intrinsics { .. }, Some("Breaker")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Breaker),
        ))),
        (RuntimeValue::Intrinsics { .. }, Some("Class")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Class),
        ))),
        (RuntimeValue::Intrinsics { .. }, Some("Error")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Error),
        ))),
        (RuntimeValue::Intrinsics { .. }, Some("FileSystem")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::FileSystem),
        ))),
        (RuntimeValue::Intrinsics { .. }, Some("Function")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Function),
        ))),
        (RuntimeValue::Intrinsics { .. }, Some("InputStream")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::InputStream),
        ))),
        (RuntimeValue::Intrinsics { .. }, Some("Intrinsics")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Intrinsics),
        ))),
        (RuntimeValue::Intrinsics { .. }, Some("OutputStream")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::OutputStream),
        ))),
        (RuntimeValue::Intrinsics { .. }, Some("Record")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Record),
        ))),
        (RuntimeValue::Intrinsics { .. }, Some("Terminal")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Terminal),
        ))),
        (
            RuntimeValue::Intrinsics {
                exit: Some(exit), ..
            },
            Some("exit"),
        ) => Ok(Some(RuntimeValue::Breaker(exit.clone()))),
        (RuntimeValue::DataFormat(df), Some("name")) => Ok(Some(RuntimeValue::Data(
            Value::symbol(df.name()).expect("data format name fits MAX_SYMBOL_LENGTH"),
        ))),
        (RuntimeValue::Debugger(d), Some("format")) => {
            Ok(Some(RuntimeValue::DebuggerFormat(d.format())))
        }
        (RuntimeValue::DebuggerFormat(_), Some("name")) => Ok(Some(RuntimeValue::Data(
            Value::symbol("debuggerFormat").expect("debuggerFormat fits MAX_SYMBOL_LENGTH"),
        ))),
        (RuntimeValue::Terminal(t), Some("isPresent")) => {
            Ok(Some(RuntimeValue::Data(Value::Boolean(t.is_present()))))
        }
        (RuntimeValue::BuiltinFn(bf), Some("name")) => Ok(Some(RuntimeValue::Data(
            Value::symbol(bf.name()).expect("builtin function name fits MAX_SYMBOL_LENGTH"),
        ))),
        (RuntimeValue::Guard(gh), Some("name")) => {
            Ok(Some(RuntimeValue::Data(Value::symbol(gh.name.clone())?)))
        }
        (RuntimeValue::Error(e), Some("problem")) => Ok(Some(e.problem.clone())),
        (RuntimeValue::Error(e), Some("cause")) => Ok(e
            .cause
            .as_ref()
            .map(|c| RuntimeValue::Error(std::sync::Arc::clone(c)))),
        (RuntimeValue::Error(e), Some("stack")) => Ok(Some(RuntimeValue::Data(e.stack_value()))),
        (RuntimeValue::Function(f), Some("name")) => {
            let fname = f
                .name
                .clone()
                .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
            Ok(Some(RuntimeValue::Data(Value::symbol(fname)?)))
        }
        (RuntimeValue::OutputStream(s), Some("isTerminal")) => {
            Ok(Some(RuntimeValue::Data(Value::Boolean(s.is_terminal()))))
        }
        (RuntimeValue::OutputStream(s), Some("columns")) => {
            Ok(s.columns().map(|c| RuntimeValue::Data(Value::int(c))))
        }
        (RuntimeValue::InputStream(s), Some("isTerminal")) => {
            Ok(Some(RuntimeValue::Data(Value::Boolean(s.is_terminal()))))
        }
        (RuntimeValue::RewindableInputStream(s), Some("isTerminal")) => {
            Ok(Some(RuntimeValue::Data(Value::Boolean(s.is_terminal()))))
        }
        (RuntimeValue::RewindableInputStream(s), Some("location")) => {
            let loc = s.location();
            let mut map = BTreeMap::new();
            map.insert(Wtf8String::from("byte"), Value::int(loc.byte));
            map.insert(Wtf8String::from("column"), Value::int(loc.column));
            map.insert(Wtf8String::from("line"), Value::int(loc.line));
            Ok(Some(RuntimeValue::Data(Value::Record(
                flan_data_model::FabricRecord::from_map(map)
                    .expect("location keys are short ASCII identifiers"),
            ))))
        }
        (RuntimeValue::StreamMark(m), Some("isLive")) => {
            Ok(Some(RuntimeValue::Data(Value::Boolean(m.is_live()))))
        }
        (RuntimeValue::Data(Value::Array(arr)), Some("length")) => {
            Ok(Some(RuntimeValue::Data(Value::int(arr.len()))))
        }
        (RuntimeValue::Data(Value::Array(arr)), Some("size")) => {
            Ok(Some(RuntimeValue::Data(Value::int(arr.size()))))
        }
        (RuntimeValue::RuntimeArray(arr), Some("length")) => {
            Ok(Some(RuntimeValue::Data(Value::int(arr.len()))))
        }
        (RuntimeValue::RuntimeArray(arr), Some("size")) => {
            Ok(Some(RuntimeValue::Data(Value::int(arr.size()))))
        }
        (RuntimeValue::Data(Value::Record(rec)), Some("size")) => {
            Ok(Some(RuntimeValue::Data(Value::int(rec.len()))))
        }
        (RuntimeValue::RuntimeRecord(map), Some("size")) => {
            Ok(Some(RuntimeValue::Data(Value::int(map.len()))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("length" | "size")) => {
            Ok(Some(RuntimeValue::Data(Value::int(s.code_point_len()))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("displayWidth")) => Ok(Some(
            RuntimeValue::Data(Value::int(flan_text_width::display_width_wtf8(s))),
        )),
        (RuntimeValue::Data(Value::Blob(b)), Some("length" | "size")) => {
            Ok(Some(RuntimeValue::Data(Value::int(b.len()))))
        }
        (RuntimeValue::Data(Value::Symbol(s)), Some("string")) => {
            Ok(Some(RuntimeValue::Data(Value::String(s.as_wtf8().clone()))))
        }
        (RuntimeValue::Data(Value::Pickle(p)), Some("tag")) => {
            Ok(Some(RuntimeValue::Data(Value::symbol(p.tag().clone())?)))
        }
        (RuntimeValue::Data(Value::Pickle(p)), Some("payload")) => {
            Ok(Some(RuntimeValue::Data(p.payload().clone())))
        }
        (RuntimeValue::RuntimePickle(p), Some("tag")) => {
            Ok(Some(RuntimeValue::Data(Value::symbol(p.0.clone())?)))
        }
        (RuntimeValue::RuntimePickle(p), Some("payload")) => Ok(Some(p.1.clone())),
        (RuntimeValue::Data(Value::Hash { tag, .. }), Some("tag")) => {
            Ok(Some(RuntimeValue::Data(Value::Symbol(tag.clone()))))
        }
        (RuntimeValue::Data(Value::Hash { payload, .. }), Some("blob")) => {
            Ok(Some(RuntimeValue::Data(Value::Blob(payload.clone()))))
        }
        (RuntimeValue::Data(Value::Quant { unit, .. }), Some("unit")) => {
            Ok(Some(RuntimeValue::Data(Value::Symbol(unit.clone()))))
        }
        (RuntimeValue::Data(Value::Quant { value, .. }), Some("value")) => {
            Ok(Some(RuntimeValue::Data(match value {
                QuantNumber::Int(n) => Value::Int(n.clone()),
                QuantNumber::Float(x) => Value::Float(*x),
            })))
        }
        (RuntimeValue::Data(Value::Message(m)), Some("name")) => {
            Ok(Some(RuntimeValue::Data(Value::symbol(m.name().clone())?)))
        }
        (RuntimeValue::Data(Value::Message(m)), Some("args")) => {
            Ok(Some(RuntimeValue::Data(Value::Array(m.args().clone()))))
        }
        (RuntimeValue::Data(Value::Message(m)), Some("keywords")) => Ok(Some(RuntimeValue::Data(
            Value::Record(m.keywords().clone()),
        ))),
        (RuntimeValue::RuntimeMessage(m), Some("name")) => {
            Ok(Some(RuntimeValue::Data(Value::symbol(m.name.clone())?)))
        }
        (RuntimeValue::RuntimeMessage(m), Some("args")) => Ok(Some(m.args.clone())),
        (RuntimeValue::RuntimeMessage(m), Some("keywords")) => Ok(Some(m.keywords.clone())),
        _ => {
            let mut full = Wtf8Buf::from("get ");
            full.push_wtf8(name);
            let full_name = full.into_string();
            if let Some(msg) = unsupported_builtin_method(target, &full_name) {
                return Err(EvalError::Unsupported(msg));
            }
            Err(EvalError::Runtime(missing_method_error(target, &full_name)))
        }
    }
}

/// Evaluates a built-in method call `target.name(args..., keywords...)`,
/// locating argument errors lazily via `resolve_arg_span` (avoiding per-call
/// span `Vec` allocations on the non-error path).
#[allow(clippy::too_many_arguments)]
pub(crate) fn eval_method_call(
    target: &RuntimeValue,
    name: &Wtf8String,
    args: &[RuntimeValue],
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
    resolve_arg_span: &dyn Fn(usize) -> Option<Span>,
    next_iota_id: &mut i64,
    heap: &crate::heap::SessionHeap,
    interrupt: Option<&InterruptSource>,
) -> Result<Option<RuntimeValue>, EvalError> {
    let at_arg = |err: RuntimeError, idx_1based: usize| -> EvalError {
        let is_arg_error = matches!(
            err.problem().tag().as_str(),
            Some(
                "core.problem.ArgWrongClass@1"
                    | "core.problem.ArgNegative@1"
                    | "core.problem.ArgOutOfRange@1"
                    | "core.problem.ArgHasHole@1"
                    | "core.problem.ArgWrongValue@1"
                    | "core.problem.SliceBoundNotInt@1"
                    | "core.problem.SliceStartNegative@1"
                    | "core.problem.SliceEndBeforeStart@1"
                    | "core.problem.NotAClass@1"
                    | "core.problem.AsTargetNotClass@1"
            )
        );
        if is_arg_error && let Some(sp) = resolve_arg_span(idx_1based) {
            EvalError::Runtime(err.with_span(sp))
        } else {
            EvalError::Runtime(err)
        }
    };

    let check_arg_count = |mname: &Wtf8String,
                           min: usize,
                           max: Option<usize>,
                           actual: usize|
     -> Result<(), RuntimeError> {
        check_positional_count(mname, min, max, actual)?;
        check_no_keywords(mname, keywords)
    };

    // Handle `get <name>` invoked via method syntax `x."get length"()`.
    if let Some(s) = name.as_str()
        && let Some(getter) = s.strip_prefix("get ")
    {
        let getter_name = Wtf8String::from(getter);
        let res = eval_getter(target, &getter_name)?;
        check_arg_count(name, 0, Some(0), args.len())?;
        return Ok(res);
    }

    // Universal comparison, bracket, and coercion methods.
    match name.as_str() {
        Some("op :==:") => {
            check_arg_count(name, 1, Some(1), args.len())?;
            return Ok(Some(RuntimeValue::Data(Value::Boolean(
                target.data_equals(&args[0])?,
            ))));
        }
        Some("op :<=>:") => {
            check_arg_count(name, 1, Some(1), args.len())?;
            if target.type_key() != args[0].type_key() {
                return Err(EvalError::Runtime(problem_err(
                    Problem::ComparedClassesDiffer {
                        first_class_name: Wtf8String::from(target.class_name().as_ref()),
                        second_class_name: Wtf8String::from(args[0].class_name().as_ref()),
                    },
                )));
            }
            return Ok(Some(ordering_symbol(target.data_compare(&args[0])?)));
        }
        Some("op ==") => {
            check_arg_count(name, 1, Some(1), args.len())?;
            return Ok(Some(RuntimeValue::Data(Value::Boolean(
                target.intra_equals(&args[0])?,
            ))));
        }
        Some("op <=>") => {
            check_arg_count(name, 1, Some(1), args.len())?;
            return Ok(intra_compare_symbol(target.intra_compare(&args[0])?));
        }
        Some("op []") => {
            // Check receiver supports `op []` BEFORE checking arg count,
            // matching `MethodCaller.js` (missing method wins over arg count).
            let supports_index = matches!(
                target,
                RuntimeValue::Data(
                    Value::Array(_) | Value::String(_) | Value::Blob(_) | Value::Record(_)
                ) | RuntimeValue::RuntimeArray(_)
                    | RuntimeValue::RuntimeRecord(_)
            );
            if !supports_index {
                return Err(EvalError::Runtime(missing_method_error(target, name)));
            }
            check_arg_count(name, 1, Some(1), args.len())?;
            return eval_index(target, &args[0]).map_err(|e| at_arg(e, 1));
        }
        Some("op as") => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let RuntimeValue::Class(ref cls) = args[0] else {
                return Ok(None);
            };
            return eval_op_as(target, cls).map_err(EvalError::Runtime);
        }
        _ => {}
    }

    match (target, name.as_str()) {
        // Class methods (`accepts`, `assertAccepts`, `op instanceof from`, `op as from`, `op new`).
        (RuntimeValue::Class(cls), Some("accepts")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                cls.is_instance(&args[0]),
            ))))
        }
        (RuntimeValue::Class(cls), Some("assertAccepts")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            if !cls.is_instance(&args[0]) {
                return Err(EvalError::Runtime(problem_err(Problem::NotAccepted {
                    guard_name: Some(cls.name_wtf8()),
                    class_name: args[0].class_name_wtf8(),
                    span: None,
                })));
            }
            Ok(None)
        }
        (RuntimeValue::Class(cls), Some("op instanceof from")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                cls.is_instance(&args[0]),
            ))))
        }
        (RuntimeValue::Class(_), Some("op as from")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            Ok(None)
        }
        (RuntimeValue::Class(cls), Some("op new")) => {
            if matches!(cls, ClassObject::Class(BuiltinClass::RewindableInputStream)) {
                check_positional_count(name, 1, Some(1), args.len())?;
                check_no_keywords(name, keywords)?;
                let id = *next_iota_id;
                let wrapped = match &args[0] {
                    RuntimeValue::InputStream(s) => {
                        *next_iota_id += 1;
                        crate::streams::RewindableInputStreamHandle::wrap_input(id, s)
                    }
                    RuntimeValue::RewindableInputStream(s) => {
                        *next_iota_id += 1;
                        crate::streams::RewindableInputStreamHandle::wrap_rewindable(id, s)
                    }
                    other => {
                        return Err(at_arg(
                            arg_wrong_class(name, 1, &["InputStream"], other.class_name().as_ref()),
                            1,
                        ));
                    }
                };
                return Ok(Some(RuntimeValue::RewindableInputStream(wrapped)));
            }
            Err(EvalError::Runtime(problem_err(Problem::NotConstructable {
                class_name: cls.name_wtf8(),
            })))
        }

        // DataFormat methods.
        (RuntimeValue::DataFormat(df), _) => {
            if let Some(res) = crate::formats::eval_data_format_method(
                *df,
                name,
                args,
                keywords,
                next_iota_id,
                interrupt,
                at_arg,
            ) {
                return res;
            }
            if let Some(msg) = unsupported_builtin_method(target, name) {
                return Err(EvalError::Unsupported(msg));
            }
            Err(EvalError::Runtime(missing_method_error(target, name)))
        }

        // Intrinsics methods.
        (RuntimeValue::Intrinsics { exit: Some(_), .. }, Some("iota")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            let id = *next_iota_id;
            *next_iota_id += 1;
            Ok(Some(RuntimeValue::Iota(IotaObject { id, name: None })))
        }
        (RuntimeValue::Intrinsics { .. }, Some("emptyArray")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let count = expect_nonneg_int_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            if count > MAX_ARRAY_LENGTH {
                return Err(EvalError::Runtime(RuntimeError::array_too_long()));
            }
            let mut builder = FabricArrayBuilder::new();
            builder.push_holes(count as u64)?;
            Ok(Some(RuntimeValue::Data(Value::Array(builder.build()))))
        }
        (RuntimeValue::Intrinsics { .. }, Some("array")) => {
            check_no_keywords(name, keywords)?;
            let mut builder = RuntimeArrayBuilder::new();
            for arg in args {
                builder.push(arg.clone())?;
            }
            Ok(Some(builder.finish()?))
        }
        (RuntimeValue::Intrinsics { .. }, Some("record")) => {
            check_no_keywords(name, keywords)?;
            if !args.len().is_multiple_of(2) {
                return Err(EvalError::Runtime(problem_err(Problem::ArgsUnpaired {
                    callee: Wtf8String::from("method"),
                    name: name.clone(),
                    actual: BigInt::from(args.len()),
                    single: false,
                })));
            }
            let mut map = BTreeMap::new();
            for (idx, chunk) in args.as_chunks::<2>().0.iter().enumerate() {
                let pos = idx * 2 + 1;
                let key = expect_key_class(name, pos, &chunk[0]).map_err(|e| at_arg(e, pos))?;
                map.insert(key, chunk[1].clone());
            }
            Ok(Some(RuntimeValue::from_record_map(map)?))
        }
        (RuntimeValue::Intrinsics { .. }, Some("pickle")) => {
            check_arg_count(name, 2, Some(2), args.len())?;
            let RuntimeValue::Data(Value::Symbol(ref tag)) = args[0] else {
                return Err(at_arg(
                    problem_err(Problem::PartWrongClass {
                        part: Wtf8String::from("pickle tag"),
                        expected: vec![Wtf8String::from("Symbol")],
                        class_name: Wtf8String::from(args[0].class_name().as_ref()),
                    }),
                    1,
                ));
            };
            Ok(Some(RuntimeValue::from_pickle(
                tag.as_wtf8().clone(),
                args[1].clone(),
            )?))
        }
        (RuntimeValue::Intrinsics { .. }, Some("message")) => {
            check_arg_count(name, 2, Some(3), args.len())?;
            let RuntimeValue::Data(Value::Symbol(ref msg_name)) = args[0] else {
                return Err(EvalError::Runtime(problem_err(Problem::PartWrongClass {
                    part: Wtf8String::from("message name"),
                    expected: vec![Wtf8String::from("Symbol")],
                    class_name: Wtf8String::from(args[0].class_name().as_ref()),
                })));
            };
            if !matches!(
                &args[1],
                RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)
            ) {
                return Err(EvalError::Runtime(problem_err(Problem::PartWrongClass {
                    part: Wtf8String::from("arguments"),
                    expected: vec![Wtf8String::from("Array")],
                    class_name: Wtf8String::from(args[1].class_name().as_ref()),
                })));
            }
            // Validate keywords' class BEFORE scanning `args` for holes,
            // matching `FabricMessage` construction order in the JS reference.
            if let Some(kw) = args.get(2)
                && !is_record(kw)
            {
                return Err(EvalError::Runtime(problem_err(Problem::PartWrongClass {
                    part: Wtf8String::from("keyword arguments"),
                    expected: vec![Wtf8String::from("Record")],
                    class_name: Wtf8String::from(kw.class_name().as_ref()),
                })));
            }
            check_dense_array_no_holes(&args[1])?;
            Ok(Some(RuntimeValue::from_message_containers(
                msg_name.as_wtf8().clone(),
                args[1].clone(),
                args.get(2).cloned(),
            )?))
        }
        (RuntimeValue::Intrinsics { .. }, Some(op_name)) if op_name.starts_with("infix ") => {
            let bin = match op_name {
                "infix +" => Some(BinaryOp::Add),
                "infix -" => Some(BinaryOp::Sub),
                "infix *" => Some(BinaryOp::Mul),
                "infix /" => Some(BinaryOp::Div),
                "infix %" => Some(BinaryOp::Rem),
                "infix **" => Some(BinaryOp::Pow),
                "infix &" => Some(BinaryOp::BitAnd),
                "infix |" => Some(BinaryOp::BitOr),
                "infix ^" => Some(BinaryOp::BitXor),
                "infix <<" => Some(BinaryOp::Shl),
                "infix >>" => Some(BinaryOp::Shr),
                "infix as" => Some(BinaryOp::As),
                "infix instanceof" => Some(BinaryOp::InstanceOf),
                "infix :==:" => Some(BinaryOp::DataEq),
                "infix :!=:" => Some(BinaryOp::DataNe),
                "infix :<:" => Some(BinaryOp::DataLt),
                "infix :<=:" => Some(BinaryOp::DataLe),
                "infix :>:" => Some(BinaryOp::DataGt),
                "infix :>=:" => Some(BinaryOp::DataGe),
                "infix :<=>:" => Some(BinaryOp::DataCmp),
                "infix ==" => Some(BinaryOp::Eq),
                "infix !=" => Some(BinaryOp::Ne),
                "infix <" => Some(BinaryOp::Lt),
                "infix <=" => Some(BinaryOp::Le),
                "infix >" => Some(BinaryOp::Gt),
                "infix >=" => Some(BinaryOp::Ge),
                "infix <=>" => Some(BinaryOp::Cmp),
                _ => None,
            };
            if let Some(op) = bin {
                check_arg_count(name, 2, Some(2), args.len())?;
                eval_binary(op, &args[0], &args[1]).map_err(|e| at_arg(e, 2))
            } else if let Some(msg) = unsupported_builtin_method(target, name) {
                Err(EvalError::Unsupported(msg))
            } else {
                Err(EvalError::Runtime(missing_method_error(target, name)))
            }
        }

        // OutputStream methods (`stdout`, `stderr`).
        (RuntimeValue::OutputStream(stream), Some("printStr")) => {
            check_positional_count(name, 1, Some(1), args.len())?;
            check_allowed_keywords(name, keywords, &["style"])?;
            stream.check_open()?;
            match &args[0] {
                RuntimeValue::Data(Value::String(s)) => {
                    let Some(utf8) = s.as_str() else {
                        return Err(at_arg(
                            problem_err(Problem::UnpairedSurrogateNotPrintable {}),
                            1,
                        ));
                    };
                    if let Some(style_val) = keywords.get(&Wtf8String::from("style")) {
                        let rendered = crate::formats::render_styled_print_str(utf8, style_val)?;
                        stream.print_str(rendered.as_bytes())?;
                    } else {
                        stream.print_str(utf8.as_bytes())?;
                    }
                    Ok(None)
                }
                other => Err(at_arg(
                    arg_wrong_class(name, 1, &["String"], other.class_name().as_ref()),
                    1,
                )),
            }
        }
        (RuntimeValue::OutputStream(stream), Some("writeBytes")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            match &args[0] {
                RuntimeValue::Data(Value::Blob(bytes)) => {
                    stream.write_bytes(bytes)?;
                    Ok(None)
                }
                other => Err(at_arg(
                    arg_wrong_class(name, 1, &["Blob"], other.class_name().as_ref()),
                    1,
                )),
            }
        }
        (RuntimeValue::OutputStream(stream), Some("close")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            stream.close();
            Ok(None)
        }

        // InputStream methods (`stdin`, opened read files).
        (RuntimeValue::InputStream(stream), Some("readByte")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            Ok(stream
                .read_byte()?
                .map(|b| RuntimeValue::Data(Value::int(b))))
        }
        (RuntimeValue::InputStream(stream), Some("readBytes")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let count =
                expect_stream_count_with_open(name, 1, &args[0], || stream.check_open(), &at_arg)?;
            if count == 0 {
                return Ok(Some(RuntimeValue::Data(Value::blob(Vec::new()))));
            }
            Ok(stream
                .read_bytes(count)?
                .map(|bytes| RuntimeValue::Data(Value::blob(bytes))))
        }
        (RuntimeValue::InputStream(stream), Some("readSome")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let max_bytes =
                expect_stream_count_with_open(name, 1, &args[0], || stream.check_open(), &at_arg)?;
            if max_bytes == 0 {
                return Ok(Some(RuntimeValue::Data(Value::blob(Vec::new()))));
            }
            Ok(stream
                .read_some(max_bytes)?
                .map(|bytes| RuntimeValue::Data(Value::blob(bytes))))
        }
        (RuntimeValue::InputStream(stream), Some("readAll")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            Ok(Some(RuntimeValue::Data(Value::blob(stream.read_all()?))))
        }
        (RuntimeValue::InputStream(stream), Some("close")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            stream.close();
            Ok(None)
        }

        // RewindableInputStream methods.
        (RuntimeValue::RewindableInputStream(stream), Some("readByte")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            Ok(stream
                .read_byte()?
                .map(|b| RuntimeValue::Data(Value::int(b))))
        }
        (RuntimeValue::RewindableInputStream(stream), Some("readBytes")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let count =
                expect_stream_count_with_open(name, 1, &args[0], || stream.check_open(), &at_arg)?;
            if count == 0 {
                return Ok(Some(RuntimeValue::Data(Value::blob(Vec::new()))));
            }
            Ok(stream
                .read_bytes(count)?
                .map(|bytes| RuntimeValue::Data(Value::blob(bytes))))
        }
        (RuntimeValue::RewindableInputStream(stream), Some("readSome")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let max_bytes =
                expect_stream_count_with_open(name, 1, &args[0], || stream.check_open(), &at_arg)?;
            if max_bytes == 0 {
                return Ok(Some(RuntimeValue::Data(Value::blob(Vec::new()))));
            }
            Ok(stream
                .read_some(max_bytes)?
                .map(|bytes| RuntimeValue::Data(Value::blob(bytes))))
        }
        (RuntimeValue::RewindableInputStream(stream), Some("readAll")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            Ok(Some(RuntimeValue::Data(Value::blob(stream.read_all()?))))
        }
        (RuntimeValue::RewindableInputStream(stream), Some("mark")) => {
            check_positional_count(name, 0, Some(0), args.len())?;
            check_allowed_keywords(name, keywords, &["maxBytes"])?;
            let max_bytes = if let Some(val) = keywords.get(&Wtf8String::from("maxBytes")) {
                let RuntimeValue::Data(Value::Int(n)) = val else {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                        key: Wtf8String::from("maxBytes"),
                        expected: vec![Wtf8String::from("Int")],
                        class_name: Wtf8String::from(val.class_name().as_ref()),
                        subject: Wtf8String::from("keyword"),
                    })));
                };
                if n.sign() == Sign::Minus {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionNegative {
                        subject: Wtf8String::from("keyword"),
                        key: Wtf8String::from("maxBytes"),
                        value: n.as_bigint().clone(),
                    })));
                }
                usize::try_from(n.as_bigint()).ok()
            } else {
                None
            };
            let id = *next_iota_id;
            let mark = stream.mark(id, max_bytes)?;
            *next_iota_id += 1;
            Ok(Some(RuntimeValue::StreamMark(mark)))
        }
        (RuntimeValue::RewindableInputStream(stream), Some("close")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            stream.close();
            Ok(None)
        }

        // StreamMark methods.
        (RuntimeValue::StreamMark(mark), Some("rewind")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            mark.rewind()?;
            Ok(None)
        }
        (RuntimeValue::StreamMark(mark), Some("release")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            mark.release();
            Ok(None)
        }

        // FileSystem methods.
        (RuntimeValue::FileSystem(fs), Some("openRead")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let RuntimeValue::Data(Value::String(path)) = &args[0] else {
                return Err(at_arg(
                    arg_wrong_class(name, 1, &["String"], args[0].class_name().as_ref()),
                    1,
                ));
            };
            let id = *next_iota_id;
            let stream = fs.open_read(path, id)?;
            *next_iota_id += 1;
            Ok(Some(RuntimeValue::InputStream(stream)))
        }
        (RuntimeValue::FileSystem(fs), Some("openWrite")) => {
            check_positional_count(name, 1, Some(1), args.len())?;
            check_allowed_keywords(name, keywords, &["append"])?;
            let RuntimeValue::Data(Value::String(path)) = &args[0] else {
                return Err(at_arg(
                    arg_wrong_class(name, 1, &["String"], args[0].class_name().as_ref()),
                    1,
                ));
            };
            let append = if let Some(val) = keywords.get(&Wtf8String::from("append")) {
                let RuntimeValue::Data(Value::Boolean(b)) = val else {
                    return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                        key: Wtf8String::from("append"),
                        expected: vec![Wtf8String::from("Boolean")],
                        class_name: Wtf8String::from(val.class_name().as_ref()),
                        subject: Wtf8String::from("keyword"),
                    })));
                };
                *b
            } else {
                false
            };
            let id = *next_iota_id;
            let stream = fs.open_write(path, append, id)?;
            *next_iota_id += 1;
            Ok(Some(RuntimeValue::OutputStream(stream)))
        }

        // FormatReader methods.
        (RuntimeValue::FormatReader(reader), Some("read")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            Ok(reader.read()?.map(RuntimeValue::Data))
        }

        // Debugger methods (`debugger`).
        (RuntimeValue::Debugger(_), Some("inspect")) => {
            crate::formats::eval_debugger_inspect(name, args, keywords, heap, interrupt)
        }
        (RuntimeValue::Debugger(_), Some("inspectTo")) => {
            crate::formats::eval_debugger_inspect_to(name, args, keywords, heap, interrupt, &at_arg)
        }

        // DebuggerFormat methods (`debugger.format`).
        (RuntimeValue::DebuggerFormat(_), Some("write")) => {
            crate::formats::eval_debugger_format_write(
                name, args, keywords, heap, interrupt, &at_arg,
            )
        }

        // Terminal methods (`terminal`).
        (RuntimeValue::Terminal(term), Some("queryBackground")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            Ok(term
                .query_background()
                .map(|color| RuntimeValue::Data(Value::string(color))))
        }

        // Int methods.
        (RuntimeValue::Data(Value::Int(_)), Some("op +")) => {
            check_arg_count(name, 0, Some(1), args.len())?;
            if args.is_empty() {
                Ok(Some(eval_unary(UnaryOp::Pos, target)?))
            } else {
                Ok(eval_binary(BinaryOp::Add, target, &args[0])?)
            }
        }
        (RuntimeValue::Data(Value::Int(_)), Some("op -")) => {
            check_arg_count(name, 0, Some(1), args.len())?;
            if args.is_empty() {
                Ok(Some(eval_unary(UnaryOp::Neg, target)?))
            } else {
                Ok(eval_binary(BinaryOp::Sub, target, &args[0])?)
            }
        }
        (RuntimeValue::Data(Value::Int(_)), Some("op *")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            Ok(eval_binary(BinaryOp::Mul, target, &args[0])?)
        }
        (RuntimeValue::Data(Value::Int(_)), Some("op /")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            Ok(eval_binary(BinaryOp::Div, target, &args[0])?)
        }
        (RuntimeValue::Data(Value::Int(_)), Some("op %")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            Ok(eval_binary(BinaryOp::Rem, target, &args[0])?)
        }
        (RuntimeValue::Data(Value::Int(_)), Some("op **")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            Ok(eval_binary(BinaryOp::Pow, target, &args[0])?)
        }
        (RuntimeValue::Data(Value::Int(_)), Some("op ~")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            Ok(Some(eval_unary(UnaryOp::BitNot, target)?))
        }
        (RuntimeValue::Data(Value::Int(_)), Some("op &")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            Ok(eval_binary(BinaryOp::BitAnd, target, &args[0])?)
        }
        (RuntimeValue::Data(Value::Int(_)), Some("op |")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            Ok(eval_binary(BinaryOp::BitOr, target, &args[0])?)
        }
        (RuntimeValue::Data(Value::Int(_)), Some("op ^")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            Ok(eval_binary(BinaryOp::BitXor, target, &args[0])?)
        }
        (RuntimeValue::Data(Value::Int(_)), Some("op <<")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            Ok(eval_binary(BinaryOp::Shl, target, &args[0])?)
        }
        (RuntimeValue::Data(Value::Int(_)), Some("op >>")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            Ok(eval_binary(BinaryOp::Shr, target, &args[0])?)
        }

        // Float methods.
        (RuntimeValue::Data(Value::Float(x)), Some("floor")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            Ok(Some(RuntimeValue::Data(Value::Float(x.floor()))))
        }
        (RuntimeValue::Data(Value::Float(x)), Some("ceil")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            Ok(Some(RuntimeValue::Data(Value::Float(x.ceil()))))
        }
        (RuntimeValue::Data(Value::Float(x)), Some("round")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            Ok(Some(RuntimeValue::Data(Value::Float(js_round(*x)))))
        }
        (RuntimeValue::Data(Value::Float(x)), Some("trunc")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            Ok(Some(RuntimeValue::Data(Value::Float(x.trunc()))))
        }
        (RuntimeValue::Data(Value::Float(_)), Some("op +")) => {
            check_arg_count(name, 0, Some(1), args.len())?;
            if args.is_empty() {
                Ok(Some(eval_unary(UnaryOp::Pos, target)?))
            } else {
                Ok(eval_binary(BinaryOp::Add, target, &args[0])?)
            }
        }
        (RuntimeValue::Data(Value::Float(_)), Some("op -")) => {
            check_arg_count(name, 0, Some(1), args.len())?;
            if args.is_empty() {
                Ok(Some(eval_unary(UnaryOp::Neg, target)?))
            } else {
                Ok(eval_binary(BinaryOp::Sub, target, &args[0])?)
            }
        }
        (RuntimeValue::Data(Value::Float(_)), Some("op *")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            Ok(eval_binary(BinaryOp::Mul, target, &args[0])?)
        }
        (RuntimeValue::Data(Value::Float(_)), Some("op /")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            Ok(eval_binary(BinaryOp::Div, target, &args[0])?)
        }
        (RuntimeValue::Data(Value::Float(_)), Some("op %")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            Ok(eval_binary(BinaryOp::Rem, target, &args[0])?)
        }
        (RuntimeValue::Data(Value::Float(_)), Some("op **")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            Ok(eval_binary(BinaryOp::Pow, target, &args[0])?)
        }

        // Boolean methods.
        (RuntimeValue::Data(Value::Boolean(_)), Some("op !")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            Ok(Some(eval_unary(UnaryOp::Not, target)?))
        }

        // String methods.
        (RuntimeValue::Data(Value::String(s)), Some("keys")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            let keys: Vec<Value> = (0..s.code_point_len()).map(Value::int).collect();
            Ok(Some(RuntimeValue::Data(Value::Array(
                FabricArray::from_values(keys)?,
            ))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("op [..]" | "op [..!]")) => {
            check_arg_count(name, 1, Some(2), args.len())?;
            let cp_len = s.code_point_len();
            let (from, to) = compute_slice_range(name, &args[0], args.get(1), cp_len, &at_arg)?;
            if from == 0 && to == cp_len {
                return Ok(Some(target.clone()));
            }
            let sliced = s.slice_code_points(from, to);
            Ok(Some(RuntimeValue::Data(Value::String(sliced))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("startsWith")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let item = expect_string_item_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                s.as_bytes().starts_with(item.as_bytes()),
            ))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("endsWith")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let item = expect_string_item_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                s.as_bytes().ends_with(item.as_bytes()),
            ))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("startsWithSeq")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_string_search_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                s.as_bytes().starts_with(seq.as_bytes()),
            ))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("endsWithSeq")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_string_search_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                s.as_bytes().ends_with(seq.as_bytes()),
            ))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("locate")) => {
            check_positional_count(name, 1, Some(1), args.len())?;
            check_search_keywords(name, keywords)?;
            let item = expect_string_item_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            let cp_len = s.code_point_len();
            let from = parse_search_from(keywords, cp_len, 0)?;
            Ok(string_locate(s, item, from).map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("locateLast")) => {
            check_positional_count(name, 1, Some(1), args.len())?;
            check_search_keywords(name, keywords)?;
            let item = expect_string_item_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            let cp_len = s.code_point_len();
            let from = parse_search_from(keywords, cp_len, cp_len)?;
            Ok(string_locate_last(s, item, from).map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("locateSeq")) => {
            check_positional_count(name, 1, Some(1), args.len())?;
            check_search_keywords(name, keywords)?;
            let seq = expect_string_search_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            let cp_len = s.code_point_len();
            let from = parse_search_from(keywords, cp_len, 0)?;
            Ok(string_locate(s, seq, from).map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("locateLastSeq")) => {
            check_positional_count(name, 1, Some(1), args.len())?;
            check_search_keywords(name, keywords)?;
            let seq = expect_string_search_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            let cp_len = s.code_point_len();
            let from = parse_search_from(keywords, cp_len, cp_len)?;
            Ok(string_locate_last(s, seq, from).map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("split")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let sep = expect_string_search_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            let parts = string_split(s, sep)?;
            Ok(Some(RuntimeValue::Data(Value::Array(
                FabricArray::from_values(parts)?,
            ))))
        }

        // Blob methods.
        (RuntimeValue::Data(Value::Blob(bytes)), Some("keys")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            let keys: Vec<Value> = (0..bytes.len()).map(Value::int).collect();
            Ok(Some(RuntimeValue::Data(Value::Array(
                FabricArray::from_values(keys)?,
            ))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("op [..]" | "op [..!]")) => {
            check_arg_count(name, 1, Some(2), args.len())?;
            let (from, to) =
                compute_slice_range(name, &args[0], args.get(1), bytes.len(), &at_arg)?;
            if from == 0 && to == bytes.len() {
                return Ok(Some(target.clone()));
            }
            Ok(Some(RuntimeValue::Data(Value::blob(
                bytes[from..to].to_vec(),
            ))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("startsWith")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let b = expect_byte_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                bytes.first() == Some(&b),
            ))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("endsWith")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let b = expect_byte_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                bytes.last() == Some(&b),
            ))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("startsWithSeq")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_blob_search_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                bytes.starts_with(seq),
            ))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("endsWithSeq")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_blob_search_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                bytes.ends_with(seq),
            ))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("locate")) => {
            check_positional_count(name, 1, Some(1), args.len())?;
            check_search_keywords(name, keywords)?;
            let b = expect_byte_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            let from = parse_search_from(keywords, bytes.len(), 0)?;
            let found = bytes[from..].iter().position(|&x| x == b).map(|i| from + i);
            Ok(found.map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("locateLast")) => {
            check_positional_count(name, 1, Some(1), args.len())?;
            check_search_keywords(name, keywords)?;
            let b = expect_byte_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            let len = bytes.len();
            let from = parse_search_from(keywords, len, len)?;
            let found = if len == 0 {
                None
            } else {
                let end = from.min(len - 1);
                bytes[..=end].iter().rposition(|&x| x == b)
            };
            Ok(found.map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("locateSeq")) => {
            check_positional_count(name, 1, Some(1), args.len())?;
            check_search_keywords(name, keywords)?;
            let seq = expect_blob_search_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            let from = parse_search_from(keywords, bytes.len(), 0)?;
            let found = if seq.is_empty() {
                Some(from)
            } else {
                find_bytes_from(bytes, seq, from)
            };
            Ok(found.map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("locateLastSeq")) => {
            check_positional_count(name, 1, Some(1), args.len())?;
            check_search_keywords(name, keywords)?;
            let seq = expect_blob_search_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            let len = bytes.len();
            let from = parse_search_from(keywords, len, len)?;
            let found = if seq.is_empty() {
                Some(from)
            } else {
                rfind_bytes_from(bytes, seq, from)
            };
            Ok(found.map(|i| RuntimeValue::Data(Value::int(i))))
        }

        // Array methods.
        (
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
            Some("op [..]" | "op [..!]"),
        ) => {
            check_arg_count(name, 1, Some(2), args.len())?;
            let len = array_len(target);
            let (from, to) = compute_slice_range(name, &args[0], args.get(1), len, &at_arg)?;
            if from == 0 && to == len {
                return Ok(Some(target.clone()));
            }
            Ok(Some(slice_array(target, from, to)?))
        }
        (
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
            Some("startsWith"),
        ) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let ans = match array_get(target, 0) {
                Some(first) => first.data_equals(&args[0])?,
                None => false,
            };
            Ok(Some(RuntimeValue::Data(Value::Boolean(ans))))
        }
        (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_), Some("endsWith")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let len = array_len(target);
            let ans = if len == 0 {
                false
            } else {
                match array_get(target, len - 1) {
                    Some(last) => last.data_equals(&args[0])?,
                    None => false,
                }
            };
            Ok(Some(RuntimeValue::Data(Value::Boolean(ans))))
        }
        (
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
            Some("startsWithSeq"),
        ) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_dense_array_seq_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            let ans = seq.len() <= array_len(target) && array_matches_at(target, &seq, 0)?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(ans))))
        }
        (
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
            Some("endsWithSeq"),
        ) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_dense_array_seq_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            let len = array_len(target);
            let ans = seq.len() <= len && array_matches_at(target, &seq, len - seq.len())?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(ans))))
        }
        (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_), Some("locate")) => {
            check_positional_count(name, 1, Some(1), args.len())?;
            check_search_keywords(name, keywords)?;
            let len = array_len(target);
            let from = parse_search_from(keywords, len, 0)?;
            let found = array_locate(target, &args[0], from)?;
            Ok(found.map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
            Some("locateLast"),
        ) => {
            check_positional_count(name, 1, Some(1), args.len())?;
            check_search_keywords(name, keywords)?;
            let len = array_len(target);
            let from = parse_search_from(keywords, len, len)?;
            let found = array_locate_last(target, &args[0], from)?;
            Ok(found.map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
            Some("locateSeq"),
        ) => {
            check_positional_count(name, 1, Some(1), args.len())?;
            check_search_keywords(name, keywords)?;
            let seq = expect_dense_array_seq_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            let len = array_len(target);
            let from = parse_search_from(keywords, len, 0)?;
            let found = array_locate_seq(target, &seq, from)?;
            Ok(found.map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
            Some("locateLastSeq"),
        ) => {
            check_positional_count(name, 1, Some(1), args.len())?;
            check_search_keywords(name, keywords)?;
            let seq = expect_dense_array_seq_arg(name, &args[0]).map_err(|e| at_arg(e, 1))?;
            let len = array_len(target);
            let from = parse_search_from(keywords, len, len)?;
            let found = array_locate_last_seq(target, &seq, from)?;
            Ok(found.map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (RuntimeValue::Data(Value::Array(arr)), Some("keys")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            let mut keys = Vec::with_capacity(arr.size());
            for item in arr.items() {
                if let ArrayItem::Value { index, .. } = item {
                    keys.push(Value::int(index));
                }
            }
            Ok(Some(RuntimeValue::Data(Value::Array(
                FabricArray::from_values(keys)?,
            ))))
        }
        (RuntimeValue::RuntimeArray(arr), Some("keys")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            let keys: Vec<Value> = arr.entries().iter().map(|(i, _)| Value::int(*i)).collect();
            Ok(Some(RuntimeValue::Data(Value::Array(
                FabricArray::from_values(keys)?,
            ))))
        }
        (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_), Some("append")) => {
            check_no_keywords(name, keywords)?;
            if args.is_empty() {
                return Ok(Some(target.clone()));
            }
            if (array_len(target) as u64) + (args.len() as u64) > MAX_ARRAY_LENGTH as u64 {
                return Err(EvalError::Runtime(RuntimeError::array_too_long()));
            }
            let mut builder = RuntimeArrayBuilder::new();
            builder.extend_from_runtime(target)?;
            for arg in args {
                builder.push(arg.clone())?;
            }
            Ok(Some(builder.finish()?))
        }
        (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_), Some("concat")) => {
            check_no_keywords(name, keywords)?;
            let mut total_len = array_len(target) as u64;
            let mut count = if total_len == 0 { 0usize } else { 1usize };
            let mut non_empty = if total_len == 0 { None } else { Some(target) };
            for (idx, arg) in args.iter().enumerate() {
                if !is_array(arg) {
                    return Err(at_arg(
                        arg_wrong_class(name, idx + 1, &["Array"], arg.class_name().as_ref()),
                        idx + 1,
                    ));
                }
                let len = array_len(arg) as u64;
                if len != 0 {
                    non_empty = Some(arg);
                    count += 1;
                }
                total_len = total_len.saturating_add(len);
            }
            if count == 0 {
                return Ok(Some(target.clone()));
            }
            if count == 1 {
                return Ok(Some(non_empty.expect("one non-empty array").clone()));
            }
            if total_len > MAX_ARRAY_LENGTH as u64 {
                return Err(EvalError::Runtime(RuntimeError::array_too_long()));
            }
            let mut builder = RuntimeArrayBuilder::new();
            builder.extend_from_runtime(target)?;
            for arg in args {
                builder.extend_from_runtime(arg)?;
            }
            Ok(Some(builder.finish()?))
        }
        (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_), Some("with")) => {
            check_no_keywords(name, keywords)?;
            if args.len() == 1 {
                let _ = expect_array_index_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
                return Ok(Some(target.clone()));
            }
            if !args.len().is_multiple_of(2) {
                return Err(EvalError::Runtime(problem_err(Problem::ArgsUnpaired {
                    callee: Wtf8String::from("method"),
                    name: name.clone(),
                    actual: BigInt::from(args.len()),
                    single: true,
                })));
            }
            let mut changes = OrderedChanges::new();
            let mut len = array_len(target);
            for (idx, chunk) in args.as_chunks::<2>().0.iter().enumerate() {
                let pos = idx * 2 + 1;
                let i = expect_array_index_arg(name, pos, &chunk[0]).map_err(|e| at_arg(e, pos))?;
                len = len.max(i + 1);
                changes.set(i, Some(chunk[1].clone()));
            }
            Ok(Some(array_with_changes(target, changes, len)?))
        }
        (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_), Some("without")) => {
            check_no_keywords(name, keywords)?;
            let mut changes = OrderedChanges::new();
            let mut len = array_len(target);
            for (idx, arg) in args.iter().enumerate() {
                let pos = idx + 1;
                let i = expect_array_index_arg(name, pos, arg).map_err(|e| at_arg(e, pos))?;
                len = len.max(i + 1);
                changes.set(i, None);
            }
            Ok(Some(array_with_changes(target, changes, len)?))
        }
        (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_), Some("overlay")) => {
            check_no_keywords(name, keywords)?;
            let mut len = array_len(target);
            let mut count = if array_size(target) == 0 {
                0usize
            } else {
                1usize
            };
            let mut only = if count == 0 { None } else { Some(target) };
            for (idx, arg) in args.iter().enumerate() {
                if !is_array(arg) {
                    return Err(at_arg(
                        arg_wrong_class(name, idx + 1, &["Array"], arg.class_name().as_ref()),
                        idx + 1,
                    ));
                }
                if array_size(arg) != 0 {
                    only = Some(arg);
                    count += 1;
                }
                len = len.max(array_len(arg));
            }
            if count <= 1 {
                let sole = if count == 0 {
                    target
                } else {
                    only.expect("one array with elements")
                };
                if array_len(sole) == len {
                    return Ok(Some(sole.clone()));
                }
            }
            let mut changes = OrderedChanges::new();
            for arg in args {
                match arg {
                    RuntimeValue::Data(Value::Array(a)) => {
                        for item in a.items() {
                            if let ArrayItem::Value { index, value } = item {
                                changes.set(index, Some(RuntimeValue::Data(value.clone())));
                            }
                        }
                    }
                    RuntimeValue::RuntimeArray(a) => {
                        for (index, val) in a.entries() {
                            changes.set(*index, Some(val.clone()));
                        }
                    }
                    _ => unreachable!("overlay arguments already validated"),
                }
            }
            Ok(Some(array_with_changes(target, changes, len)?))
        }

        // Record methods.
        (RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_), Some("keys")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            let map = record_map(target);
            let keys: Vec<Value> = map
                .into_keys()
                .map(Value::symbol)
                .collect::<Result<_, _>>()?;
            Ok(Some(RuntimeValue::Data(Value::Array(
                FabricArray::from_values(keys)?,
            ))))
        }
        (RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_), Some("with")) => {
            check_no_keywords(name, keywords)?;
            if args.len() == 1 {
                let _ = expect_key_class(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
                return Ok(Some(target.clone()));
            }
            if !args.len().is_multiple_of(2) {
                return Err(EvalError::Runtime(problem_err(Problem::ArgsUnpaired {
                    callee: Wtf8String::from("method"),
                    name: name.clone(),
                    actual: BigInt::from(args.len()),
                    single: true,
                })));
            }
            let mut pairs = OrderedChanges::new();
            for (idx, chunk) in args.as_chunks::<2>().0.iter().enumerate() {
                let pos = idx * 2 + 1;
                let key = expect_key_class(name, pos, &chunk[0]).map_err(|e| at_arg(e, pos))?;
                pairs.set(key, chunk[1].clone());
            }
            Ok(Some(record_with_pairs(target, pairs)?))
        }
        (
            RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
            Some("without"),
        ) => {
            check_no_keywords(name, keywords)?;
            let mut keys = Vec::with_capacity(args.len());
            for (idx, arg) in args.iter().enumerate() {
                let pos = idx + 1;
                keys.push(expect_key_class(name, pos, arg).map_err(|e| at_arg(e, pos))?);
            }
            Ok(Some(record_without_keys(target, keys)?))
        }
        (
            RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
            Some("overlay"),
        ) => {
            check_no_keywords(name, keywords)?;
            for (idx, arg) in args.iter().enumerate() {
                if !is_record(arg) {
                    return Err(at_arg(
                        arg_wrong_class(name, idx + 1, &["Record"], arg.class_name().as_ref()),
                        idx + 1,
                    ));
                }
            }
            Ok(Some(record_overlay(target, args)?))
        }

        _ => {
            if let Some(msg) = unsupported_builtin_method(target, name) {
                return Err(EvalError::Unsupported(msg));
            }
            Err(EvalError::Runtime(missing_method_error(target, name)))
        }
    }
}

/// Implementation of `Record.overlay`: reuses the single non-empty record
/// when at most one operand is non-empty, and otherwise builds a fresh merged
/// record without comparing replaced values.
fn record_overlay(
    target: &RuntimeValue,
    others: &[RuntimeValue],
) -> Result<RuntimeValue, RuntimeError> {
    let mut count = usize::from(record_len(target) != 0);
    let mut non_empty = if count == 0 { None } else { Some(target) };
    for arg in others {
        if record_len(arg) != 0 {
            non_empty = Some(arg);
            count += 1;
        }
    }
    if count == 0 {
        return Ok(target.clone());
    }
    if count == 1 {
        return Ok(non_empty.expect("one non-empty record").clone());
    }
    let mut map = record_map(target);
    for arg in others {
        map.extend(record_map(arg));
    }
    RuntimeValue::from_record_map(map)
}

fn arg_wrong_class(
    name: &Wtf8String,
    index: usize,
    expected: &[&str],
    class_name: &str,
) -> RuntimeError {
    problem_err(Problem::ArgWrongClass {
        callee: Wtf8String::from("method"),
        name: name.clone(),
        index: BigInt::from(index),
        expected: expected.iter().map(|s| Wtf8String::from(*s)).collect(),
        class_name: Wtf8String::from(class_name),
    })
}

pub(crate) fn check_positional_count(
    name: &Wtf8String,
    min: usize,
    max: Option<usize>,
    actual: usize,
) -> Result<(), RuntimeError> {
    if actual < min || max.is_some_and(|mx| actual > mx) {
        return Err(problem_err(Problem::ArgCount {
            callee: Wtf8String::from("method"),
            name: Some(name.clone()),
            min: BigInt::from(min),
            max: max.map(BigInt::from),
            actual: BigInt::from(actual),
        }));
    }
    Ok(())
}

pub(crate) fn check_no_keywords(
    name: &Wtf8String,
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
) -> Result<(), RuntimeError> {
    if !keywords.is_empty() {
        return Err(problem_err(Problem::KeywordUnknown {
            callee: Wtf8String::from("method"),
            name: Some(name.clone()),
            keys: keywords.keys().cloned().collect(),
        }));
    }
    Ok(())
}

fn expect_stream_count_with_open(
    name: &Wtf8String,
    index: usize,
    arg: &RuntimeValue,
    check_open: impl FnOnce() -> Result<(), RuntimeError>,
    at_arg: &impl Fn(RuntimeError, usize) -> EvalError,
) -> Result<usize, EvalError> {
    let RuntimeValue::Data(Value::Int(n)) = arg else {
        return Err(at_arg(
            arg_wrong_class(name, index, &["Int"], arg.class_name().as_ref()),
            index,
        ));
    };
    check_open().map_err(EvalError::Runtime)?;
    if n.sign() == Sign::Minus {
        return Err(at_arg(
            problem_err(Problem::ArgNegative {
                callee: Wtf8String::from("method"),
                name: name.clone(),
                index: BigInt::from(index),
                value: n.as_bigint().clone(),
            }),
            index,
        ));
    }
    Ok(usize::try_from(n.as_bigint()).unwrap_or(usize::MAX))
}

/// Checks that a method takes each keyword given. The error names every one
/// which it does not, in key order.
pub(crate) fn check_allowed_keywords(
    name: &Wtf8String,
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
    allowed: &[&str],
) -> Result<(), RuntimeError> {
    if keywords
        .keys()
        .any(|k| !k.as_str().is_some_and(|s| allowed.contains(&s)))
    {
        let keys: Vec<Wtf8String> = keywords
            .keys()
            .filter(|k| !k.as_str().is_some_and(|s| allowed.contains(&s)))
            .cloned()
            .collect();
        return Err(problem_err(Problem::KeywordUnknown {
            callee: Wtf8String::from("method"),
            name: Some(name.clone()),
            keys,
        }));
    }
    Ok(())
}

fn expect_nonneg_int_arg(
    name: &Wtf8String,
    index: usize,
    arg: &RuntimeValue,
) -> Result<usize, RuntimeError> {
    match arg {
        RuntimeValue::Data(Value::Int(n)) => {
            if n.sign() == Sign::Minus {
                return Err(problem_err(Problem::ArgNegative {
                    callee: Wtf8String::from("method"),
                    name: name.clone(),
                    index: BigInt::from(index),
                    value: n.as_bigint().clone(),
                }));
            }
            usize::try_from(n.as_bigint()).map_err(|_| RuntimeError::array_too_long())
        }
        other => Err(arg_wrong_class(
            name,
            index,
            &["Int"],
            other.class_name().as_ref(),
        )),
    }
}

fn expect_array_index_arg(
    name: &Wtf8String,
    index: usize,
    arg: &RuntimeValue,
) -> Result<usize, RuntimeError> {
    let i = expect_nonneg_int_arg(name, index, arg)?;
    if i >= MAX_ARRAY_LENGTH {
        return Err(RuntimeError::array_too_long());
    }
    Ok(i)
}

/// Applies ordered `(key, value)` updates to a record with `FabricRecord.withPairs`
/// semantics: checks whether any entry changes in first-seen key order via
/// `data_equals` (reusing `target` when unchanged), and validates symbol key
/// lengths only when constructing a new record.
fn record_with_pairs(
    target: &RuntimeValue,
    pairs: OrderedChanges<Wtf8String, RuntimeValue>,
) -> Result<RuntimeValue, EvalError> {
    let mut changed = false;
    for (key, value) in pairs.entries() {
        match record_get(target, key) {
            Some(current) => {
                if !current.data_equals(value)? {
                    changed = true;
                    break;
                }
            }
            None => {
                changed = true;
                break;
            }
        }
    }
    if !changed {
        return Ok(target.clone());
    }
    let mut map = record_map(target);
    for (key, value) in pairs.into_entries() {
        map.insert(key, value);
    }
    Ok(RuntimeValue::from_record_map(map)?)
}

/// Removes `keys` from a record with `FabricRecord._model_without` semantics,
/// reusing `target` when no given key is present.
fn record_without_keys(
    target: &RuntimeValue,
    keys: impl IntoIterator<Item = Wtf8String>,
) -> Result<RuntimeValue, EvalError> {
    let mut to_remove = HashSet::new();
    for key in keys {
        if record_contains_key(target, &key) {
            to_remove.insert(key);
        }
    }
    if to_remove.is_empty() {
        return Ok(target.clone());
    }
    let mut map = record_map(target);
    for key in to_remove {
        map.remove(&key);
    }
    Ok(RuntimeValue::from_record_map(map)?)
}

fn expect_key_class(
    name: &Wtf8String,
    index: usize,
    arg: &RuntimeValue,
) -> Result<Wtf8String, RuntimeError> {
    match arg {
        RuntimeValue::Data(Value::Symbol(s)) => Ok(s.as_wtf8().clone()),
        RuntimeValue::Data(Value::String(s)) => Ok(s.clone()),
        other => Err(arg_wrong_class(
            name,
            index,
            &["Symbol", "String"],
            other.class_name().as_ref(),
        )),
    }
}

fn compute_slice_range(
    name: &Wtf8String,
    start: &RuntimeValue,
    end: Option<&RuntimeValue>,
    length: usize,
    at_arg: &dyn Fn(RuntimeError, usize) -> EvalError,
) -> Result<(usize, usize), EvalError> {
    let start_val = match start {
        RuntimeValue::Data(Value::Int(n)) => n.as_bigint(),
        other => {
            return Err(at_arg(
                problem_err(Problem::SliceBoundNotInt {
                    bound: Wtf8String::from("start"),
                    class_name: Wtf8String::from(other.class_name().as_ref()),
                }),
                1,
            ));
        }
    };
    if start_val.sign() == Sign::Minus {
        return Err(at_arg(
            problem_err(Problem::SliceStartNegative {
                start: start_val.clone(),
            }),
            1,
        ));
    }
    let big_len = BigInt::from(length);
    let from = if start_val < &big_len {
        usize::try_from(start_val).expect("0 <= start < length fits in usize")
    } else {
        length
    };
    let Some(end_arg) = end else {
        return Ok((from, length));
    };
    let end_val = match end_arg {
        RuntimeValue::Data(Value::Int(n)) => n.as_bigint(),
        other => {
            return Err(at_arg(
                problem_err(Problem::SliceBoundNotInt {
                    bound: Wtf8String::from("end"),
                    class_name: Wtf8String::from(other.class_name().as_ref()),
                }),
                2,
            ));
        }
    };
    if end_val < start_val {
        return Err(at_arg(
            problem_err(Problem::SliceEndBeforeStart {
                start: start_val.clone(),
                end: end_val.clone(),
            }),
            2,
        ));
    }
    let stop = if name.as_str() == Some("op [..]") {
        end_val + BigInt::from(1)
    } else {
        end_val.clone()
    };
    let to = if stop < big_len {
        usize::try_from(&stop).expect("0 <= stop < length fits in usize")
    } else {
        length
    };
    Ok((from, to))
}

fn check_search_keywords(
    method_name: &Wtf8String,
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
) -> Result<(), RuntimeError> {
    if keywords.keys().any(|k| k.as_str() != Some("from")) {
        let keys: Vec<Wtf8String> = keywords
            .keys()
            .filter(|key| key.as_str() != Some("from"))
            .cloned()
            .collect();
        return Err(problem_err(Problem::KeywordUnknown {
            callee: Wtf8String::from("method"),
            name: Some(method_name.clone()),
            keys,
        }));
    }
    Ok(())
}

fn parse_search_from(
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
    length: usize,
    absent: usize,
) -> Result<usize, RuntimeError> {
    let Some(fv) = keywords.get(&Wtf8String::from("from")) else {
        return Ok(absent);
    };
    let RuntimeValue::Data(Value::Int(n)) = fv else {
        return Err(problem_err(Problem::OptionWrongClass {
            key: Wtf8String::from("from"),
            expected: vec![Wtf8String::from("Int")],
            class_name: Wtf8String::from(fv.class_name().as_ref()),
            subject: Wtf8String::from("keyword"),
        }));
    };
    if n.sign() == Sign::Minus {
        return Err(problem_err(Problem::OptionNegative {
            key: Wtf8String::from("from"),
            value: n.as_bigint().clone(),
            subject: Wtf8String::from("keyword"),
        }));
    }
    let big_len = BigInt::from(length);
    if n.as_bigint() > &big_len {
        Ok(length)
    } else {
        Ok(usize::try_from(n.as_bigint()).expect("0 <= from <= length fits in usize"))
    }
}

fn expect_string_item_arg<'a>(
    name: &Wtf8String,
    arg: &'a RuntimeValue,
) -> Result<&'a Wtf8String, RuntimeError> {
    let RuntimeValue::Data(Value::String(s)) = arg else {
        return Err(arg_wrong_class(
            name,
            1,
            &["String"],
            arg.class_name().as_ref(),
        ));
    };
    let cp_len = s.code_point_len();
    if cp_len != 1 {
        return Err(problem_err(Problem::ArgWrongValue {
            callee: Wtf8String::from("method"),
            name: name.clone(),
            index: BigInt::from(1),
            expected: Wtf8String::from("a one-code-point `string`"),
            actual: Wtf8String::from(format!("a `string` of {cp_len} code points")),
        }));
    }
    Ok(s)
}

fn expect_string_search_arg<'a>(
    name: &Wtf8String,
    arg: &'a RuntimeValue,
) -> Result<&'a Wtf8String, RuntimeError> {
    let RuntimeValue::Data(Value::String(s)) = arg else {
        return Err(arg_wrong_class(
            name,
            1,
            &["String"],
            arg.class_name().as_ref(),
        ));
    };
    Ok(s)
}

fn expect_byte_arg(name: &Wtf8String, arg: &RuntimeValue) -> Result<u8, RuntimeError> {
    let RuntimeValue::Data(Value::Int(n)) = arg else {
        return Err(arg_wrong_class(
            name,
            1,
            &["Int"],
            arg.class_name().as_ref(),
        ));
    };
    let v = n.as_bigint();
    if v.sign() == Sign::Minus || v > &BigInt::from(255) {
        return Err(problem_err(Problem::ArgOutOfRange {
            callee: Wtf8String::from("method"),
            name: name.clone(),
            index: BigInt::from(1),
            min: BigInt::from(0),
            max: BigInt::from(255),
            value: v.clone(),
        }));
    }
    Ok(u8::try_from(v).expect("0..=255 fits in u8"))
}

fn expect_blob_search_arg<'a>(
    name: &Wtf8String,
    arg: &'a RuntimeValue,
) -> Result<&'a [u8], RuntimeError> {
    let RuntimeValue::Data(Value::Blob(b)) = arg else {
        return Err(arg_wrong_class(
            name,
            1,
            &["Blob"],
            arg.class_name().as_ref(),
        ));
    };
    Ok(b.as_ref())
}

fn expect_dense_array_seq_arg(
    name: &Wtf8String,
    arg: &RuntimeValue,
) -> Result<Vec<RuntimeValue>, RuntimeError> {
    match arg {
        RuntimeValue::Data(Value::Array(arr)) => {
            if arr.size() != arr.len() {
                for item in arr.items() {
                    if let ArrayItem::Holes { index, .. } = item {
                        return Err(problem_err(Problem::ArgHasHole {
                            callee: Wtf8String::from("method"),
                            name: name.clone(),
                            index: BigInt::from(1),
                            hole: BigInt::from(index),
                        }));
                    }
                }
            }
            let mut out = Vec::with_capacity(arr.len());
            for item in arr.items() {
                if let ArrayItem::Value { value, .. } = item {
                    out.push(RuntimeValue::Data(value.clone()));
                }
            }
            Ok(out)
        }
        RuntimeValue::RuntimeArray(arr) => {
            if arr.size() != arr.len() {
                let mut expected_idx = 0usize;
                for (index, _) in arr.entries() {
                    if *index != expected_idx {
                        return Err(problem_err(Problem::ArgHasHole {
                            callee: Wtf8String::from("method"),
                            name: name.clone(),
                            index: BigInt::from(1),
                            hole: BigInt::from(expected_idx),
                        }));
                    }
                    expected_idx += 1;
                }
                return Err(problem_err(Problem::ArgHasHole {
                    callee: Wtf8String::from("method"),
                    name: name.clone(),
                    index: BigInt::from(1),
                    hole: BigInt::from(expected_idx),
                }));
            }
            Ok(arr.entries().iter().map(|(_, v)| v.clone()).collect())
        }
        other => Err(arg_wrong_class(
            name,
            1,
            &["Array"],
            other.class_name().as_ref(),
        )),
    }
}

fn find_bytes_from(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() {
        return Some(from.min(haystack.len()));
    }
    if needle.len() > haystack.len() || from > haystack.len() - needle.len() {
        return None;
    }
    haystack[from..]
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|i| from + i)
}

fn rfind_bytes_from(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if needle.is_empty() {
        return Some(from.min(haystack.len()));
    }
    if needle.len() > haystack.len() {
        return None;
    }
    let max_start = from.min(haystack.len() - needle.len());
    (0..=max_start)
        .rev()
        .find(|&at| &haystack[at..at + needle.len()] == needle)
}

fn wtf8_cp_index_to_byte(s: &Wtf8String, cp_index: usize) -> usize {
    let bytes = s.as_bytes();
    let mut byte_idx = 0usize;
    let mut cps = 0usize;
    while cps < cp_index {
        let Some((_, next)) = flan_util::decode_wtf8_next(bytes, byte_idx) else {
            break;
        };
        byte_idx = next;
        cps += 1;
    }
    byte_idx
}

fn wtf8_byte_to_cp_index(s: &Wtf8String, target_byte: usize) -> usize {
    let bytes = s.as_bytes();
    let mut byte_idx = 0usize;
    let mut cps = 0usize;
    while byte_idx < target_byte {
        let Some((_, next)) = flan_util::decode_wtf8_next(bytes, byte_idx) else {
            break;
        };
        byte_idx = next;
        cps += 1;
    }
    cps
}

fn string_locate(haystack: &Wtf8String, needle: &Wtf8String, from_cp: usize) -> Option<usize> {
    if needle.is_empty() {
        return Some(from_cp);
    }
    let start_byte = wtf8_cp_index_to_byte(haystack, from_cp);
    let found_byte = find_bytes_from(haystack.as_bytes(), needle.as_bytes(), start_byte)?;
    Some(wtf8_byte_to_cp_index(haystack, found_byte))
}

fn string_locate_last(haystack: &Wtf8String, needle: &Wtf8String, from_cp: usize) -> Option<usize> {
    if needle.is_empty() {
        return Some(from_cp);
    }
    let start_byte = wtf8_cp_index_to_byte(haystack, from_cp);
    let found_byte = rfind_bytes_from(haystack.as_bytes(), needle.as_bytes(), start_byte)?;
    Some(wtf8_byte_to_cp_index(haystack, found_byte))
}

fn string_split(s: &Wtf8String, sep: &Wtf8String) -> Result<Vec<Value>, RuntimeError> {
    if sep.is_empty() {
        let mut parts = Vec::with_capacity(s.code_point_len());
        for cp in s.code_points() {
            let mut buf = Wtf8Buf::new();
            buf.push_code_point(cp).expect("valid code point");
            parts.push(Value::String(buf.into_string()));
        }
        return Ok(parts);
    }
    let hay = s.as_bytes();
    let ned = sep.as_bytes();
    let mut parts = Vec::new();
    let mut start = 0usize;
    while let Some(at) = find_bytes_from(hay, ned, start) {
        if parts.len() >= MAX_ARRAY_LENGTH {
            return Err(RuntimeError::array_too_long());
        }
        parts.push(Value::String(wtf8_from_valid_bytes(&hay[start..at])));
        start = at + ned.len();
    }
    if parts.len() >= MAX_ARRAY_LENGTH {
        return Err(RuntimeError::array_too_long());
    }
    if start == 0 {
        parts.push(Value::String(s.clone()));
    } else {
        parts.push(Value::String(wtf8_from_valid_bytes(&hay[start..])));
    }
    Ok(parts)
}

fn wtf8_from_valid_bytes(bytes: &[u8]) -> Wtf8String {
    if let Ok(s) = std::str::from_utf8(bytes) {
        return Wtf8String::from(s);
    }
    let mut buf = Wtf8Buf::with_capacity(bytes.len());
    let mut i = 0usize;
    while let Some((cp, next)) = flan_util::decode_wtf8_next(bytes, i) {
        buf.push_code_point(cp).expect("valid WTF-8 slice");
        i = next;
    }
    debug_assert_eq!(i, bytes.len());
    buf.into_string()
}

fn slice_array(
    target: &RuntimeValue,
    from: usize,
    to: usize,
) -> Result<RuntimeValue, RuntimeError> {
    let mut builder = RuntimeArrayBuilder::new();
    let new_len = to - from;
    if new_len == 0 {
        return builder.finish();
    }
    match target {
        RuntimeValue::Data(Value::Array(arr)) => {
            let mut cursor = from;
            for item in arr.items() {
                match item {
                    ArrayItem::Value { index, value } => {
                        if index >= to {
                            break;
                        }
                        if index >= from {
                            if index > cursor {
                                builder.push_holes(index - cursor)?;
                            }
                            builder.push(RuntimeValue::Data(value.clone()))?;
                            cursor = index + 1;
                        }
                    }
                    ArrayItem::Holes { index, .. } => {
                        if index >= to {
                            break;
                        }
                    }
                }
            }
            if to > cursor {
                builder.push_holes(to - cursor)?;
            }
        }
        RuntimeValue::RuntimeArray(arr) => {
            let mut cursor = from;
            for (index, val) in arr.entries() {
                if *index >= to {
                    break;
                }
                if *index >= from {
                    if *index > cursor {
                        builder.push_holes(*index - cursor)?;
                    }
                    builder.push(val.clone())?;
                    cursor = *index + 1;
                }
            }
            if to > cursor {
                builder.push_holes(to - cursor)?;
            }
        }
        _ => unreachable!("slice_array expects Array"),
    }
    builder.finish()
}

fn array_matches_at(
    target: &RuntimeValue,
    seq: &[RuntimeValue],
    at: usize,
) -> Result<bool, RuntimeError> {
    for (offset, expected) in seq.iter().enumerate() {
        match array_get(target, at + offset) {
            Some(ref actual) if actual.data_equals(expected)? => {}
            _ => return Ok(false),
        }
    }
    Ok(true)
}

fn array_locate(
    target: &RuntimeValue,
    item: &RuntimeValue,
    from: usize,
) -> Result<Option<usize>, RuntimeError> {
    match target {
        RuntimeValue::Data(Value::Array(arr)) => {
            for entry in arr.items() {
                if let ArrayItem::Value { index, value } = entry
                    && index >= from
                    && RuntimeValue::Data(value.clone()).data_equals(item)?
                {
                    return Ok(Some(index));
                }
            }
            Ok(None)
        }
        RuntimeValue::RuntimeArray(arr) => {
            for (index, val) in arr.entries() {
                if *index >= from && val.data_equals(item)? {
                    return Ok(Some(*index));
                }
            }
            Ok(None)
        }
        _ => unreachable!(),
    }
}

fn array_locate_last(
    target: &RuntimeValue,
    item: &RuntimeValue,
    from: usize,
) -> Result<Option<usize>, RuntimeError> {
    let mut found = None;
    match target {
        RuntimeValue::Data(Value::Array(arr)) => {
            for entry in arr.items() {
                match entry {
                    ArrayItem::Value { index, value } => {
                        if index > from {
                            break;
                        }
                        if RuntimeValue::Data(value.clone()).data_equals(item)? {
                            found = Some(index);
                        }
                    }
                    ArrayItem::Holes { index, .. } if index > from => break,
                    ArrayItem::Holes { .. } => {}
                }
            }
        }
        RuntimeValue::RuntimeArray(arr) => {
            for (index, val) in arr.entries() {
                if *index > from {
                    break;
                }
                if val.data_equals(item)? {
                    found = Some(*index);
                }
            }
        }
        _ => unreachable!(),
    }
    Ok(found)
}

fn array_locate_seq(
    target: &RuntimeValue,
    seq: &[RuntimeValue],
    from: usize,
) -> Result<Option<usize>, RuntimeError> {
    if seq.is_empty() {
        return Ok(Some(from));
    }
    let len = array_len(target);
    if seq.len() > len {
        return Ok(None);
    }
    let last = len - seq.len();
    match target {
        RuntimeValue::Data(Value::Array(arr)) => {
            for entry in arr.items() {
                match entry {
                    ArrayItem::Value { index, .. } => {
                        if index > last {
                            break;
                        }
                        if index >= from && array_matches_at(target, seq, index)? {
                            return Ok(Some(index));
                        }
                    }
                    ArrayItem::Holes { index, .. } if index > last => break,
                    ArrayItem::Holes { .. } => {}
                }
            }
        }
        RuntimeValue::RuntimeArray(arr) => {
            for (index, _) in arr.entries() {
                if *index > last {
                    break;
                }
                if *index >= from && array_matches_at(target, seq, *index)? {
                    return Ok(Some(*index));
                }
            }
        }
        _ => unreachable!(),
    }
    Ok(None)
}

fn array_locate_last_seq(
    target: &RuntimeValue,
    seq: &[RuntimeValue],
    from: usize,
) -> Result<Option<usize>, RuntimeError> {
    if seq.is_empty() {
        return Ok(Some(from));
    }
    let len = array_len(target);
    if seq.len() > len {
        return Ok(None);
    }
    let last = from.min(len - seq.len());
    let mut found = None;
    match target {
        RuntimeValue::Data(Value::Array(arr)) => {
            for entry in arr.items() {
                match entry {
                    ArrayItem::Value { index, .. } => {
                        if index > last {
                            break;
                        }
                        if array_matches_at(target, seq, index)? {
                            found = Some(index);
                        }
                    }
                    ArrayItem::Holes { index, .. } if index > last => break,
                    ArrayItem::Holes { .. } => {}
                }
            }
        }
        RuntimeValue::RuntimeArray(arr) => {
            for (index, _) in arr.entries() {
                if *index > last {
                    break;
                }
                if array_matches_at(target, seq, *index)? {
                    found = Some(*index);
                }
            }
        }
        _ => unreachable!(),
    }
    Ok(found)
}

/// Insertion-ordered map preserving first-seen key order while letting later
/// assignments overwrite earlier values, matching JS `Map` and
/// `FabricArray.#Changes`.
struct OrderedChanges<K, V> {
    slots: HashMap<K, usize>,
    entries: Vec<(K, V)>,
}

impl<K: Eq + Hash + Clone, V> OrderedChanges<K, V> {
    pub(crate) fn new() -> Self {
        Self {
            slots: HashMap::new(),
            entries: Vec::new(),
        }
    }

    pub(crate) fn set(&mut self, key: K, value: V) {
        if let Some(&idx) = self.slots.get(&key) {
            self.entries[idx].1 = value;
        } else {
            let idx = self.entries.len();
            self.slots.insert(key.clone(), idx);
            self.entries.push((key, value));
        }
    }

    pub(crate) fn entries(&self) -> &[(K, V)] {
        &self.entries
    }

    pub(crate) fn into_entries(self) -> Vec<(K, V)> {
        self.entries
    }
}

fn is_array(val: &RuntimeValue) -> bool {
    matches!(
        val,
        RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)
    )
}

pub(crate) fn array_len(val: &RuntimeValue) -> usize {
    match val {
        RuntimeValue::Data(Value::Array(a)) => a.len(),
        RuntimeValue::RuntimeArray(a) => a.len(),
        _ => unreachable!(),
    }
}

pub(crate) fn array_size(val: &RuntimeValue) -> usize {
    match val {
        RuntimeValue::Data(Value::Array(a)) => a.size(),
        RuntimeValue::RuntimeArray(a) => a.size(),
        _ => unreachable!(),
    }
}

pub(crate) fn array_get(val: &RuntimeValue, index: usize) -> Option<RuntimeValue> {
    match val {
        RuntimeValue::Data(Value::Array(a)) => a.get(index).cloned().map(RuntimeValue::Data),
        RuntimeValue::RuntimeArray(a) => a.get(index).cloned(),
        _ => unreachable!(),
    }
}

fn array_with_changes(
    target: &RuntimeValue,
    changes: OrderedChanges<usize, Option<RuntimeValue>>,
    new_len: usize,
) -> Result<RuntimeValue, RuntimeError> {
    let mut changed = new_len != array_len(target);
    if !changed {
        for (index, new_val) in changes.entries() {
            let current = array_get(target, *index);
            let differs = match (new_val, current) {
                (None, None) => false,
                (None, Some(_)) | (Some(_), None) => true,
                (Some(elem), Some(cur)) => !cur.data_equals(elem)?,
            };
            if differs {
                changed = true;
                break;
            }
        }
    }
    if !changed {
        return Ok(target.clone());
    }
    let (_, mut map) = array_sparse_map(target);
    for (index, new_val) in changes.into_entries() {
        match new_val {
            Some(v) => {
                map.insert(index, v);
            }
            None => {
                map.remove(&index);
            }
        }
    }
    RuntimeArrayBuilder::from_sparse_map(new_len, map)
}

fn is_record(val: &RuntimeValue) -> bool {
    matches!(
        val,
        RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_)
    )
}

fn record_len(val: &RuntimeValue) -> usize {
    match val {
        RuntimeValue::Data(Value::Record(r)) => r.len(),
        RuntimeValue::RuntimeRecord(r) => r.len(),
        _ => unreachable!(),
    }
}

pub(crate) fn record_contains_key(val: &RuntimeValue, key: &Wtf8String) -> bool {
    match val {
        RuntimeValue::Data(Value::Record(r)) => r.get(key).is_some(),
        RuntimeValue::RuntimeRecord(r) => r.contains_key(key),
        _ => unreachable!(),
    }
}

fn record_get(val: &RuntimeValue, key: &Wtf8String) -> Option<RuntimeValue> {
    match val {
        RuntimeValue::Data(Value::Record(r)) => r.get(key).cloned().map(RuntimeValue::Data),
        RuntimeValue::RuntimeRecord(r) => r.get(key).cloned(),
        _ => unreachable!(),
    }
}

fn array_sparse_map(val: &RuntimeValue) -> (usize, BTreeMap<usize, RuntimeValue>) {
    match val {
        RuntimeValue::Data(Value::Array(arr)) => {
            let mut map = BTreeMap::new();
            for item in arr.items() {
                if let ArrayItem::Value { index, value } = item {
                    map.insert(index, RuntimeValue::Data(value.clone()));
                }
            }
            (arr.len(), map)
        }
        RuntimeValue::RuntimeArray(arr) => {
            let map = arr.entries().iter().map(|(i, v)| (*i, v.clone())).collect();
            (arr.len(), map)
        }
        _ => unreachable!(),
    }
}

pub(crate) fn record_map(val: &RuntimeValue) -> BTreeMap<Wtf8String, RuntimeValue> {
    match val {
        RuntimeValue::Data(Value::Record(rec)) => rec
            .iter()
            .map(|(k, v)| (k.clone(), RuntimeValue::Data(v.clone())))
            .collect(),
        RuntimeValue::RuntimeRecord(map) => (**map).clone(),
        _ => unreachable!(),
    }
}
