//! Desugaring of a canonical [`CoreProgram`] into the form a vat runs (its
//! init function and optional top-level face), init-argument validation, and
//! ordered free-variable occurrence analysis.
//!
//! Mirrors JS `src/flan-js/flan-parse/export/VatMains.js`,
//! `src/flan-js/flan-ast/export/TopLevelBlocks.js`, and
//! `src/flan-js/flan-ast/export/FreeVariables.js`. Every AST walk is
//! explicitly iterative on a heap work stack.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use flan_ast::core_ast::{
    AstError, CoreArg, CoreArgKind, CoreBlock, CoreBlockDef, CoreBlockStmt, CoreCall,
    CoreCheckGuard, CoreClass, CoreExpr, CoreFunction, CoreImport, CoreImportBinding, CoreProgram,
    CoreResultGuard, CoreVarDef, CoreVarRef, CoreVarSet,
};
use flan_ast::{CLASS_NAME, THIS_NAME, VarId};
use flan_data_model::{ArrayItem, Problem, RuntimeError, Value};
use flan_util::{FlanStringAtom, Span};
use num_bigint::BigInt;

use crate::lower::{UNIVERSAL_PRELUDE_SOURCE, lower_program, prelude_scope_bindings};
use crate::parser::{ParseMode, parse_program};

/// Name of the top-level entry function (`main`).
pub const MAIN_NAME: &str = "main";

/// Name of the emit function parameter of a top-level program (`emit result`).
pub const EMIT_NAME: &str = "emit result";

/// Name of the class that a top-level program's face class extends.
const OBJECT_NAME: &str = "Object";

/// Name of the method that initializes a vat.
const INIT_NAME: &str = "init";

/// Keyword arguments taken by a top-level program's `.init()`, in order.
const WRITING_KEYS: [&str; 3] = ["resultFile", "format", "print"];

/// Required keyword arguments of a top-level program's `.init()`, in order.
const REQUIRED_WRITING_KEYS: [&str; 2] = ["resultFile", "format"];

/// Base names bound by a top-level program's face block (`VatMains.#FACE_NAMES`).
#[derive(Clone, Debug, Eq, PartialEq)]
struct FaceNames {
    body: FlanStringAtom,
    emit: FlanStringAtom,
    face: FlanStringAtom,
    format: FlanStringAtom,
    item: FlanStringAtom,
    mark: FlanStringAtom,
    print: FlanStringAtom,
    result_file: FlanStringAtom,
    value: FlanStringAtom,
}

impl FaceNames {
    fn defaults() -> Self {
        Self {
            body: FlanStringAtom::from("vatBody"),
            emit: FlanStringAtom::from("vatEmit"),
            face: FlanStringAtom::from("VatFace"),
            format: FlanStringAtom::from("vatFormat"),
            item: FlanStringAtom::from("vatItem"),
            mark: FlanStringAtom::from("vatBodyMark"),
            print: FlanStringAtom::from("vatPrint"),
            result_file: FlanStringAtom::from("vatResultFile"),
            value: FlanStringAtom::from("vatValue"),
        }
    }

    fn is_defaults(&self) -> bool {
        *self == Self::defaults()
    }

    fn freshened(used: &mut HashSet<FlanStringAtom>) -> Self {
        Self {
            body: fresh_name("vatBody", used),
            emit: fresh_name("vatEmit", used),
            face: fresh_name("VatFace", used),
            format: fresh_name("vatFormat", used),
            item: fresh_name("vatItem", used),
            mark: fresh_name("vatBodyMark", used),
            print: fresh_name("vatPrint", used),
            result_file: fresh_name("vatResultFile", used),
            value: fresh_name("vatValue", used),
        }
    }
}

/// A program desugared into the form a vat is made from (`VatMains.vatProgramOf`):
/// its body evaluates to the vat's _init function_, running none of the
/// program's own code until `.init(...)` calls that function.
#[derive(Clone, Debug)]
pub struct VatProgram {
    /// The desugared program whose `body` is a [`CoreExpr::Function`] (the init
    /// function).
    pub program: CoreProgram,
    /// Whether this was desugared from a top-level program (`form: @topLevel`).
    pub is_top_level: bool,
    /// Whether this was desugared from a program declaring top-level `fn main`.
    pub declares_main: bool,
}

impl VatProgram {
    /// Borrows the desugared program's init function (`program.body`).
    pub fn init_fn(&self) -> &CoreFunction {
        match self.program.body.as_ref() {
            CoreExpr::Function(f) => f,
            _ => unreachable!("VatProgram body is always an init Function"),
        }
    }

    /// For a top-level program, borrows `(body_fn, emit_fn, face_class)` added
    /// by desugaring (matching JS `VatProgram.topLevel`).
    pub fn top_level_parts(&self) -> Option<(&CoreFunction, &CoreFunction, &CoreClass)> {
        if !self.is_top_level {
            return None;
        }
        let CoreExpr::Block(face_block) = self.init_fn().expr.as_ref() else {
            unreachable!("top-level init body is always a Block");
        };
        let CoreExpr::Function(body_fn) = face_block.vars[0].expr.as_ref() else {
            unreachable!("top-level vars[0] is always the program body Function");
        };
        let CoreExpr::Function(emit_fn) = face_block.vars[1].expr.as_ref() else {
            unreachable!("top-level vars[1] is always the emit Function");
        };
        let CoreBlockDef::Class(face_cls) = &face_block.funcs[0] else {
            unreachable!("top-level funcs[0] is always the face Class");
        };
        Some((body_fn, emit_fn, face_cls))
    }

    /// Borrows the desugaring's outermost call by which the vat runs the
    /// program's own code (the call of `main` in `init`, or the call of
    /// `vatBody` in `VatFace.run`), or `None` for a plain program whose `init`
    /// body is the program's own code directly (`VatProgram.call`).
    pub fn outermost_call(&self) -> Option<&CoreCall> {
        if let Some((_, _, face_cls)) = self.top_level_parts() {
            if let CoreExpr::Call(call) = face_cls.instance_methods[0].expr.as_ref() {
                return Some(call.as_ref());
            }
            return None;
        }
        if self.declares_main
            && let CoreExpr::Block(body) = self.init_fn().expr.as_ref()
            && let Some(last) = top_level_block_chain(body).last()
            && let Some(CoreExpr::Call(call)) = last.result.as_deref()
        {
            return Some(call.as_ref());
        }
        None
    }
}

/// Returns the nested top-level block inside `block`, matching
/// `TopLevelBlocks.#nestedIn()`.
fn nested_top_level_block(block: &CoreBlock) -> Option<&CoreBlock> {
    let last = match block.result.as_deref() {
        Some(res) => Some(res),
        None => match block.statements.last() {
            Some(CoreBlockStmt::Expr(e)) => Some(e.as_ref()),
            _ => None,
        },
    };
    match last {
        Some(CoreExpr::Block(inner))
            if inner.breaker_id.is_none()
                && (!inner.vars.is_empty() || !inner.funcs.is_empty()) =>
        {
            Some(inner)
        }
        _ => None,
    }
}

/// Collects the chain of top-level blocks starting at `body`, outermost first
/// (`TopLevelBlocks.chainOf`).
fn top_level_block_chain(body: &CoreBlock) -> Vec<&CoreBlock> {
    let mut chain = vec![body];
    let mut cur = body;
    while let Some(next) = nested_top_level_block(cur) {
        chain.push(next);
        cur = next;
    }
    chain
}

/// Returns `true` if `program` declares a function named `main` in any of its
/// top-level blocks (`VatMains.declaresMain`).
pub fn declares_main(program: &CoreProgram) -> bool {
    let CoreExpr::Block(body) = program.body.as_ref() else {
        return false;
    };
    top_level_block_chain(body).into_iter().any(|block| {
        block.funcs.iter().any(|def| match def {
            CoreBlockDef::Function(f) => {
                f.id.as_ref().and_then(FlanStringAtom::as_ascii) == Some(MAIN_NAME)
            }
            CoreBlockDef::Class(_) => false,
        })
    })
}

/// Returns `true` if `body` is a top-level program's body function
/// (`VatMains.#isTopLevel`).
fn is_top_level_expr(body: &CoreExpr) -> bool {
    let CoreExpr::Function(f) = body else {
        return false;
    };
    let args = &f.args;
    (1..=2).contains(&args.len())
        && args[0].id.as_ref().and_then(FlanStringAtom::as_ascii) == Some(EMIT_NAME)
        && f.result_guard.is_none()
        && args
            .iter()
            .all(|a| a.kind == CoreArgKind::Required && a.guard.is_none())
        && matches!(f.expr.as_ref(), CoreExpr::Block(_))
}

/// Returns `true` if `program` is a top-level program (`form: @topLevel`), as
/// `fvi` runs one (`VatMains.isTopLevel`).
pub fn is_top_level(program: &CoreProgram) -> bool {
    is_top_level_expr(&program.body)
}

/// Validates the arguments passed to `vat.init(...)` against `program` before
/// any of the program runs (`VatMains.initErrorElseNull`).
///
/// Returns `None` when the arguments fit (always `None` for programs declaring
/// `main`, since `main` checks its own arguments).
pub fn init_error(
    program: &CoreProgram,
    pos_count: usize,
    keyword_names: &[FlanStringAtom],
) -> Option<RuntimeError> {
    init_error_for_flags(
        declares_main(program),
        is_top_level_expr(&program.body),
        pos_count,
        keyword_names,
    )
}

/// Validates `.init(...)` arguments from precomputed `(declares_main, is_top_level)`
/// flags without retaining the original [`CoreProgram`].
pub fn init_error_for_flags(
    has_main: bool,
    top_level: bool,
    pos_count: usize,
    keyword_names: &[FlanStringAtom],
) -> Option<RuntimeError> {
    if has_main {
        return None;
    }

    let is_taken = |key: &FlanStringAtom| -> bool {
        top_level && key.as_ascii().is_some_and(|s| WRITING_KEYS.contains(&s))
    };

    if pos_count != 0 {
        return Some(
            RuntimeError::try_new(Problem::ArgCount {
                callee: FlanStringAtom::from("method"),
                name: Some(FlanStringAtom::from(INIT_NAME)),
                min: BigInt::from(0),
                max: Some(BigInt::from(0)),
                actual: BigInt::from(pos_count),
            })
            .expect("ArgCount fits problem catalog"),
        );
    }

    let mut unknown: Vec<FlanStringAtom> = keyword_names
        .iter()
        .filter(|k| !is_taken(k))
        .cloned()
        .collect();
    if !unknown.is_empty() {
        unknown.sort();
        unknown.dedup();
        return Some(
            RuntimeError::try_new(Problem::KeywordUnknown {
                callee: FlanStringAtom::from("method"),
                name: Some(FlanStringAtom::from(INIT_NAME)),
                keys: unknown,
            })
            .expect("KeywordUnknown fits problem catalog"),
        );
    }

    if top_level {
        for &req in &REQUIRED_WRITING_KEYS {
            if !keyword_names.iter().any(|k| k.as_ascii() == Some(req)) {
                return Some(
                    RuntimeError::try_new(Problem::KeywordMissing {
                        callee: FlanStringAtom::from("method"),
                        name: Some(FlanStringAtom::from(INIT_NAME)),
                        key: FlanStringAtom::from(req),
                    })
                    .expect("KeywordMissing fits problem catalog"),
                );
            }
        }
    }

    None
}

/// Checks that a vat can be made from a program: that if it declares `main`, it has no
/// result of its own.
pub fn check_vat_program(program: &CoreProgram) -> Result<(), AstError> {
    match program.body.as_ref() {
        CoreExpr::Block(body) if declares_main(program) => check_no_result(body),
        _ => Ok(()),
    }
}

/// Checks that the body of a program which declares `main` has no result.
fn check_no_result(body: &CoreBlock) -> Result<(), AstError> {
    let chain = top_level_block_chain(body);
    if chain.last().expect("chain is non-empty").result.is_some() {
        return Err(AstError {
            message: "A program which declares `main` has no result of its own.".to_string(),
        });
    }
    Ok(())
}

/// Desugars `program` into a [`VatProgram`] whose body evaluates to the vat's
/// init function (`VatMains.vatProgramOf`).
///
/// Takes `program` by value and moves its body without recursively cloning
/// `CoreExpr` trees, so arbitrarily deep programs never overflow the native
/// stack. Returns an [`AstError`] if the program declares `main` at top level
/// and also has a `=>` result of its own.
pub fn vat_program_of(program: CoreProgram) -> Result<VatProgram, AstError> {
    let mut used = collect_used_names(&program);
    let is_top = is_top_level_expr(&program.body);
    let has_main = !is_top && declares_main(&program);

    let CoreProgram {
        mut imports,
        mut body,
        doc,
        span,
        ..
    } = program;

    if is_top {
        let CoreExpr::Function(ref mut top_fn_box) = *body else {
            unreachable!();
        };
        let top_fn = std::mem::replace(
            top_fn_box.as_mut(),
            anon_fn(Vec::new(), CoreExpr::Intrinsics),
        );
        let init = top_level_init_of(top_fn, &mut used);

        let has_object = imports.iter().any(|imp| {
            imp.bindings
                .iter()
                .any(|b| b.id.as_ascii() == Some(OBJECT_NAME))
        });
        if !has_object {
            imports.insert(
                0,
                CoreImport {
                    source: FlanStringAtom::from(UNIVERSAL_PRELUDE_SOURCE),
                    namespace: None,
                    bindings: vec![CoreImportBinding {
                        key: FlanStringAtom::from(OBJECT_NAME),
                        id: FlanStringAtom::from(OBJECT_NAME),
                    }],
                    span: None,
                },
            );
        }

        return Ok(VatProgram {
            program: CoreProgram {
                project: None,
                imports,
                module_exports: Vec::new(),
                body: Box::new(CoreExpr::Function(Box::new(init))),
                exports: Vec::new(),
                doc,
                span,
                deferred_class_problems: Vec::new(),
                deferred_unused_problems: Vec::new(),
            },
            is_top_level: true,
            declares_main: false,
        });
    }

    let init = if has_main {
        let CoreExpr::Block(ref mut block_box) = *body else {
            unreachable!();
        };
        let block = std::mem::replace(
            block_box.as_mut(),
            CoreBlock {
                breaker_id: None,
                vars: Vec::new(),
                funcs: Vec::new(),
                statements: Vec::new(),
                result: None,
                result_opt: false,
                span: None,
            },
        );
        main_init_of(block, span.clone(), &mut used)?
    } else {
        anon_fn_with_span(Vec::new(), *body, span.clone())
    };

    Ok(VatProgram {
        program: CoreProgram {
            project: None,
            imports,
            module_exports: Vec::new(),
            body: Box::new(CoreExpr::Function(Box::new(init))),
            exports: Vec::new(),
            doc,
            span,
            deferred_class_problems: Vec::new(),
            deferred_unused_problems: Vec::new(),
        },
        is_top_level: false,
        declares_main: has_main,
    })
}

fn anon_fn(args: Vec<CoreArg>, expr: CoreExpr) -> CoreFunction {
    anon_fn_with_span(args, expr, None)
}

fn anon_fn_with_span(args: Vec<CoreArg>, expr: CoreExpr, span: Option<Span>) -> CoreFunction {
    CoreFunction {
        id: None,
        name: None,
        args,
        result_guard: None,
        expr: Box::new(expr),
        doc: None,
        result_doc: None,
        result_opt: true,
        unused: false,
        span,
    }
}

fn simple_arg(name: FlanStringAtom, kind: CoreArgKind, key: Option<&str>) -> CoreArg {
    CoreArg {
        id: Some(name),
        kind,
        key: key.map(FlanStringAtom::from),
        guard: None,
        doc: None,
        unused: false,
        span: None,
    }
}

fn main_init_of(
    body: CoreBlock,
    span: Option<Span>,
    used: &mut HashSet<FlanStringAtom>,
) -> Result<CoreFunction, AstError> {
    check_no_result(&body)?;

    let args_name = fresh_name("vat args", used);
    let keywords_name = fresh_name("vat keywords", used);

    // `main(...`vat args`, ...: `vat keywords`)` via `intrinsics.message`.
    let op_call_sym = Value::symbol(FlanStringAtom::from("op ()")).expect("op () fits symbol");
    let msg_expr = CoreExpr::call_of(
        CoreExpr::Intrinsics,
        "message",
        vec![
            CoreExpr::literal(op_call_sym, None),
            CoreExpr::var_ref(args_name.clone(), None),
            CoreExpr::var_ref(keywords_name.clone(), None),
        ],
        Vec::new(),
        None,
    );
    let ending = CoreExpr::Call(Box::new(CoreCall {
        target: Box::new(CoreExpr::var_ref(FlanStringAtom::from(MAIN_NAME), None)),
        message: Box::new(msg_expr),
        span: None,
    }));

    let wrapped = body.with_top_level_result(ending, true);
    let arg_decls = vec![
        simple_arg(args_name, CoreArgKind::Rest, None),
        simple_arg(keywords_name, CoreArgKind::KeywordRest, None),
    ];
    Ok(anon_fn_with_span(
        arg_decls,
        CoreExpr::Block(Box::new(wrapped)),
        span,
    ))
}

fn top_level_init_of(top_level: CoreFunction, used: &mut HashSet<FlanStringAtom>) -> CoreFunction {
    let has_item = top_level.args.len() == 2;
    let names = FaceNames::freshened(used);
    let face_block = face_block_of(top_level, &names, has_item);
    let arg_decls = vec![
        simple_arg(
            names.result_file,
            CoreArgKind::Keyword,
            Some(WRITING_KEYS[0]),
        ),
        simple_arg(names.format, CoreArgKind::Keyword, Some(WRITING_KEYS[1])),
        simple_arg(names.print, CoreArgKind::OptKeyword, Some(WRITING_KEYS[2])),
    ];
    anon_fn(arg_decls, CoreExpr::Block(Box::new(face_block)))
}

fn face_template_cached(has_item: bool) -> &'static CoreBlock {
    static NO_ITEM: OnceLock<CoreBlock> = OnceLock::new();
    static WITH_ITEM: OnceLock<CoreBlock> = OnceLock::new();
    if has_item {
        WITH_ITEM.get_or_init(|| parse_face_template(&FaceNames::defaults(), true))
    } else {
        NO_ITEM.get_or_init(|| parse_face_template(&FaceNames::defaults(), false))
    }
}

fn parse_face_template(n: &FaceNames, has_item: bool) -> CoreBlock {
    let body = n.body.as_ascii().expect("ASCII fresh name");
    let mark = n.mark.as_ascii().expect("ASCII fresh name");
    let emit = n.emit.as_ascii().expect("ASCII fresh name");
    let v = n.value.as_ascii().expect("ASCII fresh name");
    let format = n.format.as_ascii().expect("ASCII fresh name");
    let result_file = n.result_file.as_ascii().expect("ASCII fresh name");
    let print = n.print.as_ascii().expect("ASCII fresh name");
    let face = n.face.as_ascii().expect("ASCII fresh name");
    let item = if has_item {
        n.item.as_ascii().expect("ASCII fresh name")
    } else {
        ""
    };
    let sep = if has_item { ", " } else { "" };

    let text = format!(
        "const {body} = {mark}\n\
         const {emit} = fn (?{v}) {{\n\
           if ({v}?) {{\n\
             {format}.write({result_file}, {v}, ...: ({print} ?? {{}}))\n\
           }}\n\
         }}\n\
         class {face} {{\n\
           public run({item}) => ?{body}({emit}{sep}{item})\n\
         }}\n\
         => new {face}()"
    );

    let prelude_scope = prelude_scope_bindings(&[]);
    let empty_top = HashMap::new();
    let surface = parse_program(&text, None, ParseMode::Program, &prelude_scope, &empty_top)
        .expect("internal top-level face template parses");
    let core = lower_program(&surface, &[], None);
    let mut block = match core.body.as_ref() {
        CoreExpr::Block(b) => b.as_ref().clone(),
        _ => unreachable!("face template lowers to Block"),
    };
    strip_block_spans(&mut block);
    block
}

fn face_block_of(top_level: CoreFunction, names: &FaceNames, has_item: bool) -> CoreBlock {
    let mut block = if names.is_defaults() {
        face_template_cached(has_item).clone()
    } else {
        parse_face_template(names, has_item)
    };
    // Replace the placeholder `VarRef(names.mark)` in `vars[0].expr` with `top_level`.
    debug_assert!(matches!(
        block.vars[0].expr.as_ref(),
        CoreExpr::VarRef(vr) if vr.id.name() == Some(&names.mark)
    ));
    *block.vars[0].expr = CoreExpr::Function(Box::new(top_level));
    block
}

/// Iteratively clears every [`Span`] inside `block` (`FlanAst.withoutSpans`).
fn strip_block_spans(root: &mut CoreBlock) {
    enum StripWork<'a> {
        Block(&'a mut CoreBlock),
        Expr(&'a mut CoreExpr),
        Func(&'a mut CoreFunction),
        Class(&'a mut CoreClass),
    }

    let mut stack = vec![StripWork::Block(root)];
    while let Some(item) = stack.pop() {
        match item {
            StripWork::Block(b) => {
                b.span = None;
                for v in &mut b.vars {
                    v.span = None;
                    if let Some(ref mut g) = v.guard {
                        g.span = None;
                    }
                    stack.push(StripWork::Expr(&mut v.expr));
                }
                for d in &mut b.funcs {
                    match d {
                        CoreBlockDef::Function(f) => stack.push(StripWork::Func(f)),
                        CoreBlockDef::Class(c) => stack.push(StripWork::Class(c)),
                    }
                }
                for s in &mut b.statements {
                    match s {
                        CoreBlockStmt::Expr(e) => stack.push(StripWork::Expr(e)),
                        CoreBlockStmt::VarSet(vs) => {
                            vs.span = None;
                            stack.push(StripWork::Expr(&mut vs.expr));
                        }
                    }
                }
                if let Some(ref mut res) = b.result {
                    stack.push(StripWork::Expr(res));
                }
            }
            StripWork::Func(f) => {
                f.span = None;
                for a in &mut f.args {
                    a.span = None;
                    if let Some(ref mut g) = a.guard {
                        g.span = None;
                    }
                }
                match &mut f.result_guard {
                    Some(CoreResultGuard::VarRef(vr)) => vr.span = None,
                    Some(CoreResultGuard::OptionalGuard(og)) => {
                        og.span = None;
                        og.guard.span = None;
                    }
                    Some(CoreResultGuard::VoidGuard(vg)) => vg.span = None,
                    None => {}
                }
                stack.push(StripWork::Expr(&mut f.expr));
            }
            StripWork::Class(c) => {
                c.span = None;
                stack.push(StripWork::Expr(&mut c.superclass));
                for v in c.instance_vars.iter_mut().chain(c.static_vars.iter_mut()) {
                    v.span = None;
                    if let Some(ref mut g) = v.guard {
                        g.span = None;
                    }
                }
                stack.push(StripWork::Func(&mut c.instance_constructor));
                stack.push(StripWork::Func(&mut c.static_constructor));
                for f in c
                    .instance_methods
                    .iter_mut()
                    .chain(c.instance_funcs.iter_mut())
                    .chain(c.static_methods.iter_mut())
                    .chain(c.static_funcs.iter_mut())
                {
                    stack.push(StripWork::Func(f));
                }
            }
            StripWork::Expr(e) => match e {
                CoreExpr::Literal(l) => l.span = None,
                CoreExpr::VarRef(v) => v.span = None,
                CoreExpr::Intrinsics => {}
                CoreExpr::Call(c) => {
                    c.span = None;
                    stack.push(StripWork::Expr(&mut c.target));
                    stack.push(StripWork::Expr(&mut c.message));
                }
                CoreExpr::Message(m) => {
                    m.span = None;
                    for a in &mut m.args {
                        stack.push(StripWork::Expr(a));
                    }
                    for (_, v) in &mut m.keywords {
                        stack.push(StripWork::Expr(v));
                    }
                }
                CoreExpr::VoidWrangler(vw) => {
                    vw.span = None;
                    for op in &mut vw.operands {
                        stack.push(StripWork::Expr(op));
                    }
                }
                CoreExpr::Block(b) => stack.push(StripWork::Block(b)),
                CoreExpr::If(i) => {
                    i.span = None;
                    stack.push(StripWork::Expr(&mut i.test));
                    stack.push(StripWork::Expr(&mut i.then_branch));
                    if let Some(ref mut el) = i.else_branch {
                        stack.push(StripWork::Expr(el));
                    }
                }
                CoreExpr::Loop(l) => {
                    l.span = None;
                    stack.push(StripWork::Expr(&mut l.expr));
                }
                CoreExpr::Function(f) => stack.push(StripWork::Func(f)),
                CoreExpr::Class(c) => stack.push(StripWork::Class(c)),
                CoreExpr::IsVoid(iv) => {
                    iv.span = None;
                    stack.push(StripWork::Expr(&mut iv.expr));
                }
                CoreExpr::GuardCheck(gc) => {
                    gc.span = None;
                    match &mut gc.guard {
                        CoreCheckGuard::VarRef(vr) => vr.span = None,
                        CoreCheckGuard::OptionalGuard(og) => {
                            og.span = None;
                            og.guard.span = None;
                        }
                    }
                    stack.push(StripWork::Expr(&mut gc.expr));
                }
                CoreExpr::Try(t) => {
                    t.span = None;
                    if let Some(ref mut ca) = t.catch_arg {
                        ca.span = None;
                        if let Some(ref mut g) = ca.guard {
                            g.span = None;
                        }
                    }
                    stack.push(StripWork::Expr(&mut t.body));
                    if let Some(ref mut h) = t.handler {
                        stack.push(StripWork::Expr(h));
                    }
                    if let Some(ref mut f) = t.finally_expr {
                        stack.push(StripWork::Expr(f));
                    }
                }
                CoreExpr::Throw(t) => {
                    t.span = None;
                    stack.push(StripWork::Expr(&mut t.problem));
                    if let Some(ref mut k) = t.keywords {
                        stack.push(StripWork::Expr(k));
                    }
                }
                CoreExpr::Super(s) => s.span = None,
                CoreExpr::SuperConstruct(sc) => {
                    sc.span = None;
                    stack.push(StripWork::Expr(&mut sc.args));
                    if let Some(ref mut k) = sc.keywords {
                        stack.push(StripWork::Expr(k));
                    }
                }
                CoreExpr::StaticRef(sr) => {
                    sr.span = None;
                    stack.push(StripWork::Expr(&mut sr.target));
                }
            },
        }
    }
}

/// Generates a fresh name not in `used` and inserts it into `used`
/// (`VatMains.#freshName`).
fn fresh_name(base: &str, used: &mut HashSet<FlanStringAtom>) -> FlanStringAtom {
    let sep = if base.chars().any(char::is_whitespace) {
        " "
    } else {
        ""
    };
    let mut name = FlanStringAtom::from(base);
    let mut n = 2u64;
    while used.contains(&name) {
        name = FlanStringAtom::from(format!("{base}{sep}{n}"));
        n += 1;
    }
    used.insert(name.clone());
    name
}

/// Iteratively collects every symbol / identifier name appearing anywhere in
/// `program` (`VatMains.#namesOf`).
fn collect_used_names(program: &CoreProgram) -> HashSet<FlanStringAtom> {
    enum NameWork<'a> {
        Expr(&'a CoreExpr),
        Func(&'a CoreFunction),
        Class(&'a CoreClass),
        Val(&'a Value),
    }

    let mut names = HashSet::new();
    for imp in &program.imports {
        if let Some(ref ns) = imp.namespace {
            names.insert(ns.clone());
        }
        for b in &imp.bindings {
            names.insert(b.key.clone());
            names.insert(b.id.clone());
        }
    }
    for exp in &program.exports {
        names.insert(exp.clone());
    }

    let mut stack = vec![NameWork::Expr(&program.body)];
    while let Some(item) = stack.pop() {
        match item {
            NameWork::Val(v) => match v {
                Value::Symbol(s) => {
                    names.insert(s.as_atom().clone());
                }
                Value::Pickle(p) => {
                    names.insert(p.tag().clone());
                    stack.push(NameWork::Val(p.payload()));
                }
                Value::Record(r) => {
                    for (k, val) in r.iter() {
                        names.insert(k.clone());
                        stack.push(NameWork::Val(val));
                    }
                }
                Value::Array(a) => {
                    for it in a.items() {
                        if let ArrayItem::Value { value, .. } = it {
                            stack.push(NameWork::Val(value));
                        }
                    }
                }
                Value::Message(m) => {
                    names.insert(m.name().clone());
                    for it in m.args().items() {
                        if let ArrayItem::Value { value, .. } = it {
                            stack.push(NameWork::Val(value));
                        }
                    }
                    for (k, val) in m.keywords().iter() {
                        names.insert(k.clone());
                        stack.push(NameWork::Val(val));
                    }
                }
                _ => {}
            },
            NameWork::Func(f) => {
                if let Some(ref n) = f.id {
                    names.insert(n.clone());
                }
                for a in &f.args {
                    if let Some(ref n) = a.id {
                        names.insert(n.clone());
                    }
                    if let Some(ref k) = a.key {
                        names.insert(k.clone());
                    }
                    if let Some(ref g) = a.guard {
                        names.insert(g.guard_name().clone());
                    }
                }
                if let Some(g) = f.result_guard_ref() {
                    names.insert(g.guard_name().clone());
                }
                stack.push(NameWork::Expr(&f.expr));
            }
            NameWork::Class(c) => {
                if let Some(ref n) = c.id {
                    names.insert(n.clone());
                }
                for v in c.instance_vars.iter().chain(c.static_vars.iter()) {
                    names.insert(v.id.clone());
                    if let Some(ref g) = v.guard {
                        names.insert(g.guard_name().clone());
                    }
                }
                for n in c
                    .final_method_names
                    .iter()
                    .chain(c.static_final_method_names.iter())
                {
                    names.insert(n.clone());
                }
                stack.push(NameWork::Expr(&c.superclass));
                stack.push(NameWork::Func(&c.instance_constructor));
                stack.push(NameWork::Func(&c.static_constructor));
                for f in c
                    .instance_methods
                    .iter()
                    .chain(c.instance_funcs.iter())
                    .chain(c.static_methods.iter())
                    .chain(c.static_funcs.iter())
                {
                    stack.push(NameWork::Func(f));
                }
            }
            NameWork::Expr(e) => match e {
                CoreExpr::Literal(l) => stack.push(NameWork::Val(&l.value)),
                CoreExpr::VarRef(v) => {
                    let name = v.id.name().or_else(|| v.id.var_id()?.name());
                    names.extend(name.cloned());
                }
                CoreExpr::Intrinsics | CoreExpr::Super(_) => {}
                CoreExpr::Call(c) => {
                    stack.push(NameWork::Expr(&c.target));
                    stack.push(NameWork::Expr(&c.message));
                }
                CoreExpr::Message(m) => {
                    names.insert(m.name.clone());
                    for a in &m.args {
                        stack.push(NameWork::Expr(a));
                    }
                    for (k, v) in &m.keywords {
                        names.insert(k.clone());
                        stack.push(NameWork::Expr(v));
                    }
                }
                CoreExpr::VoidWrangler(vw) => {
                    for op in &vw.operands {
                        stack.push(NameWork::Expr(op));
                    }
                }
                CoreExpr::Block(b) => {
                    let breaker_name = b.breaker_id.as_ref().and_then(VarId::name);
                    names.extend(breaker_name.cloned());
                    for v in &b.vars {
                        names.insert(v.id.clone());
                        if let Some(ref g) = v.guard {
                            names.insert(g.guard_name().clone());
                        }
                        stack.push(NameWork::Expr(&v.expr));
                    }
                    for d in &b.funcs {
                        match d {
                            CoreBlockDef::Function(f) => stack.push(NameWork::Func(f)),
                            CoreBlockDef::Class(c) => stack.push(NameWork::Class(c)),
                        }
                    }
                    for s in &b.statements {
                        match s {
                            CoreBlockStmt::Expr(e) => stack.push(NameWork::Expr(e)),
                            CoreBlockStmt::VarSet(vs) => {
                                names.insert(vs.id.clone());
                                stack.push(NameWork::Expr(&vs.expr));
                            }
                        }
                    }
                    if let Some(ref res) = b.result {
                        stack.push(NameWork::Expr(res));
                    }
                }
                CoreExpr::If(i) => {
                    stack.push(NameWork::Expr(&i.test));
                    stack.push(NameWork::Expr(&i.then_branch));
                    if let Some(ref el) = i.else_branch {
                        stack.push(NameWork::Expr(el));
                    }
                }
                CoreExpr::Loop(l) => stack.push(NameWork::Expr(&l.expr)),
                CoreExpr::Function(f) => stack.push(NameWork::Func(f)),
                CoreExpr::Class(c) => stack.push(NameWork::Class(c)),
                CoreExpr::IsVoid(iv) => stack.push(NameWork::Expr(&iv.expr)),
                CoreExpr::GuardCheck(gc) => {
                    names.insert(gc.guard.var_ref().guard_name().clone());
                    stack.push(NameWork::Expr(&gc.expr));
                }
                CoreExpr::Try(t) => {
                    if let Some(ref ca) = t.catch_arg
                        && let Some(ref cn) = ca.id
                    {
                        names.insert(cn.clone());
                    }
                    stack.push(NameWork::Expr(&t.body));
                    if let Some(ref h) = t.handler {
                        stack.push(NameWork::Expr(h));
                    }
                    if let Some(ref f) = t.finally_expr {
                        stack.push(NameWork::Expr(f));
                    }
                }
                CoreExpr::Throw(t) => {
                    stack.push(NameWork::Expr(&t.problem));
                    if let Some(ref k) = t.keywords {
                        stack.push(NameWork::Expr(k));
                    }
                }
                CoreExpr::SuperConstruct(sc) => {
                    stack.push(NameWork::Expr(&sc.args));
                    if let Some(ref k) = sc.keywords {
                        stack.push(NameWork::Expr(k));
                    }
                }
                CoreExpr::StaticRef(sr) => {
                    names.insert(sr.name.clone());
                    stack.push(NameWork::Expr(&sr.target));
                }
            },
        }
    }

    names
}

/// Returns the first occurrence `(name, span)` of each free variable referenced
/// by `program`, in order of first appearance (`FreeVariables.occurrencesOf`).
///
/// The span of each occurrence inherits `program.span.path` when the node's own
/// span has a position (`start`/`length`) without a `path`.
pub fn free_variable_occurrences(program: &CoreProgram) -> Vec<(FlanStringAtom, Option<Span>)> {
    enum FreeWork<'a> {
        Expr(&'a CoreExpr),
        VarDef(&'a CoreVarDef),
        VarSet(&'a CoreVarSet),
        BlockDef(&'a CoreBlockDef),
        BlockStmt(&'a CoreBlockStmt),
        Func(&'a CoreFunction, bool), // (fn_def, binds_own_name)
        Class(&'a CoreClass),
        VarRef(&'a CoreVarRef),
        CheckFree(&'a FlanStringAtom, Option<&'a Span>),
        Declare(FlanStringAtom),
        PushScope,
        PopScope,
    }

    let mut scopes: Vec<HashSet<FlanStringAtom>> = vec![HashSet::new()];
    let root = &mut scopes[0];
    root.insert(FlanStringAtom::from("intrinsics"));
    for imp in &program.imports {
        for b in &imp.bindings {
            root.insert(b.id.clone());
        }
    }

    let mut seen: HashSet<FlanStringAtom> = HashSet::new();
    let mut out: Vec<(FlanStringAtom, Option<Span>)> = Vec::new();
    let prog_path = program.span.as_ref().and_then(|s| s.path.as_ref());

    let stamp = |sp: Option<&Span>| -> Option<Span> {
        let sp = sp?;
        if sp.path.is_none()
            && let Some(p) = prog_path
        {
            Some(Span {
                path: Some(p.clone()),
                start: sp.start,
                length: sp.length,
            })
        } else {
            Some(sp.clone())
        }
    };

    let is_bound = |scopes: &[HashSet<FlanStringAtom>], name: &FlanStringAtom| -> bool {
        scopes.iter().rev().any(|s| s.contains(name))
    };

    let mut stack: Vec<FreeWork<'_>> = match program.body.as_ref() {
        // `Program.body` `Function` binds no own name (`OwnlessFunctions`).
        CoreExpr::Function(f) => vec![FreeWork::Func(f, false)],
        other => vec![FreeWork::Expr(other)],
    };

    while let Some(item) = stack.pop() {
        match item {
            FreeWork::PushScope => scopes.push(HashSet::new()),
            FreeWork::PopScope => {
                scopes.pop();
            }
            FreeWork::Declare(name) => {
                scopes.last_mut().expect("scope exists").insert(name);
            }
            FreeWork::VarRef(vr) => {
                if let Some(name) = vr.id.name()
                    && !is_bound(&scopes, name)
                    && seen.insert(name.clone())
                {
                    out.push((name.clone(), stamp(vr.span.as_ref())));
                }
            }
            FreeWork::VarDef(vd) => {
                // Evaluate guard and expr before declaring `vd.name`.
                stack.push(FreeWork::Declare(vd.id.clone()));
                stack.push(FreeWork::Expr(&vd.expr));
                if let Some(ref g) = vd.guard {
                    stack.push(FreeWork::VarRef(g));
                }
            }
            FreeWork::CheckFree(name, span) => {
                if !is_bound(&scopes, name) && seen.insert(name.clone()) {
                    out.push((name.clone(), stamp(span)));
                }
            }
            FreeWork::VarSet(vs) => {
                // `FreeVariables.js`: visits `vs.expr` before recording `vs.name`.
                stack.push(FreeWork::CheckFree(&vs.id, vs.span.as_ref()));
                stack.push(FreeWork::Expr(&vs.expr));
            }
            FreeWork::BlockDef(def) => match def {
                CoreBlockDef::Function(f) => stack.push(FreeWork::Func(f, true)),
                CoreBlockDef::Class(c) => stack.push(FreeWork::Class(c)),
            },
            FreeWork::BlockStmt(stmt) => match stmt {
                CoreBlockStmt::Expr(e) => stack.push(FreeWork::Expr(e)),
                CoreBlockStmt::VarSet(vs) => stack.push(FreeWork::VarSet(vs)),
            },
            FreeWork::Func(f, binds_own_name) => {
                stack.push(FreeWork::PopScope);
                stack.push(FreeWork::Expr(&f.expr));
                for a in &f.args {
                    if let Some(ref n) = a.id {
                        stack.push(FreeWork::Declare(n.clone()));
                    }
                }
                if binds_own_name {
                    stack.extend(f.id.clone().map(FreeWork::Declare));
                }
                stack.push(FreeWork::PushScope);
                if let Some(g) = f.result_guard_ref() {
                    stack.push(FreeWork::VarRef(g));
                }
                for a in f.args.iter().rev() {
                    if let Some(ref g) = a.guard {
                        stack.push(FreeWork::VarRef(g));
                    }
                }
            }
            FreeWork::Class(c) => {
                stack.push(FreeWork::PopScope);
                for f in c.static_funcs.iter().rev() {
                    stack.push(FreeWork::Func(f, false));
                }
                for f in c.static_methods.iter().rev() {
                    stack.push(FreeWork::Func(f, false));
                }
                for f in c.instance_funcs.iter().rev() {
                    stack.push(FreeWork::Func(f, false));
                }
                for f in c.instance_methods.iter().rev() {
                    stack.push(FreeWork::Func(f, false));
                }
                stack.push(FreeWork::Func(&c.static_constructor, false));
                stack.push(FreeWork::Func(&c.instance_constructor, false));
                for v in c.static_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        stack.push(FreeWork::VarRef(g));
                    }
                }
                for v in c.instance_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        stack.push(FreeWork::VarRef(g));
                    }
                }
                for f in &c.static_funcs {
                    if let Some(ref n) = f.id {
                        stack.push(FreeWork::Declare(n.clone()));
                    }
                }
                for v in &c.static_vars {
                    stack.push(FreeWork::Declare(v.id.clone()));
                }
                for f in &c.instance_funcs {
                    if let Some(ref n) = f.id {
                        stack.push(FreeWork::Declare(n.clone()));
                    }
                }
                for v in &c.instance_vars {
                    stack.push(FreeWork::Declare(v.id.clone()));
                }
                stack.extend(c.id.clone().map(FreeWork::Declare));
                stack.push(FreeWork::Declare(FlanStringAtom::from(CLASS_NAME)));
                stack.push(FreeWork::Declare(FlanStringAtom::from(THIS_NAME)));
                stack.push(FreeWork::PushScope);
                stack.push(FreeWork::Expr(&c.superclass));
            }
            FreeWork::Expr(e) => match e {
                CoreExpr::Literal(_) | CoreExpr::Intrinsics | CoreExpr::Super(_) => {}
                CoreExpr::VarRef(vr) => stack.push(FreeWork::VarRef(vr)),
                CoreExpr::Call(c) => {
                    stack.push(FreeWork::Expr(&c.message));
                    stack.push(FreeWork::Expr(&c.target));
                }
                CoreExpr::Message(m) => {
                    for (_, v) in m.keywords.iter().rev() {
                        stack.push(FreeWork::Expr(v));
                    }
                    for a in m.args.iter().rev() {
                        stack.push(FreeWork::Expr(a));
                    }
                }
                CoreExpr::VoidWrangler(vw) => {
                    for op in vw.operands.iter().rev() {
                        stack.push(FreeWork::Expr(op));
                    }
                }
                CoreExpr::Block(b) => {
                    stack.push(FreeWork::PopScope);
                    if let Some(ref res) = b.result {
                        stack.push(FreeWork::Expr(res));
                    }
                    for stmt in b.statements.iter().rev() {
                        stack.push(FreeWork::BlockStmt(stmt));
                    }
                    for def in b.funcs.iter().rev() {
                        stack.push(FreeWork::BlockDef(def));
                    }
                    for def in &b.funcs {
                        match def {
                            CoreBlockDef::Function(f) => {
                                if let Some(ref n) = f.id {
                                    stack.push(FreeWork::Declare(n.clone()));
                                }
                            }
                            CoreBlockDef::Class(c) => {
                                if let Some(ref n) = c.id {
                                    stack.push(FreeWork::Declare(n.clone()));
                                }
                            }
                        }
                    }
                    for vd in b.vars.iter().rev() {
                        stack.push(FreeWork::VarDef(vd));
                    }
                    stack.push(FreeWork::PushScope);
                }
                CoreExpr::If(i) => {
                    if let Some(ref el) = i.else_branch {
                        stack.push(FreeWork::Expr(el));
                    }
                    stack.push(FreeWork::Expr(&i.then_branch));
                    stack.push(FreeWork::Expr(&i.test));
                }
                CoreExpr::Loop(l) => stack.push(FreeWork::Expr(&l.expr)),
                CoreExpr::Function(f) => stack.push(FreeWork::Func(f, true)),
                CoreExpr::Class(c) => stack.push(FreeWork::Class(c)),
                CoreExpr::IsVoid(iv) => stack.push(FreeWork::Expr(&iv.expr)),
                CoreExpr::GuardCheck(gc) => {
                    stack.push(FreeWork::VarRef(gc.guard.var_ref()));
                    stack.push(FreeWork::Expr(&gc.expr));
                }
                CoreExpr::Try(t) => {
                    if let Some(ref f) = t.finally_expr {
                        stack.push(FreeWork::Expr(f));
                    }
                    if let Some(ref h) = t.handler {
                        if let Some(ref ca) = t.catch_arg
                            && let Some(ref cn) = ca.id
                        {
                            stack.push(FreeWork::PopScope);
                            stack.push(FreeWork::Expr(h));
                            stack.push(FreeWork::Declare(cn.clone()));
                            stack.push(FreeWork::PushScope);
                        } else {
                            stack.push(FreeWork::Expr(h));
                        }
                    }
                    stack.push(FreeWork::Expr(&t.body));
                }
                CoreExpr::Throw(t) => {
                    if let Some(ref k) = t.keywords {
                        stack.push(FreeWork::Expr(k));
                    }
                    stack.push(FreeWork::Expr(&t.problem));
                }
                CoreExpr::SuperConstruct(sc) => {
                    if let Some(ref k) = sc.keywords {
                        stack.push(FreeWork::Expr(k));
                    }
                    stack.push(FreeWork::Expr(&sc.args));
                }
                CoreExpr::StaticRef(sr) => stack.push(FreeWork::Expr(&sr.target)),
            },
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use flan_ast::Id;
    use flan_ast::core_ast::{CoreArgKind, CoreExpr};
    use flan_util::FlanStringAtom;

    use crate::lower::{lower_program, prelude_scope_bindings};
    use crate::parser::{ParseMode, ParseOptions, parse_program_with_options};

    use super::{
        declares_main, free_variable_occurrences, init_error, is_top_level, vat_program_of,
    };

    fn parse_core(
        src: &str,
        mode: ParseMode,
        item_name: Option<&str>,
    ) -> flan_ast::core_ast::CoreProgram {
        let prelude = prelude_scope_bindings(&[]);
        let top = HashMap::new();
        let surface = parse_program_with_options(
            src,
            Some(&"test.flan".into()),
            mode,
            &prelude,
            &top,
            ParseOptions::default(),
        )
        .expect("test program parses");
        let item = item_name.map(FlanStringAtom::from);
        let top_level_item = if mode == ParseMode::TopLevel {
            Some(item.as_ref())
        } else {
            None
        };
        lower_program(&surface, &[], top_level_item)
    }

    #[test]
    fn desugars_plain_main_and_top_level_programs() {
        // Plain program: init takes no args.
        let plain = parse_core("=> 21 * 2", ParseMode::Program, None);
        assert!(!declares_main(&plain));
        assert!(!is_top_level(&plain));
        let plain_vp = vat_program_of(plain).expect("plain desugars");
        assert!(!plain_vp.is_top_level);
        assert!(plain_vp.init_fn().args.is_empty());
        assert!(plain_vp.top_level_parts().is_none());

        // Program declaring `main`: init takes rest + keywordRest.
        let with_main = parse_core("const k = 1\nfn main(x) => x + k", ParseMode::Program, None);
        assert!(declares_main(&with_main));
        assert!(!is_top_level(&with_main));
        let main_vp = vat_program_of(with_main).expect("main desugars");
        assert!(!main_vp.is_top_level);
        assert_eq!(main_vp.init_fn().args.len(), 2);
        assert_eq!(main_vp.init_fn().args[0].kind, CoreArgKind::Rest);
        assert_eq!(main_vp.init_fn().args[1].kind, CoreArgKind::KeywordRest);

        // Program declaring `main` AND a `=>` result is rejected.
        let bad_main = parse_core("fn main() => 1\n=> 2", ParseMode::Program, None);
        assert!(declares_main(&bad_main));
        let err = vat_program_of(bad_main).unwrap_err();
        assert_eq!(
            err.message,
            "A program which declares `main` has no result of its own."
        );

        // Top-level program with itemName.
        let top = parse_core("it + 1; it * 10", ParseMode::TopLevel, Some("it"));
        assert!(!declares_main(&top));
        assert!(is_top_level(&top));
        let top_vp = vat_program_of(top).expect("top-level desugars");
        assert!(top_vp.is_top_level);
        assert_eq!(top_vp.init_fn().args.len(), 3);
        let (body_fn, emit_fn, face_cls) = top_vp.top_level_parts().expect("top-level parts");
        assert_eq!(body_fn.args.len(), 2);
        assert_eq!(emit_fn.args.len(), 1);
        assert_eq!(face_cls.instance_methods.len(), 1);
        assert!(top_vp.program.imports.iter().any(|imp| {
            imp.bindings
                .iter()
                .any(|b| b.id.as_ascii() == Some("Object"))
        }));
    }

    #[test]
    fn freshens_colliding_names_in_main_and_top_level_desugaring() {
        let colliding_main = parse_core(
            "const #ident(\"vat args\") = 1\nfn main(x) => x + #ident(\"vat args\")",
            ParseMode::Program,
            None,
        );
        let vp = vat_program_of(colliding_main).expect("colliding main desugars");
        assert_eq!(
            vp.init_fn().args[0]
                .id
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("vat args 2")
        );
        assert_eq!(
            vp.init_fn().args[1]
                .id
                .as_ref()
                .and_then(FlanStringAtom::as_ascii),
            Some("vat keywords")
        );

        let colliding_top = parse_core("vatBody + VatFace + vatEmit", ParseMode::TopLevel, None);
        let top_vp = vat_program_of(colliding_top).expect("colliding top-level desugars");
        let (_, _, face_cls) = top_vp.top_level_parts().expect("parts");
        assert_eq!(
            face_cls.id.as_ref().and_then(FlanStringAtom::as_ascii),
            Some("VatFace2")
        );
        let CoreExpr::Block(face_block) = top_vp.init_fn().expr.as_ref() else {
            unreachable!();
        };
        assert_eq!(face_block.vars[0].id.as_ascii(), Some("vatBody2"));
        assert_eq!(face_block.vars[1].id.as_ascii(), Some("vatEmit2"));
    }

    #[test]
    fn validates_init_arguments_in_canonical_order() {
        let plain = parse_core("=> 1", ParseMode::Program, None);
        assert!(init_error(&plain, 0, &[]).is_none());
        assert_eq!(
            init_error(&plain, 1, &[])
                .unwrap()
                .message()
                .unwrap()
                .as_ascii(),
            Some("Method `.init()` takes 0 arguments; got 1.")
        );
        assert_eq!(
            init_error(
                &plain,
                0,
                &[FlanStringAtom::from("b"), FlanStringAtom::from("a")]
            )
            .unwrap()
            .message()
            .unwrap()
            .as_ascii(),
            Some("Method `.init()` does not take the keyword arguments `a` and `b`.")
        );

        let top = parse_core("1", ParseMode::TopLevel, None);
        assert_eq!(
            init_error(&top, 0, &[])
                .unwrap()
                .message()
                .unwrap()
                .as_ascii(),
            Some("Method `.init()` requires the keyword argument `resultFile`.")
        );
        assert_eq!(
            init_error(&top, 0, &[FlanStringAtom::from("resultFile")])
                .unwrap()
                .message()
                .unwrap()
                .as_ascii(),
            Some("Method `.init()` requires the keyword argument `format`.")
        );
        assert!(
            init_error(
                &top,
                0,
                &[
                    FlanStringAtom::from("resultFile"),
                    FlanStringAtom::from("format")
                ]
            )
            .is_none()
        );
        assert!(
            init_error(
                &top,
                0,
                &[
                    FlanStringAtom::from("resultFile"),
                    FlanStringAtom::from("format"),
                    FlanStringAtom::from("print"),
                ]
            )
            .is_none()
        );

        let with_main = parse_core("fn main(x) => x", ParseMode::Program, None);
        assert!(init_error(&with_main, 3, &[FlanStringAtom::from("anything")]).is_none());
    }

    #[test]
    fn collects_free_variable_occurrences_in_order_with_program_path() {
        let prog = parse_core("b + a + b", ParseMode::Program, None);
        let occs = free_variable_occurrences(&prog);
        let names: Vec<&str> = occs.iter().filter_map(|(n, _)| n.as_ascii()).collect();
        assert_eq!(names, vec!["b", "a"]);
        assert_eq!(
            occs[0].1.as_ref().and_then(|s| s.path.clone()),
            Some("test.flan".into())
        );

        let checked = parse_core("(b :: g) + (a :: ?b)", ParseMode::Program, None);
        let checked_occs = free_variable_occurrences(&checked);
        let checked_names: Vec<&str> = checked_occs
            .iter()
            .filter_map(|(n, _)| n.as_ascii())
            .collect();
        assert_eq!(checked_names, vec!["b", "g", "a"]);

        let top = parse_core("it + rate; it * tax", ParseMode::TopLevel, Some("it"));
        let top_occs = free_variable_occurrences(&top);
        let top_names: Vec<&str> = top_occs.iter().filter_map(|(n, _)| n.as_ascii()).collect();
        assert_eq!(top_names, vec!["rate", "tax"]);
    }

    #[test]
    fn identifies_outermost_call_for_main_and_top_level_only() {
        let plain = parse_core("=> 1 + 2", ParseMode::Program, None);
        let plain_vp = vat_program_of(plain).expect("plain desugars");
        assert!(plain_vp.outermost_call().is_none());

        let with_main = parse_core("fn main(x) => x", ParseMode::Program, None);
        let main_vp = vat_program_of(with_main).expect("main desugars");
        let main_call = main_vp.outermost_call().expect("main outermost call");
        assert!(matches!(
            main_call.target.as_ref(),
            CoreExpr::VarRef(vr) if vr.id == Id::from("main")
        ));

        let top = parse_core("1 + 2", ParseMode::TopLevel, None);
        let top_vp = vat_program_of(top).expect("top-level desugars");
        let top_call = top_vp.outermost_call().expect("top-level outermost call");
        assert!(matches!(
            top_call.target.as_ref(),
            CoreExpr::VarRef(vr) if vr.id == Id::from("vatBody")
        ));

        // A spanless plain program whose result is a call to a `const main`
        // (not a `fn main` declaration) must NOT be mistaken for a desugared
        // `main` outermost call.
        let mut spanless_const_main = parse_core(
            "const main = fn () => 1\n=> main()",
            ParseMode::Program,
            None,
        );
        // Strip all spans to match an AST built without spans.
        strip_spans_for_test(&mut spanless_const_main);
        let const_main_vp = vat_program_of(spanless_const_main).expect("const main desugars");
        assert!(!const_main_vp.declares_main);
        assert!(const_main_vp.outermost_call().is_none());
    }

    fn strip_spans_for_test(prog: &mut super::CoreProgram) {
        prog.span = None;
        let mut stack: Vec<&mut CoreExpr> = vec![prog.body.as_mut()];
        while let Some(expr) = stack.pop() {
            match expr {
                CoreExpr::Block(b) => {
                    b.span = None;
                    for v in &mut b.vars {
                        v.span = None;
                        stack.push(v.expr.as_mut());
                    }
                    for s in &mut b.statements {
                        match s {
                            super::CoreBlockStmt::Expr(e) => stack.push(e),
                            super::CoreBlockStmt::VarSet(vs) => {
                                vs.span = None;
                                stack.push(vs.expr.as_mut());
                            }
                        }
                    }
                    if let Some(r) = b.result.as_deref_mut() {
                        stack.push(r);
                    }
                }
                CoreExpr::Call(c) => {
                    c.span = None;
                    stack.push(c.target.as_mut());
                    stack.push(c.message.as_mut());
                }
                CoreExpr::Message(m) => {
                    m.span = None;
                    for a in &mut m.args {
                        stack.push(a);
                    }
                }
                CoreExpr::VarRef(v) => v.span = None,
                CoreExpr::Function(f) => {
                    f.span = None;
                    stack.push(f.expr.as_mut());
                }
                CoreExpr::Literal(l) => l.span = None,
                _ => {}
            }
        }
    }
    #[test]
    fn desugars_and_drops_50k_term_program_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let mut src = String::from("=> 1");
                for _ in 0..50_000 {
                    src.push_str("+1");
                }
                let prog = parse_core(&src, ParseMode::Program, None);
                let vp = vat_program_of(prog).expect("50k plain program desugars");
                drop(vp);

                let mut main_src = String::from("fn main() => 1");
                for _ in 0..50_000 {
                    main_src.push_str("+1");
                }
                let main_prog = parse_core(&main_src, ParseMode::Program, None);
                let main_vp = vat_program_of(main_prog).expect("50k main program desugars");
                assert!(main_vp.outermost_call().is_some());
                drop(main_vp);

                let mut top_src = String::from("1");
                for _ in 0..50_000 {
                    top_src.push_str("+1");
                }
                let top_prog = parse_core(&top_src, ParseMode::TopLevel, None);
                let top_vp = vat_program_of(top_prog).expect("50k top-level program desugars");
                assert!(top_vp.outermost_call().is_some());
                drop(top_vp);
            })
            .expect("spawn 1 MiB stack thread");
        handle
            .join()
            .expect("50k-term vat_program_of + drop succeeded on 1 MiB stack");
    }

    #[test]
    fn gives_program_span_to_init_function_which_runs_its_code() {
        for text in ["=> 1", "fn main() => 1"] {
            let program = parse_core(text, ParseMode::Program, None);
            let prog_span = program.span.clone();
            assert!(prog_span.is_some());
            let vp = vat_program_of(program).expect("desugars");
            assert_eq!(vp.init_fn().span, prog_span);
        }
        let top = parse_core("1", ParseMode::TopLevel, None);
        let top_vp = vat_program_of(top).expect("top-level desugars");
        assert!(top_vp.init_fn().span.is_none());
    }
}
