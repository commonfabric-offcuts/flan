//! `flan`: umbrella library crate. Re-exports `flan_util`, `flan_text_width`,
//! `flan_data_model`, `flan_fval1`, `flan_tty`, `flan_ast`, `flan_parse`, and
//! `flan_exec`.

pub use flan_ast as ast;
pub use flan_data_model::{
    self as data_model, ArrayItem, FabricArray, FabricArrayBuilder, FabricInt, FabricMessage,
    FabricPickle, FabricRecord, FabricSymbol, IntraCompare, MAX_ARRAY_LENGTH, MAX_COMPARE_DEPTH,
    MAX_INT_BITS, MAX_SYMBOL_LENGTH, Problem, QuantNumber, RuntimeError, Value, ValueType,
    format_float, render_problem_message,
};
pub use flan_exec::{
    self as exec, BuiltinClass, ClassObject, EvalError, FuncHandle, HostFnCallback, HostFnContext,
    HostFnHandle, HostGrants, IotaObject, NoTerminalFacility, OutputStreamHandle,
    RuntimeMessageObject, RuntimeValue, Session, SystemProgramOutcome, TerminalFacility,
    stringify_runtime_debug, stringify_runtime_fval1, write_runtime_debug,
};
/// FVAL1 reader, canonical writer, and `debug` writer.
pub mod fval1 {
    pub use flan_fval1::{
        FormatMode, Layout, MAX_DEPTH, OutputSink, OutputSpan, SpanKind, SpanSink, SyntaxError,
        SyntaxLocation, TextSink, format_runtime_error, message_of, parse_series,
        parse_series_bytes, parse_value, parse_value_bytes, spans_debug, spans_fval1,
        stringify_debug, stringify_fval1, write_value,
    };
}
pub use flan_fval1::{
    FormatMode, Layout, MAX_DEPTH, OutputSink, OutputSpan, SpanKind, SpanSink, SyntaxError,
    SyntaxLocation, TextSink, message_of, parse_series, parse_series_bytes, parse_value,
    parse_value_bytes, spans_debug, spans_fval1, stringify_debug, stringify_fval1, write_value,
};
pub use flan_parse::{self as parse, ParseError, ParseMode};
pub use flan_text_width as text_width;
pub use flan_tty as tty;
pub use flan_util::{self as util, FlanStringAtom, FlanStringAtomBuf, identifier, is_identifier};
