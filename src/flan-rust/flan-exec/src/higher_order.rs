//! What the evaluator's visiting methods check (`forEach`, `map`, and `filter` on `Array` and
//! `Record`; `forEach` and `map` on `String` and `Blob`): their arguments, and what the
//! functions given them return. An error made here has no span: that's the call's.

use std::collections::BTreeMap;

use flan_data_model::{Problem, Value};
use flan_util::{FlanStringAtom, content_of_string};
use num_bigint::{BigInt, Sign};

use crate::heap::SessionHeap;
use crate::methods::{check_no_keywords, check_positional_count};
use crate::problem_err;
use crate::runtime_value::RuntimeValue;
use crate::session::EvalError;
use crate::templates::MAX_STRING_UTF16_LEN;

/// A method which visits the elements of its receiver, by calling a function with each.
#[derive(Clone, Copy, Eq, PartialEq)]
pub(crate) enum Visiting {
    ForEach,
    Map,
    Filter,
}

impl Visiting {
    /// Returns the method, for its name.
    fn named(name: &str) -> Option<Self> {
        match name {
            "forEach" => Some(Self::ForEach),
            "map" => Some(Self::Map),
            "filter" => Some(Self::Filter),
            _ => None,
        }
    }

    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::ForEach => "forEach",
            Self::Map => "map",
            Self::Filter => "filter",
        }
    }

    /// Returns which one a call is of, once its arguments are checked, or `None` if it's of
    /// another method.
    pub(crate) fn of_call(
        recv: &RuntimeValue,
        name: &FlanStringAtom,
        pos_args: &[RuntimeValue],
        keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
        heap: &SessionHeap,
    ) -> Result<Option<Self>, EvalError> {
        let Some(method) = name.as_ascii().and_then(Self::named) else {
            return Ok(None);
        };
        let has_it = match recv {
            RuntimeValue::Data(Value::Array(_) | Value::Record(_))
            | RuntimeValue::RuntimeArray(_)
            | RuntimeValue::RuntimeRecord(_) => true,
            RuntimeValue::Data(Value::String(_) | Value::Blob(_)) => method != Self::Filter,
            _ => false,
        };
        if !has_it {
            return Ok(None);
        }
        check_visitor(name, pos_args, keywords, heap)?;
        Ok(Some(method))
    }
}

/// Checks the arguments of a visiting method: one, which can be called.
fn check_visitor(
    name: &FlanStringAtom,
    pos_args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
    heap: &SessionHeap,
) -> Result<(), EvalError> {
    check_positional_count(name, 1, Some(1), pos_args.len()).map_err(EvalError::Runtime)?;
    check_no_keywords(name, keywords).map_err(EvalError::Runtime)?;

    let callback = pos_args[0].clone();
    let not_callable_err = || -> EvalError {
        EvalError::Runtime(problem_err(Problem::ArgWrongValue {
            callee: FlanStringAtom::from("method"),
            name: name.clone(),
            index: BigInt::from(1),
            expected: FlanStringAtom::from("a value which can be called"),
            actual: FlanStringAtom::from(format!(
                "a value of class `{}`",
                content_of_string(&callback.class_name_atom())
            )),
        }))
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
                    .ending_run(),
                ));
            }
            if !heap
                .user_class(oh.class.id)
                .method_table
                .contains_key(&FlanStringAtom::from("op ()"))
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
                    .ending_run(),
                ));
            }
            if !cls
                .static_method_table
                .contains_key(&FlanStringAtom::from("op ()"))
            {
                return Err(not_callable_err());
            }
        }
        _ => {
            return Err(not_callable_err());
        }
    }

    Ok(())
}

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

pub(crate) fn expect_filter_bool(val: Option<RuntimeValue>) -> Result<bool, EvalError> {
    match val {
        Some(RuntimeValue::Data(Value::Boolean(b))) => Ok(b),
        None => Err(EvalError::Runtime(problem_err(
            Problem::GivenFunctionResult {
                callee: FlanStringAtom::from("method"),
                name: FlanStringAtom::from("filter"),
                expected: FlanStringAtom::from("a `Boolean`"),
                actual: FlanStringAtom::from("`void`"),
            },
        ))),
        Some(other) => Err(EvalError::Runtime(problem_err(
            Problem::GivenFunctionResult {
                callee: FlanStringAtom::from("method"),
                name: FlanStringAtom::from("filter"),
                expected: FlanStringAtom::from("a `Boolean`"),
                actual: FlanStringAtom::from(format!(
                    "a value of class `{}`",
                    content_of_string(&FlanStringAtom::from(other.class_name().as_ref()))
                )),
            },
        ))),
    }
}

pub(crate) fn expect_map_code_point(val: Option<RuntimeValue>) -> Result<u32, EvalError> {
    let expected = FlanStringAtom::from("a one-code-point `string`");
    match val {
        None => Err(EvalError::Runtime(problem_err(
            Problem::GivenFunctionResult {
                callee: FlanStringAtom::from("method"),
                name: FlanStringAtom::from("map"),
                expected,
                actual: FlanStringAtom::from("`void`"),
            },
        ))),
        Some(RuntimeValue::Data(Value::String(ref s))) => {
            let cp_len = s.code_point_len();
            if cp_len != 1 {
                return Err(EvalError::Runtime(problem_err(
                    Problem::GivenFunctionResult {
                        callee: FlanStringAtom::from("method"),
                        name: FlanStringAtom::from("map"),
                        expected,
                        actual: FlanStringAtom::from(format!("a `string` of {cp_len} code points")),
                    },
                )));
            }
            Ok(s.code_points().next().expect("checked 1 code point"))
        }
        Some(other) => Err(EvalError::Runtime(problem_err(
            Problem::GivenFunctionResult {
                callee: FlanStringAtom::from("method"),
                name: FlanStringAtom::from("map"),
                expected,
                actual: FlanStringAtom::from(format!(
                    "a value of class `{}`",
                    content_of_string(&FlanStringAtom::from(other.class_name().as_ref()))
                )),
            },
        ))),
    }
}

pub(crate) fn expect_map_byte(val: Option<RuntimeValue>) -> Result<u8, EvalError> {
    let expected = FlanStringAtom::from("an `int` from 0 to 255");
    match val {
        None => Err(EvalError::Runtime(problem_err(
            Problem::GivenFunctionResult {
                callee: FlanStringAtom::from("method"),
                name: FlanStringAtom::from("map"),
                expected,
                actual: FlanStringAtom::from("`void`"),
            },
        ))),
        Some(RuntimeValue::Data(Value::Int(ref n))) => {
            let v = n.as_bigint();
            if v.sign() == Sign::Minus || v > &BigInt::from(255) {
                return Err(EvalError::Runtime(problem_err(
                    Problem::GivenFunctionResult {
                        callee: FlanStringAtom::from("method"),
                        name: FlanStringAtom::from("map"),
                        expected,
                        actual: FlanStringAtom::from(format!("`{v}`")),
                    },
                )));
            }
            Ok(u8::try_from(v).expect("0..=255 fits in u8"))
        }
        Some(other) => Err(EvalError::Runtime(problem_err(
            Problem::GivenFunctionResult {
                callee: FlanStringAtom::from("method"),
                name: FlanStringAtom::from("map"),
                expected,
                actual: FlanStringAtom::from(format!(
                    "a value of class `{}`",
                    content_of_string(&FlanStringAtom::from(other.class_name().as_ref()))
                )),
            },
        ))),
    }
}
