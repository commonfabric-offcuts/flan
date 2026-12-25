//! Iterative state machine for higher-order collection visiting methods
//! (`forEach`, `map`, and `filter` on `Array` and `Record`; `forEach` and
//! `map` on `String` and `Blob`), driven by the VM continuation stack with
//! zero native recursion. An error made here has no span: the VM gives it that of
//! the call.

use std::collections::BTreeMap;

use flan_data_model::{FabricBlob, Problem, Value};
use flan_util::{Wtf8Buf, Wtf8String, Wtf8Text, content_of_wtf8};
use num_bigint::{BigInt, Sign};

use crate::heap::{GcMarker, SessionHeap};
use crate::methods::{
    array_len, array_present_at, array_size, check_no_keywords, check_positional_count, record_map,
};
use crate::problem_err;
use crate::runtime_value::{RuntimeArrayBuilder, RuntimeValue};
use crate::session::EvalError;
use crate::templates::MAX_STRING_UTF16_LEN;



pub(crate) fn check_string_map_utf16_bound(
    cur_u16_len: usize,
    cp: u32,
) -> Result<usize, EvalError> {
    let add_u16 = if cp > 0xFFFF { 2 } else { 1 };
    let next = cur_u16_len.saturating_add(add_u16);
    if next > MAX_STRING_UTF16_LEN {
        return Err(EvalError::Runtime(problem_err(Problem::TextTooLong {
            max: BigInt::from(MAX_STRING_UTF16_LEN),
        })));
    }
    Ok(next)
}

fn expect_filter_bool(val: Option<RuntimeValue>) -> Result<bool, EvalError> {
    match val {
        Some(RuntimeValue::Data(Value::Boolean(b))) => Ok(b),
        None => Err(EvalError::Runtime(problem_err(
            Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("filter"),
                expected: Wtf8String::from("a `Boolean`"),
                actual: Wtf8String::from("`void`"),
            },
        ))),
        Some(other) => Err(EvalError::Runtime(problem_err(
            Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("filter"),
                expected: Wtf8String::from("a `Boolean`"),
                actual: Wtf8String::from(format!(
                    "a value of class `{}`",
                    content_of_wtf8(&Wtf8String::from(other.class_name().as_ref()))
                )),
            },
        ))),
    }
}

fn expect_map_code_point(val: Option<RuntimeValue>) -> Result<u32, EvalError> {
    let expected = Wtf8String::from("a one-code-point `string`");
    match val {
        None => Err(EvalError::Runtime(problem_err(
            Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("map"),
                expected,
                actual: Wtf8String::from("`void`"),
            },
        ))),
        Some(RuntimeValue::Data(Value::String(ref s))) => {
            let cp_len = s.code_point_len();
            if cp_len != 1 {
                return Err(EvalError::Runtime(problem_err(
                    Problem::GivenFunctionResult {
                        callee: Wtf8String::from("method"),
                        name: Wtf8String::from("map"),
                        expected,
                        actual: Wtf8String::from(format!("a `string` of {cp_len} code points")),
                    },
                )));
            }
            Ok(s.code_points().next().expect("checked 1 code point"))
        }
        Some(other) => Err(EvalError::Runtime(problem_err(
            Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("map"),
                expected,
                actual: Wtf8String::from(format!(
                    "a value of class `{}`",
                    content_of_wtf8(&Wtf8String::from(other.class_name().as_ref()))
                )),
            },
        ))),
    }
}

fn expect_map_byte(val: Option<RuntimeValue>) -> Result<u8, EvalError> {
    let expected = Wtf8String::from("an `int` from 0 to 255");
    match val {
        None => Err(EvalError::Runtime(problem_err(
            Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("map"),
                expected,
                actual: Wtf8String::from("`void`"),
            },
        ))),
        Some(RuntimeValue::Data(Value::Int(ref n))) => {
            let v = n.as_bigint();
            if v.sign() == Sign::Minus || v > &BigInt::from(255) {
                return Err(EvalError::Runtime(problem_err(
                    Problem::GivenFunctionResult {
                        callee: Wtf8String::from("method"),
                        name: Wtf8String::from("map"),
                        expected,
                        actual: Wtf8String::from(format!("`{v}`")),
                    },
                )));
            }
            Ok(u8::try_from(v).expect("0..=255 fits in u8"))
        }
        Some(other) => Err(EvalError::Runtime(problem_err(
            Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("map"),
                expected,
                actual: Wtf8String::from(format!(
                    "a value of class `{}`",
                    content_of_wtf8(&Wtf8String::from(other.class_name().as_ref()))
                )),
            },
        ))),
    }
}
