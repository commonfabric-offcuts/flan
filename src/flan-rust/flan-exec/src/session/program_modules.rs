//! A program's own modules (JS `ProgramModules`): those which a program that a
//! host runs from a file imports from, by the schemes `project:` and `this:`,
//! and those which they do, and so on.
//!
//! Every module is found, parsed, and checked before anything is evaluated. Then
//! each is evaluated once, after those which it imports from, and then the
//! program is. Where the texts come from is only known to the host, by the trait
//! [`ModuleTexts`].

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use flan_ast::core_ast::{CoreImport, CoreProgram, is_module_scheme};
use flan_ast::{ModuleForm, Project, reference_text_of};
use flan_fval1::parse_value;
use flan_parse::{
    CoreCheckOptions, ParseError, ParseMode, check_core_syntax, lower_repl_program,
    module_from_value, parse_program,
};
use flan_util::{FlanStringAtom, Span};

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
    /// It cannot be had: there is no such module, or more than one, or its text
    /// cannot be read. This says why, as the end of a sentence, with its period.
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

/// Where the texts of a project's modules come from, which is all that anything
/// here knows of it: files, say, or a bundle. A module is named by its whole name
/// without the scheme, such as `parser.tokenizer`.
pub trait ModuleTexts {
    /// Finds a module's text. An error in the text is located in `path`, by which
    /// every location in the module names it.
    fn find(&self, name: &str, path: &str) -> Result<ModuleText, ModuleTextError>;
}

/// The project of a program.
pub struct ProgramProject {
    /// Where the texts of its modules come from.
    pub texts: Box<dyn ModuleTexts>,
    /// The program's own name in the project, without the scheme, if it has one.
    /// Nothing may import it.
    pub name: Option<String>,
    /// The name in the project of the program's directory, which begins that of
    /// each module which it imports by `this:`: empty for the root of the project;
    /// or if it has none, why, as the end of a sentence.
    pub directory: Result<String, String>,
}

/// A host which runs a program that may declare a project.
pub trait ProjectHost {
    /// Makes the project which the program declares, or gives the message for a
    /// `root` which the host cannot use.
    fn project_of(&self, declared: &Project) -> Result<ProgramProject, String>;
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
    /// The program's own name in its project, if it has one.
    main_name: Option<String>,
    /// The name in the project of the program's directory, if it has one.
    main_directory: Option<String>,
    /// Whether the program may have modules, so that the sources of the schemes
    /// `project:` and `this:` are modules here.
    is_active: bool,
}

impl ProgramModules {
    /// Gets the whole name of the module which a source names, imported by the
    /// program (`importer` is `None`) or a module of the given name. It is `None`
    /// for a source which is not a module's.
    pub(super) fn module_of(&self, source: &str, importer: Option<&str>) -> Option<String> {
        if !self.is_active {
            return None;
        }
        let (scheme, path) = module_source(source)?;
        if scheme == "project" {
            Some(path.to_string())
        } else {
            // It's beside the importer.
            let directory = match importer {
                Some(module) => module.rsplit_once('.').map_or("", |(before, _)| before),
                None => self.main_directory.as_deref()?,
            };
            Some(if directory.is_empty() {
                path.to_string()
            } else {
                format!("{directory}.{path}")
            })
        }
    }

    /// Returns whether a module which is loaded exports a name.
    pub(super) fn has_export(&self, module: &str, key: &FlanStringAtom) -> bool {
        self.exports
            .get(module)
            .is_some_and(|exports| exports.contains(key))
    }
}

/// Splits a source into its scheme and path, if it is of a scheme of a program's
/// own modules.
fn module_source(source: &str) -> Option<(&str, &str)> {
    source
        .split_once(':')
        .filter(|(scheme, _)| is_module_scheme(scheme))
}

/// Gets the path which a module's spans have: its whole name, with the scheme.
fn path_of(name: &str) -> String {
    format!("project:{name}")
}

/// A program or a module whose loading is under way.
struct Loading {
    /// A module's name, or `None` for the program.
    name: Option<String>,
    /// The imports from modules, each with the span which locates it.
    imports: Vec<(String, Option<Span>)>,
    /// How many of those have been taken so far.
    at: usize,
    /// A module's parts, or `None` for the program.
    module: Option<ParsedModule>,
}

/// A module which is parsed, and names nothing from outside itself.
struct ParsedModule {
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
        let Some(host) = self.project_host.clone() else {
            return Ok(ProgramModules::default());
        };

        let project = match &program.project {
            None => None,
            Some(declared) => Some(host.project_of(declared).map_err(|message| {
                // The declaration is what the program's span starts with.
                let start = program.span.as_ref().and_then(|s| s.start);
                let span = start.map(|start| Span {
                    path: program.span.as_ref().and_then(|s| s.path.clone()),
                    start: Some(start),
                    length: None,
                });
                load_error(attach_path(span.as_ref(), path), message)
            })?),
        };

        let mut loaded = ProgramModules {
            main_name: project.as_ref().and_then(|p| p.name.clone()),
            main_directory: project.as_ref().and_then(|p| p.directory.clone().ok()),
            is_active: true,
            ..ProgramModules::default()
        };
        // This is not recursion, so that a long chain of modules needs no more
        // stack than a short one.
        let mut under_way = vec![Loading {
            name: None,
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
                    return Ok(loaded);
                };
                places.remove(&name);
                self.finish_module(name, module, &mut loaded)?;
                continue;
            };
            loading.at += 1;

            let Some(project) = &project else {
                return Err(cannot_import(
                    &source,
                    None,
                    span.as_ref(),
                    "the program declares no project; declare one before its imports, as in `project { root: \".\" }`.",
                ));
            };
            let importer = loading.name.clone();
            let Some(name) = loaded.module_of(&source, importer.as_deref()) else {
                let why = project
                    .directory
                    .as_ref()
                    .expect_err("a directory with a name has modules");
                return Err(cannot_import(
                    &source,
                    None,
                    span.as_ref(),
                    format!("the program's directory has no name in its project, as {why}."),
                ));
            };

            if loaded.main_name.as_ref() == Some(&name) {
                return Err(cannot_import(
                    &source,
                    Some(&name),
                    span.as_ref(),
                    "that is the program itself, and not a module.",
                ));
            }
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

            let module_path = path_of(&name);
            let found = match project.texts.find(&name, &module_path) {
                Ok(found) => found,
                Err(ModuleTextError::Unavailable(why)) => {
                    return Err(cannot_import(&source, Some(&name), span.as_ref(), why));
                }
                Err(ModuleTextError::Malformed(message)) => {
                    return Err(load_error(None, message));
                }
            };

            let module = self.read_module(&module_path, found)?;
            places.insert(name.clone(), under_way.len());
            under_way.push(Loading {
                imports: module_imports(&module.program, Some(&module_path)),
                name: Some(name),
                at: 0,
                module: Some(module),
            });
        }
    }

    /// Parses a module, or reads it from its AST, and checks that it names nothing
    /// from outside itself but what it imports.
    fn read_module(&mut self, path: &str, module: ModuleText) -> Result<ParsedModule, EvalError> {
        let ModuleText { text, form } = module;
        // The session keeps the text, to locate an error in. For an AST, there's
        // none, so its locations are by position.
        let text_here = match form {
            ModuleForm::FlanCode => Some(text.as_str()),
            ModuleForm::FlanAst => None,
        };
        let source_entry = self.sources.record(Some(path), text_here, true);
        self.module_sources.push(Rc::clone(&source_entry));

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
        module: ParsedModule,
        loaded: &mut ProgramModules,
    ) -> Result<(), EvalError> {
        let ParsedModule {
            mut program,
            top_block_depth,
            source_entry,
            pending_guard,
        } = module;
        let path = path_of(&name);
        let imports = self.resolve_imports(&program, Some(&path), None, Some(&name), loaded)?;
        if let Some(error) = pending_guard {
            return Err(EvalError::Parse(error));
        }

        let exports: HashSet<FlanStringAtom> = program.exports.iter().cloned().collect();
        with_exports_record(&mut program);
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
    use std::collections::HashMap;
    use std::rc::Rc;

    use flan_ast::{ModuleForm, Project};

    use super::{ModuleText, ModuleTextError, ModuleTexts, ProgramProject, ProjectHost};
    use crate::session::Session;

    /// Texts of modules which are in no file, by name.
    #[derive(Clone)]
    struct Texts(HashMap<String, String>);

    impl ModuleTexts for Texts {
        fn find(&self, name: &str, _: &str) -> Result<ModuleText, ModuleTextError> {
            if name == "unreadable" {
                let why = "`(unreadable)`: Cannot read: EIO.".to_string();
                return Err(ModuleTextError::Unavailable(why));
            }
            let text = self.0.get(name).cloned();
            let text = text.ok_or(ModuleTextError::Unavailable(format!(
                "there is no `({name})`."
            )))?;
            let form = if text.starts_with('#') {
                ModuleForm::FlanAst
            } else {
                ModuleForm::FlanCode
            };
            Ok(ModuleText { text, form })
        }
    }

    impl ProjectHost for Texts {
        fn project_of(&self, _: &Project) -> Result<ProgramProject, String> {
            Ok(ProgramProject {
                texts: Box::new(self.clone()),
                name: Some("dir.main".to_string()),
                directory: Ok("dir".to_string()),
            })
        }
    }

    /// Runs a program with modules, and gives its value or its error, as text.
    fn run(texts: &[(&str, &str)], program: &str) -> String {
        let texts = texts
            .iter()
            .map(|&(name, text)| (name.to_string(), text.to_string()))
            .collect();
        run_with(Texts(texts), program)
    }

    fn run_with(texts: Texts, program: &str) -> String {
        let sink = || Box::new(std::io::sink());
        let mut session = Session::with_streams(sink(), false, None, sink(), false, None);
        session.set_project_host(Rc::new(texts));
        let source = format!("project {{ root: \".\" }}\n{program}");
        match session.eval(&source, Some("p"), flan_parse::ParseMode::Program) {
            Ok(Some(value)) => session
                .stringify_debug_with_state(&value, flan_fval1::Layout::Compact)
                .expect("a small value"),
            Ok(None) => "void".to_string(),
            Err(e) => session.format_error(&e, Some(&source), Some("p")),
        }
    }

    #[test]
    fn gives_a_program_what_modules_export() {
        let texts = [
            ("a", "import { y } from this:b.c\nexport const x = y + 1"),
            ("b.c", "import { z } from this:d\nexport const y = z"),
            ("b.d", "export const z = 1"),
            (
                "dir.sub",
                "import n from project:a\nexport fn f() => n.x + 1",
            ),
        ];
        assert_eq!(
            run(
                &texts,
                "import { x } from project:a\nimport { f } from this:sub\n=> [x, f()]"
            ),
            "[2,3]"
        );
    }

    #[test]
    fn locates_errors_in_modules() {
        let program = "import { x } from project:a\n=> x";
        for (text, message) in [
            (
                "\n\nexport const x = nope",
                "project:a:3:18-21: Unbound variable: `nope`.",
            ),
            (
                "export const x = [\n]\n[1][@a]",
                "project:a:3:1-7: Index must be an `Int`; got a value of class `Symbol`.",
            ),
            (
                "export const y = 1",
                "p:2:1-27: Cannot import `x` from `project:a`: it has no `x`.",
            ),
            (
                "import { z } from project:unreadable\nexport const x = z",
                "project:a:1:1-36: Cannot import from `project:unreadable`: `(unreadable)`: Cannot read: EIO.",
            ),
            (
                "import { x: z } from project:a\nexport const x = z",
                "project:a:1:1-30: Cannot import from `project:a`: that makes a cycle of imports, in which `project:a` imports `project:a`.",
            ),
        ] {
            assert_eq!(run(&[("a", text)], program), message, "{text}");
        }
    }

    #[test]
    fn loads_a_long_chain_of_modules() {
        let count = 3000;
        let mut texts: HashMap<String, String> = (0..count)
            .map(|i| {
                let next = i + 1;
                let text = format!("import {{ x: y }} from project:m{next}\nexport const x = y");
                (format!("m{i}"), text)
            })
            .collect();
        texts.insert(format!("m{count}"), "export const x = 5".to_string());
        assert_eq!(
            run_with(Texts(texts), "import { x } from project:m0\n=> x"),
            "5"
        );
    }
}
