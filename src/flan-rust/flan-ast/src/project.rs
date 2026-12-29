//! A program's declaration of its project (`Project`).

use std::collections::{BTreeMap, BTreeSet};

use flan_data_model::{FabricRecord, FabricSymbol, Value};
use flan_util::{FlanStringAtom, content_of_string, list_of, name_text_of_atom};

use crate::StandIns;
use crate::stand_ins::class_text_of;

/// The names of a file which make its program that of a project, whose directory
/// is the project's.
pub const PROJECT_FILE_NAMES: [&str; 2] = ["project.flan", "project.fval1"];

/// The name in a project which its file has, and which no module can have.
pub const PROJECT_FILE_MODULE_NAME: &str = "project";

/// Which programs are those of a project, as a message says it.
pub const WHICH_PROGRAMS: &str = "only the program in a `project.flan` or a `project.fval1`";

/// Returns whether a file is that of a project, by its name.
pub fn is_project_file(path: &str) -> bool {
    let name = path.rsplit_once('/').map_or(path, |(_, name)| name);
    PROJECT_FILE_NAMES.contains(&name)
}

/// The key of a declaration's record which gives the suffixes.
const SUFFIXES_KEY: &str = "suffixes";

/// The suffix of a module's text, for a project whose program has no declaration.
const DEFAULT_SUFFIX: &str = ".flan";

/// The form which is reserved for a file of an FVAL1 literal.
const RESERVED_FORM: &str = "fval1";

/// What is so of a project with no declaration, for the end of a message.
const WITHOUT: &str = "without the declaration, the one suffix is `.flan`";

/// A kind of program which cannot declare a project.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NotInProject {
    /// A program given with `flan --eval`.
    Eval,
    /// A program of the form `@expression`.
    Expression,
    /// A module.
    Module,
    /// A program in a file other than a project file.
    OtherFile,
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
    /// Gets this kind, as a message has it.
    fn shown(self) -> &'static str {
        match self {
            Self::Eval => "a program given with `--eval`",
            Self::Expression => "a program of the form `@expression`",
            Self::Module => "a module",
            Self::OtherFile => "a file with this name",
            Self::Session => "an interactive session",
            Self::Stdin => "a program read from stdin",
            Self::TopLevel => "a top-level program",
            Self::Vat => "a program which a vat is made of",
        }
    }

    /// Gets the message for a declaration in a program of this kind.
    pub fn message(self) -> String {
        format!(
            "Cannot declare a project in {}: {WHICH_PROGRAMS} can declare one.",
            self.shown()
        )
    }

    /// Gets the message for an export of a module, `export module`, in a program of
    /// this kind, or `None` if it can have one.
    pub fn module_export_message(self) -> Option<String> {
        (self != Self::Module).then(|| {
            format!(
                "Cannot export a module in {}: {WHICH_PROGRAMS}, or a module, can export one.",
                self.shown()
            )
        })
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

/// A program's declaration of its project: `project { suffixes: { "<suffix>":
/// @<form> } }`. What makes a program that of a project is the name of its file,
/// and not the declaration, which most projects do without.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Project {
    /// How a file of each suffix which a module's may have is read.
    pub suffixes: Suffixes,
}

impl Default for Project {
    /// Makes what a project is without a declaration.
    fn default() -> Self {
        Self {
            suffixes: Suffixes::from([(
                FlanStringAtom::from(DEFAULT_SUFFIX),
                ModuleForm::FlanCode,
            )]),
        }
    }
}

impl Project {
    /// Makes a project from a declaration's record, or gives the message for
    /// what is wrong with the record: first the keys which it may not have, then
    /// missing `suffixes`, and then what is wrong with those. `stand_ins` has what
    /// stands for the objects in the record, if it could have any.
    pub fn from_record(
        record: &FabricRecord,
        stand_ins: Option<&StandIns>,
    ) -> Result<Self, String> {
        if let Some(problem) = Self::key_problem(record.keys()) {
            return Err(problem);
        }
        match record.get(&FlanStringAtom::from(SUFFIXES_KEY)) {
            None => Err(format!(
                "A project's record must have `suffixes`; {WITHOUT}."
            )),
            Some(suffixes) => Ok(Self {
                suffixes: suffixes_of(suffixes, stand_ins)?,
            }),
        }
    }

    /// Gets the message for the keys of a declaration's record which it may not
    /// have, whatever their values are, if there are any. The keys may be in any
    /// order, and any of them there more than once.
    pub fn key_problem<'a>(keys: impl Iterator<Item = &'a FlanStringAtom>) -> Option<String> {
        let unknown: BTreeSet<&FlanStringAtom> = keys
            .filter(|k| !matches!(k.as_ascii(), Some(SUFFIXES_KEY)))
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

    /// Gets the declaration's record, as a program's AST has it.
    pub fn to_record(&self) -> FabricRecord {
        let suffixes = self
            .suffixes
            .iter()
            .map(|(suffix, form)| {
                let form = FabricSymbol::new(FlanStringAtom::from(form.name()));
                (suffix.clone(), Value::Symbol(form.expect("a short name")))
            })
            .collect();
        let suffixes = FabricRecord::from_map(suffixes).expect("keys of a record");
        let entries =
            BTreeMap::from([(FlanStringAtom::from(SUFFIXES_KEY), Value::Record(suffixes))]);
        FabricRecord::from_map(entries).expect("a short key")
    }
}

/// Reads the `suffixes` of a declaration's record, or gives the message for what
/// is wrong with them: first a key which is not a suffix, and then a value
/// which is not a form.
fn suffixes_of(value: &Value, stand_ins: Option<&StandIns>) -> Result<Suffixes, String> {
    let what = "A project's `suffixes` must";
    let Value::Record(record) = value else {
        return Err(format!(
            "{what} be a `Record`; got a value of class `{}`.",
            class_text_of(value, stand_ins)
        ));
    };
    if record.is_empty() {
        return Err(format!("{what} not be empty; {WITHOUT}."));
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
                class_text_of(form, stand_ins)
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
