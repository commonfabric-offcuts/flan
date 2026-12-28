//! A program's own modules (JS `ProgramModules`): those which a program that a
//! host runs from a file imports from, by the schemes `project:`, `module:`, and
//! `this:`, and those which they do, and so on.
//!
//! Every module is found, parsed, and checked before anything is evaluated. Then
//! each is evaluated once, after those which it imports from, and then the
//! program is. Where the texts come from is only known to the host, by the trait
//! [`ModuleTexts`].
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
use flan_fval1::parse_value;
use flan_parse::{
    CoreCheckOptions, ParseError, ParseMode, check_core_syntax, lower_repl_program,
    module_from_value, parse_program,
};
use flan_util::{FlanString, FlanStringAtom, Span, visible_of_string};

use crate::builtins::lookup_source_binding;
use crate::compile::{CompileEnv, compile_core_program};
use crate::runtime_value::RuntimeValue;
use crate::source::SourceEntry;
use crate::system_modules::with_exports_record;
use crate::vat_crossing::end_all_children_of;
use crate::vats::VatId;
use crate::vm::Vm;

use super::{EvalError, LoadError, Session, UnboundCheck, attach_path};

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
    fn find(&self, name: &str) -> Result<ModuleFound, String>;
}

/// A host which runs a program that may be a project's.
pub trait ProjectHost {
    /// Gets where the modules of the program's project come from, given the
    /// program's declaration of it, if it has one; or `None` if the program is
    /// not a project file.
    fn modules_of(&self, declared: Option<&Project>) -> Option<Box<dyn ModuleTexts>>;
}

/// A binding of an import from a module: the name which it binds, the module's
/// whole name, and the name of the module's export.
pub(super) struct ModuleBinding {
    pub(super) name: FlanStringAtom,
    pub(super) module: String,
    pub(super) key: FlanStringAtom,
}

/// What a program's or a module's imports are bound to, as far as that is known
/// before any module is evaluated.
#[derive(Default)]
pub(super) struct ResolvedImports {
    /// The values of the imports from other sources than modules.
    pub(super) values: HashMap<FlanStringAtom, RuntimeValue>,
    /// The bindings of the imports from modules.
    pub(super) from_modules: Vec<ModuleBinding>,
}

/// A module which is loaded.
struct LoadedModule {
    name: String,
    /// The module's program, with the record of its exports as its result.
    program: CoreProgram,
    top_block_depth: usize,
    source_entry: Rc<SourceEntry>,
    imports: ResolvedImports,
}

/// The modules of a program, loaded, in the order in which they are evaluated.
#[derive(Default)]
pub(super) struct ProgramModules {
    modules: Vec<LoadedModule>,
    exports: HashMap<String, HashSet<FlanStringAtom>>,
    /// What each name asked for so far is.
    found: HashMap<String, Rc<ModuleFound>>,
    /// The names of the modules which each module read so far exports, by its whole
    /// name, whether or not it is loaded, and those of the program, by an empty one.
    module_exports: HashMap<String, Rc<HashSet<FlanStringAtom>>>,
    /// The modules which are read, and whose loading hasn't begun, by whole name.
    /// One which is only on the way to another that is imported stays here.
    waiting: HashMap<String, ParsedModule>,
    /// Whether the program is a project's.
    is_project: bool,
    /// Whether the program may have modules, so that the sources of the schemes
    /// `project:`, `module:`, and `this:` are modules here.
    is_active: bool,
}

impl ProgramModules {
    /// Gets the path which the program's own spans have as it runs, if that
    /// isn't the one which it is given by.
    pub(super) fn run_path(&self) -> Option<String> {
        self.is_project.then(|| path_of(PROJECT_FILE_MODULE_NAME))
    }

    /// Gets the whole name of the module which a source names, imported by what is
    /// in the directory of the given name (empty for the project's own). It is
    /// `None` for a source which is not a module's.
    pub(super) fn module_of(&self, source: &str, directory: &str) -> Option<String> {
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
    /// nothing which can be used.
    fn look_up(&mut self, texts: &dyn ModuleTexts, name: &str) -> Result<Rc<ModuleFound>, String> {
        if let Some(found) = self.found.get(name) {
            return Ok(Rc::clone(found));
        }
        let found = Rc::new(texts.find(name)?);
        self.found.insert(name.to_string(), Rc::clone(&found));
        Ok(found)
    }

    /// Returns whether a module which is loaded exports a name.
    pub(super) fn has_export(&self, module: &str, key: &FlanStringAtom) -> bool {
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
    /// It is private. This is the end of a sentence, without its period.
    Private(String),
    /// A module on the way has an error of its own.
    Error(EvalError),
}

/// The scheme of a module by its name in the module which the importer is in.
const MODULE_SCHEME: &str = "module";

/// Gets the problem with a name whose module's text can't be had.
fn name_problem(error: ModuleTextError) -> NameProblem {
    match error {
        ModuleTextError::Unavailable(why) => NameProblem::Unusable(why),
        ModuleTextError::Malformed(message) => NameProblem::Error(load_error(None, message)),
    }
}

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
fn path_of(name: &str) -> String {
    format!("project:{name}")
}

/// A program or a module whose loading is under way.
struct Loading {
    /// A module's name, or `None` for the program.
    name: Option<String>,
    /// The name of the directory which it is in, empty for the project's own.
    directory: String,
    /// The imports from modules, each with the span which locates it.
    imports: Vec<(String, Option<Span>)>,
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
    pending_guard: Option<ParseError>,
}

/// Gets the imports of a program or module which are from modules, each with the
/// span which locates it.
fn module_imports(program: &CoreProgram, path: Option<&str>) -> Vec<(String, Option<Span>)> {
    let locate = |import: &CoreImport| {
        attach_path(import.span.as_ref(), path).or_else(|| attach_path(program.span.as_ref(), path))
    };
    program
        .imports
        .iter()
        .filter_map(|import| {
            let source = import.source.as_ascii()?;
            module_source(source)?;
            Some((source.to_string(), locate(import)))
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

impl Session {
    /// Loads every module of a program which a host runs from a file: finds,
    /// parses, and checks each, evaluating nothing. The order is that of the
    /// text, depth first, and the first problem is the error.
    pub(super) fn load_program_modules(
        &mut self,
        program: &CoreProgram,
        path: Option<&str>,
    ) -> Result<ProgramModules, EvalError> {
        self.module_sources.clear();
        self.run_path = None;
        let Some(host) = self.project_host.clone() else {
            return Ok(ProgramModules::default());
        };

        let texts = host.modules_of(program.project.as_ref());
        let mut loaded = ProgramModules {
            is_active: true,
            is_project: texts.is_some(),
            ..ProgramModules::default()
        };
        if let Some(texts) = &texts {
            self.check_module_exports("", program, path, &mut loaded, texts.as_ref())?;
        }

        // This is not recursion, so that a long chain of modules needs no more
        // stack than a short one.
        let mut under_way = vec![Loading {
            name: None,
            directory: String::new(),
            imports: module_imports(program, path),
            at: 0,
            module: None,
        }];

        // Where each module is in `under_way`.
        let mut places: HashMap<String, usize> = HashMap::new();

        loop {
            let loading = under_way.last_mut().expect("the program, at least");
            let Some((source, span)) = loading.imports.get(loading.at).cloned() else {
                let done = under_way.pop().expect("just looked at");
                let (Some(name), Some(module)) = (done.name, done.module) else {
                    // What is left was only on the way to another module, and
                    // doesn't run. Nothing is located by the path of a file any
                    // more.
                    for (_, module) in loaded.waiting.drain() {
                        self.module_sources.remove(&module.path);
                    }
                    return Ok(loaded);
                };
                places.remove(&name);
                self.finish_module(name, &done.directory, module, &mut loaded)?;
                continue;
            };
            loading.at += 1;

            let Some(texts) = &texts else {
                return Err(cannot_import(
                    &source,
                    None,
                    span.as_ref(),
                    format!("{WHICH_PROGRAMS} has modules."),
                ));
            };
            let name = loaded
                .module_of(&source, &loading.directory)
                .expect("the source is a module's");

            self.check_import(
                &source,
                &name,
                &loading.directory,
                span.as_ref(),
                &places,
                &mut loaded,
                texts.as_ref(),
            )?;
            if loaded.exports.contains_key(&name) {
                continue;
            }
            if let Some(&at) = places.get(&name) {
                let names: Vec<String> = under_way[at..]
                    .iter()
                    .filter_map(|l| l.name.as_deref())
                    .chain([name.as_str()])
                    .map(|n| format!("`{}`", path_of(n)))
                    .collect();
                return Err(cannot_import(
                    &source,
                    Some(&name),
                    span.as_ref(),
                    format!(
                        "that makes a cycle of imports, in which {} imports {}.",
                        names[0],
                        names[1..].join(", which imports ")
                    ),
                ));
            }

            self.read_module(&name, &mut loaded, texts.as_ref())
                .map_err(|problem| match problem {
                    NameProblem::Error(error) => error,
                    NameProblem::Unusable(why) | NameProblem::Private(why) => {
                        cannot_import(&source, Some(&name), span.as_ref(), why)
                    }
                })?;
            let module = loaded.waiting.remove(&name).expect("it was just read");
            places.insert(name.clone(), under_way.len());
            under_way.push(Loading {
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
        }
    }

    /// Checks that an import leads to a module, by a name which its importer, in the
    /// directory of the given name, may use. The modules which are being
    /// loaded, the importer among them, are in `under_way`, by whole name.
    #[allow(clippy::too_many_arguments)]
    fn check_import(
        &mut self,
        source: &str,
        name: &str,
        directory: &str,
        span: Option<&Span>,
        under_way: &HashMap<String, usize>,
        loaded: &mut ProgramModules,
        texts: &dyn ModuleTexts,
    ) -> Result<(), EvalError> {
        let (scheme, _) = module_source(source).expect("the source is a module's");
        let base = loaded.base_of(scheme, directory);
        let why = match self.find_module(name, base, loaded, texts) {
            Ok(()) => return Ok(()),
            Err(NameProblem::Error(error)) => return Err(error),
            Err(NameProblem::Unusable(why)) => why,
            // One which is being loaded could only make a cycle.
            Err(NameProblem::Private(why)) if under_way.contains_key(name) => format!("{why}."),
            Err(NameProblem::Private(why)) => {
                let hint = self.private_hint(name, directory, loaded, texts);
                format!("{why}{hint}.")
            }
        };
        Err(cannot_import(source, Some(name), span, why))
    }

    /// Says how a module which is private can be imported from what is in the
    /// directory of the given name, as the end of a sentence without its period, or
    /// gives nothing if it can't be.
    fn private_hint(
        &mut self,
        name: &str,
        directory: &str,
        loaded: &mut ProgramModules,
        texts: &dyn ModuleTexts,
    ) -> String {
        let base = loaded.base_of(MODULE_SCHEME, directory).unwrap_or("");
        let rest = if base.is_empty() {
            Some(name)
        } else {
            name.strip_prefix(base).and_then(|r| r.strip_prefix('.'))
        };
        match rest {
            // If something else on the way isn't well-formed, that isn't to be
            // reported in place of this.
            Some(rest) if self.find_module(name, Some(base), loaded, texts).is_ok() => {
                format!("; from here, use `{MODULE_SCHEME}:{rest}`")
            }
            _ => String::new(),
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
        texts: &dyn ModuleTexts,
    ) -> Result<(), EvalError> {
        let is_file = !name.is_empty() && !loaded.found[name].is_directory;
        for export in &program.module_exports {
            let last = export.name.as_ascii().expect("an identifier");
            let whole = joined(name, last);
            let why = if is_file {
                format!("`{}` {}", path_of(name), loaded.is_file(name))
            } else {
                match self.find_module(&whole, Some(name), loaded, texts) {
                    Ok(()) => continue,
                    Err(NameProblem::Error(error)) => return Err(error),
                    Err(NameProblem::Unusable(why) | NameProblem::Private(why)) => why,
                }
            };
            let span = attach_path(export.span.as_ref(), path)
                .or_else(|| attach_path(program.span.as_ref(), path));
            return Err(load_error(
                span,
                format!("Cannot export the module `{}`: {why}", path_of(&whole)),
            ));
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
    /// name, whose `base` is `None`, begins from what the project exports.
    fn find_module(
        &mut self,
        name: &str,
        base: Option<&str>,
        loaded: &mut ProgramModules,
        texts: &dyn ModuleTexts,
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

            let found = loaded.look_up(texts, at).map_err(NameProblem::Unusable)?;
            let is_module = found.path.is_some();
            if !is_module && is_last {
                // This gives why.
                let why = (found.reader)().err();
                return Err(name_problem(why.expect("there is no module")));
            }
            if !can_see_all {
                let owner = (!outer.is_empty()).then(|| format!("`{}`", path_of(outer)));
                if !is_module {
                    return Err(NameProblem::Private(format!(
                        "{subject} is not a module, so what is in it is private to {}",
                        owner.as_deref().unwrap_or("the project")
                    )));
                }
                self.read_module(outer, loaded, texts)?;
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

    /// Reads and parses a module which has been found, if it has not been, and checks
    /// what can be checked of it by itself: that it names nothing from outside
    /// itself, and that there is each module which it exports.
    fn read_module(
        &mut self,
        name: &str,
        loaded: &mut ProgramModules,
        texts: &dyn ModuleTexts,
    ) -> Result<(), NameProblem> {
        if loaded.module_exports.contains_key(name) {
            return Ok(());
        }
        let found = Rc::clone(&loaded.found[name]);
        let text = (found.reader)().map_err(name_problem)?;
        let path = found.path.as_ref().and_then(FlanString::to_utf8);
        let path = path.expect("a file which was read has a path").to_string();
        let module = self
            .parse_module(path.clone(), text)
            .map_err(NameProblem::Error)?;
        self.check_module_exports(name, &module.program, Some(&path), loaded, texts)
            .map_err(NameProblem::Error)?;
        loaded.waiting.insert(name.to_string(), module);
        Ok(())
    }

    /// Parses a module, or reads it from its AST, and checks that it names nothing
    /// from outside itself but what it imports.
    fn parse_module(
        &mut self,
        file_path: String,
        module: ModuleText,
    ) -> Result<ParsedModule, EvalError> {
        let path = file_path.as_str();
        let ModuleText { text, form } = module;
        // The session keeps the text, to locate an error in. For an AST, there's
        // none, so its locations are by position.
        let text_here = match form {
            ModuleForm::FlanCode => Some(text.as_str()),
            ModuleForm::FlanAst => None,
        };
        let source_entry = self.sources.record(Some(path), text_here, true);
        self.module_sources
            .insert(path.to_string(), Rc::clone(&source_entry));

        let empty = HashMap::new();
        let (program, top_block_depth, check) = match form {
            ModuleForm::FlanCode => {
                let scope = &self.universal_prelude_scope;
                let surface = parse_program(&text, Some(path), ParseMode::Module, scope, &empty)?;
                let lowered = lower_repl_program(&surface, &[]);
                check_core_syntax(
                    &lowered.program,
                    &text,
                    Some(path),
                    CoreCheckOptions::default(),
                    &[],
                )?;
                let check = UnboundCheck::of(&lowered.program, scope, &empty, &empty);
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
        if let Some(unbound) = check.unbound {
            let span = attach_path(unbound.span.as_ref(), Some(path));
            return Err(if self.grants_scope.contains_key(&unbound.name) {
                load_error(
                    span,
                    format!(
                        "Unbound variable: `{}`; a module is granted nothing.",
                        reference_text_of(&unbound.name)
                    ),
                )
            } else {
                EvalError::Parse(unbound.error)
            });
        }

        Ok(ParsedModule {
            path: file_path,
            program,
            top_block_depth,
            source_entry,
            pending_guard: check.mutable_guard,
        })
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
            pending_guard,
        } = module;
        let imports = self.resolve_imports(&program, Some(&path), None, directory, loaded)?;
        if let Some(error) = pending_guard {
            return Err(EvalError::Parse(error));
        }

        let exports: HashSet<FlanStringAtom> = program.exports.iter().cloned().collect();
        with_exports_record(&mut program);
        // It's loaded, so nothing is located by the path of its file any more.
        self.module_sources.remove(&path);
        let source_entry = self.name_to_run(&mut program, &path_of(&name), &source_entry);
        loaded.exports.insert(name.clone(), exports);
        loaded.modules.push(LoadedModule {
            name,
            program,
            top_block_depth,
            source_entry,
            imports,
        });
        Ok(())
    }

    /// Gives a program or a module, once it's loaded, the path which its spans
    /// have as it runs, and gets the source with that path and the same text.
    pub(super) fn name_to_run(
        &mut self,
        program: &mut CoreProgram,
        path: &str,
        source: &SourceEntry,
    ) -> Rc<SourceEntry> {
        program.span.get_or_insert_default().path = Some(path.to_string());
        let entry = self
            .sources
            .record(Some(path), source.text.as_deref(), true);
        self.module_sources
            .insert(path.to_string(), Rc::clone(&entry));
        entry
    }

    /// Evaluates the modules of a program, each after those which it imports from.
    /// The record of each one's exports is then among the root vat's.
    pub(super) fn evaluate_program_modules(
        &mut self,
        loaded: &ProgramModules,
    ) -> Result<(), EvalError> {
        let no_values = HashMap::new();
        let no_top_level = HashMap::new();
        for module in &loaded.modules {
            let imports = self.bound_imports(&module.imports);
            let env = CompileEnv {
                imports: &imports,
                prelude: &self.prelude,
                grants: &no_values,
                top_level: &no_top_level,
                auto_last_value: false,
                last_value: None,
                is_repl: false,
                top_block_depth: module.top_block_depth,
                module_iota_source: None,
                module_exports: None,
                iota_plan: None,
            };
            let code = compile_core_program(&module.program, Rc::clone(&module.source_entry), &env);
            let roots: Vec<RuntimeValue> = imports.into_values().collect();
            let result = Vm::run_root(
                code,
                &mut self.heap,
                &mut self.vats,
                VatId::ROOT,
                false,
                &no_top_level,
                &None,
                &roots,
                None,
                self.interrupt_source.as_ref(),
            );
            match result {
                Ok(run) => {
                    let record = run.value.expect("a record of exports is never void");
                    self.vats
                        .get_mut(VatId::ROOT)
                        .expect("the root vat is always there")
                        .module_records
                        .insert(path_of(&module.name), record);
                }
                Err(error) => {
                    end_all_children_of(&mut self.vats, &mut self.heap, VatId::ROOT);
                    return Err(error);
                }
            }
        }
        Ok(())
    }

    /// Gets the values which a program's or a module's imports are bound to, once
    /// each module that it imports from is evaluated.
    pub(super) fn bound_imports(
        &self,
        imports: &ResolvedImports,
    ) -> HashMap<FlanStringAtom, RuntimeValue> {
        let mut result = imports.values.clone();
        for binding in &imports.from_modules {
            let value = self
                .vats
                .get(VatId::ROOT)
                .and_then(|vat| vat.module_records.get(&path_of(&binding.module)))
                .and_then(|record| lookup_source_binding(record, &binding.key))
                .expect("a module's exports were checked, and none is void");
            result.insert(binding.name.clone(), value);
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::rc::Rc;

    use flan_ast::{ModuleForm, Project};
    use flan_util::FlanString;

    use super::{ModuleFound, ModuleText, ModuleTextError, ModuleTexts, ProjectHost};
    use crate::session::Session;

    /// Texts of modules, by name, which are not in files. A name which others
    /// begin with is a directory's. The names which were asked for are noted.
    #[derive(Clone)]
    struct Texts(HashMap<String, String>, Rc<RefCell<Vec<String>>>);

    impl ModuleTexts for Texts {
        fn find(&self, name: &str) -> Result<ModuleFound, String> {
            self.1.borrow_mut().push(name.to_string());
            let below = format!("{name}.");
            let is_directory = self.0.keys().any(|other| other.starts_with(&below));
            let text = self.0.get(name).cloned();
            if text.is_none() && !is_directory {
                return Err(format!("there is no `({name})`."));
            }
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
                    if text == "unreadable" {
                        let why = "`(unreadable)`: Cannot read: EIO.".to_string();
                        return Err(ModuleTextError::Unavailable(why));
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

    fn run_with(texts: Texts, program: &str) -> String {
        let sink = || Box::new(std::io::sink());
        let mut session = Session::with_streams(sink(), false, None, sink(), false, None);
        session.set_project_host(Rc::new(texts));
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
    fn asks_for_each_name_on_the_way_just_once() {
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
        assert_eq!(*asked.borrow(), ["a", "a.b", "a.b.y", "a.b.x"]);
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
                "p:1:1-27: Cannot import from `project:a.b.c`: the project file does not export the module `a`; from here, use `module:a.b.c`.",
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
