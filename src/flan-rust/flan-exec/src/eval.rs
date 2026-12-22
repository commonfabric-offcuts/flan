//! Iterative evaluator and persistent [`Session`] for Flan programs, based on
//! the JS reference's `ReplSession`, `CommandLinePrelude`, and `FlanRunner`.

use std::collections::{BTreeMap, HashMap};
use std::fmt;
#[cfg(test)]
use std::io::Write;

use flan_ast::{
    ArrayItem, BinaryOp, BlockResult, CallArg, CompoundOp, Expr, PickleTag, Program, RecordEntry,
    RecordKey, RecordValue, Statement, UnaryOp,
};
use flan_data_model::{FabricArray, FabricRecord, Problem, RuntimeError, Value};
use flan_parse::{
    BindingInfo, BindingKind, ParseError, ParseMode, ScopeBindings, check_program, parse_program,
};
use flan_util::{Span, Wtf8String};
use num_bigint::{BigInt, Sign};

use crate::methods::{
    OrderedChanges, eval_binary, eval_getter, eval_index, eval_method_call, eval_unary,
    missing_method_error, record_with_pairs, record_without_keys,
};
use crate::problem_err;
#[cfg(test)]
use crate::runtime_value::IoStreamWriter;
use crate::runtime_value::{
    BuiltinClass, ClassObject, OutputStreamHandle, RuntimeArrayBuilder, RuntimeValue, StreamWriter,
};

/// Command-line prelude namespace names (`CommandLinePrelude.NAMESPACES`).
const CLI_PRELUDE_NAMESPACES: &[&str] = &["base", "dataFormats", "errors", "implementation", "tty"];

/// Error returned while preparing or evaluating a Flan program.
#[derive(Clone, Debug)]
pub enum EvalError {
    /// Parsing or static scope-checking error.
    Parse(ParseError),
    /// Runtime error raised during evaluation.
    Runtime(RuntimeError),
    /// The reader of `stdout` or `stderr` went away (`EPIPE`): ends the run
    /// quietly with exit status 141, bypassing `catch` and `finally`.
    ReaderGone,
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
            Self::ReaderGone => String::new(),
            Self::Unsupported(msg) => msg.clone(),
        }
    }

    /// Returns whether this error ends the run.
    pub fn ends_run(&self) -> bool {
        match self {
            Self::Parse(e) => e.ends_run(),
            Self::Runtime(e) => e.ends_run(),
            Self::ReaderGone => true,
            Self::Unsupported(_) => false,
        }
    }
}

impl fmt::Display for EvalError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Parse(e) => fmt::Display::fmt(e, f),
            Self::Runtime(e) => f.write_str(&flan_fval1::format_runtime_error(e, None, None)),
            Self::ReaderGone => Ok(()),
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
    /// Program arguments (`args`).
    pub args: Vec<String>,
    /// Full process argv (`argv`).
    pub argv: Vec<String>,
    /// Environment variables (`env`).
    pub env: BTreeMap<String, String>,
}

#[derive(Clone, Debug)]
struct BindingSlot {
    kind: BindingKind,
    value: Option<RuntimeValue>,
}

/// Persistent Flan evaluation session holding the universal prelude, host
/// grants (`stdout`, `stderr`, `args`, `argv`, `env`), persistent REPL
/// top-level `const`/`let` bindings, automatic REPL `_` value, and the vat's
/// `iota` counter.
pub struct Session {
    prelude: HashMap<Wtf8String, RuntimeValue>,
    universal_prelude_scope: ScopeBindings,
    cli_prelude_scope: ScopeBindings,
    grants: HashMap<Wtf8String, RuntimeValue>,
    grants_scope: ScopeBindings,
    top_level: HashMap<Wtf8String, BindingSlot>,
    top_level_scope: ScopeBindings,
    auto_last_value: bool,
    last_value: Option<RuntimeValue>,
    next_iota_id: i64,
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
        // starting at 0 (`intrinsics`, `stdout`, `stderr`). Sequence numbers
        // are unspecified by the manual and need not match the JS reference.
        let intrinsics_id = 0;
        let stdout_id = 1;
        let stderr_id = 2;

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
                    kind: BindingKind::Namespace,
                },
            );
        }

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
            FabricArray::from_values(host.args.into_iter().map(Value::string).collect())
                .expect("process args fit within array limit"),
        );
        let argv_val = Value::Array(
            FabricArray::from_values(host.argv.into_iter().map(Value::string).collect())
                .expect("process argv fits within array limit"),
        );
        let mut env_map = BTreeMap::new();
        for (k, v) in host.env {
            let wk = Wtf8String::from(k.as_str());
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

        Self {
            prelude,
            universal_prelude_scope,
            cli_prelude_scope,
            grants,
            grants_scope,
            top_level: HashMap::new(),
            top_level_scope: HashMap::new(),
            auto_last_value: true,
            last_value: None,
            next_iota_id: 3,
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
            stdout_writer: IoStreamWriter::boxed(stdout_writer),
            stdout_is_tty,
            stdout_cols,
            stderr_writer: IoStreamWriter::boxed(stderr_writer),
            stderr_is_tty,
            stderr_cols,
            args: Vec::new(),
            argv: Vec::new(),
            env: std::collections::BTreeMap::new(),
        })
    }

    /// Parses, statically checks, and evaluates `source` in `mode`, returning
    /// the program's result (`None` for `void` or a block without `=>`).
    ///
    /// In [`ParseMode::Repl`], top-level `const`/`let` declarations persist in
    /// this [`Session`] across calls (committed only when the entry completes
    /// without error), and `_` tracks the last non-`void` result until the
    /// user declares `_`. In [`ParseMode::Program`] and [`ParseMode::Eval`],
    /// the run executes in a fresh top-level scope.
    pub fn eval(
        &mut self,
        source: &str,
        path: Option<&str>,
        mode: ParseMode,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        // `FlanRunner` recognizes serialized FVAL1 AST programs via
        // `/^[ \t\n\r]*fval1:/` (FVAL1 whitespace only, not arbitrary Unicode
        // whitespace such as U+00A0 or U+000B) in Program and Eval modes.
        if matches!(mode, ParseMode::Program | ParseMode::Eval)
            && source
                .trim_start_matches([' ', '\t', '\n', '\r'])
                .starts_with("fval1:")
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

        self.run_ast(&program, mode == ParseMode::Repl)
    }

    fn run_ast(
        &mut self,
        program: &Program,
        is_repl: bool,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        // Stage new top-level bindings in scopes[0]; only commit them to
        // `self.top_level` if the REPL entry succeeds (`ReplSession.js`).
        let mut undo_log: Vec<(Wtf8String, Option<RuntimeValue>)> = Vec::new();
        let mut undo_seen: std::collections::HashSet<Wtf8String> = std::collections::HashSet::new();
        let mut entry_top_order: Vec<Wtf8String> = Vec::new();

        let eval_res = {
            let mut ctx = EvalCtx {
                session: self,
                is_repl,
                scopes: vec![HashMap::new()],
                entry_top_order: &mut entry_top_order,
                undo_log: &mut undo_log,
                undo_seen: &mut undo_seen,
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
                        if let Some(slot) = staged_top.get(&name) {
                            if name == underscore {
                                self.auto_last_value = false;
                            }
                            self.top_level_scope
                                .insert(name.clone(), BindingInfo { kind: slot.kind });
                            self.top_level.insert(name, slot.clone());
                        }
                    }
                    if self.auto_last_value
                        && let Some(ref v) = val
                    {
                        self.last_value = Some(v.clone());
                    }
                }
                Ok(val)
            }
            (Err(err), _staged_top) => {
                if is_repl && err.ends_run() {
                    // Roll back mutations to prior `let` cells on vat-ending errors.
                    for (name, old_val) in undo_log.into_iter().rev() {
                        if let Some(slot) = self.top_level.get_mut(&name) {
                            slot.value = old_val;
                        }
                    }
                }
                Err(err)
            }
        }
    }
}

struct EvalCtx<'a> {
    session: &'a mut Session,
    is_repl: bool,
    scopes: Vec<HashMap<Wtf8String, BindingSlot>>,
    entry_top_order: &'a mut Vec<Wtf8String>,
    undo_log: &'a mut Vec<(Wtf8String, Option<RuntimeValue>)>,
    undo_seen: &'a mut std::collections::HashSet<Wtf8String>,
}

// Explicit continuation frames for iterative evaluation (O(1) Rust call stack).
enum Frame<'a> {
    /// Evaluating statements of a block (or top-level program).
    Block {
        stmts: &'a [Statement],
        next_stmt: usize,
        result: Option<&'a BlockResult>,
        push_scope: bool,
    },
    /// Finishing a block's `=>` result expression.
    BlockResult {
        optional: bool,
        expr_span: &'a Span,
        pop_scope: bool,
    },
    /// Finishing `const name = <expr>`.
    Const {
        name: &'a Wtf8String,
        optional: bool,
        value_span: &'a Span,
    },
    /// Finishing `let name = <expr>`.
    Let {
        name: &'a Wtf8String,
        optional: bool,
        value_span: &'a Span,
    },
    /// Finishing `name = <expr>` or `name op= <expr>`.
    Assign {
        name: &'a Wtf8String,
        name_span: &'a Span,
        optional: bool,
        op: Option<CompoundOp>,
        lhs_val: Option<RuntimeValue>,
        value_span: &'a Span,
        stmt_span: &'a Span,
    },
    /// Finishing unary prefix op.
    Unary { op: UnaryOp, span: &'a Span },
    /// Left operand of binary op evaluated; now evaluate right operand.
    BinaryLeft {
        op: BinaryOp,
        left_span: &'a Span,
        right: &'a Expr,
        span: &'a Span,
    },
    /// Right operand of binary op evaluated; compute result.
    BinaryRight {
        op: BinaryOp,
        left_val: RuntimeValue,
        right_span: &'a Span,
        span: &'a Span,
    },
    /// Left operand of `&&` or `||` evaluated.
    LogicalLeft {
        is_and: bool,
        left_span: &'a Span,
        right: &'a Expr,
    },
    /// Right operand of `&&` or `||` evaluated.
    LogicalRight { right_span: &'a Span },
    /// Condition of `if` evaluated.
    IfTest {
        test_span: &'a Span,
        then_branch: &'a Expr,
        else_branch: Option<&'a Expr>,
    },
    /// Receiver of `target.name` evaluated.
    Get {
        name: &'a Wtf8String,
        span: &'a Span,
    },
    /// Receiver of `target.name(args...)` or `target(args...)` evaluated.
    CallTarget {
        method_name: Option<&'a Wtf8String>,
        args: &'a [CallArg],
        span: &'a Span,
    },
    /// Evaluating arguments of a method or direct call.
    CallArgs {
        receiver: RuntimeValue,
        method_name: Option<&'a Wtf8String>,
        args: &'a [CallArg],
        next_arg: usize,
        cur_optional: bool,
        cur_span: &'a Span,
        evaluated: Vec<RuntimeValue>,
        arg_spans: Vec<&'a Span>,
        span: &'a Span,
    },
    /// Receiver of `target[key]` evaluated.
    IndexTarget { key: &'a Expr, span: &'a Span },
    /// Key of `target[key]` evaluated.
    IndexKey {
        receiver: RuntimeValue,
        key_span: &'a Span,
        span: &'a Span,
    },
    /// Evaluating items of an `Expr::Array` in desugared stretch order.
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
    /// Evaluating entries of an `Expr::Record` in desugared stretch order.
    Record {
        entries: &'a [RecordEntry],
        steps: Vec<RecordStep>,
        step_idx: usize,
        entry_idx: usize,
        state: RecordCurState<'a>,
        pending_pairs: Vec<(RecordEntryKey<'a>, RuntimeValue)>,
        pending_keys: Vec<RecordEntryKey<'a>>,
        record: RuntimeValue,
        span: &'a Span,
    },
    /// Evaluating computed tag of `Expr::Pickle`.
    PickleTag {
        tag_span: &'a Span,
        payload: &'a Expr,
        span: &'a Span,
    },
    /// Evaluating payload of `Expr::Pickle`.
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
    /// Maximal stretch of literal elements / literal holes (`Literal` array).
    Literal,
    /// Maximal stretch of non-literal elements (`intrinsics.array` / `.append`).
    Elements,
    /// Single `hole * expr` as the first piece (`intrinsics.emptyArray(expr)`).
    InitialHoleRun { hole_span: Span },
    /// Maximal stretch of `Literal` / `HoleRun` / `Optional` pieces (`.concat`).
    Concat,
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
}

enum ArrayCurKind<'a> {
    Element(&'a Span),
    Optional,
    HoleCount {
        count_span: &'a Span,
        hole_span: Span,
    },
}

enum RecordStepKind {
    Literal,
    Pairs { method_name: &'static str },
    Removals,
    Opt,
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

impl<'a> EvalCtx<'_> {
    fn lookup(&self, name: &Wtf8String) -> Option<Option<RuntimeValue>> {
        for scope in self.scopes.iter().rev() {
            if let Some(slot) = scope.get(name) {
                return Some(slot.value.clone());
            }
        }
        if self.is_repl
            && let Some(slot) = self.session.top_level.get(name)
        {
            return Some(slot.value.clone());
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

    fn assign_var(
        &mut self,
        name: &Wtf8String,
        value: Option<RuntimeValue>,
        span: &Span,
    ) -> Result<(), RuntimeError> {
        for scope in self.scopes.iter_mut().rev() {
            if let Some(slot) = scope.get_mut(name) {
                slot.value = value;
                return Ok(());
            }
        }
        if self.is_repl
            && let Some(slot) = self.session.top_level.get_mut(name)
        {
            if self.undo_seen.insert(name.clone()) {
                self.undo_log.push((name.clone(), slot.value.clone()));
            }
            slot.value = value;
            return Ok(());
        }
        Err(problem_err(Problem::UnboundVariable {
            reference: Wtf8String::from(flan_parse::reference_text_of(name)),
            span: Some(span.clone()),
        })
        .with_span(span.clone()))
    }

    fn bind_in_current_scope(&mut self, name: Wtf8String, slot: BindingSlot) {
        if self.scopes.len() == 1 {
            self.entry_top_order.push(name.clone());
        }
        self.scopes
            .last_mut()
            .expect("at least one scope")
            .insert(name, slot);
    }

    fn eval_program(&mut self, program: &'a Program) -> Result<Option<RuntimeValue>, EvalError> {
        let mut frames: Vec<Frame<'a>> = Vec::new();
        let mut action = if program.is_single_expr {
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
            });
            EvalAction::Value(None)
        };

        loop {
            match action {
                EvalAction::Expr(expr) => {
                    action = self.step_expr(expr, &mut frames)?;
                }
                EvalAction::Value(val) => {
                    let Some(frame) = frames.pop() else {
                        return Ok(val);
                    };
                    action = self.step_frame(frame, val, &mut frames)?;
                }
            }
        }
    }

    fn step_expr(
        &mut self,
        expr: &'a Expr,
        frames: &mut Vec<Frame<'a>>,
    ) -> Result<EvalAction<'a>, EvalError> {
        match expr {
            Expr::Literal { value, .. } => {
                Ok(EvalAction::Value(Some(RuntimeValue::Data(value.clone()))))
            }
            Expr::Void { .. } => Ok(EvalAction::Value(None)),
            Expr::Var { name, span } => match self.lookup(name) {
                Some(val) => Ok(EvalAction::Value(val)),
                None => Err(EvalError::Runtime(
                    problem_err(Problem::UnboundVariable {
                        reference: Wtf8String::from(flan_parse::reference_text_of(name)),
                        span: Some(span.clone()),
                    })
                    .with_span(span.clone()),
                )),
            },
            Expr::Unary { op, operand, span } => {
                frames.push(Frame::Unary { op: *op, span });
                Ok(EvalAction::Expr(operand))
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
                statements, result, ..
            } => {
                self.scopes.push(HashMap::new());
                frames.push(Frame::Block {
                    stmts: statements,
                    next_stmt: 0,
                    result: result.as_ref(),
                    push_scope: true,
                });
                Ok(EvalAction::Value(None))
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
                frames.push(Frame::CallTarget {
                    method_name: Some(name),
                    args,
                    span,
                });
                Ok(EvalAction::Expr(target))
            }
            Expr::Call { target, args, span } => {
                frames.push(Frame::CallTarget {
                    method_name: None,
                    args,
                    span,
                });
                Ok(EvalAction::Expr(target))
            }
            Expr::Index { target, key, span } => {
                frames.push(Frame::IndexTarget { key, span });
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
                    RuntimeValue::Data(Value::Record(FabricRecord::empty())),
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
        }
    }

    fn step_frame(
        &mut self,
        frame: Frame<'a>,
        val: Option<RuntimeValue>,
        frames: &mut Vec<Frame<'a>>,
    ) -> Result<EvalAction<'a>, EvalError> {
        match frame {
            Frame::Block {
                stmts,
                mut next_stmt,
                result,
                push_scope,
            } => {
                // Advance through statements, skipping `let ?x` (no initializer)
                // directly without extra pushes.
                while next_stmt < stmts.len() {
                    let stmt = &stmts[next_stmt];
                    next_stmt += 1;
                    match stmt {
                        Statement::Let {
                            name,
                            optional,
                            value: None,
                            ..
                        } => {
                            self.bind_in_current_scope(
                                name.clone(),
                                BindingSlot {
                                    kind: BindingKind::Let {
                                        optional: *optional,
                                    },
                                    value: None,
                                },
                            );
                            continue;
                        }
                        Statement::Const {
                            name,
                            optional,
                            value,
                            ..
                        } => {
                            frames.push(Frame::Block {
                                stmts,
                                next_stmt,
                                result,
                                push_scope,
                            });
                            frames.push(Frame::Const {
                                name,
                                optional: *optional,
                                value_span: exec_span(value),
                            });
                            return Ok(EvalAction::Expr(value));
                        }
                        Statement::Let {
                            name,
                            optional,
                            value: Some(init),
                            ..
                        } => {
                            frames.push(Frame::Block {
                                stmts,
                                next_stmt,
                                result,
                                push_scope,
                            });
                            frames.push(Frame::Let {
                                name,
                                optional: *optional,
                                value_span: exec_span(init),
                            });
                            return Ok(EvalAction::Expr(init));
                        }
                        Statement::Assign {
                            name,
                            name_span,
                            optional_span,
                            op,
                            value,
                            span,
                        } => {
                            let lhs_val = if op.is_some() {
                                match self.lookup(name) {
                                    Some(Some(v)) => Some(v),
                                    Some(None) => {
                                        return Err(EvalError::Runtime(
                                            problem_err(Problem::VoidUsed {
                                                use_desc: Wtf8String::from("a method argument"),
                                            })
                                            .with_span(name_span.clone()),
                                        ));
                                    }
                                    None => {
                                        return Err(EvalError::Runtime(
                                            problem_err(Problem::UnboundVariable {
                                                reference: Wtf8String::from(
                                                    flan_parse::reference_text_of(name),
                                                ),
                                                span: Some(name_span.clone()),
                                            })
                                            .with_span(name_span.clone()),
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
                            });
                            frames.push(Frame::Assign {
                                name,
                                name_span,
                                optional: optional_span.is_some(),
                                op: *op,
                                lhs_val,
                                value_span: exec_span(value),
                                stmt_span: span,
                            });
                            return Ok(EvalAction::Expr(value));
                        }
                        Statement::Expr(e) => {
                            frames.push(Frame::Block {
                                stmts,
                                next_stmt,
                                result,
                                push_scope,
                            });
                            return Ok(EvalAction::Expr(e));
                        }
                    }
                }

                // All statements finished; evaluate optional result.
                if let Some(res) = result {
                    frames.push(Frame::BlockResult {
                        optional: res.optional,
                        expr_span: res.expr.span(),
                        pop_scope: push_scope,
                    });
                    Ok(EvalAction::Expr(&res.expr))
                } else {
                    if push_scope {
                        self.scopes.pop();
                    }
                    Ok(EvalAction::Value(None))
                }
            }
            Frame::BlockResult {
                optional,
                expr_span,
                pop_scope,
            } => {
                if pop_scope {
                    self.scopes.pop();
                }
                if val.is_none() && !optional {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the result of this block"),
                        })
                        .with_span(expr_span.clone()),
                    ));
                }
                Ok(EvalAction::Value(val))
            }
            Frame::Const {
                name,
                optional,
                value_span,
            } => {
                if val.is_none() && !optional {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the value of a `const`"),
                        })
                        .with_span(value_span.clone()),
                    ));
                }
                self.bind_in_current_scope(
                    name.clone(),
                    BindingSlot {
                        kind: BindingKind::Const,
                        value: val,
                    },
                );
                Ok(EvalAction::Value(None))
            }
            Frame::Let {
                name,
                optional,
                value_span,
            } => {
                if val.is_none() && !optional {
                    return Err(EvalError::Runtime(
                        problem_err(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the value of a `let`"),
                        })
                        .with_span(value_span.clone()),
                    ));
                }
                self.bind_in_current_scope(
                    name.clone(),
                    BindingSlot {
                        kind: BindingKind::Let { optional },
                        value: val,
                    },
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
                    let rhs = require_val(val, "a method argument", value_span)?;
                    let cur = lhs_val.expect("compound lhs saved");
                    let res = eval_binary(compound.to_binary_op(), &cur, &rhs)
                        .map_err(|e| EvalError::Runtime(e.with_span(stmt_span.clone())))?;
                    let new_val = res.ok_or_else(|| {
                        EvalError::Runtime(
                            problem_err(Problem::VoidUsed {
                                use_desc: Wtf8String::from("the value of an assignment"),
                            })
                            .with_span(stmt_span.clone()),
                        )
                    })?;
                    self.assign_var(name, Some(new_val), name_span)?;
                } else {
                    if val.is_none() && !optional {
                        return Err(EvalError::Runtime(
                            problem_err(Problem::VoidUsed {
                                use_desc: Wtf8String::from("the value of an assignment"),
                            })
                            .with_span(value_span.clone()),
                        ));
                    }
                    self.assign_var(name, val, name_span)?;
                }
                Ok(EvalAction::Value(None))
            }
            Frame::Unary { op, span } => {
                let v = require_val(val, "the receiver of a method call", span)?;
                let out = eval_unary(op, &v)
                    .map_err(|e| EvalError::Runtime(e.with_span(span.clone())))?;
                Ok(EvalAction::Value(Some(out)))
            }
            Frame::BinaryLeft {
                op,
                left_span,
                right,
                span,
            } => {
                let lv = require_val(val, "a method argument", left_span)?;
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
                let rv = require_val(val, "a method argument", right_span)?;
                let out = eval_binary(op, &left_val, &rv)
                    .map_err(|e| EvalError::Runtime(e.with_span(span.clone())))?;
                Ok(EvalAction::Value(out))
            }
            Frame::LogicalLeft {
                is_and,
                left_span,
                right,
            } => {
                let b = require_bool(val, "if test", "an if test", left_span)?;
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
                let b = require_bool(val, "if test", "an if test", right_span)?;
                Ok(EvalAction::Value(Some(RuntimeValue::Data(Value::Boolean(
                    b,
                )))))
            }
            Frame::IfTest {
                test_span,
                then_branch,
                else_branch,
            } => {
                let cond = require_bool(val, "if test", "an if test", test_span)?;
                if cond {
                    Ok(EvalAction::Expr(then_branch))
                } else if let Some(eb) = else_branch {
                    Ok(EvalAction::Expr(eb))
                } else {
                    Ok(EvalAction::Value(None))
                }
            }
            Frame::Get { name, span } => {
                let recv = require_val(val, "the receiver of a getter call", span)?;
                let out = eval_getter(&recv, name).map_err(|e| attach_span(e, span))?;
                Ok(EvalAction::Value(out))
            }
            Frame::CallTarget {
                method_name,
                args,
                span,
            } => {
                let use_desc = receiver_use_desc(method_name);
                let recv = require_val(val, use_desc, span)?;
                if args.is_empty() {
                    return self.finish_call(recv, method_name, &[], &[], span);
                }
                let (first_expr, cur_optional) = match &args[0] {
                    CallArg::Positional(e) => (e, false),
                    CallArg::OptionalPositional(e) => (e, true),
                };
                frames.push(Frame::CallArgs {
                    receiver: recv,
                    method_name,
                    args,
                    next_arg: 1,
                    cur_optional,
                    cur_span: exec_span(first_expr),
                    evaluated: Vec::with_capacity(args.len()),
                    arg_spans: Vec::with_capacity(args.len()),
                    span,
                });
                Ok(EvalAction::Expr(first_expr))
            }
            Frame::CallArgs {
                receiver,
                method_name,
                args,
                next_arg,
                cur_optional,
                cur_span,
                mut evaluated,
                mut arg_spans,
                span,
            } => {
                if cur_optional {
                    if let Some(v) = val {
                        evaluated.push(v);
                        arg_spans.push(cur_span);
                    }
                } else {
                    let arg_use = arg_use_desc(method_name);
                    let v = require_val(val, arg_use, cur_span)?;
                    evaluated.push(v);
                    arg_spans.push(cur_span);
                }

                if next_arg < args.len() {
                    let (next_expr, next_opt) = match &args[next_arg] {
                        CallArg::Positional(e) => (e, false),
                        CallArg::OptionalPositional(e) => (e, true),
                    };
                    frames.push(Frame::CallArgs {
                        receiver,
                        method_name,
                        args,
                        next_arg: next_arg + 1,
                        cur_optional: next_opt,
                        cur_span: exec_span(next_expr),
                        evaluated,
                        arg_spans,
                        span,
                    });
                    Ok(EvalAction::Expr(next_expr))
                } else {
                    self.finish_call(receiver, method_name, &evaluated, &arg_spans, span)
                }
            }
            Frame::IndexTarget { key, span } => {
                let recv = require_val(val, "the receiver of a bracket form", span)?;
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
                let kv = require_val(val, "a bracket key", key_span)?;
                let out = eval_index(&receiver, &kv)
                    .map_err(|e| EvalError::Runtime(e.with_span(span.clone())))?;
                Ok(EvalAction::Value(out))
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
                        let v = require_val(val, "a method argument", e_span)?;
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
                        let cv = require_val(val, "a method argument", count_span)?;
                        let n = match cv {
                            RuntimeValue::Data(Value::Int(ref k)) => {
                                if k.sign() == Sign::Minus {
                                    return Err(EvalError::Runtime(
                                        problem_err(Problem::ArgNegative {
                                            callee: Wtf8String::from("method"),
                                            name: Wtf8String::from("emptyArray"),
                                            index: BigInt::from(1),
                                            value: k.as_bigint().clone(),
                                        })
                                        .with_span(count_span.clone()),
                                    ));
                                }
                                let max_len = BigInt::from(flan_data_model::MAX_ARRAY_LENGTH);
                                if k.as_bigint() > &max_len {
                                    return Err(EvalError::Runtime(
                                        RuntimeError::array_too_long().with_span(hole_span),
                                    ));
                                }
                                usize::try_from(k.as_bigint()).expect("fits in MAX_ARRAY_LENGTH")
                            }
                            other => {
                                return Err(EvalError::Runtime(
                                    problem_err(Problem::ArgWrongClass {
                                        callee: Wtf8String::from("method"),
                                        name: Wtf8String::from("emptyArray"),
                                        index: BigInt::from(1),
                                        expected: vec![Wtf8String::from("Int")],
                                        class_name: Wtf8String::from(other.class_name().as_ref()),
                                    })
                                    .with_span(count_span.clone()),
                                ));
                            }
                        };
                        pending.push(ArrayPendingPart::Holes(n));
                    }
                }
                self.advance_array(
                    items, steps, step_idx, item_idx, pending, builder, span, frames,
                )
            }
            Frame::Record {
                entries,
                steps,
                step_idx,
                entry_idx,
                state,
                mut pending_pairs,
                mut pending_keys,
                mut record,
                span,
            } => match state {
                RecordCurState::PairKey { key_span, val_expr } => {
                    let kv = require_val(val, "a method argument", key_span)?;
                    frames.push(Frame::Record {
                        entries,
                        steps,
                        step_idx,
                        entry_idx,
                        state: RecordCurState::PairVal {
                            key: RecordEntryKey::Computed { val: kv, key_span },
                            val_span: exec_span(val_expr),
                        },
                        pending_pairs,
                        pending_keys,
                        record,
                        span,
                    });
                    Ok(EvalAction::Expr(val_expr))
                }
                RecordCurState::PairVal { key, val_span } => {
                    let v = require_val(val, "a method argument", val_span)?;
                    pending_pairs.push((key, v));
                    self.advance_record(
                        entries,
                        steps,
                        step_idx,
                        entry_idx,
                        pending_pairs,
                        pending_keys,
                        record,
                        span,
                        frames,
                    )
                }
                RecordCurState::RemovalKey { key_span } => {
                    let kv = require_val(val, "a method argument", key_span)?;
                    pending_keys.push(RecordEntryKey::Computed { val: kv, key_span });
                    self.advance_record(
                        entries,
                        steps,
                        step_idx,
                        entry_idx,
                        pending_pairs,
                        pending_keys,
                        record,
                        span,
                        frames,
                    )
                }
                RecordCurState::OptKey { key_span, val_expr } => {
                    let kv = require_val(val, "a method argument", key_span)?;
                    frames.push(Frame::Record {
                        entries,
                        steps,
                        step_idx,
                        entry_idx,
                        state: RecordCurState::OptVal {
                            key: RecordEntryKey::Computed { val: kv, key_span },
                        },
                        pending_pairs,
                        pending_keys,
                        record,
                        span,
                    });
                    Ok(EvalAction::Expr(val_expr))
                }
                RecordCurState::OptVal { key } => {
                    let step = &steps[step_idx];
                    let entry = &entries[step.start];
                    let k = match key {
                        RecordEntryKey::Static(s) => s,
                        RecordEntryKey::Computed { val: kv, .. } => {
                            expect_record_key_val(&kv, "with", 1, &entry.span)?
                        }
                    };
                    if let Some(v) = val {
                        let mut pairs = OrderedChanges::new();
                        pairs.set(k, v);
                        record = record_with_pairs(&record, pairs)
                            .map_err(|e| attach_span(e, &step.call_span))?;
                    }
                    let next_step = step_idx + 1;
                    let next_entry = steps.get(next_step).map_or(entries.len(), |s| s.start);
                    self.advance_record(
                        entries,
                        steps,
                        next_step,
                        next_entry,
                        pending_pairs,
                        pending_keys,
                        record,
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
                let tv = require_val(val, "a method argument", tag_span)?;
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
                let pv = require_val(val, "a method argument", payload_span)?;
                let tag_str = match tag {
                    PicklePayloadTag::Static(t) => t,
                    PicklePayloadTag::Computed(tv) => match tv {
                        RuntimeValue::Data(Value::Symbol(ref s)) => s.as_wtf8().clone(),
                        other => {
                            return Err(EvalError::Runtime(
                                problem_err(Problem::PartWrongClass {
                                    part: Wtf8String::from("pickle tag"),
                                    expected: vec![Wtf8String::from("Symbol")],
                                    class_name: Wtf8String::from(other.class_name().as_ref()),
                                })
                                .with_span(span.clone()),
                            ));
                        }
                    },
                };
                let p = RuntimeValue::from_pickle(tag_str, pv)
                    .map_err(|e| EvalError::Runtime(e.with_span(span.clone())))?;
                Ok(EvalAction::Value(Some(p)))
            }
        }
    }

    fn finish_call(
        &mut self,
        recv: RuntimeValue,
        method_name: Option<&Wtf8String>,
        args: &[RuntimeValue],
        arg_spans: &[&Span],
        span: &Span,
    ) -> Result<EvalAction<'a>, EvalError> {
        if let Some(name) = method_name {
            let out =
                eval_method_call(&recv, name, args, arg_spans, &mut self.session.next_iota_id)
                    .map_err(|e| attach_span(e, span))?;
            Ok(EvalAction::Value(out))
        } else {
            Err(EvalError::Runtime(
                missing_method_error(&recv, &Wtf8String::from("op ()")).with_span(span.clone()),
            ))
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn advance_array(
        &mut self,
        items: &'a [ArrayItem],
        steps: Vec<ArrayStep>,
        mut step_idx: usize,
        mut item_idx: usize,
        mut pending: Vec<ArrayPendingPart>,
        mut builder: RuntimeArrayBuilder,
        span: &'a Span,
        frames: &mut Vec<Frame<'a>>,
    ) -> Result<EvalAction<'a>, EvalError> {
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
                }
            }

            // Finish this desugared step (`array` / `append` / `emptyArray` / `concat`).
            let call_span = step.call_span.clone();
            for part in pending.drain(..) {
                match part {
                    ArrayPendingPart::Elem(v) => {
                        builder
                            .push(v)
                            .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
                    }
                    ArrayPendingPart::Holes(n) => {
                        builder
                            .push_holes(n)
                            .map_err(|e| EvalError::Runtime(e.with_span(call_span.clone())))?;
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
            .map_err(|e| EvalError::Runtime(e.with_span(span.clone())))?;
        Ok(EvalAction::Value(Some(arr)))
    }

    #[allow(clippy::too_many_arguments)]
    fn advance_record(
        &mut self,
        entries: &'a [RecordEntry],
        steps: Vec<RecordStep>,
        mut step_idx: usize,
        mut entry_idx: usize,
        mut pending_pairs: Vec<(RecordEntryKey<'a>, RuntimeValue)>,
        mut pending_keys: Vec<RecordEntryKey<'a>>,
        mut record: RuntimeValue,
        span: &'a Span,
        frames: &mut Vec<Frame<'a>>,
    ) -> Result<EvalAction<'a>, EvalError> {
        while step_idx < steps.len() {
            let step = &steps[step_idx];
            match step.kind {
                RecordStepKind::Literal => {
                    let mut map = BTreeMap::new();
                    for entry in &entries[step.start..step.end] {
                        let RecordKey::Static(ref k) = entry.key else {
                            unreachable!("literal piece has static key");
                        };
                        let RecordValue::Expr(Expr::Literal { ref value, .. }) = entry.value else {
                            unreachable!("literal piece has literal value");
                        };
                        map.insert(k.clone(), RuntimeValue::Data(value.clone()));
                    }
                    if step_idx == 0 {
                        record = RuntimeValue::from_record_map(map)
                            .map_err(|e| EvalError::Runtime(e.with_span(step.call_span.clone())))?;
                    } else if !map.is_empty() {
                        // A literal stretch after step 0 desugars to `.overlay({ ... })`
                        // in JS (`LanguageValueParser.#recordNodeOf`), which overlays keys
                        // directly without comparing replaced values.
                        let mut merged = match &record {
                            RuntimeValue::Data(Value::Record(r)) => r
                                .iter()
                                .map(|(k, v)| (k.clone(), RuntimeValue::Data(v.clone())))
                                .collect::<BTreeMap<_, _>>(),
                            RuntimeValue::RuntimeRecord(r) => (**r).clone(),
                            _ => unreachable!("record accumulator is always a Record"),
                        };
                        merged.extend(map);
                        record = RuntimeValue::from_record_map(merged)
                            .map_err(|e| EvalError::Runtime(e.with_span(step.call_span.clone())))?;
                    }
                }
                RecordStepKind::Pairs { method_name } => {
                    if entry_idx < step.end {
                        let entry = &entries[entry_idx];
                        entry_idx += 1;
                        let RecordValue::Expr(ref ve) = entry.value else {
                            unreachable!("pairs piece has Expr value");
                        };
                        match &entry.key {
                            RecordKey::Static(k) => {
                                frames.push(Frame::Record {
                                    entries,
                                    steps,
                                    step_idx,
                                    entry_idx,
                                    state: RecordCurState::PairVal {
                                        key: RecordEntryKey::Static(k.clone()),
                                        val_span: exec_span(ve),
                                    },
                                    pending_pairs,
                                    pending_keys,
                                    record,
                                    span,
                                });
                                return Ok(EvalAction::Expr(ve));
                            }
                            RecordKey::Computed(ke) => {
                                frames.push(Frame::Record {
                                    entries,
                                    steps,
                                    step_idx,
                                    entry_idx,
                                    state: RecordCurState::PairKey {
                                        key_span: exec_span(ke),
                                        val_expr: ve,
                                    },
                                    pending_pairs,
                                    pending_keys,
                                    record,
                                    span,
                                });
                                return Ok(EvalAction::Expr(ke));
                            }
                        }
                    }

                    // All entries in this stretch are evaluated; now execute `record` / `with`.
                    if method_name == "record" {
                        let mut map = BTreeMap::new();
                        for (i, (key, val)) in pending_pairs.drain(..).enumerate() {
                            let k = match key {
                                RecordEntryKey::Static(s) => s,
                                RecordEntryKey::Computed { val: kv, key_span } => {
                                    expect_record_key_val(&kv, method_name, 2 * i + 1, key_span)?
                                }
                            };
                            map.insert(k, val);
                        }
                        record = RuntimeValue::from_record_map(map)
                            .map_err(|e| EvalError::Runtime(e.with_span(step.call_span.clone())))?;
                    } else {
                        let mut pairs = OrderedChanges::new();
                        for (i, (key, val)) in pending_pairs.drain(..).enumerate() {
                            let k = match key {
                                RecordEntryKey::Static(s) => s,
                                RecordEntryKey::Computed { val: kv, key_span } => {
                                    expect_record_key_val(&kv, method_name, 2 * i + 1, key_span)?
                                }
                            };
                            pairs.set(k, val);
                        }
                        record = record_with_pairs(&record, pairs)
                            .map_err(|e| attach_span(e, &step.call_span))?;
                    }
                }
                RecordStepKind::Removals => {
                    while entry_idx < step.end {
                        let entry = &entries[entry_idx];
                        entry_idx += 1;
                        match &entry.key {
                            RecordKey::Static(k) => {
                                pending_keys.push(RecordEntryKey::Static(k.clone()));
                            }
                            RecordKey::Computed(ke) => {
                                frames.push(Frame::Record {
                                    entries,
                                    steps,
                                    step_idx,
                                    entry_idx,
                                    state: RecordCurState::RemovalKey {
                                        key_span: exec_span(ke),
                                    },
                                    pending_pairs,
                                    pending_keys,
                                    record,
                                    span,
                                });
                                return Ok(EvalAction::Expr(ke));
                            }
                        }
                    }

                    // All keys in this delete stretch are evaluated; now execute `without`.
                    let mut keys = Vec::with_capacity(pending_keys.len());
                    for (i, key) in pending_keys.drain(..).enumerate() {
                        let k = match key {
                            RecordEntryKey::Static(s) => s,
                            RecordEntryKey::Computed { val: kv, key_span } => {
                                expect_record_key_val(&kv, "without", i + 1, key_span)?
                            }
                        };
                        keys.push(k);
                    }
                    record = record_without_keys(&record, keys)
                        .map_err(|e| attach_span(e, &step.call_span))?;
                }
                RecordStepKind::Opt => {
                    let step_start = step.start;
                    let step_end = step.end;
                    let entry = &entries[step_start];
                    let RecordValue::Optional(ref ve) = entry.value else {
                        unreachable!("opt piece has Optional value");
                    };
                    match &entry.key {
                        RecordKey::Static(k) => {
                            frames.push(Frame::Record {
                                entries,
                                steps,
                                step_idx,
                                entry_idx: step_end,
                                state: RecordCurState::OptVal {
                                    key: RecordEntryKey::Static(k.clone()),
                                },
                                pending_pairs,
                                pending_keys,
                                record,
                                span,
                            });
                            return Ok(EvalAction::Expr(ve));
                        }
                        RecordKey::Computed(ke) => {
                            frames.push(Frame::Record {
                                entries,
                                steps,
                                step_idx,
                                entry_idx: step_end,
                                state: RecordCurState::OptKey {
                                    key_span: exec_span(ke),
                                    val_expr: ve,
                                },
                                pending_pairs,
                                pending_keys,
                                record,
                                span,
                            });
                            return Ok(EvalAction::Expr(ke));
                        }
                    }
                }
            }

            step_idx += 1;
            if let Some(next_step) = steps.get(step_idx) {
                entry_idx = next_step.start;
            }
        }

        Ok(EvalAction::Value(Some(record)))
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

fn arg_use_desc(method_name: Option<&Wtf8String>) -> &'static str {
    match method_name.and_then(|n| n.as_str()) {
        None | Some("op ()") => "a call argument",
        Some("op []") => "a bracket key",
        Some("op [..]" | "op [..!]") => "a slice bound",
        _ => "a method argument",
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
        };
        let item_span = item.span();
        if matches!(kind, PieceKind::Literal | PieceKind::Elements)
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
            PieceKind::Optional => ArrayStepKind::Concat,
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
        PieceKind::Optional => {
            // Starts from `[]`, so piece 0 enters the concat group below.
        }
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
        } else {
            let group_start = at;
            while at < pieces.len() && pieces[at].kind != PieceKind::Elements {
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

fn plan_record_steps(entries: &[RecordEntry], literal_span: &Span) -> Vec<RecordStep> {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum PieceKind {
        Literal,
        Pairs,
        Removals,
        Opt,
    }
    struct RawPiece {
        kind: PieceKind,
        start: usize,
        end: usize,
        span: Span,
    }

    let mut pieces: Vec<RawPiece> = Vec::new();
    for (idx, entry) in entries.iter().enumerate() {
        let kind = match (&entry.key, &entry.value) {
            (RecordKey::Static(_), RecordValue::Expr(Expr::Literal { .. })) => PieceKind::Literal,
            (_, RecordValue::Expr(_)) => PieceKind::Pairs,
            (_, RecordValue::Delete(_)) => PieceKind::Removals,
            (_, RecordValue::Optional(_)) => PieceKind::Opt,
        };
        if kind != PieceKind::Opt
            && let Some(last) = pieces.last_mut()
            && last.kind == kind
        {
            last.end = idx + 1;
            last.span = span_over(&last.span, &entry.span);
            continue;
        }
        pieces.push(RawPiece {
            kind,
            start: idx,
            end: idx + 1,
            span: entry.span.clone(),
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
) -> Result<Wtf8String, EvalError> {
    match kv {
        RuntimeValue::Data(Value::Symbol(s)) => Ok(s.as_wtf8().clone()),
        RuntimeValue::Data(Value::String(s)) => Ok(s.clone()),
        other => Err(EvalError::Runtime(
            problem_err(Problem::ArgWrongClass {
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

/// Effective span of an expression as evaluated (`BlockResultExec.span` is the
/// result expression's span for non-optional `=> expr` blocks).
pub(crate) fn exec_span(expr: &Expr) -> &Span {
    match expr {
        Expr::Block {
            result: Some(res), ..
        } if !res.optional => res.expr.span(),
        _ => expr.span(),
    }
}

fn attach_span(err: EvalError, fallback: &Span) -> EvalError {
    match err {
        EvalError::Runtime(e) if e.span().is_none() => {
            EvalError::Runtime(e.with_span(fallback.clone()))
        }
        other => other,
    }
}

fn require_val(
    val: Option<RuntimeValue>,
    use_desc: &str,
    span: &Span,
) -> Result<RuntimeValue, EvalError> {
    val.ok_or_else(|| {
        EvalError::Runtime(
            problem_err(Problem::VoidUsed {
                use_desc: Wtf8String::from(use_desc),
            })
            .with_span(span.clone()),
        )
    })
}

fn require_bool(
    val: Option<RuntimeValue>,
    part: &'static str,
    use_desc: &'static str,
    span: &Span,
) -> Result<bool, EvalError> {
    let v = require_val(val, use_desc, span)?;
    match v {
        RuntimeValue::Data(Value::Boolean(b)) => Ok(b),
        other => Err(EvalError::Runtime(
            problem_err(Problem::PartWrongClass {
                part: Wtf8String::from(part),
                expected: vec![Wtf8String::from("Boolean")],
                class_name: Wtf8String::from(other.class_name().as_ref()),
            })
            .with_span(span.clone()),
        )),
    }
}

#[cfg(test)]
mod tests {
    use std::io::{self, Write};
    use std::sync::{Arc, Mutex};

    use flan_fval1::Layout;
    use flan_parse::ParseMode;

    use super::Session;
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

        // `if` test errors locate at the whole test operand (including blocks).
        let src = "if ({ const x = Object; => x }) { => 1 }";
        let err = session.eval(src, Some("p"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            err.format_with_source(Some(src), Some("p")),
            "p:1:5-30: If test must be a `Boolean`; got a value of class `metaclass Object`."
        );

        // Code-point spans on non-ASCII strings (emoji is 1 code point, 4 UTF-8 bytes).
        let src2 = "\"a😀b\"[1.5]";
        let err2 = session.eval(src2, Some("p"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            err2.format_with_source(Some(src2), Some("p")),
            "p:1:1-10: Index must be an `Int`; got a value of class `Float`."
        );

        // `NotAClass` on `op new` / `op instanceof from`.
        let src3 = "1.\"op new\"()";
        let err3 = session.eval(src3, Some("p"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            err3.format_with_source(Some(src3), Some("p")),
            "p:1:1-12: Cannot use `new` with a value of class `Int`: it is not a class."
        );

        // Operand spans end at their last token (excluding trailing space/comment/next op).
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

        // Payload runs before tag class check.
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

        // Too-long computed record key is located at the record literal.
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
        // Initial `_` is void.
        assert!(
            session
                .eval("_", Some("repl"), ParseMode::Repl)
                .unwrap()
                .is_none()
        );
        // Non-void updates `_`.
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
        // Implicit `let` at REPL top level, including hiding grants.
        assert!(
            session
                .eval("x = 1", Some("repl"), ParseMode::Repl)
                .unwrap()
                .is_none()
        );
        // Ordinary error keeps `let` mutation, does not commit new decls.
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
        // Limit (`ends_run`) error rolls back `let` mutations.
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
    fn evaluates_deep_flat_chains_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let add_chain = vec!["1"; 50_000].join(" + ");
                let (res, _) = eval_debug(&add_chain, ParseMode::Eval);
                assert_eq!(res.as_deref(), Some("50000"));

                let pow_chain = vec!["1"; 50_000].join(" ** ");
                let (res, _) = eval_debug(&pow_chain, ParseMode::Eval);
                assert_eq!(res.as_deref(), Some("1"));
            })
            .expect("spawn 1 MiB thread");
        handle
            .join()
            .expect("1 MiB thread evaluated 50k chains cleanly");
    }

    #[test]
    fn if_and_boolean_test_errors_locate_whole_operand() {
        let eval_err = |src: &str| {
            let out = SharedBuf::default();
            let err = SharedBuf::default();
            let mut session =
                Session::with_streams(Box::new(out), false, None, Box::new(err), false, None);
            session
                .eval(src, Some("e"), ParseMode::Eval)
                .expect_err("expected error")
                .format_with_source(Some(src), Some("e"))
        };
        assert_eq!(
            eval_err("{ 1; const v = @b; => v } || true"),
            "e:1:1-25: If test must be a `Boolean`; got a value of class `Symbol`."
        );
        assert_eq!(
            eval_err("true && { 1; const v = @b; => v }"),
            "e:1:9-33: If test must be a `Boolean`; got a value of class `Symbol`."
        );
        assert_eq!(
            eval_err("if ({ 1; const v = @b; => v }) { => 1 }"),
            "e:1:5-29: If test must be a `Boolean`; got a value of class `Symbol`."
        );
        assert_eq!(
            eval_err("{ 1; =>? intrinsics.iota().name } || true"),
            "e:1:1-33: Cannot use an expression which produces `void` as an if test."
        );
        // #194 quoting in runtime errors (method, getter, unbound variable).
        assert_eq!(
            eval_err("1.\"\\e\\u{9b,2028,feff}\\t\\u{d800}\"()"),
            "e:1:1-34: Cannot call `.\"\\e\\u{9b,2028,feff}\\t\\u{d800}\"()` on a value of class `Int`."
        );
        assert_eq!(
            eval_err("1.\"\\e\\u{9b,2028,feff}\\t\\u{d800}\""),
            "e:1:1-32: Cannot get `.\"\\e\\u{9b,2028,feff}\\t\\u{d800}\"` of a value of class `Int`."
        );
        assert_eq!(
            eval_err("#ident(\"\\e\\u{9b,2028,feff}\\t\\u{d800}\")"),
            "e:1:1-38: Unbound variable: `#ident(\"\\e\\u{9b,2028,feff}\\t\\u{d800}\")`."
        );
        // `!` is a method call, so errors stay at the whole `!x` call span.
        assert_eq!(
            eval_err("!{ 1; const v = @b; => v }"),
            "e:1:1-26: Cannot call `.\"op !\"()` on a value of class `Symbol`."
        );
    }

    #[test]
    fn runtime_array_equality_record_stretches_and_hole_run_spans() {
        let eval_with_out = |src: &str| {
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
                .eval(src, Some("e"), ParseMode::Eval)
                .map_err(|e| e.format_with_source(Some(src), Some("e")));
            let printed = String::from_utf8(out.0.lock().unwrap().clone()).unwrap();
            (res, printed)
        };

        // Item 1: runtime array equality walks first array's present elements by index.
        let deep = format!("{}1{}", "[".repeat(512), "]".repeat(512));
        let eq_src = format!(
            "const x = {deep}; const y = {deep}; [stdout, hole, x, 1] :==: [stdout, 1, y, hole]"
        );
        let (res, _) = eval_with_out(&eq_src);
        assert!(
            res.unwrap_err()
                .contains("Cannot compare the values: nesting too deep: more than 512 levels."),
            "expected nesting error when comparing index 2 before noticing hole at index 3"
        );

        // Item 3: computed record key stretches evaluate all arguments before checking keys
        // and locate `SymbolTooLong` at the stretch span.
        let long_key = "a".repeat(1025);
        let rec_side_effect =
            format!("{{ (\"{long_key}\"): 1, b: {{ stdout.printStr(\"b\"); => 1 }} }}");
        let (res, printed) = eval_with_out(&rec_side_effect);
        assert_eq!(printed, "b");
        assert_eq!(
            res.unwrap_err(),
            "e:1:1-1071: `symbol` too long: more than 1024 code points."
        );

        let rec_stretch = format!("{{ (\"{long_key}\"): 1, b: 2 }}");
        let (res, _) = eval_with_out(&rec_stretch);
        assert_eq!(
            res.unwrap_err(),
            "e:1:3-1034: `symbol` too long: more than 1024 code points."
        );

        // Item 4: hole-run `ArrayTooLong` spans follow the desugaring.
        let (res, _) = eval_with_out("const n = 4294967295; [(1), hole * n]");
        assert_eq!(
            res.unwrap_err(),
            "e:1:23-37: Array too long: more than 4294967295 elements."
        );
        let (res, _) = eval_with_out("const n = 4294967295; [hole * n, hole * 1]");
        assert_eq!(
            res.unwrap_err(),
            "e:1:23-42: Array too long: more than 4294967295 elements."
        );
        let (res, printed) = eval_with_out(
            "const n = 4294967295; [hole * n, hole * 1, { stdout.printStr(\"x\"); => 1 }]",
        );
        assert_eq!(printed, "");
        assert_eq!(
            res.unwrap_err(),
            "e:1:24-41: Array too long: more than 4294967295 elements."
        );
        let (res, _) = eval_with_out("const n = 4294967296; [1, hole * n]");
        assert_eq!(
            res.unwrap_err(),
            "e:1:27-34: Array too long: more than 4294967295 elements."
        );
    }

    #[test]
    fn evaluates_string_display_width() {
        assert_eq!(
            eval_debug("\"\".displayWidth", ParseMode::Eval)
                .0
                .as_deref(),
            Some("0")
        );
        assert_eq!(
            eval_debug("\"hello\".displayWidth", ParseMode::Eval)
                .0
                .as_deref(),
            Some("5")
        );
        assert_eq!(
            eval_debug("\"世界\".displayWidth", ParseMode::Eval)
                .0
                .as_deref(),
            Some("4")
        );
        assert_eq!(
            eval_debug("\"e\\u{0301}\".displayWidth", ParseMode::Eval)
                .0
                .as_deref(),
            Some("1")
        );
        assert_eq!(
            eval_debug(
                "\"\\u{1f600}\\u{1f1fa}\\u{1f1f8}\".displayWidth",
                ParseMode::Eval
            )
            .0
            .as_deref(),
            Some("4")
        );
        assert_eq!(
            eval_debug("\"\\u{d800}\".displayWidth", ParseMode::Eval)
                .0
                .as_deref(),
            Some("0")
        );
        assert_eq!(
            eval_debug("\"\\u{1b}[31mhi\\u{1b}[0m\".displayWidth", ParseMode::Eval)
                .0
                .as_deref(),
            Some("2")
        );
    }

    #[test]
    fn void_form_names_multiline_debug_and_float_pow() {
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
    fn changed_copies_preserve_same_value_and_compare_replacements_past_limit() {
        let wrap = |inner: &str, depth: usize| -> String {
            let mut s = String::with_capacity(inner.len() + depth * 2);
            for _ in 0..depth {
                s.push('[');
            }
            s.push_str(inner);
            for _ in 0..depth {
                s.push(']');
            }
            s
        };
        let eval_err = |src: &str| -> String {
            let mut session = Session::with_streams(
                Box::new(SharedBuf::default()),
                false,
                None,
                Box::new(SharedBuf::default()),
                false,
                None,
            );
            session
                .eval(src, Some("program"), ParseMode::Program)
                .unwrap_err()
                .format_with_source(Some(src), Some("program"))
        };

        // 512-deep wrapper around a variable `x` vs changed copies that keep
        // the same value (must evaluate to `true`, never `ComparedTooDeep`).
        let deep_a = wrap("a", 512);
        let deep_b = wrap("b", 512);
        for (setup, expr) in [
            ("const a = [1];", "const b = a.append();"),
            ("const a = [1];", "const b = a.concat([]);"),
            ("const a = [1];", "const b = [].concat(a);"),
            ("const a = [1];", "const b = a.with(0, 1);"),
            ("const a = [1, hole];", "const b = a.without(1);"),
            ("const a = [1];", "const b = a.without();"),
            ("const a = [1];", "const b = a.overlay([hole]);"),
            ("const a = [1];", "const b = [hole].overlay(a);"),
            ("const a = [1];", "const b = a.overlay([1]);"),
            ("const a = { k: 1 };", "const b = a.with(@k, 1);"),
            ("const a = { k: 1 };", "const b = a.without(@missing);"),
            ("const a = { k: 1 };", "const b = a.overlay({});"),
            ("const a = { k: 1 };", "const b = {}.overlay(a);"),
            // Runtime-object containers (containing `stdout`) preserve identity too.
            ("const a = [stdout];", "const b = a.append();"),
            ("const a = [stdout];", "const b = a.with(0, stdout);"),
            ("const a = [stdout];", "const b = a.overlay([stdout]);"),
            ("const a = { s: stdout };", "const b = a.with(@s, stdout);"),
            ("const a = { s: stdout };", "const b = a.without(@other);"),
            ("const a = { s: stdout };", "const b = {}.overlay(a);"),
        ] {
            let src = format!("{setup} {expr} => {deep_a} :==: {deep_b}");
            let (res, _) = eval_debug(&src, ParseMode::Program);
            assert_eq!(res.as_deref(), Some("true"), "failed on `{src}`");
        }

        // Reverse direction: distinct 512-deep literals compared during `with`
        // or `overlay` must reach `ComparedTooDeep` instead of silently
        // rebuilding.
        let deep_zero = wrap("0", 512);
        let src_arr_with =
            format!("const x = {deep_zero}; const y = {deep_zero}; => [[x]].with(0, [y]).size");
        assert!(
            eval_err(&src_arr_with)
                .ends_with("Cannot compare the values: nesting too deep: more than 512 levels.")
        );

        let src_arr_overlay =
            format!("const x = {deep_zero}; const y = {deep_zero}; => [[x]].overlay([[y]]).size");
        assert!(
            eval_err(&src_arr_overlay)
                .ends_with("Cannot compare the values: nesting too deep: more than 512 levels.")
        );

        let src_rec_with = format!(
            "const x = {deep_zero}; const y = {deep_zero}; => {{ a: [x] }}.with(@a, [y]).size"
        );
        assert!(
            eval_err(&src_rec_with)
                .ends_with("Cannot compare the values: nesting too deep: more than 512 levels.")
        );

        // Runtime-object containers also compare replacements in order.
        let src_rt_with = format!(
            "const x = {deep_zero}; const y = {deep_zero}; => [[x], stdout].with(0, [y]).size"
        );
        assert!(
            eval_err(&src_rt_with)
                .ends_with("Cannot compare the values: nesting too deep: more than 512 levels.")
        );

        // When length changes, `with` compares nothing; when an earlier key
        // differs first, `with` stops before comparing later keys.
        let src_len_change = format!(
            "const x = {deep_zero}; const y = {deep_zero}; => [[x]].with(0, [y], 1, 2).length"
        );
        assert_eq!(
            eval_debug(&src_len_change, ParseMode::Program).0.as_deref(),
            Some("2")
        );
        let src_first_differs = format!(
            "const x = {deep_zero}; const y = {deep_zero}; => {{ a: 1, b: [x] }}.with(@a, 2, @b, [y]).size"
        );
        assert_eq!(
            eval_debug(&src_first_differs, ParseMode::Program)
                .0
                .as_deref(),
            Some("2")
        );
        // First-seen key order: `@a` appears first even when updated later.
        let src_reordered = format!(
            "const x = {deep_zero}; const y = {deep_zero}; => {{ a: 1, b: [x] }}.with(@a, 1, @b, [y], @a, 2).size"
        );
        assert_eq!(
            eval_debug(&src_reordered, ParseMode::Program).0.as_deref(),
            Some("2")
        );
    }

    #[test]
    fn output_stream_surfaces_write_flush_and_broken_pipe_errors() {
        struct FailOnWrite;
        impl Write for FailOnWrite {
            fn write(&mut self, _buf: &[u8]) -> io::Result<usize> {
                Err(io::Error::from_raw_os_error(9)) // EBADF
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }

        struct FailOnlyOnFlush;
        impl Write for FailOnlyOnFlush {
            fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
                Ok(buf.len())
            }
            fn flush(&mut self) -> io::Result<()> {
                Err(io::Error::other("ENOSPC"))
            }
        }

        struct BrokenPipeWriter;
        impl Write for BrokenPipeWriter {
            fn write(&mut self, _buf: &[u8]) -> io::Result<usize> {
                Err(io::Error::new(io::ErrorKind::BrokenPipe, "EPIPE"))
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }

        let mut s1 = Session::with_streams(
            Box::new(FailOnWrite),
            false,
            None,
            Box::new(SharedBuf::default()),
            false,
            None,
        );
        let err1 = s1
            .eval(
                "stdout.writeBytes(#0x[41])",
                Some("program"),
                ParseMode::Eval,
            )
            .unwrap_err();
        assert!(!err1.ends_run());
        assert_eq!(
            err1.format_with_source(Some("stdout.writeBytes(#0x[41])"), Some("program")),
            "program:1:1-26: Cannot write to `stdout`: EBADF."
        );

        let mut s2 = Session::with_streams(
            Box::new(FailOnlyOnFlush),
            false,
            None,
            Box::new(SharedBuf::default()),
            false,
            None,
        );
        let err2 = s2
            .eval("stdout.printStr(\"hi\")", Some("program"), ParseMode::Eval)
            .unwrap_err();
        assert!(!err2.ends_run());
        assert_eq!(
            err2.format_with_source(Some("stdout.printStr(\"hi\")"), Some("program")),
            "program:1:1-21: Cannot write to `stdout`: ENOSPC."
        );

        let mut s3 = Session::with_streams(
            Box::new(BrokenPipeWriter),
            false,
            None,
            Box::new(SharedBuf::default()),
            false,
            None,
        );
        let err3 = s3
            .eval("stdout.printStr(\"hi\")", Some("program"), ParseMode::Eval)
            .unwrap_err();
        assert!(matches!(err3, super::EvalError::ReaderGone));
        assert!(err3.ends_run());

        struct HeldStdoutFailOnStderr;
        impl crate::StreamWriter for HeldStdoutFailOnStderr {
            fn write_text(&mut self, _bytes: &[u8]) -> Result<(), crate::StreamWriteError> {
                Err(crate::StreamWriteError::failed_on("stdout", "EBADF"))
            }
            fn flush(&mut self) -> Result<(), crate::StreamWriteError> {
                Ok(())
            }
        }

        let mut s4 = Session::with_grants(super::HostGrants {
            stdout_writer: crate::IoStreamWriter::boxed(SharedBuf::default()),
            stdout_is_tty: false,
            stdout_cols: None,
            stderr_writer: Box::new(HeldStdoutFailOnStderr),
            stderr_is_tty: false,
            stderr_cols: None,
            args: Vec::new(),
            argv: Vec::new(),
            env: std::collections::BTreeMap::new(),
        });
        let err4 = s4
            .eval(
                "stderr.printStr(\"y\\n\")",
                Some("program"),
                ParseMode::Eval,
            )
            .unwrap_err();
        assert_eq!(
            err4.format_with_source(Some("stderr.printStr(\"y\\n\")"), Some("program")),
            "program:1:1-22: Cannot write to `stdout`: EBADF."
        );
        let err5 = s4
            .eval(
                "stderr.writeBytes(#0x[01])",
                Some("program"),
                ParseMode::Eval,
            )
            .unwrap_err();
        assert_eq!(
            err5.format_with_source(Some("stderr.writeBytes(#0x[01])"), Some("program")),
            "program:1:1-26: Cannot write to `stdout`: EBADF."
        );
    }

    #[test]
    fn enforces_tag_place_and_reserved_reference_words() {
        let eval_err = |src: &str| -> String {
            let mut session = Session::with_streams(
                Box::new(SharedBuf::default()),
                false,
                None,
                Box::new(SharedBuf::default()),
                false,
                None,
            );
            session
                .eval(src, Some("program"), ParseMode::Eval)
                .unwrap_err()
                .format_with_source(Some(src), Some("program"))
        };

        assert_eq!(
            eval_debug("#a.b(1).tag", ParseMode::Eval).0.as_deref(),
            Some("@a.b")
        );
        assert_eq!(
            eval_debug("#quant[a.b: 1].unit", ParseMode::Eval)
                .0
                .as_deref(),
            Some("@a.b")
        );
        for (src, expected) in [
            ("{ a.b: 1 }", "program:1:3: Invalid record key: `a.b`."),
            (
                "{ a: 1, b.c: 2 }",
                "program:1:9: Invalid record key: `b.c`.",
            ),
            (
                "#base64 a.b",
                "program:1:9: Unexpected token `a`; expected `[`.",
            ),
            (
                "#base64 a.b@1",
                "program:1:9: Unexpected token `a`; expected `[`.",
            ),
            (
                "#0x a.b",
                "program:1:5: Unexpected token `a`; expected `[`.",
            ),
            (
                "#0x Aa.b: [",
                "program:1:5: Unexpected token `Aa`; expected `[`.",
            ),
            (
                "#quant a.b",
                "program:1:8: Unexpected token `a`; expected `[`.",
            ),
            (
                "#T@1 a.b",
                "program:1:6: Unexpected token `a`; expected `(`, `[`, or `{`.",
            ),
            (
                "#T@1 a.b@1",
                "program:1:6: Unexpected token `a`; expected `(`, `[`, or `{`.",
            ),
        ] {
            assert_eq!(eval_err(src), expected, "wrong error for `{src}`");
        }

        // #206: `this`, `super`, and `class` are written bare by
        // `reference_text_of`, while other reserved words and `breaker this`
        // use `#ident(...)`.
        assert_eq!(flan_parse::reference_text_of(&"this".into()), "this");
        assert_eq!(flan_parse::reference_text_of(&"super".into()), "super");
        assert_eq!(flan_parse::reference_text_of(&"class".into()), "class");
        assert_eq!(
            flan_parse::reference_text_of(&"import".into()),
            "#ident(\"import\")"
        );
        assert_eq!(
            flan_parse::reference_text_of(&"break this".into()),
            "#ident(\"break this\")"
        );
    }

    #[test]
    fn record_with_stretches_key_order_closed_printstr_iterative_debug_and_fval1_ws() {
        let make_session = || {
            Session::with_streams(
                Box::new(SharedBuf::default()),
                false,
                None,
                Box::new(SharedBuf::default()),
                false,
                None,
            )
        };
        let eval_err = |src: &str| -> String {
            let mut s = make_session();
            let err = s.eval(src, Some("program"), ParseMode::Eval).unwrap_err();
            err.format_with_source(Some(src), Some("program"))
        };

        // Item 1: record literal stretches route through `with` comparison/reuse.
        let deep_open = "[".repeat(512);
        let deep_close = "]".repeat(512);
        let deep_prefix =
            format!("const x = {deep_open}0{deep_close}; const y = {deep_open}0{deep_close}; ");
        for expr in [
            "{a: [x], a: ?[y]}.size",
            "{a: [y], a: ?[x]}.size",
            "{a: [x], b: delete, a: [y]}.size",
            "{a: [y], b: delete, a: [x]}.size",
            "{a: [x], b: delete, a: [y], c: 1 + 1}.size",
        ] {
            let src = format!("{deep_prefix}{expr}");
            assert!(
                eval_err(&src).contains("nesting too deep: more than 512 levels."),
                "expected ComparedTooDeep for `{expr}`, got: {}",
                eval_err(&src)
            );
        }
        // A change earlier in the same `with` stretch short-circuits before the deep pair.
        let changed_first =
            format!("{deep_prefix}=> {{c: 1, a: [x], b: delete, c: 1 + 1, a: [y]}}.size");
        assert_eq!(
            eval_debug(&changed_first, ParseMode::Eval).0.as_deref(),
            Some("2")
        );

        // Item 2: check key classes before symbol length; validate length only on store.
        let long_k = "x".repeat(1025);
        assert_eq!(
            eval_debug(&format!("{{a: 1}}.without(\"{long_k}\")"), ParseMode::Eval)
                .0
                .as_deref(),
            Some("{a:1}")
        );
        assert_eq!(
            eval_debug(&format!("{{a: 1}}.with(\"{long_k}\")"), ParseMode::Eval)
                .0
                .as_deref(),
            Some("{a:1}")
        );
        assert_eq!(
            eval_err(&format!("{{a: 1}}.with(\"{long_k}\", 1, 42, 2)")),
            format!(
                "program:1:{}-{}: Argument 3 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`.",
                long_k.len() + 20,
                long_k.len() + 21
            )
        );
        assert!(
            eval_err(&format!("{{a: 1}}.with(\"{long_k}\", 1)"))
                .contains("`symbol` too long: more than 1024 code points.")
        );

        // Item 3: `printStr` checks closed before type/surrogate; `writeBytes` checks type first.
        assert_eq!(
            eval_err("stdout.close(); stdout.printStr(42)"),
            "program:1:17-35: Cannot write to `stdout`: it is closed."
        );
        assert_eq!(
            eval_err("stdout.close(); stdout.printStr(\"\\u{d800}\")"),
            "program:1:17-43: Cannot write to `stdout`: it is closed."
        );
        assert_eq!(
            eval_err("stdout.close(); stdout.writeBytes(1)"),
            "program:1:35: Argument 1 of `.writeBytes()` must be a `Blob`; got a value of class `Int`."
        );

        // Item 5: `Debug` on deep `RuntimeValue` chains is iterative (1 MiB stack).
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let mut cur = crate::RuntimeValue::Iota(crate::runtime_value::IotaObject {
                    id: 1,
                    name: None,
                });
                let tag = flan_util::Wtf8String::from("a.B@1");
                for _ in 0..50_000 {
                    cur = crate::RuntimeValue::from_pickle(tag.clone(), cur).unwrap();
                }
                let formatted = format!("{cur:?}");
                assert!(formatted.starts_with("RuntimePickle("));
            })
            .unwrap();
        handle.join().unwrap();

        // Item 6: optional arguments omitted before a bad argument still locate its exact span.
        assert_eq!(
            eval_err("{a: 1}.with(?void, 42, 2)"),
            "program:1:20-21: Argument 1 of `.with()` must be a `Symbol` or a `String`; got a value of class `Int`."
        );

        // Item 7: FVAL1 prefix accepts only space, tab, LF, CR.
        assert_eq!(
            eval_err("\u{a0}fval1: 1"),
            "program:1:1: Unexpected character: `\\u{a0}`."
        );
        assert_eq!(
            eval_err("\u{0b}fval1: 1"),
            "program:1:1: Unexpected character: `\\u{b}`."
        );
        let mut s = make_session();
        let ws_err = s
            .eval("\t\n\r fval1: 1", Some("program"), ParseMode::Eval)
            .unwrap_err();
        assert!(matches!(
            ws_err,
            crate::EvalError::Parse(flan_parse::ParseError::Unsupported(_))
        ));
    }
}
