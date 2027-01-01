//! Iterative post-parse static checks over canonical [`flan_ast::core_ast`]
//! trees, based on the JS implementation's `LoopBreaks`, `IgnoredResults`,
//! `ClassChecks`, `OwnDeclarationUses`, `UnusedBindings`, and `Translator`'s
//! unbound-variable and immutable-guard (`MutableGuard`) checks.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};

use flan_ast::core_ast::{
    CoreArg, CoreBlock, CoreBlockDef, CoreBlockStmt, CoreCall, CoreClass, CoreClassVar, CoreExpr,
    CoreFunction, CoreImport, CoreNode, CoreProgram, CoreVarDef, CoreVarRef, CoreVarSet,
};
use flan_ast::{CLASS_NAME, THIS_NAME};
use flan_data_model::{Problem, RuntimeError, Value};
use flan_fval1::{SyntaxError, SyntaxLocation};
use flan_util::{FlanStringAtom, FlanStringAtomBuf, LineLocator, Span};

use crate::class_checks::check_core_classes;
use crate::completion::{Completion, Unreachable};
use crate::lexer::{FlanTokenKind, StatementLexer};
use crate::parser::{ParseError, reference_text_of, variable_text_of};

/// Kind of binding in a lexical scope.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BindingKind {
    /// Universal prelude import or `intrinsics` (top-level; cannot be
    /// redeclared at top level or assigned).
    Prelude,
    /// Top-level user `import` binding (immutable; cannot be redeclared at top
    /// level or assigned).
    Import,
    /// Namespace import (`import ns from ...` or command-line prelude
    /// namespaces `base`, `dataFormats`, `errors`, `implementation`, `tty`).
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
    /// Function statement binding (immutable, mutually recursive within a run).
    Function,
    /// Class statement binding (immutable, mutually recursive within a run).
    Class,
}

/// Metadata for a single binding in scope.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct BindingInfo {
    /// Whether the binding is prelude, namespace, grant, `const`, `let`, or
    /// `function`.
    pub kind: BindingKind,
}

/// Snapshot of known outer bindings (prelude, grants, or persistent REPL
/// session bindings).
pub type ScopeBindings = HashMap<FlanStringAtom, BindingInfo>;

/// Options controlling `UnusedBindings` over a [`CoreProgram`], matching JS
/// `UnusedBindings.firstOf(root, { allowUnusedTopBlocks, allowUnusedImports })`.
#[derive(Clone, Copy, Debug, Default)]
pub struct CoreCheckOptions {
    /// How many nested top-level [`CoreBlock`] layers at the root of a REPL
    /// entry have persistent unmarked definitions that count as read by
    /// definition (`0` for non-REPL programs).
    pub allow_unused_top_block_depth: usize,
    /// Whether top-level imports count as read by definition (`true` for REPL
    /// entries whose imports persist to later entries).
    pub allow_unused_imports: bool,
}

/// Opaque pointer identity of an AST node within a checked tree, used only
/// for equality comparison during AST-path lookup on error (never dereferenced).
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub(crate) enum NodePtr {
    Import(*const CoreImport),
    Expr(*const CoreExpr),
    VarRef(*const CoreVarRef),
    VarDef(*const CoreVarDef),
    VarSet(*const CoreVarSet),
    BlockDef(*const CoreBlockDef),
    Function(*const CoreFunction),
    ClassVar(*const CoreClassVar),
    Arg(*const CoreArg),
}

/// A single static syntax problem found while checking a [`CoreProgram`] or
/// [`CoreNode`].
#[derive(Clone, Debug)]
pub struct CoreCheckProblem {
    /// Human-readable diagnostic message (without location prefix).
    pub message: String,
    /// Span of the offending node (or nearest enclosing node with a span).
    pub span: Option<Span>,
    /// When `true`, `span` starts at a declaration keyword and the error
    /// should be located at the declared name token inside it, mirroring JS
    /// `LanguageParser.locationOfDeclaredName()`.
    pub is_of_name: bool,
    /// When `is_of_name`, which of the names that the declaration declares it
    /// is: the index of an import's binding, or `0` for anything else.
    pub name_index: usize,
    /// Pointer identity of the offending node for AST-path lookup on error.
    pub(crate) target: Option<NodePtr>,
}

/// What a check calls with each problem which it finds. If this gives the
/// problem back, the check ends with it, and otherwise goes on. So `Err` is the
/// one which ends a check at the first problem.
type OnProblem<'p, P> = dyn FnMut(P) -> Result<(), P> + 'p;

/// Runs Flan's post-parse static checks on `program`, in the same order as
/// the JS implementation:
/// 1. `LoopBreaks`: every unnamed `break` / `continue` refers to a loop inside
///    its own function.
/// 2. `IgnoredResults`: no `=>` result or `break` with a value in a block,
///    `if`, `try`, `finally`, or `while` whose value is discarded.
/// 3. `ClassChecks`: class declarations, instance variables, constructor
///    definite assignment, methods/getters/operators, and member guards.
/// 4. `OwnDeclarationUses`: no reference or assignment to a name inside its
///    own `const`/`let` guard or initializer (including through nested blocks
///    and functions).
/// 5. `UnusedBindings`: every local `const`, `let`, `fn` statement, `class`
///    statement, class member, declared argument, `catch` binding, and import
///    is read unless marked `unused`, and `unused`-marked bindings are not
///    read (subject to `options`, module `exports`, and top-level `fn main`).
/// 6. Unbound-variable and immutable-guard (`MutableGuard`) check against
///    `prelude`, `grants`, and `top_level`.
#[allow(clippy::too_many_arguments)]
pub fn check_core_program(
    program: &CoreProgram,
    source: &str,
    path: Option<&FlanStringAtom>,
    options: CoreCheckOptions,
    prelude: &ScopeBindings,
    grants: &ScopeBindings,
    top_level: &ScopeBindings,
) -> Result<(), ParseError> {
    check_core_syntax(program, source, path, options, &[])?;
    check_core_unbound(program, prelude, grants, top_level)?;
    Ok(())
}

/// Runs Flan's parse-time static checks (steps 1-5 of [`check_core_program`]:
/// `LoopBreaks`, `IgnoredResults`, `ClassChecks`, `OwnDeclarationUses`, and
/// `UnusedBindings`) over a [`CoreProgram`] without checking for unbound
/// variables or mutable guards.
///
/// Mirrors JS `FlanParser.#rooted`, used by `--debug-ast` and `flanCode`.
pub fn check_core_syntax(
    program: &CoreProgram,
    source: &str,
    path: Option<&FlanStringAtom>,
    options: CoreCheckOptions,
    built_in_classes: &[&str],
) -> Result<(), ParseError> {
    check_core_syntax_each(program, source, path, options, built_in_classes, &mut Err)
}

/// Does what [`check_core_syntax`] does, but gives every problem found, in order,
/// the first of them being the error of that.
///
/// Only the first of the problems at one place in the text is given, since a second
/// one there would most often be of the same mistake.
pub fn core_syntax_problems(
    program: &CoreProgram,
    source: &str,
    path: Option<&FlanStringAtom>,
    options: CoreCheckOptions,
    built_in_classes: &[&str],
) -> Vec<ParseError> {
    let mut result = Vec::new();
    let mut on_problem = |problem| {
        result.push(problem);
        Ok(())
    };
    check_core_syntax_each(
        program,
        source,
        path,
        options,
        built_in_classes,
        &mut on_problem,
    )
    .expect("nothing ends the checks");
    result
}

/// Does what [`check_core_syntax`] does, calling `on_problem` with each problem.
fn check_core_syntax_each(
    program: &CoreProgram,
    source: &str,
    path: Option<&FlanStringAtom>,
    options: CoreCheckOptions,
    built_in_classes: &[&str],
    on_problem: &mut OnProblem<'_, ParseError>,
) -> Result<(), ParseError> {
    let class_problems = &program.deferred_class_problems;
    let misread: HashSet<usize> = class_problems
        .iter()
        .filter_map(|p| p.misread_class)
        .collect();
    // Where in the text each problem so far is.
    let mut places: HashSet<usize> = HashSet::new();
    // Where each `break` is which is reported.
    let mut breaks = HashSet::new();
    let mut ended: Option<ParseError> = None;
    let locator = LineLocator::new(source);
    let mut note = |problem: CoreCheckProblem| {
        let offset = problem_offset(&locator, &problem);
        if !places.insert(offset) {
            return Ok(());
        }
        on_problem(syntax_error_at(
            &locator,
            path,
            offset,
            problem.message.clone(),
        ))
        .map_err(|e| {
            ended = Some(e);
            problem
        })
    };

    let mut note_break = |problem: CoreCheckProblem| {
        breaks.insert(problem.span.as_ref().and_then(|span| span.start));
        note(problem)
    };
    let result = check_core_loop_breaks(program, &mut note_break)
        .and_then(|()| check_core_unreachable(program, source, &mut note))
        .and_then(|()| check_core_ignored_results(program, &mut breaks, &mut note))
        .and_then(|()| check_core_plain_voids(program, &breaks, &mut note))
        .and_then(|()| {
            class_problems
                .iter()
                .try_for_each(|p| note(deferred_problem(p.start, &p.message)))
        })
        .and_then(|()| {
            for found in check_core_classes(program, built_in_classes) {
                // A class whose tree isn't what its text was meant to be isn't checked further.
                let class_start = found.class_span.as_ref().and_then(|span| span.start);
                if class_start.is_none_or(|start| !misread.contains(&start)) {
                    note(found.problem)?;
                }
            }
            Ok(())
        })
        .and_then(|()| check_core_own_declaration_uses(program, &mut note))
        .and_then(|()| {
            let mut unused = program.deferred_unused_problems.iter();
            unused.try_for_each(|(start, message)| note(deferred_problem(*start, message)))
        })
        .and_then(|()| {
            let unused = core_unused_bindings(program, options);
            unused.into_iter().try_for_each(&mut note)
        });
    match result {
        Ok(()) => Ok(()),
        Err(_) => Err(ended.expect("what ended the checks")),
    }
}

/// Makes a problem of one which the parser found, given as its place in the text
/// and its message.
fn deferred_problem(start: usize, message: &str) -> CoreCheckProblem {
    CoreCheckProblem {
        message: message.to_string(),
        span: Some(Span {
            path: None,
            start: Some(start),
            length: None,
        }),
        is_of_name: false,
        name_index: 0,
        target: None,
    }
}

/// Runs [`check_core_syntax`] and shifts any syntax error's line and column by
/// `origin` (for text parsed from a stream after earlier reads).
pub fn check_core_syntax_with_origin(
    program: &CoreProgram,
    source: &str,
    path: Option<&FlanStringAtom>,
    options: CoreCheckOptions,
    built_in_classes: &[&str],
    origin: flan_fval1::StreamOrigin,
) -> Result<(), ParseError> {
    match check_core_syntax(program, source, path, options, built_in_classes) {
        Ok(()) => Ok(()),
        Err(ParseError::Syntax(mut syn)) => {
            if let (Some(line), Some(col)) = (syn.location.line, syn.location.column) {
                if origin.after_cr && source.starts_with('\n') {
                    if line == 1 {
                        syn.location.line = Some(origin.line);
                        syn.location.column = Some(origin.column);
                    } else if line == 2 {
                        syn.location.line = Some(origin.line);
                        syn.location.column = Some(origin.column + col - 1);
                    } else {
                        syn.location.line = Some(origin.line + line - 2);
                    }
                } else if line == 1 {
                    syn.location.line = Some(origin.line);
                    syn.location.column = Some(origin.column + col - 1);
                } else {
                    syn.location.line = Some(origin.line + line - 1);
                }
            }
            Err(ParseError::Syntax(syn))
        }
        Err(other) => Err(other),
    }
}

/// Gets where in the text a problem is, as a code-point offset.
#[cold]
fn problem_offset(locator: &LineLocator<'_>, problem: &CoreCheckProblem) -> usize {
    let offset = problem.span.as_ref().and_then(|s| s.start).unwrap_or(0);
    if problem.is_of_name {
        declared_name_offset(locator, offset, problem.name_index)
    } else {
        offset
    }
}

/// Makes the syntax error with a message, at a code-point offset.
#[cold]
fn syntax_error_at(
    locator: &LineLocator<'_>,
    path: Option<&FlanStringAtom>,
    offset: usize,
    message: String,
) -> ParseError {
    let pos = locator.position_of(offset);
    let loc = SyntaxLocation {
        path: path.cloned(),
        line: Some(pos.line),
        column: Some(pos.column),
    };
    ParseError::Syntax(Box::new(SyntaxError::new(message, loc)))
}

/// Finds the code-point offset of the declared name inside a declaration
/// starting at code-point offset `start_cp` in the source, mirroring JS
/// `LanguageParser.#nextDeclaredNamePosition()` and
/// `#nextImportedNamePosition()`. For an import, `name_index` is the index of
/// the binding whose name it is.
#[cold]
fn declared_name_offset(locator: &LineLocator<'_>, start_cp: usize, name_index: usize) -> usize {
    let slice = locator.text_from(start_cp);
    let mut lexer = StatementLexer::new(slice, None);
    let mut names_left = name_index;
    loop {
        let Ok(tok) = lexer.next_token() else {
            return start_cp;
        };
        if tok.kind == FlanTokenKind::End {
            return start_cp;
        }
        let text = tok.text(slice);
        let is_decl_start = matches!(
            text,
            "export"
                | "unused"
                | "static"
                | "public"
                | "const"
                | "let"
                | "fn"
                | "final"
                | "class"
                | "import"
                | "?"
                | "..."
                | ":"
                | "{"
                | ","
        );
        if tok.is_punct(",") {
            names_left = names_left.saturating_sub(1);
        }
        if names_left == 0 && !is_decl_start && !lexer.peek_token().is_punct(":") {
            return start_cp + slice[..tok.pos].chars().count();
        }
    }
}

fn opt_span_or<'a>(primary: Option<&'a Span>, fallback: Option<&'a Span>) -> Option<&'a Span> {
    primary
        .filter(|s| s.start.is_some() || s.path.is_some() || s.length.is_some())
        .or(fallback)
}

fn make_problem(
    message: impl Into<String>,
    span: Option<&Span>,
    target: Option<NodePtr>,
) -> CoreCheckProblem {
    CoreCheckProblem {
        message: message.into(),
        span: span.cloned(),
        is_of_name: false,
        name_index: 0,
        target,
    }
}

// ---------------------------------------------------------------------------
// Shared iterative child traversal & undo-log scope map
// ---------------------------------------------------------------------------

/// Undo-log lexical scope stack with O(1) push, O(1) lookup, and O(decls) pop.
pub(crate) struct UndoScopeMap<V> {
    depth: usize,
    stacks: HashMap<FlanStringAtom, Vec<(usize, V)>>,
    undo: Vec<FlanStringAtom>,
    marks: Vec<usize>,
}

impl<V: Copy> UndoScopeMap<V> {
    pub(crate) fn new() -> Self {
        Self {
            depth: 0,
            stacks: HashMap::new(),
            undo: Vec::new(),
            marks: Vec::new(),
        }
    }

    #[inline]
    pub(crate) fn push_scope(&mut self) {
        self.marks.push(self.undo.len());
        self.depth += 1;
    }

    pub(crate) fn pop_scope(&mut self) {
        let mark = self.marks.pop().expect("balanced scope stack");
        while self.undo.len() > mark {
            let name = self.undo.pop().expect("undo length > mark");
            if let Some(stack) = self.stacks.get_mut(&name) {
                stack.pop();
                if stack.is_empty() {
                    self.stacks.remove(&name);
                }
            }
        }
        self.depth -= 1;
    }

    #[inline]
    pub(crate) fn insert(&mut self, name: FlanStringAtom, val: V) {
        let depth = self.depth;
        if let Some(stack) = self.stacks.get_mut(&name)
            && let Some(last) = stack.last_mut()
            && last.0 == depth
        {
            last.1 = val;
            return;
        }
        self.stacks
            .entry(name.clone())
            .or_default()
            .push((depth, val));
        self.undo.push(name);
    }

    #[inline]
    pub(crate) fn get(&self, name: &FlanStringAtom) -> Option<V> {
        self.stacks
            .get(name)
            .and_then(|s| s.last())
            .map(|&(_, v)| v)
    }

    #[inline]
    fn get_with_depth(&self, name: &FlanStringAtom) -> Option<(usize, V)> {
        self.stacks.get(name).and_then(|s| s.last().copied())
    }

    /// Looks up `name`, optionally skipping any entry declared in the innermost
    /// scope (used for class member guards resolving in the enclosing class scope).
    #[inline]
    fn get_skip_innermost(&self, name: &FlanStringAtom, skip_innermost: bool) -> Option<V> {
        let stack = self.stacks.get(name)?;
        if skip_innermost && self.depth > 1 {
            for &(d, v) in stack.iter().rev() {
                if d < self.depth {
                    return Some(v);
                }
            }
            None
        } else {
            stack.last().map(|&(_, v)| v)
        }
    }
}

/// Pushes child expressions of non-scoping compound [`CoreExpr`] onto `stack`
/// in reverse order so popping visits them left-to-right. The guard of a
/// `GuardCheck` is a name, and not a [`CoreExpr`], so this leaves it out, and a
/// walk which handles names has to visit it before calling this.
pub(crate) fn push_core_expr_children<'a, T>(
    expr: &'a CoreExpr,
    stack: &mut Vec<T>,
    mut wrap: impl FnMut(&'a CoreExpr) -> T,
) {
    match expr {
        CoreExpr::Literal(_)
        | CoreExpr::Intrinsics
        | CoreExpr::VarRef(_)
        | CoreExpr::Super(_)
        | CoreExpr::Block(_)
        | CoreExpr::Try(_)
        | CoreExpr::Function(_)
        | CoreExpr::Class(_) => {}
        CoreExpr::Call(c) => {
            stack.push(wrap(&c.message));
            stack.push(wrap(&c.target));
        }
        CoreExpr::Message(m) => {
            for (_, v) in m.keywords.iter().rev() {
                stack.push(wrap(v));
            }
            for a in m.args.iter().rev() {
                stack.push(wrap(a));
            }
        }
        CoreExpr::VoidWrangler(vw) => {
            for op in vw.operands.iter().rev() {
                stack.push(wrap(op));
            }
        }
        CoreExpr::If(i) => {
            if let Some(ref eb) = i.else_branch {
                stack.push(wrap(eb));
            }
            stack.push(wrap(&i.then_branch));
            stack.push(wrap(&i.test));
        }
        CoreExpr::Loop(l) => {
            stack.push(wrap(&l.expr));
        }
        CoreExpr::IsVoid(iv) => {
            stack.push(wrap(&iv.expr));
        }
        CoreExpr::GuardCheck(gc) => {
            stack.push(wrap(&gc.expr));
        }
        CoreExpr::Throw(t) => {
            if let Some(ref kw) = t.keywords {
                stack.push(wrap(kw));
            }
            stack.push(wrap(&t.problem));
        }
        CoreExpr::SuperConstruct(sc) => {
            if let Some(ref kw) = sc.keywords {
                stack.push(wrap(kw));
            }
            stack.push(wrap(&sc.args));
        }
        CoreExpr::StaticRef(sr) => {
            stack.push(wrap(&sr.target));
        }
    }
}

// ---------------------------------------------------------------------------
// 1. LoopBreaks (iterative, over CoreProgram)
// ---------------------------------------------------------------------------

fn is_loop_breaker_name(name: &FlanStringAtom) -> bool {
    matches!(name.as_ascii(), Some("break break" | "break continue"))
}

fn breaker_name_atom(plain: &FlanStringAtom) -> FlanStringAtom {
    let mut buf = FlanStringAtomBuf::new();
    buf.push_str("break ");
    buf.push_string(plain);
    buf.into_atom()
}

enum LoopBreakWork<'a> {
    Expr(&'a CoreExpr, Option<&'a Span>),
    GuardRef(&'a CoreVarRef, Option<&'a Span>),
    VarDef(&'a CoreVarDef, Option<&'a Span>),
    BlockDef(&'a CoreBlockDef, Option<&'a Span>),
    BlockStmt(&'a CoreBlockStmt, Option<&'a Span>),
    FnDef(&'a CoreFunction, bool, Option<&'a Span>),
    ClassDef(&'a CoreClass, Option<&'a Span>),
    Declare(FlanStringAtom),
    /// Binds the breaker of a block.
    BindBreaker(FlanStringAtom),
    PushScope,
    PopScope,
    EnterFn,
    LeaveFn(usize),
}

fn check_core_loop_breaks(
    program: &CoreProgram,
    on_problem: &mut OnProblem<'_, CoreCheckProblem>,
) -> Result<(), CoreCheckProblem> {
    check_core_loop_breaks_impl(Some(program), None, on_problem)
}

pub(crate) fn check_core_loop_breaks_node(root: &CoreNode) -> Result<(), CoreCheckProblem> {
    match root {
        CoreNode::Program(p) => check_core_loop_breaks_impl(Some(p), None, &mut Err),
        other => check_core_loop_breaks_impl(None, Some(other), &mut Err),
    }
}

fn check_core_loop_breaks_impl(
    program: Option<&CoreProgram>,
    node: Option<&CoreNode>,
    on_problem: &mut OnProblem<'_, CoreCheckProblem>,
) -> Result<(), CoreCheckProblem> {
    let mut scopes: UndoScopeMap<bool> = UndoScopeMap::new();
    scopes.push_scope();
    let mut stack: Vec<LoopBreakWork<'_>> = Vec::new();
    if let Some(program) = program {
        for imp in &program.imports {
            for b in &imp.bindings {
                scopes.insert(b.name.clone(), false);
            }
        }
        stack.push(LoopBreakWork::Expr(&program.body, program.span.as_ref()));
    } else if let Some(node) = node {
        match node {
            CoreNode::Program(_) => unreachable!(),
            CoreNode::Expr(e) => stack.push(LoopBreakWork::Expr(e, None)),
            CoreNode::VarDef(v) => {
                let here = v.span.as_ref();
                stack.push(LoopBreakWork::Expr(&v.expr, here));
                if let Some(ref g) = v.guard {
                    stack.push(LoopBreakWork::GuardRef(g, here));
                }
            }
            CoreNode::VarSet(vs) => stack.push(LoopBreakWork::Expr(&vs.expr, vs.span.as_ref())),
            CoreNode::Arg(a) => {
                if let Some(ref g) = a.guard {
                    stack.push(LoopBreakWork::GuardRef(g, a.span.as_ref()));
                }
            }
            CoreNode::ClassVar(cv) => {
                if let Some(ref g) = cv.guard {
                    stack.push(LoopBreakWork::GuardRef(g, cv.span.as_ref()));
                }
            }
            CoreNode::OptionalGuard(og) => {
                stack.push(LoopBreakWork::GuardRef(&og.guard, og.span.as_ref()));
            }
            CoreNode::Import(_) | CoreNode::ModuleExport(_) | CoreNode::VoidGuard(_) => {}
        }
    }
    let mut fn_boundary: usize = 1;

    // Whether no loop in the function around a reference to a loop's breaker binds it. One of the
    // same name which refers to what a declaration binds isn't a reference to a breaker.
    let is_loopless = |name: &FlanStringAtom, scopes: &UndoScopeMap<bool>, boundary: usize| {
        is_loop_breaker_name(name)
            && match scopes.get_with_depth(name) {
                Some((depth, is_breaker)) => is_breaker && depth < boundary,
                None => true,
            }
    };

    let make_err = |ref_name: &FlanStringAtom,
                    span: Option<&Span>,
                    target: NodePtr,
                    scopes: &UndoScopeMap<bool>,
                    single_var_arg: Option<&FlanStringAtom>|
     -> CoreCheckProblem {
        let word = if ref_name.as_ascii() == Some("break break") {
            "break"
        } else {
            "continue"
        };
        // It is bound, then, by a loop outside of the function.
        if scopes.get(ref_name).is_some() {
            return make_problem(
                format!("Cannot use `{word}` here: no loop encloses it in this function."),
                span,
                Some(target),
            );
        }
        let block_hint = if word == "break"
            && let Some(vn) = single_var_arg
            && scopes.get(&breaker_name_atom(vn)) == Some(true)
        {
            let shown = variable_text_of(vn);
            let form = format!("break {}", reference_text_of(vn));
            format!("; to break the block `{shown}`, write `{form} <value>` or `{form}`")
        } else {
            String::new()
        };
        make_problem(
            format!("Cannot use `{word}` outside a loop{block_hint}."),
            span,
            Some(target),
        )
    };

    while let Some(item) = stack.pop() {
        match item {
            LoopBreakWork::PushScope => scopes.push_scope(),
            LoopBreakWork::PopScope => scopes.pop_scope(),
            LoopBreakWork::Declare(name) => scopes.insert(name, false),
            LoopBreakWork::BindBreaker(name) => scopes.insert(name, true),
            LoopBreakWork::EnterFn => {
                scopes.push_scope();
                fn_boundary = scopes.depth;
            }
            LoopBreakWork::LeaveFn(prev_boundary) => {
                scopes.pop_scope();
                fn_boundary = prev_boundary;
            }
            LoopBreakWork::GuardRef(v, outer) => {
                if is_loopless(&v.name, &scopes, fn_boundary) {
                    let err_span = opt_span_or(v.span.as_ref(), outer);
                    on_problem(make_err(
                        &v.name,
                        err_span,
                        NodePtr::VarRef(v),
                        &scopes,
                        None,
                    ))?;
                }
            }
            LoopBreakWork::BlockDef(def, outer) => match def {
                CoreBlockDef::Function(f) => stack.push(LoopBreakWork::FnDef(f, true, outer)),
                CoreBlockDef::Class(c) => stack.push(LoopBreakWork::ClassDef(c, outer)),
            },
            LoopBreakWork::ClassDef(cls, outer) => {
                let here = opt_span_or(cls.span.as_ref(), outer);
                stack.push(LoopBreakWork::PopScope);
                if cls.has_statics() {
                    for f in cls.static_funcs.iter().rev() {
                        stack.push(LoopBreakWork::FnDef(f, false, here));
                    }
                    for m in cls.static_methods.iter().rev() {
                        stack.push(LoopBreakWork::FnDef(m, false, here));
                    }
                    stack.push(LoopBreakWork::FnDef(&cls.static_constructor, false, here));
                    for v in cls.static_vars.iter().rev() {
                        if let Some(ref g) = v.guard {
                            stack.push(LoopBreakWork::GuardRef(
                                g,
                                opt_span_or(v.span.as_ref(), here),
                            ));
                        }
                    }
                }
                for f in cls.instance_funcs.iter().rev() {
                    stack.push(LoopBreakWork::FnDef(f, false, here));
                }
                for m in cls.instance_methods.iter().rev() {
                    stack.push(LoopBreakWork::FnDef(m, false, here));
                }
                stack.push(LoopBreakWork::FnDef(&cls.instance_constructor, false, here));
                for v in cls.instance_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        stack.push(LoopBreakWork::GuardRef(
                            g,
                            opt_span_or(v.span.as_ref(), here),
                        ));
                    }
                }
                for f in &cls.static_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(LoopBreakWork::Declare(n.clone()));
                    }
                }
                for v in &cls.static_vars {
                    stack.push(LoopBreakWork::Declare(v.name.clone()));
                }
                for f in &cls.instance_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(LoopBreakWork::Declare(n.clone()));
                    }
                }
                for v in &cls.instance_vars {
                    stack.push(LoopBreakWork::Declare(v.name.clone()));
                }
                stack.extend(cls.name.clone().map(LoopBreakWork::Declare));
                stack.push(LoopBreakWork::Declare(FlanStringAtom::from(THIS_NAME)));
                stack.push(LoopBreakWork::Declare(FlanStringAtom::from(CLASS_NAME)));
                stack.push(LoopBreakWork::PushScope);
                stack.push(LoopBreakWork::Expr(&cls.superclass, here));
            }
            LoopBreakWork::FnDef(fn_def, binds_own_name, outer) => {
                let here = opt_span_or(fn_def.span.as_ref(), outer);
                let prev_boundary = fn_boundary;
                stack.push(LoopBreakWork::LeaveFn(prev_boundary));
                stack.push(LoopBreakWork::Expr(&fn_def.expr, here));
                for a in &fn_def.args {
                    if let Some(ref n) = a.name {
                        stack.push(LoopBreakWork::Declare(n.clone()));
                    }
                }
                if binds_own_name {
                    stack.extend(fn_def.name.clone().map(LoopBreakWork::Declare));
                }
                stack.push(LoopBreakWork::EnterFn);
                if let Some(g) = fn_def.result_guard_ref() {
                    stack.push(LoopBreakWork::GuardRef(g, here));
                }
                for a in fn_def.args.iter().rev() {
                    if let Some(ref g) = a.guard {
                        stack.push(LoopBreakWork::GuardRef(
                            g,
                            opt_span_or(a.span.as_ref(), here),
                        ));
                    }
                }
            }
            LoopBreakWork::VarDef(v, outer) => {
                let here = opt_span_or(v.span.as_ref(), outer);
                stack.push(LoopBreakWork::Declare(v.name.clone()));
                stack.push(LoopBreakWork::Expr(&v.expr, here));
                if let Some(ref g) = v.guard {
                    stack.push(LoopBreakWork::GuardRef(g, here));
                }
            }
            LoopBreakWork::BlockStmt(stmt, outer) => match stmt {
                CoreBlockStmt::VarSet(vs) => {
                    let here = opt_span_or(vs.span.as_ref(), outer);
                    stack.push(LoopBreakWork::Expr(&vs.expr, here));
                }
                CoreBlockStmt::Expr(e) => stack.push(LoopBreakWork::Expr(e, outer)),
            },
            LoopBreakWork::Expr(expr, outer) => {
                let here = opt_span_or(expr.span(), outer);
                match expr {
                    CoreExpr::Literal(_) | CoreExpr::Intrinsics | CoreExpr::Super(_) => {}
                    CoreExpr::VarRef(v) => {
                        if is_loopless(&v.name, &scopes, fn_boundary) {
                            on_problem(make_err(
                                &v.name,
                                here,
                                NodePtr::VarRef(v.as_ref()),
                                &scopes,
                                None,
                            ))?;
                        }
                    }
                    CoreExpr::Call(c) => {
                        if let CoreExpr::VarRef(v) = c.target.as_ref()
                            && is_loopless(&v.name, &scopes, fn_boundary)
                        {
                            let single_var_arg = match c.message.as_ref() {
                                CoreExpr::Message(m)
                                    if m.args.len() == 1 && m.keywords.is_empty() =>
                                {
                                    match &m.args[0] {
                                        CoreExpr::VarRef(av) => Some(&av.name),
                                        _ => None,
                                    }
                                }
                                _ => None,
                            };
                            let err_span = opt_span_or(v.span.as_ref(), here);
                            on_problem(make_err(
                                &v.name,
                                err_span,
                                NodePtr::VarRef(v.as_ref()),
                                &scopes,
                                single_var_arg,
                            ))?;
                            stack.push(LoopBreakWork::Expr(&c.message, here));
                        } else {
                            stack.push(LoopBreakWork::Expr(&c.message, here));
                            stack.push(LoopBreakWork::Expr(&c.target, here));
                        }
                    }
                    CoreExpr::Block(b) => {
                        stack.push(LoopBreakWork::PopScope);
                        if let Some(ref res) = b.result {
                            stack.push(LoopBreakWork::Expr(res, here));
                        }
                        for st in b.statements.iter().rev() {
                            stack.push(LoopBreakWork::BlockStmt(st, here));
                        }
                        for f in b.funcs.iter().rev() {
                            stack.push(LoopBreakWork::BlockDef(f, here));
                        }
                        for f in &b.funcs {
                            if let Some(n) = f.name() {
                                stack.push(LoopBreakWork::Declare(n.clone()));
                            }
                        }
                        for v in b.vars.iter().rev() {
                            stack.push(LoopBreakWork::VarDef(v, here));
                        }
                        if let Some(ref br) = b.breaker_name {
                            stack.push(LoopBreakWork::BindBreaker(br.clone()));
                        }
                        stack.push(LoopBreakWork::PushScope);
                    }
                    CoreExpr::Try(t) => {
                        if let Some(ref fin) = t.finally_expr {
                            stack.push(LoopBreakWork::Expr(fin, here));
                        }
                        if let Some(ref h) = t.handler {
                            stack.push(LoopBreakWork::PopScope);
                            stack.push(LoopBreakWork::Expr(h, here));
                            if let Some(ref ca) = t.catch_arg
                                && let Some(ref cn) = ca.name
                            {
                                stack.push(LoopBreakWork::Declare(cn.clone()));
                            }
                            stack.push(LoopBreakWork::PushScope);
                        }
                        stack.push(LoopBreakWork::Expr(&t.body, here));
                    }
                    CoreExpr::Function(f) => stack.push(LoopBreakWork::FnDef(f, true, outer)),
                    CoreExpr::Class(c) => stack.push(LoopBreakWork::ClassDef(c, outer)),
                    other => {
                        if let CoreExpr::GuardCheck(gc) = other {
                            stack.push(LoopBreakWork::GuardRef(
                                gc.guard.var_ref(),
                                opt_span_or(gc.guard.optional_span(), here),
                            ));
                        }
                        push_core_expr_children(other, &mut stack, |e| LoopBreakWork::Expr(e, here))
                    }
                }
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 2. IgnoredResults (iterative, over CoreProgram)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Eq, PartialEq)]
enum IgnoredConstruct {
    If,
    Try,
    Finally,
    While,
    Block,
    NamedBlock(FlanStringAtom),
}

#[derive(Clone, Debug)]
struct Discard {
    construct: Option<IgnoredConstruct>,
    last_in_function: bool,
}

fn naming_of_breaker(breaker: Option<&FlanStringAtom>) -> IgnoredConstruct {
    let Some(target) = breaker.and_then(|b| b.strip_prefix("break ")) else {
        return IgnoredConstruct::Block;
    };
    match target.as_ascii() {
        Some("break") => IgnoredConstruct::While,
        Some("continue" | "return") => IgnoredConstruct::Block,
        _ => IgnoredConstruct::NamedBlock(target),
    }
}

fn format_ignored_result(construct: &IgnoredConstruct, last_in_function: bool) -> String {
    let text = match construct {
        IgnoredConstruct::If => {
            "Cannot use a `=>` statement in an `if` whose value is not used".to_string()
        }
        IgnoredConstruct::Try => {
            "Cannot use a `=>` statement in a `try` whose value is not used".to_string()
        }
        IgnoredConstruct::Finally => {
            "Cannot use a `=>` statement in the `finally` of a `try`, whose value is never used"
                .to_string()
        }
        IgnoredConstruct::While => {
            "Cannot use a `=>` statement in the block of a `while`, whose value is never used"
                .to_string()
        }
        IgnoredConstruct::NamedBlock(name) => format!(
            "Cannot use a `=>` statement in `block {}`, whose value is not used",
            reference_text_of(name)
        ),
        IgnoredConstruct::Block => {
            "Cannot use a `=>` statement in a block whose value is not used".to_string()
        }
    };
    if last_in_function {
        format!("{text}; to give the function's result, use `return`.")
    } else {
        format!("{text}.")
    }
}

fn format_ignored_break(breaker_name: &FlanStringAtom) -> String {
    match naming_of_breaker(Some(breaker_name)) {
        IgnoredConstruct::While => {
            "Cannot `break` with a value out of a `while` whose value is not used.".to_string()
        }
        IgnoredConstruct::NamedBlock(name) => {
            let shown = reference_text_of(&name);
            format!(
                "Cannot `break {shown}` with a value out of `block {shown}`, whose value is not used."
            )
        }
        _ => "Cannot break with a value out of a block whose value is not used.".to_string(),
    }
}

/// Checks whether a call's message is a `break` call that passes a value
/// (matching JS `IgnoredResults.#breakIn`).
fn is_break_call_with_value(message: &CoreExpr) -> bool {
    match message {
        CoreExpr::Message(m) => m.name.as_ascii() == Some("break") && !m.args.is_empty(),
        CoreExpr::Literal(lit) => match &lit.value {
            Value::Message(m) => m.name().as_ascii() == Some("break") && !m.args().is_empty(),
            _ => false,
        },
        CoreExpr::Call(c)
            if matches!(c.target.as_ref(), CoreExpr::Intrinsics)
                && matches!(
                    c.message.as_ref(),
                    CoreExpr::Message(m)
                        if m.name.as_ascii() == Some("message")
                            && m.keywords.is_empty()
                            && (2..=3).contains(&m.args.len())
                ) =>
        {
            // A message made at run time may have an argument, whatever its arguments are made
            // from.
            matches!(
                c.message.as_ref(),
                CoreExpr::Message(m)
                    if matches!(
                        &m.args[0],
                        CoreExpr::Literal(lit)
                            if matches!(
                                &lit.value,
                                Value::Symbol(sym) if sym.as_ascii() == Some("break")
                            )
                    )
            )
        }
        _ => false,
    }
}

/// What a function is, as far as [`check_core_ignored_results`] goes.
#[derive(Clone, Copy, PartialEq)]
enum FnRole {
    /// A function expression or statement, which binds its own name in its expression.
    Plain,
    /// A method or helper function of a class, which doesn't bind its name there itself.
    Member,
    /// A constructor or static constructor of a class, which likewise doesn't, and gives no value.
    Ctor,
}

enum IgnoredWork<'a> {
    Expr(&'a CoreExpr, Option<Discard>, bool, Option<&'a Span>),
    VarDef(&'a CoreVarDef, Option<&'a Span>),
    BlockDef(&'a CoreBlockDef, Option<&'a Span>),
    FnDef(&'a CoreFunction, Option<&'a Span>, FnRole),
    ClassDef(&'a CoreClass, Option<&'a Span>),
    BindBreaker(FlanStringAtom, Option<bool>),
    PushScope,
    PopScope,
}

/// Checks that no stated result is unused, as JS `IgnoredResults` does. Adds to
/// `breaks` where each `break` starts whose value isn't used.
fn check_core_ignored_results(
    program: &CoreProgram,
    breaks: &mut HashSet<Option<usize>>,
    on_problem: &mut OnProblem<'_, CoreCheckProblem>,
) -> Result<(), CoreCheckProblem> {
    check_core_ignored_results_impl(Some(program), None, breaks, on_problem)
}

pub(crate) fn check_core_ignored_results_node(root: &CoreNode) -> Result<(), CoreCheckProblem> {
    let breaks = &mut HashSet::new();
    match root {
        CoreNode::Program(p) => check_core_ignored_results_impl(Some(p), None, breaks, &mut Err),
        other => check_core_ignored_results_impl(None, Some(other), breaks, &mut Err),
    }
}

fn check_core_ignored_results_impl(
    program: Option<&CoreProgram>,
    node: Option<&CoreNode>,
    breaks: &mut HashSet<Option<usize>>,
    on_problem: &mut OnProblem<'_, CoreCheckProblem>,
) -> Result<(), CoreCheckProblem> {
    let mut breaker_scopes: UndoScopeMap<Option<bool>> = UndoScopeMap::new();
    breaker_scopes.push_scope();
    let mut stack: Vec<IgnoredWork<'_>> = Vec::new();
    if let Some(program) = program {
        for imp in &program.imports {
            for b in &imp.bindings {
                breaker_scopes.insert(b.name.clone(), None);
            }
        }
        stack.push(IgnoredWork::Expr(
            &program.body,
            None,
            false,
            program.span.as_ref(),
        ));
    } else if let Some(node) = node {
        match node {
            CoreNode::Program(_) => unreachable!(),
            CoreNode::Expr(e) => stack.push(IgnoredWork::Expr(e, None, false, None)),
            CoreNode::VarDef(v) => stack.push(IgnoredWork::VarDef(v, None)),
            CoreNode::VarSet(vs) => {
                stack.push(IgnoredWork::Expr(&vs.expr, None, false, vs.span.as_ref()));
            }
            CoreNode::Import(_)
            | CoreNode::ModuleExport(_)
            | CoreNode::Arg(_)
            | CoreNode::ClassVar(_)
            | CoreNode::OptionalGuard(_)
            | CoreNode::VoidGuard(_) => {}
        }
    }

    while let Some(item) = stack.pop() {
        match item {
            IgnoredWork::PushScope => breaker_scopes.push_scope(),
            IgnoredWork::PopScope => breaker_scopes.pop_scope(),
            IgnoredWork::BindBreaker(name, discarded) => {
                breaker_scopes.insert(name, discarded);
            }
            IgnoredWork::BlockDef(def, outer) => match def {
                CoreBlockDef::Function(f) => {
                    stack.push(IgnoredWork::FnDef(f, outer, FnRole::Plain));
                }
                CoreBlockDef::Class(c) => stack.push(IgnoredWork::ClassDef(c, outer)),
            },
            IgnoredWork::VarDef(v, outer) => {
                let here = opt_span_or(v.span.as_ref(), outer);
                stack.push(IgnoredWork::Expr(&v.expr, None, false, here));
            }
            IgnoredWork::ClassDef(cls, outer) => {
                let here = opt_span_or(cls.span.as_ref(), outer);
                stack.push(IgnoredWork::PopScope);
                for f in cls.static_funcs.iter().rev() {
                    stack.push(IgnoredWork::FnDef(f, here, FnRole::Member));
                }
                for m in cls.static_methods.iter().rev() {
                    stack.push(IgnoredWork::FnDef(m, here, FnRole::Member));
                }
                stack.push(IgnoredWork::FnDef(
                    &cls.static_constructor,
                    here,
                    FnRole::Ctor,
                ));
                for f in cls.instance_funcs.iter().rev() {
                    stack.push(IgnoredWork::FnDef(f, here, FnRole::Member));
                }
                for m in cls.instance_methods.iter().rev() {
                    stack.push(IgnoredWork::FnDef(m, here, FnRole::Member));
                }
                stack.push(IgnoredWork::FnDef(
                    &cls.instance_constructor,
                    here,
                    FnRole::Ctor,
                ));
                for f in &cls.static_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(IgnoredWork::BindBreaker(n.clone(), None));
                    }
                }
                for v in &cls.static_vars {
                    stack.push(IgnoredWork::BindBreaker(v.name.clone(), None));
                }
                for f in &cls.instance_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(IgnoredWork::BindBreaker(n.clone(), None));
                    }
                }
                for v in &cls.instance_vars {
                    stack.push(IgnoredWork::BindBreaker(v.name.clone(), None));
                }
                stack.push(IgnoredWork::BindBreaker(
                    FlanStringAtom::from(THIS_NAME),
                    None,
                ));
                stack.push(IgnoredWork::BindBreaker(
                    FlanStringAtom::from(CLASS_NAME),
                    None,
                ));
                if let Some(ref n) = cls.name {
                    stack.push(IgnoredWork::BindBreaker(n.clone(), None));
                }
                stack.push(IgnoredWork::PushScope);
                stack.push(IgnoredWork::Expr(&cls.superclass, None, false, here));
            }
            IgnoredWork::FnDef(fn_def, outer, role) => {
                let here = opt_span_or(fn_def.span.as_ref(), outer);
                stack.push(IgnoredWork::PopScope);
                let is_body =
                    role != FnRole::Ctor && matches!(fn_def.expr.as_ref(), CoreExpr::Block(_));
                stack.push(IgnoredWork::Expr(&fn_def.expr, None, is_body, here));
                for a in &fn_def.args {
                    if let Some(ref n) = a.name {
                        stack.push(IgnoredWork::BindBreaker(n.clone(), None));
                    }
                }
                if role == FnRole::Plain
                    && let Some(ref n) = fn_def.name
                {
                    stack.push(IgnoredWork::BindBreaker(n.clone(), None));
                }
                stack.push(IgnoredWork::PushScope);
            }
            IgnoredWork::Expr(expr, discard, is_fn_body, outer) => {
                let here = opt_span_or(expr.span(), outer);
                match expr {
                    CoreExpr::Block(b) => {
                        if let Some(d) = discard.as_ref()
                            && let Some(ref res) = b.result
                        {
                            let mut at: &CoreExpr = res;
                            while let CoreExpr::Block(inner_b) = at
                                && let Some(ref inner_res) = inner_b.result
                            {
                                at = inner_res;
                            }
                            let construct = d
                                .construct
                                .clone()
                                .unwrap_or_else(|| naming_of_breaker(b.breaker_name.as_ref()));
                            let msg = format_ignored_result(&construct, d.last_in_function);
                            let err_span = opt_span_or(at.span(), opt_span_or(res.span(), here));
                            on_problem(make_problem(msg, err_span, Some(NodePtr::Expr(at))))?;
                        }
                        stack.push(IgnoredWork::PopScope);
                        if let Some(ref res) = b.result {
                            stack.push(IgnoredWork::Expr(res, None, false, here));
                        }
                        let is_continue =
                            b.breaker_name.as_ref().and_then(FlanStringAtom::as_ascii)
                                == Some("break continue");
                        let last_idx = b.statements.len().saturating_sub(1);
                        for (i, st) in b.statements.iter().enumerate().rev() {
                            match st {
                                CoreBlockStmt::VarSet(vs) => {
                                    let vs_span = opt_span_or(vs.span.as_ref(), here);
                                    stack.push(IgnoredWork::Expr(&vs.expr, None, false, vs_span));
                                }
                                CoreBlockStmt::Expr(e) => {
                                    let is_last = is_fn_body && i == last_idx && b.result.is_none();
                                    let forced =
                                        if is_continue && matches!(e.as_ref(), CoreExpr::If(_)) {
                                            Some(IgnoredConstruct::While)
                                        } else {
                                            None
                                        };
                                    let pass_fn_body = is_last
                                        && matches!(e.as_ref(), CoreExpr::Block(ib) if ib.breaker_name.is_none());
                                    stack.push(IgnoredWork::Expr(
                                        e,
                                        Some(Discard {
                                            construct: forced,
                                            last_in_function: is_last,
                                        }),
                                        pass_fn_body,
                                        here,
                                    ));
                                }
                            }
                        }
                        for f in b.funcs.iter().rev() {
                            stack.push(IgnoredWork::BlockDef(f, here));
                        }
                        for f in &b.funcs {
                            if let Some(n) = f.name() {
                                stack.push(IgnoredWork::BindBreaker(n.clone(), None));
                            }
                        }
                        // Each variable is in scope only after its own declaration.
                        for v in b.vars.iter().rev() {
                            stack.push(IgnoredWork::BindBreaker(v.name.clone(), None));
                            stack.push(IgnoredWork::VarDef(v, here));
                        }
                        if let Some(ref br) = b.breaker_name {
                            stack.push(IgnoredWork::BindBreaker(
                                br.clone(),
                                Some(discard.is_some()),
                            ));
                        }
                        stack.push(IgnoredWork::PushScope);
                    }
                    CoreExpr::If(i) => {
                        let branch_discard = discard.map(|d| Discard {
                            construct: d.construct.or(Some(IgnoredConstruct::If)),
                            last_in_function: d.last_in_function,
                        });
                        if let Some(ref eb) = i.else_branch {
                            stack.push(IgnoredWork::Expr(eb, branch_discard.clone(), false, here));
                        }
                        stack.push(IgnoredWork::Expr(
                            &i.then_branch,
                            branch_discard,
                            false,
                            here,
                        ));
                        stack.push(IgnoredWork::Expr(&i.test, None, false, here));
                    }
                    CoreExpr::Loop(l) => {
                        stack.push(IgnoredWork::Expr(
                            &l.expr,
                            Some(Discard {
                                construct: None,
                                last_in_function: false,
                            }),
                            false,
                            here,
                        ));
                    }
                    CoreExpr::Try(t) => {
                        let branch_discard = discard.map(|d| Discard {
                            construct: d.construct.or(Some(IgnoredConstruct::Try)),
                            last_in_function: d.last_in_function,
                        });
                        if let Some(ref fin) = t.finally_expr {
                            stack.push(IgnoredWork::Expr(
                                fin,
                                Some(Discard {
                                    construct: Some(IgnoredConstruct::Finally),
                                    last_in_function: false,
                                }),
                                false,
                                here,
                            ));
                        }
                        if let Some(ref handler) = t.handler {
                            stack.push(IgnoredWork::PopScope);
                            stack.push(IgnoredWork::Expr(
                                handler,
                                branch_discard.clone(),
                                false,
                                here,
                            ));
                            if let Some(ref ca) = t.catch_arg
                                && let Some(ref cn) = ca.name
                            {
                                stack.push(IgnoredWork::BindBreaker(cn.clone(), None));
                            }
                            stack.push(IgnoredWork::PushScope);
                        }
                        stack.push(IgnoredWork::Expr(&t.body, branch_discard, false, here));
                    }
                    CoreExpr::Call(c) => {
                        if let CoreExpr::VarRef(v) = c.target.as_ref()
                            && breaker_scopes.get(&v.name) == Some(Some(true))
                            && is_break_call_with_value(&c.message)
                        {
                            breaks.insert(here.and_then(|span| span.start));
                            on_problem(make_problem(
                                format_ignored_break(&v.name),
                                here,
                                Some(NodePtr::Expr(expr)),
                            ))?;
                        }
                        stack.push(IgnoredWork::Expr(&c.message, None, false, here));
                        stack.push(IgnoredWork::Expr(&c.target, None, false, here));
                    }
                    CoreExpr::Function(f) => {
                        stack.push(IgnoredWork::FnDef(f, outer, FnRole::Plain));
                    }
                    CoreExpr::Class(c) => stack.push(IgnoredWork::ClassDef(c, outer)),
                    other => push_core_expr_children(other, &mut stack, |e| {
                        IgnoredWork::Expr(e, None, false, here)
                    }),
                }
            }
        }
    }
    Ok(())
}

/// Checks that no statement is unreachable (see [`Completion`]). This is only for a program which
/// was parsed from text.
fn check_core_unreachable(
    program: &CoreProgram,
    source: &str,
    on_problem: &mut OnProblem<'_, CoreCheckProblem>,
) -> Result<(), CoreCheckProblem> {
    let locator = LineLocator::new(source);
    for Unreachable { span, before } in Completion::of(program).all_unreachable() {
        let reason = match before.and_then(|before| line_ended_escape_of(before, &locator)) {
            None => "the statement before it cannot complete normally".to_string(),
            Some(form) => format!(
                "a value for the `{form}` before it must begin on the same line as that `{form}`"
            ),
        };
        let message = format!("Unreachable statement: {reason}.");
        on_problem(make_problem(message, Some(span), None))?;
    }
    Ok(())
}

/// Gets the text of a `return` or a `break` which has no value because a line break ended it, if a
/// statement is one. (A name in it may be written in another way than in the source.)
fn line_ended_escape_of(statement: &CoreExpr, locator: &LineLocator<'_>) -> Option<String> {
    let CoreExpr::Call(call) = statement else {
        return None;
    };
    let CoreExpr::VarRef(target) = call.target.as_ref() else {
        return None;
    };
    let span = call.span.as_ref()?;
    // One with a value is longer than the words which name what it exits. So is a call of `break`
    // which the program writes out as a call.
    let words = target.span.as_ref()?;
    if (words.start, words.length) != (span.start, span.length) {
        return None;
    }
    let name = target.name.strip_prefix("break ")?;
    let form = match name.as_ascii() {
        Some("return") => "return".to_string(),
        Some("break") => "break".to_string(),
        Some("continue") => return None,
        _ => format!("break {}", reference_text_of(&name)),
    };
    let end = span.start? + span.length?;
    is_at_line_end(locator.text_from(end).chars()).then_some(form)
}

/// Whether nothing but spaces and comments come before the next line break in a text. A line break
/// within a `/* ... */` comment doesn't count.
fn is_at_line_end(text: impl Iterator<Item = char>) -> bool {
    let mut text = text.peekable();
    while let Some(c) = text.next() {
        match (c, text.peek()) {
            ('\n' | '\r', _) | ('/', Some('/')) => return true,
            (' ' | '\t', _) => {}
            ('/', Some('*')) => {
                text.next();
                let mut last = ' ';
                for c in text.by_ref() {
                    if (last, c) == ('*', '/') {
                        break;
                    }
                    last = c;
                }
            }
            _ => return false,
        }
    }
    false
}

// ---------------------------------------------------------------------------
// PlainVoids (iterative, over CoreProgram)
// ---------------------------------------------------------------------------

/// The word `void`, in parentheses or not, written where a value is required.
struct PlainVoid<'a> {
    /// What the value is for.
    use_desc: &'static str,
    /// What follows the rest of the message, to state what to write instead.
    hint: Cow<'static, str>,
    span: &'a Span,
    /// If it's the value of a `break` or a `return`, where that starts.
    escape_start: Option<usize>,
}

/// What [`check_core_plain_voids`] has found, and what it has noted about what it has yet to visit.
#[derive(Default)]
struct PlainVoids<'a> {
    /// What's been found, by where each starts.
    found: BTreeMap<Option<usize>, PlainVoid<'a>>,
    /// The calls which make the records of templates' holes. The interpolator checks the values of
    /// those, and this doesn't.
    holes: HashSet<*const CoreCall>,
    /// Where the `break` or `return` starts whose value is being checked, if it's one's.
    escape_start: Option<usize>,
}

enum PlainVoidWork<'a> {
    Expr(&'a CoreExpr),
    FnDef(&'a CoreFunction),
    ClassDef(&'a CoreClass),
}

const VOID_ARG: &str = "an argument";
const VOID_KEYWORD_ARG: &str = "a keyword argument";
const VOID_OPERAND: &str = "an operand";
const VOID_VARIABLE: &str = "the value of a variable";
const VOID_RESULT_HINT: &str = "; to give none, write `=> ?void`";

/// Checks that the word `void` isn't written where a value is required: as an argument, an
/// operand, the value of a variable, an unmarked result, and so on. Any such `void` is sure to be
/// an error at run time. Reports them in the order of the text. This is only for a program which
/// was parsed from text.
///
/// `breaks` is where each `break` starts whose value isn't used. That is reported already, so such a
/// `break` whose value is `void` isn't reported again.
fn check_core_plain_voids(
    program: &CoreProgram,
    breaks: &HashSet<Option<usize>>,
    on_problem: &mut OnProblem<'_, CoreCheckProblem>,
) -> Result<(), CoreCheckProblem> {
    let mut found = PlainVoids::default();
    let mut stack = vec![PlainVoidWork::Expr(&program.body)];
    while let Some(item) = stack.pop() {
        match item {
            PlainVoidWork::FnDef(f) => {
                // With a result guard, the parser has seen to it.
                if f.result_guard.is_none() && !f.result_opt {
                    found.check(&f.expr, "the result of this function", VOID_RESULT_HINT);
                }
                stack.push(PlainVoidWork::Expr(&f.expr));
            }
            PlainVoidWork::ClassDef(c) => {
                found.check(&c.superclass, "a class's superclass", "");
                stack.push(PlainVoidWork::Expr(&c.superclass));
                stack.push(PlainVoidWork::FnDef(&c.instance_constructor));
                stack.push(PlainVoidWork::FnDef(&c.static_constructor));
                let funcs = c
                    .instance_methods
                    .iter()
                    .chain(&c.instance_funcs)
                    .chain(&c.static_methods)
                    .chain(&c.static_funcs);
                stack.extend(funcs.map(PlainVoidWork::FnDef));
            }
            PlainVoidWork::Expr(expr) => {
                found.check_in(expr);
                match expr {
                    CoreExpr::Block(b) => {
                        stack.extend(b.vars.iter().map(|v| PlainVoidWork::Expr(&v.expr)));
                        stack.extend(b.funcs.iter().map(|def| match def {
                            CoreBlockDef::Function(f) => PlainVoidWork::FnDef(f),
                            CoreBlockDef::Class(c) => PlainVoidWork::ClassDef(c),
                        }));
                        stack.extend(b.statements.iter().map(|st| match st {
                            CoreBlockStmt::VarSet(vs) => PlainVoidWork::Expr(&vs.expr),
                            CoreBlockStmt::Expr(e) => PlainVoidWork::Expr(e),
                        }));
                        stack.extend(b.result.iter().map(|e| PlainVoidWork::Expr(e)));
                    }
                    CoreExpr::Try(t) => {
                        stack.push(PlainVoidWork::Expr(&t.body));
                        stack.extend(t.handler.iter().map(|e| PlainVoidWork::Expr(e)));
                        stack.extend(t.finally_expr.iter().map(|e| PlainVoidWork::Expr(e)));
                    }
                    CoreExpr::Function(f) => stack.push(PlainVoidWork::FnDef(f)),
                    CoreExpr::Class(c) => stack.push(PlainVoidWork::ClassDef(c)),
                    other => push_core_expr_children(other, &mut stack, PlainVoidWork::Expr),
                }
            }
        }
    }
    for PlainVoid {
        use_desc,
        hint,
        span,
        escape_start,
    } in found.found.into_values()
    {
        if escape_start.is_some() && breaks.contains(&escape_start) {
            continue;
        }
        on_problem(make_problem(
            format!("Cannot use an expression which produces `void` as {use_desc}{hint}."),
            Some(span),
            None,
        ))?;
    }
    Ok(())
}

impl<'a> PlainVoids<'a> {
    /// Notes an expression which is where a value is required, if it's `void`.
    fn check(
        &mut self,
        expr: &'a CoreExpr,
        use_desc: &'static str,
        hint: impl Into<Cow<'static, str>>,
    ) {
        // `void` is the block with nothing in it.
        if let CoreExpr::Block(b) = expr
            && b.statements.is_empty()
            && b.vars.is_empty()
            && b.funcs.is_empty()
            && b.result.is_none()
            && b.breaker_name.is_none()
            && let Some(span) = &b.span
        {
            self.found.entry(span.start).or_insert_with(|| PlainVoid {
                use_desc,
                hint: hint.into(),
                span,
                escape_start: self.escape_start,
            });
        }
    }

    /// Checks what is directly in an expression.
    fn check_in(&mut self, expr: &'a CoreExpr) {
        match expr {
            CoreExpr::Block(b) => {
                for v in b.vars.iter().filter(|v| !v.opt) {
                    self.check(&v.expr, VOID_VARIABLE, "");
                }
                for st in &b.statements {
                    if let CoreBlockStmt::VarSet(vs) = st
                        && !vs.opt
                    {
                        self.check(&vs.expr, VOID_VARIABLE, "");
                    }
                }
                if let Some(result) = &b.result
                    && !b.result_opt
                {
                    self.check(result, "the result of this block", VOID_RESULT_HINT);
                }
            }
            CoreExpr::Call(c) => self.check_call(c),
            CoreExpr::GuardCheck(gc) => {
                if gc.guard.optional().is_none() {
                    self.check(&gc.expr, "the value which a guard checks", "");
                }
            }
            CoreExpr::If(i) => self.check(&i.test, "a test", ""),
            CoreExpr::Throw(t) => self.check(&t.problem, "the problem of a `throw`", ""),
            _ => {}
        }
    }

    /// Checks what is directly in a call.
    fn check_call(&mut self, call: &'a CoreCall) {
        let CoreExpr::Message(message) = &*call.message else {
            let use_desc = match made_call_name(&call.message) {
                Some(name) => void_receiver_use(name),
                None => "the receiver of an applied message",
            };
            self.check(&call.target, use_desc, "");
            self.check(&call.message, "a message to apply", "");
            return;
        };
        let name = message.name.as_ascii().unwrap_or("");

        if matches!(&*call.target, CoreExpr::Intrinsics) {
            let use_desc = match name {
                "interpolate" => {
                    for hole in message.args.iter().skip(1) {
                        self.note_hole(hole);
                    }
                    return;
                }
                "record" if self.holes.contains(&std::ptr::from_ref(call)) => return,
                "record" => VOID_KEYWORD_ARG,
                // An operator's operands. (A spread's is checked with what it's in.)
                _ if name.starts_with("infix ") => VOID_OPERAND,
                _ => VOID_ARG,
            };
            for arg in &message.args {
                self.check(arg, use_desc, "");
            }
            return;
        }

        self.check(&call.target, void_receiver_use(name), "");
        if let CoreExpr::VarRef(v) = &*call.target
            && name == "break"
            && let Some((use_desc, form)) = escape_of(&v.name)
        {
            self.escape_start = call.span.as_ref().and_then(|span| span.start);
            for arg in &message.args {
                self.check(arg, use_desc, format!("; to give none, write `{form}`"));
            }
            self.escape_start = None;
        } else {
            let use_desc = match name {
                "op []" => "a bracket key",
                "op [..]" | "op [..!]" => "a slice bound",
                _ => VOID_ARG,
            };
            for arg in &message.args {
                self.check(arg, use_desc, "");
            }
        }
        for (_, value) in &message.keywords {
            self.check(value, VOID_KEYWORD_ARG, "");
        }
    }

    /// Notes the calls which make the record of a template's hole, and the record of the hole's
    /// keywords, which is in it.
    fn note_hole(&mut self, expr: &CoreExpr) {
        // The record's own node, and then those in it: at most the hole's, its keywords', and the
        // pieces of each.
        let mut waiting = vec![expr];
        while let Some(expr) = waiting.pop() {
            let CoreExpr::Call(call) = expr else {
                continue;
            };
            let CoreExpr::Message(message) = &*call.message else {
                continue;
            };
            if matches!(&*call.target, CoreExpr::Intrinsics) {
                self.holes.insert(std::ptr::from_ref(&**call));
                for pair in message.args.as_chunks::<2>().0 {
                    if let CoreExpr::Literal(key) = &pair[0]
                        && let Value::Symbol(key) = &key.value
                        && key.as_atom().as_ascii() == Some("keywords")
                    {
                        waiting.push(&pair[1]);
                    }
                }
            } else if message.name.as_ascii() == Some("overlay") {
                waiting.extend(&message.args);
            }
        }
    }
}

/// Returns the name of the method which a call calls, given the expression which makes the call's
/// message at run time. Returns `None` if the call instead applies a message, as in `f(*m)`.
fn made_call_name(message: &CoreExpr) -> Option<&str> {
    let CoreExpr::Call(call) = message else {
        return None;
    };
    if call.span.is_some() || !matches!(&*call.target, CoreExpr::Intrinsics) {
        return None;
    }
    let CoreExpr::Message(making) = &*call.message else {
        return None;
    };
    if making.name.as_ascii() != Some("message") {
        return None;
    }
    match making.args.first()? {
        CoreExpr::Literal(name) => match &name.value {
            Value::Symbol(name) => Some(name.as_atom().as_ascii().unwrap_or("")),
            _ => None,
        },
        _ => None,
    }
}

/// Returns what the value of the escape which calls a breaker is, and how a program writes that
/// escape with no value, such as `break k`, or `None` if `name` isn't a breaker's.
fn escape_of(name: &FlanStringAtom) -> Option<(&'static str, String)> {
    let label = name.strip_prefix("break ")?;
    match label.as_ascii() {
        Some("return") => Some(("the value of a `return`", "return".to_string())),
        Some("break") => Some(("the value of a `break`", "break".to_string())),
        _ => Some((
            "the value of a `break`",
            format!("break {}", reference_text_of(&label)),
        )),
    }
}

/// Returns what the target of a call of a method is.
fn void_receiver_use(name: &str) -> &'static str {
    match name {
        "op !" | "op +" | "op -" | "op ~" => VOID_OPERAND,
        "op ()" => "the receiver of a call",
        "op []" => "the receiver of a bracket form",
        "op [..]" | "op [..!]" => "the receiver of a slice form",
        "op new" => "the class of a `new`",
        _ if name.starts_with("get ") => "the receiver of a getter call",
        _ => "the receiver of a method call",
    }
}

// ---------------------------------------------------------------------------
// 4. OwnDeclarationUses (iterative, over CoreProgram)
// ---------------------------------------------------------------------------

enum OwnUseWork<'a> {
    Expr(&'a CoreExpr, Option<&'a Span>),
    VarDef(&'a CoreVarDef, Option<&'a Span>),
    BlockDef(&'a CoreBlockDef, Option<&'a Span>),
    BlockStmt(&'a CoreBlockStmt, Option<&'a Span>),
    FnDef(&'a CoreFunction, bool, Option<&'a Span>),
    ClassDef(&'a CoreClass, Option<&'a Span>),
    GuardRef(&'a CoreVarRef, Option<&'a Span>),
    PopPending(FlanStringAtom, Option<usize>),
    AddShadow(FlanStringAtom),
    PushScope,
    PopScope,
}

fn check_core_own_declaration_uses(
    program: &CoreProgram,
    on_problem: &mut OnProblem<'_, CoreCheckProblem>,
) -> Result<(), CoreCheckProblem> {
    check_core_own_declaration_uses_impl(Some(program), None, on_problem)
}

pub(crate) fn check_core_own_declaration_uses_node(
    root: &CoreNode,
) -> Result<(), CoreCheckProblem> {
    match root {
        CoreNode::Program(p) => check_core_own_declaration_uses_impl(Some(p), None, &mut Err),
        other => check_core_own_declaration_uses_impl(None, Some(other), &mut Err),
    }
}

fn check_core_own_declaration_uses_impl(
    program: Option<&CoreProgram>,
    node: Option<&CoreNode>,
    on_problem: &mut OnProblem<'_, CoreCheckProblem>,
) -> Result<(), CoreCheckProblem> {
    let mut pending: HashMap<FlanStringAtom, usize> = HashMap::new();
    let mut block_shadows: Vec<HashSet<FlanStringAtom>> = vec![HashSet::new()];
    let mut stack: Vec<OwnUseWork<'_>> = Vec::new();
    if let Some(program) = program {
        stack.push(OwnUseWork::Expr(&program.body, program.span.as_ref()));
    } else if let Some(node) = node {
        match node {
            CoreNode::Program(_) => unreachable!(),
            CoreNode::Expr(e) => stack.push(OwnUseWork::Expr(e, None)),
            CoreNode::VarDef(v) => {
                // A standalone `VarDef` at the root has no enclosing block,
                // so its own name is not pending (matching `OwnDeclarationUses.js`).
                let here = v.span.as_ref();
                stack.push(OwnUseWork::Expr(&v.expr, here));
                if let Some(ref g) = v.guard {
                    stack.push(OwnUseWork::GuardRef(g, here));
                }
            }
            CoreNode::VarSet(vs) => stack.push(OwnUseWork::Expr(&vs.expr, vs.span.as_ref())),
            CoreNode::Import(_)
            | CoreNode::ModuleExport(_)
            | CoreNode::Arg(_)
            | CoreNode::ClassVar(_)
            | CoreNode::OptionalGuard(_)
            | CoreNode::VoidGuard(_) => {}
        }
    }

    let is_own_use = |name: &FlanStringAtom,
                      pending: &HashMap<FlanStringAtom, usize>,
                      shadows: &[HashSet<FlanStringAtom>]|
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
            OwnUseWork::PushScope => block_shadows.push(HashSet::new()),
            OwnUseWork::PopScope => {
                block_shadows.pop();
            }
            OwnUseWork::GuardRef(g, outer) => {
                if is_own_use(&g.name, &pending, &block_shadows) {
                    on_problem(make_problem(
                        format!(
                            "Cannot use `{}` in its own declaration.",
                            variable_text_of(&g.name)
                        ),
                        opt_span_or(g.span.as_ref(), outer),
                        Some(NodePtr::VarRef(g)),
                    ))?;
                }
            }
            OwnUseWork::BlockDef(def, outer) => match def {
                CoreBlockDef::Function(f) => stack.push(OwnUseWork::FnDef(f, true, outer)),
                CoreBlockDef::Class(c) => stack.push(OwnUseWork::ClassDef(c, outer)),
            },
            OwnUseWork::ClassDef(cls, outer) => {
                let here = opt_span_or(cls.span.as_ref(), outer);
                stack.push(OwnUseWork::PopScope);
                for f in cls.static_funcs.iter().rev() {
                    stack.push(OwnUseWork::FnDef(f, true, here));
                }
                for m in cls.static_methods.iter().rev() {
                    stack.push(OwnUseWork::FnDef(m, false, here));
                }
                stack.push(OwnUseWork::FnDef(&cls.static_constructor, false, here));
                for v in cls.static_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        stack.push(OwnUseWork::GuardRef(g, opt_span_or(v.span.as_ref(), here)));
                    }
                }
                for f in cls.instance_funcs.iter().rev() {
                    stack.push(OwnUseWork::FnDef(f, true, here));
                }
                for m in cls.instance_methods.iter().rev() {
                    stack.push(OwnUseWork::FnDef(m, false, here));
                }
                stack.push(OwnUseWork::FnDef(&cls.instance_constructor, false, here));
                for v in cls.instance_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        stack.push(OwnUseWork::GuardRef(g, opt_span_or(v.span.as_ref(), here)));
                    }
                }
                for f in &cls.static_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(OwnUseWork::AddShadow(n.clone()));
                    }
                }
                for v in &cls.static_vars {
                    stack.push(OwnUseWork::AddShadow(v.name.clone()));
                }
                for f in &cls.instance_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(OwnUseWork::AddShadow(n.clone()));
                    }
                }
                for v in &cls.instance_vars {
                    stack.push(OwnUseWork::AddShadow(v.name.clone()));
                }
                stack.extend(cls.name.clone().map(OwnUseWork::AddShadow));
                stack.push(OwnUseWork::AddShadow(FlanStringAtom::from(THIS_NAME)));
                stack.push(OwnUseWork::PushScope);
                stack.push(OwnUseWork::Expr(&cls.superclass, here));
            }
            OwnUseWork::FnDef(fn_def, binds_own_name, outer) => {
                let here = opt_span_or(fn_def.span.as_ref(), outer);
                stack.push(OwnUseWork::PopScope);
                stack.push(OwnUseWork::Expr(&fn_def.expr, here));
                for a in &fn_def.args {
                    if let Some(ref n) = a.name {
                        stack.push(OwnUseWork::AddShadow(n.clone()));
                    }
                }
                if binds_own_name {
                    stack.extend(fn_def.name.clone().map(OwnUseWork::AddShadow));
                }
                stack.push(OwnUseWork::PushScope);
                if let Some(g) = fn_def.result_guard_ref() {
                    stack.push(OwnUseWork::GuardRef(g, here));
                }
                for a in fn_def.args.iter().rev() {
                    if let Some(ref g) = a.guard {
                        stack.push(OwnUseWork::GuardRef(g, opt_span_or(a.span.as_ref(), here)));
                    }
                }
            }
            OwnUseWork::VarDef(v, outer) => {
                let here = opt_span_or(v.span.as_ref(), outer);
                let prev = pending.insert(v.name.clone(), block_shadows.len());
                stack.push(OwnUseWork::AddShadow(v.name.clone()));
                stack.push(OwnUseWork::PopPending(v.name.clone(), prev));
                stack.push(OwnUseWork::Expr(&v.expr, here));
                if let Some(ref g) = v.guard {
                    stack.push(OwnUseWork::GuardRef(g, here));
                }
            }
            OwnUseWork::BlockStmt(stmt, outer) => match stmt {
                CoreBlockStmt::VarSet(vs) => {
                    let here = opt_span_or(vs.span.as_ref(), outer);
                    if is_own_use(&vs.name, &pending, &block_shadows) {
                        on_problem(make_problem(
                            format!(
                                "Cannot use `{}` in its own declaration.",
                                variable_text_of(&vs.name)
                            ),
                            here,
                            Some(NodePtr::VarSet(vs.as_ref())),
                        ))?;
                    }
                    stack.push(OwnUseWork::Expr(&vs.expr, here));
                }
                CoreBlockStmt::Expr(e) => stack.push(OwnUseWork::Expr(e, outer)),
            },
            OwnUseWork::Expr(expr, outer) => {
                let here = opt_span_or(expr.span(), outer);
                match expr {
                    CoreExpr::Literal(_) | CoreExpr::Intrinsics | CoreExpr::Super(_) => {}
                    CoreExpr::VarRef(v) => {
                        if is_own_use(&v.name, &pending, &block_shadows) {
                            on_problem(make_problem(
                                format!(
                                    "Cannot use `{}` in its own declaration.",
                                    variable_text_of(&v.name)
                                ),
                                here,
                                Some(NodePtr::VarRef(v.as_ref())),
                            ))?;
                        }
                    }
                    CoreExpr::Block(b) => {
                        stack.push(OwnUseWork::PopScope);
                        if let Some(ref res) = b.result {
                            stack.push(OwnUseWork::Expr(res, here));
                        }
                        for st in b.statements.iter().rev() {
                            stack.push(OwnUseWork::BlockStmt(st, here));
                        }
                        for f in b.funcs.iter().rev() {
                            stack.push(OwnUseWork::BlockDef(f, here));
                        }
                        for f in &b.funcs {
                            if let Some(n) = f.name() {
                                stack.push(OwnUseWork::AddShadow(n.clone()));
                            }
                        }
                        for v in b.vars.iter().rev() {
                            stack.push(OwnUseWork::VarDef(v, here));
                        }
                        if let Some(ref br) = b.breaker_name {
                            stack.push(OwnUseWork::AddShadow(br.clone()));
                        }
                        stack.push(OwnUseWork::PushScope);
                    }
                    CoreExpr::Try(t) => {
                        if let Some(ref fin) = t.finally_expr {
                            stack.push(OwnUseWork::Expr(fin, here));
                        }
                        if let Some(ref h) = t.handler {
                            stack.push(OwnUseWork::PopScope);
                            stack.push(OwnUseWork::Expr(h, here));
                            if let Some(ref ca) = t.catch_arg
                                && let Some(ref cn) = ca.name
                            {
                                stack.push(OwnUseWork::AddShadow(cn.clone()));
                            }
                            stack.push(OwnUseWork::PushScope);
                        }
                        stack.push(OwnUseWork::Expr(&t.body, here));
                    }
                    CoreExpr::Function(f) => stack.push(OwnUseWork::FnDef(f, true, outer)),
                    CoreExpr::Class(c) => stack.push(OwnUseWork::ClassDef(c, outer)),
                    other => {
                        if let CoreExpr::GuardCheck(gc) = other {
                            stack.push(OwnUseWork::GuardRef(
                                gc.guard.var_ref(),
                                opt_span_or(gc.guard.optional_span(), here),
                            ));
                        }
                        push_core_expr_children(other, &mut stack, |e| OwnUseWork::Expr(e, here))
                    }
                }
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// 5. UnusedBindings (iterative, over CoreProgram)
// ---------------------------------------------------------------------------

struct TrackedBinding {
    name: FlanStringAtom,
    what: &'static str,
    span: Option<Span>,
    target: NodePtr,
    marked_unused: bool,
    used: bool,
    /// Whether the walk is in its own code, where a reference doesn't count as
    /// a use of it.
    in_own_code: bool,
}

enum UnusedWork<'a> {
    Expr(&'a CoreExpr, Option<&'a Span>),
    VarDef(&'a CoreVarDef, Option<&'a Span>),
    BlockDef(&'a CoreBlockDef, Option<&'a Span>),
    BlockStmt(&'a CoreBlockStmt, Option<&'a Span>),
    FnDef(&'a CoreFunction, bool, bool, Option<&'a Span>), // (fn_def, args_count, binds_own_name, outer)
    /// A class, with the name of its slot if it is a static member class.
    ClassDef(&'a CoreClass, Option<&'a Span>, Option<&'a FlanStringAtom>),
    GuardRef(&'a CoreVarRef),
    Declare {
        name: FlanStringAtom,
        what: Option<&'static str>,
        span: Option<Span>,
        target: Option<NodePtr>,
        unused: bool,
        pre_used: bool,
    },
    DeclareStatic {
        name: FlanStringAtom,
        what: &'static str,
        span: Option<Span>,
        target: NodePtr,
        unused: bool,
    },
    /// Enters (`true`) or leaves the code of a static helper function or member
    /// class of the innermost class.
    OwnCode(&'a FlanStringAtom, bool),
    PushClass(Option<&'a FlanStringAtom>),
    PopClass,
    PushScope,
    PopScope,
}

/// Gives the bindings which break the rule of `UnusedBindings`, in order.
fn core_unused_bindings(program: &CoreProgram, options: CoreCheckOptions) -> Vec<CoreCheckProblem> {
    core_unused_bindings_impl(Some(program), None, options)
}

pub(crate) fn check_core_unused_bindings_node(
    root: &CoreNode,
    options: CoreCheckOptions,
) -> Result<(), CoreCheckProblem> {
    let found = match root {
        CoreNode::Program(p) => core_unused_bindings_impl(Some(p), None, options),
        other => core_unused_bindings_impl(None, Some(other), options),
    };
    found.into_iter().next().map_or(Ok(()), Err)
}

fn core_unused_bindings_impl(
    program: Option<&CoreProgram>,
    node: Option<&CoreNode>,
    options: CoreCheckOptions,
) -> Vec<CoreCheckProblem> {
    // Collect definitions that count as read by definition (`#readAnyway` in
    // JS `UnusedBindings.js`), keyed by node pointer identity.
    let mut read_anyway_vars: HashSet<*const CoreVarDef> = HashSet::new();
    let mut read_anyway_defs: HashSet<*const CoreBlockDef> = HashSet::new();

    if let Some(program) = program
        && let CoreExpr::Block(root_block) = program.body.as_ref()
    {
        let exported_names: HashSet<&FlanStringAtom> = program.exports.iter().collect();
        let mut cur: Option<&CoreBlock> = Some(root_block);
        let mut depth = 0usize;
        while let Some(b) = cur {
            let allow_repl_unused = depth < options.allow_unused_top_block_depth;
            for v in &b.vars {
                if exported_names.contains(&v.name) || (allow_repl_unused && !v.unused) {
                    read_anyway_vars.insert(std::ptr::from_ref(v));
                }
            }
            for f in &b.funcs {
                let is_main = matches!(
                    f,
                    CoreBlockDef::Function(fn_def)
                        if fn_def.name.as_ref().and_then(FlanStringAtom::as_ascii) == Some("main")
                );
                let is_exported = f.name().is_some_and(|n| exported_names.contains(n));
                if is_main || is_exported || (allow_repl_unused && !f.unused()) {
                    read_anyway_defs.insert(std::ptr::from_ref(f));
                }
            }
            cur = b.nested_top_level_block();
            depth += 1;
        }
    }

    let mut tracked: Vec<TrackedBinding> = Vec::new();
    let mut scopes: UndoScopeMap<Option<usize>> = UndoScopeMap::new();
    scopes.push_scope();
    let mut class_stack: Vec<(Option<&FlanStringAtom>, HashMap<FlanStringAtom, usize>)> =
        Vec::new();
    let mut stack: Vec<UnusedWork<'_>> = Vec::new();

    if let Some(program) = program {
        scopes.insert(FlanStringAtom::from("intrinsics"), None);
        for imp in &program.imports {
            let imp_span = opt_span_or(imp.span.as_ref(), program.span.as_ref()).cloned();
            let imp_ptr = NodePtr::Import(imp);
            if let Some(ref ns) = imp.namespace {
                let idx = tracked.len();
                tracked.push(TrackedBinding {
                    name: ns.clone(),
                    what: "import",
                    span: imp_span.clone(),
                    target: imp_ptr,
                    marked_unused: false,
                    used: options.allow_unused_imports || !imp.bindings.is_empty(),
                    in_own_code: false,
                });
                scopes.insert(ns.clone(), Some(idx));
                for b in &imp.bindings {
                    scopes.insert(b.name.clone(), None);
                }
            } else {
                for b in &imp.bindings {
                    let idx = tracked.len();
                    tracked.push(TrackedBinding {
                        name: b.name.clone(),
                        what: "import",
                        span: imp_span.clone(),
                        target: imp_ptr,
                        marked_unused: false,
                        used: options.allow_unused_imports,
                        in_own_code: false,
                    });
                    scopes.insert(b.name.clone(), Some(idx));
                }
            }
        }

        // A top-level program's synthetic function (`emit result`, optional itemName)
        // does not count its arguments as unused bindings.
        if let CoreExpr::Function(f) = program.body.as_ref()
            && f.args
                .first()
                .and_then(|a| a.name.as_ref())
                .and_then(FlanStringAtom::as_ascii)
                == Some("emit result")
        {
            stack.push(UnusedWork::FnDef(f, false, false, program.span.as_ref()));
        } else {
            stack.push(UnusedWork::Expr(&program.body, program.span.as_ref()));
        }
    } else if let Some(node) = node {
        match node {
            CoreNode::Program(_) => unreachable!(),
            CoreNode::Expr(e) => stack.push(UnusedWork::Expr(e, None)),
            CoreNode::VarDef(v) => {
                // Standalone `VarDef` at root only walks `guard` and `expr`
                // (not declared into a block scope), matching `UnusedBindings.js`.
                let here = v.span.as_ref();
                stack.push(UnusedWork::Expr(&v.expr, here));
                if let Some(ref g) = v.guard {
                    stack.push(UnusedWork::GuardRef(g));
                }
            }
            CoreNode::VarSet(vs) => stack.push(UnusedWork::Expr(&vs.expr, vs.span.as_ref())),
            CoreNode::Arg(a) => {
                if let Some(ref g) = a.guard {
                    stack.push(UnusedWork::GuardRef(g));
                }
            }
            CoreNode::OptionalGuard(og) => stack.push(UnusedWork::GuardRef(&og.guard)),
            CoreNode::Import(_)
            | CoreNode::ModuleExport(_)
            | CoreNode::ClassVar(_)
            | CoreNode::VoidGuard(_) => {}
        }
    }

    let mark_used = |name: &FlanStringAtom,
                     scopes: &UndoScopeMap<Option<usize>>,
                     tracked: &mut [TrackedBinding]| {
        if let Some(Some(idx)) = scopes.get(name) {
            tracked[idx].used = true;
        }
    };

    while let Some(item) = stack.pop() {
        match item {
            UnusedWork::PushClass(own_name) => {
                class_stack.push((own_name, HashMap::new()));
            }
            UnusedWork::PopClass => {
                class_stack.pop();
            }
            UnusedWork::OwnCode(name, is_in) => {
                if let Some(&idx) = class_stack.last().and_then(|(_, s)| s.get(name)) {
                    tracked[idx].in_own_code = is_in;
                }
            }
            UnusedWork::PushScope => scopes.push_scope(),
            UnusedWork::PopScope => scopes.pop_scope(),
            UnusedWork::DeclareStatic {
                name,
                what,
                span,
                target,
                unused,
            } => {
                let idx = tracked.len();
                tracked.push(TrackedBinding {
                    name: name.clone(),
                    what,
                    span,
                    target,
                    marked_unused: unused,
                    used: false,
                    in_own_code: false,
                });
                if let Some((_, statics)) = class_stack.last_mut() {
                    statics.insert(name.clone(), idx);
                }
                scopes.insert(name, Some(idx));
            }
            UnusedWork::Declare {
                name,
                what,
                span,
                target,
                unused,
                pre_used,
            } => {
                let entry = if let Some(w) = what {
                    let idx = tracked.len();
                    tracked.push(TrackedBinding {
                        name: name.clone(),
                        what: w,
                        span,
                        target: target.expect("tracked binding has target"),
                        marked_unused: unused,
                        used: pre_used,
                        in_own_code: false,
                    });
                    Some(idx)
                } else {
                    None
                };
                scopes.insert(name, entry);
            }
            UnusedWork::GuardRef(g) => {
                mark_used(&g.name, &scopes, &mut tracked);
            }
            UnusedWork::BlockDef(def, outer) => match def {
                CoreBlockDef::Function(f) => stack.push(UnusedWork::FnDef(f, true, true, outer)),
                CoreBlockDef::Class(c) => stack.push(UnusedWork::ClassDef(c, outer, None)),
            },
            UnusedWork::ClassDef(cls, outer, slot) => {
                let here = opt_span_or(cls.span.as_ref(), outer);
                if let Some(name) = slot {
                    stack.push(UnusedWork::OwnCode(name, false));
                }
                stack.push(UnusedWork::PopScope);
                stack.push(UnusedWork::PopClass);
                for f in cls.static_funcs.iter().rev() {
                    let name = f.name.as_ref().expect("helper function has a name");
                    stack.push(UnusedWork::OwnCode(name, false));
                    stack.push(UnusedWork::FnDef(f, true, true, here));
                    stack.push(UnusedWork::OwnCode(name, true));
                }
                for m in cls.static_methods.iter().rev() {
                    stack.push(UnusedWork::FnDef(m, true, false, here));
                }
                for f in cls.instance_funcs.iter().rev() {
                    stack.push(UnusedWork::FnDef(f, true, true, here));
                }
                for m in cls.instance_methods.iter().rev() {
                    stack.push(UnusedWork::FnDef(m, true, false, here));
                }
                stack.push(UnusedWork::FnDef(
                    &cls.static_constructor,
                    true,
                    false,
                    here,
                ));
                stack.push(UnusedWork::FnDef(
                    &cls.instance_constructor,
                    true,
                    false,
                    here,
                ));
                for v in cls.static_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        stack.push(UnusedWork::GuardRef(g));
                    }
                }
                for v in cls.instance_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        stack.push(UnusedWork::GuardRef(g));
                    }
                }
                for f in cls.static_funcs.iter().rev() {
                    if let Some(ref n) = f.name {
                        stack.push(UnusedWork::DeclareStatic {
                            name: n.clone(),
                            what: "static helper function",
                            span: opt_span_or(f.span.as_ref(), here).cloned(),
                            target: NodePtr::Function(f),
                            unused: f.unused,
                        });
                    }
                }
                for v in cls.static_vars.iter().rev() {
                    stack.push(UnusedWork::DeclareStatic {
                        name: v.name.clone(),
                        what: if v.member_class {
                            "static member class"
                        } else {
                            "static variable"
                        },
                        span: opt_span_or(v.span.as_ref(), here).cloned(),
                        target: NodePtr::ClassVar(v),
                        unused: v.unused,
                    });
                }
                for f in cls.instance_funcs.iter().rev() {
                    if let Some(ref n) = f.name {
                        stack.push(UnusedWork::Declare {
                            name: n.clone(),
                            what: Some("helper function"),
                            span: opt_span_or(f.span.as_ref(), here).cloned(),
                            target: Some(NodePtr::Function(f)),
                            unused: f.unused,
                            pre_used: false,
                        });
                    }
                }
                for v in cls.instance_vars.iter().rev() {
                    stack.push(UnusedWork::Declare {
                        name: v.name.clone(),
                        what: Some(if v.member_class {
                            "member class"
                        } else {
                            "instance variable"
                        }),
                        span: opt_span_or(v.span.as_ref(), here).cloned(),
                        target: Some(NodePtr::ClassVar(v)),
                        unused: v.unused,
                        pre_used: false,
                    });
                }
                for name in cls.name.iter().cloned().chain([
                    FlanStringAtom::from(CLASS_NAME),
                    FlanStringAtom::from(THIS_NAME),
                ]) {
                    stack.push(UnusedWork::Declare {
                        name,
                        what: None,
                        span: here.cloned(),
                        target: None,
                        unused: false,
                        pre_used: false,
                    });
                }
                stack.push(UnusedWork::PushClass(cls.name.as_ref()));
                stack.push(UnusedWork::PushScope);
                if let Some(name) = slot {
                    stack.push(UnusedWork::OwnCode(name, true));
                }
                stack.push(UnusedWork::Expr(&cls.superclass, here));
            }
            UnusedWork::FnDef(fn_def, args_count, binds_own_name, outer) => {
                let here = opt_span_or(fn_def.span.as_ref(), outer);
                stack.push(UnusedWork::PopScope);
                stack.push(UnusedWork::Expr(&fn_def.expr, here));
                for a in fn_def.args.iter().rev() {
                    if let Some(ref n) = a.name {
                        stack.push(UnusedWork::Declare {
                            name: n.clone(),
                            what: if args_count { Some("argument") } else { None },
                            span: opt_span_or(a.span.as_ref(), here).cloned(),
                            target: args_count.then_some(NodePtr::Arg(a)),
                            unused: a.unused,
                            pre_used: false,
                        });
                    }
                }
                if binds_own_name && let Some(ref name) = fn_def.name {
                    stack.push(UnusedWork::Declare {
                        name: name.clone(),
                        what: None,
                        span: here.cloned(),
                        target: None,
                        unused: false,
                        pre_used: false,
                    });
                }
                stack.push(UnusedWork::PushScope);
                if let Some(g) = fn_def.result_guard_ref() {
                    stack.push(UnusedWork::GuardRef(g));
                }
                for a in fn_def.args.iter().rev() {
                    if let Some(ref g) = a.guard {
                        stack.push(UnusedWork::GuardRef(g));
                    }
                }
            }
            UnusedWork::VarDef(v, outer) => {
                let here = opt_span_or(v.span.as_ref(), outer);
                let pre_used = read_anyway_vars.contains(&std::ptr::from_ref(v));
                stack.push(UnusedWork::Declare {
                    name: v.name.clone(),
                    what: Some("variable"),
                    span: here.cloned(),
                    target: Some(NodePtr::VarDef(v)),
                    unused: v.unused,
                    pre_used,
                });
                stack.push(UnusedWork::Expr(&v.expr, here));
                if let Some(ref g) = v.guard {
                    stack.push(UnusedWork::GuardRef(g));
                }
            }
            UnusedWork::BlockStmt(stmt, outer) => match stmt {
                CoreBlockStmt::VarSet(vs) => {
                    // Plain assignment does not mark the target variable used;
                    // compound assignments (`x += 1`) already lowered to read
                    // `VarRef(x)` inside `vs.expr`.
                    let here = opt_span_or(vs.span.as_ref(), outer);
                    let is_member_class = || {
                        scopes
                            .get(&vs.name)
                            .flatten()
                            .is_some_and(|idx| tracked[idx].what == "static member class")
                    };
                    if let CoreExpr::Class(ref c) = *vs.expr
                        && is_member_class()
                    {
                        // The making of a static member class, which its slot is assigned.
                        stack.push(UnusedWork::ClassDef(c, here, Some(&vs.name)));
                    } else {
                        stack.push(UnusedWork::Expr(&vs.expr, here));
                    }
                }
                CoreBlockStmt::Expr(e) => stack.push(UnusedWork::Expr(e, outer)),
            },
            UnusedWork::Expr(expr, outer) => {
                let here = opt_span_or(expr.span(), outer);
                match expr {
                    CoreExpr::Literal(_) | CoreExpr::Intrinsics | CoreExpr::Super(_) => {}
                    CoreExpr::VarRef(v) => {
                        mark_used(&v.name, &scopes, &mut tracked);
                    }
                    CoreExpr::Block(b) => {
                        stack.push(UnusedWork::PopScope);
                        if let Some(ref res) = b.result {
                            stack.push(UnusedWork::Expr(res, here));
                        }
                        for st in b.statements.iter().rev() {
                            stack.push(UnusedWork::BlockStmt(st, here));
                        }
                        for f in b.funcs.iter().rev() {
                            stack.push(UnusedWork::BlockDef(f, here));
                        }
                        for f in b.funcs.iter().rev() {
                            if let Some(n) = f.name() {
                                let what = match f {
                                    CoreBlockDef::Function(_) => "function",
                                    CoreBlockDef::Class(_) => "class",
                                };
                                let pre_used = read_anyway_defs.contains(&std::ptr::from_ref(f));
                                stack.push(UnusedWork::Declare {
                                    name: n.clone(),
                                    what: Some(what),
                                    span: opt_span_or(f.span(), here).cloned(),
                                    target: Some(NodePtr::BlockDef(f)),
                                    unused: f.unused(),
                                    pre_used,
                                });
                            }
                        }
                        for v in b.vars.iter().rev() {
                            stack.push(UnusedWork::VarDef(v, here));
                        }
                        if let Some(ref br) = b.breaker_name {
                            stack.push(UnusedWork::Declare {
                                name: br.clone(),
                                what: None,
                                span: here.cloned(),
                                target: None,
                                unused: false,
                                pre_used: false,
                            });
                        }
                        stack.push(UnusedWork::PushScope);
                    }
                    CoreExpr::Try(t) => {
                        if let Some(ref fin) = t.finally_expr {
                            stack.push(UnusedWork::Expr(fin, here));
                        }
                        if let Some(ref h) = t.handler {
                            stack.push(UnusedWork::PopScope);
                            stack.push(UnusedWork::Expr(h, here));
                            if let Some(ref ca) = t.catch_arg
                                && let Some(ref cn) = ca.name
                            {
                                stack.push(UnusedWork::Declare {
                                    name: cn.clone(),
                                    what: Some("variable"),
                                    span: opt_span_or(ca.span.as_ref(), here).cloned(),
                                    target: Some(NodePtr::Arg(ca)),
                                    unused: ca.unused,
                                    pre_used: false,
                                });
                            }
                            stack.push(UnusedWork::PushScope);
                        }
                        stack.push(UnusedWork::Expr(&t.body, here));
                    }
                    CoreExpr::Function(f) => stack.push(UnusedWork::FnDef(f, true, true, outer)),
                    CoreExpr::Class(c) => stack.push(UnusedWork::ClassDef(c, outer, None)),
                    CoreExpr::StaticRef(sr) => {
                        if let CoreExpr::VarRef(tv) = sr.target.as_ref() {
                            for (cls_own, statics) in class_stack.iter().rev() {
                                if tv.name.as_ascii() == Some(CLASS_NAME)
                                    || Some(&tv.name) == *cls_own
                                {
                                    if let Some(&idx) = statics.get(&sr.name)
                                        && !tracked[idx].in_own_code
                                    {
                                        tracked[idx].used = true;
                                    }
                                    break;
                                }
                            }
                        }
                        stack.push(UnusedWork::Expr(&sr.target, here));
                    }
                    other => {
                        if let CoreExpr::GuardCheck(gc) = other {
                            stack.push(UnusedWork::GuardRef(gc.guard.var_ref()));
                        }
                        push_core_expr_children(other, &mut stack, |e| UnusedWork::Expr(e, here))
                    }
                }
            }
        }
    }

    let mut result = Vec::new();
    for (i, b) in tracked.iter().enumerate() {
        if !b.marked_unused && !b.used {
            let shown = variable_text_of(&b.name);
            if b.what == "import" {
                // The names of one import are tracked in their order.
                let earlier = tracked[..i].iter().filter(|o| o.target == b.target);
                result.push(CoreCheckProblem {
                    is_of_name: true,
                    name_index: earlier.count(),
                    ..make_problem(
                        format!("Unused import `{shown}`: use it, or remove it."),
                        b.span.as_ref(),
                        Some(b.target),
                    )
                });
            } else {
                result.push(make_problem(
                    format!("Unused {} `{shown}`: use it, or mark it `unused`.", b.what),
                    b.span.as_ref(),
                    Some(b.target),
                ));
            }
        }
        if b.marked_unused && b.used {
            result.push(make_problem(
                format!(
                    "Cannot mark `{}` unused: it is used.",
                    variable_text_of(&b.name)
                ),
                b.span.as_ref(),
                Some(b.target),
            ));
        }
    }
    result
}

// ---------------------------------------------------------------------------
// 6. UnboundVariable & MutableGuard check (iterative, over CoreProgram)
// ---------------------------------------------------------------------------

enum UnboundWork<'a> {
    Expr(&'a CoreExpr),
    VarDef(&'a CoreVarDef),
    VarSetName(&'a CoreVarSet),
    BlockDef(&'a CoreBlockDef),
    BlockStmt(&'a CoreBlockStmt),
    FnDef(&'a CoreFunction, bool, bool), // (fn_def, guards_in_parent, binds_own_name)
    ClassDef(&'a CoreClass),
    GuardRef(&'a CoreVarRef, bool, Option<&'a Span>),
    Declare {
        name: FlanStringAtom,
        is_mutable: bool,
    },
    PushScope,
    PopScope,
    PopSpan,
}

fn non_empty_span_ref(sp: Option<&Span>) -> Option<&Span> {
    sp.filter(|s| s.path.is_some() || s.start.is_some() || s.length.is_some())
}

/// Gives the span which locates a node: its `own`, with the path it inherits, if
/// it has one, and otherwise that of what is `around` it.
pub fn locating_span(own: Option<&Span>, around: Option<&Span>) -> Option<Span> {
    let Some(sp) = non_empty_span_ref(own) else {
        return around.cloned();
    };
    if sp.path.is_none()
        && let Some(path) = around.and_then(|a| a.path.as_ref())
    {
        Some(Span {
            path: Some(path.clone()),
            start: sp.start,
            length: sp.length,
        })
    } else {
        Some(sp.clone())
    }
}

/// Binding error found by [`check_core_bindings`].
#[derive(Clone, Debug)]
pub enum BindingError {
    /// Reference or assignment to a variable not in scope.
    UnboundVariable {
        /// Referenced variable name.
        name: FlanStringAtom,
        /// Inherited span of the reference, if any.
        span: Option<Span>,
    },
    /// A mutable (`let`) binding used as a guard.
    MutableGuard {
        /// Guard variable name.
        name: FlanStringAtom,
        /// Inherited span of the guard reference, if any.
        span: Option<Span>,
    },
}

/// Checks a [`CoreProgram`] for unbound variable references and mutable
/// (`let`) bindings used as guards, against `prelude`, `grants`, and
/// `top_level`. Unbound variables take precedence over mutable guards.
pub fn check_core_bindings(
    program: &CoreProgram,
    prelude: &ScopeBindings,
    grants: &ScopeBindings,
    top_level: &ScopeBindings,
) -> Result<(), BindingError> {
    let problems = core_binding_problems(program, prelude, grants, top_level);
    problems.into_iter().next().map_or(Ok(()), Err)
}

/// Does what [`check_core_bindings`] does, but gives every problem found: first
/// each name which nothing binds, at its first use, and then each guard which is
/// a mutable binding.
///
/// Some references which nothing binds are errors of `LoopBreaks` or
/// `OwnDeclarationUses`. This leaves out those, so that each mistake is
/// reported just once.
pub fn core_binding_problems(
    program: &CoreProgram,
    prelude: &ScopeBindings,
    grants: &ScopeBindings,
    top_level: &ScopeBindings,
) -> Vec<BindingError> {
    let scopes = || {
        let mut scopes: UndoScopeMap<bool> = UndoScopeMap::new();
        scopes.push_scope();
        scopes.insert(FlanStringAtom::from("intrinsics"), false);
        for k in grants.keys() {
            scopes.insert(k.clone(), false);
        }
        for k in prelude.keys() {
            scopes.insert(k.clone(), false);
        }
        for (k, info) in top_level {
            let is_mut = matches!(info.kind, BindingKind::Let { .. });
            scopes.insert(k.clone(), is_mut);
        }
        scopes.push_scope();
        for imp in &program.imports {
            for b in &imp.bindings {
                scopes.insert(b.name.clone(), false);
            }
        }
        scopes
    };

    let none = HashSet::new();
    let found = bindings_in(program, scopes(), &none, ClassOrder::Names);
    let mutable_guards = match found.mutable_guards.len() {
        0 | 1 => found.mutable_guards,
        _ => bindings_in(program, scopes(), &none, ClassOrder::Guards).mutable_guards,
    };
    let mut result = found.unbound;
    if !result.is_empty() {
        let mut others: HashSet<NodePtr> = HashSet::new();
        let mut note = |problem: CoreCheckProblem| {
            others.extend(problem.target);
            Ok(())
        };
        check_core_loop_breaks(program, &mut note)
            .and_then(|()| check_core_own_declaration_uses(program, &mut note))
            .expect("nothing ends the checks");
        // A name whose first use is another error may have a later one which isn't.
        if result.iter().any(|(_, target)| others.contains(target)) {
            result = bindings_in(program, scopes(), &others, ClassOrder::Names).unbound;
        }
    }
    // A guard in a class which breaks a rule may be meant for one of its members.
    let broken = if mutable_guards.is_empty() {
        Vec::new()
    } else {
        check_core_classes(program, &[])
    };
    let is_in_broken = |guard: &BindingError| {
        let BindingError::MutableGuard { span, .. } = guard else {
            return false;
        };
        let start = span.as_ref().and_then(|s| s.start);
        start.is_some_and(|start| broken.iter().any(|found| found.is_of_class_around(start)))
    };
    result
        .into_iter()
        .map(|(error, _)| error)
        .chain(mutable_guards.into_iter().filter(|g| !is_in_broken(g)))
        .collect()
}

/// Gives the span which locates the first reference in a program's body to each
/// name which it doesn't declare itself, such as those which its imports bind. A
/// name whose reference has no such span is left out. This is as JS
/// `Translator.#useSpanGetterOf` has it.
pub fn first_use_spans(program: &CoreProgram) -> HashMap<FlanStringAtom, Span> {
    let scopes = UndoScopeMap::new();
    let found = bindings_in(program, scopes, &HashSet::new(), ClassOrder::Names);
    let spans = found
        .unbound
        .into_iter()
        .filter_map(|(error, _)| match error {
            BindingError::UnboundVariable { name, span } => Some((name, span?)),
            BindingError::MutableGuard { .. } => None,
        });
    spans.collect()
}

/// The order in which [`bindings_in`] visits what is in a class.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ClassOrder {
    /// That in which JS `FreeVariables` looks for names.
    Names,
    /// That in which JS `Translator` looks at guards.
    Guards,
}

/// What [`bindings_in`] finds.
#[derive(Default)]
struct BindingsFound {
    /// The names which nothing binds, each with its first use.
    unbound: Vec<(BindingError, NodePtr)>,
    /// Those names.
    names: HashSet<FlanStringAtom>,
    /// The guards which are mutable bindings.
    mutable_guards: Vec<BindingError>,
}

impl BindingsFound {
    /// Notes a use of a name which nothing binds, if it's the first of that name.
    #[cold]
    fn note_unbound(&mut self, name: &FlanStringAtom, span: Option<Span>, target: NodePtr) {
        if self.names.insert(name.clone()) {
            let name = name.clone();
            let error = BindingError::UnboundVariable { name, span };
            self.unbound.push((error, target));
        }
    }
}

/// Finds each [`BindingError`] in a program's body, which is in `scopes`. This
/// passes over the uses of names which are in `except`.
fn bindings_in<'a>(
    program: &'a CoreProgram,
    mut scopes: UndoScopeMap<bool>,
    except: &HashSet<NodePtr>,
    order: ClassOrder,
) -> BindingsFound {
    let mut span_stack: Vec<Option<Span>> = vec![locating_span(program.span.as_ref(), None)];
    let mut stack: Vec<UnboundWork<'a>> = match program.body.as_ref() {
        CoreExpr::Function(f) => vec![UnboundWork::FnDef(f, false, false)],
        other => vec![UnboundWork::Expr(other)],
    };

    let push_span = |own: Option<&Span>,
                     span_stack: &mut Vec<Option<Span>>,
                     stack: &mut Vec<UnboundWork<'_>>| {
        if non_empty_span_ref(own).is_some() {
            let next = locating_span(own, span_stack.last().and_then(Option::as_ref));
            span_stack.push(next);
            stack.push(UnboundWork::PopSpan);
        }
    };

    let mut found = BindingsFound::default();

    while let Some(item) = stack.pop() {
        match item {
            UnboundWork::PushScope => scopes.push_scope(),
            UnboundWork::PopScope => scopes.pop_scope(),
            UnboundWork::PopSpan => {
                span_stack.pop();
            }
            UnboundWork::Declare { name, is_mutable } => scopes.insert(name, is_mutable),
            UnboundWork::GuardRef(g, skip_innermost, wrapper_span) => {
                let cur = span_stack.last().and_then(Option::as_ref);
                let around = if non_empty_span_ref(wrapper_span).is_some() {
                    locating_span(wrapper_span, cur)
                } else {
                    cur.cloned()
                };
                let sp = locating_span(g.span.as_ref(), around.as_ref());
                match scopes.get_skip_innermost(&g.name, skip_innermost) {
                    // One which only what is skipped binds is an error of `ClassChecks`.
                    None if !except.contains(&NodePtr::VarRef(g))
                        && scopes.get(&g.name).is_none() =>
                    {
                        found.note_unbound(&g.name, sp, NodePtr::VarRef(g));
                    }
                    Some(true) => found.mutable_guards.push(BindingError::MutableGuard {
                        name: g.name.clone(),
                        span: sp,
                    }),
                    None | Some(false) => {}
                }
            }
            UnboundWork::BlockDef(def) => match def {
                CoreBlockDef::Function(f) => stack.push(UnboundWork::FnDef(f, false, true)),
                CoreBlockDef::Class(c) => stack.push(UnboundWork::ClassDef(c)),
            },
            UnboundWork::ClassDef(cls) => {
                push_span(cls.span.as_ref(), &mut span_stack, &mut stack);
                stack.push(UnboundWork::PopScope);
                stack.push(UnboundWork::PopScope);
                let functions = |list: &'a [CoreFunction], is_instance: bool, is_helper: bool| {
                    list.iter()
                        .map(move |f| UnboundWork::FnDef(f, is_instance, is_helper))
                };
                let guards = |vars: &'a [CoreClassVar]| {
                    vars.iter().filter_map(|v| {
                        let guard = v.guard.as_ref()?;
                        Some(UnboundWork::GuardRef(guard, false, v.span.as_ref()))
                    })
                };
                let instance_guards = guards(&cls.instance_vars);
                let static_guards = guards(&cls.static_vars);
                let instance_methods = functions(&cls.instance_methods, true, false);
                let instance_funcs = functions(&cls.instance_funcs, true, true);
                let static_methods = functions(&cls.static_methods, false, false);
                let static_funcs = functions(&cls.static_funcs, false, true);
                let instance_constructor =
                    [UnboundWork::FnDef(&cls.instance_constructor, true, false)];
                let static_constructor =
                    [UnboundWork::FnDef(&cls.static_constructor, false, false)];
                let parts: Vec<UnboundWork<'a>> = match order {
                    ClassOrder::Names => instance_guards
                        .chain(static_guards)
                        .chain(instance_constructor)
                        .chain(static_constructor)
                        .chain(instance_methods)
                        .chain(instance_funcs)
                        .chain(static_methods)
                        .chain(static_funcs)
                        .collect(),
                    ClassOrder::Guards => instance_guards
                        .chain(instance_funcs)
                        .chain(instance_constructor)
                        .chain(instance_methods)
                        .chain(static_guards)
                        .chain(static_funcs)
                        .chain(static_methods)
                        .chain(static_constructor)
                        .collect(),
                };
                stack.extend(parts.into_iter().rev());
                for f in &cls.static_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(UnboundWork::Declare {
                            name: n.clone(),
                            is_mutable: false,
                        });
                    }
                }
                for v in &cls.static_vars {
                    stack.push(UnboundWork::Declare {
                        name: v.name.clone(),
                        is_mutable: v.mutable,
                    });
                }
                for f in &cls.instance_funcs {
                    if let Some(ref n) = f.name {
                        stack.push(UnboundWork::Declare {
                            name: n.clone(),
                            is_mutable: false,
                        });
                    }
                }
                for v in &cls.instance_vars {
                    stack.push(UnboundWork::Declare {
                        name: v.name.clone(),
                        is_mutable: v.mutable,
                    });
                }
                stack.push(UnboundWork::Declare {
                    name: FlanStringAtom::from(CLASS_NAME),
                    is_mutable: false,
                });
                stack.push(UnboundWork::Declare {
                    name: FlanStringAtom::from(THIS_NAME),
                    is_mutable: false,
                });
                stack.push(UnboundWork::PushScope);
                if let Some(ref name) = cls.name {
                    stack.push(UnboundWork::Declare {
                        name: name.clone(),
                        is_mutable: false,
                    });
                }
                stack.push(UnboundWork::PushScope);
                stack.push(UnboundWork::Expr(&cls.superclass));
            }
            UnboundWork::FnDef(fn_def, guards_in_parent, binds_own_name) => {
                push_span(fn_def.span.as_ref(), &mut span_stack, &mut stack);
                stack.push(UnboundWork::PopScope);
                stack.push(UnboundWork::Expr(&fn_def.expr));
                for a in &fn_def.args {
                    if let Some(ref n) = a.name {
                        stack.push(UnboundWork::Declare {
                            name: n.clone(),
                            is_mutable: false,
                        });
                    }
                }
                if binds_own_name && let Some(ref name) = fn_def.name {
                    stack.push(UnboundWork::Declare {
                        name: name.clone(),
                        is_mutable: false,
                    });
                }
                stack.push(UnboundWork::PushScope);
                if let Some(g) = fn_def.result_guard_ref() {
                    let wrapper_span = fn_def.result_guard.as_ref().and_then(|rg| match rg {
                        flan_ast::core_ast::CoreResultGuard::OptionalGuard(og) => og.span.as_ref(),
                        _ => None,
                    });
                    stack.push(UnboundWork::GuardRef(g, guards_in_parent, wrapper_span));
                }
                for a in fn_def.args.iter().rev() {
                    if let Some(ref g) = a.guard {
                        stack.push(UnboundWork::GuardRef(g, guards_in_parent, a.span.as_ref()));
                    }
                }
            }
            UnboundWork::VarDef(v) => {
                push_span(v.span.as_ref(), &mut span_stack, &mut stack);
                stack.push(UnboundWork::Declare {
                    name: v.name.clone(),
                    is_mutable: v.mutable,
                });
                stack.push(UnboundWork::Expr(&v.expr));
                if let Some(ref g) = v.guard {
                    stack.push(UnboundWork::GuardRef(g, false, None));
                }
            }
            UnboundWork::VarSetName(vs) => {
                if scopes.get(&vs.name).is_none() && !except.contains(&NodePtr::VarSet(vs)) {
                    let sp =
                        locating_span(vs.span.as_ref(), span_stack.last().and_then(Option::as_ref));
                    found.note_unbound(&vs.name, sp, NodePtr::VarSet(vs));
                }
            }
            UnboundWork::BlockStmt(stmt) => match stmt {
                CoreBlockStmt::VarSet(vs) => {
                    push_span(vs.span.as_ref(), &mut span_stack, &mut stack);
                    stack.push(UnboundWork::VarSetName(vs));
                    stack.push(UnboundWork::Expr(&vs.expr));
                }
                CoreBlockStmt::Expr(e) => stack.push(UnboundWork::Expr(e)),
            },
            UnboundWork::Expr(expr) => match expr {
                CoreExpr::Literal(_) | CoreExpr::Intrinsics | CoreExpr::Super(_) => {}
                CoreExpr::VarRef(v) => {
                    if scopes.get(&v.name).is_none()
                        && !except.contains(&NodePtr::VarRef(v.as_ref()))
                    {
                        let sp = locating_span(
                            v.span.as_ref(),
                            span_stack.last().and_then(Option::as_ref),
                        );
                        found.note_unbound(&v.name, sp, NodePtr::VarRef(v.as_ref()));
                    }
                }
                CoreExpr::Block(b) => {
                    push_span(b.span.as_ref(), &mut span_stack, &mut stack);
                    stack.push(UnboundWork::PopScope);
                    if let Some(ref res) = b.result {
                        stack.push(UnboundWork::Expr(res));
                    }
                    for st in b.statements.iter().rev() {
                        stack.push(UnboundWork::BlockStmt(st));
                    }
                    for f in b.funcs.iter().rev() {
                        stack.push(UnboundWork::BlockDef(f));
                    }
                    for f in &b.funcs {
                        if let Some(n) = f.name() {
                            stack.push(UnboundWork::Declare {
                                name: n.clone(),
                                is_mutable: false,
                            });
                        }
                    }
                    for v in b.vars.iter().rev() {
                        stack.push(UnboundWork::VarDef(v));
                    }
                    if let Some(ref br) = b.breaker_name {
                        stack.push(UnboundWork::Declare {
                            name: br.clone(),
                            is_mutable: false,
                        });
                    }
                    stack.push(UnboundWork::PushScope);
                }
                CoreExpr::Try(t) => {
                    push_span(t.span.as_ref(), &mut span_stack, &mut stack);
                    if let Some(ref fin) = t.finally_expr {
                        stack.push(UnboundWork::Expr(fin));
                    }
                    if let Some(ref h) = t.handler {
                        stack.push(UnboundWork::PopScope);
                        stack.push(UnboundWork::Expr(h));
                        if let Some(ref ca) = t.catch_arg
                            && let Some(ref cn) = ca.name
                        {
                            stack.push(UnboundWork::Declare {
                                name: cn.clone(),
                                is_mutable: false,
                            });
                        }
                        stack.push(UnboundWork::PushScope);
                    }
                    stack.push(UnboundWork::Expr(&t.body));
                }
                CoreExpr::Function(f) => stack.push(UnboundWork::FnDef(f, false, true)),
                CoreExpr::Class(c) => stack.push(UnboundWork::ClassDef(c)),
                other => {
                    push_span(other.span(), &mut span_stack, &mut stack);
                    if let CoreExpr::GuardCheck(gc) = other {
                        stack.push(UnboundWork::GuardRef(
                            gc.guard.var_ref(),
                            false,
                            gc.guard.optional_span(),
                        ));
                    }
                    push_core_expr_children(other, &mut stack, UnboundWork::Expr);
                }
            },
        }
    }
    found
}

/// Checks a [`CoreProgram`] for unbound variable references and mutable
/// (`let`) bindings used as guards, against `prelude`, `grants`, and
/// `top_level`, returning a [`ParseError`] with the offending span attached.
pub fn check_core_unbound(
    program: &CoreProgram,
    prelude: &ScopeBindings,
    grants: &ScopeBindings,
    top_level: &ScopeBindings,
) -> Result<(), ParseError> {
    check_core_bindings(program, prelude, grants, top_level).map_err(ParseError::from)
}

impl From<BindingError> for ParseError {
    fn from(error: BindingError) -> Self {
        let (problem, span) = match error {
            BindingError::UnboundVariable { name, span } => (
                Problem::UnboundVariable {
                    reference: FlanStringAtom::from(variable_text_of(&name)),
                    span: span.clone(),
                },
                span,
            ),
            BindingError::MutableGuard { name, span } => (
                Problem::MutableGuard {
                    reference: FlanStringAtom::from(variable_text_of(&name)),
                    span: span.clone(),
                },
                span,
            ),
        };
        let mut err =
            RuntimeError::try_new(problem).expect("the fields fit within data-model bounds");
        if let Some(s) = span {
            err = err.with_span(s);
        }
        Self::Runtime(err)
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use flan_ast::Program;
    use flan_util::{FlanStringAtom, LineLocator};

    use super::{BindingInfo, BindingKind, CoreCheckOptions, ScopeBindings, check_core_program};
    use crate::lower::{lower_program, lower_repl_program};
    use crate::parser::{ParseError, ParseMode, parse_program};

    fn check_program(
        program: &Program,
        source: &str,
        path: Option<&FlanStringAtom>,
        mode: ParseMode,
        prelude: &ScopeBindings,
        grants: &ScopeBindings,
        top_level: &ScopeBindings,
    ) -> Result<(), ParseError> {
        if mode == ParseMode::Repl {
            let lowered = lower_repl_program(program, &[]);
            check_core_program(
                &lowered.program,
                source,
                path,
                CoreCheckOptions {
                    allow_unused_top_block_depth: lowered.top_block_depth,
                    allow_unused_imports: true,
                },
                prelude,
                grants,
                top_level,
            )
        } else {
            let core = lower_program(program, &[], None);
            check_core_program(
                &core,
                source,
                path,
                CoreCheckOptions::default(),
                prelude,
                grants,
                top_level,
            )
        }
    }

    fn std_prelude() -> HashMap<FlanStringAtom, BindingInfo> {
        let mut prelude = HashMap::new();
        for name in [
            "Object", "Int", "String", "Boolean", "Array", "Record", "Function",
        ] {
            prelude.insert(
                FlanStringAtom::from(name),
                BindingInfo {
                    kind: BindingKind::Prelude,
                },
            );
        }
        prelude
    }

    fn std_grants() -> HashMap<FlanStringAtom, BindingInfo> {
        let mut grants = HashMap::new();
        grants.insert(
            FlanStringAtom::from("stdout"),
            BindingInfo {
                kind: BindingKind::Grant,
            },
        );
        grants
    }

    fn check_eval(src: &str) -> Result<(), ParseError> {
        let prelude = std_prelude();
        let grants = std_grants();
        let empty = HashMap::new();
        let p = parse_program(src, Some(&"t".into()), ParseMode::Eval, &prelude, &empty)?;
        check_program(
            &p,
            src,
            Some(&"t".into()),
            ParseMode::Eval,
            &prelude,
            &grants,
            &empty,
        )
    }

    #[test]
    fn enforces_lexical_scope_and_unused_rules() {
        let prelude = std_prelude();
        let grants = std_grants();
        let empty = HashMap::new();

        // Unbound variable fails after parse/AST checks.
        let src = "x; const x = 1; => x";
        let p = parse_program(src, Some(&"t".into()), ParseMode::Eval, &prelude, &empty).unwrap();
        let err = check_program(
            &p,
            src,
            Some(&"t".into()),
            ParseMode::Eval,
            &prelude,
            &grants,
            &empty,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Unbound variable: `x`"));

        // Self-reference inside nested block in declaration still fails.
        let src = "const x = 1; => { const x = { => x }; => x }";
        let p = parse_program(src, Some(&"t".into()), ParseMode::Eval, &prelude, &empty).unwrap();
        let err = check_program(
            &p,
            src,
            Some(&"t".into()),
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
        let p = parse_program(src, Some(&"t".into()), ParseMode::Eval, &prelude, &empty).unwrap();
        assert!(
            check_program(
                &p,
                src,
                Some(&"t".into()),
                ParseMode::Eval,
                &prelude,
                &grants,
                &empty
            )
            .is_ok()
        );

        // Ignored result in discarded block and `if`.
        let src = "{ => 1 }; => 2";
        let p = parse_program(src, Some(&"t".into()), ParseMode::Eval, &prelude, &empty).unwrap();
        let err = check_program(
            &p,
            src,
            Some(&"t".into()),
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
        let p = parse_program(src, Some(&"t".into()), ParseMode::Eval, &prelude, &empty).unwrap();
        let err = check_program(
            &p,
            src,
            Some(&"t".into()),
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
            Some(&"t".into()),
            ParseMode::Eval,
            &prelude,
            &empty,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Cannot declare `x` twice"));

        let err = parse_program(
            "const Int = 1; => Int",
            Some(&"t".into()),
            ParseMode::Eval,
            &prelude,
            &empty,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Cannot declare `Int` twice"));

        // Assigning to `const`, prelude import, or grant fails at parse time.
        let err = parse_program(
            "const c = 1; c = 2; => c",
            Some(&"t".into()),
            ParseMode::Eval,
            &prelude,
            &empty,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Cannot assign to `const c`"));

        let err = parse_program(
            "Int = 1",
            Some(&"t".into()),
            ParseMode::Eval,
            &prelude,
            &empty,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Cannot assign to import `Int`"));

        let err = parse_program(
            "stdout = 1",
            Some(&"t".into()),
            ParseMode::Eval,
            &prelude,
            &empty,
        )
        .unwrap_err();
        assert!(
            err.to_string()
                .contains("Cannot assign to undeclared variable `stdout`")
        );

        // Unused variable fails in Eval mode, succeeds with `unused` or in Repl.
        let src = "const a = 1; => 2";
        let p = parse_program(src, Some(&"t".into()), ParseMode::Eval, &prelude, &empty).unwrap();
        let err = check_program(
            &p,
            src,
            Some(&"t".into()),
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

        // An unused import is located at its name, not at a key or an earlier name.
        for (src, expected) in [
            (
                "import {\n  json,\n  jsonc\n} from core:dataFormats\n=> json",
                "t:3:3: Unused import `jsonc`: use it, or remove it.",
            ),
            (
                "import { a: b, b: a } from core:x; => b",
                "t:1:19: Unused import `a`: use it, or remove it.",
            ),
            (
                "import { a, \"c, d\": #ident(\"e f\") } from core:x; => a",
                "t:1:21: Unused import `\"e f\"`: use it, or remove it.",
            ),
            (
                "import ns from core:x; => 1",
                "t:1:8: Unused import `ns`: use it, or remove it.",
            ),
        ] {
            let p =
                parse_program(src, Some(&"t".into()), ParseMode::Eval, &prelude, &empty).unwrap();
            let err = check_program(
                &p,
                src,
                Some(&"t".into()),
                ParseMode::Eval,
                &prelude,
                &grants,
                &empty,
            )
            .unwrap_err();
            assert_eq!(err.to_string(), expected);
        }

        let src = "unused const a = 1; => a";
        let p = parse_program(src, Some(&"t".into()), ParseMode::Eval, &prelude, &empty).unwrap();
        let err = check_program(
            &p,
            src,
            Some(&"t".into()),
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
        let err = parse_program(
            "1 2 \"abc",
            Some(&"t".into()),
            ParseMode::Eval,
            &prelude,
            &empty,
        )
        .unwrap_err();
        assert_eq!(
            err.to_string(),
            "t:1:3: Unexpected token `2`; expected an expression operator or end of statement."
        );
    }

    #[test]
    fn enforces_function_runs_unused_arguments_and_mutable_guard_rules() {
        // Adjacent function statements are mutually recursive; non-adjacent are not.
        assert!(
            check_eval(
                "fn isEven(n :: Int) :: Boolean => (n == 0) ? true : isOdd(n - 1)\n\
             fn isOdd(n :: Int) :: Boolean => (n == 0) ? false : isEven(n - 1)\n\
             => isEven(4)"
            )
            .is_ok()
        );

        // Non-adjacent function statements do not form a run: `a` cannot see `b`.
        let err = check_eval(
            "fn a() => b()\n\
             const sep = 1\n\
             fn b() => sep\n\
             => [a(), b()]",
        )
        .unwrap_err();
        assert!(err.to_string().contains("Unbound variable: `b`"));

        // A function or class expression binds its name, if it has one, inside its own code.
        assert!(check_eval("(fn f(n) => (n <= 1) ? 1 : n * f(n - 1))(5)").is_ok());
        assert!(check_eval("(class C { public m() => C })").is_ok());
        for src in [
            "(fn () => #ident(\"(anonymous)\"))()",
            "(class { public m() => #ident(\"(anonymous)\") })",
        ] {
            let message = check_eval(src).unwrap_err().to_string();
            assert!(
                message.contains("Unbound variable: `\"(anonymous)\"`"),
                "{src}: {message}"
            );
        }

        // Top-level `fn main` is used by definition, and `unused fn main` fails.
        assert!(check_eval("fn main() :: void {}").is_ok());
        let err = check_eval("unused fn main() :: void {}").unwrap_err();
        assert!(
            err.to_string()
                .contains("Cannot mark `main` unused: it is used.")
        );

        // Self-recursive function that is never called externally is still unused.
        let err = check_eval("fn selfOnly(n) => selfOnly(n)\n=> 1").unwrap_err();
        assert!(
            err.to_string()
                .contains("Unused function `selfOnly`: use it, or mark it `unused`.")
        );

        // Unused argument vs placeholder vs `unused` argument.
        let err = check_eval("fn f(x) => 1\n=> f").unwrap_err();
        assert!(
            err.to_string()
                .contains("Unused argument `x`: use it, or mark it `unused`.")
        );
        assert!(check_eval("fn f(unused x) => 1\n=> f").is_ok());
        assert!(check_eval("fn f(-) => 1\n=> f").is_ok());

        // Guard reference counts as a read of a `const` binding.
        assert!(check_eval("const G = Int\nfn f(x :: G) :: G => x\n=> f").is_ok());

        // Last discarded `if` in a function body suggests `return`.
        let err = check_eval("fn f(c) { if (c) { => 1 } }\n=> f").unwrap_err();
        assert!(err.to_string().contains(
            "Cannot use a `=>` statement in an `if` whose value is not used; to give the function's result, use `return`."
        ));

        // Own declaration use in guard is rejected.
        let err = check_eval("const x :: x = 1\n=> x").unwrap_err();
        assert!(
            err.to_string()
                .contains("Cannot use `x` in its own declaration.")
        );

        // `MutableGuard` rejects `let` bindings in all guard positions.
        for src in [
            "let G = Int\nconst x :: G = 1\n=> x",
            "let G = Int\nlet x :: G = 1\n=> x",
            "let G = Int\nfn f(x :: G) => x\n=> f",
            "let G = Int\nfn f(x) :: G => x\n=> f",
            "let G = Int\nfn f(x) :: ?G => x\n=> f",
            // Function's own arg `G` does not shadow outer `let G` in guard position.
            "let G = Int\nfn f(G, x :: G) => [G, x]\n=> f",
            // Inner `let G` shadowing outer `const G` is still mutable.
            "unused const G = Int\n=> { let G = String; const x :: G = \"a\"; => [G, x] }",
        ] {
            let err = check_eval(src).expect_err(&format!("expected MutableGuard for {src}"));
            let formatted = err.format_with_source(Some(&LineLocator::new(src)), Some(&"t".into()));
            assert!(
                formatted.contains("Cannot use `G` as a guard: it is a `let` variable."),
                "for {src:?}, got {formatted:?}"
            );
        }

        // Shadowing outer `let` with inner `const` is allowed.
        assert!(
            check_eval(
                "unused let G = Int\nG = String\n=> { const G = Int; const x :: G = 3; => x }"
            )
            .is_ok()
        );

        // Prior REPL `let` binding in `top_level` is rejected as `MutableGuard`.
        let prelude = std_prelude();
        let grants = std_grants();
        let mut prior = HashMap::new();
        prior.insert(
            FlanStringAtom::from("G"),
            BindingInfo {
                kind: BindingKind::Let { optional: false },
            },
        );
        let src = "const x :: G = 1";
        let p =
            parse_program(src, Some(&"repl".into()), ParseMode::Repl, &prelude, &prior).unwrap();
        let err = check_program(
            &p,
            src,
            Some(&"repl".into()),
            ParseMode::Repl,
            &prelude,
            &grants,
            &prior,
        )
        .unwrap_err();
        assert!(
            err.format_with_source(Some(&LineLocator::new(src)), Some(&"repl".into()))
                .contains("Cannot use `G` as a guard: it is a `let` variable.")
        );

        // Unbound guard keeps `UnboundVariable`, not `MutableGuard`.
        let err = check_eval("fn f(x :: NoSuch) => x\n=> f").unwrap_err();
        assert!(err.to_string().contains("Unbound variable: `NoSuch`."));

        // `UnboundVariable` takes precedence over `MutableGuard` in the same program.
        let err = check_eval("let g = Int; const x :: g = u; => x").unwrap_err();
        assert!(
            err.to_string().contains("Unbound variable: `u`."),
            "got {err}"
        );
        let err = check_eval("let g = Int; fn f(unused x :: g) => u; => f").unwrap_err();
        assert!(
            err.to_string().contains("Unbound variable: `u`."),
            "got {err}"
        );

        // A `return` with a value in a `:: void` function is an error before what
        // is wrong with the value.
        let prelude = std_prelude();
        let empty = HashMap::new();
        let err = parse_program(
            "fn f() :: void { return 1 + }",
            Some(&"t".into()),
            ParseMode::Eval,
            &prelude,
            &empty,
        )
        .unwrap_err();
        assert_eq!(
            err.to_string(),
            "t:1:18: Cannot return a value from this function."
        );
        let err = parse_program(
            "fn f() :: void { return 1; 2 + }",
            Some(&"t".into()),
            ParseMode::Eval,
            &prelude,
            &empty,
        )
        .unwrap_err();
        assert_eq!(
            err.to_string(),
            "t:1:18: Cannot return a value from this function."
        );
    }

    #[test]
    fn enforces_class_parsing_checks_and_scoping_rules() {
        // Valid core class definitions pass parsing and all static checks.
        for src in [
            "class Point { const x :: Int; const y :: Int; constructor(x, y) {}; public sum() => x + y }\n=> Point",
            "final class Counter { let n :: Int = 0; public inc() { n += 1 }; public \"get value\"() => n }\n=> Counter",
            "class Mutual { public other() => Other }\nclass Other { public first() => Mutual }\n=> [Mutual, Other]",
            "class Helper { const a; constructor(a) {}; fn dbl(v) => v + a; public m() => dbl(1) }\n=> Helper",
            "const C = class { const ?x; constructor(?x) {}; public get() => ?x }; => C",
        ] {
            assert!(check_eval(src).is_ok(), "expected ok for {src}");
        }

        // Duplicate method, ivar/method collision, and non-overridable Object methods.
        assert!(
            check_eval("class A { public m() => 1; public m() => 2 }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot define method `m` twice.")
        );
        assert!(
            check_eval("class A { const x = 1; public x() => x }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot name method `x` like an instance variable.")
        );
        assert!(
            check_eval("class A { public hash() => 1 }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot define method `hash`: every object has a method of that name.")
        );
        assert!(
            check_eval("class A { public \"get x\"(a) => a }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot define getter `\"get x\"` with arguments")
        );
        assert!(
            check_eval("class A { public \"op *\"(a, b) => a }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot define method `\"op *\"` with these arguments")
        );

        // Constructor definite assignment, double assignment, and use before assignment.
        assert!(
            check_eval(
                "class A { const x; constructor(a) { if (a) { x = 1 } }; public m() => x }; => A"
            )
            .unwrap_err()
            .to_string()
            .contains(
                "Instance variable `x` is not assigned on every path through the constructor."
            )
        );
        assert!(
            check_eval(
                "class A { const x; constructor() { x = 1; x = 2 }; public m() => x }; => A"
            )
            .unwrap_err()
            .to_string()
            .contains("Cannot assign instance variable `x` twice.")
        );
        assert!(
            check_eval("class A { const x; const y; constructor() { x = y; y = 1 }; public m() => [x, y] }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot use instance variable `y` before it is assigned.")
        );
        assert!(
            check_eval("class A { const x = 1; public m() { x = 2 } }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot assign to instance variable `x` outside the constructor.")
        );

        // Guard rules and UnusedBindings inside classes.
        assert!(
            check_eval("class A { const G = Int; public f(x :: G) => [G, x] }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot use instance variable `G` in a method's guard.")
        );
        assert!(
            check_eval("class A { let G = Int; const x :: G = 1; public m() => [G, x] }; => A")
                .unwrap_err()
                .to_string()
                .contains("Cannot use `G` as a guard: it is a `let` variable.")
        );
        assert!(
            check_eval("class A { const x = 1 }; => A")
                .unwrap_err()
                .to_string()
                .contains("Unused instance variable `x`: use it, or mark it `unused`.")
        );
        assert!(
            check_eval("class A { public m() => 1 }; => 2")
                .unwrap_err()
                .to_string()
                .contains("Unused class `A`: use it, or mark it `unused`.")
        );

        // `class(` begins a class-side message application both at statement
        // level and in expression position.
        for bad_stmt in ["class (1)", "class ( { }", "class (*m)"] {
            let err = check_eval(bad_stmt).unwrap_err().to_string();
            assert!(
                err.contains("Cannot use `class.<name>` outside a class's body."),
                "{bad_stmt}: {err}"
            );
        }
        assert!(
            check_eval("class C { public m() { class(1) } }; => C")
                .unwrap_err()
                .to_string()
                .contains("Unexpected token `1`; expected `*`.")
        );
        assert!(
            check_eval("const x = class (1); => x")
                .unwrap_err()
                .to_string()
                .contains("Cannot use `class.<name>` outside a class's body.")
        );
        assert!(
            check_eval("class C { public m() => class(1) }; => C")
                .unwrap_err()
                .to_string()
                .contains("Unexpected token `1`; expected `*`.")
        );

        // In a constructor's nested function or block, a variable declaration
        // hides an instance variable only after its own guard and initializer;
        // a function hides it across its own header and body.
        for visible_case in [
            "class C { const x; constructor() { fn g() { let x = [1, x]; return x } } }; => C",
            "class C { const x; constructor() { fn g() { const x = [1, x]; return x } } }; => C",
            "class C { const x; constructor() { fn g() { const x :: x = 1; return x } } }; => C",
            "class C { const x; constructor() { fn g() { const a = x; const x = 1; return [a, x] } } }; => C",
            "class C { const x; constructor() { fn g() { const a = x; fn x() => 1; return [a, x] } } }; => C",
        ] {
            let err = check_eval(visible_case).unwrap_err().to_string();
            assert!(
                err.contains("Cannot use instance variable `x` before it is assigned."),
                "{visible_case}: {err}"
            );
        }
        assert!(
            check_eval("class C { const x; constructor() { fn g() { fn x(p :: x) => p; return x } } }; => C")
                .unwrap_err()
                .to_string()
                .contains(
                    "Instance variable `x` has no initializer, and no constructor assigns it."
                )
        );
        // A reference before a later block header still sees the unassigned ivar.
        assert!(
            check_eval("class C { const x; constructor() { fn g() { const a = 1; x; const x = 2; return [a, x] } } }; => C")
                .unwrap_err()
                .to_string()
                .contains("Cannot use instance variable `x` before it is assigned.")
        );
    }

    #[test]
    fn analyzes_deep_constructor_bodies_iteratively_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                const DEPTH: usize = 20_000;

                // 1. 20,000 nested `if (c) { ... }` levels.
                let mut nested_if = String::with_capacity(DEPTH * 11 + 128);
                nested_if.push_str("class A { const x; constructor(c) { ");
                for _ in 0..DEPTH {
                    nested_if.push_str("if (c) { ");
                }
                nested_if.push_str("x = 1 ");
                for _ in 0..DEPTH {
                    nested_if.push_str("} ");
                }
                nested_if.push_str("}; public m() => x }; => A");
                let err = check_eval(&nested_if).unwrap_err().to_string();
                assert!(
                    err.contains("Instance variable `x` is not assigned on every path"),
                    "nested if: {err}"
                );

                // 2. 20,000 nested `{ ... }` block levels.
                let mut nested_blocks = String::with_capacity(DEPTH * 4 + 128);
                nested_blocks.push_str("class A { const x; constructor() { ");
                for _ in 0..DEPTH {
                    nested_blocks.push_str("{ ");
                }
                nested_blocks.push_str("x = 1 ");
                for _ in 0..DEPTH {
                    nested_blocks.push_str("} ");
                }
                nested_blocks.push_str("}; public m() => x }; => A");
                check_eval(&nested_blocks).expect("20k nested blocks should check cleanly");

                // 3. 20,000-link `else if` chain.
                let mut else_if_chain = String::with_capacity(DEPTH * 24 + 128);
                else_if_chain.push_str("class A { const x; constructor(c) { if (c) { x = 1 } ");
                for _ in 0..DEPTH {
                    else_if_chain.push_str("else if (c) { x = 1 } ");
                }
                else_if_chain.push_str("else { x = 1 } }; public m() => x }; => A");
                check_eval(&else_if_chain).expect("20k else-if chain should check cleanly");
            })
            .expect("spawn 1 MiB thread");
        handle
            .join()
            .expect("1 MiB thread finished without stack overflow");
    }

    #[test]
    fn checks_extends_and_super_syntax_and_rules() {
        // Valid `extends` classes and `super` calls/getters.
        for ok in [
            "class A {}; unused class B extends A {}",
            "class A {}; unused class B extends (true ? A : Object) {}",
            "fn pick(x) => x; class A {}; unused class B extends (pick(A)) {}",
            "class A { public m() => 1 }; unused class B extends A { constructor() { super() }; public m() => super.m() }",
            "class A { public \"get k\"() => 1 }; unused class B extends A { public \"get k\"() => super.k }",
            "class A {}; unused class B extends A { constructor(c) { if (c) { super() } else { super() } } }",
            "class A {}; unused class B extends A { constructor() { unused class Inner extends A { constructor() { super() } } } }",
            "class A {}; unused class B extends A { public m() { unused class Inner extends A { constructor() { super() } }; return 1 } }",
        ] {
            check_eval(ok).unwrap_or_else(|e| panic!("expected ok for `{ok}`, got {e}"));
        }

        // Rejected `extends` and `super` forms.
        for (src, expected) in [
            (
                "unused class B extends A + B {}",
                "An `extends`'s class must be a name or be in parentheses",
            ),
            (
                "unused class B extends (A).b {}",
                "An `extends`'s class must be a name or be in parentheses",
            ),
            (
                "unused class B extends -A {}",
                "An `extends` must be followed by a class",
            ),
            (
                "unused class B extends if (true) { Object } else { Object } {}",
                "An `extends` must be followed by a class",
            ),
            ("unused class B extends A B {}", "expected `{`"),
            ("super.x", "Cannot use `super` outside a class's body."),
            (
                "class A {}; class B extends A { public m() => super }",
                "Cannot use `super` except as `super(...)` or `super.<name>`.",
            ),
            (
                "class A {}; class B extends A { constructor() { super(*#.x()) } }",
                "Cannot apply a message to `super`",
            ),
            (
                "class A {}; class B extends A { public m() => super.m(*#.x()) }",
                "Cannot apply a message in a method call",
            ),
            (
                "class A {}; class B extends A { public m() { super.x = 1 } }",
                "Cannot assign to `super.x`.",
            ),
            (
                "class A {}; class B extends A { public m() { super.x += 1 } }",
                "Cannot assign to `super.x`.",
            ),
            (
                "class A {}; class B extends A { public m() { super() } }",
                "Cannot call `super(...)` outside the constructor.",
            ),
            (
                "class A {}; class B extends A { fn h() { super() }; public m() => h() }",
                "Cannot call `super(...)` outside the constructor.",
            ),
            (
                "class A {}; class B extends A { public m() { fn f() { super() }; return f() } }",
                "Cannot call `super(...)` outside the constructor.",
            ),
            (
                "class A {}; class B extends A { constructor() { super(); super() } }",
                "Cannot call `super(...)` twice.",
            ),
            (
                "class A {}; class B extends A { constructor(c) { if (c) { super() } } }",
                "The constructor does not call `super(...)` on every path.",
            ),
            (
                "class A {}; class B extends A { constructor() { while (true) { super() } } }",
                "Cannot call `super(...)` here",
            ),
            (
                "class A {}; class B extends A { constructor() { const f = fn () => super(); f() } }",
                "Cannot call `super(...)` here",
            ),
            (
                "class A {}; class B extends A { const x = super() }",
                "Cannot call `super(...)` here",
            ),
        ] {
            let err = check_eval(src).unwrap_err().to_string();
            assert!(
                err.contains(expected),
                "for `{src}` expected `{expected}`, got `{err}`"
            );
        }
    }

    #[test]
    fn locates_constructor_redeclarations_at_name_and_orders_unbound_vars_like_js() {
        // Declared-name locations: `const`, `let ?`, `fn`, `class`, `#ident(...)`.
        for (src, expected_col) in [
            ("class A { const x; constructor(a) { const x = a } }", 43),
            (
                "class A { const x; constructor(a) { const y = a; x = y; let ?x = a } }",
                62,
            ),
            (
                "class A { const x; constructor(a) { x = a; fn f() => 1; fn x() => f() } }",
                60,
            ),
            (
                "class A { const x = 1; constructor() { if (x == 1) { class x {} } } }",
                60,
            ),
            (
                "class A { const x = 1; constructor() { void; const #ident(\"x\") = 1 } }",
                52,
            ),
        ] {
            let err = check_eval(src).unwrap_err().to_string();
            assert_eq!(
                err,
                format!(
                    "t:1:{expected_col}: Cannot declare `x` in the constructor: it is an instance variable's name."
                ),
                "source: {src}"
            );
        }

        // Unbound-variable walk order matches JS `FreeVariables`:
        // ivar guards -> constructor (including ivar initializers) -> methods -> helpers.
        for (src, expected_name) in [
            ("class { unused const ?w = x; unused fn f0() { z } }", "x"),
            ("class { unused fn f0() { z }; unused const ?w = x }", "x"),
            ("class { unused fn f0() { z }; public m() { y } }", "y"),
            (
                "class { public m() { y }; unused const w :: ?G = x; unused fn f0() { z } }",
                "G",
            ),
            (
                "class { public m() { y }; unused const ?w = x; unused fn f0() { z } }",
                "x",
            ),
            (
                "class { unused fn f0() { z }; public m() :: R => y; constructor() { w } }",
                "w",
            ),
        ] {
            let err = check_eval(src)
                .unwrap_err()
                .format_with_source(Some(&LineLocator::new(src)), Some(&"t".into()));
            assert!(
                err.contains(&format!("Unbound variable: `{expected_name}`.")),
                "for `{src}` expected unbound `{expected_name}`, got `{err}`"
            );
        }
    }

    #[test]
    fn parses_and_checks_statics_class_refs_and_member_classes() {
        for ok in [
            "class C { static const K = 1; static let n = 0; static { n += K }; static fn h() => n; static public get() => h(); public read() => [class.K, class.n, class.get(), class.h(), class(*#.get())] }; => C.get()",
            "class Base { static const K = 1; static final public id() => K; static public m() => K }; class Sub extends Base { static public m() => super.m() + 1 }; => Sub.m()",
            "class Outer { const x = 1; static const S = 2; class Inner { public f() => [x, Outer.S] }; static class SInner { static public g() => Outer.S }; public make() => new Inner().f(); static public smake() => SInner.g() }; => [new Outer().make(), Outer.smake()]",
            "class Outer { final class A {}; static final class B {}; public f() => [A, class.B] }; => new Outer().f()",
        ] {
            check_eval(ok).unwrap_or_else(|e| panic!("expected ok for `{ok}`, got `{e}`"));
        }

        for (src, expected) in [
            (
                "class A { static {}; static { \"",
                "t:1:22: Cannot define a class's static block twice.",
            ),
            (
                "class A { static { return \"",
                "t:1:20: Cannot return a value from a static block.",
            ),
            (
                "class A { class I {}; class I { \"",
                "t:1:23: Cannot declare `I` twice.",
            ),
            (
                "class A { class {} }",
                "Cannot declare a member class without a name.",
            ),
            (
                "class A { public static m() => 1 }",
                "Cannot use `static` after `public`: it comes first, as in `static public`.",
            ),
            (
                "class A { fn static h() => 1 }",
                "Cannot use `static` after `fn`: it comes first, as in `static fn`.",
            ),
            (
                "class A { class static I {} }",
                "Cannot use `static` after `class`: it comes first, as in `static class`.",
            ),
            (
                "class A { final static public m() => 1 }",
                "Cannot use `static` after `final`: it comes first, as in `static final`.",
            ),
            (
                "class A { let x = 1; static public m() => x }",
                "Cannot use instance variable `x` in the class's static code.",
            ),
            (
                "class A { static let k = 1; public m() => k }",
                "Cannot use static variable `k` outside the class's static code.",
            ),
            (
                "class A { static let n = 0; public m() { class.n = 1 } }",
                "Cannot assign to `class.n`.",
            ),
            (
                "=> class.x",
                "Cannot use `class.<name>` outside a class's body.",
            ),
            (
                "class A { static const J; static const K = J; static { J = 1 } }",
                "Cannot use static variable `J` before it is assigned.",
            ),
            (
                "class A { static const K = 1; static fn h() => K; static const J = h() }",
                "Cannot use static helper function `h` before every static variable is assigned.",
            ),
        ] {
            let err = check_eval(src).unwrap_err().to_string();
            assert!(
                err.contains(expected),
                "for `{src}` expected `{expected}`, got `{err}`"
            );
        }
    }

    // The rows are in the tests of the JS's `MemberOrder` too.
    #[test]
    fn checks_the_order_of_the_members_of_a_class() {
        for ok in [
            "class { const x = 1; public m() => x }",
            "class { const x; constructor(x) {}; public m() => x }",
            "class { static const k; static { k = 1 }; public m() => class.k }",
            "class { public m() => h(); constructor() { h() }; public n() => 1; fn h() => 2 }",
            "class { public m() => [D, class.h(), class.E]; class D {}; static fn h() => 2; static class E {} }",
            "class { fn h() => 1; const x = 1; public m() => [h(), x] }",
            "class { public m() => this.n(); const x = 1; public n() => x }",
            "class { public m() => class.n(); static const k = 1; static public n() => k }",
            "class { public m() => class.k; static const k = 1; static public \"get k\"() => k }",
            "class { public m(x) => x; public n() { const x = 1; => x }; const x = 1; public o() => x }",
            "class { public m() => class { const x = 1; public n() => x }; const x = 1; public o() => x }",
            "class C { public m() => fn (C) => C.k; static const k = 1; static public n() => k }",
            "class { static const k = 1; const x = class.k; public m() => x }",
        ] {
            check_eval(&format!("({ok})"))
                .unwrap_or_else(|e| panic!("expected ok for `{ok}`, got {e}"));
        }

        for (src, column, message) in [
            (
                "class { public m() => x; const x = 1 }",
                23,
                "Cannot use instance variable `x` before its declaration.",
            ),
            (
                "class { public m() { x = 1 }; let x = 0 }",
                22,
                "Cannot assign instance variable `x` before its declaration.",
            ),
            (
                "class { public m() { x += 1 }; let x = 0 }",
                22,
                "Cannot assign instance variable `x` before its declaration.",
            ),
            (
                "class { constructor(x) {}; const x }",
                21,
                "Cannot assign instance variable `x` before its declaration.",
            ),
            (
                "class { constructor() { x = 1 }; const x }",
                25,
                "Cannot assign instance variable `x` before its declaration.",
            ),
            (
                "class { const y = x; const x = 1 }",
                19,
                "Cannot use instance variable `x` before its declaration.",
            ),
            (
                "class { const y :: x = 1; const x = Int }",
                20,
                "Cannot use instance variable `x` before its declaration.",
            ),
            (
                "class { static { k = 1 }; static const k }",
                18,
                "Cannot assign static variable `k` before its declaration.",
            ),
            (
                "class { static public m(x :: k) => x; static const k = Int }",
                30,
                "Cannot use static variable `k` before its declaration.",
            ),
            (
                "class { public m() => class.k; static const k = 1 }",
                23,
                "Cannot use static variable `k` before its declaration.",
            ),
            (
                "class C { public m() => C.k; static const k = 1 }",
                25,
                "Cannot use static variable `k` before its declaration.",
            ),
            (
                "class C { class D { public m() => C.k }; static const k = 1 }",
                35,
                "Cannot use static variable `k` before its declaration.",
            ),
            (
                "class { class D { public m() => fn () => x }; const x = 1 }",
                42,
                "Cannot use instance variable `x` before its declaration.",
            ),
            (
                "class { public m() => h(); const x = 1; fn h() => x }",
                23,
                "Cannot use helper function `h` before its declaration: instance variable `x` is declared in between.",
            ),
            (
                "class { public m() => D; static const k = 1; class D {} }",
                23,
                "Cannot use member class `D` before its declaration: static variable `k` is declared in between.",
            ),
            (
                "class { public m() => class.h(1); const x = 1; static fn h(-) => 1 }",
                23,
                "Cannot use static helper function `h` before its declaration: instance variable `x` is declared in between.",
            ),
            (
                "class { public m() => class { public n() => x }; public n() => x; const x = 1 }",
                45,
                "Cannot use instance variable `x` before its declaration.",
            ),
            (
                "class { public m() => k; static const k = 1 }",
                23,
                "Cannot use static variable `k` outside the class's static code.",
            ),
        ] {
            let err = check_eval(&format!("({src})")).unwrap_err().to_string();
            let expected = format!(":1:{}: {message}", column + 1);
            assert!(
                err.ends_with(&expected),
                "for `{src}` expected `{expected}`, got `{err}`"
            );
        }
    }

    #[test]
    fn parses_and_checks_doc_comments_sections_and_module_exports() {
        let check_mode = |src: &str, mode: ParseMode| -> Result<flan_ast::Program, ParseError> {
            let mut prelude = HashMap::new();
            for name in ["Object", "Int"] {
                prelude.insert(
                    FlanStringAtom::from(name),
                    BindingInfo {
                        kind: BindingKind::Prelude,
                    },
                );
            }
            let empty = HashMap::new();
            let prog = crate::parse_program(src, Some(&"mod.flan".into()), mode, &prelude, &empty)?;
            check_program(
                &prog,
                src,
                Some(&"mod.flan".into()),
                mode,
                &prelude,
                &empty,
                &empty,
            )?;
            Ok(prog)
        };

        // Valid doc comments: file doc, declarations, functions with sections,
        // fenced code block in doc comment, class & members, module exports.
        let mod_src = "\
---
Module overview.

```
* args:
  * ignored: inside fence
```
---

---
Constant doc.
---
export const ANSWER = 42

---
Adds two ints.

* args:
  * a: First value.
  * b: Second value.
* returns: The sum.
---
export fn add(a, b) => a + b

---
A documented class.
---
export class Box {
  ---
  Inner value.
  ---
  const v

  ---
  Makes a box.

  * args:
    * v: Value.
  ---
  constructor(v) {}

  ---
  Reads the value.

  * returns: The value.
  ---
  public get() => v
}
";
        let prog = check_mode(mod_src, ParseMode::Module).expect("valid module");
        assert_eq!(prog.exports.len(), 3);
        assert_eq!(prog.exports[0].as_ascii(), Some("ANSWER"));
        assert_eq!(prog.exports[1].as_ascii(), Some("add"));
        assert_eq!(prog.exports[2].as_ascii(), Some("Box"));

        // Optional result guard skips `* returns:` void check.
        check_mode(
            "---\nDoc.\n* returns: Maybe.\n---\nexport fn maybe() :: ?Int {}\n",
            ParseMode::Module,
        )
        .expect("optional result guard allows `* returns:` on empty body");

        // Doc comment attachment and section errors.
        for (src, mode, expected) in [
            (
                "const a = 0\n---\nDoc.\n---\n\nconst x = a\n=> x",
                ParseMode::Program,
                "Cannot have a blank line between a doc comment and what it documents.",
            ),
            (
                "---\nDoc.\n---\n// gap\nconst x = 1\n=> x",
                ParseMode::Program,
                "Cannot have a comment between a doc comment and what it documents.",
            ),
            (
                "---\nDoc.\n---",
                ParseMode::Program,
                "A doc comment must be followed by what it documents.",
            ),
            (
                "---\nFirst.\n---\n---\nSecond.\n---\nconst x = 1\n=> x",
                ParseMode::Program,
                "A doc comment must be followed by what it documents.",
            ),
            (
                "---\nBad.\n---\n1 + 2",
                ParseMode::Program,
                "Unexpected doc comment;",
            ),
            (
                "class A {\n  ---\n  Bad.\n  ---\n  static {}\n}\n=> A",
                ParseMode::Program,
                "Unexpected doc comment;",
            ),
            (
                "---\nDoc.\n* args:\n  * b: Wrong.\n---\nfn f(a) => a\n=> f",
                ParseMode::Program,
                "Expected the argument `a` in `* args:`; got `b`.",
            ),
            (
                "---\nDoc.\n\n* args:\n  * é: A.\n---\nunused fn f(\"é\": a) => a\n",
                ParseMode::Program,
                "Expected the argument `a` in `* args:`, by the name it binds, not its keyword; got `é`.",
            ),
            (
                "---\nDoc.\n* returns: Bad.\n---\nfn f() :: void {}\n=> f",
                ParseMode::Program,
                "Cannot use `* returns:` in the doc comment of a function whose result guard is `:: void`",
            ),
            (
                "class A {\n  ---\n  Bad.\n  * returns: Nope.\n  ---\n  constructor() {}\n}\n=> A",
                ParseMode::Program,
                "Cannot use `* returns:` in the doc comment of a constructor",
            ),
            (
                "export const X = 1",
                ParseMode::Program,
                "Cannot use `export` in a program; this text is a module's, to be imported by a program.",
            ),
            (
                "fn f() { export const X = 1 }",
                ParseMode::Module,
                "Cannot use `export` except at the top level of a module.",
            ),
            (
                "export let x = 1",
                ParseMode::Module,
                "Cannot export a `let`: an import binds a `const`.",
            ),
            (
                "export const x :: ?Int = 1",
                ParseMode::Module,
                "mod.flan:1:1: Cannot export an optional declaration: an export must have a value.",
            ),
            (
                "export 1 + 2",
                ParseMode::Module,
                "Cannot export anything but a `const`, a function statement, or a class statement.",
            ),
            (
                "=> 1",
                ParseMode::Module,
                "Cannot use a `=>` statement at a module's top level: a module gives what it exports.",
            ),
            (
                "throw #a@1(1)\nexport const x = 1",
                ParseMode::Module,
                "mod.flan:2:8: Unreachable statement: ",
            ),
        ] {
            let err = check_mode(src, mode).unwrap_err().to_string();
            assert!(
                err.contains(expected),
                "for `{src}` expected `{expected}`, got `{err}`"
            );
        }
    }

    #[test]
    fn parses_and_checks_deeply_nested_static_classes_iteratively_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let depth = 1_000usize;
                let mut src = String::from("unused class Root { ");
                for i in 0..depth {
                    src.push_str(&format!("unused static class C{i} {{ "));
                }
                src.push_str("unused class Leaf {}");
                for _ in 0..=depth {
                    src.push_str(" }");
                }
                check_eval(&src)
                    .expect("1000 nested static classes parse and check on 1 MiB stack");
            })
            .expect("spawn 1 MiB thread");
        handle
            .join()
            .expect("1 MiB thread finished without stack overflow");
    }

    /// Gives every problem of a program's syntax, and then of its names.
    fn all_problems(src: &str) -> Vec<String> {
        let prelude = std_prelude();
        let empty = HashMap::new();
        let program = parse_program(src, None, ParseMode::Program, &prelude, &empty).unwrap();
        let program = lower_repl_program(&program, &[]).program;
        let syntax =
            super::core_syntax_problems(&program, src, None, CoreCheckOptions::default(), &[]);
        let names = super::core_binding_problems(&program, &prelude, &std_grants(), &empty);
        syntax
            .into_iter()
            .chain(names.into_iter().map(ParseError::from))
            .map(|problem| problem.format_with_source(Some(&LineLocator::new(src)), None))
            .collect()
    }

    #[test]
    fn gives_every_problem_and_one_for_a_place() {
        assert_eq!(all_problems("const a = 1\na"), Vec::<String>::new());
        for (src, expected) in [
            (
                "break\nwhile (true) { f(fn () { break 1 }) }",
                vec![
                    "1:1: Cannot use `break` outside a loop.",
                    "2:26: Cannot use `break` here: no loop encloses it in this function.",
                    "2:16: Unbound variable: `f`.",
                ],
            ),
            (
                "const a = (class {\nstatic let b :: a = 1\nstatic public m() { b = 2; => b }\nconstructor(unused x :: a) {}\npublic n() => a\n})\na",
                vec![
                    "4:25: Cannot use `a` in its own declaration.",
                    "5:15: Cannot use `a` in its own declaration.",
                    "2:17: Cannot use `a` in its own declaration.",
                ],
            ),
            (
                "const #ident(\"(anonymous)\") = fn () => #ident(\"(anonymous)\")\n#ident(\"(anonymous)\")",
                vec!["1:40: Cannot use `\"(anonymous)\"` in its own declaration."],
            ),
            (
                "const a = a\nfn g(x) { return; 1 }\n[b, a, b]",
                vec![
                    "2:19: Unreachable statement: the statement before it cannot complete normally.",
                    "1:11: Cannot use `a` in its own declaration.",
                    "2:1: Unused function `g`: use it, or mark it `unused`.",
                    "2:6: Unused argument `x`: use it, or mark it `unused`.",
                    "3:2: Unbound variable: `b`.",
                ],
            ),
            // Guards are looked at in the order in which a class's parts are prepared.
            (
                "let g = 1; g = 2\nclass C { constructor(a :: g) { a }; fn h(b :: g) => b; public m() => h }\nC",
                vec![
                    "2:48: Cannot use `g` as a guard: it is a `let` variable.",
                    "2:28: Cannot use `g` as a guard: it is a `let` variable.",
                ],
            ),
            // Of a block's unreachable statements, only the first is given, and all are in the
            // order of the text.
            (
                "try { throw 1; 2; 3 } finally { if (true) { throw 4; 5; 6 } }",
                vec![
                    "1:16: Unreachable statement: the statement before it cannot complete normally.",
                    "1:54: Unreachable statement: the statement before it cannot complete normally.",
                ],
            ),
            // A later use of a name counts where the first is another error.
            (
                "if (true) { const q = [q]; [q, q] }\n[q, q]",
                vec![
                    "1:24: Cannot use `q` in its own declaration.",
                    "2:2: Unbound variable: `q`.",
                ],
            ),
            (
                "fn f() { const q = [q]; => q }\nfn g(a :: q) => a\n[f, g]",
                vec![
                    "1:21: Cannot use `q` in its own declaration.",
                    "2:11: Unbound variable: `q`.",
                ],
            ),
            // A `break` which may not have a value is one mistake with `void`.
            (
                "while (true) { break void }\nwhile (true) { break 1(void) }",
                vec![
                    "1:16: Cannot `break` with a value out of a `while` whose value is not used.",
                    "2:16: Cannot `break` with a value out of a `while` whose value is not used.",
                    "2:24: Cannot use an expression which produces `void` as an argument.",
                ],
            ),
            // It is one where no loop is, too.
            (
                "break void\nwhile (true) { (fn () { break (void) })() }\nbreak 1.foo(void)",
                vec![
                    "1:1: Cannot use `break` outside a loop.",
                    "2:25: Cannot use `break` here: no loop encloses it in this function.",
                    "3:1: Cannot use `break` outside a loop.",
                    "3:13: Cannot use an expression which produces `void` as an argument.",
                ],
            ),
            // Each of a class's two constructors has its first problem given.
            (
                "class C {\nconst a\nconst b\nstatic const c\nstatic const d\npublic m() => [b, class.d]\n}\nC",
                vec![
                    "2:1: Instance variable `a` has no initializer, and no constructor assigns it.",
                    "4:1: Static variable `c` has no initializer, and no static block assigns it.",
                ],
            ),
            // A class whose text breaks a rule isn't checked further, but those around it and in it
            // are.
            (
                "class A {\nclass B {\nconst b\nconst a = b\nconstructor(b) {}\n\
                 public m() => class { const c }\npublic n() => [a, b]\npublic n() => 1\n}\n\
                 public m() => B\npublic m() => 1\n}\nA",
                vec![
                    "4:11: Cannot use instance variable `b` in an initializer: only the constructor assigns it.",
                    "11:1: Cannot define method `m` twice.",
                    "6:23: Instance variable `c` has no initializer, and no constructor assigns it.",
                ],
            ),
            // One which breaks only the rule of the order of its members is checked further.
            (
                "class C {\npublic m() => [a, b, h()]\nconst a = b\nconst b = 1\nfn h() => a\n\
                 public m() => 1\n}\nC",
                vec![
                    "2:16: Cannot use instance variable `a` before its declaration.",
                    "2:19: Cannot use instance variable `b` before its declaration.",
                    "2:22: Cannot use helper function `h` before its declaration: instance variable `b` is declared in between.",
                    "3:11: Cannot use instance variable `b` before its declaration.",
                    "6:1: Cannot define method `m` twice.",
                ],
            ),
            // One in a class which breaks a rule may be meant for something else.
            (
                "let g = 1; g = 2\nclass C { public m(a :: g) => a; public m() => 1 }\nC",
                vec!["2:34: Cannot define method `m` twice."],
            ),
        ] {
            assert_eq!(all_problems(src), expected, "{src}");
        }
    }

    #[test]
    fn goes_by_the_scope_of_a_breaker_name() {
        let brk = r#"#ident("break break")"#;
        let brk_k = r#"#ident("break k")"#;
        let in_function = "Cannot use `break` here: no loop encloses it in this function.";
        let of_k = "Cannot `break k` with a value out of `block k`, whose value is not used.";
        for (src, expected) in [
            // What a declaration binds isn't a loop's, in whatever function.
            (format!("const {brk} = 1; => fn () => {brk}"), None),
            (
                format!("while (true) {{ const {brk} = 1; (fn () => {brk})() }}"),
                None,
            ),
            (
                format!("while (true) {{ (fn () => {brk})() }}"),
                Some(format!("1:26: {in_function}")),
            ),
            // A guard is in the scope around its function.
            (
                format!("while (true) {{ (fn (x :: {brk}) :: {brk} => x)(1) }}"),
                None,
            ),
            // The hint is for the name of a `block`.
            (
                format!("const {brk_k} = 1; break (k)"),
                Some("1:30: Cannot use `break` outside a loop.".to_string()),
            ),
            // A variable is in scope only after its own declaration.
            (
                format!(
                    "fn () {{ block k {{ const a = break k 1; const {brk_k} = a; {brk_k} }} }}"
                ),
                Some(format!("1:29: {of_k}")),
            ),
            (
                format!("fn () {{ block k {{ const {brk_k} = 1; const a = break k 1; a }} }}"),
                None,
            ),
            // A method's name isn't in scope in the method.
            (
                r#"fn () { block k { (class { public "break k"() { break k 1 } }).name } }"#
                    .to_string(),
                Some(format!("1:49: {of_k}")),
            ),
            // The argument of a constructor.
            (
                format!("class A {{ let x = (break); constructor({brk}) {{ {brk} }} }}"),
                Some(
                    "1:20: Cannot use `\"break break\"` in an instance variable's \
                     initializer: the constructor declares an argument of that name."
                        .to_string(),
                ),
            ),
        ] {
            let found = check_eval(&src).err().map(|err| err.to_string());
            assert_eq!(
                found,
                expected.map(|problem| format!("t:{problem}")),
                "{src}"
            );
        }
    }

    #[test]
    fn reports_void_where_a_value_is_required() {
        for (src, expected) in [
            ("1 + void", "1:5: @an operand."),
            ("f(void, void)", "1:3: @an argument."),
            ("f(g(void), void)", "1:5: @an argument."),
            ("f(1, k: (void))", "1:10: @a keyword argument."),
            ("(void).a", "1:2: @the receiver of a getter call."),
            ("(void)(?a)", "1:2: @the receiver of a call."),
            ("(void)(*a)", "1:2: @the receiver of an applied message."),
            ("unused const a = void", "1:18: @the value of a variable."),
            (
                "=> void",
                "1:4: @the result of this block; to give none, write `=> ?void`.",
            ),
            (
                "fn () => void",
                "1:10: @the result of this function; to give none, write `=> ?void`.",
            ),
            (
                "fn () { return void }",
                "1:16: @the value of a `return`; to give none, write `return`.",
            ),
            ("void && a", "1:1: @a test."),
            ("`${f(void)}`", "1:6: @an argument."),
        ] {
            let err = check_eval(src).unwrap_err();
            let message = "Cannot use an expression which produces `void` as ";
            let expected = format!("t:{}", expected.replace('@', message));
            assert_eq!(err.to_string(), expected, "{src}");
        }
        for src in [
            "void",
            "=> ?void",
            "fn () => ?void",
            "fn () :: ?Int => void",
            "fn () { return ?void }",
            "[?void, void?, void ?? 1, (void :: ?Int)?]",
            "[true ? void : 1]",
            "unused const ?a = void",
            "`${void}`",
            "`${1, minWidth: void}`",
        ] {
            check_eval(src).unwrap_or_else(|e| panic!("{src}: {e}"));
        }
    }

    #[test]
    fn reports_a_word_which_cannot_go_on_with_a_form() {
        for (src, at, word) in [
            ("if (a) {} else {} else {}", 19, "else"),
            ("(if (a) {} else {} else {})", 20, "else"),
            ("if (a) {} catch {}", 11, "catch"),
            ("while (a) {} else {}", 14, "else"),
            ("try {} catch {} catch {}", 17, "catch"),
            ("try {} finally {} catch {}", 19, "catch"),
            ("try {} finally {} finally {}", 19, "finally"),
            ("try {} catch {} else {}", 17, "else"),
        ] {
            let message = check_eval(src).unwrap_err().to_string();
            let expected = format!("t:1:{at}: Cannot use `{word}` except after the `}}` of ");
            assert!(message.starts_with(&expected), "{src}: {message}");
        }
    }

    #[test]
    fn matches_js_error_order_for_top_level_unused_arrow_static_compound_and_hex_doc() {
        let prelude = std_prelude();
        let empty = HashMap::new();

        // 1. `unused => 1` in `@topLevel` reports `=>` outside block at `=>`.
        let err = parse_program(
            "unused => 1",
            Some(&"t".into()),
            ParseMode::TopLevel,
            &prelude,
            &empty,
        )
        .unwrap_err();
        assert_eq!(
            err.to_string(),
            "t:1:8: Cannot use a `=>` statement outside a block."
        );

        // 2. Two uses of an instance variable in static code (`count += 1` then
        // `count`) reports the first in text order.
        let src = "class C {\n  let count = 0\n  static public a() { count += 1 }\n  static public b() => count\n}\n=> C";
        let err = check_eval(src).unwrap_err();
        assert_eq!(
            err.to_string(),
            "t:3:23: Cannot use instance variable `count` in the class's static code."
        );

        // 3. Doc comment inside `#0x[...]` reports unexpected doc comment.
        let err = parse_program(
            "#0x [\"abc\":---\nhi\n---]",
            Some(&"t".into()),
            ParseMode::Eval,
            &prelude,
            &empty,
        )
        .unwrap_err();
        assert_eq!(
            err.to_string(),
            "t:1:12: Unexpected doc comment; a doc comment documents a file, a `const`, `let`, function, or class statement, or a class's member."
        );
    }

    #[test]
    fn check_core_unbound_inherits_enclosing_spans_and_paths() {
        use crate::ast_from_value::program_from_value;
        use flan_fval1::parse_value;

        let empty = HashMap::new();

        // Spanless VarRef inside spanned IsVoid inherits IsVoid's span and
        // Program's path.
        let val = parse_value(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "nowhere", start: 0, length: 90 }, body: #core.flan.ast.IsVoid@1 { span: { start: 7, length: 20 }, expr: #core.flan.ast.VarRef@1 { name: @x } } }"#,
            None,
        )
        .unwrap();
        let prog = program_from_value(&val).unwrap();
        let err = super::check_core_unbound(&prog, &empty, &empty, &empty).unwrap_err();
        assert_eq!(
            err.format_with_source(None, Some(&"program".into())),
            "nowhere@7+20: Unbound variable: `x`."
        );

        // Spanless MutableGuard inherits enclosing Arg / Function / Program span.
        let val = parse_value(
            r#"fval1: #core.flan.ast.Program@1 { span: { path: "nowhere", start: 0, length: 90 }, body: #core.flan.ast.Block@1 { vars: [#core.flan.ast.VarDef@1 { name: @g, mutable: true, expr: #core.flan.ast.Literal@1 { value: 1 } }], funcs: [#core.flan.ast.Function@1 { span: { start: 12, length: 18 }, name: @f, args: [#core.flan.ast.Arg@1 { kind: @required, name: @x, guard: #core.flan.ast.VarRef@1 { name: @g } }], expr: #core.flan.ast.VarRef@1 { name: @x } }], statements: [], result: #core.flan.ast.VarRef@1 { name: @f } } }"#,
            None,
        )
        .unwrap();
        let prog = program_from_value(&val).unwrap();
        let err = super::check_core_unbound(&prog, &empty, &empty, &empty).unwrap_err();
        assert_eq!(
            err.format_with_source(None, Some(&"program".into())),
            "nowhere@12+18: Cannot use `g` as a guard: it is a `let` variable."
        );
    }
}
