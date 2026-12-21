//! FVAL1 reader, canonical FVAL1 writer, and `debug` writer for `FabricValue`
//! data.

pub mod escape;
pub mod lexer;
pub mod output;
pub mod parser;
pub mod syntax_error;
pub mod writer;

pub use output::{OutputSink, OutputSpan, SpanKind, SpanSink, TextSink};
pub use parser::{parse_series, parse_series_bytes, parse_value, parse_value_bytes};
pub use syntax_error::{MAX_DEPTH, SyntaxError, SyntaxLocation};
pub use writer::{
    FormatMode, Layout, format_debug_tag, format_key, format_name, format_runtime_error,
    message_of, spans_debug, spans_fval1, stringify_debug, stringify_fval1, write_value,
    write_value_at_indent,
};
