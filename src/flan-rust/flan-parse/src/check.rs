//! Iterative post-parse AST checks for Flan, based on the JS reference's
//! `IgnoredResults`, `OwnDeclarationUses`, `UnusedBindings`, and
//! `Translator`'s unbound-variable check.

use std::collections::{HashMap, HashSet};

use flan_ast::{ArrayItem, CallArg, Expr, PickleTag, Program, RecordKey, RecordValue, Statement};
use flan_data_model::{Problem, RuntimeError};
use flan_fval1::{SyntaxError, SyntaxLocation};
use flan_util::{Span, Wtf8String, position_of};

use crate::parser::{ParseError, ParseMode, reference_text_of};

/// Kind of binding in a lexical scope.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BindingKind {
    /// Universal prelude import or `intrinsics` (top-level; cannot be
    /// redeclared at top level or assigned).
    Prelude,
    /// Command-line prelude namespace import (`base`, `dataFormats`, `errors`,
    /// `implementation`, `tty`).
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
}

/// Metadata for a single binding in scope.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct BindingInfo {
    /// Whether the binding is prelude, namespace, grant, `const`, or `let`.
    pub kind: BindingKind,
}

/// Snapshot of known outer bindings (prelude, grants, or persistent REPL
/// session bindings).
pub type ScopeBindings = HashMap<Wtf8String, BindingInfo>;

/// Grants that `flan` provides in JS but are not implemented in this core
/// slice yet.
const UNSUPPORTED_GRANTS: &[&str] = &["stdin", "fileSystem", "vats", "terminal", "debugger"];

/// Runs Flan's post-parse static checks on `program` in the JS reference's
/// order:
/// 1. `IgnoredResults`: no `=>` result in a block or `if` whose value is
///    discarded.
/// 2. `OwnDeclarationUses`: no reference or assignment to a name inside its
///    own `const`/`let` initializer (including through nested blocks).
/// 3. `UnusedBindings`: every local `const`/`let` is read unless marked
///    `unused`, and `unused`-marked bindings are not read (top-level REPL
///    bindings without `unused` are exempt).
/// 4. Unbound-variable check against `prelude`, `grants`, and `top_level`.
pub fn check_program(
    program: &Program,
    source: &str,
    path: Option<&str>,
    mode: ParseMode,
    prelude: &ScopeBindings,
    grants: &ScopeBindings,
    top_level: &ScopeBindings,
) -> Result<(), ParseError> {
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

// ---------------------------------------------------------------------------
// 1. IgnoredResults (iterative)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum DiscardKind {
    Used,
    Block,
    If,
}

enum IgnoredWork<'a> {
    Stmt(&'a Statement),
    Expr(&'a Expr, DiscardKind),
}

fn check_ignored_results(
    program: &Program,
    source: &str,
    path: Option<&str>,
) -> Result<(), ParseError> {
    let mut stack: Vec<IgnoredWork<'_>> = Vec::new();
    if program.is_single_expr {
        if let Some(Statement::Expr(e)) = program.statements.first() {
            stack.push(IgnoredWork::Expr(e, DiscardKind::Used));
        }
    } else {
        if let Some(res) = &program.result {
            stack.push(IgnoredWork::Expr(&res.expr, DiscardKind::Used));
        }
        for stmt in program.statements.iter().rev() {
            stack.push(IgnoredWork::Stmt(stmt));
        }
    }

    while let Some(item) = stack.pop() {
        match item {
            IgnoredWork::Stmt(stmt) => match stmt {
                Statement::Const { value, .. } | Statement::Assign { value, .. } => {
                    stack.push(IgnoredWork::Expr(value, DiscardKind::Used));
                }
                Statement::Let { value: Some(v), .. } => {
                    stack.push(IgnoredWork::Expr(v, DiscardKind::Used));
                }
                Statement::Let { value: None, .. } => {}
                Statement::Expr(e) => {
                    stack.push(IgnoredWork::Expr(e, DiscardKind::Block));
                }
            },
            IgnoredWork::Expr(expr, discard) => match expr {
                Expr::Literal { .. } | Expr::Void { .. } | Expr::Var { .. } => {}
                Expr::Array { items, .. } => {
                    for it in items.iter().rev() {
                        match it {
                            ArrayItem::Element(e) | ArrayItem::OptionalElement { expr: e, .. } => {
                                stack.push(IgnoredWork::Expr(e, DiscardKind::Used));
                            }
                            ArrayItem::HoleRun { count: c, .. } => {
                                stack.push(IgnoredWork::Expr(c, DiscardKind::Used));
                            }
                            ArrayItem::LitHoles { .. } => {}
                        }
                    }
                }
                Expr::Record { entries, .. } => {
                    for e in entries.iter().rev() {
                        match &e.value {
                            RecordValue::Expr(v) | RecordValue::Optional(v) => {
                                stack.push(IgnoredWork::Expr(v, DiscardKind::Used));
                            }
                            RecordValue::Delete(_) => {}
                        }
                        if let RecordKey::Computed(k) = &e.key {
                            stack.push(IgnoredWork::Expr(k, DiscardKind::Used));
                        }
                    }
                }
                Expr::Pickle { tag, payload, .. } => {
                    stack.push(IgnoredWork::Expr(payload, DiscardKind::Used));
                    if let PickleTag::Computed(t) = tag {
                        stack.push(IgnoredWork::Expr(t, DiscardKind::Used));
                    }
                }
                Expr::Unary { operand, .. } => {
                    stack.push(IgnoredWork::Expr(operand, DiscardKind::Used));
                }
                Expr::Binary { left, right, .. } => {
                    stack.push(IgnoredWork::Expr(right, DiscardKind::Used));
                    stack.push(IgnoredWork::Expr(left, DiscardKind::Used));
                }
                Expr::Get { target, .. } => {
                    stack.push(IgnoredWork::Expr(target, DiscardKind::Used));
                }
                Expr::MethodCall { target, args, .. } | Expr::Call { target, args, .. } => {
                    for arg in args.iter().rev() {
                        match arg {
                            CallArg::Positional(e) | CallArg::OptionalPositional(e) => {
                                stack.push(IgnoredWork::Expr(e, DiscardKind::Used));
                            }
                        }
                    }
                    stack.push(IgnoredWork::Expr(target, DiscardKind::Used));
                }
                Expr::Index { target, key, .. } => {
                    stack.push(IgnoredWork::Expr(key, DiscardKind::Used));
                    stack.push(IgnoredWork::Expr(target, DiscardKind::Used));
                }
                Expr::Block {
                    statements, result, ..
                } => {
                    if discard != DiscardKind::Used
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
                        let msg = match discard {
                            DiscardKind::If => {
                                "Cannot use a `=>` statement in an `if` whose value is not used."
                            }
                            DiscardKind::Block => {
                                "Cannot use a `=>` statement in a block whose value is not used."
                            }
                            DiscardKind::Used => unreachable!(),
                        };
                        return Err(syn_err_at(source, path, at.span(), msg));
                    }
                    if let Some(res) = result {
                        stack.push(IgnoredWork::Expr(&res.expr, DiscardKind::Used));
                    }
                    for stmt in statements.iter().rev() {
                        stack.push(IgnoredWork::Stmt(stmt));
                    }
                }
                Expr::If {
                    test,
                    then_branch,
                    else_branch,
                    ..
                } => {
                    let branch_discard = if discard == DiscardKind::Used {
                        DiscardKind::Used
                    } else {
                        DiscardKind::If
                    };
                    if let Some(eb) = else_branch {
                        stack.push(IgnoredWork::Expr(eb, branch_discard));
                    }
                    stack.push(IgnoredWork::Expr(then_branch, branch_discard));
                    stack.push(IgnoredWork::Expr(test, DiscardKind::Used));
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
    Expr(&'a Expr),
    PopPending(Wtf8String, Option<usize>),
    AddShadow(Wtf8String),
    PushBlockScope,
    PopBlockScope,
}

fn check_own_declaration_uses(
    program: &Program,
    source: &str,
    path: Option<&str>,
) -> Result<(), ParseError> {
    // Map each pending name -> depth of `block_shadows` at the moment it became
    // pending. A name is forbidden if it is in `pending` and no block scope
    // created *inside* its initializer has declared (shadowed) it.
    let mut pending: HashMap<Wtf8String, usize> = HashMap::new();
    let mut block_shadows: Vec<HashSet<Wtf8String>> = vec![HashSet::new()];
    let mut stack: Vec<OwnUseWork<'_>> = Vec::new();

    if let Some(res) = &program.result {
        stack.push(OwnUseWork::Expr(&res.expr));
    }
    for stmt in program.statements.iter().rev() {
        stack.push(OwnUseWork::Stmt(stmt));
    }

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
            OwnUseWork::PushBlockScope => {
                block_shadows.push(HashSet::new());
            }
            OwnUseWork::PopBlockScope => {
                block_shadows.pop();
            }
            OwnUseWork::Stmt(stmt) => match stmt {
                Statement::Const { name, value, .. } => {
                    let prev = pending.insert(name.clone(), block_shadows.len());
                    stack.push(OwnUseWork::AddShadow(name.clone()));
                    stack.push(OwnUseWork::PopPending(name.clone(), prev));
                    stack.push(OwnUseWork::Expr(value));
                }
                Statement::Let {
                    name,
                    value: Some(init),
                    ..
                } => {
                    let prev = pending.insert(name.clone(), block_shadows.len());
                    stack.push(OwnUseWork::AddShadow(name.clone()));
                    stack.push(OwnUseWork::PopPending(name.clone(), prev));
                    stack.push(OwnUseWork::Expr(init));
                }
                Statement::Let {
                    name, value: None, ..
                } => {
                    if let Some(top) = block_shadows.last_mut() {
                        top.insert(name.clone());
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
                    statements, result, ..
                } => {
                    stack.push(OwnUseWork::PopBlockScope);
                    if let Some(res) = result {
                        stack.push(OwnUseWork::Expr(&res.expr));
                    }
                    for s in statements.iter().rev() {
                        stack.push(OwnUseWork::Stmt(s));
                    }
                    stack.push(OwnUseWork::PushBlockScope);
                }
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
    span: Span,
    marked_unused: bool,
    used: bool,
}

enum UnusedWork<'a> {
    Stmt(&'a Statement, bool),
    Expr(&'a Expr),
    Declare {
        name: Wtf8String,
        span: Span,
        unused: bool,
        is_top_level: bool,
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
    let mut scopes: Vec<HashMap<Wtf8String, usize>> = vec![HashMap::new()];
    let mut stack: Vec<UnusedWork<'_>> = Vec::new();

    if let Some(res) = &program.result {
        stack.push(UnusedWork::Expr(&res.expr));
    }
    for stmt in program.statements.iter().rev() {
        stack.push(UnusedWork::Stmt(stmt, true));
    }

    while let Some(item) = stack.pop() {
        match item {
            UnusedWork::PushScope => scopes.push(HashMap::new()),
            UnusedWork::PopScope => {
                scopes.pop();
            }
            UnusedWork::Declare {
                name,
                span,
                unused,
                is_top_level,
            } => {
                let idx = tracked.len();
                let pre_used = is_top_level && mode == ParseMode::Repl && !unused;
                tracked.push(TrackedBinding {
                    name: name.clone(),
                    span,
                    marked_unused: unused,
                    used: pre_used,
                });
                if let Some(top) = scopes.last_mut() {
                    top.insert(name, idx);
                }
            }
            UnusedWork::Stmt(stmt, is_top_level) => match stmt {
                Statement::Const {
                    name,
                    unused,
                    value,
                    span,
                    ..
                } => {
                    stack.push(UnusedWork::Declare {
                        name: name.clone(),
                        span: span.clone(),
                        unused: *unused,
                        is_top_level,
                    });
                    stack.push(UnusedWork::Expr(value));
                }
                Statement::Let {
                    name,
                    unused,
                    value,
                    span,
                    ..
                } => {
                    stack.push(UnusedWork::Declare {
                        name: name.clone(),
                        span: span.clone(),
                        unused: *unused,
                        is_top_level,
                    });
                    if let Some(init) = value {
                        stack.push(UnusedWork::Expr(init));
                    }
                }
                Statement::Assign {
                    name, op, value, ..
                } => {
                    // Compound assignment (`x += 1`) reads `x`; plain `x = 1`
                    // does not.
                    if op.is_some() {
                        for scope in scopes.iter().rev() {
                            if let Some(&idx) = scope.get(name) {
                                tracked[idx].used = true;
                                break;
                            }
                        }
                    }
                    stack.push(UnusedWork::Expr(value));
                }
                Statement::Expr(e) => stack.push(UnusedWork::Expr(e)),
            },
            UnusedWork::Expr(expr) => match expr {
                Expr::Literal { .. } | Expr::Void { .. } => {}
                Expr::Var { name, .. } => {
                    for scope in scopes.iter().rev() {
                        if let Some(&idx) = scope.get(name) {
                            tracked[idx].used = true;
                            break;
                        }
                    }
                }
                Expr::Block {
                    statements, result, ..
                } => {
                    stack.push(UnusedWork::PopScope);
                    if let Some(res) = result {
                        stack.push(UnusedWork::Expr(&res.expr));
                    }
                    for s in statements.iter().rev() {
                        stack.push(UnusedWork::Stmt(s, false));
                    }
                    stack.push(UnusedWork::PushScope);
                }
                other => push_expr_children(other, &mut stack, UnusedWork::Expr),
            },
        }
    }

    for b in &tracked {
        if !b.marked_unused && !b.used {
            return Err(syn_err_at(
                source,
                path,
                &b.span,
                format!(
                    "Unused variable `{}`: use it, or mark it `unused`.",
                    reference_text_of(&b.name)
                ),
            ));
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
// 4. UnboundVariable check (iterative)
// ---------------------------------------------------------------------------

enum UnboundWork<'a> {
    Stmt(&'a Statement),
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
    let mut scopes: Vec<HashSet<Wtf8String>> = vec![base, HashSet::new()];
    let mut stack: Vec<UnboundWork<'_>> = Vec::new();

    if let Some(res) = &program.result {
        stack.push(UnboundWork::Expr(&res.expr));
    }
    for stmt in program.statements.iter().rev() {
        stack.push(UnboundWork::Stmt(stmt));
    }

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
            UnboundWork::Stmt(stmt) => match stmt {
                Statement::Const { name, value, .. } => {
                    stack.push(UnboundWork::Declare(name.clone()));
                    stack.push(UnboundWork::Expr(value));
                }
                Statement::Let { name, value, .. } => {
                    stack.push(UnboundWork::Declare(name.clone()));
                    if let Some(init) = value {
                        stack.push(UnboundWork::Expr(init));
                    }
                }
                Statement::Assign { value, .. } => {
                    stack.push(UnboundWork::Expr(value));
                }
                Statement::Expr(e) => stack.push(UnboundWork::Expr(e)),
            },
            UnboundWork::Expr(expr) => match expr {
                Expr::Literal { .. } | Expr::Void { .. } => {}
                Expr::Var { name, span } => {
                    if !scopes.iter().rev().any(|s| s.contains(name)) {
                        if let Some(s) = name.as_str()
                            && UNSUPPORTED_GRANTS.contains(&s)
                        {
                            return Err(ParseError::Unsupported(format!(
                                "Grant `{s}` is not supported yet."
                            )));
                        }
                        return Err(ParseError::Runtime(
                            RuntimeError::try_new(Problem::UnboundVariable {
                                reference: Wtf8String::from(reference_text_of(name)),
                                span: Some(span.clone()),
                            })
                            .expect("unbound variable fields fit within data-model bounds")
                            .with_span(span.clone()),
                        ));
                    }
                }
                Expr::Block {
                    statements, result, ..
                } => {
                    stack.push(UnboundWork::PopScope);
                    if let Some(res) = result {
                        stack.push(UnboundWork::Expr(&res.expr));
                    }
                    for s in statements.iter().rev() {
                        stack.push(UnboundWork::Stmt(s));
                    }
                    stack.push(UnboundWork::PushScope);
                }
                other => push_expr_children(other, &mut stack, UnboundWork::Expr),
            },
        }
    }
    Ok(())
}

/// Pushes child expressions of non-`Block` compound `expr` onto `stack` in
/// reverse order so popping visits them left-to-right.
fn push_expr_children<'a, T>(expr: &'a Expr, stack: &mut Vec<T>, wrap: fn(&'a Expr) -> T) {
    match expr {
        Expr::Literal { .. } | Expr::Void { .. } | Expr::Var { .. } | Expr::Block { .. } => {}
        Expr::Array { items, .. } => {
            for it in items.iter().rev() {
                match it {
                    ArrayItem::Element(e) | ArrayItem::OptionalElement { expr: e, .. } => {
                        stack.push(wrap(e))
                    }
                    ArrayItem::HoleRun { count: c, .. } => stack.push(wrap(c)),
                    ArrayItem::LitHoles { .. } => {}
                }
            }
        }
        Expr::Record { entries, .. } => {
            for e in entries.iter().rev() {
                match &e.value {
                    RecordValue::Expr(v) | RecordValue::Optional(v) => stack.push(wrap(v)),
                    RecordValue::Delete(_) => {}
                }
                if let RecordKey::Computed(k) = &e.key {
                    stack.push(wrap(k));
                }
            }
        }
        Expr::Pickle { tag, payload, .. } => {
            stack.push(wrap(payload));
            if let PickleTag::Computed(t) = tag {
                stack.push(wrap(t));
            }
        }
        Expr::Unary { operand, .. } => stack.push(wrap(operand)),
        Expr::Binary { left, right, .. } => {
            stack.push(wrap(right));
            stack.push(wrap(left));
        }
        Expr::Get { target, .. } => stack.push(wrap(target)),
        Expr::MethodCall { target, args, .. } | Expr::Call { target, args, .. } => {
            for arg in args.iter().rev() {
                match arg {
                    CallArg::Positional(e) | CallArg::OptionalPositional(e) => stack.push(wrap(e)),
                }
            }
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
}
