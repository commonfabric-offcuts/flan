//! Static checks for `class` definitions, mirroring JS `ClassChecks.js`
//! line-for-line for core classes (instance variables, constructor definite
//! assignment, methods/getters/operators, helper functions, and member guards).

use std::collections::{HashMap, HashSet};

use flan_ast::{
    CallArg, ClassDef, ClassVarDecl, Expr, FnDef, GuardRef, KeywordArgValue, ParamKind, Program,
    RecordKey, ResultGuard, Statement,
};
use flan_fval1::{SyntaxError, SyntaxLocation};
use flan_util::{Span, Wtf8String, name_text_of_wtf8, position_of};

use crate::check::{push_call_args_children, push_expr_children};
use crate::parser::{ParseError, reference_text_of};

/// Names of methods every `Object` has (cannot be defined by a user class),
/// matching JS `ClassRefs.objectMethodNames()`.
const OBJECT_METHOD_NAMES: &[&str] = &[
    "get class",
    "class",
    "get iota",
    "iota",
    "hash",
    "op :==:",
    "op :<=>:",
    "op ==",
    "op <=>",
];

/// Class-side operator methods which an object method may not define.
const CLASS_SIDE_OPERATORS: &[&str] = &["op new", "op instanceof from", "op as from"];

/// Synthetic sentinel name recorded in `AssignState` once `super(...)` has been
/// called on a path (`ClassChecks.#SUPER_CALLED`).
const SUPER_CALLED: &str = "\0super";

/// Returns the allowed positional arity `(min, max)` for a user-definable
/// object operator method, `Some(None)` for unrestricted arity (`op ()`,
/// `op []`, `op [..]`, `op [..!]`), or `None` if not a definable object
/// operator.
fn object_operator_arity(name: &str) -> Option<Option<(usize, usize)>> {
    match name {
        "op ()" | "op []" | "op [..]" | "op [..!]" => Some(None),
        "op as" | "op *" | "op /" | "op %" | "op **" | "op <<" | "op >>" | "op &" | "op ^"
        | "op |" => Some(Some((1, 1))),
        "op !" | "op ~" => Some(Some((0, 0))),
        "op +" | "op -" => Some(Some((0, 1))),
        _ => None,
    }
}

#[cold]
fn syn_err(source: &str, path: Option<&str>, span: &Span, msg: impl Into<String>) -> ParseError {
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

fn span_or<'a>(primary: &'a Span, fallback: &'a Span) -> &'a Span {
    if primary.start.is_some() {
        primary
    } else {
        fallback
    }
}

/// Checks every `class` statement and expression in `program` depth-first,
/// matching JS `ClassChecks.firstOf`.
pub(crate) fn check_classes(
    program: &Program,
    source: &str,
    path: Option<&str>,
) -> Result<(), ParseError> {
    enum Work<'a> {
        Stmt(&'a Statement),
        Expr(&'a Expr),
        FnDef(&'a FnDef),
    }

    let mut stack: Vec<Work<'_>> = Vec::new();
    if let Some(res) = &program.result {
        stack.push(Work::Expr(&res.expr));
    }
    for s in program.statements.iter().rev() {
        stack.push(Work::Stmt(s));
    }

    while let Some(item) = stack.pop() {
        match item {
            Work::Stmt(stmt) => match stmt {
                Statement::Const(c) => stack.push(Work::Expr(&c.value)),
                Statement::Let(l) => {
                    if let Some(ref v) = l.value {
                        stack.push(Work::Expr(v));
                    }
                }
                Statement::Assign(a) => stack.push(Work::Expr(&a.value)),
                Statement::Fn(f) => stack.push(Work::FnDef(f)),
                Statement::Class(c) => {
                    check_one_class(c, source, path)?;
                    push_class_nested(c, &mut stack);
                }
                Statement::Expr(e) => stack.push(Work::Expr(e)),
            },
            Work::FnDef(f) => stack.push(Work::Expr(&f.body)),
            Work::Expr(expr) => match expr {
                Expr::Class(c) => {
                    check_one_class(c, source, path)?;
                    push_class_nested(c, &mut stack);
                }
                Expr::Fn(f) => stack.push(Work::FnDef(f)),
                Expr::Block {
                    statements, result, ..
                } => {
                    if let Some(res) = result {
                        stack.push(Work::Expr(&res.expr));
                    }
                    for s in statements.iter().rev() {
                        stack.push(Work::Stmt(s));
                    }
                }
                Expr::Try(t) => {
                    if let Some(ref fin) = t.finally_block {
                        stack.push(Work::Expr(fin));
                    }
                    if let Some(ref h) = t.handler {
                        stack.push(Work::Expr(h));
                    }
                    stack.push(Work::Expr(&t.body));
                }
                other => push_expr_children(other, &mut stack, Work::Expr),
            },
        }
    }

    fn push_class_nested<'a>(c: &'a ClassDef, stack: &mut Vec<Work<'a>>) {
        for f in c.instance_funcs.iter().rev() {
            stack.push(Work::FnDef(f));
        }
        for m in c.instance_methods.iter().rev() {
            stack.push(Work::FnDef(m));
        }
        stack.push(Work::FnDef(&c.instance_constructor));
        stack.push(Work::Expr(&c.superclass));
    }

    Ok(())
}

fn check_one_class(node: &ClassDef, source: &str, path: Option<&str>) -> Result<(), ParseError> {
    let span = &node.span;
    let ivars: HashMap<&Wtf8String, &ClassVarDecl> =
        node.instance_vars.iter().map(|v| (&v.name, v)).collect();
    let helpers: HashSet<&Wtf8String> = node
        .instance_funcs
        .iter()
        .filter_map(|f| f.name.as_ref())
        .collect();

    // 1. Instance method names & getter/operator signatures.
    let mut method_names: HashSet<&Wtf8String> = HashSet::new();
    for m in &node.instance_methods {
        let name = m.name.as_ref().expect("method has name");
        let mspan = span_or(&m.span, span);
        if method_names.contains(name) {
            return Err(syn_err(
                source,
                path,
                mspan,
                format!("Cannot define method `{}` twice.", name_text_of_wtf8(name)),
            ));
        }
        if ivars.contains_key(name) {
            return Err(syn_err(
                source,
                path,
                mspan,
                format!(
                    "Cannot name method `{}` like an instance variable.",
                    name_text_of_wtf8(name)
                ),
            ));
        }
        if let Some(s) = name.as_str()
            && OBJECT_METHOD_NAMES.contains(&s)
        {
            return Err(syn_err(
                source,
                path,
                mspan,
                format!(
                    "Cannot define method `{}`: every object has a method of that name.",
                    name_text_of_wtf8(name)
                ),
            ));
        }
        if let Some(msg) = method_kind_problem(m) {
            return Err(syn_err(source, path, mspan, msg));
        }
        method_names.insert(name);
    }

    // 2. Helper function names vs instance variables.
    for f in &node.instance_funcs {
        let name = f.name.as_ref().expect("helper has name");
        if ivars.contains_key(name) {
            return Err(syn_err(
                source,
                path,
                span_or(&f.span, span),
                format!(
                    "Cannot name helper function `{}` like an instance variable.",
                    reference_text_of(name)
                ),
            ));
        }
    }

    // 3. Instance variable guards (self-reference or bare `class`).
    for v in &node.instance_vars {
        if let Some(ref g) = v.guard {
            let gspan = span_or(&g.span, span_or(&v.span, span));
            if g.name == v.name {
                return Err(syn_err(
                    source,
                    path,
                    gspan,
                    format!(
                        "Cannot use instance variable `{}` before it is assigned.",
                        reference_text_of(&v.name)
                    ),
                ));
            }
            if g.name.as_str() == Some("class") {
                return Err(syn_err(
                    source,
                    path,
                    gspan,
                    "Cannot use `class` except to begin a class or `class.<name>`.",
                ));
            }
        }
    }

    // 4. Assignments to `const` instance variables in methods and helper functions.
    let const_ivars: HashSet<&Wtf8String> = node
        .instance_vars
        .iter()
        .filter(|v| !v.mutable)
        .map(|v| &v.name)
        .collect();
    if !const_ivars.is_empty() {
        for m in &node.instance_methods {
            check_no_const_ivar_assign(m, &const_ivars, source, path)?;
        }
        for f in &node.instance_funcs {
            check_no_const_ivar_assign(f, &const_ivars, source, path)?;
        }
    }

    // 5. Reject instance variables and helpers in method and helper guards.
    for (list, owner) in [
        (&node.instance_methods, "a method's"),
        (&node.instance_funcs, "a helper function's"),
    ] {
        for fn_def in list {
            let fn_span = span_or(&fn_def.span, span);
            for p in &fn_def.params {
                if let Some(ref g) = p.guard {
                    let gspan = span_or(&g.span, span_or(&p.span, fn_span));
                    check_not_instance_member_in_guard(
                        g, gspan, &ivars, &helpers, owner, source, path,
                    )?;
                }
            }
            if let Some(ref rg) = fn_def.result_guard
                && let Some(g) = guard_ref_of(rg)
            {
                let gspan = span_or(&g.span, fn_span);
                check_not_instance_member_in_guard(
                    g, gspan, &ivars, &helpers, owner, source, path,
                )?;
            }
        }
    }

    // 6. Constructor definite assignment and use-before-assignment analysis.
    check_constructor(node, &ivars, &helpers, source, path)
}

fn check_not_instance_member_in_guard(
    g: &GuardRef,
    gspan: &Span,
    ivars: &HashMap<&Wtf8String, &ClassVarDecl>,
    helpers: &HashSet<&Wtf8String>,
    owner: &str,
    source: &str,
    path: Option<&str>,
) -> Result<(), ParseError> {
    if ivars.contains_key(&g.name) {
        return Err(syn_err(
            source,
            path,
            gspan,
            format!(
                "Cannot use instance variable `{}` in {owner} guard.",
                reference_text_of(&g.name)
            ),
        ));
    }
    if helpers.contains(&g.name) {
        return Err(syn_err(
            source,
            path,
            gspan,
            format!(
                "Cannot use helper function `{}` in {owner} guard.",
                reference_text_of(&g.name)
            ),
        ));
    }
    Ok(())
}

fn method_kind_problem(method: &FnDef) -> Option<String> {
    let name = method.name.as_ref()?;
    let shown = name_text_of_wtf8(name);
    if name.as_bytes().starts_with(b"get ") {
        if !method.params.is_empty() {
            return Some(format!(
                "Cannot define getter `{shown}` with arguments: a getter call passes none."
            ));
        }
        return None;
    }
    if !name.as_bytes().starts_with(b"op ") {
        return None;
    }
    let Some(s) = name.as_str() else {
        return Some(format!(
            "Cannot define method `{shown}`: no operator a class may define for its objects calls it."
        ));
    };
    if CLASS_SIDE_OPERATORS.contains(&s) {
        return Some(format!(
            "Cannot define method `{shown}`: it is a class's own method, not an object's."
        ));
    }
    let Some(arity_opt) = object_operator_arity(s) else {
        return Some(format!(
            "Cannot define method `{shown}`: no operator a class may define for its objects calls it."
        ));
    };
    let (min, max) = arity_opt?;
    let all_positional = method
        .params
        .iter()
        .all(|p| matches!(p.kind, ParamKind::Required | ParamKind::Optional));
    if all_positional && method.params.len() >= min && method.params.len() <= max {
        return None;
    }
    let count = |n: usize| -> String {
        match n {
            0 => "none".to_string(),
            1 => "1 argument".to_string(),
            k => format!("{k} arguments"),
        }
    };
    let passes = if min == max {
        count(min)
    } else {
        format!("{} or {}", count(min), count(max))
    };
    let how = if max == 0 { "" } else { ", positionally" };
    Some(format!(
        "Cannot define method `{shown}` with these arguments: its operator passes {passes}{how}."
    ))
}

/// Checks that no `Assign` in `fn_def` assigns an unshadowed `const` instance
/// variable (`ClassChecks.#assignmentIn`).
fn check_no_const_ivar_assign(
    fn_def: &FnDef,
    const_ivars: &HashSet<&Wtf8String>,
    source: &str,
    path: Option<&str>,
) -> Result<(), ParseError> {
    let mut initial_shadow: HashSet<Wtf8String> = HashSet::new();
    for p in &fn_def.params {
        if let Some(ref n) = p.name {
            initial_shadow.insert(n.clone());
        }
    }
    walk_expr_with_shadow(
        &fn_def.body,
        &initial_shadow,
        &fn_def.span,
        &mut |node, shadow, where_span| match node {
            WalkNode::Assign(a) => {
                if const_ivars.contains(&a.name) && !shadow.contains(&a.name) {
                    return Err(syn_err(
                        source,
                        path,
                        span_or(&a.span, where_span),
                        format!(
                            "Cannot assign to instance variable `{}` outside the constructor.",
                            a.name.to_string_lossy()
                        ),
                    ));
                }
                Ok(())
            }
            WalkNode::Var { .. } | WalkNode::SuperConstruct { .. } => Ok(()),
        },
    )
}

#[derive(Clone)]
struct AssignState {
    assigned: HashSet<Wtf8String>,
    maybe: HashSet<Wtf8String>,
    guarded: HashSet<Wtf8String>,
    done: bool,
}

struct AssignContext<'a> {
    ivars: &'a HashMap<&'a Wtf8String, &'a ClassVarDecl>,
    helpers: &'a HashSet<&'a Wtf8String>,
    all: Vec<&'a Wtf8String>,
    shadow: HashSet<Wtf8String>,
    source: &'a str,
    path: Option<&'a str>,
}

fn has_init_phase(expr: &Expr, ivars: &HashMap<&Wtf8String, &ClassVarDecl>) -> bool {
    let Expr::Block {
        breaker: None,
        statements,
        result: Some(_),
        ..
    } = expr
    else {
        return false;
    };
    statements.iter().all(|st| {
        matches!(
            st,
            Statement::Assign(a) if a.op.is_none() && ivars.contains_key(&a.name)
        )
    })
}

fn check_constructor(
    node: &ClassDef,
    ivars: &HashMap<&Wtf8String, &ClassVarDecl>,
    helpers: &HashSet<&Wtf8String>,
    source: &str,
    path: Option<&str>,
) -> Result<(), ParseError> {
    let ctor = &node.instance_constructor;
    let all: Vec<&Wtf8String> = node.instance_vars.iter().map(|v| &v.name).collect();
    let mut state = AssignState {
        assigned: HashSet::new(),
        maybe: HashSet::new(),
        guarded: HashSet::new(),
        done: false,
    };

    let arg_ctx = AssignContext {
        ivars,
        helpers,
        all: all.clone(),
        shadow: HashSet::new(),
        source,
        path,
    };
    let mut locals: HashSet<Wtf8String> = HashSet::new();
    for p in &ctor.params {
        if let Some(ref g) = p.guard {
            let gspan = span_or(&g.span, span_or(&p.span, span_or(&ctor.span, &node.span)));
            check_guard_uses(g, gspan, &state, &arg_ctx)?;
        }
        if let Some(ref n) = p.name {
            if ivars.contains_key(n) {
                return Err(syn_err(
                    source,
                    path,
                    span_or(&p.span, span_or(&ctor.span, &node.span)),
                    format!(
                        "Cannot declare `{}` in the constructor: it is an instance variable's name.",
                        reference_text_of(n)
                    ),
                ));
            }
            locals.insert(n.clone());
        }
    }

    let ctx = AssignContext {
        ivars,
        helpers,
        all: all.clone(),
        shadow: locals,
        source,
        path,
    };
    let here = span_or(&ctor.span, &node.span);
    analyze_constructor(node, ctor, &mut state, &ctx, here)?;

    if state.done {
        return Ok(());
    }

    for &name in &all {
        if !state.maybe.contains(name) {
            let vspan = ivars
                .get(name)
                .map(|v| span_or(&v.span, &node.span))
                .unwrap_or(&node.span);
            return Err(syn_err(
                source,
                path,
                vspan,
                format!(
                    "Instance variable `{}` has no initializer, and no constructor assigns it.",
                    reference_text_of(name)
                ),
            ));
        }
        if !state.assigned.contains(name) {
            return Err(syn_err(
                source,
                path,
                span_or(&ctor.span, &node.span),
                format!(
                    "Instance variable `{}` is not assigned on every path through the constructor.",
                    reference_text_of(name)
                ),
            ));
        }
    }

    let super_key = Wtf8String::from(SUPER_CALLED);
    if !state.assigned.contains(&super_key) {
        let msg = if state.maybe.contains(&super_key) {
            "The constructor does not call `super(...)` on every path."
        } else {
            "The constructor does not call `super(...)`."
        };
        return Err(syn_err(source, path, span_or(&ctor.span, &node.span), msg));
    }

    Ok(())
}

fn analyze_constructor(
    node: &ClassDef,
    ctor: &FnDef,
    state: &mut AssignState,
    ctx: &AssignContext<'_>,
    here: &Span,
) -> Result<(), ParseError> {
    let has_var_guards = node.instance_vars.iter().any(|v| v.guard.is_some());
    if !has_var_guards {
        return analyze_expr(&ctor.body, state, ctx, here);
    }

    let guard_ctx = AssignContext {
        ivars: ctx.ivars,
        helpers: ctx.helpers,
        all: ctx.all.clone(),
        shadow: HashSet::new(),
        source: ctx.source,
        path: ctx.path,
    };

    if !has_init_phase(&ctor.body, ctx.ivars) {
        for v in &node.instance_vars {
            if let Some(ref g) = v.guard {
                let gspan = span_or(&g.span, span_or(&v.span, here));
                check_guard_uses(g, gspan, state, &guard_ctx)?;
                state.guarded.insert(v.name.clone());
            }
        }
        return analyze_expr(&ctor.body, state, ctx, here);
    }

    let Expr::Block {
        statements,
        result: Some(res),
        ..
    } = ctor.body.as_ref()
    else {
        unreachable!("checked by has_init_phase");
    };

    let ctor_arg_names: HashSet<&Wtf8String> =
        ctor.params.iter().filter_map(|p| p.name.as_ref()).collect();
    let mut idx = 0usize;

    // Leading constructor-arg -> instance-var assignments.
    while idx < statements.len() {
        let Statement::Assign(a) = &statements[idx] else {
            break;
        };
        if let Expr::Var { ref name, .. } = a.value
            && ctor_arg_names.contains(name)
        {
            analyze_stmt(&statements[idx], state, ctx, here)?;
            idx += 1;
        } else {
            break;
        }
    }

    // Interleave member guards with their initializers in text order.
    for v in &node.instance_vars {
        if let Some(ref g) = v.guard {
            let gspan = span_or(&g.span, span_or(&v.span, here));
            check_guard_uses(g, gspan, state, &guard_ctx)?;
            state.guarded.insert(v.name.clone());
        }
        if idx < statements.len()
            && let Statement::Assign(a) = &statements[idx]
            && a.name == v.name
        {
            analyze_stmt(&statements[idx], state, ctx, here)?;
            idx += 1;
        }
    }

    while idx < statements.len() {
        analyze_stmt(&statements[idx], state, ctx, here)?;
        idx += 1;
    }

    analyze_expr(&res.expr, state, ctx, here)
}

fn check_guard_uses(
    g: &GuardRef,
    gspan: &Span,
    state: &AssignState,
    ctx: &AssignContext<'_>,
) -> Result<(), ParseError> {
    if ctx.shadow.contains(&g.name) {
        return Ok(());
    }
    if ctx.helpers.contains(&g.name) {
        if !ctx.all.iter().all(|v| state.assigned.contains(*v)) {
            return Err(syn_err(
                ctx.source,
                ctx.path,
                gspan,
                format!(
                    "Cannot use helper function `{}` before every instance variable is assigned.",
                    reference_text_of(&g.name)
                ),
            ));
        }
    } else if ctx.ivars.contains_key(&g.name) && !state.assigned.contains(&g.name) {
        return Err(syn_err(
            ctx.source,
            ctx.path,
            gspan,
            format!(
                "Cannot use instance variable `{}` before it is assigned.",
                reference_text_of(&g.name)
            ),
        ));
    }
    Ok(())
}

fn analyze_expr(
    node: &Expr,
    state: &mut AssignState,
    ctx: &AssignContext<'_>,
    outer_span: &Span,
) -> Result<(), ParseError> {
    let here = span_or(node.span(), outer_span);
    if state.done {
        return Ok(());
    }

    match node {
        Expr::Block {
            breaker,
            statements,
            result,
            ..
        } => {
            if breaker.is_some() {
                return check_uses(node, state, ctx, here);
            }

            // Check that no declaration in this block collides with an instance variable,
            // and walk declarations + statements in order (building nested shadow scope).
            let mut inner_shadow = ctx.shadow.clone();
            let mut i = 0usize;
            while i < statements.len() {
                if state.done {
                    return Ok(());
                }
                match &statements[i] {
                    Statement::Const(c) => {
                        if ctx.ivars.contains_key(&c.name) {
                            return Err(syn_err(
                                ctx.source,
                                ctx.path,
                                here,
                                format!(
                                    "Cannot declare `{}` in the constructor: it is an instance variable's name.",
                                    reference_text_of(&c.name)
                                ),
                            ));
                        }
                        let inner = AssignContext {
                            ivars: ctx.ivars,
                            helpers: ctx.helpers,
                            all: ctx.all.clone(),
                            shadow: inner_shadow.clone(),
                            source: ctx.source,
                            path: ctx.path,
                        };
                        if let Some(ref g) = c.guard {
                            let gspan = span_or(&g.span, span_or(&c.span, here));
                            check_guard_uses(g, gspan, state, &inner)?;
                        }
                        check_uses(&c.value, state, &inner, here)?;
                        inner_shadow.insert(c.name.clone());
                        i += 1;
                    }
                    Statement::Let(l) => {
                        if ctx.ivars.contains_key(&l.name) {
                            return Err(syn_err(
                                ctx.source,
                                ctx.path,
                                here,
                                format!(
                                    "Cannot declare `{}` in the constructor: it is an instance variable's name.",
                                    reference_text_of(&l.name)
                                ),
                            ));
                        }
                        let inner = AssignContext {
                            ivars: ctx.ivars,
                            helpers: ctx.helpers,
                            all: ctx.all.clone(),
                            shadow: inner_shadow.clone(),
                            source: ctx.source,
                            path: ctx.path,
                        };
                        if let Some(ref g) = l.guard {
                            let gspan = span_or(&g.span, span_or(&l.span, here));
                            check_guard_uses(g, gspan, state, &inner)?;
                        }
                        if let Some(ref v) = l.value {
                            check_uses(v, state, &inner, here)?;
                        }
                        inner_shadow.insert(l.name.clone());
                        i += 1;
                    }
                    Statement::Fn(_) | Statement::Class(_) => {
                        let start = i;
                        while i < statements.len()
                            && matches!(statements[i], Statement::Fn(_) | Statement::Class(_))
                        {
                            let dname = match &statements[i] {
                                Statement::Fn(f) => f.name.as_ref(),
                                Statement::Class(c) => c.name.as_ref(),
                                _ => None,
                            };
                            if let Some(n) = dname {
                                if ctx.ivars.contains_key(n) {
                                    return Err(syn_err(
                                        ctx.source,
                                        ctx.path,
                                        here,
                                        format!(
                                            "Cannot declare `{}` in the constructor: it is an instance variable's name.",
                                            reference_text_of(n)
                                        ),
                                    ));
                                }
                                inner_shadow.insert(n.clone());
                            }
                            i += 1;
                        }
                        let inner = AssignContext {
                            ivars: ctx.ivars,
                            helpers: ctx.helpers,
                            all: ctx.all.clone(),
                            shadow: inner_shadow.clone(),
                            source: ctx.source,
                            path: ctx.path,
                        };
                        for s in &statements[start..i] {
                            match s {
                                Statement::Fn(f) => {
                                    check_fn_uses(f, state, &inner, here)?;
                                }
                                Statement::Class(c) => {
                                    check_class_expr_uses(c, state, &inner, here)?;
                                }
                                _ => {}
                            }
                        }
                    }
                    _ => {
                        let inner = AssignContext {
                            ivars: ctx.ivars,
                            helpers: ctx.helpers,
                            all: ctx.all.clone(),
                            shadow: inner_shadow.clone(),
                            source: ctx.source,
                            path: ctx.path,
                        };
                        analyze_stmt(&statements[i], state, &inner, here)?;
                        i += 1;
                    }
                }
            }

            if let Some(res) = result {
                let inner = AssignContext {
                    ivars: ctx.ivars,
                    helpers: ctx.helpers,
                    all: ctx.all.clone(),
                    shadow: inner_shadow,
                    source: ctx.source,
                    path: ctx.path,
                };
                if matches!(res.expr.as_ref(), Expr::Block { .. }) {
                    analyze_expr(&res.expr, state, &inner, here)?;
                } else {
                    check_uses(&res.expr, state, &inner, here)?;
                }
            }
            Ok(())
        }
        Expr::SuperConstruct { args, .. } => {
            for arg in args {
                check_call_arg_uses(arg, state, ctx, here)?;
            }
            let super_key = Wtf8String::from(SUPER_CALLED);
            if state.maybe.contains(&super_key) {
                return Err(syn_err(
                    ctx.source,
                    ctx.path,
                    here,
                    "Cannot call `super(...)` twice.",
                ));
            }
            state.assigned.insert(super_key.clone());
            state.maybe.insert(super_key);
            Ok(())
        }
        Expr::If {
            test,
            then_branch,
            else_branch,
            ..
        } => {
            check_uses(test, state, ctx, here)?;
            let mut then_state = state.clone();
            let mut else_state = state.clone();
            analyze_expr(then_branch, &mut then_state, ctx, here)?;
            if let Some(eb) = else_branch {
                analyze_expr(eb, &mut else_state, ctx, here)?;
            }
            if then_state.done && else_state.done {
                state.done = true;
            } else if then_state.done {
                state.assigned = else_state.assigned;
            } else if else_state.done {
                state.assigned = then_state.assigned;
            } else {
                state.assigned = then_state
                    .assigned
                    .into_iter()
                    .filter(|n| else_state.assigned.contains(n))
                    .collect();
            }
            state.maybe = then_state.maybe.union(&else_state.maybe).cloned().collect();
            Ok(())
        }
        Expr::Throw(_) => {
            check_uses(node, state, ctx, here)?;
            state.done = true;
            Ok(())
        }
        _ => check_uses(node, state, ctx, here),
    }
}

fn analyze_stmt(
    stmt: &Statement,
    state: &mut AssignState,
    ctx: &AssignContext<'_>,
    outer_span: &Span,
) -> Result<(), ParseError> {
    if state.done {
        return Ok(());
    }
    match stmt {
        Statement::Assign(a) => {
            let here = span_or(&a.span, outer_span);
            let Some(&ivar) = ctx.ivars.get(&a.name) else {
                return check_uses(&a.value, state, ctx, here);
            };
            if ctx.shadow.contains(&a.name) {
                return check_uses(&a.value, state, ctx, here);
            }
            // Compound assignment (`x += expr`) reads `x` first.
            if a.op.is_some() && !state.assigned.contains(&a.name) {
                return Err(syn_err(
                    ctx.source,
                    ctx.path,
                    span_or(&a.name_span, here),
                    format!(
                        "Cannot use instance variable `{}` before it is assigned.",
                        reference_text_of(&a.name)
                    ),
                ));
            }
            check_uses(&a.value, state, ctx, here)?;
            if a.optional_span.is_some() && !ivar.optional {
                return Err(syn_err(
                    ctx.source,
                    ctx.path,
                    here,
                    format!(
                        "Cannot assign with `?` to `{}`: it is declared without `?`, so it may not hold `void`.",
                        reference_text_of(&a.name)
                    ),
                ));
            }
            if state.maybe.contains(&a.name) && !ivar.mutable {
                return Err(syn_err(
                    ctx.source,
                    ctx.path,
                    here,
                    format!(
                        "Cannot assign instance variable `{}` twice.",
                        reference_text_of(&a.name)
                    ),
                ));
            }
            state.assigned.insert(a.name.clone());
            state.maybe.insert(a.name.clone());
            Ok(())
        }
        Statement::Expr(e) => analyze_expr(e, state, ctx, outer_span),
        _ => Ok(()),
    }
}

fn check_call_arg_uses(
    arg: &CallArg,
    state: &AssignState,
    ctx: &AssignContext<'_>,
    here: &Span,
) -> Result<(), ParseError> {
    match arg {
        CallArg::Positional { expr, .. }
        | CallArg::OptionalPositional { expr, .. }
        | CallArg::Spread { expr, .. }
        | CallArg::KeywordSpread { expr, .. } => check_uses(expr, state, ctx, here),
        CallArg::Keyword(kw) => {
            if let RecordKey::Computed(k) = &kw.key {
                check_uses(k, state, ctx, here)?;
            }
            match &kw.value {
                KeywordArgValue::Expr(e) | KeywordArgValue::Optional { expr: e, .. } => {
                    check_uses(e, state, ctx, here)
                }
            }
        }
    }
}

fn check_fn_uses(
    fn_def: &FnDef,
    state: &AssignState,
    ctx: &AssignContext<'_>,
    here: &Span,
) -> Result<(), ParseError> {
    let fn_span = span_or(&fn_def.span, here);
    for p in &fn_def.params {
        if let Some(ref g) = p.guard {
            let gspan = span_or(&g.span, span_or(&p.span, fn_span));
            check_guard_uses(g, gspan, state, ctx)?;
        }
    }
    if let Some(ref rg) = fn_def.result_guard
        && let Some(g) = guard_ref_of(rg)
    {
        let gspan = span_or(&g.span, fn_span);
        check_guard_uses(g, gspan, state, ctx)?;
    }
    let mut inner_shadow = ctx.shadow.clone();
    if fn_def.binds_own_name {
        let own = fn_def
            .name
            .clone()
            .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
        inner_shadow.insert(own);
    }
    for p in &fn_def.params {
        if let Some(ref n) = p.name {
            inner_shadow.insert(n.clone());
        }
    }
    let inner = AssignContext {
        ivars: ctx.ivars,
        helpers: ctx.helpers,
        all: ctx.all.clone(),
        shadow: inner_shadow,
        source: ctx.source,
        path: ctx.path,
    };
    check_uses(&fn_def.body, state, &inner, fn_span)
}

fn check_class_expr_uses(
    cls: &ClassDef,
    state: &AssignState,
    ctx: &AssignContext<'_>,
    here: &Span,
) -> Result<(), ParseError> {
    let cspan = span_or(&cls.span, here);
    check_uses(&cls.superclass, state, ctx, cspan)?;
    let mut inner_shadow = ctx.shadow.clone();
    inner_shadow.insert(Wtf8String::from("this"));
    inner_shadow.insert(Wtf8String::from("super"));
    inner_shadow.insert(Wtf8String::from("class"));
    inner_shadow.insert(cls.own_name());
    for v in &cls.instance_vars {
        inner_shadow.insert(v.name.clone());
    }
    for f in &cls.instance_funcs {
        if let Some(ref n) = f.name {
            inner_shadow.insert(n.clone());
        }
    }
    let inner = AssignContext {
        ivars: ctx.ivars,
        helpers: ctx.helpers,
        all: ctx.all.clone(),
        shadow: inner_shadow,
        source: ctx.source,
        path: ctx.path,
    };
    for v in &cls.instance_vars {
        if let Some(ref g) = v.guard {
            let gspan = span_or(&g.span, span_or(&v.span, cspan));
            check_guard_uses(g, gspan, state, &inner)?;
        }
    }
    check_fn_uses(&cls.instance_constructor, state, &inner, cspan)?;
    for m in &cls.instance_methods {
        check_fn_uses(m, state, &inner, cspan)?;
    }
    for f in &cls.instance_funcs {
        check_fn_uses(f, state, &inner, cspan)?;
    }
    Ok(())
}

fn check_uses(
    node: &Expr,
    state: &AssignState,
    ctx: &AssignContext<'_>,
    outer_span: &Span,
) -> Result<(), ParseError> {
    walk_expr_with_shadow(
        node,
        &ctx.shadow,
        outer_span,
        &mut |wn, shadow, where_span| match wn {
            WalkNode::Assign(a) => {
                if let Some(&ivar) = ctx.ivars.get(&a.name)
                    && !shadow.contains(&a.name)
                {
                    let can_reassign_let = ivar.mutable
                        && state.assigned.contains(&a.name)
                        && (ivar.guard.is_none() || state.guarded.contains(&a.name));
                    if !can_reassign_let {
                        return Err(syn_err(
                            ctx.source,
                            ctx.path,
                            span_or(&a.span, where_span),
                            format!(
                                "Cannot assign instance variable `{}` here: a constructor assigns one only in a statement of its body, or of a block of an `if` there.",
                                reference_text_of(&a.name)
                            ),
                        ));
                    }
                    if a.op.is_some() && !state.assigned.contains(&a.name) {
                        return Err(syn_err(
                            ctx.source,
                            ctx.path,
                            span_or(&a.name_span, where_span),
                            format!(
                                "Cannot use instance variable `{}` before it is assigned.",
                                reference_text_of(&a.name)
                            ),
                        ));
                    }
                }
                Ok(())
            }
            WalkNode::SuperConstruct { span } => {
                if !shadow.contains(&Wtf8String::from("this")) {
                    return Err(syn_err(
                        ctx.source,
                        ctx.path,
                        span_or(span, where_span),
                        "Cannot call `super(...)` here: a constructor calls it only in a statement of its body, or of a block of an `if` there.",
                    ));
                }
                Ok(())
            }
            WalkNode::Var { name, span } => {
                if shadow.contains(name) {
                    return Ok(());
                }
                if ctx.helpers.contains(name) {
                    if !ctx.all.iter().all(|v| state.assigned.contains(*v)) {
                        return Err(syn_err(
                            ctx.source,
                            ctx.path,
                            span_or(span, where_span),
                            format!(
                                "Cannot use helper function `{}` before every instance variable is assigned.",
                                reference_text_of(name)
                            ),
                        ));
                    }
                } else if ctx.ivars.contains_key(name) && !state.assigned.contains(name) {
                    return Err(syn_err(
                        ctx.source,
                        ctx.path,
                        span_or(span, where_span),
                        format!(
                            "Cannot use instance variable `{}` before it is assigned.",
                            reference_text_of(name)
                        ),
                    ));
                }
                Ok(())
            }
        },
    )
}

enum WalkNode<'a> {
    Assign(&'a flan_ast::AssignStmt),
    SuperConstruct {
        span: &'a Span,
    },
    Var {
        name: &'a Wtf8String,
        span: &'a Span,
    },
}

/// Iterative AST walk tracking shadowed names (`AstWalk.firstOf`).
fn walk_expr_with_shadow<'a>(
    root: &'a Expr,
    initial_shadow: &HashSet<Wtf8String>,
    outer_span: &'a Span,
    visit: &mut impl FnMut(WalkNode<'a>, &HashSet<Wtf8String>, &'a Span) -> Result<(), ParseError>,
) -> Result<(), ParseError> {
    enum Work<'a> {
        Expr(&'a Expr, &'a Span),
        Stmt(&'a Statement, &'a Span),
        FnDef(&'a FnDef, &'a Span),
        Guard(&'a GuardRef, &'a Span),
        Shadow(Wtf8String),
        RestoreShadow(HashSet<Wtf8String>),
    }

    let mut shadow = initial_shadow.clone();
    let mut stack: Vec<Work<'a>> = vec![Work::Expr(root, outer_span)];

    while let Some(item) = stack.pop() {
        match item {
            Work::Shadow(n) => {
                shadow.insert(n);
            }
            Work::RestoreShadow(prev) => {
                shadow = prev;
            }
            Work::Guard(g, where_span) => {
                visit(
                    WalkNode::Var {
                        name: &g.name,
                        span: &g.span,
                    },
                    &shadow,
                    where_span,
                )?;
            }
            Work::FnDef(f, where_span) => {
                let fspan = span_or(&f.span, where_span);
                let saved = shadow.clone();
                stack.push(Work::RestoreShadow(saved));
                stack.push(Work::Expr(&f.body, fspan));
                for p in &f.params {
                    if let Some(ref n) = p.name {
                        stack.push(Work::Shadow(n.clone()));
                    }
                }
                if f.binds_own_name {
                    let own = f
                        .name
                        .clone()
                        .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
                    stack.push(Work::Shadow(own));
                }
                // Guards resolve in the outer scope (before Shadow pushes).
                if let Some(ref rg) = f.result_guard
                    && let Some(g) = guard_ref_of(rg)
                {
                    stack.push(Work::Guard(g, fspan));
                }
                for p in f.params.iter().rev() {
                    if let Some(ref g) = p.guard {
                        stack.push(Work::Guard(g, span_or(&p.span, fspan)));
                    }
                }
            }
            Work::Stmt(stmt, where_span) => match stmt {
                Statement::Const(c) => {
                    let cspan = span_or(&c.span, where_span);
                    stack.push(Work::Shadow(c.name.clone()));
                    stack.push(Work::Expr(&c.value, cspan));
                    if let Some(ref g) = c.guard {
                        stack.push(Work::Guard(g, cspan));
                    }
                }
                Statement::Let(l) => {
                    let lspan = span_or(&l.span, where_span);
                    stack.push(Work::Shadow(l.name.clone()));
                    if let Some(ref v) = l.value {
                        stack.push(Work::Expr(v, lspan));
                    }
                    if let Some(ref g) = l.guard {
                        stack.push(Work::Guard(g, lspan));
                    }
                }
                Statement::Assign(a) => {
                    let aspan = span_or(&a.span, where_span);
                    visit(WalkNode::Assign(a), &shadow, aspan)?;
                    stack.push(Work::Expr(&a.value, aspan));
                }
                Statement::Fn(f) => stack.push(Work::FnDef(f, where_span)),
                Statement::Class(c) => {
                    push_class_walk(c, where_span, &shadow, &mut stack);
                }
                Statement::Expr(e) => stack.push(Work::Expr(e, where_span)),
            },
            Work::Expr(expr, where_span) => {
                let here = span_or(expr.span(), where_span);
                match expr {
                    Expr::Literal { .. } | Expr::Void { .. } => {}
                    Expr::Var { name, span } => {
                        visit(WalkNode::Var { name, span }, &shadow, here)?;
                    }
                    Expr::SuperConstruct { args, span } => {
                        visit(WalkNode::SuperConstruct { span }, &shadow, here)?;
                        push_call_args_children(args, &mut stack, |e| Work::Expr(e, here));
                    }
                    Expr::Block {
                        breaker,
                        statements,
                        result,
                        ..
                    } => {
                        let saved = shadow.clone();
                        stack.push(Work::RestoreShadow(saved));
                        if let Some(res) = result {
                            stack.push(Work::Expr(&res.expr, here));
                        }
                        let mut i = statements.len();
                        while i > 0 {
                            i -= 1;
                            if matches!(statements[i], Statement::Fn(_) | Statement::Class(_)) {
                                let end = i + 1;
                                while i > 0
                                    && matches!(
                                        statements[i - 1],
                                        Statement::Fn(_) | Statement::Class(_)
                                    )
                                {
                                    i -= 1;
                                }
                                for s in statements[i..end].iter().rev() {
                                    stack.push(Work::Stmt(s, here));
                                }
                                for s in &statements[i..end] {
                                    match s {
                                        Statement::Fn(f) => {
                                            if let Some(ref n) = f.name {
                                                stack.push(Work::Shadow(n.clone()));
                                            }
                                        }
                                        Statement::Class(c) => {
                                            if let Some(ref n) = c.name {
                                                stack.push(Work::Shadow(n.clone()));
                                            }
                                        }
                                        _ => {}
                                    }
                                }
                            } else {
                                stack.push(Work::Stmt(&statements[i], here));
                            }
                        }
                        if let Some(b) = breaker {
                            stack.push(Work::Shadow(b.clone()));
                        }
                    }
                    Expr::Try(t) => {
                        if let Some(ref fin) = t.finally_block {
                            stack.push(Work::Expr(fin, here));
                        }
                        if let Some(ref h) = t.handler {
                            let saved = shadow.clone();
                            stack.push(Work::RestoreShadow(saved));
                            stack.push(Work::Expr(h, here));
                            if let Some(ref cb) = t.catch_binding {
                                stack.push(Work::Shadow(cb.name.clone()));
                            }
                        }
                        stack.push(Work::Expr(&t.body, here));
                    }
                    Expr::Fn(f) => stack.push(Work::FnDef(f, here)),
                    Expr::Class(c) => {
                        push_class_walk(c, here, &shadow, &mut stack);
                    }
                    other => push_expr_children(other, &mut stack, |e| Work::Expr(e, here)),
                }
            }
        }
    }

    fn push_class_walk<'a>(
        c: &'a ClassDef,
        where_span: &'a Span,
        shadow: &HashSet<Wtf8String>,
        stack: &mut Vec<Work<'a>>,
    ) {
        let cspan = span_or(&c.span, where_span);
        let saved = shadow.clone();
        stack.push(Work::RestoreShadow(saved));
        for f in c.instance_funcs.iter().rev() {
            stack.push(Work::FnDef(f, cspan));
        }
        for m in c.instance_methods.iter().rev() {
            stack.push(Work::FnDef(m, cspan));
        }
        stack.push(Work::FnDef(&c.instance_constructor, cspan));
        for v in c.instance_vars.iter().rev() {
            if let Some(ref g) = v.guard {
                stack.push(Work::Guard(g, span_or(&v.span, cspan)));
            }
        }
        for f in &c.instance_funcs {
            if let Some(ref n) = f.name {
                stack.push(Work::Shadow(n.clone()));
            }
        }
        for v in &c.instance_vars {
            stack.push(Work::Shadow(v.name.clone()));
        }
        stack.push(Work::Shadow(c.own_name()));
        stack.push(Work::Shadow(Wtf8String::from("this")));
        stack.push(Work::Shadow(Wtf8String::from("super")));
        stack.push(Work::Shadow(Wtf8String::from("class")));
        // Superclass is evaluated in the outer scope.
        stack.push(Work::Expr(&c.superclass, cspan));
    }

    Ok(())
}
