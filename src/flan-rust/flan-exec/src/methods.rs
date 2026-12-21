//! Built-in operators, getters, indexing, and core everyday methods for
//! [`RuntimeValue`], based on the JS reference's `MethodCaller`,
//! `FabricIntrinsics`, `FabricInt`, `FabricFloat`, `FabricArray`,
//! `FabricRecord`, `FabricString`, `FabricBlob`, `FabricClass`, and
//! `FabricOutputStream`.

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::hash::Hash;

use flan_ast::{BinaryOp, CallArg, UnaryOp};
use flan_data_model::{
    ArrayItem, FabricArray, FabricArrayBuilder, IntraCompare, MAX_ARRAY_LENGTH, MAX_INT_BITS,
    MAX_SYMBOL_LENGTH, Problem, QuantNumber, RuntimeError, Value,
};
use flan_util::{Span, Wtf8Buf, Wtf8String};
use num_bigint::{BigInt, Sign};

use crate::eval::{EvalError, exec_span};
use crate::problem_err;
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
fn unsupported_builtin_method(target: &RuntimeValue, name: &Wtf8String) -> Option<String> {
    let s = name.as_str()?;
    // Universal built-in methods outside this core slice.
    if matches!(s, "hash" | "op as") {
        return Some(format!("Method `{s}` is not supported yet."));
    }
    let is_known = match target {
        RuntimeValue::Data(Value::Int(_)) => {
            matches!(s, "op <<" | "op >>" | "op &" | "op ^" | "op |" | "op ~")
        }
        RuntimeValue::Data(Value::String(_)) => matches!(
            s,
            "forEach"
                | "map"
                | "endsWith"
                | "endsWithSeq"
                | "locate"
                | "locateLast"
                | "locateLastSeq"
                | "locateSeq"
                | "split"
                | "startsWith"
                | "startsWithSeq"
                | "op [..]"
                | "op [..!]"
        ),
        RuntimeValue::Data(Value::Blob(_)) => matches!(
            s,
            "forEach"
                | "map"
                | "endsWith"
                | "endsWithSeq"
                | "locate"
                | "locateLast"
                | "locateLastSeq"
                | "locateSeq"
                | "startsWith"
                | "startsWithSeq"
                | "op [..]"
                | "op [..!]"
        ),
        RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_) => matches!(
            s,
            "filter"
                | "forEach"
                | "endsWith"
                | "endsWithSeq"
                | "locate"
                | "locateLast"
                | "locateLastSeq"
                | "locateSeq"
                | "map"
                | "startsWith"
                | "startsWithSeq"
                | "op [..]"
                | "op [..!]"
        ),
        RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_) => {
            matches!(s, "filter" | "forEach" | "map")
        }
        RuntimeValue::Class(_) => matches!(
            s,
            "accepts" | "assertAccepts" | "op new" | "op as from" | "op instanceof from"
        ),
        RuntimeValue::Intrinsics(_) => matches!(
            s,
            "get exit"
                | "get Breaker"
                | "get FileSystem"
                | "get InputStream"
                | "get Terminal"
                | "infix <<"
                | "infix >>"
                | "infix &"
                | "infix ^"
                | "infix |"
                | "infix as"
                | "infix instanceof"
                | "interpolate"
                | "message"
                | "template"
        ),
        RuntimeValue::OutputStream(_) => matches!(s, "print" | "printValue"),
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

/// Evaluates a unary prefix operator (`!`, `-`, `+`), matching
/// `LanguageParser.#parsePrefixRest` (`(operand)."op <op>"()`).
pub(crate) fn eval_unary(op: UnaryOp, val: &RuntimeValue) -> Result<RuntimeValue, RuntimeError> {
    match op {
        UnaryOp::Not => match val {
            RuntimeValue::Data(Value::Boolean(b)) => Ok(RuntimeValue::Data(Value::Boolean(!b))),
            _ => Err(missing_method_error(val, &Wtf8String::from("op !"))),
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

/// Evaluates a non-short-circuiting binary operator (arithmetic or comparison),
/// matching `FabricIntrinsics.#callBinary` and comparison intrinsics.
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
        (RuntimeValue::Intrinsics(_), Some("Class")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Class),
        ))),
        (RuntimeValue::Intrinsics(_), Some("Function")) => Ok(Some(RuntimeValue::Class(
            ClassObject::Class(BuiltinClass::Function),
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

/// Resolves the source span for the 1-based evaluated argument `idx_1based`
/// lazily from the AST argument list (avoiding per-call span cloning on the
/// non-error path).
fn resolve_arg_span<'a>(
    call_args: &'a [CallArg],
    omitted_args: &[usize],
    idx_1based: usize,
) -> Option<&'a Span> {
    let target = idx_1based.checked_sub(1)?;
    if omitted_args.is_empty() {
        return call_args.get(target).map(|a| exec_span(a.expr()));
    }
    let mut kept = 0usize;
    let mut omit_pos = 0usize;
    for (i, arg) in call_args.iter().enumerate() {
        if omitted_args.get(omit_pos) == Some(&i) {
            omit_pos += 1;
            continue;
        }
        if kept == target {
            return Some(exec_span(arg.expr()));
        }
        kept += 1;
    }
    None
}

/// Evaluates a method call `target.name(args...)`, locating argument errors at
/// the offending argument's span from `call_args` when available.
pub(crate) fn eval_method_call(
    target: &RuntimeValue,
    name: &Wtf8String,
    args: &[RuntimeValue],
    call_args: &[CallArg],
    omitted_args: &[usize],
    next_iota_id: &mut i64,
) -> Result<Option<RuntimeValue>, EvalError> {
    let at_arg = |err: RuntimeError, idx_1based: usize| -> EvalError {
        let is_arg_error = matches!(
            err.problem().tag().as_str(),
            Some("core.problem.ArgWrongClass@1" | "core.problem.ArgNegative@1")
        );
        if is_arg_error && let Some(sp) = resolve_arg_span(call_args, omitted_args, idx_1based) {
            EvalError::Runtime(err.with_span(sp.clone()))
        } else {
            EvalError::Runtime(err)
        }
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
        _ => {}
    }

    match (target, name.as_str()) {
        // Intrinsics methods.
        (RuntimeValue::Intrinsics(_), Some("iota")) => {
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
            let mut builder = RuntimeArrayBuilder::new();
            for arg in args {
                builder.push(arg.clone())?;
            }
            Ok(Some(builder.finish()?))
        }
        (RuntimeValue::Intrinsics(_), Some("record")) => {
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
                let key = expect_key_arg(name, pos, &chunk[0]).map_err(|e| at_arg(e, pos))?;
                map.insert(key, chunk[1].clone());
            }
            Ok(Some(RuntimeValue::from_record_map(map)?))
        }
        (RuntimeValue::Intrinsics(_), Some("pickle")) => {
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
                            problem_err(Problem::UnpairedSurrogateNotPrintable {}),
                            1,
                        ));
                    };
                    stream.print_str(utf8.as_bytes())?;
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

        // Blob methods.
        (RuntimeValue::Data(Value::Blob(bytes)), Some("keys")) => {
            check_arg_count(name, 0, Some(0), args.len())?;
            let keys: Vec<Value> = (0..bytes.len()).map(Value::int).collect();
            Ok(Some(RuntimeValue::Data(Value::Array(
                FabricArray::from_values(keys)?,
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
            if args.len() == 1 {
                let _ = expect_key_arg(name, 1, &args[0]).map_err(|e| at_arg(e, 1))?;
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
                let key = expect_key_arg(name, pos, &chunk[0]).map_err(|e| at_arg(e, pos))?;
                pairs.set(key, chunk[1].clone());
            }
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
                return Ok(Some(target.clone()));
            }
            let mut map = record_map(target);
            for (key, value) in pairs.into_entries() {
                map.insert(key, value);
            }
            Ok(Some(RuntimeValue::from_record_map(map)?))
        }
        (
            RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
            Some("without"),
        ) => {
            let mut to_remove = HashSet::new();
            for (idx, arg) in args.iter().enumerate() {
                let pos = idx + 1;
                let key = expect_key_arg(name, pos, arg).map_err(|e| at_arg(e, pos))?;
                if record_contains_key(target, &key) {
                    to_remove.insert(key);
                }
            }
            if to_remove.is_empty() {
                return Ok(Some(target.clone()));
            }
            let mut map = record_map(target);
            for key in to_remove {
                map.remove(&key);
            }
            Ok(Some(RuntimeValue::from_record_map(map)?))
        }
        (
            RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
            Some("overlay"),
        ) => {
            let mut count = if record_len(target) == 0 {
                0usize
            } else {
                1usize
            };
            let mut non_empty = if count == 0 { None } else { Some(target) };
            for (idx, arg) in args.iter().enumerate() {
                if !is_record(arg) {
                    return Err(at_arg(
                        arg_wrong_class(name, idx + 1, &["Record"], arg.class_name().as_ref()),
                        idx + 1,
                    ));
                }
                if record_len(arg) != 0 {
                    non_empty = Some(arg);
                    count += 1;
                }
            }
            if count == 0 {
                return Ok(Some(target.clone()));
            }
            if count == 1 {
                return Ok(Some(non_empty.expect("one non-empty record").clone()));
            }
            let mut map = record_map(target);
            for arg in args {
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
    problem_err(Problem::ArgWrongClass {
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

/// Insertion-ordered map preserving first-seen key order while letting later
/// assignments overwrite earlier values, matching JS `Map` and
/// `FabricArray.#Changes`.
struct OrderedChanges<K, V> {
    slots: HashMap<K, usize>,
    entries: Vec<(K, V)>,
}

impl<K: Eq + Hash + Clone, V> OrderedChanges<K, V> {
    fn new() -> Self {
        Self {
            slots: HashMap::new(),
            entries: Vec::new(),
        }
    }

    fn set(&mut self, key: K, value: V) {
        if let Some(&idx) = self.slots.get(&key) {
            self.entries[idx].1 = value;
        } else {
            let idx = self.entries.len();
            self.slots.insert(key.clone(), idx);
            self.entries.push((key, value));
        }
    }

    fn entries(&self) -> &[(K, V)] {
        &self.entries
    }

    fn into_entries(self) -> Vec<(K, V)> {
        self.entries
    }
}

fn is_array(val: &RuntimeValue) -> bool {
    matches!(
        val,
        RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)
    )
}

fn array_len(val: &RuntimeValue) -> usize {
    match val {
        RuntimeValue::Data(Value::Array(a)) => a.len(),
        RuntimeValue::RuntimeArray(a) => a.len(),
        _ => unreachable!(),
    }
}

fn array_size(val: &RuntimeValue) -> usize {
    match val {
        RuntimeValue::Data(Value::Array(a)) => a.size(),
        RuntimeValue::RuntimeArray(a) => a.size(),
        _ => unreachable!(),
    }
}

fn array_get(val: &RuntimeValue, index: usize) -> Option<RuntimeValue> {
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

fn record_contains_key(val: &RuntimeValue, key: &Wtf8String) -> bool {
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
