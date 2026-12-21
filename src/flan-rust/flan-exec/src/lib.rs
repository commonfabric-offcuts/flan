//! Core Flan runtime values, universal prelude, built-in methods, and
//! iterative evaluator.

use flan_data_model::{Problem, ProblemError, RuntimeError};
use flan_util::Wtf8String;

mod eval;
mod methods;
mod runtime_value;

pub use eval::{EvalError, HostGrants, Session};
pub use runtime_value::{
    BuiltinClass, ClassObject, IoStreamWriter, IotaObject, OutputStreamHandle, RuntimeValue,
    StreamWriteError, StreamWriter, io_error_to_stream_error, stringify_runtime_debug,
    stringify_runtime_fval1, write_runtime_debug,
};

/// Constructs a [`RuntimeError`] from a catalog [`Problem`] without panicking.
pub(crate) fn problem_err(problem: Problem) -> RuntimeError {
    match RuntimeError::try_new(problem) {
        Ok(err) => err,
        Err(ProblemError::SymbolTooLong) => RuntimeError::symbol_too_long(),
        Err(ProblemError::IntTooLarge) => RuntimeError::int_too_large(),
        Err(ProblemError::EmptyField(field)) => RuntimeError::try_new(Problem::EngineFailure {
            kind: Wtf8String::from("other"),
            message: Some(Wtf8String::from(format!(
                "internal problem field `{field}` was empty"
            ))),
        })
        .expect("engine failure message is non-empty")
        .ending_run(),
    }
}
