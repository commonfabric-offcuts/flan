//! Built-in operators, getters, indexing, and core everyday methods for
//! [`RuntimeValue`].

use std::cmp::Ordering;
use std::collections::BTreeMap;

use flan_ast::{BinaryOp, UnaryOp};
use flan_data_model::{
    ArrayItem, FabricArray, FabricArrayBuilder, IntraCompare, MAX_ARRAY_LENGTH, MAX_INT_BITS,
    Problem, QuantNumber, RuntimeError, Value,
};
use flan_util::{Wtf8Buf, Wtf8String};
use num_bigint::{BigInt, Sign};

use crate::runtime_value::{IotaObject, RuntimeArrayBuilder, RuntimeValue};

/// Evaluates a unary prefix operator (`!`, `-`, `+`).
pub(crate) fn eval_unary(op: UnaryOp, val: &RuntimeValue) -> Result<RuntimeValue, RuntimeError> {
    match op {
        UnaryOp::Not => match val {
            RuntimeValue::Data(Value::Boolean(b)) => Ok(RuntimeValue::Data(Value::Boolean(!b))),
            _ => Err(RuntimeError::new(Problem::ClassLacksMethod {
                name: Wtf8String::from("op !"),
                class_name: Wtf8String::from(val.class_name()),
            })),
        },
        UnaryOp::Neg => match val {
            RuntimeValue::Data(Value::Int(n)) => {
                Ok(RuntimeValue::Data(Value::checked_int(-n.as_bigint())?))
            }
            RuntimeValue::Data(Value::Float(x)) => Ok(RuntimeValue::Data(Value::Float(-x))),
            _ => Err(RuntimeError::new(Problem::ClassLacksMethod {
                name: Wtf8String::from("op -"),
                class_name: Wtf8String::from(val.class_name()),
            })),
        },
        UnaryOp::Pos => match val {
            RuntimeValue::Data(Value::Int(n)) => Ok(RuntimeValue::Data(Value::Int(n.clone()))),
            RuntimeValue::Data(Value::Float(x)) => Ok(RuntimeValue::Data(Value::Float(*x))),
            _ => Err(RuntimeError::new(Problem::ClassLacksMethod {
                name: Wtf8String::from("op +"),
                class_name: Wtf8String::from(val.class_name()),
            })),
        },
    }
}

/// Evaluates a non-short-circuiting binary operator (arithmetic or comparison).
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
            eval_arith(left, right, "op **", "exponentiate", int_pow, f64::powf).map(Some)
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
                second_class_name: Wtf8String::from(right.class_name()),
            })),
        },
        RuntimeValue::Data(Value::Float(a)) => match right {
            RuntimeValue::Data(Value::Float(b)) => {
                Ok(RuntimeValue::Data(Value::Float(float_fn(*a, *b))))
            }
            _ => Err(RuntimeError::new(Problem::OperandClassesDiffer {
                verb: Wtf8String::from(verb),
                first_class_name: Wtf8String::from("Float"),
                second_class_name: Wtf8String::from(right.class_name()),
            })),
        },
        _ => Err(RuntimeError::new(Problem::ClassLacksMethod {
            name: Wtf8String::from(method),
            class_name: Wtf8String::from(left.class_name()),
        })),
    }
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
        _ => Err(RuntimeError::new(Problem::NotIndexable {
            class_name: Wtf8String::from(target.class_name()),
        })),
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
            class_name: Wtf8String::from(key.class_name()),
        })),
    }
}

fn expect_record_key(key: &RuntimeValue) -> Result<&Wtf8String, RuntimeError> {
    match key {
        RuntimeValue::Data(Value::Symbol(s)) => Ok(s.as_wtf8()),
        RuntimeValue::Data(Value::String(s)) => Ok(s),
        _ => Err(RuntimeError::new(Problem::RecordKeyWrongClass {
            class_name: Wtf8String::from(key.class_name()),
        })),
    }
}

/// Evaluates a getter access `target.name`.
pub(crate) fn eval_getter(
    target: &RuntimeValue,
    name: &Wtf8String,
) -> Result<Option<RuntimeValue>, RuntimeError> {
    if name.as_str() == Some("class") {
        return Ok(Some(RuntimeValue::Class(target.builtin_class())));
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
            Value::symbol(cls.name()).expect("builtin class name fits within MAX_SYMBOL_LENGTH"),
        ))),
        (RuntimeValue::Class(cls), Some("superclass")) => {
            Ok(cls.superclass().map(RuntimeValue::Class))
        }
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
        _ => Err(RuntimeError::new(Problem::ClassLacksGetter {
            name: name.clone(),
            class_name: Wtf8String::from(target.class_name()),
        })),
    }
}

/// Evaluates a method call `target.name(args...)`.
pub(crate) fn eval_method_call(
    target: &RuntimeValue,
    name: &Wtf8String,
    args: &[RuntimeValue],
    next_iota_id: &mut u64,
) -> Result<Option<RuntimeValue>, RuntimeError> {
    // Handle `get <name>` invoked via method syntax `x."get length"()`.
    if let Some(s) = name.as_str()
        && let Some(getter) = s.strip_prefix("get ")
    {
        let getter_name = Wtf8String::from(getter);
        match eval_getter(target, &getter_name) {
            Ok(res) => {
                check_arg_count(name, 0, Some(0), args.len())?;
                return Ok(res);
            }
            Err(_) => {
                return Err(RuntimeError::new(Problem::ClassLacksMethod {
                    name: name.clone(),
                    class_name: Wtf8String::from(target.class_name()),
                }));
            }
        }
    }

    // Universal comparison methods on every value.
    match name.as_str() {
        Some("op :==:") => {
            check_arg_count(name, 1, Some(1), args.len())?;
            return Ok(Some(RuntimeValue::Data(Value::Boolean(
                target.data_equals(&args[0])?,
            ))));
        }
        Some("op :<=>:") => {
            check_arg_count(name, 1, Some(1), args.len())?;
            if !(target.is_object() && args[0].is_object())
                && target.builtin_class() != args[0].builtin_class()
            {
                return Err(RuntimeError::new(Problem::ComparedClassesDiffer {
                    first_class_name: Wtf8String::from(target.class_name()),
                    second_class_name: Wtf8String::from(args[0].class_name()),
                }));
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
            check_arg_count(name, 1, Some(1), args.len())?;
            return eval_index(target, &args[0]);
        }
        _ => {}
    }

    match (target, name.as_str()) {
        // Intrinsics methods.
        (RuntimeValue::Intrinsics(_), Some("iota")) => {
            check_arg_count(name, 0, Some(1), args.len())?;
            let label = if let Some(arg) = args.first() {
                match arg {
                    RuntimeValue::Data(Value::String(s)) => Some(s.clone()),
                    _ => {
                        return Err(arg_wrong_class(name, 1, &["String"], arg.class_name()));
                    }
                }
            } else {
                None
            };
            let id = *next_iota_id;
            *next_iota_id += 1;
            Ok(Some(RuntimeValue::Iota(IotaObject { id, name: label })))
        }
        (RuntimeValue::Intrinsics(_), Some("emptyArray")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            let count = expect_nonneg_int_arg(name, 1, &args[0])?;
            if count > MAX_ARRAY_LENGTH {
                return Err(RuntimeError::array_too_long());
            }
            let mut builder = FabricArrayBuilder::new();
            builder.push_holes(count as u64)?;
            Ok(Some(RuntimeValue::Data(Value::Array(builder.build()))))
        }
        (RuntimeValue::Intrinsics(_), Some("array")) => {
            let mut builder = RuntimeArrayBuilder::new();
            for arg in args {
                builder.push(arg.clone())?;
            }
            Ok(Some(builder.finish()?))
        }
        (RuntimeValue::Intrinsics(_), Some("record")) => {
            if !args.len().is_multiple_of(2) {
                return Err(RuntimeError::new(Problem::ArgsUnpaired {
                    callee: Wtf8String::from("method"),
                    name: name.clone(),
                    actual: BigInt::from(args.len()),
                    single: false,
                }));
            }
            let mut map = BTreeMap::new();
            for (idx, chunk) in args.as_chunks::<2>().0.iter().enumerate() {
                let key = expect_key_arg(name, idx * 2 + 1, &chunk[0])?;
                map.insert(key, chunk[1].clone());
            }
            Ok(Some(RuntimeValue::from_record_map(map)?))
        }
        (RuntimeValue::Intrinsics(_), Some(op_name)) if op_name.starts_with("infix ") => {
            let bin = match op_name {
                "infix +" => Some(BinaryOp::Add),
                "infix -" => Some(BinaryOp::Sub),
                "infix *" => Some(BinaryOp::Mul),
                "infix /" => Some(BinaryOp::Div),
                "infix %" => Some(BinaryOp::Rem),
                "infix **" => Some(BinaryOp::Pow),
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
                eval_binary(op, &args[0], &args[1])
            } else {
                Err(RuntimeError::new(Problem::ClassLacksMethod {
                    name: name.clone(),
                    class_name: Wtf8String::from(target.class_name()),
                }))
            }
        }

        // OutputStream methods (`stdout`, `stderr`).
        (RuntimeValue::OutputStream(stream), Some("printStr")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            match &args[0] {
                RuntimeValue::Data(Value::String(s)) => {
                    let Some(utf8) = s.as_str() else {
                        return Err(RuntimeError::new(Problem::UnpairedSurrogateNotPrintable {}));
                    };
                    stream.write_bytes(utf8.as_bytes())?;
                    Ok(None)
                }
                other => Err(arg_wrong_class(name, 1, &["String"], other.class_name())),
            }
        }
        (RuntimeValue::OutputStream(stream), Some("writeBytes")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            match &args[0] {
                RuntimeValue::Data(Value::Blob(bytes)) => {
                    stream.write_bytes(bytes)?;
                    Ok(None)
                }
                other => Err(arg_wrong_class(name, 1, &["Blob"], other.class_name())),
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
                eval_unary(UnaryOp::Pos, target).map(Some)
            } else {
                eval_binary(BinaryOp::Add, target, &args[0])
            }
        }
        (RuntimeValue::Data(Value::Int(_)), Some("op -")) => {
            check_arg_count(name, 0, Some(1), args.len())?;
            if args.is_empty() {
                eval_unary(UnaryOp::Neg, target).map(Some)
            } else {
                eval_binary(BinaryOp::Sub, target, &args[0])
            }
        }
        (RuntimeValue::Data(Value::Int(_)), Some("op *")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            eval_binary(BinaryOp::Mul, target, &args[0])
        }
        (RuntimeValue::Data(Value::Int(_)), Some("op /")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            eval_binary(BinaryOp::Div, target, &args[0])
        }
        (RuntimeValue::Data(Value::Int(_)), Some("op %")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            eval_binary(BinaryOp::Rem, target, &args[0])
        }
        (RuntimeValue::Data(Value::Int(_)), Some("op **")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            eval_binary(BinaryOp::Pow, target, &args[0])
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
                eval_unary(UnaryOp::Pos, target).map(Some)
            } else {
                eval_binary(BinaryOp::Add, target, &args[0])
            }
        }
        (RuntimeValue::Data(Value::Float(_)), Some("op -")) => {
            check_arg_count(name, 0, Some(1), args.len())?;
            if args.is_empty() {
                eval_unary(UnaryOp::Neg, target).map(Some)
            } else {
                eval_binary(BinaryOp::Sub, target, &args[0])
            }
        }
        (RuntimeValue::Data(Value::Float(_)), Some("op *")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            eval_binary(BinaryOp::Mul, target, &args[0])
        }
        (RuntimeValue::Data(Value::Float(_)), Some("op /")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            eval_binary(BinaryOp::Div, target, &args[0])
        }
        (RuntimeValue::Data(Value::Float(_)), Some("op %")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            eval_binary(BinaryOp::Rem, target, &args[0])
        }
        (RuntimeValue::Data(Value::Float(_)), Some("op **")) => {
            check_arg_count(name, 1, Some(1), args.len())?;
            eval_binary(BinaryOp::Pow, target, &args[0])
        }

        // Boolean methods.
        (RuntimeValue::Data(Value::Boolean(_)), Some("op !")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            eval_unary(UnaryOp::Not, target).map(Some)
        }

        // String methods.
        (RuntimeValue::Data(Value::String(s)), Some("keys")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            let keys: Vec<Value> = (0..s.code_point_len()).map(Value::int).collect();
            Ok(Some(RuntimeValue::Data(Value::Array(
                FabricArray::from_values(keys),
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
            let mut builder = RuntimeArrayBuilder::new();
            builder.extend_from_runtime(target)?;
            for arg in args {
                builder.push(arg.clone())?;
            }
            Ok(Some(builder.finish()?))
        }
        (RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_), Some("concat")) => {
            let mut builder = RuntimeArrayBuilder::new();
            builder.extend_from_runtime(target)?;
            for (idx, arg) in args.iter().enumerate() {
                if !matches!(
                    arg,
                    RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)
                ) {
                    return Err(arg_wrong_class(name, idx + 1, &["Array"], arg.class_name()));
                }
                builder.extend_from_runtime(arg)?;
            }
            Ok(Some(builder.finish()?))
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
            if args.len() == 1 {
                let _ = expect_key_arg(name, 1, &args[0])?;
                return Ok(Some(target.clone()));
            }
            if !args.len().is_multiple_of(2) {
                return Err(RuntimeError::new(Problem::ArgsUnpaired {
                    callee: Wtf8String::from("method"),
                    name: name.clone(),
                    actual: BigInt::from(args.len()),
                    single: true,
                }));
            }
            let mut map = record_map(target);
            for (idx, chunk) in args.as_chunks::<2>().0.iter().enumerate() {
                let key = expect_key_arg(name, idx * 2 + 1, &chunk[0])?;
                map.insert(key, chunk[1].clone());
            }
            Ok(Some(RuntimeValue::from_record_map(map)?))
        }
        (
            RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
            Some("without"),
        ) => {
            let mut map = record_map(target);
            for (idx, arg) in args.iter().enumerate() {
                let key = expect_key_arg(name, idx + 1, arg)?;
                map.remove(&key);
            }
            Ok(Some(RuntimeValue::from_record_map(map)?))
        }
        (
            RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
            Some("overlay"),
        ) => {
            let mut map = record_map(target);
            for (idx, arg) in args.iter().enumerate() {
                if !matches!(
                    arg,
                    RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_)
                ) {
                    return Err(arg_wrong_class(
                        name,
                        idx + 1,
                        &["Record"],
                        arg.class_name(),
                    ));
                }
                map.extend(record_map(arg));
            }
            Ok(Some(RuntimeValue::from_record_map(map)?))
        }

        _ => Err(RuntimeError::new(Problem::ClassLacksMethod {
            name: name.clone(),
            class_name: Wtf8String::from(target.class_name()),
        })),
    }
}

fn js_round(x: f64) -> f64 {
    if !x.is_finite() || x == 0.0 {
        return x;
    }
    if (-0.5..0.0).contains(&x) {
        return -0.0;
    }
    (x + 0.5).floor()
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

fn check_arg_count(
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
        other => Err(arg_wrong_class(name, index, &["Int"], other.class_name())),
    }
}

fn expect_key_arg(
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
            other.class_name(),
        )),
    }
}

fn record_map(val: &RuntimeValue) -> BTreeMap<Wtf8String, RuntimeValue> {
    match val {
        RuntimeValue::Data(Value::Record(rec)) => rec
            .iter()
            .map(|(k, v)| (k.clone(), RuntimeValue::Data(v.clone())))
            .collect(),
        RuntimeValue::RuntimeRecord(map) => (**map).clone(),
        _ => unreachable!(),
    }
}
