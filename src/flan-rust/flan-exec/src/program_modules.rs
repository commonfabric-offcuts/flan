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

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use flan_ast::core_ast::{CoreImport, CoreProgram, is_module_scheme};
use flan_ast::{ModuleForm, PROJECT_FILE_MODULE_NAME, Project, WHICH_PROGRAMS, reference_text_of};
use flan_data_model::Problem;
use flan_fval1::parse_value;
use flan_parse::{
    CoreCheckOptions, ParseError, ParseMode, ScopeBindings, check_core_syntax,
    core_syntax_problems, first_use_spans, lower_repl_program, module_from_value, parse_program,
};
use flan_util::{FlanString, FlanStringAtom, Span, name_text_of_atom, visible_of_string};

use crate::builtins::{is_known_core_source, lookup_source_binding};
use crate::problem_err;
use crate::runtime_value::RuntimeValue;
use crate::session::{EvalError, LoadError, OnProblem, UnboundCheck, UnboundName, attach_path};
use crate::source::SourceEntry;
use crate::source_texts::SourceTexts;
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
    pub path: Option<FlanString>,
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

/// What the loading of a program needs next, of a module or a directory.
struct ModuleNeed {
    /// The whole name.
    name: String,
    what: NeedKind,
}

/// A kind of thing which is needed.
enum NeedKind {
    /// What there is of the name.
    Kind,
    /// The text of the module.
    Module,
}

/// What there is of a name, as for a [`ModuleFound`].
struct NameKind {
    is_directory: bool,
    path: Option<FlanString>,
    /// Why there is no module, if there is none, as the end of a sentence, with its
    /// period.
    why_not: Option<String>,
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
    pub(crate) source_entry: Rc<SourceEntry>,
    /// The bindings of its imports from other modules.
    pub(crate) bindings: Vec<ModuleBinding>,
}

/// The modules of a program, whose loading may still be under way.
#[derive(Default)]
pub(crate) struct ProgramModules {
    /// The modules which are loaded, in the order in which they are evaluated, until
    /// they are.
    modules: Vec<LoadedModule>,
    /// What is being loaded, the program first, each of which imports from the next.
    under_way: Vec<Loading>,
    /// Where each module is in `under_way`, by whole name.
    places: HashMap<String, usize>,
    /// The names which each module read so far exports, by its whole name.
    exports: HashMap<String, HashSet<FlanStringAtom>>,
    /// What each name asked for so far is, if it can be used.
    found: HashMap<String, Rc<NameKind>>,
    /// Why each other name asked for so far can't be used.
    unusable_names: HashMap<String, FindError>,
    /// The names of the modules which each module read so far exports, by its whole
    /// name, whether or not it is loaded, and those of the program, by an empty one.
    module_exports: HashMap<String, Rc<HashSet<FlanStringAtom>>>,
    /// The modules which are read, and for which it's yet to be checked that there is
    /// each module which they export, by whole name.
    parsed: HashMap<String, ParsedModule>,
    /// Why there is no text of a module, by its whole name, until that is noted.
    unavailable: HashMap<String, String>,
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
    /// Gives the modules, in the order in which they are to be evaluated.
    pub(crate) fn into_modules(self) -> Vec<LoadedModule> {
        self.modules
    }

    /// Gets the path which the program's own spans have as it runs, if that
    /// isn't the one which it is given by.
    pub(crate) fn run_path(&self) -> Option<String> {
        self.is_project.then(|| path_of(PROJECT_FILE_MODULE_NAME))
    }

    /// Gets the whole name of the module which a source names, imported by what is
    /// in the directory of the given name (empty for the project's own). It is
    /// `None` for a source which is not a module's.
    pub(crate) fn module_of(&self, source: &str, directory: &str) -> Option<String> {
        if !self.is_active {
            return None;
        }
        let (scheme, path) = module_source(source)?;
        Some(joined(self.base_of(scheme, directory).unwrap_or(""), path))
    }

    /// Gets the directory which the name in an import of a scheme begins from, for
    /// what is in the directory of the given name. It is `None` for a public name.
    fn base_of<'a>(&self, scheme: &str, directory: &'a str) -> Option<&'a str> {
        match scheme {
            "project" => None,
            MODULE_SCHEME => {
                // The innermost directory which is a module, or else the project.
                let mut directory = directory;
                while !directory.is_empty() && !self.is_module(directory) {
                    directory = outer_of(directory);
                }
                Some(directory)
            }
            _ => Some(directory),
        }
    }

    /// Returns whether there is a module of a name which was looked up.
    fn is_module(&self, name: &str) -> bool {
        self.found
            .get(name)
            .is_some_and(|found| found.path.is_some())
    }

    /// Says that a module, whose name was looked up, is a single file, and so
    /// has no modules in it, as the end of a sentence with its period.
    fn is_file(&self, name: &str) -> String {
        let path = self.found[name].path.as_ref();
        let path = path.expect("a file is a module's");
        format!(
            "is the file `{}`, with no modules in it.",
            visible_of_string(path)
        )
    }

    /// Gets what there is of a name, of a module or of a directory, or why there is
    /// nothing which can be used, once that has been asked for.
    fn look_up(&self, name: &str) -> Result<Rc<NameKind>, NameProblem> {
        if let Some(found) = self.found.get(name) {
            return Ok(Rc::clone(found));
        }
        Err(match self.unusable_names.get(name) {
            Some(FindError::Unusable(why)) => NameProblem::Unusable(why.clone()),
            Some(FindError::Unknown(why)) => NameProblem::Unknown(why.clone(), name.to_string()),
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
    Unusable(String),
    /// The file of a module, there or on the way, can't be read. This is the end of
    /// a sentence, with its period, and the whole name of that module.
    Unreadable(String, String),
    /// It can't be told what there is of a name, that or one on the way. This is the
    /// end of a sentence, with its period, and that whole name.
    Unknown(String, String),
    /// It's a directory which has no file of its own name. This is the end of a
    /// sentence, with its period.
    Fileless(String),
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
    /// The name of the directory which it is in, empty for the project's own.
    directory: String,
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
    path: String,
    program: CoreProgram,
    top_block_depth: usize,
    source_entry: Rc<SourceEntry>,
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

/// Gets the imports of a program or module which are from modules.
fn module_imports(program: &CoreProgram, path: Option<&str>) -> Vec<ModuleImport> {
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
    why: impl std::fmt::Display,
) -> EvalError {
    let whole = module.map(path_of);
    let shown = match whole {
        Some(whole) if whole != source => format!("`{source}` (`{whole}`)"),
        _ => format!("`{source}`"),
    };
    load_error(span.cloned(), format!("Cannot import from {shown}: {why}"))
}

/// Makes an error found as modules are loaded.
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
        path: Option<&str>,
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
        path: Option<&str>,
        texts: Option<&dyn ModuleTexts>,
    ) -> Result<ProgramModules, EvalError> {
        let mut loaded = ProgramModules {
            is_active: true,
            is_project: texts.is_some(),
            under_way: vec![Loading {
                name: None,
                directory: String::new(),
                imports: module_imports(program, path),
                at: 0,
                module: None,
            }],
            ..ProgramModules::default()
        };
        let mut readers = HashMap::new();
        while let Some(ModuleNeed { name, what }) = self.go_on(program, path, &mut loaded)? {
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
                                | ModuleTextError::Malformed(why) => Some(why),
                            },
                        };
                        let kind = NameKind {
                            is_directory,
                            path,
                            why_not,
                        };
                        readers.insert(name.clone(), reader);
                        loaded.found.insert(name, Rc::new(kind));
                    }
                    Err(error) => {
                        loaded.unusable_names.insert(name, error);
                    }
                },
                NeedKind::Module => match readers[&name]() {
                    Ok(text) => self.add_module(name, text, &mut loaded)?,
                    Err(ModuleTextError::Unavailable(why)) => {
                        loaded.unavailable.insert(name, why);
                    }
                    Err(ModuleTextError::Malformed(message)) => {
                        self.note(load_error(None, message))?;
                        loaded.unreadable.insert(name);
                    }
                },
            }
        }
        Ok(loaded)
    }

    /// Goes on with the loading of a program, up to the next thing which it needs,
    /// which this gives, or to its end.
    fn go_on(
        &mut self,
        program: &CoreProgram,
        path: Option<&str>,
        loaded: &mut ProgramModules,
    ) -> Result<Option<ModuleNeed>, EvalError> {
        loop {
            match self.take_step(program, path, loaded) {
                Ok(()) if loaded.under_way.is_empty() => {
                    // What is left was only on the way to another module, and
                    // doesn't run. Nothing is located by the path of a file any
                    // more.
                    for (_, module) in loaded.waiting.drain() {
                        self.texts.modules.remove(&module.path);
                    }
                    return Ok(None);
                }
                Ok(()) => {}
                Err(Stop::Needed(need)) => return Ok(Some(need)),
                Err(Stop::Error(error)) => return Err(error),
            }
        }
    }

    /// Takes one step of the loading: checks what the program exports, if that isn't
    /// done; or takes the next import of the last thing under way, and begins the
    /// loading of what that is from; or if there is none left, finishes that thing.
    fn take_step(
        &mut self,
        program: &CoreProgram,
        path: Option<&str>,
        loaded: &mut ProgramModules,
    ) -> Result<(), Stop> {
        if loaded.is_project && !loaded.module_exports.contains_key("") {
            return self.check_module_exports("", program, path, loaded);
        }

        // This is not recursion, so that a long chain of modules needs no more
        // stack than a short one.
        let loading = loaded.under_way.last().expect("it isn't done");
        let Some(ModuleImport { source, span, node }) = loading.imports.get(loading.at).cloned()
        else {
            let done = loaded.under_way.pop().expect("just looked at");
            if let (Some(name), Some(module)) = (done.name, done.module) {
                loaded.places.remove(&name);
                self.finish_module(name, &done.directory, module, loaded)?;
            }
            return Ok(());
        };
        let directory = loading.directory.clone();
        let taken = loaded.under_way.len() - 1;

        if !self.take_import(&source, span.as_ref(), &directory, loaded)? {
            loaded.unusable.insert(node);
        }
        loaded.under_way[taken].at += 1;
        Ok(())
    }

    /// Takes an import from a module, by what is in the directory of the given name:
    /// checks it, and begins the loading of the module, if that hasn't begun.
    /// Returns whether what the module exports is known. If not, why is noted.
    fn take_import(
        &mut self,
        source: &str,
        span: Option<&Span>,
        directory: &str,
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
        if loaded.exports.contains_key(&name) && !loaded.waiting.contains_key(&name) {
            // It is loaded.
            return Ok(true);
        }

        if let Err(problem) = self.read_module(&name, loaded) {
            self.note_name_problem(&name, problem, loaded, |why| {
                cannot_import(source, Some(&name), span, why)
            })?;
            return Ok(false);
        }
        let module = loaded.waiting.remove(&name).expect("it was just read");
        loaded.places.insert(name.clone(), loaded.under_way.len());
        loaded.under_way.push(Loading {
            // The file of a directory module is in the directory.
            directory: if loaded.found[&name].is_directory {
                name.clone()
            } else {
                outer_of(&name).to_string()
            },
            imports: module_imports(&module.program, Some(&module.path)),
            name: Some(name),
            at: 0,
            module: Some(module),
        });
        Ok(true)
    }

    /// Notes why a whole name doesn't lead to a module which can be used, unless it's
    /// because of a problem which is noted already. If the problem isn't an error of
    /// its own, `error_of` makes one of it.
    fn note_name_problem(
        &mut self,
        name: &str,
        problem: NameProblem,
        loaded: &mut ProgramModules,
        error_of: impl FnOnce(String) -> EvalError,
    ) -> Result<(), Stop> {
        match problem {
            NameProblem::Stopped(stop) => return Err(stop),
            NameProblem::Unusable(why) | NameProblem::Private(why) => self.note(error_of(why))?,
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
    /// directory of the given name, may use. Returns whether it does. If not, that is
    /// noted, by this or before.
    fn check_import(
        &mut self,
        source: &str,
        name: &str,
        directory: &str,
        span: Option<&Span>,
        loaded: &mut ProgramModules,
    ) -> Result<bool, Stop> {
        let (scheme, _) = module_source(source).expect("the source is a module's");
        if loaded.is_bad_export(name)
            || (scheme == MODULE_SCHEME && loaded.is_in_fileless(directory))
        {
            return Ok(false);
        }
        let base = loaded.base_of(scheme, directory);
        let problem = match self.find_module(name, base, false, loaded) {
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

    /// Says how a module which is private can be imported from what is in the
    /// directory of the given name, as the end of a sentence without its period, or
    /// gives nothing if it can't be. If that depends on what a module exports which
    /// hasn't been read, this gives nothing.
    fn private_hint(
        &mut self,
        name: &str,
        directory: &str,
        loaded: &mut ProgramModules,
    ) -> Result<String, Stop> {
        let base = loaded.base_of(MODULE_SCHEME, directory).unwrap_or("");
        let rest = if base.is_empty() {
            Some(name)
        } else {
            name.strip_prefix(base).and_then(|r| r.strip_prefix('.'))
        };
        let Some(rest) = rest else {
            return Ok(String::new());
        };
        match self.find_module(name, Some(base), true, loaded) {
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
        path: Option<&str>,
        loaded: &mut ProgramModules,
    ) -> Result<(), Stop> {
        let is_file = !name.is_empty() && !loaded.found[name].is_directory;
        for export in &program.module_exports {
            let last = export.name.as_ascii().expect("an identifier");
            let whole = joined(name, last);
            if loaded.bad_exports.contains(&whole) {
                // It's noted already, before this stopped for a later one.
                continue;
            }
            let problem = if is_file {
                let why = format!("`{}` {}", path_of(name), loaded.is_file(name));
                NameProblem::Unusable(why)
            } else {
                match self.find_module(&whole, Some(name), false, loaded) {
                    Ok(()) => continue,
                    Err(problem) => problem,
                }
            };
            let span = attach_path(export.span.as_ref(), path)
                .or_else(|| attach_path(program.span.as_ref(), path));
            self.note_name_problem(&whole, problem, loaded, |why| {
                load_error(
                    span,
                    format!("Cannot export the module `{}`: {why}", path_of(&whole)),
                )
            })?;
            loaded.bad_exports.insert(whole);
        }
        let names = program.module_exports.iter().map(|e| e.name.clone());
        loaded
            .module_exports
            .insert(name.to_string(), Rc::new(names.collect()));
        Ok(())
    }

    /// Finds the module of a name, by way of each part of it before the last. In the
    /// directory `base`, from which the name begins (empty for the project's own),
    /// or one which only holds others and is reached from there, everything can be
    /// named. Past those, only what each module on the way exports can be. A public
    /// name, whose `base` is `None`, begins from what the project exports. If this is
    /// only for a better message, no module is read for it.
    fn find_module(
        &mut self,
        name: &str,
        base: Option<&str>,
        is_for_hint: bool,
        loaded: &mut ProgramModules,
    ) -> Result<(), NameProblem> {
        let mut outer = base.unwrap_or("");
        let mut can_see_all = base.is_some();
        loop {
            let start = if outer.is_empty() { 0 } else { outer.len() + 1 };
            let end = name[start..].find('.').map_or(name.len(), |i| start + i);
            let (at, part) = (&name[..end], &name[start..end]);
            let is_last = at == name;
            let subject = if is_last {
                "that".to_string()
            } else {
                format!("`{}`", path_of(at))
            };
            let unusable = |why: &str| Err(NameProblem::Unusable(format!("{subject} {why}")));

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
            let is_module = found.path.is_some();
            if is_last && let Some(why) = &found.why_not {
                return Err(NameProblem::Fileless(why.clone()));
            }
            if !can_see_all {
                let owner = (!outer.is_empty()).then(|| format!("`{}`", path_of(outer)));
                if !is_module {
                    return Err(NameProblem::Private(format!(
                        "{subject} is not a module, so what is in it is private to {}",
                        owner.as_deref().unwrap_or("the project")
                    )));
                }
                if is_for_hint && !loaded.module_exports.contains_key(outer) {
                    return Err(NameProblem::Noted);
                }
                self.read_module(outer, loaded)?;
                if !loaded.module_exports[outer].contains(&FlanStringAtom::from(part)) {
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
            can_see_all = can_see_all && !is_module;
            outer = at;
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
        let Some(module) = loaded.parsed.remove(name) else {
            return Err(needed(name, NeedKind::Module).into());
        };
        let checked = self.check_module_exports(name, &module.program, Some(&module.path), loaded);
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
    fn add_module(
        &mut self,
        name: String,
        text: ModuleText,
        loaded: &mut ProgramModules,
    ) -> Result<(), EvalError> {
        let path = loaded.found[&name].path.as_ref();
        let path = path.and_then(FlanString::to_utf8);
        let path = path.expect("a file which was read has a path").to_string();
        match self.parse_module(path, text) {
            Ok((module, unbound)) => {
                self.note_unbound(unbound, &module.path)?;
                loaded.parsed.insert(name, module);
            }
            Err(error) => {
                self.note(error)?;
                loaded.unreadable.insert(name);
            }
        }
        Ok(())
    }

    /// Notes each name which a module uses and nothing binds, given the path of its
    /// file.
    fn note_unbound(&mut self, unbound: Vec<UnboundName>, path: &str) -> Result<(), EvalError> {
        for UnboundName { name, span, error } in unbound {
            let error = if self.granted.contains_key(&name) {
                load_error(
                    attach_path(span.as_ref(), Some(path)),
                    format!(
                        "Unbound variable: `{}`; a module is granted nothing.",
                        reference_text_of(&name)
                    ),
                )
            } else {
                error.into()
            };
            self.note(error)?;
        }
        Ok(())
    }

    /// Parses a module, or reads it from its AST. Gives it with the names which it
    /// uses and nothing binds.
    fn parse_module(
        &mut self,
        file_path: String,
        module: ModuleText,
    ) -> Result<(ParsedModule, Vec<UnboundName>), EvalError> {
        let path = file_path.as_str();
        let ModuleText { text, form } = module;
        // The session keeps the text, to locate an error in. For an AST, there's
        // none, so its locations are by position.
        let text_here = match form {
            ModuleForm::FlanCode => Some(text.as_str()),
            ModuleForm::FlanAst => None,
        };
        let source_entry = self.texts.entries.record(Some(path), text_here, true);
        self.texts
            .modules
            .insert(path.to_string(), Rc::clone(&source_entry));

        let empty = HashMap::new();
        let (program, top_block_depth, check) = match form {
            ModuleForm::FlanCode => {
                let scope = self.prelude;
                let surface = parse_program(&text, Some(path), ParseMode::Module, scope, &empty)?;
                let lowered = lower_repl_program(&surface, &[]);
                let check = UnboundCheck::of(&lowered.program, scope, &empty, &empty);
                let options = CoreCheckOptions::default();
                self.check_syntax(&lowered.program, &text, Some(path), options)?;
                (lowered.program, lowered.top_block_depth, check)
            }
            ModuleForm::FlanAst => {
                let value = parse_value(&text, Some(path))
                    .map_err(|e| EvalError::Parse(ParseError::Syntax(Box::new(e))))?;
                let program = module_from_value(&value, path).map_err(|error| EvalError::Ast {
                    path: Some(path.to_string()),
                    error,
                })?;
                let check = UnboundCheck::of(&program, &empty, &empty, &empty);
                (program, 0, check)
            }
        };
        let parsed = ParsedModule {
            path: file_path,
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
        directory: &str,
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
        let bindings =
            self.check_imports(&program, Some(&path), directory, loaded, |_, _, _| false)?;
        for error in pending_guards {
            self.note(error.into())?;
        }

        with_exports_record(&mut program);
        // It's loaded, so nothing is located by the path of its file any more.
        self.texts.modules.remove(&path);
        let source_entry = self
            .texts
            .name_to_run(&mut program, &path_of(&name), &source_entry);
        loaded.modules.push(LoadedModule {
            name,
            program,
            top_block_depth,
            source_entry,
            bindings,
        });
        Ok(())
    }

    /// Checks that there is each thing which a program imports, in order, or a module;
    /// it is in the directory of its project whose name is `directory`. Those for which
    /// `is_hidden` returns `true`, by the import's index, are passed over. Gives the
    /// bindings of the imports from modules.
    pub(crate) fn check_imports(
        &mut self,
        program: &CoreProgram,
        path: Option<&str>,
        directory: &str,
        modules: &ProgramModules,
        is_hidden: impl Fn(usize, &CoreImport, &FlanStringAtom) -> bool,
    ) -> Result<Vec<ModuleBinding>, EvalError> {
        let mut result = Vec::new();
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
            for b in &imp.bindings {
                if is_hidden(imp_idx, imp, &b.name) {
                    continue;
                }
                let is_there = if let Some(module) = &module {
                    result.push(ModuleBinding {
                        name: b.name.clone(),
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
                        attach_path(use_spans.get(&b.name), path).or_else(|| imp_span.clone());
                    let reference =
                        format!("{}.{}", reference_text_of(ns), name_text_of_atom(&b.key));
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
    use flan_util::FlanString;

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
                path: text
                    .is_some()
                    .then(|| FlanString::from(format!("({name})").as_str())),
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
        let source = program.to_string();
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
            let parsed = parse_program(text, Some("p"), mode, &prelude, &empty).expect("parses");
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
            let loaded = loader.load(&program(text), Some("p"), Some(&texts));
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
        let cases: [Case<'_>; 12] = [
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
        let mut paths: Vec<&str> = session.texts().modules.keys().map(String::as_str).collect();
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
