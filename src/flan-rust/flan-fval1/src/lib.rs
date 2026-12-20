//! FVAL1 reader, canonical FVAL1 writer, and `debug` writer for `FabricValue`
//! data.

pub mod escape;
pub mod lexer;
pub mod output;
pub mod parser;
pub mod syntax_error;
pub mod writer;

pub use escape::{escape_multiline_line, escape_string_content, format_quoted_string};
pub use output::{OutputSink, OutputSpan, SpanKind, SpanSink, TextSink};
pub use parser::{parse_series, parse_series_bytes, parse_value, parse_value_bytes};
pub use syntax_error::{MAX_DEPTH, SyntaxError, SyntaxLocation};
pub use writer::{
    FormatMode, Layout, spans_debug, spans_fval1, stringify_debug, stringify_fval1, write_value,
};
