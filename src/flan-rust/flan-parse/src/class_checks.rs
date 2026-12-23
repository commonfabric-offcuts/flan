//! Static checks for `class` definitions, mirroring JS `ClassChecks.js`
//! line-for-line for core classes (instance variables, constructor definite
//! assignment, methods/getters/operators, helper functions, and member guards).
//!
//! Runs in a single iterative top-down pass over the program with an undo-log
//! scope table so both preparation time and stack usage stay linear in class
//! nesting depth and member count. Per-class errors are keyed by pre-order
//! class index and check phase so diagnostics match JS `ClassChecks.firstOf`
//! order exactly.

use std::collections::{HashMap, HashSet};

use flan_ast::{
    AssignStmt, BlockResult, ClassDef, ClassVarDecl, Expr, FnDef, GuardRef, MessageName, ParamKind,
    Program, ResultGuard, Statement,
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

/// Phase ranks matching `check_one_class` / JS `ClassChecks` order within a class.
const PHASE_DECLS: u8 = 0;
const PHASE_SIDES: u8 = 1;
const PHASE_NO_IVAR_ASSIGN: u8 = 2;
const PHASE_MEMBER_GUARDS: u8 = 3;
const PHASE_INSTANCE_CTOR: u8 = 4;
const PHASE_STATIC_CTOR: u8 = 5;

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

fn cross_use_msg(is_static: bool, word: &str, name: &Wtf8String) -> String {
    let side = if is_static {
        "in the class's static code."
    } else {
        "outside the class's static code."
    };
    format!("Cannot use {word} `{}` {side}", reference_text_of(name))
}

/// Returns `true` if `body` contains any `super(...)` call belonging to the
/// enclosing class (i.e., outside nested class bodies), mirroring JS
/// `ClassChecks.callsSuper`. Never descends into nested class bodies (only
/// their `superclass` expression), keeping time O(1) per nested class.
pub(crate) fn calls_super(body: &Expr) -> bool {
    enum Work<'a> {
        Expr(&'a Expr),
        Stmt(&'a Statement),
        FnDef(&'a FnDef),
        ShadowThis,
        UnshadowThis(usize),
    }

    let this_name = Wtf8String::from("this");
    let mut this_shadows: usize = 0;
    let mut stack: Vec<Work<'_>> = vec![Work::Expr(body)];

    while let Some(item) = stack.pop() {
        match item {
            Work::ShadowThis => this_shadows += 1,
            Work::UnshadowThis(saved) => this_shadows = saved,
            Work::FnDef(f) => {
                let saved = this_shadows;
                stack.push(Work::UnshadowThis(saved));
                stack.push(Work::Expr(&f.body));
                for p in &f.params {
                    if p.name.as_ref() == Some(&this_name) {
                        stack.push(Work::ShadowThis);
                    }
                }
                if f.binds_own_name && f.name.as_ref() == Some(&this_name) {
                    stack.push(Work::ShadowThis);
                }
            }
            Work::Stmt(stmt) => match stmt {
                Statement::Const(c) => stack.push(Work::Expr(&c.value)),
                Statement::Let(l) => {
                    if let Some(ref v) = l.value {
                        stack.push(Work::Expr(v));
                    }
                }
                Statement::Assign(a) => stack.push(Work::Expr(&a.value)),
                Statement::Fn(f) => stack.push(Work::FnDef(f)),
                // Nested class shadows `this` inside its body; only `superclass`
                // runs in the enclosing class's scope.
                Statement::Class(c) => stack.push(Work::Expr(&c.superclass)),
                Statement::Expr(e) => stack.push(Work::Expr(e)),
            },
            Work::Expr(expr) => match expr {
                Expr::SuperConstruct { .. } => {
                    if this_shadows == 0 {
                        return true;
                    }
                }
                Expr::Literal { .. }
                | Expr::Void { .. }
                | Expr::Super { .. }
                | Expr::Var { .. } => {}
                Expr::Class(c) => stack.push(Work::Expr(&c.superclass)),
                Expr::Fn(f) => stack.push(Work::FnDef(f)),
                Expr::Block {
                    breaker,
                    statements,
                    result,
                    ..
                } => {
                    let saved = this_shadows;
                    stack.push(Work::UnshadowThis(saved));
                    if let Some(res) = result {
                        stack.push(Work::Expr(&res.expr));
                    }
                    let mut i = statements.len();
                    while i > 0 {
                        i -= 1;
                        if matches!(
                            statements[i],
                            Statement::Const(_)
                                | Statement::Let(_)
                                | Statement::Fn(_)
                                | Statement::Class(_)
                        ) {
                            let end = i + 1;
                            while i > 0
                                && matches!(
                                    statements[i - 1],
                                    Statement::Fn(_) | Statement::Class(_)
                                )
                            {
                                i -= 1;
                            }
                            while i > 0
                                && matches!(
                                    statements[i - 1],
                                    Statement::Const(_) | Statement::Let(_)
                                )
                            {
                                i -= 1;
                            }
                            for s in statements[i..end].iter().rev() {
                                stack.push(Work::Stmt(s));
                            }
                            for s in &statements[i..end] {
                                let dname = match s {
                                    Statement::Const(c) => Some(&c.name),
                                    Statement::Let(l) => Some(&l.name),
                                    Statement::Fn(f) => f.name.as_ref(),
                                    Statement::Class(c) => c.name.as_ref(),
                                    _ => None,
                                };
                                if dname == Some(&this_name) {
                                    stack.push(Work::ShadowThis);
                                }
                            }
                        } else {
                            stack.push(Work::Stmt(&statements[i]));
                        }
                    }
                    if breaker.as_ref() == Some(&this_name) {
                        stack.push(Work::ShadowThis);
                    }
                }
                Expr::Try(t) => {
                    if let Some(ref fin) = t.finally_block {
                        stack.push(Work::Expr(fin));
                    }
                    if let Some(ref h) = t.handler {
                        let saved = this_shadows;
                        stack.push(Work::UnshadowThis(saved));
                        stack.push(Work::Expr(h));
                        if t.catch_binding
                            .as_ref()
                            .is_some_and(|cb| cb.name == this_name)
                        {
                            stack.push(Work::ShadowThis);
                        }
                    }
                    stack.push(Work::Expr(&t.body));
                }
                other => push_expr_children(other, &mut stack, Work::Expr),
            },
        }
    }
    false
}

/// Compact bitset for tracking instance/static variables (bits `0..var_count`)
/// and `super(...)` (bit `var_count`) during constructor definite-assignment
/// analysis. Inline `u64` avoids heap allocation for classes with up to 63
/// variables.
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

    #[inline]
    fn insert(&mut self, idx: usize) {
        if idx < 64 {
            self.low |= 1u64 << idx;
        } else {
            let w = (idx - 64) / 64;
            let b = (idx - 64) % 64;
            self.extra[w] |= 1u64 << b;
        }
    }

    #[inline]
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

    fn all_first_set_except(&self, n: usize, skip: usize) -> bool {
        if n == 0 {
            return true;
        }
        let low_bits = n.min(64);
        let mut low_mask = if low_bits == 64 {
            u64::MAX
        } else {
            (1u64 << low_bits) - 1
        };
        if skip < low_bits {
            low_mask &= !(1u64 << skip);
        }
        if (self.low & low_mask) != low_mask {
            return false;
        }
        if n <= 64 {
            return true;
        }
        let rem = n - 64;
        let full_words = rem / 64;
        for (w_idx, &w) in self.extra[..full_words].iter().enumerate() {
            let mut mask = u64::MAX;
            if skip >= 64 && (skip - 64) / 64 == w_idx {
                mask &= !(1u64 << ((skip - 64) % 64));
            }
            if (w & mask) != mask {
                return false;
            }
        }
        let tail_bits = rem % 64;
        if tail_bits > 0 {
            let mut mask = (1u64 << tail_bits) - 1;
            if skip >= 64 && (skip - 64) / 64 == full_words {
                mask &= !(1u64 << ((skip - 64) % 64));
            }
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

#[derive(Clone)]
struct AssignState {
    assigned: VarBits,
    maybe: VarBits,
    done: bool,
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum ClassPart {
    None,
    InstanceCtor,
    InstanceMethod,
    InstanceFunc,
    StaticCtor,
    StaticMethod,
    StaticFunc,
}

impl ClassPart {
    #[inline]
    fn is_static(self) -> bool {
        matches!(
            self,
            Self::StaticCtor | Self::StaticMethod | Self::StaticFunc
        )
    }

    #[inline]
    fn is_ctor(self) -> bool {
        matches!(self, Self::InstanceCtor | Self::StaticCtor)
    }
}

#[derive(Clone, Copy)]
enum MemberKind {
    InstanceVar { idx: usize },
    InstanceHelper,
    StaticVar { idx: usize },
    StaticHelper,
}

#[derive(Clone, Copy)]
enum ScopeBinding {
    Local,
    ClassOwnName { class_idx: usize },
    ClassMember { class_idx: usize, kind: MemberKind },
}

/// Undo-log lexical scope table mapping each name to its stack of enclosing
/// bindings in O(1) push, lookup, and pop.
struct ScopeMap {
    stacks: HashMap<Wtf8String, Vec<ScopeBinding>>,
    undo: Vec<(Wtf8String, u8)>,
    this_shadows: usize,
    class_shadows: usize,
}

const FLAG_THIS: u8 = 1;
const FLAG_CLASS: u8 = 2;

impl ScopeMap {
    fn new() -> Self {
        Self {
            stacks: HashMap::new(),
            undo: Vec::new(),
            this_shadows: 0,
            class_shadows: 0,
        }
    }

    #[inline]
    fn mark(&self) -> usize {
        self.undo.len()
    }

    #[inline]
    fn push(&mut self, name: Wtf8String, binding: ScopeBinding) {
        let mut flags = 0u8;
        if matches!(binding, ScopeBinding::Local) {
            if name.as_str() == Some("this") {
                self.this_shadows += 1;
                flags |= FLAG_THIS;
            } else if name.as_str() == Some("class") {
                self.class_shadows += 1;
                flags |= FLAG_CLASS;
            }
        }
        self.stacks.entry(name.clone()).or_default().push(binding);
        self.undo.push((name, flags));
    }

    fn restore(&mut self, mark: usize) {
        while self.undo.len() > mark {
            let (name, flags) = self.undo.pop().expect("undo length > mark");
            if (flags & FLAG_THIS) != 0 {
                self.this_shadows -= 1;
            }
            if (flags & FLAG_CLASS) != 0 {
                self.class_shadows -= 1;
            }
            if let Some(stack) = self.stacks.get_mut(&name) {
                stack.pop();
                if stack.is_empty() {
                    self.stacks.remove(&name);
                }
            }
        }
    }

    #[inline]
    fn top(&self, name: &Wtf8String) -> Option<ScopeBinding> {
        self.stacks.get(name).and_then(|s| s.last().copied())
    }

    #[inline]
    fn stack_of(&self, name: &Wtf8String) -> Option<&[ScopeBinding]> {
        self.stacks.get(name).map(Vec::as_slice)
    }
}

struct ActiveClass<'a> {
    class_id: usize,
    node: &'a ClassDef,
    ivar_indices: HashMap<&'a Wtf8String, usize>,
    svar_indices: HashMap<&'a Wtf8String, usize>,
    part: ClassPart,
    /// Snapshot of `ScopeMap::this_shadows` / `class_shadows` upon entering this class.
    entry_this_shadows: usize,
    entry_class_shadows: usize,
    /// Active constructor definite-assignment state (for `InstanceCtor` or `StaticCtor`).
    assign_state: AssignState,
    guarded: VarBits,
    /// If currently making a member class (`M = class M { ... }`), its index in
    /// `instance_vars` (if `!part.is_static()`) or `static_vars` (if `part.is_static()`).
    making_var_idx: Option<usize>,
    /// If this class is a member class being made by its immediate parent class
    /// on `active_classes`, the parent's stack index.
    member_of: Option<usize>,
    /// Whether we are currently inside this member class's `static_constructor`
    /// while being made by `member_of`.
    in_making_static_ctor: bool,
}

impl<'a> ActiveClass<'a> {
    #[inline]
    fn side_str(&self) -> &'static str {
        if self.part.is_static() {
            "static"
        } else {
            "instance"
        }
    }

    #[inline]
    fn ctor_phase(&self) -> u8 {
        if self.part.is_static() {
            PHASE_STATIC_CTOR
        } else {
            PHASE_INSTANCE_CTOR
        }
    }

    #[inline]
    fn ctor_var_count(&self) -> usize {
        if self.part.is_static() {
            self.node.static_vars.len()
        } else {
            self.node.instance_vars.len()
        }
    }

    #[inline]
    fn ctor_vars(&self) -> &'a [ClassVarDecl] {
        if self.part.is_static() {
            &self.node.static_vars
        } else {
            &self.node.instance_vars
        }
    }

    #[inline]
    fn all_ctor_vars_assigned(&self) -> bool {
        let count = self.ctor_var_count();
        if let Some(skip) = self.making_var_idx {
            self.assign_state.assigned.all_first_set_except(count, skip)
        } else {
            self.assign_state.assigned.all_first_set(count)
        }
    }
}

struct Checker<'a> {
    source: &'a str,
    path: Option<&'a str>,
    class_kw: Wtf8String,
    scope: ScopeMap,
    active_classes: Vec<ActiveClass<'a>>,
    /// Enclosing classes with index `< ctor_active_from` have their constructor
    /// use-before-assignment checks suspended (while walking non-making parts
    /// of a member class).
    ctor_active_from: usize,
    errors: Vec<Option<(u8, ParseError)>>,
}

impl<'a> Checker<'a> {
    fn new(source: &'a str, path: Option<&'a str>) -> Self {
        Self {
            source,
            path,
            class_kw: Wtf8String::from("class"),
            scope: ScopeMap::new(),
            active_classes: Vec::new(),
            ctor_active_from: 0,
            errors: Vec::new(),
        }
    }

    #[inline]
    fn record_err(&mut self, class_id: usize, phase: u8, span: &Span, msg: impl Into<String>) {
        let slot = &mut self.errors[class_id];
        if slot.as_ref().is_none_or(|(p, _)| phase < *p) {
            *slot = Some((phase, syn_err(self.source, self.path, span, msg)));
        }
    }

    #[inline]
    fn has_err_at_or_before(&self, class_id: usize, phase: u8) -> bool {
        self.errors[class_id]
            .as_ref()
            .is_some_and(|(p, _)| *p <= phase)
    }

    /// Runs local (non-descending) declaration checks (Phase 0 and Phase 3) on `node`.
    fn check_class_local_decls(
        &mut self,
        class_id: usize,
        node: &'a ClassDef,
        ivar_indices: &HashMap<&'a Wtf8String, usize>,
        svar_indices: &HashMap<&'a Wtf8String, usize>,
    ) {
        let span = &node.span;

        // Phase 0.1: Instance method names & getter/operator signatures.
        let mut method_names: HashSet<&Wtf8String> =
            HashSet::with_capacity(node.instance_methods.len());
        for m in &node.instance_methods {
            let name = m.name.as_ref().expect("method has name");
            let mspan = span_or(&m.span, span);
            if method_names.contains(name) {
                self.record_err(
                    class_id,
                    PHASE_DECLS,
                    mspan,
                    format!("Cannot define method `{}` twice.", name_text_of_wtf8(name)),
                );
                break;
            }
            if let Some(&idx) = ivar_indices.get(name) {
                let v = &node.instance_vars[idx];
                self.record_err(
                    class_id,
                    PHASE_DECLS,
                    mspan,
                    format!(
                        "Cannot name method `{}` like {}.",
                        name_text_of_wtf8(name),
                        var_word_of(v, true)
                    ),
                );
                break;
            }
            if let Some(s) = name.as_str()
                && OBJECT_METHOD_NAMES.contains(&s)
            {
                self.record_err(
                    class_id,
                    PHASE_DECLS,
                    mspan,
                    format!(
                        "Cannot define method `{}`: every object has a method of that name.",
                        name_text_of_wtf8(name)
                    ),
                );
                break;
            }
            if let Some(msg) = method_kind_problem(m, false) {
                self.record_err(class_id, PHASE_DECLS, mspan, msg);
                break;
            }
            method_names.insert(name);
        }

        // Phase 0.2: Helper function names vs instance variables / member classes.
        if !self.has_err_at_or_before(class_id, PHASE_DECLS) {
            for f in &node.instance_funcs {
                let name = f.name.as_ref().expect("helper has name");
                if let Some(&idx) = ivar_indices.get(name) {
                    let v = &node.instance_vars[idx];
                    self.record_err(
                        class_id,
                        PHASE_DECLS,
                        span_or(&f.span, span),
                        format!(
                            "Cannot name helper function `{}` like {}.",
                            reference_text_of(name),
                            var_word_of(v, true)
                        ),
                    );
                    break;
                }
            }
        }

        // Phase 0.3: Static method names & getter/operator signatures.
        if !self.has_err_at_or_before(class_id, PHASE_DECLS) && node.has_statics() {
            let static_funcs: HashSet<&Wtf8String> = node
                .static_funcs
                .iter()
                .filter_map(|f| f.name.as_ref())
                .collect();
            let mut smethod_names: HashSet<&Wtf8String> =
                HashSet::with_capacity(node.static_methods.len());
            for m in &node.static_methods {
                let name = m.name.as_ref().expect("static method has name");
                let mspan = span_or(&m.span, span);
                if smethod_names.contains(name) {
                    self.record_err(
                        class_id,
                        PHASE_DECLS,
                        mspan,
                        format!(
                            "Cannot define static method `{}` twice.",
                            name_text_of_wtf8(name)
                        ),
                    );
                    break;
                }
                if let Some(&idx) = svar_indices.get(name) {
                    let v = &node.static_vars[idx];
                    let what = if v.member_class {
                        "a static member class"
                    } else {
                        "a static variable"
                    };
                    self.record_err(
                        class_id,
                        PHASE_DECLS,
                        mspan,
                        format!(
                            "Cannot name static method `{}` like {what}.",
                            name_text_of_wtf8(name)
                        ),
                    );
                    break;
                }
                if static_funcs.contains(name) {
                    self.record_err(
                        class_id,
                        PHASE_DECLS,
                        mspan,
                        format!(
                            "Cannot name static method `{}` like a static helper function.",
                            name_text_of_wtf8(name)
                        ),
                    );
                    break;
                }
                if let Some(s) = name.as_str()
                    && CLASS_METHOD_NAMES.contains(&s)
                {
                    self.record_err(
                        class_id,
                        PHASE_DECLS,
                        mspan,
                        format!(
                            "Cannot define static method `{}`: every class has a method of that name.",
                            name_text_of_wtf8(name)
                        ),
                    );
                    break;
                }
                if let Some(msg) = method_kind_problem(m, true) {
                    self.record_err(class_id, PHASE_DECLS, mspan, msg);
                    break;
                }
                smethod_names.insert(name);
            }
        }

        // Phase 3: Reject instance members in instance method/helper guards, and
        // static helpers in static method/helper guards.
        let ihelpers: HashSet<&Wtf8String> = node
            .instance_funcs
            .iter()
            .filter_map(|f| f.name.as_ref())
            .collect();
        'inst_guards: for (list, owner) in [
            (&node.instance_methods, "a method's"),
            (&node.instance_funcs, "a helper function's"),
        ] {
            for fn_def in list {
                let fn_span = span_or(&fn_def.span, span);
                for p in &fn_def.params {
                    if let Some(ref g) = p.guard {
                        let gspan = span_or(&g.span, span_or(&p.span, fn_span));
                        if let Some(msg) =
                            instance_member_in_guard_msg(g, node, ivar_indices, &ihelpers, owner)
                        {
                            self.record_err(class_id, PHASE_MEMBER_GUARDS, gspan, msg);
                            break 'inst_guards;
                        }
                    }
                }
                if let Some(ref rg) = fn_def.result_guard
                    && let Some(g) = guard_ref_of(rg)
                {
                    let gspan = span_or(&g.span, fn_span);
                    if let Some(msg) =
                        instance_member_in_guard_msg(g, node, ivar_indices, &ihelpers, owner)
                    {
                        self.record_err(class_id, PHASE_MEMBER_GUARDS, gspan, msg);
                        break 'inst_guards;
                    }
                }
            }
        }

        if !self.has_err_at_or_before(class_id, PHASE_MEMBER_GUARDS)
            && !node.static_funcs.is_empty()
        {
            let sfuncs: HashSet<&Wtf8String> = node
                .static_funcs
                .iter()
                .filter_map(|f| f.name.as_ref())
                .collect();
            'static_guards: for (list, owner) in [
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
                            self.record_err(
                                class_id,
                                PHASE_MEMBER_GUARDS,
                                gspan,
                                format!(
                                    "Cannot use static helper function `{}` in {owner} guard.",
                                    reference_text_of(&g.name)
                                ),
                            );
                            break 'static_guards;
                        }
                    }
                    if let Some(ref rg) = fn_def.result_guard
                        && let Some(g) = guard_ref_of(rg)
                        && sfuncs.contains(&g.name)
                    {
                        let gspan = span_or(&g.span, fn_span);
                        self.record_err(
                            class_id,
                            PHASE_MEMBER_GUARDS,
                            gspan,
                            format!(
                                "Cannot use static helper function `{}` in {owner} guard.",
                                reference_text_of(&g.name)
                            ),
                        );
                        break 'static_guards;
                    }
                }
            }
        }
    }

    /// Checks `check_var_guards` (Phase 1) for a class's own instance or static vars.
    fn check_own_var_guards(&mut self, class_idx: usize, is_static: bool) {
        let cls = &self.active_classes[class_idx];
        let class_id = cls.class_id;
        let node = cls.node;
        let span = &node.span;
        let vars = if is_static {
            &node.static_vars
        } else {
            &node.instance_vars
        };
        let side = if is_static { "static" } else { "instance" };

        let mut found: Option<(Span, String)> = None;
        for v in vars {
            if let Some(ref g) = v.guard {
                let gspan = span_or(&g.span, span_or(&v.span, span));
                if let Some(ScopeBinding::ClassMember {
                    class_idx: owner_idx,
                    kind,
                }) = self.scope.top(&g.name)
                    && owner_idx == class_idx
                {
                    let wrong_side_word = match (is_static, kind) {
                        (true, MemberKind::InstanceVar { idx }) => {
                            Some(if node.instance_vars[idx].member_class {
                                "member class"
                            } else {
                                "instance variable"
                            })
                        }
                        (true, MemberKind::InstanceHelper) => Some("helper function"),
                        (false, MemberKind::StaticVar { idx }) => {
                            Some(if node.static_vars[idx].member_class {
                                "static member class"
                            } else {
                                "static variable"
                            })
                        }
                        (false, MemberKind::StaticHelper) => Some("static helper function"),
                        _ => None,
                    };
                    if let Some(word) = wrong_side_word {
                        found = Some((gspan.clone(), cross_use_msg(is_static, word, &g.name)));
                        break;
                    }
                }
                if g.name == v.name {
                    found = Some((
                        gspan.clone(),
                        format!(
                            "Cannot use {side} variable `{}` before it is assigned.",
                            reference_text_of(&v.name)
                        ),
                    ));
                    break;
                }
                if g.name.as_str() == Some("class") {
                    found = Some((
                        gspan.clone(),
                        "Cannot use `class` except to begin a class or `class.<name>`.".to_string(),
                    ));
                    break;
                }
            }
        }
        if let Some((err_span, msg)) = found {
            self.record_err(class_id, PHASE_SIDES, &err_span, msg);
        }
    }

    /// Checks a guard reference against the active enclosing class(es).
    /// When `check_own_ctor_only_for` is `Some(idx)`, only checks class `idx`'s
    /// constructor phase (used for `check_guard_uses` on own vars / ctor params).
    fn check_guard_ref(&mut self, g: &GuardRef, gspan: &Span, only_ctor_for: Option<usize>) {
        if let Some(class_idx) = only_ctor_for {
            self.check_var_ctor_use(&g.name, gspan, class_idx);
            return;
        }
        self.on_var(&g.name, gspan);
    }

    /// Checks a `Var` (or `GuardRef`) reference in the current scope against
    /// `sides` (Phase 1) and active constructor definite assignment (Phase 4/5).
    fn on_var(&mut self, name: &Wtf8String, span: &Span) {
        if self.active_classes.is_empty() {
            return;
        }

        // Check bare `class` keyword (only applies to innermost enclosing class).
        if name == &self.class_kw {
            let cur = self
                .active_classes
                .last()
                .expect("non-empty active_classes");
            if self.scope.this_shadows == cur.entry_this_shadows
                && self.scope.class_shadows == cur.entry_class_shadows
            {
                let class_id = cur.class_id;
                self.record_err(
                    class_id,
                    PHASE_SIDES,
                    span,
                    "Cannot use `class` except to begin a class or `class.<name>`.",
                );
            }
            return;
        }

        let Some(top) = self.scope.top(name) else {
            return;
        };

        match top {
            ScopeBinding::Local => {}
            ScopeBinding::ClassOwnName { class_idx } => {
                // Inside a member class M's static constructor while M is being
                // made by `parent`, `M` is NOT shadowed in `parent`'s ctor check
                // (so `new M()` inside M's static ctor is caught as using M
                // before every outer variable is assigned).
                let cls = &self.active_classes[class_idx];
                if cls.in_making_static_ctor
                    && let Some(parent_idx) = cls.member_of
                    && parent_idx >= self.ctor_active_from
                {
                    self.check_outer_ctor_below(name, span, class_idx);
                }
            }
            ScopeBinding::ClassMember { class_idx, kind } => {
                let cls = &self.active_classes[class_idx];
                let class_id = cls.class_id;
                let part = cls.part;
                let node = cls.node;

                // Phase 1 (`sides`): cross-side use check (only when inside a
                // concrete part; own var guards are checked by `CheckOwnVarGuards`).
                let wrong_side_word = if part == ClassPart::None {
                    None
                } else {
                    match (part.is_static(), kind) {
                        (true, MemberKind::InstanceVar { idx }) => {
                            Some(if node.instance_vars[idx].member_class {
                                "member class"
                            } else {
                                "instance variable"
                            })
                        }
                        (true, MemberKind::InstanceHelper) => Some("helper function"),
                        (false, MemberKind::StaticVar { idx }) => {
                            Some(if node.static_vars[idx].member_class {
                                "static member class"
                            } else {
                                "static variable"
                            })
                        }
                        (false, MemberKind::StaticHelper) => Some("static helper function"),
                        _ => None,
                    }
                };
                if let Some(word) = wrong_side_word {
                    let msg = cross_use_msg(part.is_static(), word, name);
                    self.record_err(class_id, PHASE_SIDES, span, msg);
                }

                // Phase 4 / 5 (`check_uses`): constructor use-before-assignment.
                if class_idx >= self.ctor_active_from
                    && part.is_ctor()
                    && !self.active_classes[class_idx].assign_state.done
                {
                    self.check_member_ctor_use(class_idx, kind, name, span);
                }

                // Special case: inside a member class `M`'s `static_constructor`
                // while `M` is being made by `parent`:
                // - `M`'s own static helpers are in `parent`'s `own_helpers`.
                // - `M`'s own instance members did NOT shadow `parent`'s members
                //   in `analyze_member_class_made`.
                let cls = &self.active_classes[class_idx];
                if cls.in_making_static_ctor
                    && let Some(parent_idx) = cls.member_of
                    && parent_idx >= self.ctor_active_from
                {
                    match kind {
                        MemberKind::StaticHelper => {
                            let parent = &self.active_classes[parent_idx];
                            if parent.part.is_ctor()
                                && !parent.assign_state.done
                                && !parent.all_ctor_vars_assigned()
                            {
                                let parent_id = parent.class_id;
                                let phase = parent.ctor_phase();
                                let side = parent.side_str();
                                self.record_err(
                                    parent_id,
                                    phase,
                                    span,
                                    format!(
                                        "Cannot use static helper function `{}` before every {side} variable is assigned.",
                                        reference_text_of(name)
                                    ),
                                );
                            }
                        }
                        MemberKind::InstanceVar { .. } | MemberKind::InstanceHelper => {
                            self.check_outer_ctor_below(name, span, class_idx);
                        }
                        MemberKind::StaticVar { .. } => {}
                    }
                }
            }
        }
    }

    /// Looks past `skip_class_idx`'s non-static bindings on `scope` to check
    /// `skip_class_idx`'s immediate `member_of` parent (for `M.static_constructor`
    /// where `M.own_name` and `M`'s instance members do not shadow `parent`).
    fn check_outer_ctor_below(&mut self, name: &Wtf8String, span: &Span, skip_class_idx: usize) {
        let Some(parent_idx) = self.active_classes[skip_class_idx].member_of else {
            return;
        };
        let Some(stack) = self.scope.stack_of(name) else {
            return;
        };
        // Find the topmost binding on `stack` not belonging to `skip_class_idx`.
        let mut below = None;
        for &b in stack.iter().rev() {
            match b {
                ScopeBinding::ClassOwnName { class_idx }
                | ScopeBinding::ClassMember { class_idx, .. }
                    if class_idx == skip_class_idx =>
                {
                    continue;
                }
                other => {
                    below = Some(other);
                    break;
                }
            }
        }
        if let Some(ScopeBinding::ClassMember { class_idx, kind }) = below
            && class_idx == parent_idx
            && class_idx >= self.ctor_active_from
        {
            let parent = &self.active_classes[parent_idx];
            if parent.part.is_ctor() && !parent.assign_state.done {
                self.check_member_ctor_use(parent_idx, kind, name, span);
            }
        }
    }

    /// Checks a guard or variable reference directly against `class_idx`'s
    /// constructor `AssignState` (assuming `name` is not shadowed in `class_idx`).
    fn check_var_ctor_use(&mut self, name: &Wtf8String, span: &Span, class_idx: usize) {
        let cls = &self.active_classes[class_idx];
        if !cls.part.is_ctor() || cls.assign_state.done {
            return;
        }
        let is_static = cls.part.is_static();
        let node = cls.node;
        let is_helper = if is_static {
            node.static_funcs
                .iter()
                .any(|f| f.name.as_ref() == Some(name))
        } else {
            node.instance_funcs
                .iter()
                .any(|f| f.name.as_ref() == Some(name))
        };
        if is_helper {
            let kind = if is_static {
                MemberKind::StaticHelper
            } else {
                MemberKind::InstanceHelper
            };
            self.check_member_ctor_use(class_idx, kind, name, span);
            return;
        }
        let idx_opt = if is_static {
            cls.svar_indices.get(name).copied()
        } else {
            cls.ivar_indices.get(name).copied()
        };
        if let Some(idx) = idx_opt {
            let kind = if is_static {
                MemberKind::StaticVar { idx }
            } else {
                MemberKind::InstanceVar { idx }
            };
            self.check_member_ctor_use(class_idx, kind, name, span);
        }
    }

    fn check_member_ctor_use(
        &mut self,
        class_idx: usize,
        kind: MemberKind,
        name: &Wtf8String,
        span: &Span,
    ) {
        let cls = &self.active_classes[class_idx];
        let is_static = cls.part.is_static();
        let class_id = cls.class_id;
        let phase = cls.ctor_phase();
        let side = cls.side_str();
        let node = cls.node;

        match (is_static, kind) {
            (false, MemberKind::InstanceHelper) => {
                if !cls.all_ctor_vars_assigned() {
                    self.record_err(
                        class_id,
                        phase,
                        span,
                        format!(
                            "Cannot use helper function `{}` before every {side} variable is assigned.",
                            reference_text_of(name)
                        ),
                    );
                }
            }
            (true, MemberKind::StaticHelper) => {
                if !cls.all_ctor_vars_assigned() {
                    self.record_err(
                        class_id,
                        phase,
                        span,
                        format!(
                            "Cannot use static helper function `{}` before every {side} variable is assigned.",
                            reference_text_of(name)
                        ),
                    );
                }
            }
            (false, MemberKind::InstanceVar { idx }) => {
                let v = &node.instance_vars[idx];
                if v.member_class || cls.making_var_idx == Some(idx) {
                    if !cls.all_ctor_vars_assigned() {
                        self.record_err(
                            class_id,
                            phase,
                            span,
                            format!(
                                "Cannot use member class `{}` before every {side} variable is assigned.",
                                reference_text_of(name)
                            ),
                        );
                    }
                } else if !cls.assign_state.assigned.contains(idx) {
                    self.record_err(
                        class_id,
                        phase,
                        span,
                        format!(
                            "Cannot use {side} variable `{}` before it is assigned.",
                            reference_text_of(name)
                        ),
                    );
                }
            }
            (true, MemberKind::StaticVar { idx }) => {
                let v = &node.static_vars[idx];
                if v.member_class || cls.making_var_idx == Some(idx) {
                    if !cls.all_ctor_vars_assigned() {
                        self.record_err(
                            class_id,
                            phase,
                            span,
                            format!(
                                "Cannot use static member class `{}` before every {side} variable is assigned.",
                                reference_text_of(name)
                            ),
                        );
                    }
                } else if !cls.assign_state.assigned.contains(idx) {
                    self.record_err(
                        class_id,
                        phase,
                        span,
                        format!(
                            "Cannot use {side} variable `{}` before it is assigned.",
                            reference_text_of(name)
                        ),
                    );
                }
            }
            _ => {}
        }
    }

    /// Checks `Assign` in non-flow expression context (or for sides/no-ivar-assign).
    /// When `flow_class_idx` is `Some(idx)`, skips the Phase 4/5 "cannot assign here"
    /// error for class `idx` (because `idx` is handling it as a flow-level ctor assign).
    fn on_assign(&mut self, a: &AssignStmt, where_span: &Span, flow_class_idx: Option<usize>) {
        if self.active_classes.is_empty() {
            return;
        }
        let Some(ScopeBinding::ClassMember { class_idx, kind }) = self.scope.top(&a.name) else {
            return;
        };
        let cls = &self.active_classes[class_idx];
        let class_id = cls.class_id;
        let part = cls.part;
        let node = cls.node;
        let aspan = span_or(&a.span, where_span);

        // Phase 1 (`sides`): static var assigned outside static block.
        if let MemberKind::StaticVar { idx } = kind
            && part != ClassPart::StaticCtor
        {
            let v = &node.static_vars[idx];
            if !v.mutable {
                self.record_err(
                    class_id,
                    PHASE_SIDES,
                    aspan,
                    format!(
                        "Cannot assign to static variable `{}` outside a static block.",
                        reference_text_of(&a.name)
                    ),
                );
            } else if !part.is_static() {
                let msg = cross_use_msg(false, "static variable", &a.name);
                self.record_err(class_id, PHASE_SIDES, aspan, msg);
            }
        }

        // Phase 2 (`check_no_ivar_assign`):
        // - const instance var (or member class) assigned in instance methods/helpers
        // - any instance var (or member class) assigned in static code
        if let MemberKind::InstanceVar { idx } = kind {
            let v = &node.instance_vars[idx];
            if matches!(part, ClassPart::InstanceMethod | ClassPart::InstanceFunc) && !v.mutable {
                let what = if v.member_class {
                    "member class"
                } else {
                    "instance variable"
                };
                self.record_err(
                    class_id,
                    PHASE_NO_IVAR_ASSIGN,
                    aspan,
                    format!(
                        "Cannot assign to {what} `{}` outside the constructor.",
                        reference_text_of(&a.name)
                    ),
                );
            } else if part.is_static() {
                let what = if v.member_class {
                    "member class"
                } else {
                    "instance variable"
                };
                self.record_err(
                    class_id,
                    PHASE_NO_IVAR_ASSIGN,
                    aspan,
                    format!(
                        "Cannot use {what} `{}` in the class's static code.",
                        reference_text_of(&a.name)
                    ),
                );
            }
        }

        // Phase 4 / 5 (`check_uses`): assignment to ctor var in non-flow position.
        if flow_class_idx != Some(class_idx)
            && class_idx >= self.ctor_active_from
            && part.is_ctor()
            && !self.active_classes[class_idx].assign_state.done
        {
            let cls = &self.active_classes[class_idx];
            let matched_var = match (part.is_static(), kind) {
                (false, MemberKind::InstanceVar { idx }) => Some((idx, &node.instance_vars[idx])),
                (true, MemberKind::StaticVar { idx }) => Some((idx, &node.static_vars[idx])),
                _ => None,
            };
            if let Some((idx, ivar)) = matched_var {
                let phase = cls.ctor_phase();
                let side = cls.side_str();
                let is_assigned = cls.assign_state.assigned.contains(idx);
                let is_guarded = cls.guarded.contains(idx);
                let can_reassign_let =
                    ivar.mutable && is_assigned && (ivar.guard.is_none() || is_guarded);
                if !can_reassign_let {
                    let where_allowed = if part.is_static() {
                        "a static block assigns one only in a statement of its body, or of a block of an `if` there."
                    } else {
                        "a constructor assigns one only in a statement of its body, or of a block of an `if` there."
                    };
                    self.record_err(
                        class_id,
                        phase,
                        aspan,
                        format!(
                            "Cannot assign {side} variable `{}` here: {where_allowed}",
                            reference_text_of(&a.name)
                        ),
                    );
                } else if a.op.is_some() && !is_assigned {
                    self.record_err(
                        class_id,
                        phase,
                        span_or(&a.name_span, where_span),
                        format!(
                            "Cannot use {side} variable `{}` before it is assigned.",
                            reference_text_of(&a.name)
                        ),
                    );
                }
            }
        }
    }

    /// Checks `SuperConstruct` in non-flow position (or outside instance constructor).
    fn on_super_construct(&mut self, span: &Span, in_ctor_flow: bool) {
        let Some(cur) = self.active_classes.last() else {
            return;
        };
        if self.scope.this_shadows > cur.entry_this_shadows {
            return;
        }
        let class_id = cur.class_id;
        let part = cur.part;
        if part != ClassPart::InstanceCtor {
            self.record_err(
                class_id,
                PHASE_SIDES,
                span,
                "Cannot call `super(...)` outside the constructor.",
            );
        } else if !in_ctor_flow && !cur.assign_state.done {
            self.record_err(
                class_id,
                PHASE_INSTANCE_CTOR,
                span,
                "Cannot call `super(...)` here: a constructor calls it only in a statement of its body, or of a block of an `if` there.",
            );
        }
    }

    fn on_static_ref(&mut self, target: &Expr, name: &Wtf8String, span: &Span) {
        let Expr::Var { name: tname, .. } = target else {
            return;
        };
        if tname == &self.class_kw {
            let Some(cur) = self.active_classes.last() else {
                return;
            };
            if self.scope.this_shadows == cur.entry_this_shadows
                && self.scope.class_shadows == cur.entry_class_shadows
            {
                let class_id = cur.class_id;
                let part = cur.part;
                let unassigned_svar = part == ClassPart::StaticCtor
                    && !cur.assign_state.done
                    && cur
                        .svar_indices
                        .get(name)
                        .is_some_and(|&idx| !cur.assign_state.assigned.contains(idx));
                if part.is_static() {
                    self.record_err(
                        class_id,
                        PHASE_SIDES,
                        span,
                        format!(
                            "Cannot use `class.{}` in the class's static code.",
                            name_text_of_wtf8(name)
                        ),
                    );
                }
                if unassigned_svar {
                    self.record_err(
                        class_id,
                        PHASE_STATIC_CTOR,
                        span,
                        format!(
                            "Cannot use static variable `{}` before it is assigned.",
                            reference_text_of(name)
                        ),
                    );
                }
            }
            return;
        }
        if let Some(ScopeBinding::ClassOwnName { class_idx }) = self.scope.top(tname)
            && class_idx >= self.ctor_active_from
        {
            let owner = &self.active_classes[class_idx];
            if owner.part == ClassPart::StaticCtor
                && !owner.assign_state.done
                && let Some(&idx) = owner.svar_indices.get(name)
                && !owner.assign_state.assigned.contains(idx)
            {
                let owner_id = owner.class_id;
                self.record_err(
                    owner_id,
                    PHASE_STATIC_CTOR,
                    span,
                    format!(
                        "Cannot use static variable `{}` before it is assigned.",
                        reference_text_of(name)
                    ),
                );
            }
        }
    }

    fn on_class_side_call(
        &mut self,
        target: &Expr,
        shown_member: Option<&Wtf8String>,
        span: &Span,
    ) {
        let Expr::Var { name: tname, .. } = target else {
            return;
        };
        if tname != &self.class_kw {
            return;
        }
        let Some(cur) = self.active_classes.last() else {
            return;
        };
        if cur.part.is_static()
            && self.scope.this_shadows == cur.entry_this_shadows
            && self.scope.class_shadows == cur.entry_class_shadows
        {
            let class_id = cur.class_id;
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
            self.record_err(
                class_id,
                PHASE_SIDES,
                span,
                format!("Cannot use `{shown}` in the class's static code."),
            );
        }
    }

    /// Checks a member class's guards (instance fn guards, static fn guards,
    /// static var guards) against its enclosing `parent_idx` (and any other
    /// active enclosing constructor) as the member class is made, matching
    /// `analyze_member_class_made` steps 2-3 before pushing the member class's
    /// full scope.
    fn check_member_class_guards_for_outer(
        &mut self,
        mcls: &'a ClassDef,
        parent_idx: usize,
        here: &'a Span,
    ) {
        let check_guard_in_outer = |checker: &mut Self, g: &GuardRef, gspan: &Span| {
            // Check parent and any outer active ctor via `scope.top(&g.name)`.
            let Some(ScopeBinding::ClassMember { class_idx, kind }) = checker.scope.top(&g.name)
            else {
                return;
            };
            if class_idx >= checker.ctor_active_from {
                let cls = &checker.active_classes[class_idx];
                if cls.part.is_ctor() && !cls.assign_state.done {
                    checker.check_member_ctor_use(class_idx, kind, &g.name, gspan);
                }
            }
        };

        let check_fn_guards = |checker: &mut Self, f: &FnDef| {
            let fspan = span_or(&f.span, here);
            for p in &f.params {
                if let Some(ref g) = p.guard {
                    let gspan = span_or(&g.span, span_or(&p.span, fspan));
                    check_guard_in_outer(checker, g, gspan);
                }
            }
            if let Some(ref rg) = f.result_guard
                && let Some(g) = guard_ref_of(rg)
            {
                let gspan = span_or(&g.span, fspan);
                check_guard_in_outer(checker, g, gspan);
            }
        };

        // 2a. Instance constructor/methods/helpers guards (with `mcls.own_name` shadowed).
        let inst_mark = self.scope.mark();
        self.scope.push(mcls.own_name(), ScopeBinding::Local);
        check_fn_guards(self, &mcls.instance_constructor);
        for m in &mcls.instance_methods {
            check_fn_guards(self, m);
        }
        for f in &mcls.instance_funcs {
            check_fn_guards(self, f);
        }
        self.scope.restore(inst_mark);

        // 2b. Static methods/helpers guards (with `mcls.own_name`, `static_vars`,
        // `static_funcs` shadowed; own static funcs also trigger `parent`'s
        // `all_ctor_vars_assigned` if referenced — wait: `static_funcs` are
        // shadowed in `static_guard_mark`, so shadowing them skips outer check,
        // matching lines 1844-1864 of old `class_checks.rs`).
        let sguard_mark = self.scope.mark();
        self.scope.push(mcls.own_name(), ScopeBinding::Local);
        for v in &mcls.static_vars {
            self.scope.push(v.name.clone(), ScopeBinding::Local);
        }
        for f in &mcls.static_funcs {
            if let Some(ref fn_name) = f.name {
                self.scope.push(fn_name.clone(), ScopeBinding::Local);
            }
        }
        for m in &mcls.static_methods {
            check_fn_guards(self, m);
        }
        for f in &mcls.static_funcs {
            check_fn_guards(self, f);
        }
        self.scope.restore(sguard_mark);

        // 3a. Static variable guards (with `static_vars` shadowed, `own_name`
        // NOT shadowed, and `mcls.static_funcs` acting as `parent`'s `own_helpers`).
        let svar_mark = self.scope.mark();
        for v in &mcls.static_vars {
            self.scope.push(v.name.clone(), ScopeBinding::Local);
        }
        let own_sfuncs: HashSet<&Wtf8String> = mcls
            .static_funcs
            .iter()
            .filter_map(|f| f.name.as_ref())
            .collect();
        for v in &mcls.static_vars {
            if let Some(ref g) = v.guard {
                let gspan = span_or(&g.span, span_or(&v.span, here));
                if own_sfuncs.contains(&g.name) && parent_idx >= self.ctor_active_from {
                    let parent = &self.active_classes[parent_idx];
                    if parent.part.is_ctor()
                        && !parent.assign_state.done
                        && !parent.all_ctor_vars_assigned()
                    {
                        let parent_id = parent.class_id;
                        let phase = parent.ctor_phase();
                        let side = parent.side_str();
                        self.record_err(
                            parent_id,
                            phase,
                            gspan,
                            format!(
                                "Cannot use static helper function `{}` before every {side} variable is assigned.",
                                reference_text_of(&g.name)
                            ),
                        );
                        continue;
                    }
                }
                check_guard_in_outer(self, g, gspan);
            }
        }
        self.scope.restore(svar_mark);
    }

    fn finish_ctor_checks(&mut self, class_idx: usize, is_static: bool) {
        let cls = &self.active_classes[class_idx];
        if cls.assign_state.done {
            return;
        }
        let class_id = cls.class_id;
        let node = cls.node;
        let phase = if is_static {
            PHASE_STATIC_CTOR
        } else {
            PHASE_INSTANCE_CTOR
        };
        let ctor = if is_static {
            &node.static_constructor
        } else {
            &node.instance_constructor
        };
        let vars = if is_static {
            &node.static_vars
        } else {
            &node.instance_vars
        };

        for (idx, v) in vars.iter().enumerate() {
            if !cls.assign_state.maybe.contains(idx) {
                let vspan = span_or(&v.span, &node.span);
                let msg = match (is_static, v.member_class) {
                    (false, true) => format!(
                        "Member class `{}` is not made by the constructor.",
                        reference_text_of(&v.name)
                    ),
                    (false, false) => format!(
                        "Instance variable `{}` has no initializer, and no constructor assigns it.",
                        reference_text_of(&v.name)
                    ),
                    (true, true) => format!(
                        "Static member class `{}` is not made by the static constructor.",
                        reference_text_of(&v.name)
                    ),
                    (true, false) => format!(
                        "Static variable `{}` has no initializer, and no static block assigns it.",
                        reference_text_of(&v.name)
                    ),
                };
                self.record_err(class_id, phase, vspan, msg);
                return;
            }
            if !cls.assign_state.assigned.contains(idx) {
                let msg = match (is_static, v.member_class) {
                    (false, true) => format!(
                        "Member class `{}` is not made on every path through the constructor.",
                        reference_text_of(&v.name)
                    ),
                    (false, false) => format!(
                        "Instance variable `{}` is not assigned on every path through the constructor.",
                        reference_text_of(&v.name)
                    ),
                    (true, true) => format!(
                        "Static member class `{}` is not made on every path through the static constructor.",
                        reference_text_of(&v.name)
                    ),
                    (true, false) => format!(
                        "Static variable `{}` is not assigned on every path through the static block.",
                        reference_text_of(&v.name)
                    ),
                };
                self.record_err(class_id, phase, span_or(&ctor.span, &node.span), msg);
                return;
            }
        }

        if !is_static {
            let super_idx = vars.len();
            if !cls.assign_state.assigned.contains(super_idx) {
                let msg = if cls.assign_state.maybe.contains(super_idx) {
                    "The constructor does not call `super(...)` on every path."
                } else {
                    "The constructor does not call `super(...)`."
                };
                self.record_err(class_id, phase, span_or(&ctor.span, &node.span), msg);
            }
        }
    }

    fn check_static_member_fn_guards(&mut self, class_idx: usize, here: &'a Span) {
        let cls = &self.active_classes[class_idx];
        let class_id = cls.class_id;
        let node = cls.node;
        let mut err: Option<(Span, String)> = None;
        'outer: for list in [&node.static_methods, &node.static_funcs] {
            for f in list {
                let fspan = span_or(&f.span, here);
                for p in &f.params {
                    if let Some(ref g) = p.guard
                        && let Some(&idx) = cls.svar_indices.get(&g.name)
                        && !cls.assign_state.assigned.contains(idx)
                    {
                        let is_member = node.static_vars[idx].member_class;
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
                        err = Some((span_or(&g.span, span_or(&p.span, fspan)).clone(), msg));
                        break 'outer;
                    }
                }
                if let Some(ref rg) = f.result_guard
                    && let Some(g) = guard_ref_of(rg)
                    && let Some(&idx) = cls.svar_indices.get(&g.name)
                    && !cls.assign_state.assigned.contains(idx)
                {
                    let is_member = node.static_vars[idx].member_class;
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
                    err = Some((span_or(&g.span, fspan).clone(), msg));
                    break 'outer;
                }
            }
        }
        if let Some((span, msg)) = err {
            self.record_err(class_id, PHASE_STATIC_CTOR, &span, msg);
        }
    }
}

fn instance_member_in_guard_msg(
    g: &GuardRef,
    node: &ClassDef,
    ivar_indices: &HashMap<&Wtf8String, usize>,
    ihelpers: &HashSet<&Wtf8String>,
    owner: &str,
) -> Option<String> {
    if let Some(&idx) = ivar_indices.get(&g.name) {
        let what = if node.instance_vars[idx].member_class {
            "member class"
        } else {
            "instance variable"
        };
        return Some(format!(
            "Cannot use {what} `{}` in {owner} guard.",
            reference_text_of(&g.name)
        ));
    }
    if ihelpers.contains(&g.name) {
        return Some(format!(
            "Cannot use helper function `{}` in {owner} guard.",
            reference_text_of(&g.name)
        ));
    }
    None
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

fn has_static_member_fn_guards(
    node: &ClassDef,
    svar_indices: &HashMap<&Wtf8String, usize>,
) -> bool {
    for list in [&node.static_methods, &node.static_funcs] {
        for f in list {
            for p in &f.params {
                if let Some(ref g) = p.guard
                    && svar_indices.contains_key(&g.name)
                {
                    return true;
                }
            }
            if let Some(ref rg) = f.result_guard
                && let Some(g) = guard_ref_of(rg)
                && svar_indices.contains_key(&g.name)
            {
                return true;
            }
        }
    }
    false
}

fn has_init_phase(expr: &Expr, var_indices: &HashMap<&Wtf8String, usize>, is_static: bool) -> bool {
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
            Statement::Assign(a) if a.op.is_none() && var_indices.contains_key(&a.name)
        )
    })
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

/// Checks every `class` statement and expression in `program` in a single
/// iterative O(N) pass, reporting the exact same earliest error as JS
/// `ClassChecks.firstOf`.
pub(crate) fn check_classes(
    program: &Program,
    source: &str,
    path: Option<&str>,
) -> Result<(), ParseError> {
    enum Frame<'a> {
        // Scope / state management
        RestoreScope(usize),
        ShadowLocal(Wtf8String),
        SetCtorActiveFrom(usize),
        SetClassPart {
            class_idx: usize,
            part: ClassPart,
        },
        SetMakingStaticCtor {
            class_idx: usize,
            val: bool,
        },

        // Expression / statement walk (non-ctor-flow)
        Expr(&'a Expr, &'a Span),
        Stmt(&'a Statement, &'a Span),
        FnDef(&'a FnDef, &'a Span),
        Guard(&'a GuardRef, &'a Span),

        // Class lifecycle
        StartClass {
            cls: &'a ClassDef,
            where_span: &'a Span,
            member_of: Option<(usize, usize)>, // (parent_class_idx, var_idx_in_parent)
        },
        EnterClassBody {
            cls: &'a ClassDef,
            cspan: &'a Span,
            member_of: Option<(usize, usize)>,
        },
        CheckOwnVarGuards {
            class_idx: usize,
            is_static: bool,
        },
        EnterClassPartFn {
            class_idx: usize,
            part: ClassPart,
            fn_def: &'a FnDef,
            cspan: &'a Span,
        },
        FinishCtor {
            class_idx: usize,
            is_static: bool,
        },
        CheckStaticMemberFnGuards {
            class_idx: usize,
            here: &'a Span,
        },
        LeaveClass {
            scope_mark: usize,
            member_of: Option<(usize, usize)>,
        },

        // Constructor flow analysis frames (for `active_classes[class_idx]`)
        CtorExpr {
            class_idx: usize,
            node: &'a Expr,
            outer_span: &'a Span,
        },
        CtorBlockStep {
            class_idx: usize,
            statements: &'a [Statement],
            idx: usize,
            result: Option<&'a BlockResult>,
            block_here: &'a Span,
        },
        CtorInitPhaseStep {
            class_idx: usize,
            statements: &'a [Statement],
            stmt_idx: usize,
            var_idx: usize,
            leading_done: bool,
            ctor_arg_names: HashSet<&'a Wtf8String>,
            has_static_fn_guards: bool,
            result: Option<&'a BlockResult>,
            here: &'a Span,
        },
        CtorAssignAfterRhs {
            class_idx: usize,
            assign: &'a AssignStmt,
            var_idx: usize,
            here: &'a Span,
        },
        CtorSuperAfterArgs {
            class_idx: usize,
            here: &'a Span,
        },
        CtorThrowDone {
            class_idx: usize,
        },
        CtorIfAfterTest {
            class_idx: usize,
            then_branch: &'a Expr,
            else_branch: Option<&'a Expr>,
            here: &'a Span,
        },
        CtorIfAfterThen {
            class_idx: usize,
            before_if: AssignState,
            else_branch: Option<&'a Expr>,
            here: &'a Span,
        },
        CtorIfMerge {
            class_idx: usize,
            then_state: AssignState,
        },
    }

    let empty_span = Span::default();
    let mut checker = Checker::new(source, path);
    let mut stack: Vec<Frame<'_>> = Vec::new();

    // Push root program body (in reverse).
    if let Some(res) = &program.result {
        stack.push(Frame::Expr(&res.expr, &empty_span));
    }
    push_block_chunks(
        &program.statements,
        &empty_span,
        &mut stack,
        Frame::Stmt,
        Frame::ShadowLocal,
    );

    while let Some(frame) = stack.pop() {
        match frame {
            Frame::RestoreScope(mark) => checker.scope.restore(mark),
            Frame::ShadowLocal(name) => checker.scope.push(name, ScopeBinding::Local),
            Frame::SetCtorActiveFrom(prev) => checker.ctor_active_from = prev,
            Frame::SetClassPart { class_idx, part } => {
                checker.active_classes[class_idx].part = part;
            }
            Frame::SetMakingStaticCtor { class_idx, val } => {
                checker.active_classes[class_idx].in_making_static_ctor = val;
            }
            Frame::Guard(g, where_span) => {
                checker.check_guard_ref(g, where_span, None);
            }
            Frame::CheckOwnVarGuards {
                class_idx,
                is_static,
            } => {
                checker.check_own_var_guards(class_idx, is_static);
            }
            Frame::CheckStaticMemberFnGuards { class_idx, here } => {
                checker.check_static_member_fn_guards(class_idx, here);
            }
            Frame::FinishCtor {
                class_idx,
                is_static,
            } => {
                checker.finish_ctor_checks(class_idx, is_static);
            }
            Frame::StartClass {
                cls,
                where_span,
                member_of,
            } => {
                let cspan = span_or(&cls.span, where_span);
                stack.push(Frame::EnterClassBody {
                    cls,
                    cspan,
                    member_of,
                });

                // Evaluate superclass in outer scope.
                if let Some((parent_idx, _)) = member_of {
                    // For member classes, direct `extends EarlierMemberClass` has a
                    // special check in `analyze_member_class_made`.
                    let handled_direct_super = if let Expr::Var {
                        name: sup_name,
                        span: sup_span,
                    } = cls.superclass.as_ref()
                        && let Some(ScopeBinding::ClassMember {
                            class_idx: owner_idx,
                            kind,
                        }) = checker.scope.top(sup_name)
                        && owner_idx == parent_idx
                    {
                        let parent = &checker.active_classes[parent_idx];
                        let matched_mc = match (parent.part.is_static(), kind) {
                            (false, MemberKind::InstanceVar { idx })
                                if parent.node.instance_vars[idx].member_class =>
                            {
                                Some((idx, "member class"))
                            }
                            (true, MemberKind::StaticVar { idx })
                                if parent.node.static_vars[idx].member_class =>
                            {
                                Some((idx, "static member class"))
                            }
                            _ => None,
                        };
                        if let Some((sup_idx, word)) = matched_mc {
                            if parent_idx >= checker.ctor_active_from
                                && parent.part.is_ctor()
                                && !parent.assign_state.done
                                && !parent.assign_state.assigned.contains(sup_idx)
                            {
                                let parent_id = parent.class_id;
                                let phase = parent.ctor_phase();
                                checker.record_err(
                                    parent_id,
                                    phase,
                                    span_or(sup_span, cspan),
                                    format!(
                                        "Cannot use {word} `{}` before it is made.",
                                        reference_text_of(sup_name)
                                    ),
                                );
                            }
                            true
                        } else {
                            false
                        }
                    } else {
                        false
                    };
                    if !handled_direct_super {
                        stack.push(Frame::Expr(&cls.superclass, cspan));
                    }
                } else {
                    stack.push(Frame::Expr(&cls.superclass, cspan));
                }
            }
            Frame::EnterClassBody {
                cls,
                cspan,
                member_of,
            } => {
                // If this is a member class being made, first check its own
                // function and static-var guards against its enclosing parent
                // before pushing `cls`'s full scope.
                if let Some((parent_idx, _)) = member_of {
                    checker.check_member_class_guards_for_outer(cls, parent_idx, cspan);
                }

                // Allocate pre-order class ID.
                let class_id = checker.errors.len();
                checker.errors.push(None);

                let ivar_indices: HashMap<&Wtf8String, usize> = cls
                    .instance_vars
                    .iter()
                    .enumerate()
                    .map(|(i, v)| (&v.name, i))
                    .collect();
                let svar_indices: HashMap<&Wtf8String, usize> = cls
                    .static_vars
                    .iter()
                    .enumerate()
                    .map(|(i, v)| (&v.name, i))
                    .collect();

                // Run Phase 0 (name/signature checks) and Phase 3 (member guard checks).
                checker.check_class_local_decls(class_id, cls, &ivar_indices, &svar_indices);

                let scope_mark = checker.scope.mark();
                let class_idx = checker.active_classes.len();

                // Push `own_name` first, then all members (so a member sharing
                // `own_name` shadows `ClassOwnName`, matching `name_hidden`).
                checker
                    .scope
                    .push(cls.own_name(), ScopeBinding::ClassOwnName { class_idx });
                for (i, v) in cls.instance_vars.iter().enumerate() {
                    checker.scope.push(
                        v.name.clone(),
                        ScopeBinding::ClassMember {
                            class_idx,
                            kind: MemberKind::InstanceVar { idx: i },
                        },
                    );
                }
                for f in &cls.instance_funcs {
                    if let Some(ref n) = f.name {
                        checker.scope.push(
                            n.clone(),
                            ScopeBinding::ClassMember {
                                class_idx,
                                kind: MemberKind::InstanceHelper,
                            },
                        );
                    }
                }
                for (i, v) in cls.static_vars.iter().enumerate() {
                    checker.scope.push(
                        v.name.clone(),
                        ScopeBinding::ClassMember {
                            class_idx,
                            kind: MemberKind::StaticVar { idx: i },
                        },
                    );
                }
                for f in &cls.static_funcs {
                    if let Some(ref n) = f.name {
                        checker.scope.push(
                            n.clone(),
                            ScopeBinding::ClassMember {
                                class_idx,
                                kind: MemberKind::StaticHelper,
                            },
                        );
                    }
                }

                let ivar_count = cls.instance_vars.len();
                checker.active_classes.push(ActiveClass {
                    class_id,
                    node: cls,
                    ivar_indices,
                    svar_indices,
                    part: ClassPart::None,
                    entry_this_shadows: checker.scope.this_shadows,
                    entry_class_shadows: checker.scope.class_shadows,
                    assign_state: AssignState {
                        assigned: VarBits::new(ivar_count + 1),
                        maybe: VarBits::new(ivar_count + 1),
                        done: false,
                    },
                    guarded: VarBits::new(ivar_count),
                    making_var_idx: None,
                    member_of: member_of.map(|(p, _)| p),
                    in_making_static_ctor: false,
                });

                // Push class parts in REVERSE execution order:
                // 1. instance_vars guards (own Phase 1 + outer Phase 1)
                // 2. instance_constructor (if member_of: suspend outer ctor checks!)
                // 3. instance_methods (if member_of: suspend outer ctor checks!)
                // 4. instance_funcs (if member_of: suspend outer ctor checks!)
                // 5. static_vars guards (own Phase 1 + outer Phase 1)
                // 6. static_constructor (if member_of: outer ctor checks ACTIVE!)
                // 7. static_methods (if member_of: suspend outer ctor checks!)
                // 8. static_funcs (if member_of: suspend outer ctor checks!)
                // 9. LeaveClass
                let is_member = member_of.is_some();
                let prev_ctor_active = checker.ctor_active_from;

                stack.push(Frame::LeaveClass {
                    scope_mark,
                    member_of,
                });

                // 7-8. static_methods & static_funcs
                if is_member && (!cls.static_methods.is_empty() || !cls.static_funcs.is_empty()) {
                    stack.push(Frame::SetCtorActiveFrom(prev_ctor_active));
                }
                for f in cls.static_funcs.iter().rev() {
                    stack.push(Frame::EnterClassPartFn {
                        class_idx,
                        part: ClassPart::StaticFunc,
                        fn_def: f,
                        cspan,
                    });
                }
                for m in cls.static_methods.iter().rev() {
                    stack.push(Frame::EnterClassPartFn {
                        class_idx,
                        part: ClassPart::StaticMethod,
                        fn_def: m,
                        cspan,
                    });
                }
                if is_member && (!cls.static_methods.is_empty() || !cls.static_funcs.is_empty()) {
                    stack.push(Frame::SetCtorActiveFrom(class_idx));
                }

                // 6. static_constructor (runs while member class is made!)
                if is_member {
                    stack.push(Frame::SetMakingStaticCtor {
                        class_idx,
                        val: false,
                    });
                }
                stack.push(Frame::EnterClassPartFn {
                    class_idx,
                    part: ClassPart::StaticCtor,
                    fn_def: &cls.static_constructor,
                    cspan,
                });
                if is_member {
                    stack.push(Frame::SetMakingStaticCtor {
                        class_idx,
                        val: true,
                    });
                }

                // 5. static_vars guards (`part = None` so own ctor is not checked yet;
                // `CtorInitPhaseStep` interleaves own var guards with initializers).
                stack.push(Frame::CheckOwnVarGuards {
                    class_idx,
                    is_static: true,
                });
                for v in cls.static_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        let gspan = span_or(&g.span, span_or(&v.span, cspan));
                        if is_member {
                            stack.push(Frame::SetCtorActiveFrom(prev_ctor_active));
                        }
                        stack.push(Frame::Guard(g, gspan));
                        if is_member {
                            stack.push(Frame::SetCtorActiveFrom(class_idx));
                        }
                    }
                }
                stack.push(Frame::SetClassPart {
                    class_idx,
                    part: ClassPart::None,
                });

                // 2-4. instance_constructor, instance_methods, instance_funcs
                if is_member {
                    stack.push(Frame::SetCtorActiveFrom(prev_ctor_active));
                }
                for f in cls.instance_funcs.iter().rev() {
                    stack.push(Frame::EnterClassPartFn {
                        class_idx,
                        part: ClassPart::InstanceFunc,
                        fn_def: f,
                        cspan,
                    });
                }
                for m in cls.instance_methods.iter().rev() {
                    stack.push(Frame::EnterClassPartFn {
                        class_idx,
                        part: ClassPart::InstanceMethod,
                        fn_def: m,
                        cspan,
                    });
                }
                stack.push(Frame::EnterClassPartFn {
                    class_idx,
                    part: ClassPart::InstanceCtor,
                    fn_def: &cls.instance_constructor,
                    cspan,
                });
                if is_member {
                    stack.push(Frame::SetCtorActiveFrom(class_idx));
                }

                // 1. instance_vars guards (`part = None` so own ctor is not checked yet).
                for v in cls.instance_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        let gspan = span_or(&g.span, span_or(&v.span, cspan));
                        if is_member {
                            stack.push(Frame::SetCtorActiveFrom(prev_ctor_active));
                        }
                        stack.push(Frame::Guard(g, gspan));
                        if is_member {
                            stack.push(Frame::SetCtorActiveFrom(class_idx));
                        }
                    }
                }
                stack.push(Frame::CheckOwnVarGuards {
                    class_idx,
                    is_static: false,
                });
            }
            Frame::EnterClassPartFn {
                class_idx,
                part,
                fn_def,
                cspan,
            } => {
                let part_span = span_or(&fn_def.span, cspan);
                checker.active_classes[class_idx].part = part;

                // Check `fn_def`'s own param and result guards for `sides` (and
                // outer classes, skipping outer ctor checks if already raised).
                for p in &fn_def.params {
                    if let Some(ref g) = p.guard {
                        let gspan = span_or(&g.span, span_or(&p.span, part_span));
                        checker.on_var(&g.name, gspan);
                    }
                }
                if let Some(ref rg) = fn_def.result_guard
                    && let Some(g) = guard_ref_of(rg)
                {
                    let gspan = span_or(&g.span, part_span);
                    checker.on_var(&g.name, gspan);
                }

                match part {
                    ClassPart::InstanceCtor => {
                        let cls = &checker.active_classes[class_idx];
                        let class_id = cls.class_id;
                        let node = cls.node;
                        let ivar_count = node.instance_vars.len();
                        let cls_mut = &mut checker.active_classes[class_idx];
                        cls_mut.assign_state = AssignState {
                            assigned: VarBits::new(ivar_count + 1),
                            maybe: VarBits::new(ivar_count + 1),
                            done: false,
                        };
                        cls_mut.guarded = VarBits::new(ivar_count);
                        cls_mut.making_var_idx = None;

                        // Check ctor param guards against own ivars/helpers and
                        // reject params with same name as an instance variable.
                        let mut param_shadow_err: Option<(Span, String)> = None;
                        for p in &fn_def.params {
                            if let Some(ref g) = p.guard {
                                let gspan = span_or(&g.span, span_or(&p.span, part_span));
                                checker.check_guard_ref(g, gspan, Some(class_idx));
                            }
                            if let Some(ref n) = p.name
                                && let Some(&idx) =
                                    checker.active_classes[class_idx].ivar_indices.get(n)
                            {
                                let v = &node.instance_vars[idx];
                                let decl_span = p.name_span.as_ref().unwrap_or(&p.span);
                                param_shadow_err = Some((
                                    span_or(decl_span, part_span).clone(),
                                    format!(
                                        "Cannot declare `{}` in the constructor: it is {}'s name.",
                                        reference_text_of(n),
                                        var_word_of(v, true)
                                    ),
                                ));
                                break;
                            }
                        }
                        if let Some((err_span, msg)) = param_shadow_err {
                            checker.record_err(class_id, PHASE_INSTANCE_CTOR, &err_span, msg);
                        }

                        let mark = checker.scope.mark();
                        for p in &fn_def.params {
                            if let Some(ref n) = p.name {
                                checker.scope.push(n.clone(), ScopeBinding::Local);
                            }
                        }
                        stack.push(Frame::FinishCtor {
                            class_idx,
                            is_static: false,
                        });
                        stack.push(Frame::RestoreScope(mark));

                        let has_var_guards = node.instance_vars.iter().any(|v| v.guard.is_some());
                        if !has_var_guards {
                            stack.push(Frame::CtorExpr {
                                class_idx,
                                node: &fn_def.body,
                                outer_span: part_span,
                            });
                        } else if !has_init_phase(
                            &fn_def.body,
                            &checker.active_classes[class_idx].ivar_indices,
                            false,
                        ) {
                            for (idx, v) in node.instance_vars.iter().enumerate() {
                                if let Some(ref g) = v.guard {
                                    let gspan = span_or(&g.span, span_or(&v.span, part_span));
                                    checker.check_guard_ref(g, gspan, Some(class_idx));
                                    checker.active_classes[class_idx].guarded.insert(idx);
                                }
                            }
                            stack.push(Frame::CtorExpr {
                                class_idx,
                                node: &fn_def.body,
                                outer_span: part_span,
                            });
                        } else {
                            let Expr::Block {
                                statements, result, ..
                            } = fn_def.body.as_ref()
                            else {
                                unreachable!("checked by has_init_phase");
                            };
                            let ctor_arg_names: HashSet<&Wtf8String> = fn_def
                                .params
                                .iter()
                                .filter_map(|p| p.name.as_ref())
                                .collect();
                            stack.push(Frame::CtorInitPhaseStep {
                                class_idx,
                                statements,
                                stmt_idx: 0,
                                var_idx: 0,
                                leading_done: false,
                                ctor_arg_names,
                                has_static_fn_guards: false,
                                result: result.as_ref(),
                                here: part_span,
                            });
                        }
                    }
                    ClassPart::StaticCtor => {
                        let node = checker.active_classes[class_idx].node;
                        if !node.has_statics() {
                            // Still walk empty static constructor body? It's an
                            // empty block, nothing inside.
                            continue;
                        }
                        let svar_count = node.static_vars.len();
                        let cls_mut = &mut checker.active_classes[class_idx];
                        cls_mut.assign_state = AssignState {
                            assigned: VarBits::new(svar_count),
                            maybe: VarBits::new(svar_count),
                            done: false,
                        };
                        cls_mut.guarded = VarBits::new(svar_count);
                        cls_mut.making_var_idx = None;

                        stack.push(Frame::FinishCtor {
                            class_idx,
                            is_static: true,
                        });

                        let has_var_guards = node.static_vars.iter().any(|v| v.guard.is_some());
                        let has_sfn_guards = has_static_member_fn_guards(
                            node,
                            &checker.active_classes[class_idx].svar_indices,
                        );
                        if !has_var_guards && !has_sfn_guards {
                            stack.push(Frame::CtorExpr {
                                class_idx,
                                node: &fn_def.body,
                                outer_span: part_span,
                            });
                        } else if !has_init_phase(
                            &fn_def.body,
                            &checker.active_classes[class_idx].svar_indices,
                            true,
                        ) {
                            for (idx, v) in node.static_vars.iter().enumerate() {
                                if let Some(ref g) = v.guard {
                                    let gspan = span_or(&g.span, span_or(&v.span, part_span));
                                    checker.check_guard_ref(g, gspan, Some(class_idx));
                                    checker.active_classes[class_idx].guarded.insert(idx);
                                }
                            }
                            if has_sfn_guards {
                                checker.check_static_member_fn_guards(class_idx, part_span);
                            }
                            stack.push(Frame::CtorExpr {
                                class_idx,
                                node: &fn_def.body,
                                outer_span: part_span,
                            });
                        } else {
                            let Expr::Block {
                                statements, result, ..
                            } = fn_def.body.as_ref()
                            else {
                                unreachable!("checked by has_init_phase");
                            };
                            stack.push(Frame::CtorInitPhaseStep {
                                class_idx,
                                statements,
                                stmt_idx: 0,
                                var_idx: 0,
                                leading_done: true,
                                ctor_arg_names: HashSet::new(),
                                has_static_fn_guards: has_sfn_guards,
                                result: result.as_ref(),
                                here: part_span,
                            });
                        }
                    }
                    ClassPart::InstanceMethod
                    | ClassPart::InstanceFunc
                    | ClassPart::StaticMethod
                    | ClassPart::StaticFunc => {
                        let mark = checker.scope.mark();
                        for p in &fn_def.params {
                            if let Some(ref n) = p.name {
                                checker.scope.push(n.clone(), ScopeBinding::Local);
                            }
                        }
                        stack.push(Frame::RestoreScope(mark));
                        stack.push(Frame::Expr(&fn_def.body, part_span));
                    }
                    ClassPart::None => unreachable!(),
                }
            }
            Frame::LeaveClass {
                scope_mark,
                member_of,
            } => {
                checker.active_classes.pop();
                checker.scope.restore(scope_mark);
                if let Some((parent_idx, var_idx)) = member_of {
                    let parent = &mut checker.active_classes[parent_idx];
                    parent.making_var_idx = None;
                    if !parent.assign_state.done {
                        parent.assign_state.assigned.insert(var_idx);
                        parent.assign_state.maybe.insert(var_idx);
                    }
                }
            }

            // ---------------------------------------------------------------
            // Constructor init-phase interleaving (vars with guards)
            // ---------------------------------------------------------------
            Frame::CtorInitPhaseStep {
                class_idx,
                statements,
                stmt_idx,
                mut var_idx,
                mut leading_done,
                ctor_arg_names,
                has_static_fn_guards,
                result,
                here,
            } => {
                if !leading_done {
                    if stmt_idx < statements.len()
                        && let Statement::Assign(a) = &statements[stmt_idx]
                        && let Expr::Var { ref name, .. } = a.value
                        && ctor_arg_names.contains(name)
                    {
                        stack.push(Frame::CtorInitPhaseStep {
                            class_idx,
                            statements,
                            stmt_idx: stmt_idx + 1,
                            var_idx,
                            leading_done: false,
                            ctor_arg_names,
                            has_static_fn_guards,
                            result,
                            here,
                        });
                        push_ctor_assign(a, class_idx, here, &mut checker, &mut stack);
                        continue;
                    }
                    leading_done = true;
                }

                let vars = checker.active_classes[class_idx].ctor_vars();
                let mut matched_assign: Option<&AssignStmt> = None;
                while var_idx < vars.len() {
                    let v = &vars[var_idx];
                    if let Some(ref g) = v.guard
                        && !checker.active_classes[class_idx].assign_state.done
                    {
                        let gspan = span_or(&g.span, span_or(&v.span, here));
                        checker.check_guard_ref(g, gspan, Some(class_idx));
                        checker.active_classes[class_idx].guarded.insert(var_idx);
                    }
                    let cur_v_name = &v.name;
                    var_idx += 1;
                    if stmt_idx < statements.len()
                        && let Statement::Assign(a) = &statements[stmt_idx]
                        && &a.name == cur_v_name
                    {
                        matched_assign = Some(a);
                        break;
                    }
                }
                if let Some(a) = matched_assign {
                    stack.push(Frame::CtorInitPhaseStep {
                        class_idx,
                        statements,
                        stmt_idx: stmt_idx + 1,
                        var_idx,
                        leading_done,
                        ctor_arg_names,
                        has_static_fn_guards,
                        result,
                        here,
                    });
                    push_ctor_assign(a, class_idx, here, &mut checker, &mut stack);
                    continue;
                }

                if stmt_idx < statements.len() {
                    let stmt = &statements[stmt_idx];
                    stack.push(Frame::CtorInitPhaseStep {
                        class_idx,
                        statements,
                        stmt_idx: stmt_idx + 1,
                        var_idx,
                        leading_done,
                        ctor_arg_names,
                        has_static_fn_guards,
                        result,
                        here,
                    });
                    if let Statement::Assign(a) = stmt {
                        push_ctor_assign(a, class_idx, here, &mut checker, &mut stack);
                    }
                    continue;
                }

                if let Some(res) = result {
                    stack.push(Frame::CtorExpr {
                        class_idx,
                        node: &res.expr,
                        outer_span: here,
                    });
                }
                if has_static_fn_guards {
                    stack.push(Frame::CheckStaticMemberFnGuards { class_idx, here });
                }
            }

            // ---------------------------------------------------------------
            // Constructor flow-analysis frames
            // ---------------------------------------------------------------
            Frame::CtorAssignAfterRhs {
                class_idx,
                assign,
                var_idx,
                here,
            } => {
                let cls = &mut checker.active_classes[class_idx];
                if !cls.assign_state.done {
                    let class_id = cls.class_id;
                    let phase = cls.ctor_phase();
                    let side = cls.side_str();
                    let ivar = &cls.ctor_vars()[var_idx];
                    let opt_err = assign.optional_span.is_some() && !ivar.optional;
                    let twice_err = cls.assign_state.maybe.contains(var_idx) && !ivar.mutable;
                    cls.assign_state.assigned.insert(var_idx);
                    cls.assign_state.maybe.insert(var_idx);
                    if opt_err {
                        checker.record_err(
                            class_id,
                            phase,
                            here,
                            format!(
                                "Cannot assign with `?` to `{}`: it is declared without `?`, so it may not hold `void`.",
                                reference_text_of(&assign.name)
                            ),
                        );
                    } else if twice_err {
                        checker.record_err(
                            class_id,
                            phase,
                            here,
                            format!(
                                "Cannot assign {side} variable `{}` twice.",
                                reference_text_of(&assign.name)
                            ),
                        );
                    }
                }
            }
            Frame::CtorSuperAfterArgs { class_idx, here } => {
                let cls = &mut checker.active_classes[class_idx];
                if !cls.assign_state.done {
                    let super_idx = cls.node.instance_vars.len();
                    let twice = cls.assign_state.maybe.contains(super_idx);
                    let class_id = cls.class_id;
                    cls.assign_state.assigned.insert(super_idx);
                    cls.assign_state.maybe.insert(super_idx);
                    if twice {
                        checker.record_err(
                            class_id,
                            PHASE_INSTANCE_CTOR,
                            here,
                            "Cannot call `super(...)` twice.",
                        );
                    }
                }
            }
            Frame::CtorThrowDone { class_idx } => {
                checker.active_classes[class_idx].assign_state.done = true;
            }
            Frame::CtorIfAfterTest {
                class_idx,
                then_branch,
                else_branch,
                here,
            } => {
                let before_if = checker.active_classes[class_idx].assign_state.clone();
                stack.push(Frame::CtorIfAfterThen {
                    class_idx,
                    before_if,
                    else_branch,
                    here,
                });
                stack.push(Frame::CtorExpr {
                    class_idx,
                    node: then_branch,
                    outer_span: here,
                });
            }
            Frame::CtorIfAfterThen {
                class_idx,
                before_if,
                else_branch,
                here,
            } => {
                let then_state = std::mem::replace(
                    &mut checker.active_classes[class_idx].assign_state,
                    before_if,
                );
                if let Some(eb) = else_branch {
                    stack.push(Frame::CtorIfMerge {
                        class_idx,
                        then_state,
                    });
                    stack.push(Frame::CtorExpr {
                        class_idx,
                        node: eb,
                        outer_span: here,
                    });
                } else {
                    merge_if_states(
                        then_state,
                        &mut checker.active_classes[class_idx].assign_state,
                    );
                }
            }
            Frame::CtorIfMerge {
                class_idx,
                then_state,
            } => {
                merge_if_states(
                    then_state,
                    &mut checker.active_classes[class_idx].assign_state,
                );
            }
            Frame::CtorBlockStep {
                class_idx,
                statements,
                mut idx,
                result,
                block_here,
            } => {
                if idx < statements.len() {
                    let is_done = checker.active_classes[class_idx].assign_state.done;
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
                            // Declare all header names in scope before checking
                            // any guard, initializer, fn, or class body.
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
                                    if !is_done {
                                        let cls = &checker.active_classes[class_idx];
                                        let is_static = cls.part.is_static();
                                        let collide = if is_static {
                                            cls.svar_indices
                                                .get(n)
                                                .map(|&vi| &cls.node.static_vars[vi])
                                        } else {
                                            cls.ivar_indices
                                                .get(n)
                                                .map(|&vi| &cls.node.instance_vars[vi])
                                        };
                                        if let Some(v) = collide {
                                            let class_id = cls.class_id;
                                            let phase = cls.ctor_phase();
                                            let msg = if is_static {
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
                                            checker.record_err(
                                                class_id,
                                                phase,
                                                span_or(dspan, block_here),
                                                msg,
                                            );
                                        }
                                    }
                                    checker.scope.push(n.clone(), ScopeBinding::Local);
                                }
                            }
                            if idx < statements.len() || result.is_some() {
                                stack.push(Frame::CtorBlockStep {
                                    class_idx,
                                    statements,
                                    idx,
                                    result,
                                    block_here,
                                });
                            }
                            for s in statements[start..idx].iter().rev() {
                                stack.push(Frame::Stmt(s, block_here));
                            }
                        }
                        Statement::Assign(a) => {
                            let next_idx = idx + 1;
                            if next_idx < statements.len() || result.is_some() {
                                stack.push(Frame::CtorBlockStep {
                                    class_idx,
                                    statements,
                                    idx: next_idx,
                                    result,
                                    block_here,
                                });
                            }
                            push_ctor_assign(a, class_idx, block_here, &mut checker, &mut stack);
                        }
                        Statement::Expr(e) => {
                            let next_idx = idx + 1;
                            if next_idx < statements.len() || result.is_some() {
                                stack.push(Frame::CtorBlockStep {
                                    class_idx,
                                    statements,
                                    idx: next_idx,
                                    result,
                                    block_here,
                                });
                            }
                            if is_done {
                                stack.push(Frame::Expr(e, block_here));
                            } else {
                                stack.push(Frame::CtorExpr {
                                    class_idx,
                                    node: e,
                                    outer_span: block_here,
                                });
                            }
                        }
                    }
                } else if let Some(res) = result {
                    let is_done = checker.active_classes[class_idx].assign_state.done;
                    if !is_done && matches!(res.expr.as_ref(), Expr::Block { .. }) {
                        stack.push(Frame::CtorExpr {
                            class_idx,
                            node: &res.expr,
                            outer_span: block_here,
                        });
                    } else {
                        stack.push(Frame::Expr(&res.expr, block_here));
                    }
                }
            }
            Frame::CtorExpr {
                class_idx,
                node,
                outer_span,
            } => {
                let is_done = checker.active_classes[class_idx].assign_state.done;
                let here = span_or(node.span(), outer_span);
                if is_done {
                    stack.push(Frame::Expr(node, outer_span));
                    continue;
                }
                match node {
                    Expr::Block {
                        breaker,
                        statements,
                        result,
                        ..
                    } => {
                        if breaker.is_some() {
                            stack.push(Frame::Expr(node, outer_span));
                            continue;
                        }
                        let mark = checker.scope.mark();
                        stack.push(Frame::RestoreScope(mark));
                        stack.push(Frame::CtorBlockStep {
                            class_idx,
                            statements,
                            idx: 0,
                            result: result.as_ref(),
                            block_here: here,
                        });
                    }
                    Expr::SuperConstruct { args, .. }
                        if checker.active_classes[class_idx].part == ClassPart::InstanceCtor =>
                    {
                        stack.push(Frame::CtorSuperAfterArgs { class_idx, here });
                        push_call_args_children(args, &mut stack, |e| Frame::Expr(e, here));
                    }
                    Expr::If {
                        test,
                        then_branch,
                        else_branch,
                        ..
                    } => {
                        stack.push(Frame::CtorIfAfterTest {
                            class_idx,
                            then_branch,
                            else_branch: else_branch.as_deref(),
                            here,
                        });
                        stack.push(Frame::Expr(test, here));
                    }
                    Expr::Throw(_) => {
                        stack.push(Frame::CtorThrowDone { class_idx });
                        stack.push(Frame::Expr(node, outer_span));
                    }
                    _ => {
                        stack.push(Frame::Expr(node, outer_span));
                    }
                }
            }

            // ---------------------------------------------------------------
            // General expression / statement / fn walk (non-ctor-flow)
            // ---------------------------------------------------------------
            Frame::FnDef(f, where_span) => {
                let fspan = span_or(&f.span, where_span);
                let mark = checker.scope.mark();
                stack.push(Frame::RestoreScope(mark));
                stack.push(Frame::Expr(&f.body, fspan));
                for p in &f.params {
                    if let Some(ref n) = p.name {
                        stack.push(Frame::ShadowLocal(n.clone()));
                    }
                }
                if f.binds_own_name {
                    let own = f
                        .name
                        .clone()
                        .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
                    stack.push(Frame::ShadowLocal(own));
                }
                // Guards resolve in the enclosing scope (before ShadowLocal pushes).
                if let Some(ref rg) = f.result_guard
                    && let Some(g) = guard_ref_of(rg)
                {
                    stack.push(Frame::Guard(g, fspan));
                }
                for p in f.params.iter().rev() {
                    if let Some(ref g) = p.guard {
                        stack.push(Frame::Guard(g, span_or(&p.span, fspan)));
                    }
                }
            }
            Frame::Stmt(stmt, where_span) => match stmt {
                Statement::Const(c) => {
                    let cspan = span_or(&c.span, where_span);
                    stack.push(Frame::Expr(&c.value, cspan));
                    if let Some(ref g) = c.guard {
                        stack.push(Frame::Guard(g, cspan));
                    }
                }
                Statement::Let(l) => {
                    let lspan = span_or(&l.span, where_span);
                    if let Some(ref v) = l.value {
                        stack.push(Frame::Expr(v, lspan));
                    }
                    if let Some(ref g) = l.guard {
                        stack.push(Frame::Guard(g, lspan));
                    }
                }
                Statement::Assign(a) => {
                    let aspan = span_or(&a.span, where_span);
                    checker.on_assign(a, where_span, None);
                    stack.push(Frame::Expr(&a.value, aspan));
                }
                Statement::Fn(f) => stack.push(Frame::FnDef(f, where_span)),
                Statement::Class(c) => stack.push(Frame::StartClass {
                    cls: c,
                    where_span,
                    member_of: None,
                }),
                Statement::Expr(e) => stack.push(Frame::Expr(e, where_span)),
            },
            Frame::Expr(expr, where_span) => {
                let here = span_or(expr.span(), where_span);
                match expr {
                    Expr::Literal { .. } | Expr::Void { .. } | Expr::Super { .. } => {}
                    Expr::Var { name, span } => {
                        checker.on_var(name, span_or(span, here));
                    }
                    Expr::SuperConstruct { args, span, .. } => {
                        checker.on_super_construct(span_or(span, here), false);
                        push_call_args_children(args, &mut stack, |e| Frame::Expr(e, here));
                    }
                    Expr::StaticRef { target, name, span } => {
                        checker.on_static_ref(target, name, span_or(span, here));
                        // Do not visit bare `Var("class")` target (claimed by StaticRef).
                        if !matches!(target.as_ref(), Expr::Var { name: n, .. } if n.as_str() == Some("class"))
                        {
                            stack.push(Frame::Expr(target, here));
                        }
                    }
                    Expr::Get {
                        target, name, span, ..
                    } if matches!(target.as_ref(), Expr::Var { name: n, .. } if n.as_str() == Some("class")) =>
                    {
                        checker.on_class_side_call(target, Some(name), span_or(span, here));
                    }
                    Expr::MethodCall {
                        target,
                        name,
                        args,
                        span,
                        ..
                    } if matches!(target.as_ref(), Expr::Var { name: n, .. } if n.as_str() == Some("class")) =>
                    {
                        checker.on_class_side_call(target, Some(name), span_or(span, here));
                        push_call_args_children(args, &mut stack, |e| Frame::Expr(e, here));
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
                        checker.on_class_side_call(target, shown_member, span_or(span, here));
                        stack.push(Frame::Expr(message, here));
                    }
                    Expr::Block {
                        breaker,
                        statements,
                        result,
                        ..
                    } => {
                        let mark = checker.scope.mark();
                        stack.push(Frame::RestoreScope(mark));
                        if let Some(res) = result {
                            stack.push(Frame::Expr(&res.expr, here));
                        }
                        push_block_chunks(
                            statements,
                            here,
                            &mut stack,
                            Frame::Stmt,
                            Frame::ShadowLocal,
                        );
                        if let Some(b) = breaker {
                            stack.push(Frame::ShadowLocal(b.clone()));
                        }
                    }
                    Expr::Try(t) => {
                        if let Some(ref fin) = t.finally_block {
                            stack.push(Frame::Expr(fin, here));
                        }
                        if let Some(ref h) = t.handler {
                            let mark = checker.scope.mark();
                            stack.push(Frame::RestoreScope(mark));
                            stack.push(Frame::Expr(h, here));
                            if let Some(ref cb) = t.catch_binding {
                                stack.push(Frame::ShadowLocal(cb.name.clone()));
                            }
                        }
                        stack.push(Frame::Expr(&t.body, here));
                    }
                    Expr::Fn(f) => stack.push(Frame::FnDef(f, here)),
                    Expr::Class(c) => stack.push(Frame::StartClass {
                        cls: c,
                        where_span: here,
                        member_of: None,
                    }),
                    other => push_expr_children(other, &mut stack, |e| Frame::Expr(e, here)),
                }
            }
        }
    }

    /// Pushes flow-level assignment statement `a` for constructor of `class_idx`.
    fn push_ctor_assign<'a>(
        a: &'a AssignStmt,
        class_idx: usize,
        outer_span: &'a Span,
        checker: &mut Checker<'a>,
        stack: &mut Vec<Frame<'a>>,
    ) {
        let here = span_or(&a.span, outer_span);
        // Always run Phase 1/2 (sides / no_ivar_assign) and outer ctor checks.
        checker.on_assign(a, outer_span, Some(class_idx));

        let cls = &checker.active_classes[class_idx];
        if cls.assign_state.done {
            stack.push(Frame::Expr(&a.value, here));
            return;
        }

        // Check whether `a.name` resolves to an unshadowed ctor variable of `class_idx`.
        let matched = match checker.scope.top(&a.name) {
            Some(ScopeBinding::ClassMember {
                class_idx: owner_idx,
                kind,
            }) if owner_idx == class_idx => match (cls.part.is_static(), kind) {
                (false, MemberKind::InstanceVar { idx }) => {
                    Some((idx, &cls.node.instance_vars[idx]))
                }
                (true, MemberKind::StaticVar { idx }) => Some((idx, &cls.node.static_vars[idx])),
                _ => None,
            },
            _ => None,
        };

        let Some((var_idx, ivar)) = matched else {
            stack.push(Frame::Expr(&a.value, here));
            return;
        };

        let class_id = cls.class_id;
        let phase = cls.ctor_phase();
        let is_static = cls.part.is_static();

        if ivar.member_class {
            let word = if is_static {
                "static member class"
            } else {
                "member class"
            };
            let Expr::Class(ref mcls) = a.value else {
                checker.record_err(
                    class_id,
                    phase,
                    here,
                    format!(
                        "Cannot assign {word} `{}` anything but a class.",
                        reference_text_of(&a.name)
                    ),
                );
                stack.push(Frame::Expr(&a.value, here));
                return;
            };
            if a.optional_span.is_some() {
                checker.record_err(
                    class_id,
                    phase,
                    here,
                    format!(
                        "Cannot assign {word} `{}` anything but a class.",
                        reference_text_of(&a.name)
                    ),
                );
            } else if cls.assign_state.maybe.contains(var_idx) {
                checker.record_err(
                    class_id,
                    phase,
                    here,
                    format!("Cannot make {word} `{}` twice.", reference_text_of(&a.name)),
                );
            }
            checker.active_classes[class_idx].making_var_idx = Some(var_idx);
            stack.push(Frame::StartClass {
                cls: mcls,
                where_span: here,
                member_of: Some((class_idx, var_idx)),
            });
            return;
        }

        // Compound assignment (`x += expr`) reads `x` first.
        if a.op.is_some() && !cls.assign_state.assigned.contains(var_idx) {
            let side = cls.side_str();
            checker.record_err(
                class_id,
                phase,
                span_or(&a.name_span, here),
                format!(
                    "Cannot use {side} variable `{}` before it is assigned.",
                    reference_text_of(&a.name)
                ),
            );
        }

        stack.push(Frame::CtorAssignAfterRhs {
            class_idx,
            assign: a,
            var_idx,
            here,
        });
        stack.push(Frame::Expr(&a.value, here));
    }

    fn push_block_chunks<'a, F>(
        statements: &'a [Statement],
        here: &'a Span,
        stack: &mut Vec<F>,
        make_stmt: impl Fn(&'a Statement, &'a Span) -> F,
        make_shadow: impl Fn(Wtf8String) -> F,
    ) {
        let mut chunks: Vec<(usize, usize, bool)> = Vec::new();
        let mut i = 0usize;
        while i < statements.len() {
            if matches!(
                statements[i],
                Statement::Const(_) | Statement::Let(_) | Statement::Fn(_) | Statement::Class(_)
            ) {
                let start = i;
                while i < statements.len()
                    && matches!(statements[i], Statement::Const(_) | Statement::Let(_))
                {
                    i += 1;
                }
                while i < statements.len()
                    && matches!(statements[i], Statement::Fn(_) | Statement::Class(_))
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
                stack.push(make_stmt(s, here));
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
                        stack.push(make_shadow(n.clone()));
                    }
                }
            }
        }
    }

    if let Some((_, err)) = checker.errors.into_iter().flatten().next() {
        return Err(err);
    }
    Ok(())
}
