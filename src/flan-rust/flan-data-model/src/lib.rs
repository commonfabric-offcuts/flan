//! The Flan interchange data model: all 15 `FabricValue` types, equality,
//! total order, intra-type comparisons, structured problems, and canonical
//! ECMA-262 float formatting.

pub mod array;
pub mod blob;
pub mod float_fmt;
pub mod form_part;
pub mod hash;
pub mod message;
pub mod pickle;
pub mod problem;
pub mod record;
pub mod sha256;
pub mod value;

pub use array::{
    ArrayElements, ArrayItem, ArrayItems, FabricArray, FabricArrayBuilder, PairElement,
    pair_element_keys,
};
pub use blob::FabricBlob;
pub use float_fmt::format_float;
pub use form_part::FormPart;
pub use hash::{
    ByteTarget, DIRECT_STRING_MAX, FLAN_HASH_PREFIX, Fid1Writer, fid1_digest, fid1_stream,
    flan_digest, flan_stream, hash_value, standard_quant_hash_tag, tags as hash_tags,
};
pub use message::FabricMessage;
pub use pickle::FabricPickle;
pub use problem::{
    MAX_ARRAY_LENGTH, MAX_BLOB_LENGTH, MAX_COMPARE_DEPTH, MAX_INT_BITS, MAX_STRING_LENGTH,
    MAX_SYMBOL_LENGTH, Problem, ProblemError, RuntimeError, is_self_located_tag,
    render_problem_message,
};
pub use record::FabricRecord;
pub use sha256::Sha256;
pub use value::{FabricChar, FabricInt, FabricSymbol, IntraCompare, QuantNumber, Value, ValueType};
