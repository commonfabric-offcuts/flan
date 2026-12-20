//! `flan`: umbrella library crate. Re-exports `flan_util`, `flan_text_width`,
//! `flan_data_model`, and `flan_fval1`.

pub use flan_data_model::{
    self as data_model, FabricArray, FabricMessage, FabricRecord, IntraCompare, MAX_COMPARE_DEPTH,
    MAX_SYMBOL_LENGTH, Problem, QuantNumber, RuntimeError, Value, ValueType, format_float,
};
pub use flan_fval1::{
    self as fval1, FormatMode, Layout, MAX_DEPTH, OutputSink, OutputSpan, SpanKind, SpanSink,
    SyntaxError, SyntaxLocation, TextSink, parse_series, parse_series_bytes, parse_value,
    parse_value_bytes, spans_debug, spans_fval1, stringify_debug, stringify_fval1, write_value,
};
pub use flan_text_width::{self as text_width, TextCell, display_width};
pub use flan_util::{self as util, Wtf8Buf, Wtf8String, identifier, is_identifier};
