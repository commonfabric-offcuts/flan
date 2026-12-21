//! Iterative post-parse AST checks for Flan, based on the JS reference's
//! `LoopBreaks`, `IgnoredResults`, `OwnDeclarationUses`, `UnusedBindings`, and
//! `Translator`'s unbound-variable check.

use std::collections::{HashMap, HashSet};

use flan_ast::{
    ArrayItem, CallArg, Expr, FnDef, GuardRef, IndexedValue, KeywordArgValue, MessageName,
    PickleTag, Program, RecordItem, RecordKey, RecordValue, ResultGuard, Statement,
};
use flan_data_model::{Problem, RuntimeError};
use flan_fval1::{SyntaxError, SyntaxLocation};
use flan_util::{Span, Wtf8String, is_identifier, position_of};

use crate::parser::{ParseError, ParseMode, breaker_name_of, reference_text_of};

/// Kind of binding in a lexical scope.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum BindingKind {
    /// Universal prelude import or `intrinsics` (top-level; cannot be
    /// redeclared at top level or assigned).
    Prelude,
    /// Command-line prelude or program namespace import (`base`, `dataFormats`,
    /// `errors`, `implementation`, `tty`, or user `import ns from ...`).
    Namespace {
        /// Import source URI (e.g. `core:tty`).
        source: Wtf8String,
    },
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
}

/// Metadata for a single binding in scope.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BindingInfo {
    /// Whether the binding is prelude, namespace, grant, `const`, `let`, or
    /// `function`.
    pub kind: BindingKind,
}

/// Snapshot of known outer bindings (prelude, grants, or persistent REPL
/// session bindings).
pub type ScopeBindings = HashMap<Wtf8String, BindingInfo>;

/// Grants that `flan` provides in JS but are not implemented in this core
/// slice yet.
const UNSUPPORTED_GRANTS: &[&str] = &["stdin", "fileSystem", "vats", "terminal", "debugger"];

const BREAK_BREAK: &str = "break break";
const BREAK_CONTINUE: &str = "break continue";

fn is_loop_breaker(name: &Wtf8String) -> bool {
    matches!(name.as_str(), Some(BREAK_BREAK | BREAK_CONTINUE))
}

/// Runs Flan's post-parse static checks on `program` in the JS reference's
/// order:
/// 1. `LoopBreaks`: no unnamed `break`/`continue` outside a loop in its own
///    function.
/// 2. `IgnoredResults`: no `=>` result or `break` with a value in a construct
///    whose value is discarded.
/// 3. `OwnDeclarationUses`: no reference or assignment to a name inside its
///    own `const`/`let` guard or initializer (including through nested blocks).
/// 4. `UnusedBindings`: every local binding (`const`, `let`, `fn`, argument,
///    catch name, import) is read unless marked `unused`, and `unused`-marked
///    bindings are not read (top-level REPL bindings without `unused`, top-level
///    REPL imports, and top-level `fn main` are exempt).
/// 5. Unbound-variable check against `prelude`, `grants`, `top_level`, and
///    `program.imports`.
pub fn check_program(
    program: &Program,
    source: &str,
    path: Option<&str>,
    mode: ParseMode,
    prelude: &ScopeBindings,
    grants: &ScopeBindings,
    top_level: &ScopeBindings,
) -> Result<(), ParseError> {
    check_loop_breaks(program, source, path)?;
    check_ignored_results(program, source, path)?;
    check_own_declaration_uses(program, source, path)?;
    check_unused_bindings(program, source, path, mode)?;
    check_unbound_variables(program, prelude, grants, top_level)?;
    Ok(())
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
        if matches!(stmts[i], Statement::Fn(_)) {
            let start = i;
            while i < stmts.len() && matches!(stmts[i], Statement::Fn(_)) {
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
// 1. LoopBreaks (iterative)
// ---------------------------------------------------------------------------

enum LoopBreakWork<'a> {
    Stmt(&'a Statement),
    FnRun(&'a [Statement]),
    FnDef(&'a FnDef),
    Expr(&'a Expr),
    Declare(Wtf8String),
    PushScope,
    PopScope,
    EnterFn {
        fn_def: &'a FnDef,
    },
    ExitFn {
        saved_scopes: Vec<HashSet<Wtf8String>>,
        saved_loop_outside: bool,
    },
}

fn check_loop_breaks(
    program: &Program,
    source: &str,
    path: Option<&str>,
) -> Result<(), ParseError> {
    let mut scopes: Vec<HashSet<Wtf8String>> = vec![HashSet::new()];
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

    let is_in_scope = |name: &Wtf8String, scopes: &[HashSet<Wtf8String>]| -> bool {
        scopes.iter().rev().any(|s| s.contains(name))
    };

    let format_loop_break_err = |ref_name: &Wtf8String,
                                 span: &Span,
                                 args: &[CallArg],
                                 scopes: &[HashSet<Wtf8String>],
                                 loop_outside: bool|
     -> ParseError {
        let word = if ref_name.as_str() == Some(BREAK_BREAK) {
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
            && let CallArg::Positional(Expr::Var { name: val_name, .. }) = &args[0]
            && let Some(s) = val_name.as_str()
            && is_identifier(s)
            && is_in_scope(&breaker_name_of(val_name), scopes)
        {
            format!("; to break the block `{s}`, write `break {s} <value>` or `break {s}`")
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
            LoopBreakWork::PushScope => scopes.push(HashSet::new()),
            LoopBreakWork::PopScope => {
                scopes.pop();
            }
            LoopBreakWork::Declare(name) => {
                if let Some(top) = scopes.last_mut() {
                    top.insert(name);
                }
            }
            LoopBreakWork::FnRun(run) => {
                for stmt in run {
                    if let Statement::Fn(f) = stmt
                        && let Some(ref n) = f.name
                        && let Some(top) = scopes.last_mut()
                    {
                        top.insert(n.clone());
                    }
                }
                for stmt in run.iter().rev() {
                    if let Statement::Fn(f) = stmt {
                        stack.push(LoopBreakWork::FnDef(f));
                    }
                }
            }
            LoopBreakWork::FnDef(fn_def) => {
                // Guards are checked in outer scope, then body in inner function scope.
                stack.push(LoopBreakWork::EnterFn { fn_def });
                // GuardRefs cannot contain loop breaks directly (they are identifiers),
                // but check `EnterFn` directly.
            }
            LoopBreakWork::EnterFn { fn_def } => {
                let loop_here = is_in_scope(&Wtf8String::from(BREAK_BREAK), &scopes)
                    || is_in_scope(&Wtf8String::from(BREAK_CONTINUE), &scopes);
                let mut inner_scope = HashSet::new();
                for s in &scopes {
                    for n in s {
                        if !is_loop_breaker(n) {
                            inner_scope.insert(n.clone());
                        }
                    }
                }
                if let Some(ref n) = fn_def.name {
                    inner_scope.insert(n.clone());
                }
                for p in &fn_def.params {
                    if let Some(ref n) = p.name {
                        inner_scope.insert(n.clone());
                    }
                }
                let saved_scopes = std::mem::replace(&mut scopes, vec![inner_scope]);
                let saved_loop_outside = loop_outside;
                loop_outside = loop_outside || loop_here;
                stack.push(LoopBreakWork::ExitFn {
                    saved_scopes,
                    saved_loop_outside,
                });
                stack.push(LoopBreakWork::Expr(&fn_def.body));
            }
            LoopBreakWork::ExitFn {
                saved_scopes,
                saved_loop_outside,
            } => {
                scopes = saved_scopes;
                loop_outside = saved_loop_outside;
            }
            LoopBreakWork::Stmt(stmt) => match stmt {
                Statement::Const { name, value, .. } => {
                    stack.push(LoopBreakWork::Declare(name.clone()));
                    stack.push(LoopBreakWork::Expr(value));
                }
                Statement::Let { name, value, .. } => {
                    stack.push(LoopBreakWork::Declare(name.clone()));
                    if let Some(init) = value {
                        stack.push(LoopBreakWork::Expr(init));
                    }
                }
                Statement::Assign { value, .. } => stack.push(LoopBreakWork::Expr(value)),
                Statement::Expr(e) => stack.push(LoopBreakWork::Expr(e)),
                Statement::Fn(f) => stack.push(LoopBreakWork::FnDef(f)),
            },
            LoopBreakWork::Expr(expr) => match expr {
                Expr::Var { name, span } => {
                    if is_loop_breaker(name) && !is_in_scope(name, &scopes) {
                        return Err(format_loop_break_err(
                            name,
                            span,
                            &[],
                            &scopes,
                            loop_outside,
                        ));
                    }
                }
                Expr::MethodCall {
                    target, name, args, ..
                } => {
                    if name.as_str() == Some("break")
                        && let Expr::Var {
                            name: tname,
                            span: tspan,
                        } = target.as_ref()
                        && is_loop_breaker(tname)
                        && !is_in_scope(tname, &scopes)
                    {
                        return Err(format_loop_break_err(
                            tname,
                            tspan,
                            args,
                            &scopes,
                            loop_outside,
                        ));
                    }
                    push_expr_children(expr, &mut stack, LoopBreakWork::Expr);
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
                Expr::Fn(fn_def) => {
                    stack.push(LoopBreakWork::FnDef(fn_def));
                }
                Expr::Try {
                    body,
                    catch_binding,
                    handler,
                    finally_block,
                    ..
                } => {
                    if let Some(fin) = finally_block {
                        stack.push(LoopBreakWork::Expr(fin));
                    }
                    if let Some(h) = handler {
                        stack.push(LoopBreakWork::PopScope);
                        stack.push(LoopBreakWork::Expr(h));
                        if let Some(cb) = catch_binding {
                            stack.push(LoopBreakWork::Declare(cb.name.clone()));
                        }
                        stack.push(LoopBreakWork::PushScope);
                    }
                    stack.push(LoopBreakWork::Expr(body));
                }
                other => push_expr_children(other, &mut stack, LoopBreakWork::Expr),
            },
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 2. IgnoredResults (iterative)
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

fn naming_of(breaker_name: Option<&Wtf8String>) -> IgnoredConstruct {
    let Some(b) = breaker_name else {
        return IgnoredConstruct::Block;
    };
    if b.as_str() == Some(BREAK_BREAK) {
        return IgnoredConstruct::While;
    }
    if b.as_str() == Some(BREAK_CONTINUE) {
        return IgnoredConstruct::Block;
    }
    if let Some(s) = b.as_str()
        && let Some(rest) = s.strip_prefix("break ")
        && rest != "return"
    {
        return IgnoredConstruct::NamedBlock(Wtf8String::from(rest));
    }
    // Non-UTF-8 breaker name starting with "break ".
    let bytes = b.as_bytes();
    if bytes.starts_with(b"break ") {
        let rest = b.slice_code_points("break ".len(), b.code_point_len());
        if rest.as_str() != Some("return") {
            return IgnoredConstruct::NamedBlock(rest);
        }
    }
    IgnoredConstruct::Block
}

fn format_ignored_result(
    is_result: bool,
    construct: &IgnoredConstruct,
    last_in_function: bool,
) -> String {
    let text = if is_result {
        match construct {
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
        }
    } else {
        match construct {
            IgnoredConstruct::While => {
                "Cannot `break` with a value out of a `while` whose value is not used".to_string()
            }
            IgnoredConstruct::NamedBlock(name) => {
                let shown = reference_text_of(name);
                format!(
                    "Cannot `break {shown}` with a value out of `block {shown}`, whose value is not used"
                )
            }
            _ => "Cannot break with a value out of a block whose value is not used".to_string(),
        }
    };
    if last_in_function {
        format!("{text}; to give the function's result, use `return`.")
    } else {
        format!("{text}.")
    }
}

enum IgnoredWork<'a> {
    Stmt(&'a Statement, bool, bool), // (stmt, is_continue_block, last_in_fn)
    FnRun(&'a [Statement]),
    FnDef(&'a FnDef),
    Expr(&'a Expr, Option<Discard>, bool), // (expr, discard, is_fn_body)
    Bind(Wtf8String, Option<bool>),        // Some(discarded) for breaker, None for shadow
    PushScope,
    PopScope,
}

fn check_ignored_results(
    program: &Program,
    source: &str,
    path: Option<&str>,
) -> Result<(), ParseError> {
    let mut scopes: Vec<HashMap<Wtf8String, Option<bool>>> = vec![HashMap::new()];
    for imp in &program.imports {
        for b in &imp.bindings {
            scopes[0].insert(b.name.clone(), None);
        }
    }
    let mut stack: Vec<IgnoredWork<'_>> = Vec::new();

    if program.is_single_expr {
        if let Some(Statement::Expr(e)) = program.statements.first() {
            stack.push(IgnoredWork::Expr(e, None, false));
        }
    } else {
        if let Some(res) = &program.result {
            stack.push(IgnoredWork::Expr(&res.expr, None, false));
        }
        push_stmts_with_fn_runs(
            &program.statements,
            &mut stack,
            |s| IgnoredWork::Stmt(s, false, false),
            IgnoredWork::FnRun,
        );
    }

    let lookup_breaker =
        |name: &Wtf8String, scopes: &[HashMap<Wtf8String, Option<bool>>]| -> Option<bool> {
            for scope in scopes.iter().rev() {
                if let Some(&entry) = scope.get(name) {
                    return entry;
                }
            }
            None
        };

    while let Some(item) = stack.pop() {
        match item {
            IgnoredWork::PushScope => scopes.push(HashMap::new()),
            IgnoredWork::PopScope => {
                scopes.pop();
            }
            IgnoredWork::Bind(name, entry) => {
                if let Some(top) = scopes.last_mut() {
                    top.insert(name, entry);
                }
            }
            IgnoredWork::FnRun(run) => {
                for stmt in run {
                    if let Statement::Fn(f) = stmt
                        && let Some(ref n) = f.name
                        && let Some(top) = scopes.last_mut()
                    {
                        top.insert(n.clone(), None);
                    }
                }
                for stmt in run.iter().rev() {
                    if let Statement::Fn(f) = stmt {
                        stack.push(IgnoredWork::FnDef(f));
                    }
                }
            }
            IgnoredWork::FnDef(fn_def) => {
                stack.push(IgnoredWork::PopScope);
                let is_block = matches!(fn_def.body.as_ref(), Expr::Block { .. });
                stack.push(IgnoredWork::Expr(&fn_def.body, None, is_block));
                for p in &fn_def.params {
                    if let Some(ref n) = p.name {
                        stack.push(IgnoredWork::Bind(n.clone(), None));
                    }
                }
                if let Some(ref n) = fn_def.name {
                    stack.push(IgnoredWork::Bind(n.clone(), None));
                }
                stack.push(IgnoredWork::PushScope);
            }
            IgnoredWork::Stmt(stmt, is_continue, last_in_fn) => match stmt {
                Statement::Const { name, value, .. } => {
                    stack.push(IgnoredWork::Bind(name.clone(), None));
                    stack.push(IgnoredWork::Expr(value, None, false));
                }
                Statement::Let { name, value, .. } => {
                    stack.push(IgnoredWork::Bind(name.clone(), None));
                    if let Some(v) = value {
                        stack.push(IgnoredWork::Expr(v, None, false));
                    }
                }
                Statement::Assign { value, .. } => {
                    stack.push(IgnoredWork::Expr(value, None, false));
                }
                Statement::Expr(e) => {
                    let construct = if is_continue && matches!(e, Expr::If { .. }) {
                        Some(IgnoredConstruct::While)
                    } else {
                        None
                    };
                    let pass_fn_body = last_in_fn && matches!(e, Expr::Block { breaker: None, .. });
                    stack.push(IgnoredWork::Expr(
                        e,
                        Some(Discard {
                            construct,
                            last_in_function: last_in_fn,
                        }),
                        pass_fn_body,
                    ));
                }
                Statement::Fn(f) => stack.push(IgnoredWork::FnDef(f)),
            },
            IgnoredWork::Expr(expr, discard, is_fn_body) => match expr {
                Expr::Block {
                    breaker,
                    statements,
                    result,
                    ..
                } => {
                    if let Some(ref d) = discard
                        && let Some(res) = result
                    {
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
                            .unwrap_or_else(|| naming_of(breaker.as_ref()));
                        let msg = format_ignored_result(true, &construct, d.last_in_function);
                        return Err(syn_err_at(source, path, at.span(), msg));
                    }

                    stack.push(IgnoredWork::PopScope);
                    if let Some(res) = result {
                        stack.push(IgnoredWork::Expr(&res.expr, None, false));
                    }
                    let is_continue =
                        breaker.as_ref().and_then(|b| b.as_str()) == Some(BREAK_CONTINUE);
                    let last_idx = statements.len().saturating_sub(1);
                    // Group consecutive `Statement::Fn` runs while preserving index for `last_in_fn`.
                    let mut ranges: Vec<(usize, usize, bool)> = Vec::new();
                    let mut i = 0;
                    while i < statements.len() {
                        if matches!(statements[i], Statement::Fn(_)) {
                            let start = i;
                            while i < statements.len() && matches!(statements[i], Statement::Fn(_))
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
                            stack.push(IgnoredWork::Stmt(&statements[start], is_continue, is_last));
                        }
                    }
                    if let Some(b) = breaker {
                        stack.push(IgnoredWork::Bind(b.clone(), Some(discard.is_some())));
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
                Expr::Try {
                    body,
                    catch_binding,
                    handler,
                    finally_block,
                    ..
                } => {
                    let branch_discard = discard.map(|d| Discard {
                        construct: d.construct.or(Some(IgnoredConstruct::Try)),
                        last_in_function: d.last_in_function,
                    });
                    if let Some(fin) = finally_block {
                        stack.push(IgnoredWork::Expr(
                            fin,
                            Some(Discard {
                                construct: Some(IgnoredConstruct::Finally),
                                last_in_function: false,
                            }),
                            false,
                        ));
                    }
                    if let Some(h) = handler {
                        stack.push(IgnoredWork::PopScope);
                        stack.push(IgnoredWork::Expr(h, branch_discard.clone(), false));
                        if let Some(cb) = catch_binding {
                            stack.push(IgnoredWork::Bind(cb.name.clone(), None));
                        }
                        stack.push(IgnoredWork::PushScope);
                    }
                    stack.push(IgnoredWork::Expr(body, branch_discard, false));
                }
                Expr::Fn(fn_def) => {
                    stack.push(IgnoredWork::FnDef(fn_def));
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
                        && lookup_breaker(tname, &scopes) == Some(true)
                    {
                        let construct = naming_of(Some(tname));
                        let msg = format_ignored_result(false, &construct, false);
                        return Err(syn_err_at(source, path, span, msg));
                    }
                    push_expr_children(expr, &mut stack, |e| IgnoredWork::Expr(e, None, false));
                }
                other => {
                    push_expr_children(other, &mut stack, |e| IgnoredWork::Expr(e, None, false));
                }
            },
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 3. OwnDeclarationUses (iterative)
// ---------------------------------------------------------------------------

enum OwnUseWork<'a> {
    Stmt(&'a Statement),
    FnRun(&'a [Statement]),
    FnDef(&'a FnDef),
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
                    if let Statement::Fn(f) = stmt
                        && let Some(ref n) = f.name
                        && let Some(top) = block_shadows.last_mut()
                    {
                        top.insert(n.clone());
                    }
                }
                for stmt in run.iter().rev() {
                    if let Statement::Fn(f) = stmt {
                        stack.push(OwnUseWork::FnDef(f));
                    }
                }
            }
            OwnUseWork::FnDef(fn_def) => {
                stack.push(OwnUseWork::PopScope);
                stack.push(OwnUseWork::Expr(&fn_def.body));
                for p in &fn_def.params {
                    if let Some(ref n) = p.name {
                        stack.push(OwnUseWork::AddShadow(n.clone()));
                    }
                }
                if let Some(ref n) = fn_def.name {
                    stack.push(OwnUseWork::AddShadow(n.clone()));
                }
                stack.push(OwnUseWork::PushScope);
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
                Statement::Const {
                    name, guard, value, ..
                } => {
                    let prev = pending.insert(name.clone(), block_shadows.len());
                    stack.push(OwnUseWork::AddShadow(name.clone()));
                    stack.push(OwnUseWork::PopPending(name.clone(), prev));
                    stack.push(OwnUseWork::Expr(value));
                    if let Some(g) = guard {
                        stack.push(OwnUseWork::GuardRef(g));
                    }
                }
                Statement::Let {
                    name, guard, value, ..
                } => {
                    let prev = pending.insert(name.clone(), block_shadows.len());
                    stack.push(OwnUseWork::AddShadow(name.clone()));
                    stack.push(OwnUseWork::PopPending(name.clone(), prev));
                    if let Some(init) = value {
                        stack.push(OwnUseWork::Expr(init));
                    }
                    if let Some(g) = guard {
                        stack.push(OwnUseWork::GuardRef(g));
                    }
                }
                Statement::Assign {
                    name,
                    name_span,
                    value,
                    ..
                } => {
                    if is_own_use(name, &pending, &block_shadows) {
                        return Err(syn_err_at(
                            source,
                            path,
                            name_span,
                            format!(
                                "Cannot use `{}` in its own declaration.",
                                reference_text_of(name)
                            ),
                        ));
                    }
                    stack.push(OwnUseWork::Expr(value));
                }
                Statement::Expr(e) => stack.push(OwnUseWork::Expr(e)),
                Statement::Fn(f) => stack.push(OwnUseWork::FnDef(f)),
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
                Expr::Fn(fn_def) => {
                    stack.push(OwnUseWork::FnDef(fn_def));
                }
                Expr::Try {
                    body,
                    catch_binding,
                    handler,
                    finally_block,
                    ..
                } => {
                    if let Some(fin) = finally_block {
                        stack.push(OwnUseWork::Expr(fin));
                    }
                    if let Some(h) = handler {
                        stack.push(OwnUseWork::PopScope);
                        stack.push(OwnUseWork::Expr(h));
                        if let Some(cb) = catch_binding {
                            stack.push(OwnUseWork::AddShadow(cb.name.clone()));
                        }
                        stack.push(OwnUseWork::PushScope);
                    }
                    stack.push(OwnUseWork::Expr(body));
                }
                other => push_expr_children(other, &mut stack, OwnUseWork::Expr),
            },
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 4. UnusedBindings (iterative)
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
    GuardRef(&'a GuardRef),
    Expr(&'a Expr),
    Declare {
        name: Wtf8String,
        what: Option<&'static str>,
        span: Span,
        unused: bool,
        pre_used: bool,
    },
    PushScope,
    PopScope,
}

fn check_unused_bindings(
    program: &Program,
    source: &str,
    path: Option<&str>,
    mode: ParseMode,
) -> Result<(), ParseError> {
    let mut tracked: Vec<TrackedBinding> = Vec::new();
    let mut scopes: Vec<HashMap<Wtf8String, Option<usize>>> = vec![HashMap::new()];
    let mut stack: Vec<UnusedWork<'_>> = Vec::new();

    // Register program imports in the outermost scope (`UnusedBindings.#walkProgram`).
    let allow_unused_imports = mode == ParseMode::Repl;
    for imp in &program.imports {
        if let Some(ref ns) = imp.namespace {
            let idx = tracked.len();
            tracked.push(TrackedBinding {
                name: ns.clone(),
                what: "import",
                span: imp.span.clone(),
                marked_unused: false,
                used: allow_unused_imports || !imp.bindings.is_empty(),
            });
            scopes[0].insert(ns.clone(), Some(idx));
            for b in &imp.bindings {
                scopes[0].insert(b.name.clone(), None);
            }
        } else {
            for b in &imp.bindings {
                let idx = tracked.len();
                tracked.push(TrackedBinding {
                    name: b.name.clone(),
                    what: "import",
                    span: imp.span.clone(),
                    marked_unused: false,
                    used: allow_unused_imports,
                });
                scopes[0].insert(b.name.clone(), Some(idx));
            }
        }
    }

    // Push top-level program block scope.
    scopes.push(HashMap::new());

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
                     scopes: &[HashMap<Wtf8String, Option<usize>>],
                     tracked: &mut [TrackedBinding]| {
        for scope in scopes.iter().rev() {
            if let Some(&entry) = scope.get(name) {
                if let Some(idx) = entry {
                    tracked[idx].used = true;
                }
                break;
            }
        }
    };

    while let Some(item) = stack.pop() {
        match item {
            UnusedWork::PushScope => scopes.push(HashMap::new()),
            UnusedWork::PopScope => {
                scopes.pop();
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
                if let Some(top) = scopes.last_mut() {
                    top.insert(name, entry);
                }
            }
            UnusedWork::GuardRef(g) => {
                mark_used(&g.name, &scopes, &mut tracked);
            }
            UnusedWork::FnRun(run, is_top_level) => {
                for stmt in run {
                    if let Statement::Fn(f) = stmt
                        && let Some(ref name) = f.name
                    {
                        let is_main = is_top_level && name.as_str() == Some("main");
                        let pre_used =
                            is_main || (is_top_level && mode == ParseMode::Repl && !f.unused);
                        let idx = tracked.len();
                        tracked.push(TrackedBinding {
                            name: name.clone(),
                            what: "function",
                            span: f.span.clone(),
                            marked_unused: f.unused,
                            used: pre_used,
                        });
                        if let Some(top) = scopes.last_mut() {
                            top.insert(name.clone(), Some(idx));
                        }
                    }
                }
                for stmt in run.iter().rev() {
                    if let Statement::Fn(f) = stmt {
                        stack.push(UnusedWork::FnDef(f));
                    }
                }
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
                // Own name binds to `None` inside the function so calling only
                // itself does not mark an outer function statement used.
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
                Statement::Const {
                    name,
                    guard,
                    unused,
                    value,
                    span,
                    ..
                } => {
                    stack.push(UnusedWork::Declare {
                        name: name.clone(),
                        what: Some("variable"),
                        span: span.clone(),
                        unused: *unused,
                        pre_used: is_top_level && mode == ParseMode::Repl && !*unused,
                    });
                    stack.push(UnusedWork::Expr(value));
                    if let Some(g) = guard {
                        stack.push(UnusedWork::GuardRef(g));
                    }
                }
                Statement::Let {
                    name,
                    guard,
                    unused,
                    value,
                    span,
                    ..
                } => {
                    stack.push(UnusedWork::Declare {
                        name: name.clone(),
                        what: Some("variable"),
                        span: span.clone(),
                        unused: *unused,
                        pre_used: is_top_level && mode == ParseMode::Repl && !*unused,
                    });
                    if let Some(init) = value {
                        stack.push(UnusedWork::Expr(init));
                    }
                    if let Some(g) = guard {
                        stack.push(UnusedWork::GuardRef(g));
                    }
                }
                Statement::Assign {
                    name, op, value, ..
                } => {
                    // Compound assignment (`x += 1`) reads `x`; plain `x = 1`
                    // does not.
                    if op.is_some() {
                        mark_used(name, &scopes, &mut tracked);
                    }
                    stack.push(UnusedWork::Expr(value));
                }
                Statement::Expr(e) => stack.push(UnusedWork::Expr(e)),
                Statement::Fn(f) => stack.push(UnusedWork::FnDef(f)),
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
                Expr::Fn(fn_def) => {
                    stack.push(UnusedWork::FnDef(fn_def));
                }
                Expr::Try {
                    body,
                    catch_binding,
                    handler,
                    finally_block,
                    ..
                } => {
                    if let Some(fin) = finally_block {
                        stack.push(UnusedWork::Expr(fin));
                    }
                    if let Some(h) = handler {
                        stack.push(UnusedWork::PopScope);
                        stack.push(UnusedWork::Expr(h));
                        if let Some(cb) = catch_binding {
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
                    stack.push(UnusedWork::Expr(body));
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
// 5. UnboundVariable check (iterative)
// ---------------------------------------------------------------------------

enum UnboundWork<'a> {
    Stmt(&'a Statement),
    FnRun(&'a [Statement]),
    FnDef(&'a FnDef),
    GuardRef(&'a GuardRef),
    Expr(&'a Expr),
    Declare(Wtf8String),
    PushScope,
    PopScope,
}

fn check_unbound_variables(
    program: &Program,
    prelude: &ScopeBindings,
    grants: &ScopeBindings,
    top_level: &ScopeBindings,
) -> Result<(), ParseError> {
    let mut base: HashSet<Wtf8String> = HashSet::new();
    for k in prelude.keys().chain(grants.keys()).chain(top_level.keys()) {
        base.insert(k.clone());
    }
    for imp in &program.imports {
        if let Some(ref ns) = imp.namespace {
            base.insert(ns.clone());
        }
        for b in &imp.bindings {
            base.insert(b.name.clone());
        }
    }
    let mut scopes: Vec<HashSet<Wtf8String>> = vec![base, HashSet::new()];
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

    let check_name = |name: &Wtf8String,
                      span: &Span,
                      scopes: &[HashSet<Wtf8String>]|
     -> Result<(), ParseError> {
        if !scopes.iter().rev().any(|s| s.contains(name)) {
            if let Some(s) = name.as_str()
                && UNSUPPORTED_GRANTS.contains(&s)
            {
                return Err(ParseError::Unsupported(format!(
                    "Grant `{s}` is not supported yet."
                )));
            }
            return Err(ParseError::Runtime(
                RuntimeError::new(Problem::UnboundVariable {
                    reference: Wtf8String::from(reference_text_of(name)),
                    span: Some(span.clone()),
                })
                .with_span(span.clone()),
            ));
        }
        Ok(())
    };

    while let Some(item) = stack.pop() {
        match item {
            UnboundWork::PushScope => scopes.push(HashSet::new()),
            UnboundWork::PopScope => {
                scopes.pop();
            }
            UnboundWork::Declare(name) => {
                if let Some(top) = scopes.last_mut() {
                    top.insert(name);
                }
            }
            UnboundWork::GuardRef(g) => {
                check_name(&g.name, &g.span, &scopes)?;
            }
            UnboundWork::FnRun(run) => {
                for stmt in run {
                    if let Statement::Fn(f) = stmt
                        && let Some(ref n) = f.name
                        && let Some(top) = scopes.last_mut()
                    {
                        top.insert(n.clone());
                    }
                }
                for stmt in run.iter().rev() {
                    if let Statement::Fn(f) = stmt {
                        stack.push(UnboundWork::FnDef(f));
                    }
                }
            }
            UnboundWork::FnDef(fn_def) => {
                stack.push(UnboundWork::PopScope);
                stack.push(UnboundWork::Expr(&fn_def.body));
                for p in &fn_def.params {
                    if let Some(ref n) = p.name {
                        stack.push(UnboundWork::Declare(n.clone()));
                    }
                }
                let own_name = fn_def
                    .name
                    .clone()
                    .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
                stack.push(UnboundWork::Declare(own_name));
                stack.push(UnboundWork::PushScope);
                if let Some(rg) = &fn_def.result_guard
                    && let Some(g) = guard_ref_of(rg)
                {
                    stack.push(UnboundWork::GuardRef(g));
                }
                for p in fn_def.params.iter().rev() {
                    if let Some(ref g) = p.guard {
                        stack.push(UnboundWork::GuardRef(g));
                    }
                }
            }
            UnboundWork::Stmt(stmt) => match stmt {
                Statement::Const {
                    name, guard, value, ..
                } => {
                    stack.push(UnboundWork::Declare(name.clone()));
                    stack.push(UnboundWork::Expr(value));
                    if let Some(g) = guard {
                        stack.push(UnboundWork::GuardRef(g));
                    }
                }
                Statement::Let {
                    name, guard, value, ..
                } => {
                    stack.push(UnboundWork::Declare(name.clone()));
                    if let Some(init) = value {
                        stack.push(UnboundWork::Expr(init));
                    }
                    if let Some(g) = guard {
                        stack.push(UnboundWork::GuardRef(g));
                    }
                }
                Statement::Assign { value, .. } => {
                    stack.push(UnboundWork::Expr(value));
                }
                Statement::Expr(e) => stack.push(UnboundWork::Expr(e)),
                Statement::Fn(f) => stack.push(UnboundWork::FnDef(f)),
            },
            UnboundWork::Expr(expr) => match expr {
                Expr::Literal { .. } | Expr::Void { .. } => {}
                Expr::Var { name, span } => {
                    check_name(name, span, &scopes)?;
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
                        stack.push(UnboundWork::Declare(b.clone()));
                    }
                    stack.push(UnboundWork::PushScope);
                }
                Expr::Fn(fn_def) => {
                    stack.push(UnboundWork::FnDef(fn_def));
                }
                Expr::Try {
                    body,
                    catch_binding,
                    handler,
                    finally_block,
                    ..
                } => {
                    if let Some(fin) = finally_block {
                        stack.push(UnboundWork::Expr(fin));
                    }
                    if let Some(h) = handler {
                        stack.push(UnboundWork::PopScope);
                        stack.push(UnboundWork::Expr(h));
                        if let Some(cb) = catch_binding {
                            stack.push(UnboundWork::Declare(cb.name.clone()));
                        }
                        stack.push(UnboundWork::PushScope);
                    }
                    stack.push(UnboundWork::Expr(body));
                }
                other => push_expr_children(other, &mut stack, UnboundWork::Expr),
            },
        }
    }
    Ok(())
}

fn push_call_args_children<'a, T>(
    args: &'a [CallArg],
    stack: &mut Vec<T>,
    wrap: fn(&'a Expr) -> T,
) {
    for arg in args.iter().rev() {
        match arg {
            CallArg::Positional(e)
            | CallArg::OptionalPositional { expr: e, .. }
            | CallArg::Spread { expr: e, .. }
            | CallArg::KeywordSpread { expr: e, .. } => stack.push(wrap(e)),
            CallArg::Keyword { key, value, .. } => {
                match value.as_ref() {
                    KeywordArgValue::Expr(e) | KeywordArgValue::Optional { expr: e, .. } => {
                        stack.push(wrap(e));
                    }
                }
                if let RecordKey::Computed(k) = key {
                    stack.push(wrap(k));
                }
            }
        }
    }
}

/// Pushes child expressions of non-scoping compound `expr` onto `stack` in
/// reverse order so popping visits them left-to-right.
fn push_expr_children<'a, T>(expr: &'a Expr, stack: &mut Vec<T>, wrap: fn(&'a Expr) -> T) {
    match expr {
        Expr::Literal { .. }
        | Expr::Void { .. }
        | Expr::Var { .. }
        | Expr::Block { .. }
        | Expr::Fn(_)
        | Expr::Try { .. } => {}
        Expr::Array { items, .. } => {
            for it in items.iter().rev() {
                match it {
                    ArrayItem::Element(e)
                    | ArrayItem::OptionalElement { expr: e, .. }
                    | ArrayItem::Spread { expr: e, .. } => stack.push(wrap(e)),
                    ArrayItem::HoleRun { count: c, .. } => stack.push(wrap(c)),
                    ArrayItem::Indexed { index, value, .. } => {
                        match value.as_ref() {
                            IndexedValue::Expr(v) | IndexedValue::Optional { expr: v, .. } => {
                                stack.push(wrap(v));
                            }
                            IndexedValue::Hole(_) => {}
                        }
                        stack.push(wrap(index));
                    }
                    ArrayItem::LitHoles { .. } => {}
                }
            }
        }
        Expr::Record { entries, .. } => {
            for item in entries.iter().rev() {
                match item {
                    RecordItem::Entry(e) => {
                        match &e.value {
                            RecordValue::Expr(v) | RecordValue::Optional(v) => stack.push(wrap(v)),
                            RecordValue::Delete(_) => {}
                        }
                        if let RecordKey::Computed(k) = &e.key {
                            stack.push(wrap(k));
                        }
                    }
                    RecordItem::Spread { expr: s, .. } => stack.push(wrap(s)),
                }
            }
        }
        Expr::Pickle { tag, payload, .. } => {
            stack.push(wrap(payload));
            if let PickleTag::Computed(t) = tag {
                stack.push(wrap(t));
            }
        }
        Expr::Template { holes, .. } => {
            for h in holes.iter().rev() {
                push_call_args_children(&h.keywords, stack, wrap);
                stack.push(wrap(&h.value));
            }
        }
        Expr::MessageLiteral { name, args, .. } => {
            push_call_args_children(args, stack, wrap);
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
        Expr::Get { target, .. } => stack.push(wrap(target)),
        Expr::MethodCall { target, args, .. } | Expr::Call { target, args, .. } => {
            push_call_args_children(args, stack, wrap);
            stack.push(wrap(target));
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
        Expr::Slice {
            target, start, end, ..
        } => {
            if let Some(e) = end {
                stack.push(wrap(e));
            }
            if let Some(s) = start {
                stack.push(wrap(s));
            }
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
        Expr::Loop { body, .. } => stack.push(wrap(body)),
        Expr::Throw {
            problem, keywords, ..
        } => {
            if let Some(kw) = keywords {
                push_call_args_children(kw, stack, wrap);
            }
            stack.push(wrap(problem));
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use flan_util::Wtf8String;

    use super::{BindingInfo, BindingKind, check_program};
    use crate::parser::{ParseMode, parse_program};

    #[test]
    fn enforces_lexical_scope_and_unused_rules() {
        let mut prelude = HashMap::new();
        prelude.insert(
            Wtf8String::from("Int"),
            BindingInfo {
                kind: BindingKind::Prelude,
            },
        );
        let mut grants = HashMap::new();
        grants.insert(
            Wtf8String::from("stdout"),
            BindingInfo {
                kind: BindingKind::Grant,
            },
        );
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
    }
}
