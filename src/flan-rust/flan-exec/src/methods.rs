//! Built-in operators, getters, indexing, and core everyday methods for
//! [`RuntimeValue`], based on the JS reference's `MethodCaller`,
//! `FabricIntrinsics`, `FabricInt`, `FabricFloat`, `FabricArray`,
//! `FabricRecord`, `FabricString`, `FabricBlob`, `FabricClass`, and
//! `FabricOutputStream`.

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap};

use flan_ast::{BinaryOp, UnaryOp};
use flan_data_model::{
    ArrayItem, FabricArray, FabricArrayBuilder, IntraCompare, MAX_ARRAY_LENGTH, MAX_INT_BITS,
    MAX_SYMBOL_LENGTH, Problem, QuantNumber, RuntimeError, Value,
};
use flan_util::{Span, Wtf8Buf, Wtf8String};
use num_bigint::{BigInt, Sign};

use crate::builtins::{eval_data_format_parse, eval_data_format_write, render_printed_string};
use crate::eval::EvalError;
use crate::runtime_value::{
    BuiltinClass, ClassObject, IotaObject, RuntimeArrayBuilder, RuntimeValue,
};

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
        return RuntimeError::new(Problem::NotAClass {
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
        return RuntimeError::new(Problem::ObjectLacksMethod {
            form: Wtf8String::from(form),
            object_name: target.object_name(),
            name: bare,
        });
    }

    let class_name = Wtf8String::from(target.class_name().as_ref());
    match form {
        "getter" => RuntimeError::new(Problem::ClassLacksGetter {
            name: bare.expect("getter bare name"),
            class_name,
        }),
        "bracket" => RuntimeError::new(Problem::NotIndexable { class_name }),
        "call" => RuntimeError::new(Problem::NotCallable { class_name }),
        "slice" => RuntimeError::new(Problem::NotSliceable { class_name }),
        _ => RuntimeError::new(Problem::ClassLacksMethod {
            name: name.clone(),
            class_name,
        }),
    }
}

/// Returns `Some(msg)` if `(target, name)` is a real built-in Flan method or
/// getter that is not implemented yet in this slice.
fn unsupported_builtin_method(target: &RuntimeValue, name: &Wtf8String) -> Option<String> {
    let s = name.as_str()?;
    // Universal built-in methods outside this slice.
    if s == "hash" {
        return Some(format!("Method `{s}` is not supported yet."));
    }
    let is_known = match target {
        RuntimeValue::OutputStream(_) => matches!(s, "print" | "printValue"),
        RuntimeValue::DataFormat(_) => matches!(s, "reader" | "readToEnd"),
        _ => false,
    };
    if is_known {
        Some(format!(
            "Method `{s}` on `{}` is not supported yet.",
            target.class_name()
        ))
    } else {
        None
    }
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
            unreachable!("&& and || short-circuit in eval.rs")
        }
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
            _ => Err(RuntimeError::new(Problem::OperandClassesDiffer {
                verb: Wtf8String::from(verb),
                first_class_name: Wtf8String::from("Int"),
                second_class_name: Wtf8String::from(right.class_name().as_ref()),
            })),
        },
        RuntimeValue::Data(Value::Float(a)) => match right {
            RuntimeValue::Data(Value::Float(b)) => {
                Ok(RuntimeValue::Data(Value::Float(float_fn(*a, *b))))
            }
            _ => Err(RuntimeError::new(Problem::OperandClassesDiffer {
                verb: Wtf8String::from(verb),
                first_class_name: Wtf8String::from("Float"),
                second_class_name: Wtf8String::from(right.class_name().as_ref()),
            })),
        },
        // `FabricIntrinsics.#callBinary` always reports `ClassLacksMethod`
        // (even for `Object` receivers such as `stdout` or `Int`).
        _ => Err(RuntimeError::new(Problem::ClassLacksMethod {
            name: Wtf8String::from(method),
            class_name: Wtf8String::from(left.class_name().as_ref()),
        })),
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
            _ => Err(RuntimeError::new(Problem::OperandClassesDiffer {
                verb: Wtf8String::from(verb),
                first_class_name: Wtf8String::from("Int"),
                second_class_name: Wtf8String::from(right.class_name().as_ref()),
            })),
        },
        _ => Err(RuntimeError::new(Problem::ClassLacksMethod {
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
        other => Err(RuntimeError::new(Problem::NotAClass {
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
        return Err(RuntimeError::new(Problem::AsTargetNotClass {
            class_name: Wtf8String::from(cls.class_name().as_ref()),
        }));
    };
    if target.is_instance(val) {
        return Ok(val.clone());
    }
    if let Some(converted) = eval_op_as(val, *target)? {
        if !target.is_instance(&converted) {
            return Err(RuntimeError::new(Problem::AsWrongResult {
                method_name: Wtf8String::from("op as"),
                to_class_name: Wtf8String::from(target.name().as_ref()),
                class_name: Wtf8String::from(converted.class_name().as_ref()),
            }));
        }
        return Ok(converted);
    }
    Err(RuntimeError::new(Problem::NotConvertible {
        class_name: Wtf8String::from(val.class_name().as_ref()),
        to_class_name: Wtf8String::from(target.name().as_ref()),
    }))
}

/// Evaluates the built-in `val."op as"(target)` method (returning `Ok(None)`
/// for `void` / no conversion).
pub(crate) fn eval_op_as(
    val: &RuntimeValue,
    target: ClassObject,
) -> Result<Option<RuntimeValue>, RuntimeError> {
    let ClassObject::Class(to_cls) = target else {
        return Ok(None);
    };
    match (val, to_cls) {
        (RuntimeValue::Data(Value::Int(n)), BuiltinClass::Float) => {
            // Exact conversion from Int to Float: round-trip check matches JS
            // `Number.isFinite(result) && BigInt(result) === value`.
            let f = bigint_to_f64_exact(n.as_bigint())?;
            Ok(Some(RuntimeValue::Data(Value::Float(f))))
        }
        (RuntimeValue::Data(Value::Float(x)), BuiltinClass::Int) => {
            if !x.is_finite() {
                return Err(RuntimeError::new(Problem::NotConvertibleExactly {
                    class_name: Wtf8String::from("Float"),
                    to_class_name: Wtf8String::from("Int"),
                    why: Wtf8String::from("it is not finite"),
                }));
            }
            if x.fract() != 0.0 {
                return Err(RuntimeError::new(Problem::NotConvertibleExactly {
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
                FabricArray::from_values(elems),
            ))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), BuiltinClass::Array) => {
            let elems: Vec<Value> = bytes.iter().map(|&b| Value::int(b)).collect();
            Ok(Some(RuntimeValue::Data(Value::Array(
                FabricArray::from_values(elems),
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
                FabricArray::from_values(elems),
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
            let mut bytes = Vec::with_capacity(len);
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
    RuntimeError::new(Problem::NotConvertibleExactly {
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
    // An IEEE 754 binary64 has 53 bits of significand and max exponent 1023
    // (so largest finite integral float has bits <= 1024).
    if bits > 1024 {
        return Err(RuntimeError::new(Problem::NotConvertibleExactly {
            class_name: Wtf8String::from("Int"),
            to_class_name: Wtf8String::from("Float"),
            why: Wtf8String::from("it is too large to be exact"),
        }));
    }
    // Check that all bits below the top 53 bits are zero.
    if bits > 53 {
        let trailing = abs.trailing_zeros().unwrap_or(0);
        if bits - trailing > 53 {
            return Err(RuntimeError::new(Problem::NotConvertibleExactly {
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
        return Err(RuntimeError::new(Problem::NotConvertibleExactly {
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

/// Evaluates `target[start..end]` (`exclusive = false`) or `target[start..!end]`
/// (`exclusive = true`).
pub(crate) fn eval_slice(
    target: &RuntimeValue,
    start: &RuntimeValue,
    end: Option<&RuntimeValue>,
    exclusive: bool,
) -> Result<RuntimeValue, RuntimeError> {
    let method_name = if exclusive { "op [..!]" } else { "op [..]" };
    let len = match target {
        RuntimeValue::Data(Value::String(s)) => s.code_point_len(),
        RuntimeValue::Data(Value::Blob(b)) => b.len(),
        RuntimeValue::Data(Value::Array(a)) => a.len(),
        RuntimeValue::RuntimeArray(a) => a.len(),
        _ => return Err(missing_method_error(target, &Wtf8String::from(method_name))),
    };
    let (from, to) = slice_range(start, end, exclusive, len)?;
    if from == 0 && to == len {
        return Ok(target.clone());
    }
    match target {
        RuntimeValue::Data(Value::String(s)) => Ok(RuntimeValue::Data(Value::String(
            s.slice_code_points(from, to),
        ))),
        RuntimeValue::Data(Value::Blob(b)) => {
            Ok(RuntimeValue::Data(Value::Blob(b[from..to].to_vec().into())))
        }
        RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_) => {
            let (_, map) = array_sparse_map(target);
            let mut sliced = BTreeMap::new();
            for (idx, val) in map.range(from..to) {
                sliced.insert(idx - from, val.clone());
            }
            RuntimeArrayBuilder::from_sparse_map(to - from, sliced)
        }
        _ => unreachable!(),
    }
}

fn slice_range(
    start: &RuntimeValue,
    end: Option<&RuntimeValue>,
    exclusive: bool,
    len: usize,
) -> Result<(usize, usize), RuntimeError> {
    let RuntimeValue::Data(Value::Int(start_int)) = start else {
        return Err(RuntimeError::new(Problem::SliceBoundNotInt {
            bound: Wtf8String::from("start"),
            class_name: Wtf8String::from(start.class_name().as_ref()),
        }));
    };
    if start_int.sign() == Sign::Minus {
        return Err(RuntimeError::new(Problem::SliceStartNegative {
            start: start_int.as_bigint().clone(),
        }));
    }
    let big_len = BigInt::from(len);
    let from = if start_int.as_bigint() < &big_len {
        usize::try_from(start_int.as_bigint()).expect("fits in usize since < len")
    } else {
        len
    };
    let Some(end_val) = end else {
        return Ok((from, len));
    };
    let RuntimeValue::Data(Value::Int(end_int)) = end_val else {
        return Err(RuntimeError::new(Problem::SliceBoundNotInt {
            bound: Wtf8String::from("end"),
            class_name: Wtf8String::from(end_val.class_name().as_ref()),
        }));
    };
    if end_int.as_bigint() < start_int.as_bigint() {
        return Err(RuntimeError::new(Problem::SliceEndBeforeStart {
            start: start_int.as_bigint().clone(),
            end: end_int.as_bigint().clone(),
        }));
    }
    let stop = if exclusive {
        end_int.as_bigint().clone()
    } else {
        end_int.as_bigint() + BigInt::from(1)
    };
    let to = if stop < big_len {
        usize::try_from(&stop).expect("fits in usize since < len")
    } else {
        len
    };
    Ok((from, to))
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
        return Err(RuntimeError::new(Problem::DivisionByZero {}));
    }
    Ok(a / b)
}

fn int_rem(a: &BigInt, b: &BigInt) -> Result<BigInt, RuntimeError> {
    if b.sign() == Sign::NoSign {
        return Err(RuntimeError::new(Problem::DivisionByZero {}));
    }
    Ok(a % b)
}

fn int_pow(base: &BigInt, exp: &BigInt) -> Result<BigInt, RuntimeError> {
    if exp.sign() == Sign::Minus {
        return Err(RuntimeError::new(Problem::NegativeExponent {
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
        _ => Err(RuntimeError::new(Problem::IndexNotInt {
            class_name: Wtf8String::from(key.class_name().as_ref()),
        })),
    }
}

fn expect_record_key(key: &RuntimeValue) -> Result<&Wtf8String, RuntimeError> {
    match key {
        RuntimeValue::Data(Value::Symbol(s)) => Ok(s.as_wtf8()),
        RuntimeValue::Data(Value::String(s)) => Ok(s),
        _ => Err(RuntimeError::new(Problem::RecordKeyWrongClass {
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
        (RuntimeValue::Class(cls), Some("name")) => Ok(Some(RuntimeValue::Data(
            Value::symbol(cls.name().as_ref())
                .expect("builtin class name fits within MAX_SYMBOL_LENGTH"),
        ))),
        (RuntimeValue::Class(cls), Some("superclass")) => {
            Ok(cls.superclass().map(RuntimeValue::Class))
        }
        (RuntimeValue::Intrinsics(_), Some("Array")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Array),
        ))),
        (RuntimeValue::Intrinsics(_), Some("Any")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Any),
        ))),
        (RuntimeValue::Intrinsics(_), Some("Breaker")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Breaker),
        ))),
        (RuntimeValue::Intrinsics(_), Some("Class")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Class),
        ))),
        (RuntimeValue::Intrinsics(_), Some("FileSystem")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::FileSystem),
        ))),
        (RuntimeValue::Intrinsics(_), Some("Function")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Function),
        ))),
        (RuntimeValue::Intrinsics(_), Some("InputStream")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::InputStream),
        ))),
        (RuntimeValue::Intrinsics(_), Some("Intrinsics")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Intrinsics),
        ))),
        (RuntimeValue::Intrinsics(_), Some("OutputStream")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::OutputStream),
        ))),
        (RuntimeValue::Intrinsics(_), Some("Record")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Record),
        ))),
        (RuntimeValue::Intrinsics(_), Some("Terminal")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Terminal),
        ))),
        (RuntimeValue::Error(e), Some("problem")) => Ok(Some(e.problem.clone())),
        (RuntimeValue::Error(e), Some("cause")) => Ok(e.cause.clone().map(RuntimeValue::Error)),
        (RuntimeValue::Error(e), Some("stack")) => Ok(Some(RuntimeValue::Data(e.stack.clone()))),
        (RuntimeValue::Function(f), Some("name")) => {
            let fname = f
                .iota
                .name
                .clone()
                .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
            Ok(Some(RuntimeValue::Data(
                Value::symbol(fname).expect("function name fits"),
            )))
        }
        (RuntimeValue::DataFormat(df), Some("name")) => Ok(Some(RuntimeValue::Data(
            Value::symbol(df.name()).expect("format name fits"),
        ))),
        (RuntimeValue::OutputStream(s), Some("isTerminal")) => {
            Ok(Some(RuntimeValue::Data(Value::Boolean(s.is_terminal()))))
        }
        (RuntimeValue::OutputStream(s), Some("columns")) => {
            Ok(s.columns().map(|c| RuntimeValue::Data(Value::int(c))))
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
        (RuntimeValue::RuntimeMessage(m), Some("args")) => {
            let mut b = RuntimeArrayBuilder::new();
            for a in &m.args {
                b.push(a.clone())?;
            }
            Ok(Some(b.finish()?))
        }
        (RuntimeValue::RuntimeMessage(m), Some("keywords")) => {
            Ok(Some(RuntimeValue::from_record_map(m.keywords.clone())?))
        }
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

/// Evaluates a method call `target.name(args..., keywords...)`, locating
/// argument errors at the offending argument's span from `arg_spans` when
/// available.
pub(crate) fn eval_method_call(
    target: &RuntimeValue,
    name: &Wtf8String,
    args: &[RuntimeValue],
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
    arg_spans: &[Span],
    next_iota_id: &mut i64,
) -> Result<Option<RuntimeValue>, EvalError> {
    let at_arg = |err: RuntimeError, idx_1based: usize| -> EvalError {
        let is_arg_error = matches!(
            err.problem().tag().as_str(),
            Some(
                "core.problem.ArgWrongClass@1"
                    | "core.problem.ArgNegative@1"
                    | "core.problem.ArgOutOfRange@1"
                    | "core.problem.ArgWrongValue@1"
                    | "core.problem.ArgNotWellFormed@1"
                    | "core.problem.ArgHasHole@1"
            )
        );
        if is_arg_error && let Some(sp) = arg_spans.get(idx_1based.saturating_sub(1)) {
            EvalError::Runtime(err.with_span(sp.clone()))
        } else {
            EvalError::Runtime(err)
        }
    };

    // DataFormat methods accept their own keyword arguments.
    if let RuntimeValue::DataFormat(df) = target {
        match name.as_str() {
            Some("parse") => {
                return eval_data_format_parse(*df, args, keywords, arg_spans).map(Some);
            }
            Some("write") => return eval_data_format_write(*df, args, keywords, arg_spans),
            _ => {}
        }
    }

    // Keyword validation happens per-method after lookup + positional arity,
    // matching `MethodCaller.js` (missing method wins over arg count, which
    // wins over unknown keywords).
    let allowed_kw: &[&str] = match (target, name.as_str()) {
        (
            RuntimeValue::Data(Value::String(_) | Value::Blob(_) | Value::Array(_))
            | RuntimeValue::RuntimeArray(_),
            Some("locate" | "locateLast" | "locateSeq" | "locateLastSeq"),
        ) => &["from"],
        (RuntimeValue::OutputStream(_), Some("printStr")) => &["style"],
        _ => &[],
    };
    let check_arg_count = |mname: &Wtf8String,
                           min: usize,
                           max: Option<usize>,
                           actual: usize|
     -> Result<(), RuntimeError> {
        check_positional_count(mname, min, max, actual)?;
        check_allowed_keywords(mname, keywords, allowed_kw)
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

    // Universal comparison and bracket methods.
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
                return Err(EvalError::Runtime(RuntimeError::new(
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
        Some("op [..]" | "op [..!]") => {
            let supports_slice = matches!(
                target,
                RuntimeValue::Data(Value::Array(_) | Value::String(_) | Value::Blob(_))
                    | RuntimeValue::RuntimeArray(_)
            );
            if !supports_slice {
                return Err(EvalError::Runtime(missing_method_error(target, name)));
            }
            check_arg_count(name, 1, Some(2), args.len())?;
            let exclusive = name.as_str() == Some("op [..!]");
            return eval_slice(target, &args[0], args.get(1), exclusive)
                .map(Some)
                .map_err(EvalError::Runtime);
        }
        Some("op as") => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let RuntimeValue::Class(cls) = args[0] else {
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
                return Err(EvalError::Runtime(RuntimeError::new(
                    Problem::NotAccepted {
                        guard_name: Some(Wtf8String::from(cls.name().as_ref())),
                        class_name: Wtf8String::from(args[0].class_name().as_ref()),
                        span: None,
                    },
                )));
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
        (RuntimeValue::Class(cls), Some("op new")) => Err(EvalError::Runtime(RuntimeError::new(
            Problem::NotConstructable {
                class_name: Wtf8String::from(cls.name().as_ref()),
            },
        ))),
        // Intrinsics methods.
        (RuntimeValue::Intrinsics(id), Some("iota")) if *id >= 0 => {
            check_arg_count(name, 0, Some(0), args.len())?;
            let id = *next_iota_id;
            *next_iota_id += 1;
            Ok(Some(RuntimeValue::Iota(IotaObject { id, name: None })))
        }
        (RuntimeValue::Intrinsics(_), Some("emptyArray")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let count = expect_nonneg_int_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            if count > MAX_ARRAY_LENGTH {
                return Err(EvalError::Runtime(RuntimeError::array_too_long()));
            }
            let mut builder = FabricArrayBuilder::new();
            builder.push_holes(count as u64)?;
            Ok(Some(RuntimeValue::Data(Value::Array(builder.build()))))
        }
        (RuntimeValue::Intrinsics(_), Some("array")) => {
            check_no_keywords(name, keywords)?;
            let mut builder = RuntimeArrayBuilder::new();
            for arg in args {
                builder.push(arg.clone())?;
            }
            Ok(Some(builder.finish()?))
        }
        (RuntimeValue::Intrinsics(_), Some("record")) => {
            check_no_keywords(name, keywords)?;
            if !args.len().is_multiple_of(2) {
                return Err(EvalError::Runtime(RuntimeError::new(
                    Problem::ArgsUnpaired {
                        callee: Wtf8String::from("method"),
                        name: name.clone(),
                        actual: BigInt::from(args.len()),
                        single: false,
                    },
                )));
            }
            let mut map = BTreeMap::new();
            for (idx, chunk) in args.as_chunks::<2>().0.iter().enumerate() {
                let pos = idx * 2 + 1;
                let key = expect_key_arg(name, pos, &chunk[0]).map_err(|e| at_arg(e, pos))?;
                map.insert(key, chunk[1].clone());
            }
            Ok(Some(RuntimeValue::from_record_map(map)?))
        }
        (RuntimeValue::Intrinsics(_), Some("pickle")) => {
            check_arg_count(name, 2, Some(2), args.len())?;
            let RuntimeValue::Data(Value::Symbol(ref tag)) = args[0] else {
                return Err(at_arg(
                    RuntimeError::new(Problem::PartWrongClass {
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
        (RuntimeValue::Intrinsics(_), Some("message")) => {
            check_arg_count(name, 2, Some(3), args.len())?;
            let RuntimeValue::Data(Value::Symbol(ref msg_name)) = args[0] else {
                return Err(EvalError::Runtime(RuntimeError::new(
                    Problem::PartWrongClass {
                        part: Wtf8String::from("message name"),
                        expected: vec![Wtf8String::from("Symbol")],
                        class_name: Wtf8String::from(args[0].class_name().as_ref()),
                    },
                )));
            };
            let pos_args = extract_dense_array_args(&args[1])?;
            let kw_map = match args.get(2) {
                None => BTreeMap::new(),
                Some(RuntimeValue::Data(Value::Record(r))) => r
                    .iter()
                    .map(|(k, v)| (k.clone(), RuntimeValue::Data(v.clone())))
                    .collect(),
                Some(RuntimeValue::RuntimeRecord(m)) => (**m).clone(),
                Some(other) => {
                    return Err(EvalError::Runtime(RuntimeError::new(
                        Problem::PartWrongClass {
                            part: Wtf8String::from("keyword arguments"),
                            expected: vec![Wtf8String::from("Record")],
                            class_name: Wtf8String::from(other.class_name().as_ref()),
                        },
                    )));
                }
            };
            Ok(Some(RuntimeValue::from_message(
                msg_name.as_wtf8().clone(),
                pos_args,
                kw_map,
            )?))
        }
        (RuntimeValue::Intrinsics(_), Some(op_name)) if op_name.starts_with("infix ") => {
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
                Ok(eval_binary(op, &args[0], &args[1])?)
            } else if let Some(msg) = unsupported_builtin_method(target, name) {
                Err(EvalError::Unsupported(msg))
            } else {
                Err(EvalError::Runtime(missing_method_error(target, name)))
            }
        }

        // OutputStream methods (`stdout`, `stderr`).
        (RuntimeValue::OutputStream(stream), Some("printStr")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            match &args[0] {
                RuntimeValue::Data(Value::String(s)) => {
                    let Some(utf8) = s.as_str() else {
                        return Err(at_arg(
                            RuntimeError::new(Problem::UnpairedSurrogateNotPrintable {}),
                            1,
                        ));
                    };
                    if let Some(style_val) = keywords.get(&Wtf8String::from("style")) {
                        let rendered = render_printed_string(utf8, style_val)?;
                        stream.write_bytes(rendered.as_bytes())?;
                    } else {
                        stream.write_bytes(utf8.as_bytes())?;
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
                FabricArray::from_values(keys),
            ))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("startsWith")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let cp = expect_single_code_point_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                s.code_points().next() == Some(cp),
            ))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("startsWithSeq")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_string_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            let scps: Vec<u32> = s.code_points().collect();
            let qcps: Vec<u32> = seq.code_points().collect();
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                scps.starts_with(&qcps),
            ))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("endsWith")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let cp = expect_single_code_point_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                s.code_points().last() == Some(cp),
            ))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("endsWithSeq")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_string_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            let scps: Vec<u32> = s.code_points().collect();
            let qcps: Vec<u32> = seq.code_points().collect();
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                scps.ends_with(&qcps),
            ))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("locate")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let cp = expect_single_code_point_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            let scps: Vec<u32> = s.code_points().collect();
            let from = parse_search_from(keywords, scps.len(), 0)?;
            let found = scps[from..].iter().position(|&c| c == cp).map(|p| from + p);
            Ok(found.map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("locateLast")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let cp = expect_single_code_point_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            let scps: Vec<u32> = s.code_points().collect();
            let from = parse_search_from(keywords, scps.len(), scps.len())?;
            let end = (from + 1).min(scps.len());
            let found = scps[..end].iter().rposition(|&c| c == cp);
            Ok(found.map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("locateSeq")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_string_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            let scps: Vec<u32> = s.code_points().collect();
            let qcps: Vec<u32> = seq.code_points().collect();
            let from = parse_search_from(keywords, scps.len(), 0)?;
            let found = find_slice_first(&scps, &qcps, from);
            Ok(found.map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("locateLastSeq")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_string_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            let scps: Vec<u32> = s.code_points().collect();
            let qcps: Vec<u32> = seq.code_points().collect();
            let from = parse_search_from(keywords, scps.len(), scps.len())?;
            let found = find_slice_last(&scps, &qcps, from);
            Ok(found.map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (RuntimeValue::Data(Value::String(s)), Some("split")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let sep = expect_string_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            let scps: Vec<u32> = s.code_points().collect();
            let qcps: Vec<u32> = sep.code_points().collect();
            let mut parts: Vec<Value> = Vec::new();
            if qcps.is_empty() {
                for &cp in &scps {
                    let mut b = Wtf8Buf::new();
                    let _ = b.push_code_point(cp);
                    parts.push(Value::String(b.into_string()));
                }
            } else {
                let mut start = 0usize;
                while let Some(pos) = find_slice_first(&scps, &qcps, start) {
                    parts.push(Value::String(
                        Wtf8String::from_code_points(scps[start..pos].iter().copied())
                            .expect("valid code points"),
                    ));
                    start = pos + qcps.len();
                }
                parts.push(Value::String(
                    Wtf8String::from_code_points(scps[start..].iter().copied())
                        .expect("valid code points"),
                ));
            }
            Ok(Some(RuntimeValue::Data(Value::Array(
                FabricArray::from_values(parts),
            ))))
        }

        // Blob methods.
        (RuntimeValue::Data(Value::Blob(bytes)), Some("keys")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            let keys: Vec<Value> = (0..bytes.len()).map(Value::int).collect();
            Ok(Some(RuntimeValue::Data(Value::Array(
                FabricArray::from_values(keys),
            ))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("startsWith")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let b = expect_byte_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                bytes.first() == Some(&b),
            ))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("startsWithSeq")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_blob_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                bytes.starts_with(seq),
            ))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("endsWith")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let b = expect_byte_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                bytes.last() == Some(&b),
            ))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("endsWithSeq")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_blob_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(
                bytes.ends_with(seq),
            ))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("locate")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let b = expect_byte_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            let from = parse_search_from(keywords, bytes.len(), 0)?;
            let found = bytes[from..].iter().position(|&x| x == b).map(|p| from + p);
            Ok(found.map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("locateLast")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let b = expect_byte_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            let from = parse_search_from(keywords, bytes.len(), bytes.len())?;
            let end = (from + 1).min(bytes.len());
            let found = bytes[..end].iter().rposition(|&x| x == b);
            Ok(found.map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("locateSeq")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_blob_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            let from = parse_search_from(keywords, bytes.len(), 0)?;
            let found = find_slice_first(bytes, seq, from);
            Ok(found.map(|i| RuntimeValue::Data(Value::int(i))))
        }
        (RuntimeValue::Data(Value::Blob(bytes)), Some("locateLastSeq")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_blob_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            let from = parse_search_from(keywords, bytes.len(), bytes.len())?;
            let found = find_slice_last(bytes, seq, from);
            Ok(found.map(|i| RuntimeValue::Data(Value::int(i))))
        }

        // Array methods.
        (RuntimeValue::Data(Value::Array(arr)), Some("keys")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            let mut keys = Vec::with_capacity(arr.size());
            for item in arr.items() {
                if let ArrayItem::Value { index, .. } = item {
                    keys.push(Value::int(index));
                }
            }
            Ok(Some(RuntimeValue::Data(Value::Array(
                FabricArray::from_values(keys),
            ))))
        }
        (RuntimeValue::RuntimeArray(arr), Some("keys")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            let keys: Vec<Value> = arr.entries().iter().map(|(i, _)| Value::int(*i)).collect();
            Ok(Some(RuntimeValue::Data(Value::Array(
                FabricArray::from_values(keys),
            ))))
        }
        (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_), Some("append")) => {
            check_no_keywords(name, keywords)?;
            let mut builder = RuntimeArrayBuilder::new();
            builder.extend_from_runtime(target)?;
            for arg in args {
                builder.push(arg.clone())?;
            }
            Ok(Some(builder.finish()?))
        }
        (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_), Some("concat")) => {
            check_no_keywords(name, keywords)?;
            let mut builder = RuntimeArrayBuilder::new();
            builder.extend_from_runtime(target)?;
            for (idx, arg) in args.iter().enumerate() {
                if !matches!(
                    arg,
                    RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)
                ) {
                    return Err(at_arg(
                        arg_wrong_class(name, idx + 1, &["Array"], arg.class_name().as_ref()),
                        idx + 1,
                    ));
                }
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
                return Err(EvalError::Runtime(RuntimeError::new(
                    Problem::ArgsUnpaired {
                        callee: Wtf8String::from("method"),
                        name: name.clone(),
                        actual: BigInt::from(args.len()),
                        single: true,
                    },
                )));
            }
            let (mut len, mut map) = array_sparse_map(target);
            for (idx, chunk) in args.as_chunks::<2>().0.iter().enumerate() {
                let pos = idx * 2 + 1;
                let i = expect_array_index_arg(name, pos, &chunk[0]).map_err(|e| at_arg(e, pos))?;
                len = len.max(i + 1);
                map.insert(i, chunk[1].clone());
            }
            Ok(Some(RuntimeArrayBuilder::from_sparse_map(len, map)?))
        }
        (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_), Some("without")) => {
            check_no_keywords(name, keywords)?;
            let (mut len, mut map) = array_sparse_map(target);
            for (idx, arg) in args.iter().enumerate() {
                let pos = idx + 1;
                let i = expect_array_index_arg(name, pos, arg).map_err(|e| at_arg(e, pos))?;
                len = len.max(i + 1);
                map.remove(&i);
            }
            Ok(Some(RuntimeArrayBuilder::from_sparse_map(len, map)?))
        }
        (
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
            Some("startsWith"),
        ) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let (len, map) = array_sparse_map(target);
            let res = if len == 0 {
                false
            } else if let Some(first) = map.get(&0) {
                first.data_equals(&args[0])?
            } else {
                false
            };
            Ok(Some(RuntimeValue::Data(Value::Boolean(res))))
        }
        (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_), Some("endsWith")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let (len, map) = array_sparse_map(target);
            let res = if len == 0 {
                false
            } else if let Some(last) = map.get(&(len - 1)) {
                last.data_equals(&args[0])?
            } else {
                false
            };
            Ok(Some(RuntimeValue::Data(Value::Boolean(res))))
        }
        (
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
            Some("startsWithSeq"),
        ) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_array_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            let (len, map) = array_sparse_map(target);
            let (slen, smap) = array_sparse_map(seq);
            check_dense_array_arg(name, 1, slen, &smap).map_err(|e| at_arg(e, 1))?;
            let res = array_matches_at(&map, len, &smap, slen, 0)?;
            Ok(Some(RuntimeValue::Data(Value::Boolean(res))))
        }
        (
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
            Some("endsWithSeq"),
        ) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_array_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            let (len, map) = array_sparse_map(target);
            let (slen, smap) = array_sparse_map(seq);
            check_dense_array_arg(name, 1, slen, &smap).map_err(|e| at_arg(e, 1))?;
            let res = if slen > len {
                false
            } else {
                array_matches_at(&map, len, &smap, slen, len - slen)?
            };
            Ok(Some(RuntimeValue::Data(Value::Boolean(res))))
        }
        (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_), Some("locate")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let (len, map) = array_sparse_map(target);
            let from = parse_search_from(keywords, len, 0)?;
            for (idx, val) in map.range(from..) {
                if val.data_equals(&args[0])? {
                    return Ok(Some(RuntimeValue::Data(Value::int(*idx))));
                }
            }
            Ok(None)
        }
        (
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
            Some("locateLast"),
        ) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let (len, map) = array_sparse_map(target);
            let from = parse_search_from(keywords, len, len)?;
            for (idx, val) in map.range(..=from).rev() {
                if val.data_equals(&args[0])? {
                    return Ok(Some(RuntimeValue::Data(Value::int(*idx))));
                }
            }
            Ok(None)
        }
        (
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
            Some("locateSeq"),
        ) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_array_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            let (len, map) = array_sparse_map(target);
            let (slen, smap) = array_sparse_map(seq);
            check_dense_array_arg(name, 1, slen, &smap).map_err(|e| at_arg(e, 1))?;
            let from = parse_search_from(keywords, len, 0)?;
            if slen == 0 {
                return Ok(Some(RuntimeValue::Data(Value::int(from))));
            }
            if from + slen <= len {
                for start in from..=(len - slen) {
                    if array_matches_at(&map, len, &smap, slen, start)? {
                        return Ok(Some(RuntimeValue::Data(Value::int(start))));
                    }
                }
            }
            Ok(None)
        }
        (
            RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
            Some("locateLastSeq"),
        ) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let seq = expect_array_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
            let (len, map) = array_sparse_map(target);
            let (slen, smap) = array_sparse_map(seq);
            check_dense_array_arg(name, 1, slen, &smap).map_err(|e| at_arg(e, 1))?;
            let from = parse_search_from(keywords, len, len)?;
            if slen == 0 {
                return Ok(Some(RuntimeValue::Data(Value::int(from))));
            }
            if slen <= len {
                let max_start = from.min(len - slen);
                for start in (0..=max_start).rev() {
                    if array_matches_at(&map, len, &smap, slen, start)? {
                        return Ok(Some(RuntimeValue::Data(Value::int(start))));
                    }
                }
            }
            Ok(None)
        }
        (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_), Some("overlay")) => {
            check_no_keywords(name, keywords)?;
            let (mut len, mut map) = array_sparse_map(target);
            for (idx, arg) in args.iter().enumerate() {
                match arg {
                    RuntimeValue::Data(Value::Array(a)) => {
                        len = len.max(a.len());
                        for item in a.items() {
                            if let ArrayItem::Value { index, value } = item {
                                map.insert(index, RuntimeValue::Data(value.clone()));
                            }
                        }
                    }
                    RuntimeValue::RuntimeArray(a) => {
                        len = len.max(a.len());
                        for (index, val) in a.entries() {
                            map.insert(*index, val.clone());
                        }
                    }
                    other => {
                        return Err(at_arg(
                            arg_wrong_class(name, idx + 1, &["Array"], other.class_name().as_ref()),
                            idx + 1,
                        ));
                    }
                }
            }
            Ok(Some(RuntimeArrayBuilder::from_sparse_map(len, map)?))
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
                FabricArray::from_values(keys),
            ))))
        }
        (RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_), Some("with")) => {
            check_no_keywords(name, keywords)?;
            if args.len() == 1 {
                let _ = expect_key_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
                return Ok(Some(target.clone()));
            }
            if !args.len().is_multiple_of(2) {
                return Err(EvalError::Runtime(RuntimeError::new(
                    Problem::ArgsUnpaired {
                        callee: Wtf8String::from("method"),
                        name: name.clone(),
                        actual: BigInt::from(args.len()),
                        single: true,
                    },
                )));
            }
            let mut map = record_map(target);
            for (idx, chunk) in args.as_chunks::<2>().0.iter().enumerate() {
                let pos = idx * 2 + 1;
                let key = expect_key_arg(name, pos, &chunk[0]).map_err(|e| at_arg(e, pos))?;
                map.insert(key, chunk[1].clone());
            }
            Ok(Some(RuntimeValue::from_record_map(map)?))
        }
        (
            RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
            Some("without"),
        ) => {
            check_no_keywords(name, keywords)?;
            let mut map = record_map(target);
            for (idx, arg) in args.iter().enumerate() {
                let pos = idx + 1;
                let key = expect_key_arg(name, pos, arg).map_err(|e| at_arg(e, pos))?;
                map.remove(&key);
            }
            Ok(Some(RuntimeValue::from_record_map(map)?))
        }
        (
            RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
            Some("overlay"),
        ) => {
            check_no_keywords(name, keywords)?;
            let mut map = record_map(target);
            for (idx, arg) in args.iter().enumerate() {
                if !matches!(
                    arg,
                    RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_)
                ) {
                    return Err(at_arg(
                        arg_wrong_class(name, idx + 1, &["Record"], arg.class_name().as_ref()),
                        idx + 1,
                    ));
                }
                map.extend(record_map(arg));
            }
            Ok(Some(RuntimeValue::from_record_map(map)?))
        }

        _ => {
            if let Some(msg) = unsupported_builtin_method(target, name) {
                return Err(EvalError::Unsupported(msg));
            }
            Err(EvalError::Runtime(missing_method_error(target, name)))
        }
    }
}

fn arg_wrong_class(
    name: &Wtf8String,
    index: usize,
    expected: &[&str],
    class_name: &str,
) -> RuntimeError {
    RuntimeError::new(Problem::ArgWrongClass {
        callee: Wtf8String::from("method"),
        name: name.clone(),
        index: BigInt::from(index),
        expected: expected.iter().map(|s| Wtf8String::from(*s)).collect(),
        class_name: Wtf8String::from(class_name),
    })
}

fn check_positional_count(
    name: &Wtf8String,
    min: usize,
    max: Option<usize>,
    actual: usize,
) -> Result<(), RuntimeError> {
    if actual < min || max.is_some_and(|mx| actual > mx) {
        return Err(RuntimeError::new(Problem::ArgCount {
            callee: Wtf8String::from("method"),
            name: Some(name.clone()),
            min: BigInt::from(min),
            max: max.map(BigInt::from),
            actual: BigInt::from(actual),
        }));
    }
    Ok(())
}

fn check_allowed_keywords(
    name: &Wtf8String,
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
    allowed: &[&str],
) -> Result<(), RuntimeError> {
    for k in keywords.keys() {
        if !k.as_str().is_some_and(|s| allowed.contains(&s)) {
            return Err(RuntimeError::new(Problem::KeywordUnknown {
                callee: Wtf8String::from("method"),
                name: Some(name.clone()),
                key: k.clone(),
            }));
        }
    }
    Ok(())
}

fn check_no_keywords(
    name: &Wtf8String,
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
) -> Result<(), RuntimeError> {
    check_allowed_keywords(name, keywords, &[])
}

fn check_dense_array_arg(
    name: &Wtf8String,
    index: usize,
    len: usize,
    map: &BTreeMap<usize, RuntimeValue>,
) -> Result<(), RuntimeError> {
    if map.len() < len {
        for i in 0..len {
            if !map.contains_key(&i) {
                return Err(RuntimeError::new(Problem::ArgHasHole {
                    callee: Wtf8String::from("method"),
                    name: name.clone(),
                    index: BigInt::from(index),
                    hole: BigInt::from(i),
                }));
            }
        }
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
                return Err(RuntimeError::new(Problem::ArgNegative {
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

fn expect_key_arg(
    name: &Wtf8String,
    index: usize,
    arg: &RuntimeValue,
) -> Result<Wtf8String, RuntimeError> {
    let key = match arg {
        RuntimeValue::Data(Value::Symbol(s)) => s.as_wtf8().clone(),
        RuntimeValue::Data(Value::String(s)) => s.clone(),
        other => {
            return Err(arg_wrong_class(
                name,
                index,
                &["Symbol", "String"],
                other.class_name().as_ref(),
            ));
        }
    };
    if key.code_point_len() > MAX_SYMBOL_LENGTH {
        return Err(RuntimeError::symbol_too_long());
    }
    Ok(key)
}

pub(crate) fn array_sparse_map(val: &RuntimeValue) -> (usize, BTreeMap<usize, RuntimeValue>) {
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

pub(crate) fn extract_dense_array_args(
    val: &RuntimeValue,
) -> Result<Vec<RuntimeValue>, RuntimeError> {
    match val {
        RuntimeValue::Data(Value::Array(arr)) => {
            let mut out = Vec::with_capacity(arr.len());
            for item in arr.items() {
                match item {
                    ArrayItem::Value { value, .. } => out.push(RuntimeValue::Data(value.clone())),
                    ArrayItem::Holes { index, .. } => {
                        return Err(RuntimeError::new(Problem::ArgsHaveHole {
                            index: BigInt::from(index),
                        }));
                    }
                }
            }
            Ok(out)
        }
        RuntimeValue::RuntimeArray(arr) => {
            let mut out = Vec::with_capacity(arr.len());
            let mut cursor = 0usize;
            for (idx, elem) in arr.entries() {
                if *idx > cursor {
                    return Err(RuntimeError::new(Problem::ArgsHaveHole {
                        index: BigInt::from(cursor),
                    }));
                }
                out.push(elem.clone());
                cursor = *idx + 1;
            }
            if arr.len() > cursor {
                return Err(RuntimeError::new(Problem::ArgsHaveHole {
                    index: BigInt::from(cursor),
                }));
            }
            Ok(out)
        }
        other => Err(RuntimeError::new(Problem::PartWrongClass {
            part: Wtf8String::from("arguments"),
            expected: vec![Wtf8String::from("Array")],
            class_name: Wtf8String::from(other.class_name().as_ref()),
        })),
    }
}

fn expect_string_arg<'a>(
    name: &Wtf8String,
    index: usize,
    arg: &'a RuntimeValue,
) -> Result<&'a Wtf8String, RuntimeError> {
    match arg {
        RuntimeValue::Data(Value::String(s)) => Ok(s),
        other => Err(arg_wrong_class(
            name,
            index,
            &["String"],
            other.class_name().as_ref(),
        )),
    }
}

fn expect_single_code_point_arg(
    name: &Wtf8String,
    index: usize,
    arg: &RuntimeValue,
) -> Result<u32, RuntimeError> {
    let s = expect_string_arg(name, index, arg)?;
    let mut iter = s.code_points();
    if let (Some(cp), None) = (iter.next(), iter.next()) {
        Ok(cp)
    } else {
        Err(RuntimeError::new(Problem::ArgWrongValue {
            callee: Wtf8String::from("method"),
            name: name.clone(),
            index: BigInt::from(index),
            expected: Wtf8String::from("a one-code-point `string`"),
            actual: Wtf8String::from(format!("a `string` of {} code points", s.code_point_len())),
        }))
    }
}

fn expect_blob_arg<'a>(
    name: &Wtf8String,
    index: usize,
    arg: &'a RuntimeValue,
) -> Result<&'a [u8], RuntimeError> {
    match arg {
        RuntimeValue::Data(Value::Blob(b)) => Ok(b),
        other => Err(arg_wrong_class(
            name,
            index,
            &["Blob"],
            other.class_name().as_ref(),
        )),
    }
}

fn expect_byte_arg(
    name: &Wtf8String,
    index: usize,
    arg: &RuntimeValue,
) -> Result<u8, RuntimeError> {
    match arg {
        RuntimeValue::Data(Value::Int(n)) => u8::try_from(n.as_bigint()).map_err(|_| {
            RuntimeError::new(Problem::ArgOutOfRange {
                callee: Wtf8String::from("method"),
                name: name.clone(),
                index: BigInt::from(index),
                min: BigInt::from(0),
                max: BigInt::from(255),
                value: n.as_bigint().clone(),
            })
        }),
        other => Err(arg_wrong_class(
            name,
            index,
            &["Int"],
            other.class_name().as_ref(),
        )),
    }
}

fn expect_array_arg<'a>(
    name: &Wtf8String,
    index: usize,
    arg: &'a RuntimeValue,
) -> Result<&'a RuntimeValue, RuntimeError> {
    match arg {
        RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_) => Ok(arg),
        other => Err(arg_wrong_class(
            name,
            index,
            &["Array"],
            other.class_name().as_ref(),
        )),
    }
}

fn parse_search_from(
    keywords: &BTreeMap<Wtf8String, RuntimeValue>,
    len: usize,
    absent: usize,
) -> Result<usize, RuntimeError> {
    let Some(v) = keywords.get(&Wtf8String::from("from")) else {
        return Ok(absent);
    };
    let RuntimeValue::Data(Value::Int(n)) = v else {
        return Err(RuntimeError::new(Problem::OptionWrongClass {
            subject: Wtf8String::from("keyword"),
            key: Wtf8String::from("from"),
            expected: vec![Wtf8String::from("Int")],
            class_name: Wtf8String::from(v.class_name().as_ref()),
        }));
    };
    if n.sign() == Sign::Minus {
        return Err(RuntimeError::new(Problem::OptionNegative {
            subject: Wtf8String::from("keyword"),
            key: Wtf8String::from("from"),
            value: n.as_bigint().clone(),
        }));
    }
    Ok(usize::try_from(n.as_bigint()).unwrap_or(len).min(len))
}

fn find_slice_first<T: PartialEq>(haystack: &[T], needle: &[T], from: usize) -> Option<usize> {
    if needle.is_empty() {
        return Some(from);
    }
    if from + needle.len() > haystack.len() {
        return None;
    }
    (from..=(haystack.len() - needle.len())).find(|&i| &haystack[i..i + needle.len()] == needle)
}

fn find_slice_last<T: PartialEq>(haystack: &[T], needle: &[T], from: usize) -> Option<usize> {
    if needle.is_empty() {
        return Some(from);
    }
    if needle.len() > haystack.len() {
        return None;
    }
    let max_start = from.min(haystack.len() - needle.len());
    (0..=max_start)
        .rev()
        .find(|&i| &haystack[i..i + needle.len()] == needle)
}

fn array_matches_at(
    hay: &BTreeMap<usize, RuntimeValue>,
    hay_len: usize,
    needle: &BTreeMap<usize, RuntimeValue>,
    needle_len: usize,
    offset: usize,
) -> Result<bool, RuntimeError> {
    if offset + needle_len > hay_len {
        return Ok(false);
    }
    for i in 0..needle_len {
        match (hay.get(&(offset + i)), needle.get(&i)) {
            (None, None) => {}
            (Some(a), Some(b)) => {
                if !a.data_equals(b)? {
                    return Ok(false);
                }
            }
            _ => return Ok(false),
        }
    }
    Ok(true)
}
