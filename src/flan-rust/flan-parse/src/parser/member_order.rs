//! The check that a class's code uses only the members which are in scope where it
//! is written, mirroring JS `MemberOrder`.

use std::collections::HashMap;
use std::ops::ControlFlow;

use flan_ast::{CLASS_NAME, ClassTextProblem, ClassVarDecl, FnDef, THIS_NAME, variable_text_of};
use flan_util::{FlanStringAtom, Span};

use super::Parser;
use super::class::{
    ClassBodyState, ClassStaticInfo, FreeRoot, FreeUse, class_side_target, walk_free,
};

/// A member which a class's code uses by name.
struct Member<'a> {
    name: &'a FlanStringAtom,
    start: usize,
    is_static: bool,
    is_variable: bool,
    /// What it is, as a message states that.
    what: &'static str,
}

/// A member, and the variable which its scope reaches back to: it is in scope in
/// the members which start after that one does. This is the variable itself; or
/// for a helper function or a member class, the last variable before it, if there
/// is one.
struct ScopedMember<'a> {
    member: &'a Member<'a>,
    ender: Option<&'a Member<'a>>,
}

impl ScopedMember<'_> {
    /// Returns whether a use in the member which starts at `start` is too early.
    fn is_early(&self, start: usize) -> bool {
        self.ender.is_some_and(|ender| start < ender.start)
    }

    /// Composes the message for an early use, by what is done with the member,
    /// `use` or `assign`.
    fn message(&self, verb: &str) -> String {
        let shown_of = |m: &Member<'_>| format!("{} `{}`", m.what, variable_text_of(m.name));
        let why = match self.ender {
            Some(ender) if !self.member.is_variable => {
                format!(": {} is declared in between", shown_of(ender))
            }
            _ => String::new(),
        };
        format!(
            "Cannot {verb} {} before its declaration{why}.",
            shown_of(self.member)
        )
    }
}

/// A part of a class's code: what it is, where the member starts and ends which it
/// is of, and whether it is static code.
struct Part<'a> {
    root: FreeRoot<'a>,
    start: usize,
    end: usize,
    is_static: bool,
}

impl<'a> Part<'a> {
    fn new(root: FreeRoot<'a>, span: &Span, is_static: bool) -> Self {
        let start = start_of(span);
        Self {
            root,
            start,
            end: span.end_index().unwrap_or(start),
            is_static,
        }
    }
}

fn start_of(span: &Span) -> usize {
    span.start_index().unwrap_or(0)
}

/// Gets the members of one side of a class which its code uses by name.
fn members_of<'a>(
    vars: &'a [ClassVarDecl],
    funcs: &'a [FnDef],
    is_static: bool,
) -> impl Iterator<Item = Member<'a>> {
    let (variable, class, function) = if is_static {
        (
            "static variable",
            "static member class",
            "static helper function",
        )
    } else {
        ("instance variable", "member class", "helper function")
    };
    let of_vars = vars.iter().map(move |v| Member {
        name: &v.name,
        start: start_of(&v.span),
        is_static,
        is_variable: !v.member_class,
        what: if v.member_class { class } else { variable },
    });
    let of_funcs = funcs.iter().filter_map(move |f| {
        Some(Member {
            name: f.name.as_ref()?,
            start: start_of(&f.span),
            is_static,
            is_variable: false,
            what: function,
        })
    });
    of_vars.chain(of_funcs)
}

/// Gets the parts of a class's code.
fn parts_of(state: &ClassBodyState) -> Vec<Part<'_>> {
    let mut result = Vec::new();
    for (is_static, vars, inits, methods, funcs) in [
        (
            false,
            &state.vars,
            &state.var_inits,
            &state.methods,
            &state.funcs,
        ),
        (
            true,
            &state.static_vars,
            &state.static_inits,
            &state.static_methods,
            &state.static_funcs,
        ),
    ] {
        result.extend(vars.iter().filter_map(|v| {
            let guard = v.guard.as_ref()?;
            Some(Part::new(FreeRoot::Guard(guard), &v.span, is_static))
        }));
        result.extend(
            inits
                .iter()
                .map(|init| Part::new(FreeRoot::Expr(&init.value), &init.span, is_static)),
        );
        result.extend(
            methods
                .iter()
                .chain(funcs)
                .map(|f| Part::new(FreeRoot::Member(f), &f.span, is_static)),
        );
    }
    if let Some((block, span)) = &state.static_block {
        result.push(Part::new(FreeRoot::Expr(block), span, true));
    }
    if let Some(f) = &state.constructor {
        result.push(Part::new(FreeRoot::Member(f), &f.span, false));
    }
    result
}

impl Parser<'_> {
    /// Checks that a class's code uses each of its members where it is in scope,
    /// and notes each use which is too early:
    ///
    /// * A variable is in scope after its declaration.
    /// * A helper function or a member class is in scope in its run, which is the
    ///   members around it with no variable among them, and after that.
    ///
    /// These rules are of a class's text: a class in an AST does not have the order
    /// of its members of different kinds.
    pub(super) fn check_member_order(&mut self, state: &ClassBodyState, class_start: usize) {
        let mut members: Vec<Member<'_>> = members_of(&state.vars, &state.funcs, false)
            .chain(members_of(&state.static_vars, &state.static_funcs, true))
            .collect();
        members.sort_by_key(|m| m.start);

        let mut scoped: HashMap<&FlanStringAtom, ScopedMember<'_>> = HashMap::new();
        let mut ender = None;
        for member in &members {
            if member.is_variable {
                ender = Some(member);
            }
            scoped.insert(member.name, ScopedMember { member, ender });
        }
        let Some(last) = ender else {
            return;
        };

        // Where the names are which could be early uses, in order. Most classes have
        // none, which saves a walk.
        let own_names = [FlanStringAtom::from(CLASS_NAME)];
        let has_statics = !(state.static_vars.is_empty() && state.static_funcs.is_empty());
        let mut places: Vec<usize> = Vec::new();
        for s in scoped.values() {
            if let Some(ender) = s.ender {
                places.extend(self.var_refs_in_cp_range(s.member.name, class_start, ender.start));
            }
        }
        if has_statics {
            for name in own_names.iter().chain(&state.name) {
                places.extend(self.var_refs_in_cp_range(name, class_start, last.start));
            }
        }
        places.sort_unstable();

        let info = ClassStaticInfo::new(
            &state.static_vars,
            &state.static_funcs,
            &state.static_methods,
        );
        let this_name = FlanStringAtom::from(THIS_NAME);
        let mut found: Vec<ClassTextProblem> = Vec::new();
        let mut note = |scoped: &ScopedMember<'_>, part_start: usize, verb: &str, span: &Span| {
            if scoped.is_early(part_start) {
                found.push(ClassTextProblem {
                    start: start_of(span),
                    misread_class: None,
                    message: scoped.message(verb),
                });
            }
        };

        // An argument of the constructor named like an instance variable assigns
        // that, and hides its name in the constructor.
        if let Some(constructor) = &state.constructor {
            for param in &constructor.params {
                if let Some(s) = param.name.as_ref().and_then(|name| scoped.get(name))
                    && s.member.is_variable
                    && !s.member.is_static
                {
                    note(s, start_of(&constructor.span), "assign", &param.span);
                }
            }
        }

        for part in parts_of(state) {
            let next = places.partition_point(|&place| place < part.start);
            if part.start >= last.start || places.get(next).is_none_or(|&place| place >= part.end) {
                continue;
            }
            walk_free(part.root, &mut |used, scopes| {
                match used {
                    FreeUse::Name {
                        name,
                        span,
                        is_assigned,
                    } => {
                        // A name of the other side, which this code may not use at
                        // all, is found by the other checks.
                        if let Some(s) = scoped.get(name)
                            && s.member.is_static == part.is_static
                            && !scopes.has(name)
                        {
                            let verb = if is_assigned { "assign" } else { "use" };
                            note(s, part.start, verb, span);
                        }
                    }
                    FreeUse::Call(call) => {
                        let target = class_side_target(call).expect("a call of a variable");
                        // A member hides what is bound around it, and so does what
                        // `this` is.
                        if has_statics
                            && (own_names.contains(target) || state.name.as_ref() == Some(target))
                            && *target != this_name
                            && !scoped.contains_key(target)
                            && !scopes.has(target)
                            && let Some((member, _)) = info.state_reached_by(call)
                            && let Some(s) = scoped.get(&member)
                        {
                            note(s, part.start, "use", call.span());
                        }
                    }
                }
                ControlFlow::Continue(())
            });
        }

        self.deferred_order_problems.extend(found);
    }
}
