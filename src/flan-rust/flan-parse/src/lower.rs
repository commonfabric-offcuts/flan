//! Iterative lowering from surface [`flan_ast::Program`] to canonical
//! [`flan_ast::core_ast::CoreProgram`] (the 27 `core.flan.ast.*@1` types),
//! mirroring JS `FlanParser`, `LanguageParser`, `LanguageValueParser`,
//! `UniversalPrelude`, `CommandLinePrelude`, and `FreeVariables`.
//!
//! All tree walks (`Lowerer` and `free_vars_of_expr`) use explicit heap stacks
//! so arbitrarily deep inputs cannot overflow the native call stack.

use std::collections::{BTreeMap, HashMap, HashSet};

use flan_ast::core_ast::{
    CoreArg, CoreArgKind, CoreBlock, CoreBlockDef, CoreBlockStmt, CoreCall, CoreCheckGuard,
    CoreClass, CoreClassVar, CoreExpr, CoreFunction, CoreGuardCheck, CoreIf, CoreImport,
    CoreImportBinding, CoreIsVoid, CoreLoop, CoreMessage, CoreModuleExport, CoreOptionalGuard,
    CoreProgram, CoreResultGuard, CoreStaticRef, CoreSuper, CoreSuperConstruct, CoreThrow, CoreTry,
    CoreVarDef, CoreVarRef, CoreVarSet, CoreVoidGuard, CoreVoidWrangler, non_empty_span,
};
use flan_ast::{
    ArrayIndexedValue, ArrayItem, BinaryOp, BlockResult, CLASS_NAME, CallArg, CheckGuard, ClassDef,
    ClassVarDecl, Expr, FnDef, GuardRef, ImportDecl, KeywordArgValue, MessageName, ParamDecl,
    ParamKind, PickleTag, Program, RecordEntry, RecordKey, RecordValue, ResultGuard, Statement,
    THIS_NAME, UnaryOp,
};
use flan_data_model::{FabricArrayBuilder, FabricRecord, FabricSymbol, Value};
use flan_util::{FlanStringAtom, FlanStringAtomBuf, Span};

use crate::check::{BindingInfo, BindingKind, ScopeBindings};

/// The import source of the universal prelude's classes (`UniversalPrelude.SOURCE`).
pub const UNIVERSAL_PRELUDE_SOURCE: &str = "core:base";

/// The universal prelude's imported class names, in canonical order
/// (`UniversalPrelude.CLASS_NAMES`).
pub const UNIVERSAL_PRELUDE_CLASS_NAMES: &[&str] = &[
    "Any",
    "Value",
    "Object",
    "Array",
    "Blob",
    "Boolean",
    "Char",
    "Float",
    "Hash",
    "Int",
    "Message",
    "Null",
    "Pickle",
    "Quant",
    "Record",
    "String",
    "Symbol",
    "Undefined",
    "Error",
    "Function",
];

/// The command-line prelude's namespace imports, in canonical order
/// (`CommandLinePrelude.NAMESPACES`).
pub const COMMAND_LINE_PRELUDE_NAMESPACES: &[(&str, &str)] = &[
    ("base", "core:base"),
    ("dataFormats", "core:dataFormats"),
    ("errors", "core:errors"),
    ("implementation", "core:implementation"),
    ("tty", "core:tty"),
];

/// Returns unspanned [`ImportDecl`]s for `CommandLinePrelude.IMPORTS`.
pub fn command_line_prelude_imports() -> Vec<ImportDecl> {
    COMMAND_LINE_PRELUDE_NAMESPACES
        .iter()
        .map(|&(name, source)| ImportDecl {
            namespace: Some(FlanStringAtom::from(name)),
            source: FlanStringAtom::from(source),
            bindings: Vec::new(),
            span: Span::default(),
        })
        .collect()
}

/// Builds the [`ScopeBindings`] for the universal prelude plus `extra_prelude`
/// (e.g. `command_line_prelude_imports()` or parsed `prelude:` imports).
pub fn prelude_scope_bindings(extra_prelude: &[ImportDecl]) -> ScopeBindings {
    let mut bindings = ScopeBindings::new();
    bindings.insert(
        FlanStringAtom::from("intrinsics"),
        BindingInfo {
            kind: BindingKind::Prelude,
        },
    );
    for &name in UNIVERSAL_PRELUDE_CLASS_NAMES {
        bindings.insert(
            FlanStringAtom::from(name),
            BindingInfo {
                kind: BindingKind::Prelude,
            },
        );
    }
    for imp in extra_prelude {
        if let Some(ref ns) = imp.namespace {
            bindings.insert(
                ns.clone(),
                BindingInfo {
                    kind: BindingKind::Namespace,
                },
            );
        } else {
            for b in &imp.bindings {
                bindings.insert(
                    b.name.clone(),
                    BindingInfo {
                        kind: BindingKind::Import,
                    },
                );
            }
        }
    }
    bindings
}

fn opt_span(span: &Span) -> Option<Span> {
    non_empty_span(span.clone())
}

/// Result of lowering a REPL entry: the canonical [`CoreProgram`], the number
/// of synthesized top-level blocks along the root block spine (`0` for a
/// single-expression entry), and the index in [`CoreProgram::imports`] where
/// the entry's own written imports begin.
pub struct LoweredRepl {
    /// Canonical core AST for the REPL entry.
    pub program: CoreProgram,
    /// Number of synthesized top-level blocks along the root spine (`0` if the
    /// body is a single expression rather than a block).
    pub top_block_depth: usize,
    /// Index in `program.imports` of the first import written by this entry
    /// (earlier imports come from the prelude or prior REPL namespaces).
    pub written_import_start: usize,
}

/// Lowers a parsed surface [`Program`] into a canonical [`CoreProgram`].
///
/// * `extra_prelude`: imports prepended after the universal prelude and before
///   the program's own imports (e.g. `command_line_prelude_imports()` for
///   `--eval`, or imports parsed from `flanCode.parse(..., prelude: ...)`).
/// * `top_level_item`: `None` for normal (`@program`, `--eval`, module) forms;
///   `Some(item_name)` for `@topLevel` programs (wrapping the body in the emit
///   function and binding `exit = intrinsics.exit` when `exit` is used free).
pub fn lower_program(
    program: &Program,
    extra_prelude: &[ImportDecl],
    top_level_item: Option<Option<&FlanStringAtom>>,
) -> CoreProgram {
    lower_program_inner(program, extra_prelude, top_level_item).program
}

/// Lowers a parsed REPL entry into a [`LoweredRepl`], recording the depth of
/// synthesized top-level blocks and where written imports start.
pub fn lower_repl_program(program: &Program, extra_prelude: &[ImportDecl]) -> LoweredRepl {
    lower_program_inner(program, extra_prelude, None)
}

fn lower_program_inner(
    program: &Program,
    extra_prelude: &[ImportDecl],
    top_level_item: Option<Option<&FlanStringAtom>>,
) -> LoweredRepl {
    let mut lowerer = Lowerer::new(program.ident_names.clone());

    let written_imports: Vec<CoreImport> = program
        .imports
        .iter()
        .map(|imp| CoreImport {
            source: imp.source.clone(),
            namespace: imp.namespace.clone(),
            bindings: imp
                .bindings
                .iter()
                .map(|b| CoreImportBinding {
                    key: b.key.clone(),
                    name: b.name.clone(),
                })
                .collect(),
            span: opt_span(&imp.span),
        })
        .collect();

    let module_exports: Vec<CoreModuleExport> = program
        .module_exports
        .iter()
        .map(|export| CoreModuleExport {
            name: export.name.clone(),
            span: opt_span(&export.span),
        })
        .collect();

    // The spans of what comes before the program's statements. The imports and the
    // exports of modules are in any order.
    let mut among_imports: Vec<Option<Span>> = written_imports
        .iter()
        .map(|i| i.span.clone())
        .chain(module_exports.iter().map(|e| e.span.clone()))
        .collect();
    among_imports.sort_by_key(|span| span.as_ref().and_then(|s| s.start));
    let head_spans: Vec<Option<Span>> = program
        .project
        .iter()
        .map(|(_, span)| opt_span(span))
        .chain(among_imports)
        .collect();

    let is_top_level = top_level_item.is_some();

    let (body, prog_span, top_block_depth) = if let Some(item_name) = top_level_item {
        let lowered_stmts = lowerer.lower_statements(&program.statements);
        let stmt_spans: Vec<Option<Span>> = lowered_stmts.iter().map(stmt_span).collect();
        let body_span = span_covering_opts(&stmt_spans);
        let mut all_spans = head_spans.clone();
        all_spans.extend(stmt_spans);
        let whole_span = span_covering_opts(&all_spans);

        let body_expr = lowerer.build_top_level_function(
            lowered_stmts,
            body_span,
            item_name,
            &written_imports,
            extra_prelude,
        );
        (body_expr, whole_span, 0)
    } else if program.is_single_expr {
        let Some(Statement::Expr(expr)) = program.statements.first() else {
            unreachable!("is_single_expr requires one expression statement");
        };
        let lowered = lowerer.lower_expr(expr);
        let body_span = lowered.span().cloned();
        let mut all_spans = head_spans.clone();
        if body_span.is_some() {
            all_spans.push(body_span);
        }
        let whole_span = span_covering_opts(&all_spans);
        (lowered, whole_span, 0)
    } else {
        let lowered_stmts = lowerer.lower_statements(&program.statements);
        let lowered_res = program
            .result
            .as_ref()
            .map(|r| (lowerer.lower_expr(&r.expr), r.optional));
        let mut parts_spans: Vec<Option<Span>> = lowered_stmts.iter().map(stmt_span).collect();
        if let Some((ref res_expr, _)) = lowered_res {
            parts_spans.push(res_expr.span().cloned());
        }
        let body_span = span_covering_opts(&parts_spans);
        let (res_expr, res_opt) = match lowered_res {
            Some((e, o)) => (Some(e), o),
            None => (None, false),
        };
        let (block, depth) =
            block_of_with_depth(lowered_stmts, res_expr, body_span.clone(), None, res_opt);
        let mut all_spans = head_spans.clone();
        if body_span.is_some() {
            all_spans.push(body_span);
        }
        let whole_span = span_covering_opts(&all_spans);
        (CoreExpr::Block(Box::new(block)), whole_span, depth)
    };

    let (imports, written_import_start) =
        resolve_imports(program, extra_prelude, written_imports, &body, is_top_level);

    let root_span = match (&program.path, prog_span) {
        (Some(p), Some(mut s)) => {
            s.path = Some(p.clone());
            Some(s)
        }
        (Some(p), None) => Some(Span {
            path: Some(p.clone()),
            start: None,
            length: None,
        }),
        (None, s) => s,
    };

    LoweredRepl {
        program: CoreProgram {
            project: program.project.as_ref().map(|(project, _)| project.clone()),
            imports,
            module_exports,
            body: Box::new(body),
            exports: program.exports.clone(),
            doc: program.doc.clone(),
            span: root_span,
            deferred_class_problems: program.deferred_class_problems.clone(),
            deferred_unused_problems: program.deferred_unused_problems.clone(),
        },
        top_block_depth,
        written_import_start,
    }
}

fn resolve_imports(
    program: &Program,
    extra_prelude: &[ImportDecl],
    written_imports: Vec<CoreImport>,
    body: &CoreExpr,
    root_is_top_level_fn: bool,
) -> (Vec<CoreImport>, usize) {
    let used = free_vars_of_expr(body, root_is_top_level_fn);

    let mut ns_bindings: HashMap<&FlanStringAtom, Vec<CoreImportBinding>> = HashMap::new();
    for nr in &program.namespace_refs {
        ns_bindings
            .entry(&nr.namespace)
            .or_default()
            .push(CoreImportBinding {
                key: nr.key.clone(),
                name: nr.name.clone(),
            });
    }

    let mut result: Vec<CoreImport> = Vec::new();

    // 1. Universal prelude classes (`core:base`), in canonical order.
    let mut univ_bindings: Vec<CoreImportBinding> = Vec::new();
    for &cls in UNIVERSAL_PRELUDE_CLASS_NAMES {
        let w = FlanStringAtom::from(cls);
        if used.contains(&w) {
            univ_bindings.push(CoreImportBinding {
                key: w.clone(),
                name: w,
            });
        }
    }
    if !univ_bindings.is_empty() {
        result.push(CoreImport {
            source: FlanStringAtom::from(UNIVERSAL_PRELUDE_SOURCE),
            namespace: None,
            bindings: univ_bindings,
            span: None,
        });
    }

    // 2. Extra prelude imports (command-line or custom `prelude:`), filtered.
    for imp in extra_prelude {
        if let Some(ref ns) = imp.namespace {
            if let Some(bindings) = ns_bindings.get(ns)
                && !bindings.is_empty()
            {
                result.push(CoreImport {
                    source: imp.source.clone(),
                    namespace: Some(ns.clone()),
                    bindings: bindings.clone(),
                    span: opt_span(&imp.span),
                });
            }
        } else {
            let kept: Vec<CoreImportBinding> = imp
                .bindings
                .iter()
                .filter(|b| used.contains(&b.name))
                .map(|b| CoreImportBinding {
                    key: b.key.clone(),
                    name: b.name.clone(),
                })
                .collect();
            if !kept.is_empty() {
                result.push(CoreImport {
                    source: imp.source.clone(),
                    namespace: None,
                    bindings: kept,
                    span: opt_span(&imp.span),
                });
            }
        }
    }

    // 3. Program's own written imports.
    let written_start = result.len();
    result.extend(written_imports);
    (result, written_start)
}

// ---------------------------------------------------------------------------
// Iterative FreeVariables analysis over CoreExpr (mirrors `FreeVariables.js`)
// ---------------------------------------------------------------------------

/// Returns the set of variable names referenced free in `expr`
/// (`FreeVariables.of`).
pub fn free_vars_of_expr(expr: &CoreExpr, root_is_top_level_fn: bool) -> HashSet<FlanStringAtom> {
    enum Work<'a> {
        Expr(&'a CoreExpr),
        Func(&'a CoreFunction, bool),
        Class(&'a CoreClass),
        Stmt(&'a CoreBlockStmt),
        VarDef(&'a CoreVarDef),
        BlockDef(&'a CoreBlockDef),
        RefName(&'a FlanStringAtom),
        Bind(FlanStringAtom),
        PushScope,
        PopScope,
    }

    let mut bound_counts: HashMap<FlanStringAtom, usize> = HashMap::new();
    let mut scope_log: Vec<FlanStringAtom> = Vec::new();
    let mut scope_marks: Vec<usize> = Vec::new();
    let mut free: HashSet<FlanStringAtom> = HashSet::new();

    let mut stack: Vec<Work<'_>> = Vec::new();
    if root_is_top_level_fn && let CoreExpr::Function(f) = expr {
        stack.push(Work::Func(f, false));
    } else {
        stack.push(Work::Expr(expr));
    }

    let note_ref = |name: &FlanStringAtom,
                    bound: &HashMap<FlanStringAtom, usize>,
                    free: &mut HashSet<FlanStringAtom>| {
        if !bound.contains_key(name) {
            free.insert(name.clone());
        }
    };

    while let Some(item) = stack.pop() {
        match item {
            Work::PushScope => scope_marks.push(scope_log.len()),
            Work::PopScope => {
                let mark = scope_marks.pop().expect("balanced scope marks");
                while scope_log.len() > mark {
                    let name = scope_log.pop().expect("scope_log > mark");
                    if let Some(c) = bound_counts.get_mut(&name) {
                        *c -= 1;
                        if *c == 0 {
                            bound_counts.remove(&name);
                        }
                    }
                }
            }
            Work::Bind(name) => {
                *bound_counts.entry(name.clone()).or_insert(0) += 1;
                scope_log.push(name);
            }
            Work::RefName(name) => note_ref(name, &bound_counts, &mut free),
            Work::VarDef(vd) => {
                stack.push(Work::Bind(vd.name.clone()));
                stack.push(Work::Expr(&vd.expr));
                if let Some(ref g) = vd.guard {
                    note_ref(&g.name, &bound_counts, &mut free);
                }
            }
            Work::BlockDef(bf) => match bf {
                CoreBlockDef::Function(f) => stack.push(Work::Func(f, true)),
                CoreBlockDef::Class(c) => stack.push(Work::Class(c)),
            },
            Work::Stmt(st) => match st {
                CoreBlockStmt::Expr(e) => stack.push(Work::Expr(e)),
                CoreBlockStmt::VarSet(vs) => {
                    note_ref(&vs.name, &bound_counts, &mut free);
                    stack.push(Work::Expr(&vs.expr));
                }
            },
            Work::Func(f, binds_own_name) => {
                // Guards resolve in the enclosing scope.
                for a in &f.args {
                    if let Some(ref g) = a.guard {
                        note_ref(&g.name, &bound_counts, &mut free);
                    }
                }
                if let Some(ref rg) = f.result_guard {
                    match rg {
                        CoreResultGuard::VarRef(v) => note_ref(&v.name, &bound_counts, &mut free),
                        CoreResultGuard::OptionalGuard(og) => {
                            note_ref(&og.guard.name, &bound_counts, &mut free);
                        }
                        CoreResultGuard::VoidGuard(_) => {}
                    }
                }

                stack.push(Work::PopScope);
                stack.push(Work::Expr(&f.expr));
                if binds_own_name {
                    let own = f
                        .name
                        .clone()
                        .unwrap_or_else(|| FlanStringAtom::from("(anonymous)"));
                    stack.push(Work::Bind(own));
                }
                for a in &f.args {
                    if let Some(ref n) = a.name {
                        stack.push(Work::Bind(n.clone()));
                    }
                }
                stack.push(Work::PushScope);
            }
            Work::Class(c) => {
                stack.push(Work::PopScope);
                for sf in c.static_funcs.iter().rev() {
                    stack.push(Work::Func(sf, false));
                }
                for sm in c.static_methods.iter().rev() {
                    stack.push(Work::Func(sm, false));
                }
                for f in c.instance_funcs.iter().rev() {
                    stack.push(Work::Func(f, false));
                }
                for m in c.instance_methods.iter().rev() {
                    stack.push(Work::Func(m, false));
                }
                stack.push(Work::Func(&c.static_constructor, false));
                stack.push(Work::Func(&c.instance_constructor, false));
                for sv in c.static_vars.iter().rev() {
                    if let Some(ref g) = sv.guard {
                        stack.push(Work::RefName(&g.name));
                    }
                }
                for v in c.instance_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        stack.push(Work::RefName(&g.name));
                    }
                }
                for sf in &c.static_funcs {
                    if let Some(ref n) = sf.name {
                        stack.push(Work::Bind(n.clone()));
                    }
                }
                for sv in &c.static_vars {
                    stack.push(Work::Bind(sv.name.clone()));
                }
                for f in &c.instance_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(Work::Bind(n.clone()));
                    }
                }
                for v in &c.instance_vars {
                    stack.push(Work::Bind(v.name.clone()));
                }
                let own = c
                    .name
                    .clone()
                    .unwrap_or_else(|| FlanStringAtom::from("(anonymous)"));
                stack.push(Work::Bind(own));
                stack.push(Work::Bind(FlanStringAtom::from(CLASS_NAME)));
                stack.push(Work::Bind(FlanStringAtom::from(THIS_NAME)));
                stack.push(Work::PushScope);
                stack.push(Work::Expr(&c.superclass));
            }
            Work::Expr(e) => match e {
                CoreExpr::Literal(_) | CoreExpr::Intrinsics | CoreExpr::Super(_) => {}
                CoreExpr::VarRef(v) => note_ref(&v.name, &bound_counts, &mut free),
                CoreExpr::SuperConstruct(sc) => {
                    if let Some(ref kw) = sc.keywords {
                        stack.push(Work::Expr(kw));
                    }
                    stack.push(Work::Expr(&sc.args));
                }
                CoreExpr::StaticRef(sr) => {
                    stack.push(Work::Expr(&sr.target));
                }
                CoreExpr::Call(c) => {
                    stack.push(Work::Expr(&c.message));
                    stack.push(Work::Expr(&c.target));
                }
                CoreExpr::Message(m) => {
                    for (_, v) in m.keywords.iter().rev() {
                        stack.push(Work::Expr(v));
                    }
                    for a in m.args.iter().rev() {
                        stack.push(Work::Expr(a));
                    }
                }
                CoreExpr::VoidWrangler(vw) => {
                    for op in vw.operands.iter().rev() {
                        stack.push(Work::Expr(op));
                    }
                }
                CoreExpr::IsVoid(iv) => stack.push(Work::Expr(&iv.expr)),
                CoreExpr::GuardCheck(gc) => {
                    stack.push(Work::RefName(&gc.guard.var_ref().name));
                    stack.push(Work::Expr(&gc.expr));
                }
                CoreExpr::Loop(lp) => stack.push(Work::Expr(&lp.expr)),
                CoreExpr::If(i) => {
                    if let Some(ref eb) = i.else_branch {
                        stack.push(Work::Expr(eb));
                    }
                    stack.push(Work::Expr(&i.then_branch));
                    stack.push(Work::Expr(&i.test));
                }
                CoreExpr::Throw(t) => {
                    if let Some(ref kw) = t.keywords {
                        stack.push(Work::Expr(kw));
                    }
                    stack.push(Work::Expr(&t.problem));
                }
                CoreExpr::Try(t) => {
                    if let Some(ref fin) = t.finally_expr {
                        stack.push(Work::Expr(fin));
                    }
                    if let Some(ref h) = t.handler {
                        if let Some(ref ca) = t.catch_arg
                            && let Some(ref cn) = ca.name
                        {
                            stack.push(Work::PopScope);
                            stack.push(Work::Expr(h));
                            stack.push(Work::Bind(cn.clone()));
                            stack.push(Work::PushScope);
                        } else {
                            stack.push(Work::Expr(h));
                        }
                    }
                    stack.push(Work::Expr(&t.body));
                }
                CoreExpr::Block(b) => {
                    stack.push(Work::PopScope);
                    if let Some(ref res) = b.result {
                        stack.push(Work::Expr(res));
                    }
                    for st in b.statements.iter().rev() {
                        stack.push(Work::Stmt(st));
                    }
                    for f in b.funcs.iter().rev() {
                        stack.push(Work::BlockDef(f));
                    }
                    for f in &b.funcs {
                        let name = match f {
                            CoreBlockDef::Function(fn_node) => fn_node.name.as_ref(),
                            CoreBlockDef::Class(cls_node) => cls_node.name.as_ref(),
                        };
                        if let Some(n) = name {
                            stack.push(Work::Bind(n.clone()));
                        }
                    }
                    for vd in b.vars.iter().rev() {
                        stack.push(Work::VarDef(vd));
                    }
                    if let Some(ref bn) = b.breaker_name {
                        stack.push(Work::Bind(bn.clone()));
                    }
                    stack.push(Work::PushScope);
                }
                CoreExpr::Function(f) => stack.push(Work::Func(f, true)),
                CoreExpr::Class(c) => stack.push(Work::Class(c)),
            },
        }
    }

    free
}

// ---------------------------------------------------------------------------
// Iterative surface -> CoreAst lowerer
// ---------------------------------------------------------------------------

enum LoweredStmt {
    VarDef(CoreVarDef),
    VarSet(CoreVarSet),
    Func(CoreBlockDef),
    Expr(CoreExpr),
}

fn stmt_span(st: &LoweredStmt) -> Option<Span> {
    match st {
        LoweredStmt::VarDef(v) => v.span.clone(),
        LoweredStmt::VarSet(v) => v.span.clone(),
        LoweredStmt::Func(CoreBlockDef::Function(f)) => f.span.clone(),
        LoweredStmt::Func(CoreBlockDef::Class(c)) => c.span.clone(),
        LoweredStmt::Expr(e) => e.span().cloned(),
    }
}

enum CallArgMeta {
    Positional {
        span: Option<Span>,
    },
    OptionalPositional {
        span: Option<Span>,
    },
    Spread {
        span: Option<Span>,
    },
    StaticKeyword {
        key: FlanStringAtom,
        key_span: Option<Span>,
        value_span: Option<Span>,
        optional: bool,
        span: Option<Span>,
    },
    ComputedKeyword {
        key_span: Option<Span>,
        value_span: Option<Span>,
        optional: bool,
        span: Option<Span>,
    },
    KeywordSpread {
        span: Option<Span>,
    },
}

enum ArrayItemMeta {
    Element {
        span: Option<Span>,
    },
    OptionalElement {
        span: Option<Span>,
    },
    LitHoles {
        count: usize,
        span: Option<Span>,
    },
    HoleRun {
        span: Option<Span>,
    },
    Spread {
        span: Option<Span>,
    },
    IndexedExpr {
        span: Option<Span>,
    },
    IndexedOptional {
        opt_span: Option<Span>,
        span: Option<Span>,
    },
    IndexedHole {
        span: Option<Span>,
    },
}

enum RecordEntryMeta {
    StaticExpr {
        key: FlanStringAtom,
        key_span: Option<Span>,
        span: Option<Span>,
    },
    StaticOptional {
        key: FlanStringAtom,
        key_span: Option<Span>,
        value_span: Option<Span>,
        span: Option<Span>,
    },
    StaticDelete {
        key: FlanStringAtom,
        key_span: Option<Span>,
        span: Option<Span>,
    },
    ComputedExpr {
        span: Option<Span>,
    },
    ComputedOptional {
        value_span: Option<Span>,
        span: Option<Span>,
    },
    ComputedDelete {
        span: Option<Span>,
    },
    Spread {
        span: Option<Span>,
    },
}

struct HoleMeta {
    name: Option<FlanStringAtom>,
    optional: bool,
    value_span: Option<Span>,
    keywords: Vec<CallArgMeta>,
    span: Option<Span>,
}

enum LowerWork<'a> {
    Expr(&'a Expr),
    Stmt(&'a Statement),
    FnDef(&'a FnDef),
    ClassDef(&'a ClassDef),

    FinishUnary {
        op: UnaryOp,
        span: Option<Span>,
    },
    FinishBinary {
        op: BinaryOp,
        span: Option<Span>,
    },
    FinishVoidWrangler {
        count: usize,
        span: Option<Span>,
    },
    FinishIsPresent {
        span: Option<Span>,
    },
    FinishGuardCheck {
        guard: CoreCheckGuard,
        span: Option<Span>,
    },
    FinishGet {
        name: FlanStringAtom,
        span: Option<Span>,
    },
    FinishIndex {
        span: Option<Span>,
    },
    FinishApplyMessage {
        span: Option<Span>,
    },
    FinishCall {
        method_name: FlanStringAtom,
        args_meta: Vec<CallArgMeta>,
        args_span: Option<Span>,
        span: Option<Span>,
    },
    FinishMessageLiteral {
        static_name: Option<(FlanStringAtom, Option<Span>)>,
        args_meta: Vec<CallArgMeta>,
        args_span: Option<Span>,
        span: Option<Span>,
    },
    FinishSuperConstruct {
        args_meta: Vec<CallArgMeta>,
        args_span: Option<Span>,
        span: Option<Span>,
    },
    FinishStaticRef {
        name: FlanStringAtom,
        span: Option<Span>,
    },
    FinishPickle {
        method: &'static str,
        static_tag: Option<(FlanStringAtom, Option<Span>)>,
        span: Option<Span>,
    },
    FinishChar {
        span: Option<Span>,
    },
    FinishArray {
        items_meta: Vec<ArrayItemMeta>,
        span: Option<Span>,
    },
    FinishRecord {
        entries_meta: Vec<RecordEntryMeta>,
        span: Option<Span>,
    },
    FinishTemplate {
        pieces: Vec<FlanStringAtom>,
        holes_meta: Vec<HoleMeta>,
        span: Option<Span>,
    },
    FinishThrow {
        keywords_meta: Option<Vec<RecordEntryMeta>>,
        span: Option<Span>,
    },
    FinishTry {
        catch_arg: Option<CoreArg>,
        has_handler: bool,
        has_finally: bool,
        span: Option<Span>,
    },
    FinishIf {
        has_else: bool,
        span: Option<Span>,
    },
    FinishLoop {
        span: Option<Span>,
    },
    FinishBlock {
        stmt_count: usize,
        has_result: bool,
        result_opt: bool,
        breaker: Option<FlanStringAtom>,
        span: Option<Span>,
    },
    FinishFnExpr,
    FinishClassExpr,

    FinishConstStmt {
        name: FlanStringAtom,
        optional: bool,
        guard: Option<CoreVarRef>,
        doc: Option<FlanStringAtom>,
        unused: bool,
        span: Option<Span>,
    },
    FinishLetStmt {
        name: FlanStringAtom,
        optional: bool,
        guard: Option<CoreVarRef>,
        doc: Option<FlanStringAtom>,
        unused: bool,
        span: Option<Span>,
    },
    FinishAssignStmt {
        name: FlanStringAtom,
        name_span: Option<Span>,
        op: Option<flan_ast::CompoundOp>,
        optional: bool,
        span: Option<Span>,
    },
    FinishFnStmt,
    FinishClassStmt,
    FinishExprStmt,

    FinishFnDef {
        name: Option<FlanStringAtom>,
        args: Vec<CoreArg>,
        result_guard: Option<CoreResultGuard>,
        result_opt: bool,
        doc: Option<FlanStringAtom>,
        result_doc: Option<FlanStringAtom>,
        unused: bool,
        span: Option<Span>,
    },
    FinishClassDef {
        name: Option<FlanStringAtom>,
        is_final: bool,
        doc: Option<FlanStringAtom>,
        unused: bool,
        instance_vars: Vec<CoreClassVar>,
        instance_methods_count: usize,
        final_method_names: Vec<FlanStringAtom>,
        instance_funcs_count: usize,
        static_vars: Vec<CoreClassVar>,
        static_methods_count: usize,
        static_final_method_names: Vec<FlanStringAtom>,
        static_funcs_count: usize,
        span: Option<Span>,
    },
}

struct Lowerer {
    ident_names: HashSet<FlanStringAtom>,
    expr_results: Vec<CoreExpr>,
    stmt_results: Vec<LoweredStmt>,
    fn_results: Vec<CoreFunction>,
    class_results: Vec<CoreClass>,
}

impl Lowerer {
    fn new(ident_names: HashSet<FlanStringAtom>) -> Self {
        Self {
            ident_names,
            expr_results: Vec::new(),
            stmt_results: Vec::new(),
            fn_results: Vec::new(),
            class_results: Vec::new(),
        }
    }

    fn fresh_name(&self, base: &str) -> FlanStringAtom {
        let mut candidate = FlanStringAtom::from(base);
        let mut i = 2usize;
        while self.ident_names.contains(&candidate) {
            candidate = FlanStringAtom::from(format!("{base} {i}"));
            i += 1;
        }
        candidate
    }

    fn lower_expr(&mut self, expr: &Expr) -> CoreExpr {
        let mut work = vec![LowerWork::Expr(expr)];
        self.run(&mut work);
        debug_assert_eq!(self.expr_results.len(), 1);
        self.expr_results.pop().expect("one lowered expr")
    }

    fn lower_statements(&mut self, stmts: &[Statement]) -> Vec<LoweredStmt> {
        let mut work: Vec<LowerWork<'_>> = stmts.iter().rev().map(LowerWork::Stmt).collect();
        self.run(&mut work);
        std::mem::take(&mut self.stmt_results)
    }

    fn build_top_level_function(
        &mut self,
        stmts: Vec<LoweredStmt>,
        body_span: Option<Span>,
        item_name: Option<&FlanStringAtom>,
        written_imports: &[CoreImport],
        extra_prelude: &[ImportDecl],
    ) -> CoreExpr {
        let emit_name = FlanStringAtom::from("emit result");
        let wrapped: Vec<LoweredStmt> = stmts
            .into_iter()
            .map(|st| match st {
                LoweredStmt::Expr(e) => {
                    let item_span = e.span().cloned();
                    let opt_arr = self.opt_array_of(e, item_span.clone());
                    let call = call_apply_of(
                        CoreExpr::var_ref(emit_name.clone(), item_span.clone()),
                        FlanStringAtom::from("op ()"),
                        opt_arr,
                        item_span,
                        None,
                    );
                    LoweredStmt::Expr(call)
                }
                other => other,
            })
            .collect();

        let mut args = vec![CoreArg {
            name: Some(emit_name),
            kind: CoreArgKind::Required,
            key: None,
            guard: None,
            doc: None,
            unused: false,
            span: None,
        }];
        if let Some(in_name) = item_name {
            args.push(CoreArg {
                name: Some(in_name.clone()),
                kind: CoreArgKind::Required,
                key: None,
                guard: None,
                doc: None,
                unused: false,
                span: None,
            });
        }

        let blk = block_of(wrapped, None, body_span.clone(), None, false);
        let mut func_expr = CoreExpr::Function(Box::new(CoreFunction {
            name: None,
            args,
            expr: Box::new(CoreExpr::Block(Box::new(blk))),
            result_opt: true,
            result_guard: None,
            doc: None,
            result_doc: None,
            unused: false,
            span: body_span,
        }));

        let exit_name = FlanStringAtom::from("exit");
        let import_binds_exit = extra_prelude.iter().any(|imp| {
            imp.namespace.as_ref() == Some(&exit_name)
                || imp.bindings.iter().any(|b| b.name == exit_name)
        }) || written_imports.iter().any(|imp| {
            imp.namespace.as_ref() == Some(&exit_name)
                || imp.bindings.iter().any(|b| b.name == exit_name)
        });
        if !import_binds_exit && free_vars_of_expr(&func_expr, true).contains(&exit_name) {
            let exit_def = CoreVarDef {
                name: exit_name,
                expr: Box::new(call_of(
                    CoreExpr::var_ref("intrinsics", None),
                    FlanStringAtom::from("get exit"),
                    Vec::new(),
                    None,
                )),
                opt: false,
                mutable: false,
                guard: None,
                doc: None,
                unused: false,
                span: None,
            };
            if let CoreExpr::Function(ref mut f) = func_expr
                && let CoreExpr::Block(ref mut b) = *f.expr
            {
                let declares_exit = b.vars.iter().any(|v| v.name == exit_def.name)
                    || b.funcs.iter().any(|d| d.name() == Some(&exit_def.name));
                if declares_exit {
                    let outer_span = b.span.clone();
                    let inner = std::mem::replace(&mut f.expr, Box::new(CoreExpr::Intrinsics));
                    *f.expr = CoreExpr::Block(Box::new(CoreBlock {
                        breaker_name: None,
                        vars: vec![exit_def],
                        funcs: Vec::new(),
                        statements: vec![CoreBlockStmt::Expr(inner)],
                        result: None,
                        result_opt: false,
                        span: outer_span,
                    }));
                } else {
                    b.vars.insert(0, exit_def);
                }
            }
        }
        func_expr
    }

    fn run<'a>(&mut self, work: &mut Vec<LowerWork<'a>>) {
        while let Some(task) = work.pop() {
            match task {
                LowerWork::Stmt(stmt) => self.push_stmt(stmt, work),
                LowerWork::FnDef(f) => self.push_fn_def(f, work),
                LowerWork::ClassDef(c) => self.push_class_def(c, work),
                LowerWork::Expr(expr) => self.push_expr(expr, work),

                LowerWork::FinishUnary { op, span } => {
                    let operand = self.expr_results.pop().expect("unary operand");
                    let method = match op {
                        UnaryOp::Not => "op !",
                        UnaryOp::BitNot => "op ~",
                        UnaryOp::Neg => "op -",
                        UnaryOp::Pos => "op +",
                    };
                    self.expr_results.push(call_of(
                        operand,
                        FlanStringAtom::from(method),
                        Vec::new(),
                        span,
                    ));
                }

                LowerWork::FinishBinary { op, span } => {
                    let right = self.expr_results.pop().expect("binary right");
                    let left = self.expr_results.pop().expect("binary left");
                    let expr = match op {
                        BinaryOp::And => {
                            let inner = CoreExpr::If(Box::new(CoreIf {
                                test: Box::new(right),
                                then_branch: Box::new(bool_lit(true)),
                                else_branch: Some(Box::new(bool_lit(false))),
                                span: span.clone(),
                            }));
                            CoreExpr::If(Box::new(CoreIf {
                                test: Box::new(left),
                                then_branch: Box::new(inner),
                                else_branch: Some(Box::new(bool_lit(false))),
                                span,
                            }))
                        }
                        BinaryOp::Or => {
                            let inner = CoreExpr::If(Box::new(CoreIf {
                                test: Box::new(right),
                                then_branch: Box::new(bool_lit(true)),
                                else_branch: Some(Box::new(bool_lit(false))),
                                span: span.clone(),
                            }));
                            CoreExpr::If(Box::new(CoreIf {
                                test: Box::new(left),
                                then_branch: Box::new(bool_lit(true)),
                                else_branch: Some(Box::new(inner)),
                                span,
                            }))
                        }
                        other => call_of(
                            CoreExpr::Intrinsics,
                            FlanStringAtom::from(format!("infix {}", other.as_str())),
                            vec![left, right],
                            span,
                        ),
                    };
                    self.expr_results.push(expr);
                }

                LowerWork::FinishVoidWrangler { count, span } => {
                    let start = self.expr_results.len() - count;
                    let operands = self.expr_results.split_off(start);
                    self.expr_results
                        .push(CoreExpr::VoidWrangler(Box::new(CoreVoidWrangler {
                            operands,
                            span,
                        })));
                }

                LowerWork::FinishIsPresent { span } => {
                    let inner = self.expr_results.pop().expect("is_present expr");
                    let is_void = CoreExpr::IsVoid(Box::new(CoreIsVoid {
                        expr: Box::new(inner),
                        span: span.clone(),
                    }));
                    self.expr_results.push(call_of(
                        is_void,
                        FlanStringAtom::from("op !"),
                        Vec::new(),
                        span,
                    ));
                }

                LowerWork::FinishGuardCheck { guard, span } => {
                    let expr = self.expr_results.pop().expect("guard check expr");
                    self.expr_results
                        .push(CoreExpr::GuardCheck(Box::new(CoreGuardCheck {
                            expr: Box::new(expr),
                            guard,
                            span,
                        })));
                }

                LowerWork::FinishGet { name, span } => {
                    let target = self.expr_results.pop().expect("get target");
                    let mut buf = FlanStringAtomBuf::new();
                    buf.push_str("get ");
                    buf.push_string(&name);
                    self.expr_results
                        .push(call_of(target, buf.into_atom(), Vec::new(), span));
                }

                LowerWork::FinishIndex { span } => {
                    let key = self.expr_results.pop().expect("index key");
                    let target = self.expr_results.pop().expect("index target");
                    self.expr_results.push(call_of(
                        target,
                        FlanStringAtom::from("op []"),
                        vec![key],
                        span,
                    ));
                }

                LowerWork::FinishApplyMessage { span } => {
                    let msg_raw = self.expr_results.pop().expect("apply message");
                    let target = self.expr_results.pop().expect("apply target");
                    self.expr_results.push(CoreExpr::Call(Box::new(CoreCall {
                        target: Box::new(target),
                        message: Box::new(msg_raw.into_applied_message()),
                        span,
                    })));
                }

                LowerWork::FinishCall {
                    method_name,
                    args_meta,
                    args_span,
                    span,
                } => {
                    let args = self.pop_call_args(&args_meta);
                    let target = self.expr_results.pop().expect("call target");
                    let node = self.call_node_of(target, method_name, args, args_span, span);
                    self.expr_results.push(node);
                }

                LowerWork::FinishMessageLiteral {
                    static_name,
                    args_meta,
                    args_span,
                    span,
                } => {
                    let args = self.pop_call_args(&args_meta);
                    let node = match static_name {
                        Some((written, name_span)) => {
                            if is_static_shape(&args) {
                                let (pos, kws) = extract_static_args(args);
                                CoreExpr::Message(Box::new(CoreMessage {
                                    name: written,
                                    args: pos,
                                    keywords: kws,
                                    span,
                                }))
                            } else {
                                let name_lit = sym_lit(written, name_span);
                                self.dynamic_message_call(name_lit, args, args_span, span)
                            }
                        }
                        None => {
                            let name_expr = self.expr_results.pop().expect("computed message name");
                            self.dynamic_message_call(name_expr, args, args_span, span)
                        }
                    };
                    self.expr_results.push(node);
                }

                LowerWork::FinishSuperConstruct {
                    args_meta,
                    args_span,
                    span,
                } => {
                    let args = self.pop_call_args(&args_meta);
                    let (pos, kws) = split_pos_and_kw(args);
                    let pos_expr = if pos.is_empty() {
                        empty_array_lit(args_span.clone())
                    } else {
                        self.args_node_of(pos, args_span.clone())
                    };
                    let kw_expr = if kws.is_empty() {
                        None
                    } else {
                        Some(Box::new(self.keywords_node_of(kws, args_span)))
                    };
                    self.expr_results.push(CoreExpr::SuperConstruct(Box::new(
                        CoreSuperConstruct {
                            args: Box::new(pos_expr),
                            keywords: kw_expr,
                            span,
                        },
                    )));
                }

                LowerWork::FinishStaticRef { name, span } => {
                    let target = self.expr_results.pop().expect("static ref target");
                    self.expr_results
                        .push(CoreExpr::StaticRef(Box::new(CoreStaticRef {
                            target: Box::new(target),
                            name,
                            span,
                        })));
                }

                LowerWork::FinishPickle {
                    method,
                    static_tag,
                    span,
                } => {
                    let payload = self.expr_results.pop().expect("pickle payload");
                    let tag_expr = match static_tag {
                        Some((tag, tag_span)) => sym_lit(tag, tag_span),
                        None => self.expr_results.pop().expect("pickle computed tag"),
                    };
                    self.expr_results.push(call_of(
                        CoreExpr::Intrinsics,
                        FlanStringAtom::from(method),
                        vec![tag_expr, payload],
                        span,
                    ));
                }

                LowerWork::FinishChar { span } => {
                    let content = self.expr_results.pop().expect("char content");
                    self.expr_results
                        .push(conversion_of(content, "get Char", span));
                }

                LowerWork::FinishArray { items_meta, span } => {
                    let items = self.pop_array_items(&items_meta);
                    let node = self.array_node_of(items, span);
                    self.expr_results.push(node);
                }

                LowerWork::FinishRecord { entries_meta, span } => {
                    let entries = self.pop_record_entries(&entries_meta);
                    let node = self.record_node_of(entries, span);
                    self.expr_results.push(node);
                }

                LowerWork::FinishTemplate {
                    pieces,
                    holes_meta,
                    span,
                } => {
                    let mut holes: Vec<CoreExpr> = Vec::with_capacity(holes_meta.len());
                    for meta in holes_meta.into_iter().rev() {
                        let kws = self.pop_call_args(&meta.keywords);
                        let val_expr = self.expr_results.pop().expect("hole value");
                        let mut parts: Vec<LoweredRecordEntry> = Vec::new();
                        if meta.optional {
                            parts.push(LoweredRecordEntry::Optional {
                                key: sym_lit(FlanStringAtom::from("value"), meta.span.clone()),
                                value: val_expr,
                                opt_span: meta.value_span,
                                span: meta.span.clone(),
                            });
                        } else {
                            parts.push(LoweredRecordEntry::Pair {
                                key: sym_lit(FlanStringAtom::from("value"), meta.span.clone()),
                                value: val_expr,
                                span: meta.span.clone(),
                            });
                        }
                        if let Some(dir_name) = meta.name {
                            parts.push(LoweredRecordEntry::Pair {
                                key: sym_lit(FlanStringAtom::from("name"), meta.span.clone()),
                                value: sym_lit(dir_name, meta.span.clone()),
                                span: meta.span.clone(),
                            });
                        }
                        if !kws.is_empty() {
                            let kw_items: Vec<LoweredKwArg> = kws
                                .into_iter()
                                .map(|a| match a {
                                    LoweredCallArg::Keyword(kw) => kw,
                                    _ => unreachable!("template hole keywords only"),
                                })
                                .collect();
                            let kw_node = self.keywords_node_of(kw_items, meta.span.clone());
                            parts.push(LoweredRecordEntry::Pair {
                                key: sym_lit(FlanStringAtom::from("keywords"), meta.span.clone()),
                                value: kw_node,
                                span: meta.span.clone(),
                            });
                        }
                        holes.push(self.record_node_of(parts, meta.span));
                    }
                    holes.reverse();

                    let mut builder = FabricArrayBuilder::new();
                    for p in pieces {
                        builder
                            .push_value(Value::string(p))
                            .expect("template pieces fit array");
                    }
                    let pieces_lit = CoreExpr::literal(Value::Array(builder.build()), None);
                    let mut call_args = Vec::with_capacity(1 + holes.len());
                    call_args.push(pieces_lit);
                    call_args.extend(holes);
                    self.expr_results.push(call_of(
                        CoreExpr::Intrinsics,
                        FlanStringAtom::from("interpolate"),
                        call_args,
                        span,
                    ));
                }

                LowerWork::FinishThrow {
                    keywords_meta,
                    span,
                } => {
                    let keywords = match keywords_meta {
                        None => None,
                        Some(meta) if meta.is_empty() => {
                            Some(Box::new(empty_record_lit(span.clone())))
                        }
                        Some(meta) => {
                            let entries = self.pop_record_entries(&meta);
                            Some(Box::new(self.record_node_of(entries, span.clone())))
                        }
                    };
                    let problem = self.expr_results.pop().expect("throw problem");
                    self.expr_results.push(CoreExpr::Throw(Box::new(CoreThrow {
                        problem: Box::new(problem),
                        keywords,
                        span,
                    })));
                }

                LowerWork::FinishTry {
                    catch_arg,
                    has_handler,
                    has_finally,
                    span,
                } => {
                    let finally_expr = if has_finally {
                        Some(Box::new(self.expr_results.pop().expect("try finally")))
                    } else {
                        None
                    };
                    let handler = if has_handler {
                        Some(Box::new(self.expr_results.pop().expect("try handler")))
                    } else {
                        None
                    };
                    let body = self.expr_results.pop().expect("try body");
                    self.expr_results.push(CoreExpr::Try(Box::new(CoreTry {
                        body: Box::new(body),
                        catch_arg,
                        handler,
                        finally_expr,
                        span,
                    })));
                }

                LowerWork::FinishIf { has_else, span } => {
                    let else_branch = if has_else {
                        Some(Box::new(self.expr_results.pop().expect("if else")))
                    } else {
                        None
                    };
                    let then_branch = self.expr_results.pop().expect("if then");
                    let test = self.expr_results.pop().expect("if test");
                    self.expr_results.push(CoreExpr::If(Box::new(CoreIf {
                        test: Box::new(test),
                        then_branch: Box::new(then_branch),
                        else_branch,
                        span,
                    })));
                }

                LowerWork::FinishLoop { span } => {
                    let expr = self.expr_results.pop().expect("loop body");
                    self.expr_results.push(CoreExpr::Loop(Box::new(CoreLoop {
                        expr: Box::new(expr),
                        span,
                    })));
                }

                LowerWork::FinishBlock {
                    stmt_count,
                    has_result,
                    result_opt,
                    breaker,
                    span,
                } => {
                    let result = if has_result {
                        Some(self.expr_results.pop().expect("block result"))
                    } else {
                        None
                    };
                    let start = self.stmt_results.len() - stmt_count;
                    let stmts = self.stmt_results.split_off(start);
                    let blk = block_of(stmts, result, span, breaker, result_opt);
                    self.expr_results.push(CoreExpr::Block(Box::new(blk)));
                }

                LowerWork::FinishFnExpr => {
                    let f = self.fn_results.pop().expect("fn expr");
                    self.expr_results.push(CoreExpr::Function(Box::new(f)));
                }

                LowerWork::FinishClassExpr => {
                    let c = self.class_results.pop().expect("class expr");
                    self.expr_results.push(CoreExpr::Class(Box::new(c)));
                }

                LowerWork::FinishConstStmt {
                    name,
                    optional,
                    guard,
                    doc,
                    unused,
                    span,
                } => {
                    let expr = self.expr_results.pop().expect("const value");
                    self.stmt_results.push(LoweredStmt::VarDef(CoreVarDef {
                        name,
                        expr: Box::new(expr),
                        opt: optional,
                        mutable: false,
                        guard,
                        doc,
                        unused,
                        span,
                    }));
                }

                LowerWork::FinishLetStmt {
                    name,
                    optional,
                    guard,
                    doc,
                    unused,
                    span,
                } => {
                    let expr = self.expr_results.pop().expect("let value");
                    self.stmt_results.push(LoweredStmt::VarDef(CoreVarDef {
                        name,
                        expr: Box::new(expr),
                        opt: optional,
                        mutable: true,
                        guard,
                        doc,
                        unused,
                        span,
                    }));
                }

                LowerWork::FinishAssignStmt {
                    name,
                    name_span,
                    op,
                    optional,
                    span,
                } => {
                    let rhs = self.expr_results.pop().expect("assign value");
                    let expr = match op {
                        Some(compound) => call_of(
                            CoreExpr::Intrinsics,
                            FlanStringAtom::from(format!(
                                "infix {}",
                                compound.to_binary_op().as_str()
                            )),
                            vec![CoreExpr::var_ref(name.clone(), name_span), rhs],
                            span.clone(),
                        ),
                        None => rhs,
                    };
                    self.stmt_results.push(LoweredStmt::VarSet(CoreVarSet {
                        name,
                        expr: Box::new(expr),
                        opt: optional,
                        span,
                    }));
                }

                LowerWork::FinishFnStmt => {
                    let f = self.fn_results.pop().expect("fn stmt");
                    self.stmt_results
                        .push(LoweredStmt::Func(CoreBlockDef::Function(Box::new(f))));
                }

                LowerWork::FinishClassStmt => {
                    let c = self.class_results.pop().expect("class stmt");
                    self.stmt_results
                        .push(LoweredStmt::Func(CoreBlockDef::Class(Box::new(c))));
                }

                LowerWork::FinishExprStmt => {
                    let e = self.expr_results.pop().expect("expr stmt");
                    self.stmt_results.push(LoweredStmt::Expr(e));
                }

                LowerWork::FinishFnDef {
                    name,
                    args,
                    result_guard,
                    result_opt,
                    doc,
                    result_doc,
                    unused,
                    span,
                } => {
                    let expr = self.expr_results.pop().expect("fn body");
                    self.fn_results.push(CoreFunction {
                        name,
                        args,
                        expr: Box::new(expr),
                        result_opt,
                        result_guard,
                        doc,
                        result_doc,
                        unused,
                        span,
                    });
                }

                LowerWork::FinishClassDef {
                    name,
                    is_final,
                    doc,
                    unused,
                    instance_vars,
                    instance_methods_count,
                    final_method_names,
                    instance_funcs_count,
                    static_vars,
                    static_methods_count,
                    static_final_method_names,
                    static_funcs_count,
                    span,
                } => {
                    let static_funcs = pop_tail(&mut self.fn_results, static_funcs_count);
                    let static_methods = pop_tail(&mut self.fn_results, static_methods_count);
                    let static_constructor = self.fn_results.pop().expect("static ctor");
                    let instance_funcs = pop_tail(&mut self.fn_results, instance_funcs_count);
                    let instance_methods = pop_tail(&mut self.fn_results, instance_methods_count);
                    let instance_constructor = self.fn_results.pop().expect("instance ctor");
                    let superclass = self.expr_results.pop().expect("superclass");
                    self.class_results.push(CoreClass {
                        name,
                        superclass: Box::new(superclass),
                        instance_vars,
                        instance_constructor: Box::new(instance_constructor),
                        instance_methods,
                        final_method_names,
                        instance_funcs,
                        static_vars,
                        static_constructor: Box::new(static_constructor),
                        static_methods,
                        static_final_method_names,
                        static_funcs,
                        is_final,
                        doc,
                        unused,
                        span,
                    });
                }
            }
        }
    }

    fn push_stmt<'a>(&mut self, stmt: &'a Statement, work: &mut Vec<LowerWork<'a>>) {
        match stmt {
            Statement::Const(c) => {
                work.push(LowerWork::FinishConstStmt {
                    name: c.name.clone(),
                    optional: c.optional,
                    guard: c.guard.as_ref().map(lower_guard_ref),
                    doc: c.doc.clone(),
                    unused: c.unused,
                    span: opt_span(&c.span),
                });
                work.push(LowerWork::Expr(&c.value));
            }
            Statement::Let(l) => {
                let span = opt_span(&l.span);
                match &l.value {
                    Some(v) => {
                        work.push(LowerWork::FinishLetStmt {
                            name: l.name.clone(),
                            optional: l.optional,
                            guard: l.guard.as_ref().map(lower_guard_ref),
                            doc: l.doc.clone(),
                            unused: l.unused,
                            span,
                        });
                        work.push(LowerWork::Expr(v));
                    }
                    None => {
                        self.stmt_results.push(LoweredStmt::VarDef(CoreVarDef {
                            name: l.name.clone(),
                            expr: Box::new(CoreExpr::empty_block(span.clone())),
                            opt: l.optional,
                            mutable: true,
                            guard: l.guard.as_ref().map(lower_guard_ref),
                            doc: l.doc.clone(),
                            unused: l.unused,
                            span,
                        }));
                    }
                }
            }
            Statement::Assign(a) => {
                work.push(LowerWork::FinishAssignStmt {
                    name: a.name.clone(),
                    name_span: opt_span(&a.name_span),
                    op: a.op,
                    optional: a.optional_span.is_some(),
                    span: opt_span(&a.span),
                });
                work.push(LowerWork::Expr(&a.value));
            }
            Statement::Fn(f) => {
                work.push(LowerWork::FinishFnStmt);
                work.push(LowerWork::FnDef(f));
            }
            Statement::Class(c) => {
                work.push(LowerWork::FinishClassStmt);
                work.push(LowerWork::ClassDef(c));
            }
            Statement::Expr(e) => {
                work.push(LowerWork::FinishExprStmt);
                work.push(LowerWork::Expr(e));
            }
        }
    }

    fn push_fn_def<'a>(&mut self, f: &'a FnDef, work: &mut Vec<LowerWork<'a>>) {
        let args = f.params.iter().map(lower_param).collect();
        let result_guard = f.result_guard.as_ref().map(lower_result_guard);
        work.push(LowerWork::FinishFnDef {
            name: f.name.clone(),
            args,
            result_guard,
            result_opt: f.result_opt,
            doc: f.doc.clone(),
            result_doc: f.result_doc.clone(),
            unused: f.unused,
            span: opt_span(&f.span),
        });
        work.push(LowerWork::Expr(&f.body));
    }

    fn push_class_def<'a>(&mut self, c: &'a ClassDef, work: &mut Vec<LowerWork<'a>>) {
        let instance_vars = c.instance_vars.iter().map(lower_class_var).collect();
        let static_vars = c.static_vars.iter().map(lower_class_var).collect();
        work.push(LowerWork::FinishClassDef {
            name: c.name.clone(),
            is_final: c.is_final,
            doc: c.doc.clone(),
            unused: c.unused,
            instance_vars,
            instance_methods_count: c.instance_methods.len(),
            final_method_names: c.final_method_names.clone(),
            instance_funcs_count: c.instance_funcs.len(),
            static_vars,
            static_methods_count: c.static_methods.len(),
            static_final_method_names: c.static_final_method_names.clone(),
            static_funcs_count: c.static_funcs.len(),
            span: opt_span(&c.span),
        });
        for sf in c.static_funcs.iter().rev() {
            work.push(LowerWork::FnDef(sf));
        }
        for sm in c.static_methods.iter().rev() {
            work.push(LowerWork::FnDef(sm));
        }
        work.push(LowerWork::FnDef(&c.static_constructor));
        for f in c.instance_funcs.iter().rev() {
            work.push(LowerWork::FnDef(f));
        }
        for m in c.instance_methods.iter().rev() {
            work.push(LowerWork::FnDef(m));
        }
        work.push(LowerWork::FnDef(&c.instance_constructor));
        work.push(LowerWork::Expr(&c.superclass));
    }

    fn push_expr<'a>(&mut self, expr: &'a Expr, work: &mut Vec<LowerWork<'a>>) {
        match expr {
            Expr::Literal { value, span } => {
                self.expr_results
                    .push(CoreExpr::literal(value.clone(), opt_span(span)));
            }
            Expr::Void { span } => {
                self.expr_results
                    .push(CoreExpr::empty_block(opt_span(span)));
            }
            Expr::Var { name, span } => {
                self.expr_results
                    .push(CoreExpr::var_ref(name.clone(), opt_span(span)));
            }
            Expr::Super { span } => {
                self.expr_results.push(CoreExpr::Super(Box::new(CoreSuper {
                    span: opt_span(span),
                })));
            }
            Expr::Unary { op, operand, span } => {
                work.push(LowerWork::FinishUnary {
                    op: *op,
                    span: opt_span(span),
                });
                work.push(LowerWork::Expr(operand));
            }
            Expr::Binary {
                op,
                left,
                right,
                span,
            } => {
                work.push(LowerWork::FinishBinary {
                    op: *op,
                    span: opt_span(span),
                });
                work.push(LowerWork::Expr(right));
                work.push(LowerWork::Expr(left));
            }
            Expr::VoidWrangler { operands, span } => {
                work.push(LowerWork::FinishVoidWrangler {
                    count: operands.len(),
                    span: opt_span(span),
                });
                for op in operands.iter().rev() {
                    work.push(LowerWork::Expr(op));
                }
            }
            Expr::IsPresent { expr, span } => {
                work.push(LowerWork::FinishIsPresent {
                    span: opt_span(span),
                });
                work.push(LowerWork::Expr(expr));
            }
            Expr::GuardCheck { expr, guard, span } => {
                work.push(LowerWork::FinishGuardCheck {
                    guard: lower_check_guard(guard),
                    span: opt_span(span),
                });
                work.push(LowerWork::Expr(expr));
            }
            Expr::Get {
                target, name, span, ..
            } => {
                work.push(LowerWork::FinishGet {
                    name: name.clone(),
                    span: opt_span(span),
                });
                work.push(LowerWork::Expr(target));
            }
            Expr::Index { target, key, span } => {
                work.push(LowerWork::FinishIndex {
                    span: opt_span(span),
                });
                work.push(LowerWork::Expr(key));
                work.push(LowerWork::Expr(target));
            }
            Expr::ApplyMessage {
                target,
                message,
                span,
            } => {
                work.push(LowerWork::FinishApplyMessage {
                    span: opt_span(span),
                });
                work.push(LowerWork::Expr(message));
                work.push(LowerWork::Expr(target));
            }
            Expr::Call {
                target,
                args,
                args_span,
                span,
            } => {
                let (args_meta, child_exprs) = collect_call_args(args);
                work.push(LowerWork::FinishCall {
                    method_name: FlanStringAtom::from("op ()"),
                    args_meta,
                    args_span: opt_span(args_span),
                    span: opt_span(span),
                });
                for e in child_exprs.into_iter().rev() {
                    work.push(LowerWork::Expr(e));
                }
                work.push(LowerWork::Expr(target));
            }
            Expr::MethodCall {
                target,
                name,
                args,
                args_span,
                span,
                ..
            } => {
                let (args_meta, child_exprs) = collect_call_args(args);
                work.push(LowerWork::FinishCall {
                    method_name: name.clone(),
                    args_meta,
                    args_span: opt_span(args_span),
                    span: opt_span(span),
                });
                for e in child_exprs.into_iter().rev() {
                    work.push(LowerWork::Expr(e));
                }
                work.push(LowerWork::Expr(target));
            }
            Expr::MessageLiteral {
                name,
                args,
                args_span,
                span,
            } => {
                let (args_meta, child_exprs) = collect_call_args(args);
                let (static_name, name_expr) = match name {
                    MessageName::Static { name: n, span: ns } => {
                        (Some((n.clone(), opt_span(ns))), None)
                    }
                    MessageName::Computed(e) => (None, Some(e.as_ref())),
                };
                work.push(LowerWork::FinishMessageLiteral {
                    static_name,
                    args_meta,
                    args_span: opt_span(args_span),
                    span: opt_span(span),
                });
                for e in child_exprs.into_iter().rev() {
                    work.push(LowerWork::Expr(e));
                }
                if let Some(ne) = name_expr {
                    work.push(LowerWork::Expr(ne));
                }
            }
            Expr::SuperConstruct {
                args,
                args_span,
                is_synthesized_pass,
                span,
            } => {
                if *is_synthesized_pass {
                    let (args_var, kw_var) = match args.as_slice() {
                        [
                            CallArg::Spread { expr: a, .. },
                            CallArg::KeywordSpread { expr: k, .. },
                        ] => {
                            let (Expr::Var { name: an, .. }, Expr::Var { name: kn, .. }) =
                                (a.as_ref(), k.as_ref())
                            else {
                                unreachable!("synthesized pass always uses Var args");
                            };
                            (
                                CoreExpr::var_ref(an.clone(), None),
                                CoreExpr::var_ref(kn.clone(), None),
                            )
                        }
                        _ => unreachable!("synthesized pass has 2 spread args"),
                    };
                    self.expr_results.push(CoreExpr::SuperConstruct(Box::new(
                        CoreSuperConstruct {
                            args: Box::new(args_var),
                            keywords: Some(Box::new(kw_var)),
                            span: None,
                        },
                    )));
                } else {
                    let (args_meta, child_exprs) = collect_call_args(args);
                    work.push(LowerWork::FinishSuperConstruct {
                        args_meta,
                        args_span: opt_span(args_span),
                        span: opt_span(span),
                    });
                    for e in child_exprs.into_iter().rev() {
                        work.push(LowerWork::Expr(e));
                    }
                }
            }
            Expr::StaticRef { target, name, span } => {
                work.push(LowerWork::FinishStaticRef {
                    name: name.clone(),
                    span: opt_span(span),
                });
                work.push(LowerWork::Expr(target));
            }
            Expr::Pickle { tag, payload, span } => {
                let (static_tag, tag_expr) = match tag {
                    PickleTag::Static { tag: t, span: ts } => {
                        (Some((t.clone(), opt_span(ts))), None)
                    }
                    PickleTag::Computed(e) => (None, Some(e.as_ref())),
                };
                work.push(LowerWork::FinishPickle {
                    method: "pickleFrom",
                    static_tag,
                    span: opt_span(span),
                });
                work.push(LowerWork::Expr(payload));
                if let Some(te) = tag_expr {
                    work.push(LowerWork::Expr(te));
                }
            }
            Expr::PairForm {
                kind,
                tag,
                value,
                span,
            } => {
                let (static_tag, tag_expr) = match tag {
                    PickleTag::Static { tag: t, span: ts } => {
                        (Some((t.clone(), opt_span(ts))), None)
                    }
                    PickleTag::Computed(e) => (None, Some(e.as_ref())),
                };
                let method = match kind {
                    flan_ast::PairFormKind::Quant => "quantFrom",
                    flan_ast::PairFormKind::Hash => "hashFrom",
                };
                work.push(LowerWork::FinishPickle {
                    method,
                    static_tag,
                    span: opt_span(span),
                });
                work.push(LowerWork::Expr(value));
                if let Some(te) = tag_expr {
                    work.push(LowerWork::Expr(te));
                }
            }
            Expr::Char { content, span } => {
                work.push(LowerWork::FinishChar {
                    span: opt_span(span),
                });
                work.push(LowerWork::Expr(content));
            }
            Expr::Array { items, span } => {
                let mut items_meta = Vec::with_capacity(items.len());
                let mut child_exprs: Vec<&'a Expr> = Vec::new();
                for item in items {
                    match item {
                        ArrayItem::Element { expr: e, span: s } => {
                            items_meta.push(ArrayItemMeta::Element { span: opt_span(s) });
                            child_exprs.push(e);
                        }
                        ArrayItem::OptionalElement { expr: e, span: s } => {
                            items_meta.push(ArrayItemMeta::OptionalElement { span: opt_span(s) });
                            child_exprs.push(e);
                        }
                        ArrayItem::LitHoles { count, span: s } => {
                            items_meta.push(ArrayItemMeta::LitHoles {
                                count: *count,
                                span: opt_span(s),
                            });
                        }
                        ArrayItem::HoleRun { count, span: s } => {
                            items_meta.push(ArrayItemMeta::HoleRun { span: opt_span(s) });
                            child_exprs.push(count);
                        }
                        ArrayItem::Spread { expr: e, span: s } => {
                            items_meta.push(ArrayItemMeta::Spread { span: opt_span(s) });
                            child_exprs.push(e);
                        }
                        ArrayItem::Indexed(entry) => {
                            child_exprs.push(&entry.index);
                            match &entry.value {
                                ArrayIndexedValue::Expr(v) => {
                                    items_meta.push(ArrayItemMeta::IndexedExpr {
                                        span: opt_span(&entry.span),
                                    });
                                    child_exprs.push(v);
                                }
                                ArrayIndexedValue::Optional {
                                    expr: v,
                                    span: opt_s,
                                } => {
                                    items_meta.push(ArrayItemMeta::IndexedOptional {
                                        opt_span: opt_span(opt_s),
                                        span: opt_span(&entry.span),
                                    });
                                    child_exprs.push(v);
                                }
                                ArrayIndexedValue::Hole(_) => {
                                    items_meta.push(ArrayItemMeta::IndexedHole {
                                        span: opt_span(&entry.span),
                                    });
                                }
                            }
                        }
                    }
                }
                work.push(LowerWork::FinishArray {
                    items_meta,
                    span: opt_span(span),
                });
                for e in child_exprs.into_iter().rev() {
                    work.push(LowerWork::Expr(e));
                }
            }
            Expr::Record { entries, span } => {
                let mut entries_meta = Vec::with_capacity(entries.len());
                let mut child_exprs: Vec<&'a Expr> = Vec::new();
                for entry in entries {
                    match entry {
                        RecordEntry::Spread { expr: e, span: s } => {
                            entries_meta.push(RecordEntryMeta::Spread { span: opt_span(s) });
                            child_exprs.push(e);
                        }
                        RecordEntry::Pair(pair) => {
                            let key_span = opt_span(&pair.key_span);
                            let value_span = opt_span(&pair.value_span);
                            let entry_span = opt_span(&pair.span);
                            match (&pair.key, &pair.value) {
                                (RecordKey::Static(k), RecordValue::Expr(v)) => {
                                    entries_meta.push(RecordEntryMeta::StaticExpr {
                                        key: k.clone(),
                                        key_span,
                                        span: entry_span,
                                    });
                                    child_exprs.push(v);
                                }
                                (RecordKey::Static(k), RecordValue::Optional(v)) => {
                                    entries_meta.push(RecordEntryMeta::StaticOptional {
                                        key: k.clone(),
                                        key_span,
                                        value_span,
                                        span: entry_span,
                                    });
                                    child_exprs.push(v);
                                }
                                (RecordKey::Static(k), RecordValue::Delete(_)) => {
                                    entries_meta.push(RecordEntryMeta::StaticDelete {
                                        key: k.clone(),
                                        key_span,
                                        span: entry_span,
                                    });
                                }
                                (RecordKey::Computed(ke), RecordValue::Expr(v)) => {
                                    entries_meta
                                        .push(RecordEntryMeta::ComputedExpr { span: entry_span });
                                    child_exprs.push(ke);
                                    child_exprs.push(v);
                                }
                                (RecordKey::Computed(ke), RecordValue::Optional(v)) => {
                                    entries_meta.push(RecordEntryMeta::ComputedOptional {
                                        value_span,
                                        span: entry_span,
                                    });
                                    child_exprs.push(ke);
                                    child_exprs.push(v);
                                }
                                (RecordKey::Computed(ke), RecordValue::Delete(_)) => {
                                    entries_meta
                                        .push(RecordEntryMeta::ComputedDelete { span: entry_span });
                                    child_exprs.push(ke);
                                }
                            }
                        }
                    }
                }
                work.push(LowerWork::FinishRecord {
                    entries_meta,
                    span: opt_span(span),
                });
                for e in child_exprs.into_iter().rev() {
                    work.push(LowerWork::Expr(e));
                }
            }
            Expr::Template(tmpl) => {
                let mut holes_meta = Vec::with_capacity(tmpl.holes.len());
                let mut child_exprs: Vec<&'a Expr> = Vec::new();
                for hole in &tmpl.holes {
                    child_exprs.push(&hole.value);
                    let (kw_meta, kw_exprs) = collect_call_args(&hole.keywords);
                    child_exprs.extend(kw_exprs);
                    holes_meta.push(HoleMeta {
                        name: hole.name.clone(),
                        optional: hole.optional,
                        value_span: opt_span(&hole.value_span),
                        keywords: kw_meta,
                        span: opt_span(&hole.span),
                    });
                }
                work.push(LowerWork::FinishTemplate {
                    pieces: tmpl.pieces.clone(),
                    holes_meta,
                    span: opt_span(&tmpl.span),
                });
                for e in child_exprs.into_iter().rev() {
                    work.push(LowerWork::Expr(e));
                }
            }
            Expr::Throw(t) => {
                let mut child_exprs: Vec<&'a Expr> = vec![&t.problem];
                let keywords_meta = t.keywords.as_ref().map(|kws| {
                    let mut meta = Vec::with_capacity(kws.len());
                    for kw in kws {
                        let key_span = opt_span(&kw.key_span);
                        let value_span = opt_span(&kw.value_span);
                        let kw_span = opt_span(&kw.span);
                        if kw.optional {
                            meta.push(RecordEntryMeta::StaticOptional {
                                key: kw.key.clone(),
                                key_span,
                                value_span,
                                span: kw_span,
                            });
                        } else {
                            meta.push(RecordEntryMeta::StaticExpr {
                                key: kw.key.clone(),
                                key_span,
                                span: kw_span,
                            });
                        }
                        child_exprs.push(&kw.value);
                    }
                    meta
                });
                work.push(LowerWork::FinishThrow {
                    keywords_meta,
                    span: opt_span(&t.span),
                });
                for e in child_exprs.into_iter().rev() {
                    work.push(LowerWork::Expr(e));
                }
            }
            Expr::Try(t) => {
                let catch_arg = t.catch_binding.as_ref().map(|cb| CoreArg {
                    name: Some(cb.name.clone()),
                    kind: CoreArgKind::Required,
                    key: None,
                    guard: None,
                    doc: None,
                    unused: cb.unused,
                    span: opt_span(&cb.span),
                });
                work.push(LowerWork::FinishTry {
                    catch_arg,
                    has_handler: t.handler.is_some(),
                    has_finally: t.finally_block.is_some(),
                    span: opt_span(&t.span),
                });
                if let Some(ref fin) = t.finally_block {
                    work.push(LowerWork::Expr(fin));
                }
                if let Some(ref h) = t.handler {
                    work.push(LowerWork::Expr(h));
                }
                work.push(LowerWork::Expr(&t.body));
            }
            Expr::If {
                test,
                then_branch,
                else_branch,
                span,
            } => {
                work.push(LowerWork::FinishIf {
                    has_else: else_branch.is_some(),
                    span: opt_span(span),
                });
                if let Some(eb) = else_branch {
                    work.push(LowerWork::Expr(eb));
                }
                work.push(LowerWork::Expr(then_branch));
                work.push(LowerWork::Expr(test));
            }
            Expr::Loop { body, span } => {
                work.push(LowerWork::FinishLoop {
                    span: opt_span(span),
                });
                work.push(LowerWork::Expr(body));
            }
            Expr::Block {
                breaker,
                statements,
                result,
                span,
            } => {
                let (has_result, result_opt) = match result {
                    Some(BlockResult { optional, .. }) => (true, *optional),
                    None => (false, false),
                };
                work.push(LowerWork::FinishBlock {
                    stmt_count: statements.len(),
                    has_result,
                    result_opt,
                    breaker: breaker.clone(),
                    span: opt_span(span),
                });
                if let Some(res) = result {
                    work.push(LowerWork::Expr(&res.expr));
                }
                for st in statements.iter().rev() {
                    work.push(LowerWork::Stmt(st));
                }
            }
            Expr::Fn(f) => {
                work.push(LowerWork::FinishFnExpr);
                work.push(LowerWork::FnDef(f));
            }
            Expr::Class(c) => {
                work.push(LowerWork::FinishClassExpr);
                work.push(LowerWork::ClassDef(c));
            }
        }
    }

    // -----------------------------------------------------------------------
    // Helpers consuming lowered expressions from `self.expr_results`
    // -----------------------------------------------------------------------

    fn pop_call_args(&mut self, metas: &[CallArgMeta]) -> Vec<LoweredCallArg> {
        let mut out = Vec::with_capacity(metas.len());
        for meta in metas.iter().rev() {
            let item = match meta {
                CallArgMeta::Positional { span } => {
                    let expr = self.expr_results.pop().expect("pos arg");
                    LoweredCallArg::Positional {
                        expr,
                        span: span.clone(),
                    }
                }
                CallArgMeta::OptionalPositional { span } => {
                    let expr = self.expr_results.pop().expect("opt pos arg");
                    LoweredCallArg::OptionalPositional {
                        expr,
                        span: span.clone(),
                    }
                }
                CallArgMeta::Spread { span } => {
                    let expr = self.expr_results.pop().expect("spread arg");
                    LoweredCallArg::Spread {
                        expr: spread_of(expr, SpreadKind::Array, span.clone()),
                        span: span.clone(),
                    }
                }
                CallArgMeta::StaticKeyword {
                    key,
                    key_span,
                    value_span,
                    optional,
                    span,
                } => {
                    let value = self.expr_results.pop().expect("static kw value");
                    LoweredCallArg::Keyword(LoweredKwArg::Static {
                        key: key.clone(),
                        key_span: key_span.clone(),
                        value,
                        value_span: value_span.clone(),
                        optional: *optional,
                        span: span.clone(),
                    })
                }
                CallArgMeta::ComputedKeyword {
                    key_span,
                    value_span,
                    optional,
                    span,
                } => {
                    let value = self.expr_results.pop().expect("computed kw value");
                    let key_expr = self.expr_results.pop().expect("computed kw key");
                    LoweredCallArg::Keyword(LoweredKwArg::Computed {
                        key_expr,
                        key_span: key_span.clone(),
                        value,
                        value_span: value_span.clone(),
                        optional: *optional,
                        span: span.clone(),
                    })
                }
                CallArgMeta::KeywordSpread { span } => {
                    let expr = self.expr_results.pop().expect("kw spread");
                    LoweredCallArg::Keyword(LoweredKwArg::Spread {
                        expr: spread_of(expr, SpreadKind::Record, span.clone()),
                        span: span.clone(),
                    })
                }
            };
            out.push(item);
        }
        out.reverse();
        out
    }

    fn pop_array_items(&mut self, metas: &[ArrayItemMeta]) -> Vec<LoweredArrayItem> {
        let mut out = Vec::with_capacity(metas.len());
        for meta in metas.iter().rev() {
            let item = match meta {
                ArrayItemMeta::Element { span } => {
                    let expr = self.expr_results.pop().expect("array elem");
                    LoweredArrayItem::Element {
                        expr,
                        span: span.clone(),
                    }
                }
                ArrayItemMeta::OptionalElement { span } => {
                    let expr = self.expr_results.pop().expect("array opt elem");
                    LoweredArrayItem::Spread {
                        expr: self.opt_array_of(expr, span.clone()),
                        span: span.clone(),
                    }
                }
                ArrayItemMeta::LitHoles { count, span } => LoweredArrayItem::LitHoles {
                    count: *count,
                    span: span.clone(),
                },
                ArrayItemMeta::HoleRun { span } => {
                    let count = self.expr_results.pop().expect("hole run count");
                    let run = call_of(
                        CoreExpr::Intrinsics,
                        FlanStringAtom::from("emptyArray"),
                        vec![count],
                        span.clone(),
                    );
                    LoweredArrayItem::HoleRun {
                        expr: run,
                        span: span.clone(),
                    }
                }
                ArrayItemMeta::Spread { span } => {
                    let expr = self.expr_results.pop().expect("array spread");
                    LoweredArrayItem::Spread {
                        expr: spread_of(expr, SpreadKind::Array, span.clone()),
                        span: span.clone(),
                    }
                }
                ArrayItemMeta::IndexedExpr { span } => {
                    let value = self.expr_results.pop().expect("indexed val");
                    let index = self.expr_results.pop().expect("indexed idx");
                    LoweredArrayItem::IndexedPair {
                        index,
                        value,
                        span: span.clone(),
                    }
                }
                ArrayItemMeta::IndexedOptional { opt_span, span } => {
                    let value = self.expr_results.pop().expect("indexed opt val");
                    let index = self.expr_results.pop().expect("indexed opt idx");
                    LoweredArrayItem::IndexedOpt {
                        index,
                        value,
                        opt_span: opt_span.clone(),
                        span: span.clone(),
                    }
                }
                ArrayItemMeta::IndexedHole { span } => {
                    let index = self.expr_results.pop().expect("indexed hole idx");
                    LoweredArrayItem::IndexedHole {
                        index,
                        span: span.clone(),
                    }
                }
            };
            out.push(item);
        }
        out.reverse();
        out
    }

    fn pop_record_entries(&mut self, metas: &[RecordEntryMeta]) -> Vec<LoweredRecordEntry> {
        let mut out = Vec::with_capacity(metas.len());
        for meta in metas.iter().rev() {
            let entry = match meta {
                RecordEntryMeta::StaticExpr {
                    key,
                    key_span,
                    span,
                } => {
                    let value = self.expr_results.pop().expect("record val");
                    LoweredRecordEntry::Pair {
                        key: sym_lit(key.clone(), key_span.clone()),
                        value,
                        span: span.clone(),
                    }
                }
                RecordEntryMeta::StaticOptional {
                    key,
                    key_span,
                    value_span,
                    span,
                } => {
                    let value = self.expr_results.pop().expect("record opt val");
                    LoweredRecordEntry::Optional {
                        key: sym_lit(key.clone(), key_span.clone()),
                        value,
                        opt_span: value_span.clone(),
                        span: span.clone(),
                    }
                }
                RecordEntryMeta::StaticDelete {
                    key,
                    key_span,
                    span,
                } => LoweredRecordEntry::Delete {
                    key: sym_lit(key.clone(), key_span.clone()),
                    span: span.clone(),
                },
                RecordEntryMeta::ComputedExpr { span } => {
                    let value = self.expr_results.pop().expect("record comp val");
                    let key = self.expr_results.pop().expect("record comp key");
                    LoweredRecordEntry::Pair {
                        key,
                        value,
                        span: span.clone(),
                    }
                }
                RecordEntryMeta::ComputedOptional { value_span, span } => {
                    let value = self.expr_results.pop().expect("record comp opt val");
                    let key = self.expr_results.pop().expect("record comp opt key");
                    LoweredRecordEntry::Optional {
                        key,
                        value,
                        opt_span: value_span.clone(),
                        span: span.clone(),
                    }
                }
                RecordEntryMeta::ComputedDelete { span } => {
                    let key = self.expr_results.pop().expect("record comp del key");
                    LoweredRecordEntry::Delete {
                        key,
                        span: span.clone(),
                    }
                }
                RecordEntryMeta::Spread { span } => {
                    let expr = self.expr_results.pop().expect("record spread");
                    LoweredRecordEntry::Spread {
                        expr: spread_of(expr, SpreadKind::Record, span.clone()),
                        span: span.clone(),
                    }
                }
            };
            out.push(entry);
        }
        out.reverse();
        out
    }

    // -----------------------------------------------------------------------
    // Desugaring builders mirroring `LanguageParser` & `LanguageValueParser`
    // -----------------------------------------------------------------------

    fn call_node_of(
        &self,
        target: CoreExpr,
        method_name: FlanStringAtom,
        args: Vec<LoweredCallArg>,
        args_span: Option<Span>,
        span: Option<Span>,
    ) -> CoreExpr {
        if is_static_shape(&args) {
            let (pos, kws) = extract_static_args(args);
            return CoreExpr::call_of(target, method_name, pos, kws, span);
        }
        let (pos, kws) = split_pos_and_kw(args);
        if !kws.is_empty() {
            let pos_expr = if pos.is_empty() {
                empty_array_lit(args_span.clone())
            } else {
                self.args_node_of(pos, args_span.clone())
            };
            let kw_expr = self.keywords_node_of(kws, args_span);
            return call_apply_of(target, method_name, pos_expr, span, Some(kw_expr));
        }
        let pos_expr = self.args_node_of(pos, args_span);
        call_apply_of(target, method_name, pos_expr, span, None)
    }

    fn dynamic_message_call(
        &self,
        name_expr: CoreExpr,
        args: Vec<LoweredCallArg>,
        args_span: Option<Span>,
        span: Option<Span>,
    ) -> CoreExpr {
        let (pos, kws) = split_pos_and_kw(args);
        let pos_expr = if pos.is_empty() {
            empty_array_lit(args_span.clone())
        } else {
            self.args_node_of(pos, args_span.clone())
        };
        let mut call_args = vec![name_expr, pos_expr];
        if !kws.is_empty() {
            call_args.push(self.keywords_node_of(kws, args_span));
        }
        call_of(
            CoreExpr::Intrinsics,
            FlanStringAtom::from("message"),
            call_args,
            span,
        )
    }

    fn args_node_of(&self, pos: Vec<LoweredPosArg>, span: Option<Span>) -> CoreExpr {
        let items: Vec<LoweredArrayItem> = pos
            .into_iter()
            .map(|arg| match arg {
                LoweredPosArg::Positional { expr, span: s } => {
                    LoweredArrayItem::Element { expr, span: s }
                }
                LoweredPosArg::Optional { expr, span: s } => LoweredArrayItem::Spread {
                    expr: self.opt_array_of(expr, s.clone()),
                    span: s,
                },
                LoweredPosArg::Spread { expr, span: s } => {
                    LoweredArrayItem::Spread { expr, span: s }
                }
            })
            .collect();

        if items.len() == 1 && matches!(items[0], LoweredArrayItem::Spread { .. }) {
            let Some(LoweredArrayItem::Spread { expr, .. }) = items.into_iter().next() else {
                unreachable!();
            };
            return expr;
        }

        self.array_node_of(items, span)
    }

    fn keywords_node_of(&self, kws: Vec<LoweredKwArg>, span: Option<Span>) -> CoreExpr {
        let entries: Vec<LoweredRecordEntry> = kws
            .into_iter()
            .map(|kw| match kw {
                LoweredKwArg::Static {
                    key,
                    key_span,
                    value,
                    value_span,
                    optional,
                    span: entry_span,
                } => {
                    let key_node = sym_lit(key, key_span);
                    if optional {
                        LoweredRecordEntry::Optional {
                            key: key_node,
                            value,
                            opt_span: value_span,
                            span: entry_span,
                        }
                    } else {
                        LoweredRecordEntry::Pair {
                            key: key_node,
                            value,
                            span: entry_span,
                        }
                    }
                }
                LoweredKwArg::Computed {
                    key_expr,
                    value,
                    value_span,
                    optional,
                    span: entry_span,
                    ..
                } => {
                    if optional {
                        LoweredRecordEntry::Optional {
                            key: key_expr,
                            value,
                            opt_span: value_span,
                            span: entry_span,
                        }
                    } else {
                        LoweredRecordEntry::Pair {
                            key: key_expr,
                            value,
                            span: entry_span,
                        }
                    }
                }
                LoweredKwArg::Spread { expr, span: s } => {
                    LoweredRecordEntry::Spread { expr, span: s }
                }
            })
            .collect();

        self.record_node_of(entries, span)
    }

    /// Mirrors `LanguageParser.#optArrayOf`:
    /// `Block { vars: [VarDef("opt value", expr, opt: true)], result: If(IsVoid(VarRef), [], intrinsics.array(VarRef)) }`.
    fn opt_array_of(&self, expr: CoreExpr, span: Option<Span>) -> CoreExpr {
        let name = self.fresh_name("opt value");
        let array_of_var = self.array_node_of(
            vec![LoweredArrayItem::Element {
                expr: CoreExpr::var_ref(name.clone(), span.clone()),
                span: span.clone(),
            }],
            span.clone(),
        );
        CoreExpr::Block(Box::new(CoreBlock {
            vars: vec![CoreVarDef {
                name: name.clone(),
                expr: Box::new(expr),
                opt: true,
                mutable: false,
                guard: None,
                doc: None,
                unused: false,
                span: span.clone(),
            }],
            funcs: Vec::new(),
            statements: Vec::new(),
            result: Some(Box::new(CoreExpr::If(Box::new(CoreIf {
                test: Box::new(CoreExpr::IsVoid(Box::new(CoreIsVoid {
                    expr: Box::new(CoreExpr::var_ref(name, span.clone())),
                    span: span.clone(),
                }))),
                then_branch: Box::new(empty_array_lit(span.clone())),
                else_branch: Some(Box::new(array_of_var)),
                span: span.clone(),
            })))),
            result_opt: false,
            breaker_name: None,
            span,
        }))
    }

    #[allow(clippy::too_many_arguments)]
    fn opt_call_of(
        &self,
        target: CoreExpr,
        method_name: &str,
        key: CoreExpr,
        val: CoreExpr,
        opt_span: Option<Span>,
        entry_span: Option<Span>,
        call_span: Option<Span>,
    ) -> CoreExpr {
        let key_span = key.span().cloned().or_else(|| entry_span.clone());
        let val_span = opt_span.or_else(|| entry_span.clone());
        let args_expr = self.args_node_of(
            vec![
                LoweredPosArg::Positional {
                    expr: key,
                    span: key_span,
                },
                LoweredPosArg::Optional {
                    expr: val,
                    span: val_span,
                },
            ],
            entry_span,
        );
        call_apply_of(
            target,
            FlanStringAtom::from(method_name),
            args_expr,
            call_span,
            None,
        )
    }

    /// Mirrors `LanguageValueParser._prot_arrayNodeOf`.
    fn array_node_of(&self, items: Vec<LoweredArrayItem>, span: Option<Span>) -> CoreExpr {
        let mut pieces: Vec<ArrayPiece> = Vec::new();
        for item in items {
            match item {
                LoweredArrayItem::LitHoles { count, span: s } => {
                    if let Some(ArrayPiece::Holes { counts, spans }) = pieces.last_mut() {
                        counts.push(count);
                        spans.push(s);
                    } else {
                        pieces.push(ArrayPiece::Holes {
                            counts: vec![count],
                            spans: vec![s],
                        });
                    }
                }
                LoweredArrayItem::Element { expr, span: s } => {
                    if let Some(ArrayPiece::Elements { exprs, spans }) = pieces.last_mut() {
                        exprs.push(expr);
                        spans.push(s);
                    } else {
                        pieces.push(ArrayPiece::Elements {
                            exprs: vec![expr],
                            spans: vec![s],
                        });
                    }
                }
                LoweredArrayItem::HoleRun { expr, span: s } => {
                    if let Some(ArrayPiece::HoleRuns { exprs, spans }) = pieces.last_mut() {
                        exprs.push(expr);
                        spans.push(s);
                    } else {
                        pieces.push(ArrayPiece::HoleRuns {
                            exprs: vec![expr],
                            spans: vec![s],
                        });
                    }
                }
                LoweredArrayItem::Spread { expr, span: s } => {
                    if let Some(ArrayPiece::Spreads { exprs, spans }) = pieces.last_mut() {
                        exprs.push(expr);
                        spans.push(s);
                    } else {
                        pieces.push(ArrayPiece::Spreads {
                            exprs: vec![expr],
                            spans: vec![s],
                        });
                    }
                }
                LoweredArrayItem::IndexedPair {
                    index,
                    value,
                    span: s,
                } => {
                    if let Some(ArrayPiece::Pairs { args, spans }) = pieces.last_mut() {
                        args.push(index);
                        args.push(value);
                        spans.push(s);
                    } else {
                        pieces.push(ArrayPiece::Pairs {
                            args: vec![index, value],
                            spans: vec![s],
                        });
                    }
                }
                LoweredArrayItem::IndexedHole { index, span: s } => {
                    if let Some(ArrayPiece::Removals { args, spans }) = pieces.last_mut() {
                        args.push(index);
                        spans.push(s);
                    } else {
                        pieces.push(ArrayPiece::Removals {
                            args: vec![index],
                            spans: vec![s],
                        });
                    }
                }
                LoweredArrayItem::IndexedOpt {
                    index,
                    value,
                    opt_span,
                    span: s,
                } => {
                    pieces.push(ArrayPiece::Opt {
                        index,
                        value,
                        opt_span,
                        span: s,
                    });
                }
            }
        }

        if pieces.iter().all(ArrayPiece::is_literal) {
            return literal_array_of_pieces(pieces, span);
        }

        enum ChainStep {
            Join {
                is_spread: bool,
                args: Vec<CoreExpr>,
                first_span: Option<Span>,
                last_span: Option<Span>,
            },
            With {
                args: Vec<CoreExpr>,
                first_span: Option<Span>,
                last_span: Option<Span>,
            },
            Without {
                args: Vec<CoreExpr>,
                first_span: Option<Span>,
                last_span: Option<Span>,
            },
            Opt {
                index: CoreExpr,
                value: CoreExpr,
                opt_span: Option<Span>,
                entry_span: Option<Span>,
            },
        }

        let mut steps: Vec<ChainStep> = Vec::with_capacity(pieces.len());
        for piece in pieces {
            match piece {
                ArrayPiece::Holes { counts, spans } => {
                    let first_span = spans.first().cloned().flatten();
                    let last_span = spans.last().cloned().flatten();
                    let piece_span = span_over_two(first_span.clone(), last_span.clone());
                    let lit = literal_array_of_pieces(
                        vec![ArrayPiece::Holes { counts, spans }],
                        piece_span,
                    );
                    steps.push(ChainStep::Join {
                        is_spread: false,
                        args: vec![lit],
                        first_span,
                        last_span,
                    });
                }
                ArrayPiece::Elements { exprs, spans } => {
                    let first_span = spans.first().cloned().flatten();
                    let last_span = spans.last().cloned().flatten();
                    let piece_span = span_over_two(first_span.clone(), last_span.clone());
                    let node = if exprs.iter().all(|e| matches!(e, CoreExpr::Literal(_))) {
                        literal_array_of_pieces(
                            vec![ArrayPiece::Elements { exprs, spans }],
                            piece_span,
                        )
                    } else {
                        call_of(
                            CoreExpr::Intrinsics,
                            FlanStringAtom::from("array"),
                            exprs,
                            piece_span,
                        )
                    };
                    steps.push(ChainStep::Join {
                        is_spread: false,
                        args: vec![node],
                        first_span,
                        last_span,
                    });
                }
                ArrayPiece::HoleRuns { exprs, spans } => {
                    let first_span = spans.first().cloned().flatten();
                    let last_span = spans.last().cloned().flatten();
                    steps.push(ChainStep::Join {
                        is_spread: false,
                        args: exprs,
                        first_span,
                        last_span,
                    });
                }
                ArrayPiece::Spreads { exprs, spans } => {
                    let first_span = spans.first().cloned().flatten();
                    let last_span = spans.last().cloned().flatten();
                    steps.push(ChainStep::Join {
                        is_spread: true,
                        args: exprs,
                        first_span,
                        last_span,
                    });
                }
                ArrayPiece::Pairs { args, spans } => {
                    let first_span = spans.first().cloned().flatten();
                    let last_span = spans.last().cloned().flatten();
                    steps.push(ChainStep::With {
                        args,
                        first_span,
                        last_span,
                    });
                }
                ArrayPiece::Removals { args, spans } => {
                    let first_span = spans.first().cloned().flatten();
                    let last_span = spans.last().cloned().flatten();
                    steps.push(ChainStep::Without {
                        args,
                        first_span,
                        last_span,
                    });
                }
                ArrayPiece::Opt {
                    index,
                    value,
                    opt_span,
                    span: entry_span,
                } => {
                    steps.push(ChainStep::Opt {
                        index,
                        value,
                        opt_span,
                        entry_span,
                    });
                }
            }
        }

        if steps.len() == 1
            && let ChainStep::Join {
                is_spread: false,
                args,
                ..
            } = &steps[0]
            && args.len() == 1
        {
            let Some(ChainStep::Join { mut args, .. }) = steps.into_iter().next() else {
                unreachable!();
            };
            let mut single = args.pop().expect("len == 1");
            single.set_span(span);
            return single;
        }

        let chain_start = match steps.first() {
            Some(
                ChainStep::Join { first_span, .. }
                | ChainStep::With { first_span, .. }
                | ChainStep::Without { first_span, .. },
            ) => first_span.clone(),
            Some(ChainStep::Opt { entry_span, .. }) => entry_span.clone(),
            None => None,
        };

        let mut chain = empty_array_lit(None);
        let mut iter = steps.into_iter().peekable();
        while let Some(step) = iter.next() {
            match step {
                ChainStep::Join {
                    mut args,
                    mut last_span,
                    ..
                } => {
                    while let Some(ChainStep::Join { .. }) = iter.peek() {
                        let Some(ChainStep::Join {
                            args: more,
                            last_span: ls,
                            ..
                        }) = iter.next()
                        else {
                            unreachable!();
                        };
                        args.extend(more);
                        last_span = ls;
                    }
                    let call_span = if iter.peek().is_none() {
                        span.clone()
                    } else {
                        span_over_two(chain_start.clone(), last_span)
                    };
                    chain = call_of(chain, FlanStringAtom::from("concat"), args, call_span);
                }
                ChainStep::With {
                    args, last_span, ..
                } => {
                    let call_span = if iter.peek().is_none() {
                        span.clone()
                    } else {
                        span_over_two(chain_start.clone(), last_span)
                    };
                    chain = call_of(chain, FlanStringAtom::from("with"), args, call_span);
                }
                ChainStep::Without {
                    args, last_span, ..
                } => {
                    let call_span = if iter.peek().is_none() {
                        span.clone()
                    } else {
                        span_over_two(chain_start.clone(), last_span)
                    };
                    chain = call_of(chain, FlanStringAtom::from("without"), args, call_span);
                }
                ChainStep::Opt {
                    index,
                    value,
                    opt_span,
                    entry_span,
                } => {
                    let call_span = if iter.peek().is_none() {
                        span.clone()
                    } else {
                        span_over_two(chain_start.clone(), entry_span.clone())
                    };
                    chain = self
                        .opt_call_of(chain, "with", index, value, opt_span, entry_span, call_span);
                }
            }
        }
        chain
    }

    /// Mirrors `LanguageValueParser.#recordNodeOf`.
    fn record_node_of(&self, entries: Vec<LoweredRecordEntry>, span: Option<Span>) -> CoreExpr {
        if entries.is_empty() {
            return empty_record_lit(span);
        }

        let mut pieces: Vec<RecordPiece> = Vec::new();
        for entry in entries {
            match entry {
                LoweredRecordEntry::Pair {
                    key,
                    value,
                    span: s,
                } => {
                    if let Some(RecordPiece::Pairs { args, spans }) = pieces.last_mut() {
                        args.push(key);
                        args.push(value);
                        spans.push(s);
                    } else {
                        pieces.push(RecordPiece::Pairs {
                            args: vec![key, value],
                            spans: vec![s],
                        });
                    }
                }
                LoweredRecordEntry::Optional {
                    key,
                    value,
                    opt_span,
                    span: s,
                } => {
                    pieces.push(RecordPiece::Opt {
                        key,
                        value,
                        opt_span,
                        span: s,
                    });
                }
                LoweredRecordEntry::Delete { key, span: s } => {
                    if let Some(RecordPiece::Removals { args, spans }) = pieces.last_mut() {
                        args.push(key);
                        spans.push(s);
                    } else {
                        pieces.push(RecordPiece::Removals {
                            args: vec![key],
                            spans: vec![s],
                        });
                    }
                }
                LoweredRecordEntry::Spread { expr, span: s } => {
                    if let Some(RecordPiece::Spreads { exprs, spans }) = pieces.last_mut() {
                        exprs.push(expr);
                        spans.push(s);
                    } else {
                        pieces.push(RecordPiece::Spreads {
                            exprs: vec![expr],
                            spans: vec![s],
                        });
                    }
                }
            }
        }

        enum RecStep {
            Join {
                is_spread: bool,
                args: Vec<CoreExpr>,
                first_span: Option<Span>,
                last_span: Option<Span>,
            },
            Without {
                args: Vec<CoreExpr>,
                first_span: Option<Span>,
                last_span: Option<Span>,
            },
        }

        let mut steps: Vec<RecStep> = Vec::with_capacity(pieces.len());
        for piece in pieces {
            match piece {
                RecordPiece::Pairs { args, spans } => {
                    let first_span = spans.first().cloned().flatten();
                    let last_span = spans.last().cloned().flatten();
                    let piece_span = span_over_two(first_span.clone(), last_span.clone());
                    let node = pairs_record_of(args, piece_span);
                    steps.push(RecStep::Join {
                        is_spread: false,
                        args: vec![node],
                        first_span,
                        last_span,
                    });
                }
                RecordPiece::Opt {
                    key,
                    value,
                    opt_span,
                    span: entry_span,
                } => {
                    let node = self.opt_call_of(
                        empty_record_lit(None),
                        "with",
                        key,
                        value,
                        opt_span,
                        entry_span.clone(),
                        entry_span.clone(),
                    );
                    steps.push(RecStep::Join {
                        is_spread: false,
                        args: vec![node],
                        first_span: entry_span.clone(),
                        last_span: entry_span,
                    });
                }
                RecordPiece::Spreads { exprs, spans } => {
                    let first_span = spans.first().cloned().flatten();
                    let last_span = spans.last().cloned().flatten();
                    steps.push(RecStep::Join {
                        is_spread: true,
                        args: exprs,
                        first_span,
                        last_span,
                    });
                }
                RecordPiece::Removals { args, spans } => {
                    let first_span = spans.first().cloned().flatten();
                    let last_span = spans.last().cloned().flatten();
                    steps.push(RecStep::Without {
                        args,
                        first_span,
                        last_span,
                    });
                }
            }
        }

        if steps.len() == 1
            && let RecStep::Join {
                is_spread: false,
                args,
                ..
            } = &steps[0]
            && args.len() == 1
        {
            let Some(RecStep::Join { mut args, .. }) = steps.into_iter().next() else {
                unreachable!();
            };
            let mut single = args.pop().expect("len == 1");
            single.set_span(span);
            return single;
        }

        let chain_start = match steps.first() {
            Some(RecStep::Join { first_span, .. } | RecStep::Without { first_span, .. }) => {
                first_span.clone()
            }
            None => None,
        };

        let mut chain = empty_record_lit(None);
        let mut iter = steps.into_iter().peekable();
        while let Some(step) = iter.next() {
            match step {
                RecStep::Join {
                    mut args,
                    mut last_span,
                    ..
                } => {
                    while let Some(RecStep::Join { .. }) = iter.peek() {
                        let Some(RecStep::Join {
                            args: more,
                            last_span: ls,
                            ..
                        }) = iter.next()
                        else {
                            unreachable!();
                        };
                        args.extend(more);
                        last_span = ls;
                    }
                    let call_span = if iter.peek().is_none() {
                        span.clone()
                    } else {
                        span_over_two(chain_start.clone(), last_span)
                    };
                    chain = call_of(chain, FlanStringAtom::from("overlay"), args, call_span);
                }
                RecStep::Without {
                    args, last_span, ..
                } => {
                    let call_span = if iter.peek().is_none() {
                        span.clone()
                    } else {
                        span_over_two(chain_start.clone(), last_span)
                    };
                    chain = call_of(chain, FlanStringAtom::from("without"), args, call_span);
                }
            }
        }
        chain
    }
}

// ---------------------------------------------------------------------------
// Block partitioning (iterative, mirrors `LanguageParser#blockOf`)
// ---------------------------------------------------------------------------

/// Partitions `statements` into nested `CoreBlock`s matching
/// `LanguageParser#blockOf`, iteratively from inside out so arbitrarily many
/// interleaved declarations and statements cannot overflow the stack.
fn block_of(
    statements: Vec<LoweredStmt>,
    result: Option<CoreExpr>,
    span: Option<Span>,
    breaker_name: Option<FlanStringAtom>,
    result_opt: bool,
) -> CoreBlock {
    block_of_with_depth(statements, result, span, breaker_name, result_opt).0
}

/// Like [`block_of`], also returning the number of synthesized blocks along
/// the resulting block spine (`chunks.len() + 1`).
fn block_of_with_depth(
    statements: Vec<LoweredStmt>,
    result: Option<CoreExpr>,
    span: Option<Span>,
    breaker_name: Option<FlanStringAtom>,
    result_opt: bool,
) -> (CoreBlock, usize) {
    struct Chunk {
        vars: Vec<CoreVarDef>,
        funcs: Vec<CoreBlockDef>,
        body: Vec<CoreBlockStmt>,
        span: Option<Span>,
    }

    let mut chunks: Vec<Chunk> = Vec::new();
    let mut vars: Vec<CoreVarDef> = Vec::new();
    let mut funcs: Vec<CoreBlockDef> = Vec::new();
    let mut body: Vec<CoreBlockStmt> = Vec::new();
    let mut cur_span = span.clone();

    for st in statements {
        let is_var = matches!(st, LoweredStmt::VarDef(_));
        let is_func = matches!(st, LoweredStmt::Func(_));

        if (is_var && (!funcs.is_empty() || !body.is_empty())) || (is_func && !body.is_empty()) {
            let next_span = rest_span_of(stmt_span(&st), &span);
            chunks.push(Chunk {
                vars,
                funcs,
                body,
                span: cur_span,
            });
            vars = Vec::new();
            funcs = Vec::new();
            body = Vec::new();
            cur_span = next_span;
        }

        match st {
            LoweredStmt::VarDef(v) => vars.push(v),
            LoweredStmt::Func(f) => funcs.push(f),
            LoweredStmt::VarSet(vs) => body.push(CoreBlockStmt::VarSet(Box::new(vs))),
            LoweredStmt::Expr(e) => body.push(CoreBlockStmt::Expr(Box::new(e))),
        }
    }

    let depth = chunks.len() + 1;
    let has_result = result.is_some();
    let mut inner = CoreBlock {
        vars,
        funcs,
        statements: body,
        result: result.map(Box::new),
        result_opt: result_opt && has_result,
        breaker_name: if chunks.is_empty() {
            breaker_name.clone()
        } else {
            None
        },
        span: cur_span,
    };

    while let Some(mut outer) = chunks.pop() {
        let outer_breaker = if chunks.is_empty() {
            breaker_name.clone()
        } else {
            None
        };
        if has_result {
            inner = CoreBlock {
                vars: outer.vars,
                funcs: outer.funcs,
                statements: outer.body,
                result: Some(Box::new(CoreExpr::Block(Box::new(inner)))),
                result_opt,
                breaker_name: outer_breaker,
                span: outer.span,
            };
        } else {
            outer
                .body
                .push(CoreBlockStmt::Expr(Box::new(CoreExpr::Block(Box::new(
                    inner,
                )))));
            inner = CoreBlock {
                vars: outer.vars,
                funcs: outer.funcs,
                statements: outer.body,
                result: None,
                result_opt: false,
                breaker_name: outer_breaker,
                span: outer.span,
            };
        }
    }

    (inner, depth)
}

// ---------------------------------------------------------------------------
// Supporting types & small helpers
// ---------------------------------------------------------------------------

enum LoweredCallArg {
    Positional { expr: CoreExpr, span: Option<Span> },
    OptionalPositional { expr: CoreExpr, span: Option<Span> },
    Spread { expr: CoreExpr, span: Option<Span> },
    Keyword(LoweredKwArg),
}

enum LoweredPosArg {
    Positional { expr: CoreExpr, span: Option<Span> },
    Optional { expr: CoreExpr, span: Option<Span> },
    Spread { expr: CoreExpr, span: Option<Span> },
}

enum LoweredKwArg {
    Static {
        key: FlanStringAtom,
        key_span: Option<Span>,
        value: CoreExpr,
        value_span: Option<Span>,
        optional: bool,
        span: Option<Span>,
    },
    Computed {
        key_expr: CoreExpr,
        #[allow(dead_code)]
        key_span: Option<Span>,
        value: CoreExpr,
        value_span: Option<Span>,
        optional: bool,
        span: Option<Span>,
    },
    Spread {
        expr: CoreExpr,
        span: Option<Span>,
    },
}

enum LoweredArrayItem {
    Element {
        expr: CoreExpr,
        span: Option<Span>,
    },
    LitHoles {
        count: usize,
        span: Option<Span>,
    },
    HoleRun {
        expr: CoreExpr,
        span: Option<Span>,
    },
    Spread {
        expr: CoreExpr,
        span: Option<Span>,
    },
    IndexedPair {
        index: CoreExpr,
        value: CoreExpr,
        span: Option<Span>,
    },
    IndexedOpt {
        index: CoreExpr,
        value: CoreExpr,
        opt_span: Option<Span>,
        span: Option<Span>,
    },
    IndexedHole {
        index: CoreExpr,
        span: Option<Span>,
    },
}

enum ArrayPiece {
    Holes {
        counts: Vec<usize>,
        spans: Vec<Option<Span>>,
    },
    Elements {
        exprs: Vec<CoreExpr>,
        spans: Vec<Option<Span>>,
    },
    HoleRuns {
        exprs: Vec<CoreExpr>,
        spans: Vec<Option<Span>>,
    },
    Spreads {
        exprs: Vec<CoreExpr>,
        spans: Vec<Option<Span>>,
    },
    Pairs {
        args: Vec<CoreExpr>,
        spans: Vec<Option<Span>>,
    },
    Removals {
        args: Vec<CoreExpr>,
        spans: Vec<Option<Span>>,
    },
    Opt {
        index: CoreExpr,
        value: CoreExpr,
        opt_span: Option<Span>,
        span: Option<Span>,
    },
}

impl ArrayPiece {
    fn is_literal(&self) -> bool {
        match self {
            Self::Holes { .. } => true,
            Self::Elements { exprs, .. } => exprs.iter().all(|e| matches!(e, CoreExpr::Literal(_))),
            _ => false,
        }
    }
}

enum LoweredRecordEntry {
    Pair {
        key: CoreExpr,
        value: CoreExpr,
        span: Option<Span>,
    },
    Optional {
        key: CoreExpr,
        value: CoreExpr,
        opt_span: Option<Span>,
        span: Option<Span>,
    },
    Delete {
        key: CoreExpr,
        span: Option<Span>,
    },
    Spread {
        expr: CoreExpr,
        span: Option<Span>,
    },
}

enum RecordPiece {
    Pairs {
        args: Vec<CoreExpr>,
        spans: Vec<Option<Span>>,
    },
    Opt {
        key: CoreExpr,
        value: CoreExpr,
        opt_span: Option<Span>,
        span: Option<Span>,
    },
    Removals {
        args: Vec<CoreExpr>,
        spans: Vec<Option<Span>>,
    },
    Spreads {
        exprs: Vec<CoreExpr>,
        spans: Vec<Option<Span>>,
    },
}

#[derive(Clone, Copy)]
enum SpreadKind {
    Array,
    Record,
}

fn spread_of(expr: CoreExpr, kind: SpreadKind, span: Option<Span>) -> CoreExpr {
    let already = match (&expr, kind) {
        (CoreExpr::Literal(lit), SpreadKind::Array) => matches!(lit.value, Value::Array(_)),
        (CoreExpr::Literal(lit), SpreadKind::Record) => matches!(lit.value, Value::Record(_)),
        _ => false,
    };
    if already {
        return expr;
    }
    let class_getter = match kind {
        SpreadKind::Array => "get Array",
        SpreadKind::Record => "get Record",
    };
    let call_span = expr.span().cloned().or(span);
    conversion_of(expr, class_getter, call_span)
}

/// Returns the expression which converts the value of another expression to a built-in class, as
/// `as` does. It gets the class from the intrinsics object by `class_getter`, so a variable of the
/// program with the class's name doesn't change what it means.
fn conversion_of(expr: CoreExpr, class_getter: &str, span: Option<Span>) -> CoreExpr {
    let target = call_of(
        CoreExpr::Intrinsics,
        FlanStringAtom::from(class_getter),
        Vec::new(),
        None,
    );
    call_of(
        CoreExpr::Intrinsics,
        FlanStringAtom::from("infix as"),
        vec![expr, target],
        span,
    )
}

fn literal_array_of_pieces(pieces: Vec<ArrayPiece>, span: Option<Span>) -> CoreExpr {
    let mut builder = FabricArrayBuilder::new();
    for piece in pieces {
        match piece {
            ArrayPiece::Holes { counts, .. } => {
                for n in counts {
                    builder.push_holes(n as u64).expect("parsed array fits");
                }
            }
            ArrayPiece::Elements { exprs, .. } => {
                for e in exprs {
                    let val = e.into_literal_value().expect("checked all literals");
                    builder.push_value(val).expect("parsed array fits");
                }
            }
            _ => unreachable!("checked all literal pieces"),
        }
    }
    CoreExpr::literal(Value::Array(builder.build()), span)
}

fn pairs_record_of(pairs: Vec<CoreExpr>, span: Option<Span>) -> CoreExpr {
    let all_lit = pairs.as_chunks::<2>().0.iter().all(|pair| {
        matches!(
            (&pair[0], &pair[1]),
            (CoreExpr::Literal(k), CoreExpr::Literal(_)) if matches!(k.value, Value::Symbol(_))
        )
    });
    if all_lit {
        let mut map = BTreeMap::new();
        let mut iter = pairs.into_iter();
        while let (Some(k), Some(v)) = (iter.next(), iter.next()) {
            let Value::Symbol(sym) = k.into_literal_value().expect("checked literal") else {
                unreachable!();
            };
            let val = v.into_literal_value().expect("checked literal");
            map.insert(sym.into_atom(), val);
        }
        let rec = FabricRecord::from_map(map).expect("keys already validated");
        CoreExpr::literal(Value::Record(rec), span)
    } else {
        call_of(
            CoreExpr::Intrinsics,
            FlanStringAtom::from("record"),
            pairs,
            span,
        )
    }
}

fn collect_call_args(args: &[CallArg]) -> (Vec<CallArgMeta>, Vec<&Expr>) {
    let mut meta = Vec::with_capacity(args.len());
    let mut exprs = Vec::new();
    for arg in args {
        match arg {
            CallArg::Positional { expr, span } => {
                meta.push(CallArgMeta::Positional {
                    span: opt_span(span),
                });
                exprs.push(expr.as_ref());
            }
            CallArg::OptionalPositional { expr, span } => {
                meta.push(CallArgMeta::OptionalPositional {
                    span: opt_span(span),
                });
                exprs.push(expr.as_ref());
            }
            CallArg::Spread { expr, span } => {
                meta.push(CallArgMeta::Spread {
                    span: opt_span(span),
                });
                exprs.push(expr.as_ref());
            }
            CallArg::Keyword(kw) => {
                let key_span = opt_span(&kw.key_span);
                let kw_span = opt_span(&kw.span);
                let (val_expr, val_span, optional) = match &kw.value {
                    KeywordArgValue::Expr(e) => (e.as_ref(), opt_span(e.span()), false),
                    KeywordArgValue::Optional { expr: e, span: s } => {
                        (e.as_ref(), opt_span(s), true)
                    }
                };
                match &kw.key {
                    RecordKey::Static(k) => {
                        meta.push(CallArgMeta::StaticKeyword {
                            key: k.clone(),
                            key_span,
                            value_span: val_span,
                            optional,
                            span: kw_span,
                        });
                        exprs.push(val_expr);
                    }
                    RecordKey::Computed(ke) => {
                        meta.push(CallArgMeta::ComputedKeyword {
                            key_span,
                            value_span: val_span,
                            optional,
                            span: kw_span,
                        });
                        exprs.push(ke.as_ref());
                        exprs.push(val_expr);
                    }
                }
            }
            CallArg::KeywordSpread { expr, span } => {
                meta.push(CallArgMeta::KeywordSpread {
                    span: opt_span(span),
                });
                exprs.push(expr.as_ref());
            }
        }
    }
    (meta, exprs)
}

fn is_static_shape(args: &[LoweredCallArg]) -> bool {
    args.iter().all(|arg| {
        matches!(
            arg,
            LoweredCallArg::Positional { .. }
                | LoweredCallArg::Keyword(LoweredKwArg::Static {
                    optional: false,
                    ..
                })
        )
    })
}

fn extract_static_args(
    args: Vec<LoweredCallArg>,
) -> (Vec<CoreExpr>, Vec<(FlanStringAtom, CoreExpr)>) {
    let mut pos = Vec::new();
    let mut kws: Vec<(FlanStringAtom, CoreExpr)> = Vec::new();
    for arg in args {
        match arg {
            LoweredCallArg::Positional { expr, .. } => pos.push(expr),
            LoweredCallArg::Keyword(LoweredKwArg::Static { key, value, .. }) => {
                kws.push((key, value));
            }
            _ => unreachable!("checked is_static_shape"),
        }
    }
    (pos, kws)
}

fn split_pos_and_kw(args: Vec<LoweredCallArg>) -> (Vec<LoweredPosArg>, Vec<LoweredKwArg>) {
    let mut pos = Vec::new();
    let mut kws = Vec::new();
    for arg in args {
        match arg {
            LoweredCallArg::Positional { expr, span } => {
                pos.push(LoweredPosArg::Positional { expr, span });
            }
            LoweredCallArg::OptionalPositional { expr, span } => {
                pos.push(LoweredPosArg::Optional { expr, span });
            }
            LoweredCallArg::Spread { expr, span } => {
                pos.push(LoweredPosArg::Spread { expr, span });
            }
            LoweredCallArg::Keyword(kw) => kws.push(kw),
        }
    }
    (pos, kws)
}

fn lower_guard_ref(g: &GuardRef) -> CoreVarRef {
    CoreVarRef {
        name: g.name.clone(),
        span: opt_span(&g.span),
    }
}

fn lower_result_guard(rg: &ResultGuard) -> CoreResultGuard {
    match rg {
        ResultGuard::Guard(g) => CoreResultGuard::VarRef(lower_guard_ref(g)),
        ResultGuard::Optional { guard, span } => {
            CoreResultGuard::OptionalGuard(CoreOptionalGuard {
                guard: lower_guard_ref(guard),
                span: opt_span(span),
            })
        }
        ResultGuard::Void(span) => CoreResultGuard::VoidGuard(CoreVoidGuard {
            span: opt_span(span),
        }),
    }
}

fn lower_check_guard(cg: &CheckGuard) -> CoreCheckGuard {
    let guard = lower_guard_ref(&cg.guard);
    match &cg.opt_span {
        None => CoreCheckGuard::VarRef(guard),
        Some(span) => CoreCheckGuard::OptionalGuard(CoreOptionalGuard {
            guard,
            span: opt_span(span),
        }),
    }
}

fn lower_param(p: &ParamDecl) -> CoreArg {
    let (kind, key) = match &p.kind {
        ParamKind::Required => (CoreArgKind::Required, None),
        ParamKind::Optional => (CoreArgKind::Opt, None),
        ParamKind::Rest => (CoreArgKind::Rest, None),
        ParamKind::Keyword { key } => (CoreArgKind::Keyword, Some(key.clone())),
        ParamKind::OptionalKeyword { key } => (CoreArgKind::OptKeyword, Some(key.clone())),
        ParamKind::KeywordRest => (CoreArgKind::KeywordRest, None),
    };
    CoreArg {
        name: p.name.clone(),
        kind,
        key,
        guard: p.guard.as_ref().map(lower_guard_ref),
        doc: p.doc.clone(),
        unused: p.unused,
        span: opt_span(&p.span),
    }
}

fn lower_class_var(v: &ClassVarDecl) -> CoreClassVar {
    CoreClassVar {
        name: v.name.clone(),
        opt: v.optional,
        mutable: v.mutable,
        guard: v.guard.as_ref().map(lower_guard_ref),
        doc: v.doc.clone(),
        unused: v.unused,
        member_class: v.member_class,
        span: opt_span(&v.span),
    }
}

fn bool_lit(b: bool) -> CoreExpr {
    CoreExpr::literal(Value::Boolean(b), None)
}

fn sym_lit(name: FlanStringAtom, span: Option<Span>) -> CoreExpr {
    let sym = FabricSymbol::new(name).expect("parsed symbol within MAX_SYMBOL_LENGTH");
    CoreExpr::literal(Value::Symbol(sym), span)
}

fn empty_array_lit(span: Option<Span>) -> CoreExpr {
    CoreExpr::literal(Value::Array(FabricArrayBuilder::new().build()), span)
}

fn empty_record_lit(span: Option<Span>) -> CoreExpr {
    CoreExpr::literal(Value::Record(FabricRecord::empty()), span)
}

fn call_of(
    target: CoreExpr,
    name: FlanStringAtom,
    args: Vec<CoreExpr>,
    span: Option<Span>,
) -> CoreExpr {
    CoreExpr::call_of(target, name, args, Vec::new(), span)
}

fn call_apply_of(
    target: CoreExpr,
    name: FlanStringAtom,
    args_expr: CoreExpr,
    span: Option<Span>,
    keywords_expr: Option<CoreExpr>,
) -> CoreExpr {
    let mut parts = vec![sym_lit(name, None), args_expr];
    if let Some(kw) = keywords_expr {
        parts.push(kw);
    }
    CoreExpr::Call(Box::new(CoreCall {
        target: Box::new(target),
        message: Box::new(call_of(
            CoreExpr::Intrinsics,
            FlanStringAtom::from("message"),
            parts,
            None,
        )),
        span,
    }))
}

fn pop_tail<T>(vec: &mut Vec<T>, count: usize) -> Vec<T> {
    let start = vec.len() - count;
    vec.split_off(start)
}

fn span_over_two(first: Option<Span>, last: Option<Span>) -> Option<Span> {
    let (Some(f), Some(l)) = (first, last) else {
        return None;
    };
    let (Some(fs), Some(ls), Some(ll)) = (f.start, l.start, l.length) else {
        return None;
    };
    Some(Span {
        path: None,
        start: Some(fs),
        length: Some((ls + ll).saturating_sub(fs)),
    })
}

fn span_covering_opts(spans: &[Option<Span>]) -> Option<Span> {
    if spans.is_empty() {
        return None;
    }
    span_over_two(
        spans.first().cloned().flatten(),
        spans.last().cloned().flatten(),
    )
}

fn rest_span_of(first: Option<Span>, outer: &Option<Span>) -> Option<Span> {
    let (Some(f), Some(o)) = (first, outer) else {
        return None;
    };
    let (Some(fs), Some(os), Some(ol)) = (f.start, o.start, o.length) else {
        return None;
    };
    Some(Span {
        path: None,
        start: Some(fs),
        length: Some((os + ol).saturating_sub(fs)),
    })
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::thread;

    use flan_ast::core_ast::{CoreExpr, core_program_to_value};
    use flan_fval1::SyntaxLocation;
    use flan_util::FlanStringAtom;

    use super::*;
    use crate::{
        CoreCheckOptions, ParseError, ParseMode, ParseOptions, check_core_syntax, parse_imports,
        parse_program_with_options,
    };

    fn parse_and_lower(
        src: &str,
        mode: ParseMode,
        keep_docs: bool,
        extra_prelude: &[ImportDecl],
        top_level: Option<Option<&FlanStringAtom>>,
    ) -> Result<CoreProgram, ParseError> {
        let prelude_scope = prelude_scope_bindings(extra_prelude);
        let empty = HashMap::new();
        let bound_inside = top_level.flatten().cloned();
        let opts = ParseOptions {
            keep_docs,
            origin: Default::default(),
            bound_inside,
        };
        let prog = parse_program_with_options(
            src,
            Some(&"test.flan".into()),
            mode,
            &prelude_scope,
            &empty,
            opts,
        )?;
        let core = lower_program(&prog, extra_prelude, top_level);
        check_core_syntax(
            &core,
            src,
            Some(&"test.flan".into()),
            CoreCheckOptions::default(),
            &[],
        )?;
        Ok(core)
    }

    #[test]
    fn deep_nesting_on_1mib_stack() {
        let handle = thread::Builder::new()
            .name("deep-lower-1mib".to_string())
            .stack_size(1024 * 1024)
            .spawn(|| {
                let cases: Vec<(String, ParseMode)> = vec![
                    (
                        format!("{}1{}", "(".repeat(2000), ")".repeat(2000)),
                        ParseMode::Eval,
                    ),
                    (
                        (0..2000).map(|_| "1").collect::<Vec<_>>().join(" + "),
                        ParseMode::Eval,
                    ),
                    (
                        format!("{}1{}", "{ => ".repeat(1000), "}".repeat(1000)),
                        ParseMode::Eval,
                    ),
                    (format!("{}1", "fn () => ".repeat(500)), ParseMode::Eval),
                    (
                        format!(
                            "{} else {{ => 0 }}",
                            (0..500)
                                .map(|_| "if (a) { => 1 }")
                                .collect::<Vec<_>>()
                                .join(" else ")
                        ),
                        ParseMode::Eval,
                    ),
                    (
                        format!("{}1{}", "f(".repeat(500), ")".repeat(500)),
                        ParseMode::Eval,
                    ),
                    (
                        format!(
                            "{}unused const x = 1{}",
                            (0..200)
                                .map(|i| format!("unused class C{i} {{ "))
                                .collect::<String>(),
                            " }".repeat(200)
                        ),
                        ParseMode::Program,
                    ),
                ];

                for (src, mode) in cases {
                    let core = parse_and_lower(&src, mode, false, &[], None)
                        .expect("deep valid program parses and lowers");
                    let val =
                        core_program_to_value(&core).expect("deep CoreProgram serializes to Value");
                    drop(val);
                    drop(core);
                }
            })
            .expect("spawn 1 MiB stack thread");

        handle.join().expect("deep nesting must not stack-overflow");
    }

    #[test]
    fn top_level_form_with_and_without_item_name() {
        let it = FlanStringAtom::from("it");
        let core_with = parse_and_lower(
            "const a = it + 1; a",
            ParseMode::TopLevel,
            false,
            &[],
            Some(Some(&it)),
        )
        .expect("topLevel with itemName lowers");
        let CoreExpr::Function(f) = &*core_with.body else {
            panic!("expected topLevel body to be Function");
        };
        assert_eq!(f.args.len(), 2);
        assert_eq!(
            f.args[0].name.as_ref().and_then(|s| s.as_ascii()),
            Some("emit result")
        );
        assert_eq!(
            f.args[1].name.as_ref().and_then(|s| s.as_ascii()),
            Some("it")
        );

        let core_without = parse_and_lower("1; 2", ParseMode::TopLevel, false, &[], Some(None))
            .expect("topLevel without itemName lowers");
        let CoreExpr::Function(f2) = &*core_without.body else {
            panic!("expected topLevel body to be Function");
        };
        assert_eq!(f2.args.len(), 1);
        assert_eq!(
            f2.args[0].name.as_ref().and_then(|s| s.as_ascii()),
            Some("emit result")
        );

        // `=>` is forbidden at top level of `@topLevel`.
        let err = parse_and_lower("=> 1", ParseMode::TopLevel, false, &[], Some(None))
            .expect_err("topLevel forbids top-level =>");
        assert!(matches!(err, ParseError::Syntax(s) if s.message.contains("Cannot use a `=>`")));

        // Importing `itemName` or naming a `block` after `itemName` collides
        // with `bound_inside`.
        for src in [
            "import { it } from foo:bar; it",
            "import it from foo:bar; it.x",
            "block it { => 1 }",
            "fn f() => block it { => 1 }; f()",
        ] {
            let err = parse_and_lower(src, ParseMode::TopLevel, false, &[], Some(Some(&it)))
                .expect_err(&format!("topLevel forbids colliding with itemName: {src}"));
            assert!(matches!(err, ParseError::Syntax(_)), "got: {err}");
        }

        // Declaring `itemName` with `let`, `const`, `fn`, or `class` shadows the
        // item parameter in an inner scope, and an unused declaration is still an error.
        for src in [
            "let it = 2; it",
            "const it = 2; it",
            "fn it() => 2; it()",
            "class it {}; it",
        ] {
            assert!(
                parse_and_lower(src, ParseMode::TopLevel, false, &[], Some(Some(&it))).is_ok(),
                "expected `{src}` to shadow itemName cleanly"
            );
        }
        let unused_err = parse_and_lower(
            "let it = 2; 3",
            ParseMode::TopLevel,
            false,
            &[],
            Some(Some(&it)),
        )
        .expect_err("unused shadowing declaration is still an error");
        assert!(
            unused_err.to_string().contains("Unused variable `it`"),
            "got: {unused_err}"
        );

        // Doc comment directly before `?` in `@topLevel` parses `?` as expression start.
        let doc_q_err = parse_and_lower(
            "---\nhello\n---?\na id(fn) => a",
            ParseMode::TopLevel,
            false,
            &[],
            Some(None),
        )
        .expect_err("doc comment followed by `?` in topLevel");
        assert_eq!(
            doc_q_err.to_string(),
            "test.flan:3:4: Unexpected token `?`; expected an expression."
        );
    }

    #[test]
    fn parser_edge_cases_from_differential_testing() {
        // The line break after a superclass ends it, though a closing delimiter
        // comes before the line break.
        let err = parse_and_lower(
            "class B extends {}\nclass C {}",
            ParseMode::Program,
            false,
            &[],
            None,
        )
        .expect_err("missing class body brace");
        assert_eq!(err.to_string(), "test.flan:1:19: Expected `{`.");

        // `class(1)` in `extends` position is parsed as a class-side reference
        // outside a class body, while a bare `class` literal is rejected as an
        // unparenthesized operand.
        let err = parse_and_lower(
            "class P extends class(1) {}",
            ParseMode::Program,
            false,
            &[],
            None,
        )
        .expect_err("class-side ref in extends");
        assert_eq!(
            err.to_string(),
            "test.flan:1:17: Cannot use `class.<name>` outside a class's body."
        );
        let err = parse_and_lower(
            "class P extends class {} {}",
            ParseMode::Program,
            false,
            &[],
            None,
        )
        .expect_err("bare class in extends");
        assert_eq!(
            err.to_string(),
            "test.flan:1:17: Cannot use a `class` as an operand without parentheses."
        );

        // A negative literal on the line after an import stays a signed literal,
        // not unary `-` applied to a positive literal.
        let core = parse_and_lower(
            "import { fval1 } from core:dataFormats\n-1\nfval1",
            ParseMode::Program,
            false,
            &[],
            None,
        )
        .expect("import followed by negative literal");
        let CoreExpr::Block(b) = &*core.body else {
            panic!("expected block");
        };
        let flan_ast::core_ast::CoreBlockStmt::Expr(stmt_expr) = &b.statements[0] else {
            panic!("expected expression statement");
        };
        assert!(matches!(
            &**stmt_expr,
            CoreExpr::Literal(lit)
                if matches!(
                    &lit.value,
                    flan_data_model::Value::Int(n) if *n == flan_data_model::FabricInt::from(-1)
                )
        ));

        // Multi-piece array with a continued literal covers the full expression span.
        let core = parse_and_lower("[10, hole, 30?][1]", ParseMode::Eval, false, &[], None)
            .expect("multi-piece array with continued element");
        let CoreExpr::Call(index_call) = &*core.body else {
            panic!("expected index call");
        };
        let CoreExpr::Call(concat_call) = &*index_call.target else {
            panic!("expected concat call");
        };
        let CoreExpr::Message(concat_msg) = &*concat_call.message else {
            panic!("expected concat message");
        };
        let CoreExpr::Call(piece_call) = &concat_msg.args[2] else {
            panic!("expected intrinsics.array piece call");
        };
        assert_eq!(
            piece_call.span.as_ref().map(|s| (s.start, s.length)),
            Some((Some(11), Some(3)))
        );
    }

    #[test]
    fn parse_imports_rejects_non_import_with_path_only_location() {
        let univ = prelude_scope_bindings(&[]);
        let imports = parse_imports(
            "import { json } from core:dataFormats\n",
            Some(&"(prelude)".into()),
            &univ,
        )
        .expect("valid import prelude parses");
        assert_eq!(imports.len(), 1);
        assert_eq!(imports[0].span.path, Some("(prelude)".into()));
        assert_eq!(imports[0].span.start, Some(0));
        assert_eq!(imports[0].span.length, Some(37));

        let no_path = parse_imports("import { json } from core:dataFormats\n", None, &univ)
            .expect("pathless import prelude parses");
        assert_eq!(no_path.len(), 1);
        assert_eq!(no_path[0].span.path, None);
        assert_eq!(no_path[0].span.start, Some(0));
        assert_eq!(no_path[0].span.length, Some(37));

        let prelude = parse_imports(
            "import { json } from core:dataFormats; import tty from core:tty",
            Some(&"p".into()),
            &univ,
        )
        .expect("prelude parses");
        let prog = parse_and_lower(
            "import { fval1 } from core:dataFormats; [fval1, json, tty.modeOf]",
            ParseMode::Eval,
            false,
            &prelude,
            None,
        )
        .expect("program with prelude parses");
        let imp_spans: Vec<_> = prog
            .imports
            .iter()
            .map(|i| i.span.as_ref().map(|s| (s.path.clone(), s.start, s.length)))
            .collect();
        assert_eq!(
            imp_spans,
            vec![
                Some((Some("p".into()), Some(0), Some(37))),
                Some((Some("p".into()), Some(39), Some(24))),
                Some((None, Some(0), Some(38))),
            ]
        );

        let err = parse_imports("const x = 1", Some(&"(prelude)".into()), &univ)
            .expect_err("non-import in prelude rejected");
        match err {
            ParseError::Syntax(syn) => {
                assert_eq!(syn.message, "A prelude has import statements only.");
                assert_eq!(
                    syn.location,
                    SyntaxLocation {
                        path: Some("(prelude)".into()),
                        line: Some(1),
                        column: Some(1),
                    }
                );
            }
            other => panic!("expected Syntax error, got {other:?}"),
        }

        // A `let` with no value must end at the end of its statement.
        for (src, expected) in [
            (
                "let ?x 1",
                "test.flan:1:8: Unexpected token `1`; expected end of statement.",
            ),
            (
                "{ let ?x 1 }",
                "test.flan:1:10: Unexpected token `1`; expected end of statement or `}`.",
            ),
            ("let ?x \"", "test.flan:1:9: Unterminated string."),
        ] {
            let err = parse_and_lower(src, ParseMode::Program, false, &[], None)
                .expect_err("expected error for let without value");
            assert_eq!(err.to_string(), expected, "source: {src}");
        }
    }

    #[test]
    fn doc_comments_preserved_only_when_keep_docs_true() {
        let src = "\
---
File doc.
---

---
Const doc.
---
unused const X = 1

---
Func doc.

* args:
  * a: Arg doc.
* returns: Return doc.
---
unused fn f(a) => a
";
        let with_docs = parse_and_lower(src, ParseMode::Program, true, &[], None).unwrap();
        assert_eq!(
            with_docs.doc.as_ref().and_then(|s| s.as_ascii()),
            Some("File doc.\n")
        );
        let CoreExpr::Block(b) = &*with_docs.body else {
            panic!("expected Block");
        };
        assert_eq!(
            b.vars[0].doc.as_ref().and_then(|s| s.as_ascii()),
            Some("Const doc.\n")
        );
        let CoreBlockDef::Function(f) = &b.funcs[0] else {
            panic!("expected Function");
        };
        assert_eq!(
            f.doc.as_ref().and_then(|s| s.as_ascii()),
            Some("Func doc.\n")
        );
        assert_eq!(
            f.args[0].doc.as_ref().and_then(|s| s.as_ascii()),
            Some("Arg doc.\n")
        );
        assert_eq!(
            f.result_doc.as_ref().and_then(|s| s.as_ascii()),
            Some("Return doc.\n")
        );

        let without_docs = parse_and_lower(src, ParseMode::Program, false, &[], None).unwrap();
        assert!(without_docs.doc.is_none());
        let CoreExpr::Block(b2) = &*without_docs.body else {
            panic!("expected Block");
        };
        assert!(b2.vars[0].doc.is_none());
        let CoreBlockDef::Function(f2) = &b2.funcs[0] else {
            panic!("expected Function");
        };
        assert!(f2.doc.is_none());
        assert!(f2.args[0].doc.is_none());
        assert!(f2.result_doc.is_none());
    }

    #[test]
    fn class_expressions_side_ref_forms_and_sequential_shadowing() {
        // Class expression restores outer line mode inside delimiters.
        assert!(
            parse_and_lower(
                "const cs = [\n  class {\n    public m() => 1\n  }\n]\n=> cs",
                ParseMode::Program,
                false,
                &[],
                None,
            )
            .is_ok()
        );

        // `class(*...)` works as a statement and as an operand of operators,
        // and `C.n` before `const C = ...` stays a valid static reference.
        let src = r#"
class C {
  static const n = 1
  static public one() => 1
  static fn two() => 2
  public useAll() {
    class(*#.one())
    const s = 0 + class(*#.one()) + -class(*#.two())
    const before = C.n + C.two()
    const C = { n: 2 }
    => [s, before, C[@n]]
  }
}
=> new C().useAll()
"#;
        let prog = parse_and_lower(src, ParseMode::Program, false, &[], None)
            .expect("class forms parse and lower");
        check_core_syntax(
            &prog,
            src,
            Some(&"test".into()),
            CoreCheckOptions::default(),
            &[],
        )
        .expect("class forms pass static checks");
    }

    #[test]
    fn top_level_exit_used_then_declared_nests_block() {
        for (src, expected_inside) in [
            (
                "const f = exit; const exit = 3; [f, exit]",
                vec!["f", "exit"],
            ),
            (
                "const f = exit; fn exit() => 1; [f, exit()]",
                vec!["f", "exit"],
            ),
            (
                "const f = exit; class exit { }; [f, exit]",
                vec!["f", "exit"],
            ),
        ] {
            let prog = parse_and_lower(src, ParseMode::TopLevel, false, &[], Some(None))
                .expect("top-level program parses");
            let CoreExpr::Function(f) = &*prog.body else {
                panic!("expected top-level Function for {src}");
            };
            let CoreExpr::Block(outer) = &*f.expr else {
                panic!("expected outer Block for {src}");
            };
            let outer_vars: Vec<_> = outer
                .vars
                .iter()
                .map(|v| v.name.as_ascii().unwrap())
                .collect();
            assert_eq!(outer_vars, vec!["exit"], "outer vars for {src}");
            assert_eq!(outer.statements.len(), 1, "outer statements for {src}");
            let CoreBlockStmt::Expr(inner_expr) = &outer.statements[0] else {
                panic!("expected nested inner expr stmt for {src}");
            };
            let CoreExpr::Block(inner) = &**inner_expr else {
                panic!("expected nested inner Block for {src}");
            };
            let mut inside_names: Vec<_> = inner
                .vars
                .iter()
                .map(|v| v.name.as_ascii().unwrap())
                .collect();
            inside_names.extend(inner.funcs.iter().filter_map(|d| d.name()?.as_ascii()));
            assert_eq!(inside_names, expected_inside, "inside names for {src}");
            assert_eq!(inner.span, outer.span, "inner/outer span match for {src}");
        }
    }
}
