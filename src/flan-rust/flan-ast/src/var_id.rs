//! What says which variable a node is of: [`Id`] and [`VarId`].

use std::fmt;

use flan_util::FlanStringAtom;

use crate::{reference_text_of, variable_text_of};

/// What says which variable a `VarRef` is of, as the nearest binding around it which has the same
/// one.
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub enum Id {
    /// A variable which a program names.
    Name(FlanStringAtom),
    /// A variable which the language makes.
    Var(VarId),
}

/// `core.flan.ast.VarId@1`: the id of a variable which the language makes, and which no program
/// can declare. It says what the variable is for, its role.
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub enum VarId {
    /// The breaker of the `block` of this name.
    Breaker(FlanStringAtom),
    /// The breaker of a loop's outer block, which `break` ends.
    Break,
    /// The breaker of a loop's inner block, which `continue` ends.
    Continue,
    /// The breaker of the block around a function's body, which `return` ends.
    Return,
    /// What `this` refers to: in the code of a class's object, the object, and in the class's
    /// static code, the class.
    This,
    /// What `class` refers to in `class.<name>`: in the code of a class's object, the class.
    Class,
    /// The function which a top-level program emits its results with.
    Emit,
}

impl Id {
    /// Returns the name, for a variable which a program names.
    pub fn name(&self) -> Option<&FlanStringAtom> {
        match self {
            Self::Name(name) => Some(name),
            Self::Var(_) => None,
        }
    }

    /// Returns the `VarId`, for a variable which the language makes.
    pub fn var_id(&self) -> Option<&VarId> {
        match self {
            Self::Name(_) => None,
            Self::Var(id) => Some(id),
        }
    }

    /// Formats a reference to the variable as Flan source (`VarRef.referenceTextOf`), for a
    /// message's text of a program. Where a message has the variable alone,
    /// [`Id::variable_text`] gives its text.
    pub fn reference_text(&self) -> String {
        match self {
            Self::Name(name) => reference_text_of(name),
            Self::Var(id) => id.to_string(),
        }
    }

    /// Formats the variable as a message shows it where the message says what kind of thing it is,
    /// or where only a name can be meant (`VarRef.variableTextOf`).
    pub fn variable_text(&self) -> String {
        match self {
            Self::Name(name) => variable_text_of(name),
            Self::Var(id) => id.to_string(),
        }
    }
}

impl From<FlanStringAtom> for Id {
    fn from(name: FlanStringAtom) -> Self {
        Self::Name(name)
    }
}

impl From<&str> for Id {
    fn from(name: &str) -> Self {
        Self::Name(FlanStringAtom::from(name))
    }
}

impl From<VarId> for Id {
    fn from(id: VarId) -> Self {
        Self::Var(id)
    }
}

impl VarId {
    /// The role of a `block`'s breaker.
    pub const BREAKER_ROLE: &'static str = "breaker";

    /// Returns the name of the block whose breaker this is of, if that is its role.
    pub fn name(&self) -> Option<&FlanStringAtom> {
        match self {
            Self::Breaker(name) => Some(name),
            _ => None,
        }
    }

    /// Returns the role.
    pub fn role(&self) -> &'static str {
        match self {
            Self::Breaker(_) => Self::BREAKER_ROLE,
            Self::Break => "break",
            Self::Continue => "continue",
            Self::Return => "return",
            Self::This => "this",
            Self::Class => "class",
            Self::Emit => "emit",
        }
    }

    /// Returns the id of a role which goes with no name, or `None` if that is no such role.
    pub fn of_role(role: &str) -> Option<Self> {
        let ids = [
            Self::Break,
            Self::Continue,
            Self::Return,
            Self::This,
            Self::Class,
            Self::Emit,
        ];
        ids.into_iter().find(|id| id.role() == role)
    }

    /// Returns whether it is the id of a block's breaker, of whatever kind of block: one which a
    /// `Block` may have as its `breakerId`.
    pub fn is_breaker(&self) -> bool {
        match self {
            Self::Breaker(_) | Self::Break | Self::Continue | Self::Return => true,
            Self::This | Self::Class | Self::Emit => false,
        }
    }
}

impl fmt::Display for VarId {
    /// Writes the text of a reference to the variable, as a program writes it: `breaker <name>` for
    /// a `block`'s breaker; and for any other, which no program refers to but by the whole of an
    /// escape, the word which begins that.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Breaker(name) => write!(f, "breaker {}", reference_text_of(name)),
            other => f.write_str(other.role()),
        }
    }
}
