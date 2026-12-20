//! `flan`: umbrella library crate. Re-exports `flan_util`, `flan_text_width`,
//! and `flan_data_model`.

pub use flan_data_model::{
    self as data_model, FabricArray, FabricMessage, FabricRecord, IntraCompare, MAX_COMPARE_DEPTH,
    MAX_SYMBOL_LENGTH, Problem, QuantNumber, RuntimeError, Value, ValueType, format_float,
};
pub use flan_text_width::{self as text_width, TextCell, display_width};
pub use flan_util::{self as util, Wtf8Buf, Wtf8String, identifier, is_identifier};
