//! Full `Value -> CoreAst` entry points (`FlanAst.fromValue`,
//! `FlanAst.expressionFromValue`, `FlanAst.programFromValue`), combining
//! `flan_ast::core_ast::from_value`'s structural reader with `flan-parse`'s
//! five whole-tree static checks (`LoopBreaks`, `IgnoredResults`,
//! `ClassChecks`, `OwnDeclarationUses`, `UnusedBindings`) and iterative
//! AST-path resolution on error.

use flan_ast::core_ast::{
    AstError, CoreArg, CoreBlockDef, CoreBlockStmt, CoreCheckGuard, CoreClass, CoreClassVar,
    CoreExpr, CoreFunction, CoreImport, CoreNode, CoreProgram, CoreResultGuard, CoreVarDef,
    CoreVarRef, CoreVarSet, PathStep, err_wrong_kind, has_top_result, read_expr_structure,
    read_node_structure, read_program_structure, read_program_structure_with_stand_ins,
    read_program_structure_without_paths,
};
use flan_ast::{NotInProject, StandIns};
use flan_data_model::Value;
use flan_util::{FlanStringAtom, Span};

use crate::check::{
    CoreCheckOptions, CoreCheckProblem, NodePtr, check_core_escape_targets_node,
    check_core_ignored_results_node, check_core_loop_breaks_node,
    check_core_own_declaration_uses_node, check_core_unused_bindings_node,
};
use crate::class_checks::check_core_classes_node;

/// Reads any canonical Flan AST node from `value` and runs all five whole-tree
/// static checks (`FlanAst.fromValue`).
pub fn node_from_value(value: &Value) -> Result<CoreNode, AstError> {
    let node = read_node_structure(value)?;
    check_core_node_for_ast(&node)?;
    Ok(node)
}

/// Reads a canonical Flan AST expression from `value` and runs all five
/// whole-tree static checks (`FlanAst.expressionFromValue`).
pub fn expr_from_value(value: &Value) -> Result<CoreExpr, AstError> {
    let expr = read_expr_structure(value)?;
    let node = CoreNode::Expr(expr);
    check_core_node_for_ast(&node)?;
    match node {
        CoreNode::Expr(e) => Ok(e),
        _ => unreachable!(),
    }
}

/// Reads a canonical Flan AST [`CoreProgram`] from `value` and runs all five
/// whole-tree static checks (`FlanAst.programFromValue`).
pub fn program_from_value(value: &Value) -> Result<CoreProgram, AstError> {
    checked_program(read_program_structure(value)?)
}

/// Reads a program's AST, as [`program_from_value`] does, from a copy of a value
/// which has these stand-ins for the objects in it.
pub fn program_from_value_with_stand_ins(
    value: &Value,
    stand_ins: &StandIns,
) -> Result<CoreProgram, AstError> {
    checked_program(read_program_structure_with_stand_ins(value, stand_ins)?)
}

/// Runs the whole-tree checks on a program whose structure is read.
fn checked_program(program: CoreProgram) -> Result<CoreProgram, AstError> {
    let node = CoreNode::Program(Box::new(program));
    check_core_node_for_ast(&node)?;
    match node {
        CoreNode::Program(p) => Ok(*p),
        _ => unreachable!(),
    }
}

/// Gets the path which the span of a program's AST has, given as a value, if it has
/// one, and the value is such an AST.
pub fn path_of_program_value(value: &Value) -> Option<FlanStringAtom> {
    let Value::Pickle(program) = value else {
        return None;
    };
    let Value::Record(fields) = program.payload() else {
        return None;
    };
    let Some(Value::Record(span)) = fields.get(&FlanStringAtom::from("span")) else {
        return None;
    };
    match span.get(&FlanStringAtom::from("path")) {
        Some(Value::String(path)) => Some(path.to_atom()),
        _ => None,
    }
}

/// Reads a program's AST from a value, as [`program_from_value`] does, with one
/// path for every location in it, whatever the spans of the AST have
/// (`FlanAst.withOnePath`).
pub fn program_from_value_at(
    value: &Value,
    path: Option<&FlanStringAtom>,
) -> Result<CoreProgram, AstError> {
    let mut program = checked_program(read_program_structure_without_paths(value)?)?;
    program.span.get_or_insert_with(Span::default).path = path.cloned();
    Ok(program)
}

/// Reads a module's AST from a value (`FlanAst.moduleFromValue`): as
/// [`program_from_value`] does, with the further rules that it declares no
/// project, and that its body is a block with no result at its top level, whether
/// or not it has `exports`. Every location in it has the given path, whatever the
/// spans of the AST have.
pub fn module_from_value(
    value: &Value,
    path: Option<&FlanStringAtom>,
) -> Result<CoreProgram, AstError> {
    let program = checked_program(read_program_structure_without_paths(value)?)?;
    let mut program = check_no_project(program, NotInProject::Module)?;
    if !matches!(*program.body, CoreExpr::Block(_)) {
        return Err(err_wrong_kind(
            Some(&[PathStep::Static("body")]),
            "a module's `body` to be a `Block`",
            program.body.kind().spec().name,
        ));
    }
    if has_top_result(&program.body) {
        return Err(AstError::with_path_text(
            "the root",
            "A module has no result at its top level.",
        ));
    }
    program.span.get_or_insert_with(Span::default).path = path.cloned();
    Ok(program)
}

/// Checks that a program other than a project file does not declare a project,
/// and does not export modules either, unless it is a module itself
/// (`FlanAst.checkNoProject`), and gives the program.
pub fn check_no_project(program: CoreProgram, kind: NotInProject) -> Result<CoreProgram, AstError> {
    if program.project.is_some() {
        Err(AstError::with_path_text("`project`", kind.message()))
    } else if !program.module_exports.is_empty()
        && let Some(message) = kind.module_export_message()
    {
        Err(AstError::with_path_text("`moduleExports`", message))
    } else {
        Ok(program)
    }
}

/// Runs the whole-tree static checks (`LoopBreaks`, `EscapeTargets`, `IgnoredResults`,
/// `ClassChecks`, `OwnDeclarationUses`, `UnusedBindings`) on `root` in exact
/// JS `AstReader.#checked` order, resolving the offending node's AST path
/// only if a check fails.
pub fn check_core_node_for_ast(root: &CoreNode) -> Result<(), AstError> {
    let res = check_core_loop_breaks_node(root)
        .and_then(|()| check_core_escape_targets_node(root))
        .and_then(|()| check_core_ignored_results_node(root))
        .and_then(|()| {
            let first = check_core_classes_node(root, &[]).into_iter().next();
            first.map_or(Ok(()), |found| Err(found.problem))
        })
        .and_then(|()| check_core_own_declaration_uses_node(root))
        .and_then(|()| check_core_unused_bindings_node(root, CoreCheckOptions::default()));

    match res {
        Ok(()) => Ok(()),
        Err(problem) => Err(problem_to_ast_error(root, problem)),
    }
}

#[cold]
fn problem_to_ast_error(root: &CoreNode, problem: CoreCheckProblem) -> AstError {
    let path = problem
        .target
        .and_then(|target| find_path_to_node(root, target));
    AstError::at_path(path.as_deref(), &problem.message)
}

/// Iteratively locates `target` inside `root` in `AstWalk` order, returning
/// the exact sequence of [`PathStep`]s from `root` to `target`.
#[cold]
fn find_path_to_node(root: &CoreNode, target: NodePtr) -> Option<Vec<PathStep>> {
    enum Work<'a> {
        Node(&'a CoreNode),
        Program(&'a CoreProgram),
        Import(&'a CoreImport),
        Expr(&'a CoreExpr),
        VarRef(&'a CoreVarRef),
        VarDef(&'a CoreVarDef),
        VarSet(&'a CoreVarSet),
        BlockDef(&'a CoreBlockDef),
        BlockStmt(&'a CoreBlockStmt),
        Func(&'a CoreFunction),
        Class(&'a CoreClass),
        ClassVar(&'a CoreClassVar),
        Arg(&'a CoreArg),
        ResultGuard(&'a CoreResultGuard),
        CheckGuard(&'a CoreCheckGuard),
        Push(PathStep),
        Pop(usize),
    }

    fn push_child<'a>(stack: &mut Vec<Work<'a>>, steps: &[PathStep], work: Work<'a>) {
        if !steps.is_empty() {
            stack.push(Work::Pop(steps.len()));
            stack.push(work);
            for s in steps.iter().rev() {
                stack.push(Work::Push(s.clone()));
            }
        } else {
            stack.push(work);
        }
    }

    let mut path: Vec<PathStep> = Vec::new();
    let mut stack: Vec<Work<'_>> = vec![Work::Node(root)];

    while let Some(item) = stack.pop() {
        match item {
            Work::Push(s) => path.push(s),
            Work::Pop(n) => {
                let nl = path.len().saturating_sub(n);
                path.truncate(nl);
            }
            Work::Node(n) => match n {
                CoreNode::Program(p) => stack.push(Work::Program(p)),
                CoreNode::Import(imp) => stack.push(Work::Import(imp)),
                // No check is of one.
                CoreNode::ModuleExport(_) => {}
                CoreNode::Arg(a) => stack.push(Work::Arg(a)),
                CoreNode::ClassVar(cv) => stack.push(Work::ClassVar(cv)),
                CoreNode::VarDef(vd) => stack.push(Work::VarDef(vd)),
                CoreNode::VarSet(vs) => stack.push(Work::VarSet(vs)),
                CoreNode::OptionalGuard(og) => {
                    push_child(
                        &mut stack,
                        &[PathStep::Static("guard")],
                        Work::VarRef(&og.guard),
                    );
                }
                CoreNode::VoidGuard(_) => {}
                CoreNode::Expr(e) => stack.push(Work::Expr(e)),
            },
            Work::Program(p) => {
                push_child(&mut stack, &[PathStep::Static("body")], Work::Expr(&p.body));
                for (i, imp) in p.imports.iter().enumerate().rev() {
                    push_child(
                        &mut stack,
                        &[PathStep::Static("imports"), PathStep::Index(i)],
                        Work::Import(imp),
                    );
                }
            }
            Work::Import(imp) => {
                if target == NodePtr::Import(imp) {
                    return Some(path);
                }
            }
            Work::VarRef(vr) => {
                if target == NodePtr::VarRef(vr) {
                    return Some(path);
                }
            }
            Work::Arg(a) => {
                if target == NodePtr::Arg(a) {
                    return Some(path);
                }
                if let Some(ref g) = a.guard {
                    push_child(&mut stack, &[PathStep::Static("guard")], Work::VarRef(g));
                }
            }
            Work::ClassVar(cv) => {
                if target == NodePtr::ClassVar(cv) {
                    return Some(path);
                }
                if let Some(ref g) = cv.guard {
                    push_child(&mut stack, &[PathStep::Static("guard")], Work::VarRef(g));
                }
            }
            Work::VarDef(vd) => {
                if target == NodePtr::VarDef(vd) {
                    return Some(path);
                }
                push_child(
                    &mut stack,
                    &[PathStep::Static("expr")],
                    Work::Expr(&vd.expr),
                );
                if let Some(ref g) = vd.guard {
                    push_child(&mut stack, &[PathStep::Static("guard")], Work::VarRef(g));
                }
            }
            Work::VarSet(vs) => {
                if target == NodePtr::VarSet(vs) {
                    return Some(path);
                }
                push_child(
                    &mut stack,
                    &[PathStep::Static("expr")],
                    Work::Expr(&vs.expr),
                );
            }
            Work::BlockDef(def) => {
                if target == NodePtr::BlockDef(def) {
                    return Some(path);
                }
                match def {
                    CoreBlockDef::Function(f) => stack.push(Work::Func(f)),
                    CoreBlockDef::Class(c) => stack.push(Work::Class(c)),
                }
            }
            Work::BlockStmt(st) => match st {
                CoreBlockStmt::Expr(e) => stack.push(Work::Expr(e)),
                CoreBlockStmt::VarSet(vs) => stack.push(Work::VarSet(vs)),
            },
            Work::ResultGuard(rg) => match rg {
                CoreResultGuard::VarRef(vr) => stack.push(Work::VarRef(vr)),
                CoreResultGuard::OptionalGuard(og) => {
                    push_child(
                        &mut stack,
                        &[PathStep::Static("guard")],
                        Work::VarRef(&og.guard),
                    );
                }
                CoreResultGuard::VoidGuard(_) => {}
            },
            Work::CheckGuard(cg) => match cg {
                CoreCheckGuard::VarRef(vr) => stack.push(Work::VarRef(vr)),
                CoreCheckGuard::OptionalGuard(og) => {
                    push_child(
                        &mut stack,
                        &[PathStep::Static("guard")],
                        Work::VarRef(&og.guard),
                    );
                }
            },
            Work::Func(f) => {
                if target == NodePtr::Function(f) {
                    return Some(path);
                }
                push_child(&mut stack, &[PathStep::Static("expr")], Work::Expr(&f.expr));
                if let Some(ref rg) = f.result_guard {
                    push_child(
                        &mut stack,
                        &[PathStep::Static("resultGuard")],
                        Work::ResultGuard(rg),
                    );
                }
                for (i, a) in f.args.iter().enumerate().rev() {
                    push_child(
                        &mut stack,
                        &[PathStep::Static("args"), PathStep::Index(i)],
                        Work::Arg(a),
                    );
                }
            }
            Work::Class(c) => {
                for (i, f) in c.static_funcs.iter().enumerate().rev() {
                    push_child(
                        &mut stack,
                        &[PathStep::Static("staticFuncs"), PathStep::Index(i)],
                        Work::Func(f),
                    );
                }
                for (i, m) in c.static_methods.iter().enumerate().rev() {
                    push_child(
                        &mut stack,
                        &[PathStep::Static("staticMethods"), PathStep::Index(i)],
                        Work::Func(m),
                    );
                }
                push_child(
                    &mut stack,
                    &[PathStep::Static("staticConstructor")],
                    Work::Func(&c.static_constructor),
                );
                for (i, v) in c.static_vars.iter().enumerate().rev() {
                    push_child(
                        &mut stack,
                        &[PathStep::Static("staticVars"), PathStep::Index(i)],
                        Work::ClassVar(v),
                    );
                }
                for (i, f) in c.instance_funcs.iter().enumerate().rev() {
                    push_child(
                        &mut stack,
                        &[PathStep::Static("instanceFuncs"), PathStep::Index(i)],
                        Work::Func(f),
                    );
                }
                for (i, m) in c.instance_methods.iter().enumerate().rev() {
                    push_child(
                        &mut stack,
                        &[PathStep::Static("instanceMethods"), PathStep::Index(i)],
                        Work::Func(m),
                    );
                }
                push_child(
                    &mut stack,
                    &[PathStep::Static("instanceConstructor")],
                    Work::Func(&c.instance_constructor),
                );
                for (i, v) in c.instance_vars.iter().enumerate().rev() {
                    push_child(
                        &mut stack,
                        &[PathStep::Static("instanceVars"), PathStep::Index(i)],
                        Work::ClassVar(v),
                    );
                }
                push_child(
                    &mut stack,
                    &[PathStep::Static("superclass")],
                    Work::Expr(&c.superclass),
                );
            }
            Work::Expr(expr) => {
                if target == NodePtr::Expr(expr) {
                    return Some(path);
                }
                match expr {
                    CoreExpr::Literal(_) | CoreExpr::Intrinsics | CoreExpr::Super(_) => {}
                    CoreExpr::VarRef(vr) => {
                        if target == NodePtr::VarRef(vr.as_ref()) {
                            return Some(path);
                        }
                    }
                    CoreExpr::Call(c) => {
                        push_child(
                            &mut stack,
                            &[PathStep::Static("message")],
                            Work::Expr(&c.message),
                        );
                        push_child(
                            &mut stack,
                            &[PathStep::Static("target")],
                            Work::Expr(&c.target),
                        );
                    }
                    CoreExpr::Message(m) => {
                        for (i, (_, v)) in m.keywords.iter().enumerate().rev() {
                            push_child(
                                &mut stack,
                                &[PathStep::Static("keywords"), PathStep::Index(i * 2 + 1)],
                                Work::Expr(v),
                            );
                        }
                        for (i, a) in m.args.iter().enumerate().rev() {
                            push_child(
                                &mut stack,
                                &[PathStep::Static("args"), PathStep::Index(i)],
                                Work::Expr(a),
                            );
                        }
                    }
                    CoreExpr::VoidWrangler(vw) => {
                        for (i, op) in vw.operands.iter().enumerate().rev() {
                            push_child(
                                &mut stack,
                                &[PathStep::Static("operands"), PathStep::Index(i)],
                                Work::Expr(op),
                            );
                        }
                    }
                    CoreExpr::Block(b) => {
                        if let Some(ref res) = b.result {
                            push_child(&mut stack, &[PathStep::Static("result")], Work::Expr(res));
                        }
                        for (i, st) in b.statements.iter().enumerate().rev() {
                            push_child(
                                &mut stack,
                                &[PathStep::Static("statements"), PathStep::Index(i)],
                                Work::BlockStmt(st),
                            );
                        }
                        for (i, f) in b.funcs.iter().enumerate().rev() {
                            push_child(
                                &mut stack,
                                &[PathStep::Static("funcs"), PathStep::Index(i)],
                                Work::BlockDef(f),
                            );
                        }
                        for (i, v) in b.vars.iter().enumerate().rev() {
                            push_child(
                                &mut stack,
                                &[PathStep::Static("vars"), PathStep::Index(i)],
                                Work::VarDef(v),
                            );
                        }
                    }
                    CoreExpr::If(i) => {
                        if let Some(ref eb) = i.else_branch {
                            push_child(&mut stack, &[PathStep::Static("else")], Work::Expr(eb));
                        }
                        push_child(
                            &mut stack,
                            &[PathStep::Static("then")],
                            Work::Expr(&i.then_branch),
                        );
                        push_child(&mut stack, &[PathStep::Static("test")], Work::Expr(&i.test));
                    }
                    CoreExpr::Loop(l) => {
                        push_child(&mut stack, &[PathStep::Static("expr")], Work::Expr(&l.expr));
                    }
                    CoreExpr::IsVoid(iv) => {
                        push_child(
                            &mut stack,
                            &[PathStep::Static("expr")],
                            Work::Expr(&iv.expr),
                        );
                    }
                    CoreExpr::GuardCheck(gc) => {
                        push_child(
                            &mut stack,
                            &[PathStep::Static("guard")],
                            Work::CheckGuard(&gc.guard),
                        );
                        push_child(
                            &mut stack,
                            &[PathStep::Static("expr")],
                            Work::Expr(&gc.expr),
                        );
                    }
                    CoreExpr::StaticRef(sr) => {
                        push_child(
                            &mut stack,
                            &[PathStep::Static("target")],
                            Work::Expr(&sr.target),
                        );
                    }
                    CoreExpr::SuperConstruct(sc) => {
                        if let Some(ref kw) = sc.keywords {
                            push_child(&mut stack, &[PathStep::Static("keywords")], Work::Expr(kw));
                        }
                        push_child(
                            &mut stack,
                            &[PathStep::Static("args")],
                            Work::Expr(&sc.args),
                        );
                    }
                    CoreExpr::Throw(t) => {
                        if let Some(ref kw) = t.keywords {
                            push_child(&mut stack, &[PathStep::Static("keywords")], Work::Expr(kw));
                        }
                        push_child(
                            &mut stack,
                            &[PathStep::Static("problem")],
                            Work::Expr(&t.problem),
                        );
                    }
                    CoreExpr::Try(t) => {
                        if let Some(ref fin) = t.finally_expr {
                            push_child(&mut stack, &[PathStep::Static("finally")], Work::Expr(fin));
                        }
                        if let Some(ref h) = t.handler {
                            push_child(&mut stack, &[PathStep::Static("handler")], Work::Expr(h));
                        }
                        if let Some(ref ca) = t.catch_arg {
                            push_child(&mut stack, &[PathStep::Static("catchArg")], Work::Arg(ca));
                        }
                        push_child(&mut stack, &[PathStep::Static("body")], Work::Expr(&t.body));
                    }
                    CoreExpr::Function(f) => stack.push(Work::Func(f)),
                    CoreExpr::Class(c) => stack.push(Work::Class(c)),
                }
            }
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use flan_ast::core_ast::{
        CoreCall, CoreExpr, CoreLiteral, CoreMessage, CoreNode, CoreProgram, core_program_to_value,
    };
    use flan_data_model::Value;
    use flan_fval1::parse_value;
    use flan_util::Span;

    use super::{expr_from_value, node_from_value, program_from_value};

    fn parse_fval(s: &str) -> Value {
        parse_value(s, Some(&"test.fval1".into())).expect("valid fval1 test fixture")
    }

    #[test]
    fn reads_standalone_nodes_and_expressions() {
        let arg_val = parse_fval("fval1: #core.flan.ast.Arg@1 { id: @x, kind: @required }");
        assert!(matches!(node_from_value(&arg_val), Ok(CoreNode::Arg(_))));
        assert!(
            expr_from_value(&arg_val)
                .unwrap_err()
                .message
                .contains("Expected an expression; got an `Arg`.")
        );

        let lit_val = parse_fval("fval1: #core.flan.ast.Literal@1 { value: 7 }");
        assert!(matches!(
            expr_from_value(&lit_val),
            Ok(CoreExpr::Literal(_))
        ));

        let vg_val = parse_fval("fval1: #core.flan.ast.VoidGuard@1 {}");
        assert!(matches!(
            node_from_value(&vg_val),
            Ok(CoreNode::VoidGuard(_))
        ));

        let og_val = parse_fval(
            "fval1: #core.flan.ast.OptionalGuard@1 { guard: #core.flan.ast.VarRef@1 { id: @Int } }",
        );
        assert!(matches!(
            node_from_value(&og_val),
            Ok(CoreNode::OptionalGuard(_))
        ));

        let imp_val = parse_fval(
            r#"fval1: #core.flan.ast.Import@1 { source: "core:errors", bindings: [{ key: @messageOf, id: @m }] }"#,
        );
        assert!(matches!(node_from_value(&imp_val), Ok(CoreNode::Import(_))));
    }

    #[test]
    fn reports_ast_paths_for_all_five_static_checks() {
        // 1. LoopBreaks
        let loop_err = program_from_value(&parse_fval(
            r#"fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.VarRef@1 { id: #core.flan.ast.VarId@1 { role: @break } } }"#,
        ))
        .unwrap_err();
        assert_eq!(
            loop_err.message,
            "At `body`: Cannot use `break` outside a loop."
        );

        // 2. IgnoredResults (including Message.keywords odd-index path)
        let ignored_err = program_from_value(&parse_fval(
            "fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.Call@1 { target: #core.flan.ast.Literal@1 { value: 1 }, message: #core.flan.ast.Message@1 { name: @m, args: [], keywords: [@k, #core.flan.ast.Block@1 { statements: [#core.flan.ast.Block@1 { statements: [], result: #core.flan.ast.Literal@1 { value: 2 } }], result: #core.flan.ast.Literal@1 { value: 3 } }] } } }",
        ))
        .unwrap_err();
        assert_eq!(
            ignored_err.message,
            "At `body.message.keywords[1].statements[0].result`: Cannot use a `=>` statement in a block whose value is not used."
        );

        // 3. ClassChecks (including OptionalGuard resultGuard.guard path)
        let class_err = program_from_value(&parse_fval(
            "fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.Class@1 { id: @C, superclass: #core.flan.ast.VarRef@1 { id: @Object }, instanceVars: [#core.flan.ast.ClassVar@1 { id: @x, mutable: true }], instanceConstructor: #core.flan.ast.Function@1 { args: [], expr: #core.flan.ast.Block@1 { statements: [#core.flan.ast.VarSet@1 { id: @x, expr: #core.flan.ast.Literal@1 { value: 1 } }] } }, instanceMethods: [#core.flan.ast.Function@1 { name: @m, args: [], resultGuard: #core.flan.ast.OptionalGuard@1 { guard: #core.flan.ast.VarRef@1 { id: @x } }, expr: #core.flan.ast.Literal@1 { value: 1 } }], staticConstructor: #core.flan.ast.Function@1 { args: [], expr: #core.flan.ast.Block@1 { statements: [] } } } }",
        ))
        .unwrap_err();
        assert_eq!(
            class_err.message,
            "At `body.instanceMethods[0].resultGuard.guard`: Cannot use instance variable `x` in a method's guard."
        );

        // 4. OwnDeclarationUses
        let own_err = program_from_value(&parse_fval(
            "fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { vars: [#core.flan.ast.VarDef@1 { id: @x, expr: #core.flan.ast.VarRef@1 { id: @x } }], statements: [], result: #core.flan.ast.VarRef@1 { id: @x } } }",
        ))
        .unwrap_err();
        assert_eq!(
            own_err.message,
            "At `body.vars[0].expr`: Cannot use `x` in its own declaration."
        );

        let own_guard_err = program_from_value(&parse_fval(
            "fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { vars: [#core.flan.ast.VarDef@1 { id: @x, expr: #core.flan.ast.GuardCheck@1 { expr: #core.flan.ast.Literal@1 { value: 1 }, guard: #core.flan.ast.OptionalGuard@1 { guard: #core.flan.ast.VarRef@1 { id: @x } } } }], statements: [], result: #core.flan.ast.VarRef@1 { id: @x } } }",
        ))
        .unwrap_err();
        assert_eq!(
            own_guard_err.message,
            "At `body.vars[0].expr.guard.guard`: Cannot use `x` in its own declaration."
        );

        // 5. UnusedBindings
        let unused_err = program_from_value(&parse_fval(
            "fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.Block@1 { vars: [#core.flan.ast.VarDef@1 { id: @x, expr: #core.flan.ast.Literal@1 { value: 1 } }], statements: [] } }",
        ))
        .unwrap_err();
        assert_eq!(
            unused_err.message,
            "At `body.vars[0]`: Unused variable `x`: use it, or mark it `unused`."
        );
    }

    #[test]
    fn validates_structural_and_span_constraints() {
        let span_neg = program_from_value(&parse_fval(
            "fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.Literal@1 { value: 1 }, span: { start: -1 } }",
        ))
        .unwrap_err();
        assert_eq!(
            span_neg.message,
            "At `span.start`: Expected a non-negative `int`; got a value of class `Int`."
        );

        let span_big = program_from_value(&parse_fval(
            "fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.Literal@1 { value: 1 }, span: { start: 9007199254740992 } }",
        ))
        .unwrap_err();
        assert_eq!(
            span_big.message,
            "At `span.start`: `start` too large: more than 9007199254740991."
        );

        let void_res = program_from_value(&parse_fval(
            "fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.Function@1 { args: [], resultGuard: #core.flan.ast.VoidGuard@1 {}, expr: #core.flan.ast.Literal@1 { value: 1 } } }",
        ))
        .unwrap_err();
        assert_eq!(
            void_res.message,
            "At `body.expr`: Cannot give a result in this function."
        );
    }

    #[test]
    fn checks_deep_ast_iteratively_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let mut expr = CoreExpr::Literal(Box::new(CoreLiteral {
                    value: Value::int(1i64),
                    span: Some(Span {
                        path: None,
                        start: Some(0),
                        length: Some(1),
                    }),
                }));
                for _ in 0..4_000 {
                    expr = CoreExpr::Call(Box::new(CoreCall {
                        target: Box::new(expr),
                        message: Box::new(CoreExpr::Message(Box::new(CoreMessage {
                            name: "op !".into(),
                            args: Vec::new(),
                            keywords: Vec::new(),
                            span: None,
                        }))),
                        span: None,
                    }));
                }
                let prog = CoreProgram {
                    project: None,
                    imports: Vec::new(),
                    module_exports: Vec::new(),
                    body: Box::new(expr),
                    exports: Vec::new(),
                    doc: None,
                    span: None,
                    deferred_class_problems: Vec::new(),
                    deferred_unused_problems: Vec::new(),
                };
                let val = core_program_to_value(&prog).expect("serialize");
                let back = program_from_value(&val).expect("read and check deep AST");
                let mut cur = back.body.as_ref();
                let mut depth = 0usize;
                while let CoreExpr::Call(c) = cur {
                    depth += 1;
                    cur = c.target.as_ref();
                }
                assert_eq!(depth, 4_000);
                drop(val);
                drop(back);
                drop(prog);
            })
            .expect("spawn 1 MiB stack thread");
        handle.join().expect("1 MiB stack thread succeeded");
    }
}
