//! Tree-walking evaluator and persistent [`Session`] for Flan programs.

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::io::Write;

use flan_ast::{
    ArrayItem, BinaryOp, CallArg, Expr, PickleTag, Program, RecordKey, RecordValue, Statement,
};
use flan_data_model::{FabricArray, FabricRecord, Problem, RuntimeError, Value};
use flan_parse::{
    BindingInfo, BindingKind, ParseError, ParseMode, ScopeBindings, check_program, parse_program,
};
use flan_util::{Span, Wtf8String};
use num_bigint::{BigInt, Sign};

use crate::methods::{eval_binary, eval_getter, eval_index, eval_method_call, eval_unary};
use crate::runtime_value::{BuiltinClass, OutputStreamHandle, RuntimeArrayBuilder, RuntimeValue};

/// Explicit maximum evaluation nesting depth (raises `EngineFailure`).
pub const MAX_EVAL_DEPTH: usize = 256;

/// Error returned while preparing or evaluating a Flan program.
#[derive(Clone, Debug)]
pub enum EvalError {
    /// Parsing or static scope-checking error.
    Parse(ParseError),
    /// Runtime error raised during evaluation.
    Runtime(RuntimeError),
}

impl EvalError {
    /// Formats the error with its source location resolved against `text`.
    pub fn format_with_source(&self, text: Option<&str>, default_path: Option<&str>) -> String {
        match self {
            Self::Parse(e) => e.format_with_source(text, default_path),
            Self::Runtime(e) => flan_fval1::format_runtime_error(e, text, default_path),
        }
    }

    /// Returns whether this error ends the run.
    pub fn ends_run(&self) -> bool {
        match self {
            Self::Parse(e) => e.ends_run(),
            Self::Runtime(e) => e.ends_run(),
        }
    }
}

impl fmt::Display for EvalError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Parse(e) => fmt::Display::fmt(e, f),
            Self::Runtime(e) => f.write_str(&flan_fval1::format_runtime_error(e, None, None)),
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

#[derive(Clone, Debug)]
struct BindingSlot {
    kind: BindingKind,
    value: Option<RuntimeValue>,
}

/// Persistent Flan evaluation session holding the universal prelude, host
/// grants (`stdout`, `stderr`, `args`, `argv`, `env`), persistent REPL
/// top-level `const`/`let` bindings, and the vat's `iota` counter.
pub struct Session {
    prelude: HashMap<Wtf8String, RuntimeValue>,
    prelude_scope: ScopeBindings,
    grants: HashMap<Wtf8String, RuntimeValue>,
    grants_scope: ScopeBindings,
    top_level: HashMap<Wtf8String, BindingSlot>,
    top_level_scope: ScopeBindings,
    next_iota_id: u64,
}

impl Session {
    /// Creates a new session with explicit streams and host grants (`args`,
    /// `argv`, `env`).
    #[allow(clippy::too_many_arguments)]
    pub fn with_grants(
        stdout_writer: Box<dyn Write + Send>,
        stdout_is_tty: bool,
        stdout_cols: Option<usize>,
        stderr_writer: Box<dyn Write + Send>,
        stderr_is_tty: bool,
        stderr_cols: Option<usize>,
        args: Vec<String>,
        argv: Vec<String>,
        env: BTreeMap<String, String>,
    ) -> Self {
        let mut prelude = HashMap::new();
        let mut prelude_scope = HashMap::new();

        for &cls in BuiltinClass::PRELUDE {
            let name = Wtf8String::from(cls.name());
            prelude.insert(name.clone(), RuntimeValue::Class(cls));
            prelude_scope.insert(
                name,
                BindingInfo {
                    kind: BindingKind::Prelude,
                },
            );
        }

        // Built-in runtime objects get sequence numbers after the built-in classes.
        let intrinsics_id = 100;
        let stdout_id = 101;
        let stderr_id = 102;

        let intr_key = Wtf8String::from("intrinsics");
        prelude.insert(intr_key.clone(), RuntimeValue::Intrinsics(intrinsics_id));
        prelude_scope.insert(
            intr_key,
            BindingInfo {
                kind: BindingKind::Prelude,
            },
        );

        let stdout = OutputStreamHandle::new(
            stdout_id,
            "stdout",
            stdout_writer,
            stdout_is_tty,
            stdout_cols,
        );
        let stderr = OutputStreamHandle::new(
            stderr_id,
            "stderr",
            stderr_writer,
            stderr_is_tty,
            stderr_cols,
        );

        let args_val = Value::Array(FabricArray::from_values(
            args.into_iter().map(Value::string).collect(),
        ));
        let argv_val = Value::Array(FabricArray::from_values(
            argv.into_iter().map(Value::string).collect(),
        ));
        let mut env_map = BTreeMap::new();
        for (k, v) in env {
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
            prelude_scope,
            grants,
            grants_scope,
            top_level: HashMap::new(),
            top_level_scope: HashMap::new(),
            next_iota_id: 200,
        }
    }

    /// Creates a new session using the provided `stdout` and `stderr` sinks
    /// with empty `args`, `argv`, and `env`.
    pub fn with_streams(
        stdout_writer: Box<dyn Write + Send>,
        stdout_is_tty: bool,
        stdout_cols: Option<usize>,
        stderr_writer: Box<dyn Write + Send>,
        stderr_is_tty: bool,
        stderr_cols: Option<usize>,
    ) -> Self {
        Self::with_grants(
            stdout_writer,
            stdout_is_tty,
            stdout_cols,
            stderr_writer,
            stderr_is_tty,
            stderr_cols,
            Vec::new(),
            Vec::new(),
            BTreeMap::new(),
        )
    }

    /// Creates a new session wired to the process's real `stdout` and `stderr`.
    pub fn stdio(
        stdout_is_tty: bool,
        stdout_cols: Option<usize>,
        stderr_is_tty: bool,
        stderr_cols: Option<usize>,
        args: Vec<String>,
        argv: Vec<String>,
        env: BTreeMap<String, String>,
    ) -> Self {
        Self::with_grants(
            Box::new(std::io::stdout()),
            stdout_is_tty,
            stdout_cols,
            Box::new(std::io::stderr()),
            stderr_is_tty,
            stderr_cols,
            args,
            argv,
            env,
        )
    }

    /// Parses, statically checks, and evaluates `source` in `mode`, returning
    /// the program's result (`None` for `void` or a block without `=>`).
    ///
    /// In [`ParseMode::Repl`], top-level `const`/`let` declarations persist in
    /// this [`Session`] across calls; in [`ParseMode::Program`] and
    /// [`ParseMode::Eval`], the run executes in a fresh top-level scope.
    pub fn eval(
        &mut self,
        source: &str,
        path: Option<&str>,
        mode: ParseMode,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        let program = parse_program(source, path, mode)?;
        let empty = HashMap::new();
        let top_scope = if mode == ParseMode::Repl {
            &self.top_level_scope
        } else {
            &empty
        };
        check_program(
            &program,
            source,
            path,
            mode,
            &self.prelude_scope,
            &self.grants_scope,
            top_scope,
        )?;
        self.run_ast(&program, mode == ParseMode::Repl)
    }

    fn run_ast(
        &mut self,
        program: &Program,
        persist_top_level: bool,
    ) -> Result<Option<RuntimeValue>, EvalError> {
        let mut ctx = EvalCtx {
            session: self,
            scopes: if persist_top_level {
                Vec::new()
            } else {
                vec![HashMap::new()]
            },
            depth: 0,
        };
        if program.is_single_expr {
            if let Some(Statement::Expr(expr)) = program.statements.first() {
                return Ok(ctx.eval_expr(expr)?);
            }
            return Ok(None);
        }
        for stmt in &program.statements {
            ctx.eval_statement(stmt)?;
        }
        if let Some(res) = &program.result {
            let v = ctx.eval_expr(&res.expr)?;
            if v.is_none() && !res.optional {
                return Err(EvalError::Runtime(
                    RuntimeError::new(Problem::VoidUsed {
                        use_desc: Wtf8String::from("the result of this block"),
                    })
                    .with_span(res.expr.span().clone()),
                ));
            }
            return Ok(v);
        }
        Ok(None)
    }
}

struct EvalCtx<'a> {
    session: &'a mut Session,
    scopes: Vec<HashMap<Wtf8String, BindingSlot>>,
    depth: usize,
}

impl EvalCtx<'_> {
    fn enter_depth(&mut self) -> Result<(), RuntimeError> {
        self.depth += 1;
        if self.depth > MAX_EVAL_DEPTH {
            return Err(RuntimeError::new(Problem::EngineFailure {
                kind: Wtf8String::from("stackOverflow"),
                message: None,
            })
            .ending_run());
        }
        Ok(())
    }

    fn leave_depth(&mut self) {
        self.depth = self.depth.saturating_sub(1);
    }

    fn lookup(&self, name: &Wtf8String) -> Option<Option<RuntimeValue>> {
        for scope in self.scopes.iter().rev() {
            if let Some(slot) = scope.get(name) {
                return Some(slot.value.clone());
            }
        }
        if let Some(slot) = self.session.top_level.get(name) {
            return Some(slot.value.clone());
        }
        if let Some(val) = self.session.prelude.get(name) {
            return Some(Some(val.clone()));
        }
        self.session.grants.get(name).cloned().map(Some)
    }

    fn assign_var(
        &mut self,
        name: &Wtf8String,
        value: Option<RuntimeValue>,
        span: &Span,
    ) -> Result<(), RuntimeError> {
        for scope in self.scopes.iter_mut().rev() {
            if let Some(slot) = scope.get_mut(name) {
                if matches!(slot.kind, BindingKind::Let { .. }) {
                    slot.value = value;
                    return Ok(());
                }
                return Err(RuntimeError::new(Problem::NotAVariable {
                    reference: name.clone(),
                })
                .with_span(span.clone()));
            }
        }
        if let Some(slot) = self.session.top_level.get_mut(name) {
            if matches!(slot.kind, BindingKind::Let { .. }) {
                slot.value = value;
                return Ok(());
            }
            return Err(RuntimeError::new(Problem::NotAVariable {
                reference: name.clone(),
            })
            .with_span(span.clone()));
        }
        Err(RuntimeError::new(Problem::UnboundVariable {
            reference: name.clone(),
        })
        .with_span(span.clone()))
    }

    fn bind_in_current_scope(&mut self, name: Wtf8String, slot: BindingSlot) {
        if let Some(scope) = self.scopes.last_mut() {
            scope.insert(name, slot);
        } else {
            self.session
                .top_level_scope
                .insert(name.clone(), BindingInfo { kind: slot.kind });
            self.session.top_level.insert(name, slot);
        }
    }

    fn eval_statement(&mut self, stmt: &Statement) -> Result<(), RuntimeError> {
        match stmt {
            Statement::Const {
                name,
                optional,
                value,
                ..
            } => {
                let val = self.eval_expr(value)?;
                if val.is_none() && !optional {
                    return Err(RuntimeError::new(Problem::VoidUsed {
                        use_desc: Wtf8String::from("the value of a `const`"),
                    })
                    .with_span(value.span().clone()));
                }
                self.bind_in_current_scope(
                    name.clone(),
                    BindingSlot {
                        kind: BindingKind::Const,
                        value: val,
                    },
                );
                Ok(())
            }
            Statement::Let {
                name,
                optional,
                value,
                ..
            } => {
                let val = match value {
                    Some(expr) => {
                        let v = self.eval_expr(expr)?;
                        if v.is_none() && !optional {
                            return Err(RuntimeError::new(Problem::VoidUsed {
                                use_desc: Wtf8String::from("the value of a `let`"),
                            })
                            .with_span(expr.span().clone()));
                        }
                        v
                    }
                    None => None,
                };
                self.bind_in_current_scope(
                    name.clone(),
                    BindingSlot {
                        kind: BindingKind::Let {
                            optional: *optional,
                        },
                        value: val,
                    },
                );
                Ok(())
            }
            Statement::Assign {
                name,
                name_span,
                optional_span,
                op,
                value,
                span,
            } => {
                if let Some(compound) = op {
                    let cur = match self.lookup(name) {
                        Some(Some(v)) => v,
                        Some(None) => {
                            return Err(RuntimeError::new(Problem::VoidUsed {
                                use_desc: Wtf8String::from("a method argument"),
                            })
                            .with_span(name_span.clone()));
                        }
                        None => {
                            return Err(RuntimeError::new(Problem::UnboundVariable {
                                reference: name.clone(),
                            })
                            .with_span(name_span.clone()));
                        }
                    };
                    let rhs = self.eval_required(value, "a method argument")?;
                    let res = eval_binary(compound.to_binary_op(), &cur, &rhs)
                        .map_err(|e| e.with_span(span.clone()))?;
                    let new_val = res.ok_or_else(|| {
                        RuntimeError::new(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the value of an assignment"),
                        })
                        .with_span(span.clone())
                    })?;
                    self.assign_var(name, Some(new_val), name_span)?;
                } else {
                    let v = self.eval_expr(value)?;
                    if v.is_none() && optional_span.is_none() {
                        return Err(RuntimeError::new(Problem::VoidUsed {
                            use_desc: Wtf8String::from("the value of an assignment"),
                        })
                        .with_span(value.span().clone()));
                    }
                    self.assign_var(name, v, name_span)?;
                }
                Ok(())
            }
            Statement::Expr(expr) => {
                let _ = self.eval_expr(expr)?;
                Ok(())
            }
        }
    }

    fn eval_required(&mut self, expr: &Expr, use_desc: &str) -> Result<RuntimeValue, RuntimeError> {
        self.eval_required_at(expr, use_desc, expr.span())
    }

    fn eval_required_at(
        &mut self,
        expr: &Expr,
        use_desc: &str,
        err_span: &Span,
    ) -> Result<RuntimeValue, RuntimeError> {
        match self.eval_expr(expr)? {
            Some(v) => Ok(v),
            None => Err(RuntimeError::new(Problem::VoidUsed {
                use_desc: Wtf8String::from(use_desc),
            })
            .with_span(err_span.clone())),
        }
    }

    fn eval_expr(&mut self, expr: &Expr) -> Result<Option<RuntimeValue>, RuntimeError> {
        self.enter_depth()?;
        let res = self.eval_expr_inner(expr);
        self.leave_depth();
        res
    }

    fn eval_expr_inner(&mut self, expr: &Expr) -> Result<Option<RuntimeValue>, RuntimeError> {
        match expr {
            Expr::Literal { value, .. } => Ok(Some(RuntimeValue::Data(value.clone()))),
            Expr::Void { .. } => Ok(None),
            Expr::Var { name, span } => match self.lookup(name) {
                Some(val) => Ok(val),
                None => Err(RuntimeError::new(Problem::UnboundVariable {
                    reference: name.clone(),
                })
                .with_span(span.clone())),
            },
            Expr::Array { items, span } => self.eval_array(items, span),
            Expr::Record { entries, .. } => self.eval_record(entries),
            Expr::Pickle { tag, payload, span } => self.eval_pickle(tag, payload, span),
            Expr::Unary { op, operand, span } => {
                let v = self.eval_required_at(operand, "the receiver of a method call", span)?;
                eval_unary(*op, &v)
                    .map(Some)
                    .map_err(|e| e.with_span(span.clone()))
            }
            Expr::Binary {
                op: BinaryOp::And,
                left,
                right,
                ..
            } => {
                let lv = self.eval_bool_part(left, "if test", "an if test")?;
                if !lv {
                    return Ok(Some(RuntimeValue::Data(Value::Boolean(false))));
                }
                let rv = self.eval_bool_part(right, "if test", "an if test")?;
                Ok(Some(RuntimeValue::Data(Value::Boolean(rv))))
            }
            Expr::Binary {
                op: BinaryOp::Or,
                left,
                right,
                ..
            } => {
                let lv = self.eval_bool_part(left, "if test", "an if test")?;
                if lv {
                    return Ok(Some(RuntimeValue::Data(Value::Boolean(true))));
                }
                let rv = self.eval_bool_part(right, "if test", "an if test")?;
                Ok(Some(RuntimeValue::Data(Value::Boolean(rv))))
            }
            Expr::Binary {
                op,
                left,
                right,
                span,
            } => {
                let lv = self.eval_required(left, "a method argument")?;
                let rv = self.eval_required(right, "a method argument")?;
                eval_binary(*op, &lv, &rv).map_err(|e| e.with_span(span.clone()))
            }
            Expr::Get {
                target, name, span, ..
            } => {
                let recv = self.eval_required_at(target, "the receiver of a getter call", span)?;
                eval_getter(&recv, name).map_err(|e| e.with_span(span.clone()))
            }
            Expr::MethodCall {
                target,
                name,
                args,
                span,
                ..
            } => {
                let recv = self.eval_required_at(target, "the receiver of a method call", span)?;
                let evaluated_args = self.eval_args(args, "a method argument")?;
                eval_method_call(&recv, name, &evaluated_args, &mut self.session.next_iota_id)
                    .map_err(|e| e.with_span(span.clone()))
            }
            Expr::Index { target, key, span } => {
                let recv = self.eval_required_at(target, "the receiver of a bracket form", span)?;
                let kv = self.eval_required(key, "a bracket key")?;
                eval_index(&recv, &kv).map_err(|e| e.with_span(span.clone()))
            }
            Expr::Call { target, args, span } => {
                let callee = self.eval_required_at(target, "the receiver of a call", span)?;
                let _evaluated_args = self.eval_args(args, "a call argument")?;
                Err(RuntimeError::new(Problem::NotCallable {
                    class_name: Wtf8String::from(callee.class_name()),
                })
                .with_span(span.clone()))
            }
            Expr::Block {
                statements, result, ..
            } => {
                self.scopes.push(HashMap::new());
                let out = (|| {
                    for stmt in statements {
                        self.eval_statement(stmt)?;
                    }
                    if let Some(res) = result {
                        let v = self.eval_expr(&res.expr)?;
                        if v.is_none() && !res.optional {
                            return Err(RuntimeError::new(Problem::VoidUsed {
                                use_desc: Wtf8String::from("the result of this block"),
                            })
                            .with_span(res.expr.span().clone()));
                        }
                        Ok(v)
                    } else {
                        Ok(None)
                    }
                })();
                self.scopes.pop();
                out
            }
            Expr::If {
                test,
                then_branch,
                else_branch,
                ..
            } => {
                let cond = self.eval_bool_part(test, "if test", "an if test")?;
                if cond {
                    self.eval_expr(then_branch)
                } else if let Some(eb) = else_branch {
                    self.eval_expr(eb)
                } else {
                    Ok(None)
                }
            }
        }
    }

    fn eval_bool_part(
        &mut self,
        expr: &Expr,
        part: &'static str,
        use_desc: &'static str,
    ) -> Result<bool, RuntimeError> {
        let v = self.eval_required(expr, use_desc)?;
        match v {
            RuntimeValue::Data(Value::Boolean(b)) => Ok(b),
            other => Err(RuntimeError::new(Problem::PartWrongClass {
                part: Wtf8String::from(part),
                expected: vec![Wtf8String::from("Boolean")],
                class_name: Wtf8String::from(other.class_name()),
            })
            .with_span(expr.span().clone())),
        }
    }

    fn eval_args(
        &mut self,
        args: &[CallArg],
        arg_use: &str,
    ) -> Result<Vec<RuntimeValue>, RuntimeError> {
        let mut out = Vec::with_capacity(args.len());
        for arg in args {
            match arg {
                CallArg::Positional(e) => {
                    out.push(self.eval_required(e, arg_use)?);
                }
                CallArg::OptionalPositional(e) => {
                    if let Some(v) = self.eval_expr(e)? {
                        out.push(v);
                    }
                }
            }
        }
        Ok(out)
    }

    #[inline(never)]
    fn eval_array(
        &mut self,
        items: &[ArrayItem],
        span: &Span,
    ) -> Result<Option<RuntimeValue>, RuntimeError> {
        let mut builder = RuntimeArrayBuilder::new();
        for item in items {
            match item {
                ArrayItem::Element(e) => {
                    let v = self.eval_required(e, "a method argument")?;
                    builder.push(v).map_err(|err| err.with_span(span.clone()))?;
                }
                ArrayItem::OptionalElement(e) => {
                    if let Some(v) = self.eval_expr(e)? {
                        builder.push(v).map_err(|err| err.with_span(span.clone()))?;
                    }
                }
                ArrayItem::Hole { count, span: hspan } => {
                    let n = match count {
                        None => 1usize,
                        Some(ce) => {
                            let cv = self.eval_required(ce, "a method argument")?;
                            match cv {
                                RuntimeValue::Data(Value::Int(k)) => {
                                    if k.sign() == Sign::Minus {
                                        return Err(RuntimeError::new(Problem::ArgNegative {
                                            callee: Wtf8String::from("method"),
                                            name: Wtf8String::from("emptyArray"),
                                            index: BigInt::from(1),
                                            value: k.into_bigint(),
                                        })
                                        .with_span(ce.span().clone()));
                                    }
                                    usize::try_from(k.as_bigint()).map_err(|_| {
                                        RuntimeError::array_too_long().with_span(hspan.clone())
                                    })?
                                }
                                other => {
                                    return Err(RuntimeError::new(Problem::ArgWrongClass {
                                        callee: Wtf8String::from("method"),
                                        name: Wtf8String::from("emptyArray"),
                                        index: BigInt::from(1),
                                        expected: vec![Wtf8String::from("Int")],
                                        class_name: Wtf8String::from(other.class_name()),
                                    })
                                    .with_span(ce.span().clone()));
                                }
                            }
                        }
                    };
                    builder
                        .push_holes(n)
                        .map_err(|err| err.with_span(hspan.clone()))?;
                }
            }
        }
        Ok(Some(
            builder.finish().map_err(|e| e.with_span(span.clone()))?,
        ))
    }

    #[inline(never)]
    fn eval_record(
        &mut self,
        entries: &[flan_ast::RecordEntry],
    ) -> Result<Option<RuntimeValue>, RuntimeError> {
        let mut map = BTreeMap::new();
        for entry in entries {
            let (key, key_span) = match &entry.key {
                RecordKey::Static(k, sp) => (k.clone(), sp.clone()),
                RecordKey::Computed(ke) => {
                    let kv = self.eval_required(ke, "a method argument")?;
                    match kv {
                        RuntimeValue::Data(Value::Symbol(s)) => (s.into_wtf8(), ke.span().clone()),
                        RuntimeValue::Data(Value::String(s)) => (s, ke.span().clone()),
                        other => {
                            return Err(RuntimeError::new(Problem::RecordKeyWrongClass {
                                class_name: Wtf8String::from(other.class_name()),
                            })
                            .with_span(ke.span().clone()));
                        }
                    }
                }
            };
            if key.code_point_len() > flan_data_model::MAX_SYMBOL_LENGTH {
                return Err(RuntimeError::symbol_too_long().with_span(key_span));
            }
            match &entry.value {
                RecordValue::Expr(ve) => {
                    let v = self.eval_required(ve, "a method argument")?;
                    map.insert(key, v);
                }
                RecordValue::Optional(ve) => {
                    if let Some(v) = self.eval_expr(ve)? {
                        map.insert(key, v);
                    }
                }
                RecordValue::Delete(_) => {
                    map.remove(&key);
                }
            }
        }
        Ok(Some(RuntimeValue::from_record_map(map)?))
    }

    #[inline(never)]
    fn eval_pickle(
        &mut self,
        tag: &PickleTag,
        payload: &Expr,
        span: &Span,
    ) -> Result<Option<RuntimeValue>, RuntimeError> {
        let tag_sym = match tag {
            PickleTag::Static(t, _) => t.clone(),
            PickleTag::Computed(te) => {
                let tv = self.eval_required(te, "a method argument")?;
                match tv {
                    RuntimeValue::Data(Value::Symbol(s)) => s.into_wtf8(),
                    RuntimeValue::Data(Value::String(s)) => s,
                    other => {
                        return Err(RuntimeError::new(Problem::ArgWrongClass {
                            callee: Wtf8String::from("method"),
                            name: Wtf8String::from("pickle"),
                            index: BigInt::from(1),
                            expected: vec![Wtf8String::from("Symbol"), Wtf8String::from("String")],
                            class_name: Wtf8String::from(other.class_name()),
                        })
                        .with_span(te.span().clone()));
                    }
                }
            }
        };
        let pv = self.eval_required(payload, "a method argument")?;
        RuntimeValue::from_pickle(tag_sym, pv)
            .map(Some)
            .map_err(|e| e.with_span(span.clone()))
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::sync::{Arc, Mutex};

    use flan_fval1::Layout;
    use flan_parse::ParseMode;

    use super::Session;
    use crate::runtime_value::{stringify_runtime_debug, stringify_runtime_fval1};

    #[derive(Clone, Default)]
    struct SharedBuf(Arc<Mutex<Vec<u8>>>);

    impl Write for SharedBuf {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn make_session() -> (Session, SharedBuf, SharedBuf) {
        let out = SharedBuf::default();
        let err = SharedBuf::default();
        let sess = Session::with_streams(
            Box::new(out.clone()),
            false,
            None,
            Box::new(err.clone()),
            false,
            None,
        );
        (sess, out, err)
    }

    fn eval_compact(sess: &mut Session, src: &str) -> Option<String> {
        sess.eval(src, Some("test"), ParseMode::Eval)
            .unwrap()
            .map(|v| stringify_runtime_fval1(&v, Layout::Compact, false).unwrap())
    }

    fn repl_compact(sess: &mut Session, src: &str) -> Option<String> {
        sess.eval(src, Some("entry1"), ParseMode::Repl)
            .unwrap()
            .map(|v| stringify_runtime_fval1(&v, Layout::Compact, false).unwrap())
    }

    #[test]
    fn evaluates_arithmetic_comparisons_and_booleans() {
        let (mut sess, _, _) = make_session();
        assert_eq!(eval_compact(&mut sess, "1 + 2 * 3").as_deref(), Some("7"));
        assert_eq!(eval_compact(&mut sess, "(1 + 2) * 3").as_deref(), Some("9"));
        assert_eq!(
            eval_compact(&mut sess, "2 ** 3 ** 2").as_deref(),
            Some("512")
        );
        assert_eq!(
            eval_compact(&mut sess, "[-7 / 2, -7 % 2]").as_deref(),
            Some("[-3,-1]")
        );
        assert_eq!(eval_compact(&mut sess, "1.5 + 2.5").as_deref(), Some("4.0"));
        assert_eq!(
            eval_compact(
                &mut sess,
                "[1 :==: 1.0, 1.0 :<: 1, nan :==: nan, nan == nan]"
            )
            .as_deref(),
            Some("[false,true,true,false]")
        );
        assert_eq!(
            eval_compact(&mut sess, "[-0.0 :==: 0.0, -0.0 == 0.0]").as_deref(),
            Some("[false,true]")
        );
        assert_eq!(
            eval_compact(
                &mut sess,
                "[false && ((1 / 0) == 1), true || ((1 / 0) == 1)]"
            )
            .as_deref(),
            Some("[false,true]")
        );

        let err = sess.eval("1 / 0", Some("p"), ParseMode::Eval).unwrap_err();
        assert_eq!(
            err.format_with_source(Some("1 / 0"), Some("p")),
            "p:1:1-5: Division by zero."
        );

        let err = sess
            .eval("1 == 1.0", Some("p"), ParseMode::Eval)
            .unwrap_err();
        assert_eq!(
            err.format_with_source(Some("1 == 1.0"), Some("p")),
            "p:1:1-8: Cannot compare a value of class `Int` with one of class `Float`."
        );

        let err = sess
            .eval("2 ** 1000000000", Some("p"), ParseMode::Eval)
            .unwrap_err();
        assert!(err.ends_run());
        assert!(err.to_string().contains("more than 524288 bits"));
    }

    #[test]
    fn evaluates_declarations_blocks_if_and_persistent_repl_session() {
        let (mut sess, _, _) = make_session();
        // Persistent REPL entries.
        assert_eq!(repl_compact(&mut sess, "const x = 10"), None);
        assert_eq!(
            repl_compact(&mut sess, "let y = x + 5; y").as_deref(),
            Some("15")
        );
        assert_eq!(repl_compact(&mut sess, "y *= 2; y").as_deref(), Some("30"));
        assert_eq!(
            repl_compact(
                &mut sess,
                "const r = if (y > 20) { const z = y - 10; => z } else { => 0 }; r"
            )
            .as_deref(),
            Some("20")
        );

        // Eval mode: single expression vs block with/without `=>`.
        assert_eq!(eval_compact(&mut sess, "1; 2"), None);
        assert_eq!(eval_compact(&mut sess, "1; => 2").as_deref(), Some("2"));
        assert_eq!(eval_compact(&mut sess, "{ => ?([1][5]) }"), None);

        // Non-optional block result rejects `void` with exact JS wording.
        let err = sess
            .eval("{ => [1][5] }", Some("p"), ParseMode::Eval)
            .unwrap_err();
        assert_eq!(
            err.format_with_source(Some("{ => [1][5] }"), Some("p")),
            "p:1:6-11: Cannot use an expression which produces `void` as the result of this block."
        );
    }

    #[test]
    fn evaluates_methods_indexing_sparse_arrays_prelude_and_stdout() {
        let (mut sess, out, _) = make_session();
        assert_eq!(
            eval_compact(
                &mut sess,
                "const a = [10, hole, 30]; => [a.length, a.size, a[0], a[2], a.keys(), a.append(40), a.concat([50])]"
            )
            .as_deref(),
            Some("[3,2,10,30,[0,2],[10,hole,30,40],[10,hole,30,50]]")
        );
        // Sparse large hole run in O(1) memory.
        assert_eq!(
            eval_compact(
                &mut sess,
                "const big = intrinsics.emptyArray(1_000_000_000); => [big.length, big.size]"
            )
            .as_deref(),
            Some("[1000000000,0]")
        );
        assert_eq!(
            eval_compact(
                &mut sess,
                "const rec = { b: 2, a: 1 }; => [rec.size, rec[@a], rec[\"b\"], rec.keys(), rec.with(@c, 3), rec.without(@a)]"
            )
            .as_deref(),
            Some("[2,1,2,[@a,@b],{a:1,b:2,c:3},{b:2}]")
        );
        assert_eq!(
            eval_compact(
                &mut sess,
                "[\"a😀b\".length, \"a😀b\".size, \"a😀b\"[1], \"ab\".keys()]"
            )
            .as_deref(),
            Some("[3,3,\"😀\",[0,1]]")
        );
        assert_eq!(
            eval_compact(&mut sess, "stdout.printStr(\"hello\\n\")"),
            None
        );
        assert_eq!(
            String::from_utf8(out.0.lock().unwrap().clone()).unwrap(),
            "hello\n"
        );

        let v0 = sess
            .eval("stdout", Some("p"), ParseMode::Eval)
            .unwrap()
            .unwrap();
        let v1 = sess
            .eval("Int", Some("p"), ParseMode::Eval)
            .unwrap()
            .unwrap();
        let v2 = sess
            .eval("{ s: stdout }", Some("p"), ParseMode::Eval)
            .unwrap()
            .unwrap();
        assert_eq!(
            stringify_runtime_debug(&v0, Layout::Indented).unwrap(),
            "#OutputStream(stdout)"
        );
        assert_eq!(
            stringify_runtime_debug(&v1, Layout::Indented).unwrap(),
            "#Class(Int)"
        );
        assert_eq!(
            stringify_runtime_debug(&v2, Layout::Indented).unwrap(),
            "{\n  s: #OutputStream(stdout)\n}"
        );
        assert_eq!(
            eval_compact(&mut sess, "stdout.class.name").as_deref(),
            Some("@OutputStream")
        );
        assert_eq!(
            eval_compact(&mut sess, "Int.superclass.name").as_deref(),
            Some("@Value")
        );
        assert_eq!(
            eval_compact(&mut sess, "stdout.iota.name").as_deref(),
            Some("\"stdout\"")
        );
    }

    #[test]
    fn enforces_explicit_eval_depth_and_not_supported_errors() {
        let (mut sess, _, _) = make_session();
        let nested_64 = format!("{}1{}", "{ => ".repeat(64), " }".repeat(64));
        assert_eq!(eval_compact(&mut sess, &nested_64).as_deref(), Some("1"));

        let too_deep = format!("{}1{}", "{ => ".repeat(140), " }".repeat(140));
        let err = sess
            .eval(&too_deep, Some("p"), ParseMode::Eval)
            .unwrap_err();
        assert!(err.ends_run());

        let err = sess
            .eval("while (false) {}", Some("p"), ParseMode::Eval)
            .unwrap_err();
        assert!(err.to_string().contains("not supported yet"));
    }
}
