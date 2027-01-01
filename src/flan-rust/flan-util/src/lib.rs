//! Shared foundational utilities for the Rust Flan implementation.
//!
//! This crate performs no OS I/O, so it compiles cleanly for both native hosts
//! and `wasm32-wasip2`.
//!
//! * [`flan_string`]: The text of Flan strings and names: arbitrary Unicode code
//!   points, surrogates included.
//! * [`identifier`]: Predicates and limits for identifiers, tags, type tags,
//!   whole numbers, and unquoted record keys.
//! * [`location`]: Source spans, 1-based line/column tracking, and formatted
//!   error locations.
//! * [`byte_codec`]: Strict hex and unpadded base64url encoding and decoding.
//! * [`mod@float_pow`]: Correctly rounded binary64 power (`x ** y`) with
//!   ECMA-262 special cases.
//! * [`message_text`]: Error-message quoting rules for strings, syntax tokens,
//!   and Flan member names.
//! * [`source_name`]: Standard names for text sources without a file path.
//! * [`sharing`]: When a slice of one piece of a value shares its storage.
//! * [`string_escapes`]: Backslash-escape cooking for strings and templates.

pub mod byte_codec;
pub mod flan_string;
pub mod float_pow;
pub mod identifier;
pub mod location;
pub mod message_text;
pub mod sharing;
pub mod source_name;
pub mod string_escapes;
mod text_piece;
pub mod tree;

pub use byte_codec::{
    Base64UrlError, HexError, decode_base64url, decode_hex, encode_base64url, encode_hex,
};
pub use flan_string::{
    CodePoints, FlanString, FlanStringAtom, FlanStringAtomBuf, FlanStringBuf, InvalidCodePoint,
    decode_wtf8_next, exceeds_utf16_len, is_wtf8_boundary, locate_last_seq, locate_seq,
    wtf8_utf16_len,
};
pub use float_pow::float_pow;
pub use identifier::{
    MAX_IDENTIFIER_LENGTH, MAX_TAG_COMPONENTS, MAX_VERSION_DIGITS, RESERVED_WORDS, is_identifier,
    is_minimal_whole_number, is_reserved_word, is_tag, is_type_tag, is_unquoted_key,
    is_unquoted_pickle_tag, is_unquoted_tag,
};
pub use location::{LineCol, LineLocator, LineTally, Span, format_span_location};
pub use message_text::{
    content_of, content_of_string, is_non_graphic, list_of, list_of_shown, lone_name_list_of,
    lone_name_text_of_atom, name_text_of_atom, visible_of, visible_of_string,
    visible_of_wtf8_bytes,
};
pub use sharing::shares_storage;
pub use source_name::{SOURCE_PRELUDE, SOURCE_PROGRAM, SOURCE_STDIN, SOURCE_TEXT, source_entry};
pub use string_escapes::{EscapeError, cook_str_escapes, cook_string_escapes};
