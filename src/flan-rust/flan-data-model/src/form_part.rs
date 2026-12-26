//! What the parts of the value forms take: a `quant`'s unit, a pickle's tag, and so on.

use flan_util::FlanStringAtom;

use crate::problem::Problem;
use crate::value::ValueType;

/// A part of a value form which has an expression in it. The intrinsics' methods which make such a
/// value check what they are given by this, and so does the parser, for a part which is a literal.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FormPart {
    /// What is in the parentheses of a `char`.
    CharContent,
    /// The `blob` of a `hash`.
    HashPayload,
    /// The algorithm tag of a `hash`.
    HashTag,
    /// The name of a message.
    MessageName,
    /// The tag of a pickle.
    PickleTag,
    /// The unit of a `quant`.
    QuantUnit,
    /// The number of a `quant`.
    QuantValue,
}

impl FormPart {
    /// Returns what an error calls the part.
    pub const fn name(self) -> &'static str {
        match self {
            Self::CharContent => "char content",
            Self::HashPayload => "hash payload",
            Self::HashTag => "hash tag",
            Self::MessageName => "message name",
            Self::PickleTag => "pickle tag",
            Self::QuantUnit => "quant unit",
            Self::QuantValue => "quant value",
        }
    }

    /// Returns the types the part may be of.
    pub const fn types(self) -> &'static [ValueType] {
        match self {
            Self::CharContent => &[
                ValueType::Char,
                ValueType::Int,
                ValueType::String,
                ValueType::Symbol,
            ],
            Self::HashPayload => &[ValueType::Blob],
            Self::HashTag | Self::MessageName | Self::PickleTag | Self::QuantUnit => {
                &[ValueType::Symbol]
            }
            Self::QuantValue => &[ValueType::Int, ValueType::Float],
        }
    }

    /// Returns the problem of a value of a class which the part doesn't take.
    pub fn wrong_class(self, class_name: &str) -> Box<Problem> {
        Box::new(Problem::PartWrongClass {
            part: FlanStringAtom::from(self.name()),
            expected: self
                .types()
                .iter()
                .map(|t| FlanStringAtom::from(t.class_name()))
                .collect(),
            class_name: FlanStringAtom::from(class_name),
        })
    }
}
