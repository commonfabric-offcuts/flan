//! [`VatCode`], the code of a vat which another vat made (JS `VatLoader`): its program,
//! which it may not have yet, and modules, each added as an AST.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;
use std::sync::Arc;

use flan_ast::core_ast::{AstError, CoreProgram};
use flan_ast::{NotInProject, PROJECT_FILE_MODULE_NAME, is_project_file, reference_text_of};
use flan_data_model::{FabricRecord, FabricSymbol, Problem, RuntimeError, Value};
use flan_parse::{
    BindingError, BindingInfo, BindingKind, ParseError, ScopeBindings, VatProgram,
    check_core_bindings, check_no_project, check_vat_program, core_binding_problems,
    module_from_value, path_of_program_value, program_from_value, program_from_value_at,
    vat_program_of,
};
use flan_util::{FlanString, FlanStringAtom, FlanStringAtomBuf};
use num_bigint::BigInt;

use crate::compile::{CodeUnit, CompileEnv, IotaPlan, compile_core_program};
use crate::formats::parse_other_file;
use crate::methods::{arg_wrong_class, check_allowed_keywords, check_positional_count};
use crate::problem_err;
use crate::program_modules::{
    LoadedModule, ModuleImports, ModuleLoader, ModuleNeed, NameKind, NeedKind, ProgramModules,
    ProgramToLoad, not_addable, path_of,
};
use crate::runtime_value::RuntimeValue;
use crate::session::{EvalError, attach_path};
use crate::source::SourceEntry;
use crate::source_texts::SourceTexts;
use crate::stand_ins::program_from_objects;
use crate::system_modules::ModuleLibrary;

/// The program of a vat, with all that it needs, ready for the vat's initialization. It's
/// compiled only then, since compiling takes the values of what a program imports.
pub(crate) struct ReadyProgram {
    pub(crate) vat_prog: VatProgram,
    /// The path of the program's own span, if it has one.
    pub(crate) path: Option<FlanStringAtom>,
    /// The values of its imports, but for those from modules.
    pub(crate) imports: HashMap<FlanStringAtom, RuntimeValue>,
    /// Whether `imports` has them yet.
    pub(crate) is_bound: bool,
    pub(crate) from_modules: ModuleImports,
}

/// A program which is being added.
struct AddedProgram {
    program: CoreProgram,
    /// The path of each location in it, until it's loaded.
    path: Option<FlanStringAtom>,
    guards: Vec<ParseError>,
    /// Whether it's a project's, as any is which can have modules of its own.
    is_project: bool,
}

/// The code of a vat, and what its program is bound to.
pub(crate) struct VatCode {
    modules: ProgramModules,
    /// The names which the program is granted.
    granted: ScopeBindings,
    /// What the vat is granted, as its own values, until it's initialized.
    grants: HashMap<FlanStringAtom, RuntimeValue>,
    prelude: HashMap<FlanStringAtom, RuntimeValue>,
    adding: Option<AddedProgram>,
    program: Option<ReadyProgram>,
    /// The whole names of the modules being evaluated.
    evaluating: HashSet<String>,
    /// The whole names of the modules whose evaluation failed. There is never anything to
    /// be had of those.
    failed: HashSet<String>,
}

impl VatCode {
    /// Creates that of a vat which has no program yet.
    pub(crate) fn new(
        grants: HashMap<FlanStringAtom, RuntimeValue>,
        prelude: HashMap<FlanStringAtom, RuntimeValue>,
    ) -> Self {
        let kind = BindingKind::Grant;
        let granted = grants.keys().map(|k| (k.clone(), BindingInfo { kind }));
        Self {
            modules: ProgramModules::for_vat(),
            granted: granted.collect(),
            grants,
            prelude,
            adding: None,
            program: None,
            evaluating: HashSet::new(),
            failed: HashSet::new(),
        }
    }

    /// Sets the program to one which imports from no modules, with the values of what it
    /// imports.
    pub(crate) fn set_program(
        &mut self,
        vat_prog: VatProgram,
        path: Option<FlanStringAtom>,
        imports: HashMap<FlanStringAtom, RuntimeValue>,
    ) {
        self.modules.set_plain_program();
        self.program = Some(ReadyProgram {
            vat_prog,
            path,
            imports,
            is_bound: true,
            from_modules: ModuleImports::default(),
        });
    }

    /// Returns the values which it has, for the collector, but for those which the program
    /// imports. The vat's system modules, which are its own as long as it lives, have those,
    /// or they're built in.
    pub(crate) fn values(&self) -> impl Iterator<Item = &RuntimeValue> {
        let bound = [&self.grants, &self.prelude];
        bound.into_iter().flat_map(HashMap::values)
    }

    /// Gets what is needed next, as the loader's methods return it.
    pub(crate) fn need_next(&self) -> Option<RuntimeValue> {
        self.modules.need().map(record_of)
    }

    /// Gets the universal prelude's values, which a module has too.
    pub(crate) fn prelude(&self) -> &HashMap<FlanStringAtom, RuntimeValue> {
        &self.prelude
    }

    /// Takes the program, for the vat's initialization. It's an error if that, or
    /// something which it needs, isn't there.
    pub(crate) fn take_program(&mut self) -> Result<ReadyProgram, RuntimeError> {
        self.program.take().ok_or_else(|| {
            let need = self.modules.need().filter(|_| self.adding.is_some());
            code_needed(need)
        })
    }

    /// Checks that there is a module which is loaded, whose exports can be had by its name,
    /// from outside the vat's program, and that it can be evaluated, if it isn't yet.
    pub(crate) fn check_has_exports(
        &mut self,
        library: &ModuleLibrary,
        name: &FlanStringAtom,
        allows_private: bool,
        is_evaluated: impl Fn(&str) -> bool,
    ) -> Result<(), EvalError> {
        // A name which isn't ASCII is no module's.
        let Some(text) = name.as_ascii() else {
            let mut source = FlanStringAtomBuf::from("project:");
            source.push_string(name);
            let problem = Problem::ImportNoModule {
                source: source.into_atom(),
                module: Some(name.clone()),
                why: FlanStringAtom::from("that is not the name of a module."),
                span: None,
            };
            return Err(EvalError::Runtime(problem_err(problem)));
        };
        let mut loader = ModuleLoader {
            library,
            prelude: &ScopeBindings::new(),
            granted: &self.granted,
            texts: &mut SourceTexts::default(),
            on_problem: &mut None,
        };
        let need = loader.need_for_exports(text, allows_private, &mut self.modules);
        let need = need.map_err(unlocated)?;
        if need.is_some() {
            return Err(EvalError::Runtime(code_needed(need.as_ref())));
        }

        let mut names = vec![text];
        let mut seen: HashSet<&str> = HashSet::from([text]);
        let mut at = 0;
        while let Some(&name) = names.get(at) {
            at += 1;
            if is_evaluated(name) {
                continue;
            }
            self.check_ready(name)?;
            let uses = self.modules.uses_of(name).iter().map(String::as_str);
            names.extend(uses.filter(|&used| seen.insert(used)));
        }
        Ok(())
    }

    /// Checks that a module's evaluation hasn't failed, and isn't under way.
    pub(crate) fn check_ready(&self, name: &str) -> Result<(), EvalError> {
        if self.failed.contains(name) || self.evaluating.contains(name) {
            let name = FlanStringAtom::from(name);
            return Err(EvalError::Runtime(problem_err(Problem::ModuleNotReady {
                name,
            })));
        }
        Ok(())
    }

    /// Gets the whole names of what a module which isn't evaluated yet imports from.
    pub(crate) fn uses_of(&self, name: &str) -> Vec<String> {
        self.modules.uses_of(name).to_vec()
    }

    /// Takes a module, whose evaluation begins.
    pub(crate) fn begin_module(&mut self, name: &str) -> LoadedModule {
        self.evaluating.insert(name.to_string());
        self.modules.take_module(name)
    }

    /// Notes that the evaluation of a module ended, and whether it failed.
    pub(crate) fn end_module(&mut self, name: &str, has_failed: bool) {
        self.evaluating.remove(name);
        if has_failed {
            self.failed.insert(name.to_string());
        }
    }

    /// Compiles the program, desugared, so that evaluating it gives the vat's init
    /// function. It's granted nothing after that.
    pub(crate) fn compile(&mut self, program: ReadyProgram) -> Rc<CodeUnit> {
        let grants = std::mem::take(&mut self.grants);
        let plan = IotaPlan::for_desugaring(&program.vat_prog);
        let env = CompileEnv {
            imports: &program.imports,
            prelude: &self.prelude,
            grants: &grants,
            top_level: &HashMap::new(),
            auto_last_value: false,
            last_value: None,
            is_repl: false,
            top_block_depth: 0,
            module_iota_source: None,
            module_exports: None,
            iota_plan: Some(&plan),
        };
        let source = SourceEntry {
            path: program.path,
            text: None,
        };
        compile_core_program(&program.vat_prog.program, Arc::new(source), &env)
    }

    /// Calls a method of the vat's `Loader`, whose count of arguments and whose keywords
    /// are checked. Gives what's needed next.
    pub(crate) fn call_loader(
        &mut self,
        library: &ModuleLibrary,
        name: &FlanStringAtom,
        args: &[RuntimeValue],
        keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
        is_for_files: bool,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        match name.as_ascii() {
            Some("addProgram") if is_for_files => {
                // `string_option()` takes no empty one, which a file's path can be.
                let key = FlanStringAtom::from("path");
                let path = match keywords.get(&key) {
                    Some(RuntimeValue::Data(Value::String(path))) => path,
                    _ => unreachable!("`sys:vatFiles` gives it"),
                };
                if is_project_file(&text_of(path)) {
                    self.add_program(library, name, &args[0], Some(path.to_atom()))?;
                } else {
                    self.add_lone_program(library, name, &args[0], path)?;
                }
            }
            Some("addProgram") => {
                let path = string_option(keywords, "path")?;
                self.add_program(library, name, &args[0], path)?;
            }
            Some("addModule") => {
                let module_name = string_arg(name, 1, &args[0])?;
                let path = string_option(keywords, "path")?;
                let is_public = scope_option(keywords)? == "public";
                self.add_module(library, name, &module_name, &args[1], path, is_public)?;
            }
            Some("addName") => {
                let whole = string_arg(name, 1, &args[0])?;
                let kind = kind_arg(name, 2, &args[1])?;
                let kind = NameKind {
                    is_directory: kind != "file",
                    is_module: kind != "plainDirectory",
                    path: string_option(keywords, "path")?,
                    why_not: string_option(keywords, "why")?,
                };
                self.check_addable(&whole, NeedKind::Kind)?;
                self.adding(library, |loader, program, modules| {
                    loader.add_name(program, &text_of(&whole), kind, modules)
                })?;
            }
            Some("fail") => {
                let whole = string_arg(name, 1, &args[0])?;
                let why = string_arg(name, 2, &args[1])?;
                if why.is_empty() {
                    return Err(EvalError::Runtime(problem_err(Problem::ArgWrongValue {
                        callee: FlanStringAtom::from("method"),
                        name: name.clone(),
                        index: BigInt::from(2),
                        expected: FlanStringAtom::from(NOT_EMPTY),
                        actual: FlanStringAtom::from(EMPTY),
                    })));
                }
                let need = self.modules.need();
                if need.is_none_or(|need| whole.as_ascii() != Some(&need.name)) {
                    let why = need.map_or("nothing needs it.".to_string(), |need| {
                        format!("`{}` is needed first.", need.name)
                    });
                    return Err(not_addable(whole, why));
                }
                self.adding(library, |loader, program, modules| {
                    loader.fail(program, why, modules)
                })?;
            }
            _ => unreachable!("the caller checked the name"),
        }
        Ok(self.need_next())
    }

    fn add_program(
        &mut self,
        library: &ModuleLibrary,
        method: &FlanStringAtom,
        value: &RuntimeValue,
        path: Option<FlanStringAtom>,
    ) -> Result<(), EvalError> {
        // The names which a program exports are there from the start of its addition.
        if self.modules.has_program() && self.adding.is_none() {
            let problem = Problem::ProgramAlreadyAdded {};
            return Err(EvalError::Runtime(problem_err(problem)));
        } else if let need @ Some(_) = self.modules.need() {
            return Err(EvalError::Runtime(code_needed(need)));
        }
        let program = read_program(value, path, program_from_value_at)
            .map_err(|error| arg_not_program(method, 1, error))?;
        let path = program.span.as_ref().and_then(|span| span.path.clone());
        self.begin_program(library, method, program, path, true)
    }

    /// Adds the program of a file which is no project's, given as its text or as an AST. It
    /// can have no modules of its own, so nothing is needed. Any location in an AST has the
    /// path which that has.
    fn add_lone_program(
        &mut self,
        library: &ModuleLibrary,
        method: &FlanStringAtom,
        value: &RuntimeValue,
        path: &FlanString,
    ) -> Result<(), EvalError> {
        let program = if let RuntimeValue::Data(Value::String(text)) = value {
            parse_other_file(text, path)?
        } else {
            read_program(value, None, |value, _| program_from_value(value))
                .and_then(|program| check_no_project(program, NotInProject::OtherFile))
                .map_err(|error| arg_not_program(method, 1, error))?
        };
        // A location with no path has the file's. What has no location gets none by that.
        let own_path = program.span.as_ref().and_then(|span| span.path.clone());
        let path = own_path.unwrap_or_else(|| path.to_atom());
        self.modules.set_is_project(false);
        let result = self.begin_program(library, method, program, Some(path), false);
        self.modules.set_is_project(true);
        if result.is_ok() {
            self.modules.set_plain_program();
        }
        result
    }

    /// Begins to add a program, once it's read. A location in it which has no path has the
    /// one given.
    fn begin_program(
        &mut self,
        library: &ModuleLibrary,
        method: &FlanStringAtom,
        program: CoreProgram,
        path: Option<FlanStringAtom>,
        is_project: bool,
    ) -> Result<(), EvalError> {
        check_vat_program(&program).map_err(|error| arg_not_program(method, 1, error))?;

        let empty = ScopeBindings::new();
        if let Err(BindingError::UnboundVariable { name, span }) =
            check_core_bindings(&program, &empty, &self.granted, &empty)
        {
            let reference = FlanStringAtom::from(reference_text_of(&name));
            let span = attach_path(span.as_ref(), path.as_ref());
            let problem = Problem::UnboundVariable { reference, span };
            return Err(EvalError::Runtime(problem_err(problem)));
        }
        let mut problems = core_binding_problems(&program, &empty, &self.granted, &empty);
        for problem in &mut problems {
            let (BindingError::MutableGuard { span, .. }
            | BindingError::UnboundVariable { span, .. }) = problem;
            *span = attach_path(span.as_ref(), path.as_ref());
        }
        self.adding = Some(AddedProgram {
            path,
            guards: problems.into_iter().map(ParseError::from).collect(),
            program,
            is_project,
        });
        self.adding(library, |loader, program, modules| {
            loader.begin_program(program.expect("just set"), modules)
        })
    }

    fn add_module(
        &mut self,
        library: &ModuleLibrary,
        method: &FlanStringAtom,
        name: &FlanStringAtom,
        value: &RuntimeValue,
        path: Option<FlanStringAtom>,
        is_public: bool,
    ) -> Result<(), EvalError> {
        self.check_addable(name, NeedKind::Module)?;
        let module = read_program(value, path.clone(), module_from_value).map_err(|error| {
            // What's wrong with what was given ends the addition.
            self.abandon();
            arg_not_program(method, 2, error)
        })?;
        if !self.modules.has_same_exports(&text_of(name), &module) {
            let why = "it does not export the same modules as before.".to_string();
            return Err(not_addable(name.clone(), why));
        }
        self.adding(library, |loader, program, modules| {
            loader.add_module(program, &text_of(name), module, path, is_public, modules)
        })
    }

    /// Checks that something can be given by a name now.
    fn check_addable(&self, name: &FlanStringAtom, what: NeedKind) -> Result<(), EvalError> {
        // A name which isn't ASCII is no module's.
        let text = name.as_ascii().unwrap_or("?");
        match self.modules.why_not_addable(text, what) {
            Some(why) => Err(not_addable(name.clone(), why)),
            None => Ok(()),
        }
    }

    /// Adds something, by a call of the loader. An error ends the addition, and is one of
    /// the call: where it is in the code is only a fact of its problem.
    fn adding(
        &mut self,
        library: &ModuleLibrary,
        add: impl FnOnce(
            &mut ModuleLoader<'_>,
            Option<&ProgramToLoad<'_>>,
            &mut ProgramModules,
        ) -> Result<(), EvalError>,
    ) -> Result<(), EvalError> {
        let mut loader = ModuleLoader {
            library,
            prelude: &ScopeBindings::new(),
            granted: &self.granted,
            texts: &mut SourceTexts::default(),
            on_problem: &mut None,
        };
        let program = self.adding.as_ref().map(|adding| ProgramToLoad {
            program: &adding.program,
            path: adding.path.as_ref(),
            guards: Some(&adding.guards),
        });
        if let Err(error) = add(&mut loader, program.as_ref(), &mut self.modules) {
            self.abandon();
            return Err(unlocated(error));
        }
        if self.modules.need().is_none() {
            self.modules.drop_unloaded();
        }
        if self.modules.need().is_none()
            && let Some(added) = self.adding.take()
        {
            let mut program = added.program;
            let path = if added.is_project {
                // As it runs, its locations have its name in place of a path.
                let path = Some(path_of(PROJECT_FILE_MODULE_NAME).into());
                program.span.get_or_insert_default().path.clone_from(&path);
                path
            } else {
                added.path
            };
            let from_modules = self.modules.take_program_imports();
            self.program = Some(ReadyProgram {
                vat_prog: vat_program_of(program).expect("it was checked"),
                path,
                imports: HashMap::new(),
                is_bound: false,
                from_modules: from_modules.expect("the program is loaded"),
            });
        }
        Ok(())
    }

    /// Ends the addition under way.
    fn abandon(&mut self) {
        self.modules.abandon();
        self.modules.drop_unloaded();
        self.adding = None;
    }
}

const NOT_EMPTY: &str = "a `String` which is not empty";
const EMPTY: &str = "`\"\"`";

/// Checks the count of the arguments, and the keywords, of a call of a `Loader`'s method.
pub(crate) fn check_loader_call(
    name: &FlanStringAtom,
    args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
) -> Result<(), RuntimeError> {
    let (count, allowed): (usize, &[&str]) = match name.as_ascii() {
        Some("addProgram") => (1, &["path"]),
        Some("addModule") => (2, &["path", "scope"]),
        Some("addName") => (2, &["path", "why"]),
        Some("exportsOf") => (1, &["allowPrivate"]),
        Some("get needNext") => (0, &[]),
        _ => (2, &[]),
    };
    check_positional_count(name, count, Some(count), args.len())?;
    check_allowed_keywords(name, keywords, allowed)
}

/// Makes an error of a vat's code one of the call which found it: where it is in the code is
/// only a fact of its problem.
fn unlocated(error: EvalError) -> EvalError {
    match error {
        EvalError::Runtime(error) | EvalError::Parse(ParseError::Runtime(error)) => {
            EvalError::Runtime(error.with_replaced_span(None))
        }
        error => error,
    }
}

/// Makes the error of code which isn't there: what's needed, or if that isn't given, the
/// program.
fn code_needed(need: Option<&ModuleNeed>) -> RuntimeError {
    problem_err(Problem::CodeNeeded {
        name: need.map(|need| FlanStringAtom::from(need.name.as_str())),
        what: need.map(|need| FlanStringAtom::from(need.what.name())),
    })
}

/// Reads a program or a module from a value, with the one path for every location in it:
/// the given one, or else that of the AST's own span.
fn read_program(
    value: &RuntimeValue,
    path: Option<FlanStringAtom>,
    read: impl FnOnce(&Value, Option<&FlanStringAtom>) -> Result<CoreProgram, AstError>,
) -> Result<CoreProgram, AstError> {
    let RuntimeValue::Data(value) = value else {
        return program_from_objects(value);
    };
    let path = path.or_else(|| path_of_program_value(value));
    read(value, path.as_ref())
}

/// Makes the error of an argument which isn't a program's AST, or a module's.
fn arg_not_program(method: &FlanStringAtom, index: usize, error: AstError) -> EvalError {
    EvalError::Runtime(problem_err(Problem::ArgNotWellFormed {
        callee: FlanStringAtom::from("method"),
        name: method.clone(),
        index: BigInt::from(index),
        expected: FlanStringAtom::from("a `Program`"),
        why: FlanStringAtom::from(error.message),
    }))
}

/// Gets a string as text for a message.
fn text_of(string: &FlanString) -> String {
    string.to_string_lossy().into_owned()
}

/// Makes the record of what is needed.
fn record_of(need: &ModuleNeed) -> RuntimeValue {
    let what = FlanStringAtom::from(need.what.name());
    let what = FabricSymbol::new(what).expect("it fits a symbol");
    let name = FlanString::from(need.name.as_str());
    let map = BTreeMap::from([
        (FlanStringAtom::from("name"), Value::String(name)),
        (FlanStringAtom::from("what"), Value::Symbol(what)),
    ]);
    let record = FabricRecord::from_map(map).expect("the keys fit symbols");
    RuntimeValue::Data(Value::Record(record))
}

/// Gets what an `exportsOf()` is given: the module's name, and whether it may be private.
pub(crate) fn exports_args(
    method: &FlanStringAtom,
    args: &[RuntimeValue],
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
) -> Result<(FlanStringAtom, bool), EvalError> {
    let name = string_arg(method, 1, &args[0])?;
    let key = FlanStringAtom::from("allowPrivate");
    match keywords.get(&key) {
        None => Ok((name, false)),
        Some(RuntimeValue::Data(Value::Boolean(allows))) => Ok((name, *allows)),
        Some(other) => Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
            subject: FlanStringAtom::from("keyword"),
            key,
            expected: vec![FlanStringAtom::from("Boolean")],
            class_name: FlanStringAtom::from(other.class_name().as_ref()),
        }))),
    }
}

/// Gets the string which an argument is.
fn string_arg(
    method: &FlanStringAtom,
    index: usize,
    value: &RuntimeValue,
) -> Result<FlanStringAtom, EvalError> {
    match value {
        RuntimeValue::Data(Value::String(text)) => Ok(text.clone().into()),
        other => Err(EvalError::Runtime(arg_wrong_class(
            method,
            index,
            &["String"],
            other.class_name().as_ref(),
        ))),
    }
}

/// Gets the kind of thing there is of a name, which an argument is.
fn kind_arg(
    method: &FlanStringAtom,
    index: usize,
    value: &RuntimeValue,
) -> Result<&'static str, EvalError> {
    let RuntimeValue::Data(Value::Symbol(symbol)) = value else {
        return Err(EvalError::Runtime(arg_wrong_class(
            method,
            index,
            &["Symbol"],
            value.class_name().as_ref(),
        )));
    };
    let kinds = ["file", "directory", "plainDirectory"];
    let given = symbol.as_atom();
    let kind = kinds
        .into_iter()
        .find(|kind| given.as_ascii() == Some(kind));
    kind.ok_or_else(|| {
        EvalError::Runtime(problem_err(Problem::ArgWrongValue {
            callee: FlanStringAtom::from("method"),
            name: method.clone(),
            index: BigInt::from(index),
            expected: FlanStringAtom::from("`@file`, `@directory`, or `@plainDirectory`"),
            actual: quoted_symbol(given),
        }))
    })
}

/// Gets the scope of a module which is given: `public`, or `module`, which is the default.
fn scope_option(
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
) -> Result<&'static str, EvalError> {
    let key = FlanStringAtom::from("scope");
    let subject = FlanStringAtom::from("keyword");
    let given = match keywords.get(&key) {
        None => return Ok("module"),
        Some(RuntimeValue::Data(Value::Symbol(symbol))) => symbol.as_atom(),
        Some(other) => {
            return Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
                subject,
                key,
                expected: vec![FlanStringAtom::from("Symbol")],
                class_name: FlanStringAtom::from(other.class_name().as_ref()),
            })));
        }
    };
    let mut scopes = ["public", "module"].into_iter();
    let scope = scopes.find(|scope| given.as_ascii() == Some(scope));
    scope.ok_or_else(|| {
        EvalError::Runtime(problem_err(Problem::OptionWrongValue {
            subject,
            key,
            expected: FlanStringAtom::from("`@public` or `@module`"),
            actual: quoted_symbol(given),
        }))
    })
}

/// Shows a symbol as a message quotes it.
fn quoted_symbol(symbol: &FlanStringAtom) -> FlanStringAtom {
    let mut result = FlanStringAtomBuf::from("`@");
    result.push_string(symbol);
    result.push_str("`");
    result.into_atom()
}

/// Gets the string which a keyword argument is, if there is one. It must not be empty.
fn string_option(
    keywords: &BTreeMap<FlanStringAtom, RuntimeValue>,
    key: &str,
) -> Result<Option<FlanStringAtom>, EvalError> {
    let key = FlanStringAtom::from(key);
    let subject = FlanStringAtom::from("keyword");
    match keywords.get(&key) {
        None => Ok(None),
        Some(RuntimeValue::Data(Value::String(text))) if !text.is_empty() => {
            Ok(Some(text.to_atom()))
        }
        Some(RuntimeValue::Data(Value::String(_))) => {
            Err(EvalError::Runtime(problem_err(Problem::OptionWrongValue {
                subject,
                key,
                expected: FlanStringAtom::from(NOT_EMPTY),
                actual: FlanStringAtom::from(EMPTY),
            })))
        }
        Some(other) => Err(EvalError::Runtime(problem_err(Problem::OptionWrongClass {
            subject,
            key,
            expected: vec![FlanStringAtom::from("String")],
            class_name: FlanStringAtom::from(other.class_name().as_ref()),
        }))),
    }
}
