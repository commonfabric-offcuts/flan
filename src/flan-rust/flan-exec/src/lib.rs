//! Core Flan runtime values, universal prelude, built-in methods, single-pass
//! lexical slot & flat-capture compiler, arena heap with cycle-collecting GC,
//! and recursive evaluator.

use flan_data_model::{Problem, ProblemError, RuntimeError};
use flan_util::FlanStringAtom;

mod builtins;
mod compile;
#[cfg(test)]
mod file_close_tests;
mod formats;
mod guards;
mod hash;
mod heap;
mod higher_order;
mod io_failure;
mod methods;
mod program_modules;
mod runtime_array;
mod runtime_value;
mod session;
mod site;
mod source;
mod source_texts;
mod stack;
mod stand_ins;
mod streams;
mod syntax_recovery;
mod system_iotas;
mod system_modules;
mod templates;
#[cfg(test)]
mod tests;
mod vat_calls;
mod vat_code;
mod vat_crossing;
mod vat_messages;
mod vats;
mod vm;

pub use formats::reader::FormatReaderHandle;
pub use heap::{BreakerHandle, FuncHandle};
pub use io_failure::{CloseError, IoTarget, errno_code_of, io_failed, io_failure_message};
pub use program_modules::{
    FindError, ModuleFound, ModuleReader, ModuleText, ModuleTextError, ModuleTexts, ProjectHost,
};
pub use runtime_array::RuntimeArrayObject;
pub use runtime_value::{
    BuiltinClass, BuiltinFn, ClassObject, DataFormatKind, DebuggerFormatHandle, DebuggerHandle,
    HostFnCallback, HostFnContext, HostFnHandle, IoStreamWriter, IotaObject, NoTerminalFacility,
    OutputStreamHandle, RuntimeMessageObject, RuntimePickleObject, RuntimeRecordObject,
    RuntimeValue, StreamWriteError, StreamWriter, TerminalFacility, TerminalHandle,
    io_error_to_stream_error, stringify_runtime_debug, stringify_runtime_fval1,
    write_runtime_debug,
};
pub use session::{
    EvalError, HostGrants, InterruptSource, LoadError, Session, SystemProgramOutcome,
    is_fval1_ast_source,
};
pub use source_texts::SourceTexts;
pub use stack::{EVALUATOR_STACK_BYTES, declare_stack, spawn_evaluator};
pub use streams::{
    ByteSource, EmptyByteSource, FileKind, FileOpenError, FileOpener, FileSystemHandle,
    InputStreamHandle, IoByteSource, NoFileOpener, RewindableInputStreamHandle, StreamLocation,
    StreamMarkHandle, StreamReadError,
};
pub use vat_calls::{
    CallId, HeldOutput, current_call, note_output, note_output_of_call_from, running_call_of,
};
pub use vats::{ForwarderHandle, LoaderHandle, VatId, VatObjHandle, VatsHandle};

/// Constructs a [`RuntimeError`] from a catalog [`Problem`] without panicking.
pub(crate) fn problem_err(problem: Problem) -> RuntimeError {
    match RuntimeError::try_new(problem) {
        Ok(err) => err,
        Err(ProblemError::SymbolTooLong) => RuntimeError::symbol_too_long(),
        Err(ProblemError::IntTooLarge) => RuntimeError::int_too_large(),
        Err(ProblemError::EmptyField(field)) => RuntimeError::try_new(Problem::EngineFailure {
            kind: FlanStringAtom::from("other"),
            message: Some(FlanStringAtom::from(format!(
                "internal problem field `{field}` was empty"
            ))),
        })
        .expect("engine failure message is non-empty")
        .ending_run(),
    }
}
