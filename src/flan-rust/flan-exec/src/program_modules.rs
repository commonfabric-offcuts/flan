//! A program's own modules (JS `ProgramModules`): those which a program that a
//! host runs from a file imports from, by the schemes `project:`, `module:`, and
//! `this:`, and those which they do, and so on.
//!
//! Every module is found, parsed, and checked before anything is evaluated. Then
//! each is evaluated once, after those which it imports from, and then the
//! program is. Where the texts come from is only known to the host, by the trait
//! [`ModuleTexts`].
//!
//! The loading looks for nothing itself. A step of it which needs something stops,
//! with [`Stop::Needed`], and is done again once that is there. So a step changes
//! nothing before it has all that it needs, but for keeping what it was given.
//!
//! An error found as modules are loaded is located by the path of the file
//! which it is in. Once a program runs, its locations have a module's whole
//! name in place of that, `project:<name>`, and for the project file,
//! `project:project`, whether each is a text or an AST. They are the same
//! wherever the files are.

use std::collections::{HashMap, HashSet, VecDeque};
use std::rc::Rc;
use std::sync::Arc;

use flan_ast::core_ast::{CoreImport, CoreProgram, is_import_source, is_module_scheme};
use flan_ast::{ModuleForm, PROJECT_FILE_MODULE_NAME, Project, WHICH_PROGRAMS, variable_text_of};
use flan_data_model::Problem;
use flan_fval1::parse_value;
use flan_parse::{
    CoreCheckOptions, ParseError, ParseMode, ScopeBindings, check_core_syntax,
    core_syntax_problems, first_use_spans, lower_repl_program, module_from_value, parse_program,
};
use flan_util::{FlanStringAtom, Span, name_text_of_atom, visible_of_string};

use crate::builtins::{is_known_core_source, lookup_source_binding};
use crate::problem_err;
use crate::runtime_value::RuntimeValue;
use crate::session::{EvalError, LoadError, OnProblem, UnboundCheck, UnboundName, attach_path};
use crate::source::SourceEntry;
use crate::source_texts::SourceTexts;
use crate::syntax_recovery::later_errors_of;
use crate::system_modules::{ModuleLibrary, with_exports_record};
use crate::vats::{VatId, VatTable};

/// Why a module's text cannot be given.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ModuleTextError {
    /// It cannot be read. This says why, as the end of a sentence, with its period.
    Unavailable(String),
    /// It is not well-formed UTF-8. The message has its location.
    Malformed(String),
}

/// The text of a module, and how it is read.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ModuleText {
    /// The text.
    pub text: String,
    /// How it is read.
    pub form: ModuleForm,
}

/// Why there is nothing of a name which can be used, as the end of a sentence, with
/// its period.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FindError {
    /// There is nothing, or more than one thing, or what's there is not part of the
    /// project.
    Unusable(String),
    /// What's there can't be told, as when the host fails to look.
    Unknown(String),
}

/// What reads the text of a module, or gives why it can't, as when there is no
/// module. An error in the text is located in the path of its file.
pub type ModuleReader = Box<dyn Fn() -> Result<ModuleText, ModuleTextError>>;

/// What a project has of a name.
pub struct ModuleFound {
    /// Whether it is a directory, which may have other modules in it.
    pub is_directory: bool,
    /// The path of the file which has the text of the module of the name, or
    /// `None` if there is no such module, as for a directory which only holds
    /// others. It's only for a person to read, in an error found as modules are
    /// loaded: nothing which the program could see has it.
    pub path: Option<FlanStringAtom>,
    /// What reads the module of the name.
    pub reader: ModuleReader,
}

/// Where the modules of a project come from, which is all that anything here knows
/// of it: files, say, or a bundle.
pub trait ModuleTexts {
    /// Finds what there is of a whole name without the scheme, such as
    /// `parser.tokenizer`; or if there is nothing which can be used, gives why, as
    /// the end of a sentence, with its period: that there is nothing of the name, or
    /// more than one thing, or that it is not part of this project. This is
    /// asked for each part of a name on the way first, `parser` here, and for a
    /// longer name only if that part is a directory; and it is asked just once
    /// for any name.
    fn find(&self, name: &str) -> Result<ModuleFound, FindError>;
}

/// A host which runs a program that may be a project's.
pub trait ProjectHost {
    /// Gets where the modules of the program's project come from, given the
    /// program's declaration of it, if it has one; or `None` if the program is
    /// not a project file.
    fn modules_of(&self, declared: Option<&Project>) -> Option<Box<dyn ModuleTexts>>;
}

/// What the loading of code needs next, of a module or a directory.
#[derive(Clone)]
pub(crate) struct ModuleNeed {
    /// The whole name.
    pub(crate) name: String,
    pub(crate) what: NeedKind,
}

/// A kind of thing which is needed.
#[derive(Clone, Copy, Eq, PartialEq)]
pub(crate) enum NeedKind {
    /// What there is of the name.
    Kind,
    /// The module.
    Module,
}

impl NeedKind {
    /// Returns its name, as a program sees it.
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Kind => "kind",
            Self::Module => "module",
        }
    }
}

/// What there is of a name.
#[derive(Clone)]
pub(crate) struct NameKind {
    /// Whether it is a directory, which may have other modules in it.
    pub(crate) is_directory: bool,
    pub(crate) is_module: bool,
    /// The path of the module's file, for a message, if that is known.
    pub(crate) path: Option<FlanStringAtom>,
    /// Why there is no module, if there is none and that was given, as the end of a
    /// sentence, with its period.
    pub(crate) why_not: Option<FlanStringAtom>,
}

/// What a name is looked for.
#[derive(Clone, Copy, Eq, PartialEq)]
enum FindFor {
    /// To import from the module of the name, or to export that.
    Import,
    /// Only to see what's there, so that a module which would have to be read is needed,
    /// whether or not it was given.
    Look,
    /// Only for a better message, so that no module is read for it.
    Hint,
    /// To add the module, which can be private.
    Add,
}

/// What stops a step of the loading.
enum Stop {
    /// It needs something.
    Needed(ModuleNeed),
    /// It has a problem, which ends the loading.
    Error(EvalError),
}

impl From<EvalError> for Stop {
    fn from(error: EvalError) -> Self {
        Self::Error(error)
    }
}

/// A binding of an import from a module: the name which it binds, the module's
/// whole name, and the name of the module's export.
pub(crate) struct ModuleBinding {
    pub(crate) name: FlanStringAtom,
    pub(crate) module: String,
    pub(crate) key: FlanStringAtom,
}

/// A module which is loaded.
pub(crate) struct LoadedModule {
    pub(crate) name: String,
    /// The module's program, with the record of its exports as its result.
    pub(crate) program: CoreProgram,
    pub(crate) top_block_depth: usize,
    pub(crate) source_entry: Arc<SourceEntry>,
    pub(crate) imports: ModuleImports,
}

/// What a program or a module imports from modules.
#[derive(Default)]
pub(crate) struct ModuleImports {
    /// The whole names of the modules, in order.
    pub(crate) uses: Vec<String>,
    pub(crate) bindings: Vec<ModuleBinding>,
}

/// A program to load modules for.
pub(crate) struct ProgramToLoad<'a> {
    pub(crate) program: &'a CoreProgram,
    /// The path of each location in it.
    pub(crate) path: Option<&'a FlanStringAtom>,
    /// The errors of its guards, if what it imports is to be checked too, once
    /// everything which it needs is loaded.
    pub(crate) guards: Option<&'a [ParseError]>,
}

/// The modules of a program, or of a vat, whose loading may still be under way.
#[derive(Default)]
pub(crate) struct ProgramModules {
    /// The modules which are loaded, by whole name, until they are evaluated.
    unevaluated: HashMap<String, LoadedModule>,
    /// The whole names of those of a program, in the order in which they're loaded.
    order: Vec<String>,
    /// The whole names of the modules which are loaded, evaluated or not.
    done: HashSet<String>,
    /// What a program which is loaded imports from modules, if that was to be checked.
    program_imports: Option<ModuleImports>,
    /// Whether what is being loaded is the program.
    is_adding_program: bool,
    /// What is needed next, if the loading is under way.
    need: Option<ModuleNeed>,
    /// The name with which what is being loaded began, and whether it's only that of
    /// a directory; until the loading of that begins.
    root: Option<(String, bool)>,
    /// The modules which are given and not read yet, by whole name.
    given: HashMap<String, CoreProgram>,
    /// The whole names of the modules which were given before anything needed them, and
    /// are yet to be loaded.
    to_load: VecDeque<String>,
    /// The whole names of what is being loaded, for which what there is is new.
    fresh_found: HashSet<String>,
    /// The whole names of the modules which were read, or whose AST was taken, in what is
    /// being loaded.
    fresh_read: HashSet<String>,
    /// The whole names whose path in `found` came with a module, in what is being loaded.
    fresh_paths: HashSet<String>,
    /// The whole names of the modules which were given as public: each is as if what it's
    /// directly in had exported it.
    public_names: HashSet<String>,
    /// The whole names in `public_names` which are new in what is being loaded.
    fresh_public: HashSet<String>,
    /// What is being loaded, the program first, each of which imports from the next.
    under_way: Vec<Loading>,
    /// Where each module is in `under_way`, by whole name.
    places: HashMap<String, usize>,
    /// The searches for modules in the step under way. The step begins again each time that
    /// it's given something which it needs, and each search then goes on from where it was.
    searches: Vec<Search>,
    /// How many of the modules which a module exports are checked, in the step under way,
    /// with the whole name of that module (empty for the program).
    checked_exports: Option<(String, usize)>,
    /// The names which each module read so far exports, by its whole name.
    exports: HashMap<String, HashSet<FlanStringAtom>>,
    /// What each name asked for so far is, if it can be used.
    found: HashMap<String, Rc<NameKind>>,
    /// Why each other name asked for so far can't be used.
    unusable_names: HashMap<String, NameProblem>,
    /// The names of the modules which each module read so far exports, by its whole
    /// name, whether or not it is loaded, and those of the program, by an empty one.
    module_exports: HashMap<String, Rc<HashSet<FlanStringAtom>>>,
    /// The names of the modules which each module exports that was only on the way to
    /// another, in an addition which is done, by its whole name. If it's given again,
    /// those stay.
    settled_exports: HashMap<String, Rc<HashSet<FlanStringAtom>>>,
    /// The modules which are read, and for which it's yet to be checked that there is
    /// each module which they export, by whole name.
    parsed: HashMap<String, ParsedModule>,
    /// Why there is no text of a module, by its whole name, until that is noted.
    unavailable: HashMap<String, FlanStringAtom>,
    /// The modules which are read, and whose loading hasn't begun, by whole name.
    /// One which is only on the way to another that is imported stays here.
    waiting: HashMap<String, ParsedModule>,
    /// The whole names of the modules which cannot be read or parsed, once that is
    /// noted.
    unreadable: HashSet<String>,
    /// The whole names of the modules which are exported and cannot be, once that is
    /// noted.
    bad_exports: HashSet<String>,
    /// The whole names for which it can't be told what there is, once that is noted.
    unknown: HashSet<String>,
    /// The whole names of the directories which have no file of their own name and
    /// are used as modules, once that is noted.
    fileless: HashSet<String>,
    /// The imports from modules whose exports aren't known, because of a problem
    /// which is noted.
    unusable: HashSet<*const CoreImport>,
    /// Whether the program is a project's.
    is_project: bool,
    /// Whether the program may have modules, so that the sources of the schemes
    /// `project:`, `module:`, and `this:` are modules here.
    is_active: bool,
}

impl ProgramModules {
    /// Creates those of a vat, which has no code yet.
    pub(crate) fn for_vat() -> Self {
        Self {
            is_project: true,
            is_active: true,
            ..Self::default()
        }
    }

    /// Gives the modules of a program, in the order in which they are to be evaluated.
    pub(crate) fn into_modules(mut self) -> Vec<LoadedModule> {
        let order = std::mem::take(&mut self.order).into_iter();
        order.map(|name| self.take_module(&name)).collect()
    }

    /// Gets what a module which is loaded, and not evaluated, imports from: the whole
    /// names of the modules, in order.
    pub(crate) fn uses_of(&self, name: &str) -> &[String] {
        let module = self.unevaluated.get(name);
        module.map_or(&[], |module| &module.imports.uses)
    }

    /// Takes a module out, to evaluate it.
    pub(crate) fn take_module(&mut self, name: &str) -> LoadedModule {
        let module = self.unevaluated.remove(name);
        module.expect("it's loaded, and not evaluated")
    }

    /// Returns whether a module is loaded, evaluated or not.
    pub(crate) fn has_module(&self, name: &str) -> bool {
        self.done.contains(name)
    }

    /// Lets go of the AST of each module which was only on the way to another. An AST
    /// takes much memory, and may never be needed. If the module is to be loaded after all,
    /// it's asked for again.
    pub(crate) fn drop_unloaded(&mut self) {
        for (name, _) in self.waiting.drain() {
            let exports = self.module_exports[&name].clone();
            self.settled_exports.insert(name, exports);
        }
    }

    /// Returns whether a module exports the same modules as before, if it was given before,
    /// only on the way to another. What is loaded relies on those.
    pub(crate) fn has_same_exports(&self, name: &str, program: &CoreProgram) -> bool {
        self.settled_exports.get(name).is_none_or(|before| {
            let names = program.module_exports.iter().map(|export| &export.name);
            names.collect::<HashSet<_>>() == before.iter().collect()
        })
    }

    /// Gets what is needed next, if anything is.
    pub(crate) fn need(&self) -> Option<&ModuleNeed> {
        self.need.as_ref()
    }

    /// Returns whether there is a program, or one is being loaded.
    pub(crate) fn has_program(&self) -> bool {
        self.module_exports.contains_key("")
    }

    /// Takes what a program imports from modules, once it's loaded.
    pub(crate) fn take_program_imports(&mut self) -> Option<ModuleImports> {
        self.program_imports.take()
    }

    /// Sets whether the program which is to be loaded is a project's. If not, it can have no
    /// modules of its own.
    pub(crate) fn set_is_project(&mut self, is_project: bool) {
        self.is_project = is_project;
    }

    /// Sets that there is a program, which exports no modules.
    pub(crate) fn set_plain_program(&mut self) {
        self.module_exports.insert(String::new(), Rc::default());
    }

    /// Returns why something of a name can't be given now, if it can't: it isn't what is
    /// needed, or if nothing is, it can't begin a loading. A module can also be given
    /// where what there is of its name is what is needed.
    pub(crate) fn why_not_addable(&self, name: &str, what: NeedKind) -> Option<String> {
        if let Some(need) = &self.need
            && need.name == name
            && (need.what == what || what == NeedKind::Module)
        {
            return None;
        }
        let is_there = match what {
            NeedKind::Kind => self.found.contains_key(name),
            // One which was only on the way to another, in an earlier addition, can be
            // added now.
            NeedKind::Module => {
                self.given.contains_key(name)
                    || self.done.contains(name)
                    || (self.module_exports.contains_key(name) && self.fresh_read.contains(name))
            }
        };
        if is_there && !name.is_empty() {
            Some("there is one already.".to_string())
        } else if let Some(need) = &self.need {
            Some(format!("`{}` is needed first.", need.name))
        } else if !is_import_source(&path_of(name)) {
            Some("that is not the name of a module.".to_string())
        } else {
            None
        }
    }

    /// Sets what there is of a name, which is new.
    fn set_found(&mut self, name: &str, kind: NameKind) {
        self.found.insert(name.to_string(), Rc::new(kind));
        self.fresh_found.insert(name.to_string());
    }

    /// Ends the loading under way, dropping whatever isn't finished. A module which is
    /// finished stays, and with it, what there is of each name on the way to it or which
    /// it exports. What there is of a name which was loaded before stays too.
    pub(crate) fn abandon(&mut self) {
        let mut kept: HashSet<String> = HashSet::new();
        for name in &self.done {
            let mut at = name.as_str();
            while !at.is_empty() {
                kept.insert(at.to_string());
                at = outer_of(at);
            }
        }
        if self.is_adding_program {
            self.module_exports.remove("");
        }
        for name in &self.fresh_read {
            if !self.done.contains(name) {
                self.exports.remove(name);
                self.module_exports.remove(name);
                self.waiting.remove(name);
            }
        }
        let exported: Vec<String> = kept
            .iter()
            .filter_map(|name| self.module_exports.get(name).map(|parts| (name, parts)))
            .flat_map(|(name, parts)| {
                let parts = parts.iter().filter_map(FlanStringAtom::as_ascii);
                parts.map(|part| joined(name, part)).collect::<Vec<_>>()
            })
            .collect();
        kept.extend(exported);
        for name in &self.fresh_found {
            if !kept.contains(name) {
                self.found.remove(name);
            }
        }
        for name in &self.fresh_paths {
            // Another can be given in its place, from elsewhere.
            if !self.done.contains(name)
                && let Some(found) = self.found.get_mut(name)
            {
                Rc::make_mut(found).path = None;
            }
        }
        for name in &self.fresh_public {
            if !self.done.contains(name) {
                self.public_names.remove(name);
            }
        }
        self.end_loading();
    }

    /// Ends the loading under way, all of which is finished or dropped.
    fn end_loading(&mut self) {
        self.is_adding_program = false;
        self.need = None;
        self.root = None;
        self.given.clear();
        self.to_load.clear();
        self.fresh_found.clear();
        self.fresh_paths.clear();
        self.fresh_public.clear();
        self.fresh_read.clear();
        self.under_way.clear();
        self.places.clear();
        self.end_step();
        self.unusable_names.clear();
        self.parsed.clear();
        self.unavailable.clear();
    }

    /// Ends the step under way, which is finished, so that the next begins from its start.
    fn end_step(&mut self) {
        self.searches.clear();
        self.checked_exports = None;
    }

    /// Gets the path which the program's own spans have as it runs, if that
    /// isn't the one which it is given by.
    pub(crate) fn run_path(&self) -> Option<FlanStringAtom> {
        self.is_project
            .then(|| path_of(PROJECT_FILE_MODULE_NAME).into())
    }

    /// Gets the whole name of the module which a source names, imported by what is
    /// in the given directory. It is `None` for a source which is not a module's.
    pub(crate) fn module_of(&self, source: &str, directory: &Directory) -> Option<String> {
        if !self.is_active {
            return None;
        }
        let (scheme, path) = module_source(source)?;
        Some(joined(directory.base_of(scheme).unwrap_or(""), path))
    }

    /// Gets a directory by its whole name, which was looked up, or is empty for the
    /// project's own.
    fn directory_of(&self, name: &str) -> Directory {
        let mut module = name;
        while !module.is_empty() && !self.is_module(module) {
            module = outer_of(module);
        }
        Directory {
            name: name.to_string(),
            module_length: module.len(),
        }
    }

    /// Returns whether there is a module of a name which was looked up.
    fn is_module(&self, name: &str) -> bool {
        self.found.get(name).is_some_and(|found| found.is_module)
    }

    /// Says that a module, whose name was looked up, is a single file, and so
    /// has no modules in it, as the end of a sentence with its period.
    fn is_file(&self, name: &str) -> String {
        match &self.found[name].path {
            Some(path) => format!(
                "is the file `{}`, with no modules in it.",
                visible_of_string(path)
            ),
            None => "is a file, with no modules in it.".to_string(),
        }
    }

    /// Gets what there is of a name, of a module or of a directory, or why there is
    /// nothing which can be used, once that has been asked for.
    fn look_up(&self, name: &str) -> Result<Rc<NameKind>, NameProblem> {
        if let Some(found) = self.found.get(name) {
            return Ok(Rc::clone(found));
        }
        Err(match self.unusable_names.get(name) {
            Some(NameProblem::Unusable(why)) => NameProblem::Unusable(why.clone()),
            Some(NameProblem::Unknown(why, name)) => {
                NameProblem::Unknown(why.clone(), name.clone())
            }
            Some(_) => unreachable!("nothing else is kept"),
            None => needed(name, NeedKind::Kind).into(),
        })
    }

    /// Returns whether an import is from a module whose exports aren't known, because
    /// of a problem which is noted.
    pub(crate) fn is_unusable(&self, import: &CoreImport) -> bool {
        self.unusable.contains(&std::ptr::from_ref(import))
    }

    /// Returns whether a name is that of a module which is noted as one that can't
    /// be exported, or of one in such a module. Then there is none, wherever it is
    /// imported.
    fn is_bad_export(&self, name: &str) -> bool {
        !self.bad_exports.is_empty()
            && name
                .match_indices('.')
                .map(|(at, _)| at)
                .chain([name.len()])
                .any(|end| self.bad_exports.contains(&name[..end]))
    }

    /// Returns whether what `module:` begins from isn't known, for what is in the
    /// directory of the given name. It isn't in a directory which has no file of its
    /// own name, where that is noted as a mistake.
    fn is_in_fileless(&self, directory: &str) -> bool {
        let mut at = directory;
        while !self.fileless.is_empty() && !at.is_empty() && !self.is_module(at) {
            if self.fileless.contains(at) {
                return true;
            }
            at = outer_of(at);
        }
        false
    }

    /// Returns whether a module which is read exports a name.
    pub(crate) fn has_export(&self, module: &str, key: &FlanStringAtom) -> bool {
        self.exports
            .get(module)
            .is_some_and(|exports| exports.contains(key))
    }
}

/// Why a name doesn't lead to a module which can be used.
enum NameProblem {
    /// There is none, or it can't be named so. This is the end of a sentence, with
    /// its period.
    Unusable(FlanStringAtom),
    /// The file of a module, there or on the way, can't be read. This is the end of
    /// a sentence, with its period, and the whole name of that module.
    Unreadable(FlanStringAtom, String),
    /// It can't be told what there is of a name, that or one on the way. This is the
    /// end of a sentence, with its period, and that whole name.
    Unknown(FlanStringAtom, String),
    /// It's a directory which has no file of its own name. This is the end of a
    /// sentence, with its period.
    Fileless(FlanStringAtom),
    /// It is private. This is the end of a sentence, without its period.
    Private(String),
    /// It can't be told yet, or a module on the way has an error of its own.
    Stopped(Stop),
    /// It can't be told, because of a problem which is noted, or because a module
    /// would have to be read just for a message.
    Noted,
}

impl From<Stop> for NameProblem {
    fn from(stop: Stop) -> Self {
        Self::Stopped(stop)
    }
}

/// Makes what stops a step which needs something of a name.
fn needed(name: &str, what: NeedKind) -> Stop {
    let name = name.to_string();
    Stop::Needed(ModuleNeed { name, what })
}

/// The scheme of a module by its name in the module which the importer is in.
const MODULE_SCHEME: &str = "module";

/// Joins the name of a directory, empty for the project's own, and a name in it.
fn joined(directory: &str, name: &str) -> String {
    if directory.is_empty() {
        name.to_string()
    } else {
        format!("{directory}.{name}")
    }
}

/// Gets the name of the directory which a name is directly in, empty for the
/// project's own.
fn outer_of(name: &str) -> &str {
    name.rsplit_once('.').map_or("", |(before, _)| before)
}

/// Splits a source into its scheme and path, if it is of a scheme of a program's
/// own modules.
fn module_source(source: &str) -> Option<(&str, &str)> {
    source
        .split_once(':')
        .filter(|(scheme, _)| is_module_scheme(scheme))
}

/// Gets the path which a module's spans have as the program runs, or the
/// project file's, by its name: its whole name, with the scheme.
pub(crate) fn path_of(name: &str) -> String {
    format!("project:{name}")
}

/// A program or a module whose loading is under way.
struct Loading {
    /// A module's name, or `None` for the program.
    name: Option<String>,
    directory: Directory,
    /// The imports from modules.
    imports: Vec<ModuleImport>,
    /// How many of those have been taken so far.
    at: usize,
    /// A module's parts, or `None` for the program.
    module: Option<ParsedModule>,
}

/// A module which is parsed, and names nothing from outside itself.
struct ParsedModule {
    /// The path of its file, which its spans have until it's loaded.
    path: Option<FlanStringAtom>,
    program: CoreProgram,
    top_block_depth: usize,
    source_entry: Arc<SourceEntry>,
    pending_guards: Vec<ParseError>,
}

/// An import from a module.
#[derive(Clone)]
struct ModuleImport {
    source: String,
    /// The span which locates it.
    span: Option<Span>,
    /// The import, to tell it from the others of what has it.
    node: *const CoreImport,
}

/// A directory which a program or a module is in.
#[derive(Clone, Default)]
pub(crate) struct Directory {
    /// Its whole name, empty for the project's own.
    name: String,
    /// The length of the whole name of the innermost directory which is a module, out of
    /// this one and those which it's in, or `0` for the project.
    module_length: usize,
}

impl Directory {
    /// Gets the whole name of the directory which the name in an import of a scheme begins
    /// from, for what is in this one. It is `None` for a public name.
    fn base_of(&self, scheme: &str) -> Option<&str> {
        match scheme {
            "project" => None,
            MODULE_SCHEME => Some(&self.name[..self.module_length]),
            _ => Some(&self.name),
        }
    }
}

/// A search for the module of a name, by way of each part of it before the last.
struct Search {
    /// The module's whole name.
    name: String,
    /// The whole name of the directory which it begins from, or `None` for a public name.
    base: Option<String>,
    find_for: FindFor,
    /// The length of the part of `name` which is found so far, and can be gone through: the
    /// whole name of a directory, or `0` for the project's own.
    found_length: usize,
    /// Whether everything in that directory can be named.
    can_see_all: bool,
}

/// Gets the imports of a program or module which are from modules.
fn module_imports(program: &CoreProgram, path: Option<&FlanStringAtom>) -> Vec<ModuleImport> {
    let locate = |import: &CoreImport| {
        attach_path(import.span.as_ref(), path).or_else(|| attach_path(program.span.as_ref(), path))
    };
    program
        .imports
        .iter()
        .filter_map(|import| {
            let source = import.source.as_ascii()?;
            module_source(source)?;
            Some(ModuleImport {
                source: source.to_string(),
                span: locate(import),
                node: import,
            })
        })
        .collect()
}

/// Makes the error of an import from a module which cannot be loaded, whose whole
/// name, if that is settled, is `module`.
fn cannot_import(
    source: &str,
    module: Option<&str>,
    span: Option<&Span>,
    why: impl Into<FlanStringAtom>,
) -> EvalError {
    let problem = Problem::ImportNoModule {
        source: FlanStringAtom::from(source),
        module: module.map(FlanStringAtom::from),
        why: why.into(),
        span: span.cloned(),
    };
    located(problem, span.cloned())
}

/// Makes the error of a problem with a program or a module, located where it is.
fn located(problem: Problem, span: Option<Span>) -> EvalError {
    let error = problem_err(problem);
    EvalError::Runtime(match span {
        Some(span) => error.with_span(span),
        None => error,
    })
}

/// Makes the error of something given by name which can't be added, or not now.
pub(crate) fn not_addable(
    name: impl Into<FlanStringAtom>,
    why: impl Into<FlanStringAtom>,
) -> EvalError {
    EvalError::Runtime(problem_err(Problem::ModuleNotAddable {
        name: name.into(),
        why: why.into(),
    }))
}

/// Makes an error of a module's text, which has a message of its own.
fn load_error(span: Option<Span>, message: String) -> EvalError {
    EvalError::Load(Box::new(LoadError { span, message }))
}

/// What loads the modules of a program, for a vat which it is to run in.
pub(crate) struct ModuleLoader<'a> {
    /// The system's modules, for what a `core:` source has.
    pub(crate) library: &'a ModuleLibrary,
    /// The universal prelude's names, which a module has.
    pub(crate) prelude: &'a ScopeBindings,
    /// The names which the program is granted, and its modules are not.
    pub(crate) granted: &'a ScopeBindings,
    /// Where to keep the texts, to locate errors in.
    pub(crate) texts: &'a mut SourceTexts,
    /// What to call with each problem, during a check.
    pub(crate) on_problem: &'a mut Option<OnProblem>,
}

impl ModuleLoader<'_> {
    /// Notes a problem found in loading a program: gives it back, for it to be the
    /// error, or during a check, calls the host with it.
    pub(crate) fn note(&mut self, error: EvalError) -> Result<(), EvalError> {
        let Some(on_problem) = self.on_problem else {
            return Err(error);
        };
        on_problem(self.texts, &error);
        Ok(())
    }

    /// Checks the syntax of a program which is parsed, as [`check_core_syntax`]
    /// does, noting each problem.
    pub(crate) fn check_syntax(
        &mut self,
        program: &CoreProgram,
        source: &str,
        path: Option<&FlanStringAtom>,
        options: CoreCheckOptions,
    ) -> Result<(), EvalError> {
        if self.on_problem.is_none() {
            check_core_syntax(program, source, path, options, &[])?;
            return Ok(());
        }
        core_syntax_problems(program, source, path, options, &[])
            .into_iter()
            .try_for_each(|problem| self.note(problem.into()))
    }

    /// Loads every module of a program: parses and checks each, evaluating nothing.
    /// They come from `texts`, which is `None` if the program is not a project file.
    /// The order is that of the text, depth first. The first problem is the error, or
    /// during a check, each one is noted, and the loading goes on past it. What can only
    /// be told of a module which has been read is then not reported of one which could
    /// not be, whose own problem is.
    pub(crate) fn load(
        &mut self,
        program: &CoreProgram,
        path: Option<&FlanStringAtom>,
        texts: Option<&dyn ModuleTexts>,
    ) -> Result<ProgramModules, EvalError> {
        let mut loaded = ProgramModules {
            is_active: true,
            is_project: texts.is_some(),
            ..ProgramModules::default()
        };
        let program = ProgramToLoad {
            program,
            path,
            guards: None,
        };
        let mut readers = HashMap::new();
        self.begin_program(&program, &mut loaded)?;
        while let Some(ModuleNeed { name, what }) = loaded.need.clone() {
            let texts = texts.expect("only a project needs anything");
            match what {
                NeedKind::Kind => match texts.find(&name) {
                    Ok(found) => {
                        let ModuleFound {
                            is_directory,
                            path,
                            reader,
                        } = found;
                        let why_not = match &path {
                            Some(_) => None,
                            None => match reader().expect_err("there is no module") {
                                ModuleTextError::Unavailable(why)
                                | ModuleTextError::Malformed(why) => Some(why.into()),
                            },
                        };
                        let kind = NameKind {
                            is_directory,
                            is_module: path.is_some(),
                            path,
                            why_not,
                        };
                        readers.insert(name.clone(), reader);
                        loaded.set_found(&name, kind);
                    }
                    Err(FindError::Unusable(why)) => {
                        let problem = NameProblem::Unusable(why.into());
                        loaded.unusable_names.insert(name, problem);
                    }
                    Err(FindError::Unknown(why)) => {
                        let problem = NameProblem::Unknown(why.into(), name.clone());
                        loaded.unusable_names.insert(name, problem);
                    }
                },
                NeedKind::Module => match readers[&name]() {
                    Ok(text) => self.add_text(name, text, &mut loaded)?,
                    Err(ModuleTextError::Unavailable(why)) => {
                        loaded.unavailable.insert(name, why.into());
                    }
                    Err(ModuleTextError::Malformed(message)) => {
                        self.note(load_error(None, message))?;
                        loaded.unreadable.insert(name);
                    }
                },
            }
            self.go_on(Some(&program), &mut loaded)?;
        }
        // What is left was only on the way to another module, and doesn't run. Nothing is
        // located by the path of a file any more.
        for (_, module) in loaded.waiting.drain() {
            if let Some(path) = &module.path {
                self.texts.modules.remove(path);
            }
        }
        Ok(loaded)
    }

    /// Begins to load a program, with every module which it needs, up to the first thing
    /// which isn't there.
    pub(crate) fn begin_program(
        &mut self,
        program: &ProgramToLoad<'_>,
        loaded: &mut ProgramModules,
    ) -> Result<(), EvalError> {
        loaded.is_adding_program = true;
        loaded.under_way.push(Loading {
            name: None,
            directory: Directory::default(),
            imports: module_imports(program.program, program.path),
            at: 0,
            module: None,
        });
        self.go_on(Some(program), loaded)
    }

    /// Says what there is of a name. If nothing needed that, this begins to load the
    /// module of the name, if it is one.
    pub(crate) fn add_name(
        &mut self,
        program: Option<&ProgramToLoad<'_>>,
        name: &str,
        kind: NameKind,
        loaded: &mut ProgramModules,
    ) -> Result<(), EvalError> {
        if loaded.need.is_none() {
            loaded.root = Some((name.to_string(), !kind.is_module));
        }
        loaded.set_found(name, kind);
        self.go_on(program, loaded)
    }

    /// Adds a module, given as its AST, every location in which has the one path. If
    /// nothing needed it, this begins to load it. It may be public, as if what it's directly
    /// in had exported it.
    pub(crate) fn add_module(
        &mut self,
        program: Option<&ProgramToLoad<'_>>,
        name: &str,
        module: CoreProgram,
        path: Option<FlanStringAtom>,
        is_public: bool,
        loaded: &mut ProgramModules,
    ) -> Result<(), EvalError> {
        if is_public && loaded.public_names.insert(name.to_string()) {
            loaded.fresh_public.insert(name.to_string());
        }
        let is_needed = matches!(&loaded.need, Some(need) if need.what == NeedKind::Module);
        if let Some(found) = loaded.found.get_mut(name) {
            if found.path.is_none() {
                Rc::make_mut(found).path = path;
                loaded.fresh_paths.insert(name.to_string());
            }
        } else {
            let kind = NameKind {
                is_directory: false,
                is_module: true,
                path,
                why_not: None,
            };
            loaded.set_found(name, kind);
            loaded.fresh_paths.insert(name.to_string());
        }
        loaded.given.insert(name.to_string(), module);
        if !is_needed {
            loaded.to_load.push_back(name.to_string());
        }
        self.go_on(program, loaded)
    }

    /// Says that there is nothing which can be used of the name which is needed, for the
    /// reason given: the end of a sentence, with its period.
    pub(crate) fn fail(
        &mut self,
        program: Option<&ProgramToLoad<'_>>,
        why: FlanStringAtom,
        loaded: &mut ProgramModules,
    ) -> Result<(), EvalError> {
        let ModuleNeed { name, what } = loaded.need.clone().expect("something is needed");
        match what {
            NeedKind::Kind => {
                loaded
                    .unusable_names
                    .insert(name, NameProblem::Unusable(why));
            }
            NeedKind::Module => {
                loaded.unavailable.insert(name, why);
            }
        }
        self.go_on(program, loaded)
    }

    /// Checks that there is a module which is loaded, by a name which can be used from
    /// outside the program: a public one, or if that doesn't matter, any. Gives what there
    /// would have to be first, if anything. This begins nothing. If there can be no such
    /// module, or it's private, that is the error of an import from `project:` and the
    /// name.
    pub(crate) fn need_for_exports(
        &mut self,
        name: &str,
        allows_private: bool,
        loaded: &mut ProgramModules,
    ) -> Result<Option<ModuleNeed>, EvalError> {
        let source = path_of(name);
        let error_of = |why: FlanStringAtom| cannot_import(&source, Some(name), None, why);
        if !is_import_source(&source) {
            return Err(error_of("that is not the name of a module.".into()));
        }
        let found = if allows_private {
            self.find_module(name, Some(""), FindFor::Add, loaded)
        } else {
            self.find_module(name, None, FindFor::Look, loaded)
        };
        loaded.searches.clear();
        match found {
            Ok(()) if loaded.has_module(name) => Ok(None),
            Ok(()) => Ok(Some(ModuleNeed {
                name: name.to_string(),
                what: NeedKind::Module,
            })),
            Err(NameProblem::Stopped(Stop::Needed(need))) => Ok(Some(need)),
            Err(NameProblem::Stopped(Stop::Error(error))) => Err(error),
            Err(NameProblem::Unusable(why) | NameProblem::Fileless(why)) => Err(error_of(why)),
            Err(NameProblem::Private(why)) => Err(error_of(format!("{why}.").into())),
            Err(_) => unreachable!("that's only while something is being loaded"),
        }
    }

    /// Goes on with the loading, up to the next thing which it needs, or to its end.
    fn go_on(
        &mut self,
        program: Option<&ProgramToLoad<'_>>,
        loaded: &mut ProgramModules,
    ) -> Result<(), EvalError> {
        loaded.need = None;
        loop {
            match self.take_step(program, loaded) {
                Ok(true) => {
                    loaded.end_loading();
                    return Ok(());
                }
                Ok(false) => loaded.end_step(),
                Err(Stop::Needed(need)) => {
                    loaded.need = Some(need);
                    return Ok(());
                }
                Err(Stop::Error(error)) => return Err(error),
            }
        }
    }

    /// Takes one step of the loading, and returns whether nothing is left of it. The step
    /// checks what the program exports, if that isn't done; or takes the next import of
    /// the last thing under way, and begins the loading of what that is from; or if there
    /// is none left, finishes that thing; or begins to load a module which was given
    /// ahead.
    fn take_step(
        &mut self,
        program: Option<&ProgramToLoad<'_>>,
        loaded: &mut ProgramModules,
    ) -> Result<bool, Stop> {
        if let Some(ProgramToLoad { program, path, .. }) = program
            && loaded.is_project
            && !loaded.module_exports.contains_key("")
        {
            self.check_module_exports("", program, *path, loaded)?;
            return Ok(false);
        }

        // This is not recursion, so that a long chain of modules needs no more
        // stack than a short one.
        let Some(loading) = loaded.under_way.last() else {
            if let Some((name, is_only_directory)) = loaded.root.clone() {
                self.load_named(&name, is_only_directory, loaded)?;
                loaded.root = None;
            } else if let Some(name) = loaded.to_load.front().cloned() {
                self.load_named(&name, false, loaded)?;
                loaded.to_load.pop_front();
            } else {
                return Ok(true);
            }
            return Ok(false);
        };
        let Some(ModuleImport { source, span, node }) = loading.imports.get(loading.at).cloned()
        else {
            let done = loaded.under_way.pop().expect("just looked at");
            if let (Some(name), Some(module)) = (done.name, done.module) {
                loaded.places.remove(&name);
                self.finish_module(name, &done.directory, module, loaded)?;
            } else if let Some(ProgramToLoad {
                program,
                path,
                guards: Some(guards),
            }) = program
            {
                let imports =
                    self.check_imports(program, *path, &done.directory, loaded, |_, _, _| false)?;
                for error in *guards {
                    self.note(error.clone().into())?;
                }
                loaded.program_imports = Some(imports);
            }
            return Ok(false);
        };
        let directory = loading.directory.clone();
        let taken = loaded.under_way.len() - 1;

        if !self.take_import(&source, span.as_ref(), &directory, loaded)? {
            loaded.unusable.insert(node);
        }
        loaded.under_way[taken].at += 1;
        Ok(false)
    }

    /// Begins to load a module by its name alone, whether or not it's private; or if that
    /// is only to be the name of a directory, checks just that there can be one.
    fn load_named(
        &mut self,
        name: &str,
        is_only_directory: bool,
        loaded: &mut ProgramModules,
    ) -> Result<(), Stop> {
        if loaded.done.contains(name) {
            return Ok(());
        }
        match self.find_module(name, Some(""), FindFor::Add, loaded) {
            Ok(()) => {
                self.open_module(name, loaded, |why| not_addable(name, why))?;
            }
            Err(NameProblem::Fileless(_)) if is_only_directory => {}
            Err(problem) => {
                self.note_name_problem(name, problem, loaded, |why| not_addable(name, why))?;
            }
        }
        Ok(())
    }

    /// Reads a module which is found, and begins its loading. Returns whether what it
    /// exports is known. If not, why is noted, as the error which `error_of` makes, if
    /// it isn't one of its own.
    fn open_module(
        &mut self,
        name: &str,
        loaded: &mut ProgramModules,
        error_of: impl FnOnce(FlanStringAtom) -> EvalError,
    ) -> Result<bool, Stop> {
        if !(loaded.waiting.contains_key(name) || loaded.parsed.contains_key(name)) {
            // If it was read, it was only on the way to another, in an earlier addition.
            loaded.exports.remove(name);
            loaded.module_exports.remove(name);
        }
        if let Err(problem) = self.read_module(name, loaded) {
            self.note_name_problem(name, problem, loaded, error_of)?;
            return Ok(false);
        }
        let Some(module) = loaded.waiting.remove(name) else {
            // What it exports is known, but its AST is gone. So it's to be given again. No
            // order of calls is known which comes to this.
            loaded.exports.remove(name);
            loaded.module_exports.remove(name);
            return Err(needed(name, NeedKind::Module));
        };
        loaded.fresh_read.insert(name.to_string());
        loaded
            .places
            .insert(name.to_string(), loaded.under_way.len());
        // The file of a directory module is in the directory.
        let directory = if loaded.found[name].is_directory {
            loaded.directory_of(name)
        } else {
            loaded.directory_of(outer_of(name))
        };
        loaded.under_way.push(Loading {
            directory,
            imports: module_imports(&module.program, module.path.as_ref()),
            name: Some(name.to_string()),
            at: 0,
            module: Some(module),
        });
        Ok(true)
    }

    /// Takes an import from a module, by what is in the given directory: checks it, and
    /// begins the loading of the module, if that hasn't begun. Returns whether what the
    /// module exports is known. If not, why is noted.
    fn take_import(
        &mut self,
        source: &str,
        span: Option<&Span>,
        directory: &Directory,
        loaded: &mut ProgramModules,
    ) -> Result<bool, Stop> {
        if !loaded.is_project {
            self.note(cannot_import(
                source,
                None,
                span,
                format!("{WHICH_PROGRAMS} has modules."),
            ))?;
            return Ok(false);
        }
        let name = loaded
            .module_of(source, directory)
            .expect("the source is a module's");

        if !self.check_import(source, &name, directory, span, loaded)? {
            return Ok(false);
        }
        if let Some(&at) = loaded.places.get(&name) {
            let names: Vec<String> = loaded.under_way[at..]
                .iter()
                .filter_map(|l| l.name.as_deref())
                .chain([name.as_str()])
                .map(|n| format!("`{}`", path_of(n)))
                .collect();
            self.note(cannot_import(
                source,
                Some(&name),
                span,
                format!(
                    "that makes a cycle of imports, in which {} imports {}.",
                    names[0],
                    names[1..].join(", which imports ")
                ),
            ))?;
            return Ok(true);
        }
        if loaded.done.contains(&name) {
            return Ok(true);
        }
        self.open_module(&name, loaded, |why| {
            cannot_import(source, Some(&name), span, why)
        })
    }

    /// Notes why a whole name doesn't lead to a module which can be used, unless it's
    /// because of a problem which is noted already. If the problem isn't an error of
    /// its own, `error_of` makes one of it.
    fn note_name_problem(
        &mut self,
        name: &str,
        problem: NameProblem,
        loaded: &mut ProgramModules,
        error_of: impl FnOnce(FlanStringAtom) -> EvalError,
    ) -> Result<(), Stop> {
        match problem {
            NameProblem::Stopped(stop) => return Err(stop),
            NameProblem::Unusable(why) => self.note(error_of(why))?,
            NameProblem::Private(why) => self.note(error_of(why.into()))?,
            NameProblem::Unreadable(why, name) => {
                self.note(error_of(why))?;
                loaded.unreadable.insert(name);
            }
            NameProblem::Unknown(why, name) => {
                self.note(error_of(why))?;
                loaded.unknown.insert(name);
            }
            NameProblem::Fileless(why) => {
                self.note(error_of(why))?;
                loaded.fileless.insert(name.to_string());
            }
            NameProblem::Noted => {}
        }
        Ok(())
    }

    /// Checks that an import leads to a module, by a name which its importer, in the
    /// given directory, may use. Returns whether it does. If not, that is noted, by this
    /// or before.
    fn check_import(
        &mut self,
        source: &str,
        name: &str,
        directory: &Directory,
        span: Option<&Span>,
        loaded: &mut ProgramModules,
    ) -> Result<bool, Stop> {
        let (scheme, _) = module_source(source).expect("the source is a module's");
        if loaded.is_bad_export(name)
            || (scheme == MODULE_SCHEME && loaded.is_in_fileless(&directory.name))
        {
            return Ok(false);
        }
        let base = directory.base_of(scheme);
        let problem = match self.find_module(name, base, FindFor::Import, loaded) {
            Ok(()) => return Ok(true),
            // One which is being loaded could only make a cycle.
            Err(NameProblem::Private(why)) if loaded.places.contains_key(name) => {
                NameProblem::Private(format!("{why}."))
            }
            Err(NameProblem::Private(why)) => {
                let hint = self.private_hint(name, directory, loaded)?;
                NameProblem::Private(format!("{why}{hint}."))
            }
            Err(problem) => problem,
        };
        self.note_name_problem(name, problem, loaded, |why| {
            cannot_import(source, Some(name), span, why)
        })?;
        Ok(false)
    }

    /// Says how a module which is private can be imported from what is in the given
    /// directory, as the end of a sentence without its period, or gives nothing if it
    /// can't be. If that depends on what a module exports which hasn't been read, this
    /// gives nothing.
    fn private_hint(
        &mut self,
        name: &str,
        directory: &Directory,
        loaded: &mut ProgramModules,
    ) -> Result<String, Stop> {
        let base = directory.base_of(MODULE_SCHEME).unwrap_or("");
        let rest = if base.is_empty() {
            Some(name)
        } else {
            name.strip_prefix(base).and_then(|r| r.strip_prefix('.'))
        };
        let Some(rest) = rest else {
            return Ok(String::new());
        };
        match self.find_module(name, Some(base), FindFor::Hint, loaded) {
            Ok(()) => Ok(format!("; from here, use `{MODULE_SCHEME}:{rest}`")),
            Err(NameProblem::Stopped(stop)) => Err(stop),
            Err(_) => Ok(String::new()),
        }
    }

    /// Checks the modules which a module exports, or the program does (`name` is
    /// empty): each must be directly in it. This reads none of them.
    fn check_module_exports(
        &mut self,
        name: &str,
        program: &CoreProgram,
        path: Option<&FlanStringAtom>,
        loaded: &mut ProgramModules,
    ) -> Result<(), Stop> {
        let is_file = !name.is_empty() && !loaded.found[name].is_directory;
        let checked = loaded.checked_exports.take();
        let checked_count = checked.filter(|(of, _)| of == name).map_or(0, |(_, i)| i);
        for (i, export) in program
            .module_exports
            .iter()
            .enumerate()
            .skip(checked_count)
        {
            let last = export.name.as_ascii().expect("an identifier");
            let whole = joined(name, last);
            if loaded.bad_exports.contains(&whole) {
                // It's noted already, before this stopped for a later one.
                continue;
            }
            let problem = if is_file {
                let why = format!("`{}` {}", path_of(name), loaded.is_file(name));
                NameProblem::Unusable(why.into())
            } else {
                match self.find_module(&whole, Some(name), FindFor::Import, loaded) {
                    Ok(()) => continue,
                    Err(problem) => problem,
                }
            };
            if matches!(problem, NameProblem::Stopped(_)) {
                loaded.checked_exports = Some((name.to_string(), i));
            }
            let span = attach_path(export.span.as_ref(), path)
                .or_else(|| attach_path(program.span.as_ref(), path));
            self.note_name_problem(&whole, problem, loaded, |why| {
                let problem = Problem::ExportNoModule {
                    module: FlanStringAtom::from(whole.as_str()),
                    why,
                    span: span.clone(),
                };
                located(problem, span)
            })?;
            loaded.bad_exports.insert(whole);
        }
        let names = program.module_exports.iter().map(|e| e.name.clone());
        loaded
            .module_exports
            .insert(name.to_string(), Rc::new(names.collect()));
        loaded.fresh_read.insert(name.to_string());
        Ok(())
    }

    /// Finds the module of a name, by way of each part of it before the last. In the
    /// directory `base`, from which the name begins (empty for the project's own),
    /// or one which only holds others and is reached from there, everything can be
    /// named. Past those, only what each module on the way exports can be. A public
    /// name, whose `base` is `None`, begins from what the project exports. To add a
    /// module, everything can be named.
    fn find_module(
        &mut self,
        name: &str,
        base: Option<&str>,
        find_for: FindFor,
        loaded: &mut ProgramModules,
    ) -> Result<(), NameProblem> {
        let index = loaded.searches.iter().position(|search| {
            search.name == name && search.base.as_deref() == base && search.find_for == find_for
        });
        if let Some(index) = index {
            // It was stopped, or what came after it was.
            let mut search = loaded.searches.swap_remove(index);
            let result = self.go_on_finding(&mut search, loaded);
            loaded.searches.push(search);
            return result;
        }
        let first = name.split_once('.').map_or(name, |(first, _)| first);
        if base.is_none()
            && !loaded.module_exports.contains_key("")
            && !loaded.public_names.contains(first)
        {
            let why = "there is no program yet, to export it.".to_string();
            return Err(NameProblem::Unusable(why.into()));
        }
        let base_length = base.map_or(0, str::len);
        let mut search = Search {
            name: name.to_string(),
            base: base.map(str::to_string),
            find_for,
            found_length: base_length,
            can_see_all: base.is_some(),
        };
        let result = self.go_on_finding(&mut search, loaded);
        // One which found nothing to go through has nothing worth keeping.
        if search.found_length != base_length {
            loaded.searches.push(search);
        }
        result
    }

    /// Goes on with a search, from where it is, to its end or up to the first thing which
    /// it needs.
    fn go_on_finding(
        &mut self,
        search: &mut Search,
        loaded: &mut ProgramModules,
    ) -> Result<(), NameProblem> {
        let Search {
            name,
            find_for,
            found_length,
            can_see_all,
            ..
        } = search;
        let (name, find_for) = (name.as_str(), *find_for);
        loop {
            let outer = &name[..*found_length];
            let start = if outer.is_empty() { 0 } else { outer.len() + 1 };
            let end = name[start..].find('.').map_or(name.len(), |i| start + i);
            let (at, part) = (&name[..end], &name[start..end]);
            let is_last = at == name;
            let subject = if is_last {
                "that".to_string()
            } else {
                format!("`{}`", path_of(at))
            };
            let unusable = |why: &str| {
                let why = format!("{subject} {why}");
                Err(NameProblem::Unusable(why.into()))
            };

            if at == PROJECT_FILE_MODULE_NAME {
                return unusable("is the project file, and not a module.");
            }
            let outer_last = outer.rsplit_once('.').map_or(outer, |(_, last)| last);
            if loaded.is_module(outer) && part == outer_last {
                // The file of a directory's own name is the module of the directory.
                return unusable(&format!(
                    "would be a second name for the module `{}`.",
                    path_of(outer)
                ));
            }

            if loaded.unknown.contains(at) {
                return Err(NameProblem::Noted);
            }
            let found = loaded.look_up(at)?;
            let is_module = found.is_module;
            if is_last && !is_module {
                let why = found.why_not.clone();
                return Err(NameProblem::Fileless(why.unwrap_or_else(|| {
                    FlanStringAtom::from("that is a directory, and not a module.")
                })));
            }
            if !(*can_see_all || loaded.public_names.contains(at)) {
                let owner = (!outer.is_empty()).then(|| format!("`{}`", path_of(outer)));
                if !is_module {
                    return Err(NameProblem::Private(format!(
                        "{subject} is not a module, so what is in it is private to {}",
                        owner.as_deref().unwrap_or("the project")
                    )));
                }
                if !loaded.settled_exports.contains_key(outer) {
                    if find_for == FindFor::Hint && !loaded.module_exports.contains_key(outer) {
                        return Err(NameProblem::Noted);
                    }
                    if find_for == FindFor::Look && !loaded.module_exports.contains_key(outer) {
                        return Err(needed(outer, NeedKind::Module).into());
                    }
                    self.read_module(outer, loaded)?;
                }
                let settled = loaded.settled_exports.get(outer);
                let exports = settled.unwrap_or_else(|| &loaded.module_exports[outer]);
                if !exports.contains(&FlanStringAtom::from(part)) {
                    return Err(NameProblem::Private(format!(
                        "{} does not export the module `{part}`",
                        owner.as_deref().unwrap_or("the project file")
                    )));
                }
            }
            if is_last {
                return Ok(());
            }
            if !found.is_directory {
                return unusable(&loaded.is_file(at));
            }
            *can_see_all = *can_see_all && (!is_module || find_for == FindFor::Add);
            *found_length = at.len();
        }
    }

    /// Makes a module which has been found ready to load, if it isn't yet, once its text
    /// has been given: checks that there is each module which it exports.
    fn read_module(&mut self, name: &str, loaded: &mut ProgramModules) -> Result<(), NameProblem> {
        if loaded.module_exports.contains_key(name) {
            return Ok(());
        }
        if loaded.unreadable.contains(name) {
            return Err(NameProblem::Noted);
        }
        if let Some(why) = loaded.unavailable.get(name) {
            return Err(NameProblem::Unreadable(why.clone(), name.to_string()));
        }
        if let Some(program) = loaded.given.remove(name) {
            let module = self.module_of_ast(program).map_err(Stop::from)?;
            loaded.parsed.insert(name.to_string(), module);
        }
        let Some(module) = loaded.parsed.remove(name) else {
            return Err(needed(name, NeedKind::Module).into());
        };
        let checked =
            self.check_module_exports(name, &module.program, module.path.as_ref(), loaded);
        if let Err(stop) = checked {
            loaded.parsed.insert(name.to_string(), module);
            return Err(stop.into());
        }
        let exports = module.program.exports.iter().cloned().collect();
        loaded.exports.insert(name.to_string(), exports);
        loaded.waiting.insert(name.to_string(), module);
        Ok(())
    }

    /// Takes the text of a module which is needed, and checks what can be checked of it
    /// by itself: that it's well-formed, and that it names nothing from outside
    /// itself.
    fn add_text(
        &mut self,
        name: String,
        text: ModuleText,
        loaded: &mut ProgramModules,
    ) -> Result<(), EvalError> {
        let path = loaded.found[&name].path.as_ref();
        let path = path.expect("a file which was read has a path").clone();
        match self.parse_module(path.clone(), &text) {
            Ok((module, unbound)) => {
                self.note_unbound(unbound, module.path.as_ref())?;
                loaded.parsed.insert(name, module);
            }
            Err(error) => {
                let code = matches!(text.form, ModuleForm::FlanCode).then_some(&*text.text);
                let scope = self.prelude;
                self.note_syntax_errors(error, code, |left| {
                    let empty = HashMap::new();
                    parse_program(left, Some(&path), ParseMode::Module, scope, &empty)
                })?;
                loaded.unreadable.insert(name);
            }
        }
        Ok(())
    }

    /// Notes the error which kept a text from being parsed. If it's a syntax error in Flan
    /// code, which is then given as `text`, this notes the others which are found in that,
    /// too, during a check. `parse` parses a text as that one was.
    pub(crate) fn note_syntax_errors<T>(
        &mut self,
        error: EvalError,
        text: Option<&str>,
        parse: impl FnMut(&str) -> Result<T, ParseError>,
    ) -> Result<(), EvalError> {
        let later = match (&error, text) {
            (EvalError::Parse(ParseError::Syntax(first)), Some(text))
                if self.on_problem.is_some() =>
            {
                later_errors_of(text, first, parse)?
            }
            _ => Vec::new(),
        };
        self.note(error)?;
        for error in later {
            self.note(EvalError::Parse(ParseError::Syntax(Box::new(error))))?;
        }
        Ok(())
    }

    /// Notes each variable which a module uses and nothing binds, given the path of its
    /// file.
    fn note_unbound(
        &mut self,
        unbound: Vec<UnboundName>,
        path: Option<&FlanStringAtom>,
    ) -> Result<(), EvalError> {
        for UnboundName { id, span, error } in unbound {
            let error = if id
                .name()
                .is_some_and(|name| self.granted.contains_key(name))
            {
                let span = attach_path(span.as_ref(), path);
                let problem = Problem::NotGrantedToModule {
                    reference: FlanStringAtom::from(id.variable_text()),
                    span: span.clone(),
                };
                located(problem, span)
            } else {
                error.into()
            };
            self.note(error)?;
        }
        Ok(())
    }

    /// Makes what's kept of a module which is given as its AST, and checks what can be
    /// checked of it by itself: that it names nothing from outside itself.
    fn module_of_ast(&mut self, program: CoreProgram) -> Result<ParsedModule, EvalError> {
        let empty = HashMap::new();
        let check = UnboundCheck::of(&program, &empty, &empty, &empty);
        let path = program.span.as_ref().and_then(|span| span.path.clone());
        self.note_unbound(check.unbound, path.as_ref())?;
        Ok(ParsedModule {
            source_entry: Arc::new(SourceEntry {
                path: path.clone(),
                text: None,
            }),
            path,
            program,
            top_block_depth: 0,
            pending_guards: check.mutable_guards,
        })
    }

    /// Parses a module, or reads it from its AST. Gives it with the names which it
    /// uses and nothing binds.
    fn parse_module(
        &mut self,
        path: FlanStringAtom,
        module: &ModuleText,
    ) -> Result<(ParsedModule, Vec<UnboundName>), EvalError> {
        let ModuleText { text, form } = module;
        // The session keeps the text, to locate an error in. For an AST, there's
        // none, so its locations are by position.
        let text_here = match form {
            ModuleForm::FlanCode => Some(text.as_str()),
            ModuleForm::FlanAst => None,
        };
        let source_entry = self.texts.entries.record(Some(&path), text_here, true);
        self.texts
            .modules
            .insert(path.clone(), Arc::clone(&source_entry));

        let empty = HashMap::new();
        let (program, top_block_depth, check) = match form {
            ModuleForm::FlanCode => {
                let scope = self.prelude;
                let surface = parse_program(text, Some(&path), ParseMode::Module, scope, &empty)?;
                let lowered = lower_repl_program(&surface, &[]);
                let check = UnboundCheck::of(&lowered.program, scope, &empty, &empty);
                let options = CoreCheckOptions::default();
                self.check_syntax(&lowered.program, text, Some(&path), options)?;
                (lowered.program, lowered.top_block_depth, check)
            }
            ModuleForm::FlanAst => {
                let value = parse_value(text, Some(&path))
                    .map_err(|e| EvalError::Parse(ParseError::Syntax(Box::new(e))))?;
                let program =
                    module_from_value(&value, Some(&path)).map_err(|error| EvalError::Ast {
                        path: Some(path.clone()),
                        error,
                    })?;
                let check = UnboundCheck::of(&program, &empty, &empty, &empty);
                (program, 0, check)
            }
        };
        let parsed = ParsedModule {
            path: Some(path),
            program,
            top_block_depth,
            source_entry,
            pending_guards: check.mutable_guards,
        };
        Ok((parsed, check.unbound))
    }

    /// Checks what a module imports, once each module that it imports from is
    /// loaded, and the rest of the module.
    fn finish_module(
        &mut self,
        name: String,
        directory: &Directory,
        module: ParsedModule,
        loaded: &mut ProgramModules,
    ) -> Result<(), EvalError> {
        let ParsedModule {
            path,
            mut program,
            top_block_depth,
            source_entry,
            pending_guards,
        } = module;
        let imports =
            self.check_imports(&program, path.as_ref(), directory, loaded, |_, _, _| false)?;
        for error in pending_guards {
            self.note(error.into())?;
        }

        with_exports_record(&mut program);
        // It's loaded, so nothing is located by the path of its file any more.
        if let Some(path) = path {
            self.texts.modules.remove(&path);
        }
        let source_entry =
            self.texts
                .name_to_run(&mut program, &path_of(&name).into(), &source_entry);
        loaded.done.insert(name.clone());
        loaded.order.push(name.clone());
        let module = LoadedModule {
            name: name.clone(),
            program,
            top_block_depth,
            source_entry,
            imports,
        };
        loaded.unevaluated.insert(name, module);
        Ok(())
    }

    /// Checks that there is each thing which a program imports, in order, or a module;
    /// it is in the given directory of its project. Those for which `is_hidden` returns
    /// `true`, by the import's index, are passed over. Gives what it imports from modules.
    pub(crate) fn check_imports(
        &mut self,
        program: &CoreProgram,
        path: Option<&FlanStringAtom>,
        directory: &Directory,
        modules: &ProgramModules,
        is_hidden: impl Fn(usize, &CoreImport, &FlanStringAtom) -> bool,
    ) -> Result<ModuleImports, EvalError> {
        let mut result = ModuleImports::default();
        // Where each name is first used, once an error needs it.
        let mut use_spans = None;

        for (imp_idx, imp) in program.imports.iter().enumerate() {
            let imp_span = attach_path(imp.span.as_ref(), path)
                .or_else(|| attach_path(program.span.as_ref(), path));
            let module = imp
                .source
                .as_ascii()
                .and_then(|source| modules.module_of(source, directory));
            if module.is_some() && modules.is_unusable(imp) {
                // What is wrong with it is noted already.
                continue;
            }
            if module.is_none() && !is_known_core_source(&imp.source) {
                let mut re = problem_err(Problem::ImportNoSource {
                    source: imp.source.clone(),
                    span: imp_span.clone(),
                });
                if let Some(sp) = imp_span {
                    re = re.with_span(sp);
                }
                self.note(EvalError::Runtime(re))?;
                continue;
            }
            if let Some(module) = &module
                && !result.uses.contains(module)
            {
                result.uses.push(module.clone());
            }
            for b in &imp.bindings {
                if is_hidden(imp_idx, imp, &b.id) {
                    continue;
                }
                let is_there = if let Some(module) = &module {
                    result.bindings.push(ModuleBinding {
                        name: b.id.clone(),
                        module: module.clone(),
                        key: b.key.clone(),
                    });
                    modules.has_export(module, &b.key)
                } else {
                    self.library.has_core_name(&imp.source, &b.key)?
                };
                if is_there {
                    continue;
                }
                if let Some(ref ns) = imp.namespace {
                    let use_spans = use_spans.get_or_insert_with(|| first_use_spans(program));
                    let ref_span =
                        attach_path(use_spans.get(&b.id), path).or_else(|| imp_span.clone());
                    let reference =
                        format!("{}.{}", variable_text_of(ns), name_text_of_atom(&b.key));
                    let mut re = problem_err(Problem::ImportNoNamespaceName {
                        reference: FlanStringAtom::from(reference),
                        name: b.key.clone(),
                        source: imp.source.clone(),
                        span: ref_span.clone(),
                    });
                    if let Some(sp) = ref_span {
                        re = re.with_span(sp);
                    }
                    self.note(EvalError::Runtime(re))?;
                    continue;
                }
                let mut re = problem_err(Problem::ImportNoName {
                    name: b.key.clone(),
                    source: imp.source.clone(),
                    span: imp_span.clone(),
                });
                if let Some(sp) = imp_span.clone() {
                    re = re.with_span(sp);
                }
                self.note(EvalError::Runtime(re))?;
            }
        }
        Ok(result)
    }
}

/// Gets the values which imports from modules are bound to in a vat, once each of those
/// modules is evaluated there.
pub(crate) fn bound_values(
    vats: &VatTable,
    vat_id: VatId,
    bindings: &[ModuleBinding],
) -> Vec<(FlanStringAtom, RuntimeValue)> {
    let records = vats.get(vat_id).map(|vat| &vat.module_records);
    let value_of = |binding: &ModuleBinding| {
        records
            .and_then(|records| records.get(&path_of(&binding.module)))
            .and_then(|record| lookup_source_binding(record, &binding.key))
            .expect("a module's exports were checked, and none is void")
    };
    let bound = bindings.iter();
    bound
        .map(|binding| (binding.name.clone(), value_of(binding)))
        .collect()
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::rc::Rc;

    use flan_ast::{ModuleForm, Project};
    use flan_parse::{lower_repl_program, parse_program, prelude_scope_bindings};
    use flan_util::{FlanStringAtom, LineLocator};

    use super::{
        FindError, ModuleFound, ModuleLoader, ModuleText, ModuleTextError, ModuleTexts, ProjectHost,
    };
    use crate::session::Session;
    use crate::source_texts::SourceTexts;
    use crate::system_modules::ModuleLibrary;

    /// Texts of modules, by name, which are not in files. A name which others
    /// begin with is a directory's. The names which were asked for are noted, and
    /// those of the modules which were read, each in parentheses.
    #[derive(Clone)]
    struct Texts(HashMap<String, String>, Rc<RefCell<Vec<String>>>);

    impl ModuleTexts for Texts {
        fn find(&self, name: &str) -> Result<ModuleFound, FindError> {
            self.1.borrow_mut().push(name.to_string());
            let below = format!("{name}.");
            let is_directory = self.0.keys().any(|other| other.starts_with(&below));
            let text = self.0.get(name).cloned();
            if text.as_deref() == Some("unknown") {
                return Err(FindError::Unknown(format!("`({name})`: Cannot look.")));
            }
            if text.is_none() && !is_directory {
                let why = format!("there is no `({name})`.");
                return Err(FindError::Unusable(why));
            }
            let (asked, name) = (Rc::clone(&self.1), name.to_string());
            Ok(ModuleFound {
                is_directory,
                path: text.is_some().then(|| format!("({name})").into()),
                reader: Box::new(move || {
                    let Some(text) = text.clone() else {
                        let why = "the test has none.".to_string();
                        return Err(ModuleTextError::Unavailable(why));
                    };
                    asked.borrow_mut().push(format!("({name})"));
                    if text == "unreadable" {
                        let why = "`(unreadable)`: Cannot read: EIO.".to_string();
                        return Err(ModuleTextError::Unavailable(why));
                    }
                    if text == "malformed" {
                        let message = format!("({name}):1:1: Invalid UTF-8.");
                        return Err(ModuleTextError::Malformed(message));
                    }
                    let form = if text.starts_with('#') {
                        ModuleForm::FlanAst
                    } else {
                        ModuleForm::FlanCode
                    };
                    Ok(ModuleText { text, form })
                }),
            })
        }
    }

    impl ProjectHost for Texts {
        fn modules_of(&self, _: Option<&Project>) -> Option<Box<dyn ModuleTexts>> {
            Some(Box::new(self.clone()))
        }
    }

    /// Runs a program with modules, and gives its value or its error, as text.
    fn run(texts: &[(&str, &str)], program: &str) -> String {
        let texts = texts
            .iter()
            .map(|&(name, text)| (name.to_string(), text.to_string()))
            .collect();
        run_with(Texts(texts, Rc::default()), program)
    }

    fn session_of(texts: Texts) -> Session {
        let sink = || Box::new(std::io::sink());
        let mut session = Session::with_streams(sink(), false, None, sink(), false, None);
        session.set_project_host(Rc::new(texts));
        session
    }

    fn run_with(texts: Texts, program: &str) -> String {
        let mut session = session_of(texts);
        match session.eval(program, Some("p"), flan_parse::ParseMode::Program) {
            Ok(Some(value)) => session
                .stringify_debug_with_state(&value, flan_fval1::Layout::Compact)
                .expect("a small value"),
            Ok(None) => "void".to_string(),
            Err(e) => session.format_error(&e, Some(program), Some("p")),
        }
    }

    #[test]
    fn gives_a_program_what_modules_export() {
        let texts = [
            ("a", "import { y } from this:b.c\nexport const x = y + 1"),
            ("a.b.c", "import { z } from this:d\nexport const y = z"),
            ("a.b.d", "export const z = 1"),
            ("e", "import n from module:a\nexport fn f() => n.x + 1"),
        ];
        assert_eq!(
            run(
                &texts,
                "import { x } from module:a\nimport { f } from this:e\n=> [x, f()]"
            ),
            "[2,3]"
        );
    }

    #[test]
    fn asks_for_each_name_on_the_way_and_reads_each_module_just_once() {
        let texts = [
            ("a.b.x", "export const x = 1"),
            (
                "a.b.y",
                "import { x } from module:a.b.x\nimport n from this:x\nexport const y = x + n.x",
            ),
            ("a.c", "nope"),
        ];
        let texts = Texts(
            HashMap::from(texts.map(|(name, text)| (name.to_string(), text.to_string()))),
            Rc::default(),
        );
        let program = "import { y } from module:a.b.y\nimport { x } from this:a.b.x\n=> [x, y]";
        let asked = Rc::clone(&texts.1);
        assert_eq!(run_with(texts, program), "[1,2]");
        assert_eq!(
            *asked.borrow(),
            ["a", "a.b", "a.b.y", "(a.b.y)", "a.b.x", "(a.b.x)"]
        );
    }

    #[test]
    fn reads_no_module_just_to_say_how_else_to_import_one() {
        for (texts, program, expected) in [
            (
                vec![("a.b.c", "export const x = 1")],
                "import n from project:a.b.c; n.x",
                vec!["a", "a.b", "a.b.c"],
            ),
            (
                vec![("a", "export module b"), ("a.b", "export const x = 1")],
                "import n from project:a.b; n.x",
                vec!["a", "a.b"],
            ),
        ] {
            let texts = texts
                .iter()
                .map(|&(name, text)| (name.to_string(), text.to_string()))
                .collect();
            let texts = Texts(texts, Rc::default());
            let asked = Rc::clone(&texts.1);
            assert!(run_with(texts, program).starts_with("p:1:1"));
            assert_eq!(*asked.borrow(), expected);
        }
    }

    #[test]
    fn gives_a_program_what_modules_on_the_way_export() {
        let texts = [
            ("a", "export module b\nexport const x = 1[0]"),
            ("a.b", "export module c"),
            ("a.b.c", "export const x = 1"),
        ];
        let program = "export module a\nimport { x } from project:a.b.c\n=> x";
        assert_eq!(run(&texts, program), "1");
        for (program, message) in [
            (
                "import n from project:a.b.c; n.x",
                "p:1:1-27: Cannot import from `project:a.b.c`: the project file does not export the module `a`.",
            ),
            // What `a` exports is known.
            (
                "import { x } from module:a\nimport n from project:a.b; [x, n.x]",
                "p:2:1-25: Cannot import from `project:a.b`: the project file does not export the module `a`; from here, use `module:a.b`.",
            ),
            (
                "export module no",
                "p:1:1-16: Cannot export the module `project:no`: there is no `(no)`.",
            ),
        ] {
            assert_eq!(run(&texts, program), message);
        }
    }

    #[test]
    fn locates_errors_by_the_names_of_modules_once_it_runs() {
        // The path of the program's file is `p`, and that of the module's
        // `(a.b)`.
        let program = "import { x } from module:a.b\n=> x[@y]";
        for (text, message) in [
            (
                "export const x = [][@y]",
                "project:a.b:1:18-23: Index must be an `Int`; got a value of class `Symbol`.",
            ),
            (
                "export const x = [1]",
                "project:project:2:4-8: Index must be an `Int`; got a value of class `Symbol`.",
            ),
            (
                "export const x = nope",
                "(a.b):1:18-21: Unbound variable: `nope`.",
            ),
        ] {
            assert_eq!(run(&[("a.b", text)], program), message);
        }
    }

    #[test]
    fn refuses_a_private_module_whatever_is_loaded_or_wrong() {
        let not_exported = "`project:a` does not export the module `b`";
        for (texts, program, message) in [
            // The module is loaded already, by the one which it is private to.
            (
                vec![
                    ("a", "import { v: w } from module:b\nexport const v = w"),
                    ("a.b", "export const v = 1"),
                ],
                "export module a\nimport { v: w } from project:a\nimport { v } from project:a.b\n=> [v, w]",
                format!("p:3:1-29: Cannot import from `project:a.b`: {not_exported}."),
            ),
            (
                vec![
                    ("a", "import { v: w } from module:b\nexport const v = w"),
                    ("a.b", "export const v = 1"),
                ],
                "import { v: w } from module:a\nimport { v } from module:a.b\n=> [v, w]",
                format!("p:2:1-28: Cannot import from `module:a.b` (`project:a.b`): {not_exported}."),
            ),
            // What is wrong is on the way by the name which would be suggested.
            (
                vec![
                    ("a", "export module b"),
                    ("a.b", "export const = 1"),
                    ("a.b.c", "export const v = 1"),
                ],
                "import { v } from project:a.b.c\n=> v",
                "p:1:1-31: Cannot import from `project:a.b.c`: the project file does not export the module `a`.".to_string(),
            ),
            // The one which would be suggested is being loaded.
            (
                vec![
                    ("a", "import { v: w } from module:b\nexport const v = w"),
                    ("a.b", "import { v: w } from project:a.b\nexport const v = w"),
                ],
                "import { v } from module:a\n=> v",
                "(a.b):1:1-32: Cannot import from `project:a.b`: the project file does not export the module `a`.".to_string(),
            ),
        ] {
            assert_eq!(run(&texts, program), message);
        }
    }

    #[test]
    fn locates_errors_in_modules() {
        let program = "import { x } from module:a\n=> x";
        for (text, message) in [
            (
                "import { x: z } from this:a\nexport const x = z",
                "(a):1:1-27: Cannot import from `this:a` (`project:a`): that makes a cycle of imports, in which `project:a` imports `project:a`.",
            ),
            (
                "import { x: z } from this:d.a\nexport const x = z",
                "(a):1:1-29: Cannot import from `this:d.a` (`project:d.a`): there is no `(d.a)`.",
            ),
            (
                "import { x: z } from this:d\nexport const x = z",
                "(a):1:1-27: Cannot import from `this:d` (`project:d`): the test has none.",
            ),
            (
                "import { x: z } from this:e.e\nexport const x = z",
                "(a):1:1-29: Cannot import from `this:e.e` (`project:e.e`): that would be a second name for the module `project:e`.",
            ),
            (
                "import { x: z } from this:e.e.x\nexport const x = z",
                "(a):1:1-31: Cannot import from `this:e.e.x` (`project:e.e.x`): `project:e.e` would be a second name for the module `project:e`.",
            ),
            (
                "import { x: z } from this:unreadable.x\nexport const x = z",
                "(a):1:1-38: Cannot import from `this:unreadable.x` (`project:unreadable.x`): `project:unreadable` is the file `(unreadable)`, with no modules in it.",
            ),
            (
                "import { x: z } from module:project\nexport const x = z",
                "(a):1:1-35: Cannot import from `module:project` (`project:project`): that is the project file, and not a module.",
            ),
            (
                "\n\nexport const x = nope",
                "(a):3:18-21: Unbound variable: `nope`.",
            ),
            (
                "export const x = [\n]\n[1][@a]",
                "project:a:3:1-7: Index must be an `Int`; got a value of class `Symbol`.",
            ),
            (
                "export const y = 1",
                "p:1:1-26: Cannot import `x` from `module:a`: it has no `x`.",
            ),
            (
                "import { z } from module:unreadable\nexport const x = z",
                "(a):1:1-35: Cannot import from `module:unreadable` (`project:unreadable`): `(unreadable)`: Cannot read: EIO.",
            ),
            (
                "import { x: z } from module:a\nexport const x = z",
                "(a):1:1-29: Cannot import from `module:a` (`project:a`): that makes a cycle of imports, in which `project:a` imports `project:a`.",
            ),
        ] {
            let texts = [
                ("a", text),
                ("d.x", ""),
                ("e", ""),
                ("e.x", ""),
                ("unreadable", "unreadable"),
            ];
            assert_eq!(run(&texts, program), message, "{text}");
        }
    }

    /// Checks a program with modules, and gives the report of each problem.
    fn check(texts: &[(&str, &str)], program: &str) -> Vec<String> {
        let texts: HashMap<String, String> = texts
            .iter()
            .map(|&(name, text)| (name.to_string(), text.to_string()))
            .collect();
        check_with(Texts(texts, Rc::default()), program)
    }

    fn check_with(texts: Texts, program: &str) -> Vec<String> {
        let sink = || Box::new(std::io::sink());
        let mut session = Session::with_streams(sink(), false, None, sink(), false, None);
        session.set_project_host(Rc::new(texts));
        let reports: Rc<RefCell<Vec<String>>> = Rc::default();
        let noted = Rc::clone(&reports);
        let source = LineLocator::of_owned(program.to_string());
        let count = session.check(
            program,
            Some("p"),
            flan_parse::ParseMode::Program,
            Box::new(move |session, error| {
                let report = session.format_error(error, Some(&source), Some("p"));
                noted.borrow_mut().push(report);
            }),
        );
        let reports = reports.borrow().clone();
        assert_eq!(count, reports.len());
        reports
    }

    #[test]
    fn loads_modules_with_no_session() {
        let library = ModuleLibrary::embedded();
        let prelude = prelude_scope_bindings(&[]);
        let empty = HashMap::new();
        let program = |text: &str| {
            let mode = flan_parse::ParseMode::Program;
            let parsed =
                parse_program(text, Some(&"p".into()), mode, &prelude, &empty).expect("parses");
            lower_repl_program(&parsed, &[]).program
        };
        let load = |text: &str| {
            let modules = [
                (
                    "a",
                    "import { x } from this:b\nimport { parse } from core:options\nexport const y = [x, parse]",
                ),
                ("b", "import { nope } from core:tty\nexport const x = nope"),
                (
                    "c",
                    "import { defaultPalettes, modeOf } from core:tty\nexport const z = [defaultPalettes, modeOf]",
                ),
            ];
            let modules = modules.map(|(name, text)| (name.to_string(), text.to_string()));
            let texts = Texts(HashMap::from(modules), Rc::default());
            let mut loader = ModuleLoader {
                library: &library,
                prelude: &prelude,
                granted: &empty,
                texts: &mut SourceTexts::default(),
                on_problem: &mut None,
            };
            let loaded = loader.load(&program(text), Some(&"p".into()), Some(&texts));
            loaded.map(|loaded| {
                let modules = loaded.into_modules().into_iter();
                modules.map(|module| module.name).collect::<Vec<String>>()
            })
        };
        let names = load("import { z } from module:c\nz").expect("nothing is wrong");
        assert_eq!(names, ["c"]);
        let error = load("import { y } from module:a\ny").expect_err("a name isn't there");
        assert_eq!(
            error.format_with_source(None, None),
            "(b)@0+29: Cannot import `nope` from `core:tty`: it has no `nope`."
        );
    }

    #[test]
    fn checks_a_program_and_evaluates_nothing() {
        let texts = [("a", "export const x = [][@a]")];
        let none: Vec<String> = Vec::new();
        assert_eq!(check(&texts, "import { x } from module:a\n=> x"), none);
    }

    #[test]
    fn stops_among_the_exports_of_a_module_and_goes_on_from_there() {
        // Each of `m`'s exports is something which the loading stops for.
        let texts = [
            (
                "m",
                "export module no\nexport module n\nexport module nor\nexport const x = nope",
            ),
            ("m.n", ""),
        ];
        let texts = texts.map(|(name, text)| (name.to_string(), text.to_string()));
        let texts = Texts(HashMap::from(texts), Rc::default());
        let asked = Rc::clone(&texts.1);
        assert_eq!(
            check_with(texts, "import { x } from module:m\n=> x"),
            [
                "(m):4:18-21: Unbound variable: `nope`.",
                "(m):1:1-16: Cannot export the module `project:m.no`: there is no `(m.no)`.",
                "(m):3:1-17: Cannot export the module `project:m.nor`: there is no `(m.nor)`.",
            ]
        );
        assert_eq!(*asked.borrow(), ["m", "(m)", "m.no", "m.n", "m.nor"]);
    }

    #[test]
    fn reports_every_problem_and_none_which_follows_from_another() {
        /// The modules, the program, and the reports.
        type Case<'a> = (Vec<(&'a str, &'a str)>, &'a str, Vec<&'a str>);
        let cases: [Case<'_>; 13] = [
            // Each syntax error of a module is reported, before what is wrong after it. An AST
            // has just its first reported.
            (
                vec![
                    (
                        "a",
                        "const a = 1 1\n\nexport const b = nope\n\nexport const x = = 1",
                    ),
                    ("b", "#core.flan.ast.Program@1 {} 1\n\n1\n\n1 1"),
                ],
                "import a from module:a\nimport { x } from module:b\nimport { y } from module:no\n=> [a.x, x, y]",
                vec![
                    "(a):1:13: Unexpected token `1`; expected an expression operator or end of statement.",
                    "(a):5:18: Unexpected token `=`; expected an expression.",
                    "(b):1:29: Unexpected token `1` after the value.",
                    "p:3:1-27: Cannot import from `module:no` (`project:no`): there is no `(no)`.",
                ],
            ),
            // An export for which that can't be told is one which isn't there.
            (
                vec![
                    ("m", "export module n\nexport const b = 1"),
                    ("m.n", "unknown"),
                ],
                "import { a } from module:m.n\nimport { b } from module:m\nimport { c } from project:m.n\n=> [a, b, c]",
                vec![
                    "p:1:1-28: Cannot import from `module:m.n` (`project:m.n`): `(m.n)`: Cannot look.",
                ],
            ),
            // A module in a directory which isn't one has a `module:` which is known.
            (
                vec![
                    ("d.m", "import { z } from module:zork\nexport const y = z"),
                    ("d.m.o", ""),
                ],
                "import d from module:d\nimport { y } from module:d.m\n=> [d.x, y]",
                vec![
                    "p:1:1-22: Cannot import from `module:d` (`project:d`): the test has none.",
                    "(d.m):1:1-29: Cannot import from `module:zork` (`project:d.m.zork`): there is no `(d.m.zork)`.",
                ],
            ),
            // What can't be told of a name is reported once.
            (
                vec![("a", "unknown")],
                "import { x } from module:a\nimport { y } from this:a.b\nimport { z } from project:a\n=> [x, y, z]",
                vec!["p:1:1-26: Cannot import from `module:a` (`project:a`): `(a)`: Cannot look."],
            ),
            // It isn't known where `module:` begins in a directory which is meant as a module.
            (
                vec![
                    (
                        "a.b",
                        "import { x } from module:no\nimport { y } from this:nor\nexport const z = [x, y]",
                    ),
                    ("a.c.d", "import { x } from module:no\nexport const w = x"),
                ],
                "import n from module:a\nimport { z } from module:a.b\nimport { w } from this:a.c.d\n=> [n.x, z, w]",
                vec![
                    "p:1:1-22: Cannot import from `module:a` (`project:a`): the test has none.",
                    "(a.b):2:1-26: Cannot import from `this:nor` (`project:a.nor`): there is no `(a.nor)`.",
                ],
            ),
            // Each name which an import or a namespace lacks is reported.
            (
                vec![("a", "export const x = 1")],
                "import { x, y, z } from module:a\nimport n from module:a\n=> [x, y, z, n.y, n.x, n.w]",
                vec![
                    "p:1:1-32: Cannot import `y` from `module:a`: it has no `y`.",
                    "p:1:1-32: Cannot import `z` from `module:a`: it has no `z`.",
                    "p:3:14-16: Cannot import `n.y`: `module:a` has no `y`.",
                    "p:3:24-26: Cannot import `n.w`: `module:a` has no `w`.",
                ],
            ),
            // A module which can't be read has one report, whatever imports from it.
            (
                vec![
                    ("a", "unreadable"),
                    ("b", "import { x } from module:a\nexport const z = x"),
                ],
                "import { x } from module:a\nimport { y } from this:a\nimport { z } from module:b\n=> [x, y, z]",
                vec![
                    "p:1:1-26: Cannot import from `module:a` (`project:a`): `(unreadable)`: Cannot read: EIO.",
                ],
            ),
            // So does one which isn't well-formed UTF-8, there or on the way to others.
            (
                vec![
                    ("a", "malformed"),
                    ("a.b", "export const x = 1"),
                    ("b", "import { x } from module:a\nexport const z = x"),
                ],
                "export module a\nimport { x } from module:a\nimport { y } from this:a\nimport { z } from module:b\nimport { x: w } from project:a.b\n=> [x, y, z, w]",
                vec!["(a):1:1: Invalid UTF-8."],
            ),
            // So does one which can't be parsed, and is on the way to others.
            (
                vec![
                    ("a", "= 1"),
                    ("a.b", "export const x = 1"),
                    ("a.c", "export const y = 1"),
                ],
                "export module a\nimport { x } from project:a.b\nimport { y } from project:a.c\n=> [x, y]",
                vec!["(a):1:1: Unexpected token `=`; expected an expression."],
            ),
            // One with other problems is checked whole, and what's imported from it is too.
            (
                vec![
                    (
                        "a",
                        "import { y, z } from module:b\nexport const x = [y, z, nope]\nbreak",
                    ),
                    ("a.b", "export const y = 1"),
                ],
                "import { x, no } from module:a\n=> [x, no]",
                vec![
                    "(a):3:1: Cannot use `break` outside a loop.",
                    "(a):2:25-28: Unbound variable: `nope`.",
                    "(a):1:1-29: Cannot import `z` from `module:b`: it has no `z`.",
                    "p:1:1-30: Cannot import `no` from `module:a`: it has no `no`.",
                ],
            ),
            // One which is exported, and isn't there, is reported there.
            (
                vec![],
                "export module a\nimport { x } from project:a\nimport { y } from module:a.b\n=> [x, y]",
                vec!["p:1:1-15: Cannot export the module `project:a`: there is no `(a)`."],
            ),
            // Nothing is reported of one which is read just for a hint.
            (
                vec![
                    ("a", "export module b"),
                    ("a.b", "export module c\nnope\nbreak"),
                    ("a.b.c", "export const x = 1"),
                ],
                "import { x } from project:a.b.c\n=> x",
                vec![
                    "p:1:1-31: Cannot import from `project:a.b.c`: the project file does not export the module `a`.",
                ],
            ),
            // The names of a cycle's modules are known.
            (
                vec![(
                    "a",
                    "import { x: y, z } from module:a\nexport const x = [y, z]",
                )],
                "import { x } from module:a\n=> x",
                vec![
                    "(a):1:1-32: Cannot import from `module:a` (`project:a`): that makes a cycle of imports, in which `project:a` imports `project:a`.",
                    "(a):1:1-32: Cannot import `z` from `module:a`: it has no `z`.",
                ],
            ),
        ];
        for (texts, program, expected) in cases {
            assert_eq!(check(&texts, program), expected, "{program}");
            assert_eq!(run(&texts, program), expected[0], "{program}");
        }
    }

    #[test]
    fn keeps_texts_only_by_the_names_of_modules_which_run() {
        let texts = [
            ("a", "export module b"),
            ("a.b", "import { y } from module:c\nexport const x = y"),
            ("a.c", "export const y = 1"),
        ];
        let texts = texts.map(|(name, text)| (name.to_string(), text.to_string()));
        let mut session = session_of(Texts(HashMap::from(texts), Rc::default()));
        let program = "export module a\nimport { x } from project:a.b\nx";
        let mode = flan_parse::ParseMode::Program;
        session.eval(program, Some("p"), mode).expect("it runs");
        let paths = session.texts().modules.keys();
        let mut paths: Vec<_> = paths.filter_map(FlanStringAtom::as_ascii).collect();
        paths.sort_unstable();
        assert_eq!(paths, ["project:a.b", "project:a.c", "project:project"]);
    }

    #[test]
    fn loads_a_long_chain_of_modules() {
        let count = 3000;
        let mut texts: HashMap<String, String> = (0..count)
            .map(|i| {
                let next = i + 1;
                let text = format!("import {{ x: y }} from module:m{next}\nexport const x = y");
                (format!("m{i}"), text)
            })
            .collect();
        texts.insert(format!("m{count}"), "export const x = 5".to_string());
        assert_eq!(
            run_with(
                Texts(texts, Rc::default()),
                "import { x } from module:m0\n=> x"
            ),
            "5"
        );
    }
}
