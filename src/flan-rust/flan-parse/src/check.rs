//! Iterative post-parse AST checks for Flan, based on the JS reference's
//! `IgnoredResults`, `OwnDeclarationUses`, `UnusedBindings`, and
//! `Translator`'s unbound-variable and immutable-guard (`MutableGuard`) checks.

use std::collections::{HashMap, HashSet};

use flan_ast::{
    ArrayIndexedValue, ArrayItem, CallArg, ClassDef, Expr, FnDef, GuardRef, KeywordArgValue,
    MessageName, PickleTag, Program, RecordEntry, RecordKey, RecordValue, ResultGuard, Statement,
};
use flan_data_model::{Problem, RuntimeError};
use flan_fval1::{SyntaxError, SyntaxLocation};
use flan_util::{Span, Wtf8Buf, Wtf8String, is_identifier, position_of};

use crate::class_checks::check_classes;
use crate::parser::{ParseError, ParseMode, reference_text_of};

/// Kind of binding in a lexical scope.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BindingKind {
    /// Universal prelude import or `intrinsics` (top-level; cannot be
    /// redeclared at top level or assigned).
    Prelude,
    /// Top-level user `import` binding (immutable; cannot be redeclared at top
    /// level or assigned).
    Import,
    /// Namespace import (`import ns from ...` or command-line prelude
    /// namespaces `base`, `dataFormats`, `errors`, `implementation`, `tty`).
    Namespace,
    /// Host grant (such as `stdout`, `stderr`, `args`, `argv`, `env`, or
    /// automatic REPL `_`; bound outside the program so it may be read free or
    /// shadowed, never assigned).
    Grant,
    /// Immutable `const` declaration.
    Const,
    /// Mutable `let` variable (with whether `?` allows `void`).
    Let {
        /// Whether declared with `?`.
        optional: bool,
    },
    /// Function statement binding (immutable, mutually recursive within a run).
    Function,
    /// Class statement binding (immutable, mutually recursive within a run).
    Class,
}

/// Metadata for a single binding in scope.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct BindingInfo {
    /// Whether the binding is prelude, namespace, grant, `const`, `let`, or
    /// `function`.
    pub kind: BindingKind,
}

/// Snapshot of known outer bindings (prelude, grants, or persistent REPL
/// session bindings).
pub type ScopeBindings = HashMap<Wtf8String, BindingInfo>;

/// Grants that `flan` provides in JS but are not implemented yet.
const UNSUPPORTED_GRANTS: &[&str] = &["vats"];

/// Runs Flan's post-parse static checks on `program` in the JS reference's
/// order:
/// 1. `LoopBreaks`: every unnamed `break` / `continue` refers to a loop inside
///    its own function.
/// 2. `IgnoredResults`: no `=>` result or `break` with a value in a block,
///    `if`, `try`, `finally`, or `while` whose value is discarded.
/// 3. `ClassChecks`: class declarations, instance variables, constructor
///    definite assignment, methods/getters/operators, and member guards.
/// 4. `OwnDeclarationUses`: no reference or assignment to a name inside its
///    own `const`/`let` guard or initializer (including through nested blocks
///    and functions).
/// 5. `UnusedBindings`: every local `const`, `let`, `fn` statement, `class`
///    statement, class member, declared argument, and `catch` binding is read
///    unless marked `unused`, and `unused`-marked bindings are not read
///    (top-level REPL bindings without `unused` and top-level `fn main` are
///    exempt).
/// 6. Unbound-variable and immutable-guard (`MutableGuard`) check against
///    `prelude`, `grants`, and `top_level`.
pub fn check_program(
    program: &Program,
    source: &str,
    path: Option<&str>,
    mode: ParseMode,
    prelude: &ScopeBindings,
    grants: &ScopeBindings,
    top_level: &ScopeBindings,
) -> Result<(), ParseError> {
    check_syntax_only(program, source, path, mode)?;
    check_unbound_variables(program, prelude, grants, top_level)?;
    Ok(())
}

/// Runs Flan's parse-time static checks (steps 1-5 of [`check_program`]:
/// `LoopBreaks`, `IgnoredResults`, `ClassChecks`, `OwnDeclarationUses`, and
/// `UnusedBindings`) without checking for unbound variables or mutable guards.
///
/// Mirrors JS `FlanParser.#rooted`, used by `--debug-ast` and `flanCode`.
pub fn check_syntax_only(
    program: &Program,
    source: &str,
    path: Option<&str>,
    mode: ParseMode,
) -> Result<(), ParseError> {
    check_loop_breaks(program, source, path)?;
    check_ignored_results(program, source, path, mode)?;
    check_classes(program, source, path)?;
    check_own_declaration_uses(program, source, path)?;
    check_unused_bindings(program, source, path, mode)?;
    Ok(())
}

/// Runs [`check_syntax_only`] and shifts any syntax error's line and column by
/// `origin` (for text parsed from a stream after earlier reads).
pub fn check_syntax_only_with_origin(
    program: &Program,
    source: &str,
    path: Option<&str>,
    mode: ParseMode,
    origin: flan_fval1::StreamOrigin,
) -> Result<(), ParseError> {
    match check_syntax_only(program, source, path, mode) {
        Ok(()) => Ok(()),
        Err(ParseError::Syntax(mut syn)) => {
            if let (Some(line), Some(col)) = (syn.location.line, syn.location.column) {
                if origin.after_cr && source.starts_with('\n') {
                    if line == 1 {
                        syn.location.line = Some(origin.line);
                        syn.location.column = Some(origin.column);
                    } else if line == 2 {
                        syn.location.line = Some(origin.line);
                        syn.location.column = Some(origin.column + col - 1);
                    } else {
                        syn.location.line = Some(origin.line + line - 2);
                    }
                } else if line == 1 {
                    syn.location.line = Some(origin.line);
                    syn.location.column = Some(origin.column + col - 1);
                } else {
                    syn.location.line = Some(origin.line + line - 1);
                }
            }
            Err(ParseError::Syntax(syn))
        }
        Err(other) => Err(other),
    }
}

#[cold]
fn syn_err_at(source: &str, path: Option<&str>, span: &Span, msg: impl Into<String>) -> ParseError {
    let offset = span.start.unwrap_or(0);
    let pos = position_of(source, offset);
    let loc = SyntaxLocation {
        path: path.map(str::to_string),
        line: Some(pos.line),
        column: Some(pos.column),
    };
    ParseError::Syntax(Box::new(SyntaxError::new(msg, loc)))
}

fn guard_ref_of(rg: &ResultGuard) -> Option<&GuardRef> {
    match rg {
        ResultGuard::Guard(g) | ResultGuard::Optional { guard: g, .. } => Some(g),
        ResultGuard::Void(_) => None,
    }
}

/// Splits a statement slice into slices where consecutive `Statement::Fn` items
/// are grouped together so each run is declared mutually recursively before its
/// bodies are checked.
fn push_stmts_with_fn_runs<'a, T>(
    stmts: &'a [Statement],
    stack: &mut Vec<T>,
    push_stmt: impl Fn(&'a Statement) -> T,
    push_fn_run: impl Fn(&'a [Statement]) -> T,
) {
    let mut ranges: Vec<(usize, usize, bool)> = Vec::new();
    let mut i = 0;
    while i < stmts.len() {
        if matches!(stmts[i], Statement::Fn(_) | Statement::Class(_)) {
            let start = i;
            while i < stmts.len() && matches!(stmts[i], Statement::Fn(_) | Statement::Class(_)) {
                i += 1;
            }
            ranges.push((start, i, true));
        } else {
            ranges.push((i, i + 1, false));
            i += 1;
        }
    }
    for (start, end, is_fn_run) in ranges.into_iter().rev() {
        if is_fn_run {
            stack.push(push_fn_run(&stmts[start..end]));
        } else {
            stack.push(push_stmt(&stmts[start]));
        }
    }
}

// ---------------------------------------------------------------------------
// 0. LoopBreaks (iterative)
// ---------------------------------------------------------------------------

fn is_loop_breaker_name(name: &Wtf8String) -> bool {
    matches!(name.as_str(), Some("break break" | "break continue"))
}

fn breaker_name_wtf8(plain: &Wtf8String) -> Wtf8String {
    let mut buf = Wtf8Buf::new();
    buf.push_str("break ");
    buf.push_wtf8(plain);
    buf.into_string()
}

enum LoopBreakWork<'a> {
    Stmt(&'a Statement),
    FnRun(&'a [Statement]),
    FnDef(&'a FnDef),
    ClassDef(&'a ClassDef),
    Expr(&'a Expr),
    Declare(Wtf8String),
    PushScope,
    PopScope,
    EnterFn,
    LeaveFn(usize, bool),
}

/// Undo-log lexical scope stack with O(1) push, O(1) lookup, and O(decls) pop.
struct UndoScopeMap<V> {
    depth: usize,
    stacks: HashMap<Wtf8String, Vec<(usize, V)>>,
    undo: Vec<Wtf8String>,
    marks: Vec<usize>,
}

impl<V: Copy> UndoScopeMap<V> {
    fn new() -> Self {
        Self {
            depth: 0,
            stacks: HashMap::new(),
            undo: Vec::new(),
            marks: Vec::new(),
        }
    }

    #[inline]
    fn push_scope(&mut self) {
        self.marks.push(self.undo.len());
        self.depth += 1;
    }

    fn pop_scope(&mut self) {
        let mark = self.marks.pop().expect("balanced scope stack");
        while self.undo.len() > mark {
            let name = self.undo.pop().expect("undo length > mark");
            if let Some(stack) = self.stacks.get_mut(&name) {
                stack.pop();
                if stack.is_empty() {
                    self.stacks.remove(&name);
                }
            }
        }
        self.depth -= 1;
    }

    #[inline]
    fn insert(&mut self, name: Wtf8String, val: V) {
        let depth = self.depth;
        if let Some(stack) = self.stacks.get_mut(&name)
            && let Some(last) = stack.last_mut()
            && last.0 == depth
        {
            last.1 = val;
            return;
        }
        self.stacks
            .entry(name.clone())
            .or_default()
            .push((depth, val));
        self.undo.push(name);
    }

    #[inline]
    fn get(&self, name: &Wtf8String) -> Option<V> {
        self.stacks
            .get(name)
            .and_then(|s| s.last())
            .map(|&(_, v)| v)
    }

    #[inline]
    fn get_with_depth(&self, name: &Wtf8String) -> Option<(usize, V)> {
        self.stacks.get(name).and_then(|s| s.last().copied())
    }

    /// Looks up `name`, optionally skipping any entry declared in the innermost
    /// scope (used for class member guards resolving in the enclosing class scope).
    #[inline]
    fn get_skip_innermost(&self, name: &Wtf8String, skip_innermost: bool) -> Option<V> {
        let stack = self.stacks.get(name)?;
        if skip_innermost && self.depth > 1 {
            for &(d, v) in stack.iter().rev() {
                if d < self.depth {
                    return Some(v);
                }
            }
            None
        } else {
            stack.last().map(|&(_, v)| v)
        }
    }
}

fn check_loop_breaks(
    program: &Program,
    source: &str,
    path: Option<&str>,
) -> Result<(), ParseError> {
    let mut scopes: UndoScopeMap<()> = UndoScopeMap::new();
    scopes.push_scope();
    let mut fn_boundary: usize = 1;
    let mut loop_outside = false;
    let mut stack: Vec<LoopBreakWork<'_>> = Vec::new();

    if let Some(res) = &program.result {
        stack.push(LoopBreakWork::Expr(&res.expr));
    }
    push_stmts_with_fn_runs(
        &program.statements,
        &mut stack,
        LoopBreakWork::Stmt,
        LoopBreakWork::FnRun,
    );

    let bb = Wtf8String::from("break break");
    let bc = Wtf8String::from("break continue");
    let loop_in_current_fn = |name: &Wtf8String, scopes: &UndoScopeMap<()>, boundary: usize| {
        scopes
            .get_with_depth(name)
            .is_some_and(|(d, _)| d >= boundary)
    };
    let any_loop_in_current_fn = |scopes: &UndoScopeMap<()>, boundary: usize| {
        loop_in_current_fn(&bb, scopes, boundary) || loop_in_current_fn(&bc, scopes, boundary)
    };
    let in_any_scope = |name: &Wtf8String, scopes: &UndoScopeMap<()>| scopes.get(name).is_some();

    let make_err = |ref_name: &Wtf8String,
                    span: &Span,
                    loop_outside: bool,
                    scopes: &UndoScopeMap<()>,
                    args: &[CallArg]|
     -> ParseError {
        let word = if ref_name.as_str() == Some("break break") {
            "break"
        } else {
            "continue"
        };
        if loop_outside {
            return syn_err_at(
                source,
                path,
                span,
                format!("Cannot use `{word}` here: no loop encloses it in this function."),
            );
        }
        let block_hint = if word == "break"
            && args.len() == 1
            && let CallArg::Positional { expr: val, .. } = &args[0]
            && let Expr::Var { name: vn, .. } = val.as_ref()
            && let Some(vs) = vn.as_str()
            && is_identifier(vs)
            && in_any_scope(&breaker_name_wtf8(vn), scopes)
        {
            format!("; to break the block `{vs}`, write `break {vs} <value>` or `break {vs}`")
        } else {
            String::new()
        };
        syn_err_at(
            source,
            path,
            span,
            format!("Cannot use `{word}` outside a loop{block_hint}."),
        )
    };

    while let Some(item) = stack.pop() {
        match item {
            LoopBreakWork::PushScope => scopes.push_scope(),
            LoopBreakWork::PopScope => scopes.pop_scope(),
            LoopBreakWork::Declare(name) => scopes.insert(name, ()),
            LoopBreakWork::EnterFn => {
                let here = any_loop_in_current_fn(&scopes, fn_boundary);
                loop_outside = loop_outside || here;
                scopes.push_scope();
                fn_boundary = scopes.depth;
            }
            LoopBreakWork::LeaveFn(prev_boundary, prev_outside) => {
                scopes.pop_scope();
                fn_boundary = prev_boundary;
                loop_outside = prev_outside;
            }
            LoopBreakWork::FnRun(run) => {
                for stmt in run {
                    let name = match stmt {
                        Statement::Fn(f) => f.name.as_ref(),
                        Statement::Class(c) => c.name.as_ref(),
                        _ => None,
                    };
                    if let Some(n) = name {
                        scopes.insert(n.clone(), ());
                    }
                }
                for stmt in run.iter().rev() {
                    match stmt {
                        Statement::Fn(f) => stack.push(LoopBreakWork::FnDef(f)),
                        Statement::Class(c) => stack.push(LoopBreakWork::ClassDef(c)),
                        _ => {}
                    }
                }
            }
            LoopBreakWork::ClassDef(cls) => {
                stack.push(LoopBreakWork::PopScope);
                for f in cls.static_funcs.iter().rev() {
                    stack.push(LoopBreakWork::FnDef(f));
                }
                for m in cls.static_methods.iter().rev() {
                    stack.push(LoopBreakWork::FnDef(m));
                }
                stack.push(LoopBreakWork::FnDef(&cls.static_constructor));
                for f in cls.instance_funcs.iter().rev() {
                    stack.push(LoopBreakWork::FnDef(f));
                }
                for m in cls.instance_methods.iter().rev() {
                    stack.push(LoopBreakWork::FnDef(m));
                }
                stack.push(LoopBreakWork::FnDef(&cls.instance_constructor));
                for f in &cls.static_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(LoopBreakWork::Declare(n.clone()));
                    }
                }
                for v in &cls.static_vars {
                    stack.push(LoopBreakWork::Declare(v.name.clone()));
                }
                for f in &cls.instance_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(LoopBreakWork::Declare(n.clone()));
                    }
                }
                for v in &cls.instance_vars {
                    stack.push(LoopBreakWork::Declare(v.name.clone()));
                }
                stack.push(LoopBreakWork::Declare(cls.own_name()));
                stack.push(LoopBreakWork::Declare(Wtf8String::from("this")));
                stack.push(LoopBreakWork::Declare(Wtf8String::from("class")));
                stack.push(LoopBreakWork::Declare(Wtf8String::from("super")));
                stack.push(LoopBreakWork::PushScope);
                stack.push(LoopBreakWork::Expr(&cls.superclass));
            }
            LoopBreakWork::FnDef(fn_def) => {
                let prev_boundary = fn_boundary;
                let prev_outside = loop_outside;
                stack.push(LoopBreakWork::LeaveFn(prev_boundary, prev_outside));
                stack.push(LoopBreakWork::Expr(&fn_def.body));
                for p in &fn_def.params {
                    if let Some(ref n) = p.name {
                        stack.push(LoopBreakWork::Declare(n.clone()));
                    }
                }
                if fn_def.binds_own_name
                    && let Some(ref n) = fn_def.name
                {
                    stack.push(LoopBreakWork::Declare(n.clone()));
                }
                stack.push(LoopBreakWork::EnterFn);
            }
            LoopBreakWork::Stmt(stmt) => match stmt {
                Statement::Const(c) => {
                    stack.push(LoopBreakWork::Declare(c.name.clone()));
                    stack.push(LoopBreakWork::Expr(&c.value));
                }
                Statement::Let(l) => {
                    stack.push(LoopBreakWork::Declare(l.name.clone()));
                    if let Some(ref init) = l.value {
                        stack.push(LoopBreakWork::Expr(init));
                    }
                }
                Statement::Assign(a) => {
                    stack.push(LoopBreakWork::Expr(&a.value));
                }
                Statement::Fn(f) => stack.push(LoopBreakWork::FnDef(f)),
                Statement::Class(c) => stack.push(LoopBreakWork::ClassDef(c)),
                Statement::Expr(e) => stack.push(LoopBreakWork::Expr(e)),
            },
            LoopBreakWork::Expr(expr) => match expr {
                Expr::Literal { .. } | Expr::Void { .. } => {}
                Expr::Var { name, span } => {
                    if is_loop_breaker_name(name) && !loop_in_current_fn(name, &scopes, fn_boundary)
                    {
                        return Err(make_err(name, span, loop_outside, &scopes, &[]));
                    }
                }
                Expr::MethodCall {
                    target, args, span, ..
                } => {
                    if let Expr::Var {
                        name,
                        span: ref_span,
                    } = target.as_ref()
                        && is_loop_breaker_name(name)
                        && !loop_in_current_fn(name, &scopes, fn_boundary)
                    {
                        let err_span = if ref_span.start.is_some() {
                            ref_span
                        } else {
                            span
                        };
                        return Err(make_err(name, err_span, loop_outside, &scopes, args));
                    }
                    push_call_args_children(args, &mut stack, LoopBreakWork::Expr);
                    stack.push(LoopBreakWork::Expr(target));
                }
                Expr::Block {
                    breaker,
                    statements,
                    result,
                    ..
                } => {
                    stack.push(LoopBreakWork::PopScope);
                    if let Some(res) = result {
                        stack.push(LoopBreakWork::Expr(&res.expr));
                    }
                    push_stmts_with_fn_runs(
                        statements,
                        &mut stack,
                        LoopBreakWork::Stmt,
                        LoopBreakWork::FnRun,
                    );
                    if let Some(b) = breaker {
                        stack.push(LoopBreakWork::Declare(b.clone()));
                    }
                    stack.push(LoopBreakWork::PushScope);
                }
                Expr::Try(t) => {
                    if let Some(ref fin) = t.finally_block {
                        stack.push(LoopBreakWork::Expr(fin));
                    }
                    if let Some(ref h) = t.handler {
                        stack.push(LoopBreakWork::PopScope);
                        stack.push(LoopBreakWork::Expr(h));
                        if let Some(ref cb) = t.catch_binding {
                            stack.push(LoopBreakWork::Declare(cb.name.clone()));
                        }
                        stack.push(LoopBreakWork::PushScope);
                    }
                    stack.push(LoopBreakWork::Expr(&t.body));
                }
                Expr::Fn(fn_def) => stack.push(LoopBreakWork::FnDef(fn_def)),
                Expr::Class(cls) => stack.push(LoopBreakWork::ClassDef(cls)),
                other => push_expr_children(other, &mut stack, LoopBreakWork::Expr),
            },
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 1. IgnoredResults (iterative)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Eq, PartialEq)]
enum IgnoredConstruct {
    If,
    Try,
    Finally,
    While,
    Block,
    NamedBlock(Wtf8String),
}

#[derive(Clone, Debug)]
struct Discard {
    construct: Option<IgnoredConstruct>,
    last_in_function: bool,
}

fn naming_of_breaker(breaker: Option<&Wtf8String>) -> IgnoredConstruct {
    if let Some(b) = breaker
        && let Some(s) = b.as_str()
    {
        if s == "break break" {
            return IgnoredConstruct::While;
        }
        if s != "break continue"
            && let Some(rest) = s.strip_prefix("break ")
            && rest != "return"
        {
            return IgnoredConstruct::NamedBlock(Wtf8String::from(rest));
        }
    } else if let Some(b) = breaker
        && b.as_bytes().starts_with(b"break ")
    {
        let mut buf = Wtf8Buf::new();
        for cp in b.code_points().skip("break ".len()) {
            let _ = buf.push_code_point(cp);
        }
        return IgnoredConstruct::NamedBlock(buf.into_string());
    }
    IgnoredConstruct::Block
}

fn format_ignored_result(construct: &IgnoredConstruct, last_in_function: bool) -> String {
    let text = match construct {
        IgnoredConstruct::If => {
            "Cannot use a `=>` statement in an `if` whose value is not used".to_string()
        }
        IgnoredConstruct::Try => {
            "Cannot use a `=>` statement in a `try` whose value is not used".to_string()
        }
        IgnoredConstruct::Finally => {
            "Cannot use a `=>` statement in the `finally` of a `try`, whose value is never used"
                .to_string()
        }
        IgnoredConstruct::While => {
            "Cannot use a `=>` statement in the block of a `while`, whose value is never used"
                .to_string()
        }
        IgnoredConstruct::NamedBlock(name) => format!(
            "Cannot use a `=>` statement in `block {}`, whose value is not used",
            reference_text_of(name)
        ),
        IgnoredConstruct::Block => {
            "Cannot use a `=>` statement in a block whose value is not used".to_string()
        }
    };
    if last_in_function {
        format!("{text}; to give the function's result, use `return`.")
    } else {
        format!("{text}.")
    }
}

fn format_ignored_break(breaker_name: &Wtf8String) -> String {
    match naming_of_breaker(Some(breaker_name)) {
        IgnoredConstruct::While => {
            "Cannot `break` with a value out of a `while` whose value is not used.".to_string()
        }
        IgnoredConstruct::NamedBlock(name) => {
            let shown = reference_text_of(&name);
            format!(
                "Cannot `break {shown}` with a value out of `block {shown}`, whose value is not used."
            )
        }
        _ => "Cannot break with a value out of a block whose value is not used.".to_string(),
    }
}

enum IgnoredWork<'a> {
    Stmt(&'a Statement, bool, Option<IgnoredConstruct>), // (stmt, last_in_fn, forced_construct)
    FnRun(&'a [Statement]),
    FnDef(&'a FnDef),
    ClassDef(&'a ClassDef),
    Expr(&'a Expr, Option<Discard>, bool), // (expr, discard, is_fn_body)
    BindBreaker(Wtf8String, Option<bool>),
    PushScope,
    PopScope,
}

fn check_ignored_results(
    program: &Program,
    source: &str,
    path: Option<&str>,
    mode: ParseMode,
) -> Result<(), ParseError> {
    let mut breaker_scopes: Vec<HashMap<Wtf8String, Option<bool>>> = vec![HashMap::new()];
    let mut stack: Vec<IgnoredWork<'_>> = Vec::new();
    if program.is_single_expr {
        if let Some(Statement::Expr(e)) = program.statements.first() {
            stack.push(IgnoredWork::Expr(e, None, false));
        }
    } else if mode == ParseMode::TopLevel {
        // In a top-level program, every expression statement is emitted as
        // `emit result(?<expr>)`, so its result is used rather than discarded.
        push_stmts_with_fn_runs(
            &program.statements,
            &mut stack,
            |s| match s {
                Statement::Expr(e) => IgnoredWork::Expr(e, None, false),
                other => IgnoredWork::Stmt(other, false, None),
            },
            IgnoredWork::FnRun,
        );
    } else {
        if let Some(res) = &program.result {
            stack.push(IgnoredWork::Expr(&res.expr, None, false));
        }
        push_stmts_with_fn_runs(
            &program.statements,
            &mut stack,
            |s| IgnoredWork::Stmt(s, false, None),
            IgnoredWork::FnRun,
        );
    }

    let lookup_breaker_discarded =
        |name: &Wtf8String, scopes: &[HashMap<Wtf8String, Option<bool>>]| -> bool {
            for scope in scopes.iter().rev() {
                if let Some(&entry) = scope.get(name) {
                    return entry == Some(true);
                }
            }
            false
        };

    while let Some(item) = stack.pop() {
        match item {
            IgnoredWork::PushScope => breaker_scopes.push(HashMap::new()),
            IgnoredWork::PopScope => {
                breaker_scopes.pop();
            }
            IgnoredWork::BindBreaker(name, discarded) => {
                if let Some(top) = breaker_scopes.last_mut() {
                    top.insert(name, discarded);
                }
            }
            IgnoredWork::FnRun(run) => {
                for stmt in run {
                    let name = match stmt {
                        Statement::Fn(f) => f.name.as_ref(),
                        Statement::Class(c) => c.name.as_ref(),
                        _ => None,
                    };
                    if let Some(n) = name
                        && let Some(top) = breaker_scopes.last_mut()
                    {
                        top.insert(n.clone(), None);
                    }
                }
                for stmt in run.iter().rev() {
                    match stmt {
                        Statement::Fn(f) => stack.push(IgnoredWork::FnDef(f)),
                        Statement::Class(c) => stack.push(IgnoredWork::ClassDef(c)),
                        _ => {}
                    }
                }
            }
            IgnoredWork::ClassDef(cls) => {
                stack.push(IgnoredWork::PopScope);
                for f in cls.static_funcs.iter().rev() {
                    stack.push(IgnoredWork::FnDef(f));
                }
                for m in cls.static_methods.iter().rev() {
                    stack.push(IgnoredWork::FnDef(m));
                }
                stack.push(IgnoredWork::FnDef(&cls.static_constructor));
                for f in cls.instance_funcs.iter().rev() {
                    stack.push(IgnoredWork::FnDef(f));
                }
                for m in cls.instance_methods.iter().rev() {
                    stack.push(IgnoredWork::FnDef(m));
                }
                stack.push(IgnoredWork::FnDef(&cls.instance_constructor));
                for f in &cls.static_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(IgnoredWork::BindBreaker(n.clone(), None));
                    }
                }
                for v in &cls.static_vars {
                    stack.push(IgnoredWork::BindBreaker(v.name.clone(), None));
                }
                for f in &cls.instance_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(IgnoredWork::BindBreaker(n.clone(), None));
                    }
                }
                for v in &cls.instance_vars {
                    stack.push(IgnoredWork::BindBreaker(v.name.clone(), None));
                }
                stack.push(IgnoredWork::BindBreaker(Wtf8String::from("this"), None));
                stack.push(IgnoredWork::BindBreaker(Wtf8String::from("class"), None));
                stack.push(IgnoredWork::BindBreaker(Wtf8String::from("super"), None));
                stack.push(IgnoredWork::BindBreaker(cls.own_name(), None));
                stack.push(IgnoredWork::PushScope);
                stack.push(IgnoredWork::Expr(&cls.superclass, None, false));
            }
            IgnoredWork::FnDef(fn_def) => {
                stack.push(IgnoredWork::PopScope);
                let is_block = matches!(fn_def.body.as_ref(), Expr::Block { .. });
                stack.push(IgnoredWork::Expr(&fn_def.body, None, is_block));
                for p in &fn_def.params {
                    if let Some(ref n) = p.name {
                        stack.push(IgnoredWork::BindBreaker(n.clone(), None));
                    }
                }
                if let Some(ref n) = fn_def.name {
                    stack.push(IgnoredWork::BindBreaker(n.clone(), None));
                }
                stack.push(IgnoredWork::PushScope);
            }
            IgnoredWork::Stmt(stmt, last_in_fn, forced_construct) => match stmt {
                Statement::Const(c) => {
                    stack.push(IgnoredWork::BindBreaker(c.name.clone(), None));
                    stack.push(IgnoredWork::Expr(&c.value, None, false));
                }
                Statement::Let(l) => {
                    stack.push(IgnoredWork::BindBreaker(l.name.clone(), None));
                    if let Some(v) = &l.value {
                        stack.push(IgnoredWork::Expr(v, None, false));
                    }
                }
                Statement::Assign(a) => {
                    stack.push(IgnoredWork::Expr(&a.value, None, false));
                }
                Statement::Fn(f) => stack.push(IgnoredWork::FnDef(f)),
                Statement::Class(c) => stack.push(IgnoredWork::ClassDef(c)),
                Statement::Expr(e) => {
                    let pass_fn_body =
                        last_in_fn && matches!(e.as_ref(), Expr::Block { breaker: None, .. });
                    stack.push(IgnoredWork::Expr(
                        e,
                        Some(Discard {
                            construct: forced_construct,
                            last_in_function: last_in_fn,
                        }),
                        pass_fn_body,
                    ));
                }
            },
            IgnoredWork::Expr(expr, discard, is_fn_body) => match expr {
                Expr::Block {
                    breaker,
                    statements,
                    result,
                    ..
                } => {
                    if let Some(d) = discard.as_ref()
                        && let Some(res) = result
                    {
                        // Unwrap nested blocks with results to match JS
                        // `IgnoredResults.#visitBlock`.
                        let mut at: &Expr = &res.expr;
                        while let Expr::Block {
                            result: Some(inner_res),
                            ..
                        } = at
                        {
                            at = &inner_res.expr;
                        }
                        let construct = d
                            .construct
                            .clone()
                            .unwrap_or_else(|| naming_of_breaker(breaker.as_ref()));
                        let msg = format_ignored_result(&construct, d.last_in_function);
                        return Err(syn_err_at(source, path, at.span(), msg));
                    }
                    stack.push(IgnoredWork::PopScope);
                    if let Some(res) = result {
                        stack.push(IgnoredWork::Expr(&res.expr, None, false));
                    }
                    let is_continue =
                        breaker.as_ref().and_then(Wtf8String::as_str) == Some("break continue");
                    let last_idx = statements.len().saturating_sub(1);
                    let mut ranges: Vec<(usize, usize, bool)> = Vec::new();
                    let mut i = 0;
                    while i < statements.len() {
                        if matches!(statements[i], Statement::Fn(_) | Statement::Class(_)) {
                            let start = i;
                            while i < statements.len()
                                && matches!(statements[i], Statement::Fn(_) | Statement::Class(_))
                            {
                                i += 1;
                            }
                            ranges.push((start, i, true));
                        } else {
                            ranges.push((i, i + 1, false));
                            i += 1;
                        }
                    }
                    for (start, end, is_fn_run) in ranges.into_iter().rev() {
                        if is_fn_run {
                            stack.push(IgnoredWork::FnRun(&statements[start..end]));
                        } else {
                            let is_last = is_fn_body && start == last_idx && result.is_none();
                            let forced = if is_continue
                                && matches!(
                                    statements[start],
                                    Statement::Expr(ref e) if matches!(e.as_ref(), Expr::If { .. })
                                ) {
                                Some(IgnoredConstruct::While)
                            } else {
                                None
                            };
                            stack.push(IgnoredWork::Stmt(&statements[start], is_last, forced));
                        }
                    }
                    if let Some(b) = breaker {
                        stack.push(IgnoredWork::BindBreaker(b.clone(), Some(discard.is_some())));
                    }
                    stack.push(IgnoredWork::PushScope);
                }
                Expr::If {
                    test,
                    then_branch,
                    else_branch,
                    ..
                } => {
                    let branch_discard = discard.map(|d| Discard {
                        construct: d.construct.or(Some(IgnoredConstruct::If)),
                        last_in_function: d.last_in_function,
                    });
                    if let Some(eb) = else_branch {
                        stack.push(IgnoredWork::Expr(eb, branch_discard.clone(), false));
                    }
                    stack.push(IgnoredWork::Expr(then_branch, branch_discard, false));
                    stack.push(IgnoredWork::Expr(test, None, false));
                }
                Expr::Loop { body, .. } => {
                    stack.push(IgnoredWork::Expr(
                        body,
                        Some(Discard {
                            construct: None,
                            last_in_function: false,
                        }),
                        false,
                    ));
                }
                Expr::Try(t) => {
                    let branch_discard = discard.map(|d| Discard {
                        construct: d.construct.or(Some(IgnoredConstruct::Try)),
                        last_in_function: d.last_in_function,
                    });
                    if let Some(ref fin) = t.finally_block {
                        stack.push(IgnoredWork::Expr(
                            fin,
                            Some(Discard {
                                construct: Some(IgnoredConstruct::Finally),
                                last_in_function: false,
                            }),
                            false,
                        ));
                    }
                    if let Some(ref handler) = t.handler {
                        stack.push(IgnoredWork::PopScope);
                        stack.push(IgnoredWork::Expr(handler, branch_discard.clone(), false));
                        if let Some(ref cb) = t.catch_binding {
                            stack.push(IgnoredWork::BindBreaker(cb.name.clone(), None));
                        }
                        stack.push(IgnoredWork::PushScope);
                    }
                    stack.push(IgnoredWork::Expr(&t.body, branch_discard, false));
                }
                Expr::MethodCall {
                    target,
                    name,
                    args,
                    span,
                    ..
                } => {
                    if !args.is_empty()
                        && name.as_str() == Some("break")
                        && let Expr::Var { name: tname, .. } = target.as_ref()
                        && lookup_breaker_discarded(tname, &breaker_scopes)
                    {
                        return Err(syn_err_at(source, path, span, format_ignored_break(tname)));
                    }
                    push_call_args_children(args, &mut stack, |e| {
                        IgnoredWork::Expr(e, None, false)
                    });
                    stack.push(IgnoredWork::Expr(target, None, false));
                }
                Expr::Fn(fn_def) => stack.push(IgnoredWork::FnDef(fn_def)),
                Expr::Class(cls) => stack.push(IgnoredWork::ClassDef(cls)),
                other => {
                    push_expr_children(other, &mut stack, |e| IgnoredWork::Expr(e, None, false))
                }
            },
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 2. OwnDeclarationUses (iterative)
// ---------------------------------------------------------------------------

enum OwnUseWork<'a> {
    Stmt(&'a Statement),
    FnRun(&'a [Statement]),
    FnDef(&'a FnDef),
    ClassDef(&'a ClassDef),
    GuardRef(&'a GuardRef),
    Expr(&'a Expr),
    PopPending(Wtf8String, Option<usize>),
    AddShadow(Wtf8String),
    PushScope,
    PopScope,
}

fn check_own_declaration_uses(
    program: &Program,
    source: &str,
    path: Option<&str>,
) -> Result<(), ParseError> {
    // Map each pending name -> depth of `block_shadows` at the moment it became
    // pending. A name is forbidden if it is in `pending` and no scope created
    // *inside* its declaration has declared (shadowed) it.
    let mut pending: HashMap<Wtf8String, usize> = HashMap::new();
    let mut block_shadows: Vec<HashSet<Wtf8String>> = vec![HashSet::new()];
    let mut stack: Vec<OwnUseWork<'_>> = Vec::new();

    if let Some(res) = &program.result {
        stack.push(OwnUseWork::Expr(&res.expr));
    }
    push_stmts_with_fn_runs(
        &program.statements,
        &mut stack,
        OwnUseWork::Stmt,
        OwnUseWork::FnRun,
    );

    let is_own_use = |name: &Wtf8String,
                      pending: &HashMap<Wtf8String, usize>,
                      shadows: &[HashSet<Wtf8String>]|
     -> bool {
        let Some(&since_depth) = pending.get(name) else {
            return false;
        };
        !shadows[since_depth..].iter().any(|s| s.contains(name))
    };

    while let Some(item) = stack.pop() {
        match item {
            OwnUseWork::PopPending(name, prev) => {
                if let Some(d) = prev {
                    pending.insert(name, d);
                } else {
                    pending.remove(&name);
                }
            }
            OwnUseWork::AddShadow(name) => {
                if let Some(top) = block_shadows.last_mut() {
                    top.insert(name);
                }
            }
            OwnUseWork::PushScope => {
                block_shadows.push(HashSet::new());
            }
            OwnUseWork::PopScope => {
                block_shadows.pop();
            }
            OwnUseWork::GuardRef(g) => {
                if is_own_use(&g.name, &pending, &block_shadows) {
                    return Err(syn_err_at(
                        source,
                        path,
                        &g.span,
                        format!(
                            "Cannot use `{}` in its own declaration.",
                            reference_text_of(&g.name)
                        ),
                    ));
                }
            }
            OwnUseWork::FnRun(run) => {
                for stmt in run {
                    let name = match stmt {
                        Statement::Fn(f) => f.name.as_ref(),
                        Statement::Class(c) => c.name.as_ref(),
                        _ => None,
                    };
                    if let Some(n) = name
                        && let Some(top) = block_shadows.last_mut()
                    {
                        top.insert(n.clone());
                    }
                }
                for stmt in run.iter().rev() {
                    match stmt {
                        Statement::Fn(f) => stack.push(OwnUseWork::FnDef(f)),
                        Statement::Class(c) => stack.push(OwnUseWork::ClassDef(c)),
                        _ => {}
                    }
                }
            }
            OwnUseWork::ClassDef(cls) => {
                stack.push(OwnUseWork::PopScope);
                for f in cls.static_funcs.iter().rev() {
                    stack.push(OwnUseWork::FnDef(f));
                }
                for m in cls.static_methods.iter().rev() {
                    stack.push(OwnUseWork::FnDef(m));
                }
                stack.push(OwnUseWork::FnDef(&cls.static_constructor));
                for f in cls.instance_funcs.iter().rev() {
                    stack.push(OwnUseWork::FnDef(f));
                }
                for m in cls.instance_methods.iter().rev() {
                    stack.push(OwnUseWork::FnDef(m));
                }
                stack.push(OwnUseWork::FnDef(&cls.instance_constructor));
                for v in cls.static_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        stack.push(OwnUseWork::GuardRef(g));
                    }
                }
                for v in cls.instance_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        stack.push(OwnUseWork::GuardRef(g));
                    }
                }
                for f in &cls.static_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(OwnUseWork::AddShadow(n.clone()));
                    }
                }
                for v in &cls.static_vars {
                    stack.push(OwnUseWork::AddShadow(v.name.clone()));
                }
                for f in &cls.instance_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(OwnUseWork::AddShadow(n.clone()));
                    }
                }
                for v in &cls.instance_vars {
                    stack.push(OwnUseWork::AddShadow(v.name.clone()));
                }
                stack.push(OwnUseWork::AddShadow(cls.own_name()));
                stack.push(OwnUseWork::AddShadow(Wtf8String::from("this")));
                stack.push(OwnUseWork::PushScope);
                stack.push(OwnUseWork::Expr(&cls.superclass));
            }
            OwnUseWork::FnDef(fn_def) => {
                stack.push(OwnUseWork::PopScope);
                stack.push(OwnUseWork::Expr(&fn_def.body));
                for p in &fn_def.params {
                    if let Some(ref n) = p.name {
                        stack.push(OwnUseWork::AddShadow(n.clone()));
                    }
                }
                if fn_def.binds_own_name
                    && let Some(ref n) = fn_def.name
                {
                    stack.push(OwnUseWork::AddShadow(n.clone()));
                }
                stack.push(OwnUseWork::PushScope);
                // Argument and result guards resolve in the enclosing scope.
                if let Some(rg) = &fn_def.result_guard
                    && let Some(g) = guard_ref_of(rg)
                {
                    stack.push(OwnUseWork::GuardRef(g));
                }
                for p in fn_def.params.iter().rev() {
                    if let Some(ref g) = p.guard {
                        stack.push(OwnUseWork::GuardRef(g));
                    }
                }
            }
            OwnUseWork::Stmt(stmt) => match stmt {
                Statement::Const(c) => {
                    let prev = pending.insert(c.name.clone(), block_shadows.len());
                    stack.push(OwnUseWork::AddShadow(c.name.clone()));
                    stack.push(OwnUseWork::PopPending(c.name.clone(), prev));
                    stack.push(OwnUseWork::Expr(&c.value));
                    if let Some(ref g) = c.guard {
                        stack.push(OwnUseWork::GuardRef(g));
                    }
                }
                Statement::Let(l) => {
                    let prev = pending.insert(l.name.clone(), block_shadows.len());
                    stack.push(OwnUseWork::AddShadow(l.name.clone()));
                    stack.push(OwnUseWork::PopPending(l.name.clone(), prev));
                    if let Some(ref init) = l.value {
                        stack.push(OwnUseWork::Expr(init));
                    }
                    if let Some(ref g) = l.guard {
                        stack.push(OwnUseWork::GuardRef(g));
                    }
                }
                Statement::Assign(a) => {
                    if is_own_use(&a.name, &pending, &block_shadows) {
                        return Err(syn_err_at(
                            source,
                            path,
                            &a.name_span,
                            format!(
                                "Cannot use `{}` in its own declaration.",
                                reference_text_of(&a.name)
                            ),
                        ));
                    }
                    stack.push(OwnUseWork::Expr(&a.value));
                }
                Statement::Fn(f) => stack.push(OwnUseWork::FnDef(f)),
                Statement::Class(c) => stack.push(OwnUseWork::ClassDef(c)),
                Statement::Expr(e) => stack.push(OwnUseWork::Expr(e)),
            },
            OwnUseWork::Expr(expr) => match expr {
                Expr::Literal { .. } | Expr::Void { .. } => {}
                Expr::Var { name, span } => {
                    if is_own_use(name, &pending, &block_shadows) {
                        return Err(syn_err_at(
                            source,
                            path,
                            span,
                            format!(
                                "Cannot use `{}` in its own declaration.",
                                reference_text_of(name)
                            ),
                        ));
                    }
                }
                Expr::Block {
                    breaker,
                    statements,
                    result,
                    ..
                } => {
                    stack.push(OwnUseWork::PopScope);
                    if let Some(res) = result {
                        stack.push(OwnUseWork::Expr(&res.expr));
                    }
                    push_stmts_with_fn_runs(
                        statements,
                        &mut stack,
                        OwnUseWork::Stmt,
                        OwnUseWork::FnRun,
                    );
                    if let Some(b) = breaker {
                        stack.push(OwnUseWork::AddShadow(b.clone()));
                    }
                    stack.push(OwnUseWork::PushScope);
                }
                Expr::Try(t) => {
                    if let Some(ref fin) = t.finally_block {
                        stack.push(OwnUseWork::Expr(fin));
                    }
                    if let Some(ref h) = t.handler {
                        stack.push(OwnUseWork::PopScope);
                        stack.push(OwnUseWork::Expr(h));
                        if let Some(ref cb) = t.catch_binding {
                            stack.push(OwnUseWork::AddShadow(cb.name.clone()));
                        }
                        stack.push(OwnUseWork::PushScope);
                    }
                    stack.push(OwnUseWork::Expr(&t.body));
                }
                Expr::Fn(fn_def) => stack.push(OwnUseWork::FnDef(fn_def)),
                Expr::Class(cls) => stack.push(OwnUseWork::ClassDef(cls)),
                other => push_expr_children(other, &mut stack, OwnUseWork::Expr),
            },
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 3. UnusedBindings (iterative)
// ---------------------------------------------------------------------------

struct TrackedBinding {
    name: Wtf8String,
    what: &'static str,
    span: Span,
    marked_unused: bool,
    used: bool,
}

enum UnusedWork<'a> {
    Stmt(&'a Statement, bool),
    FnRun(&'a [Statement], bool),
    FnDef(&'a FnDef),
    ClassDef(&'a ClassDef),
    GuardRef(&'a GuardRef),
    Expr(&'a Expr),
    Declare {
        name: Wtf8String,
        what: Option<&'static str>,
        span: Span,
        unused: bool,
        pre_used: bool,
    },
    DeclareStatic {
        name: Wtf8String,
        what: &'static str,
        span: Span,
        unused: bool,
    },
    PushClass(Wtf8String),
    PopClass,
    PushScope,
    PopScope,
}

fn check_unused_bindings(
    program: &Program,
    source: &str,
    path: Option<&str>,
    mode: ParseMode,
) -> Result<(), ParseError> {
    let exported_names: HashSet<&Wtf8String> = program.exports.iter().collect();
    let mut tracked: Vec<TrackedBinding> = Vec::new();
    let mut scopes: UndoScopeMap<Option<usize>> = UndoScopeMap::new();
    scopes.push_scope();
    let mut class_stack: Vec<(Wtf8String, HashMap<Wtf8String, usize>)> = Vec::new();
    let mut stack: Vec<UnusedWork<'_>> = Vec::new();

    for imp in &program.imports {
        if let Some(ref ns) = imp.namespace {
            tracked.push(TrackedBinding {
                name: ns.clone(),
                what: "import",
                span: imp.span.clone(),
                marked_unused: false,
                used: !imp.bindings.is_empty() || mode == ParseMode::Repl,
            });
        } else {
            for b in &imp.bindings {
                let idx = tracked.len();
                tracked.push(TrackedBinding {
                    name: b.name.clone(),
                    what: "import",
                    span: imp.span.clone(),
                    marked_unused: false,
                    used: mode == ParseMode::Repl,
                });
                scopes.insert(b.name.clone(), Some(idx));
            }
        }
    }

    if let Some(res) = &program.result {
        stack.push(UnusedWork::Expr(&res.expr));
    }
    push_stmts_with_fn_runs(
        &program.statements,
        &mut stack,
        |s| UnusedWork::Stmt(s, true),
        |r| UnusedWork::FnRun(r, true),
    );

    let mark_used = |name: &Wtf8String,
                     scopes: &UndoScopeMap<Option<usize>>,
                     tracked: &mut [TrackedBinding]| {
        if let Some(Some(idx)) = scopes.get(name) {
            tracked[idx].used = true;
        }
    };

    while let Some(item) = stack.pop() {
        match item {
            UnusedWork::PushClass(own_name) => {
                class_stack.push((own_name, HashMap::new()));
            }
            UnusedWork::PopClass => {
                class_stack.pop();
            }
            UnusedWork::PushScope => scopes.push_scope(),
            UnusedWork::PopScope => scopes.pop_scope(),
            UnusedWork::DeclareStatic {
                name,
                what,
                span,
                unused,
            } => {
                let idx = tracked.len();
                tracked.push(TrackedBinding {
                    name: name.clone(),
                    what,
                    span,
                    marked_unused: unused,
                    used: false,
                });
                if let Some((_, statics)) = class_stack.last_mut() {
                    statics.insert(name.clone(), idx);
                }
                scopes.insert(name, Some(idx));
            }
            UnusedWork::Declare {
                name,
                what,
                span,
                unused,
                pre_used,
            } => {
                let entry = if let Some(w) = what {
                    let idx = tracked.len();
                    tracked.push(TrackedBinding {
                        name: name.clone(),
                        what: w,
                        span,
                        marked_unused: unused,
                        used: pre_used,
                    });
                    Some(idx)
                } else {
                    None
                };
                scopes.insert(name, entry);
            }
            UnusedWork::GuardRef(g) => {
                mark_used(&g.name, &scopes, &mut tracked);
            }
            UnusedWork::FnRun(run, is_top_level) => {
                for stmt in run {
                    match stmt {
                        Statement::Fn(f) => {
                            if let Some(ref name) = f.name {
                                let is_main = is_top_level
                                    && mode != ParseMode::TopLevel
                                    && name.as_str() == Some("main");
                                let is_exported = is_top_level && exported_names.contains(name);
                                let pre_used = is_main
                                    || is_exported
                                    || (is_top_level && mode == ParseMode::Repl && !f.unused);
                                let idx = tracked.len();
                                tracked.push(TrackedBinding {
                                    name: name.clone(),
                                    what: "function",
                                    span: f.span.clone(),
                                    marked_unused: f.unused,
                                    used: pre_used,
                                });
                                scopes.insert(name.clone(), Some(idx));
                            }
                        }
                        Statement::Class(c) => {
                            if let Some(ref name) = c.name {
                                let pre_used = (is_top_level && exported_names.contains(name))
                                    || (is_top_level && mode == ParseMode::Repl && !c.unused);
                                let idx = tracked.len();
                                tracked.push(TrackedBinding {
                                    name: name.clone(),
                                    what: "class",
                                    span: c.span.clone(),
                                    marked_unused: c.unused,
                                    used: pre_used,
                                });
                                scopes.insert(name.clone(), Some(idx));
                            }
                        }
                        _ => {}
                    }
                }
                for stmt in run.iter().rev() {
                    match stmt {
                        Statement::Fn(f) => stack.push(UnusedWork::FnDef(f)),
                        Statement::Class(c) => stack.push(UnusedWork::ClassDef(c)),
                        _ => {}
                    }
                }
            }
            UnusedWork::ClassDef(cls) => {
                stack.push(UnusedWork::PopScope);
                stack.push(UnusedWork::PopClass);
                for f in cls.static_funcs.iter().rev() {
                    stack.push(UnusedWork::FnDef(f));
                }
                for m in cls.static_methods.iter().rev() {
                    stack.push(UnusedWork::FnDef(m));
                }
                for f in cls.instance_funcs.iter().rev() {
                    stack.push(UnusedWork::FnDef(f));
                }
                for m in cls.instance_methods.iter().rev() {
                    stack.push(UnusedWork::FnDef(m));
                }
                stack.push(UnusedWork::FnDef(&cls.static_constructor));
                stack.push(UnusedWork::FnDef(&cls.instance_constructor));
                for v in cls.static_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        stack.push(UnusedWork::GuardRef(g));
                    }
                }
                for v in cls.instance_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        stack.push(UnusedWork::GuardRef(g));
                    }
                }
                for f in cls.static_funcs.iter().rev() {
                    if let Some(ref n) = f.name {
                        stack.push(UnusedWork::DeclareStatic {
                            name: n.clone(),
                            what: "static helper function",
                            span: f.span.clone(),
                            unused: f.unused,
                        });
                    }
                }
                for v in cls.static_vars.iter().rev() {
                    stack.push(UnusedWork::DeclareStatic {
                        name: v.name.clone(),
                        what: if v.member_class {
                            "static member class"
                        } else {
                            "static variable"
                        },
                        span: v.span.clone(),
                        unused: v.unused,
                    });
                }
                for f in cls.instance_funcs.iter().rev() {
                    if let Some(ref n) = f.name {
                        stack.push(UnusedWork::Declare {
                            name: n.clone(),
                            what: Some("helper function"),
                            span: f.span.clone(),
                            unused: f.unused,
                            pre_used: false,
                        });
                    }
                }
                for v in cls.instance_vars.iter().rev() {
                    stack.push(UnusedWork::Declare {
                        name: v.name.clone(),
                        what: Some(if v.member_class {
                            "member class"
                        } else {
                            "instance variable"
                        }),
                        span: v.span.clone(),
                        unused: v.unused,
                        pre_used: false,
                    });
                }
                for name in [
                    cls.own_name(),
                    Wtf8String::from("super"),
                    Wtf8String::from("class"),
                    Wtf8String::from("this"),
                ] {
                    stack.push(UnusedWork::Declare {
                        name,
                        what: None,
                        span: cls.span.clone(),
                        unused: false,
                        pre_used: false,
                    });
                }
                stack.push(UnusedWork::PushClass(cls.own_name()));
                stack.push(UnusedWork::PushScope);
                stack.push(UnusedWork::Expr(&cls.superclass));
            }
            UnusedWork::FnDef(fn_def) => {
                stack.push(UnusedWork::PopScope);
                stack.push(UnusedWork::Expr(&fn_def.body));
                for p in fn_def.params.iter().rev() {
                    if let Some(ref n) = p.name {
                        stack.push(UnusedWork::Declare {
                            name: n.clone(),
                            what: Some("argument"),
                            span: p.span.clone(),
                            unused: p.unused,
                            pre_used: false,
                        });
                    }
                }
                // Own name binds to `None` inside the function (when it binds
                // its own name) so calling only itself does not mark an outer
                // function statement used.
                if fn_def.binds_own_name {
                    let own_name = fn_def
                        .name
                        .clone()
                        .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
                    stack.push(UnusedWork::Declare {
                        name: own_name,
                        what: None,
                        span: fn_def.span.clone(),
                        unused: false,
                        pre_used: false,
                    });
                }
                stack.push(UnusedWork::PushScope);
                // Param guards and result guard resolve in the outer scope.
                if let Some(rg) = &fn_def.result_guard
                    && let Some(g) = guard_ref_of(rg)
                {
                    stack.push(UnusedWork::GuardRef(g));
                }
                for p in fn_def.params.iter().rev() {
                    if let Some(ref g) = p.guard {
                        stack.push(UnusedWork::GuardRef(g));
                    }
                }
            }
            UnusedWork::Stmt(stmt, is_top_level) => match stmt {
                Statement::Const(c) => {
                    stack.push(UnusedWork::Declare {
                        name: c.name.clone(),
                        what: Some("variable"),
                        span: c.span.clone(),
                        unused: c.unused,
                        pre_used: (is_top_level && exported_names.contains(&c.name))
                            || (is_top_level && mode == ParseMode::Repl && !c.unused),
                    });
                    stack.push(UnusedWork::Expr(&c.value));
                    if let Some(ref g) = c.guard {
                        stack.push(UnusedWork::GuardRef(g));
                    }
                }
                Statement::Let(l) => {
                    stack.push(UnusedWork::Declare {
                        name: l.name.clone(),
                        what: Some("variable"),
                        span: l.span.clone(),
                        unused: l.unused,
                        pre_used: is_top_level && mode == ParseMode::Repl && !l.unused,
                    });
                    if let Some(ref init) = l.value {
                        stack.push(UnusedWork::Expr(init));
                    }
                    if let Some(ref g) = l.guard {
                        stack.push(UnusedWork::GuardRef(g));
                    }
                }
                Statement::Assign(a) => {
                    // Compound assignment (`x += 1`) reads `x`; plain `x = 1`
                    // does not.
                    if a.op.is_some() {
                        mark_used(&a.name, &scopes, &mut tracked);
                    }
                    stack.push(UnusedWork::Expr(&a.value));
                }
                Statement::Fn(f) => stack.push(UnusedWork::FnDef(f)),
                Statement::Class(c) => stack.push(UnusedWork::ClassDef(c)),
                Statement::Expr(e) => stack.push(UnusedWork::Expr(e)),
            },
            UnusedWork::Expr(expr) => match expr {
                Expr::Literal { .. } | Expr::Void { .. } => {}
                Expr::Var { name, .. } => {
                    mark_used(name, &scopes, &mut tracked);
                }
                Expr::Block {
                    breaker,
                    statements,
                    result,
                    ..
                } => {
                    stack.push(UnusedWork::PopScope);
                    if let Some(res) = result {
                        stack.push(UnusedWork::Expr(&res.expr));
                    }
                    push_stmts_with_fn_runs(
                        statements,
                        &mut stack,
                        |s| UnusedWork::Stmt(s, false),
                        |r| UnusedWork::FnRun(r, false),
                    );
                    if let Some(b) = breaker {
                        stack.push(UnusedWork::Declare {
                            name: b.clone(),
                            what: None,
                            span: Span::default(),
                            unused: false,
                            pre_used: false,
                        });
                    }
                    stack.push(UnusedWork::PushScope);
                }
                Expr::Try(t) => {
                    if let Some(ref fin) = t.finally_block {
                        stack.push(UnusedWork::Expr(fin));
                    }
                    if let Some(ref h) = t.handler {
                        stack.push(UnusedWork::PopScope);
                        stack.push(UnusedWork::Expr(h));
                        if let Some(ref cb) = t.catch_binding {
                            stack.push(UnusedWork::Declare {
                                name: cb.name.clone(),
                                what: Some("variable"),
                                span: cb.span.clone(),
                                unused: cb.unused,
                                pre_used: false,
                            });
                        }
                        stack.push(UnusedWork::PushScope);
                    }
                    stack.push(UnusedWork::Expr(&t.body));
                }
                Expr::Fn(fn_def) => stack.push(UnusedWork::FnDef(fn_def)),
                Expr::Class(cls) => stack.push(UnusedWork::ClassDef(cls)),
                Expr::StaticRef { target, name, .. } => {
                    if let Expr::Var { name: tname, .. } = target.as_ref() {
                        for (cls_own, statics) in class_stack.iter().rev() {
                            if tname.as_str() == Some("class") || tname == cls_own {
                                if let Some(&idx) = statics.get(name) {
                                    tracked[idx].used = true;
                                }
                                break;
                            }
                        }
                    }
                    stack.push(UnusedWork::Expr(target));
                }
                other => push_expr_children(other, &mut stack, UnusedWork::Expr),
            },
        }
    }

    for b in &tracked {
        if !b.marked_unused && !b.used {
            let shown = reference_text_of(&b.name);
            let msg = if b.what == "import" {
                format!("Unused import `{shown}`: use it, or remove it.")
            } else {
                format!("Unused {} `{shown}`: use it, or mark it `unused`.", b.what)
            };
            return Err(syn_err_at(source, path, &b.span, msg));
        }
        if b.marked_unused && b.used {
            return Err(syn_err_at(
                source,
                path,
                &b.span,
                format!(
                    "Cannot mark `{}` unused: it is used.",
                    reference_text_of(&b.name)
                ),
            ));
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 4. UnboundVariable & MutableGuard check (iterative)
// ---------------------------------------------------------------------------

enum UnboundWork<'a> {
    Stmt(&'a Statement),
    FnRun(&'a [Statement]),
    FnDef(&'a FnDef, bool), // (fn_def, guards_in_parent_scope)
    ClassDef(&'a ClassDef),
    GuardRef(&'a GuardRef, bool), // (guard_ref, skip_innermost_scope)
    Expr(&'a Expr),
    Declare { name: Wtf8String, is_mutable: bool },
    PushScope,
    PopScope,
}

fn check_unbound_variables(
    program: &Program,
    prelude: &ScopeBindings,
    grants: &ScopeBindings,
    top_level: &ScopeBindings,
) -> Result<(), ParseError> {
    let mut scopes: UndoScopeMap<bool> = UndoScopeMap::new();
    scopes.push_scope();
    for k in grants.keys() {
        scopes.insert(k.clone(), false);
    }
    for k in prelude.keys() {
        scopes.insert(k.clone(), false);
    }
    for (k, info) in top_level {
        let is_mut = matches!(info.kind, BindingKind::Let { .. });
        scopes.insert(k.clone(), is_mut);
    }
    scopes.push_scope();
    for imp in &program.imports {
        for b in &imp.bindings {
            scopes.insert(b.name.clone(), false);
        }
    }
    for r in &program.namespace_refs {
        scopes.insert(r.name.clone(), false);
    }
    let mut stack: Vec<UnboundWork<'_>> = Vec::new();

    if let Some(res) = &program.result {
        stack.push(UnboundWork::Expr(&res.expr));
    }
    push_stmts_with_fn_runs(
        &program.statements,
        &mut stack,
        UnboundWork::Stmt,
        UnboundWork::FnRun,
    );

    let unbound_err = |name: &Wtf8String, span: &Span| -> ParseError {
        if let Some(s) = name.as_str()
            && UNSUPPORTED_GRANTS.contains(&s)
        {
            return ParseError::Unsupported(format!("Grant `{s}` is not supported yet."));
        }
        ParseError::Runtime(
            RuntimeError::try_new(Problem::UnboundVariable {
                reference: Wtf8String::from(reference_text_of(name)),
                span: Some(span.clone()),
            })
            .expect("unbound variable fields fit within data-model bounds")
            .with_span(span.clone()),
        )
    };

    let mut first_mutable_guard: Option<ParseError> = None;

    while let Some(item) = stack.pop() {
        match item {
            UnboundWork::PushScope => scopes.push_scope(),
            UnboundWork::PopScope => scopes.pop_scope(),
            UnboundWork::Declare { name, is_mutable } => scopes.insert(name, is_mutable),
            UnboundWork::GuardRef(g, skip_innermost) => {
                match scopes.get_skip_innermost(&g.name, skip_innermost) {
                    None => return Err(unbound_err(&g.name, &g.span)),
                    Some(true) => {
                        if first_mutable_guard.is_none() {
                            first_mutable_guard = Some(ParseError::Runtime(
                                RuntimeError::try_new(Problem::MutableGuard {
                                    reference: Wtf8String::from(reference_text_of(&g.name)),
                                    span: Some(g.span.clone()),
                                })
                                .expect("mutable guard fields fit within data-model bounds")
                                .with_span(g.span.clone()),
                            ));
                        }
                    }
                    Some(false) => {}
                }
            }
            UnboundWork::FnRun(run) => {
                for stmt in run {
                    let name = match stmt {
                        Statement::Fn(f) => f.name.as_ref(),
                        Statement::Class(c) => c.name.as_ref(),
                        _ => None,
                    };
                    if let Some(n) = name {
                        scopes.insert(n.clone(), false);
                    }
                }
                for stmt in run.iter().rev() {
                    match stmt {
                        Statement::Fn(f) => stack.push(UnboundWork::FnDef(f, false)),
                        Statement::Class(c) => stack.push(UnboundWork::ClassDef(c)),
                        _ => {}
                    }
                }
            }
            UnboundWork::ClassDef(cls) => {
                // Pop member scope, then pop class scope.
                stack.push(UnboundWork::PopScope);
                stack.push(UnboundWork::PopScope);
                // Push in reverse of JS `FreeVariables` order:
                // instance_vars guards -> static_vars guards ->
                // instance_constructor -> static_constructor ->
                // instance_methods -> instance_funcs ->
                // static_methods -> static_funcs.
                for f in cls.static_funcs.iter().rev() {
                    stack.push(UnboundWork::FnDef(f, false));
                }
                for m in cls.static_methods.iter().rev() {
                    stack.push(UnboundWork::FnDef(m, false));
                }
                for f in cls.instance_funcs.iter().rev() {
                    stack.push(UnboundWork::FnDef(f, true));
                }
                for m in cls.instance_methods.iter().rev() {
                    stack.push(UnboundWork::FnDef(m, true));
                }
                stack.push(UnboundWork::FnDef(&cls.static_constructor, false));
                stack.push(UnboundWork::FnDef(&cls.instance_constructor, true));
                for v in cls.static_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        stack.push(UnboundWork::GuardRef(g, false));
                    }
                }
                for v in cls.instance_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        stack.push(UnboundWork::GuardRef(g, false));
                    }
                }
                // Bind class member scope (instance + static members).
                for f in &cls.static_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(UnboundWork::Declare {
                            name: n.clone(),
                            is_mutable: false,
                        });
                    }
                }
                for v in &cls.static_vars {
                    stack.push(UnboundWork::Declare {
                        name: v.name.clone(),
                        is_mutable: v.mutable,
                    });
                }
                for f in &cls.instance_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(UnboundWork::Declare {
                            name: n.clone(),
                            is_mutable: false,
                        });
                    }
                }
                for v in &cls.instance_vars {
                    stack.push(UnboundWork::Declare {
                        name: v.name.clone(),
                        is_mutable: v.mutable,
                    });
                }
                stack.push(UnboundWork::Declare {
                    name: Wtf8String::from("class"),
                    is_mutable: false,
                });
                stack.push(UnboundWork::Declare {
                    name: Wtf8String::from("this"),
                    is_mutable: false,
                });
                stack.push(UnboundWork::PushScope);
                // Class scope binds the class's own name.
                stack.push(UnboundWork::Declare {
                    name: cls.own_name(),
                    is_mutable: false,
                });
                stack.push(UnboundWork::PushScope);
                // Superclass evaluates in outer scope.
                stack.push(UnboundWork::Expr(&cls.superclass));
            }
            UnboundWork::FnDef(fn_def, guards_in_parent) => {
                stack.push(UnboundWork::PopScope);
                stack.push(UnboundWork::Expr(&fn_def.body));
                for p in &fn_def.params {
                    if let Some(ref n) = p.name {
                        stack.push(UnboundWork::Declare {
                            name: n.clone(),
                            is_mutable: false,
                        });
                    }
                }
                if fn_def.binds_own_name {
                    let own_name = fn_def
                        .name
                        .clone()
                        .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
                    stack.push(UnboundWork::Declare {
                        name: own_name,
                        is_mutable: false,
                    });
                }
                stack.push(UnboundWork::PushScope);
                // Argument and result guards resolve in the enclosing scope
                // (or `classScope` for class members), before the function's
                // own name and parameters are bound.
                if let Some(rg) = &fn_def.result_guard
                    && let Some(g) = guard_ref_of(rg)
                {
                    stack.push(UnboundWork::GuardRef(g, guards_in_parent));
                }
                for p in fn_def.params.iter().rev() {
                    if let Some(ref g) = p.guard {
                        stack.push(UnboundWork::GuardRef(g, guards_in_parent));
                    }
                }
            }
            UnboundWork::Stmt(stmt) => match stmt {
                Statement::Const(c) => {
                    stack.push(UnboundWork::Declare {
                        name: c.name.clone(),
                        is_mutable: false,
                    });
                    stack.push(UnboundWork::Expr(&c.value));
                    if let Some(ref g) = c.guard {
                        stack.push(UnboundWork::GuardRef(g, false));
                    }
                }
                Statement::Let(l) => {
                    stack.push(UnboundWork::Declare {
                        name: l.name.clone(),
                        is_mutable: true,
                    });
                    if let Some(ref init) = l.value {
                        stack.push(UnboundWork::Expr(init));
                    }
                    if let Some(ref g) = l.guard {
                        stack.push(UnboundWork::GuardRef(g, false));
                    }
                }
                Statement::Assign(a) => {
                    stack.push(UnboundWork::Expr(&a.value));
                }
                Statement::Fn(f) => stack.push(UnboundWork::FnDef(f, false)),
                Statement::Class(c) => stack.push(UnboundWork::ClassDef(c)),
                Statement::Expr(e) => stack.push(UnboundWork::Expr(e)),
            },
            UnboundWork::Expr(expr) => match expr {
                Expr::Literal { .. } | Expr::Void { .. } => {}
                Expr::Var { name, span } => {
                    if scopes.get(name).is_none() {
                        return Err(unbound_err(name, span));
                    }
                }
                Expr::Block {
                    breaker,
                    statements,
                    result,
                    ..
                } => {
                    stack.push(UnboundWork::PopScope);
                    if let Some(res) = result {
                        stack.push(UnboundWork::Expr(&res.expr));
                    }
                    push_stmts_with_fn_runs(
                        statements,
                        &mut stack,
                        UnboundWork::Stmt,
                        UnboundWork::FnRun,
                    );
                    if let Some(b) = breaker {
                        stack.push(UnboundWork::Declare {
                            name: b.clone(),
                            is_mutable: false,
                        });
                    }
                    stack.push(UnboundWork::PushScope);
                }
                Expr::Try(t) => {
                    if let Some(ref fin) = t.finally_block {
                        stack.push(UnboundWork::Expr(fin));
                    }
                    if let Some(ref h) = t.handler {
                        stack.push(UnboundWork::PopScope);
                        stack.push(UnboundWork::Expr(h));
                        if let Some(ref cb) = t.catch_binding {
                            stack.push(UnboundWork::Declare {
                                name: cb.name.clone(),
                                is_mutable: false,
                            });
                        }
                        stack.push(UnboundWork::PushScope);
                    }
                    stack.push(UnboundWork::Expr(&t.body));
                }
                Expr::Fn(fn_def) => stack.push(UnboundWork::FnDef(fn_def, false)),
                Expr::Class(cls) => stack.push(UnboundWork::ClassDef(cls)),
                other => push_expr_children(other, &mut stack, UnboundWork::Expr),
            },
        }
    }
    if let Some(err) = first_mutable_guard {
        return Err(err);
    }
    Ok(())
}

pub(crate) fn push_call_args_children<'a, T>(
    args: &'a [CallArg],
    stack: &mut Vec<T>,
    mut wrap: impl FnMut(&'a Expr) -> T,
) {
    for arg in args.iter().rev() {
        match arg {
            CallArg::Positional { expr: e, .. }
            | CallArg::OptionalPositional { expr: e, .. }
            | CallArg::Spread { expr: e, .. }
            | CallArg::KeywordSpread { expr: e, .. } => stack.push(wrap(e)),
            CallArg::Keyword(kw) => {
                match &kw.value {
                    KeywordArgValue::Expr(e) | KeywordArgValue::Optional { expr: e, .. } => {
                        stack.push(wrap(e));
                    }
                }
                if let RecordKey::Computed(k) = &kw.key {
                    stack.push(wrap(k));
                }
            }
        }
    }
}

/// Pushes child expressions of non-scoping compound `expr` onto `stack` in
/// reverse order so popping visits them left-to-right.
pub(crate) fn push_expr_children<'a, T>(
    expr: &'a Expr,
    stack: &mut Vec<T>,
    mut wrap: impl FnMut(&'a Expr) -> T,
) {
    match expr {
        Expr::Literal { .. }
        | Expr::Void { .. }
        | Expr::Super { .. }
        | Expr::Var { .. }
        | Expr::Block { .. }
        | Expr::Try(_)
        | Expr::Fn(_)
        | Expr::Class(_) => {}
        Expr::Array { items, .. } => {
            for it in items.iter().rev() {
                match it {
                    ArrayItem::Element(e)
                    | ArrayItem::OptionalElement { expr: e, .. }
                    | ArrayItem::Spread { expr: e, .. } => {
                        stack.push(wrap(e));
                    }
                    ArrayItem::HoleRun { count: c, .. } => stack.push(wrap(c)),
                    ArrayItem::Indexed(entry) => {
                        match &entry.value {
                            ArrayIndexedValue::Expr(v)
                            | ArrayIndexedValue::Optional { expr: v, .. } => stack.push(wrap(v)),
                            ArrayIndexedValue::Hole(_) => {}
                        }
                        stack.push(wrap(&entry.index));
                    }
                    ArrayItem::LitHoles { .. } => {}
                }
            }
        }
        Expr::Record { entries, .. } => {
            for e in entries.iter().rev() {
                match e {
                    RecordEntry::Pair(pair) => {
                        match &pair.value {
                            RecordValue::Expr(v) | RecordValue::Optional(v) => stack.push(wrap(v)),
                            RecordValue::Delete(_) => {}
                        }
                        if let RecordKey::Computed(k) = &pair.key {
                            stack.push(wrap(k));
                        }
                    }
                    RecordEntry::Spread { expr, .. } => stack.push(wrap(expr)),
                }
            }
        }
        Expr::Pickle { tag, payload, .. } => {
            stack.push(wrap(payload));
            if let PickleTag::Computed(t) = tag {
                stack.push(wrap(t));
            }
        }
        Expr::MessageLiteral { name, args, .. } => {
            push_call_args_children(args, stack, &mut wrap);
            if let MessageName::Computed(e) = name {
                stack.push(wrap(e));
            }
        }
        Expr::Unary { operand, .. } | Expr::IsPresent { expr: operand, .. } => {
            stack.push(wrap(operand));
        }
        Expr::Binary { left, right, .. } => {
            stack.push(wrap(right));
            stack.push(wrap(left));
        }
        Expr::VoidWrangler { operands, .. } => {
            for op in operands.iter().rev() {
                stack.push(wrap(op));
            }
        }
        Expr::Get { target, .. } | Expr::StaticRef { target, .. } => stack.push(wrap(target)),
        Expr::MethodCall { target, args, .. } | Expr::Call { target, args, .. } => {
            push_call_args_children(args, stack, &mut wrap);
            stack.push(wrap(target));
        }
        Expr::SuperConstruct { args, .. } => {
            push_call_args_children(args, stack, wrap);
        }
        Expr::ApplyMessage {
            target, message, ..
        } => {
            stack.push(wrap(message));
            stack.push(wrap(target));
        }
        Expr::Index { target, key, .. } => {
            stack.push(wrap(key));
            stack.push(wrap(target));
        }
        Expr::If {
            test,
            then_branch,
            else_branch,
            ..
        } => {
            if let Some(eb) = else_branch {
                stack.push(wrap(eb));
            }
            stack.push(wrap(then_branch));
            stack.push(wrap(test));
        }
        Expr::Loop { body, .. } => {
            stack.push(wrap(body));
        }
        Expr::Throw(t) => {
            if let Some(ref kws) = t.keywords {
                for kw in kws.iter().rev() {
                    stack.push(wrap(&kw.value));
                }
            }
            stack.push(wrap(&t.problem));
        }
        Expr::Template(tmpl) => {
            for hole in tmpl.holes.iter().rev() {
                push_call_args_children(&hole.keywords, stack, &mut wrap);
                stack.push(wrap(&hole.value));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use flan_util::Wtf8String;

    use super::{BindingInfo, BindingKind, check_program};
    use crate::parser::{ParseError, ParseMode, parse_program};

    fn std_prelude() -> HashMap<Wtf8String, BindingInfo> {
        let mut prelude = HashMap::new();
        for name in [
            "Object", "Int", "String", "Boolean", "Array", "Record", "Function",
        ] {
            prelude.insert(
                Wtf8String::from(name),
                BindingInfo {
                    kind: BindingKind::Prelude,
                },
            );
        }
        prelude
    }

    fn std_grants() -> HashMap<Wtf8String, BindingInfo> {
        let mut grants = HashMap::new();
        grants.insert(
            Wtf8String::from("stdout"),
            BindingInfo {
                kind: BindingKind::Grant,
            },
        );
        grants
    }

    fn check_eval(src: &str) -> Result<(), ParseError> {
        let prelude = std_prelude();
        let grants = std_grants();
        let empty = HashMap::new();
        let p = parse_program(src, Some("t"), ParseMode::Eval, &prelude, &empty)?;
        check_program(
            &p,
            src,
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &grants,
            &empty,
        )
    }

    #[test]
    fn enforces_lexical_scope_and_unused_rules() {
        let prelude = std_prelude();
        let grants = std_grants();
        let empty = HashMap::new();

        // Unbound variable fails after parse/AST checks.
        let src = "x; const x = 1; => x";
        let p = parse_program(src, Some("t"), ParseMode::Eval, &prelude, &empty).unwrap();
        let err = check_program(
            &p,
            src,
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &grants,
            &empty,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Unbound variable: `x`"));

        // Self-reference inside nested block in declaration still fails.
        let src = "const x = 1; => { const x = { => x }; => x }";
        let p = parse_program(src, Some("t"), ParseMode::Eval, &prelude, &empty).unwrap();
        let err = check_program(
            &p,
            src,
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &grants,
            &empty,
        )
        .unwrap_err();
        assert!(
            err.to_string()
                .contains("Cannot use `x` in its own declaration")
        );

        // Shadowed self-name in nested block is allowed.
        let src = "const x = { const x = 2; => x }; => x";
        let p = parse_program(src, Some("t"), ParseMode::Eval, &prelude, &empty).unwrap();
        assert!(
            check_program(
                &p,
                src,
                Some("t"),
                ParseMode::Eval,
                &prelude,
                &grants,
                &empty
            )
            .is_ok()
        );

        // Ignored result in discarded block and `if`.
        let src = "{ => 1 }; => 2";
        let p = parse_program(src, Some("t"), ParseMode::Eval, &prelude, &empty).unwrap();
        let err = check_program(
            &p,
            src,
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &grants,
            &empty,
        )
        .unwrap_err();
        assert_eq!(
            err.to_string(),
            "t:1:6: Cannot use a `=>` statement in a block whose value is not used."
        );

        let src = "if (true) { => 1 }; => 2";
        let p = parse_program(src, Some("t"), ParseMode::Eval, &prelude, &empty).unwrap();
        let err = check_program(
            &p,
            src,
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &grants,
            &empty,
        )
        .unwrap_err();
        assert_eq!(
            err.to_string(),
            "t:1:16: Cannot use a `=>` statement in an `if` whose value is not used."
        );

        // Duplicate declaration fails at parse time, including prelude.
        let err = parse_program(
            "const x = 1; const x = 2; => x",
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &empty,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Cannot declare `x` twice"));

        let err = parse_program(
            "const Int = 1; => Int",
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &empty,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Cannot declare `Int` twice"));

        // Assigning to `const`, prelude import, or grant fails at parse time.
        let err = parse_program(
            "const c = 1; c = 2; => c",
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &empty,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Cannot bind `const c`"));

        let err =
            parse_program("Int = 1", Some("t"), ParseMode::Eval, &prelude, &empty).unwrap_err();
        assert!(err.to_string().contains("Cannot bind import `Int`"));

        let err =
            parse_program("stdout = 1", Some("t"), ParseMode::Eval, &prelude, &empty).unwrap_err();
        assert!(
            err.to_string()
                .contains("Cannot assign to undeclared variable `stdout`")
        );

        // Unused variable fails in Eval mode, succeeds with `unused` or in Repl.
        let src = "const a = 1; => 2";
        let p = parse_program(src, Some("t"), ParseMode::Eval, &prelude, &empty).unwrap();
        let err = check_program(
            &p,
            src,
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &grants,
            &empty,
        )
        .unwrap_err();
        assert_eq!(
            err.to_string(),
            "t:1:1: Unused variable `a`: use it, or mark it `unused`."
        );

        let src = "unused const a = 1; => a";
        let p = parse_program(src, Some("t"), ParseMode::Eval, &prelude, &empty).unwrap();
        let err = check_program(
            &p,
            src,
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &grants,
            &empty,
        )
        .unwrap_err();
        assert_eq!(
            err.to_string(),
            "t:1:8: Cannot mark `a` unused: it is used."
        );

        // Streaming error order: `1 2 "abc` reports unexpected token `2` at 1:3.
        let err =
            parse_program("1 2 \"abc", Some("t"), ParseMode::Eval, &prelude, &empty).unwrap_err();
        assert_eq!(
            err.to_string(),
            "t:1:3: Unexpected token `2`; expected an expression operator or end of statement."
        );
    }

    #[test]
    fn enforces_function_runs_unused_arguments_and_mutable_guard_rules() {
        // Adjacent function statements are mutually recursive; non-adjacent are not.
        assert!(
            check_eval(
                "fn isEven(n :: Int) :: Boolean => (n == 0) ? true : isOdd(n - 1)\n\
             fn isOdd(n :: Int) :: Boolean => (n == 0) ? false : isEven(n - 1)\n\
             => isEven(4)"
            )
            .is_ok()
        );

        // Non-adjacent function statements do not form a run: `a` cannot see `b`.
        let err = check_eval(
            "fn a() => b()\n\
             const sep = 1\n\
             fn b() => sep\n\
             => [a(), b()]",
        )
        .unwrap_err();
        assert!(err.to_string().contains("Unbound variable: `b`"));

        // Anonymous function binds `(anonymous)` inside its own body.
        assert!(check_eval("fn (n) => (n <= 1) ? 1 : n * #ident(\"(anonymous)\")(n - 1)").is_ok());

        // Top-level `fn main` is used by definition, and `unused fn main` fails.
        assert!(check_eval("fn main() :: void {}").is_ok());
        let err = check_eval("unused fn main() :: void {}").unwrap_err();
        assert!(
            err.to_string()
                .contains("Cannot mark `main` unused: it is used.")
        );

        // Self-recursive function that is never called externally is still unused.
        let err = check_eval("fn selfOnly(n) => selfOnly(n)\n=> 1").unwrap_err();
        assert!(
            err.to_string()
                .contains("Unused function `selfOnly`: use it, or mark it `unused`.")
        );

        // Unused argument vs placeholder vs `unused` argument.
        let err = check_eval("fn f(x) => 1\n=> f").unwrap_err();
        assert!(
            err.to_string()
                .contains("Unused argument `x`: use it, or mark it `unused`.")
        );
        assert!(check_eval("fn f(unused x) => 1\n=> f").is_ok());
        assert!(check_eval("fn f(-) => 1\n=> f").is_ok());

        // Guard reference counts as a read of a `const` binding.
        assert!(check_eval("const G = Int\nfn f(x :: G) :: G => x\n=> f").is_ok());

        // Last discarded `if` in a function body suggests `return`.
        let err = check_eval("fn f(c) { if (c) { => 1 } }\n=> f").unwrap_err();
        assert!(err.to_string().contains(
            "Cannot use a `=>` statement in an `if` whose value is not used; to give the function's result, use `return`."
        ));

        // Own declaration use in guard is rejected.
        let err = check_eval("const x :: x = 1\n=> x").unwrap_err();
        assert!(
            err.to_string()
                .contains("Cannot use `x` in its own declaration.")
        );

        // `MutableGuard` rejects `let` bindings in all guard positions.
        for src in [
            "let G = Int\nconst x :: G = 1\n=> x",
            "let G = Int\nlet x :: G = 1\n=> x",
            "let G = Int\nfn f(x :: G) => x\n=> f",
            "let G = Int\nfn f(x) :: G => x\n=> f",
            "let G = Int\nfn f(x) :: ?G => x\n=> f",
            // Function's own arg `G` does not shadow outer `let G` in guard position.
            "let G = Int\nfn f(G, x :: G) => [G, x]\n=> f",
            // Inner `let G` shadowing outer `const G` is still mutable.
            "unused const G = Int\n=> { let G = String; const x :: G = \"a\"; => [G, x] }",
        ] {
            let err = check_eval(src).expect_err(&format!("expected MutableGuard for {src}"));
            let formatted = err.format_with_source(Some(src), Some("t"));
            assert!(
                formatted.contains("Cannot use `G` as a guard: it is a `let` variable."),
                "for {src:?}, got {formatted:?}"
            );
        }

        // Shadowing outer `let` with inner `const` is allowed.
        assert!(
            check_eval(
                "unused let G = Int\nG = String\n=> { const G = Int; const x :: G = 3; => x }"
            )
            .is_ok()
        );

        // Prior REPL `let` binding in `top_level` is rejected as `MutableGuard`.
        let prelude = std_prelude();
        let grants = std_grants();
        let mut prior = HashMap::new();
        prior.insert(
            Wtf8String::from("G"),
            BindingInfo {
                kind: BindingKind::Let { optional: false },
            },
        );
        let src = "const x :: G = 1";
        let p = parse_program(src, Some("repl"), ParseMode::Repl, &prelude, &prior).unwrap();
        let err = check_program(
            &p,
            src,
            Some("repl"),
            ParseMode::Repl,
            &prelude,
            &grants,
            &prior,
        )
        .unwrap_err();
        assert!(
            err.format_with_source(Some(src), Some("repl"))
                .contains("Cannot use `G` as a guard: it is a `let` variable.")
        );

        // Unbound guard keeps `UnboundVariable`, not `MutableGuard`.
        let err = check_eval("fn f(x :: NoSuch) => x\n=> f").unwrap_err();
        assert!(err.to_string().contains("Unbound variable: `NoSuch`."));

        // `UnboundVariable` takes precedence over `MutableGuard` in the same program.
        let err = check_eval("let g = Int; const x :: g = u; => x").unwrap_err();
        assert!(
            err.to_string().contains("Unbound variable: `u`."),
            "got {err}"
        );
        let err = check_eval("let g = Int; fn f(unused x :: g) => u; => f").unwrap_err();
        assert!(
            err.to_string().contains("Unbound variable: `u`."),
            "got {err}"
        );

        // A `return` with a value in a `:: void` function is an error before what
        // is wrong with the value.
        let prelude = std_prelude();
        let empty = HashMap::new();
        let err = parse_program(
            "fn f() :: void { return 1 + }",
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &empty,
        )
        .unwrap_err();
        assert_eq!(
            err.to_string(),
            "t:1:18: Cannot return a value from this function."
        );
        let err = parse_program(
            "fn f() :: void { return 1; 2 + }",
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &empty,
        )
        .unwrap_err();
        assert_eq!(
            err.to_string(),
            "t:1:18: Cannot return a value from this function."
        );
    }

    #[test]
    fn enforces_class_parsing_checks_and_scoping_rules() {
        // Valid core class definitions pass parsing and all static checks.
        for src in [
            "class Point { const x :: Int; const y :: Int; constructor(x, y) {}; public sum() => x + y }\n=> Point",
            "final class Counter { let n :: Int = 0; public inc() { n += 1 }; public \"get value\"() => n }\n=> Counter",
            "class Mutual { public other() => Other }\nclass Other { public first() => Mutual }\n=> [Mutual, Other]",
            "class Helper { const a; constructor(a) {}; fn dbl(v) => v + a; public m() => dbl(1) }\n=> Helper",
            "const C = class { const ?x; constructor(?x) {}; public get() => ?x }; => C",
        ] {
            assert!(check_eval(src).is_ok(), "expected ok for {src}");
        }

        // Duplicate method, ivar/method collision, and non-overridable Object methods.
        assert!(
            check_eval("class A { public m() => 1; public m() => 2 }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot define method `m` twice.")
        );
        assert!(
            check_eval("class A { const x = 1; public x() => x }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot name method `x` like an instance variable.")
        );
        assert!(
            check_eval("class A { public hash() => 1 }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot define method `hash`: every object has a method of that name.")
        );
        assert!(
            check_eval("class A { public \"get x\"(a) => a }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot define getter `\"get x\"` with arguments")
        );
        assert!(
            check_eval("class A { public \"op *\"(a, b) => a }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot define method `\"op *\"` with these arguments")
        );

        // Constructor definite assignment, double assignment, and use before assignment.
        assert!(
            check_eval(
                "class A { const x; constructor(a) { if (a) { x = 1 } }; public m() => x }; => A"
            )
            .unwrap_err()
            .to_string()
            .contains(
                "Instance variable `x` is not assigned on every path through the constructor."
            )
        );
        assert!(
            check_eval(
                "class A { const x; constructor() { x = 1; x = 2 }; public m() => x }; => A"
            )
            .unwrap_err()
            .to_string()
            .contains("Cannot assign instance variable `x` twice.")
        );
        assert!(
            check_eval("class A { const x; const y; constructor() { x = y; y = 1 }; public m() => [x, y] }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot use instance variable `y` before it is assigned.")
        );
        assert!(
            check_eval("class A { const x = 1; public m() { x = 2 } }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot assign to instance variable `x` outside the constructor.")
        );

        // Guard rules and UnusedBindings inside classes.
        assert!(
            check_eval("class A { const G = Int; public f(x :: G) => [G, x] }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot use instance variable `G` in a method's guard.")
        );
        assert!(
            check_eval("class A { let G = Int; const x :: G = 1; public m() => [G, x] }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot use `G` as a guard: it is a `let` variable.")
        );
        assert!(
            check_eval("class A { const x = 1 }; => A")
                .unwrap_err()
                .to_string()
                .contains("Unused instance variable `x`: use it, or mark it `unused`.")
        );
        assert!(
            check_eval("class A { public m() => 1 }; => 2")
                .unwrap_err()
                .to_string()
                .contains("Unused class `A`: use it, or mark it `unused`.")
        );

        // `class (` at statement level begins a class (missing name/`extends`/`{`),
        // while expression-level `class(` parses a class-side message application.
        for bad_stmt in [
            "class (1)",
            "class ( { }",
            "class (*m)",
            "class C { public m() { class(1) } }; => C",
        ] {
            let err = check_eval(bad_stmt).unwrap_err().to_string();
            assert!(
                err.contains("Unexpected token `(`; expected a class's name, `extends`, or `{`."),
                "{bad_stmt}: {err}"
            );
        }
        assert!(
            check_eval("const x = class (1); => x")
                .unwrap_err()
                .to_string()
                .contains("Cannot use `class.<name>` outside a class's body.")
        );
        assert!(
            check_eval("class C { public m() => class(1) }; => C")
                .unwrap_err()
                .to_string()
                .contains("Unexpected token `1`; expected `*`.")
        );

        // In a constructor's nested function or block, a declaration hiding an
        // instance variable hides it in its own initializer/guard/header too
        // (`ClassChecks.#analyze` / `AstWalk.firstOf`).
        for shadowed_case in [
            "class C { const x; constructor() { fn g() { let x = [1, x]; return x } } }; => C",
            "class C { const x; constructor() { fn g() { const x = [1, x]; return x } } }; => C",
            "class C { const x; constructor() { fn g() { fn x(p :: x) => p; return x } } }; => C",
            "class C { const x; constructor() { fn g() { const x :: x = 1; return x } } }; => C",
            "class C { const x; constructor() { fn g() { const a = x; const x = 1; return [a, x] } } }; => C",
            "class C { const x; constructor() { fn g() { const a = x; fn x() => 1; return [a, x] } } }; => C",
        ] {
            let err = check_eval(shadowed_case).unwrap_err().to_string();
            assert!(
                err.contains(
                    "Instance variable `x` has no initializer, and no constructor assigns it."
                ),
                "{shadowed_case}: {err}"
            );
        }
        // A reference before a later block header still sees the unassigned ivar.
        assert!(
            check_eval("class C { const x; constructor() { fn g() { const a = 1; x; const x = 2; return [a, x] } } }; => C")
                .unwrap_err()
                .to_string()
                .contains("Cannot use instance variable `x` before it is assigned.")
        );
    }

    #[test]
    fn analyzes_deep_constructor_bodies_iteratively_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                const DEPTH: usize = 20_000;

                // 1. 20,000 nested `if (c) { ... }` levels.
                let mut nested_if = String::with_capacity(DEPTH * 11 + 128);
                nested_if.push_str("class A { const x; constructor(c) { ");
                for _ in 0..DEPTH {
                    nested_if.push_str("if (c) { ");
                }
                nested_if.push_str("x = 1 ");
                for _ in 0..DEPTH {
                    nested_if.push_str("} ");
                }
                nested_if.push_str("}; public m() => x }; => A");
                let err = check_eval(&nested_if).unwrap_err().to_string();
                assert!(
                    err.contains("Instance variable `x` is not assigned on every path"),
                    "nested if: {err}"
                );

                // 2. 20,000 nested `{ ... }` block levels.
                let mut nested_blocks = String::with_capacity(DEPTH * 4 + 128);
                nested_blocks.push_str("class A { const x; constructor() { ");
                for _ in 0..DEPTH {
                    nested_blocks.push_str("{ ");
                }
                nested_blocks.push_str("x = 1 ");
                for _ in 0..DEPTH {
                    nested_blocks.push_str("} ");
                }
                nested_blocks.push_str("}; public m() => x }; => A");
                check_eval(&nested_blocks).expect("20k nested blocks should check cleanly");

                // 3. 20,000-link `else if` chain.
                let mut else_if_chain = String::with_capacity(DEPTH * 24 + 128);
                else_if_chain.push_str("class A { const x; constructor(c) { if (c) { x = 1 } ");
                for _ in 0..DEPTH {
                    else_if_chain.push_str("else if (c) { x = 1 } ");
                }
                else_if_chain.push_str("else { x = 1 } }; public m() => x }; => A");
                check_eval(&else_if_chain).expect("20k else-if chain should check cleanly");
            })
            .expect("spawn 1 MiB thread");
        handle
            .join()
            .expect("1 MiB thread finished without stack overflow");
    }

    #[test]
    fn checks_extends_and_super_syntax_and_rules() {
        // Valid `extends` operands and `super` calls/getters.
        for ok in [
            "class A {}; unused class B extends A {}",
            "class A {}; unused class B extends (true ? A : Object) {}",
            "fn pick(x) => x; class A {}; unused class B extends pick(A) {}",
            "class A { public m() => 1 }; unused class B extends A { constructor() { super() }; public m() => super.m() }",
            "class A { public \"get k\"() => 1 }; unused class B extends A { public \"get k\"() => super.k }",
            "class A {}; unused class B extends A { constructor(c) { if (c) { super() } else { super() } } }",
            "class A {}; unused class B extends A { constructor() { unused class Inner extends A { constructor() { super() } } } }",
            "class A {}; unused class B extends A { public m() { unused class Inner extends A { constructor() { super() } }; return 1 } }",
        ] {
            check_eval(ok).unwrap_or_else(|e| panic!("expected ok for `{ok}`, got {e}"));
        }

        // Rejected `extends` and `super` forms.
        for (src, expected) in [
            ("unused class B extends A + B {}", "expected `{`"),
            (
                "unused class B extends if (true) { Object } else { Object } {}",
                "Cannot use an `if` as an operand without parentheses.",
            ),
            ("super.x", "Cannot use `super` outside a class's body."),
            (
                "class A {}; class B extends A { public m() => super }",
                "Cannot use `super` except as `super(...)` or `super.<name>`.",
            ),
            (
                "class A {}; class B extends A { constructor() { super(*#.x()) } }",
                "Cannot apply a message to `super`",
            ),
            (
                "class A {}; class B extends A { public m() => super.m(*#.x()) }",
                "Cannot apply a message in a method call",
            ),
            (
                "class A {}; class B extends A { public m() { super.x = 1 } }",
                "Cannot assign to `super.x`.",
            ),
            (
                "class A {}; class B extends A { public m() { super.x += 1 } }",
                "Cannot assign to `super.x`.",
            ),
            (
                "class A {}; class B extends A { public m() { super() } }",
                "Cannot call `super(...)` outside the constructor.",
            ),
            (
                "class A {}; class B extends A { fn h() { super() }; public m() => h() }",
                "Cannot call `super(...)` outside the constructor.",
            ),
            (
                "class A {}; class B extends A { public m() { fn f() { super() }; return f() } }",
                "Cannot call `super(...)` outside the constructor.",
            ),
            (
                "class A {}; class B extends A { constructor() { super(); super() } }",
                "Cannot call `super(...)` twice.",
            ),
            (
                "class A {}; class B extends A { constructor(c) { if (c) { super() } } }",
                "The constructor does not call `super(...)` on every path.",
            ),
            (
                "class A {}; class B extends A { constructor() { while (true) { super() } } }",
                "Cannot call `super(...)` here",
            ),
            (
                "class A {}; class B extends A { constructor() { const f = fn () => super(); f() } }",
                "Cannot call `super(...)` here",
            ),
            (
                "class A {}; class B extends A { const x = super() }",
                "Cannot call `super(...)` here",
            ),
        ] {
            let err = check_eval(src).unwrap_err().to_string();
            assert!(
                err.contains(expected),
                "for `{src}` expected `{expected}`, got `{err}`"
            );
        }
    }

    #[test]
    fn locates_constructor_redeclarations_at_name_and_orders_unbound_vars_like_js() {
        // Declared-name locations (#234): `const`, `let ?`, `fn`, `class`, `#ident(...)`.
        for (src, expected_col) in [
            ("class A { const x; constructor(a) { const x = a } }", 43),
            (
                "class A { const x; constructor(a) { const y = a; x = y; let ?x = a } }",
                62,
            ),
            (
                "class A { const x; constructor(a) { x = a; fn f() => 1; fn x() => f() } }",
                60,
            ),
            (
                "class A { const x = 1; constructor() { if (x == 1) { class x {} } } }",
                60,
            ),
            (
                "class A { const x = 1; constructor() { void; const #ident(\"x\") = 1 } }",
                52,
            ),
        ] {
            let err = check_eval(src).unwrap_err().to_string();
            assert_eq!(
                err,
                format!(
                    "t:1:{expected_col}: Cannot declare `x` in the constructor: it is an instance variable's name."
                ),
                "source: {src}"
            );
        }

        // Unbound-variable walk order matches JS `FreeVariables`:
        // ivar guards -> constructor (including ivar initializers) -> methods -> helpers.
        for (src, expected_name) in [
            ("class { unused const ?w = x; unused fn f0() { z } }", "x"),
            ("class { unused fn f0() { z }; unused const ?w = x }", "x"),
            ("class { unused fn f0() { z }; public m() { y } }", "y"),
            (
                "class { public m() { y }; unused const w :: ?G = x; unused fn f0() { z } }",
                "G",
            ),
            (
                "class { public m() { y }; unused const ?w = x; unused fn f0() { z } }",
                "x",
            ),
            (
                "class { unused fn f0() { z }; public m() :: R => y; constructor() { w } }",
                "w",
            ),
        ] {
            let err = check_eval(src)
                .unwrap_err()
                .format_with_source(Some(src), Some("t"));
            assert!(
                err.contains(&format!("Unbound variable: `{expected_name}`.")),
                "for `{src}` expected unbound `{expected_name}`, got `{err}`"
            );
        }
    }

    #[test]
    fn parses_and_checks_statics_class_refs_and_member_classes() {
        for ok in [
            "class C { static const K = 1; static let n = 0; static { n += K }; static fn h() => n; static public get() => h(); public read() => [class.K, class.n, class.get(), class.h(), class(*#.get())] }; => C.get()",
            "class Base { static const K = 1; static final public id() => K; static public m() => K }; class Sub extends Base { static public m() => super.m() + 1 }; => Sub.m()",
            "class Outer { const x = 1; static const S = 2; class Inner { public f() => [x, Outer.S] }; static class SInner { static public g() => Outer.S }; public make() => new Inner().f(); static public smake() => SInner.g() }; => [new Outer().make(), Outer.smake()]",
            "class Outer { final class A {}; static final class B {}; public f() => [A, class.B] }; => new Outer().f()",
        ] {
            check_eval(ok).unwrap_or_else(|e| panic!("expected ok for `{ok}`, got `{e}`"));
        }

        for (src, expected) in [
            (
                "class A { static {}; static { \"",
                "t:1:22: Cannot define a class's static block twice.",
            ),
            (
                "class A { static { return \"",
                "t:1:11: Cannot use `return` in a static block.",
            ),
            (
                "class A { class I {}; class I { \"",
                "t:1:23: Cannot declare `I` twice.",
            ),
            (
                "class A { class {} }",
                "Cannot declare a member class without a name.",
            ),
            (
                "class A { public static m() => 1 }",
                "Cannot use `static` after `public`: it comes first, as in `static public`.",
            ),
            (
                "class A { fn static h() => 1 }",
                "Cannot use `static` after `fn`: it comes first, as in `static fn`.",
            ),
            (
                "class A { class static I {} }",
                "Cannot use `static` after `class`: it comes first, as in `static class`.",
            ),
            (
                "class A { final static public m() => 1 }",
                "Cannot use `static` after `final`: it comes first, as in `static final`.",
            ),
            (
                "class A { let x = 1; static public m() => x }",
                "Cannot use instance variable `x` in the class's static code.",
            ),
            (
                "class A { static let k = 1; public m() => k }",
                "Cannot use static variable `k` outside the class's static code.",
            ),
            (
                "class A { static let n = 0; public m() { class.n = 1 } }",
                "Cannot assign to `class.n`.",
            ),
            (
                "=> class.x",
                "Cannot use `class.<name>` outside a class's body.",
            ),
            (
                "class A { static const K = J; static const J = 1 }",
                "Cannot use static variable `J` before it is assigned.",
            ),
            (
                "class A { static const K = 1; static fn h() => K; static const J = h() }",
                "Cannot use static helper function `h` before every static variable is assigned.",
            ),
        ] {
            let err = check_eval(src).unwrap_err().to_string();
            assert!(
                err.contains(expected),
                "for `{src}` expected `{expected}`, got `{err}`"
            );
        }
    }

    #[test]
    fn parses_and_checks_doc_comments_sections_and_module_exports() {
        let check_mode = |src: &str, mode: ParseMode| -> Result<flan_ast::Program, ParseError> {
            let mut prelude = HashMap::new();
            for name in ["Object", "Int"] {
                prelude.insert(
                    Wtf8String::from(name),
                    BindingInfo {
                        kind: BindingKind::Prelude,
                    },
                );
            }
            let empty = HashMap::new();
            let prog = crate::parse_program(src, Some("mod.flan"), mode, &prelude, &empty)?;
            check_program(&prog, src, Some("mod.flan"), mode, &prelude, &empty, &empty)?;
            Ok(prog)
        };

        // Valid doc comments: file doc, declarations, functions with sections,
        // fenced code block in doc comment, class & members, module exports.
        let mod_src = "\
---
Module overview.

```
* args:
  * ignored: inside fence
```
---

---
Constant doc.
---
export const ANSWER = 42

---
Adds two ints.

* args:
  * a: First value.
  * b: Second value.
* returns: The sum.
---
export fn add(a, b) => a + b

---
A documented class.
---
export class Box {
  ---
  Inner value.
  ---
  const v

  ---
  Makes a box.

  * args:
    * v: Value.
  ---
  constructor(v) {}

  ---
  Reads the value.

  * returns: The value.
  ---
  public get() => v
}
";
        let prog = check_mode(mod_src, ParseMode::Module).expect("valid module");
        assert_eq!(prog.exports.len(), 3);
        assert_eq!(prog.exports[0].as_str(), Some("ANSWER"));
        assert_eq!(prog.exports[1].as_str(), Some("add"));
        assert_eq!(prog.exports[2].as_str(), Some("Box"));

        // Optional result guard skips `* returns:` void check.
        check_mode(
            "---\nDoc.\n* returns: Maybe.\n---\nexport fn maybe() :: ?Int {}\n",
            ParseMode::Module,
        )
        .expect("optional result guard allows `* returns:` on empty body");

        // Doc comment attachment and section errors.
        for (src, mode, expected) in [
            (
                "const a = 0\n---\nDoc.\n---\n\nconst x = a\n=> x",
                ParseMode::Program,
                "Cannot have a blank line between a doc comment and what it documents.",
            ),
            (
                "---\nDoc.\n---\n// gap\nconst x = 1\n=> x",
                ParseMode::Program,
                "Cannot have a comment between a doc comment and what it documents.",
            ),
            (
                "---\nDoc.\n---",
                ParseMode::Program,
                "A doc comment must be followed by what it documents.",
            ),
            (
                "---\nFirst.\n---\n---\nSecond.\n---\nconst x = 1\n=> x",
                ParseMode::Program,
                "A doc comment must be followed by what it documents.",
            ),
            (
                "---\nBad.\n---\n1 + 2",
                ParseMode::Program,
                "Unexpected doc comment;",
            ),
            (
                "class A {\n  ---\n  Bad.\n  ---\n  static {}\n}\n=> A",
                ParseMode::Program,
                "Unexpected doc comment;",
            ),
            (
                "---\nDoc.\n* args:\n  * b: Wrong.\n---\nfn f(a) => a\n=> f",
                ParseMode::Program,
                "Expected the argument `a` in `* args:`; got `b`.",
            ),
            (
                "---\nDoc.\n* returns: Bad.\n---\nfn f() :: void {}\n=> f",
                ParseMode::Program,
                "Cannot use `* returns:` in the doc comment of a function whose result guard is `:: void`",
            ),
            (
                "class A {\n  ---\n  Bad.\n  * returns: Nope.\n  ---\n  constructor() {}\n}\n=> A",
                ParseMode::Program,
                "Cannot use `* returns:` in the doc comment of a constructor",
            ),
            (
                "export const X = 1",
                ParseMode::Program,
                "Cannot use `export` except at the top level of a module.",
            ),
            (
                "export let x = 1",
                ParseMode::Module,
                "Cannot export a `let`: an import binds a `const`.",
            ),
            (
                "export 1 + 2",
                ParseMode::Module,
                "Cannot export anything but a `const`, a function statement, or a class statement.",
            ),
            (
                "=> 1",
                ParseMode::Module,
                "Cannot use a `=>` statement at a module's top level: a module gives what it exports.",
            ),
        ] {
            let err = check_mode(src, mode).unwrap_err().to_string();
            assert!(
                err.contains(expected),
                "for `{src}` expected `{expected}`, got `{err}`"
            );
        }
    }

    #[test]
    fn parses_and_checks_deeply_nested_static_classes_iteratively_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let depth = 1_000usize;
                let mut src = String::from("unused class Root { ");
                for i in 0..depth {
                    src.push_str(&format!("unused static class C{i} {{ "));
                }
                src.push_str("unused class Leaf {}");
                for _ in 0..=depth {
                    src.push_str(" }");
                }
                check_eval(&src)
                    .expect("1000 nested static classes parse and check on 1 MiB stack");
            })
            .expect("spawn 1 MiB thread");
        handle
            .join()
            .expect("1 MiB thread finished without stack overflow");
    }
}
