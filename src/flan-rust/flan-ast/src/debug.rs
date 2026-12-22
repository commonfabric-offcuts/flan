//! Iterative `Debug` formatting for recursive AST types.

use std::fmt;

use flan_data_model::Value;
use flan_util::{Span, Wtf8String};

use crate::{
    ArrayItem, AssignStmt, BinaryOp, BlockResult, CallArg, CatchBinding, CompoundOp, ConstDecl,
    Expr, FnDef, GuardRef, ImportDecl, KeywordArg, KeywordArgValue, LetDecl, MessageName,
    NamespaceRefUse, ParamDecl, PickleTag, Program, RecordEntry, RecordKey, RecordValue,
    ResultGuard, Statement, ThrowExpr, ThrowKeyword, TryExpr, UnaryOp,
};

enum AstDebugTask<'a> {
    Str(&'static str),
    Program(&'a Program),
    Stmt(&'a Statement),
    StmtSlice(std::slice::Iter<'a, Statement>, bool),
    Expr(&'a Expr),
    ExprSlice(std::slice::Iter<'a, Expr>, bool),
    FnDef(&'a FnDef),
    ConstDecl(&'a ConstDecl),
    LetDecl(&'a LetDecl),
    AssignStmt(&'a AssignStmt),
    ArrayItem(&'a ArrayItem),
    ArrayItemSlice(std::slice::Iter<'a, ArrayItem>, bool),
    RecordKey(&'a RecordKey),
    RecordValue(&'a RecordValue),
    RecordEntry(&'a RecordEntry),
    RecordEntrySlice(std::slice::Iter<'a, RecordEntry>, bool),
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
    OptWtf8(Option<&'a Wtf8String>),
    OptSpan(Option<&'a Span>),
    OptGuardRef(Option<&'a GuardRef>),
    OptResultGuard(Option<&'a ResultGuard>),
    OptCompoundOp(Option<CompoundOp>),
    Params(&'a [ParamDecl]),
    Imports(&'a [ImportDecl]),
    NamespaceRefs(&'a [NamespaceRefUse]),
    Wtf8(&'a Wtf8String),
    Span(&'a Span),
    Value(&'a Value),
    Bool(bool),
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
            AstDebugTask::OptWtf8(s) => fmt::Debug::fmt(&s, f)?,
            AstDebugTask::OptSpan(s) => fmt::Debug::fmt(&s, f)?,
            AstDebugTask::OptGuardRef(g) => fmt::Debug::fmt(&g, f)?,
            AstDebugTask::OptResultGuard(g) => fmt::Debug::fmt(&g, f)?,
            AstDebugTask::OptCompoundOp(op) => fmt::Debug::fmt(&op, f)?,
            AstDebugTask::OptCatchBinding(b) => fmt::Debug::fmt(&b, f)?,
            AstDebugTask::Params(p) => fmt::Debug::fmt(&p, f)?,
            AstDebugTask::Imports(i) => fmt::Debug::fmt(&i, f)?,
            AstDebugTask::NamespaceRefs(n) => fmt::Debug::fmt(&n, f)?,
            AstDebugTask::Wtf8(s) => fmt::Debug::fmt(s, f)?,
            AstDebugTask::Span(s) => fmt::Debug::fmt(s, f)?,
            AstDebugTask::Value(v) => fmt::Debug::fmt(v, f)?,
            AstDebugTask::Bool(b) => fmt::Debug::fmt(&b, f)?,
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
                stack.push(AstDebugTask::Wtf8(&kw.key));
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
                stack.push(AstDebugTask::Imports(&p.imports));
                stack.push(AstDebugTask::Str(", imports: "));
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
                stack.push(AstDebugTask::Wtf8(&c.name));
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
                stack.push(AstDebugTask::Wtf8(&l.name));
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
                stack.push(AstDebugTask::Wtf8(&a.name));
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
                stack.push(AstDebugTask::Bool(def.result_opt));
                stack.push(AstDebugTask::Str(", result_opt: "));
                stack.push(AstDebugTask::OptResultGuard(def.result_guard.as_ref()));
                stack.push(AstDebugTask::Str(", result_guard: "));
                stack.push(AstDebugTask::Params(&def.params));
                stack.push(AstDebugTask::Str(", params: "));
                stack.push(AstDebugTask::OptSpan(def.name_span.as_ref()));
                stack.push(AstDebugTask::Str(", name_span: "));
                stack.push(AstDebugTask::OptWtf8(def.name.as_ref()));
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
                ArrayItem::Element(e) => {
                    f.write_str("Element(")?;
                    stack.push(AstDebugTask::Str(")"));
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
            },
            AstDebugTask::RecordKey(k) => match k {
                RecordKey::Static(s) => {
                    f.write_str("Static(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Wtf8(s));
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
            AstDebugTask::RecordEntry(entry) => {
                f.write_str("RecordEntry { key: ")?;
                stack.push(AstDebugTask::Str(" }"));
                stack.push(AstDebugTask::Span(&entry.span));
                stack.push(AstDebugTask::Str(", span: "));
                stack.push(AstDebugTask::RecordValue(&entry.value));
                stack.push(AstDebugTask::Str(", value: "));
                stack.push(AstDebugTask::RecordKey(&entry.key));
            }
            AstDebugTask::PickleTag(tag) => match tag {
                PickleTag::Static(s) => {
                    f.write_str("Static(")?;
                    stack.push(AstDebugTask::Str(")"));
                    stack.push(AstDebugTask::Wtf8(s));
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
                    stack.push(AstDebugTask::Wtf8(name));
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
                    stack.push(AstDebugTask::Wtf8(name));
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
                    stack.push(AstDebugTask::Wtf8(name));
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
                    stack.push(AstDebugTask::Wtf8(name));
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
                    stack.push(AstDebugTask::OptWtf8(breaker.as_ref()));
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

impl fmt::Debug for RecordEntry {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::RecordEntry(self))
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

impl fmt::Debug for Expr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        run_ast_debug(f, AstDebugTask::Expr(self))
    }
}
