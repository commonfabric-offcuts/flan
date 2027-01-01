//! Which statements of a tree can complete normally, mirroring JS `Completion.js`, whose class
//! header has the rules.

use std::cell::OnceCell;
use std::collections::{HashMap, HashSet};

use flan_ast::core_ast::{
    CoreArg, CoreBlock, CoreBlockDef, CoreBlockStmt, CoreCall, CoreClass, CoreClassVar, CoreExpr,
    CoreFunction, CoreIf, CoreLoop, CoreProgram, CoreTry, CoreVarRef,
};
use flan_data_model::Value;
use flan_util::{FlanStringAtom, Span};

use crate::check::{UndoScopeMap, push_core_expr_children};
use crate::class_checks::call_method_name_of;
use crate::vat_mains::EMIT_NAME;

/// What the name of each breaker begins with.
const BREAKER_PREFIX: &str = "break ";

/// The breaker name which a `while`'s inner block binds.
const BREAK_CONTINUE: &str = "break continue";

/// The breakers which something can call, to escape to the ends of their blocks; and those of them
/// which it can hold on to and call later.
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

/// An unreachable statement.
#[derive(Clone, Copy)]
pub(crate) struct Unreachable<'a> {
    /// Its span.
    pub(crate) span: &'a Span,
    /// The statement before it, which can't complete normally, if this one is an expression, and
    /// not its block's result.
    pub(crate) before: Option<&'a CoreExpr>,
}

/// How the evaluation of something may end.
struct Ending<'a> {
    /// Whether it can complete normally.
    completes: bool,
    escapes: Escapes,
    /// The unreachable statements in it: for each block which has any, the first of them in the
    /// text.
    unreachable: HashMap<*const CoreBlock, Unreachable<'a>>,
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
    /// Notes a statement as unreachable, if the result before it in its block, which is left as it
    /// was, is `false`. It has the block, the statement's span, and `before` as [`Unreachable`]
    /// does.
    Reach {
        block: *const CoreBlock,
        span: Option<&'a Span>,
        before: Option<&'a CoreExpr>,
    },
    /// Takes two results, and gives whether both are `true`.
    Both,
    /// Takes two results, and gives whether either is `true`.
    Either,
    /// Ends the block which binds a breaker. Takes its result, and gives another.
    EndBreaker(&'a FlanStringAtom),
    /// Ends the block of a `while (true)`.
    EndEndless,
    /// Ends the code of a function or class which runs later, if it does.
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
    /// The references in the tree which are to a block's breaker, once they are needed.
    breaker_refs: OnceCell<HashSet<*const CoreVarRef>>,
}

impl<'a> Completion<'a> {
    /// Makes the analysis of the tree with the given root, of a program which imports the given
    /// names.
    pub(crate) fn new(root: &'a CoreExpr, imported: Vec<&'a FlanStringAtom>) -> Self {
        Self {
            root,
            imported,
            breaker_refs: OnceCell::new(),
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

    /// The unreachable statements in the text which the tree was parsed from, in its order. Such a
    /// statement is after one in its block which can't complete normally. A block's result counts
    /// as one of its statements. This gives only the first of a block's.
    pub(crate) fn all_unreachable(&self) -> Vec<Unreachable<'a>> {
        let found = self.ending_of(vec![Work::Expr(self.root)]).unreachable;
        let mut result: Vec<_> = found.into_values().collect();
        result.sort_by_key(|found| found.span.start);
        result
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
                if self.is_breaker(v)
                    && call_method_name_of(&call.message)
                        .is_some_and(|n| n.as_ascii() == Some("break")) =>
            {
                Some(&v.name)
            }
            _ => None,
        }
    }

    /// Whether a reference is to a block's breaker.
    fn is_breaker(&self, var_ref: &CoreVarRef) -> bool {
        var_ref.name.starts_with(BREAKER_PREFIX)
            && self
                .breaker_refs
                .get_or_init(|| breaker_refs_of(self.root, &self.imported))
                .contains(&std::ptr::from_ref(var_ref))
    }

    /// How what the given steps visit may end. The steps give whether it can complete normally.
    fn ending_of<'b>(&self, mut stack: Vec<Work<'b>>) -> Ending<'b> {
        let mut unreachable: HashMap<*const CoreBlock, Unreachable<'b>> = HashMap::new();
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
                    // These run only as the class is made.
                    stack.push(Work::Part(&c.superclass));
                    if c.is_final {
                        stack.push(Work::Part(&c.static_constructor.expr));
                    }
                    stack.push(Work::EndLater);
                    push_class_later(c, &mut stack);
                    found.push(Escapes::default());
                }
                Work::Drop => {
                    results.pop();
                }
                Work::Give(result) => results.push(result),
                Work::Reach {
                    block,
                    span,
                    before,
                } => {
                    if let Some(span) = span
                        && results.last() == Some(&false)
                        && span.start.is_some()
                        && unreachable
                            .get(&block)
                            .is_none_or(|first| span.start < first.span.start)
                    {
                        unreachable.insert(block, Unreachable { span, before });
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
                        // An escape made in the rest of the `try` can't get
                        // past this `finally`. So only those which can be made
                        // later count.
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
        if self.is_breaker(var_ref) {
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
        stack.push(Work::Reach {
            block: b,
            span: result.span(),
            before: None,
        });
    }
    for (i, st) in b.statements.iter().enumerate().rev() {
        stack.push(Work::Both);
        match st {
            CoreBlockStmt::Expr(e) => {
                stack.push(Work::Expr(e));
                let before = match i.checked_sub(1).map(|i| &b.statements[i]) {
                    Some(CoreBlockStmt::Expr(before)) if !is_definition(e) => Some(before.as_ref()),
                    _ => None,
                };
                stack.push(Work::Reach {
                    block: b,
                    span: e.span(),
                    before,
                });
            }
            CoreBlockStmt::VarSet(vs) => {
                stack.push(Work::Give(true));
                stack.push(Work::Part(&vs.expr));
                stack.push(Work::Reach {
                    block: b,
                    span: vs.span.as_ref(),
                    before: None,
                });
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

/// Whether a statement is the block which a definition after a statement begins, for the rest of the
/// text's block. Such a block starts where its first definition does, and not at a `{`.
fn is_definition(statement: &CoreExpr) -> bool {
    let CoreExpr::Block(b) = statement else {
        return false;
    };
    let first = match b.vars.first() {
        Some(v) => v.span.as_ref(),
        None => b.funcs.first().and_then(CoreBlockDef::span),
    };
    first.is_some_and(|first| Some(first.start) == b.span.as_ref().map(|s| s.start))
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

/// Pushes the steps for the parts of a class whose code may run later than as the class is made. A
/// static constructor runs again as each class under its own is made, and a `final` class has none.
fn push_class_later<'b>(c: &'b CoreClass, stack: &mut Vec<Work<'b>>) {
    let vars = c.instance_vars.iter().chain(&c.static_vars);
    stack.extend(vars.filter_map(|v| v.guard.as_ref()).map(Work::Guard));
    let functions =
        functions_of(c).filter(|f| !c.is_final || !std::ptr::eq(*f, c.static_constructor.as_ref()));
    stack.extend(functions.map(Work::Function));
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

/// The references in a tree which are to a block's breaker, given the names which are declared around
/// it. A name refers to the nearest binding around the reference, which is a breaker's if a block binds
/// it as that, and not if it's declared.
fn breaker_refs_of(root: &CoreExpr, imported: &[&FlanStringAtom]) -> HashSet<*const CoreVarRef> {
    enum Step<'a> {
        Expr(&'a CoreExpr),
        Ref(&'a CoreVarRef),
        Function {
            f: &'a CoreFunction,
            binds_own_name: bool,
        },
        Class(&'a CoreClass),
        /// Binds a name, and whether it's to a breaker.
        Bind(&'a FlanStringAtom, bool),
        PushScope,
        PopScope,
    }

    let mut refs = HashSet::new();
    let mut scopes: UndoScopeMap<bool> = UndoScopeMap::new();
    scopes.push_scope();
    let mut stack = vec![Step::Expr(root)];
    stack.extend(imported.iter().map(|name| Step::Bind(name, false)));
    while let Some(step) = stack.pop() {
        match step {
            Step::PushScope => scopes.push_scope(),
            Step::PopScope => scopes.pop_scope(),
            Step::Bind(name, is_breaker) => {
                // Only the names which breakers have matter here.
                if name.starts_with(BREAKER_PREFIX) {
                    scopes.insert(name.clone(), is_breaker);
                }
            }
            Step::Ref(v) => {
                if v.name.starts_with(BREAKER_PREFIX) && scopes.get(&v.name) == Some(true) {
                    refs.insert(std::ptr::from_ref(v));
                }
            }
            Step::Function { f, binds_own_name } => {
                stack.push(Step::PopScope);
                stack.push(Step::Expr(&f.expr));
                let names = f.args.iter().filter_map(|a: &CoreArg| a.name.as_ref());
                stack.extend(names.map(|name| Step::Bind(name, false)));
                if binds_own_name {
                    stack.extend(f.name.iter().map(|name| Step::Bind(name, false)));
                }
                stack.push(Step::PushScope);
                // The guards are outside of the function's scope.
                stack.extend(f.result_guard_ref().map(Step::Ref));
                stack.extend(
                    f.args
                        .iter()
                        .filter_map(|a| a.guard.as_ref())
                        .map(Step::Ref),
                );
            }
            Step::Class(c) => {
                stack.push(Step::PopScope);
                stack.extend(functions_of(c).map(|f| Step::Function {
                    f,
                    binds_own_name: false,
                }));
                let vars = || c.instance_vars.iter().chain(&c.static_vars);
                stack.extend(vars().filter_map(|v| v.guard.as_ref()).map(Step::Ref));
                stack.extend(vars().map(|v: &CoreClassVar| Step::Bind(&v.name, false)));
                let funcs = c.instance_funcs.iter().chain(&c.static_funcs);
                let names = funcs.filter_map(|f| f.name.as_ref()).chain(&c.name);
                stack.extend(names.map(|name| Step::Bind(name, false)));
                stack.push(Step::PushScope);
                stack.push(Step::Expr(&c.superclass));
            }
            Step::Expr(CoreExpr::Block(b)) => {
                stack.push(Step::PopScope);
                stack.extend(b.result.iter().map(|e| Step::Expr(e)));
                stack.extend(b.statements.iter().map(|st| match st {
                    CoreBlockStmt::Expr(e) => Step::Expr(e),
                    CoreBlockStmt::VarSet(vs) => Step::Expr(&vs.expr),
                }));
                stack.extend(b.funcs.iter().map(|def| match def {
                    CoreBlockDef::Class(c) => Step::Class(c),
                    CoreBlockDef::Function(f) => Step::Function {
                        f,
                        binds_own_name: true,
                    },
                }));
                let names = b.funcs.iter().filter_map(CoreBlockDef::name);
                stack.extend(names.map(|name| Step::Bind(name, false)));
                // Each variable is in scope after its own declaration.
                for v in b.vars.iter().rev() {
                    stack.push(Step::Bind(&v.name, false));
                    stack.push(Step::Expr(&v.expr));
                    stack.extend(v.guard.iter().map(Step::Ref));
                }
                stack.extend(b.breaker_name.iter().map(|name| Step::Bind(name, true)));
                stack.push(Step::PushScope);
            }
            Step::Expr(CoreExpr::Try(t)) => {
                stack.push(Step::Expr(&t.body));
                stack.extend(t.finally_expr.iter().map(|e| Step::Expr(e)));
                if let Some(ref handler) = t.handler {
                    stack.push(Step::PopScope);
                    stack.push(Step::Expr(handler));
                    let name = t.catch_arg.as_ref().and_then(|a| a.name.as_ref());
                    stack.extend(name.map(|name| Step::Bind(name, false)));
                    stack.push(Step::PushScope);
                }
            }
            Step::Expr(CoreExpr::Function(f)) => stack.push(Step::Function {
                f,
                binds_own_name: true,
            }),
            Step::Expr(CoreExpr::Class(c)) => stack.push(Step::Class(c)),
            Step::Expr(CoreExpr::VarRef(v)) => stack.push(Step::Ref(v)),
            Step::Expr(other) => {
                if let CoreExpr::GuardCheck(gc) = other {
                    stack.push(Step::Ref(gc.guard.var_ref()));
                }
                push_core_expr_children(other, &mut stack, Step::Expr);
            }
        }
    }
    refs
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use flan_ast::core_ast::CoreProgram;

    use super::*;
    use crate::{ParseMode, ParseOptions, lower_program, parse_program_with_options};

    /// Parses a statement, as that of a block named `outer` in a function's body.
    fn parse(text: &str) -> CoreProgram {
        let src = format!("=> fn (a) {{ if (a) {{ return }}; block outer {{ {text} }} }}");
        let empty = HashMap::new();
        let options = ParseOptions::default();
        let program =
            parse_program_with_options(&src, None, ParseMode::Program, &empty, &empty, options)
                .unwrap_or_else(|e| panic!("for `{text}`: {e}"));
        lower_program(&program, &[], None)
    }

    /// Gets the statement from what [`parse`] gives.
    fn statement_of(program: &CoreProgram) -> &CoreExpr {
        let CoreExpr::Block(body) = program.body.as_ref() else {
            panic!("a program's body");
        };
        let Some(CoreExpr::Function(f)) = body.result.as_deref() else {
            panic!("the function");
        };
        let CoreExpr::Block(returns) = f.expr.as_ref() else {
            panic!("the block which its `return`s end");
        };
        let Some(CoreExpr::Block(all)) = returns.result.as_deref() else {
            panic!("its body");
        };
        let CoreBlockStmt::Expr(outer) = &all.statements[1] else {
            panic!("the block named `outer`");
        };
        let CoreExpr::Block(outer) = outer.as_ref() else {
            panic!("the block named `outer`");
        };
        match (outer.statements.as_slice(), outer.result.as_deref()) {
            ([CoreBlockStmt::Expr(statement)], None) => statement,
            _ => panic!("one statement"),
        }
    }

    // These tables are the same as those in the JS `Completion.test.js`.

    #[test]
    fn tells_whether_a_statement_can_complete_normally() {
        for (text, expected) in [
            ("a", true),
            ("return", false),
            ("return 1", false),
            ("return ?a", false),
            ("throw a", false),
            ("break outer", false),
            ("a(throw a)", true),
            ("a(return)", true),
            ("if (a) { return }", true),
            ("if (true) { return }", true),
            ("if (a) { return } else { 1 }", true),
            ("if (a) { return } else { throw a }", false),
            ("if (a) { return } else if (a) { return }", true),
            ("if (throw a) { 1 }", true),
            ("{ 1; return }", false),
            ("{ 1 }", true),
            ("block k { return }", false),
            ("block k { break k }", true),
            ("block k { if (a) { break k }; return }", true),
            ("block k { break outer }", false),
            ("block k { block k2 { break k } }", true),
            ("block k { block k2 { if (a) { break k } }; return }", true),
            ("block k { fn () { break k }; return }", true),
            ("block k { a(breaker k); return }", true),
            ("block k { a(if (a) { break k }); return }", true),
            ("while (a) { return }", true),
            ("while (1 == 1) { return }", true),
            ("while (false) { 1 }", true),
            ("while (true) { 1 }", false),
            ("while (true) { return }", false),
            ("while (true) { continue }", false),
            ("while (true) { if (a) { break } }", true),
            ("while (true) { while (true) { break } }", false),
            ("while (true) { while (a) { 1 } }", false),
            ("while (true) { break outer }", false),
            ("block k { while (true) { break k } }", true),
            ("try { return } catch { 1 }", true),
            ("try { 1 } catch { return }", true),
            ("try { return } catch { throw a }", false),
            ("try { return } finally { 1 }", false),
            ("try { 1 } finally { return }", false),
            ("try { 1 } catch { 1 } finally { throw a }", false),
            ("block k { try { break k } finally { 1 } }", true),
            ("block k { try { break k } finally { throw a } }", false),
            ("block k { try { 1 } finally { break k } }", true),
            ("while (true) { try { break } finally { continue } }", false),
            ("block k { try { a(breaker k) } finally { throw a } }", true),
            (
                "block k { try { fn () { break k } } finally { throw a } }",
                true,
            ),
            (
                "block k { try { try { break k } finally { 1 } } finally { throw a } }",
                false,
            ),
            (
                "block k { try { 1 } catch { break k } finally { throw a } }",
                false,
            ),
            ("fn () { return }", true),
            (
                r#"block k { fn (#ident("break k")) { break k }; return }"#,
                false,
            ),
            (r#"{ const #ident("break outer") = a; break outer }"#, true),
            (
                r#"{ fn (unused #ident("break outer")) => 1; break outer }"#,
                false,
            ),
            (r#"{ fn #ident("break outer")() => 1; break outer }"#, true),
            (
                r#"{ (fn #ident("break outer")() => 1)(); break outer }"#,
                false,
            ),
            (
                r#"{ a(fn (x :: #ident("break outer")) => x); break outer }"#,
                false,
            ),
            (r#"{ class #ident("break outer") {}; break outer }"#, true),
            (
                r#"{ class { unused const #ident("break outer") = 1 }; break outer }"#,
                false,
            ),
            (
                r#"block k { if (a) { break k }; unused const #ident("break k") = 1; return }"#,
                true,
            ),
            (
                r#"block k { const #ident("break k") = 1; a(breaker k); return }"#,
                false,
            ),
            (
                r#"block k { unused const #ident("break k") = 1; block k { break k }; return }"#,
                false,
            ),
            (
                r#"while (true) { fn (unused #ident("break break")) => 1; break }"#,
                true,
            ),
            (
                r#"block k { a(fn (unused #ident("break k") :: #ident("break k")) => 1); return }"#,
                true,
            ),
            (
                r#"block k { a(fn #ident("break k")() { break k }); return }"#,
                false,
            ),
            ("block k { if ({ break k }) { 1 }; return }", true),
            (
                r#"try { return } catch (#ident("break outer")) { break outer }"#,
                true,
            ),
            (
                r#"try { return } catch (unused #ident("break k")) { break outer }"#,
                false,
            ),
            (
                r#"block k { fn () { fn (unused #ident("break k")) => 1; break k }; return }"#,
                true,
            ),
            (
                "block k { try { class extends (break k) {} } finally { throw a } }",
                false,
            ),
            (
                "block k { try { class extends (breaker k) {} } finally { throw a } }",
                true,
            ),
            (
                "block k { try { class { static { break k } } } finally { throw a } }",
                true,
            ),
            (
                "block k { try { final class { static { break k } } } finally { throw a } }",
                false,
            ),
            (
                "block k { try { final class { unused static const b = (break k) } } finally { throw a } }",
                false,
            ),
            (
                "block k { try { final class { static fn b() { break k }; static { b() } } } finally { throw a } }",
                true,
            ),
            (
                "block k { try { final class { static public b() { break k } } } finally { throw a } }",
                true,
            ),
            (
                "block k { try { final class { constructor() { break k } } } finally { throw a } }",
                true,
            ),
            (
                "block k { try { final class { unused static class B extends (break k) {} } } finally { throw a } }",
                false,
            ),
            (
                "block k { try { final class { unused static class B { static { break k } } } } finally { throw a } }",
                true,
            ),
            ("block k { class extends (break k) {}; return }", true),
            (
                "block k { final class { static { break k } }; return }",
                true,
            ),
        ] {
            let program = parse(text);
            let completion = Completion::new(&program.body, Vec::new());
            assert_eq!(
                completion.can_complete(statement_of(&program)),
                expected,
                "for `{text}`"
            );
        }
    }

    #[test]
    fn tells_whether_a_statement_can_return() {
        for (text, expected) in [
            ("a", false),
            ("return", true),
            ("a(return)", true),
            ("break outer", false),
            ("if (a) { while (a) { return } }", true),
            ("fn () { return }", false),
            ("class { constructor() { return } }", false),
            ("try { return } finally { 1 }", true),
            ("try { return } finally { throw a }", false),
            ("try { 1 } finally { return }", true),
            ("while (a) { if ({ return }) { 1 } }", true),
            (r#"fn () { #ident("break return").break() }"#, true),
            (
                r#"{ fn (unused #ident("break return")) => 1; return }"#,
                true,
            ),
            (r#"{ const #ident("break return") = 1; return }"#, false),
            (
                r#"fn (#ident("break return")) { #ident("break return").break() }"#,
                false,
            ),
            (
                r#"fn (x) { a(x, fn () { #ident("break return").break() }) }"#,
                true,
            ),
        ] {
            let program = parse(text);
            let completion = Completion::new(&program.body, Vec::new());
            assert_eq!(
                completion.can_escape_to(
                    statement_of(&program),
                    &FlanStringAtom::from("break return")
                ),
                expected,
                "for `{text}`"
            );
        }
    }
}
