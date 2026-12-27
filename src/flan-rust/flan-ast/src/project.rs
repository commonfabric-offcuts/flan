//! A program's declaration of its project (`Project`).

use std::collections::{BTreeMap, BTreeSet};

use flan_data_model::{FabricRecord, FabricSymbol, Value};
use flan_util::{FlanStringAtom, content_of, content_of_string, list_of, name_text_of_atom};

/// The key of a declaration's record which gives the root.
const ROOT_KEY: &str = "root";

/// The key of a declaration's record which gives the suffixes.
const SUFFIXES_KEY: &str = "suffixes";

/// The suffix of a module's text, for a declaration which gives none.
const DEFAULT_SUFFIX: &str = ".flan";

/// The form which is reserved for a file of an FVAL1 literal.
const RESERVED_FORM: &str = "fval1";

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

/// How the file of a module is read.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ModuleForm {
    /// As the module's AST, in FVAL1.
    FlanAst,
    /// As the module's text.
    FlanCode,
}

impl ModuleForm {
    /// Gets the symbol which a declaration has for this form.
    fn name(self) -> &'static str {
        match self {
            Self::FlanAst => "flanAst",
            Self::FlanCode => "flanCode",
        }
    }

    /// Gets the form which a symbol is for.
    fn of(name: &FlanStringAtom) -> Option<Self> {
        [Self::FlanCode, Self::FlanAst]
            .into_iter()
            .find(|form| name.as_ascii() == Some(form.name()))
    }
}

/// How a file of each suffix is read, in the order of a record's keys.
pub type Suffixes = BTreeMap<FlanStringAtom, ModuleForm>;

/// A program's declaration of its project: `project { root: "<directory>",
/// suffixes: { "<suffix>": @<form> } }`, the `suffixes` optional.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Project {
    /// The directory of the project's modules, as written.
    pub root: FlanStringAtom,
    /// How a file of each suffix is read, as written, or `None` if the declaration
    /// doesn't say.
    suffixes: Option<Suffixes>,
}

impl Project {
    /// Makes a project from a declaration's record, or gives the message for
    /// what is wrong with the record: first the keys which it may not have, then
    /// a missing `root`, then a `root` of the wrong class, and then what is wrong
    /// with the `suffixes`.
    pub fn from_record(record: &FabricRecord) -> Result<Self, String> {
        if let Some(problem) = Self::key_problem(record.keys()) {
            return Err(problem);
        }
        match record.get(&FlanStringAtom::from(ROOT_KEY)) {
            None => Err("A project's record must have a `root`.".to_string()),
            Some(Value::String(root)) => Ok(Self {
                root: root.clone().into(),
                suffixes: record
                    .get(&FlanStringAtom::from(SUFFIXES_KEY))
                    .map(suffixes_of)
                    .transpose()?,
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
        let unknown: BTreeSet<&FlanStringAtom> = keys
            .filter(|k| !matches!(k.as_ascii(), Some(ROOT_KEY | SUFFIXES_KEY)))
            .collect();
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

    /// Gets how a file of each suffix which a module's may have is read.
    pub fn suffixes(&self) -> Suffixes {
        self.suffixes.clone().unwrap_or_else(|| {
            Suffixes::from([(FlanStringAtom::from(DEFAULT_SUFFIX), ModuleForm::FlanCode)])
        })
    }

    /// Gets the declaration's record, as a program's AST has it: as it is written,
    /// with nothing filled in.
    pub fn to_record(&self) -> FabricRecord {
        let mut entries = BTreeMap::from([(
            FlanStringAtom::from(ROOT_KEY),
            Value::string(self.root.clone()),
        )]);
        if let Some(suffixes) = &self.suffixes {
            let suffixes = suffixes
                .iter()
                .map(|(suffix, form)| {
                    let form = FabricSymbol::new(FlanStringAtom::from(form.name()));
                    (suffix.clone(), Value::Symbol(form.expect("a short name")))
                })
                .collect();
            let suffixes = FabricRecord::from_map(suffixes).expect("keys of a record");
            entries.insert(FlanStringAtom::from(SUFFIXES_KEY), Value::Record(suffixes));
        }
        FabricRecord::from_map(entries).expect("a short key")
    }
}

/// Reads the `suffixes` of a declaration's record, or gives the message for what
/// is wrong with them: first a key which is no suffix, and then a value which is
/// no form.
fn suffixes_of(value: &Value) -> Result<Suffixes, String> {
    let what = "A project's `suffixes` must";
    let Value::Record(record) = value else {
        return Err(format!(
            "{what} be a `Record`; got a value of class `{}`.",
            content_of(value.class_name())
        ));
    };
    if record.is_empty() {
        return Err(format!(
            "{what} not be empty; without it, the one suffix is `{DEFAULT_SUFFIX}`."
        ));
    }

    for suffix in record.keys() {
        let has_slash = suffix.code_points().any(|c| c == u32::from('/'));
        if !suffix.starts_with(".") || suffix.code_point_len() == 1 || has_slash {
            return Err(format!(
                "Each suffix of a project must be a `.` with something after it, and no `/`; got `\"{}\"`.",
                content_of_string(suffix)
            ));
        }
    }

    let mut result = Suffixes::new();
    for (suffix, form) in record.iter() {
        let must = format!(
            "The suffix `\"{}\"` of a project must be `@{}` or `@{}`",
            content_of_string(suffix),
            ModuleForm::FlanCode.name(),
            ModuleForm::FlanAst.name()
        );
        let Value::Symbol(name) = form else {
            return Err(format!(
                "{must}; got a value of class `{}`.",
                content_of(form.class_name())
            ));
        };
        let name = name.clone().into_atom();
        let Some(form) = ModuleForm::of(&name) else {
            let shown = name_text_of_atom(&name);
            return Err(if name.as_ascii() == Some(RESERVED_FORM) {
                format!("{must}; `@{shown}` is not supported yet.")
            } else {
                format!("{must}; got `@{shown}`.")
            });
        };
        result.insert(suffix.clone(), form);
    }
    Ok(result)
}
