//! The Flan interchange data model: all 14 `FabricValue` types, equality,
//! total order, intra-type comparisons, structured problems, and canonical
//! ECMA-262 float formatting.

pub mod array;
pub mod float_fmt;
pub mod message;
pub mod pickle;
pub mod problem;
pub mod record;
pub mod value;

pub use array::FabricArray;
pub use float_fmt::format_float;
pub use message::FabricMessage;
pub use pickle::FabricPickle;
pub use problem::{
    MAX_COMPARE_DEPTH, MAX_SYMBOL_LENGTH, Problem, RuntimeError, render_problem_message,
};
pub use record::FabricRecord;
pub use value::{IntraCompare, QuantNumber, Value, ValueType};
