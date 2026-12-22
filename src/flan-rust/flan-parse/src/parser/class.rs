//! Class statements, class expressions, member declarations, and constructor
//! desugaring for [`Parser`], mirroring JS `LanguageParser.#parseClassRest`,
//! `#parseInstanceVarRest`, `#parseMemberRest`, `#instanceConstructorOf`, and
//! `#checkInitializerNames`.

use std::collections::{HashMap, HashSet};

use flan_ast::{
    AssignStmt, BlockResult, CallArg, ClassDef, ClassVarDecl, Expr, FnDef, GuardRef, ParamDecl,
    ParamKind, Statement,
};
use flan_fval1::internal::word_form_ahead;
use flan_util::{Span, Wtf8Buf, Wtf8String};

use crate::check::push_expr_children;
use crate::lexer::{FlanToken, FlanTokenKind, LineModeState};

use super::{
    BinderKind, DeclKind, ParseError, ParseFrame, Parser, PrimaryResult, Ret, Step, Task,
    reference_text_of,
};

/// Active member being parsed inside a [`ParseFrame::ClassBody`].
pub(super) enum ClassMemberPending {
    /// Parsing an instance variable's `= <expr>` initializer.
    InstanceVarInit {
        var: Box<ClassVarDecl>,
        var_pos: usize,
        member_start: usize,
    },
    /// Parsing the class's `constructor(...) ...`.
    Constructor { kw_pos: usize },
    /// Parsing a `public` (or `final public`) method.
    Method { is_final: bool },
    /// Parsing a private helper `fn` function.
    Helper { kw_pos: usize, marked_unused: bool },
    /// Idle (not waiting for a member sub-parse).
    None,
}

/// Accumulated state while iteratively parsing a class body `{ ... }`.
pub(super) struct ClassBodyState {
    pub(super) first_pos: usize,
    pub(super) first_word: &'static str,
    pub(super) is_final: bool,
    pub(super) name: Option<Wtf8String>,
    pub(super) name_span: Option<Span>,
    pub(super) superclass: Box<Expr>,
    pub(super) open_brace_pos: usize,
    pub(super) saved_line_mode: LineModeState,
    pub(super) outer_this: bool,
    pub(super) outer_in_class: bool,
    pub(super) vars: Vec<ClassVarDecl>,
    pub(super) var_inits: Vec<AssignStmt>,
    pub(super) var_init_from: Option<usize>,
    pub(super) implicit_inits: HashSet<Wtf8String>,
    pub(super) constructor: Option<FnDef>,
    pub(super) methods: Vec<FnDef>,
    pub(super) final_method_names: Vec<Wtf8String>,
    pub(super) funcs: Vec<FnDef>,
    pub(super) pending: ClassMemberPending,
}

impl<'a> Parser<'a> {
    pub(super) fn start_class(
        &mut self,
        first: &FlanToken,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let first_pos = first.pos;
        let first_word_str = first.text(self.src());
        let is_final = first_word_str == "final";
        let first_word: &'static str = if is_final { "final" } else { "class" };

        if is_final {
            self.lexer.end_at_line_breaks();
            let kw = self.lexer.next_token()?;
            if !kw.is_word(self.src(), "class") {
                return Err(self.mismatch(&kw, "`class`"));
            }
        }

        self.lexer.end_at_line_breaks();
        let peeked = self.lexer.peek_token()?;
        let (name, name_span) = if peeked.is_punct("{") || peeked.is_word(self.src(), "extends") {
            (None, None)
        } else {
            let name_tok = self.lexer.next_token()?;
            let valid_start = matches!(name_tok.kind, FlanTokenKind::Word { .. })
                || (name_tok.is_punct("#") && word_form_ahead(self.lexer.inner(), "ident"));
            if !valid_start {
                return Err(self.mismatch(&name_tok, "a class's name, `extends`, or `{`"));
            }
            let n = self.name_from(&name_tok, true)?;
            self.check_not_block_name(&n, name_tok.pos)?;
            let sp = self.span_from(name_tok.pos);
            (Some(n), Some(sp))
        };

        self.lexer.end_at_line_breaks();
        if self.lexer.peek_token()?.is_word(self.src(), "extends") {
            self.lexer.next_token()?;
            self.lexer.end_at_line_breaks();
            stack.push(ParseFrame::ClassExtends {
                first_pos,
                first_word,
                is_final,
                name,
                name_span,
            });
            return Ok(Step::Call(Task::Operand {
                in_list: false,
                closer: Some("{"),
                comma_ends: false,
                given: None,
            }));
        }

        // With no `extends`, the superclass is an unspanned reference to `Object`.
        let superclass = Box::new(Expr::Var {
            name: Wtf8String::from("Object"),
            span: Span::default(),
        });

        self.open_class_body(
            first_pos, first_word, is_final, name, name_span, superclass, stack,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn resume_class_extends(
        &mut self,
        first_pos: usize,
        first_word: &'static str,
        is_final: bool,
        name: Option<Wtf8String>,
        name_span: Option<Span>,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let Ret::Operand(operand) = ret else {
            unreachable!();
        };
        if operand.operator.is_some() {
            let next = self.lexer.next_token()?;
            return Err(self.mismatch(&next, "`{`"));
        }
        self.check_not_bare(operand.bare_form)?;
        self.lexer.end_at_line_breaks();
        self.open_class_body(
            first_pos,
            first_word,
            is_final,
            name,
            name_span,
            Box::new(operand.expr),
            stack,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn open_class_body(
        &mut self,
        first_pos: usize,
        first_word: &'static str,
        is_final: bool,
        name: Option<Wtf8String>,
        name_span: Option<Span>,
        superclass: Box<Expr>,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let open_brace = self.expect_punct("{", None)?;
        let saved_line_mode = self.lexer.save_line_mode();

        // Push the class's own name scope, then an empty member scope, matching
        // `LanguageParser.#parseClassRest`.
        let own_name = name
            .clone()
            .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
        let prev_declared = std::mem::take(&mut self.declared);
        self.outer_scopes.push(prev_declared);
        self.declared.insert(own_name, DeclKind::Class);
        let own_scope = std::mem::take(&mut self.declared);
        self.outer_scopes.push(own_scope);

        let outer_this = self.this_allowed;
        let outer_in_class = self.in_class;
        self.this_allowed = false;
        self.in_class = true;
        self.nesting += 1;

        let state = ClassBodyState {
            first_pos,
            first_word,
            is_final,
            name,
            name_span,
            superclass,
            open_brace_pos: open_brace.pos,
            saved_line_mode,
            outer_this,
            outer_in_class,
            vars: Vec::new(),
            var_inits: Vec::new(),
            var_init_from: None,
            implicit_inits: HashSet::new(),
            constructor: None,
            methods: Vec::new(),
            final_method_names: Vec::new(),
            funcs: Vec::new(),
            pending: ClassMemberPending::None,
        };

        self.advance_class_body(state, stack)
    }

    pub(super) fn resume_class_body(
        &mut self,
        mut state: ClassBodyState,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        self.this_allowed = false;

        fn take_fn_def(expr: &mut Expr) -> FnDef {
            let Expr::Fn(fn_box) = expr else {
                unreachable!();
            };
            std::mem::replace(
                fn_box.as_mut(),
                FnDef {
                    name: None,
                    name_span: None,
                    params: Vec::new(),
                    result_guard: None,
                    result_opt: false,
                    unused: false,
                    binds_own_name: false,
                    body: Box::new(Expr::Void {
                        span: Span::default(),
                    }),
                    span: Span::default(),
                },
            )
        }

        let pending = std::mem::replace(&mut state.pending, ClassMemberPending::None);
        match pending {
            ClassMemberPending::None => unreachable!(),
            ClassMemberPending::InstanceVarInit {
                mut var,
                var_pos,
                member_start,
            } => {
                let Ret::Expr(init_pe) = ret else {
                    unreachable!();
                };
                let span = self.span_from(member_start);
                let decl_kind = if var.optional {
                    DeclKind::InstanceVarOpt
                } else {
                    DeclKind::InstanceVar
                };
                self.declared.insert(var.name.clone(), decl_kind);
                state.var_init_from.get_or_insert(member_start);
                state.var_inits.push(AssignStmt {
                    name: var.name.clone(),
                    name_span: var.name_span.clone(),
                    optional_span: var.optional.then(|| self.span_from(var_pos)),
                    op: None,
                    value: init_pe.expr,
                    span: span.clone(),
                });
                var.span = span;
                state.vars.push(*var);
            }
            ClassMemberPending::Constructor { kw_pos } => {
                let Ret::Primary(mut pr) = ret else {
                    unreachable!();
                };
                let ctor = take_fn_def(&mut pr.expr);
                if let Expr::Block {
                    breaker: Some(b), ..
                } = ctor.body.as_ref()
                    && b.as_str() == Some("break return")
                {
                    return Err(self.syn_msg(kw_pos, "Cannot use `return` in a constructor."));
                }
                state.constructor = Some(ctor);
            }
            ClassMemberPending::Method { is_final } => {
                let Ret::Primary(mut pr) = ret else {
                    unreachable!();
                };
                let method = take_fn_def(&mut pr.expr);
                if is_final && let Some(ref mname) = method.name {
                    state.final_method_names.push(mname.clone());
                }
                state.methods.push(method);
            }
            ClassMemberPending::Helper {
                kw_pos,
                marked_unused,
            } => {
                let Ret::Primary(mut pr) = ret else {
                    unreachable!();
                };
                let mut func = take_fn_def(&mut pr.expr);
                let fname = func.name.clone().expect("helper function has name");
                if self.declared.contains_key(&fname) {
                    return Err(self.syn_msg(
                        kw_pos,
                        format!("Cannot declare `{}` twice.", reference_text_of(&fname)),
                    ));
                }
                self.declared.insert(fname, DeclKind::Function);
                func.unused = marked_unused;
                state.funcs.push(func);
            }
        }

        self.consume_class_member_end()?;
        self.advance_class_body(state, stack)
    }

    fn consume_class_member_end(&mut self) -> Result<(), ParseError> {
        self.lexer.end_at_line_breaks();
        let after = self.lexer.peek_token()?;
        if after.is_punct(";") {
            self.lexer.next_token()?;
        } else if after.kind != FlanTokenKind::End && !after.is_punct("}") {
            return Err(self.mismatch(&after, "end of statement or `}`"));
        }
        Ok(())
    }

    fn check_static_not_after(&self, word: &str, next: &FlanToken) -> Result<(), ParseError> {
        if next.is_word(self.src(), "static") {
            return Err(self.syn_msg(
                next.pos,
                format!(
                    "Cannot use `static` after `{word}`: it comes first, as in `static {word}`."
                ),
            ));
        }
        Ok(())
    }

    fn advance_class_body(
        &mut self,
        mut state: ClassBodyState,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        loop {
            self.lexer.skip_whitespace()?;
            self.lexer.end_at_line_breaks();

            let mut token = self.lexer.next_token()?;
            if token.is_punct("}") {
                return self.finish_class_body(state);
            }
            if token.kind == FlanTokenKind::DocComment {
                return Err(ParseError::Unsupported(
                    "Doc comments (`---`) are not supported yet.".into(),
                ));
            }

            let marked_unused = if token.is_word(self.src(), "unused") {
                let pos = token.pos;
                token = self.lexer.next_token()?;
                Some(pos)
            } else {
                None
            };

            let member_start = token.pos;
            let word = if matches!(token.kind, FlanTokenKind::Word { .. }) {
                Some(token.text(self.src()))
            } else {
                None
            };

            match word {
                Some("const" | "let") => {
                    let word_str: &'static str = if word == Some("let") { "let" } else { "const" };
                    let mutable = word_str == "let";
                    self.lexer.end_at_line_breaks();
                    let name_mark = self.consume_punct("?")?;
                    let name_tok = self.lexer.next_token()?;
                    self.check_static_not_after(word_str, &name_tok)?;
                    let var_name = self.name_from(&name_tok, true)?;
                    self.check_not_block_name(&var_name, name_tok.pos)?;
                    if self.declared.contains_key(&var_name) {
                        return Err(self.syn_msg(
                            name_tok.pos,
                            format!("Cannot declare `{}` twice.", reference_text_of(&var_name)),
                        ));
                    }
                    let name_span = self.span_from(name_tok.pos);
                    let (guard, opt) =
                        self.parse_binding_guard(name_mark.as_ref(), BinderKind::Declaration)?;

                    let var = ClassVarDecl {
                        name: var_name.clone(),
                        name_span: name_span.clone(),
                        optional: opt,
                        mutable,
                        guard,
                        unused: marked_unused.is_some(),
                        member_class: false,
                        span: self.span_from(member_start),
                    };

                    if self.consume_punct("=")?.is_some() {
                        self.lexer.end_at_line_breaks();
                        self.lexer.skip_to_token()?;
                        self.this_allowed = true;
                        state.pending = ClassMemberPending::InstanceVarInit {
                            var: Box::new(var),
                            var_pos: name_tok.pos,
                            member_start,
                        };
                        stack.push(ParseFrame::ClassBody(Box::new(state)));
                        return Ok(Step::Call(Task::Expr {
                            in_list: true,
                            closer: Some("}"),
                            comma_ends: false,
                            given: None,
                        }));
                    }

                    let decl_kind = if opt {
                        DeclKind::InstanceVarOpt
                    } else {
                        DeclKind::InstanceVar
                    };
                    self.declared.insert(var_name.clone(), decl_kind);

                    if mutable && opt {
                        // `let ?x` (or `let x :: ?G`) starts holding `void` via
                        // an implicit initializer unless bound by a constructor arg.
                        state.implicit_inits.insert(var_name.clone());
                        state.var_init_from.get_or_insert(member_start);
                        state.var_inits.push(AssignStmt {
                            name: var_name,
                            name_span,
                            optional_span: Some(var.span.clone()),
                            op: None,
                            value: Expr::Block {
                                breaker: None,
                                statements: Vec::new(),
                                result: None,
                                span: Span::default(),
                            },
                            span: var.span.clone(),
                        });
                    }

                    state.vars.push(var);
                    self.consume_class_member_end()?;
                }
                Some("static") => {
                    return Err(ParseError::Unsupported(
                        "Static class members are not supported yet.".into(),
                    ));
                }
                Some("constructor") if self.lexer.peek_token()?.is_punct("(") => {
                    if let Some(pos) = marked_unused {
                        return Err(self.unused_not_definition(pos));
                    }
                    if state.constructor.is_some() {
                        return Err(self
                            .syn_msg(member_start, "Cannot define a class's constructor twice."));
                    }
                    self.this_allowed = true;
                    state.pending = ClassMemberPending::Constructor {
                        kw_pos: member_start,
                    };
                    stack.push(ParseFrame::ClassBody(Box::new(state)));
                    return self.start_member_fn(member_start, true, None, false, stack);
                }
                Some("public") => {
                    if let Some(pos) = marked_unused {
                        return Err(self.unused_not_definition(pos));
                    }
                    self.lexer.end_at_line_breaks();
                    let next = self.lexer.peek_token()?;
                    self.check_static_not_after("public", &next)?;
                    if next.is_word(self.src(), "final") {
                        return Err(self.syn_msg(
                            next.pos,
                            "Cannot use `final` after `public`: it comes first, as in `final public`.",
                        ));
                    }
                    let (mname, mspan) = self.parse_member_name()?;
                    self.this_allowed = true;
                    state.pending = ClassMemberPending::Method { is_final: false };
                    stack.push(ParseFrame::ClassBody(Box::new(state)));
                    return self.start_member_fn(
                        member_start,
                        false,
                        Some((mname, mspan)),
                        false,
                        stack,
                    );
                }
                Some("fn") => {
                    self.lexer.end_at_line_breaks();
                    let next = self.lexer.peek_token()?;
                    self.check_static_not_after("fn", &next)?;
                    if next.is_word(self.src(), "final") {
                        return Err(self.syn_msg(
                            next.pos,
                            "Cannot use `final` after `fn`: it comes first, as in `final fn`.",
                        ));
                    }
                    if self.name_ahead_else_none()?.is_none() {
                        return Err(self.mismatch(&next, "an identifier"));
                    }
                    self.this_allowed = true;
                    state.pending = ClassMemberPending::Helper {
                        kw_pos: member_start,
                        marked_unused: marked_unused.is_some(),
                    };
                    stack.push(ParseFrame::ClassBody(Box::new(state)));
                    return self.start_member_fn(member_start, false, None, false, stack);
                }
                Some("final") => {
                    if let Some(pos) = marked_unused {
                        return Err(self.unused_not_definition(pos));
                    }
                    self.lexer.end_at_line_breaks();
                    let next = self.lexer.peek_token()?;
                    self.check_static_not_after("final", &next)?;
                    if next.is_word(self.src(), "class") {
                        return Err(ParseError::Unsupported(
                            "Member classes are not supported yet.".into(),
                        ));
                    } else if next.is_word(self.src(), "public") {
                        let pub_tok = self.lexer.next_token()?;
                        self.lexer.end_at_line_breaks();
                        let after_pub = self.lexer.peek_token()?;
                        self.check_static_not_after("public", &after_pub)?;
                        if after_pub.is_word(self.src(), "final") {
                            return Err(self.syn_msg(
                                after_pub.pos,
                                "Cannot use `final` after `public`: it comes first, as in `final public`.",
                            ));
                        }
                        let (mname, mspan) = self.parse_member_name()?;
                        self.this_allowed = true;
                        state.pending = ClassMemberPending::Method { is_final: true };
                        stack.push(ParseFrame::ClassBody(Box::new(state)));
                        return self.start_member_fn(
                            pub_tok.pos,
                            false,
                            Some((mname, mspan)),
                            false,
                            stack,
                        );
                    } else {
                        return Err(self.mismatch(&next, "`public` or `class` after `final`"));
                    }
                }
                Some("class") => {
                    return Err(ParseError::Unsupported(
                        "Member classes are not supported yet.".into(),
                    ));
                }
                _ => {
                    return Err(self.mismatch(
                        &token,
                        "a class member (`const`, `let`, `constructor`, `public`, `fn`, `class`, `final`, or `static`) or `}`",
                    ));
                }
            }
        }
    }

    fn finish_class_body(&mut self, mut state: ClassBodyState) -> Result<Step, ParseError> {
        self.lexer
            .restore_line_mode(state.saved_line_mode, state.open_brace_pos);
        self.nesting -= 1;
        self.this_allowed = state.outer_this;
        self.in_class = state.outer_in_class;
        self.declared = self
            .outer_scopes
            .pop()
            .expect("balanced class member scope");
        self.declared = self.outer_scopes.pop().expect("balanced class name scope");

        // Drop implicit `let ?x` initializers when a constructor parameter binds `x`.
        if !state.implicit_inits.is_empty()
            && let Some(ref ctor) = state.constructor
        {
            let arg_names: HashSet<&Wtf8String> =
                ctor.params.iter().filter_map(|p| p.name.as_ref()).collect();
            state.var_inits.retain(|st| {
                !(state.implicit_inits.contains(&st.name) && arg_names.contains(&st.name))
            });
        }

        // Validate that initializers and member guards do not reference constructor
        // arguments or constructor-assigned instance variables (`#checkInitializerNames`).
        if let Some(ref ctor) = state.constructor
            && (!state.var_inits.is_empty() || state.vars.iter().any(|v| v.guard.is_some()))
        {
            self.check_initializer_names(&state.var_inits, ctor, &state.vars)?;
        }

        let class_span = self.span_from(state.first_pos);
        let var_span = match (state.var_inits.first(), state.var_inits.last()) {
            (Some(first), Some(last)) => {
                match (first.span.start, last.span.start, last.span.length) {
                    (Some(s), Some(ls), Some(ll)) => Some(Span {
                        path: None,
                        start: Some(s),
                        length: Some((ls + ll).saturating_sub(s)),
                    }),
                    _ => Some(class_span.clone()),
                }
            }
            _ => None,
        };

        let instance_constructor = self.build_instance_constructor(
            state.constructor,
            &state.vars,
            state.var_inits,
            var_span,
            &class_span,
        )?;

        let def = ClassDef {
            name: state.name,
            name_span: state.name_span,
            is_final: state.is_final,
            unused: false,
            superclass: state.superclass,
            instance_vars: state.vars,
            instance_constructor: Box::new(instance_constructor),
            instance_methods: state.methods,
            final_method_names: state.final_method_names,
            instance_funcs: state.funcs,
            span: class_span,
        };

        Ok(Step::Done(Ret::Primary(PrimaryResult {
            expr: Expr::Class(Box::new(def)),
            prefix_op: None,
            bare_form: Some((state.first_word, state.first_pos)),
        })))
    }

    fn fresh_name(&self, base: &str) -> Wtf8String {
        let mut candidate = Wtf8String::from(base);
        let mut i = 2usize;
        while self.ident_names.contains(&candidate) {
            candidate = Wtf8String::from(format!("{base} {i}"));
            i += 1;
        }
        candidate
    }

    fn check_initializer_names(
        &self,
        inits: &[AssignStmt],
        ctor: &FnDef,
        vars: &[ClassVarDecl],
    ) -> Result<(), ParseError> {
        let init_names: HashSet<&Wtf8String> = inits.iter().map(|s| &s.name).collect();
        let ivar_names: HashSet<&Wtf8String> = vars
            .iter()
            .filter(|v| !v.member_class)
            .map(|v| &v.name)
            .collect();
        let arg_decls: HashSet<&Wtf8String> = ctor
            .params
            .iter()
            .filter_map(|p| p.name.as_ref())
            .filter(|n| !init_names.contains(*n))
            .collect();

        if arg_decls.is_empty() {
            return Ok(());
        }

        for v in vars {
            if let Some(ref g) = v.guard
                && arg_decls.contains(&g.name)
            {
                let shown = reference_text_of(&g.name);
                let msg = if ivar_names.contains(&g.name) {
                    format!(
                        "Cannot use instance variable `{shown}` in a guard: only the constructor assigns it."
                    )
                } else {
                    format!(
                        "Cannot use `{shown}` in a guard: the constructor declares an argument of that name."
                    )
                };
                let cp = g.span.start.or(v.span.start).unwrap_or(0);
                return Err(self.syn_msg_cp(cp, msg));
            }
        }

        for init in inits {
            if let Some((ref_name, ref_span)) = first_free_occurrence_in(&init.value, &arg_decls) {
                let shown = reference_text_of(&ref_name);
                let msg = if !ivar_names.contains(&ref_name) {
                    format!(
                        "Cannot use `{shown}` in an instance variable's initializer: the constructor declares an argument of that name."
                    )
                } else {
                    format!(
                        "Cannot use instance variable `{shown}` in an initializer: only the constructor assigns it."
                    )
                };
                let cp = ref_span.start.or(init.span.start).unwrap_or(0);
                return Err(self.syn_msg_cp(cp, msg));
            }
        }

        Ok(())
    }

    fn build_instance_constructor(
        &self,
        construct: Option<FnDef>,
        vars: &[ClassVarDecl],
        var_inits: Vec<AssignStmt>,
        var_span: Option<Span>,
        class_span: &Span,
    ) -> Result<FnDef, ParseError> {
        let wrap_inits = |sets: Vec<AssignStmt>,
                          inits: Vec<AssignStmt>,
                          body: Expr,
                          span: Span,
                          result_opt: bool|
         -> Expr {
            if sets.is_empty() && inits.is_empty() {
                body
            } else {
                let mut stmts: Vec<Statement> = Vec::with_capacity(sets.len() + inits.len());
                for s in sets {
                    stmts.push(Statement::Assign(Box::new(s)));
                }
                for s in inits {
                    stmts.push(Statement::Assign(Box::new(s)));
                }
                Expr::Block {
                    breaker: None,
                    statements: stmts,
                    result: Some(BlockResult {
                        optional: result_opt,
                        expr: Box::new(body),
                        span: span.clone(),
                    }),
                    span,
                }
            }
        };

        let Some(ctor) = construct else {
            // Synthesize default constructor passing all args & keywords to `super(...)`.
            let args_name = self.fresh_name("new args");
            let kw_name = self.fresh_name("new keywords");
            let pass = Expr::SuperConstruct {
                args: vec![
                    CallArg::Spread {
                        expr: Box::new(Expr::Var {
                            name: args_name.clone(),
                            span: Span::default(),
                        }),
                        span: Span::default(),
                    },
                    CallArg::KeywordSpread {
                        expr: Box::new(Expr::Var {
                            name: kw_name.clone(),
                            span: Span::default(),
                        }),
                        span: Span::default(),
                    },
                ],
                span: Span::default(),
            };
            let body = Expr::Block {
                breaker: None,
                statements: vec![Statement::Expr(Box::new(pass))],
                result: None,
                span: Span::default(),
            };
            let full = wrap_inits(
                Vec::new(),
                var_inits,
                body,
                var_span.unwrap_or_else(|| class_span.clone()),
                true,
            );
            return Ok(FnDef {
                name: None,
                name_span: None,
                params: vec![
                    ParamDecl {
                        name: Some(args_name),
                        name_span: None,
                        kind: ParamKind::Rest,
                        guard: None,
                        unused: false,
                        span: Span::default(),
                    },
                    ParamDecl {
                        name: Some(kw_name),
                        name_span: None,
                        kind: ParamKind::KeywordRest,
                        guard: None,
                        unused: false,
                        span: Span::default(),
                    },
                ],
                result_guard: None,
                result_opt: true,
                unused: false,
                binds_own_name: false,
                body: Box::new(full),
                span: class_span.clone(),
            });
        };

        let ivars: HashMap<&Wtf8String, &ClassVarDecl> = vars
            .iter()
            .filter(|v| !v.member_class)
            .map(|v| (&v.name, v))
            .collect();
        let init_spans: HashMap<&Wtf8String, &Span> =
            var_inits.iter().map(|s| (&s.name, &s.span)).collect();

        let mut ctor = ctor;
        let ctor_params = std::mem::take(&mut ctor.params);
        let ctor_body = std::mem::replace(
            &mut ctor.body,
            Box::new(Expr::Void {
                span: Span::default(),
            }),
        );
        let ctor_span = ctor.span.clone();
        let ctor_result_opt = ctor.result_opt;

        let mut sets: Vec<AssignStmt> = Vec::new();
        let mut new_params: Vec<ParamDecl> = Vec::with_capacity(ctor_params.len());

        for mut param in ctor_params {
            let Some(ref pname) = param.name else {
                new_params.push(param);
                continue;
            };
            let Some(&var) = ivars.get(pname) else {
                new_params.push(param);
                continue;
            };

            let opt = matches!(
                param.kind,
                ParamKind::Optional | ParamKind::OptionalKeyword { .. }
            );
            let err_cp = param.span.start.or(ctor_span.start).unwrap_or(0);

            if opt && !var.optional {
                let kw = if var.mutable { "let" } else { "const" };
                let shown = reference_text_of(pname);
                let opt_form = match &var.guard {
                    None => format!("?{shown}"),
                    Some(g) => format!("{shown} :: ?{}", reference_text_of(&g.name)),
                };
                return Err(self.syn_msg_cp(
                    err_cp,
                    format!(
                        "Cannot bind instance variable `{shown}` to an optional argument: declare it `{kw} {opt_form}`."
                    ),
                ));
            }
            if param.unused {
                return Err(self.syn_msg_cp(
                    err_cp,
                    format!(
                        "Cannot mark `{}` unused: it is used.",
                        reference_text_of(pname)
                    ),
                ));
            }
            if var.mutable
                && let Some(&init_sp) = init_spans.get(pname)
            {
                let cp = init_sp.start.or(ctor_span.start).unwrap_or(0);
                return Err(self.syn_msg_cp(
                    cp,
                    format!(
                        "Cannot assign instance variable `{}` twice.",
                        reference_text_of(pname)
                    ),
                ));
            }

            let mut base_buf = Wtf8Buf::new();
            base_buf.push_str("arg ");
            base_buf.push_wtf8(pname);
            let base_str = base_buf.into_string();
            let mut renamed = base_str.clone();
            let mut suffix = 2usize;
            while self.ident_names.contains(&renamed) {
                let mut cand = Wtf8Buf::new();
                cand.push_wtf8(&base_str);
                cand.push_str(&format!(" {suffix}"));
                renamed = cand.into_string();
                suffix += 1;
            }

            sets.push(AssignStmt {
                name: pname.clone(),
                name_span: var.name_span.clone(),
                optional_span: opt.then(Span::default),
                op: None,
                value: Expr::Var {
                    name: renamed.clone(),
                    span: Span::default(),
                },
                span: Span::default(),
            });

            param.name = Some(renamed);
            new_params.push(param);
        }

        // Only wrap with a synthesized `super()` when the constructor does not
        // already call `super(...)` (`LanguageParser.#instanceConstructorOf`).
        let explicit_super = crate::class_checks::calls_super(&ctor_body);
        let body = if explicit_super {
            *ctor_body
        } else {
            Expr::Block {
                breaker: None,
                statements: vec![Statement::Expr(Box::new(Expr::SuperConstruct {
                    args: Vec::new(),
                    span: Span::default(),
                }))],
                result: Some(BlockResult {
                    optional: ctor_result_opt,
                    expr: ctor_body,
                    span: ctor_span.clone(),
                }),
                span: ctor_span.clone(),
            }
        };

        let has_inits = !sets.is_empty() || !var_inits.is_empty();
        let full = wrap_inits(
            sets,
            var_inits,
            body,
            ctor_span.clone(),
            if explicit_super {
                ctor_result_opt
            } else {
                true
            },
        );
        let fn_result_opt = if explicit_super && !has_inits {
            ctor_result_opt
        } else {
            true
        };

        Ok(FnDef {
            name: None,
            name_span: None,
            params: new_params,
            result_guard: None,
            result_opt: fn_result_opt,
            unused: false,
            binds_own_name: false,
            body: Box::new(full),
            span: ctor_span,
        })
    }
}

/// Iterative walk finding the first free variable occurrence in `root` whose
/// name is in `targets` (mirroring `FreeVariables.occurrencesOf`).
fn first_free_occurrence_in(
    root: &Expr,
    targets: &HashSet<&Wtf8String>,
) -> Option<(Wtf8String, Span)> {
    enum Work<'a> {
        Expr(&'a Expr),
        Stmt(&'a Statement),
        FnDef(&'a FnDef),
        Guard(&'a GuardRef),
        Shadow(Wtf8String),
        PushScope,
        PopScope,
    }

    let mut scopes: Vec<HashSet<Wtf8String>> = vec![HashSet::new()];
    let mut stack: Vec<Work<'_>> = vec![Work::Expr(root)];

    let is_shadowed =
        |name: &Wtf8String, scopes: &[HashSet<Wtf8String>]| scopes.iter().any(|s| s.contains(name));

    while let Some(item) = stack.pop() {
        match item {
            Work::PushScope => scopes.push(HashSet::new()),
            Work::PopScope => {
                scopes.pop();
            }
            Work::Shadow(n) => {
                if let Some(top) = scopes.last_mut() {
                    top.insert(n);
                }
            }
            Work::Guard(g) => {
                if targets.contains(&g.name) && !is_shadowed(&g.name, &scopes) {
                    return Some((g.name.clone(), g.span.clone()));
                }
            }
            Work::FnDef(f) => {
                stack.push(Work::PopScope);
                stack.push(Work::Expr(&f.body));
                for p in &f.params {
                    if let Some(ref n) = p.name {
                        stack.push(Work::Shadow(n.clone()));
                    }
                }
                if f.binds_own_name {
                    let own = f
                        .name
                        .clone()
                        .unwrap_or_else(|| Wtf8String::from("(anonymous)"));
                    stack.push(Work::Shadow(own));
                }
                stack.push(Work::PushScope);
                if let Some(ref rg) = f.result_guard {
                    match rg {
                        flan_ast::ResultGuard::Guard(g)
                        | flan_ast::ResultGuard::Optional { guard: g, .. } => {
                            stack.push(Work::Guard(g));
                        }
                        flan_ast::ResultGuard::Void(_) => {}
                    }
                }
                for p in f.params.iter().rev() {
                    if let Some(ref g) = p.guard {
                        stack.push(Work::Guard(g));
                    }
                }
            }
            Work::Stmt(stmt) => match stmt {
                Statement::Const(c) => {
                    stack.push(Work::Shadow(c.name.clone()));
                    stack.push(Work::Expr(&c.value));
                    if let Some(ref g) = c.guard {
                        stack.push(Work::Guard(g));
                    }
                }
                Statement::Let(l) => {
                    stack.push(Work::Shadow(l.name.clone()));
                    if let Some(ref v) = l.value {
                        stack.push(Work::Expr(v));
                    }
                    if let Some(ref g) = l.guard {
                        stack.push(Work::Guard(g));
                    }
                }
                Statement::Assign(a) => {
                    stack.push(Work::Expr(&a.value));
                }
                Statement::Fn(f) => stack.push(Work::FnDef(f)),
                Statement::Class(c) => {
                    push_class_free_work(c, &mut stack);
                }
                Statement::Expr(e) => stack.push(Work::Expr(e)),
            },
            Work::Expr(expr) => match expr {
                Expr::Var { name, span } => {
                    if targets.contains(name) && !is_shadowed(name, &scopes) {
                        return Some((name.clone(), span.clone()));
                    }
                }
                Expr::Literal { .. } | Expr::Void { .. } => {}
                Expr::Block {
                    breaker,
                    statements,
                    result,
                    ..
                } => {
                    stack.push(Work::PopScope);
                    if let Some(res) = result {
                        stack.push(Work::Expr(&res.expr));
                    }
                    // Declare fn/class runs in this block before visiting their bodies.
                    let mut i = statements.len();
                    while i > 0 {
                        i -= 1;
                        if matches!(statements[i], Statement::Fn(_) | Statement::Class(_)) {
                            let end = i + 1;
                            while i > 0
                                && matches!(
                                    statements[i - 1],
                                    Statement::Fn(_) | Statement::Class(_)
                                )
                            {
                                i -= 1;
                            }
                            for s in statements[i..end].iter().rev() {
                                stack.push(Work::Stmt(s));
                            }
                            for s in &statements[i..end] {
                                match s {
                                    Statement::Fn(f) => {
                                        if let Some(ref n) = f.name {
                                            stack.push(Work::Shadow(n.clone()));
                                        }
                                    }
                                    Statement::Class(c) => {
                                        if let Some(ref n) = c.name {
                                            stack.push(Work::Shadow(n.clone()));
                                        }
                                    }
                                    _ => {}
                                }
                            }
                        } else {
                            stack.push(Work::Stmt(&statements[i]));
                        }
                    }
                    if let Some(b) = breaker {
                        stack.push(Work::Shadow(b.clone()));
                    }
                    stack.push(Work::PushScope);
                }
                Expr::Fn(f) => stack.push(Work::FnDef(f)),
                Expr::Class(c) => {
                    push_class_free_work(c, &mut stack);
                }
                Expr::Try(t) => {
                    if let Some(ref fin) = t.finally_block {
                        stack.push(Work::Expr(fin));
                    }
                    if let Some(ref h) = t.handler {
                        stack.push(Work::PopScope);
                        stack.push(Work::Expr(h));
                        if let Some(ref cb) = t.catch_binding {
                            stack.push(Work::Shadow(cb.name.clone()));
                        }
                        stack.push(Work::PushScope);
                    }
                    stack.push(Work::Expr(&t.body));
                }
                other => push_expr_children(other, &mut stack, Work::Expr),
            },
        }
    }

    fn push_class_free_work<'a>(c: &'a ClassDef, stack: &mut Vec<Work<'a>>) {
        stack.push(Work::PopScope);
        for f in c.instance_funcs.iter().rev() {
            stack.push(Work::FnDef(f));
        }
        for m in c.instance_methods.iter().rev() {
            stack.push(Work::FnDef(m));
        }
        stack.push(Work::FnDef(&c.instance_constructor));
        for v in c.instance_vars.iter().rev() {
            if let Some(ref g) = v.guard {
                stack.push(Work::Guard(g));
            }
        }
        for f in &c.instance_funcs {
            if let Some(ref n) = f.name {
                stack.push(Work::Shadow(n.clone()));
            }
        }
        for v in &c.instance_vars {
            stack.push(Work::Shadow(v.name.clone()));
        }
        stack.push(Work::Shadow(c.own_name()));
        stack.push(Work::Shadow(Wtf8String::from("this")));
        stack.push(Work::Shadow(Wtf8String::from("super")));
        stack.push(Work::Shadow(Wtf8String::from("class")));
        stack.push(Work::PushScope);
        stack.push(Work::Expr(&c.superclass));
    }

    None
}
