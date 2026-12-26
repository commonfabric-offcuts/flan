//! Persistent Flan evaluation [`Session`], [`HostGrants`], and [`EvalError`].

use std::collections::{BTreeMap, HashMap};
use std::fmt;
#[cfg(test)]
use std::io::Write;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use flan_ast::ImportDecl;
use flan_ast::core_ast::{
    AstError, CoreBlockDef, CoreBlockStmt, CoreCheckGuard, CoreClass, CoreExpr, CoreFunction,
    CoreProgram, CoreVarDef, core_program_to_value,
};
use flan_data_model::{FabricArray, FabricRecord, Problem, RuntimeError, Value};
use flan_fval1::{FormatMode, Layout, OutputSink, TextSink, parse_value};
use flan_parse::{
    BindingInfo, BindingKind, COMMAND_LINE_PRELUDE_NAMESPACES, CoreCheckOptions, ParseError,
    ParseMode, ScopeBindings, check_core_program, check_core_unbound, command_line_prelude_imports,
    declares_main, lower_program, lower_repl_program, parse_program, program_from_value,
    reference_text_of,
};
use flan_util::{FlanStringAtom, SOURCE_STDIN, Span, name_text_of_atom, visible_of};

use crate::builtins::{builtin_core_record, is_known_core_source, lookup_source_binding};
use crate::compile::{CompileEnv, TopLevelEntry, TopLevelSlot, compile_core_program};
use crate::heap::{CheckpointLog, SessionHeap};
use crate::problem_err;
#[cfg(test)]
use crate::runtime_value::IoStreamWriter;
use crate::runtime_value::{
    BuiltinClass, ClassObject, DebuggerHandle, ErrorObject, HostFnCallback, HostFnHandle,
    OutputStreamHandle, RuntimeRecordObject, RuntimeValue, StreamWriter, TerminalFacility,
    TerminalHandle, project_problem_pickle, stringify_runtime_debug,
    write_runtime_value_with_indent_step_and_state,
};
use crate::source::{SourceEntry, SourceStore};
use crate::streams::{ByteSource, FileOpener, FileSystemHandle, InputStreamHandle};
#[cfg(test)]
use crate::streams::{EmptyByteSource, NoFileOpener};
use crate::system_iotas;
use crate::system_modules;
use crate::vat_crossing::{
    VatMakeStep, advance_vat_make, begin_vat_make, end_all_children_of, end_vat_tree,
    finish_vat_make_init,
};
use crate::vats::{VatEnding, VatId, VatTable, VatsHandle};
use crate::vm::{LocalSlot, Vm};

/// Command-line prelude namespace names (`CommandLinePrelude.NAMESPACES`).
const CLI_PRELUDE_NAMESPACES: &[&str] = &["base", "dataFormats", "errors", "implementation", "tty"];

/// Cooperative interrupt source polled during [`Session::eval`] so the host
/// (such as an interactive session's `SIGINT` handler) can stop long-running
/// evaluation cleanly.
#[derive(Clone, Debug)]
pub enum InterruptSource {
    /// Static atomic flag (suited to async-signal-safe POSIX signal handlers).
    Static(&'static AtomicBool),
    /// Shared heap atomic flag (suited to tests and embedders).
    Shared(Arc<AtomicBool>),
}

impl InterruptSource {
    /// Returns `true` if an interrupt has been signaled.
    #[inline]
    pub fn is_set(&self) -> bool {
        match self {
            Self::Static(flag) => flag.load(Ordering::Relaxed),
            Self::Shared(flag) => flag.load(Ordering::Relaxed),
        }
    }
}

/// Returns `true` if `source` starts with FVAL1 whitespace followed by the
/// `fval1:` format prefix, matching `FlanRunner`'s `/^[ \t\n\r]*fval1:/`.
pub fn is_fval1_ast_source(source: &str) -> bool {
    source
        .trim_start_matches([' ', '\t', '\n', '\r'])
        .starts_with("fval1:")
}

/// Outcome of running an embedded system Flan program (such as `fviMain`) via
/// [`Session::run_system_program`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum SystemProgramOutcome {
    /// `face.run()` returned normally (exit status `0`).
    Returned,
    /// The system program exited via `intrinsics.exit.break(status)`.
    Exited(u8),
    /// A write to `stdout` or `stderr` hit `EPIPE` (`ReaderGone`); end-of-run
    /// cleanup was skipped and the host should exit immediately with `141`.
    ReaderGone,
    /// An error ended the system program's vat or escaped `face.run()` without
    /// the program catching it (for `VatEnded`, unwrapped to the cause).
    Error {
        /// `true` when the message already begins with its location (a syntax /
        /// `NotWellFormed` error) and must not receive a `subject:` prefix.
        is_located: bool,
        /// Rendered error message without any location in system Flan.
        message: String,
    },
}

/// Error returned while preparing or evaluating a Flan program.
#[derive(Clone, Debug)]
pub enum EvalError {
    /// Parsing or static scope-checking error.
    Parse(ParseError),
    /// Invalid Flan AST structure or static rule violation when reading from FVAL1.
    Ast {
        /// Display path of the FVAL1 input, if known.
        path: Option<String>,
        /// Underlying `FlanAstError`.
        error: AstError,
    },
    /// Runtime error raised during evaluation.
    Runtime(RuntimeError),
    /// Uncaught `Error` whose problem is a runtime pickle carrying
    /// identity-bearing objects (formatted via compact debug form).
    Thrown(Arc<ErrorObject>),
    /// The reader of `stdout` or `stderr` went away (`EPIPE`): ends the run
    /// quietly with exit status 141, bypassing `catch` and `finally`.
    ReaderGone,
    /// Evaluation was interrupted by the host (for example, `Ctrl-C` in an
    /// interactive session): ends the run and restores the REPL checkpoint,
    /// bypassing `catch` and `finally`.
    Interrupted,
    /// The program called `intrinsics.exit.break([status])`, ending the run
    /// at once with the given exit status `0..=255`, bypassing `catch` and
    /// `finally`.
    Exit(u8),
    /// A recognized built-in method or feature outside the currently
    /// implemented subset.
    Unsupported(String),
}

impl EvalError {
    /// Formats the error with its source location resolved against `text`.
    pub fn format_with_source(&self, text: Option<&str>, default_path: Option<&str>) -> String {
        match self {
            Self::Parse(e) => e.format_with_source(text, default_path),
            Self::Ast { path, error } => match path.as_deref().or(default_path) {
                Some(p) => format!("{}: {}", visible_of(p), error.message),
                None => error.message.clone(),
            },
            Self::Runtime(e) => flan_fval1::format_runtime_error(e, text, default_path),
            Self::Thrown(e) => e.format_uncaught(text, default_path),
            Self::Interrupted => "Interrupted.".to_string(),
            Self::ReaderGone | Self::Exit(_) => String::new(),
            Self::Unsupported(msg) => msg.clone(),
        }
    }

    /// Returns whether this error ends the run.
    pub fn ends_run(&self) -> bool {
        match self {
            Self::Parse(e) => e.ends_run(),
            Self::Ast { .. } => false,
            Self::Runtime(e) => e.ends_run(),
            Self::ReaderGone | Self::Interrupted => true,
            Self::Thrown(_) | Self::Exit(_) | Self::Unsupported(_) => false,
        }
    }
}

impl fmt::Display for EvalError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Parse(e) => fmt::Display::fmt(e, f),
            Self::Ast { path, error } => match path.as_deref() {
                Some(p) => write!(f, "{}: {}", visible_of(p), error.message),
                None => f.write_str(&error.message),
            },
            Self::Runtime(e) => f.write_str(&flan_fval1::format_runtime_error(e, None, None)),
            Self::Thrown(e) => f.write_str(&e.format_uncaught(None, None)),
            Self::Interrupted => f.write_str("Interrupted."),
            Self::ReaderGone | Self::Exit(_) => Ok(()),
            Self::Unsupported(msg) => f.write_str(msg),
        }
    }
}

impl std::error::Error for EvalError {}

impl From<ParseError> for EvalError {
    fn from(e: ParseError) -> Self {
        Self::Parse(e)
    }
}

impl From<RuntimeError> for EvalError {
    fn from(e: RuntimeError) -> Self {
        Self::Runtime(e)
    }
}

/// Host grants supplied to a [`Session`].
pub struct HostGrants {
    /// Byte source backing the `stdin` grant.
    pub stdin_source: Box<dyn ByteSource>,
    /// Whether `stdin` reads from a terminal.
    pub stdin_is_tty: bool,
    /// Whether `stdin` starts already closed (e.g. `flan -`).
    pub stdin_closed: bool,
    /// Host file-opening capability backing the `fileSystem` grant.
    pub file_opener: Arc<dyn FileOpener>,
    /// Writer backing the `stdout` grant.
    pub stdout_writer: Box<dyn StreamWriter>,
    /// Whether `stdout` targets a terminal.
    pub stdout_is_tty: bool,
    /// Optional terminal column width for `stdout`.
    pub stdout_cols: Option<usize>,
    /// Writer backing the `stderr` grant.
    pub stderr_writer: Box<dyn StreamWriter>,
    /// Whether `stderr` targets a terminal.
    pub stderr_is_tty: bool,
    /// Optional terminal column width for `stderr`.
    pub stderr_cols: Option<usize>,
    /// Optional controlling terminal capability backing the `terminal` grant.
    pub terminal: Option<Arc<dyn TerminalFacility>>,
    /// Program arguments (`args`).
    pub args: Vec<String>,
    /// Full process argv (`argv`).
    pub argv: Vec<String>,
    /// Environment variables (`env`).
    pub env: BTreeMap<String, String>,
}

/// What `flan` grants which has an `iota`, in the order in which a vat numbers
/// them: that of the grant's keys, with an object's own after it. Those which are
/// not supported yet are here, so that the numbers of the others are right.
const GRANTED_NAMES: [&str; 8] = [
    "debugger",
    "debugger.format",
    "fileSystem",
    "stderr",
    "stdin",
    "stdout",
    "terminal",
    "vats",
];

/// The number of the first of [`GRANTED_NAMES`], after those of the vat's
/// intrinsics object and exit breaker.
const FIRST_GRANTED_ID: i64 = 2;

/// Returns the number of one of [`GRANTED_NAMES`].
fn granted_id(name: &str) -> i64 {
    let at = GRANTED_NAMES
        .iter()
        .position(|&n| n == name)
        .expect("a granted name");

    FIRST_GRANTED_ID + at as i64
}

/// Persistent Flan evaluation session holding the universal prelude, host
/// grants (`stdout`, `stderr`, `args`, `argv`, `env`), persistent REPL
/// top-level `const`/`let`/`fn` bindings, automatic REPL `_` value, arena heap
/// with cycle-collecting GC, earlier-entry source store, and the vat's `iota`
/// counter.
pub struct Session {
    prelude: HashMap<FlanStringAtom, RuntimeValue>,
    universal_prelude_scope: ScopeBindings,
    cli_prelude_scope: ScopeBindings,
    grants: HashMap<FlanStringAtom, RuntimeValue>,
    grants_scope: ScopeBindings,
    top_level: HashMap<FlanStringAtom, TopLevelEntry>,
    top_level_scope: ScopeBindings,
    top_level_namespaces: HashMap<FlanStringAtom, FlanStringAtom>,
    auto_last_value: bool,
    last_value: Option<RuntimeValue>,
    vats: VatTable,
    heap: SessionHeap,
    sources: SourceStore,
    interrupt_source: Option<InterruptSource>,
}

impl Session {
    /// Creates a new session with explicit host grants.
    pub fn with_grants(host: HostGrants) -> Self {
        let mut prelude = HashMap::new();
        let mut universal_prelude_scope = HashMap::new();

        for &cls in BuiltinClass::PRELUDE {
            let name = FlanStringAtom::from(cls.name());
            prelude.insert(name.clone(), RuntimeValue::Class(ClassObject::Class(cls)));
            universal_prelude_scope.insert(
                name,
                BindingInfo {
                    kind: BindingKind::Prelude,
                },
            );
        }

        // The vat's sequence starts with its intrinsics object and its exit
        // breaker, and goes on with what it is granted.
        let intrinsics_id = 0;
        let exit_id = 1;
        let debugger_id = granted_id("debugger");
        let debugger_format_id = granted_id("debugger.format");
        let file_system_id = granted_id("fileSystem");
        let stderr_id = granted_id("stderr");
        let stdin_id = granted_id("stdin");
        let stdout_id = granted_id("stdout");
        let terminal_id = granted_id("terminal");
        let vats_id = granted_id("vats");

        let mut heap = SessionHeap::new();
        let exit_breaker = heap.alloc_exit_breaker(exit_id, VatId::ROOT);
        let exit_breaker_id = exit_breaker.id;

        let intr_key = FlanStringAtom::from("intrinsics");
        prelude.insert(
            intr_key.clone(),
            RuntimeValue::Intrinsics {
                id: intrinsics_id,
                vat_id: VatId::ROOT,
                exit: Some(exit_breaker),
            },
        );
        universal_prelude_scope.insert(
            intr_key,
            BindingInfo {
                kind: BindingKind::Prelude,
            },
        );

        let mut cli_prelude_scope = universal_prelude_scope.clone();
        for &ns in CLI_PRELUDE_NAMESPACES {
            cli_prelude_scope.insert(
                FlanStringAtom::from(ns),
                BindingInfo {
                    kind: BindingKind::Namespace,
                },
            );
        }

        let debugger = DebuggerHandle::new(debugger_id, debugger_format_id);
        let terminal = TerminalHandle::new(terminal_id, host.terminal);
        let file_system = FileSystemHandle::new(file_system_id, host.file_opener);
        let vats_handle = VatsHandle::new_in_vat(vats_id, VatId::ROOT, false);
        let stdin_source = Some(FlanStringAtom::from(SOURCE_STDIN));
        let stdin = if host.stdin_closed {
            InputStreamHandle::new_closed_with_source_name(
                stdin_id,
                "stdin",
                stdin_source,
                host.stdin_is_tty,
            )
        } else {
            InputStreamHandle::new_with_source_name(
                stdin_id,
                "stdin",
                stdin_source,
                host.stdin_source,
                host.stdin_is_tty,
            )
        };
        let stdout = OutputStreamHandle::with_stream_writer(
            stdout_id,
            "stdout",
            host.stdout_writer,
            host.stdout_is_tty,
            host.stdout_cols,
        );
        let stderr = OutputStreamHandle::with_stream_writer(
            stderr_id,
            "stderr",
            host.stderr_writer,
            host.stderr_is_tty,
            host.stderr_cols,
        );

        let args_val = Value::Array(
            FabricArray::from_values(host.args.into_iter().map(Value::string))
                .expect("process args fit within array limit"),
        );
        let argv_val = Value::Array(
            FabricArray::from_values(host.argv.into_iter().map(Value::string))
                .expect("process argv fits within array limit"),
        );
        let mut env_map = BTreeMap::new();
        for (k, v) in host.env {
            let wk = FlanStringAtom::from(k.as_str());
            if wk.code_point_len() <= flan_data_model::MAX_SYMBOL_LENGTH {
                env_map.insert(wk, Value::string(v));
            }
        }
        let env_val = Value::Record(
            FabricRecord::from_map(env_map).expect("env keys validated against MAX_SYMBOL_LENGTH"),
        );

        let mut grants = HashMap::new();
        let mut grants_scope = HashMap::new();
        for (name, val) in [
            ("debugger", RuntimeValue::Debugger(debugger)),
            ("fileSystem", RuntimeValue::FileSystem(file_system.clone())),
            ("stdin", RuntimeValue::InputStream(stdin)),
            ("stdout", RuntimeValue::OutputStream(stdout)),
            ("stderr", RuntimeValue::OutputStream(stderr)),
            ("terminal", RuntimeValue::Terminal(terminal)),
            ("vats", RuntimeValue::Vats(vats_handle.clone())),
            ("args", RuntimeValue::Data(args_val)),
            ("argv", RuntimeValue::Data(argv_val)),
            ("env", RuntimeValue::Data(env_val)),
        ] {
            let k = FlanStringAtom::from(name);
            grants.insert(k.clone(), val);
            grants_scope.insert(
                k,
                BindingInfo {
                    kind: BindingKind::Grant,
                },
            );
        }

        let vats = VatTable::new_with_root(
            FIRST_GRANTED_ID + GRANTED_NAMES.len() as i64,
            exit_breaker_id,
            file_system,
            Some(vats_handle),
        );

        Self {
            prelude,
            universal_prelude_scope,
            cli_prelude_scope,
            grants,
            grants_scope,
            top_level: HashMap::new(),
            top_level_scope: HashMap::new(),
            top_level_namespaces: HashMap::new(),
            auto_last_value: true,
            last_value: None,
            vats,
            heap,
            sources: SourceStore::new(),
            interrupt_source: None,
        }
    }

    /// Configures an optional cooperative interrupt source polled during
    /// [`Session::eval`].
    pub fn set_interrupt_source(&mut self, source: Option<InterruptSource>) {
        self.interrupt_source = source;
    }

    /// Closes every stream opened through this session's `fileSystem` grant.
    pub fn close_opened_files(&self) {
        self.vats.close_all_opened_files();
    }

    /// Returns this session's granted `stdin` stream handle, if present.
    pub fn stdin_handle(&self) -> Option<&InputStreamHandle> {
        match self.grants.get(&FlanStringAtom::from("stdin")) {
            Some(RuntimeValue::InputStream(s)) => Some(s),
            _ => None,
        }
    }

    /// Returns this session's granted `stdout` stream handle, if present.
    pub fn stdout_handle(&self) -> Option<&OutputStreamHandle> {
        match self.grants.get(&FlanStringAtom::from("stdout")) {
            Some(RuntimeValue::OutputStream(s)) => Some(s),
            _ => None,
        }
    }

    /// Returns this session's granted `stderr` stream handle, if present.
    pub fn stderr_handle(&self) -> Option<&OutputStreamHandle> {
        match self.grants.get(&FlanStringAtom::from("stderr")) {
            Some(RuntimeValue::OutputStream(s)) => Some(s),
            _ => None,
        }
    }

    #[cfg(test)]
    pub(crate) fn set_module_overrides(&mut self, overrides: HashMap<(String, String), String>) {
        self.vats.set_module_overrides(overrides);
    }

    #[cfg(test)]
    pub(crate) fn load_system_module_for_test(
        &mut self,
        scheme: &str,
        name: &str,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        system_modules::load_source(
            scheme,
            name,
            &mut self.heap,
            &mut self.vats,
            VatId::ROOT,
            &self.top_level,
            &self.last_value,
        )
    }

    fn resolve_core_binding_in_session(
        &mut self,
        source: &FlanStringAtom,
        key: &FlanStringAtom,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        let Some(path) = source.as_ascii().and_then(|s| s.strip_prefix("core:")) else {
            return Ok(None);
        };
        if path.is_empty() {
            let Some(k) = key.as_ascii() else {
                return Ok(None);
            };
            if self.vats.module_library().has("core", k) {
                return system_modules::load_source(
                    "core",
                    k,
                    &mut self.heap,
                    &mut self.vats,
                    VatId::ROOT,
                    &self.top_level,
                    &self.last_value,
                );
            }
            return Ok(builtin_core_record(k));
        }
        if self.vats.module_library().has("core", path) {
            let rec = system_modules::load_source(
                "core",
                path,
                &mut self.heap,
                &mut self.vats,
                VatId::ROOT,
                &self.top_level,
                &self.last_value,
            )?
            .expect("checked module_library.has");
            return Ok(lookup_source_binding(&rec, key));
        }
        Ok(builtin_core_record(path).and_then(|rec| lookup_source_binding(&rec, key)))
    }

    /// Creates a new session using the provided `stdout` and `stderr` sinks
    /// with empty `args`, `argv`, and `env`.
    #[cfg(test)]
    pub(crate) fn with_streams(
        stdout_writer: Box<dyn Write + Send>,
        stdout_is_tty: bool,
        stdout_cols: Option<usize>,
        stderr_writer: Box<dyn Write + Send>,
        stderr_is_tty: bool,
        stderr_cols: Option<usize>,
    ) -> Self {
        Self::with_grants(HostGrants {
            stdin_source: Box::new(EmptyByteSource),
            stdin_is_tty: false,
            stdin_closed: false,
            file_opener: Arc::new(NoFileOpener),
            stdout_writer: IoStreamWriter::boxed(stdout_writer),
            stdout_is_tty,
            stdout_cols,
            stderr_writer: IoStreamWriter::boxed(stderr_writer),
            stderr_is_tty,
            stderr_cols,
            terminal: None,
            args: Vec::new(),
            argv: Vec::new(),
            env: BTreeMap::new(),
        })
    }

    /// Returns `(live_funcs, live_cells)` currently allocated in this session's
    /// arena heap (useful for bounded-memory / cycle-collection tests).
    #[cfg(test)]
    pub(crate) fn live_heap_counts(&self) -> (usize, usize) {
        self.heap.live_counts()
    }

    /// Returns `(live_user_classes, live_user_objects)` currently allocated in
    /// this session's arena heap.
    #[cfg(test)]
    pub(crate) fn live_user_counts(&self) -> (usize, usize) {
        self.heap.live_user_counts()
    }

    /// Returns the number of retained named session source entries.
    #[cfg(test)]
    pub(crate) fn retained_source_count(&self) -> usize {
        self.sources.retained_count()
    }

    /// Returns the total number of entries (live or dead) in the source map.
    #[cfg(test)]
    pub(crate) fn source_map_len(&self) -> usize {
        self.sources.map_len()
    }

    /// Returns `true` if a live source entry is still retained for `path`.
    #[cfg(test)]
    pub(crate) fn has_retained_source(&self, path: &str) -> bool {
        self.sources.get(path).is_some()
    }

    /// Returns the number of `RuntimeValue` trace steps taken by the most
    /// recent GC cycle.
    #[cfg(test)]
    pub(crate) fn last_gc_trace_steps(&self) -> usize {
        self.heap.last_gc_trace_steps()
    }

    /// Overrides the automatic GC policy in unit tests.
    #[cfg(test)]
    pub(crate) fn set_gc_mode_for_test(&mut self, mode: crate::heap::TestGcMode) {
        self.heap.set_gc_mode(mode);
    }

    /// Returns the number of garbage-collection cycles run in this session.
    #[cfg(test)]
    pub(crate) fn gc_count_for_test(&self) -> u64 {
        self.heap.gc_count()
    }

    /// Allocates a host callback `Function` owned by [`VatId::ROOT`] for
    /// granting to a system Flan program.
    pub fn alloc_host_fn(
        &mut self,
        name: impl Into<FlanStringAtom>,
        arity: usize,
        callback: Box<HostFnCallback>,
    ) -> RuntimeValue {
        let id = self.vats.root_mut().alloc_iota_id();
        RuntimeValue::HostFn(HostFnHandle::new(
            id,
            VatId::ROOT,
            name.into(),
            arity,
            callback,
        ))
    }

    /// Runs an embedded system Flan program from `src/flan-system/programs/`
    /// (such as `"fviMain"`) in a child system-Flan vat, passing a grant
    /// record containing the 9 standard host capabilities (`argv`, `env`,
    /// `stdin`, `stdout`, `stderr`, `fileSystem`, `terminal`, `debugger`,
    /// `vats` — excluding `args`) plus `extra_grant` host functions.
    pub fn run_system_program(
        &mut self,
        program_name: &str,
        extra_grant: Vec<(FlanStringAtom, RuntimeValue)>,
    ) -> Result<SystemProgramOutcome, EvalError> {
        let Some(text) = system_modules::embedded_program_text(program_name) else {
            return Err(system_modules::system_flan_error(
                &format!("flan-system/programs/{program_name}.flan"),
                format!("No embedded system Flan program named `{program_name}`."),
            ));
        };
        self.run_system_program_text(program_name, text, extra_grant)
    }

    /// Runs a system Flan program given its source `text` (used by
    /// [`Session::run_system_program`] and host-contract unit tests).
    pub fn run_system_program_text(
        &mut self,
        program_name: &str,
        text: &str,
        extra_grant: Vec<(FlanStringAtom, RuntimeValue)>,
    ) -> Result<SystemProgramOutcome, EvalError> {
        let source_path = format!("flan-system/programs/{program_name}.flan");
        let empty_scope = ScopeBindings::new();
        let parsed = parse_program(
            text,
            Some(&source_path),
            ParseMode::Program,
            &self.universal_prelude_scope,
            &empty_scope,
        )
        .map_err(|e| {
            system_modules::system_flan_error(
                &source_path,
                EvalError::Parse(e).format_with_source(Some(text), Some(&source_path)),
            )
        })?;
        let core_prog = lower_program(&parsed, &[], None);
        if !declares_main(&core_prog) {
            return Err(system_modules::system_flan_error(
                &source_path,
                "It declares no `main`; a program declares `main(grant)`.".to_string(),
            ));
        }
        let prog_value = core_program_to_value(&core_prog).map_err(|e| {
            system_modules::system_flan_error(
                &source_path,
                flan_fval1::format_runtime_error(&e, Some(text), Some(&source_path)),
            )
        })?;

        let sys_vats_handle = VatsHandle::new_in_vat(system_iotas::INTERNAL_ID, VatId::ROOT, true);
        let mut pending_make = begin_vat_make(
            &sys_vats_handle,
            &RuntimeValue::Data(prog_value),
            None,
            VatId::ROOT,
            true,
            &mut self.heap,
            &mut self.vats,
        )?;
        let sys_vat_obj = loop {
            match advance_vat_make(&mut pending_make, &mut self.vats, &mut self.heap)? {
                VatMakeStep::EvalModule(pending_mod) => {
                    let run_res = Vm::run_root(
                        std::rc::Rc::clone(&pending_mod.code),
                        &mut self.heap,
                        &mut self.vats,
                        pending_make.child_id,
                        false,
                        &self.top_level,
                        &self.last_value,
                        &pending_mod.extra_roots,
                        None,
                        self.interrupt_source.as_ref(),
                    )
                    .map_err(|e| system_modules::format_module_eval_error(&pending_mod, e))?;
                    let rec = run_res
                        .value
                        .expect("module exports record result is never void");
                    system_modules::finish_system_module_eval(
                        &pending_mod,
                        rec,
                        &mut self.vats,
                        pending_make.child_id,
                    )?;
                }
                VatMakeStep::EvalInit { code, extra_roots } => {
                    let run_res = Vm::run_root(
                        code,
                        &mut self.heap,
                        &mut self.vats,
                        pending_make.child_id,
                        false,
                        &self.top_level,
                        &self.last_value,
                        &extra_roots,
                        None,
                        self.interrupt_source.as_ref(),
                    )?;
                    let init_fn = run_res
                        .value
                        .expect("desugared VatProgram always evaluates to init Function");
                    break finish_vat_make_init(pending_make, init_fn, &mut self.vats);
                }
            }
        };
        let sys_vat_id = sys_vat_obj.target_vat();

        // Assemble the exact grant record specified in `src/flan-system/README.md`:
        // the 9 standard host entries (`argv`, `env`, `stdin`, `stdout`, `stderr`,
        // `fileSystem`, `terminal`, `debugger`, `vats` — no `args`) plus the
        // host-specific entries (`extra_grant`).
        let mut grant_map: BTreeMap<FlanStringAtom, RuntimeValue> = BTreeMap::new();
        for key in [
            "argv",
            "debugger",
            "env",
            "fileSystem",
            "stderr",
            "stdin",
            "stdout",
            "terminal",
            "vats",
        ] {
            let wk = FlanStringAtom::from(key);
            if let Some(val) = self.grants.get(&wk) {
                grant_map.insert(wk, val.clone());
            }
        }
        for (k, v) in extra_grant {
            grant_map.insert(k, v);
        }
        let sys_grant = RuntimeValue::RuntimeRecord(Arc::new(RuntimeRecordObject::new(grant_map)));

        // Compile and run `__sysVat.init(__sysGrant).run()` in `VatId::ROOT`.
        let mut driver_scope = ScopeBindings::new();
        driver_scope.insert(
            FlanStringAtom::from("__sysVat"),
            BindingInfo {
                kind: BindingKind::Grant,
            },
        );
        driver_scope.insert(
            FlanStringAtom::from("__sysGrant"),
            BindingInfo {
                kind: BindingKind::Grant,
            },
        );
        let driver_parsed = parse_program(
            "__sysVat.init(__sysGrant).run()",
            None,
            ParseMode::Program,
            &self.universal_prelude_scope,
            &driver_scope,
        )
        .expect("system program driver parses");
        let driver_core = lower_program(&driver_parsed, &[], None);
        let mut driver_grants = HashMap::new();
        driver_grants.insert(
            FlanStringAtom::from("__sysVat"),
            RuntimeValue::Vat(sys_vat_obj),
        );
        driver_grants.insert(FlanStringAtom::from("__sysGrant"), sys_grant);
        let empty_imports = HashMap::new();
        let compile_env = CompileEnv {
            imports: &empty_imports,
            prelude: &self.prelude,
            grants: &driver_grants,
            top_level: &self.top_level,
            auto_last_value: false,
            last_value: None,
            is_repl: false,
            top_block_depth: 0,
            module_iota_source: None,
            module_exports: None,
            iota_plan: None,
        };
        let driver_code = compile_core_program(
            &driver_core,
            std::rc::Rc::new(SourceEntry {
                path: None,
                text: None,
            }),
            &compile_env,
        );
        let extra_roots: Vec<RuntimeValue> = driver_grants.values().cloned().collect();
        let run_res = Vm::run_root(
            driver_code,
            &mut self.heap,
            &mut self.vats,
            VatId::ROOT,
            false,
            &self.top_level,
            &self.last_value,
            &extra_roots,
            None,
            self.interrupt_source.as_ref(),
        );

        if matches!(run_res, Err(EvalError::ReaderGone)) {
            return Ok(SystemProgramOutcome::ReaderGone);
        }

        let sys_ending = self.vats.get(sys_vat_id).and_then(|v| v.ending.clone());
        end_vat_tree(
            &mut self.vats,
            &mut self.heap,
            sys_vat_id,
            VatEnding::new(Problem::EndedByController {}, Vec::new()),
        );

        if let Some(ending) = sys_ending {
            let pickle = ending.end_reason();
            if pickle.tag().as_ascii() == Some("core.problem.Exited@1")
                && let Value::Record(rec) = pickle.payload()
                && let Some(Value::Int(code)) = rec.get(&FlanStringAtom::from("status"))
                && let Ok(byte) = u8::try_from(code.as_bigint())
            {
                return Ok(SystemProgramOutcome::Exited(byte));
            }
            let is_located = pickle.tag().as_ascii() == Some("core.problem.NotWellFormed@1");
            let message = RuntimeError::thrown(pickle.clone())
                .message()
                .map(|m| m.to_string_lossy().into_owned())
                .unwrap_or_else(|| ending.reason.to_string_lossy().into_owned());
            return Ok(SystemProgramOutcome::Error {
                is_located,
                message,
            });
        }

        match run_res {
            Ok(_) => Ok(SystemProgramOutcome::Returned),
            Err(EvalError::Exit(code)) => Ok(SystemProgramOutcome::Exited(code)),
            Err(EvalError::Runtime(re)) => {
                let is_located =
                    re.problem().tag().as_ascii() == Some("core.problem.NotWellFormed@1");
                let message = re
                    .message()
                    .map(|m| m.to_string_lossy().into_owned())
                    .unwrap_or_else(|| flan_fval1::format_runtime_error(&re, None, None));
                Ok(SystemProgramOutcome::Error {
                    is_located,
                    message,
                })
            }
            Err(EvalError::Thrown(err_obj)) => {
                let (is_located, message) = format_system_program_thrown(&err_obj);
                Ok(SystemProgramOutcome::Error {
                    is_located,
                    message,
                })
            }
            Err(EvalError::Parse(pe)) => Ok(SystemProgramOutcome::Error {
                is_located: true,
                message: EvalError::Parse(pe).format_with_source(None, None),
            }),
            Err(other) => Ok(SystemProgramOutcome::Error {
                is_located: false,
                message: other.format_with_source(None, None),
            }),
        }
    }

    /// Formats a [`RuntimeValue`] as canonical `debug` text, including
    /// user-object state records (for host result rendering in `flan`).
    pub fn stringify_debug_with_state(
        &self,
        value: &RuntimeValue,
        layout: Layout,
    ) -> Result<String, RuntimeError> {
        let mut sink = TextSink::new();
        self.write_debug_with_state(value, layout, &mut sink)?;
        Ok(sink.into_string())
    }

    /// Writes a [`RuntimeValue`] as canonical `debug` spans to `sink`,
    /// including user-object state records (for host result rendering).
    pub fn write_debug_with_state(
        &self,
        value: &RuntimeValue,
        layout: Layout,
        sink: &mut dyn OutputSink,
    ) -> Result<(), RuntimeError> {
        write_runtime_value_with_indent_step_and_state(
            value,
            layout,
            FormatMode::Debug,
            2,
            Some(&self.heap),
            sink,
        )
    }

    /// Formats a [`RuntimeError`] using recorded source text when its span
    /// points to an earlier REPL entry (e.g. `entry1:1:13-17` while evaluating
    /// `entry2`), falling back to `current_text` / `default_path`.
    pub fn format_runtime_error(
        &self,
        err: &RuntimeError,
        current_text: Option<&str>,
        default_path: Option<&str>,
    ) -> String {
        if let Some(span_path) = err.span().and_then(|s| s.path.as_deref()) {
            if Some(span_path) == default_path && current_text.is_some() {
                return flan_fval1::format_runtime_error(err, current_text, default_path);
            }
            if let Some(entry) = self.sources.get(span_path) {
                return flan_fval1::format_runtime_error(
                    err,
                    entry.text.as_deref(),
                    Some(span_path),
                );
            }
            return flan_fval1::format_runtime_error(err, None, Some(span_path));
        }
        flan_fval1::format_runtime_error(err, current_text, default_path)
    }

    /// Formats an [`EvalError`], resolving runtime error spans inside functions
    /// defined by earlier REPL entries against this session's source store.
    pub fn format_error(
        &self,
        err: &EvalError,
        current_text: Option<&str>,
        default_path: Option<&str>,
    ) -> String {
        match err {
            EvalError::Runtime(re) => self.format_runtime_error(re, current_text, default_path),
            EvalError::Thrown(e) => {
                if let Some(span_path) = e.first_span().and_then(|s| s.path) {
                    if Some(span_path.as_str()) == default_path && current_text.is_some() {
                        return e.format_uncaught(current_text, default_path);
                    }
                    if let Some(entry) = self.sources.get(&span_path) {
                        return e.format_uncaught(entry.text.as_deref(), Some(&span_path));
                    }
                    return e.format_uncaught(None, Some(&span_path));
                }
                e.format_uncaught(current_text, default_path)
            }
            other => other.format_with_source(current_text, default_path),
        }
    }

    /// Parses, statically checks, compiles, and evaluates `source` in `mode`,
    /// returning the program's result (`None` for `void` or a block without
    /// `=>`).
    ///
    /// In [`ParseMode::Repl`], top-level `const`/`let`/`fn` declarations
    /// persist in this [`Session`] across calls (committed only when the entry
    /// completes without error), `_` tracks the last non-`void` result until
    /// the user declares `_`, and `ends_run` errors roll back all mutations to
    /// pre-existing cells by cell identity.
    pub fn eval(
        &mut self,
        source: &str,
        path: Option<&str>,
        mode: ParseMode,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        if flan_util::exceeds_utf16_len(source.as_bytes(), flan_data_model::MAX_STRING_LENGTH) {
            return Err(EvalError::Runtime(problem_err(Problem::TextTooLong {
                max: num_bigint::BigInt::from(flan_data_model::MAX_STRING_LENGTH),
            })));
        }

        // `FlanRunner` recognizes serialized FVAL1 AST programs via
        // `/^[ \t\n\r]*fval1:/` (FVAL1 whitespace only, not arbitrary Unicode
        // whitespace such as U+00A0) in Program and Eval modes (not REPL).
        if matches!(mode, ParseMode::Program | ParseMode::Eval) && is_fval1_ast_source(source) {
            let val = parse_value(source, path)
                .map_err(|e| EvalError::Parse(ParseError::Syntax(Box::new(e))))?;
            let program = program_from_value(&val).map_err(|error| EvalError::Ast {
                path: path.map(str::to_string),
                error,
            })?;
            let ast_path = program.span.as_ref().and_then(|s| s.path.as_deref());
            let empty = HashMap::new();
            if let Err(err) = check_core_unbound(&program, &empty, &self.grants_scope, &empty) {
                return Err(EvalError::Parse(err));
            }
            return self.eval_core_program(&program, None, ast_path, false, 0, 0);
        }

        let is_repl = mode == ParseMode::Repl;
        let prelude_scope = match mode {
            ParseMode::Program | ParseMode::Module | ParseMode::TopLevel => {
                &self.universal_prelude_scope
            }
            ParseMode::Eval | ParseMode::Repl => &self.cli_prelude_scope,
        };
        let empty = HashMap::new();
        let top_scope = if is_repl {
            &self.top_level_scope
        } else {
            &empty
        };

        let program = parse_program(source, path, mode, prelude_scope, top_scope)?;

        let extra_prelude = match mode {
            ParseMode::Eval => command_line_prelude_imports(),
            ParseMode::Repl => {
                let mut ex = Vec::new();
                for &(ns, src) in COMMAND_LINE_PRELUDE_NAMESPACES {
                    let key = FlanStringAtom::from(ns);
                    if !self.top_level_scope.contains_key(&key) {
                        ex.push(ImportDecl {
                            namespace: Some(key),
                            source: FlanStringAtom::from(src),
                            bindings: Vec::new(),
                            span: Span::default(),
                        });
                    }
                }
                let mut repl_ns: Vec<(&FlanStringAtom, &FlanStringAtom)> = self
                    .top_level_namespaces
                    .iter()
                    .filter(|(ns, _)| {
                        matches!(
                            self.top_level_scope.get(*ns).map(|info| info.kind),
                            Some(BindingKind::Namespace)
                        )
                    })
                    .collect();
                repl_ns.sort_by(|a, b| a.0.cmp(b.0));
                for (ns, src) in repl_ns {
                    ex.push(ImportDecl {
                        namespace: Some(ns.clone()),
                        source: src.clone(),
                        bindings: Vec::new(),
                        span: Span::default(),
                    });
                }
                ex
            }
            ParseMode::Program | ParseMode::Module | ParseMode::TopLevel => Vec::new(),
        };

        let lowered = lower_repl_program(&program, &extra_prelude);

        let mut grants_with_auto = self.grants_scope.clone();
        if is_repl {
            grants_with_auto.insert(
                FlanStringAtom::from("_"),
                BindingInfo {
                    kind: BindingKind::Grant,
                },
            );
        }

        let check_opts = if is_repl {
            CoreCheckOptions {
                allow_unused_top_block_depth: lowered.top_block_depth,
                allow_unused_imports: true,
            }
        } else {
            CoreCheckOptions::default()
        };

        check_core_program(
            &lowered.program,
            source,
            path,
            check_opts,
            prelude_scope,
            &grants_with_auto,
            top_scope,
        )?;

        self.eval_core_program(
            &lowered.program,
            Some(source),
            path,
            is_repl,
            lowered.top_block_depth,
            lowered.written_import_start,
        )
    }

    /// Evaluates a checked canonical [`CoreProgram`] in this session.
    pub fn eval_core_program(
        &mut self,
        program: &CoreProgram,
        source: Option<&str>,
        path: Option<&str>,
        is_repl: bool,
        top_block_depth: usize,
        written_import_start: usize,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        self.sources.clear_error_pins();

        let mut resolved_imports: HashMap<FlanStringAtom, RuntimeValue> = HashMap::new();
        // Text programs inherit their source path; AST programs only inherit a
        // path named by the AST itself (never the host's fallback program name).
        let effective_path = if source.is_some() {
            path.or_else(|| program.span.as_ref().and_then(|s| s.path.as_deref()))
        } else {
            program.span.as_ref().and_then(|s| s.path.as_deref())
        };
        let attach_path = |sp: Option<&Span>| -> Option<Span> {
            let s = sp.filter(|s| s.path.is_some() || s.start.is_some() || s.length.is_some())?;
            Some(Span {
                path: s
                    .path
                    .clone()
                    .or_else(|| effective_path.map(str::to_string)),
                start: s.start,
                length: s.length,
            })
        };

        for (imp_idx, imp) in program.imports.iter().enumerate() {
            let imp_span =
                attach_path(imp.span.as_ref()).or_else(|| attach_path(program.span.as_ref()));
            if !is_known_core_source(&imp.source) {
                let mut re = problem_err(Problem::ImportNoSource {
                    source: imp.source.clone(),
                    span: imp_span.clone(),
                });
                if let Some(sp) = imp_span {
                    re = re.with_span(sp);
                }
                return Err(EvalError::Runtime(re));
            }
            for b in &imp.bindings {
                // Skip synthesized universal prelude imports when a prior REPL
                // entry shadowed that name at top level.
                if is_repl
                    && imp_idx < written_import_start
                    && imp.namespace.is_none()
                    && self.top_level.contains_key(&b.name)
                {
                    continue;
                }
                let val = self.resolve_core_binding_in_session(&imp.source, &b.key)?;
                let Some(val) = val else {
                    if let Some(ref ns) = imp.namespace {
                        let use_span = first_var_ref_span(program, &b.name);
                        let ref_span = attach_path(use_span.as_ref()).or_else(|| imp_span.clone());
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
                        return Err(EvalError::Runtime(re));
                    }
                    let mut re = problem_err(Problem::ImportNoName {
                        name: b.key.clone(),
                        source: imp.source.clone(),
                        span: imp_span.clone(),
                    });
                    if let Some(sp) = imp_span {
                        re = re.with_span(sp);
                    }
                    return Err(EvalError::Runtime(re));
                };
                resolved_imports.insert(b.name.clone(), val);
            }
        }

        let source_entry = self.sources.record(effective_path, source, is_repl);
        let compile_env = CompileEnv {
            imports: &resolved_imports,
            prelude: &self.prelude,
            grants: &self.grants,
            top_level: &self.top_level,
            auto_last_value: self.auto_last_value,
            last_value: self.last_value.as_ref(),
            is_repl,
            top_block_depth,
            module_iota_source: None,
            module_exports: None,
            iota_plan: None,
        };
        let code = compile_core_program(program, source_entry, &compile_env);

        let fs_watermark = is_repl.then(|| {
            self.vats
                .root()
                .file_system
                .as_ref()
                .expect("root vat has fileSystem")
                .watermark()
        });
        let mut checkpoint = if is_repl {
            let epoch = self.heap.advance_epoch();
            Some(CheckpointLog::new(epoch))
        } else {
            None
        };

        let gc_before = self.heap.gc_count();
        let run_res = Vm::run_root(
            std::rc::Rc::clone(&code),
            &mut self.heap,
            &mut self.vats,
            VatId::ROOT,
            is_repl,
            &self.top_level,
            &self.last_value,
            &[],
            checkpoint.as_mut(),
            self.interrupt_source.as_ref(),
        );

        match run_res {
            Ok(root_res) => {
                if is_repl {
                    let underscore = FlanStringAtom::from("_");
                    for imp in &program.imports[written_import_start..] {
                        if let Some(ref ns) = imp.namespace {
                            if ns == &underscore {
                                self.auto_last_value = false;
                            }
                            self.top_level_scope.insert(
                                ns.clone(),
                                BindingInfo {
                                    kind: BindingKind::Namespace,
                                },
                            );
                            self.top_level_namespaces
                                .insert(ns.clone(), imp.source.clone());
                        } else {
                            for b in &imp.bindings {
                                if b.name == underscore {
                                    self.auto_last_value = false;
                                }
                                self.top_level_scope.insert(
                                    b.name.clone(),
                                    BindingInfo {
                                        kind: BindingKind::Import,
                                    },
                                );
                                self.top_level.insert(
                                    b.name.clone(),
                                    TopLevelEntry {
                                        slot: TopLevelSlot::Val(
                                            resolved_imports.get(&b.name).cloned(),
                                        ),
                                        is_opt: true,
                                    },
                                );
                            }
                        }
                    }
                    for spec in &code.root_top_bindings {
                        if spec.name == underscore {
                            self.auto_last_value = false;
                        }
                        self.top_level_scope
                            .insert(spec.name.clone(), BindingInfo { kind: spec.kind });
                        let slot = match (&root_res.root_locals[spec.slot as usize], spec.is_cell) {
                            (LocalSlot::Cell(cid), true) => TopLevelSlot::Cell(*cid),
                            (LocalSlot::Cell(cid), false) => {
                                TopLevelSlot::Val(self.heap.cell(*cid).value.clone())
                            }
                            (LocalSlot::Val(v), false) => TopLevelSlot::Val(v.clone()),
                            _ => unreachable!("top-level binding slot matches spec"),
                        };
                        let is_opt = match spec.kind {
                            BindingKind::Let { optional } => optional,
                            _ => true,
                        };
                        self.top_level
                            .insert(spec.name.clone(), TopLevelEntry { slot, is_opt });
                    }
                    if self.auto_last_value
                        && let Some(ref v) = root_res.value
                    {
                        self.last_value = Some(v.clone());
                    }
                } else {
                    end_all_children_of(&mut self.vats, &mut self.heap, VatId::ROOT);
                }
                drop(code);
                drop(checkpoint);
                if self.heap.should_gc_with_vats(&self.vats) {
                    self.collect_session_roots(root_res.value.as_ref());
                } else {
                    if self.heap.gc_count() != gc_before {
                        self.sources.prune();
                    }
                    if let Some(p) = path {
                        self.sources.prune_if_dead(p);
                    }
                }
                Ok(root_res.value)
            }
            Err(err) => {
                if let EvalError::Runtime(ref re) = err
                    && let Some(sp_path) = re.span().and_then(|s| s.path.as_deref())
                {
                    self.sources.pin_for_error(sp_path);
                }
                if !is_repl || matches!(err, EvalError::Exit(_)) {
                    end_all_children_of(&mut self.vats, &mut self.heap, VatId::ROOT);
                }
                drop(code);
                if is_repl && err.ends_run() {
                    if let Some(wm) = fs_watermark
                        && let Some(ref fs) = self.vats.root().file_system
                    {
                        fs.close_since(wm);
                    }
                    if let Some(cp) = checkpoint.take() {
                        self.heap.rollback(cp);
                    }
                } else {
                    drop(checkpoint);
                }
                if self.heap.should_gc_with_vats(&self.vats) {
                    self.collect_session_roots(None);
                } else {
                    if self.heap.gc_count() != gc_before {
                        self.sources.prune();
                    }
                    if let Some(p) = path {
                        self.sources.prune_if_dead(p);
                    }
                }
                Err(err)
            }
        }
    }

    fn collect_session_roots(&mut self, keep_val: Option<&RuntimeValue>) {
        let prelude = &self.prelude;
        let top_level = &self.top_level;
        let last_value = &self.last_value;
        self.heap
            .collect_garbage_with_vats(&mut self.vats, |marker| {
                for val in prelude.values() {
                    marker.mark_value(val);
                }
                for entry in top_level.values() {
                    match &entry.slot {
                        TopLevelSlot::Val(v) => marker.mark_opt_value(v),
                        TopLevelSlot::Cell(cid) => marker.mark_cell(*cid),
                    }
                }
                marker.mark_opt_value(last_value);
                if let Some(v) = keep_val {
                    marker.mark_value(v);
                }
            });
        self.sources.prune();
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        end_all_children_of(&mut self.vats, &mut self.heap, VatId::ROOT);
        self.vats.close_all_opened_files();
    }
}

fn non_empty_span_ref(sp: Option<&Span>) -> Option<&Span> {
    sp.filter(|s| s.path.is_some() || s.start.is_some() || s.length.is_some())
}

fn locating_span(own: Option<&Span>, around: Option<&Span>) -> Option<Span> {
    let Some(sp) = non_empty_span_ref(own) else {
        return around.cloned();
    };
    if sp.path.is_none()
        && let Some(path) = around.and_then(|a| a.path.as_ref())
    {
        Some(Span {
            path: Some(path.clone()),
            start: sp.start,
            length: sp.length,
        })
    } else {
        Some(sp.clone())
    }
}

/// Iteratively finds the locating [`Span`] (its own, or the nearest enclosing
/// node's, with inherited path) of the first `VarRef` naming `target` inside
/// `program.body` (including guard references), matching JS
/// `Translator.#useSpanOf`.
fn first_var_ref_span(program: &CoreProgram, target: &FlanStringAtom) -> Option<Span> {
    enum Work<'a> {
        Expr(&'a CoreExpr),
        Func(&'a CoreFunction),
        Class(&'a CoreClass),
        VarDef(&'a CoreVarDef),
        BlockDef(&'a CoreBlockDef),
        Stmt(&'a CoreBlockStmt),
        CheckGuard(&'a CoreCheckGuard),
        PopSpan,
    }

    let mut span_stack: Vec<Option<Span>> = vec![locating_span(program.span.as_ref(), None)];
    let mut stack = vec![Work::Expr(&program.body)];
    let push_span =
        |own: Option<&Span>, span_stack: &mut Vec<Option<Span>>, stack: &mut Vec<Work<'_>>| {
            if non_empty_span_ref(own).is_some() {
                let next = locating_span(own, span_stack.last().and_then(Option::as_ref));
                span_stack.push(next);
                stack.push(Work::PopSpan);
            }
        };

    while let Some(item) = stack.pop() {
        match item {
            Work::PopSpan => {
                span_stack.pop();
            }
            Work::CheckGuard(cg) => {
                let g = cg.var_ref();
                if &g.name == target {
                    let cur = span_stack.last().and_then(Option::as_ref);
                    let around = locating_span(cg.optional_span(), cur);
                    return locating_span(g.span.as_ref(), around.as_ref());
                }
            }
            Work::Expr(expr) => match expr {
                CoreExpr::VarRef(vr) => {
                    if &vr.name == target {
                        return locating_span(
                            vr.span.as_ref(),
                            span_stack.last().and_then(Option::as_ref),
                        );
                    }
                }
                CoreExpr::Literal(_) | CoreExpr::Intrinsics | CoreExpr::Super(_) => {}
                CoreExpr::Call(c) => {
                    push_span(c.span.as_ref(), &mut span_stack, &mut stack);
                    stack.push(Work::Expr(&c.message));
                    stack.push(Work::Expr(&c.target));
                }
                CoreExpr::Message(m) => {
                    push_span(m.span.as_ref(), &mut span_stack, &mut stack);
                    for (_, v) in m.keywords.iter().rev() {
                        stack.push(Work::Expr(v));
                    }
                    for a in m.args.iter().rev() {
                        stack.push(Work::Expr(a));
                    }
                }
                CoreExpr::VoidWrangler(vw) => {
                    push_span(vw.span.as_ref(), &mut span_stack, &mut stack);
                    for op in vw.operands.iter().rev() {
                        stack.push(Work::Expr(op));
                    }
                }
                CoreExpr::Block(b) => {
                    push_span(b.span.as_ref(), &mut span_stack, &mut stack);
                    if let Some(ref res) = b.result {
                        stack.push(Work::Expr(res));
                    }
                    for st in b.statements.iter().rev() {
                        stack.push(Work::Stmt(st));
                    }
                    for f in b.funcs.iter().rev() {
                        stack.push(Work::BlockDef(f));
                    }
                    for v in b.vars.iter().rev() {
                        stack.push(Work::VarDef(v));
                    }
                }
                CoreExpr::If(i) => {
                    push_span(i.span.as_ref(), &mut span_stack, &mut stack);
                    if let Some(ref eb) = i.else_branch {
                        stack.push(Work::Expr(eb));
                    }
                    stack.push(Work::Expr(&i.then_branch));
                    stack.push(Work::Expr(&i.test));
                }
                CoreExpr::Loop(l) => {
                    push_span(l.span.as_ref(), &mut span_stack, &mut stack);
                    stack.push(Work::Expr(&l.expr));
                }
                CoreExpr::Try(t) => {
                    push_span(t.span.as_ref(), &mut span_stack, &mut stack);
                    if let Some(ref f) = t.finally_expr {
                        stack.push(Work::Expr(f));
                    }
                    if let Some(ref h) = t.handler {
                        stack.push(Work::Expr(h));
                    }
                    stack.push(Work::Expr(&t.body));
                }
                CoreExpr::Throw(t) => {
                    push_span(t.span.as_ref(), &mut span_stack, &mut stack);
                    if let Some(ref kw) = t.keywords {
                        stack.push(Work::Expr(kw));
                    }
                    stack.push(Work::Expr(&t.problem));
                }
                CoreExpr::IsVoid(iv) => {
                    push_span(iv.span.as_ref(), &mut span_stack, &mut stack);
                    stack.push(Work::Expr(&iv.expr));
                }
                CoreExpr::GuardCheck(gc) => {
                    push_span(gc.span.as_ref(), &mut span_stack, &mut stack);
                    stack.push(Work::CheckGuard(&gc.guard));
                    stack.push(Work::Expr(&gc.expr));
                }
                CoreExpr::StaticRef(sr) => {
                    push_span(sr.span.as_ref(), &mut span_stack, &mut stack);
                    stack.push(Work::Expr(&sr.target));
                }
                CoreExpr::SuperConstruct(sc) => {
                    push_span(sc.span.as_ref(), &mut span_stack, &mut stack);
                    if let Some(ref kw) = sc.keywords {
                        stack.push(Work::Expr(kw));
                    }
                    stack.push(Work::Expr(&sc.args));
                }
                CoreExpr::Function(f) => stack.push(Work::Func(f)),
                CoreExpr::Class(c) => stack.push(Work::Class(c)),
            },
            Work::VarDef(v) => {
                push_span(v.span.as_ref(), &mut span_stack, &mut stack);
                if let Some(ref g) = v.guard
                    && &g.name == target
                {
                    return locating_span(
                        g.span.as_ref(),
                        span_stack.last().and_then(Option::as_ref),
                    );
                }
                stack.push(Work::Expr(&v.expr));
            }
            Work::BlockDef(d) => match d {
                CoreBlockDef::Function(f) => stack.push(Work::Func(f)),
                CoreBlockDef::Class(c) => stack.push(Work::Class(c)),
            },
            Work::Stmt(st) => match st {
                CoreBlockStmt::Expr(e) => stack.push(Work::Expr(e)),
                CoreBlockStmt::VarSet(vs) => {
                    push_span(vs.span.as_ref(), &mut span_stack, &mut stack);
                    stack.push(Work::Expr(&vs.expr));
                }
            },
            Work::Func(f) => {
                push_span(f.span.as_ref(), &mut span_stack, &mut stack);
                let cur = span_stack.last().and_then(Option::as_ref);
                for a in &f.args {
                    if let Some(ref g) = a.guard
                        && &g.name == target
                    {
                        let around = locating_span(a.span.as_ref(), cur);
                        return locating_span(g.span.as_ref(), around.as_ref());
                    }
                }
                if let Some(g) = f.result_guard_ref()
                    && &g.name == target
                {
                    let wrapper = f.result_guard.as_ref().and_then(|rg| match rg {
                        flan_ast::core_ast::CoreResultGuard::OptionalGuard(og) => og.span.as_ref(),
                        _ => None,
                    });
                    let around = locating_span(wrapper, cur);
                    return locating_span(g.span.as_ref(), around.as_ref());
                }
                stack.push(Work::Expr(&f.expr));
            }
            Work::Class(c) => {
                push_span(c.span.as_ref(), &mut span_stack, &mut stack);
                let cur = span_stack.last().and_then(Option::as_ref);
                for v in &c.instance_vars {
                    if let Some(ref g) = v.guard
                        && &g.name == target
                    {
                        let around = locating_span(v.span.as_ref(), cur);
                        return locating_span(g.span.as_ref(), around.as_ref());
                    }
                }
                for v in &c.static_vars {
                    if let Some(ref g) = v.guard
                        && &g.name == target
                    {
                        let around = locating_span(v.span.as_ref(), cur);
                        return locating_span(g.span.as_ref(), around.as_ref());
                    }
                }
                for f in c.static_methods.iter().rev() {
                    stack.push(Work::Func(f));
                }
                for f in c.static_funcs.iter().rev() {
                    stack.push(Work::Func(f));
                }
                stack.push(Work::Func(&c.static_constructor));
                for f in c.instance_methods.iter().rev() {
                    stack.push(Work::Func(f));
                }
                for f in c.instance_funcs.iter().rev() {
                    stack.push(Work::Func(f));
                }
                stack.push(Work::Func(&c.instance_constructor));
                stack.push(Work::Expr(&c.superclass));
            }
        }
    }
    None
}

/// Extracts `(is_located, catalog_message)` for an uncaught `ErrorObject`
/// raised by a system program's `run()`, without attaching any system-Flan
/// stack location.
fn format_system_program_thrown(err_obj: &ErrorObject) -> (bool, String) {
    if let Some(projected) = project_problem_pickle(&err_obj.problem) {
        let is_located = projected.tag().as_ascii() == Some("core.problem.NotWellFormed@1");
        let re = RuntimeError::thrown(projected);
        if let Some(msg) = re.message() {
            return (is_located, msg.to_string_lossy().into_owned());
        }
    }
    let compact = stringify_runtime_debug(&err_obj.problem, Layout::Compact).unwrap_or_default();
    (false, visible_of(&compact))
}
