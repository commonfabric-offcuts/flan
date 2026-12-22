//! Static checks for `class` definitions, mirroring JS `ClassChecks.js`
//! line-for-line for core classes (instance variables, constructor definite
//! assignment, methods/getters/operators, helper functions, and member guards).

use std::collections::{HashMap, HashSet};

use flan_ast::{
    CallArg, ClassDef, ClassVarDecl, Expr, FnDef, GuardRef, KeywordArgValue, MessageName,
    ParamKind, Program, RecordKey, ResultGuard, Statement,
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

/// Names of methods every `Class` has (cannot be defined as a static method),
/// matching JS `ClassRefs.classMethodNames()`.
pub(crate) const CLASS_METHOD_NAMES: &[&str] = &[
    "get class",
    "class",
    "get iota",
    "iota",
    "hash",
    "op :==:",
    "op :<=>:",
    "op ==",
    "op <=>",
    "get name",
    "name",
    "get superclass",
    "superclass",
    "op new",
    "op instanceof from",
    "accepts",
    "assertAccepts",
];

/// Class-side operator methods which an object method may not define.
const CLASS_SIDE_OPERATORS: &[&str] = &["op new", "op instanceof from", "op as from"];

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

/// Additional operator methods a class may define for itself as static methods.
fn class_operator_arity(name: &str) -> Option<Option<(usize, usize)>> {
    match name {
        "op as from" => Some(Some((1, 1))),
        _ => None,
    }
}

fn var_word_of(v: &ClassVarDecl, with_article: bool) -> &'static str {
    match (v.member_class, with_article) {
        (true, true) => "a member class",
        (true, false) => "member class",
        (false, true) => "an instance variable",
        (false, false) => "instance variable",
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
        for f in c.static_funcs.iter().rev() {
            stack.push(Work::FnDef(f));
        }
        for m in c.static_methods.iter().rev() {
            stack.push(Work::FnDef(m));
        }
        stack.push(Work::FnDef(&c.static_constructor));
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

/// Resolves whether `target` (`class` or `own_name`) refers to `node` under
/// `shadow`, returning `Some(via_keyword)` (`true` for `class`, `false` for
/// `own_name`) or `None`.
fn target_resolves_to_class(
    target: &Expr,
    own_name: &Wtf8String,
    name_hidden: bool,
    shadow: &ShadowScope,
) -> Option<bool> {
    let Expr::Var { name, .. } = target else {
        return None;
    };
    let this_name = Wtf8String::from("this");
    let class_kw = Wtf8String::from("class");
    if name == &class_kw {
        if shadow.contains(&this_name) || shadow.contains(&class_kw) {
            None
        } else {
            Some(true)
        }
    } else if name == own_name && !name_hidden && !shadow.contains(own_name) {
        Some(false)
    } else {
        None
    }
}

fn class_name_hidden(node: &ClassDef, own_name: &Wtf8String) -> bool {
    node.instance_vars.iter().any(|v| &v.name == own_name)
        || node
            .instance_funcs
            .iter()
            .any(|f| f.name.as_ref() == Some(own_name))
        || node.static_vars.iter().any(|v| &v.name == own_name)
        || node
            .static_funcs
            .iter()
            .any(|f| f.name.as_ref() == Some(own_name))
}

fn check_one_class(node: &ClassDef, source: &str, path: Option<&str>) -> Result<(), ParseError> {
    let span = &node.span;
    let ivars: HashMap<&Wtf8String, &ClassVarDecl> =
        node.instance_vars.iter().map(|v| (&v.name, v)).collect();
    let mut helpers: HashMap<&Wtf8String, &'static str> = HashMap::new();
    for f in &node.instance_funcs {
        if let Some(ref n) = f.name {
            helpers.insert(n, "helper function");
        }
    }
    for v in &node.instance_vars {
        if v.member_class {
            helpers.insert(&v.name, "member class");
        }
    }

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
        if let Some(&v) = ivars.get(name) {
            return Err(syn_err(
                source,
                path,
                mspan,
                format!(
                    "Cannot name method `{}` like {}.",
                    name_text_of_wtf8(name),
                    var_word_of(v, true)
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
        if let Some(msg) = method_kind_problem(m, false) {
            return Err(syn_err(source, path, mspan, msg));
        }
        method_names.insert(name);
    }

    // 2. Helper function names vs instance variables / member classes.
    for f in &node.instance_funcs {
        let name = f.name.as_ref().expect("helper has name");
        if let Some(&v) = ivars.get(name) {
            return Err(syn_err(
                source,
                path,
                span_or(&f.span, span),
                format!(
                    "Cannot name helper function `{}` like {}.",
                    reference_text_of(name),
                    var_word_of(v, true)
                ),
            ));
        }
    }

    // 3. Static method names & getter/operator signatures (`#checkStatics`).
    if node.has_statics() {
        check_statics(node, source, path)?;
    }

    // 4. Side separation (`ofObjects` vs `ofClass`), `class.<name>` in static
    // code, `super(...)` outside constructor, static variable assignments
    // outside static block, and var guards (`#checkSides`).
    check_sides(node, &ivars, &helpers, source, path)?;

    // 5. Assignments to `const` instance variables (or member classes) in
    // instance methods/helpers, and any instance variable in static code.
    let const_ivars: HashMap<&Wtf8String, &ClassVarDecl> = node
        .instance_vars
        .iter()
        .filter(|v| !v.mutable)
        .map(|v| (&v.name, v))
        .collect();
    if !const_ivars.is_empty() {
        for m in &node.instance_methods {
            check_no_ivar_assign(
                m,
                &const_ivars,
                "Cannot assign to instance variable `%` outside the constructor.",
                source,
                path,
            )?;
        }
        for f in &node.instance_funcs {
            check_no_ivar_assign(
                f,
                &const_ivars,
                "Cannot assign to instance variable `%` outside the constructor.",
                source,
                path,
            )?;
        }
    }
    if !ivars.is_empty() {
        check_no_ivar_assign(
            &node.static_constructor,
            &ivars,
            "Cannot use instance variable `%` in the class's static code.",
            source,
            path,
        )?;
        for m in &node.static_methods {
            check_no_ivar_assign(
                m,
                &ivars,
                "Cannot use instance variable `%` in the class's static code.",
                source,
                path,
            )?;
        }
        for f in &node.static_funcs {
            check_no_ivar_assign(
                f,
                &ivars,
                "Cannot use instance variable `%` in the class's static code.",
                source,
                path,
            )?;
        }
    }

    // 6. Reject instance members in instance method/helper guards, and static
    // helpers in static method/helper guards.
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

    if !node.static_funcs.is_empty() {
        let sfuncs: HashSet<&Wtf8String> = node
            .static_funcs
            .iter()
            .filter_map(|f| f.name.as_ref())
            .collect();
        for (list, owner) in [
            (&node.static_methods, "a static method's"),
            (&node.static_funcs, "a static helper function's"),
        ] {
            for fn_def in list {
                let fn_span = span_or(&fn_def.span, span);
                for p in &fn_def.params {
                    if let Some(ref g) = p.guard
                        && sfuncs.contains(&g.name)
                    {
                        let gspan = span_or(&g.span, span_or(&p.span, fn_span));
                        return Err(syn_err(
                            source,
                            path,
                            gspan,
                            format!(
                                "Cannot use static helper function `{}` in {owner} guard.",
                                reference_text_of(&g.name)
                            ),
                        ));
                    }
                }
                if let Some(ref rg) = fn_def.result_guard
                    && let Some(g) = guard_ref_of(rg)
                    && sfuncs.contains(&g.name)
                {
                    let gspan = span_or(&g.span, fn_span);
                    return Err(syn_err(
                        source,
                        path,
                        gspan,
                        format!(
                            "Cannot use static helper function `{}` in {owner} guard.",
                            reference_text_of(&g.name)
                        ),
                    ));
                }
            }
        }
    }

    // 7. Instance constructor & static constructor definite-assignment analysis.
    check_constructor(node, &ivars, &helpers, source, path)?;
    check_static_constructor(node, source, path)
}

fn check_statics(node: &ClassDef, source: &str, path: Option<&str>) -> Result<(), ParseError> {
    let span = &node.span;
    let cvars: HashMap<&Wtf8String, &ClassVarDecl> =
        node.static_vars.iter().map(|v| (&v.name, v)).collect();
    let static_funcs: HashSet<&Wtf8String> = node
        .static_funcs
        .iter()
        .filter_map(|f| f.name.as_ref())
        .collect();
    let mut method_names: HashSet<&Wtf8String> = HashSet::new();
    for m in &node.static_methods {
        let name = m.name.as_ref().expect("static method has name");
        let mspan = span_or(&m.span, span);
        if method_names.contains(name) {
            return Err(syn_err(
                source,
                path,
                mspan,
                format!(
                    "Cannot define static method `{}` twice.",
                    name_text_of_wtf8(name)
                ),
            ));
        }
        if let Some(&v) = cvars.get(name) {
            let what = if v.member_class {
                "a static member class"
            } else {
                "a static variable"
            };
            return Err(syn_err(
                source,
                path,
                mspan,
                format!(
                    "Cannot name static method `{}` like {what}.",
                    name_text_of_wtf8(name)
                ),
            ));
        }
        if static_funcs.contains(name) {
            return Err(syn_err(
                source,
                path,
                mspan,
                format!(
                    "Cannot name static method `{}` like a static helper function.",
                    name_text_of_wtf8(name)
                ),
            ));
        }
        if let Some(s) = name.as_str()
            && CLASS_METHOD_NAMES.contains(&s)
        {
            return Err(syn_err(
                source,
                path,
                mspan,
                format!(
                    "Cannot define static method `{}`: every class has a method of that name.",
                    name_text_of_wtf8(name)
                ),
            ));
        }
        if let Some(msg) = method_kind_problem(m, true) {
            return Err(syn_err(source, path, mspan, msg));
        }
        method_names.insert(name);
    }
    Ok(())
}

fn check_sides(
    node: &ClassDef,
    ivars: &HashMap<&Wtf8String, &ClassVarDecl>,
    helpers: &HashMap<&Wtf8String, &'static str>,
    source: &str,
    path: Option<&str>,
) -> Result<(), ParseError> {
    let span = &node.span;
    let cvars: HashSet<&Wtf8String> = node.static_vars.iter().map(|v| &v.name).collect();
    let let_cvars: HashSet<&Wtf8String> = node
        .static_vars
        .iter()
        .filter(|v| v.mutable)
        .map(|v| &v.name)
        .collect();
    let own_name = node.own_name();
    let name_hidden = class_name_hidden(node, &own_name);

    let mut of_objects: HashMap<&Wtf8String, &'static str> = HashMap::new();
    for &name in ivars.keys() {
        of_objects.insert(name, "instance variable");
    }
    for (&name, &word) in helpers {
        of_objects.insert(name, word);
    }

    let mut of_class: HashMap<&Wtf8String, &'static str> = HashMap::new();
    for v in &node.static_vars {
        of_class.insert(
            &v.name,
            if v.member_class {
                "static member class"
            } else {
                "static variable"
            },
        );
    }
    for f in &node.static_funcs {
        if let Some(ref n) = f.name {
            of_class.insert(n, "static helper function");
        }
    }

    let cross_use = |is_static: bool, word: &str, name: &Wtf8String| -> String {
        let side = if is_static {
            "in the class's static code."
        } else {
            "outside the class's static code."
        };
        format!("Cannot use {word} `{}` {side}", reference_text_of(name))
    };

    let check_var_guards = |vars: &[ClassVarDecl], is_static: bool| -> Result<(), ParseError> {
        let others = if is_static { &of_objects } else { &of_class };
        let side = if is_static { "static" } else { "instance" };
        for v in vars {
            if let Some(ref g) = v.guard {
                let gspan = span_or(&g.span, span_or(&v.span, span));
                if let Some(&word) = others.get(&g.name) {
                    return Err(syn_err(
                        source,
                        path,
                        gspan,
                        cross_use(is_static, word, &g.name),
                    ));
                }
                if g.name == v.name {
                    return Err(syn_err(
                        source,
                        path,
                        gspan,
                        format!(
                            "Cannot use {side} variable `{}` before it is assigned.",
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
        Ok(())
    };

    check_var_guards(&node.instance_vars, false)?;

    let this_name = Wtf8String::from("this");
    let class_kw = Wtf8String::from("class");

    let mut parts: Vec<(&FnDef, bool, bool, bool)> = Vec::new();
    parts.push((&node.instance_constructor, false, true, false));
    for m in &node.instance_methods {
        parts.push((m, false, false, false));
    }
    for f in &node.instance_funcs {
        parts.push((f, false, false, false));
    }
    parts.push((&node.static_constructor, true, false, true));
    for m in &node.static_methods {
        parts.push((m, true, false, false));
    }
    for f in &node.static_funcs {
        parts.push((f, true, false, false));
    }

    for (part, is_static, is_ctor, is_static_ctor) in parts {
        if is_static_ctor {
            check_var_guards(&node.static_vars, true)?;
        }
        let others = if is_static { &of_objects } else { &of_class };
        let part_span = span_or(&part.span, span);
        let mut shadow = ShadowScope::new();
        // Check part's own param/result guards in outer scope (before params).
        for p in &part.params {
            if let Some(ref g) = p.guard
                && let Some(&word) = others.get(&g.name)
            {
                let gspan = span_or(&g.span, span_or(&p.span, part_span));
                return Err(syn_err(
                    source,
                    path,
                    gspan,
                    cross_use(is_static, word, &g.name),
                ));
            }
        }
        if let Some(ref rg) = part.result_guard
            && let Some(g) = guard_ref_of(rg)
            && let Some(&word) = others.get(&g.name)
        {
            let gspan = span_or(&g.span, part_span);
            return Err(syn_err(
                source,
                path,
                gspan,
                cross_use(is_static, word, &g.name),
            ));
        }

        for p in &part.params {
            if let Some(ref n) = p.name {
                shadow.push(n.clone());
            }
        }

        walk_expr_with_shadow(
            &part.body,
            &mut shadow,
            part_span,
            &mut |wn, shadow, where_span| match wn {
                WalkNode::StaticRef { target, name, span } => {
                    if let Some(via_keyword) =
                        target_resolves_to_class(target, &own_name, name_hidden, shadow)
                        && via_keyword
                        && is_static
                    {
                        return Err(syn_err(
                            source,
                            path,
                            span_or(span, where_span),
                            format!(
                                "Cannot use `class.{}` in the class's static code.",
                                name_text_of_wtf8(name)
                            ),
                        ));
                    }
                    Ok(())
                }
                WalkNode::ClassSideCall {
                    target,
                    shown_member,
                    span,
                } => {
                    if is_static
                        && let Some(true) =
                            target_resolves_to_class(target, &own_name, name_hidden, shadow)
                    {
                        let shown = match shown_member {
                            Some(m) => {
                                let stripped = if m.as_bytes().starts_with(b"get ") {
                                    m.slice_code_points(4, m.code_point_len())
                                } else {
                                    m.clone()
                                };
                                format!("class.{}", name_text_of_wtf8(&stripped))
                            }
                            None => "class(*...)".to_string(),
                        };
                        return Err(syn_err(
                            source,
                            path,
                            span_or(span, where_span),
                            format!("Cannot use `{shown}` in the class's static code."),
                        ));
                    }
                    Ok(())
                }
                WalkNode::SuperConstruct { span } => {
                    if !is_ctor && !shadow.contains(&this_name) {
                        return Err(syn_err(
                            source,
                            path,
                            span_or(span, where_span),
                            "Cannot call `super(...)` outside the constructor.",
                        ));
                    }
                    Ok(())
                }
                WalkNode::Assign(a) => {
                    if !shadow.contains(&a.name) && cvars.contains(&a.name) && !is_static_ctor {
                        if !let_cvars.contains(&a.name) {
                            return Err(syn_err(
                                source,
                                path,
                                span_or(&a.span, where_span),
                                format!(
                                    "Cannot assign to static variable `{}` outside a static block.",
                                    reference_text_of(&a.name)
                                ),
                            ));
                        } else if !is_static {
                            return Err(syn_err(
                                source,
                                path,
                                span_or(&a.span, where_span),
                                cross_use(false, "static variable", &a.name),
                            ));
                        }
                    }
                    Ok(())
                }
                WalkNode::Var { name, span } => {
                    if shadow.contains(name) {
                        return Ok(());
                    }
                    if let Some(&word) = others.get(name) {
                        return Err(syn_err(
                            source,
                            path,
                            span_or(span, where_span),
                            cross_use(is_static, word, name),
                        ));
                    }
                    if name == &class_kw && !shadow.contains(&this_name) {
                        // Bare `class` only allowed as target of class-side calls/StaticRef,
                        // which skip pushing bare `Var("class")` in `walk_expr_with_shadow`.
                        return Err(syn_err(
                            source,
                            path,
                            span_or(span, where_span),
                            "Cannot use `class` except to begin a class or `class.<name>`.",
                        ));
                    }
                    Ok(())
                }
            },
        )?;
    }

    Ok(())
}

fn check_not_instance_member_in_guard(
    g: &GuardRef,
    gspan: &Span,
    ivars: &HashMap<&Wtf8String, &ClassVarDecl>,
    helpers: &HashMap<&Wtf8String, &'static str>,
    owner: &str,
    source: &str,
    path: Option<&str>,
) -> Result<(), ParseError> {
    if let Some(&v) = ivars.get(&g.name) {
        let what = if v.member_class {
            "member class"
        } else {
            "instance variable"
        };
        return Err(syn_err(
            source,
            path,
            gspan,
            format!(
                "Cannot use {what} `{}` in {owner} guard.",
                reference_text_of(&g.name)
            ),
        ));
    }
    if helpers.contains_key(&g.name) {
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

fn method_kind_problem(method: &FnDef, is_static: bool) -> Option<String> {
    let name = method.name.as_ref()?;
    let shown = name_text_of_wtf8(name);
    let what = if is_static { "static method" } else { "method" };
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
        return Some(if is_static {
            format!(
                "Cannot define static method `{shown}`: no operator a class may define for itself calls it."
            )
        } else {
            format!(
                "Cannot define method `{shown}`: no operator a class may define for its objects calls it."
            )
        });
    };
    if !is_static && CLASS_SIDE_OPERATORS.contains(&s) {
        return Some(format!(
            "Cannot define method `{shown}`: it is a class's own method, not an object's."
        ));
    }
    let arity_opt = object_operator_arity(s).or_else(|| {
        if is_static {
            class_operator_arity(s)
        } else {
            None
        }
    });
    let Some(arity_opt) = arity_opt else {
        return Some(if is_static {
            format!(
                "Cannot define static method `{shown}`: no operator a class may define for itself calls it."
            )
        } else {
            format!(
                "Cannot define method `{shown}`: no operator a class may define for its objects calls it."
            )
        });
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
        "Cannot define {what} `{shown}` with these arguments: its operator passes {passes}{how}."
    ))
}

/// Returns `true` if `body` contains any `super(...)` call belonging to the
/// enclosing class (i.e., outside nested class bodies), mirroring JS
/// `ClassChecks.callsSuper`.
pub(crate) fn calls_super(body: &Expr) -> bool {
    let this_name = Wtf8String::from("this");
    let mut shadow = ShadowScope::new();
    let empty_span = Span::default();
    let mut found = false;
    let _ = walk_expr_with_shadow(body, &mut shadow, &empty_span, &mut |node, shadow, _| {
        if matches!(node, WalkNode::SuperConstruct { .. }) && !shadow.contains(&this_name) {
            found = true;
            return Err(ParseError::Unsupported(String::new()));
        }
        Ok(())
    });
    found
}

/// Checks that no `Assign` in `fn_def` assigns an unshadowed instance variable
/// (or member class) in `vars` (`ClassChecks.#assignmentIn`).
fn check_no_ivar_assign(
    fn_def: &FnDef,
    vars: &HashMap<&Wtf8String, &ClassVarDecl>,
    template: &str,
    source: &str,
    path: Option<&str>,
) -> Result<(), ParseError> {
    let mut shadow = ShadowScope::new();
    for p in &fn_def.params {
        if let Some(ref n) = p.name {
            shadow.push(n.clone());
        }
    }
    walk_expr_with_shadow(
        &fn_def.body,
        &mut shadow,
        &fn_def.span,
        &mut |node, shadow, where_span| match node {
            WalkNode::Assign(a) => {
                if let Some(&v) = vars.get(&a.name)
                    && !shadow.contains(&a.name)
                {
                    let msg = if v.member_class {
                        template.replace("instance variable", "member class")
                    } else {
                        template.to_string()
                    }
                    .replace('%', &reference_text_of(&a.name));
                    return Err(syn_err(source, path, span_or(&a.span, where_span), msg));
                }
                Ok(())
            }
            _ => Ok(()),
        },
    )
}

/// Compact bitset for tracking instance variables (bits `0..ivar_count`) and
/// `super(...)` (bit `ivar_count`) during constructor definite-assignment
/// analysis. Inline `u64` avoids heap allocation for classes with up to 63
/// instance variables.
#[derive(Clone)]
struct VarBits {
    low: u64,
    extra: Vec<u64>,
}

impl VarBits {
    fn new(bit_count: usize) -> Self {
        let extra = if bit_count > 64 {
            vec![0; (bit_count - 64).div_ceil(64)]
        } else {
            Vec::new()
        };
        Self { low: 0, extra }
    }

    fn insert(&mut self, idx: usize) {
        if idx < 64 {
            self.low |= 1u64 << idx;
        } else {
            let w = (idx - 64) / 64;
            let b = (idx - 64) % 64;
            self.extra[w] |= 1u64 << b;
        }
    }

    fn contains(&self, idx: usize) -> bool {
        if idx < 64 {
            (self.low & (1u64 << idx)) != 0
        } else {
            let w = (idx - 64) / 64;
            let b = (idx - 64) % 64;
            (self.extra[w] & (1u64 << b)) != 0
        }
    }

    fn all_first_set(&self, n: usize) -> bool {
        if n == 0 {
            return true;
        }
        let low_bits = n.min(64);
        let low_mask = if low_bits == 64 {
            u64::MAX
        } else {
            (1u64 << low_bits) - 1
        };
        if (self.low & low_mask) != low_mask {
            return false;
        }
        if n <= 64 {
            return true;
        }
        let rem = n - 64;
        let full_words = rem / 64;
        for &w in &self.extra[..full_words] {
            if w != u64::MAX {
                return false;
            }
        }
        let tail_bits = rem % 64;
        if tail_bits > 0 {
            let mask = (1u64 << tail_bits) - 1;
            if (self.extra[full_words] & mask) != mask {
                return false;
            }
        }
        true
    }

    fn intersect_with(&mut self, other: &Self) {
        self.low &= other.low;
        for (a, &b) in self.extra.iter_mut().zip(&other.extra) {
            *a &= b;
        }
    }

    fn union_with(&mut self, other: &Self) {
        self.low |= other.low;
        for (a, &b) in self.extra.iter_mut().zip(&other.extra) {
            *a |= b;
        }
    }
}

/// Undo-log shadow-name set so arbitrarily deep nested blocks push/pop in O(1)
/// without cloning a `HashSet` per block.
pub(crate) struct ShadowScope {
    counts: HashMap<Wtf8String, usize>,
    undo: Vec<Wtf8String>,
}

impl ShadowScope {
    pub(crate) fn new() -> Self {
        Self {
            counts: HashMap::new(),
            undo: Vec::new(),
        }
    }

    pub(crate) fn contains(&self, name: &Wtf8String) -> bool {
        self.counts.contains_key(name)
    }

    pub(crate) fn mark(&self) -> usize {
        self.undo.len()
    }

    pub(crate) fn push(&mut self, name: Wtf8String) {
        *self.counts.entry(name.clone()).or_insert(0) += 1;
        self.undo.push(name);
    }

    pub(crate) fn restore(&mut self, mark: usize) {
        while self.undo.len() > mark {
            let name = self.undo.pop().expect("undo length > mark");
            if let Some(count) = self.counts.get_mut(&name) {
                if *count <= 1 {
                    self.counts.remove(&name);
                } else {
                    *count -= 1;
                }
            }
        }
    }
}

#[derive(Clone)]
struct AssignState {
    assigned: VarBits,
    maybe: VarBits,
    done: bool,
}

struct AssignContext<'a> {
    ivars: &'a HashMap<&'a Wtf8String, &'a ClassVarDecl>,
    ivar_indices: HashMap<&'a Wtf8String, usize>,
    ivar_count: usize,
    super_idx: usize,
    helpers: HashMap<&'a Wtf8String, &'static str>,
    guarded: VarBits,
    is_static: bool,
    has_super: bool,
    own_name: Wtf8String,
    name_hidden: bool,
    making: Option<&'a Wtf8String>,
    source: &'a str,
    path: Option<&'a str>,
}

impl<'a> AssignContext<'a> {
    fn all_ivars_assigned(&self, state: &AssignState) -> bool {
        if let Some(making) = self.making
            && let Some(&making_idx) = self.ivar_indices.get(making)
        {
            for idx in 0..self.ivar_count {
                if idx != making_idx && !state.assigned.contains(idx) {
                    return false;
                }
            }
            return true;
        }
        state.assigned.all_first_set(self.ivar_count)
    }

    fn side(&self) -> &'static str {
        if self.is_static { "static" } else { "instance" }
    }
}

fn has_init_phase(
    expr: &Expr,
    ivars: &HashMap<&Wtf8String, &ClassVarDecl>,
    is_static: bool,
) -> bool {
    let Expr::Block {
        breaker: None,
        statements,
        result,
        ..
    } = expr
    else {
        return false;
    };
    if !is_static && result.is_none() {
        return false;
    }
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
    helpers: &HashMap<&Wtf8String, &'static str>,
    source: &str,
    path: Option<&str>,
) -> Result<(), ParseError> {
    let ctor = &node.instance_constructor;
    let ivar_count = node.instance_vars.len();
    let super_idx = ivar_count;
    let bit_count = ivar_count + 1;
    let ivar_indices: HashMap<&Wtf8String, usize> = node
        .instance_vars
        .iter()
        .enumerate()
        .map(|(i, v)| (&v.name, i))
        .collect();

    let mut state = AssignState {
        assigned: VarBits::new(bit_count),
        maybe: VarBits::new(bit_count),
        done: false,
    };

    let own_name = node.own_name();
    let name_hidden = class_name_hidden(node, &own_name);
    let mut ctx = AssignContext {
        ivars,
        ivar_indices,
        ivar_count,
        super_idx,
        helpers: helpers.clone(),
        guarded: VarBits::new(ivar_count),
        is_static: false,
        has_super: true,
        own_name,
        name_hidden,
        making: None,
        source,
        path,
    };

    let empty_shadow = ShadowScope::new();
    let mut body_shadow = ShadowScope::new();
    for p in &ctor.params {
        if let Some(ref g) = p.guard {
            let gspan = span_or(&g.span, span_or(&p.span, span_or(&ctor.span, &node.span)));
            check_guard_uses(g, gspan, &state, &ctx, &empty_shadow)?;
        }
        if let Some(ref n) = p.name {
            if let Some(&v) = ivars.get(n) {
                let decl_span = p.name_span.as_ref().unwrap_or(&p.span);
                return Err(syn_err(
                    source,
                    path,
                    span_or(decl_span, span_or(&ctor.span, &node.span)),
                    format!(
                        "Cannot declare `{}` in the constructor: it is {}'s name.",
                        reference_text_of(n),
                        var_word_of(v, true)
                    ),
                ));
            }
            body_shadow.push(n.clone());
        }
    }

    let here = span_or(&ctor.span, &node.span);
    analyze_constructor(
        node,
        &node.instance_vars,
        ctor,
        &mut state,
        &mut ctx,
        &mut body_shadow,
        here,
    )?;

    if state.done {
        return Ok(());
    }

    for (idx, v) in node.instance_vars.iter().enumerate() {
        if !state.maybe.contains(idx) {
            let vspan = span_or(&v.span, &node.span);
            let msg = if v.member_class {
                format!(
                    "Member class `{}` is not made by the constructor.",
                    reference_text_of(&v.name)
                )
            } else {
                format!(
                    "Instance variable `{}` has no initializer, and no constructor assigns it.",
                    reference_text_of(&v.name)
                )
            };
            return Err(syn_err(source, path, vspan, msg));
        }
        if !state.assigned.contains(idx) {
            let msg = if v.member_class {
                format!(
                    "Member class `{}` is not made on every path through the constructor.",
                    reference_text_of(&v.name)
                )
            } else {
                format!(
                    "Instance variable `{}` is not assigned on every path through the constructor.",
                    reference_text_of(&v.name)
                )
            };
            return Err(syn_err(source, path, span_or(&ctor.span, &node.span), msg));
        }
    }

    if !state.assigned.contains(super_idx) {
        let msg = if state.maybe.contains(super_idx) {
            "The constructor does not call `super(...)` on every path."
        } else {
            "The constructor does not call `super(...)`."
        };
        return Err(syn_err(source, path, span_or(&ctor.span, &node.span), msg));
    }

    Ok(())
}

fn check_static_constructor(
    node: &ClassDef,
    source: &str,
    path: Option<&str>,
) -> Result<(), ParseError> {
    if !node.has_statics() {
        return Ok(());
    }
    let ctor = &node.static_constructor;
    let cvars: HashMap<&Wtf8String, &ClassVarDecl> =
        node.static_vars.iter().map(|v| (&v.name, v)).collect();
    let var_count = node.static_vars.len();
    let var_indices: HashMap<&Wtf8String, usize> = node
        .static_vars
        .iter()
        .enumerate()
        .map(|(i, v)| (&v.name, i))
        .collect();
    let mut helpers: HashMap<&Wtf8String, &'static str> = HashMap::new();
    for f in &node.static_funcs {
        if let Some(ref n) = f.name {
            helpers.insert(n, "static helper function");
        }
    }
    for v in &node.static_vars {
        if v.member_class {
            helpers.insert(&v.name, "static member class");
        }
    }

    let mut state = AssignState {
        assigned: VarBits::new(var_count),
        maybe: VarBits::new(var_count),
        done: false,
    };

    let own_name = node.own_name();
    let name_hidden = class_name_hidden(node, &own_name);
    let mut ctx = AssignContext {
        ivars: &cvars,
        ivar_indices: var_indices,
        ivar_count: var_count,
        super_idx: var_count,
        helpers,
        guarded: VarBits::new(var_count),
        is_static: true,
        has_super: false,
        own_name,
        name_hidden,
        making: None,
        source,
        path,
    };

    let mut body_shadow = ShadowScope::new();
    let here = span_or(&ctor.span, &node.span);
    analyze_constructor(
        node,
        &node.static_vars,
        ctor,
        &mut state,
        &mut ctx,
        &mut body_shadow,
        here,
    )?;

    if state.done {
        return Ok(());
    }

    for (idx, v) in node.static_vars.iter().enumerate() {
        if !state.maybe.contains(idx) {
            let vspan = span_or(&v.span, &node.span);
            let msg = if v.member_class {
                format!(
                    "Static member class `{}` is not made by the static constructor.",
                    reference_text_of(&v.name)
                )
            } else {
                format!(
                    "Static variable `{}` has no initializer, and no static block assigns it.",
                    reference_text_of(&v.name)
                )
            };
            return Err(syn_err(source, path, vspan, msg));
        }
        if !state.assigned.contains(idx) {
            let msg = if v.member_class {
                format!(
                    "Static member class `{}` is not made on every path through the static constructor.",
                    reference_text_of(&v.name)
                )
            } else {
                format!(
                    "Static variable `{}` is not assigned on every path through the static block.",
                    reference_text_of(&v.name)
                )
            };
            return Err(syn_err(source, path, span_or(&ctor.span, &node.span), msg));
        }
    }

    Ok(())
}

fn has_static_member_fn_guards(
    node: &ClassDef,
    ivars: &HashMap<&Wtf8String, &ClassVarDecl>,
) -> bool {
    for list in [&node.static_methods, &node.static_funcs] {
        for f in list {
            for p in &f.params {
                if let Some(ref g) = p.guard
                    && ivars.contains_key(&g.name)
                {
                    return true;
                }
            }
            if let Some(ref rg) = f.result_guard
                && let Some(g) = guard_ref_of(rg)
                && ivars.contains_key(&g.name)
            {
                return true;
            }
        }
    }
    false
}

fn check_static_member_fn_guards(
    node: &ClassDef,
    state: &AssignState,
    ctx: &AssignContext<'_>,
    here: &Span,
) -> Result<(), ParseError> {
    for list in [&node.static_methods, &node.static_funcs] {
        for f in list {
            let fspan = span_or(&f.span, here);
            let check_one = |g: &GuardRef, fallback: &Span| -> Result<(), ParseError> {
                if let Some(&idx) = ctx.ivar_indices.get(&g.name)
                    && !state.assigned.contains(idx)
                {
                    let is_member = ctx.ivars[&g.name].member_class;
                    let msg = if is_member {
                        format!(
                            "Cannot use static member class `{}` before it is made.",
                            reference_text_of(&g.name)
                        )
                    } else {
                        format!(
                            "Cannot use static variable `{}` before it is assigned.",
                            reference_text_of(&g.name)
                        )
                    };
                    return Err(syn_err(
                        ctx.source,
                        ctx.path,
                        span_or(&g.span, fallback),
                        msg,
                    ));
                }
                Ok(())
            };
            for p in &f.params {
                if let Some(ref g) = p.guard {
                    check_one(g, span_or(&p.span, fspan))?;
                }
            }
            if let Some(ref rg) = f.result_guard
                && let Some(g) = guard_ref_of(rg)
            {
                check_one(g, fspan)?;
            }
        }
    }
    Ok(())
}

fn analyze_constructor(
    node: &ClassDef,
    vars: &[ClassVarDecl],
    ctor: &FnDef,
    state: &mut AssignState,
    ctx: &mut AssignContext<'_>,
    shadow: &mut ShadowScope,
    here: &Span,
) -> Result<(), ParseError> {
    let has_var_guards = vars.iter().any(|v| v.guard.is_some());
    let has_static_fn_guards = ctx.is_static && has_static_member_fn_guards(node, ctx.ivars);
    if !has_var_guards && !has_static_fn_guards {
        return analyze_expr_iter(&ctor.body, state, ctx, shadow, here);
    }

    let empty_shadow = ShadowScope::new();
    if !has_init_phase(&ctor.body, ctx.ivars, ctx.is_static) {
        for (idx, v) in vars.iter().enumerate() {
            if let Some(ref g) = v.guard {
                let gspan = span_or(&g.span, span_or(&v.span, here));
                check_guard_uses(g, gspan, state, ctx, &empty_shadow)?;
                ctx.guarded.insert(idx);
            }
        }
        if has_static_fn_guards {
            check_static_member_fn_guards(node, state, ctx, here)?;
        }
        return analyze_expr_iter(&ctor.body, state, ctx, shadow, here);
    }

    let Expr::Block {
        statements, result, ..
    } = ctor.body.as_ref()
    else {
        unreachable!("checked by has_init_phase");
    };

    let mut idx = 0usize;

    // Leading constructor-arg -> instance-var assignments.
    if !ctx.is_static {
        let ctor_arg_names: HashSet<&Wtf8String> =
            ctor.params.iter().filter_map(|p| p.name.as_ref()).collect();
        while idx < statements.len() {
            let Statement::Assign(a) = &statements[idx] else {
                break;
            };
            if let Expr::Var { ref name, .. } = a.value
                && ctor_arg_names.contains(name)
            {
                analyze_assign_stmt(a, state, ctx, shadow, here)?;
                idx += 1;
            } else {
                break;
            }
        }
    }

    // Interleave member guards with their initializers in text order.
    for (var_idx, v) in vars.iter().enumerate() {
        if let Some(ref g) = v.guard {
            let gspan = span_or(&g.span, span_or(&v.span, here));
            check_guard_uses(g, gspan, state, ctx, &empty_shadow)?;
            ctx.guarded.insert(var_idx);
        }
        if idx < statements.len()
            && let Statement::Assign(a) = &statements[idx]
            && a.name == v.name
        {
            analyze_assign_stmt(a, state, ctx, shadow, here)?;
            idx += 1;
        }
    }

    while idx < statements.len() {
        if let Statement::Assign(a) = &statements[idx] {
            analyze_assign_stmt(a, state, ctx, shadow, here)?;
        }
        idx += 1;
    }

    if has_static_fn_guards {
        check_static_member_fn_guards(node, state, ctx, here)?;
    }

    if let Some(res) = result {
        analyze_expr_iter(&res.expr, state, ctx, shadow, here)?;
    }
    Ok(())
}

fn check_guard_uses(
    g: &GuardRef,
    gspan: &Span,
    state: &AssignState,
    ctx: &AssignContext<'_>,
    shadow: &ShadowScope,
) -> Result<(), ParseError> {
    if shadow.contains(&g.name) {
        return Ok(());
    }
    if ctx.helpers.contains_key(&g.name) || ctx.making == Some(&g.name) {
        if !ctx.all_ivars_assigned(state) {
            let word = ctx
                .helpers
                .get(&g.name)
                .copied()
                .unwrap_or(if ctx.is_static {
                    "static member class"
                } else {
                    "member class"
                });
            return Err(syn_err(
                ctx.source,
                ctx.path,
                gspan,
                format!(
                    "Cannot use {word} `{}` before every {} variable is assigned.",
                    reference_text_of(&g.name),
                    ctx.side()
                ),
            ));
        }
    } else if let Some(&idx) = ctx.ivar_indices.get(&g.name)
        && !state.assigned.contains(idx)
    {
        return Err(syn_err(
            ctx.source,
            ctx.path,
            gspan,
            format!(
                "Cannot use {} variable `{}` before it is assigned.",
                ctx.side(),
                reference_text_of(&g.name)
            ),
        ));
    }
    Ok(())
}

fn analyze_assign_stmt(
    a: &flan_ast::AssignStmt,
    state: &mut AssignState,
    ctx: &AssignContext<'_>,
    shadow: &mut ShadowScope,
    outer_span: &Span,
) -> Result<(), ParseError> {
    if state.done {
        return Ok(());
    }
    let here = span_or(&a.span, outer_span);
    let Some(&ivar) = ctx.ivars.get(&a.name) else {
        return check_uses(&a.value, state, ctx, shadow, here);
    };
    if shadow.contains(&a.name) {
        return check_uses(&a.value, state, ctx, shadow, here);
    }
    if ivar.member_class {
        return analyze_member_class_made(a, state, ctx, shadow, here);
    }
    let idx = ctx.ivar_indices[&a.name];
    // Compound assignment (`x += expr`) reads `x` first.
    if a.op.is_some() && !state.assigned.contains(idx) {
        return Err(syn_err(
            ctx.source,
            ctx.path,
            span_or(&a.name_span, here),
            format!(
                "Cannot use {} variable `{}` before it is assigned.",
                ctx.side(),
                reference_text_of(&a.name)
            ),
        ));
    }
    check_uses(&a.value, state, ctx, shadow, here)?;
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
    if state.maybe.contains(idx) && !ivar.mutable {
        return Err(syn_err(
            ctx.source,
            ctx.path,
            here,
            format!(
                "Cannot assign {} variable `{}` twice.",
                ctx.side(),
                reference_text_of(&a.name)
            ),
        ));
    }
    state.assigned.insert(idx);
    state.maybe.insert(idx);
    Ok(())
}

/// Analyzes making a member class or static member class (`ClassChecks.#memberClassMade`).
fn analyze_member_class_made<'a>(
    a: &'a flan_ast::AssignStmt,
    state: &mut AssignState,
    ctx: &AssignContext<'a>,
    shadow: &mut ShadowScope,
    here: &'a Span,
) -> Result<(), ParseError> {
    let name = &a.name;
    let word = if ctx.is_static {
        "static member class"
    } else {
        "member class"
    };
    let Expr::Class(ref cls) = a.value else {
        return Err(syn_err(
            ctx.source,
            ctx.path,
            here,
            format!(
                "Cannot assign {word} `{}` anything but a class.",
                reference_text_of(name)
            ),
        ));
    };
    if a.optional_span.is_some() {
        return Err(syn_err(
            ctx.source,
            ctx.path,
            here,
            format!(
                "Cannot assign {word} `{}` anything but a class.",
                reference_text_of(name)
            ),
        ));
    }
    let idx = ctx.ivar_indices[name];
    if state.maybe.contains(idx) {
        return Err(syn_err(
            ctx.source,
            ctx.path,
            here,
            format!("Cannot make {word} `{}` twice.", reference_text_of(name)),
        ));
    }

    // 1. Superclass expression: may directly name an earlier member class.
    if let Expr::Var {
        name: sup_name,
        span: sup_span,
    } = cls.superclass.as_ref()
        && !shadow.contains(sup_name)
        && ctx.ivars.get(sup_name).is_some_and(|v| v.member_class)
    {
        let sup_idx = ctx.ivar_indices[sup_name];
        if !state.assigned.contains(sup_idx) {
            return Err(syn_err(
                ctx.source,
                ctx.path,
                span_or(sup_span, here),
                format!(
                    "Cannot use {word} `{}` before it is made.",
                    reference_text_of(sup_name)
                ),
            ));
        }
    } else {
        let make_ctx = AssignContext {
            ivars: ctx.ivars,
            ivar_indices: ctx.ivar_indices.clone(),
            ivar_count: ctx.ivar_count,
            super_idx: ctx.super_idx,
            helpers: ctx.helpers.clone(),
            guarded: ctx.guarded.clone(),
            is_static: ctx.is_static,
            has_super: ctx.has_super,
            own_name: ctx.own_name.clone(),
            name_hidden: ctx.name_hidden,
            making: Some(name),
            source: ctx.source,
            path: ctx.path,
        };
        check_uses(&cls.superclass, state, &make_ctx, shadow, here)?;
    }

    // 2. Member class's own function guards run as it is made.
    let mut own_helpers = ctx.helpers.clone();
    for f in &cls.static_funcs {
        if let Some(ref fn_name) = f.name {
            own_helpers.insert(fn_name, "static helper function");
        }
    }
    for v in &cls.static_vars {
        if v.member_class {
            own_helpers.insert(&v.name, "static member class");
        }
    }
    let inst_guard_ctx = AssignContext {
        ivars: ctx.ivars,
        ivar_indices: ctx.ivar_indices.clone(),
        ivar_count: ctx.ivar_count,
        super_idx: ctx.super_idx,
        helpers: ctx.helpers.clone(),
        guarded: ctx.guarded.clone(),
        is_static: ctx.is_static,
        has_super: ctx.has_super,
        own_name: ctx.own_name.clone(),
        name_hidden: ctx.name_hidden,
        making: Some(name),
        source: ctx.source,
        path: ctx.path,
    };
    let static_guard_ctx = AssignContext {
        ivars: ctx.ivars,
        ivar_indices: ctx.ivar_indices.clone(),
        ivar_count: ctx.ivar_count,
        super_idx: ctx.super_idx,
        helpers: own_helpers.clone(),
        guarded: ctx.guarded.clone(),
        is_static: ctx.is_static,
        has_super: ctx.has_super,
        own_name: ctx.own_name.clone(),
        name_hidden: ctx.name_hidden,
        making: Some(name),
        source: ctx.source,
        path: ctx.path,
    };

    let check_fn_guards_in =
        |f: &FnDef, gctx: &AssignContext<'_>, sh: &ShadowScope| -> Result<(), ParseError> {
            let fspan = span_or(&f.span, here);
            for p in &f.params {
                if let Some(ref g) = p.guard {
                    let gspan = span_or(&g.span, span_or(&p.span, fspan));
                    check_guard_uses(g, gspan, state, gctx, sh)?;
                }
            }
            if let Some(ref rg) = f.result_guard
                && let Some(g) = guard_ref_of(rg)
            {
                let gspan = span_or(&g.span, fspan);
                check_guard_uses(g, gspan, state, gctx, sh)?;
            }
            Ok(())
        };

    let inst_mark = shadow.mark();
    shadow.push(cls.own_name());
    let inst_res = (|| -> Result<(), ParseError> {
        check_fn_guards_in(&cls.instance_constructor, &inst_guard_ctx, shadow)?;
        for m in &cls.instance_methods {
            check_fn_guards_in(m, &inst_guard_ctx, shadow)?;
        }
        for f in &cls.instance_funcs {
            check_fn_guards_in(f, &inst_guard_ctx, shadow)?;
        }
        Ok(())
    })();
    shadow.restore(inst_mark);
    inst_res?;

    let static_guard_mark = shadow.mark();
    shadow.push(cls.own_name());
    for v in &cls.static_vars {
        shadow.push(v.name.clone());
    }
    for f in &cls.static_funcs {
        if let Some(ref fn_name) = f.name {
            shadow.push(fn_name.clone());
        }
    }
    let static_guard_res = (|| -> Result<(), ParseError> {
        for m in &cls.static_methods {
            check_fn_guards_in(m, &static_guard_ctx, shadow)?;
        }
        for f in &cls.static_funcs {
            check_fn_guards_in(f, &static_guard_ctx, shadow)?;
        }
        Ok(())
    })();
    shadow.restore(static_guard_mark);
    static_guard_res?;

    // 3. Static variable guards and static constructor body run as the member class is made.
    // Note: `cls.own_name()` is NOT shadowed here so `new I()` inside `class I`'s
    // static constructor is caught as using `I` before every outer variable is assigned!
    let inner_mark = shadow.mark();
    for v in &cls.static_vars {
        shadow.push(v.name.clone());
    }
    let inner_res = (|| -> Result<(), ParseError> {
        for v in &cls.static_vars {
            if let Some(ref g) = v.guard {
                let gspan = span_or(&g.span, span_or(&v.span, here));
                check_guard_uses(g, gspan, state, &static_guard_ctx, shadow)?;
            }
        }
        check_uses(
            &cls.static_constructor.body,
            state,
            &static_guard_ctx,
            shadow,
            span_or(&cls.static_constructor.span, here),
        )
    })();
    shadow.restore(inner_mark);
    inner_res?;

    state.assigned.insert(idx);
    state.maybe.insert(idx);
    Ok(())
}

/// Iterative definite-assignment and use-before-assignment analysis of a
/// constructor body (zero recursion; safe on 20,000+ levels of nested `if`,
/// `else if`, and `{ ... }` blocks on a 1 MiB stack).
fn analyze_expr_iter<'a>(
    root: &'a Expr,
    state: &mut AssignState,
    ctx: &AssignContext<'_>,
    shadow: &mut ShadowScope,
    outer_span: &'a Span,
) -> Result<(), ParseError> {
    enum Frame<'a> {
        Expr {
            node: &'a Expr,
            outer_span: &'a Span,
        },
        BlockStep {
            statements: &'a [Statement],
            idx: usize,
            result: Option<&'a flan_ast::BlockResult>,
            block_here: &'a Span,
        },
        Unshadow(usize),
        IfAfterThen {
            before_if: AssignState,
            else_branch: Option<&'a Expr>,
            here: &'a Span,
        },
        IfMerge {
            then_state: AssignState,
        },
    }

    fn merge_if_states(then_state: AssignState, else_state: &mut AssignState) {
        if then_state.done && else_state.done {
            else_state.done = true;
        } else if then_state.done {
            else_state.done = false;
        } else if else_state.done {
            else_state.assigned = then_state.assigned;
            else_state.done = false;
        } else {
            else_state.assigned.intersect_with(&then_state.assigned);
            else_state.done = false;
        }
        else_state.maybe.union_with(&then_state.maybe);
    }

    let mut stack: Vec<Frame<'a>> = vec![Frame::Expr {
        node: root,
        outer_span,
    }];

    while let Some(frame) = stack.pop() {
        match frame {
            Frame::Unshadow(mark) => {
                shadow.restore(mark);
            }
            Frame::IfAfterThen {
                before_if,
                else_branch,
                here,
            } => {
                let then_state = std::mem::replace(state, before_if);
                if let Some(eb) = else_branch {
                    stack.push(Frame::IfMerge { then_state });
                    stack.push(Frame::Expr {
                        node: eb,
                        outer_span: here,
                    });
                } else {
                    merge_if_states(then_state, state);
                }
            }
            Frame::IfMerge { then_state } => {
                merge_if_states(then_state, state);
            }
            Frame::BlockStep {
                statements,
                mut idx,
                result,
                block_here,
            } => {
                let mut yielded_expr = false;
                while idx < statements.len() {
                    if state.done {
                        break;
                    }
                    match &statements[idx] {
                        Statement::Const(_)
                        | Statement::Let(_)
                        | Statement::Fn(_)
                        | Statement::Class(_) => {
                            let start = idx;
                            while idx < statements.len()
                                && matches!(
                                    statements[idx],
                                    Statement::Const(_) | Statement::Let(_)
                                )
                            {
                                idx += 1;
                            }
                            while idx < statements.len()
                                && matches!(statements[idx], Statement::Fn(_) | Statement::Class(_))
                            {
                                idx += 1;
                            }
                            // Add every declared name in this block's var+fn
                            // header to `shadow` before checking any guard,
                            // initializer, or function body (`ClassChecks.#analyze`).
                            for s in &statements[start..idx] {
                                let (dname, dspan) = match s {
                                    Statement::Const(c) => (Some(&c.name), &c.name_span),
                                    Statement::Let(l) => (Some(&l.name), &l.name_span),
                                    Statement::Fn(f) => {
                                        (f.name.as_ref(), f.name_span.as_ref().unwrap_or(&f.span))
                                    }
                                    Statement::Class(c) => {
                                        (c.name.as_ref(), c.name_span.as_ref().unwrap_or(&c.span))
                                    }
                                    _ => (None, block_here),
                                };
                                if let Some(n) = dname {
                                    if let Some(&v) = ctx.ivars.get(n) {
                                        let msg = if ctx.is_static {
                                            format!(
                                                "Cannot declare `{}` in a static block: it is a static variable's name.",
                                                reference_text_of(n)
                                            )
                                        } else {
                                            format!(
                                                "Cannot declare `{}` in the constructor: it is {}'s name.",
                                                reference_text_of(n),
                                                var_word_of(v, true)
                                            )
                                        };
                                        return Err(syn_err(
                                            ctx.source,
                                            ctx.path,
                                            span_or(dspan, block_here),
                                            msg,
                                        ));
                                    }
                                    shadow.push(n.clone());
                                }
                            }
                            for s in &statements[start..idx] {
                                match s {
                                    Statement::Const(c) => {
                                        if let Some(ref g) = c.guard {
                                            let gspan =
                                                span_or(&g.span, span_or(&c.span, block_here));
                                            check_guard_uses(g, gspan, state, ctx, shadow)?;
                                        }
                                        check_uses(&c.value, state, ctx, shadow, block_here)?;
                                    }
                                    Statement::Let(l) => {
                                        if let Some(ref g) = l.guard {
                                            let gspan =
                                                span_or(&g.span, span_or(&l.span, block_here));
                                            check_guard_uses(g, gspan, state, ctx, shadow)?;
                                        }
                                        if let Some(ref v) = l.value {
                                            check_uses(v, state, ctx, shadow, block_here)?;
                                        }
                                    }
                                    Statement::Fn(f) => {
                                        check_fn_uses(f, state, ctx, shadow, block_here)?;
                                    }
                                    Statement::Class(c) => {
                                        check_class_expr_uses(c, state, ctx, shadow, block_here)?;
                                    }
                                    _ => {}
                                }
                            }
                        }
                        Statement::Assign(a) => {
                            analyze_assign_stmt(a, state, ctx, shadow, block_here)?;
                            idx += 1;
                        }
                        Statement::Expr(e) => {
                            let next_idx = idx + 1;
                            if next_idx < statements.len() || result.is_some() {
                                stack.push(Frame::BlockStep {
                                    statements,
                                    idx: next_idx,
                                    result,
                                    block_here,
                                });
                            }
                            stack.push(Frame::Expr {
                                node: e,
                                outer_span: block_here,
                            });
                            yielded_expr = true;
                            break;
                        }
                    }
                }
                if !yielded_expr
                    && !state.done
                    && let Some(res) = result
                {
                    if matches!(res.expr.as_ref(), Expr::Block { .. }) {
                        stack.push(Frame::Expr {
                            node: &res.expr,
                            outer_span: block_here,
                        });
                    } else {
                        check_uses(&res.expr, state, ctx, shadow, block_here)?;
                    }
                }
            }
            Frame::Expr { node, outer_span } => {
                if state.done {
                    continue;
                }
                let here = span_or(node.span(), outer_span);
                match node {
                    Expr::Block {
                        breaker,
                        statements,
                        result,
                        ..
                    } => {
                        if breaker.is_some() {
                            check_uses(node, state, ctx, shadow, here)?;
                            continue;
                        }
                        let mark = shadow.mark();
                        stack.push(Frame::Unshadow(mark));
                        stack.push(Frame::BlockStep {
                            statements,
                            idx: 0,
                            result: result.as_ref(),
                            block_here: here,
                        });
                    }
                    Expr::SuperConstruct { args, .. } if ctx.has_super => {
                        for arg in args {
                            check_call_arg_uses(arg, state, ctx, shadow, here)?;
                        }
                        if state.maybe.contains(ctx.super_idx) {
                            return Err(syn_err(
                                ctx.source,
                                ctx.path,
                                here,
                                "Cannot call `super(...)` twice.",
                            ));
                        }
                        state.assigned.insert(ctx.super_idx);
                        state.maybe.insert(ctx.super_idx);
                    }
                    Expr::If {
                        test,
                        then_branch,
                        else_branch,
                        ..
                    } => {
                        check_uses(test, state, ctx, shadow, here)?;
                        let before_if = state.clone();
                        stack.push(Frame::IfAfterThen {
                            before_if,
                            else_branch: else_branch.as_deref(),
                            here,
                        });
                        stack.push(Frame::Expr {
                            node: then_branch,
                            outer_span: here,
                        });
                    }
                    Expr::Throw(_) => {
                        check_uses(node, state, ctx, shadow, here)?;
                        state.done = true;
                    }
                    _ => {
                        check_uses(node, state, ctx, shadow, here)?;
                    }
                }
            }
        }
    }

    Ok(())
}

fn check_call_arg_uses(
    arg: &CallArg,
    state: &AssignState,
    ctx: &AssignContext<'_>,
    shadow: &mut ShadowScope,
    here: &Span,
) -> Result<(), ParseError> {
    match arg {
        CallArg::Positional { expr, .. }
        | CallArg::OptionalPositional { expr, .. }
        | CallArg::Spread { expr, .. }
        | CallArg::KeywordSpread { expr, .. } => check_uses(expr, state, ctx, shadow, here),
        CallArg::Keyword(kw) => {
            if let RecordKey::Computed(k) = &kw.key {
                check_uses(k, state, ctx, shadow, here)?;
            }
            match &kw.value {
                KeywordArgValue::Expr(e) | KeywordArgValue::Optional { expr: e, .. } => {
                    check_uses(e, state, ctx, shadow, here)
                }
            }
        }
    }
}

fn check_fn_uses(
    fn_def: &FnDef,
    state: &AssignState,
    ctx: &AssignContext<'_>,
    shadow: &mut ShadowScope,
    here: &Span,
) -> Result<(), ParseError> {
    let fn_span = span_or(&fn_def.span, here);
    for p in &fn_def.params {
        if let Some(ref g) = p.guard {
            let gspan = span_or(&g.span, span_or(&p.span, fn_span));
            check_guard_uses(g, gspan, state, ctx, shadow)?;
        }
    }
    if let Some(ref rg) = fn_def.result_guard
        && let Some(g) = guard_ref_of(rg)
    {
        let gspan = span_or(&g.span, fn_span);
        check_guard_uses(g, gspan, state, ctx, shadow)?;
    }
    let mark = shadow.mark();
    if fn_def.binds_own_name {
        let own = fn_def
            .name
            .clone()
            .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
        shadow.push(own);
    }
    for p in &fn_def.params {
        if let Some(ref n) = p.name {
            shadow.push(n.clone());
        }
    }
    let res = check_uses(&fn_def.body, state, ctx, shadow, fn_span);
    shadow.restore(mark);
    res
}

fn check_class_expr_uses(
    cls: &ClassDef,
    state: &AssignState,
    ctx: &AssignContext<'_>,
    shadow: &mut ShadowScope,
    here: &Span,
) -> Result<(), ParseError> {
    let cspan = span_or(&cls.span, here);
    check_uses(&cls.superclass, state, ctx, shadow, cspan)?;
    let mark = shadow.mark();
    shadow.push(Wtf8String::from("this"));
    shadow.push(Wtf8String::from("super"));
    shadow.push(Wtf8String::from("class"));
    shadow.push(cls.own_name());
    for v in &cls.instance_vars {
        shadow.push(v.name.clone());
    }
    for f in &cls.instance_funcs {
        if let Some(ref n) = f.name {
            shadow.push(n.clone());
        }
    }
    for v in &cls.static_vars {
        shadow.push(v.name.clone());
    }
    for f in &cls.static_funcs {
        if let Some(ref n) = f.name {
            shadow.push(n.clone());
        }
    }
    let res = (|| -> Result<(), ParseError> {
        for v in &cls.instance_vars {
            if let Some(ref g) = v.guard {
                let gspan = span_or(&g.span, span_or(&v.span, cspan));
                check_guard_uses(g, gspan, state, ctx, shadow)?;
            }
        }
        for v in &cls.static_vars {
            if let Some(ref g) = v.guard {
                let gspan = span_or(&g.span, span_or(&v.span, cspan));
                check_guard_uses(g, gspan, state, ctx, shadow)?;
            }
        }
        check_fn_uses(&cls.instance_constructor, state, ctx, shadow, cspan)?;
        check_fn_uses(&cls.static_constructor, state, ctx, shadow, cspan)?;
        for m in &cls.instance_methods {
            check_fn_uses(m, state, ctx, shadow, cspan)?;
        }
        for f in &cls.instance_funcs {
            check_fn_uses(f, state, ctx, shadow, cspan)?;
        }
        for m in &cls.static_methods {
            check_fn_uses(m, state, ctx, shadow, cspan)?;
        }
        for f in &cls.static_funcs {
            check_fn_uses(f, state, ctx, shadow, cspan)?;
        }
        Ok(())
    })();
    shadow.restore(mark);
    res
}

fn check_uses(
    node: &Expr,
    state: &AssignState,
    ctx: &AssignContext<'_>,
    shadow: &mut ShadowScope,
    outer_span: &Span,
) -> Result<(), ParseError> {
    let this_name = Wtf8String::from("this");
    walk_expr_with_shadow(
        node,
        shadow,
        outer_span,
        &mut |wn, shadow, where_span| match wn {
            WalkNode::Assign(a) => {
                if let Some(&ivar) = ctx.ivars.get(&a.name)
                    && !shadow.contains(&a.name)
                {
                    let idx = ctx.ivar_indices[&a.name];
                    let can_reassign_let = ivar.mutable
                        && state.assigned.contains(idx)
                        && (ivar.guard.is_none() || ctx.guarded.contains(idx));
                    if !can_reassign_let {
                        let where_allowed = if ctx.is_static {
                            "a static block assigns one only in a statement of its body, or of a block of an `if` there."
                        } else {
                            "a constructor assigns one only in a statement of its body, or of a block of an `if` there."
                        };
                        return Err(syn_err(
                            ctx.source,
                            ctx.path,
                            span_or(&a.span, where_span),
                            format!(
                                "Cannot assign {} variable `{}` here: {where_allowed}",
                                ctx.side(),
                                reference_text_of(&a.name)
                            ),
                        ));
                    }
                    if a.op.is_some() && !state.assigned.contains(idx) {
                        return Err(syn_err(
                            ctx.source,
                            ctx.path,
                            span_or(&a.name_span, where_span),
                            format!(
                                "Cannot use {} variable `{}` before it is assigned.",
                                ctx.side(),
                                reference_text_of(&a.name)
                            ),
                        ));
                    }
                }
                Ok(())
            }
            WalkNode::SuperConstruct { span } => {
                if ctx.has_super && !shadow.contains(&this_name) {
                    return Err(syn_err(
                        ctx.source,
                        ctx.path,
                        span_or(span, where_span),
                        "Cannot call `super(...)` here: a constructor calls it only in a statement of its body, or of a block of an `if` there.",
                    ));
                }
                Ok(())
            }
            WalkNode::StaticRef { target, name, span } => {
                if ctx.is_static
                    && target_resolves_to_class(target, &ctx.own_name, ctx.name_hidden, shadow)
                        .is_some()
                    && let Some(&idx) = ctx.ivar_indices.get(name)
                    && !state.assigned.contains(idx)
                {
                    return Err(syn_err(
                        ctx.source,
                        ctx.path,
                        span_or(span, where_span),
                        format!(
                            "Cannot use static variable `{}` before it is assigned.",
                            reference_text_of(name)
                        ),
                    ));
                }
                Ok(())
            }
            WalkNode::ClassSideCall { .. } => Ok(()),
            WalkNode::Var { name, span } => {
                if shadow.contains(name) {
                    return Ok(());
                }
                if ctx.helpers.contains_key(name) || ctx.making == Some(name) {
                    if !ctx.all_ivars_assigned(state) {
                        let word = ctx.helpers.get(name).copied().unwrap_or(if ctx.is_static {
                            "static member class"
                        } else {
                            "member class"
                        });
                        return Err(syn_err(
                            ctx.source,
                            ctx.path,
                            span_or(span, where_span),
                            format!(
                                "Cannot use {word} `{}` before every {} variable is assigned.",
                                reference_text_of(name),
                                ctx.side()
                            ),
                        ));
                    }
                } else if let Some(&idx) = ctx.ivar_indices.get(name)
                    && !state.assigned.contains(idx)
                {
                    return Err(syn_err(
                        ctx.source,
                        ctx.path,
                        span_or(span, where_span),
                        format!(
                            "Cannot use {} variable `{}` before it is assigned.",
                            ctx.side(),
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
    StaticRef {
        target: &'a Expr,
        name: &'a Wtf8String,
        span: &'a Span,
    },
    ClassSideCall {
        target: &'a Expr,
        shown_member: Option<&'a Wtf8String>,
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
    shadow: &mut ShadowScope,
    outer_span: &'a Span,
    visit: &mut impl FnMut(WalkNode<'a>, &ShadowScope, &'a Span) -> Result<(), ParseError>,
) -> Result<(), ParseError> {
    enum Work<'a> {
        Expr(&'a Expr, &'a Span),
        Stmt(&'a Statement, &'a Span),
        FnDef(&'a FnDef, &'a Span),
        Guard(&'a GuardRef, &'a Span),
        Shadow(Wtf8String),
        RestoreShadow(usize),
    }

    let entry_mark = shadow.mark();
    let mut stack: Vec<Work<'a>> = vec![Work::Expr(root, outer_span)];

    let res = (|| -> Result<(), ParseError> {
        while let Some(item) = stack.pop() {
            match item {
                Work::Shadow(n) => {
                    shadow.push(n);
                }
                Work::RestoreShadow(mark) => {
                    shadow.restore(mark);
                }
                Work::Guard(g, where_span) => {
                    visit(
                        WalkNode::Var {
                            name: &g.name,
                            span: &g.span,
                        },
                        shadow,
                        where_span,
                    )?;
                }
                Work::FnDef(f, where_span) => {
                    let fspan = span_or(&f.span, where_span);
                    stack.push(Work::RestoreShadow(shadow.mark()));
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
                        stack.push(Work::Expr(&c.value, cspan));
                        if let Some(ref g) = c.guard {
                            stack.push(Work::Guard(g, cspan));
                        }
                    }
                    Statement::Let(l) => {
                        let lspan = span_or(&l.span, where_span);
                        if let Some(ref v) = l.value {
                            stack.push(Work::Expr(v, lspan));
                        }
                        if let Some(ref g) = l.guard {
                            stack.push(Work::Guard(g, lspan));
                        }
                    }
                    Statement::Assign(a) => {
                        let aspan = span_or(&a.span, where_span);
                        visit(WalkNode::Assign(a), shadow, aspan)?;
                        stack.push(Work::Expr(&a.value, aspan));
                    }
                    Statement::Fn(f) => stack.push(Work::FnDef(f, where_span)),
                    Statement::Class(c) => {
                        push_class_walk(c, where_span, shadow.mark(), &mut stack);
                    }
                    Statement::Expr(e) => stack.push(Work::Expr(e, where_span)),
                },
                Work::Expr(expr, where_span) => {
                    let here = span_or(expr.span(), where_span);
                    match expr {
                        Expr::Literal { .. } | Expr::Void { .. } | Expr::Super { .. } => {}
                        Expr::Var { name, span } => {
                            visit(WalkNode::Var { name, span }, shadow, here)?;
                        }
                        Expr::SuperConstruct { args, span } => {
                            visit(WalkNode::SuperConstruct { span }, shadow, here)?;
                            push_call_args_children(args, &mut stack, |e| Work::Expr(e, here));
                        }
                        Expr::StaticRef { target, name, span } => {
                            visit(WalkNode::StaticRef { target, name, span }, shadow, here)?;
                            // Do not visit bare `Var("class")` target (claimed by StaticRef).
                            if !matches!(target.as_ref(), Expr::Var { name: n, .. } if n.as_str() == Some("class"))
                            {
                                stack.push(Work::Expr(target, here));
                            }
                        }
                        Expr::Get {
                            target, name, span, ..
                        } if matches!(target.as_ref(), Expr::Var { name: n, .. } if n.as_str() == Some("class")) =>
                        {
                            visit(
                                WalkNode::ClassSideCall {
                                    target,
                                    shown_member: Some(name),
                                    span,
                                },
                                shadow,
                                here,
                            )?;
                        }
                        Expr::MethodCall {
                            target,
                            name,
                            args,
                            span,
                            ..
                        } if matches!(target.as_ref(), Expr::Var { name: n, .. } if n.as_str() == Some("class")) =>
                        {
                            visit(
                                WalkNode::ClassSideCall {
                                    target,
                                    shown_member: Some(name),
                                    span,
                                },
                                shadow,
                                here,
                            )?;
                            push_call_args_children(args, &mut stack, |e| Work::Expr(e, here));
                        }
                        Expr::ApplyMessage {
                            target,
                            message,
                            span,
                        } if matches!(target.as_ref(), Expr::Var { name: n, .. } if n.as_str() == Some("class")) =>
                        {
                            let shown_member = match message.as_ref() {
                                Expr::MessageLiteral {
                                    name: MessageName::Static { name, .. },
                                    ..
                                } => Some(name),
                                _ => None,
                            };
                            visit(
                                WalkNode::ClassSideCall {
                                    target,
                                    shown_member,
                                    span,
                                },
                                shadow,
                                here,
                            )?;
                            stack.push(Work::Expr(message, here));
                        }
                        Expr::Block {
                            breaker,
                            statements,
                            result,
                            ..
                        } => {
                            stack.push(Work::RestoreShadow(shadow.mark()));
                            if let Some(res) = result {
                                stack.push(Work::Expr(&res.expr, here));
                            }
                            // Group statements into JS-style block headers
                            // `(Const|Let)* (Fn|Class)*` so every declared name
                            // in a header is added to `shadow` before any of
                            // that header's guards, initializers, or bodies run.
                            let mut chunks: Vec<(usize, usize, bool)> = Vec::new();
                            let mut i = 0usize;
                            while i < statements.len() {
                                if matches!(
                                    statements[i],
                                    Statement::Const(_)
                                        | Statement::Let(_)
                                        | Statement::Fn(_)
                                        | Statement::Class(_)
                                ) {
                                    let start = i;
                                    while i < statements.len()
                                        && matches!(
                                            statements[i],
                                            Statement::Const(_) | Statement::Let(_)
                                        )
                                    {
                                        i += 1;
                                    }
                                    while i < statements.len()
                                        && matches!(
                                            statements[i],
                                            Statement::Fn(_) | Statement::Class(_)
                                        )
                                    {
                                        i += 1;
                                    }
                                    chunks.push((start, i, true));
                                } else {
                                    chunks.push((i, i + 1, false));
                                    i += 1;
                                }
                            }
                            for (start, end, is_header) in chunks.into_iter().rev() {
                                for s in statements[start..end].iter().rev() {
                                    stack.push(Work::Stmt(s, here));
                                }
                                if is_header {
                                    for s in &statements[start..end] {
                                        let dname = match s {
                                            Statement::Const(c) => Some(&c.name),
                                            Statement::Let(l) => Some(&l.name),
                                            Statement::Fn(f) => f.name.as_ref(),
                                            Statement::Class(c) => c.name.as_ref(),
                                            _ => None,
                                        };
                                        if let Some(n) = dname {
                                            stack.push(Work::Shadow(n.clone()));
                                        }
                                    }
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
                                stack.push(Work::RestoreShadow(shadow.mark()));
                                stack.push(Work::Expr(h, here));
                                if let Some(ref cb) = t.catch_binding {
                                    stack.push(Work::Shadow(cb.name.clone()));
                                }
                            }
                            stack.push(Work::Expr(&t.body, here));
                        }
                        Expr::Fn(f) => stack.push(Work::FnDef(f, here)),
                        Expr::Class(c) => {
                            push_class_walk(c, here, shadow.mark(), &mut stack);
                        }
                        other => push_expr_children(other, &mut stack, |e| Work::Expr(e, here)),
                    }
                }
            }
        }
        Ok(())
    })();

    fn push_class_walk<'a>(
        c: &'a ClassDef,
        where_span: &'a Span,
        saved_mark: usize,
        stack: &mut Vec<Work<'a>>,
    ) {
        let cspan = span_or(&c.span, where_span);
        stack.push(Work::RestoreShadow(saved_mark));
        for f in c.static_funcs.iter().rev() {
            stack.push(Work::FnDef(f, cspan));
        }
        for m in c.static_methods.iter().rev() {
            stack.push(Work::FnDef(m, cspan));
        }
        stack.push(Work::FnDef(&c.static_constructor, cspan));
        for f in c.instance_funcs.iter().rev() {
            stack.push(Work::FnDef(f, cspan));
        }
        for m in c.instance_methods.iter().rev() {
            stack.push(Work::FnDef(m, cspan));
        }
        stack.push(Work::FnDef(&c.instance_constructor, cspan));
        for v in c.static_vars.iter().rev() {
            if let Some(ref g) = v.guard {
                stack.push(Work::Guard(g, span_or(&v.span, cspan)));
            }
        }
        for v in c.instance_vars.iter().rev() {
            if let Some(ref g) = v.guard {
                stack.push(Work::Guard(g, span_or(&v.span, cspan)));
            }
        }
        for f in &c.static_funcs {
            if let Some(ref n) = f.name {
                stack.push(Work::Shadow(n.clone()));
            }
        }
        for v in &c.static_vars {
            stack.push(Work::Shadow(v.name.clone()));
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

    shadow.restore(entry_mark);
    res
}
