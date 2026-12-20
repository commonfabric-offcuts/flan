//! `flan`: umbrella library crate. Re-exports `flan_util` and
//! `flan_data_model`.

pub use flan_data_model::{
    self as data_model, FabricArray, FabricMessage, FabricPickle, FabricRecord, IntraCompare,
    MAX_COMPARE_DEPTH, MAX_SYMBOL_LENGTH, Problem, QuantNumber, RuntimeError, Value, ValueType,
    format_float,
};
pub use flan_util::{self as util, Wtf8Buf, Wtf8String, identifier, is_identifier};
