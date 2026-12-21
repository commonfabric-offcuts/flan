//! Iterative evaluator and persistent [`Session`] for Flan programs, based on
//! the JS reference's `ReplSession`, `CommandLinePrelude`, `FlanRunner`, and
//! `flan-exec`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::io::Write;
use std::sync::{Arc, Mutex, Weak};

use flan_ast::{
    ArrayItem, BinaryOp, BlockResult, CallArg, CatchBinding, CompoundOp, Expr, FnDef, GuardRef,
    IndexedValue, KeywordArgValue, MessageName, ParamDecl, ParamKind, PickleTag, Program,
    RecordItem, RecordKey, RecordValue, ResultGuard, Statement, TemplateHole, UnaryOp,
};
use flan_data_model::{
    FabricArray, FabricRecord, FabricSymbol, MAX_ARRAY_LENGTH, MAX_SYMBOL_LENGTH, Problem,
    RuntimeError, Value,
};
use flan_fval1::SyntaxLocation;
use flan_parse::{
    BindingInfo, BindingKind, ParseError, ParseMode, ScopeBindings, check_program, parse_program,
    reference_text_of,
};
use flan_util::{Span, Wtf8Buf, Wtf8String, content_of_wtf8, name_text_of_wtf8};
use num_bigint::{BigInt, Sign};

use crate::builtins::{
    MAX_TEXT_LENGTH, ParsedTemplateHole, apply_template_widths, call_builtin_fn, check_class_guard,
    cook_template_pieces, error_message_of_problem, make_error_object, parse_template_hole,
    parse_template_hole_record, render_template_item, resolve_core_source, utf16_code_unit_len,
    validate_error_stack,
};
use crate::methods::{
    array_sparse_map, eval_as, eval_binary, eval_getter, eval_index, eval_method_call, eval_slice,
    eval_unary, extract_dense_array_args, missing_method_error, record_map,
};
use crate::runtime_value::{
    BreakerObject, BuiltinClass, ClassObject, ErrorObject, FunctionImpl, FunctionObject,
    IotaObject, OutputStreamHandle, RuntimeArrayBuilder, RuntimeValue, StreamStyleProvider,
    VarCell, VarCellState,
};

/// Command-line prelude namespace names (`CommandLinePrelude.NAMESPACES`).
const CLI_PRELUDE_NAMESPACES: &[&str] = &["base", "dataFormats", "errors", "implementation", "tty"];

/// Maximum Flan user-function call depth before raising `EngineFailure`
/// (`stackOverflow`), well above the manual's guaranteed 256 while remaining
/// safe on a 1 MiB host thread stack.
const MAX_CALL_DEPTH: usize = 512;

/// Error returned while preparing or evaluating a Flan program.
#[derive(Clone, Debug)]
pub enum EvalError {
    /// Parsing or static scope-checking error.
    Parse(ParseError),
    /// Runtime error raised during evaluation.
    Runtime(RuntimeError),
    /// Uncaught Flan `Error` object (from `throw` or converted from a
    /// catalogued runtime error).
    Thrown(Arc<ErrorObject>),
    /// Clean program exit via `intrinsics.exit.break(status)` (0..=255).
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
            Self::Runtime(e) => flan_fval1::format_runtime_error(e, text, default_path),
            Self::Thrown(err_obj) => format_thrown_error(err_obj, text, default_path),
            Self::Exit(code) => format!("Program exited with status {code}."),
            Self::Unsupported(msg) => msg.clone(),
        }
    }

    /// Returns whether this error ends the run (`endsRun` / `endsVat`).
    pub fn ends_run(&self) -> bool {
        match self {
            Self::Parse(e) => e.ends_run(),
            Self::Runtime(e) => e.ends_run(),
            Self::Thrown(_) => false,
            Self::Exit(_) => false,
            Self::Unsupported(_) => false,
        }
    }
}

impl fmt::Display for EvalError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Parse(e) => fmt::Display::fmt(e, f),
            Self::Runtime(e) => f.write_str(&flan_fval1::format_runtime_error(e, None, None)),
            Self::Thrown(err_obj) => f.write_str(&format_thrown_error(err_obj, None, None)),
            Self::Exit(code) => write!(f, "Program exited with status {code}."),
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

fn format_thrown_error(
    err_obj: &ErrorObject,
    text: Option<&str>,
    default_path: Option<&str>,
) -> String {
    let msg = error_message_of_problem(&err_obj.problem);
    // `NotWellFormed` messages are self-located (`FabricError.carrier`).
    let is_self_located = matches!(
        &err_obj.problem,
        RuntimeValue::Data(Value::Pickle(p))
            if p.tag().as_str() == Some("core.problem.NotWellFormed@1")
    );
    if is_self_located {
        return msg;
    }
    let span = first_span_of_stack(&err_obj.stack);
    match span {
        Some(sp) if sp.start.is_some() => {
            let loc = format_span_loc(&sp, text, default_path);
            format!("{loc}: {msg}")
        }
        _ => msg,
    }
}

fn format_span_loc(span: &Span, text: Option<&str>, default_path: Option<&str>) -> String {
    let span_path = span.path.as_deref().or(default_path);
    match (text, span.start) {
        (Some(src), Some(start)) if span.path.is_none() || span.path.as_deref() == default_path => {
            let start_byte = cp_offset_to_byte(src, start);
            let start_loc = SyntaxLocation::from_offset(src, span_path, start_byte);
            let len = span.length.unwrap_or(0);
            if len > 1 {
                let end_byte = cp_offset_to_byte(src, start + len - 1);
                let end_loc = SyntaxLocation::from_offset(src, span_path, end_byte);
                if let (Some(sl), Some(sc), Some(el), Some(ec)) = (
                    start_loc.line,
                    start_loc.column,
                    end_loc.line,
                    end_loc.column,
                ) && el == sl
                    && ec > sc
                {
                    return format!("{start_loc}-{ec}");
                }
            }
            start_loc.to_string()
        }
        (_, Some(start)) => {
            let p = span_path.unwrap_or("program");
            match span.length {
                Some(len) => format!("{p}@{start}+{len}"),
                None => format!("{p}@{start}"),
            }
        }
        _ => span_path.unwrap_or("program").to_string(),
    }
}

fn cp_offset_to_byte(src: &str, cp: usize) -> usize {
    for (count, (byte_idx, _)) in src.char_indices().enumerate() {
        if count == cp {
            return byte_idx;
        }
    }
    src.len()
}

fn first_span_of_stack(stack: &Value) -> Option<Span> {
    let Value::Array(arr) = stack else {
        return None;
    };
    let Value::Record(frame) = arr.get(0)? else {
        return None;
    };
    let Value::Record(span_rec) = frame.get(&Wtf8String::from("span"))? else {
        return None;
    };
    let path = match span_rec.get(&Wtf8String::from("path")) {
        Some(Value::String(s)) => Some(s.as_str().map(str::to_string).unwrap_or_default()),
        _ => None,
    };
    let start = match span_rec.get(&Wtf8String::from("start")) {
        Some(Value::Int(i)) => usize::try_from(i.as_bigint()).ok(),
        _ => None,
    };
    let length = match span_rec.get(&Wtf8String::from("length")) {
        Some(Value::Int(i)) => usize::try_from(i.as_bigint()).ok(),
        _ => None,
    };
    Some(Span {
        path,
        start,
        length,
    })
}

/// Host grants supplied to a [`Session`].
pub struct HostGrants {
    /// Writer backing the `stdout` grant.
    pub stdout_writer: Box<dyn Write + Send>,
    /// Whether `stdout` targets a terminal.
    pub stdout_is_tty: bool,
    /// Optional terminal column width for `stdout`.
    pub stdout_cols: Option<usize>,
    /// Optional default `--tty` style provider for `stdout`.
    pub stdout_style: Option<StreamStyleProvider>,
    /// Writer backing the `stderr` grant.
    pub stderr_writer: Box<dyn Write + Send>,
    /// Whether `stderr` targets a terminal.
    pub stderr_is_tty: bool,
    /// Optional terminal column width for `stderr`.
    pub stderr_cols: Option<usize>,
    /// Optional default `--tty` style provider for `stderr`.
    pub stderr_style: Option<StreamStyleProvider>,
    /// Program arguments (`args`).
    pub args: Vec<String>,
    /// Full process argv (`argv`).
    pub argv: Vec<String>,
    /// Environment variables (`env`).
    pub env: BTreeMap<String, String>,
}

/// Persistent Flan evaluation session holding the universal prelude, host
/// grants (`stdout`, `stderr`, `args`, `argv`, `env`), persistent REPL
/// top-level `const`/`let`/`fn`/`import` bindings, automatic REPL `_` value,
/// the vat's `exit` breaker, and the vat's `iota` counter.
pub struct Session {
    prelude: HashMap<Wtf8String, RuntimeValue>,
    universal_prelude_scope: ScopeBindings,
    cli_prelude_scope: ScopeBindings,
    grants: HashMap<Wtf8String, RuntimeValue>,
    grants_scope: ScopeBindings,
    top_level: HashMap<Wtf8String, VarCell>,
    top_level_scope: ScopeBindings,
    fn_run_cells: Vec<Weak<Mutex<VarCellState>>>,
    auto_last_value: bool,
    last_value: Option<RuntimeValue>,
    exit_breaker: Arc<BreakerObject>,
    next_iota_id: i64,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.exit_breaker.finish();
        for weak in &self.fn_run_cells {
            if let Some(state) = weak.upgrade() {
                let mut g = state.lock().expect("var cell lock");
                g.value = None;
                g.guard = None;
            }
        }
        for cell in self.top_level.values() {
            cell.clear();
        }
    }
}

impl Session {
    /// Creates a new session with explicit host grants.
    pub fn with_grants(host: HostGrants) -> Self {
        let mut prelude = HashMap::new();
        let mut universal_prelude_scope = HashMap::new();

        for &cls in BuiltinClass::PRELUDE {
            let name = Wtf8String::from(cls.name());
            prelude.insert(name.clone(), RuntimeValue::Class(ClassObject::Class(cls)));
            universal_prelude_scope.insert(
                name,
                BindingInfo {
                    kind: BindingKind::Prelude,
                },
            );
        }

        // Vat-scoped built-in objects get non-negative sequence numbers
        // starting at 0 (`intrinsics`, `stdout`, `stderr`, `exit`).
        let intrinsics_id = 0;
        let stdout_id = 1;
        let stderr_id = 2;
        let exit_id = 3;

        let intr_key = Wtf8String::from("intrinsics");
        prelude.insert(intr_key.clone(), RuntimeValue::Intrinsics(intrinsics_id));
        universal_prelude_scope.insert(
            intr_key,
            BindingInfo {
                kind: BindingKind::Prelude,
            },
        );

        let mut cli_prelude_scope = universal_prelude_scope.clone();
        for &ns in CLI_PRELUDE_NAMESPACES {
            cli_prelude_scope.insert(
                Wtf8String::from(ns),
                BindingInfo {
                    kind: BindingKind::Namespace {
                        source: Wtf8String::from(format!("core:{ns}")),
                    },
                },
            );
        }

        let stdout = OutputStreamHandle::with_default_style(
            stdout_id,
            "stdout",
            host.stdout_writer,
            host.stdout_is_tty,
            host.stdout_cols,
            host.stdout_style,
        );
        let stderr = OutputStreamHandle::with_default_style(
            stderr_id,
            "stderr",
            host.stderr_writer,
            host.stderr_is_tty,
            host.stderr_cols,
            host.stderr_style,
        );

        let args_val = Value::Array(FabricArray::from_values(
            host.args.into_iter().map(Value::string).collect(),
        ));
        let argv_val = Value::Array(FabricArray::from_values(
            host.argv.into_iter().map(Value::string).collect(),
        ));
        let mut env_map = BTreeMap::new();
        for (k, v) in host.env {
            let wk = Wtf8String::from(k.as_str());
            if wk.code_point_len() <= MAX_SYMBOL_LENGTH {
                env_map.insert(wk, Value::string(v));
            }
        }
        let env_val = Value::Record(
            FabricRecord::from_map(env_map).expect("env keys validated against MAX_SYMBOL_LENGTH"),
        );

        let mut grants = HashMap::new();
        let mut grants_scope = HashMap::new();
        for (name, val) in [
            ("stdout", RuntimeValue::OutputStream(stdout)),
            ("stderr", RuntimeValue::OutputStream(stderr)),
            ("args", RuntimeValue::Data(args_val)),
            ("argv", RuntimeValue::Data(argv_val)),
            ("env", RuntimeValue::Data(env_val)),
        ] {
            let k = Wtf8String::from(name);
            grants.insert(k.clone(), val);
            grants_scope.insert(
                k,
                BindingInfo {
                    kind: BindingKind::Grant,
                },
            );
        }

        let exit_breaker = Arc::new(BreakerObject::new(
            IotaObject {
                id: exit_id,
                name: Some(Wtf8String::from("exit")),
            },
            Some(Wtf8String::from("exit")),
            true,
        ));

        Self {
            prelude,
            universal_prelude_scope,
            cli_prelude_scope,
            grants,
            grants_scope,
            top_level: HashMap::new(),
            top_level_scope: HashMap::new(),
            fn_run_cells: Vec::new(),
            auto_last_value: true,
            last_value: None,
            exit_breaker,
            next_iota_id: 4,
        }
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
            stdout_writer,
            stdout_is_tty,
            stdout_cols,
            stdout_style: None,
            stderr_writer,
            stderr_is_tty,
            stderr_cols,
            stderr_style: None,
            args: Vec::new(),
            argv: Vec::new(),
            env: BTreeMap::new(),
        })
    }

    /// Allocates the next vat-scoped `iota` sequence number.
    fn next_iota(&mut self, name: Option<Wtf8String>) -> IotaObject {
        let id = self.next_iota_id;
        self.next_iota_id += 1;
        IotaObject { id, name }
    }

    /// Parses, statically checks, and evaluates `source` in `mode`, returning
    /// the program's result (`None` for `void` or a block without `=>`).
    pub fn eval(
        &mut self,
        source: &str,
        path: Option<&str>,
        mode: ParseMode,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        if matches!(mode, ParseMode::Program | ParseMode::Eval)
            && source.trim_start().starts_with("fval1:")
        {
            return Err(EvalError::Parse(ParseError::Unsupported(
                "Serialized `fval1:` AST programs are not supported yet.".into(),
            )));
        }

        let prelude_scope = match mode {
            ParseMode::Program => &self.universal_prelude_scope,
            ParseMode::Eval | ParseMode::Repl => &self.cli_prelude_scope,
        };
        let empty = HashMap::new();
        let top_scope = if mode == ParseMode::Repl {
            &self.top_level_scope
        } else {
            &empty
        };

        let program = parse_program(source, path, mode, prelude_scope, top_scope)?;

        let mut grants_with_auto = self.grants_scope.clone();
        if mode == ParseMode::Repl {
            grants_with_auto.insert(
                Wtf8String::from("_"),
                BindingInfo {
                    kind: BindingKind::Grant,
                },
            );
        }

        check_program(
            &program,
            source,
            path,
            mode,
            prelude_scope,
            &grants_with_auto,
            top_scope,
        )?;

        self.run_ast(&program, path.map(str::to_string), mode == ParseMode::Repl)
    }

    fn run_ast(
        &mut self,
        program: &Program,
        source_path: Option<String>,
        is_repl: bool,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        // Resolve imports first (matching `Translator.importBindingsOf`).
        let intrinsics_val = self
            .prelude
            .get(&Wtf8String::from("intrinsics"))
            .expect("intrinsics in prelude")
            .clone();
        let mut import_cells: Vec<(Wtf8String, VarCell)> = Vec::new();
        let mut repl_namespaces: Vec<(Wtf8String, Wtf8String)> = Vec::new();

        for decl in &program.imports {
            let source_str = decl.source.as_str().unwrap_or("");
            let resolved = source_str
                .strip_prefix("core:")
                .and_then(|rest| resolve_core_source(rest, &intrinsics_val));
            let Some(rec_val) = resolved else {
                return Err(EvalError::Runtime(
                    RuntimeError::new(Problem::ImportNoSource {
                        source: decl.source.clone(),
                        span: Some(decl.span.clone()),
                    })
                    .with_span(decl.span.clone()),
                ));
            };
            let members = record_map(&rec_val);
            if let Some(ref ns) = decl.namespace
                && decl.span.start.is_some()
            {
                repl_namespaces.push((ns.clone(), decl.source.clone()));
            }
            for binding in &decl.bindings {
                let Some(val) = members.get(&binding.key) else {
                    if let Some(ref ns) = decl.namespace {
                        let ref_text = format!(
                            "{}.{}",
                            reference_text_of(ns),
                            name_text_of_wtf8(&binding.key)
                        );
                        let err_span = if binding.span.start.is_some() {
                            binding.span.clone()
                        } else {
                            decl.span.clone()
                        };
                        return Err(EvalError::Runtime(
                            RuntimeError::new(Problem::ImportNoNamespaceName {
                                reference: Wtf8String::from(ref_text),
                                name: binding.key.clone(),
                                source: decl.source.clone(),
                                span: Some(err_span.clone()),
                            })
                            .with_span(err_span),
                        ));
                    }
                    return Err(EvalError::Runtime(
                        RuntimeError::new(Problem::ImportNoName {
                            name: binding.key.clone(),
                            source: decl.source.clone(),
                            span: Some(decl.span.clone()),
                        })
                        .with_span(decl.span.clone()),
                    ));
                };
                import_cells.push((
                    binding.name.clone(),
                    VarCell::new(BindingKind::Const, Some(val.clone()), None, None, true),
                ));
            }
        }

        // Check `MutableGuard` statically across the program before executing
        // (matching `Translator`'s translation-time guard-name check).
        check_mutable_guards(
            program,
            if is_repl {
                Some(&self.top_level_scope)
            } else {
                None
            },
        )?;

        let mut undo_log: Vec<(Wtf8String, Option<RuntimeValue>)> = Vec::new();
        let mut undo_seen: HashSet<Wtf8String> = HashSet::new();
        let mut entry_top_order: Vec<Wtf8String> = Vec::new();

        let mut top_scope_map: HashMap<Wtf8String, VarCell> = HashMap::new();
        for (name, cell) in import_cells {
            entry_top_order.push(name.clone());
            top_scope_map.insert(name, cell);
        }

        let eval_res = {
            let mut ctx = EvalCtx {
                session: self,
                is_repl,
                source_path,
                scopes: vec![top_scope_map],
                entry_top_order: &mut entry_top_order,
                undo_log: &mut undo_log,
                undo_seen: &mut undo_seen,
                call_frames: Vec::new(),
                current_call_site: None,
            };
            let res = ctx.eval_program(program);
            let staged_top = ctx.scopes.pop().expect("top scope present");
            (res, staged_top)
        };

        match eval_res {
            (Ok(val), staged_top) => {
                if is_repl {
                    let underscore = Wtf8String::from("_");
                    for name in entry_top_order {
                        if let Some(cell) = staged_top.get(&name) {
                            if name == underscore {
                                self.auto_last_value = false;
                            }
                            self.top_level_scope
                                .insert(name.clone(), BindingInfo { kind: cell.kind() });
                            self.top_level.insert(name, cell.clone());
                        }
                    }
                    for (ns, source) in repl_namespaces {
                        self.top_level_scope.insert(
                            ns,
                            BindingInfo {
                                kind: BindingKind::Namespace { source },
                            },
                        );
                    }
                    if self.auto_last_value
                        && let Some(ref v) = val
                    {
                        self.last_value = Some(v.clone());
                    }
                }
                Ok(val)
            }
            (Err(flow), _staged_top) => {
                let err = match flow {
                    EvalFlow::Break { breaker, value } => {
                        if Arc::ptr_eq(&breaker, &self.exit_breaker) {
                            self.exit_breaker.finish();
                            let status = match value {
                                None => 0u8,
                                Some(RuntimeValue::Data(Value::Int(ref k))) => {
                                    u8::try_from(k.as_bigint()).unwrap_or(0)
                                }
                                _ => 0u8,
                            };
                            EvalError::Exit(status)
                        } else {
                            EvalError::Runtime(RuntimeError::new(Problem::BreakerFinished {
                                breaker_name: breaker.binding_name.clone(),
                            }))
                        }
                    }
                    EvalFlow::Err { err, carrier } => {
                        if let Some(err_obj) = carrier {
                            EvalError::Thrown(err_obj)
                        } else {
                            err
                        }
                    }
                };
                if is_repl && err.ends_run() {
                    for (name, old_val) in undo_log.into_iter().rev() {
                        if let Some(cell) = self.top_level.get(&name) {
                            cell.set_value(old_val);
                        }
                    }
                }
                Err(err)
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Static `MutableGuard` check (`Translator.js`)
// ---------------------------------------------------------------------------

fn check_mutable_guards(
    program: &Program,
    prior_top: Option<&ScopeBindings>,
) -> Result<(), EvalError> {
    enum WalkItem<'a> {
        EnterScope,
        LeaveScope,
        Declare(Wtf8String, bool), // (name, is_mutable)
        Stmt(&'a Statement),
        Expr(&'a Expr),
        Guard(&'a GuardRef),
        FnDef(&'a FnDef),
    }

    let mut scopes: Vec<HashMap<Wtf8String, bool>> = Vec::new();
    let mut root = HashMap::new();
    if let Some(prior) = prior_top {
        for (name, info) in prior {
            root.insert(name.clone(), matches!(info.kind, BindingKind::Let { .. }));
        }
    }
    for decl in &program.imports {
        for b in &decl.bindings {
            root.insert(b.name.clone(), false);
        }
    }
    scopes.push(root);

    let mut work: Vec<WalkItem<'_>> = Vec::new();
    if let Some(res) = &program.result {
        work.push(WalkItem::Expr(&res.expr));
    }
    for stmt in program.statements.iter().rev() {
        work.push(WalkItem::Stmt(stmt));
    }

    while let Some(item) = work.pop() {
        match item {
            WalkItem::EnterScope => scopes.push(HashMap::new()),
            WalkItem::LeaveScope => {
                scopes.pop();
            }
            WalkItem::Declare(name, is_mut) => {
                if let Some(top) = scopes.last_mut() {
                    top.insert(name, is_mut);
                }
            }
            WalkItem::Guard(g) => {
                let is_mut = scopes
                    .iter()
                    .rev()
                    .find_map(|sc| sc.get(&g.name).copied())
                    .unwrap_or(false);
                if is_mut {
                    return Err(EvalError::Runtime(
                        RuntimeError::new(Problem::MutableGuard {
                            reference: Wtf8String::from(reference_text_of(&g.name)),
                            span: Some(g.span.clone()),
                        })
                        .with_span(g.span.clone()),
                    ));
                }
            }
            WalkItem::Stmt(stmt) => match stmt {
                Statement::Const {
                    name, guard, value, ..
                } => {
                    work.push(WalkItem::Declare(name.clone(), false));
                    work.push(WalkItem::Expr(value));
                    if let Some(g) = guard {
                        work.push(WalkItem::Guard(g));
                    }
                }
                Statement::Let {
                    name, guard, value, ..
                } => {
                    work.push(WalkItem::Declare(name.clone(), true));
                    if let Some(v) = value {
                        work.push(WalkItem::Expr(v));
                    }
                    if let Some(g) = guard {
                        work.push(WalkItem::Guard(g));
                    }
                }
                Statement::Fn(def) => {
                    if let Some(ref name) = def.name {
                        work.push(WalkItem::Declare(name.clone(), false));
                    }
                    work.push(WalkItem::FnDef(def));
                }
                Statement::Assign { value, .. } => work.push(WalkItem::Expr(value)),
                Statement::Expr(e) => work.push(WalkItem::Expr(e)),
            },
            WalkItem::FnDef(def) => {
                // Guards are evaluated in the enclosing scope; body in inner scope.
                work.push(WalkItem::LeaveScope);
                work.push(WalkItem::Expr(&def.body));
                for p in &def.params {
                    if let Some(ref pname) = p.name {
                        work.push(WalkItem::Declare(pname.clone(), false));
                    }
                }
                let own_name = def
                    .name
                    .clone()
                    .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
                work.push(WalkItem::Declare(own_name, false));
                work.push(WalkItem::EnterScope);
                match &def.result_guard {
                    Some(ResultGuard::Guard(guard)) | Some(ResultGuard::Optional { guard, .. }) => {
                        work.push(WalkItem::Guard(guard));
                    }
                    _ => {}
                }
                for p in def.params.iter().rev() {
                    if let Some(ref g) = p.guard {
                        work.push(WalkItem::Guard(g));
                    }
                }
            }
            WalkItem::Expr(expr) => match expr {
                Expr::Literal { .. } | Expr::Void { .. } | Expr::Var { .. } => {}
                Expr::Unary { operand, .. } | Expr::IsPresent { expr: operand, .. } => {
                    work.push(WalkItem::Expr(operand));
                }
                Expr::Binary { left, right, .. } => {
                    work.push(WalkItem::Expr(right));
                    work.push(WalkItem::Expr(left));
                }
                Expr::VoidWrangler { operands, .. } => {
                    for op in operands.iter().rev() {
                        work.push(WalkItem::Expr(op));
                    }
                }
                Expr::If {
                    test,
                    then_branch,
                    else_branch,
                    ..
                } => {
                    if let Some(eb) = else_branch {
                        work.push(WalkItem::Expr(eb));
                    }
                    work.push(WalkItem::Expr(then_branch));
                    work.push(WalkItem::Expr(test));
                }
                Expr::Block {
                    breaker,
                    statements,
                    result,
                    ..
                } => {
                    work.push(WalkItem::LeaveScope);
                    if let Some(res) = result {
                        work.push(WalkItem::Expr(&res.expr));
                    }
                    for s in statements.iter().rev() {
                        work.push(WalkItem::Stmt(s));
                    }
                    if let Some(b) = breaker {
                        work.push(WalkItem::Declare(b.clone(), false));
                    }
                    work.push(WalkItem::EnterScope);
                }
                Expr::Loop { body, .. } => work.push(WalkItem::Expr(body)),
                Expr::Try {
                    body,
                    catch_binding,
                    handler,
                    finally_block,
                    ..
                } => {
                    if let Some(f) = finally_block {
                        work.push(WalkItem::Expr(f));
                    }
                    if let Some(c) = handler {
                        work.push(WalkItem::LeaveScope);
                        work.push(WalkItem::Expr(c));
                        if let Some(cb) = catch_binding {
                            work.push(WalkItem::Declare(cb.name.clone(), false));
                        }
                        work.push(WalkItem::EnterScope);
                    }
                    work.push(WalkItem::Expr(body));
                }
                Expr::Throw {
                    problem, keywords, ..
                } => {
                    if let Some(kws) = keywords {
                        for arg in kws.iter().rev() {
                            push_call_arg_exprs(arg, &mut work);
                        }
                    }
                    work.push(WalkItem::Expr(problem));
                }
                Expr::Fn(def) => work.push(WalkItem::FnDef(def)),
                Expr::Get { target, .. } => work.push(WalkItem::Expr(target)),
                Expr::MethodCall { target, args, .. } | Expr::Call { target, args, .. } => {
                    for a in args.iter().rev() {
                        push_call_arg_exprs(a, &mut work);
                    }
                    work.push(WalkItem::Expr(target));
                }
                Expr::ApplyMessage {
                    target, message, ..
                } => {
                    work.push(WalkItem::Expr(message));
                    work.push(WalkItem::Expr(target));
                }
                Expr::MessageLiteral { name, args, .. } => {
                    for a in args.iter().rev() {
                        push_call_arg_exprs(a, &mut work);
                    }
                    if let MessageName::Computed(e) = name {
                        work.push(WalkItem::Expr(e));
                    }
                }
                Expr::Index { target, key, .. } => {
                    work.push(WalkItem::Expr(key));
                    work.push(WalkItem::Expr(target));
                }
                Expr::Slice {
                    target, start, end, ..
                } => {
                    if let Some(e) = end {
                        work.push(WalkItem::Expr(e));
                    }
                    if let Some(s) = start {
                        work.push(WalkItem::Expr(s));
                    }
                    work.push(WalkItem::Expr(target));
                }
                Expr::Array { items, .. } => {
                    for it in items.iter().rev() {
                        match it {
                            ArrayItem::Element(e)
                            | ArrayItem::OptionalElement { expr: e, .. }
                            | ArrayItem::HoleRun { count: e, .. }
                            | ArrayItem::Spread { expr: e, .. } => work.push(WalkItem::Expr(e)),
                            ArrayItem::LitHoles { .. } => {}
                            ArrayItem::Indexed { index, value, .. } => {
                                match value.as_ref() {
                                    IndexedValue::Expr(v)
                                    | IndexedValue::Optional { expr: v, .. } => {
                                        work.push(WalkItem::Expr(v));
                                    }
                                    IndexedValue::Hole(_) => {}
                                }
                                work.push(WalkItem::Expr(index));
                            }
                        }
                    }
                }
                Expr::Record { entries, .. } => {
                    for it in entries.iter().rev() {
                        match it {
                            RecordItem::Spread { expr, .. } => work.push(WalkItem::Expr(expr)),
                            RecordItem::Entry(entry) => {
                                match &entry.value {
                                    RecordValue::Expr(v) | RecordValue::Optional(v) => {
                                        work.push(WalkItem::Expr(v));
                                    }
                                    RecordValue::Delete(_) => {}
                                }
                                if let RecordKey::Computed(k) = &entry.key {
                                    work.push(WalkItem::Expr(k));
                                }
                            }
                        }
                    }
                }
                Expr::Pickle { tag, payload, .. } => {
                    work.push(WalkItem::Expr(payload));
                    if let PickleTag::Computed(te) = tag {
                        work.push(WalkItem::Expr(te));
                    }
                }
                Expr::Template { holes, .. } => {
                    for h in holes.iter().rev() {
                        for kw in h.keywords.iter().rev() {
                            push_call_arg_exprs(kw, &mut work);
                        }
                        work.push(WalkItem::Expr(&h.value));
                    }
                }
            },
        }
    }

    fn push_call_arg_exprs<'a>(arg: &'a CallArg, work: &mut Vec<WalkItem<'a>>) {
        match arg {
            CallArg::Positional(e)
            | CallArg::OptionalPositional { expr: e, .. }
            | CallArg::Spread { expr: e, .. }
            | CallArg::KeywordSpread { expr: e, .. } => work.push(WalkItem::Expr(e)),
            CallArg::Keyword { key, value, .. } => {
                match value.as_ref() {
                    KeywordArgValue::Expr(v) | KeywordArgValue::Optional { expr: v, .. } => {
                        work.push(WalkItem::Expr(v));
                    }
                }
                if let RecordKey::Computed(k) = key {
                    work.push(WalkItem::Expr(k));
                }
            }
        }
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Evaluator state, frames, and flow control
// ---------------------------------------------------------------------------

enum EvalFlow {
    Err {
        err: EvalError,
        carrier: Option<Arc<ErrorObject>>,
    },
    Break {
        breaker: Arc<BreakerObject>,
        value: Option<RuntimeValue>,
    },
}

impl EvalFlow {
    fn from_err(err: EvalError) -> Self {
        Self::Err { err, carrier: None }
    }

    fn from_runtime(err: RuntimeError) -> Self {
        Self::Err {
            err: EvalError::Runtime(err),
            carrier: None,
        }
    }

    fn from_thrown(err_obj: Arc<ErrorObject>) -> Self {
        Self::Err {
            err: EvalError::Thrown(err_obj.clone()),
            carrier: Some(err_obj),
        }
    }

    fn ends_vat(&self) -> bool {
        match self {
            Self::Break { .. } => false,
            Self::Err { err, .. } => err.ends_run(),
        }
    }
}

impl From<EvalError> for EvalFlow {
    fn from(err: EvalError) -> Self {
        match err {
            EvalError::Thrown(obj) => Self::from_thrown(obj),
            other => Self::from_err(other),
        }
    }
}

impl From<RuntimeError> for EvalFlow {
    fn from(err: RuntimeError) -> Self {
        Self::from_runtime(err)
    }
}

struct ActiveCallFrame {
    name: Option<Wtf8String>,
    call_site: Option<Span>,
}

struct EvalCtx<'a> {
    session: &'a mut Session,
    is_repl: bool,
    source_path: Option<String>,
    scopes: Vec<HashMap<Wtf8String, VarCell>>,
    entry_top_order: &'a mut Vec<Wtf8String>,
    undo_log: &'a mut Vec<(Wtf8String, Option<RuntimeValue>)>,
    undo_seen: &'a mut HashSet<Wtf8String>,
    call_frames: Vec<ActiveCallFrame>,
    current_call_site: Option<Span>,
}

/// Accumulated positional & keyword arguments for a call, message literal,
/// template hole, or braced `throw`.
struct CallArgAcc {
    positional: Vec<RuntimeValue>,
    pos_spans: Vec<Span>,
    keywords: BTreeMap<Wtf8String, RuntimeValue>,
}

impl CallArgAcc {
    fn new() -> Self {
        Self {
            positional: Vec::new(),
            pos_spans: Vec::new(),
            keywords: BTreeMap::new(),
        }
    }
}

enum CallArgStage<'a> {
    Positional {
        optional: bool,
        arg_span: &'a Span,
    },
    Spread {
        spread_span: &'a Span,
        expr_span: &'a Span,
    },
    KeywordKey {
        key_span: &'a Span,
        val: &'a KeywordArgValue,
    },
    KeywordVal {
        key: RecordEntryKey<'a>,
        optional: bool,
        val_span: &'a Span,
    },
    KeywordSpread {
        expr_span: &'a Span,
    },
}

enum CallKind<'a> {
    Method {
        receiver: RuntimeValue,
        name: &'a Wtf8String,
        is_escape_break: bool,
    },
    Direct {
        receiver: RuntimeValue,
    },
    MessageLiteral {
        name: Wtf8String,
    },
    ThrowBraced {
        problem: RuntimeValue,
    },
    TemplateHoleKeywords {
        pieces: &'a [Wtf8String],
        holes: &'a [TemplateHole],
        hole_idx: usize,
        cooked_pieces: Vec<Wtf8String>,
        rendered_holes: Vec<Wtf8String>,
        hole_value: Option<RuntimeValue>,
        hole_value_span: &'a Span,
        tpl_span: &'a Span,
    },
}

enum TryPending {
    Value(Option<RuntimeValue>),
    Flow(EvalFlow),
}

// Explicit continuation frames for iterative evaluation.
enum Frame<'a> {
    Block {
        stmts: &'a [Statement],
        next_stmt: usize,
        result: Option<&'a BlockResult>,
        push_scope: bool,
        breaker: Option<Arc<BreakerObject>>,
        span: &'a Span,
    },
    BlockResult {
        optional: bool,
        expr_span: &'a Span,
        pop_scope: bool,
        breaker: Option<Arc<BreakerObject>>,
        block_span: &'a Span,
    },
    Loop {
        body: &'a Expr,
    },
    TryBody {
        catch_binding: Option<&'a CatchBinding>,
        catch_block: Option<&'a Expr>,
        finally_block: Option<&'a Expr>,
        span: &'a Span,
    },
    TryCatch {
        has_scope: bool,
        finally_block: Option<&'a Expr>,
        span: &'a Span,
    },
    TryFinally {
        pending: TryPending,
        span: &'a Span,
    },
    Const {
        name: &'a Wtf8String,
        optional: bool,
        guard: Option<(RuntimeValue, Span)>,
        value_span: &'a Span,
        stmt_span: &'a Span,
    },
    Let {
        name: &'a Wtf8String,
        optional: bool,
        guard: Option<(RuntimeValue, Span)>,
        value_span: &'a Span,
        stmt_span: &'a Span,
    },
    Assign {
        name: &'a Wtf8String,
        name_span: &'a Span,
        optional: bool,
        op: Option<CompoundOp>,
        lhs_val: Option<RuntimeValue>,
        value_span: &'a Span,
        stmt_span: &'a Span,
    },
    Unary {
        op: UnaryOp,
        span: &'a Span,
    },
    IsPresent,
    BinaryLeft {
        op: BinaryOp,
        left_span: &'a Span,
        right: &'a Expr,
        span: &'a Span,
    },
    BinaryRight {
        op: BinaryOp,
        left_val: RuntimeValue,
        right_span: &'a Span,
        span: &'a Span,
    },
    LogicalLeft {
        is_and: bool,
        left_span: &'a Span,
        right: &'a Expr,
    },
    LogicalRight {
        right_span: &'a Span,
    },
    VoidWrangler {
        operands: &'a [Expr],
        next_idx: usize,
    },
    IfTest {
        test_span: &'a Span,
        then_branch: &'a Expr,
        else_branch: Option<&'a Expr>,
    },
    Get {
        name: &'a Wtf8String,
        span: &'a Span,
    },
    CallTarget {
        method_name: Option<&'a Wtf8String>,
        is_escape_break: bool,
        args: &'a [CallArg],
        span: &'a Span,
    },
    MessageNameComputed {
        name_span: &'a Span,
        args: &'a [CallArg],
        span: &'a Span,
    },
    ApplyMessageTarget {
        message: &'a Expr,
        span: &'a Span,
    },
    ApplyMessageMsg {
        receiver: RuntimeValue,
        msg_span: &'a Span,
        span: &'a Span,
    },
    CallArgs {
        kind: CallKind<'a>,
        args: &'a [CallArg],
        next_arg: usize,
        stage: CallArgStage<'a>,
        acc: CallArgAcc,
        span: &'a Span,
    },
    IndexTarget {
        key: &'a Expr,
        span: &'a Span,
    },
    IndexKey {
        receiver: RuntimeValue,
        key_span: &'a Span,
        span: &'a Span,
    },
    SliceTarget {
        start: Option<&'a Expr>,
        end: Option<&'a Expr>,
        exclusive: bool,
        span: &'a Span,
    },
    SliceStart {
        receiver: RuntimeValue,
        start_span: &'a Span,
        end: Option<&'a Expr>,
        exclusive: bool,
        span: &'a Span,
    },
    SliceEnd {
        receiver: RuntimeValue,
        start_val: Option<RuntimeValue>,
        start_span: Option<&'a Span>,
        end_span: &'a Span,
        exclusive: bool,
        span: &'a Span,
    },
    ThrowProblem {
        problem_span: &'a Span,
        keywords: Option<&'a [CallArg]>,
        span: &'a Span,
    },
    TemplateHoleVal {
        pieces: &'a [Wtf8String],
        holes: &'a [TemplateHole],
        hole_idx: usize,
        cooked_pieces: Vec<Wtf8String>,
        rendered_holes: Vec<Wtf8String>,
        value_span: &'a Span,
        tpl_span: &'a Span,
    },
    Array {
        items: &'a [ArrayItem],
        steps: Vec<ArrayStep>,
        step_idx: usize,
        item_idx: usize,
        cur_kind: ArrayCurKind<'a>,
        pending: Vec<ArrayPendingPart>,
        builder: RuntimeArrayBuilder,
        span: &'a Span,
    },
    Record {
        items: &'a [RecordItem],
        steps: Vec<RecordStep>,
        step_idx: usize,
        item_idx: usize,
        state: RecordCurState<'a>,
        pending_pairs: Vec<(RecordEntryKey<'a>, RuntimeValue)>,
        pending_keys: Vec<RecordEntryKey<'a>>,
        map: BTreeMap<Wtf8String, RuntimeValue>,
        span: &'a Span,
    },
    PickleTag {
        tag_span: &'a Span,
        payload: &'a Expr,
        span: &'a Span,
    },
    PicklePayload {
        tag: PicklePayloadTag,
        payload_span: &'a Span,
        span: &'a Span,
    },
}

enum PicklePayloadTag {
    Static(Wtf8String),
    Computed(RuntimeValue),
}

enum ArrayStepKind {
    Literal,
    Elements,
    InitialHoleRun { hole_span: Span },
    Concat,
    Indexed,
}

struct ArrayStep {
    kind: ArrayStepKind,
    start: usize,
    end: usize,
    call_span: Span,
}

enum ArrayPendingPart {
    Elem(RuntimeValue),
    Holes(usize),
    Spread(RuntimeValue),
    Indexed {
        index: RuntimeValue,
        index_span: Span,
        value: IndexedEvalVal,
    },
}

enum IndexedEvalVal {
    Set(RuntimeValue),
    Optional(Option<RuntimeValue>),
    Hole,
}

enum ArrayCurKind<'a> {
    Element(&'a Span),
    Optional,
    HoleCount {
        count_span: &'a Span,
        hole_span: Span,
    },
    Spread {
        spread_span: &'a Span,
    },
    IndexedIndex {
        index_span: &'a Span,
        value: &'a IndexedValue,
    },
    IndexedVal {
        index_val: RuntimeValue,
        index_span: &'a Span,
        optional: bool,
        val_span: &'a Span,
    },
}

enum RecordStepKind {
    Literal,
    Pairs { method_name: &'static str },
    Removals,
    Opt,
    Spread,
}

struct RecordStep {
    kind: RecordStepKind,
    start: usize,
    end: usize,
    call_span: Span,
}

enum RecordCurState<'a> {
    PairKey {
        key_span: &'a Span,
        val_expr: &'a Expr,
    },
    PairVal {
        key: RecordEntryKey<'a>,
        val_span: &'a Span,
    },
    RemovalKey {
        key_span: &'a Span,
    },
    OptKey {
        key_span: &'a Span,
        val_expr: &'a Expr,
    },
    OptVal {
        key: RecordEntryKey<'a>,
    },
    Spread {
        spread_span: &'a Span,
    },
}

enum RecordEntryKey<'a> {
    Static(Wtf8String),
    Computed {
        val: RuntimeValue,
        key_span: &'a Span,
    },
}

enum EvalAction<'a> {
    Expr(&'a Expr),
    Value(Option<RuntimeValue>),
}

struct PreparedUserCall {
    def: Arc<FnDef>,
    env: HashMap<Wtf8String, VarCell>,
    local_scope: HashMap<Wtf8String, VarCell>,
    result_guard: Option<RuntimeValue>,
    fn_path: Option<String>,
}

struct PendingUserCall {
    func: Arc<FunctionObject>,
    args: Vec<RuntimeValue>,
    keywords: BTreeMap<Wtf8String, RuntimeValue>,
    call_span: Span,
}

enum StepOutcome<'a> {
    Action(EvalAction<'a>),
    CallUser(Box<PendingUserCall>),
}

// ---------------------------------------------------------------------------
// Evaluation core
// ---------------------------------------------------------------------------

impl EvalCtx<'_> {
    fn inherit_span(&self, span: &Span) -> Span {
        if span.path.is_none()
            && let Some(ref p) = self.source_path
        {
            Span {
                path: Some(p.clone()),
                start: span.start,
                length: span.length,
            }
        } else {
            span.clone()
        }
    }

    fn lookup_cell(&self, name: &Wtf8String) -> Option<VarCell> {
        for scope in self.scopes.iter().rev() {
            if let Some(cell) = scope.get(name) {
                return Some(cell.clone());
            }
        }
        if self.is_repl
            && let Some(cell) = self.session.top_level.get(name)
        {
            return Some(cell.clone());
        }
        None
    }

    fn lookup(&self, name: &Wtf8String) -> Option<Option<RuntimeValue>> {
        if let Some(cell) = self.lookup_cell(name) {
            let (val, _init) = cell.get_value();
            return Some(val);
        }
        if let Some(val) = self.session.prelude.get(name) {
            return Some(Some(val.clone()));
        }
        if let Some(val) = self.session.grants.get(name) {
            return Some(Some(val.clone()));
        }
        if self.is_repl && name.as_str() == Some("_") {
            return Some(self.session.last_value.clone());
        }
        None
    }

    fn capture_env(&self) -> HashMap<Wtf8String, VarCell> {
        let mut captured = HashMap::new();
        if self.is_repl {
            for (k, cell) in &self.session.top_level {
                captured.insert(k.clone(), cell.clone());
            }
        }
        for scope in &self.scopes {
            for (k, cell) in scope {
                captured.insert(k.clone(), cell.clone());
            }
        }
        captured
    }

    fn eval_guard_ref(&self, guard: &GuardRef) -> Result<RuntimeValue, EvalFlow> {
        let span = self.inherit_span(&guard.span);
        match self.lookup(&guard.name) {
            Some(Some(val)) => Ok(val),
            Some(None) => Err(EvalFlow::from_runtime(
                RuntimeError::new(Problem::VoidUsed {
                    use_desc: Wtf8String::from("the receiver of a method call"),
                })
                .with_span(span),
            )),
            None => Err(EvalFlow::from_runtime(
                RuntimeError::new(Problem::UnboundVariable {
                    reference: Wtf8String::from(reference_text_of(&guard.name)),
                    span: Some(span.clone()),
                })
                .with_span(span),
            )),
        }
    }

    fn check_guard(
        &mut self,
        guard: &RuntimeValue,
        val: &RuntimeValue,
        span: Option<&Span>,
    ) -> Result<(), EvalFlow> {
        match guard {
            RuntimeValue::Class(_) => check_class_guard(guard, val, span).map_err(EvalFlow::from),
            other => {
                let err = missing_method_error(other, &Wtf8String::from("assertAccepts"));
                let err = if let Some(sp) = span {
                    err.with_span(self.inherit_span(sp))
                } else {
                    err
                };
                Err(EvalFlow::from_runtime(err))
            }
        }
    }

    fn assign_var(
        &mut self,
        name: &Wtf8String,
        value: Option<RuntimeValue>,
        name_span: &Span,
        stmt_span: &Span,
    ) -> Result<(), EvalFlow> {
        let mut target_cell: Option<(VarCell, bool)> = None;
        for scope in self.scopes.iter().rev() {
            if let Some(cell) = scope.get(name) {
                target_cell = Some((cell.clone(), false));
                break;
            }
        }
        if target_cell.is_none()
            && self.is_repl
            && let Some(cell) = self.session.top_level.get(name)
        {
            target_cell = Some((cell.clone(), true));
        }

        let Some((cell, is_prior_top)) = target_cell else {
            return Err(EvalFlow::from_runtime(
                RuntimeError::new(Problem::UnboundVariable {
                    reference: Wtf8String::from(reference_text_of(name)),
                    span: Some(self.inherit_span(name_span)),
                })
                .with_span(self.inherit_span(name_span)),
            ));
        };

        if let Some(ref v) = value {
            let (guard, _gspan) = cell.guard_info();
            if let Some(g) = guard {
                self.check_guard(&g, v, Some(stmt_span))?;
            }
        }

        if is_prior_top && self.undo_seen.insert(name.clone()) {
            let (old_val, _) = cell.get_value();
            self.undo_log.push((name.clone(), old_val));
        }
        cell.set_value(value);
        Ok(())
    }

    fn bind_in_current_scope(&mut self, name: Wtf8String, cell: VarCell) {
        if self.scopes.len() == 1 {
            self.entry_top_order.push(name.clone());
        }
        self.scopes
            .last_mut()
            .expect("at least one scope")
            .insert(name, cell);
    }

    /// Captures the current Flan call stack as a `Value::Array` of `{ span, name? }`
    /// records (`Frames.capture`).
    fn capture_stack(&self, site: Option<&Span>) -> Value {
        let mut raw_frames: Vec<(Option<Span>, Option<Wtf8String>)> = Vec::new();
        let top_name = self.call_frames.last().and_then(|f| f.name.clone());
        raw_frames.push((site.map(|s| self.inherit_span(s)), top_name));

        let mut i = self.call_frames.len();
        while i > 0 {
            i -= 1;
            let frame = &self.call_frames[i];
            let Some(ref call_site) = frame.call_site else {
                break;
            };
            let caller_name = if i > 0 {
                self.call_frames[i - 1].name.clone()
            } else {
                None
            };
            raw_frames.push((Some(call_site.clone()), caller_name));
        }

        let mut records = Vec::with_capacity(raw_frames.len());
        for (span_opt, name_opt) in raw_frames {
            let mut span_fields = BTreeMap::new();
            if let Some(sp) = span_opt {
                if let Some(len) = sp.length {
                    span_fields.insert(Wtf8String::from("length"), Value::int(len));
                }
                if let Some(path) = sp.path {
                    span_fields.insert(Wtf8String::from("path"), Value::string(path));
                }
                if let Some(start) = sp.start {
                    span_fields.insert(Wtf8String::from("start"), Value::int(start));
                }
            }
            let span_val = Value::Record(FabricRecord::from_map(span_fields).expect("valid span"));
            let mut frame_fields = BTreeMap::new();
            if let Some(name) = name_opt
                && let Ok(sym) = FabricSymbol::new(name)
            {
                frame_fields.insert(Wtf8String::from("name"), Value::Symbol(sym));
            }
            frame_fields.insert(Wtf8String::from("span"), span_val);
            records.push(Value::Record(
                FabricRecord::from_map(frame_fields).expect("valid frame"),
            ));
        }

        Value::Array(FabricArray::from_values(records))
    }

    /// Converts a catchable `EvalFlow::Err` into an `Arc<ErrorObject>` with
    /// captured stack (matching `ErrorValues.carrierOf`). Returns `None` for
    /// `Break`, `ends_run` errors, or non-catchable errors.
    fn catchable_error_of(&mut self, flow: &mut EvalFlow) -> Option<Arc<ErrorObject>> {
        let EvalFlow::Err { err, carrier } = flow else {
            return None;
        };
        if err.ends_run() {
            return None;
        }
        if let Some(obj) = carrier.as_ref() {
            return Some(obj.clone());
        }
        let err_obj = match err {
            EvalError::Thrown(obj) => obj.clone(),
            EvalError::Runtime(rt) => {
                let problem = RuntimeValue::Data(Value::Pickle(rt.problem().clone()));
                let site = rt.span().cloned();
                let stack = self.capture_stack(site.as_ref());
                let iota_id = self.session.next_iota(None).id;
                make_error_object(iota_id, problem, None, stack)
            }
            _ => return None,
        };
        *carrier = Some(err_obj.clone());
        Some(err_obj)
    }

    fn eval_program<'a>(&mut self, program: &'a Program) -> Result<Option<RuntimeValue>, EvalFlow> {
        static EMPTY_SPAN: Span = Span {
            path: None,
            start: None,
            length: None,
        };
        let mut frames: Vec<Frame<'a>> = Vec::new();
        let action = if program.is_single_expr {
            if let Some(Statement::Expr(expr)) = program.statements.first() {
                EvalAction::Expr(expr)
            } else {
                return Ok(None);
            }
        } else {
            frames.push(Frame::Block {
                stmts: &program.statements,
                next_stmt: 0,
                result: program.result.as_ref(),
                push_scope: false,
                breaker: None,
                span: &EMPTY_SPAN,
            });
            EvalAction::Value(None)
        };
        self.eval_loop(frames, action)
    }

    /// Evaluates a single expression iteratively on an explicit frame stack,
    /// handling `Block` breakers and `Try`/`Catch`/`Finally` unwinding.
    ///
    /// Keeps its own Rust stack frame tiny by delegating stepping and unwinding
    /// to `#[inline(never)]` helpers and trampolining user-function calls so
    /// 512+ levels of Flan recursion fit easily on a 1 MiB debug stack.
    #[inline(never)]
    fn eval_loop<'a>(
        &mut self,
        mut frames: Vec<Frame<'a>>,
        action: EvalAction<'a>,
    ) -> Result<Option<RuntimeValue>, EvalFlow> {
        let mut action = Some(action);
        loop {
            let step_res = match action.take().expect("action present") {
                EvalAction::Expr(expr) => {
                    self.step_expr(expr, &mut frames).map(StepOutcome::Action)
                }
                EvalAction::Value(val) => {
                    if frames.is_empty() {
                        return Ok(val);
                    }
                    self.step_frame(val, &mut frames)
                }
            };

            let step_res = match step_res {
                Ok(StepOutcome::Action(next)) => Ok(next),
                Ok(StepOutcome::CallUser(pending)) => {
                    self.call_user_boxed(pending).map(EvalAction::Value)
                }
                Err(flow) => Err(flow),
            };

            match step_res {
                Ok(next) => action = Some(next),
                Err(flow) => {
                    let next = self.unwind_frames(&mut frames, flow)?;
                    action = Some(next);
                }
            }
        }
    }

    #[inline(never)]
    fn call_user_boxed(
        &mut self,
        pending: Box<PendingUserCall>,
    ) -> Result<Option<RuntimeValue>, EvalFlow> {
        let prev_site = self
            .current_call_site
            .replace(self.inherit_span(&pending.call_span));
        let prep_res = self.prepare_user_call(
            &pending.func,
            &pending.args,
            &pending.keywords,
            &pending.call_span,
        );
        let prep = match prep_res {
            Ok(p) => p,
            Err(e) => {
                self.current_call_site = prev_site;
                return Err(e);
            }
        };
        drop(pending);
        let saved_scopes = std::mem::replace(&mut self.scopes, vec![prep.env, prep.local_scope]);
        let saved_path = std::mem::replace(&mut self.source_path, prep.fn_path);
        let site = self.current_call_site.take();
        self.call_frames.push(ActiveCallFrame {
            name: prep.def.name.clone(),
            call_site: site,
        });

        let raw = self.eval_loop(Vec::new(), EvalAction::Expr(&prep.def.body));
        let body_res = self.finish_user_call(&prep.def, prep.result_guard.as_ref(), raw);

        self.call_frames.pop();
        self.current_call_site = prev_site;
        self.scopes = saved_scopes;
        self.source_path = saved_path;
        body_res
    }

    #[inline(never)]
    fn unwind_frames<'a>(
        &mut self,
        frames: &mut Vec<Frame<'a>>,
        flow: EvalFlow,
    ) -> Result<EvalAction<'a>, EvalFlow> {
        let mut pending_flow = Some(flow);
        while let Some(frame) = frames.pop() {
            let mut cur = pending_flow.take().expect("flow active");
            match frame {
                Frame::Block {
                    push_scope,
                    breaker,
                    span,
                    ..
                } => {
                    if push_scope {
                        self.scopes.pop();
                    }
                    if let Some(ref brk) = breaker {
                        brk.finish();
                        if let EvalFlow::Break {
                            breaker: ref target,
                            ref value,
                        } = cur
                            && Arc::ptr_eq(brk, target)
                        {
                            return Ok(EvalAction::Value(value.clone()));
                        }
                    }
                    pending_flow = Some(self.attach_flow_span(cur, span));
                }
                Frame::BlockResult {
                    pop_scope,
                    breaker,
                    block_span,
                    ..
                } => {
                    if pop_scope {
                        self.scopes.pop();
                    }
                    if let Some(ref brk) = breaker {
                        brk.finish();
                        if let EvalFlow::Break {
                            breaker: ref target,
                            ref value,
                        } = cur
                            && Arc::ptr_eq(brk, target)
                        {
                            return Ok(EvalAction::Value(value.clone()));
                        }
                    }
                    pending_flow = Some(self.attach_flow_span(cur, block_span));
                }
                Frame::TryBody {
                    catch_binding,
                    catch_block,
                    finally_block,
                    span,
                } => {
                    if cur.ends_vat() {
                        pending_flow = Some(self.attach_flow_span(cur, span));
                        continue;
                    }
                    if let Some(catch_expr) = catch_block
                        && let Some(err_obj) = self.catchable_error_of(&mut cur)
                    {
                        let has_scope = catch_binding.is_some();
                        if let Some(cb) = catch_binding {
                            let mut sc = HashMap::new();
                            sc.insert(
                                cb.name.clone(),
                                VarCell::new(
                                    BindingKind::Const,
                                    Some(RuntimeValue::Error(err_obj)),
                                    None,
                                    None,
                                    true,
                                ),
                            );
                            self.scopes.push(sc);
                        }
                        frames.push(Frame::TryCatch {
                            has_scope,
                            finally_block,
                            span,
                        });
                        return Ok(EvalAction::Expr(catch_expr));
                    }
                    if let Some(fin_expr) = finally_block {
                        frames.push(Frame::TryFinally {
                            pending: TryPending::Flow(cur),
                            span,
                        });
                        return Ok(EvalAction::Expr(fin_expr));
                    }
                    pending_flow = Some(self.attach_flow_span(cur, span));
                }
                Frame::TryCatch {
                    has_scope,
                    finally_block,
                    span,
                } => {
                    if has_scope {
                        self.scopes.pop();
                    }
                    if cur.ends_vat() {
                        pending_flow = Some(self.attach_flow_span(cur, span));
                        continue;
                    }
                    if let Some(fin_expr) = finally_block {
                        frames.push(Frame::TryFinally {
                            pending: TryPending::Flow(cur),
                            span,
                        });
                        return Ok(EvalAction::Expr(fin_expr));
                    }
                    pending_flow = Some(self.attach_flow_span(cur, span));
                }
                Frame::TryFinally { span, .. } => {
                    pending_flow = Some(self.attach_flow_span(cur, span));
                }
                Frame::Const { stmt_span, .. }
                | Frame::Let { stmt_span, .. }
                | Frame::Assign { stmt_span, .. } => {
                    pending_flow = Some(self.attach_flow_span(cur, stmt_span));
                }
                Frame::CallTarget { span, .. }
                | Frame::CallArgs { span, .. }
                | Frame::ApplyMessageTarget { span, .. }
                | Frame::ApplyMessageMsg { span, .. }
                | Frame::ThrowProblem { span, .. }
                | Frame::SliceTarget { span, .. }
                | Frame::SliceStart { span, .. }
                | Frame::SliceEnd { span, .. }
                | Frame::IndexTarget { span, .. }
                | Frame::IndexKey { span, .. }
                | Frame::Get { span, .. }
                | Frame::Unary { span, .. }
                | Frame::BinaryLeft { span, .. }
                | Frame::BinaryRight { span, .. }
                | Frame::MessageNameComputed { span, .. }
                | Frame::PickleTag { span, .. }
                | Frame::PicklePayload { span, .. } => {
                    pending_flow = Some(self.attach_flow_span(cur, span));
                }
                Frame::TemplateHoleVal { tpl_span, .. } => {
                    pending_flow = Some(self.attach_flow_span(cur, tpl_span));
                }
                _ => {
                    pending_flow = Some(cur);
                }
            }
        }
        Err(pending_flow.expect("uncaught flow"))
    }

    fn attach_flow_span(&self, flow: EvalFlow, fallback: &Span) -> EvalFlow {
        match flow {
            EvalFlow::Err {
                err: EvalError::Runtime(rt),
                carrier: None,
            } if rt.span().is_none() => EvalFlow::Err {
                err: EvalError::Runtime(rt.with_span(self.inherit_span(fallback))),
                carrier: None,
            },
            other => other,
        }
    }

    #[inline(never)]
    fn step_expr<'a>(
        &mut self,
        expr: &'a Expr,
        frames: &mut Vec<Frame<'a>>,
    ) -> Result<EvalAction<'a>, EvalFlow> {
        match expr {
            Expr::Literal { value, .. } => {
                Ok(EvalAction::Value(Some(RuntimeValue::Data(value.clone()))))
            }
            Expr::Void { .. } => Ok(EvalAction::Value(None)),
            Expr::Var { name, span } => match self.lookup(name) {
                Some(val) => Ok(EvalAction::Value(val)),
                None => Err(EvalFlow::from_runtime(
                    RuntimeError::new(Problem::UnboundVariable {
                        reference: Wtf8String::from(reference_text_of(name)),
                        span: Some(self.inherit_span(span)),
                    })
                    .with_span(self.inherit_span(span)),
                )),
            },
            Expr::Unary { op, operand, span } => {
                frames.push(Frame::Unary { op: *op, span });
                Ok(EvalAction::Expr(operand))
            }
            Expr::IsPresent { expr, .. } => {
                frames.push(Frame::IsPresent);
                Ok(EvalAction::Expr(expr))
            }
            Expr::Binary {
                op: BinaryOp::And,
                left,
                right,
                ..
            } => {
                frames.push(Frame::LogicalLeft {
                    is_and: true,
                    left_span: left.span(),
                    right,
                });
                Ok(EvalAction::Expr(left))
            }
            Expr::Binary {
                op: BinaryOp::Or,
                left,
                right,
                ..
            } => {
                frames.push(Frame::LogicalLeft {
                    is_and: false,
                    left_span: left.span(),
                    right,
                });
                Ok(EvalAction::Expr(left))
            }
            Expr::Binary {
                op,
                left,
                right,
                span,
            } => {
                frames.push(Frame::BinaryLeft {
                    op: *op,
                    left_span: exec_span(left),
                    right,
                    span,
                });
                Ok(EvalAction::Expr(left))
            }
            Expr::VoidWrangler { operands, .. } => {
                if operands.is_empty() {
                    return Ok(EvalAction::Value(None));
                }
                if operands.len() > 1 {
                    frames.push(Frame::VoidWrangler {
                        operands,
                        next_idx: 1,
                    });
                }
                Ok(EvalAction::Expr(&operands[0]))
            }
            Expr::If {
                test,
                then_branch,
                else_branch,
                ..
            } => {
                frames.push(Frame::IfTest {
                    test_span: test.span(),
                    then_branch,
                    else_branch: else_branch.as_deref(),
                });
                Ok(EvalAction::Expr(test))
            }
            Expr::Block {
                breaker,
                statements,
                result,
                span,
            } => {
                let mut sc = HashMap::new();
                let brk_obj = if let Some(bname) = breaker {
                    let iota = self.session.next_iota(None);
                    let obj = Arc::new(BreakerObject::new(iota, Some(bname.clone()), false));
                    sc.insert(
                        bname.clone(),
                        VarCell::new(
                            BindingKind::Const,
                            Some(RuntimeValue::Breaker(obj.clone())),
                            None,
                            None,
                            true,
                        ),
                    );
                    Some(obj)
                } else {
                    None
                };
                self.scopes.push(sc);
                frames.push(Frame::Block {
                    stmts: statements,
                    next_stmt: 0,
                    result: result.as_ref(),
                    push_scope: true,
                    breaker: brk_obj,
                    span,
                });
                Ok(EvalAction::Value(None))
            }
            Expr::Loop { body, .. } => {
                frames.push(Frame::Loop { body });
                Ok(EvalAction::Expr(body))
            }
            Expr::Try {
                body,
                catch_binding,
                handler,
                finally_block,
                span,
            } => {
                frames.push(Frame::TryBody {
                    catch_binding: catch_binding.as_ref(),
                    catch_block: handler.as_deref(),
                    finally_block: finally_block.as_deref(),
                    span,
                });
                Ok(EvalAction::Expr(body))
            }
            Expr::Throw {
                problem,
                keywords,
                span,
            } => {
                frames.push(Frame::ThrowProblem {
                    problem_span: exec_span(problem),
                    keywords: keywords.as_deref(),
                    span,
                });
                Ok(EvalAction::Expr(problem))
            }
            Expr::Fn(def) => {
                let fn_val = self.make_user_function(def, None)?;
                Ok(EvalAction::Value(Some(fn_val)))
            }
            Expr::Get {
                target, name, span, ..
            } => {
                frames.push(Frame::Get { name, span });
                Ok(EvalAction::Expr(target))
            }
            Expr::MethodCall {
                target,
                name,
                args,
                span,
                ..
            } => {
                let is_escape_break = name.as_str() == Some("break")
                    && matches!(
                        target.as_ref(),
                        Expr::Var { name: tname, .. }
                            if tname.as_str().is_some_and(|s| s.starts_with("break "))
                    );
                frames.push(Frame::CallTarget {
                    method_name: Some(name),
                    is_escape_break,
                    args,
                    span,
                });
                Ok(EvalAction::Expr(target))
            }
            Expr::Call { target, args, span } => {
                frames.push(Frame::CallTarget {
                    method_name: None,
                    is_escape_break: false,
                    args,
                    span,
                });
                Ok(EvalAction::Expr(target))
            }
            Expr::ApplyMessage {
                target,
                message,
                span,
            } => {
                frames.push(Frame::ApplyMessageTarget { message, span });
                Ok(EvalAction::Expr(target))
            }
            Expr::MessageLiteral { name, args, span } => match name {
                MessageName::Static { name: s, .. } => {
                    match self.start_call_args(
                        CallKind::MessageLiteral { name: s.clone() },
                        args,
                        span,
                        frames,
                    )? {
                        StepOutcome::Action(a) => Ok(a),
                        StepOutcome::CallUser(_) => {
                            unreachable!("message literal never calls user fn")
                        }
                    }
                }
                MessageName::Computed(ne) => {
                    frames.push(Frame::MessageNameComputed {
                        name_span: exec_span(ne),
                        args,
                        span,
                    });
                    Ok(EvalAction::Expr(ne))
                }
            },
            Expr::Index { target, key, span } => {
                frames.push(Frame::IndexTarget { key, span });
                Ok(EvalAction::Expr(target))
            }
            Expr::Slice {
                target,
                start,
                end,
                exclusive,
                span,
            } => {
                frames.push(Frame::SliceTarget {
                    start: start.as_deref(),
                    end: end.as_deref(),
                    exclusive: *exclusive,
                    span,
                });
                Ok(EvalAction::Expr(target))
            }
            Expr::Array { items, span } => {
                let steps = plan_array_steps(items, span);
                self.advance_array(
                    items,
                    steps,
                    0,
                    0,
                    Vec::new(),
                    RuntimeArrayBuilder::new(),
                    span,
                    frames,
                )
            }
            Expr::Record { entries, span } => {
                let steps = plan_record_steps(entries, span);
                self.advance_record(
                    entries,
                    steps,
                    0,
                    0,
                    Vec::new(),
                    Vec::new(),
                    BTreeMap::new(),
                    span,
                    frames,
                )
            }
            Expr::Pickle { tag, payload, span } => match tag {
                PickleTag::Static(t) => {
                    frames.push(Frame::PicklePayload {
                        tag: PicklePayloadTag::Static(t.clone()),
                        payload_span: exec_span(payload),
                        span,
                    });
                    Ok(EvalAction::Expr(payload))
                }
                PickleTag::Computed(te) => {
                    frames.push(Frame::PickleTag {
                        tag_span: exec_span(te),
                        payload,
                        span,
                    });
                    Ok(EvalAction::Expr(te))
                }
            },
            Expr::Template {
                pieces,
                holes,
                span,
            } => {
                let piece_vals: Vec<Value> =
                    pieces.iter().map(|p| Value::String(p.clone())).collect();
                let cooked = cook_template_pieces(&RuntimeValue::Data(Value::Array(
                    FabricArray::from_values(piece_vals),
                )))
                .map_err(|e| self.attach_flow_span(EvalFlow::from(e), span))?;

                if holes.is_empty() {
                    let s = cooked.into_iter().next().unwrap_or_else(Wtf8String::empty);
                    return Ok(EvalAction::Value(Some(RuntimeValue::Data(Value::String(
                        s,
                    )))));
                }

                let first = &holes[0];
                frames.push(Frame::TemplateHoleVal {
                    pieces,
                    holes,
                    hole_idx: 0,
                    cooked_pieces: cooked,
                    rendered_holes: Vec::with_capacity(holes.len()),
                    value_span: exec_span(&first.value),
                    tpl_span: span,
                });
                Ok(EvalAction::Expr(&first.value))
            }
        }
    }

    fn make_user_function(
        &mut self,
        def: &FnDef,
        env_override: Option<HashMap<Wtf8String, VarCell>>,
    ) -> Result<RuntimeValue, EvalFlow> {
        let mut arg_guards = Vec::with_capacity(def.params.len());
        for p in &def.params {
            if let Some(ref g) = p.guard {
                arg_guards.push(Some(self.eval_guard_ref(g)?));
            } else {
                arg_guards.push(None);
            }
        }
        let result_guard = match &def.result_guard {
            Some(ResultGuard::Guard(guard)) | Some(ResultGuard::Optional { guard, .. }) => {
                Some(self.eval_guard_ref(guard)?)
            }
            _ => None,
        };
        let env = env_override.unwrap_or_else(|| self.capture_env());
        let iota = self.session.next_iota(def.name.clone());
        Ok(RuntimeValue::Function(Arc::new(FunctionObject {
            iota,
            imp: FunctionImpl::User {
                def: Arc::new(def.clone()),
                env,
                arg_guards,
                result_guard,
                path: self.source_path.clone(),
            },
        })))
    }

    #[inline(never)]
    fn step_frame<'a>(
        &mut self,
        val: Option<RuntimeValue>,
        frames: &mut Vec<Frame<'a>>,
    ) -> Result<StepOutcome<'a>, EvalFlow> {
        let frame = frames.pop().expect("frame checked non-empty");
        match frame {
            Frame::CallTarget {
                method_name,
                is_escape_break,
                args,
                span,
            } => {
                let use_desc = receiver_use_desc(method_name);
                let recv = self.require_val(val, use_desc, span)?;
                let kind = match method_name {
                    Some(name) => CallKind::Method {
                        receiver: recv,
                        name,
                        is_escape_break,
                    },
                    None => CallKind::Direct { receiver: recv },
                };
                self.start_call_args(kind, args, span, frames)
            }
            Frame::ApplyMessageMsg {
                receiver,
                msg_span,
                span,
            } => {
                let mv = self.require_val(val, "a message to apply", msg_span)?;
                let (mname, pos_args, kw_args) = match &mv {
                    RuntimeValue::Data(Value::Message(m)) => {
                        let args_vec = extract_dense_array_args(&RuntimeValue::Data(Value::Array(
                            m.args().clone(),
                        )))
                        .map_err(|e| {
                            EvalFlow::from_runtime(e.with_span(self.inherit_span(msg_span)))
                        })?;
                        let kws =
                            record_map(&RuntimeValue::Data(Value::Record(m.keywords().clone())));
                        (m.name().clone(), args_vec, kws)
                    }
                    RuntimeValue::RuntimeMessage(m) => {
                        (m.name.clone(), m.args.clone(), m.keywords.clone())
                    }
                    other => {
                        return Err(EvalFlow::from_runtime(
                            RuntimeError::new(Problem::PartWrongClass {
                                part: Wtf8String::from("message to apply"),
                                expected: vec![Wtf8String::from("Message")],
                                class_name: Wtf8String::from(other.class_name().as_ref()),
                            })
                            .with_span(self.inherit_span(msg_span)),
                        ));
                    }
                };
                if let RuntimeValue::Function(ref func) = receiver
                    && mname.as_str() == Some("op ()")
                    && matches!(func.imp, FunctionImpl::User { .. })
                {
                    return Ok(StepOutcome::CallUser(Box::new(PendingUserCall {
                        func: func.clone(),
                        args: pos_args,
                        keywords: kw_args,
                        call_span: span.clone(),
                    })));
                }
                let out = self.invoke_method(&receiver, &mname, &pos_args, &kw_args, &[], span)?;
                Ok(StepOutcome::Action(EvalAction::Value(out)))
            }
            Frame::CallArgs {
                kind,
                args,
                next_arg,
                stage,
                mut acc,
                span,
            } => match stage {
                CallArgStage::Positional { optional, arg_span } => {
                    if optional {
                        if let Some(v) = val {
                            acc.positional.push(v);
                            acc.pos_spans.push(self.inherit_span(arg_span));
                        }
                    } else {
                        let arg_use = kind.positional_arg_use();
                        let v = self.require_val(val, arg_use, arg_span)?;
                        acc.positional.push(v);
                        acc.pos_spans.push(self.inherit_span(arg_span));
                    }
                    self.advance_call_args(kind, args, next_arg, acc, span, frames)
                }
                CallArgStage::Spread {
                    spread_span,
                    expr_span,
                } => {
                    let sv = self.require_val(val, "a method argument", expr_span)?;
                    let arr_val = eval_as(
                        &sv,
                        &RuntimeValue::Class(ClassObject::Class(BuiltinClass::Array)),
                    )
                    .map_err(|e| {
                        EvalFlow::from_runtime(e.with_span(self.inherit_span(expr_span)))
                    })?;
                    let elems = extract_dense_array_args(&arr_val).map_err(|e| {
                        EvalFlow::from_runtime(e.with_span(self.inherit_span(expr_span)))
                    })?;
                    let inherited = self.inherit_span(spread_span);
                    for e in elems {
                        acc.positional.push(e);
                        acc.pos_spans.push(inherited.clone());
                    }
                    self.advance_call_args(kind, args, next_arg, acc, span, frames)
                }
                CallArgStage::KeywordKey { key_span, val: kwv } => {
                    let kv = self.require_val(val, "a method argument", key_span)?;
                    let (ve, opt) = match kwv {
                        KeywordArgValue::Expr(e) => (e, false),
                        KeywordArgValue::Optional { expr: e, .. } => (e, true),
                    };
                    frames.push(Frame::CallArgs {
                        kind,
                        args,
                        next_arg,
                        stage: CallArgStage::KeywordVal {
                            key: RecordEntryKey::Computed { val: kv, key_span },
                            optional: opt,
                            val_span: exec_span(ve),
                        },
                        acc,
                        span,
                    });
                    Ok(StepOutcome::Action(EvalAction::Expr(ve)))
                }
                CallArgStage::KeywordVal {
                    key,
                    optional,
                    val_span,
                } => {
                    let k = match key {
                        RecordEntryKey::Static(s) => s,
                        RecordEntryKey::Computed { val: kv, key_span } => {
                            expect_record_key_val(&kv, "record", 1, &self.inherit_span(key_span))?
                        }
                    };
                    if k.code_point_len() > MAX_SYMBOL_LENGTH {
                        return Err(EvalFlow::from_runtime(
                            RuntimeError::symbol_too_long().with_span(self.inherit_span(span)),
                        ));
                    }
                    if optional {
                        if let Some(v) = val {
                            acc.keywords.insert(k, v);
                        }
                    } else {
                        let v = self.require_val(val, "a keyword argument", val_span)?;
                        acc.keywords.insert(k, v);
                    }
                    self.advance_call_args(kind, args, next_arg, acc, span, frames)
                }
                CallArgStage::KeywordSpread { expr_span } => {
                    let sv = self.require_val(val, "a method argument", expr_span)?;
                    let rec_val = eval_as(
                        &sv,
                        &RuntimeValue::Class(ClassObject::Class(BuiltinClass::Record)),
                    )
                    .map_err(|e| {
                        EvalFlow::from_runtime(e.with_span(self.inherit_span(expr_span)))
                    })?;
                    for (k, v) in record_map(&rec_val) {
                        acc.keywords.insert(k, v);
                    }
                    self.advance_call_args(kind, args, next_arg, acc, span, frames)
                }
            },
            other => self
                .step_frame_inner(other, val, frames)
                .map(StepOutcome::Action),
        }
    }

    #[inline(never)]
    fn step_frame_inner<'a>(
        &mut self,
        frame: Frame<'a>,
        val: Option<RuntimeValue>,
        frames: &mut Vec<Frame<'a>>,
    ) -> Result<EvalAction<'a>, EvalFlow> {
        match frame {
            Frame::Block {
                stmts,
                mut next_stmt,
                result,
                push_scope,
                breaker,
                span,
            } => {
                while next_stmt < stmts.len() {
                    let stmt = &stmts[next_stmt];
                    // Handle consecutive `Statement::Fn` runs as mutual recursion (`letrec`).
                    if matches!(stmt, Statement::Fn(_)) {
                        let run_start = next_stmt;
                        while next_stmt < stmts.len()
                            && matches!(stmts[next_stmt], Statement::Fn(_))
                        {
                            next_stmt += 1;
                        }
                        let run = &stmts[run_start..next_stmt];
                        let mut run_cells: Vec<(Wtf8String, VarCell)> =
                            Vec::with_capacity(run.len());
                        for s in run {
                            if let Statement::Fn(def) = s {
                                let fname = def.name.clone().expect("Statement::Fn has name");
                                let cell =
                                    VarCell::new(BindingKind::Function, None, None, None, false);
                                self.session.fn_run_cells.push(Arc::downgrade(&cell.state));
                                self.bind_in_current_scope(fname.clone(), cell.clone());
                                run_cells.push((fname, cell));
                            }
                        }
                        let captured = self.capture_env();
                        let mut built = Vec::with_capacity(run.len());
                        for s in run {
                            if let Statement::Fn(def) = s {
                                let fn_val =
                                    self.make_user_function(def, Some(captured.clone()))?;
                                built.push(fn_val);
                            }
                        }
                        for ((_, cell), fn_val) in run_cells.into_iter().zip(built) {
                            cell.set_value(Some(fn_val));
                        }
                        continue;
                    }

                    next_stmt += 1;
                    match stmt {
                        Statement::Let {
                            name,
                            optional,
                            guard,
                            value: None,
                            ..
                        } => {
                            let guard_val = match guard {
                                Some(g) => {
                                    Some((self.eval_guard_ref(g)?, self.inherit_span(&g.span)))
                                }
                                None => None,
                            };
                            let (g_val, g_span) = match guard_val {
                                Some((v, s)) => (Some(v), Some(s)),
                                None => (None, None),
                            };
                            self.bind_in_current_scope(
                                name.clone(),
                                VarCell::new(
                                    BindingKind::Let {
                                        optional: *optional,
                                    },
                                    None,
                                    g_val,
                                    g_span,
                                    true,
                                ),
                            );
                            continue;
                        }
                        Statement::Const {
                            name,
                            optional,
                            guard,
                            value,
                            span: stmt_span,
                            ..
                        } => {
                            let guard_val = match guard {
                                Some(g) => {
                                    Some((self.eval_guard_ref(g)?, self.inherit_span(&g.span)))
                                }
                                None => None,
                            };
                            frames.push(Frame::Block {
                                stmts,
                                next_stmt,
                                result,
                                push_scope,
                                breaker,
                                span,
                            });
                            frames.push(Frame::Const {
                                name,
                                optional: *optional,
                                guard: guard_val,
                                value_span: exec_span(value),
                                stmt_span,
                            });
                            return Ok(EvalAction::Expr(value));
                        }
                        Statement::Let {
                            name,
                            optional,
                            guard,
                            value: Some(init),
                            span: stmt_span,
                            ..
                        } => {
                            let guard_val = match guard {
                                Some(g) => {
                                    Some((self.eval_guard_ref(g)?, self.inherit_span(&g.span)))
                                }
                                None => None,
                            };
                            frames.push(Frame::Block {
                                stmts,
                                next_stmt,
                                result,
                                push_scope,
                                breaker,
                                span,
                            });
                            frames.push(Frame::Let {
                                name,
                                optional: *optional,
                                guard: guard_val,
                                value_span: exec_span(init),
                                stmt_span,
                            });
                            return Ok(EvalAction::Expr(init));
                        }
                        Statement::Assign {
                            name,
                            name_span,
                            optional_span,
                            op,
                            value,
                            span: stmt_span,
                        } => {
                            let lhs_val = if op.is_some() {
                                match self.lookup(name) {
                                    Some(Some(v)) => Some(v),
                                    Some(None) => {
                                        return Err(EvalFlow::from_runtime(
                                            RuntimeError::new(Problem::VoidUsed {
                                                use_desc: Wtf8String::from("a method argument"),
                                            })
                                            .with_span(self.inherit_span(name_span)),
                                        ));
                                    }
                                    None => {
                                        return Err(EvalFlow::from_runtime(
                                            RuntimeError::new(Problem::UnboundVariable {
                                                reference: Wtf8String::from(reference_text_of(
                                                    name,
                                                )),
                                                span: Some(self.inherit_span(name_span)),
                                            })
                                            .with_span(self.inherit_span(name_span)),
                                        ));
                                    }
                                }
                            } else {
                                None
                            };
                            frames.push(Frame::Block {
                                stmts,
                                next_stmt,
                                result,
                                push_scope,
                                breaker,
                                span,
                            });
                            frames.push(Frame::Assign {
                                name,
                                name_span,
                                optional: optional_span.is_some(),
                                op: *op,
                                lhs_val,
                                value_span: exec_span(value),
                                stmt_span,
                            });
                            return Ok(EvalAction::Expr(value));
                        }
                        Statement::Expr(e) => {
                            frames.push(Frame::Block {
                                stmts,
                                next_stmt,
                                result,
                                push_scope,
                                breaker,
                                span,
                            });
                            return Ok(EvalAction::Expr(e));
                        }
                        Statement::Fn(_) => unreachable!(),
                    }
                }

                if let Some(res) = result {
                    frames.push(Frame::BlockResult {
                        optional: res.optional,
                        expr_span: res.expr.span(),
                        pop_scope: push_scope,
                        breaker,
                        block_span: span,
                    });
                    Ok(EvalAction::Expr(&res.expr))
                } else {
                    if push_scope {
                        self.scopes.pop();
                    }
                    if let Some(ref brk) = breaker {
                        brk.finish();
                    }
                    Ok(EvalAction::Value(None))
                }
            }
            Frame::BlockResult {
                optional,
                expr_span,
                pop_scope,
                breaker,
                block_span: _,
            } => {
                if pop_scope {
                    self.scopes.pop();
                }
                if let Some(ref brk) = breaker {
                    brk.finish();
                }
                if val.is_none() && !optional {
                    return Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the result of this block"),
                        })
                        .with_span(self.inherit_span(expr_span)),
                    ));
                }
                Ok(EvalAction::Value(val))
            }
            Frame::Loop { body } => {
                frames.push(Frame::Loop { body });
                Ok(EvalAction::Expr(body))
            }
            Frame::TryBody {
                finally_block,
                span,
                ..
            } => {
                if let Some(fin_expr) = finally_block {
                    frames.push(Frame::TryFinally {
                        pending: TryPending::Value(val),
                        span,
                    });
                    Ok(EvalAction::Expr(fin_expr))
                } else {
                    Ok(EvalAction::Value(val))
                }
            }
            Frame::TryCatch {
                has_scope,
                finally_block,
                span,
            } => {
                if has_scope {
                    self.scopes.pop();
                }
                if let Some(fin_expr) = finally_block {
                    frames.push(Frame::TryFinally {
                        pending: TryPending::Value(val),
                        span,
                    });
                    Ok(EvalAction::Expr(fin_expr))
                } else {
                    Ok(EvalAction::Value(val))
                }
            }
            Frame::TryFinally { pending, .. } => match pending {
                TryPending::Value(v) => Ok(EvalAction::Value(v)),
                TryPending::Flow(flow) => Err(flow),
            },
            Frame::Const {
                name,
                optional,
                guard,
                value_span,
                ..
            } => {
                if val.is_none() && !optional {
                    return Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the value of a `const`"),
                        })
                        .with_span(self.inherit_span(value_span)),
                    ));
                }
                if let (Some(v), Some((g, gspan))) = (&val, &guard) {
                    self.check_guard(g, v, Some(gspan))?;
                }
                self.bind_in_current_scope(
                    name.clone(),
                    VarCell::new(BindingKind::Const, val, None, None, true),
                );
                Ok(EvalAction::Value(None))
            }
            Frame::Let {
                name,
                optional,
                guard,
                value_span,
                ..
            } => {
                if val.is_none() && !optional {
                    return Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the value of a `let`"),
                        })
                        .with_span(self.inherit_span(value_span)),
                    ));
                }
                if let (Some(v), Some((g, gspan))) = (&val, &guard) {
                    self.check_guard(g, v, Some(gspan))?;
                }
                let (g_val, g_span) = match guard {
                    Some((v, s)) => (Some(v), Some(s)),
                    None => (None, None),
                };
                self.bind_in_current_scope(
                    name.clone(),
                    VarCell::new(BindingKind::Let { optional }, val, g_val, g_span, true),
                );
                Ok(EvalAction::Value(None))
            }
            Frame::Assign {
                name,
                name_span,
                optional,
                op,
                lhs_val,
                value_span,
                stmt_span,
            } => {
                if let Some(compound) = op {
                    let rhs = self.require_val(val, "a method argument", value_span)?;
                    let cur = lhs_val.expect("compound lhs saved");
                    let res = eval_binary(compound.to_binary_op(), &cur, &rhs).map_err(|e| {
                        EvalFlow::from_runtime(e.with_span(self.inherit_span(stmt_span)))
                    })?;
                    let new_val = res.ok_or_else(|| {
                        EvalFlow::from_runtime(
                            RuntimeError::new(Problem::VoidUsed {
                                use_desc: Wtf8String::from("the value of an assignment"),
                            })
                            .with_span(self.inherit_span(stmt_span)),
                        )
                    })?;
                    self.assign_var(name, Some(new_val), name_span, stmt_span)?;
                } else {
                    if val.is_none() && !optional {
                        return Err(EvalFlow::from_runtime(
                            RuntimeError::new(Problem::VoidUsed {
                                use_desc: Wtf8String::from("the value of an assignment"),
                            })
                            .with_span(self.inherit_span(value_span)),
                        ));
                    }
                    self.assign_var(name, val, name_span, stmt_span)?;
                }
                Ok(EvalAction::Value(None))
            }
            Frame::Unary { op, span } => {
                let v = self.require_val(val, "the receiver of a method call", span)?;
                let out = eval_unary(op, &v)
                    .map_err(|e| EvalFlow::from_runtime(e.with_span(self.inherit_span(span))))?;
                Ok(EvalAction::Value(Some(out)))
            }
            Frame::IsPresent => Ok(EvalAction::Value(Some(RuntimeValue::Data(Value::Boolean(
                val.is_some(),
            ))))),
            Frame::BinaryLeft {
                op,
                left_span,
                right,
                span,
            } => {
                let lv = self.require_val(val, "a method argument", left_span)?;
                frames.push(Frame::BinaryRight {
                    op,
                    left_val: lv,
                    right_span: exec_span(right),
                    span,
                });
                Ok(EvalAction::Expr(right))
            }
            Frame::BinaryRight {
                op,
                left_val,
                right_span,
                span,
            } => {
                let rv = self.require_val(val, "a method argument", right_span)?;
                let out = eval_binary(op, &left_val, &rv).map_err(|e| {
                    let err_span =
                        if e.problem().tag().as_str() == Some("core.problem.AsTargetNotClass@1") {
                            right_span
                        } else {
                            span
                        };
                    EvalFlow::from_runtime(e.with_span(self.inherit_span(err_span)))
                })?;
                Ok(EvalAction::Value(out))
            }
            Frame::LogicalLeft {
                is_and,
                left_span,
                right,
            } => {
                let b = self.require_bool(val, "if test", "an if test", left_span)?;
                if is_and && !b {
                    return Ok(EvalAction::Value(Some(RuntimeValue::Data(Value::Boolean(
                        false,
                    )))));
                }
                if !is_and && b {
                    return Ok(EvalAction::Value(Some(RuntimeValue::Data(Value::Boolean(
                        true,
                    )))));
                }
                frames.push(Frame::LogicalRight {
                    right_span: right.span(),
                });
                Ok(EvalAction::Expr(right))
            }
            Frame::LogicalRight { right_span } => {
                let b = self.require_bool(val, "if test", "an if test", right_span)?;
                Ok(EvalAction::Value(Some(RuntimeValue::Data(Value::Boolean(
                    b,
                )))))
            }
            Frame::VoidWrangler { operands, next_idx } => {
                if val.is_some() {
                    return Ok(EvalAction::Value(val));
                }
                if next_idx + 1 < operands.len() {
                    frames.push(Frame::VoidWrangler {
                        operands,
                        next_idx: next_idx + 1,
                    });
                }
                Ok(EvalAction::Expr(&operands[next_idx]))
            }
            Frame::IfTest {
                test_span,
                then_branch,
                else_branch,
            } => {
                let cond = self.require_bool(val, "if test", "an if test", test_span)?;
                if cond {
                    Ok(EvalAction::Expr(then_branch))
                } else if let Some(eb) = else_branch {
                    Ok(EvalAction::Expr(eb))
                } else {
                    Ok(EvalAction::Value(None))
                }
            }
            Frame::Get { name, span } => {
                let recv = self.require_val(val, "the receiver of a getter call", span)?;
                if matches!(recv, RuntimeValue::Intrinsics(id) if id >= 0)
                    && name.as_str() == Some("exit")
                {
                    return Ok(EvalAction::Value(Some(RuntimeValue::Breaker(
                        self.session.exit_breaker.clone(),
                    ))));
                }
                let out = eval_getter(&recv, name)
                    .map_err(|e| self.attach_flow_span(EvalFlow::from(e), span))?;
                Ok(EvalAction::Value(out))
            }
            Frame::CallTarget { .. } | Frame::ApplyMessageMsg { .. } | Frame::CallArgs { .. } => {
                unreachable!("handled in step_frame")
            }
            Frame::MessageNameComputed {
                name_span,
                args,
                span,
            } => {
                let nv = self.require_val(val, "a method argument", name_span)?;
                let mname = match &nv {
                    RuntimeValue::Data(Value::Symbol(s)) => s.as_wtf8().clone(),
                    other => {
                        return Err(EvalFlow::from_runtime(
                            RuntimeError::new(Problem::PartWrongClass {
                                part: Wtf8String::from("message name"),
                                expected: vec![Wtf8String::from("Symbol")],
                                class_name: Wtf8String::from(other.class_name().as_ref()),
                            })
                            .with_span(self.inherit_span(span)),
                        ));
                    }
                };
                match self.start_call_args(
                    CallKind::MessageLiteral { name: mname },
                    args,
                    span,
                    frames,
                )? {
                    StepOutcome::Action(a) => Ok(a),
                    StepOutcome::CallUser(_) => unreachable!(),
                }
            }
            Frame::ApplyMessageTarget { message, span } => {
                let use_desc = match message {
                    Expr::MessageLiteral {
                        name: MessageName::Static { name, .. },
                        ..
                    } if name.as_str().is_some_and(|s| s.starts_with("get ")) => {
                        "the receiver of a getter call"
                    }
                    _ => "the receiver of an applied message",
                };
                let recv = self.require_val(val, use_desc, span)?;
                frames.push(Frame::ApplyMessageMsg {
                    receiver: recv,
                    msg_span: exec_span(message),
                    span,
                });
                Ok(EvalAction::Expr(message))
            }
            Frame::IndexTarget { key, span } => {
                let recv = self.require_val(val, "the receiver of a bracket form", span)?;
                frames.push(Frame::IndexKey {
                    receiver: recv,
                    key_span: exec_span(key),
                    span,
                });
                Ok(EvalAction::Expr(key))
            }
            Frame::IndexKey {
                receiver,
                key_span,
                span,
            } => {
                let kv = self.require_val(val, "a bracket key", key_span)?;
                let out = eval_index(&receiver, &kv)
                    .map_err(|e| EvalFlow::from_runtime(e.with_span(self.inherit_span(span))))?;
                Ok(EvalAction::Value(out))
            }
            Frame::SliceTarget {
                start,
                end,
                exclusive,
                span,
            } => {
                let recv = self.require_val(val, "the receiver of a slice form", span)?;
                if let Some(s) = start {
                    frames.push(Frame::SliceStart {
                        receiver: recv,
                        start_span: exec_span(s),
                        end,
                        exclusive,
                        span,
                    });
                    Ok(EvalAction::Expr(s))
                } else if let Some(e) = end {
                    frames.push(Frame::SliceEnd {
                        receiver: recv,
                        start_val: None,
                        start_span: None,
                        end_span: exec_span(e),
                        exclusive,
                        span,
                    });
                    Ok(EvalAction::Expr(e))
                } else {
                    let zero = RuntimeValue::Data(Value::int(0));
                    let out = eval_slice(&recv, &zero, None, exclusive).map_err(|e| {
                        EvalFlow::from_runtime(e.with_span(self.inherit_span(span)))
                    })?;
                    Ok(EvalAction::Value(Some(out)))
                }
            }
            Frame::SliceStart {
                receiver,
                start_span,
                end,
                exclusive,
                span,
            } => {
                let sv = self.require_val(val, "a slice bound", start_span)?;
                if let Some(e) = end {
                    frames.push(Frame::SliceEnd {
                        receiver,
                        start_val: Some(sv),
                        start_span: Some(start_span),
                        end_span: exec_span(e),
                        exclusive,
                        span,
                    });
                    Ok(EvalAction::Expr(e))
                } else {
                    let out = eval_slice(&receiver, &sv, None, exclusive).map_err(|e| {
                        let err_span = slice_error_span(&e, Some(start_span), None, span);
                        EvalFlow::from_runtime(e.with_span(self.inherit_span(err_span)))
                    })?;
                    Ok(EvalAction::Value(Some(out)))
                }
            }
            Frame::SliceEnd {
                receiver,
                start_val,
                start_span,
                end_span,
                exclusive,
                span,
            } => {
                let ev = self.require_val(val, "a slice bound", end_span)?;
                let zero = RuntimeValue::Data(Value::int(0));
                let sv = start_val.as_ref().unwrap_or(&zero);
                let out = eval_slice(&receiver, sv, Some(&ev), exclusive).map_err(|e| {
                    let err_span = slice_error_span(&e, start_span, Some(end_span), span);
                    EvalFlow::from_runtime(e.with_span(self.inherit_span(err_span)))
                })?;
                Ok(EvalAction::Value(Some(out)))
            }
            Frame::ThrowProblem {
                problem_span,
                keywords,
                span,
            } => {
                let pv = self.require_val(val, "the problem of a `throw`", problem_span)?;
                let braced = keywords.is_some();
                if !braced && let RuntimeValue::Error(ref err_obj) = pv {
                    return Err(EvalFlow::from_thrown(err_obj.clone()));
                }
                if !matches!(
                    pv,
                    RuntimeValue::Data(Value::Pickle(_)) | RuntimeValue::RuntimePickle(_)
                ) {
                    return Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::ThrowWrongValue {
                            class_name: Wtf8String::from(pv.class_name().as_ref()),
                            braced,
                        })
                        .with_span(self.inherit_span(problem_span)),
                    ));
                }
                if let Some(kws) = keywords {
                    match self.start_call_args(
                        CallKind::ThrowBraced { problem: pv },
                        kws,
                        span,
                        frames,
                    )? {
                        StepOutcome::Action(a) => Ok(a),
                        StepOutcome::CallUser(_) => unreachable!(),
                    }
                } else {
                    let stack = self.capture_stack(Some(span));
                    let iota_id = self.session.next_iota(None).id;
                    let err_obj = make_error_object(iota_id, pv, None, stack);
                    Err(EvalFlow::from_thrown(err_obj))
                }
            }
            Frame::TemplateHoleVal {
                pieces,
                holes,
                hole_idx,
                cooked_pieces,
                rendered_holes,
                value_span,
                tpl_span,
            } => {
                let hole = &holes[hole_idx];
                if hole.keywords.is_empty() {
                    self.finish_template_hole(
                        pieces,
                        holes,
                        hole_idx,
                        cooked_pieces,
                        rendered_holes,
                        val,
                        value_span,
                        BTreeMap::new(),
                        tpl_span,
                        frames,
                    )
                } else {
                    match self.start_call_args(
                        CallKind::TemplateHoleKeywords {
                            pieces,
                            holes,
                            hole_idx,
                            cooked_pieces,
                            rendered_holes,
                            hole_value: val,
                            hole_value_span: value_span,
                            tpl_span,
                        },
                        &hole.keywords,
                        &hole.span,
                        frames,
                    )? {
                        StepOutcome::Action(a) => Ok(a),
                        StepOutcome::CallUser(_) => unreachable!(),
                    }
                }
            }
            Frame::Array {
                items,
                steps,
                step_idx,
                item_idx,
                cur_kind,
                mut pending,
                builder,
                span,
            } => {
                match cur_kind {
                    ArrayCurKind::Element(e_span) => {
                        let v = self.require_val(val, "a method argument", e_span)?;
                        pending.push(ArrayPendingPart::Elem(v));
                    }
                    ArrayCurKind::Optional => {
                        if let Some(v) = val {
                            pending.push(ArrayPendingPart::Elem(v));
                        }
                    }
                    ArrayCurKind::HoleCount {
                        count_span,
                        hole_span,
                    } => {
                        let cv = self.require_val(val, "a method argument", count_span)?;
                        let n = match cv {
                            RuntimeValue::Data(Value::Int(ref k)) => {
                                if k.sign() == Sign::Minus {
                                    return Err(EvalFlow::from_runtime(
                                        RuntimeError::new(Problem::ArgNegative {
                                            callee: Wtf8String::from("method"),
                                            name: Wtf8String::from("emptyArray"),
                                            index: BigInt::from(1),
                                            value: k.as_bigint().clone(),
                                        })
                                        .with_span(self.inherit_span(count_span)),
                                    ));
                                }
                                let max_len = BigInt::from(MAX_ARRAY_LENGTH);
                                if k.as_bigint() > &max_len {
                                    return Err(EvalFlow::from_runtime(
                                        RuntimeError::array_too_long()
                                            .with_span(self.inherit_span(&hole_span)),
                                    ));
                                }
                                usize::try_from(k.as_bigint()).expect("fits in MAX_ARRAY_LENGTH")
                            }
                            other => {
                                return Err(EvalFlow::from_runtime(
                                    RuntimeError::new(Problem::ArgWrongClass {
                                        callee: Wtf8String::from("method"),
                                        name: Wtf8String::from("emptyArray"),
                                        index: BigInt::from(1),
                                        expected: vec![Wtf8String::from("Int")],
                                        class_name: Wtf8String::from(other.class_name().as_ref()),
                                    })
                                    .with_span(self.inherit_span(count_span)),
                                ));
                            }
                        };
                        pending.push(ArrayPendingPart::Holes(n));
                    }
                    ArrayCurKind::Spread { spread_span } => {
                        let sv = self.require_val(val, "a method argument", spread_span)?;
                        let arr_val = eval_as(
                            &sv,
                            &RuntimeValue::Class(ClassObject::Class(BuiltinClass::Array)),
                        )
                        .map_err(|e| {
                            EvalFlow::from_runtime(e.with_span(self.inherit_span(spread_span)))
                        })?;
                        pending.push(ArrayPendingPart::Spread(arr_val));
                    }
                    ArrayCurKind::IndexedIndex { index_span, value } => {
                        let iv = self.require_val(val, "a method argument", index_span)?;
                        match value {
                            IndexedValue::Hole(_) => {
                                pending.push(ArrayPendingPart::Indexed {
                                    index: iv,
                                    index_span: self.inherit_span(index_span),
                                    value: IndexedEvalVal::Hole,
                                });
                            }
                            IndexedValue::Expr(ve) => {
                                frames.push(Frame::Array {
                                    items,
                                    steps,
                                    step_idx,
                                    item_idx,
                                    cur_kind: ArrayCurKind::IndexedVal {
                                        index_val: iv,
                                        index_span,
                                        optional: false,
                                        val_span: exec_span(ve),
                                    },
                                    pending,
                                    builder,
                                    span,
                                });
                                return Ok(EvalAction::Expr(ve));
                            }
                            IndexedValue::Optional { expr: ve, .. } => {
                                frames.push(Frame::Array {
                                    items,
                                    steps,
                                    step_idx,
                                    item_idx,
                                    cur_kind: ArrayCurKind::IndexedVal {
                                        index_val: iv,
                                        index_span,
                                        optional: true,
                                        val_span: exec_span(ve),
                                    },
                                    pending,
                                    builder,
                                    span,
                                });
                                return Ok(EvalAction::Expr(ve));
                            }
                        }
                    }
                    ArrayCurKind::IndexedVal {
                        index_val,
                        index_span,
                        optional,
                        val_span,
                    } => {
                        let eval_v = if optional {
                            IndexedEvalVal::Optional(val)
                        } else {
                            let v = self.require_val(val, "a method argument", val_span)?;
                            IndexedEvalVal::Set(v)
                        };
                        pending.push(ArrayPendingPart::Indexed {
                            index: index_val,
                            index_span: self.inherit_span(index_span),
                            value: eval_v,
                        });
                    }
                }
                self.advance_array(
                    items, steps, step_idx, item_idx, pending, builder, span, frames,
                )
            }
            Frame::Record {
                items,
                steps,
                step_idx,
                item_idx,
                state,
                mut pending_pairs,
                mut pending_keys,
                mut map,
                span,
            } => match state {
                RecordCurState::PairKey { key_span, val_expr } => {
                    let kv = self.require_val(val, "a method argument", key_span)?;
                    frames.push(Frame::Record {
                        items,
                        steps,
                        step_idx,
                        item_idx,
                        state: RecordCurState::PairVal {
                            key: RecordEntryKey::Computed { val: kv, key_span },
                            val_span: exec_span(val_expr),
                        },
                        pending_pairs,
                        pending_keys,
                        map,
                        span,
                    });
                    Ok(EvalAction::Expr(val_expr))
                }
                RecordCurState::PairVal { key, val_span } => {
                    let v = self.require_val(val, "a method argument", val_span)?;
                    pending_pairs.push((key, v));
                    self.advance_record(
                        items,
                        steps,
                        step_idx,
                        item_idx,
                        pending_pairs,
                        pending_keys,
                        map,
                        span,
                        frames,
                    )
                }
                RecordCurState::RemovalKey { key_span } => {
                    let kv = self.require_val(val, "a method argument", key_span)?;
                    pending_keys.push(RecordEntryKey::Computed { val: kv, key_span });
                    self.advance_record(
                        items,
                        steps,
                        step_idx,
                        item_idx,
                        pending_pairs,
                        pending_keys,
                        map,
                        span,
                        frames,
                    )
                }
                RecordCurState::OptKey { key_span, val_expr } => {
                    let kv = self.require_val(val, "a method argument", key_span)?;
                    frames.push(Frame::Record {
                        items,
                        steps,
                        step_idx,
                        item_idx,
                        state: RecordCurState::OptVal {
                            key: RecordEntryKey::Computed { val: kv, key_span },
                        },
                        pending_pairs,
                        pending_keys,
                        map,
                        span,
                    });
                    Ok(EvalAction::Expr(val_expr))
                }
                RecordCurState::OptVal { key } => {
                    let step = &steps[step_idx];
                    let RecordItem::Entry(ref entry) = items[step.start] else {
                        unreachable!("opt step has Entry");
                    };
                    let k = match key {
                        RecordEntryKey::Static(s) => s,
                        RecordEntryKey::Computed { val: kv, .. } => {
                            expect_record_key_val(&kv, "with", 1, &self.inherit_span(&entry.span))?
                        }
                    };
                    if let Some(v) = val {
                        if k.code_point_len() > MAX_SYMBOL_LENGTH {
                            return Err(EvalFlow::from_runtime(
                                RuntimeError::symbol_too_long()
                                    .with_span(self.inherit_span(&step.call_span)),
                            ));
                        }
                        map.insert(k, v);
                    }
                    let next_step = step_idx + 1;
                    let next_item = steps.get(next_step).map_or(items.len(), |s| s.start);
                    self.advance_record(
                        items,
                        steps,
                        next_step,
                        next_item,
                        pending_pairs,
                        pending_keys,
                        map,
                        span,
                        frames,
                    )
                }
                RecordCurState::Spread { spread_span } => {
                    let sv = self.require_val(val, "a method argument", spread_span)?;
                    let rec_val = eval_as(
                        &sv,
                        &RuntimeValue::Class(ClassObject::Class(BuiltinClass::Record)),
                    )
                    .map_err(|e| {
                        EvalFlow::from_runtime(e.with_span(self.inherit_span(spread_span)))
                    })?;
                    for (k, v) in record_map(&rec_val) {
                        map.insert(k, v);
                    }
                    let next_step = step_idx + 1;
                    let next_item = steps.get(next_step).map_or(items.len(), |s| s.start);
                    self.advance_record(
                        items,
                        steps,
                        next_step,
                        next_item,
                        pending_pairs,
                        pending_keys,
                        map,
                        span,
                        frames,
                    )
                }
            },
            Frame::PickleTag {
                tag_span,
                payload,
                span,
            } => {
                let tv = self.require_val(val, "a method argument", tag_span)?;
                frames.push(Frame::PicklePayload {
                    tag: PicklePayloadTag::Computed(tv),
                    payload_span: exec_span(payload),
                    span,
                });
                Ok(EvalAction::Expr(payload))
            }
            Frame::PicklePayload {
                tag,
                payload_span,
                span,
            } => {
                let pv = self.require_val(val, "a method argument", payload_span)?;
                let tag_str = match tag {
                    PicklePayloadTag::Static(t) => t,
                    PicklePayloadTag::Computed(tv) => match tv {
                        RuntimeValue::Data(Value::Symbol(ref s)) => s.as_wtf8().clone(),
                        other => {
                            return Err(EvalFlow::from_runtime(
                                RuntimeError::new(Problem::PartWrongClass {
                                    part: Wtf8String::from("pickle tag"),
                                    expected: vec![Wtf8String::from("Symbol")],
                                    class_name: Wtf8String::from(other.class_name().as_ref()),
                                })
                                .with_span(self.inherit_span(span)),
                            ));
                        }
                    },
                };
                let p = RuntimeValue::from_pickle(tag_str, pv)
                    .map_err(|e| EvalFlow::from_runtime(e.with_span(self.inherit_span(span))))?;
                Ok(EvalAction::Value(Some(p)))
            }
        }
    }

    // -----------------------------------------------------------------------
    // Call argument evaluation & method/function dispatch
    // -----------------------------------------------------------------------

    fn start_call_args<'a>(
        &mut self,
        kind: CallKind<'a>,
        args: &'a [CallArg],
        span: &'a Span,
        frames: &mut Vec<Frame<'a>>,
    ) -> Result<StepOutcome<'a>, EvalFlow> {
        self.advance_call_args(kind, args, 0, CallArgAcc::new(), span, frames)
    }

    fn advance_call_args<'a>(
        &mut self,
        kind: CallKind<'a>,
        args: &'a [CallArg],
        next_arg: usize,
        acc: CallArgAcc,
        span: &'a Span,
        frames: &mut Vec<Frame<'a>>,
    ) -> Result<StepOutcome<'a>, EvalFlow> {
        if next_arg < args.len() {
            match &args[next_arg] {
                CallArg::Positional(e) => {
                    frames.push(Frame::CallArgs {
                        kind,
                        args,
                        next_arg: next_arg + 1,
                        stage: CallArgStage::Positional {
                            optional: false,
                            arg_span: exec_span(e),
                        },
                        acc,
                        span,
                    });
                    return Ok(StepOutcome::Action(EvalAction::Expr(e)));
                }
                CallArg::OptionalPositional { expr: e, .. } => {
                    frames.push(Frame::CallArgs {
                        kind,
                        args,
                        next_arg: next_arg + 1,
                        stage: CallArgStage::Positional {
                            optional: true,
                            arg_span: exec_span(e),
                        },
                        acc,
                        span,
                    });
                    return Ok(StepOutcome::Action(EvalAction::Expr(e)));
                }
                CallArg::Spread { expr, span: sp } => {
                    frames.push(Frame::CallArgs {
                        kind,
                        args,
                        next_arg: next_arg + 1,
                        stage: CallArgStage::Spread {
                            spread_span: sp,
                            expr_span: exec_span(expr),
                        },
                        acc,
                        span,
                    });
                    return Ok(StepOutcome::Action(EvalAction::Expr(expr)));
                }
                CallArg::Keyword { key, value, .. } => match key {
                    RecordKey::Static(k) => {
                        let (ve, opt) = match value.as_ref() {
                            KeywordArgValue::Expr(e) => (e, false),
                            KeywordArgValue::Optional { expr: e, .. } => (e, true),
                        };
                        frames.push(Frame::CallArgs {
                            kind,
                            args,
                            next_arg: next_arg + 1,
                            stage: CallArgStage::KeywordVal {
                                key: RecordEntryKey::Static(k.clone()),
                                optional: opt,
                                val_span: exec_span(ve),
                            },
                            acc,
                            span,
                        });
                        return Ok(StepOutcome::Action(EvalAction::Expr(ve)));
                    }
                    RecordKey::Computed(ke) => {
                        frames.push(Frame::CallArgs {
                            kind,
                            args,
                            next_arg: next_arg + 1,
                            stage: CallArgStage::KeywordKey {
                                key_span: exec_span(ke),
                                val: value,
                            },
                            acc,
                            span,
                        });
                        return Ok(StepOutcome::Action(EvalAction::Expr(ke)));
                    }
                },
                CallArg::KeywordSpread { expr, .. } => {
                    frames.push(Frame::CallArgs {
                        kind,
                        args,
                        next_arg: next_arg + 1,
                        stage: CallArgStage::KeywordSpread {
                            expr_span: exec_span(expr),
                        },
                        acc,
                        span,
                    });
                    return Ok(StepOutcome::Action(EvalAction::Expr(expr)));
                }
            }
        }

        // All arguments evaluated; finish the construct.
        match kind {
            CallKind::Method { receiver, name, .. } => {
                if let RuntimeValue::Function(ref func) = receiver
                    && name.as_str() == Some("op ()")
                    && matches!(func.imp, FunctionImpl::User { .. })
                {
                    return Ok(StepOutcome::CallUser(Box::new(PendingUserCall {
                        func: func.clone(),
                        args: acc.positional,
                        keywords: acc.keywords,
                        call_span: span.clone(),
                    })));
                }
                let out = self.invoke_method(
                    &receiver,
                    name,
                    &acc.positional,
                    &acc.keywords,
                    &acc.pos_spans,
                    span,
                )?;
                Ok(StepOutcome::Action(EvalAction::Value(out)))
            }
            CallKind::Direct { receiver } => {
                if let RuntimeValue::Function(ref func) = receiver
                    && matches!(func.imp, FunctionImpl::User { .. })
                {
                    return Ok(StepOutcome::CallUser(Box::new(PendingUserCall {
                        func: func.clone(),
                        args: acc.positional,
                        keywords: acc.keywords,
                        call_span: span.clone(),
                    })));
                }
                let out = self.invoke_call(
                    &receiver,
                    &acc.positional,
                    &acc.keywords,
                    &acc.pos_spans,
                    span,
                )?;
                Ok(StepOutcome::Action(EvalAction::Value(out)))
            }
            CallKind::MessageLiteral { name } => {
                let msg = RuntimeValue::from_message(name, acc.positional, acc.keywords)
                    .map_err(|e| EvalFlow::from_runtime(e.with_span(self.inherit_span(span))))?;
                Ok(StepOutcome::Action(EvalAction::Value(Some(msg))))
            }
            CallKind::ThrowBraced { problem } => {
                let mut cause: Option<Arc<ErrorObject>> = None;
                let mut stack_opt: Option<Value> = None;
                for (k, v) in acc.keywords {
                    match k.as_str() {
                        Some("cause") => match v {
                            RuntimeValue::Error(ref e) => cause = Some(e.clone()),
                            other => {
                                return Err(EvalFlow::from_runtime(
                                    RuntimeError::new(Problem::ThrowCauseNotError {
                                        class_name: Wtf8String::from(other.class_name().as_ref()),
                                    })
                                    .with_span(self.inherit_span(span)),
                                ));
                            }
                        },
                        Some("stack") => {
                            if !matches!(
                                v,
                                RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)
                            ) {
                                return Err(EvalFlow::from_runtime(
                                    RuntimeError::new(Problem::ThrowStackNotArray {
                                        class_name: Wtf8String::from(v.class_name().as_ref()),
                                    })
                                    .with_span(self.inherit_span(span)),
                                ));
                            }
                            match validate_error_stack(&v) {
                                Ok(s) => stack_opt = Some(s),
                                Err(why) => {
                                    return Err(EvalFlow::from_runtime(
                                        RuntimeError::new(Problem::ThrowStackNotWellFormed {
                                            why: Wtf8String::from(why),
                                        })
                                        .with_span(self.inherit_span(span)),
                                    ));
                                }
                            }
                        }
                        _ => {
                            return Err(EvalFlow::from_runtime(
                                RuntimeError::new(Problem::ThrowKeywordUnknown { key: k })
                                    .with_span(self.inherit_span(span)),
                            ));
                        }
                    }
                }
                let stack = stack_opt.unwrap_or_else(|| self.capture_stack(Some(span)));
                let iota_id = self.session.next_iota(None).id;
                let err_obj = make_error_object(iota_id, problem, cause, stack);
                Err(EvalFlow::from_thrown(err_obj))
            }
            CallKind::TemplateHoleKeywords {
                pieces,
                holes,
                hole_idx,
                cooked_pieces,
                rendered_holes,
                hole_value,
                hole_value_span,
                tpl_span,
            } => self
                .finish_template_hole(
                    pieces,
                    holes,
                    hole_idx,
                    cooked_pieces,
                    rendered_holes,
                    hole_value,
                    hole_value_span,
                    acc.keywords,
                    tpl_span,
                    frames,
                )
                .map(StepOutcome::Action),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn finish_template_hole<'a>(
        &mut self,
        pieces: &'a [Wtf8String],
        holes: &'a [TemplateHole],
        hole_idx: usize,
        cooked_pieces: Vec<Wtf8String>,
        mut rendered_holes: Vec<Wtf8String>,
        hole_value: Option<RuntimeValue>,
        hole_value_span: &'a Span,
        keywords: BTreeMap<Wtf8String, RuntimeValue>,
        tpl_span: &'a Span,
        frames: &mut Vec<Frame<'a>>,
    ) -> Result<EvalAction<'a>, EvalFlow> {
        let hole = &holes[hole_idx];
        let val = if hole.optional {
            hole_value
        } else {
            Some(self.require_val(hole_value, "a method argument", hole_value_span)?)
        };
        let parsed = parse_template_hole(val, hole.directive.clone(), &keywords)
            .map_err(|e| self.attach_flow_span(EvalFlow::from(e), &hole.span))?;
        let rendered = self.render_parsed_template_hole(parsed, &hole.span, tpl_span)?;
        rendered_holes.push(rendered);

        let next_idx = hole_idx + 1;
        if next_idx < holes.len() {
            let next_hole = &holes[next_idx];
            frames.push(Frame::TemplateHoleVal {
                pieces,
                holes,
                hole_idx: next_idx,
                cooked_pieces,
                rendered_holes,
                value_span: exec_span(&next_hole.value),
                tpl_span,
            });
            return Ok(EvalAction::Expr(&next_hole.value));
        }

        // Stitch cooked pieces and rendered holes, checking MAX_TEXT_LENGTH.
        let mut out = Wtf8Buf::new();
        let mut total_u16 = 0usize;
        for (i, piece) in cooked_pieces.iter().enumerate() {
            total_u16 += utf16_code_unit_len(piece);
            if total_u16 > MAX_TEXT_LENGTH {
                return Err(EvalFlow::from_runtime(
                    RuntimeError::new(Problem::TextTooLong {
                        max: BigInt::from(MAX_TEXT_LENGTH),
                    })
                    .with_span(self.inherit_span(tpl_span)),
                ));
            }
            out.push_wtf8(piece);
            if let Some(h) = rendered_holes.get(i) {
                total_u16 += utf16_code_unit_len(h);
                if total_u16 > MAX_TEXT_LENGTH {
                    return Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::TextTooLong {
                            max: BigInt::from(MAX_TEXT_LENGTH),
                        })
                        .with_span(self.inherit_span(tpl_span)),
                    ));
                }
                out.push_wtf8(h);
            }
        }
        Ok(EvalAction::Value(Some(RuntimeValue::Data(Value::String(
            out.into_string(),
        )))))
    }

    fn render_parsed_template_hole(
        &mut self,
        parsed: ParsedTemplateHole,
        span: &Span,
        call_span: &Span,
    ) -> Result<Wtf8String, EvalFlow> {
        let raw = if let Some(arr_spec) = parsed.array_spec {
            // `array:` option — value must be a dense array (or `void` -> empty).
            let Some(ref hole_val) = parsed.value else {
                return apply_template_widths(arr_spec.empty, parsed.min_width, parsed.max_width)
                    .map_err(|e| self.attach_flow_span(EvalFlow::from(e), span));
            };
            if !matches!(
                hole_val,
                RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)
            ) {
                return Err(EvalFlow::from_runtime(
                    RuntimeError::new(Problem::TemplateArrayNotArray {
                        class_name: Wtf8String::from(hole_val.class_name().as_ref()),
                    })
                    .with_span(self.inherit_span(span)),
                ));
            }
            let (len, sparse) = array_sparse_map(hole_val);
            let mut items = Vec::with_capacity(len);
            for i in 0..len {
                let Some(elem) = sparse.get(&i) else {
                    return Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::TemplateArrayHasHole {
                            hole: BigInt::from(i),
                        })
                        .with_span(self.inherit_span(span)),
                    ));
                };
                items.push(elem.clone());
            }

            if items.is_empty() {
                arr_spec.empty
            } else {
                let mut out = Wtf8Buf::new();
                out.push_wtf8(&arr_spec.open);
                let count = items.len();
                for (idx, item) in items.into_iter().enumerate() {
                    if idx > 0 {
                        out.push_wtf8(arr_spec.sep_before(idx, count));
                    }
                    let mapped_val = if let Some(ref map_fn) = arr_spec.map {
                        let res = self.invoke_call(
                            map_fn,
                            &[RuntimeValue::Data(Value::int(idx)), item],
                            &BTreeMap::new(),
                            &[],
                            call_span,
                        )?;
                        match res {
                            Some(v) => v,
                            None => {
                                return Err(EvalFlow::from_runtime(
                                    RuntimeError::new(Problem::TemplateArrayMapVoid {
                                        index: BigInt::from(idx),
                                    })
                                    .with_span(self.inherit_span(span)),
                                ));
                            }
                        }
                    } else {
                        item
                    };
                    let piece = render_template_item(
                        Some(&mapped_val),
                        parsed.directive.as_ref(),
                        &parsed.format_options,
                    )
                    .map_err(|e| self.attach_flow_span(EvalFlow::from(e), span))?;
                    out.push_wtf8(&piece);
                }
                out.push_wtf8(&arr_spec.close);
                out.into_string()
            }
        } else {
            render_template_item(
                parsed.value.as_ref(),
                parsed.directive.as_ref(),
                &parsed.format_options,
            )
            .map_err(|e| self.attach_flow_span(EvalFlow::from(e), span))?
        };

        apply_template_widths(raw, parsed.min_width, parsed.max_width)
            .map_err(|e| self.attach_flow_span(EvalFlow::from(e), span))
    }

    fn invoke_call(
        &mut self,
        receiver: &RuntimeValue,
        args: &[RuntimeValue],
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        arg_spans: &[Span],
        call_span: &Span,
    ) -> Result<Option<RuntimeValue>, EvalFlow> {
        let op_call = Wtf8String::from("op ()");
        self.invoke_method(receiver, &op_call, args, keywords, arg_spans, call_span)
    }

    fn invoke_method(
        &mut self,
        receiver: &RuntimeValue,
        name: &Wtf8String,
        args: &[RuntimeValue],
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        arg_spans: &[Span],
        call_span: &Span,
    ) -> Result<Option<RuntimeValue>, EvalFlow> {
        let prev_site = self.current_call_site.replace(self.inherit_span(call_span));
        let res = self.invoke_method_inner(receiver, name, args, keywords, arg_spans, call_span);
        self.current_call_site = prev_site;
        res
    }

    fn invoke_method_inner(
        &mut self,
        receiver: &RuntimeValue,
        name: &Wtf8String,
        args: &[RuntimeValue],
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        arg_spans: &[Span],
        call_span: &Span,
    ) -> Result<Option<RuntimeValue>, EvalFlow> {
        match (receiver, name.as_str()) {
            // Function invocation (`f(...)` or `f."op ()"(...)`).
            (RuntimeValue::Function(func), Some("op ()")) => {
                self.call_function(func, args, keywords, arg_spans, call_span)
            }
            // Breaker `break(?value)`.
            (RuntimeValue::Breaker(brk), Some("break")) => {
                if args.len() > 1 {
                    return Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::ArgCount {
                            callee: Wtf8String::from("method"),
                            name: Some(name.clone()),
                            min: BigInt::from(0),
                            max: Some(BigInt::from(1)),
                            actual: BigInt::from(args.len()),
                        })
                        .with_span(self.inherit_span(call_span)),
                    ));
                }
                if let Some(first_key) = keywords.keys().next() {
                    return Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::KeywordUnknown {
                            callee: Wtf8String::from("method"),
                            name: Some(name.clone()),
                            key: first_key.clone(),
                        })
                        .with_span(self.inherit_span(call_span)),
                    ));
                }
                if !brk.is_active() {
                    return Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::BreakerFinished {
                            breaker_name: brk.binding_name.clone(),
                        })
                        .with_span(self.inherit_span(call_span)),
                    ));
                }
                let val = args.first().cloned();
                if brk.is_exit
                    && let Some(ref v) = val
                {
                    match v {
                        RuntimeValue::Data(Value::Int(k)) => {
                            let big = k.as_bigint();
                            if big < &BigInt::from(0) || big > &BigInt::from(255) {
                                let sp = arg_spans
                                    .first()
                                    .cloned()
                                    .unwrap_or_else(|| self.inherit_span(call_span));
                                return Err(EvalFlow::from_runtime(
                                    RuntimeError::new(Problem::ArgOutOfRange {
                                        callee: Wtf8String::from("method"),
                                        name: Wtf8String::from("break"),
                                        index: BigInt::from(1),
                                        min: BigInt::from(0),
                                        max: BigInt::from(255),
                                        value: big.clone(),
                                    })
                                    .with_span(sp),
                                ));
                            }
                        }
                        other => {
                            let sp = arg_spans
                                .first()
                                .cloned()
                                .unwrap_or_else(|| self.inherit_span(call_span));
                            return Err(EvalFlow::from_runtime(
                                RuntimeError::new(Problem::ArgWrongClass {
                                    callee: Wtf8String::from("method"),
                                    name: Wtf8String::from("break"),
                                    index: BigInt::from(1),
                                    expected: vec![Wtf8String::from("Int")],
                                    class_name: Wtf8String::from(other.class_name().as_ref()),
                                })
                                .with_span(sp),
                            ));
                        }
                    }
                }
                Err(EvalFlow::Break {
                    breaker: brk.clone(),
                    value: val,
                })
            }
            // `new Error(problem, cause?: e, stack?: s)` (`Error."op new"`).
            (RuntimeValue::Class(ClassObject::Class(BuiltinClass::Error)), Some("op new")) => {
                if args.len() != 1 {
                    return Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::ArgCount {
                            callee: Wtf8String::from("method"),
                            name: Some(name.clone()),
                            min: BigInt::from(1),
                            max: Some(BigInt::from(1)),
                            actual: BigInt::from(args.len()),
                        })
                        .with_span(self.inherit_span(call_span)),
                    ));
                }
                let problem = &args[0];
                if !matches!(
                    problem,
                    RuntimeValue::Data(Value::Pickle(_)) | RuntimeValue::RuntimePickle(_)
                ) {
                    let sp = arg_spans
                        .first()
                        .cloned()
                        .unwrap_or_else(|| self.inherit_span(call_span));
                    return Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::ArgWrongClass {
                            callee: Wtf8String::from("method"),
                            name: name.clone(),
                            index: BigInt::from(1),
                            expected: vec![Wtf8String::from("Pickle")],
                            class_name: Wtf8String::from(problem.class_name().as_ref()),
                        })
                        .with_span(sp),
                    ));
                }
                let mut cause: Option<Arc<ErrorObject>> = None;
                let mut stack_opt: Option<Value> = None;
                for (k, v) in keywords {
                    match k.as_str() {
                        Some("cause") => match v {
                            RuntimeValue::Error(e) => cause = Some(e.clone()),
                            other => {
                                return Err(EvalFlow::from_runtime(
                                    RuntimeError::new(Problem::OptionWrongValue {
                                        subject: Wtf8String::from("keyword"),
                                        key: k.clone(),
                                        expected: Wtf8String::from("an `Error`"),
                                        actual: Wtf8String::from(format!(
                                            "a value of class `{}`",
                                            content_of_wtf8(&Wtf8String::from(
                                                other.class_name().as_ref()
                                            ))
                                        )),
                                    })
                                    .with_span(self.inherit_span(call_span)),
                                ));
                            }
                        },
                        Some("stack") => {
                            if !matches!(
                                v,
                                RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_)
                            ) {
                                return Err(EvalFlow::from_runtime(
                                    RuntimeError::new(Problem::OptionWrongClass {
                                        subject: Wtf8String::from("keyword"),
                                        key: k.clone(),
                                        expected: vec![Wtf8String::from("Array")],
                                        class_name: Wtf8String::from(v.class_name().as_ref()),
                                    })
                                    .with_span(self.inherit_span(call_span)),
                                ));
                            }
                            match validate_error_stack(v) {
                                Ok(s) => stack_opt = Some(s),
                                Err(why) => {
                                    return Err(EvalFlow::from_runtime(
                                        RuntimeError::new(Problem::OptionNotWellFormed {
                                            subject: Wtf8String::from("keyword"),
                                            key: k.clone(),
                                            expected: Wtf8String::from(
                                                "an `array` of stack frames",
                                            ),
                                            why: Wtf8String::from(why),
                                        })
                                        .with_span(self.inherit_span(call_span)),
                                    ));
                                }
                            }
                        }
                        _ => {
                            return Err(EvalFlow::from_runtime(
                                RuntimeError::new(Problem::KeywordUnknown {
                                    callee: Wtf8String::from("method"),
                                    name: Some(name.clone()),
                                    key: k.clone(),
                                })
                                .with_span(self.inherit_span(call_span)),
                            ));
                        }
                    }
                }
                let stack = stack_opt.unwrap_or_else(|| self.capture_stack(Some(call_span)));
                let iota_id = self.session.next_iota(None).id;
                Ok(Some(RuntimeValue::Error(make_error_object(
                    iota_id,
                    problem.clone(),
                    cause,
                    stack,
                ))))
            }
            // `intrinsics."get exit"()`
            (RuntimeValue::Intrinsics(id), Some("get exit")) if *id >= 0 => {
                if !args.is_empty() {
                    return Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::ArgCount {
                            callee: Wtf8String::from("method"),
                            name: Some(name.clone()),
                            min: BigInt::from(0),
                            max: Some(BigInt::from(0)),
                            actual: BigInt::from(args.len()),
                        })
                        .with_span(self.inherit_span(call_span)),
                    ));
                }
                if let Some(first_key) = keywords.keys().next() {
                    return Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::KeywordUnknown {
                            callee: Wtf8String::from("method"),
                            name: Some(name.clone()),
                            key: first_key.clone(),
                        })
                        .with_span(self.inherit_span(call_span)),
                    ));
                }
                Ok(Some(RuntimeValue::Breaker(
                    self.session.exit_breaker.clone(),
                )))
            }
            // `intrinsics.interpolate(pieces, hole1, hole2, ...)`
            (RuntimeValue::Intrinsics(_), Some("interpolate")) => {
                self.eval_intrinsics_interpolate(args, keywords, arg_spans, call_span)
            }
            // Collection callback methods (`forEach`, `map`, `filter`).
            (
                RuntimeValue::Data(Value::Array(_)) | RuntimeValue::RuntimeArray(_),
                Some("forEach" | "map" | "filter"),
            ) => self.eval_array_callback(receiver, name, args, keywords, arg_spans, call_span),
            (
                RuntimeValue::Data(Value::Record(_)) | RuntimeValue::RuntimeRecord(_),
                Some("forEach" | "map" | "filter"),
            ) => self.eval_record_callback(receiver, name, args, keywords, arg_spans, call_span),
            (RuntimeValue::Data(Value::String(s)), Some("forEach" | "map")) => {
                self.eval_string_callback(s, name, args, keywords, arg_spans, call_span)
            }
            (RuntimeValue::Data(Value::Blob(bytes)), Some("forEach" | "map")) => {
                self.eval_blob_callback(bytes, name, args, keywords, arg_spans, call_span)
            }
            // All other methods delegate to `methods::eval_method_call`.
            _ => eval_method_call(
                receiver,
                name,
                args,
                keywords,
                arg_spans,
                &mut self.session.next_iota_id,
            )
            .map_err(|e| self.attach_flow_span(EvalFlow::from(e), call_span)),
        }
    }

    fn eval_intrinsics_interpolate(
        &mut self,
        args: &[RuntimeValue],
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        arg_spans: &[Span],
        call_span: &Span,
    ) -> Result<Option<RuntimeValue>, EvalFlow> {
        if let Some(first_key) = keywords.keys().next() {
            return Err(EvalFlow::from_runtime(
                RuntimeError::new(Problem::KeywordUnknown {
                    callee: Wtf8String::from("method"),
                    name: Some(Wtf8String::from("interpolate")),
                    key: first_key.clone(),
                })
                .with_span(self.inherit_span(call_span)),
            ));
        }
        if args.is_empty() {
            return Err(EvalFlow::from_runtime(
                RuntimeError::new(Problem::ArgCount {
                    callee: Wtf8String::from("method"),
                    name: Some(Wtf8String::from("interpolate")),
                    min: BigInt::from(1),
                    max: None,
                    actual: BigInt::from(0),
                })
                .with_span(self.inherit_span(call_span)),
            ));
        }
        let pieces_span = arg_spans
            .first()
            .cloned()
            .unwrap_or_else(|| self.inherit_span(call_span));
        let cooked = cook_template_pieces(&args[0])
            .map_err(|e| self.attach_flow_span(EvalFlow::from(e), &pieces_span))?;
        let hole_args = &args[1..];
        if cooked.len() != hole_args.len() + 1 {
            return Err(EvalFlow::from_runtime(
                RuntimeError::new(Problem::TemplateHoleCount {
                    pieces: BigInt::from(cooked.len()),
                    holes: BigInt::from(hole_args.len()),
                })
                .with_span(self.inherit_span(&pieces_span)),
            ));
        }
        let mut out = Wtf8Buf::new();
        let mut total_u16 = 0usize;
        for (i, piece) in cooked.iter().enumerate() {
            total_u16 += utf16_code_unit_len(piece);
            if total_u16 > MAX_TEXT_LENGTH {
                return Err(EvalFlow::from_runtime(
                    RuntimeError::new(Problem::TextTooLong {
                        max: BigInt::from(MAX_TEXT_LENGTH),
                    })
                    .with_span(self.inherit_span(call_span)),
                ));
            }
            out.push_wtf8(piece);
            if let Some(hole_arg) = hole_args.get(i) {
                let hspan = arg_spans
                    .get(i + 1)
                    .cloned()
                    .unwrap_or_else(|| self.inherit_span(call_span));
                let parsed = parse_template_hole_record(hole_arg, i + 2)
                    .map_err(|e| self.attach_flow_span(EvalFlow::from(e), &hspan))?;
                let rendered = self.render_parsed_template_hole(parsed, &hspan, call_span)?;
                total_u16 += utf16_code_unit_len(&rendered);
                if total_u16 > MAX_TEXT_LENGTH {
                    return Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::TextTooLong {
                            max: BigInt::from(MAX_TEXT_LENGTH),
                        })
                        .with_span(self.inherit_span(call_span)),
                    ));
                }
                out.push_wtf8(&rendered);
            }
        }
        Ok(Some(RuntimeValue::Data(Value::String(out.into_string()))))
    }

    fn require_callable_arg(
        &self,
        method: &Wtf8String,
        arg: &RuntimeValue,
        arg_span: &Span,
    ) -> Result<Arc<FunctionObject>, EvalFlow> {
        match arg {
            RuntimeValue::Function(f) => Ok(f.clone()),
            other => {
                let err = missing_method_error(other, &Wtf8String::from("op ()"))
                    .with_span(self.inherit_span(arg_span));
                let _ = method;
                Err(EvalFlow::from_runtime(err))
            }
        }
    }

    fn check_callback_call_args(
        &self,
        method: &Wtf8String,
        args: &[RuntimeValue],
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        call_span: &Span,
    ) -> Result<(), EvalFlow> {
        if args.len() != 1 {
            return Err(EvalFlow::from_runtime(
                RuntimeError::new(Problem::ArgCount {
                    callee: Wtf8String::from("method"),
                    name: Some(method.clone()),
                    min: BigInt::from(1),
                    max: Some(BigInt::from(1)),
                    actual: BigInt::from(args.len()),
                })
                .with_span(self.inherit_span(call_span)),
            ));
        }
        if let Some(first_key) = keywords.keys().next() {
            return Err(EvalFlow::from_runtime(
                RuntimeError::new(Problem::KeywordUnknown {
                    callee: Wtf8String::from("method"),
                    name: Some(method.clone()),
                    key: first_key.clone(),
                })
                .with_span(self.inherit_span(call_span)),
            ));
        }
        Ok(())
    }

    fn eval_array_callback(
        &mut self,
        receiver: &RuntimeValue,
        method: &Wtf8String,
        args: &[RuntimeValue],
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        arg_spans: &[Span],
        call_span: &Span,
    ) -> Result<Option<RuntimeValue>, EvalFlow> {
        self.check_callback_call_args(method, args, keywords, call_span)?;
        let fn_span = arg_spans
            .first()
            .cloned()
            .unwrap_or_else(|| self.inherit_span(call_span));
        let func = self.require_callable_arg(method, &args[0], &fn_span)?;
        let (len, sparse) = array_sparse_map(receiver);
        let no_kw = BTreeMap::new();

        match method.as_str() {
            Some("forEach") => {
                for (idx, elem) in sparse {
                    self.call_function(
                        &func,
                        &[RuntimeValue::Data(Value::int(idx)), elem],
                        &no_kw,
                        &[],
                        call_span,
                    )?;
                }
                Ok(None)
            }
            Some("filter") => {
                let mut builder = RuntimeArrayBuilder::new();
                for (idx, elem) in sparse {
                    let res = self.call_function(
                        &func,
                        &[RuntimeValue::Data(Value::int(idx)), elem.clone()],
                        &no_kw,
                        &[],
                        call_span,
                    )?;
                    if expect_filter_bool(res, call_span)? {
                        builder.push(elem).map_err(|e| {
                            EvalFlow::from_runtime(e.with_span(self.inherit_span(call_span)))
                        })?;
                    }
                }
                let out = builder.finish().map_err(|e| {
                    EvalFlow::from_runtime(e.with_span(self.inherit_span(call_span)))
                })?;
                Ok(Some(out))
            }
            Some("map") => {
                let mut builder = RuntimeArrayBuilder::new();
                let mut cursor = 0usize;
                for (idx, elem) in sparse {
                    if idx > cursor {
                        builder.push_holes(idx - cursor).map_err(|e| {
                            EvalFlow::from_runtime(e.with_span(self.inherit_span(call_span)))
                        })?;
                    }
                    let res = self.call_function(
                        &func,
                        &[RuntimeValue::Data(Value::int(idx)), elem],
                        &no_kw,
                        &[],
                        call_span,
                    )?;
                    match res {
                        Some(v) => builder.push(v).map_err(|e| {
                            EvalFlow::from_runtime(e.with_span(self.inherit_span(call_span)))
                        })?,
                        None => builder.push_holes(1).map_err(|e| {
                            EvalFlow::from_runtime(e.with_span(self.inherit_span(call_span)))
                        })?,
                    }
                    cursor = idx + 1;
                }
                if len > cursor {
                    builder.push_holes(len - cursor).map_err(|e| {
                        EvalFlow::from_runtime(e.with_span(self.inherit_span(call_span)))
                    })?;
                }
                let out = builder.finish().map_err(|e| {
                    EvalFlow::from_runtime(e.with_span(self.inherit_span(call_span)))
                })?;
                Ok(Some(out))
            }
            _ => unreachable!(),
        }
    }

    fn eval_record_callback(
        &mut self,
        receiver: &RuntimeValue,
        method: &Wtf8String,
        args: &[RuntimeValue],
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        arg_spans: &[Span],
        call_span: &Span,
    ) -> Result<Option<RuntimeValue>, EvalFlow> {
        self.check_callback_call_args(method, args, keywords, call_span)?;
        let fn_span = arg_spans
            .first()
            .cloned()
            .unwrap_or_else(|| self.inherit_span(call_span));
        let func = self.require_callable_arg(method, &args[0], &fn_span)?;
        let entries = record_map(receiver);
        let no_kw = BTreeMap::new();

        match method.as_str() {
            Some("forEach") => {
                for (k, v) in entries {
                    let sym = Value::Symbol(FabricSymbol::new(k).expect("record key is symbol"));
                    self.call_function(
                        &func,
                        &[RuntimeValue::Data(sym), v],
                        &no_kw,
                        &[],
                        call_span,
                    )?;
                }
                Ok(None)
            }
            Some("filter") => {
                let mut kept = BTreeMap::new();
                for (k, v) in entries {
                    let sym =
                        Value::Symbol(FabricSymbol::new(k.clone()).expect("record key is symbol"));
                    let res = self.call_function(
                        &func,
                        &[RuntimeValue::Data(sym), v.clone()],
                        &no_kw,
                        &[],
                        call_span,
                    )?;
                    if expect_filter_bool(res, call_span)? {
                        kept.insert(k, v);
                    }
                }
                let out = RuntimeValue::from_record_map(kept).map_err(|e| {
                    EvalFlow::from_runtime(e.with_span(self.inherit_span(call_span)))
                })?;
                Ok(Some(out))
            }
            Some("map") => {
                let mut mapped = BTreeMap::new();
                for (k, v) in entries {
                    let sym =
                        Value::Symbol(FabricSymbol::new(k.clone()).expect("record key is symbol"));
                    let res = self.call_function(
                        &func,
                        &[RuntimeValue::Data(sym), v],
                        &no_kw,
                        &[],
                        call_span,
                    )?;
                    if let Some(new_v) = res {
                        mapped.insert(k, new_v);
                    }
                }
                let out = RuntimeValue::from_record_map(mapped).map_err(|e| {
                    EvalFlow::from_runtime(e.with_span(self.inherit_span(call_span)))
                })?;
                Ok(Some(out))
            }
            _ => unreachable!(),
        }
    }

    fn eval_string_callback(
        &mut self,
        s: &Wtf8String,
        method: &Wtf8String,
        args: &[RuntimeValue],
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        arg_spans: &[Span],
        call_span: &Span,
    ) -> Result<Option<RuntimeValue>, EvalFlow> {
        self.check_callback_call_args(method, args, keywords, call_span)?;
        let fn_span = arg_spans
            .first()
            .cloned()
            .unwrap_or_else(|| self.inherit_span(call_span));
        let func = self.require_callable_arg(method, &args[0], &fn_span)?;
        let cps: Vec<u32> = s.code_points().collect();
        let no_kw = BTreeMap::new();

        match method.as_str() {
            Some("forEach") => {
                for (idx, cp) in cps.into_iter().enumerate() {
                    let mut buf = Wtf8Buf::new();
                    buf.push_code_point(cp).expect("valid code point");
                    let cp_val = RuntimeValue::Data(Value::String(buf.into_string()));
                    self.call_function(
                        &func,
                        &[RuntimeValue::Data(Value::int(idx)), cp_val],
                        &no_kw,
                        &[],
                        call_span,
                    )?;
                }
                Ok(None)
            }
            Some("map") => {
                let mut out = Wtf8Buf::new();
                for (idx, cp) in cps.into_iter().enumerate() {
                    let mut buf = Wtf8Buf::new();
                    buf.push_code_point(cp).expect("valid code point");
                    let cp_val = RuntimeValue::Data(Value::String(buf.into_string()));
                    let res = self.call_function(
                        &func,
                        &[RuntimeValue::Data(Value::int(idx)), cp_val],
                        &no_kw,
                        &[],
                        call_span,
                    )?;
                    let expected = "a one-code-point `string`";
                    let out_s = match res {
                        None => {
                            return Err(EvalFlow::from_runtime(
                                RuntimeError::new(Problem::GivenFunctionResult {
                                    callee: Wtf8String::from("method"),
                                    name: Wtf8String::from("map"),
                                    expected: Wtf8String::from(expected),
                                    actual: Wtf8String::from("`void`"),
                                })
                                .with_span(self.inherit_span(call_span)),
                            ));
                        }
                        Some(RuntimeValue::Data(Value::String(ref rs))) => {
                            if rs.code_point_len() != 1 {
                                return Err(EvalFlow::from_runtime(
                                    RuntimeError::new(Problem::GivenFunctionResult {
                                        callee: Wtf8String::from("method"),
                                        name: Wtf8String::from("map"),
                                        expected: Wtf8String::from(expected),
                                        actual: Wtf8String::from(format!(
                                            "a `string` of {} code points",
                                            rs.code_point_len()
                                        )),
                                    })
                                    .with_span(self.inherit_span(call_span)),
                                ));
                            }
                            rs.clone()
                        }
                        Some(other) => {
                            return Err(EvalFlow::from_runtime(
                                RuntimeError::new(Problem::GivenFunctionResult {
                                    callee: Wtf8String::from("method"),
                                    name: Wtf8String::from("map"),
                                    expected: Wtf8String::from(expected),
                                    actual: Wtf8String::from(format!(
                                        "a value of class `{}`",
                                        content_of_wtf8(&Wtf8String::from(
                                            other.class_name().as_ref()
                                        ))
                                    )),
                                })
                                .with_span(self.inherit_span(call_span)),
                            ));
                        }
                    };
                    out.push_wtf8(&out_s);
                }
                Ok(Some(RuntimeValue::Data(Value::String(out.into_string()))))
            }
            _ => unreachable!(),
        }
    }

    fn eval_blob_callback(
        &mut self,
        bytes: &[u8],
        method: &Wtf8String,
        args: &[RuntimeValue],
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        arg_spans: &[Span],
        call_span: &Span,
    ) -> Result<Option<RuntimeValue>, EvalFlow> {
        self.check_callback_call_args(method, args, keywords, call_span)?;
        let fn_span = arg_spans
            .first()
            .cloned()
            .unwrap_or_else(|| self.inherit_span(call_span));
        let func = self.require_callable_arg(method, &args[0], &fn_span)?;
        let raw = bytes.to_vec();
        let no_kw = BTreeMap::new();

        match method.as_str() {
            Some("forEach") => {
                for (idx, b) in raw.into_iter().enumerate() {
                    self.call_function(
                        &func,
                        &[
                            RuntimeValue::Data(Value::int(idx)),
                            RuntimeValue::Data(Value::int(b)),
                        ],
                        &no_kw,
                        &[],
                        call_span,
                    )?;
                }
                Ok(None)
            }
            Some("map") => {
                let mut out = Vec::with_capacity(raw.len());
                for (idx, b) in raw.into_iter().enumerate() {
                    let res = self.call_function(
                        &func,
                        &[
                            RuntimeValue::Data(Value::int(idx)),
                            RuntimeValue::Data(Value::int(b)),
                        ],
                        &no_kw,
                        &[],
                        call_span,
                    )?;
                    let expected = "an `int` from 0 to 255";
                    let out_b = match res {
                        None => {
                            return Err(EvalFlow::from_runtime(
                                RuntimeError::new(Problem::GivenFunctionResult {
                                    callee: Wtf8String::from("method"),
                                    name: Wtf8String::from("map"),
                                    expected: Wtf8String::from(expected),
                                    actual: Wtf8String::from("`void`"),
                                })
                                .with_span(self.inherit_span(call_span)),
                            ));
                        }
                        Some(RuntimeValue::Data(Value::Int(ref k))) => {
                            match u8::try_from(k.as_bigint()) {
                                Ok(byte) => byte,
                                Err(_) => {
                                    return Err(EvalFlow::from_runtime(
                                        RuntimeError::new(Problem::GivenFunctionResult {
                                            callee: Wtf8String::from("method"),
                                            name: Wtf8String::from("map"),
                                            expected: Wtf8String::from(expected),
                                            actual: Wtf8String::from(format!(
                                                "`{}`",
                                                k.as_bigint()
                                            )),
                                        })
                                        .with_span(self.inherit_span(call_span)),
                                    ));
                                }
                            }
                        }
                        Some(other) => {
                            return Err(EvalFlow::from_runtime(
                                RuntimeError::new(Problem::GivenFunctionResult {
                                    callee: Wtf8String::from("method"),
                                    name: Wtf8String::from("map"),
                                    expected: Wtf8String::from(expected),
                                    actual: Wtf8String::from(format!(
                                        "a value of class `{}`",
                                        content_of_wtf8(&Wtf8String::from(
                                            other.class_name().as_ref()
                                        ))
                                    )),
                                })
                                .with_span(self.inherit_span(call_span)),
                            ));
                        }
                    };
                    out.push(out_b);
                }
                Ok(Some(RuntimeValue::Data(Value::blob(out))))
            }
            _ => unreachable!(),
        }
    }

    /// Invokes a [`FunctionObject`] (built-in or user closure), keeping the
    /// live Rust stack frame minimal across recursion by splitting argument
    /// setup and result checking into `#[inline(never)]` helpers.
    #[inline(never)]
    fn call_function(
        &mut self,
        func: &Arc<FunctionObject>,
        args: &[RuntimeValue],
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        arg_spans: &[Span],
        call_span: &Span,
    ) -> Result<Option<RuntimeValue>, EvalFlow> {
        match &func.imp {
            FunctionImpl::Builtin(builtin) => {
                let _ = arg_spans;
                call_builtin_fn(*builtin, args, keywords)
                    .map_err(|e| self.attach_flow_span(EvalFlow::from(e), call_span))
            }
            FunctionImpl::User { .. } => {
                let prep = self.prepare_user_call(func, args, keywords, call_span)?;
                let saved_scopes =
                    std::mem::replace(&mut self.scopes, vec![prep.env, prep.local_scope]);
                let saved_path = std::mem::replace(&mut self.source_path, prep.fn_path);
                let site = self.current_call_site.take();
                self.call_frames.push(ActiveCallFrame {
                    name: prep.def.name.clone(),
                    call_site: site.clone(),
                });

                let raw = self.eval_loop(Vec::new(), EvalAction::Expr(&prep.def.body));
                let body_res = self.finish_user_call(&prep.def, prep.result_guard.as_ref(), raw);

                self.call_frames.pop();
                self.current_call_site = site;
                self.scopes = saved_scopes;
                self.source_path = saved_path;
                body_res
            }
        }
    }

    #[inline(never)]
    fn finish_user_call(
        &mut self,
        def: &FnDef,
        result_guard: Option<&RuntimeValue>,
        raw: Result<Option<RuntimeValue>, EvalFlow>,
    ) -> Result<Option<RuntimeValue>, EvalFlow> {
        let checked = match raw {
            Ok(val) => self.check_fn_result(def, result_guard, val),
            Err(e) => Err(e),
        };
        match checked {
            Ok(v) => Ok(v),
            Err(mut flow) => {
                let _ = self.catchable_error_of(&mut flow);
                Err(flow)
            }
        }
    }

    #[inline(never)]
    fn prepare_user_call(
        &mut self,
        func: &Arc<FunctionObject>,
        args: &[RuntimeValue],
        keywords: &BTreeMap<Wtf8String, RuntimeValue>,
        call_span: &Span,
    ) -> Result<Box<PreparedUserCall>, EvalFlow> {
        let FunctionImpl::User {
            def,
            env,
            arg_guards,
            result_guard,
            path,
        } = &func.imp
        else {
            unreachable!();
        };
        let def = def.clone();
        let env = env.clone();
        let arg_guards = arg_guards.clone();
        let result_guard = result_guard.clone();
        let fn_path = path.clone();

        // 1. Validate positional argument count (`FabricFunction.#checkCount`).
        let mut req_count = 0usize;
        let mut opt_count = 0usize;
        let mut has_rest = false;
        let mut kw_decls: Vec<&ParamDecl> = Vec::new();
        let mut has_kw_rest = false;
        for p in &def.params {
            match &p.kind {
                ParamKind::Required => req_count += 1,
                ParamKind::Optional => opt_count += 1,
                ParamKind::Rest => has_rest = true,
                ParamKind::Keyword { .. } | ParamKind::OptionalKeyword { .. } => kw_decls.push(p),
                ParamKind::KeywordRest => has_kw_rest = true,
            }
        }
        let got = args.len();
        if has_rest {
            if got < req_count {
                return Err(EvalFlow::from_runtime(
                    RuntimeError::new(Problem::ArgCount {
                        callee: Wtf8String::from("function"),
                        name: def.name.clone(),
                        min: BigInt::from(req_count),
                        max: None,
                        actual: BigInt::from(got),
                    })
                    .with_span(self.inherit_span(call_span)),
                ));
            }
        } else if opt_count > 0 {
            let max = req_count + opt_count;
            if got < req_count || got > max {
                return Err(EvalFlow::from_runtime(
                    RuntimeError::new(Problem::ArgCount {
                        callee: Wtf8String::from("function"),
                        name: def.name.clone(),
                        min: BigInt::from(req_count),
                        max: Some(BigInt::from(max)),
                        actual: BigInt::from(got),
                    })
                    .with_span(self.inherit_span(call_span)),
                ));
            }
        } else if got != req_count {
            return Err(EvalFlow::from_runtime(
                RuntimeError::new(Problem::ArgCount {
                    callee: Wtf8String::from("function"),
                    name: def.name.clone(),
                    min: BigInt::from(req_count),
                    max: Some(BigInt::from(req_count)),
                    actual: BigInt::from(got),
                })
                .with_span(self.inherit_span(call_span)),
            ));
        }

        // 2. Validate keywords (`FabricFunction.#checkedKeywords`).
        let takes_keywords = !kw_decls.is_empty() || has_kw_rest;
        if !takes_keywords {
            if let Some(first_k) = keywords.keys().next() {
                return Err(EvalFlow::from_runtime(
                    RuntimeError::new(Problem::KeywordUnknown {
                        callee: Wtf8String::from("function"),
                        name: def.name.clone(),
                        key: first_k.clone(),
                    })
                    .with_span(self.inherit_span(call_span)),
                ));
            }
        } else {
            if !has_kw_rest {
                for k in keywords.keys() {
                    let declared = kw_decls.iter().any(|p| {
                        matches!(
                            &p.kind,
                            ParamKind::Keyword { key } | ParamKind::OptionalKeyword { key }
                                if key == k
                        )
                    });
                    if !declared {
                        return Err(EvalFlow::from_runtime(
                            RuntimeError::new(Problem::KeywordUnknown {
                                callee: Wtf8String::from("function"),
                                name: def.name.clone(),
                                key: k.clone(),
                            })
                            .with_span(self.inherit_span(call_span)),
                        ));
                    }
                }
            }
            for p in &kw_decls {
                if let ParamKind::Keyword { key } = &p.kind
                    && !keywords.contains_key(key)
                {
                    return Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::KeywordMissing {
                            callee: Wtf8String::from("function"),
                            name: def.name.clone(),
                            key: key.clone(),
                        })
                        .with_span(self.inherit_span(call_span)),
                    ));
                }
            }
        }

        // 3. Bind parameters into local scope & check argument guards
        //    BEFORE pushing activation frame (errors locate at call site).
        let mut local_scope: HashMap<Wtf8String, VarCell> = HashMap::new();
        let own_name = def
            .name
            .clone()
            .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
        if def.name.is_none() || !env.contains_key(&own_name) {
            local_scope.insert(
                own_name,
                VarCell::new(
                    BindingKind::Function,
                    Some(RuntimeValue::Function(func.clone())),
                    None,
                    None,
                    true,
                ),
            );
        }

        let mut pos_idx = 0usize;
        for (p_idx, p) in def.params.iter().enumerate() {
            let bound_val: Option<RuntimeValue> = match &p.kind {
                ParamKind::Required => {
                    let v = args[pos_idx].clone();
                    pos_idx += 1;
                    Some(v)
                }
                ParamKind::Optional => {
                    let v = args.get(pos_idx).cloned();
                    pos_idx += 1;
                    v
                }
                ParamKind::Rest => {
                    let mut rb = RuntimeArrayBuilder::new();
                    for rest_v in args.get(pos_idx..).unwrap_or(&[]) {
                        rb.push(rest_v.clone()).map_err(|e| {
                            EvalFlow::from_runtime(e.with_span(self.inherit_span(call_span)))
                        })?;
                    }
                    let arr = rb.finish().map_err(|e| {
                        EvalFlow::from_runtime(e.with_span(self.inherit_span(call_span)))
                    })?;
                    Some(arr)
                }
                ParamKind::Keyword { key } | ParamKind::OptionalKeyword { key } => {
                    keywords.get(key).cloned()
                }
                ParamKind::KeywordRest => {
                    let mut rest_map = BTreeMap::new();
                    for (k, v) in keywords {
                        let declared = kw_decls.iter().any(|kd| {
                            matches!(
                                &kd.kind,
                                ParamKind::Keyword { key }
                                    | ParamKind::OptionalKeyword { key }
                                    if key == k
                            )
                        });
                        if !declared {
                            rest_map.insert(k.clone(), v.clone());
                        }
                    }
                    let rec = RuntimeValue::from_record_map(rest_map).map_err(|e| {
                        EvalFlow::from_runtime(e.with_span(self.inherit_span(call_span)))
                    })?;
                    Some(rec)
                }
            };

            if let (Some(v), Some(Some(g))) = (&bound_val, arg_guards.get(p_idx)) {
                self.check_guard(g, v, Some(call_span))?;
            }

            if let Some(ref pname) = p.name {
                local_scope.insert(
                    pname.clone(),
                    VarCell::new(BindingKind::Const, bound_val, None, None, true),
                );
            }
        }

        // 4. Enforce recursion depth limit (`EngineFailure::stackOverflow`).
        if self.call_frames.len() >= MAX_CALL_DEPTH {
            return Err(EvalFlow::from_runtime(RuntimeError::new(
                Problem::EngineFailure {
                    kind: Wtf8String::from("stackOverflow"),
                    message: Some(Wtf8String::from("Maximum call stack size exceeded")),
                },
            )));
        }

        Ok(Box::new(PreparedUserCall {
            def,
            env,
            local_scope,
            result_guard,
            fn_path,
        }))
    }

    fn check_fn_result(
        &mut self,
        def: &FnDef,
        result_guard: Option<&RuntimeValue>,
        val: Option<RuntimeValue>,
    ) -> Result<Option<RuntimeValue>, EvalFlow> {
        match &def.result_guard {
            Some(ResultGuard::Guard(guard)) => {
                let res_span = if guard.span.start.is_some() {
                    &guard.span
                } else {
                    def.body.span()
                };
                match val {
                    None => Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::VoidResult {})
                            .with_span(self.inherit_span(res_span)),
                    )),
                    Some(v) => {
                        let g = result_guard.expect("result guard pre-evaluated");
                        self.check_guard(g, &v, Some(res_span))?;
                        Ok(Some(v))
                    }
                }
            }
            Some(ResultGuard::Optional { guard, .. }) => {
                let res_span = if guard.span.start.is_some() {
                    &guard.span
                } else {
                    def.body.span()
                };
                match val {
                    None => Ok(None),
                    Some(v) => {
                        let g = result_guard.expect("result guard pre-evaluated");
                        self.check_guard(g, &v, Some(res_span))?;
                        Ok(Some(v))
                    }
                }
            }
            Some(ResultGuard::Void(_)) => Ok(val),
            None => {
                if val.is_none() && !def.result_opt {
                    return Err(EvalFlow::from_runtime(
                        RuntimeError::new(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the result of this function"),
                        })
                        .with_span(self.inherit_span(def.body.span())),
                    ));
                }
                Ok(val)
            }
        }
    }

    // -----------------------------------------------------------------------
    // Array and Record desugared evaluation
    // -----------------------------------------------------------------------

    #[allow(clippy::too_many_arguments)]
    fn advance_array<'a>(
        &mut self,
        items: &'a [ArrayItem],
        steps: Vec<ArrayStep>,
        mut step_idx: usize,
        mut item_idx: usize,
        mut pending: Vec<ArrayPendingPart>,
        mut builder: RuntimeArrayBuilder,
        span: &'a Span,
        frames: &mut Vec<Frame<'a>>,
    ) -> Result<EvalAction<'a>, EvalFlow> {
        while step_idx < steps.len() {
            let step = &steps[step_idx];
            while item_idx < step.end {
                let item = &items[item_idx];
                item_idx += 1;
                match item {
                    ArrayItem::LitHoles { count, .. } => {
                        pending.push(ArrayPendingPart::Holes(*count));
                    }
                    ArrayItem::Element(Expr::Literal { value, .. }) => {
                        pending.push(ArrayPendingPart::Elem(RuntimeValue::Data(value.clone())));
                    }
                    ArrayItem::Element(e) => {
                        frames.push(Frame::Array {
                            items,
                            steps,
                            step_idx,
                            item_idx,
                            cur_kind: ArrayCurKind::Element(exec_span(e)),
                            pending,
                            builder,
                            span,
                        });
                        return Ok(EvalAction::Expr(e));
                    }
                    ArrayItem::OptionalElement { expr, .. } => {
                        frames.push(Frame::Array {
                            items,
                            steps,
                            step_idx,
                            item_idx,
                            cur_kind: ArrayCurKind::Optional,
                            pending,
                            builder,
                            span,
                        });
                        return Ok(EvalAction::Expr(expr));
                    }
                    ArrayItem::HoleRun {
                        count: ce,
                        span: hspan,
                    } => {
                        let hole_span = match &step.kind {
                            ArrayStepKind::InitialHoleRun { hole_span } => hole_span.clone(),
                            _ => hspan.clone(),
                        };
                        frames.push(Frame::Array {
                            items,
                            steps,
                            step_idx,
                            item_idx,
                            cur_kind: ArrayCurKind::HoleCount {
                                count_span: exec_span(ce),
                                hole_span,
                            },
                            pending,
                            builder,
                            span,
                        });
                        return Ok(EvalAction::Expr(ce));
                    }
                    ArrayItem::Spread { expr: se, .. } => {
                        frames.push(Frame::Array {
                            items,
                            steps,
                            step_idx,
                            item_idx,
                            cur_kind: ArrayCurKind::Spread {
                                spread_span: exec_span(se),
                            },
                            pending,
                            builder,
                            span,
                        });
                        return Ok(EvalAction::Expr(se));
                    }
                    ArrayItem::Indexed { index, value, .. } => {
                        frames.push(Frame::Array {
                            items,
                            steps,
                            step_idx,
                            item_idx,
                            cur_kind: ArrayCurKind::IndexedIndex {
                                index_span: exec_span(index),
                                value,
                            },
                            pending,
                            builder,
                            span,
                        });
                        return Ok(EvalAction::Expr(index));
                    }
                }
            }

            let call_span = self.inherit_span(&step.call_span);
            if matches!(step.kind, ArrayStepKind::Indexed) {
                let base_arr = builder
                    .finish()
                    .map_err(|e| EvalFlow::from_runtime(e.with_span(call_span.clone())))?;
                let (mut len, mut map) = array_sparse_map(&base_arr);
                for part in pending.drain(..) {
                    let ArrayPendingPart::Indexed {
                        index,
                        index_span,
                        value,
                        ..
                    } = part
                    else {
                        unreachable!("indexed step only has Indexed parts");
                    };
                    let idx_usize = match index {
                        RuntimeValue::Data(Value::Int(ref k)) => {
                            if k.sign() == Sign::Minus {
                                let mname = match value {
                                    IndexedEvalVal::Hole => "without",
                                    _ => "with",
                                };
                                return Err(EvalFlow::from_runtime(
                                    RuntimeError::new(Problem::ArgNegative {
                                        callee: Wtf8String::from("method"),
                                        name: Wtf8String::from(mname),
                                        index: BigInt::from(1),
                                        value: k.as_bigint().clone(),
                                    })
                                    .with_span(index_span),
                                ));
                            }
                            let max_idx = BigInt::from(MAX_ARRAY_LENGTH - 1);
                            if k.as_bigint() > &max_idx {
                                return Err(EvalFlow::from_runtime(
                                    RuntimeError::array_too_long().with_span(call_span.clone()),
                                ));
                            }
                            usize::try_from(k.as_bigint()).expect("fits")
                        }
                        other => {
                            let mname = match value {
                                IndexedEvalVal::Hole => "without",
                                _ => "with",
                            };
                            return Err(EvalFlow::from_runtime(
                                RuntimeError::new(Problem::ArgWrongClass {
                                    callee: Wtf8String::from("method"),
                                    name: Wtf8String::from(mname),
                                    index: BigInt::from(1),
                                    expected: vec![Wtf8String::from("Int")],
                                    class_name: Wtf8String::from(other.class_name().as_ref()),
                                })
                                .with_span(index_span),
                            ));
                        }
                    };
                    match value {
                        IndexedEvalVal::Set(v) => {
                            map.insert(idx_usize, v);
                            if idx_usize + 1 > len {
                                len = idx_usize + 1;
                            }
                        }
                        IndexedEvalVal::Optional(opt_v) => {
                            if let Some(v) = opt_v {
                                map.insert(idx_usize, v);
                                if idx_usize + 1 > len {
                                    len = idx_usize + 1;
                                }
                            }
                        }
                        IndexedEvalVal::Hole => {
                            map.remove(&idx_usize);
                            if idx_usize + 1 > len {
                                len = idx_usize + 1;
                            }
                        }
                    }
                }
                let updated = RuntimeArrayBuilder::from_sparse_map(len, map)
                    .map_err(|e| EvalFlow::from_runtime(e.with_span(call_span.clone())))?;
                builder = RuntimeArrayBuilder::new();
                builder
                    .extend_from_runtime(&updated)
                    .map_err(|e| EvalFlow::from_runtime(e.with_span(call_span)))?;
            } else {
                for part in pending.drain(..) {
                    match part {
                        ArrayPendingPart::Elem(v) => {
                            builder.push(v).map_err(|e| {
                                EvalFlow::from_runtime(e.with_span(call_span.clone()))
                            })?;
                        }
                        ArrayPendingPart::Holes(n) => {
                            builder.push_holes(n).map_err(|e| {
                                EvalFlow::from_runtime(e.with_span(call_span.clone()))
                            })?;
                        }
                        ArrayPendingPart::Spread(arr_val) => {
                            builder.extend_from_runtime(&arr_val).map_err(|e| {
                                EvalFlow::from_runtime(e.with_span(call_span.clone()))
                            })?;
                        }
                        ArrayPendingPart::Indexed { .. } => unreachable!(),
                    }
                }
            }

            step_idx += 1;
            if let Some(next_step) = steps.get(step_idx) {
                item_idx = next_step.start;
            }
        }

        let arr = builder
            .finish()
            .map_err(|e| EvalFlow::from_runtime(e.with_span(self.inherit_span(span))))?;
        Ok(EvalAction::Value(Some(arr)))
    }

    #[allow(clippy::too_many_arguments)]
    fn advance_record<'a>(
        &mut self,
        items: &'a [RecordItem],
        steps: Vec<RecordStep>,
        mut step_idx: usize,
        mut item_idx: usize,
        mut pending_pairs: Vec<(RecordEntryKey<'a>, RuntimeValue)>,
        mut pending_keys: Vec<RecordEntryKey<'a>>,
        mut map: BTreeMap<Wtf8String, RuntimeValue>,
        span: &'a Span,
        frames: &mut Vec<Frame<'a>>,
    ) -> Result<EvalAction<'a>, EvalFlow> {
        while step_idx < steps.len() {
            let step = &steps[step_idx];
            match step.kind {
                RecordStepKind::Literal => {
                    for it in &items[step.start..step.end] {
                        let RecordItem::Entry(entry) = it else {
                            unreachable!();
                        };
                        let RecordKey::Static(ref k) = entry.key else {
                            unreachable!();
                        };
                        let RecordValue::Expr(Expr::Literal { ref value, .. }) = entry.value else {
                            unreachable!();
                        };
                        map.insert(k.clone(), RuntimeValue::Data(value.clone()));
                    }
                }
                RecordStepKind::Pairs { method_name } => {
                    if item_idx < step.end {
                        let RecordItem::Entry(entry) = &items[item_idx] else {
                            unreachable!();
                        };
                        item_idx += 1;
                        let RecordValue::Expr(ref ve) = entry.value else {
                            unreachable!();
                        };
                        match &entry.key {
                            RecordKey::Static(k) => {
                                frames.push(Frame::Record {
                                    items,
                                    steps,
                                    step_idx,
                                    item_idx,
                                    state: RecordCurState::PairVal {
                                        key: RecordEntryKey::Static(k.clone()),
                                        val_span: exec_span(ve),
                                    },
                                    pending_pairs,
                                    pending_keys,
                                    map,
                                    span,
                                });
                                return Ok(EvalAction::Expr(ve));
                            }
                            RecordKey::Computed(ke) => {
                                frames.push(Frame::Record {
                                    items,
                                    steps,
                                    step_idx,
                                    item_idx,
                                    state: RecordCurState::PairKey {
                                        key_span: exec_span(ke),
                                        val_expr: ve,
                                    },
                                    pending_pairs,
                                    pending_keys,
                                    map,
                                    span,
                                });
                                return Ok(EvalAction::Expr(ke));
                            }
                        }
                    }

                    let call_span = self.inherit_span(&step.call_span);
                    for (i, (key, val)) in pending_pairs.drain(..).enumerate() {
                        let k = match key {
                            RecordEntryKey::Static(s) => s,
                            RecordEntryKey::Computed { val: kv, key_span } => {
                                expect_record_key_val(
                                    &kv,
                                    method_name,
                                    2 * i + 1,
                                    &self.inherit_span(key_span),
                                )?
                            }
                        };
                        if k.code_point_len() > MAX_SYMBOL_LENGTH {
                            return Err(EvalFlow::from_runtime(
                                RuntimeError::symbol_too_long().with_span(call_span.clone()),
                            ));
                        }
                        map.insert(k, val);
                    }
                }
                RecordStepKind::Removals => {
                    while item_idx < step.end {
                        let RecordItem::Entry(entry) = &items[item_idx] else {
                            unreachable!();
                        };
                        item_idx += 1;
                        match &entry.key {
                            RecordKey::Static(k) => {
                                pending_keys.push(RecordEntryKey::Static(k.clone()));
                            }
                            RecordKey::Computed(ke) => {
                                frames.push(Frame::Record {
                                    items,
                                    steps,
                                    step_idx,
                                    item_idx,
                                    state: RecordCurState::RemovalKey {
                                        key_span: exec_span(ke),
                                    },
                                    pending_pairs,
                                    pending_keys,
                                    map,
                                    span,
                                });
                                return Ok(EvalAction::Expr(ke));
                            }
                        }
                    }

                    for (i, key) in pending_keys.drain(..).enumerate() {
                        let k = match key {
                            RecordEntryKey::Static(s) => s,
                            RecordEntryKey::Computed { val: kv, key_span } => {
                                expect_record_key_val(
                                    &kv,
                                    "without",
                                    i + 1,
                                    &self.inherit_span(key_span),
                                )?
                            }
                        };
                        map.remove(&k);
                    }
                }
                RecordStepKind::Opt => {
                    let step_start = step.start;
                    let step_end = step.end;
                    let RecordItem::Entry(entry) = &items[step_start] else {
                        unreachable!();
                    };
                    let RecordValue::Optional(ref ve) = entry.value else {
                        unreachable!();
                    };
                    match &entry.key {
                        RecordKey::Static(k) => {
                            frames.push(Frame::Record {
                                items,
                                steps,
                                step_idx,
                                item_idx: step_end,
                                state: RecordCurState::OptVal {
                                    key: RecordEntryKey::Static(k.clone()),
                                },
                                pending_pairs,
                                pending_keys,
                                map,
                                span,
                            });
                            return Ok(EvalAction::Expr(ve));
                        }
                        RecordKey::Computed(ke) => {
                            frames.push(Frame::Record {
                                items,
                                steps,
                                step_idx,
                                item_idx: step_end,
                                state: RecordCurState::OptKey {
                                    key_span: exec_span(ke),
                                    val_expr: ve,
                                },
                                pending_pairs,
                                pending_keys,
                                map,
                                span,
                            });
                            return Ok(EvalAction::Expr(ke));
                        }
                    }
                }
                RecordStepKind::Spread => {
                    let step_start = step.start;
                    let step_end = step.end;
                    let RecordItem::Spread { expr, .. } = &items[step_start] else {
                        unreachable!();
                    };
                    frames.push(Frame::Record {
                        items,
                        steps,
                        step_idx,
                        item_idx: step_end,
                        state: RecordCurState::Spread {
                            spread_span: exec_span(expr),
                        },
                        pending_pairs,
                        pending_keys,
                        map,
                        span,
                    });
                    return Ok(EvalAction::Expr(expr));
                }
            }

            step_idx += 1;
            if let Some(next_step) = steps.get(step_idx) {
                item_idx = next_step.start;
            }
        }

        let rec = RuntimeValue::from_record_map(map)
            .map_err(|e| EvalFlow::from_runtime(e.with_span(self.inherit_span(span))))?;
        Ok(EvalAction::Value(Some(rec)))
    }

    fn require_val(
        &self,
        val: Option<RuntimeValue>,
        use_desc: &str,
        span: &Span,
    ) -> Result<RuntimeValue, EvalFlow> {
        val.ok_or_else(|| {
            EvalFlow::from_runtime(
                RuntimeError::new(Problem::VoidUsed {
                    use_desc: Wtf8String::from(use_desc),
                })
                .with_span(self.inherit_span(span)),
            )
        })
    }

    fn require_bool(
        &self,
        val: Option<RuntimeValue>,
        part: &'static str,
        use_desc: &'static str,
        span: &Span,
    ) -> Result<bool, EvalFlow> {
        let v = self.require_val(val, use_desc, span)?;
        match v {
            RuntimeValue::Data(Value::Boolean(b)) => Ok(b),
            other => Err(EvalFlow::from_runtime(
                RuntimeError::new(Problem::PartWrongClass {
                    part: Wtf8String::from(part),
                    expected: vec![Wtf8String::from("Boolean")],
                    class_name: Wtf8String::from(other.class_name().as_ref()),
                })
                .with_span(self.inherit_span(span)),
            )),
        }
    }
}

impl CallKind<'_> {
    fn positional_arg_use(&self) -> &'static str {
        match self {
            CallKind::Method {
                name,
                is_escape_break,
                ..
            } => {
                if *is_escape_break {
                    return "the value of a `break` or `return`";
                }
                match name.as_str() {
                    Some("op []") => "a bracket key",
                    Some("op [..]" | "op [..!]") => "a slice bound",
                    Some("op ()") => "a call argument",
                    _ => "a method argument",
                }
            }
            CallKind::Direct { .. } => "a call argument",
            CallKind::MessageLiteral { .. } => "a message argument",
            CallKind::ThrowBraced { .. } | CallKind::TemplateHoleKeywords { .. } => {
                "a keyword argument"
            }
        }
    }
}

fn expect_filter_bool(res: Option<RuntimeValue>, span: &Span) -> Result<bool, EvalFlow> {
    match res {
        Some(RuntimeValue::Data(Value::Boolean(b))) => Ok(b),
        None => Err(EvalFlow::from_runtime(
            RuntimeError::new(Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("filter"),
                expected: Wtf8String::from("a `Boolean`"),
                actual: Wtf8String::from("`void`"),
            })
            .with_span(span.clone()),
        )),
        Some(other) => Err(EvalFlow::from_runtime(
            RuntimeError::new(Problem::GivenFunctionResult {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from("filter"),
                expected: Wtf8String::from("a `Boolean`"),
                actual: Wtf8String::from(format!(
                    "a value of class `{}`",
                    content_of_wtf8(&Wtf8String::from(other.class_name().as_ref()))
                )),
            })
            .with_span(span.clone()),
        )),
    }
}

fn receiver_use_desc(method_name: Option<&Wtf8String>) -> &'static str {
    match method_name.and_then(|n| n.as_str()) {
        None | Some("op ()") => "the receiver of a call",
        Some("op []") => "the receiver of a bracket form",
        Some("op [..]" | "op [..!]") => "the receiver of a slice form",
        Some(name) if name.starts_with("get ") => "the receiver of a getter call",
        _ => "the receiver of a method call",
    }
}

fn span_over(first: &Span, last: &Span) -> Span {
    match (first.start, last.start, last.length) {
        (Some(s1), Some(s2), Some(len2)) if s2 + len2 >= s1 => Span {
            path: first.path.clone().or_else(|| last.path.clone()),
            start: Some(s1),
            length: Some((s2 + len2) - s1),
        },
        _ => first.clone(),
    }
}

fn plan_array_steps(items: &[ArrayItem], literal_span: &Span) -> Vec<ArrayStep> {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum PieceKind {
        Literal,
        Elements,
        HoleRun,
        Optional,
        Spread,
        Indexed,
    }
    struct RawPiece {
        kind: PieceKind,
        start: usize,
        end: usize,
        span: Span,
    }

    let mut pieces: Vec<RawPiece> = Vec::new();
    for (idx, item) in items.iter().enumerate() {
        let kind = match item {
            ArrayItem::LitHoles { .. } | ArrayItem::Element(Expr::Literal { .. }) => {
                PieceKind::Literal
            }
            ArrayItem::Element(_) => PieceKind::Elements,
            ArrayItem::HoleRun { .. } => PieceKind::HoleRun,
            ArrayItem::OptionalElement { .. } => PieceKind::Optional,
            ArrayItem::Spread { .. } => PieceKind::Spread,
            ArrayItem::Indexed { .. } => PieceKind::Indexed,
        };
        let item_span = item.span();
        if matches!(
            kind,
            PieceKind::Literal | PieceKind::Elements | PieceKind::Indexed
        ) && let Some(last) = pieces.last_mut()
            && last.kind == kind
        {
            last.end = idx + 1;
            last.span = span_over(&last.span, item_span);
            continue;
        }
        pieces.push(RawPiece {
            kind,
            start: idx,
            end: idx + 1,
            span: item_span.clone(),
        });
    }

    if pieces.is_empty() {
        return Vec::new();
    }
    if pieces.len() == 1 {
        let only = &pieces[0];
        let kind = match only.kind {
            PieceKind::Literal => ArrayStepKind::Literal,
            PieceKind::Elements => ArrayStepKind::Elements,
            PieceKind::HoleRun => ArrayStepKind::InitialHoleRun {
                hole_span: literal_span.clone(),
            },
            PieceKind::Optional | PieceKind::Spread => ArrayStepKind::Concat,
            PieceKind::Indexed => ArrayStepKind::Indexed,
        };
        return vec![ArrayStep {
            kind,
            start: only.start,
            end: only.end,
            call_span: literal_span.clone(),
        }];
    }

    let mut steps = Vec::new();
    let mut chain_start: Option<Span> = None;
    let mut at = 0usize;

    match pieces[0].kind {
        PieceKind::Literal => {
            steps.push(ArrayStep {
                kind: ArrayStepKind::Literal,
                start: pieces[0].start,
                end: pieces[0].end,
                call_span: pieces[0].span.clone(),
            });
            chain_start = Some(pieces[0].span.clone());
            at = 1;
        }
        PieceKind::Elements => {
            steps.push(ArrayStep {
                kind: ArrayStepKind::Elements,
                start: pieces[0].start,
                end: pieces[0].end,
                call_span: pieces[0].span.clone(),
            });
            chain_start = Some(pieces[0].span.clone());
            at = 1;
        }
        PieceKind::HoleRun => {
            steps.push(ArrayStep {
                kind: ArrayStepKind::InitialHoleRun {
                    hole_span: pieces[0].span.clone(),
                },
                start: pieces[0].start,
                end: pieces[0].end,
                call_span: pieces[0].span.clone(),
            });
            chain_start = Some(pieces[0].span.clone());
            at = 1;
        }
        PieceKind::Indexed => {
            steps.push(ArrayStep {
                kind: ArrayStepKind::Indexed,
                start: pieces[0].start,
                end: pieces[0].end,
                call_span: pieces[0].span.clone(),
            });
            chain_start = Some(pieces[0].span.clone());
            at = 1;
        }
        PieceKind::Optional | PieceKind::Spread => {}
    }

    while at < pieces.len() {
        if pieces[at].kind == PieceKind::Elements {
            let p = &pieces[at];
            let first = chain_start.get_or_insert_with(|| p.span.clone());
            let call_span = if at + 1 == pieces.len() {
                literal_span.clone()
            } else {
                span_over(first, &p.span)
            };
            steps.push(ArrayStep {
                kind: ArrayStepKind::Elements,
                start: p.start,
                end: p.end,
                call_span,
            });
            at += 1;
        } else if pieces[at].kind == PieceKind::Indexed {
            let p = &pieces[at];
            let first = chain_start.get_or_insert_with(|| p.span.clone());
            let call_span = if at + 1 == pieces.len() {
                literal_span.clone()
            } else {
                span_over(first, &p.span)
            };
            steps.push(ArrayStep {
                kind: ArrayStepKind::Indexed,
                start: p.start,
                end: p.end,
                call_span,
            });
            at += 1;
        } else {
            let group_start = at;
            while at < pieces.len()
                && !matches!(pieces[at].kind, PieceKind::Elements | PieceKind::Indexed)
            {
                at += 1;
            }
            let first = chain_start.get_or_insert_with(|| pieces[group_start].span.clone());
            let call_span = if at == pieces.len() {
                literal_span.clone()
            } else {
                span_over(first, &pieces[at - 1].span)
            };
            steps.push(ArrayStep {
                kind: ArrayStepKind::Concat,
                start: pieces[group_start].start,
                end: pieces[at - 1].end,
                call_span,
            });
        }
    }

    steps
}

fn plan_record_steps(items: &[RecordItem], literal_span: &Span) -> Vec<RecordStep> {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum PieceKind {
        Literal,
        Pairs,
        Removals,
        Opt,
        Spread,
    }
    struct RawPiece {
        kind: PieceKind,
        start: usize,
        end: usize,
        span: Span,
    }

    let mut pieces: Vec<RawPiece> = Vec::new();
    for (idx, item) in items.iter().enumerate() {
        let (kind, item_span) = match item {
            RecordItem::Spread { span, .. } => (PieceKind::Spread, span),
            RecordItem::Entry(entry) => {
                let k = match (&entry.key, &entry.value) {
                    (RecordKey::Static(_), RecordValue::Expr(Expr::Literal { .. })) => {
                        PieceKind::Literal
                    }
                    (_, RecordValue::Expr(_)) => PieceKind::Pairs,
                    (_, RecordValue::Delete(_)) => PieceKind::Removals,
                    (_, RecordValue::Optional(_)) => PieceKind::Opt,
                };
                (k, &entry.span)
            }
        };
        if !matches!(kind, PieceKind::Opt | PieceKind::Spread)
            && let Some(last) = pieces.last_mut()
            && last.kind == kind
        {
            last.end = idx + 1;
            last.span = span_over(&last.span, item_span);
            continue;
        }
        pieces.push(RawPiece {
            kind,
            start: idx,
            end: idx + 1,
            span: item_span.clone(),
        });
    }

    let mut steps = Vec::with_capacity(pieces.len());
    let mut chain_start: Option<Span> = None;
    for (p_idx, p) in pieces.iter().enumerate() {
        let first = chain_start.get_or_insert_with(|| p.span.clone());
        let call_span = if p_idx + 1 == pieces.len() {
            literal_span.clone()
        } else {
            span_over(first, &p.span)
        };
        let kind = match p.kind {
            PieceKind::Literal => RecordStepKind::Literal,
            PieceKind::Pairs => RecordStepKind::Pairs {
                method_name: if p_idx == 0 { "record" } else { "with" },
            },
            PieceKind::Removals => RecordStepKind::Removals,
            PieceKind::Opt => RecordStepKind::Opt,
            PieceKind::Spread => RecordStepKind::Spread,
        };
        steps.push(RecordStep {
            kind,
            start: p.start,
            end: p.end,
            call_span,
        });
    }

    steps
}

fn expect_record_key_val(
    kv: &RuntimeValue,
    method_name: &str,
    index: usize,
    key_span: &Span,
) -> Result<Wtf8String, EvalFlow> {
    match kv {
        RuntimeValue::Data(Value::Symbol(s)) => Ok(s.as_wtf8().clone()),
        RuntimeValue::Data(Value::String(s)) => Ok(s.clone()),
        other => Err(EvalFlow::from_runtime(
            RuntimeError::new(Problem::ArgWrongClass {
                callee: Wtf8String::from("method"),
                name: Wtf8String::from(method_name),
                index: BigInt::from(index),
                expected: vec![Wtf8String::from("Symbol"), Wtf8String::from("String")],
                class_name: Wtf8String::from(other.class_name().as_ref()),
            })
            .with_span(key_span.clone()),
        )),
    }
}

/// Selects the precise span for a slice bound error (start or end bound when
/// present, otherwise the whole slice span).
fn slice_error_span<'a>(
    err: &RuntimeError,
    start_span: Option<&'a Span>,
    end_span: Option<&'a Span>,
    whole_span: &'a Span,
) -> &'a Span {
    match err.problem().tag().as_str() {
        Some("core.problem.SliceStartNegative@1") => start_span.unwrap_or(whole_span),
        Some("core.problem.SliceEndBeforeStart@1") => end_span.unwrap_or(whole_span),
        Some("core.problem.SliceBoundNotInt@1") => {
            if let Value::Record(rec) = err.problem().payload()
                && let Some(Value::Symbol(bound)) = rec.get(&Wtf8String::from("bound"))
            {
                match bound.as_str() {
                    Some("start") => return start_span.unwrap_or(whole_span),
                    Some("end") => return end_span.unwrap_or(whole_span),
                    _ => {}
                }
            }
            whole_span
        }
        _ => whole_span,
    }
}

/// Effective span of an expression as evaluated (`BlockResultExec.span` is the
/// result expression's span for non-optional `=> expr` blocks).
fn exec_span(expr: &Expr) -> &Span {
    match expr {
        Expr::Block {
            result: Some(res), ..
        } if !res.optional => res.expr.span(),
        _ => expr.span(),
    }
}

#[cfg(test)]
mod tests {
    use std::io::{self, Write};
    use std::sync::{Arc, Mutex};

    use flan_fval1::Layout;
    use flan_parse::ParseMode;

    use super::{EvalError, Session};
    use crate::runtime_value::stringify_runtime_debug;

    #[derive(Clone, Default)]
    struct SharedBuf(Arc<Mutex<Vec<u8>>>);

    impl SharedBuf {
        fn take_string(&self) -> String {
            String::from_utf8(self.0.lock().unwrap().clone()).unwrap()
        }
    }

    impl Write for SharedBuf {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    fn eval_debug(src: &str, mode: ParseMode) -> (Option<String>, String) {
        let out = SharedBuf::default();
        let err = SharedBuf::default();
        let mut session = Session::with_streams(
            Box::new(out.clone()),
            false,
            None,
            Box::new(err),
            false,
            None,
        );
        let res = session
            .eval(src, Some("program"), mode)
            .unwrap_or_else(|e| {
                panic!(
                    "eval failed on `{src}`: {}",
                    e.format_with_source(Some(src), Some("program"))
                )
            });
        let rendered = res.map(|v| stringify_runtime_debug(&v, Layout::Compact).unwrap());
        (rendered, out.take_string())
    }

    #[test]
    fn evaluates_metaclasses_object_ordering_and_floats() {
        assert_eq!(
            eval_debug("Int.class", ParseMode::Eval).0.as_deref(),
            Some("#Class(\"metaclass Int\")")
        );
        assert_eq!(
            eval_debug("Int.class.class", ParseMode::Eval).0.as_deref(),
            Some("#Class(Class)")
        );
        assert_eq!(
            eval_debug("Any.class.superclass", ParseMode::Eval)
                .0
                .as_deref(),
            Some("#Class(Class)")
        );
        assert_eq!(
            eval_debug("Int.class.superclass", ParseMode::Eval)
                .0
                .as_deref(),
            Some("#Class(\"metaclass Value\")")
        );
        assert_eq!(
            eval_debug("stdout < Int", ParseMode::Eval).0.as_deref(),
            Some("true")
        );
        assert_eq!(
            eval_debug("0.49999999999999994.round()", ParseMode::Eval)
                .0
                .as_deref(),
            Some("0.0")
        );
        assert_eq!(
            eval_debug("4503599627370497.0.round()", ParseMode::Eval)
                .0
                .as_deref(),
            Some("4503599627370497.0")
        );
        assert_eq!(
            eval_debug("(-1.0) ** infinity", ParseMode::Eval)
                .0
                .as_deref(),
            Some("nan")
        );
        assert_eq!(
            eval_debug("nan ** 0.0", ParseMode::Eval).0.as_deref(),
            Some("1.0")
        );
        assert_eq!(
            eval_debug("1.7976931348623157e308 ** 0.5", ParseMode::Eval)
                .0
                .as_deref(),
            Some("1.3407807929942596e+154")
        );
    }

    #[test]
    fn reports_exact_spans_for_block_results_non_ascii_and_not_a_class() {
        let mut session = Session::with_streams(
            Box::new(SharedBuf::default()),
            false,
            None,
            Box::new(SharedBuf::default()),
            false,
            None,
        );

        let src = "if ({ const x = Object; => x }) { => 1 }";
        let err = session.eval(src, Some("p"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            err.format_with_source(Some(src), Some("p")),
            "p:1:5-30: If test must be a `Boolean`; got a value of class `metaclass Object`."
        );

        let src2 = "\"a😀b\"[1.5]";
        let err2 = session.eval(src2, Some("p"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            err2.format_with_source(Some(src2), Some("p")),
            "p:1:1-10: Index must be an `Int`; got a value of class `Float`."
        );

        let src3 = "1.\"op new\"()";
        let err3 = session.eval(src3, Some("p"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            err3.format_with_source(Some(src3), Some("p")),
            "p:1:1-12: Cannot use `new` with a value of class `Int`: it is not a class."
        );

        let src4 = "7.0 % 2 % 2";
        let err4 = session.eval(src4, Some("p"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            err4.format_with_source(Some(src4), Some("p")),
            "p:1:1-7: Cannot take the remainder of a value of class `Float` and one of class `Int`."
        );
        let src5 = "[1 && 1]";
        let err5 = session.eval(src5, Some("p"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            err5.format_with_source(Some(src5), Some("p")),
            "p:1:2: If test must be a `Boolean`; got a value of class `Int`."
        );
        let src6 = "1 + @a ";
        let err6 = session.eval(src6, Some("p"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            err6.format_with_source(Some(src6), Some("p")),
            "p:1:1-6: Cannot add a value of class `Int` and one of class `Symbol`."
        );
        let src7 = "const x = 1 + @a // c\nx";
        let err7 = session.eval(src7, Some("p"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            err7.format_with_source(Some(src7), Some("p")),
            "p:1:11-16: Cannot add a value of class `Int` and one of class `Symbol`."
        );
    }

    #[test]
    fn evaluates_computed_pickle_payload_before_tag_check_and_locates_long_record_key() {
        let out = SharedBuf::default();
        let err = SharedBuf::default();
        let mut session = Session::with_streams(
            Box::new(out.clone()),
            false,
            None,
            Box::new(err),
            false,
            None,
        );

        let src1 = "#({ stdout.printStr(\"t\"); => \"x\" })({ stdout.printStr(\"p\"); => 1 })";
        let e1 = session.eval(src1, Some("p"), ParseMode::Eval).unwrap_err();
        assert_eq!(out.take_string(), "tp");
        assert!(
            e1.format_with_source(Some(src1), Some("p"))
                .contains("Pickle tag must be a `Symbol`; got a value of class `String`.")
        );

        let src2 = "#(\"x\")(1 + @a)";
        let e2 = session.eval(src2, Some("p"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            e2.format_with_source(Some(src2), Some("p")),
            "p:1:8-13: Cannot add a value of class `Int` and one of class `Symbol`."
        );

        let long_key = "x".repeat(1025);
        let src3 = format!("{{ (\"{long_key}\"): 1 }}");
        let e3 = session.eval(&src3, Some("p"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            e3.format_with_source(Some(&src3), Some("p")),
            "p:1:1-1036: `symbol` too long: more than 1024 code points."
        );
    }

    #[test]
    fn repl_tracks_underscore_implicit_let_and_rollback() {
        let out = SharedBuf::default();
        let err = SharedBuf::default();
        let mut session =
            Session::with_streams(Box::new(out), false, None, Box::new(err), false, None);
        assert!(
            session
                .eval("_", Some("repl"), ParseMode::Repl)
                .unwrap()
                .is_none()
        );
        let v = session
            .eval("10 + 5", Some("repl"), ParseMode::Repl)
            .unwrap()
            .unwrap();
        assert_eq!(stringify_runtime_debug(&v, Layout::Compact).unwrap(), "15");
        let v = session
            .eval("_ * 2", Some("repl"), ParseMode::Repl)
            .unwrap()
            .unwrap();
        assert_eq!(stringify_runtime_debug(&v, Layout::Compact).unwrap(), "30");
        assert!(
            session
                .eval("x = 1", Some("repl"), ParseMode::Repl)
                .unwrap()
                .is_none()
        );
        assert!(
            session
                .eval("x = 2; const y = 9; 1 / 0", Some("repl"), ParseMode::Repl)
                .is_err()
        );
        let v = session
            .eval("x", Some("repl"), ParseMode::Repl)
            .unwrap()
            .unwrap();
        assert_eq!(stringify_runtime_debug(&v, Layout::Compact).unwrap(), "2");
        assert!(session.eval("y", Some("repl"), ParseMode::Repl).is_err());
        assert!(
            session
                .eval("x = 99; 2 ** 600000", Some("repl"), ParseMode::Repl)
                .is_err()
        );
        let v = session
            .eval("x", Some("repl"), ParseMode::Repl)
            .unwrap()
            .unwrap();
        assert_eq!(stringify_runtime_debug(&v, Layout::Compact).unwrap(), "2");
    }

    #[test]
    fn evaluates_pr7_control_flow_functions_errors_templates_and_imports() {
        // Loops, named blocks, break/continue/return.
        assert_eq!(
            eval_debug(
                "let i = 0; let sum = 0; while (i < 10) { i += 1; if ((i % 2) == 0) { continue }; sum += i }; => sum",
                ParseMode::Eval,
            )
            .0
            .as_deref(),
            Some("25")
        );
        assert_eq!(
            eval_debug(
                "block done { let x = 0; while (true) { x += 1; if (x == 4) { break done x * 10 } } }",
                ParseMode::Eval,
            )
            .0
            .as_deref(),
            Some("40")
        );

        // Closures, mutual recursion, optional/rest/keyword params, guards.
        assert_eq!(
            eval_debug(
                "fn isEven(n :: Int) :: Boolean { if (n == 0) { return true }; => isOdd(n - 1) }\nfn isOdd(n :: Int) :: Boolean { if (n == 0) { return false }; => isEven(n - 1) }\n=> [isEven(6), isOdd(6)]",
                ParseMode::Eval,
            )
            .0
            .as_deref(),
            Some("[true,false]")
        );
        assert_eq!(
            eval_debug(
                "fn f(a, ?b, ...rest, k: x, m: ?y, ...: kw) { => [a, b ?? 0, rest, x, y ?? 9, kw] }\n=> f(1, 2, 3, 4, k: 5, extra: 7)",
                ParseMode::Eval,
            )
            .0
            .as_deref(),
            Some("[1,2,[3,4],5,9,{extra:7}]")
        );

        // Try / catch / finally / throw + Error.
        assert_eq!(
            eval_debug(
                "let log = \"\"; const r = try { try { throw #\"boom\"(42) } finally { log = `${log}F1` } } catch (e) { log = `${log}C`; => e.problem.payload } finally { log = `${log}F2` }; => [r, log]",
                ParseMode::Eval,
            )
            .0
            .as_deref(),
            Some("[42,\"F1CF2\"]")
        );

        // Templates, slices, spreads, messages, bitwise, as/instanceof, ??, x?.
        assert_eq!(
            eval_debug(
                "const xs = [1, 2, 3]; => `${xs, array: { sep: \", \", map: fn (-, n) { => n * 2 } }}`",
                ParseMode::Eval,
            )
            .0
            .as_deref(),
            Some("\"2, 4, 6\"")
        );
        assert_eq!(
            eval_debug("const m = #.concat([3, 4]); => [1, 2](*m)", ParseMode::Eval,)
                .0
                .as_deref(),
            Some("[1,2,3,4]")
        );
        assert_eq!(
            eval_debug(
                "[~0, 5 & 3, 5 | 2, 5 ^ 3, 1 << 4, -5 >> 1, [10, 20, 30, 40][1..2], [10, 20, 30, 40][1..!3], 3 as Float, 3 instanceof Int, void ?? 7, (void)?, (1)?]",
                ParseMode::Eval,
            )
            .0
            .as_deref(),
            Some("[-1,1,7,6,16,-3,[20,30],[20,30],3.0,true,7,false,true]")
        );

        // Imports + collection callbacks.
        assert_eq!(
            eval_debug(
                "import { messageOf } from core:errors\nconst e = try { => 1 / 0 } catch (err) { => err }\n=> messageOf(e.problem)",
                ParseMode::Eval,
            )
            .0
            .as_deref(),
            Some("\"Division by zero.\"")
        );
        assert_eq!(
            eval_debug(
                "[1, 2, 3, 4].filter(fn (-, x) { => (x % 2) == 0 }).map(fn (i, x) { => i + x })",
                ParseMode::Eval,
            )
            .0
            .as_deref(),
            Some("[2,5]")
        );

        // `intrinsics.exit.break(code)` runs `finally` and returns `EvalError::Exit`.
        let out = SharedBuf::default();
        let mut session = Session::with_streams(
            Box::new(out.clone()),
            false,
            None,
            Box::new(SharedBuf::default()),
            false,
            None,
        );
        let err = session
            .eval(
                "try { intrinsics.exit.break(7) } finally { stdout.printStr(\"bye\") }",
                Some("p"),
                ParseMode::Program,
            )
            .unwrap_err();
        assert!(matches!(err, EvalError::Exit(7)));
        assert_eq!(out.take_string(), "bye");
    }

    #[test]
    fn evaluates_deep_flat_chains_and_recursion_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let add_chain = vec!["1"; 50_000].join(" + ");
                let (res, _) = eval_debug(&add_chain, ParseMode::Eval);
                assert_eq!(res.as_deref(), Some("50000"));

                // Manual requires at least 256 levels of recursion.
                let rec = "fn sum(n) { if (n == 0) { return 0 }; => n + sum(n - 1) }\n=> sum(260)";
                let (res2, _) = eval_debug(rec, ParseMode::Eval);
                assert_eq!(res2.as_deref(), Some("33930"));
            })
            .unwrap();
        handle.join().unwrap();
    }

    #[test]
    fn review_verify_191_fixes_and_float_pow() {
        let eval_err = |src: &str| {
            let out = SharedBuf::default();
            let err = SharedBuf::default();
            let mut session =
                Session::with_streams(Box::new(out), false, None, Box::new(err), false, None);
            session
                .eval(src, Some("e"), ParseMode::Eval)
                .unwrap_err()
                .format_with_source(Some(src), Some("e"))
        };

        // Item 2: multi-line string inside runtime container is indented 4 spaces.
        let out = SharedBuf::default();
        let err = SharedBuf::default();
        let mut session =
            Session::with_streams(Box::new(out), false, None, Box::new(err), false, None);
        let val = session
            .eval("[stdout, \"a\\nb\"]", Some("e"), ParseMode::Eval)
            .unwrap()
            .unwrap();
        let stdout_compact = stringify_runtime_debug(
            &session
                .eval("stdout", Some("e"), ParseMode::Eval)
                .unwrap()
                .unwrap(),
            Layout::Compact,
        )
        .unwrap();
        let debug = stringify_runtime_debug(&val, Layout::Indented).unwrap();
        assert_eq!(
            debug,
            format!("[\n  {stdout_compact},\n  \"\"\"\n    a\n    b\n    -\"\"\"\n]")
        );

        // Item 4: void-use messages derive form from method name.
        assert!(eval_err("(\"a\"[5]).\"op []\"(1)").ends_with(
            "Cannot use an expression which produces `void` as the receiver of a bracket form."
        ));
        assert!(eval_err("(\"a\"[5]).\"get length\"()").ends_with(
            "Cannot use an expression which produces `void` as the receiver of a getter call."
        ));
        assert!(eval_err("(\"a\"[5]).\"op [..]\"(0, 1)").ends_with(
            "Cannot use an expression which produces `void` as the receiver of a slice form."
        ));
        assert!(eval_err("(\"a\"[5]).\"op ()\"(1)").ends_with(
            "Cannot use an expression which produces `void` as the receiver of a call."
        ));
        assert!(
            eval_err("\"abc\".\"op []\"(\"a\"[5])")
                .ends_with("Cannot use an expression which produces `void` as a bracket key.")
        );
        assert!(
            eval_err("\"abc\".\"op [..]\"(\"a\"[5], 1)")
                .ends_with("Cannot use an expression which produces `void` as a slice bound.")
        );

        // #201: correctly rounded Float ** Float (CORE-MATH cr_pow).
        let (pow_debug, _) = eval_debug("1988580363009869.0 ** 0.3125", ParseMode::Eval);
        assert_eq!(pow_debug.as_deref(), Some("60366.32440738044"));
    }

    #[test]
    fn pr7_differential_regressions() {
        let eval_err = |src: &str| {
            let out = SharedBuf::default();
            let err = SharedBuf::default();
            let mut session =
                Session::with_streams(Box::new(out), false, None, Box::new(err), false, None);
            session
                .eval(src, Some("e"), ParseMode::Eval)
                .unwrap_err()
                .format_with_source(Some(src), Some("e"))
        };

        // Template `array.map` passes `(index, element)`.
        assert_eq!(
            eval_debug(
                "`${[10, 20], array: { map: fn (i, v) => `${i}=${v}`, sep: \";\" }}`",
                ParseMode::Eval,
            )
            .0
            .as_deref(),
            Some("\"0=10;1=20\"")
        );

        // Template inside computed record key lookahead.
        assert_eq!(
            eval_debug("[{ (`k${1}`): 1 }, { (`(${2}`): 2 }]", ParseMode::Eval)
                .0
                .as_deref(),
            Some("[{k1:1},{\"(\x32\":2}]")
        );

        // Indexed `hole` extends array length.
        assert_eq!(
            eval_debug("[[1, 3: hole], [0: hole]]", ParseMode::Eval)
                .0
                .as_deref(),
            Some("[[1,hole*3],[hole]]")
        );

        // Method lookup wins over arg count, which wins over unknown keywords.
        assert_eq!(
            eval_err("(42).nope(a: 1)"),
            "e:1:1-15: Cannot call `.nope()` on a value of class `Int`."
        );
        assert_eq!(
            eval_err("\"hi\".locate(a: 1)"),
            "e:1:1-17: Method `.locate()` takes 1 argument; got 0."
        );
        assert_eq!(
            eval_err("\"hi\".locate(\"h\", a: 1)"),
            "e:1:1-22: Method `.locate()` takes no keyword argument `a`."
        );

        // `OutputStream.printStr` supports `style:` and validates it.
        let (_, styled) = eval_debug(
            "stdout.printStr(\"hi\\nthere\", style: { bold: true, color: \"red\" })",
            ParseMode::Eval,
        );
        assert_eq!(styled, "\x1b[1;31mhi\x1b[0m\n\x1b[1;31mthere\x1b[0m");
        assert_eq!(
            eval_err("stdout.printStr(\"x\", style: \"bold\")"),
            "e:1:1-35: Keyword argument `style` must be a `Record`; got a value of class `String`."
        );
        assert_eq!(
            eval_err("stdout.printStr(\"x\", style: { florp: 1 })"),
            "e:1:1-41: Print option `style` must be a style record: `style` has unrecognized option `florp`."
        );

        // `debug.write` rejects `prefixed`, validates `incrementalWrites`, and uses `Print option`.
        assert_eq!(
            eval_err(
                "import { debug } from core:dataFormats; debug.write(stdout, 1, prefixed: false)"
            ),
            "e:1:41-79: Cannot use the keyword argument `prefixed` with the format `debug`."
        );
        assert_eq!(
            eval_err(
                "import { debug } from core:dataFormats; debug.write(stdout, 1, incrementalWrites: 1)"
            ),
            "e:1:41-84: Keyword argument `incrementalWrites` must be a `Boolean`; got a value of class `Int`."
        );
        assert_eq!(
            eval_err("import { debug } from core:dataFormats; debug.write(stdout, 1, width: 49)"),
            "e:1:41-73: Print option `width` must be an integer from 50 through 10000, or `@none`; got 49."
        );

        // Array sequence searches reject holes in the search sequence at arg 1 span.
        assert_eq!(
            eval_err("[1, 2].locateSeq([1, hole])"),
            "e:1:18-26: Argument 1 of `.locateSeq()` must not have holes; index 1 is a hole."
        );

        // Computed message name must be a Symbol; escape forms cannot be bare operands.
        assert_eq!(
            eval_err("#.(\"m\")()"),
            "e:1:1-9: Message name must be a `Symbol`; got a value of class `String`."
        );
        assert_eq!(
            eval_err("fn () { return.class.name }"),
            "e:1:15: Cannot use a `return` as an operand without parentheses."
        );
        assert_eq!(
            eval_err("block #ident(\"if\") { break if }"),
            "e:1:28: Cannot use `if` as a name: it is a reserved word."
        );
    }
}
