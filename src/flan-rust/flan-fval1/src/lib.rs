//! FVAL1 reader, canonical FVAL1 writer, and `debug` writer for `FabricValue`
//! data.

mod escape;
mod lexer;
mod output;
mod parser;
mod stream;
mod syntax_error;
mod writer;

pub use output::{LimitHit, LimitSink, OutputSink, OutputSpan, SpanKind, SpanSink, TextSink};
pub use parser::{
    parse_next_from_stream, parse_one_from_stream, parse_series, parse_series_bytes, parse_value,
    parse_value_bytes, parse_value_wtf8,
};
pub use stream::{
    ByteChunkSource, FIRST_PIECE_SIZE, STREAM_BLOCK_SIZE, StreamOrigin, StreamParseError,
    StreamUtf8Buf,
};
pub use syntax_error::{MAX_DEPTH, SyntaxError, SyntaxLocation};
pub use writer::{
    DEFAULT_DEBUG_MAX_DEPTH, DEFAULT_DEBUG_MAX_ITEMS, DEFAULT_DEBUG_MAX_LENGTH,
    DEFAULT_DEBUG_MAX_LINES, DEFAULT_DEBUG_MAX_TEXT, DebugLimits, FormatMode, Layout,
    format_runtime_error, message_of, spans_debug, spans_debug_with_limits, spans_fval1,
    stringify_debug, stringify_debug_with_limits, stringify_fval1, write_value,
};

/// Cross-crate helpers shared with `flan-parse` and `flan-exec`.
///
/// Not part of the public `flan` API.
#[doc(hidden)]
pub mod internal {
    pub use crate::escape::escape_string_content;
    pub use crate::lexer::{Lexer, LexerMark, NumberValue, Token, TokenKind, is_word_byte};
    pub use crate::parser::{
        TagKind, parse_base64_form_broad_with, parse_broad_tag, parse_hex_form_broad_with,
        value_from_number_token, word_form_ahead,
    };
    pub use crate::writer::{
        format_key, format_name, format_pickle_tag, with_debug_limit_sink, write_cut,
        write_cut_container, write_value_at_indent, write_value_at_indent_step,
        write_value_at_indent_step_and_depth, write_value_at_indent_step_and_depth_with_limits,
    };
}
