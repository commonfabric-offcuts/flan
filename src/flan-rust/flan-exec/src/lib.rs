//! Core Flan runtime values, universal prelude, built-in methods, and
//! tree-walking evaluator.

mod eval;
mod methods;
mod runtime_value;

pub use eval::{EvalError, MAX_EVAL_DEPTH, Session};
pub use runtime_value::{
    BuiltinClass, IotaObject, OutputStreamHandle, RuntimeValue, stringify_runtime_debug,
    stringify_runtime_fval1, write_runtime_value,
};
