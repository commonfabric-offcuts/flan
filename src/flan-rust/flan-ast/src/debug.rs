//! Iterative `Debug` formatting for recursive AST types.

use std::fmt;

use flan_data_model::Value;
use flan_util::{FlanStringAtom, Span};

use crate::{
    ArrayIndexedEntry, ArrayIndexedValue, ArrayItem, AssignStmt, BinaryOp, BlockResult, CallArg,
    CatchBinding, CheckGuard, ClassDef, ClassVarDecl, CompoundOp, ConstDecl, Expr, FnDef, GuardRef,
    ImportDecl, KeywordArg, KeywordArgValue, LetDecl, MessageName, ModuleExportDecl,
    NamespaceRefUse, ParamDecl, PickleTag, Program, Project, RecordEntry, RecordKey, RecordPair,
    RecordValue, ResultGuard, Statement, TemplateExpr, TemplateHole, ThrowExpr, ThrowKeyword,
    TryExpr, UnaryOp,
};

enum AstDebugTask<'a> {
    Str(&'static str),
    Program(&'a Program),
    Stmt(&'a Statement),
    StmtSlice(std::slice::Iter<'a, Statement>, bool),
    Expr(&'a Expr),
    ExprSlice(std::slice::Iter<'a, Expr>, bool),
    FnDef(&'a FnDef),
    FnDefSlice(std::slice::Iter<'a, FnDef>, bool),
    ClassDef(&'a ClassDef),
    ClassVarSlice(&'a [ClassVarDecl]),
    ConstDecl(&'a ConstDecl),
    LetDecl(&'a LetDecl),
    AssignStmt(&'a AssignStmt),
    ArrayIndexedValue(&'a ArrayIndexedValue),
    ArrayIndexedEntry(&'a ArrayIndexedEntry),
    ArrayItem(&'a ArrayItem),
    ArrayItemSlice(std::slice::Iter<'a, ArrayItem>, bool),
    RecordKey(&'a RecordKey),
    RecordValue(&'a RecordValue),
    RecordPair(&'a RecordPair),
    RecordEntry(&'a RecordEntry),
    RecordEntrySlice(std::slice::Iter<'a, RecordEntry>, bool),
    TemplateHole(&'a TemplateHole),
    TemplateHoleSlice(std::slice::Iter<'a, TemplateHole>, bool),
    TemplateExpr(&'a TemplateExpr),
    Atoms(&'a [FlanStringAtom]),
    PickleTag(&'a PickleTag),
    MessageName(&'a MessageName),
    KeywordArg(&'a KeywordArg),
    KeywordArgValue(&'a KeywordArgValue),
    CallArg(&'a CallArg),
    CallArgSlice(std::slice::Iter<'a, CallArg>, bool),
    BlockResult(&'a BlockResult),
    TryExpr(&'a TryExpr),
    ThrowExpr(&'a ThrowExpr),
    ThrowKeyword(&'a ThrowKeyword),
    ThrowKeywordSlice(std::slice::Iter<'a, ThrowKeyword>, bool),
    OptThrowKeywords(Option<&'a [ThrowKeyword]>),
    OptCatchBinding(Option<&'a CatchBinding>),
    OptBlockResult(Option<&'a BlockResult>),
    OptExpr(Option<&'a Expr>),
    OptString(Option<&'a String>),
    OptAtom(Option<&'a FlanStringAtom>),
    OptSpan(Option<&'a Span>),
    OptGuardRef(Option<&'a GuardRef>),
    OptResultGuard(Option<&'a ResultGuard>),
    CheckGuard(&'a CheckGuard),
    OptCompoundOp(Option<CompoundOp>),
    Params(&'a [ParamDecl]),
    Imports(&'a [ImportDecl]),
    ModuleExports(&'a [ModuleExportDecl]),
    NamespaceRefs(&'a [NamespaceRefUse]),
    Atom(&'a FlanStringAtom),
    Span(&'a Span),
    Value(&'a Value),
    Bool(bool),
    Project(Option<&'a (Project, Span)>),
    Usize(usize),
    UnaryOp(UnaryOp),
    BinaryOp(BinaryOp),
}

fn run_ast_debug(f: &mut fmt::Formatter<'_>, initial: AstDebugTask<'_>) -> fmt::Result {
    let mut stack = vec![initial];
    while let Some(task) = stack.pop() {
        match task {
            AstDebugTask::Str(s) => f.write_str(s)?,
            AstDebugTask::OptString(s) => fmt::Debug::fmt(&s, f)?,
            AstDebugTask::OptAtom(s) => fmt::Debug::fmt(&s, f)?,
            AstDebugTask::OptSpan(s) => fmt::Debug::fmt(&s, f)?,
            AstDebugTask::OptGuardRef(g) => fmt::Debug::fmt(&g, f)?,
            AstDebugTask::OptResultGuard(g) => fmt::Debug::fmt(&g, f)?,
            AstDebugTask::CheckGuard(g) => fmt::Debug::fmt(g, f)?,
            AstDebugTask::OptCompoundOp(op) => fmt::Debug::fmt(&op, f)?,
            AstDebugTask::OptCatchBinding(b) => fmt::Debug::fmt(&b, f)?,
            AstDebugTask::Params(p) => fmt::Debug::fmt(&p, f)?,
            AstDebugTask::Imports(i) => fmt::Debug::fmt(&i, f)?,
            AstDebugTask::ModuleExports(e) => fmt::Debug::fmt(&e, f)?,
            AstDebugTask::NamespaceRefs(n) => fmt::Debug::fmt(&n, f)?,
            AstDebugTask::Atom(s) => fmt::Debug::fmt(s, f)?,
            AstDebugTask::Atoms(s) => fmt::Debug::fmt(s, f)?,
            AstDebugTask::ClassVarSlice(v) => fmt::Debug::fmt(v, f)?,
            AstDebugTask::Span(s) => fmt::Debug::fmt(s, f)?,
            AstDebugTask::Value(v) => fmt::Debug::fmt(v, f)?,
            AstDebugTask::Bool(b) => fmt::Debug::fmt(&b, f)?,
            AstDebugTask::Project(project) => fmt::Debug::fmt(&project, f)?,
            AstDebugTask::Usize(n) => fmt::Debug::fmt(&n, f)?,
            AstDebugTask::UnaryOp(op) => fmt::Debug::fmt(&op, f)?,
            AstDebugTask::BinaryOp(op) => fmt::Debug::fmt(&op, f)?,
            AstDebugTask::OptBlockResult(None)
            | AstDebugTask::OptExpr(None)
            | AstDebugTask::OptThrowKeywords(None) => {
                f.write_str("None")?;
            }
            AstDebugTask::OptThrowKeywords(Some(kws)) => {
                f.write_str("Some([")?;
                stack.push(AstDebugTask::Str("])"));
                stack.push(AstDebugTask::ThrowKeywordSlice(kws.iter(), true));
            }
            AstDebugTask::ThrowKeywordSlice(mut it, first) => {
                if let Some(kw) = it.next() {
                    if !first {
                        f.write_str(", ")?;
                    }
                    stack.push(AstDebugTask::ThrowKeywordSlice(it, false));
                    stack.push(AstDebugTask::ThrowKeyword(kw));
                }
            }
            AstDebugTask::ThrowKeyword(kw) => {
                f.write_str("ThrowKeyword { key: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&kw.span));
                stack.push(AstDebugTask::Str(", span: "));
                stack.push(AstDebugTask::Bool(kw.optional));
                stack.push(AstDebugTask::Str(", optional: "));
                stack.push(AstDebugTask::Expr(&kw.value));
                stack.push(AstDebugTask::Str(", value: "));
                stack.push(AstDebugTask::Atom(&kw.key));
            }
            AstDebugTask::TryExpr(t) => {
                f.write_str("TryExpr { body: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&t.span));
                stack.push(AstDebugTask::Str(", span: "));
                stack.push(AstDebugTask::OptExpr(t.finally_block.as_ref()));
                stack.push(AstDebugTask::Str(", finally_block: "));
                stack.push(AstDebugTask::OptExpr(t.handler.as_ref()));
                stack.push(AstDebugTask::Str(", handler: "));
                stack.push(AstDebugTask::OptCatchBinding(t.catch_binding.as_ref()));
                stack.push(AstDebugTask::Str(", catch_binding: "));
                stack.push(AstDebugTask::Expr(&t.body));
            }
            AstDebugTask::ThrowExpr(t) => {
                f.write_str("ThrowExpr { problem: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&t.span));
                stack.push(AstDebugTask::Str(", span: "));
                stack.push(AstDebugTask::OptThrowKeywords(t.keywords.as_deref()));
                stack.push(AstDebugTask::Str(", keywords: "));
                stack.push(AstDebugTask::Expr(&t.problem));
            }
            AstDebugTask::OptBlockResult(Some(res)) => {
                f.write_str("Some(")?;
                stack.push(AstDebugTask::Str(")"));
                stack.push(AstDebugTask::BlockResult(res));
            }
            AstDebugTask::OptExpr(Some(expr)) => {
                f.write_str("Some(")?;
                stack.push(AstDebugTask::Str(")"));
                stack.push(AstDebugTask::Expr(expr));
            }
            AstDebugTask::Program(p) => {
                f.write_str("Program { path: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::OptBlockResult(p.result.as_ref()));
                stack.push(AstDebugTask::Str(", result: "));
                stack.push(AstDebugTask::Str("]"));
                stack.push(AstDebugTask::StmtSlice(p.statements.iter(), true));
                stack.push(AstDebugTask::Str(", statements: ["));
                stack.push(AstDebugTask::NamespaceRefs(&p.namespace_refs));
                stack.push(AstDebugTask::Str(", namespace_refs: "));
                stack.push(AstDebugTask::ModuleExports(&p.module_exports));
                stack.push(AstDebugTask::Str(", module_exports: "));
                stack.push(AstDebugTask::Imports(&p.imports));
                stack.push(AstDebugTask::Str(", imports: "));
                stack.push(AstDebugTask::Project(p.project.as_ref()));
                stack.push(AstDebugTask::Str(", project: "));
                stack.push(AstDebugTask::Bool(p.is_single_expr));
                stack.push(AstDebugTask::Str(", is_single_expr: "));
                stack.push(AstDebugTask::OptString(p.path.as_ref()));
            }
            AstDebugTask::StmtSlice(mut it, first) => {
                if let Some(stmt) = it.next() {
                    if !first {
                        f.write_str(", ")?;
                    }
                    stack.push(AstDebugTask::StmtSlice(it, false));
                    stack.push(AstDebugTask::Stmt(stmt));
                }
            }
            AstDebugTask::ExprSlice(mut it, first) => {
                if let Some(expr) = it.next() {
                    if !first {
                        f.write_str(", ")?;
                    }
                    stack.push(AstDebugTask::ExprSlice(it, false));
                    stack.push(AstDebugTask::Expr(expr));
                }
            }
            AstDebugTask::Stmt(stmt) => match stmt {
                Statement::Const(c) => {
                    f.write_str("Const(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::ConstDecl(c));
                }
                Statement::Let(l) => {
                    f.write_str("Let(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::LetDecl(l));
                }
                Statement::Assign(a) => {
                    f.write_str("Assign(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::AssignStmt(a));
                }
                Statement::Fn(def) => {
                    f.write_str("Fn(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::FnDef(def));
                }
                Statement::Class(def) => {
                    f.write_str("Class(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::ClassDef(def));
                }
                Statement::Expr(expr) => {
                    f.write_str("Expr(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(expr));
                }
            },
            AstDebugTask::ConstDecl(c) => {
                f.write_str("ConstDecl { name: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&c.span));
                stack.push(AstDebugTask::Str(", span: "));
                stack.push(AstDebugTask::Expr(&c.value));
                stack.push(AstDebugTask::Str(", value: "));
                stack.push(AstDebugTask::Bool(c.unused));
                stack.push(AstDebugTask::Str(", unused: "));
                stack.push(AstDebugTask::OptGuardRef(c.guard.as_ref()));
                stack.push(AstDebugTask::Str(", guard: "));
                stack.push(AstDebugTask::Bool(c.optional));
                stack.push(AstDebugTask::Str(", optional: "));
                stack.push(AstDebugTask::Span(&c.name_span));
                stack.push(AstDebugTask::Str(", name_span: "));
                stack.push(AstDebugTask::Atom(&c.name));
            }
            AstDebugTask::LetDecl(l) => {
                f.write_str("LetDecl { name: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&l.span));
                stack.push(AstDebugTask::Str(", span: "));
                stack.push(AstDebugTask::OptExpr(l.value.as_ref()));
                stack.push(AstDebugTask::Str(", value: "));
                stack.push(AstDebugTask::Bool(l.unused));
                stack.push(AstDebugTask::Str(", unused: "));
                stack.push(AstDebugTask::OptGuardRef(l.guard.as_ref()));
                stack.push(AstDebugTask::Str(", guard: "));
                stack.push(AstDebugTask::Bool(l.optional));
                stack.push(AstDebugTask::Str(", optional: "));
                stack.push(AstDebugTask::Span(&l.name_span));
                stack.push(AstDebugTask::Str(", name_span: "));
                stack.push(AstDebugTask::Atom(&l.name));
            }
            AstDebugTask::AssignStmt(a) => {
                f.write_str("AssignStmt { name: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&a.span));
                stack.push(AstDebugTask::Str(", span: "));
                stack.push(AstDebugTask::Expr(&a.value));
                stack.push(AstDebugTask::Str(", value: "));
                stack.push(AstDebugTask::OptCompoundOp(a.op));
                stack.push(AstDebugTask::Str(", op: "));
                stack.push(AstDebugTask::OptSpan(a.optional_span.as_ref()));
                stack.push(AstDebugTask::Str(", optional_span: "));
                stack.push(AstDebugTask::Span(&a.name_span));
                stack.push(AstDebugTask::Str(", name_span: "));
                stack.push(AstDebugTask::Atom(&a.name));
            }
            AstDebugTask::FnDef(def) => {
                f.write_str("FnDef { name: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&def.span));
                stack.push(AstDebugTask::Str(", span: "));
                stack.push(AstDebugTask::Expr(&def.body));
                stack.push(AstDebugTask::Str(", body: "));
                stack.push(AstDebugTask::Bool(def.unused));
                stack.push(AstDebugTask::Str(", unused: "));
                stack.push(AstDebugTask::Bool(def.binds_own_name));
                stack.push(AstDebugTask::Str(", binds_own_name: "));
                stack.push(AstDebugTask::Bool(def.result_opt));
                stack.push(AstDebugTask::Str(", result_opt: "));
                stack.push(AstDebugTask::OptResultGuard(def.result_guard.as_ref()));
                stack.push(AstDebugTask::Str(", result_guard: "));
                stack.push(AstDebugTask::Params(&def.params));
                stack.push(AstDebugTask::Str(", params: "));
                stack.push(AstDebugTask::OptSpan(def.name_span.as_ref()));
                stack.push(AstDebugTask::Str(", name_span: "));
                stack.push(AstDebugTask::OptAtom(def.name.as_ref()));
            }
            AstDebugTask::FnDefSlice(mut it, first) => {
                if let Some(def) = it.next() {
                    if !first {
                        f.write_str(", ")?;
                    }
                    stack.push(AstDebugTask::FnDefSlice(it, false));
                    stack.push(AstDebugTask::FnDef(def));
                }
            }
            AstDebugTask::ClassDef(def) => {
                f.write_str("ClassDef { name: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&def.span));
                stack.push(AstDebugTask::Str("], span: "));
                stack.push(AstDebugTask::FnDefSlice(def.static_funcs.iter(), true));
                stack.push(AstDebugTask::Str(", static_funcs: ["));
                stack.push(AstDebugTask::Atoms(&def.static_final_method_names));
                stack.push(AstDebugTask::Str("], static_final_method_names: "));
                stack.push(AstDebugTask::FnDefSlice(def.static_methods.iter(), true));
                stack.push(AstDebugTask::Str(", static_methods: ["));
                stack.push(AstDebugTask::FnDef(&def.static_constructor));
                stack.push(AstDebugTask::Str(", static_constructor: "));
                stack.push(AstDebugTask::ClassVarSlice(&def.static_vars));
                stack.push(AstDebugTask::Str("], static_vars: "));
                stack.push(AstDebugTask::FnDefSlice(def.instance_funcs.iter(), true));
                stack.push(AstDebugTask::Str(", instance_funcs: ["));
                stack.push(AstDebugTask::Atoms(&def.final_method_names));
                stack.push(AstDebugTask::Str("], final_method_names: "));
                stack.push(AstDebugTask::FnDefSlice(def.instance_methods.iter(), true));
                stack.push(AstDebugTask::Str(", instance_methods: ["));
                stack.push(AstDebugTask::FnDef(&def.instance_constructor));
                stack.push(AstDebugTask::Str(", instance_constructor: "));
                stack.push(AstDebugTask::ClassVarSlice(&def.instance_vars));
                stack.push(AstDebugTask::Str(", instance_vars: "));
                stack.push(AstDebugTask::Expr(&def.superclass));
                stack.push(AstDebugTask::Str(", superclass: "));
                stack.push(AstDebugTask::Bool(def.unused));
                stack.push(AstDebugTask::Str(", unused: "));
                stack.push(AstDebugTask::Bool(def.is_final));
                stack.push(AstDebugTask::Str(", is_final: "));
                stack.push(AstDebugTask::OptSpan(def.name_span.as_ref()));
                stack.push(AstDebugTask::Str(", name_span: "));
                stack.push(AstDebugTask::OptAtom(def.name.as_ref()));
            }
            AstDebugTask::ArrayItemSlice(mut it, first) => {
                if let Some(item) = it.next() {
                    if !first {
                        f.write_str(", ")?;
                    }
                    stack.push(AstDebugTask::ArrayItemSlice(it, false));
                    stack.push(AstDebugTask::ArrayItem(item));
                }
            }
            AstDebugTask::ArrayItem(item) => match item {
                ArrayItem::Element { expr: e, span } => {
                    f.write_str("Element { expr: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(e));
                }
                ArrayItem::OptionalElement { expr, span } => {
                    f.write_str("OptionalElement { expr: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(expr));
                }
                ArrayItem::LitHoles { count, span } => {
                    f.write_str("LitHoles { count: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Usize(*count));
                }
                ArrayItem::HoleRun { count, span } => {
                    f.write_str("HoleRun { count: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(count));
                }
                ArrayItem::Spread { expr, span } => {
                    f.write_str("Spread { expr: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(expr));
                }
                ArrayItem::Indexed(entry) => {
                    f.write_str("Indexed(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::ArrayIndexedEntry(entry));
                }
            },
            AstDebugTask::ArrayIndexedValue(val) => match val {
                ArrayIndexedValue::Expr(e) => {
                    f.write_str("Expr(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(e));
                }
                ArrayIndexedValue::Optional { expr, span } => {
                    f.write_str("Optional { expr: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(expr));
                }
                ArrayIndexedValue::Hole(s) => {
                    f.write_str("Hole(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Span(s));
                }
            },
            AstDebugTask::ArrayIndexedEntry(entry) => {
                f.write_str("ArrayIndexedEntry { index: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&entry.span));
                stack.push(AstDebugTask::Str(", span: "));
                stack.push(AstDebugTask::ArrayIndexedValue(&entry.value));
                stack.push(AstDebugTask::Str(", value: "));
                stack.push(AstDebugTask::Expr(&entry.index));
            }
            AstDebugTask::RecordKey(k) => match k {
                RecordKey::Static(s) => {
                    f.write_str("Static(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Atom(s));
                }
                RecordKey::Computed(e) => {
                    f.write_str("Computed(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(e));
                }
            },
            AstDebugTask::RecordValue(v) => match v {
                RecordValue::Expr(e) => {
                    f.write_str("Expr(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(e));
                }
                RecordValue::Optional(e) => {
                    f.write_str("Optional(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(e));
                }
                RecordValue::Delete(s) => {
                    f.write_str("Delete(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Span(s));
                }
            },
            AstDebugTask::RecordEntrySlice(mut it, first) => {
                if let Some(entry) = it.next() {
                    if !first {
                        f.write_str(", ")?;
                    }
                    stack.push(AstDebugTask::RecordEntrySlice(it, false));
                    stack.push(AstDebugTask::RecordEntry(entry));
                }
            }
            AstDebugTask::RecordPair(pair) => {
                f.write_str("RecordPair { key: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&pair.span));
                stack.push(AstDebugTask::Str(", span: "));
                stack.push(AstDebugTask::RecordValue(&pair.value));
                stack.push(AstDebugTask::Str(", value: "));
                stack.push(AstDebugTask::RecordKey(&pair.key));
            }
            AstDebugTask::RecordEntry(entry) => match entry {
                RecordEntry::Pair(pair) => {
                    f.write_str("Pair(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::RecordPair(pair));
                }
                RecordEntry::Spread { expr, span } => {
                    f.write_str("Spread { expr: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(expr));
                }
            },
            AstDebugTask::TemplateHoleSlice(mut it, first) => {
                if let Some(hole) = it.next() {
                    if !first {
                        f.write_str(", ")?;
                    }
                    stack.push(AstDebugTask::TemplateHoleSlice(it, false));
                    stack.push(AstDebugTask::TemplateHole(hole));
                }
            }
            AstDebugTask::TemplateHole(hole) => {
                f.write_str("TemplateHole { name: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&hole.span));
                stack.push(AstDebugTask::Str("], span: "));
                stack.push(AstDebugTask::CallArgSlice(hole.keywords.iter(), true));
                stack.push(AstDebugTask::Str(", keywords: ["));
                stack.push(AstDebugTask::Span(&hole.value_span));
                stack.push(AstDebugTask::Str(", value_span: "));
                stack.push(AstDebugTask::Bool(hole.optional));
                stack.push(AstDebugTask::Str(", optional: "));
                stack.push(AstDebugTask::Expr(&hole.value));
                stack.push(AstDebugTask::Str(", value: "));
                stack.push(AstDebugTask::OptAtom(hole.name.as_ref()));
            }
            AstDebugTask::TemplateExpr(tmpl) => {
                f.write_str("TemplateExpr { pieces: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&tmpl.span));
                stack.push(AstDebugTask::Str("], span: "));
                stack.push(AstDebugTask::TemplateHoleSlice(tmpl.holes.iter(), true));
                stack.push(AstDebugTask::Str(", holes: ["));
                stack.push(AstDebugTask::Atoms(&tmpl.pieces));
            }
            AstDebugTask::PickleTag(tag) => match tag {
                PickleTag::Static { tag: s, .. } => {
                    f.write_str("Static(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Atom(s));
                }
                PickleTag::Computed(e) => {
                    f.write_str("Computed(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(e));
                }
            },
            AstDebugTask::MessageName(name) => match name {
                MessageName::Static { name, span } => {
                    f.write_str("Static { name: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Atom(name));
                }
                MessageName::Computed(e) => {
                    f.write_str("Computed(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(e));
                }
            },
            AstDebugTask::KeywordArgValue(val) => match val {
                KeywordArgValue::Expr(e) => {
                    f.write_str("Expr(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(e));
                }
                KeywordArgValue::Optional { expr, span } => {
                    f.write_str("Optional { expr: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(expr));
                }
            },
            AstDebugTask::KeywordArg(kw) => {
                f.write_str("KeywordArg { key: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&kw.span));
                stack.push(AstDebugTask::Str(", span: "));
                stack.push(AstDebugTask::KeywordArgValue(&kw.value));
                stack.push(AstDebugTask::Str(", value: "));
                stack.push(AstDebugTask::Span(&kw.key_span));
                stack.push(AstDebugTask::Str(", key_span: "));
                stack.push(AstDebugTask::RecordKey(&kw.key));
            }
            AstDebugTask::CallArgSlice(mut it, first) => {
                if let Some(arg) = it.next() {
                    if !first {
                        f.write_str(", ")?;
                    }
                    stack.push(AstDebugTask::CallArgSlice(it, false));
                    stack.push(AstDebugTask::CallArg(arg));
                }
            }
            AstDebugTask::CallArg(arg) => match arg {
                CallArg::Positional { expr, .. } => {
                    f.write_str("Positional(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Expr(expr));
                }
                CallArg::OptionalPositional { expr, span } => {
                    f.write_str("OptionalPositional { expr: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(expr));
                }
                CallArg::Spread { expr, span } => {
                    f.write_str("Spread { expr: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(expr));
                }
                CallArg::Keyword(kw) => {
                    f.write_str("Keyword(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::KeywordArg(kw));
                }
                CallArg::KeywordSpread { expr, span } => {
                    f.write_str("KeywordSpread { expr: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(expr));
                }
            },
            AstDebugTask::BlockResult(res) => {
                f.write_str("BlockResult { optional: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&res.span));
                stack.push(AstDebugTask::Str(", span: "));
                stack.push(AstDebugTask::Expr(&res.expr));
                stack.push(AstDebugTask::Str(", expr: "));
                stack.push(AstDebugTask::Bool(res.optional));
            }
            AstDebugTask::Expr(expr) => match expr {
                Expr::Literal { value, span } => {
                    f.write_str("Literal { value: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Value(value));
                }
                Expr::Void { span } => {
                    f.write_str("Void { span: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                }
                Expr::Var { name, span } => {
                    f.write_str("Var { name: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Atom(name));
                }
                Expr::Array { items, span } => {
                    f.write_str("Array { items: [")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str("], span: "));
                    stack.push(AstDebugTask::ArrayItemSlice(items.iter(), true));
                }
                Expr::Record { entries, span } => {
                    f.write_str("Record { entries: [")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str("], span: "));
                    stack.push(AstDebugTask::RecordEntrySlice(entries.iter(), true));
                }
                Expr::Pickle { tag, payload, span } => {
                    f.write_str("Pickle { tag: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(payload));
                    stack.push(AstDebugTask::Str(", payload: "));
                    stack.push(AstDebugTask::PickleTag(tag));
                }
                Expr::PairForm {
                    kind,
                    tag,
                    value,
                    span,
                } => {
                    let prefix = match kind {
                        crate::PairFormKind::Quant => "Quant { unit: ",
                        crate::PairFormKind::Hash => "Hash { tag: ",
                    };
                    f.write_str(prefix)?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(value));
                    stack.push(AstDebugTask::Str(", value: "));
                    stack.push(AstDebugTask::PickleTag(tag));
                }
                Expr::Char { content, span } => {
                    f.write_str("Char { content: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(content));
                }
                Expr::MessageLiteral {
                    name, args, span, ..
                } => {
                    f.write_str("MessageLiteral { name: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str("], span: "));
                    stack.push(AstDebugTask::CallArgSlice(args.iter(), true));
                    stack.push(AstDebugTask::Str(", args: ["));
                    stack.push(AstDebugTask::MessageName(name));
                }
                Expr::Unary { op, operand, span } => {
                    f.write_str("Unary { op: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(operand));
                    stack.push(AstDebugTask::Str(", operand: "));
                    stack.push(AstDebugTask::UnaryOp(*op));
                }
                Expr::Binary {
                    op,
                    left,
                    right,
                    span,
                } => {
                    f.write_str("Binary { op: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(right));
                    stack.push(AstDebugTask::Str(", right: "));
                    stack.push(AstDebugTask::Expr(left));
                    stack.push(AstDebugTask::Str(", left: "));
                    stack.push(AstDebugTask::BinaryOp(*op));
                }
                Expr::VoidWrangler { operands, span } => {
                    f.write_str("VoidWrangler { operands: [")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str("], span: "));
                    stack.push(AstDebugTask::ExprSlice(operands.iter(), true));
                }
                Expr::IsPresent { expr, span } => {
                    f.write_str("IsPresent { expr: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(expr));
                }
                Expr::GuardCheck { expr, guard, span } => {
                    f.write_str("GuardCheck { expr: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::CheckGuard(guard));
                    stack.push(AstDebugTask::Str(", guard: "));
                    stack.push(AstDebugTask::Expr(expr));
                }
                Expr::Get {
                    target,
                    name,
                    name_span,
                    span,
                } => {
                    f.write_str("Get { target: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Span(name_span));
                    stack.push(AstDebugTask::Str(", name_span: "));
                    stack.push(AstDebugTask::Atom(name));
                    stack.push(AstDebugTask::Str(", name: "));
                    stack.push(AstDebugTask::Expr(target));
                }
                Expr::MethodCall {
                    target,
                    name,
                    name_span,
                    args,
                    span,
                    ..
                } => {
                    f.write_str("MethodCall { target: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str("], span: "));
                    stack.push(AstDebugTask::CallArgSlice(args.iter(), true));
                    stack.push(AstDebugTask::Str(", args: ["));
                    stack.push(AstDebugTask::Span(name_span));
                    stack.push(AstDebugTask::Str(", name_span: "));
                    stack.push(AstDebugTask::Atom(name));
                    stack.push(AstDebugTask::Str(", name: "));
                    stack.push(AstDebugTask::Expr(target));
                }
                Expr::Index { target, key, span } => {
                    f.write_str("Index { target: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(key));
                    stack.push(AstDebugTask::Str(", key: "));
                    stack.push(AstDebugTask::Expr(target));
                }
                Expr::Call {
                    target, args, span, ..
                } => {
                    f.write_str("Call { target: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str("], span: "));
                    stack.push(AstDebugTask::CallArgSlice(args.iter(), true));
                    stack.push(AstDebugTask::Str(", args: ["));
                    stack.push(AstDebugTask::Expr(target));
                }
                Expr::ApplyMessage {
                    target,
                    message,
                    span,
                } => {
                    f.write_str("ApplyMessage { target: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(message));
                    stack.push(AstDebugTask::Str(", message: "));
                    stack.push(AstDebugTask::Expr(target));
                }
                Expr::Block {
                    breaker,
                    statements,
                    result,
                    span,
                } => {
                    f.write_str("Block { breaker: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::OptBlockResult(result.as_ref()));
                    stack.push(AstDebugTask::Str("], result: "));
                    stack.push(AstDebugTask::StmtSlice(statements.iter(), true));
                    stack.push(AstDebugTask::Str(", statements: ["));
                    stack.push(AstDebugTask::OptAtom(breaker.as_ref()));
                }
                Expr::If {
                    test,
                    then_branch,
                    else_branch,
                    span,
                } => {
                    f.write_str("If { test: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::OptExpr(else_branch.as_deref()));
                    stack.push(AstDebugTask::Str(", else_branch: "));
                    stack.push(AstDebugTask::Expr(then_branch));
                    stack.push(AstDebugTask::Str(", then_branch: "));
                    stack.push(AstDebugTask::Expr(test));
                }
                Expr::Loop { body, span } => {
                    f.write_str("Loop { body: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Expr(body));
                }
                Expr::Try(t) => {
                    f.write_str("Try(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::TryExpr(t));
                }
                Expr::Throw(t) => {
                    f.write_str("Throw(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::ThrowExpr(t));
                }
                Expr::Fn(def) => {
                    f.write_str("Fn(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::FnDef(def));
                }
                Expr::Class(def) => {
                    f.write_str("Class(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::ClassDef(def));
                }
                Expr::SuperConstruct { args, span, .. } => {
                    f.write_str("SuperConstruct { args: [")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str("], span: "));
                    stack.push(AstDebugTask::CallArgSlice(args.iter(), true));
                }
                Expr::Super { span } => {
                    f.write_str("Super { span: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                }
                Expr::StaticRef { target, name, span } => {
                    f.write_str("StaticRef { target: ")?;
                    stack.push(AstDebugTask::Str(" }"));
                    stack.push(AstDebugTask::Span(span));
                    stack.push(AstDebugTask::Str(", span: "));
                    stack.push(AstDebugTask::Atom(name));
                    stack.push(AstDebugTask::Str(", name: "));
                    stack.push(AstDebugTask::Expr(target));
                }
                Expr::Template(tmpl) => {
                    f.write_str("Template(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::TemplateExpr(tmpl));
                }
            },
        }
    }
    Ok(())
}

impl fmt::Debug for Program {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::Program(self))
    }
}

impl fmt::Debug for Statement {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::Stmt(self))
    }
}

impl fmt::Debug for ConstDecl {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::ConstDecl(self))
    }
}

impl fmt::Debug for LetDecl {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::LetDecl(self))
    }
}

impl fmt::Debug for AssignStmt {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::AssignStmt(self))
    }
}

impl fmt::Debug for FnDef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::FnDef(self))
    }
}

impl fmt::Debug for ArrayIndexedValue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::ArrayIndexedValue(self))
    }
}

impl fmt::Debug for ArrayIndexedEntry {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::ArrayIndexedEntry(self))
    }
}

impl fmt::Debug for ArrayItem {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::ArrayItem(self))
    }
}

impl fmt::Debug for RecordKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::RecordKey(self))
    }
}

impl fmt::Debug for RecordValue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::RecordValue(self))
    }
}

impl fmt::Debug for RecordPair {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::RecordPair(self))
    }
}

impl fmt::Debug for RecordEntry {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::RecordEntry(self))
    }
}

impl fmt::Debug for TemplateHole {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::TemplateHole(self))
    }
}

impl fmt::Debug for TemplateExpr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::TemplateExpr(self))
    }
}

impl fmt::Debug for PickleTag {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::PickleTag(self))
    }
}

impl fmt::Debug for MessageName {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::MessageName(self))
    }
}

impl fmt::Debug for KeywordArgValue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::KeywordArgValue(self))
    }
}

impl fmt::Debug for KeywordArg {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::KeywordArg(self))
    }
}

impl fmt::Debug for CallArg {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::CallArg(self))
    }
}

impl fmt::Debug for BlockResult {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::BlockResult(self))
    }
}

impl fmt::Debug for TryExpr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::TryExpr(self))
    }
}

impl fmt::Debug for ThrowKeyword {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::ThrowKeyword(self))
    }
}

impl fmt::Debug for ThrowExpr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::ThrowExpr(self))
    }
}

impl fmt::Debug for ClassDef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::ClassDef(self))
    }
}

impl fmt::Debug for Expr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::Expr(self))
    }
}
