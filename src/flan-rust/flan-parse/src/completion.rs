//! Which statements of a tree can complete normally, mirroring JS `Completion.js`, whose class
//! header has the rules.

use std::cell::OnceCell;
use std::collections::HashSet;

use flan_ast::core_ast::{
    CoreArg, CoreBlock, CoreBlockDef, CoreBlockStmt, CoreCall, CoreClass, CoreClassVar, CoreExpr,
    CoreFunction, CoreIf, CoreLoop, CoreProgram, CoreTry, CoreVarRef,
};
use flan_data_model::Value;
use flan_util::{FlanStringAtom, Span};

use crate::check::push_core_expr_children;
use crate::class_checks::call_method_name_of;
use crate::vat_mains::EMIT_NAME;

/// What the name of each breaker begins with.
const BREAKER_PREFIX: &str = "break ";

/// The breaker name which a `while`'s inner block binds.
const BREAK_CONTINUE: &str = "break continue";

/// The breakers which something can escape to the ends of the blocks of; and those of them which it
/// can hold on to and call later.
#[derive(Default)]
struct Escapes {
    to: HashSet<FlanStringAtom>,
    held: HashSet<FlanStringAtom>,
}

impl Escapes {
    fn remove(&mut self, name: &FlanStringAtom) -> bool {
        self.held.remove(name);
        self.to.remove(name)
    }

    fn add(&mut self, other: Self) {
        self.to.extend(other.to);
        self.held.extend(other.held);
    }

    /// Adds only what `other` can hold on to.
    fn add_held(&mut self, other: Self) {
        self.to.extend(other.held.iter().cloned());
        self.held.extend(other.held);
    }

    /// Adds all of `other`, as what something can hold on to.
    fn add_later(&mut self, other: Self) {
        self.to.extend(other.to.iter().cloned());
        self.held.extend(other.to);
    }
}

/// How the evaluation of something may end.
struct Ending<'a> {
    /// Whether it can complete normally.
    completes: bool,
    escapes: Escapes,
    /// Where the first in the text of the unreachable statements in it is, if it has any.
    unreachable: Option<&'a Span>,
}

/// A step of [`Completion::ending_of`]. Those which "give" put whether something can complete
/// normally on the stack of such results; the others leave it as it was.
enum Work<'a> {
    /// Visits an expression. Gives.
    Expr(&'a CoreExpr),
    /// Visits an expression whose completion doesn't matter.
    Part(&'a CoreExpr),
    /// Visits a reference which is a guard.
    Guard(&'a CoreVarRef),
    Function(&'a CoreFunction),
    Class(&'a CoreClass),
    /// Drops a result.
    Drop,
    /// Gives a fixed result.
    Give(bool),
    /// Notes a statement with the given span as unreachable, if the result before it in its block,
    /// which is left as it was, is `false`.
    Reach(Option<&'a Span>),
    /// Takes two results, and gives whether both are `true`.
    Both,
    /// Takes two results, and gives whether either is `true`.
    Either,
    /// Ends the block which binds a breaker. Takes its result, and gives another.
    EndBreaker(&'a FlanStringAtom),
    /// Ends the block of a `while (true)`.
    EndEndless,
    /// Ends the code of a function or class.
    EndLater,
    /// Goes on with a `try` once its `finally` (if any) is visited. Takes that one's result.
    TryBody(&'a CoreTry),
    /// Ends a `try` whose `finally` can't complete normally. Takes the result of the rest of it, and
    /// gives another.
    EndStoppedTry,
}

/// The analysis of which statements of a tree can complete normally.
pub(crate) struct Completion<'a> {
    /// The tree's root.
    root: &'a CoreExpr,
    /// The names which the tree's program imports.
    imported: Vec<&'a FlanStringAtom>,
    /// The names which are breakers' everywhere in the tree, once they are needed.
    breakers: OnceCell<HashSet<&'a FlanStringAtom>>,
}

impl<'a> Completion<'a> {
    /// Makes the analysis of the tree with the given root, of a program which imports the given
    /// names.
    pub(crate) fn new(root: &'a CoreExpr, imported: Vec<&'a FlanStringAtom>) -> Self {
        Self {
            root,
            imported,
            breakers: OnceCell::new(),
        }
    }

    /// Makes the analysis of a program's tree.
    pub(crate) fn of(program: &'a CoreProgram) -> Self {
        let imported = program.imports.iter().flat_map(|i| &i.bindings);
        Self::new(&program.body, imported.map(|b| &b.name).collect())
    }

    /// Whether a statement can complete normally.
    pub(crate) fn can_complete(&self, statement: &CoreExpr) -> bool {
        match statement {
            CoreExpr::Block(_) | CoreExpr::If(_) | CoreExpr::Loop(_) | CoreExpr::Try(_) => {
                self.ending_of(vec![Work::Expr(statement)]).completes
            }
            CoreExpr::Call(c) => match emitted_of(c) {
                None => self.escape_of(c).is_none(),
                Some(emitted) => self.can_complete(emitted),
            },
            CoreExpr::Throw(_) => false,
            _ => true,
        }
    }

    /// Where the first unreachable statement is in the text which the tree was parsed from, if there
    /// is one: a statement after one in its block which can't complete normally. A block's result
    /// counts as one of its statements.
    pub(crate) fn first_unreachable(&self) -> Option<&'a Span> {
        self.ending_of(vec![Work::Expr(self.root)]).unreachable
    }

    /// Whether something in an expression can escape to the end of the block around it which binds
    /// a breaker.
    pub(crate) fn can_escape_to(&self, expr: &CoreExpr, breaker_name: &FlanStringAtom) -> bool {
        self.ending_of(vec![Work::Expr(expr)])
            .escapes
            .to
            .contains(breaker_name)
    }

    /// Whether something in a function or class of a block can escape to the end of the block around
    /// it which binds a breaker.
    pub(crate) fn can_def_escape_to(
        &self,
        def: &CoreBlockDef,
        breaker_name: &FlanStringAtom,
    ) -> bool {
        let work = match def {
            CoreBlockDef::Class(c) => Work::Class(c),
            CoreBlockDef::Function(f) => Work::Function(f),
        };
        self.ending_of(vec![Work::Give(true), work])
            .escapes
            .to
            .contains(breaker_name)
    }

    /// The name of the breaker which a call escapes by, if it's an escape.
    fn escape_of<'b>(&self, call: &'b CoreCall) -> Option<&'b FlanStringAtom> {
        match call.target.as_ref() {
            CoreExpr::VarRef(v)
                if self.is_breaker(&v.name)
                    && call_method_name_of(&call.message)
                        .is_some_and(|n| n.as_ascii() == Some("break")) =>
            {
                Some(&v.name)
            }
            _ => None,
        }
    }

    /// Whether a name is a breaker's everywhere in the tree.
    fn is_breaker(&self, name: &FlanStringAtom) -> bool {
        name.starts_with(BREAKER_PREFIX)
            && self
                .breakers
                .get_or_init(|| breakers_of(self.root, &self.imported))
                .contains(name)
    }

    /// How what the given steps visit may end. The steps give whether it can complete normally.
    fn ending_of<'b>(&self, mut stack: Vec<Work<'b>>) -> Ending<'b> {
        let mut unreachable: Option<&'b Span> = None;
        let mut results: Vec<bool> = Vec::new();
        // What each of the parts being visited, one within another, can escape to.
        let mut found: Vec<Escapes> = vec![Escapes::default()];

        while let Some(work) = stack.pop() {
            match work {
                Work::Expr(e) => self.visit(e, &mut stack, &mut found),
                Work::Part(e) => {
                    stack.push(Work::Drop);
                    stack.push(Work::Expr(e));
                }
                Work::Guard(v) => self.note_ref(v, &mut found),
                Work::Function(f) => {
                    stack.push(Work::EndLater);
                    push_function(f, &mut stack);
                    found.push(Escapes::default());
                }
                Work::Class(c) => {
                    stack.push(Work::EndLater);
                    push_class(c, &mut stack);
                    found.push(Escapes::default());
                }
                Work::Drop => {
                    results.pop();
                }
                Work::Give(result) => results.push(result),
                Work::Reach(span) => {
                    let start = span.and_then(|s| s.start);
                    if results.last() == Some(&false)
                        && start.is_some()
                        && unreachable.is_none_or(|first| start < first.start)
                    {
                        unreachable = span;
                    }
                }
                Work::Both => {
                    let second = take(&mut results);
                    let first = take(&mut results);
                    results.push(first && second);
                }
                Work::Either => {
                    let second = take(&mut results);
                    let first = take(&mut results);
                    results.push(first || second);
                }
                Work::EndBreaker(name) => {
                    let mut inner = end_part(&mut found);
                    let is_escaped_to = inner.remove(name);
                    top(&mut found).add(inner);
                    let completes = take(&mut results);
                    results.push(completes || is_escaped_to);
                }
                Work::EndEndless => {
                    let mut inner = end_part(&mut found);
                    inner.remove(&FlanStringAtom::from(BREAK_CONTINUE));
                    top(&mut found).add(inner);
                }
                Work::EndLater => {
                    let inner = end_part(&mut found);
                    top(&mut found).add_later(inner);
                }
                Work::TryBody(t) => {
                    let last_completes = take(&mut results);
                    if !last_completes {
                        // No escape gets past the `finally` as it is made.
                        stack.push(Work::EndStoppedTry);
                        found.push(Escapes::default());
                    }
                    if let Some(ref handler) = t.handler {
                        stack.push(Work::Either);
                        stack.push(Work::Expr(handler));
                    }
                    stack.push(Work::Expr(&t.body));
                }
                Work::EndStoppedTry => {
                    let inner = end_part(&mut found);
                    top(&mut found).add_held(inner);
                    results.pop();
                    results.push(false);
                }
            }
        }

        Ending {
            completes: take(&mut results),
            escapes: end_part(&mut found),
            unreachable,
        }
    }

    /// Takes the steps for an expression, which end by giving its result.
    fn visit<'b>(&self, expr: &'b CoreExpr, stack: &mut Vec<Work<'b>>, found: &mut Vec<Escapes>) {
        match expr {
            CoreExpr::Block(b) => {
                if let Some(ref name) = b.breaker_name {
                    stack.push(Work::EndBreaker(name));
                    found.push(Escapes::default());
                }
                push_block(b, stack);
            }
            CoreExpr::Call(c) => {
                if let Some(emitted) = emitted_of(c) {
                    stack.push(Work::Expr(emitted));
                } else if let Some(name) = self.escape_of(c) {
                    top(found).to.insert(name.clone());
                    stack.push(Work::Give(false));
                    stack.push(Work::Part(&c.message));
                } else {
                    stack.push(Work::Give(true));
                    push_core_expr_children(expr, stack, Work::Part);
                }
            }
            CoreExpr::Class(c) => {
                stack.push(Work::Give(true));
                stack.push(Work::Class(c));
            }
            CoreExpr::Function(f) => {
                stack.push(Work::Give(true));
                stack.push(Work::Function(f));
            }
            CoreExpr::GuardCheck(gc) => {
                stack.push(Work::Give(true));
                stack.push(Work::Guard(gc.guard.var_ref()));
                stack.push(Work::Part(&gc.expr));
            }
            CoreExpr::If(i) => {
                match i.else_branch {
                    None => {
                        stack.push(Work::Give(true));
                        stack.push(Work::Drop);
                    }
                    Some(ref else_branch) => {
                        stack.push(Work::Either);
                        stack.push(Work::Expr(else_branch));
                    }
                }
                stack.push(Work::Expr(&i.then_branch));
                stack.push(Work::Part(&i.test));
            }
            CoreExpr::Loop(l) => {
                stack.push(Work::Give(false));
                match endless_block_of(l) {
                    None => stack.push(Work::Part(&l.expr)),
                    Some(block) => {
                        stack.push(Work::EndEndless);
                        stack.push(Work::Part(block));
                        found.push(Escapes::default());
                    }
                }
            }
            CoreExpr::Throw(_) => {
                stack.push(Work::Give(false));
                push_core_expr_children(expr, stack, Work::Part);
            }
            CoreExpr::Try(t) => {
                stack.push(Work::TryBody(t));
                stack.push(match t.finally_expr {
                    None => Work::Give(true),
                    Some(ref last) => Work::Expr(last),
                });
            }
            CoreExpr::VarRef(v) => {
                self.note_ref(v, found);
                stack.push(Work::Give(true));
            }
            other => {
                stack.push(Work::Give(true));
                push_core_expr_children(other, stack, Work::Part);
            }
        }
    }

    /// Notes a reference to a breaker as a value, if it's one.
    fn note_ref(&self, var_ref: &CoreVarRef, found: &mut [Escapes]) {
        if self.is_breaker(&var_ref.name) {
            let inner = found.last_mut().expect("a part being visited");
            inner.to.insert(var_ref.name.clone());
            inner.held.insert(var_ref.name.clone());
        }
    }
}

/// Takes the last result.
fn take(results: &mut Vec<bool>) -> bool {
    results
        .pop()
        .expect("a result for each step which takes one")
}

/// What the innermost part being visited can escape to.
fn top(found: &mut [Escapes]) -> &mut Escapes {
    found.last_mut().expect("a part being visited")
}

/// Ends the visit of the innermost part, giving what it can escape to.
fn end_part(found: &mut Vec<Escapes>) -> Escapes {
    found.pop().expect("a part being visited")
}

/// Pushes the steps for what's in a block, which give whether all of its statements can complete
/// normally.
fn push_block<'b>(b: &'b CoreBlock, stack: &mut Vec<Work<'b>>) {
    if let Some(ref result) = b.result {
        stack.push(Work::Both);
        stack.push(Work::Expr(result));
        stack.push(Work::Reach(result.span()));
    }
    for st in b.statements.iter().rev() {
        stack.push(Work::Both);
        match st {
            CoreBlockStmt::Expr(e) => {
                stack.push(Work::Expr(e));
                stack.push(Work::Reach(e.span()));
            }
            CoreBlockStmt::VarSet(vs) => {
                stack.push(Work::Give(true));
                stack.push(Work::Part(&vs.expr));
                stack.push(Work::Reach(vs.span.as_ref()));
            }
        }
    }
    stack.push(Work::Give(true));
    for def in &b.funcs {
        stack.push(match def {
            CoreBlockDef::Class(c) => Work::Class(c),
            CoreBlockDef::Function(f) => Work::Function(f),
        });
    }
    for v in &b.vars {
        stack.push(Work::Part(&v.expr));
        stack.extend(v.guard.iter().map(Work::Guard));
    }
}

/// Pushes the steps for the parts of a function.
fn push_function<'b>(f: &'b CoreFunction, stack: &mut Vec<Work<'b>>) {
    stack.push(Work::Part(&f.expr));
    stack.extend(f.result_guard_ref().map(Work::Guard));
    stack.extend(
        f.args
            .iter()
            .filter_map(|a| a.guard.as_ref())
            .map(Work::Guard),
    );
}

/// Pushes the steps for the parts of a class.
fn push_class<'b>(c: &'b CoreClass, stack: &mut Vec<Work<'b>>) {
    stack.push(Work::Part(&c.superclass));
    let vars = c.instance_vars.iter().chain(&c.static_vars);
    stack.extend(vars.filter_map(|v| v.guard.as_ref()).map(Work::Guard));
    stack.extend(functions_of(c).map(Work::Function));
}

/// All of the functions which are a class's own parts.
fn functions_of(c: &CoreClass) -> impl Iterator<Item = &CoreFunction> {
    [
        c.instance_constructor.as_ref(),
        c.static_constructor.as_ref(),
    ]
    .into_iter()
    .chain(&c.instance_methods)
    .chain(&c.instance_funcs)
    .chain(&c.static_methods)
    .chain(&c.static_funcs)
}

/// The statement whose value a call emits, if it's one which the parser makes of a statement of a
/// top-level program: a call of the program's emit function, whose optional argument is the
/// statement.
fn emitted_of(call: &CoreCall) -> Option<&CoreExpr> {
    let CoreExpr::VarRef(target) = call.target.as_ref() else {
        return None;
    };
    if target.name.as_ascii() != Some(EMIT_NAME)
        || call_method_name_of(&call.message)?.as_ascii() != Some("op ()")
    {
        return None;
    }
    // The arguments are an array which is made of the statement's value, by a block which declares a
    // variable with that value.
    let CoreExpr::Call(made) = call.message.as_ref() else {
        return None;
    };
    let CoreExpr::Message(message) = made.message.as_ref() else {
        return None;
    };
    match message.args.get(1) {
        Some(CoreExpr::Block(block)) if block.vars.len() == 1 => Some(&block.vars[0].expr),
        _ => None,
    }
}

/// The block of a `while (true)`, from its loop, if it's one: a `while` whose test is the literal
/// `true`, and so whose loop doesn't end by its test.
fn endless_block_of(l: &CoreLoop) -> Option<&CoreExpr> {
    let CoreExpr::Block(inner) = l.expr.as_ref() else {
        return None;
    };
    if inner.breaker_name.as_ref()?.as_ascii() != Some(BREAK_CONTINUE)
        || !inner.vars.is_empty()
        || !inner.funcs.is_empty()
        || inner.result.is_some()
    {
        return None;
    }
    let [CoreBlockStmt::Expr(only)] = inner.statements.as_slice() else {
        return None;
    };
    let CoreExpr::If(i) = only.as_ref() else {
        return None;
    };
    let CoreIf {
        test, then_branch, ..
    } = i.as_ref();
    matches!(test.as_ref(), CoreExpr::Literal(lit) if matches!(lit.value, Value::Boolean(true)))
        .then_some(then_branch.as_ref())
}

/// The names which are breakers' everywhere in a tree: those which a block binds as its breaker's,
/// and which nothing declares.
fn breakers_of<'a>(
    root: &'a CoreExpr,
    imported: &[&'a FlanStringAtom],
) -> HashSet<&'a FlanStringAtom> {
    enum Part<'a> {
        Expr(&'a CoreExpr),
        Function(&'a CoreFunction),
        Class(&'a CoreClass),
    }

    let mut bound: HashSet<&FlanStringAtom> = HashSet::new();
    let mut declared: Vec<&FlanStringAtom> = imported.to_vec();
    let mut stack = vec![Part::Expr(root)];
    while let Some(part) = stack.pop() {
        match part {
            Part::Function(f) => {
                declared.extend(&f.name);
                declared.extend(f.args.iter().filter_map(|a: &CoreArg| a.name.as_ref()));
                stack.push(Part::Expr(&f.expr));
            }
            Part::Class(c) => {
                declared.extend(&c.name);
                let vars = c.instance_vars.iter().chain(&c.static_vars);
                declared.extend(vars.map(|v: &CoreClassVar| &v.name));
                stack.push(Part::Expr(&c.superclass));
                stack.extend(functions_of(c).map(Part::Function));
            }
            Part::Expr(CoreExpr::Block(b)) => {
                bound.extend(&b.breaker_name);
                for v in &b.vars {
                    declared.push(&v.name);
                    stack.push(Part::Expr(&v.expr));
                }
                stack.extend(b.funcs.iter().map(|def| match def {
                    CoreBlockDef::Class(c) => Part::Class(c),
                    CoreBlockDef::Function(f) => Part::Function(f),
                }));
                stack.extend(b.statements.iter().map(|st| match st {
                    CoreBlockStmt::Expr(e) => Part::Expr(e),
                    CoreBlockStmt::VarSet(vs) => Part::Expr(&vs.expr),
                }));
                stack.extend(b.result.iter().map(|e| Part::Expr(e)));
            }
            Part::Expr(CoreExpr::Try(t)) => {
                declared.extend(t.catch_arg.as_ref().and_then(|a| a.name.as_ref()));
                stack.push(Part::Expr(&t.body));
                stack.extend(t.handler.iter().map(|e| Part::Expr(e)));
                stack.extend(t.finally_expr.iter().map(|e| Part::Expr(e)));
            }
            Part::Expr(CoreExpr::Function(f)) => stack.push(Part::Function(f)),
            Part::Expr(CoreExpr::Class(c)) => stack.push(Part::Class(c)),
            Part::Expr(other) => push_core_expr_children(other, &mut stack, Part::Expr),
        }
    }
    for name in declared {
        bound.remove(name);
    }
    bound
}
