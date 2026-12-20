//! `flan`: umbrella library crate for reading, writing, and evaluating
//! `FabricValue` data and Flan programs. See the project's top-level
//! `README.md` for the data model and its syntax.

pub use flan_data_model::{
    self as data_model, FabricArray, FabricMessage, FabricRecord, IntraCompare, QuantNumber, Value,
    ValueType, format_float,
};
pub use flan_text_width::{self as text_width, TextCell, display_width};
pub use flan_util::{self as util, Wtf8Buf, Wtf8String, identifier, is_identifier};
