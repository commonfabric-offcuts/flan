//! Static checks for `class` definitions over canonical [`flan_ast::core_ast`]
//! trees, mirroring JS `ClassChecks.js` and `ClassRefs.js`.
//!
//! Runs in a single iterative top-down pass with an undo-log scope table so
//! both check time and stack usage stay linear in class nesting depth and
//! member count. Per-class errors are keyed by pre-order class index and check
//! phase so diagnostics match JS `ClassChecks.firstOf` order exactly.

use std::collections::{HashMap, HashSet};

use flan_ast::core_ast::{
    CoreArgKind, CoreBlock, CoreBlockDef, CoreBlockStmt, CoreCall, CoreClass, CoreClassVar,
    CoreExpr, CoreFunction, CoreNode, CoreProgram, CoreVarRef, CoreVarSet,
};
use flan_ast::{CLASS_NAME, THIS_NAME, shown_name_of};
use flan_data_model::Value;
use flan_util::{
    FlanStringAtom, Span, content_of_string, lone_name_text_of_atom, name_text_of_atom,
};

use crate::check::{CoreCheckProblem, NodePtr, push_core_expr_children};
use crate::completion::Completion;
use crate::parser::{reference_text_of, variable_text_of};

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

/// Phase ranks matching JS `ClassChecks` order within a single class.
const PHASE_DECLS: u8 = 0;
const PHASE_SIDES: u8 = 1;
const PHASE_NO_IVAR_ASSIGN: u8 = 2;
const PHASE_MEMBER_GUARDS: u8 = 3;
const PHASE_INSTANCE_CTOR: u8 = 4;
const PHASE_STATIC_CTOR: u8 = 5;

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

fn class_operator_arity(name: &str) -> Option<Option<(usize, usize)>> {
    match name {
        "op as from" => Some(Some((1, 1))),
        _ => None,
    }
}

fn var_word_of(v: &CoreClassVar, with_article: bool) -> &'static str {
    match (v.member_class, with_article) {
        (true, true) => "a member class",
        (true, false) => "member class",
        (false, true) => "an instance variable",
        (false, false) => "instance variable",
    }
}

fn opt_span_or<'a>(primary: Option<&'a Span>, fallback: Option<&'a Span>) -> Option<&'a Span> {
    primary
        .filter(|s| s.start.is_some() || s.path.is_some() || s.length.is_some())
        .or(fallback)
}

fn cross_use_msg(is_static: bool, word: &str, name: &FlanStringAtom) -> String {
    let side = if is_static {
        "in the class's static code."
    } else {
        "outside the class's static code."
    };
    format!("Cannot use {word} `{}` {side}", variable_text_of(name))
}

fn static_ref_text(target: &CoreExpr, name: &FlanStringAtom) -> String {
    let shown = match target {
        CoreExpr::VarRef(v) => reference_text_of(&v.name),
        _ => "...".to_string(),
    };
    format!("{shown}.{}", name_text_of_atom(name))
}

/// The name of the method which a call calls, given its message, if the program fixes it
/// (`Call.name`): that of a `Message` node, or a literal one from which a message is made as the
/// program runs. A message which is a literal isn't looked into: it's an expression like any other,
/// whose value isn't known before the program runs.
pub(crate) fn call_method_name_of(message: &CoreExpr) -> Option<&FlanStringAtom> {
    match message {
        CoreExpr::Message(m) => Some(&m.name),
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
            if let CoreExpr::Message(m) = c.message.as_ref()
                && let CoreExpr::Literal(lit) = &m.args[0]
                && let Value::Symbol(sym) = &lit.value
            {
                Some(sym.as_atom())
            } else {
                None
            }
        }
        _ => None,
    }
}

/// Compact bitset for tracking instance/static variables (bits `0..var_count`)
/// and `super(...)` (bit `var_count`) during constructor definite-assignment
/// analysis.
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

/// What a constructor (or static constructor) has assigned at a point in it.
#[derive(Clone)]
struct AssignState {
    /// What's assigned on every path to the point.
    assigned: VarBits,
    /// What's assigned on some path to it.
    maybe: VarBits,
    /// Whether no path reaches it, as each has ended (by a `throw` or a `return`) or never does.
    done: bool,
}

impl AssignState {
    fn new(bit_count: usize) -> Self {
        Self {
            assigned: VarBits::new(bit_count),
            maybe: VarBits::new(bit_count),
            done: false,
        }
    }

    /// Sets this to the state at the point where the path which has this state and the one which
    /// has `other` join. Either may be `done`.
    fn merge(&mut self, other: Self) {
        if self.done {
            *self = other;
        } else if !other.done {
            self.assigned.intersect_with(&other.assigned);
            self.maybe.union_with(&other.maybe);
        }
    }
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
    /// `class`, of the innermost active class.
    ClassWord,
    /// The breaker which the `return`s of a constructor or static constructor call.
    ReturnBreaker {
        class_idx: usize,
    },
    ClassOwnName {
        class_idx: usize,
    },
    ClassMember {
        class_idx: usize,
        kind: MemberKind,
    },
}

/// Undo-log lexical scope table mapping each name to its stack of enclosing
/// bindings in O(1) push, lookup, and pop.
struct ScopeMap {
    stacks: HashMap<FlanStringAtom, Vec<ScopeBinding>>,
    undo: Vec<FlanStringAtom>,
}

impl ScopeMap {
    fn new() -> Self {
        Self {
            stacks: HashMap::new(),
            undo: Vec::new(),
        }
    }

    #[inline]
    fn mark(&self) -> usize {
        self.undo.len()
    }

    #[inline]
    fn push(&mut self, name: FlanStringAtom, binding: ScopeBinding) {
        self.stacks.entry(name.clone()).or_default().push(binding);
        self.undo.push(name);
    }

    fn restore(&mut self, mark: usize) {
        while self.undo.len() > mark {
            let name = self.undo.pop().expect("undo length > mark");
            if let Some(stack) = self.stacks.get_mut(&name) {
                stack.pop();
                if stack.is_empty() {
                    self.stacks.remove(&name);
                }
            }
        }
    }

    #[inline]
    fn top(&self, name: &FlanStringAtom) -> Option<ScopeBinding> {
        self.stacks.get(name).and_then(|s| s.last().copied())
    }

    #[inline]
    fn stack_of(&self, name: &FlanStringAtom) -> Option<&[ScopeBinding]> {
        self.stacks.get(name).map(Vec::as_slice)
    }
}

struct ActiveClass<'a> {
    class_id: usize,
    node: &'a CoreClass,
    ivar_indices: HashMap<&'a FlanStringAtom, usize>,
    svar_indices: HashMap<&'a FlanStringAtom, usize>,
    static_func_names: HashSet<&'a FlanStringAtom>,
    static_getter_names: HashSet<FlanStringAtom>,
    part: ClassPart,
    assign_state: AssignState,
    /// What the constructor's text so far assigns, whether or not on a path to the point.
    ever: VarBits,
    /// The block which the constructor's `return`s end, if it has one.
    return_block: Option<*const CoreBlock>,
    /// Within that block, the state which holds at all of the `return`s so far (with `done` if
    /// there are none).
    exits: Option<AssignState>,
    guarded: VarBits,
    making_var_idx: Option<usize>,
    member_of: Option<usize>,
    in_making_static_ctor: bool,
    /// Whether the walk is in a part of a member class of this one to which the
    /// checks of what this one's constructor has assigned do not apply: its own code which does not
    /// run while it is made; or a guard of one of its static variables or functions, which
    /// `check_member_class_guards_for_outer` checks.
    is_exempting: bool,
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
    fn ctor_vars(&self) -> &'a [CoreClassVar] {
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
    built_in_classes: &'a [&'a str],
    completion: Completion<'a>,
    class_name: FlanStringAtom,
    return_breaker: FlanStringAtom,
    scope: ScopeMap,
    active_classes: Vec<ActiveClass<'a>>,
    /// The problems of each class, by its number, each with its phase.
    errors: Vec<Vec<(u8, CoreCheckProblem)>>,
    /// The span of each class, by its number.
    class_spans: Vec<Option<Span>>,
    unclaimed_static_ref_err: Option<CoreCheckProblem>,
}

impl<'a> Checker<'a> {
    fn new(built_in_classes: &'a [&'a str], completion: Completion<'a>) -> Self {
        Self {
            built_in_classes,
            completion,
            class_name: FlanStringAtom::from(CLASS_NAME),
            return_breaker: FlanStringAtom::from("break return"),
            scope: ScopeMap::new(),
            active_classes: Vec::new(),
            errors: Vec::new(),
            class_spans: Vec::new(),
            unclaimed_static_ref_err: None,
        }
    }

    #[inline]
    fn record_err(
        &mut self,
        class_id: usize,
        phase: u8,
        span: Option<&Span>,
        target: NodePtr,
        msg: impl Into<String>,
    ) {
        self.record_err_ex(class_id, phase, span, target, msg, false);
    }

    #[inline]
    fn record_err_ex(
        &mut self,
        class_id: usize,
        phase: u8,
        span: Option<&Span>,
        target: NodePtr,
        msg: impl Into<String>,
        is_of_name: bool,
    ) {
        let errors = &mut self.errors[class_id];
        // What a constructor assigns is followed from its start. So what comes after the first rule
        // which it breaks depends on what it was meant to do there.
        if phase >= PHASE_INSTANCE_CTOR && errors.iter().any(|(p, _)| *p == phase) {
            return;
        }
        errors.push((
            phase,
            CoreCheckProblem {
                message: msg.into(),
                span: span.cloned(),
                is_of_name,
                name_index: 0,
                target: Some(target),
            },
        ));
    }

    fn check_class_local_decls(
        &mut self,
        class_id: usize,
        node: &'a CoreClass,
        ivar_indices: &HashMap<&'a FlanStringAtom, usize>,
        svar_indices: &HashMap<&'a FlanStringAtom, usize>,
    ) {
        let span = node.span.as_ref();
        let is_built_in = node
            .name
            .as_ref()
            .and_then(FlanStringAtom::as_ascii)
            .is_some_and(|n| self.built_in_classes.contains(&n));

        // Phase 0.1: Instance method names & getter/operator signatures.
        let mut method_names: HashSet<&FlanStringAtom> =
            HashSet::with_capacity(node.instance_methods.len());
        for m in &node.instance_methods {
            let name = m.name.as_ref().expect("method has name");
            let mspan = opt_span_or(m.span.as_ref(), span);
            let mptr = NodePtr::Function(m);
            if !method_names.insert(name) {
                self.record_err(
                    class_id,
                    PHASE_DECLS,
                    mspan,
                    mptr,
                    format!(
                        "Cannot define method `{}` twice.",
                        lone_name_text_of_atom(name)
                    ),
                );
                continue;
            }
            if let Some(&idx) = ivar_indices.get(name) {
                let v = &node.instance_vars[idx];
                self.record_err(
                    class_id,
                    PHASE_DECLS,
                    mspan,
                    mptr,
                    format!(
                        "Cannot name method `{}` like {}.",
                        lone_name_text_of_atom(name),
                        var_word_of(v, true)
                    ),
                );
                continue;
            }
            if !is_built_in
                && let Some(s) = name.as_ascii()
                && OBJECT_METHOD_NAMES.contains(&s)
            {
                self.record_err(
                    class_id,
                    PHASE_DECLS,
                    mspan,
                    mptr,
                    format!(
                        "Cannot define method `{}`: every object has a method of that name.",
                        lone_name_text_of_atom(name)
                    ),
                );
                continue;
            }
            if !is_built_in && let Some(msg) = method_kind_problem(m, false) {
                self.record_err(class_id, PHASE_DECLS, mspan, mptr, msg);
            }
        }

        // Phase 0.2: Helper function names vs instance variables / member classes.
        for f in &node.instance_funcs {
            let name = f.name.as_ref().expect("helper has name");
            if let Some(&idx) = ivar_indices.get(name) {
                let v = &node.instance_vars[idx];
                self.record_err(
                    class_id,
                    PHASE_DECLS,
                    opt_span_or(f.span.as_ref(), span),
                    NodePtr::Function(f),
                    format!(
                        "Cannot name helper function `{}` like {}.",
                        variable_text_of(name),
                        var_word_of(v, true)
                    ),
                );
            }
        }

        // Phase 0.3: Static method names & getter/operator signatures.
        if node.has_statics() {
            let static_funcs: HashSet<&FlanStringAtom> = node
                .static_funcs
                .iter()
                .filter_map(|f| f.name.as_ref())
                .collect();
            let mut smethod_names: HashSet<&FlanStringAtom> =
                HashSet::with_capacity(node.static_methods.len());
            for m in &node.static_methods {
                let name = m.name.as_ref().expect("static method has name");
                let mspan = opt_span_or(m.span.as_ref(), span);
                let mptr = NodePtr::Function(m);
                if !smethod_names.insert(name) {
                    self.record_err(
                        class_id,
                        PHASE_DECLS,
                        mspan,
                        mptr,
                        format!(
                            "Cannot define static method `{}` twice.",
                            lone_name_text_of_atom(name)
                        ),
                    );
                    continue;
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
                        mptr,
                        format!(
                            "Cannot name static method `{}` like {what}.",
                            lone_name_text_of_atom(name)
                        ),
                    );
                    continue;
                }
                if static_funcs.contains(name) {
                    self.record_err(
                        class_id,
                        PHASE_DECLS,
                        mspan,
                        mptr,
                        format!(
                            "Cannot name static method `{}` like a static helper function.",
                            lone_name_text_of_atom(name)
                        ),
                    );
                    continue;
                }
                if let Some(s) = name.as_ascii()
                    && CLASS_METHOD_NAMES.contains(&s)
                {
                    self.record_err(
                        class_id,
                        PHASE_DECLS,
                        mspan,
                        mptr,
                        format!(
                            "Cannot define static method `{}`: every class has a method of that name.",
                            lone_name_text_of_atom(name)
                        ),
                    );
                    continue;
                }
                if let Some(msg) = method_kind_problem(m, true) {
                    self.record_err(class_id, PHASE_DECLS, mspan, mptr, msg);
                }
            }
        }

        // Phase 3: Reject instance members in instance method/helper guards, and
        // static helpers in static method/helper guards.
        let ihelpers: HashSet<&FlanStringAtom> = node
            .instance_funcs
            .iter()
            .filter_map(|f| f.name.as_ref())
            .collect();
        for (list, owner) in [
            (&node.instance_methods, "a method's"),
            (&node.instance_funcs, "a helper function's"),
        ] {
            for fn_def in list {
                let fn_span = opt_span_or(fn_def.span.as_ref(), span);
                for p in &fn_def.args {
                    if let Some(ref g) = p.guard {
                        let gspan =
                            opt_span_or(g.span.as_ref(), opt_span_or(p.span.as_ref(), fn_span));
                        if let Some(msg) =
                            instance_member_in_guard_msg(g, node, ivar_indices, &ihelpers, owner)
                        {
                            self.record_err(
                                class_id,
                                PHASE_MEMBER_GUARDS,
                                gspan,
                                NodePtr::VarRef(g),
                                msg,
                            );
                        }
                    }
                }
                if let Some(g) = fn_def.result_guard_ref() {
                    let rg_span = fn_def.result_guard.as_ref().and_then(|rg| rg.span());
                    let gspan = opt_span_or(g.span.as_ref(), opt_span_or(rg_span, fn_span));
                    if let Some(msg) =
                        instance_member_in_guard_msg(g, node, ivar_indices, &ihelpers, owner)
                    {
                        self.record_err(
                            class_id,
                            PHASE_MEMBER_GUARDS,
                            gspan,
                            NodePtr::VarRef(g),
                            msg,
                        );
                    }
                }
            }
        }

        if !node.static_funcs.is_empty() {
            let sfuncs: HashSet<&FlanStringAtom> = node
                .static_funcs
                .iter()
                .filter_map(|f| f.name.as_ref())
                .collect();
            for (list, owner) in [
                (&node.static_methods, "a static method's"),
                (&node.static_funcs, "a static helper function's"),
            ] {
                for fn_def in list {
                    let fn_span = opt_span_or(fn_def.span.as_ref(), span);
                    for p in &fn_def.args {
                        if let Some(ref g) = p.guard
                            && sfuncs.contains(&g.name)
                        {
                            let gspan =
                                opt_span_or(g.span.as_ref(), opt_span_or(p.span.as_ref(), fn_span));
                            self.record_err(
                                class_id,
                                PHASE_MEMBER_GUARDS,
                                gspan,
                                NodePtr::VarRef(g),
                                format!(
                                    "Cannot use static helper function `{}` in {owner} guard.",
                                    variable_text_of(&g.name)
                                ),
                            );
                        }
                    }
                    if let Some(g) = fn_def.result_guard_ref()
                        && sfuncs.contains(&g.name)
                    {
                        let rg_span = fn_def.result_guard.as_ref().and_then(|rg| rg.span());
                        let gspan = opt_span_or(g.span.as_ref(), opt_span_or(rg_span, fn_span));
                        self.record_err(
                            class_id,
                            PHASE_MEMBER_GUARDS,
                            gspan,
                            NodePtr::VarRef(g),
                            format!(
                                "Cannot use static helper function `{}` in {owner} guard.",
                                variable_text_of(&g.name)
                            ),
                        );
                    }
                }
            }
        }
    }

    fn check_own_var_guards(&mut self, class_idx: usize, is_static: bool) {
        let cls = &self.active_classes[class_idx];
        let class_id = cls.class_id;
        let node = cls.node;
        let span = node.span.as_ref();
        let vars = if is_static {
            &node.static_vars
        } else {
            &node.instance_vars
        };
        let side = if is_static { "static" } else { "instance" };

        let mut found: Vec<(Option<Span>, NodePtr, String)> = Vec::new();
        for v in vars {
            if let Some(ref g) = v.guard {
                let gspan = opt_span_or(g.span.as_ref(), opt_span_or(v.span.as_ref(), span));
                let gptr = NodePtr::VarRef(g);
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
                        found.push((
                            gspan.cloned(),
                            gptr,
                            cross_use_msg(is_static, word, &g.name),
                        ));
                        continue;
                    }
                }
                if g.name == v.name {
                    found.push((
                        gspan.cloned(),
                        gptr,
                        format!(
                            "Cannot use {side} variable `{}` before it is assigned.",
                            variable_text_of(&v.name)
                        ),
                    ));
                    continue;
                }
                if g.name == self.class_name && self.is_class_word_visible() {
                    found.push((
                        gspan.cloned(),
                        gptr,
                        "Cannot use `class` except to begin a class or `class.<name>`.".to_string(),
                    ));
                }
            }
        }
        for (err_span, target, msg) in found {
            self.record_err(class_id, PHASE_SIDES, err_span.as_ref(), target, msg);
        }
    }

    /// Whether `class` is the innermost active class here, and not a variable
    /// which a program has declared under its name.
    fn is_class_word_visible(&self) -> bool {
        matches!(
            self.scope.top(&self.class_name),
            Some(ScopeBinding::ClassWord)
        )
    }

    /// Whether an expression is the `class` of the innermost active class.
    fn is_class_word(&self, expr: &CoreExpr) -> bool {
        matches!(expr, CoreExpr::VarRef(v) if v.name == self.class_name)
            && self.is_class_word_visible()
    }

    fn check_guard_ref(
        &mut self,
        g: &CoreVarRef,
        gspan: Option<&Span>,
        only_ctor_for: Option<usize>,
    ) {
        let target = NodePtr::VarRef(g);
        if let Some(class_idx) = only_ctor_for {
            self.check_var_ctor_use(&g.name, gspan, target, class_idx);
            return;
        }
        self.on_var(&g.name, gspan, target);
    }

    fn on_var(&mut self, name: &FlanStringAtom, span: Option<&Span>, target: NodePtr) {
        if self.active_classes.is_empty() {
            return;
        }

        let Some(top) = self.scope.top(name) else {
            return;
        };

        match top {
            ScopeBinding::Local => {}
            ScopeBinding::ReturnBreaker { class_idx } => {
                self.on_return_value(class_idx, span, target);
            }
            ScopeBinding::ClassWord => {
                let class_id = self
                    .active_classes
                    .last()
                    .expect("non-empty active_classes")
                    .class_id;
                self.record_err(
                    class_id,
                    PHASE_SIDES,
                    span,
                    target,
                    "Cannot use `class` except to begin a class or `class.<name>`.",
                );
            }
            ScopeBinding::ClassOwnName { class_idx } => {
                let cls = &self.active_classes[class_idx];
                if cls.in_making_static_ctor
                    && let Some(parent_idx) = cls.member_of
                    && !self.active_classes[parent_idx].is_exempting
                {
                    self.check_outer_ctor_below(name, span, target, class_idx);
                }
            }
            ScopeBinding::ClassMember { class_idx, kind } => {
                let cls = &self.active_classes[class_idx];
                let class_id = cls.class_id;
                let part = cls.part;
                let node = cls.node;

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
                    self.record_err(class_id, PHASE_SIDES, span, target, msg);
                }

                if !self.active_classes[class_idx].is_exempting
                    && part.is_ctor()
                    && !self.active_classes[class_idx].assign_state.done
                {
                    self.check_member_ctor_use(class_idx, kind, name, span, target);
                }

                let cls = &self.active_classes[class_idx];
                if cls.in_making_static_ctor
                    && let Some(parent_idx) = cls.member_of
                    && !self.active_classes[parent_idx].is_exempting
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
                                    target,
                                    format!(
                                        "Cannot use static helper function `{}` before every {side} variable is assigned.",
                                        variable_text_of(name)
                                    ),
                                );
                            }
                        }
                        // One of its own, if of the wrong side, as noted above.
                        MemberKind::InstanceVar { .. }
                        | MemberKind::InstanceHelper
                        | MemberKind::StaticVar { .. } => {}
                    }
                }
            }
        }
    }

    /// Notes a `return` with a value in a constructor, or a use of what it calls other than by one
    /// with none.
    fn on_return_value(&mut self, class_idx: usize, span: Option<&Span>, target: NodePtr) {
        let cls = &self.active_classes[class_idx];
        if cls.is_exempting || cls.assign_state.done {
            return;
        }
        let what = if cls.part.is_static() {
            "static block"
        } else {
            "constructor"
        };
        let (class_id, phase) = (cls.class_id, cls.ctor_phase());
        self.record_err(
            class_id,
            phase,
            span,
            target,
            format!("Cannot return a value from a {what}."),
        );
    }

    /// Whether a call is a `return` of a constructor, if so giving the class.
    fn returning_class_of(&self, call: &CoreCall) -> Option<usize> {
        match call.target.as_ref() {
            CoreExpr::VarRef(v) if v.name == self.return_breaker => match self.scope.top(&v.name) {
                Some(ScopeBinding::ReturnBreaker { class_idx }) => Some(class_idx),
                _ => None,
            },
            _ => None,
        }
    }

    /// Notes what's so at a `return` of a constructor, if an expression in it which assigns nothing
    /// has one.
    fn note_exits(&mut self, class_idx: usize, expr: &CoreExpr) {
        if self.active_classes[class_idx].exits.is_some()
            && self.completion.can_escape_to(expr, &self.return_breaker)
        {
            self.note_exit(class_idx);
        }
    }

    /// Notes what's so at a `return` of a constructor, as of now.
    fn note_exit(&mut self, class_idx: usize) {
        let cls = &mut self.active_classes[class_idx];
        if let Some(ref mut exits) = cls.exits {
            exits.merge(cls.assign_state.clone());
        }
    }

    /// Notes that a constructor assigns the variable with the given index, or calls `super(...)`.
    fn note_assigned(&mut self, class_idx: usize, idx: usize) {
        let cls = &mut self.active_classes[class_idx];
        cls.assign_state.assigned.insert(idx);
        cls.assign_state.maybe.insert(idx);
        cls.ever.insert(idx);
    }

    /// Begins the checks of a constructor or static constructor, and checks that it gives no value:
    /// that it's a block with no result, but for a result which is a block that has none in turn,
    /// holding more of the body. One of those may be the block which the body's `return`s end.
    fn start_ctor(&mut self, class_idx: usize, ctor: &CoreFunction, bit_count: usize) {
        let mut return_block: Option<*const CoreBlock> = None;
        let mut at = ctor.expr.as_ref();
        let mut here = opt_span_or(
            at.span(),
            opt_span_or(
                ctor.span.as_ref(),
                self.active_classes[class_idx].node.span.as_ref(),
            ),
        );
        let result = loop {
            let CoreExpr::Block(b) = at else {
                break Some(at);
            };
            if let Some(ref name) = b.breaker_name {
                if return_block.is_some() || *name != self.return_breaker {
                    break Some(at);
                }
                return_block = Some(b.as_ref());
            }
            match b.result {
                None => break None,
                Some(ref result) => {
                    at = result;
                    here = opt_span_or(at.span(), here);
                }
            }
        };

        let cls = &mut self.active_classes[class_idx];
        cls.assign_state = AssignState::new(bit_count);
        cls.ever = VarBits::new(bit_count);
        cls.return_block = return_block;
        cls.exits = None;
        cls.guarded = VarBits::new(cls.ctor_var_count());
        cls.making_var_idx = None;

        if let Some(result) = result {
            let what = if cls.part.is_static() {
                "static block"
            } else {
                "constructor"
            };
            let (class_id, phase) = (cls.class_id, cls.ctor_phase());
            self.record_err(
                class_id,
                phase,
                here,
                NodePtr::Expr(result),
                format!("Cannot use a `=>` statement in a {what}: it gives no value."),
            );
        }
    }

    fn check_outer_ctor_below(
        &mut self,
        name: &FlanStringAtom,
        span: Option<&Span>,
        target: NodePtr,
        skip_class_idx: usize,
    ) {
        let Some(parent_idx) = self.active_classes[skip_class_idx].member_of else {
            return;
        };
        let Some(stack) = self.scope.stack_of(name) else {
            return;
        };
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
            && !self.active_classes[class_idx].is_exempting
        {
            let parent = &self.active_classes[parent_idx];
            if parent.part.is_ctor() && !parent.assign_state.done {
                self.check_member_ctor_use(parent_idx, kind, name, span, target);
            }
        }
    }

    fn check_var_ctor_use(
        &mut self,
        name: &FlanStringAtom,
        span: Option<&Span>,
        target: NodePtr,
        class_idx: usize,
    ) {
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
            self.check_member_ctor_use(class_idx, kind, name, span, target);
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
            self.check_member_ctor_use(class_idx, kind, name, span, target);
        }
    }

    fn check_member_ctor_use(
        &mut self,
        class_idx: usize,
        kind: MemberKind,
        name: &FlanStringAtom,
        span: Option<&Span>,
        target: NodePtr,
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
                        target,
                        format!(
                            "Cannot use helper function `{}` before every {side} variable is assigned.",
                            variable_text_of(name)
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
                        target,
                        format!(
                            "Cannot use static helper function `{}` before every {side} variable is assigned.",
                            variable_text_of(name)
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
                            target,
                            format!(
                                "Cannot use member class `{}` before every {side} variable is assigned.",
                                variable_text_of(name)
                            ),
                        );
                    }
                } else if !cls.assign_state.assigned.contains(idx) {
                    self.record_err(
                        class_id,
                        phase,
                        span,
                        target,
                        format!(
                            "Cannot use {side} variable `{}` before it is assigned.",
                            variable_text_of(name)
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
                            target,
                            format!(
                                "Cannot use static member class `{}` before every {side} variable is assigned.",
                                variable_text_of(name)
                            ),
                        );
                    }
                } else if !cls.assign_state.assigned.contains(idx) {
                    self.record_err(
                        class_id,
                        phase,
                        span,
                        target,
                        format!(
                            "Cannot use {side} variable `{}` before it is assigned.",
                            variable_text_of(name)
                        ),
                    );
                }
            }
            _ => {}
        }
    }

    fn on_assign(
        &mut self,
        a: &CoreVarSet,
        where_span: Option<&Span>,
        flow_class_idx: Option<usize>,
    ) {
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
        let aspan = opt_span_or(a.span.as_ref(), where_span);
        let aptr = NodePtr::VarSet(a);

        // Whether it's in the own code of a member class, which the constructor has in
        // it but isn't the constructor's.
        let is_exempting = cls.is_exempting;

        // Phase 1 (`sides`): static var assigned outside static block.
        if let MemberKind::StaticVar { idx } = kind
            && (part != ClassPart::StaticCtor || is_exempting)
        {
            let v = &node.static_vars[idx];
            if !v.mutable {
                self.record_err(
                    class_id,
                    PHASE_SIDES,
                    aspan,
                    aptr,
                    format!(
                        "Cannot assign to static variable `{}` outside a static block.",
                        variable_text_of(&a.name)
                    ),
                );
            } else if !part.is_static() {
                let msg = cross_use_msg(false, "static variable", &a.name);
                self.record_err(class_id, PHASE_SIDES, aspan, aptr, msg);
            }
        }

        // Phase 2: instance var assigned outside constructor, or in static
        // code.
        if let MemberKind::InstanceVar { idx } = kind {
            let v = &node.instance_vars[idx];
            let is_ctors = part == ClassPart::InstanceCtor && !is_exempting;
            if !part.is_static() && !is_ctors && !v.mutable {
                let what = if v.member_class {
                    "member class"
                } else {
                    "instance variable"
                };
                self.record_err(
                    class_id,
                    PHASE_NO_IVAR_ASSIGN,
                    aspan,
                    aptr,
                    format!(
                        "Cannot assign to {what} `{}` outside the constructor.",
                        variable_text_of(&a.name)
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
                    aptr,
                    format!(
                        "Cannot use {what} `{}` in the class's static code.",
                        variable_text_of(&a.name)
                    ),
                );
            }
        }

        // Phase 4 / 5: assignment to ctor var in non-flow position.
        if flow_class_idx != Some(class_idx)
            && !self.active_classes[class_idx].is_exempting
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
                        aptr,
                        format!(
                            "Cannot assign {side} variable `{}` here: {where_allowed}",
                            variable_text_of(&a.name)
                        ),
                    );
                }
            }
        }
    }

    fn on_bare_super(&mut self, span: Option<&Span>, target: NodePtr) {
        let Some(cur) = self.active_classes.last() else {
            return;
        };
        let class_id = cur.class_id;
        self.record_err(
            class_id,
            PHASE_SIDES,
            span,
            target,
            "Cannot use `super` except as `super(...)` or `super.<name>`.",
        );
    }

    fn on_super_construct(&mut self, span: Option<&Span>, target: NodePtr, in_ctor_flow: bool) {
        let Some(cur) = self.active_classes.last() else {
            return;
        };
        let class_id = cur.class_id;
        let part = cur.part;
        if part != ClassPart::InstanceCtor {
            self.record_err(
                class_id,
                PHASE_SIDES,
                span,
                target,
                "Cannot call `super(...)` outside the constructor.",
            );
        } else if !in_ctor_flow && !cur.assign_state.done {
            self.record_err(
                class_id,
                PHASE_INSTANCE_CTOR,
                span,
                target,
                "Cannot call `super(...)` here: a constructor calls it only in a statement of its body, or of a block of an `if` there.",
            );
        }
    }

    fn on_static_ref(
        &mut self,
        target: &CoreExpr,
        name: &FlanStringAtom,
        span: Option<&Span>,
        node_ptr: NodePtr,
    ) {
        let resolved: Option<(usize, bool)> = if let CoreExpr::VarRef(v) = target {
            if v.name == self.class_name {
                (self.is_class_word_visible() && !self.active_classes.is_empty())
                    .then(|| (self.active_classes.len() - 1, true))
            } else if let Some(ScopeBinding::ClassOwnName { class_idx }) = self.scope.top(&v.name) {
                Some((class_idx, false))
            } else {
                None
            }
        } else {
            None
        };

        let Some((owner_idx, via_keyword)) = resolved else {
            if self.unclaimed_static_ref_err.is_none() {
                self.unclaimed_static_ref_err = Some(CoreCheckProblem {
                    message: format!(
                        "Cannot use `{}` outside its class's body.",
                        static_ref_text(target, name)
                    ),
                    span: span.cloned(),
                    is_of_name: false,
                    name_index: 0,
                    target: Some(node_ptr),
                });
            }
            return;
        };

        let owner = &self.active_classes[owner_idx];
        let class_id = owner.class_id;
        let part = owner.part;
        let has_svar = owner.svar_indices.contains_key(name);
        let has_sfunc = owner.static_func_names.contains(name);
        let getter_name = {
            let mut buf = flan_util::FlanStringAtomBuf::new();
            buf.push_str("get ");
            buf.push_string(name);
            buf.into_atom()
        };
        let has_getter = owner.static_getter_names.contains(&getter_name);
        let shown_name = shown_name_of(owner.node.name.as_ref());
        let unassigned_svar = !self.active_classes[owner_idx].is_exempting
            && part == ClassPart::StaticCtor
            && !owner.assign_state.done
            && owner
                .svar_indices
                .get(name)
                .is_some_and(|&idx| !owner.assign_state.assigned.contains(idx));

        if via_keyword && part.is_static() {
            self.record_err(
                class_id,
                PHASE_SIDES,
                span,
                node_ptr,
                format!(
                    "Cannot use `{}` in the class's static code.",
                    static_ref_text(target, name)
                ),
            );
        } else if !has_svar && !has_sfunc {
            self.record_err(
                class_id,
                PHASE_SIDES,
                span,
                node_ptr,
                format!(
                    "Cannot use `{}`: class `{}` has no static variable, static member class, or static helper function `{}`.",
                    static_ref_text(target, name),
                    content_of_string(&shown_name),
                    variable_text_of(name)
                ),
            );
        } else if has_getter {
            self.record_err(
                class_id,
                PHASE_SIDES,
                span,
                node_ptr,
                format!(
                    "Cannot use `{}` as the class's static state: the class has a getter of that name.",
                    static_ref_text(target, name)
                ),
            );
        }

        if unassigned_svar {
            self.record_err(
                class_id,
                PHASE_STATIC_CTOR,
                span,
                node_ptr,
                format!(
                    "Cannot use static variable `{}` before it is assigned.",
                    variable_text_of(name)
                ),
            );
        }
    }

    fn on_class_side_call(
        &mut self,
        target: &CoreExpr,
        shown_member: Option<&FlanStringAtom>,
        span: Option<&Span>,
        node_ptr: NodePtr,
    ) {
        let CoreExpr::VarRef(v) = target else {
            return;
        };
        if v.name != self.class_name {
            return;
        }
        let Some(cur) = self.active_classes.last() else {
            return;
        };
        if cur.part.is_static() && self.is_class_word_visible() {
            let class_id = cur.class_id;
            let shown = match shown_member {
                Some(m) => {
                    let stripped = m.strip_prefix("get ").unwrap_or_else(|| m.clone());
                    format!("class.{}", name_text_of_atom(&stripped))
                }
                None => "class(*...)".to_string(),
            };
            self.record_err(
                class_id,
                PHASE_SIDES,
                span,
                node_ptr,
                format!("Cannot use `{shown}` in the class's static code."),
            );
        }
    }

    fn check_member_class_guards_for_outer(
        &mut self,
        mcls: &'a CoreClass,
        parent_idx: usize,
        here: Option<&'a Span>,
    ) {
        let check_guard_in_outer = |checker: &mut Self, g: &CoreVarRef, gspan: Option<&Span>| {
            let Some(ScopeBinding::ClassMember { class_idx, kind }) = checker.scope.top(&g.name)
            else {
                return;
            };
            // A use of a class further out is found as the walk reaches it.
            if class_idx != parent_idx {
                return;
            }
            let cls = &checker.active_classes[class_idx];
            if cls.part.is_ctor() && !cls.assign_state.done {
                checker.check_member_ctor_use(class_idx, kind, &g.name, gspan, NodePtr::VarRef(g));
            }
        };

        let check_fn_guards = |checker: &mut Self, f: &CoreFunction| {
            let fspan = opt_span_or(f.span.as_ref(), here);
            for p in &f.args {
                if let Some(ref g) = p.guard {
                    let gspan = opt_span_or(g.span.as_ref(), opt_span_or(p.span.as_ref(), fspan));
                    check_guard_in_outer(checker, g, gspan);
                }
            }
            if let Some(g) = f.result_guard_ref() {
                let rg_span = f.result_guard.as_ref().and_then(|rg| rg.span());
                let gspan = opt_span_or(g.span.as_ref(), opt_span_or(rg_span, fspan));
                check_guard_in_outer(checker, g, gspan);
            }
        };

        // What `this` and `class` refer to in its code is its own.
        let words_mark = self.scope.mark();
        for name in [THIS_NAME, CLASS_NAME] {
            self.scope
                .push(FlanStringAtom::from(name), ScopeBinding::Local);
        }

        // 2a. Instance constructor/methods/helpers guards (with the class's own name shadowed).
        let inst_mark = self.scope.mark();
        if let Some(ref name) = mcls.name {
            self.scope.push(name.clone(), ScopeBinding::Local);
        }
        check_fn_guards(self, &mcls.instance_constructor);
        for m in &mcls.instance_methods {
            check_fn_guards(self, m);
        }
        for f in &mcls.instance_funcs {
            check_fn_guards(self, f);
        }
        self.scope.restore(inst_mark);

        // 2b. Static methods/helpers guards.
        let sguard_mark = self.scope.mark();
        if let Some(ref name) = mcls.name {
            self.scope.push(name.clone(), ScopeBinding::Local);
        }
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

        // 3a. Static variable guards.
        let svar_mark = self.scope.mark();
        for v in mcls.instance_vars.iter().chain(&mcls.static_vars) {
            self.scope.push(v.name.clone(), ScopeBinding::Local);
        }
        for f in &mcls.instance_funcs {
            if let Some(ref fn_name) = f.name {
                self.scope.push(fn_name.clone(), ScopeBinding::Local);
            }
        }
        let own_sfuncs: HashSet<&FlanStringAtom> = mcls
            .static_funcs
            .iter()
            .filter_map(|f| f.name.as_ref())
            .collect();
        for v in &mcls.static_vars {
            if let Some(ref g) = v.guard {
                let gspan = opt_span_or(g.span.as_ref(), opt_span_or(v.span.as_ref(), here));
                if own_sfuncs.contains(&g.name) {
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
                            NodePtr::VarRef(g),
                            format!(
                                "Cannot use static helper function `{}` before every {side} variable is assigned.",
                                variable_text_of(&g.name)
                            ),
                        );
                        continue;
                    }
                }
                check_guard_in_outer(self, g, gspan);
            }
        }
        self.scope.restore(svar_mark);
        self.scope.restore(words_mark);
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
        let ctor_ptr = NodePtr::Function(ctor.as_ref());
        let vars = if is_static {
            &node.static_vars
        } else {
            &node.instance_vars
        };

        for (idx, v) in vars.iter().enumerate() {
            if !cls.ever.contains(idx) {
                let vspan = opt_span_or(v.span.as_ref(), node.span.as_ref());
                let msg = match (is_static, v.member_class) {
                    (false, true) => format!(
                        "Member class `{}` is not made by the constructor.",
                        variable_text_of(&v.name)
                    ),
                    (false, false) => format!(
                        "Instance variable `{}` has no initializer, and no constructor assigns it.",
                        variable_text_of(&v.name)
                    ),
                    (true, true) => format!(
                        "Static member class `{}` is not made by the static constructor.",
                        variable_text_of(&v.name)
                    ),
                    (true, false) => format!(
                        "Static variable `{}` has no initializer, and no static block assigns it.",
                        variable_text_of(&v.name)
                    ),
                };
                self.record_err(class_id, phase, vspan, NodePtr::ClassVar(v), msg);
                return;
            }
            if !cls.assign_state.assigned.contains(idx) {
                let msg = match (is_static, v.member_class) {
                    (false, true) => format!(
                        "Member class `{}` is not made on every path through the constructor.",
                        variable_text_of(&v.name)
                    ),
                    (false, false) => format!(
                        "Instance variable `{}` is not assigned on every path through the constructor.",
                        variable_text_of(&v.name)
                    ),
                    (true, true) => format!(
                        "Static member class `{}` is not made on every path through the static constructor.",
                        variable_text_of(&v.name)
                    ),
                    (true, false) => format!(
                        "Static variable `{}` is not assigned on every path through the static block.",
                        variable_text_of(&v.name)
                    ),
                };
                self.record_err(
                    class_id,
                    phase,
                    opt_span_or(ctor.span.as_ref(), node.span.as_ref()),
                    ctor_ptr,
                    msg,
                );
                return;
            }
        }

        if !is_static {
            let super_idx = vars.len();
            if !cls.assign_state.assigned.contains(super_idx) {
                let msg = if cls.ever.contains(super_idx) {
                    "The constructor does not call `super(...)` on every path."
                } else {
                    "The constructor does not call `super(...)`."
                };
                self.record_err(
                    class_id,
                    phase,
                    opt_span_or(ctor.span.as_ref(), node.span.as_ref()),
                    ctor_ptr,
                    msg,
                );
            }
        }
    }

    fn check_static_member_fn_guards(&mut self, class_idx: usize, here: Option<&'a Span>) {
        let cls = &self.active_classes[class_idx];
        let class_id = cls.class_id;
        let node = cls.node;
        let mut err: Option<(Option<Span>, NodePtr, String)> = None;
        'outer: for list in [&node.static_methods, &node.static_funcs] {
            for f in list {
                let fspan = opt_span_or(f.span.as_ref(), here);
                for p in &f.args {
                    if let Some(ref g) = p.guard
                        && let Some(&idx) = cls.svar_indices.get(&g.name)
                        && !cls.assign_state.assigned.contains(idx)
                    {
                        let is_member = node.static_vars[idx].member_class;
                        let msg = if is_member {
                            format!(
                                "Cannot use static member class `{}` before it is made.",
                                variable_text_of(&g.name)
                            )
                        } else {
                            format!(
                                "Cannot use static variable `{}` before it is assigned.",
                                variable_text_of(&g.name)
                            )
                        };
                        err = Some((
                            opt_span_or(g.span.as_ref(), opt_span_or(p.span.as_ref(), fspan))
                                .cloned(),
                            NodePtr::VarRef(g),
                            msg,
                        ));
                        break 'outer;
                    }
                }
                if let Some(g) = f.result_guard_ref()
                    && let Some(&idx) = cls.svar_indices.get(&g.name)
                    && !cls.assign_state.assigned.contains(idx)
                {
                    let is_member = node.static_vars[idx].member_class;
                    let msg = if is_member {
                        format!(
                            "Cannot use static member class `{}` before it is made.",
                            variable_text_of(&g.name)
                        )
                    } else {
                        format!(
                            "Cannot use static variable `{}` before it is assigned.",
                            variable_text_of(&g.name)
                        )
                    };
                    let rg_span = f.result_guard.as_ref().and_then(|rg| rg.span());
                    err = Some((
                        opt_span_or(g.span.as_ref(), opt_span_or(rg_span, fspan)).cloned(),
                        NodePtr::VarRef(g),
                        msg,
                    ));
                    break 'outer;
                }
            }
        }
        if let Some((span, target, msg)) = err {
            self.record_err(class_id, PHASE_STATIC_CTOR, span.as_ref(), target, msg);
        }
    }
}

fn instance_member_in_guard_msg(
    g: &CoreVarRef,
    node: &CoreClass,
    ivar_indices: &HashMap<&FlanStringAtom, usize>,
    ihelpers: &HashSet<&FlanStringAtom>,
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
            variable_text_of(&g.name)
        ));
    }
    if ihelpers.contains(&g.name) {
        return Some(format!(
            "Cannot use helper function `{}` in {owner} guard.",
            variable_text_of(&g.name)
        ));
    }
    None
}

fn method_kind_problem(method: &CoreFunction, is_static: bool) -> Option<String> {
    let name = method.name.as_ref()?;
    let shown = lone_name_text_of_atom(name);
    let what = if is_static { "static method" } else { "method" };
    if name.starts_with("get ") {
        if !method.args.is_empty() {
            return Some(format!(
                "Cannot define getter `{shown}` with arguments: a getter call passes none."
            ));
        }
        return None;
    }
    if !name.starts_with("op ") {
        return None;
    }
    let Some(s) = name.as_ascii() else {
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
        .args
        .iter()
        .all(|a| matches!(a.kind, CoreArgKind::Required | CoreArgKind::Opt));
    if all_positional && method.args.len() >= min && method.args.len() <= max {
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
    node: &CoreClass,
    svar_indices: &HashMap<&FlanStringAtom, usize>,
) -> bool {
    for list in [&node.static_methods, &node.static_funcs] {
        for f in list {
            for p in &f.args {
                if let Some(ref g) = p.guard
                    && svar_indices.contains_key(&g.name)
                {
                    return true;
                }
            }
            if let Some(g) = f.result_guard_ref()
                && svar_indices.contains_key(&g.name)
            {
                return true;
            }
        }
    }
    false
}

/// Whether the message of a call of the breaker of `return` is that of one with no value.
fn is_bare_return(message: &CoreExpr) -> bool {
    match message {
        CoreExpr::Message(m) => {
            m.name.as_ascii() == Some("break") && m.args.is_empty() && m.keywords.is_empty()
        }
        _ => false,
    }
}

/// Mirrors JS `ClassRefs.hasInitPhase`.
pub(crate) fn has_init_phase(
    expr: &CoreExpr,
    var_indices: &HashMap<&FlanStringAtom, usize>,
    is_static: bool,
) -> bool {
    let CoreExpr::Block(b) = expr else {
        return false;
    };
    if b.breaker_name.is_some() || !b.vars.is_empty() || !b.funcs.is_empty() {
        return false;
    }
    if !is_static && b.result.is_none() {
        return false;
    }
    b.statements.iter().all(|st| {
        matches!(
            st,
            CoreBlockStmt::VarSet(vs) if var_indices.contains_key(&vs.name)
        )
    })
}

/// Checks every `class` in a [`CoreNode`].
pub(crate) fn check_core_classes_node(
    root: &CoreNode,
    built_in_classes: &[&str],
) -> Vec<ClassProblem> {
    match root {
        CoreNode::Program(p) => check_core_classes(p, built_in_classes),
        CoreNode::Expr(e) => check_core_classes_in_expr(e, e.span(), Vec::new(), built_in_classes),
        CoreNode::VarDef(v) => {
            check_core_classes_in_expr(&v.expr, v.span.as_ref(), Vec::new(), built_in_classes)
        }
        CoreNode::VarSet(vs) => {
            check_core_classes_in_expr(&vs.expr, vs.span.as_ref(), Vec::new(), built_in_classes)
        }
        CoreNode::Import(_)
        | CoreNode::ModuleExport(_)
        | CoreNode::Arg(_)
        | CoreNode::ClassVar(_)
        | CoreNode::OptionalGuard(_)
        | CoreNode::VoidGuard(_) => Vec::new(),
    }
}

/// A rule of a class which a program breaks, as [`check_core_classes`] gives it.
pub(crate) struct ClassProblem {
    pub(crate) problem: CoreCheckProblem,
    /// The span of the class, if it has one, and if the rule is one class's.
    pub(crate) class_span: Option<Span>,
}

impl ClassProblem {
    /// Whether the rule is one of a class whose text has the given place, as a
    /// code-point offset, in it.
    pub(crate) fn is_of_class_around(&self, place: usize) -> bool {
        let span = self.class_span.as_ref();
        span.and_then(|s| Some((s.start?, s.length?)))
            .is_some_and(|(start, length)| (start..start + length).contains(&place))
    }
}

/// Checks every `class` statement and expression in `program` in a single
/// iterative O(N) pass, giving the same rules broken as JS
/// `ClassChecks.allOf`, in the same order.
pub(crate) fn check_core_classes(
    program: &CoreProgram,
    built_in_classes: &[&str],
) -> Vec<ClassProblem> {
    let imported = program.imports.iter().flat_map(|i| &i.bindings);
    check_core_classes_in_expr(
        &program.body,
        program.span.as_ref(),
        imported.map(|b| &b.name).collect(),
        built_in_classes,
    )
}

/// Checks every `class` in a [`CoreExpr`], in which the names `imported` are declared.
fn check_core_classes_in_expr(
    root: &CoreExpr,
    root_span: Option<&Span>,
    imported: Vec<&FlanStringAtom>,
    built_in_classes: &[&str],
) -> Vec<ClassProblem> {
    enum Frame<'a> {
        RestoreScope(usize),
        ShadowLocal(FlanStringAtom),
        SetExempting {
            class_idx: Option<usize>,
            val: bool,
        },
        SetClassPart {
            class_idx: usize,
            part: ClassPart,
        },
        SetMakingStaticCtor {
            class_idx: usize,
            val: bool,
        },

        // Expression / statement walk (non-ctor-flow)
        Expr(&'a CoreExpr, Option<&'a Span>),
        BlockStmt(&'a CoreBlockStmt, Option<&'a Span>),
        BlockDef(&'a CoreBlockDef, Option<&'a Span>),
        FnDef(&'a CoreFunction, bool, Option<&'a Span>),
        Guard(&'a CoreVarRef, Option<&'a Span>),

        // Class lifecycle
        StartClass {
            cls: &'a CoreClass,
            where_span: Option<&'a Span>,
            member_of: Option<(usize, usize)>,
        },
        EnterClassBody {
            cls: &'a CoreClass,
            class_id: usize,
            cspan: Option<&'a Span>,
            member_of: Option<(usize, usize)>,
        },
        CheckOwnVarGuards {
            class_idx: usize,
            is_static: bool,
        },
        EnterClassPartFn {
            class_idx: usize,
            part: ClassPart,
            fn_def: &'a CoreFunction,
            cspan: Option<&'a Span>,
        },
        FinishCtor {
            class_idx: usize,
            is_static: bool,
        },
        CheckStaticMemberFnGuards {
            class_idx: usize,
            here: Option<&'a Span>,
        },
        LeaveClass {
            scope_mark: usize,
            member_of: Option<(usize, usize)>,
        },

        // Constructor flow analysis frames
        CtorExpr {
            class_idx: usize,
            node: &'a CoreExpr,
            outer_span: Option<&'a Span>,
        },
        CtorBlockStep {
            class_idx: usize,
            block: &'a CoreBlock,
            stmt_idx: usize,
            block_here: Option<&'a Span>,
        },
        CtorInitPhaseStep {
            class_idx: usize,
            statements: &'a [CoreBlockStmt],
            stmt_idx: usize,
            var_idx: usize,
            leading_done: bool,
            ctor_arg_names: HashSet<&'a FlanStringAtom>,
            has_static_fn_guards: bool,
            result: Option<&'a CoreExpr>,
            here: Option<&'a Span>,
        },
        CtorAssignAfterRhs {
            class_idx: usize,
            assign: &'a CoreVarSet,
            var_idx: usize,
            here: Option<&'a Span>,
        },
        CtorSuperAfterArgs {
            class_idx: usize,
            target: NodePtr,
            here: Option<&'a Span>,
        },
        /// Marks that no path goes on from here.
        CtorPathDone {
            class_idx: usize,
        },
        /// Ends the block which the constructor's `return`s end.
        CtorReturnBlockEnd {
            class_idx: usize,
        },
        CtorIfAfterTest {
            class_idx: usize,
            then_branch: &'a CoreExpr,
            else_branch: Option<&'a CoreExpr>,
            here: Option<&'a Span>,
        },
        CtorIfAfterThen {
            class_idx: usize,
            before_if: AssignState,
            else_branch: Option<&'a CoreExpr>,
            here: Option<&'a Span>,
        },
        CtorIfMerge {
            class_idx: usize,
            then_state: AssignState,
        },
    }

    let mut checker = Checker::new(built_in_classes, Completion::new(root, imported));
    let mut stack: Vec<Frame<'_>> = vec![Frame::Expr(root, root_span)];

    fn push_ctor_assign<'a>(
        a: &'a CoreVarSet,
        class_idx: usize,
        outer_span: Option<&'a Span>,
        checker: &mut Checker<'a>,
        stack: &mut Vec<Frame<'a>>,
    ) {
        let here = opt_span_or(a.span.as_ref(), outer_span);
        checker.on_assign(a, outer_span, Some(class_idx));

        if checker.active_classes[class_idx].assign_state.done {
            stack.push(Frame::Expr(&a.expr, here));
            return;
        }
        checker.note_exits(class_idx, &a.expr);

        let cls = &checker.active_classes[class_idx];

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
            stack.push(Frame::Expr(&a.expr, here));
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
            let CoreExpr::Class(ref mcls) = *a.expr else {
                checker.record_err(
                    class_id,
                    phase,
                    here,
                    NodePtr::VarSet(a),
                    format!(
                        "Cannot assign {word} `{}` anything but a class.",
                        variable_text_of(&a.name)
                    ),
                );
                stack.push(Frame::Expr(&a.expr, here));
                return;
            };
            if a.opt {
                checker.record_err(
                    class_id,
                    phase,
                    here,
                    NodePtr::VarSet(a),
                    format!(
                        "Cannot assign {word} `{}` anything but a class.",
                        variable_text_of(&a.name)
                    ),
                );
            } else if cls.assign_state.maybe.contains(var_idx) {
                checker.record_err(
                    class_id,
                    phase,
                    here,
                    NodePtr::VarSet(a),
                    format!("Cannot make {word} `{}` twice.", variable_text_of(&a.name)),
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

        stack.push(Frame::CtorAssignAfterRhs {
            class_idx,
            assign: a,
            var_idx,
            here,
        });
        stack.push(Frame::Expr(&a.expr, here));
    }

    while let Some(frame) = stack.pop() {
        match frame {
            Frame::RestoreScope(mark) => checker.scope.restore(mark),
            Frame::ShadowLocal(name) => checker.scope.push(name, ScopeBinding::Local),
            Frame::SetExempting { class_idx, val } => {
                if let Some(idx) = class_idx {
                    checker.active_classes[idx].is_exempting = val;
                }
            }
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
                let cspan = opt_span_or(cls.span.as_ref(), where_span);
                // It is numbered before what is in its superclass expression, since
                // the first class's error is the one reported.
                let class_id = checker.errors.len();
                checker.errors.push(Vec::new());
                checker.class_spans.push(cls.span.clone());
                stack.push(Frame::EnterClassBody {
                    cls,
                    class_id,
                    cspan,
                    member_of,
                });

                if let Some((parent_idx, _)) = member_of {
                    let handled_direct_super = if let CoreExpr::VarRef(sup_ref) =
                        cls.superclass.as_ref()
                        && let Some(ScopeBinding::ClassMember {
                            class_idx: owner_idx,
                            kind,
                        }) = checker.scope.top(&sup_ref.name)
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
                            if parent.part.is_ctor()
                                && !parent.assign_state.done
                                && !parent.assign_state.assigned.contains(sup_idx)
                            {
                                let parent_id = parent.class_id;
                                let phase = parent.ctor_phase();
                                checker.record_err(
                                    parent_id,
                                    phase,
                                    opt_span_or(sup_ref.span.as_ref(), cspan),
                                    NodePtr::VarRef(sup_ref.as_ref()),
                                    format!(
                                        "Cannot use {word} `{}` before it is made.",
                                        variable_text_of(&sup_ref.name)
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
                class_id,
                cspan,
                member_of,
            } => {
                if let Some((parent_idx, _)) = member_of {
                    checker.check_member_class_guards_for_outer(cls, parent_idx, cspan);
                }

                let ivar_indices: HashMap<&FlanStringAtom, usize> = cls
                    .instance_vars
                    .iter()
                    .enumerate()
                    .map(|(i, v)| (&v.name, i))
                    .collect();
                let svar_indices: HashMap<&FlanStringAtom, usize> = cls
                    .static_vars
                    .iter()
                    .enumerate()
                    .map(|(i, v)| (&v.name, i))
                    .collect();
                let static_func_names: HashSet<&FlanStringAtom> = cls
                    .static_funcs
                    .iter()
                    .filter_map(|f| f.name.as_ref())
                    .collect();
                let mut static_getter_names: HashSet<FlanStringAtom> = HashSet::new();
                for m in &cls.static_methods {
                    if let Some(ref mn) = m.name
                        && mn.starts_with("get ")
                    {
                        static_getter_names.insert(mn.clone());
                    }
                }
                for &cm in CLASS_METHOD_NAMES {
                    if cm.starts_with("get ") {
                        static_getter_names.insert(FlanStringAtom::from(cm));
                    }
                }

                checker.check_class_local_decls(class_id, cls, &ivar_indices, &svar_indices);

                let scope_mark = checker.scope.mark();
                let class_idx = checker.active_classes.len();

                if let Some(ref name) = cls.name {
                    checker
                        .scope
                        .push(name.clone(), ScopeBinding::ClassOwnName { class_idx });
                }
                checker
                    .scope
                    .push(FlanStringAtom::from(THIS_NAME), ScopeBinding::Local);
                checker
                    .scope
                    .push(FlanStringAtom::from(CLASS_NAME), ScopeBinding::ClassWord);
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
                    static_func_names,
                    static_getter_names,
                    part: ClassPart::None,
                    assign_state: AssignState::new(ivar_count + 1),
                    ever: VarBits::new(ivar_count + 1),
                    return_block: None,
                    exits: None,
                    guarded: VarBits::new(ivar_count),
                    making_var_idx: None,
                    member_of: member_of.map(|(p, _)| p),
                    in_making_static_ctor: false,
                    is_exempting: false,
                });

                let is_member = member_of.is_some();
                let parent = member_of.map(|(p, _)| p);

                stack.push(Frame::LeaveClass {
                    scope_mark,
                    member_of,
                });

                // 7-8. static_methods & static_funcs
                if is_member && (!cls.static_methods.is_empty() || !cls.static_funcs.is_empty()) {
                    stack.push(Frame::SetExempting {
                        class_idx: parent,
                        val: false,
                    });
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
                    stack.push(Frame::SetExempting {
                        class_idx: parent,
                        val: true,
                    });
                }

                // 6. static_constructor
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

                // 5. static_vars guards
                stack.push(Frame::CheckOwnVarGuards {
                    class_idx,
                    is_static: true,
                });
                for v in cls.static_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        let gspan =
                            opt_span_or(g.span.as_ref(), opt_span_or(v.span.as_ref(), cspan));
                        if is_member {
                            stack.push(Frame::SetExempting {
                                class_idx: parent,
                                val: false,
                            });
                        }
                        stack.push(Frame::Guard(g, gspan));
                        if is_member {
                            stack.push(Frame::SetExempting {
                                class_idx: parent,
                                val: true,
                            });
                        }
                    }
                }
                stack.push(Frame::SetClassPart {
                    class_idx,
                    part: ClassPart::None,
                });

                // 2-4. instance_constructor, instance_methods, instance_funcs
                if is_member {
                    stack.push(Frame::SetExempting {
                        class_idx: parent,
                        val: false,
                    });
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
                    stack.push(Frame::SetExempting {
                        class_idx: parent,
                        val: true,
                    });
                }

                // 1. instance_vars guards
                for v in cls.instance_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        let gspan =
                            opt_span_or(g.span.as_ref(), opt_span_or(v.span.as_ref(), cspan));
                        if is_member {
                            stack.push(Frame::SetExempting {
                                class_idx: parent,
                                val: false,
                            });
                        }
                        stack.push(Frame::Guard(g, gspan));
                        if is_member {
                            stack.push(Frame::SetExempting {
                                class_idx: parent,
                                val: true,
                            });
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
                let part_span = opt_span_or(fn_def.span.as_ref(), cspan);
                checker.active_classes[class_idx].part = part;

                for p in &fn_def.args {
                    if let Some(ref g) = p.guard {
                        let gspan =
                            opt_span_or(g.span.as_ref(), opt_span_or(p.span.as_ref(), part_span));
                        checker.on_var(&g.name, gspan, NodePtr::VarRef(g));
                    }
                }
                if let Some(g) = fn_def.result_guard_ref() {
                    let rg_span = fn_def.result_guard.as_ref().and_then(|rg| rg.span());
                    let gspan = opt_span_or(g.span.as_ref(), opt_span_or(rg_span, part_span));
                    checker.on_var(&g.name, gspan, NodePtr::VarRef(g));
                }

                match part {
                    ClassPart::InstanceCtor => {
                        let cls = &checker.active_classes[class_idx];
                        let class_id = cls.class_id;
                        let node = cls.node;
                        checker.start_ctor(class_idx, fn_def, node.instance_vars.len() + 1);

                        let mut param_shadow_err: Option<(Option<Span>, NodePtr, String)> = None;
                        for p in &fn_def.args {
                            if let Some(ref g) = p.guard {
                                let gspan = opt_span_or(
                                    g.span.as_ref(),
                                    opt_span_or(p.span.as_ref(), part_span),
                                );
                                checker.check_guard_ref(g, gspan, Some(class_idx));
                            }
                            if let Some(ref n) = p.name
                                && let Some(&idx) =
                                    checker.active_classes[class_idx].ivar_indices.get(n)
                            {
                                let v = &node.instance_vars[idx];
                                param_shadow_err = Some((
                                    opt_span_or(p.span.as_ref(), part_span).cloned(),
                                    NodePtr::Arg(p),
                                    format!(
                                        "Cannot declare `{}` in the constructor: it is {}'s name.",
                                        variable_text_of(n),
                                        var_word_of(v, true)
                                    ),
                                ));
                                break;
                            }
                        }
                        if let Some((err_span, target, msg)) = param_shadow_err {
                            checker.record_err_ex(
                                class_id,
                                PHASE_INSTANCE_CTOR,
                                err_span.as_ref(),
                                target,
                                msg,
                                true,
                            );
                        }

                        let mark = checker.scope.mark();
                        for p in &fn_def.args {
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
                                node: &fn_def.expr,
                                outer_span: part_span,
                            });
                        } else if !has_init_phase(
                            &fn_def.expr,
                            &checker.active_classes[class_idx].ivar_indices,
                            false,
                        ) {
                            for (idx, v) in node.instance_vars.iter().enumerate() {
                                if let Some(ref g) = v.guard {
                                    let gspan = opt_span_or(
                                        g.span.as_ref(),
                                        opt_span_or(v.span.as_ref(), part_span),
                                    );
                                    checker.check_guard_ref(g, gspan, Some(class_idx));
                                    checker.active_classes[class_idx].guarded.insert(idx);
                                }
                            }
                            stack.push(Frame::CtorExpr {
                                class_idx,
                                node: &fn_def.expr,
                                outer_span: part_span,
                            });
                        } else {
                            let CoreExpr::Block(b) = fn_def.expr.as_ref() else {
                                unreachable!("checked by has_init_phase");
                            };
                            let ctor_arg_names: HashSet<&FlanStringAtom> =
                                fn_def.args.iter().filter_map(|p| p.name.as_ref()).collect();
                            stack.push(Frame::CtorInitPhaseStep {
                                class_idx,
                                statements: &b.statements,
                                stmt_idx: 0,
                                var_idx: 0,
                                leading_done: false,
                                ctor_arg_names,
                                has_static_fn_guards: false,
                                result: b.result.as_deref(),
                                here: part_span,
                            });
                        }
                    }
                    ClassPart::StaticCtor => {
                        let node = checker.active_classes[class_idx].node;
                        if !node.has_statics() {
                            continue;
                        }
                        checker.start_ctor(class_idx, fn_def, node.static_vars.len());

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
                                node: &fn_def.expr,
                                outer_span: part_span,
                            });
                        } else if !has_init_phase(
                            &fn_def.expr,
                            &checker.active_classes[class_idx].svar_indices,
                            true,
                        ) {
                            for (idx, v) in node.static_vars.iter().enumerate() {
                                if let Some(ref g) = v.guard {
                                    let gspan = opt_span_or(
                                        g.span.as_ref(),
                                        opt_span_or(v.span.as_ref(), part_span),
                                    );
                                    checker.check_guard_ref(g, gspan, Some(class_idx));
                                    checker.active_classes[class_idx].guarded.insert(idx);
                                }
                            }
                            if has_sfn_guards {
                                checker.check_static_member_fn_guards(class_idx, part_span);
                            }
                            stack.push(Frame::CtorExpr {
                                class_idx,
                                node: &fn_def.expr,
                                outer_span: part_span,
                            });
                        } else {
                            let CoreExpr::Block(b) = fn_def.expr.as_ref() else {
                                unreachable!("checked by has_init_phase");
                            };
                            stack.push(Frame::CtorInitPhaseStep {
                                class_idx,
                                statements: &b.statements,
                                stmt_idx: 0,
                                var_idx: 0,
                                leading_done: true,
                                ctor_arg_names: HashSet::new(),
                                has_static_fn_guards: has_sfn_guards,
                                result: b.result.as_deref(),
                                here: part_span,
                            });
                        }
                    }
                    ClassPart::InstanceMethod
                    | ClassPart::InstanceFunc
                    | ClassPart::StaticMethod
                    | ClassPart::StaticFunc => {
                        let mark = checker.scope.mark();
                        for p in &fn_def.args {
                            if let Some(ref n) = p.name {
                                checker.scope.push(n.clone(), ScopeBinding::Local);
                            }
                        }
                        stack.push(Frame::RestoreScope(mark));
                        stack.push(Frame::Expr(&fn_def.expr, part_span));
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
                        checker.note_assigned(parent_idx, var_idx);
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
                        && let CoreBlockStmt::VarSet(a) = &statements[stmt_idx]
                        && let CoreExpr::VarRef(rhs) = a.expr.as_ref()
                        && ctor_arg_names.contains(&rhs.name)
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
                let mut matched_assign: Option<&CoreVarSet> = None;
                while var_idx < vars.len() {
                    let v = &vars[var_idx];
                    if let Some(ref g) = v.guard
                        && !checker.active_classes[class_idx].assign_state.done
                    {
                        let gspan =
                            opt_span_or(g.span.as_ref(), opt_span_or(v.span.as_ref(), here));
                        checker.check_guard_ref(g, gspan, Some(class_idx));
                        checker.active_classes[class_idx].guarded.insert(var_idx);
                    }
                    let cur_v_name = &v.name;
                    var_idx += 1;
                    if stmt_idx < statements.len()
                        && let CoreBlockStmt::VarSet(a) = &statements[stmt_idx]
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
                    if let CoreBlockStmt::VarSet(a) = stmt {
                        push_ctor_assign(a, class_idx, here, &mut checker, &mut stack);
                    }
                    continue;
                }

                if let Some(res) = result {
                    stack.push(Frame::CtorExpr {
                        class_idx,
                        node: res,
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
                    let opt_err = assign.opt && !ivar.opt;
                    let twice_err = cls.assign_state.maybe.contains(var_idx) && !ivar.mutable;
                    checker.note_assigned(class_idx, var_idx);
                    if opt_err {
                        checker.record_err(
                            class_id,
                            phase,
                            here,
                            NodePtr::VarSet(assign),
                            format!(
                                "Cannot assign with `?` to `{}`: it is declared without `?`, so it may not hold `void`.",
                                variable_text_of(&assign.name)
                            ),
                        );
                    } else if twice_err {
                        checker.record_err(
                            class_id,
                            phase,
                            here,
                            NodePtr::VarSet(assign),
                            format!(
                                "Cannot assign {side} variable `{}` twice.",
                                variable_text_of(&assign.name)
                            ),
                        );
                    }
                }
            }
            Frame::CtorSuperAfterArgs {
                class_idx,
                target,
                here,
            } => {
                let cls = &mut checker.active_classes[class_idx];
                if !cls.assign_state.done {
                    let super_idx = cls.node.instance_vars.len();
                    let twice = cls.assign_state.maybe.contains(super_idx);
                    let class_id = cls.class_id;
                    checker.note_assigned(class_idx, super_idx);
                    if twice {
                        checker.record_err(
                            class_id,
                            PHASE_INSTANCE_CTOR,
                            here,
                            target,
                            "Cannot call `super(...)` twice.",
                        );
                    }
                }
            }
            Frame::CtorPathDone { class_idx } => {
                checker.active_classes[class_idx].assign_state.done = true;
            }
            Frame::CtorReturnBlockEnd { class_idx } => {
                let cls = &mut checker.active_classes[class_idx];
                if let Some(exits) = cls.exits.take() {
                    cls.assign_state.merge(exits);
                }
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
                    checker.active_classes[class_idx]
                        .assign_state
                        .merge(then_state);
                }
            }
            Frame::CtorIfMerge {
                class_idx,
                then_state,
            } => {
                checker.active_classes[class_idx]
                    .assign_state
                    .merge(then_state);
            }
            Frame::CtorBlockStep {
                class_idx,
                block,
                stmt_idx,
                block_here,
            } => {
                if stmt_idx < block.statements.len() {
                    let is_done = checker.active_classes[class_idx].assign_state.done;
                    let next_idx = stmt_idx + 1;
                    if next_idx < block.statements.len() || block.result.is_some() {
                        stack.push(Frame::CtorBlockStep {
                            class_idx,
                            block,
                            stmt_idx: next_idx,
                            block_here,
                        });
                    }
                    match &block.statements[stmt_idx] {
                        CoreBlockStmt::VarSet(vs) => {
                            push_ctor_assign(vs, class_idx, block_here, &mut checker, &mut stack);
                        }
                        CoreBlockStmt::Expr(e) => {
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
                } else if let Some(res) = block.result.as_deref() {
                    let is_done = checker.active_classes[class_idx].assign_state.done;
                    if !is_done && matches!(res, CoreExpr::Block(_)) {
                        stack.push(Frame::CtorExpr {
                            class_idx,
                            node: res,
                            outer_span: block_here,
                        });
                    } else {
                        stack.push(Frame::Expr(res, block_here));
                    }
                }
            }
            Frame::CtorExpr {
                class_idx,
                node,
                outer_span,
            } => {
                let is_done = checker.active_classes[class_idx].assign_state.done;
                let here = opt_span_or(node.span(), outer_span);
                if is_done {
                    stack.push(Frame::Expr(node, outer_span));
                    continue;
                }
                match node {
                    CoreExpr::Block(b)
                        if b.breaker_name.is_none()
                            || checker.active_classes[class_idx].return_block
                                == Some(b.as_ref()) =>
                    {
                        let mark = checker.scope.mark();
                        stack.push(Frame::RestoreScope(mark));
                        if let Some(ref name) = b.breaker_name {
                            stack.push(Frame::CtorReturnBlockEnd { class_idx });
                            checker
                                .scope
                                .push(name.clone(), ScopeBinding::ReturnBreaker { class_idx });
                            let mut exits = checker.active_classes[class_idx].assign_state.clone();
                            exits.done = true;
                            checker.active_classes[class_idx].exits = Some(exits);
                        }

                        // Check member-name collisions for all declarations in
                        // the block; each variable enters scope only after its
                        // own guard and initializer, and functions enter scope
                        // after all variables (matching JS `ClassChecks`).
                        for v in &b.vars {
                            let cls = &checker.active_classes[class_idx];
                            let is_static = cls.part.is_static();
                            let collide = if is_static {
                                cls.svar_indices
                                    .get(&v.name)
                                    .map(|&vi| &cls.node.static_vars[vi])
                            } else {
                                cls.ivar_indices
                                    .get(&v.name)
                                    .map(|&vi| &cls.node.instance_vars[vi])
                            };
                            if let Some(cv) = collide {
                                let class_id = cls.class_id;
                                let phase = cls.ctor_phase();
                                let msg = if is_static {
                                    format!(
                                        "Cannot declare `{}` in a static block: it is a static variable's name.",
                                        variable_text_of(&v.name)
                                    )
                                } else {
                                    format!(
                                        "Cannot declare `{}` in the constructor: it is {}'s name.",
                                        variable_text_of(&v.name),
                                        var_word_of(cv, true)
                                    )
                                };
                                checker.record_err_ex(
                                    class_id,
                                    phase,
                                    opt_span_or(v.span.as_ref(), here),
                                    NodePtr::VarDef(v),
                                    msg,
                                    true,
                                );
                            }
                        }
                        for f in &b.funcs {
                            if let Some(n) = f.name() {
                                let cls = &checker.active_classes[class_idx];
                                let is_static = cls.part.is_static();
                                let collide = if is_static {
                                    cls.svar_indices.get(n).map(|&vi| &cls.node.static_vars[vi])
                                } else {
                                    cls.ivar_indices
                                        .get(n)
                                        .map(|&vi| &cls.node.instance_vars[vi])
                                };
                                if let Some(cv) = collide {
                                    let class_id = cls.class_id;
                                    let phase = cls.ctor_phase();
                                    let msg = if is_static {
                                        format!(
                                            "Cannot declare `{}` in a static block: it is a static variable's name.",
                                            variable_text_of(n)
                                        )
                                    } else {
                                        format!(
                                            "Cannot declare `{}` in the constructor: it is {}'s name.",
                                            variable_text_of(n),
                                            var_word_of(cv, true)
                                        )
                                    };
                                    checker.record_err_ex(
                                        class_id,
                                        phase,
                                        opt_span_or(f.span(), here),
                                        NodePtr::BlockDef(f),
                                        msg,
                                        true,
                                    );
                                }
                            }
                        }

                        if !b.statements.is_empty() || b.result.is_some() {
                            stack.push(Frame::CtorBlockStep {
                                class_idx,
                                block: b,
                                stmt_idx: 0,
                                block_here: here,
                            });
                        }
                        for f in b.funcs.iter().rev() {
                            if checker.active_classes[class_idx].exits.is_some()
                                && checker
                                    .completion
                                    .can_def_escape_to(f, &checker.return_breaker)
                            {
                                checker.note_exit(class_idx);
                            }
                            stack.push(Frame::BlockDef(f, here));
                        }
                        for f in &b.funcs {
                            if let Some(n) = f.name() {
                                stack.push(Frame::ShadowLocal(n.clone()));
                            }
                        }
                        for v in b.vars.iter().rev() {
                            checker.note_exits(class_idx, &v.expr);
                            let vspan = opt_span_or(v.span.as_ref(), here);
                            stack.push(Frame::ShadowLocal(v.name.clone()));
                            stack.push(Frame::Expr(&v.expr, vspan));
                            if let Some(ref g) = v.guard {
                                stack.push(Frame::Guard(g, opt_span_or(g.span.as_ref(), vspan)));
                            }
                        }
                    }
                    CoreExpr::SuperConstruct(sc)
                        if checker.active_classes[class_idx].part == ClassPart::InstanceCtor =>
                    {
                        stack.push(Frame::CtorSuperAfterArgs {
                            class_idx,
                            target: NodePtr::Expr(node),
                            here,
                        });
                        checker.note_exits(class_idx, node);
                        if let Some(ref kw) = sc.keywords {
                            stack.push(Frame::Expr(kw, here));
                        }
                        stack.push(Frame::Expr(&sc.args, here));
                    }
                    CoreExpr::If(i) => {
                        checker.note_exits(class_idx, &i.test);
                        stack.push(Frame::CtorIfAfterTest {
                            class_idx,
                            then_branch: &i.then_branch,
                            else_branch: i.else_branch.as_deref(),
                            here,
                        });
                        stack.push(Frame::Expr(&i.test, here));
                    }
                    _ => {
                        // A part which assigns nothing.
                        checker.note_exits(class_idx, node);
                        if !checker.completion.can_complete(node) {
                            stack.push(Frame::CtorPathDone { class_idx });
                        }
                        stack.push(Frame::Expr(node, outer_span));
                    }
                }
            }

            // ---------------------------------------------------------------
            // General expression / statement / fn walk (non-ctor-flow)
            // ---------------------------------------------------------------
            Frame::FnDef(f, binds_own_name, where_span) => {
                let fspan = opt_span_or(f.span.as_ref(), where_span);
                let mark = checker.scope.mark();
                stack.push(Frame::RestoreScope(mark));
                stack.push(Frame::Expr(&f.expr, fspan));
                for p in &f.args {
                    if let Some(ref n) = p.name {
                        stack.push(Frame::ShadowLocal(n.clone()));
                    }
                }
                if binds_own_name {
                    stack.extend(f.name.clone().map(Frame::ShadowLocal));
                }
                // Guards resolve in the enclosing scope (before ShadowLocal pushes).
                if let Some(g) = f.result_guard_ref() {
                    let rg_span = f.result_guard.as_ref().and_then(|rg| rg.span());
                    stack.push(Frame::Guard(
                        g,
                        opt_span_or(g.span.as_ref(), opt_span_or(rg_span, fspan)),
                    ));
                }
                for p in f.args.iter().rev() {
                    if let Some(ref g) = p.guard {
                        stack.push(Frame::Guard(
                            g,
                            opt_span_or(g.span.as_ref(), opt_span_or(p.span.as_ref(), fspan)),
                        ));
                    }
                }
            }
            Frame::BlockDef(def, where_span) => match def {
                CoreBlockDef::Function(f) => stack.push(Frame::FnDef(f, false, where_span)),
                CoreBlockDef::Class(c) => stack.push(Frame::StartClass {
                    cls: c,
                    where_span,
                    member_of: None,
                }),
            },
            Frame::BlockStmt(stmt, where_span) => match stmt {
                CoreBlockStmt::VarSet(vs) => {
                    let aspan = opt_span_or(vs.span.as_ref(), where_span);
                    checker.on_assign(vs, where_span, None);
                    stack.push(Frame::Expr(&vs.expr, aspan));
                }
                CoreBlockStmt::Expr(e) => stack.push(Frame::Expr(e, where_span)),
            },
            Frame::Expr(expr, where_span) => {
                let here = opt_span_or(expr.span(), where_span);
                match expr {
                    CoreExpr::Literal(_) | CoreExpr::Intrinsics => {}
                    CoreExpr::Super(_) => {
                        checker.on_bare_super(here, NodePtr::Expr(expr));
                    }
                    CoreExpr::VarRef(v) => {
                        checker.on_var(
                            &v.name,
                            opt_span_or(v.span.as_ref(), here),
                            NodePtr::VarRef(v.as_ref()),
                        );
                    }
                    CoreExpr::SuperConstruct(sc) => {
                        checker.on_super_construct(
                            opt_span_or(sc.span.as_ref(), here),
                            NodePtr::Expr(expr),
                            false,
                        );
                        if let Some(ref kw) = sc.keywords {
                            stack.push(Frame::Expr(kw, here));
                        }
                        stack.push(Frame::Expr(&sc.args, here));
                    }
                    CoreExpr::StaticRef(sr) => {
                        checker.on_static_ref(
                            &sr.target,
                            &sr.name,
                            opt_span_or(sr.span.as_ref(), here),
                            NodePtr::Expr(expr),
                        );
                        if !checker.is_class_word(&sr.target) {
                            stack.push(Frame::Expr(&sr.target, here));
                        }
                    }
                    CoreExpr::Call(c) => {
                        if let Some(class_idx) = checker.returning_class_of(c) {
                            if !is_bare_return(&c.message) {
                                checker.on_return_value(
                                    class_idx,
                                    opt_span_or(c.span.as_ref(), here),
                                    NodePtr::Expr(expr),
                                );
                                stack.push(Frame::Expr(&c.message, here));
                            }
                        } else if matches!(c.target.as_ref(), CoreExpr::Super(_)) {
                            // `super` as call target is claimed by the call.
                            stack.push(Frame::Expr(&c.message, here));
                        } else if checker.is_class_word(&c.target) {
                            let shown = call_method_name_of(&c.message);
                            checker.on_class_side_call(
                                &c.target,
                                shown,
                                opt_span_or(c.span.as_ref(), here),
                                NodePtr::Expr(expr),
                            );
                            stack.push(Frame::Expr(&c.message, here));
                        } else {
                            stack.push(Frame::Expr(&c.message, here));
                            stack.push(Frame::Expr(&c.target, here));
                        }
                    }
                    CoreExpr::Block(b) => {
                        let mark = checker.scope.mark();
                        stack.push(Frame::RestoreScope(mark));
                        if let Some(ref res) = b.result {
                            stack.push(Frame::Expr(res, here));
                        }
                        for st in b.statements.iter().rev() {
                            stack.push(Frame::BlockStmt(st, here));
                        }
                        for f in b.funcs.iter().rev() {
                            stack.push(Frame::BlockDef(f, here));
                        }
                        for f in &b.funcs {
                            if let Some(n) = f.name() {
                                stack.push(Frame::ShadowLocal(n.clone()));
                            }
                        }
                        for v in b.vars.iter().rev() {
                            let vspan = opt_span_or(v.span.as_ref(), here);
                            stack.push(Frame::ShadowLocal(v.name.clone()));
                            stack.push(Frame::Expr(&v.expr, vspan));
                            if let Some(ref g) = v.guard {
                                stack.push(Frame::Guard(g, opt_span_or(g.span.as_ref(), vspan)));
                            }
                        }
                        if let Some(ref brk) = b.breaker_name {
                            stack.push(Frame::ShadowLocal(brk.clone()));
                        }
                    }
                    CoreExpr::Try(t) => {
                        if let Some(ref fin) = t.finally_expr {
                            stack.push(Frame::Expr(fin, here));
                        }
                        if let Some(ref h) = t.handler {
                            let mark = checker.scope.mark();
                            stack.push(Frame::RestoreScope(mark));
                            stack.push(Frame::Expr(h, here));
                            if let Some(ref ca) = t.catch_arg
                                && let Some(ref name) = ca.name
                            {
                                stack.push(Frame::ShadowLocal(name.clone()));
                            }
                        }
                        stack.push(Frame::Expr(&t.body, here));
                    }
                    CoreExpr::Function(f) => stack.push(Frame::FnDef(f, true, here)),
                    CoreExpr::Class(c) => stack.push(Frame::StartClass {
                        cls: c,
                        where_span: here,
                        member_of: None,
                    }),
                    other => {
                        if let CoreExpr::GuardCheck(gc) = other {
                            let g = gc.guard.var_ref();
                            let around = opt_span_or(gc.guard.optional_span(), here);
                            stack.push(Frame::Guard(g, opt_span_or(g.span.as_ref(), around)));
                        }
                        push_core_expr_children(other, &mut stack, |e| Frame::Expr(e, here));
                    }
                }
            }
        }
    }

    let mut result = Vec::new();
    for (mut errors, class_span) in checker.errors.into_iter().zip(checker.class_spans) {
        errors.sort_by_key(|(phase, _)| *phase);
        result.extend(errors.into_iter().map(|(_, problem)| ClassProblem {
            problem,
            class_span: class_span.clone(),
        }));
    }
    result.extend(
        checker
            .unclaimed_static_ref_err
            .map(|problem| ClassProblem {
                problem,
                class_span: None,
            }),
    );
    result
}
