//! A program's declaration of its project (`Project`).

use std::collections::{BTreeMap, BTreeSet};

use flan_data_model::{FabricRecord, Value};
use flan_util::{FlanStringAtom, content_of, list_of};

/// The key of a declaration's record which gives the root.
const ROOT_KEY: &str = "root";

/// Why a program with no file cannot declare a project, for the end of a
/// message.
const NO_FILE: &str = "a project's `root` is relative to the program's file, and there is none";

/// Which programs can declare a project, for the end of a message.
const ONLY_FILES: &str = "only a program which `flan` runs from a file can declare one";

/// A kind of program which cannot declare a project.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NotInProject {
    /// A program given with `flan --eval`.
    Eval,
    /// A program of the form `@expression`.
    Expression,
    /// A module.
    Module,
    /// An entry of an interactive session.
    Session,
    /// A program read from stdin.
    Stdin,
    /// A top-level program.
    TopLevel,
    /// A program which a vat is made of.
    Vat,
}

impl NotInProject {
    /// Gets the message for a declaration in a program of this kind.
    pub fn message(self) -> String {
        let (what, why) = match self {
            Self::Eval => ("a program given with `--eval`", NO_FILE),
            Self::Expression => ("a program of the form `@expression`", ONLY_FILES),
            Self::Module => (
                "a module",
                "a module is part of the project which it is loaded in",
            ),
            Self::Session => ("an interactive session", NO_FILE),
            Self::Stdin => ("a program read from stdin", NO_FILE),
            Self::TopLevel => ("a top-level program", ONLY_FILES),
            Self::Vat => ("a program which a vat is made of", ONLY_FILES),
        };
        format!("Cannot declare a project in {what}: {why}.")
    }
}

/// A program's declaration of its project: `project { root: "<directory>" }`.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Project {
    /// The directory of the project's modules, as written.
    pub root: FlanStringAtom,
}

impl Project {
    /// Makes a project from a declaration's record, or gives the message for
    /// what is wrong with the record: first the keys which it may not have, then
    /// a missing `root`, and then a `root` of the wrong class.
    pub fn from_record(record: &FabricRecord) -> Result<Self, String> {
        if let Some(problem) = Self::key_problem(record.keys()) {
            return Err(problem);
        }
        match record.get(&FlanStringAtom::from(ROOT_KEY)) {
            None => Err("A project's record must have a `root`.".to_string()),
            Some(Value::String(root)) => Ok(Self {
                root: root.clone().into(),
            }),
            Some(other) => Err(format!(
                "A project's `root` must be a `String`; got a value of class `{}`.",
                content_of(other.class_name())
            )),
        }
    }

    /// Gets the message for the keys of a declaration's record which it may not
    /// have, whatever their values are, if there are any. The keys may be in any
    /// order, and any of them there more than once.
    pub fn key_problem<'a>(keys: impl Iterator<Item = &'a FlanStringAtom>) -> Option<String> {
        let unknown: BTreeSet<&FlanStringAtom> =
            keys.filter(|k| k.as_ascii() != Some(ROOT_KEY)).collect();
        if unknown.is_empty() {
            return None;
        }
        let unknown: Vec<&FlanStringAtom> = unknown.into_iter().collect();
        let noun = if unknown.len() == 1 { "key" } else { "keys" };
        Some(format!(
            "Unknown {noun} in a project's record: {}.",
            list_of(&unknown, "and")
        ))
    }

    /// Gets the declaration's record, as a program's AST has it.
    pub fn to_record(&self) -> FabricRecord {
        let entries = BTreeMap::from([(
            FlanStringAtom::from(ROOT_KEY),
            Value::string(self.root.clone()),
        )]);
        FabricRecord::from_map(entries).expect("a short key")
    }
}
