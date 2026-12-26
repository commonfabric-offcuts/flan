//! Class statements, class expressions, member declarations, and constructor
//! desugaring for [`Parser`], mirroring JS `LanguageParser.#parseClassRest`,
//! `#parseInstanceVarRest`, `#parseMemberRest`, `#instanceConstructorOf`, and
//! `#checkInitializerNames`.

use std::collections::{HashMap, HashSet};

use flan_ast::{
    ArrayIndexedValue, ArrayItem, AssignStmt, BlockResult, CallArg, ClassDef, ClassVarDecl, Expr,
    FnDef, GuardRef, KeywordArgValue, MessageName, ParamDecl, ParamKind, PickleTag, RecordEntry,
    RecordKey, RecordValue, ResultGuard, Statement,
};
use flan_fval1::internal::word_form_ahead;
use flan_util::{FlanStringAtom, FlanStringAtomBuf, Span};

use crate::class_checks::CLASS_METHOD_NAMES;
use crate::lexer::{FlanToken, FlanTokenKind, LineModeState};

use super::{
    BinderKind, ClassScope, DeclKind, ParseError, ParseFrame, Parser, PrimaryResult, Ret,
    ReturnContext, Step, Task, reference_text_of,
};

/// Active member being parsed inside a [`ParseFrame::ClassBody`].
pub(super) enum ClassMemberPending {
    /// Parsing an instance or static variable's `= <expr>` initializer.
    VarInit {
        var: Box<ClassVarDecl>,
        var_pos: usize,
        member_start: usize,
        is_static: bool,
    },
    /// Parsing a `static { ... }` block.
    StaticBlock {
        kw_pos: usize,
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
    /// Parsing the class's `constructor(...) ...`.
    Constructor,
    /// Parsing a `public` (or `final public`, or `static [final] public`) method.
    Method { is_final: bool, is_static: bool },
    /// Parsing a private helper `fn` (or `static fn`) function.
    Helper {
        marked_unused: bool,
        is_static: bool,
    },
    /// Parsing a member class (`[static] [final] class Name ...`).
    MemberClass {
        kw_pos: usize,
        member_start: usize,
        marked_unused: bool,
        is_static: bool,
    },
    /// Idle (not waiting for a member sub-parse).
    None,
}

/// Accumulated state while iteratively parsing a class body `{ ... }`.
pub(super) struct ClassBodyState {
    pub(super) first_pos: usize,
    pub(super) first_word: &'static str,
    pub(super) is_final: bool,
    pub(super) name: Option<FlanStringAtom>,
    pub(super) name_span: Option<Span>,
    pub(super) doc: Option<FlanStringAtom>,
    pub(super) superclass: Box<Expr>,
    pub(super) open_brace_pos: usize,
    pub(super) saved_line_mode: LineModeState,
    pub(super) outer_this: bool,
    pub(super) outer_in_class: bool,
    pub(super) vars: Vec<ClassVarDecl>,
    pub(super) var_inits: Vec<AssignStmt>,
    pub(super) var_init_from: Option<usize>,
    pub(super) implicit_inits: HashSet<FlanStringAtom>,
    pub(super) constructor: Option<FnDef>,
    pub(super) methods: Vec<FnDef>,
    pub(super) final_method_names: Vec<FlanStringAtom>,
    pub(super) funcs: Vec<FnDef>,
    pub(super) static_vars: Vec<ClassVarDecl>,
    pub(super) static_inits: Vec<AssignStmt>,
    pub(super) static_init_from: Option<usize>,
    pub(super) static_block: Option<(Expr, Span)>,
    pub(super) static_methods: Vec<FnDef>,
    pub(super) static_final_method_names: Vec<FlanStringAtom>,
    pub(super) static_funcs: Vec<FnDef>,
    pub(super) pending: ClassMemberPending,
}

impl<'a> Parser<'a> {
    pub(super) fn start_class(
        &mut self,
        first: &FlanToken,
        doc: Option<FlanStringAtom>,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        // The class's own parts are read in line mode, whatever is around it.
        let saved_line_mode = self.lexer.save_line_mode();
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
        let peeked = self.lexer.peek_token();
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
            self.check_statement_name(first_pos, &n, name_tok.pos)?;
            let sp = self.span_from(name_tok.pos);
            (Some(n), Some(sp))
        };

        self.lexer.end_at_line_breaks();
        if self.lexer.peek_token().is_word(self.src(), "extends") {
            self.lexer.next_token()?;
            self.lexer.end_at_line_breaks();
            stack.push(ParseFrame::ClassExtends {
                first_pos,
                first_word,
                is_final,
                name,
                name_span,
                doc,
                saved_line_mode,
            });
            return Ok(Step::Call(Task::Operand {
                in_list: false,
                closer: Some("{"),
                comma_ends: false,
                given: None,
            }));
        }

        // With no `extends`, the superclass is an unspanned reference to `Object`.
        let obj_name = FlanStringAtom::from("Object");
        self.record_var_ref(&obj_name, first_pos);
        let superclass = Box::new(Expr::Var {
            name: obj_name,
            span: Span::default(),
        });

        self.open_class_body(
            first_pos,
            first_word,
            is_final,
            name,
            name_span,
            doc,
            saved_line_mode,
            superclass,
            stack,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn resume_class_extends(
        &mut self,
        first_pos: usize,
        first_word: &'static str,
        is_final: bool,
        name: Option<FlanStringAtom>,
        name_span: Option<Span>,
        doc: Option<FlanStringAtom>,
        saved_line_mode: LineModeState,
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
            doc,
            saved_line_mode,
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
        name: Option<FlanStringAtom>,
        name_span: Option<Span>,
        doc: Option<FlanStringAtom>,
        saved_line_mode: LineModeState,
        superclass: Box<Expr>,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let open_brace = self.expect_punct("{", None)?;

        // Push the class's own name scope, then an empty member scope, matching
        // `LanguageParser.#parseClassRest`.
        let own_name = name
            .clone()
            .unwrap_or_else(|| FlanStringAtom::from("(anonymous)"));
        self.decl_scopes.push_scope();
        self.decl_scopes.insert(own_name, DeclKind::Class);
        self.decl_scopes.push_scope();
        self.class_scopes.push(ClassScope {
            start: open_brace.pos,
            depth: self.decl_scopes.depth(),
            assignments: Vec::new(),
        });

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
            doc,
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
            static_vars: Vec::new(),
            static_inits: Vec::new(),
            static_init_from: None,
            static_block: None,
            static_methods: Vec::new(),
            static_final_method_names: Vec::new(),
            static_funcs: Vec::new(),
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
                    doc: None,
                    result_doc: None,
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
            ClassMemberPending::VarInit {
                mut var,
                var_pos,
                member_start,
                is_static,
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
                self.decl_scopes.insert(var.name.clone(), decl_kind);
                let assign = AssignStmt {
                    name: var.name.clone(),
                    name_span: var.name_span.clone(),
                    optional_span: var.optional.then(|| self.span_from(var_pos)),
                    op: None,
                    value: init_pe.expr,
                    span: span.clone(),
                };
                var.span = span;
                if is_static {
                    state.static_init_from.get_or_insert(member_start);
                    state.static_inits.push(assign);
                    state.static_vars.push(*var);
                } else {
                    state.var_init_from.get_or_insert(member_start);
                    state.var_inits.push(assign);
                    state.vars.push(*var);
                }
            }
            ClassMemberPending::StaticBlock {
                kw_pos,
                open_brace_pos,
                saved_line_mode,
            } => {
                let Ret::Body(body) = ret else {
                    unreachable!();
                };
                self.lexer
                    .restore_line_mode(saved_line_mode, open_brace_pos);
                let ret_ctx = self.return_uses.pop().expect("balanced return context");
                if ret_ctx.used {
                    return Err(self.syn_msg(kw_pos, "Cannot use `return` in a static block."));
                }
                let block_expr = Expr::Block {
                    breaker: None,
                    statements: body.statements,
                    result: body.result,
                    span: self.span_from(open_brace_pos),
                };
                let static_block_span = self.span_from(kw_pos);
                state.static_block = Some((block_expr, static_block_span));
            }
            ClassMemberPending::Constructor => {
                let Ret::Primary(mut pr) = ret else {
                    unreachable!();
                };
                let ctor = take_fn_def(&mut pr.expr);
                state.constructor = Some(ctor);
            }
            ClassMemberPending::Method {
                is_final,
                is_static,
            } => {
                let Ret::Primary(mut pr) = ret else {
                    unreachable!();
                };
                let method = take_fn_def(&mut pr.expr);
                if is_static {
                    if is_final && let Some(ref mname) = method.name {
                        state.static_final_method_names.push(mname.clone());
                    }
                    state.static_methods.push(method);
                } else {
                    if is_final && let Some(ref mname) = method.name {
                        state.final_method_names.push(mname.clone());
                    }
                    state.methods.push(method);
                }
            }
            ClassMemberPending::Helper {
                marked_unused,
                is_static,
            } => {
                let Ret::Primary(mut pr) = ret else {
                    unreachable!();
                };
                let mut func = take_fn_def(&mut pr.expr);
                let fname = func.name.clone().expect("helper function has name");
                self.decl_scopes.insert(fname, DeclKind::Function);
                func.unused = marked_unused;
                if is_static {
                    state.static_funcs.push(func);
                } else {
                    state.funcs.push(func);
                }
            }
            ClassMemberPending::MemberClass {
                kw_pos,
                member_start,
                marked_unused,
                is_static,
            } => {
                let Ret::Primary(mut pr) = ret else {
                    unreachable!();
                };
                let Expr::Class(ref cls) = pr.expr else {
                    unreachable!();
                };
                let Some(member_name) = cls.name.clone() else {
                    return Err(
                        self.syn_msg(kw_pos, "Cannot declare a member class without a name.")
                    );
                };
                let cls_name_span = cls.name_span.clone();
                if self.decl_scopes.contains_in_current(&member_name) {
                    return Err(self.syn_msg(
                        kw_pos,
                        format!(
                            "Cannot declare `{}` twice.",
                            reference_text_of(&member_name)
                        ),
                    ));
                }
                self.decl_scopes
                    .insert(member_name.clone(), DeclKind::Class);
                let span = self.span_from(member_start);
                let name_span = cls_name_span.unwrap_or_else(|| span.clone());
                let var = ClassVarDecl {
                    name: member_name.clone(),
                    name_span: name_span.clone(),
                    optional: false,
                    mutable: false,
                    guard: None,
                    doc: None,
                    unused: marked_unused,
                    member_class: true,
                    span: span.clone(),
                };
                let cls_expr = std::mem::replace(
                    &mut pr.expr,
                    Expr::Void {
                        span: Span::default(),
                    },
                );
                let assign = AssignStmt {
                    name: member_name,
                    name_span,
                    optional_span: None,
                    op: None,
                    value: cls_expr,
                    span,
                };
                if is_static {
                    state.static_init_from.get_or_insert(member_start);
                    state.static_inits.push(assign);
                    state.static_vars.push(var);
                } else {
                    state.var_init_from.get_or_insert(member_start);
                    state.var_inits.push(assign);
                    state.vars.push(var);
                }
            }
        }

        self.consume_class_member_end()?;
        self.advance_class_body(state, stack)
    }

    fn consume_class_member_end(&mut self) -> Result<(), ParseError> {
        self.lexer.end_at_line_breaks();
        let after = self.lexer.peek_token();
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
            let doc_tok = if let FlanTokenKind::DocComment(doc) = token.kind {
                let doc_pos = token.pos;
                self.check_doc_attachment(&doc, doc_pos)?;
                token = self.next_after_doc(doc_pos)?;
                Some((doc, doc_pos))
            } else {
                None
            };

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
                    if self.decl_scopes.contains_in_current(&var_name) {
                        return Err(self.syn_msg(
                            name_tok.pos,
                            format!("Cannot declare `{}` twice.", reference_text_of(&var_name)),
                        ));
                    }
                    self.check_not_namespace(
                        &var_name,
                        name_tok.pos,
                        self.class_scopes.last().map(|s| s.start),
                    )?;
                    let name_span = self.span_from(name_tok.pos);
                    let (guard, opt) =
                        self.parse_binding_guard(name_mark.as_ref(), BinderKind::Declaration)?;

                    let member_doc = if self.keep_docs {
                        doc_tok.map(|(d, _)| FlanStringAtom::from(d.text))
                    } else {
                        None
                    };
                    let var = ClassVarDecl {
                        name: var_name.clone(),
                        name_span: name_span.clone(),
                        optional: opt,
                        mutable,
                        guard,
                        doc: member_doc,
                        unused: marked_unused.is_some(),
                        member_class: false,
                        span: self.span_from(member_start),
                    };

                    if self.consume_punct("=")?.is_some() {
                        self.lexer.end_at_line_breaks();
                        self.lexer.skip_to_token()?;
                        self.this_allowed = true;
                        state.pending = ClassMemberPending::VarInit {
                            var: Box::new(var),
                            var_pos: name_tok.pos,
                            member_start,
                            is_static: false,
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
                    self.decl_scopes.insert(var_name.clone(), decl_kind);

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
                    self.lexer.end_at_line_breaks();
                    let next = self.lexer.next_token()?;
                    let next_word = if matches!(next.kind, FlanTokenKind::Word { .. }) {
                        Some(next.text(self.src()))
                    } else {
                        None
                    };
                    match next_word {
                        Some("const" | "let") => {
                            let word_str: &'static str = if next_word == Some("let") {
                                "let"
                            } else {
                                "const"
                            };
                            let mutable = word_str == "let";
                            self.lexer.end_at_line_breaks();
                            let name_mark = self.consume_punct("?")?;
                            let name_tok = self.lexer.next_token()?;
                            self.check_static_not_after(word_str, &name_tok)?;
                            let var_name = self.name_from(&name_tok, true)?;
                            self.check_not_block_name(&var_name, name_tok.pos)?;
                            if self.decl_scopes.contains_in_current(&var_name) {
                                return Err(self.syn_msg(
                                    name_tok.pos,
                                    format!(
                                        "Cannot declare `{}` twice.",
                                        reference_text_of(&var_name)
                                    ),
                                ));
                            }
                            self.check_not_namespace(
                                &var_name,
                                name_tok.pos,
                                self.class_scopes.last().map(|s| s.start),
                            )?;
                            let name_span = self.span_from(name_tok.pos);
                            let (guard, opt) = self
                                .parse_binding_guard(name_mark.as_ref(), BinderKind::Declaration)?;
                            let member_doc = if self.keep_docs {
                                doc_tok.map(|(d, _)| FlanStringAtom::from(d.text))
                            } else {
                                None
                            };
                            let var = ClassVarDecl {
                                name: var_name.clone(),
                                name_span: name_span.clone(),
                                optional: opt,
                                mutable,
                                guard,
                                doc: member_doc,
                                unused: marked_unused.is_some(),
                                member_class: false,
                                span: self.span_from(member_start),
                            };
                            if self.consume_punct("=")?.is_some() {
                                self.lexer.end_at_line_breaks();
                                self.lexer.skip_to_token()?;
                                self.this_allowed = true;
                                state.pending = ClassMemberPending::VarInit {
                                    var: Box::new(var),
                                    var_pos: name_tok.pos,
                                    member_start,
                                    is_static: true,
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
                            self.decl_scopes.insert(var_name.clone(), decl_kind);
                            if mutable && opt {
                                state.static_init_from.get_or_insert(member_start);
                                state.static_inits.push(AssignStmt {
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
                            state.static_vars.push(var);
                            self.consume_class_member_end()?;
                        }
                        None if next.is_punct("{") => {
                            if let Some((_, dpos)) = doc_tok {
                                return Err(self.doc_comment_not_expected(dpos));
                            }
                            if let Some(pos) = marked_unused {
                                return Err(self.unused_not_definition(pos));
                            }
                            if state.static_block.is_some() {
                                return Err(self.syn_msg(
                                    member_start,
                                    "Cannot define a class's static block twice.",
                                ));
                            }
                            let saved_line_mode = self.lexer.save_line_mode();
                            self.return_uses.push(ReturnContext {
                                used: false,
                                result_kind: None,
                                constructor_pos: None,
                                static_block_pos: Some(member_start),
                            });
                            self.this_allowed = true;
                            state.pending = ClassMemberPending::StaticBlock {
                                kw_pos: member_start,
                                open_brace_pos: next.pos,
                                saved_line_mode,
                            };
                            stack.push(ParseFrame::ClassBody(Box::new(state)));
                            return Ok(Step::Call(Task::BlockBody {
                                closer: Some("}"),
                                result_kind: None,
                            }));
                        }
                        Some("public") => {
                            if let Some(pos) = marked_unused {
                                return Err(self.unused_not_definition(pos));
                            }
                            self.lexer.end_at_line_breaks();
                            let after_pub = self.lexer.peek_token();
                            self.check_static_not_after("public", &after_pub)?;
                            if after_pub.is_word(self.src(), "final") {
                                return Err(self.syn_msg(
                                    after_pub.pos,
                                    "Cannot use `final` after `public`: it comes first, as in `final public`.",
                                ));
                            }
                            let (mname, mspan) = self.parse_member_name()?;
                            self.this_allowed = true;
                            state.pending = ClassMemberPending::Method {
                                is_final: false,
                                is_static: true,
                            };
                            stack.push(ParseFrame::ClassBody(Box::new(state)));
                            return self.start_member_fn(
                                next.pos,
                                false,
                                Some((mname, mspan)),
                                false,
                                doc_tok,
                                stack,
                            );
                        }
                        Some("fn") => {
                            self.lexer.end_at_line_breaks();
                            let after_fn = self.lexer.peek_token();
                            self.check_static_not_after("fn", &after_fn)?;
                            if after_fn.is_word(self.src(), "final") {
                                return Err(self.syn_msg(
                                    after_fn.pos,
                                    "Cannot use `final` after `fn`: it comes first, as in `final fn`.",
                                ));
                            }
                            if self.name_ahead_else_none()?.is_none() {
                                return Err(self.mismatch(&after_fn, "an identifier"));
                            }
                            self.this_allowed = true;
                            self.member_start = Some(next.pos);
                            state.pending = ClassMemberPending::Helper {
                                marked_unused: marked_unused.is_some(),
                                is_static: true,
                            };
                            stack.push(ParseFrame::ClassBody(Box::new(state)));
                            return self
                                .start_member_fn(next.pos, false, None, false, doc_tok, stack);
                        }
                        Some("class") => {
                            self.lexer.end_at_line_breaks();
                            let after_cls = self.lexer.peek_token();
                            self.check_static_not_after("class", &after_cls)?;
                            let member_doc = if self.keep_docs {
                                doc_tok.map(|(d, _)| FlanStringAtom::from(d.text))
                            } else {
                                None
                            };
                            self.this_allowed = true;
                            self.member_start = Some(next.pos);
                            state.pending = ClassMemberPending::MemberClass {
                                kw_pos: next.pos,
                                member_start,
                                marked_unused: marked_unused.is_some(),
                                is_static: true,
                            };
                            stack.push(ParseFrame::ClassBody(Box::new(state)));
                            return Ok(Step::Call(Task::Class {
                                first: next,
                                doc: member_doc,
                            }));
                        }
                        Some("final") => {
                            if let Some(pos) = marked_unused {
                                return Err(self.unused_not_definition(pos));
                            }
                            self.lexer.end_at_line_breaks();
                            let after_fin = self.lexer.peek_token();
                            self.check_static_not_after("final", &after_fin)?;
                            if after_fin.is_word(self.src(), "class") {
                                let member_doc = if self.keep_docs {
                                    doc_tok.map(|(d, _)| FlanStringAtom::from(d.text))
                                } else {
                                    None
                                };
                                self.this_allowed = true;
                                self.member_start = Some(next.pos);
                                state.pending = ClassMemberPending::MemberClass {
                                    kw_pos: next.pos,
                                    member_start,
                                    marked_unused: false,
                                    is_static: true,
                                };
                                stack.push(ParseFrame::ClassBody(Box::new(state)));
                                return Ok(Step::Call(Task::Class {
                                    first: next,
                                    doc: member_doc,
                                }));
                            } else if after_fin.is_word(self.src(), "public") {
                                let pub_tok = self.lexer.next_token()?;
                                self.lexer.end_at_line_breaks();
                                let after_pub = self.lexer.peek_token();
                                self.check_static_not_after("public", &after_pub)?;
                                if after_pub.is_word(self.src(), "final") {
                                    return Err(self.syn_msg(
                                        after_pub.pos,
                                        "Cannot use `final` after `public`: it comes first, as in `final public`.",
                                    ));
                                }
                                let (mname, mspan) = self.parse_member_name()?;
                                self.this_allowed = true;
                                state.pending = ClassMemberPending::Method {
                                    is_final: true,
                                    is_static: true,
                                };
                                stack.push(ParseFrame::ClassBody(Box::new(state)));
                                return self.start_member_fn(
                                    pub_tok.pos,
                                    false,
                                    Some((mname, mspan)),
                                    false,
                                    doc_tok,
                                    stack,
                                );
                            } else {
                                return Err(
                                    self.mismatch(&after_fin, "`public` or `class` after `final`")
                                );
                            }
                        }
                        _ => {
                            return Err(self.mismatch(
                                &next,
                                "a static member (`const`, `let`, `public`, `fn`, `class`, `final`, or `{`) after `static`",
                            ));
                        }
                    }
                }
                Some("constructor") if self.lexer.peek_token().is_punct("(") => {
                    if let Some(pos) = marked_unused {
                        return Err(self.unused_not_definition(pos));
                    }
                    if state.constructor.is_some() {
                        return Err(self
                            .syn_msg(member_start, "Cannot define a class's constructor twice."));
                    }
                    self.this_allowed = true;
                    state.pending = ClassMemberPending::Constructor;
                    stack.push(ParseFrame::ClassBody(Box::new(state)));
                    return self.start_member_fn(member_start, true, None, false, doc_tok, stack);
                }
                Some("public") => {
                    if let Some(pos) = marked_unused {
                        return Err(self.unused_not_definition(pos));
                    }
                    self.lexer.end_at_line_breaks();
                    let next = self.lexer.peek_token();
                    self.check_static_not_after("public", &next)?;
                    if next.is_word(self.src(), "final") {
                        return Err(self.syn_msg(
                            next.pos,
                            "Cannot use `final` after `public`: it comes first, as in `final public`.",
                        ));
                    }
                    let (mname, mspan) = self.parse_member_name()?;
                    self.this_allowed = true;
                    state.pending = ClassMemberPending::Method {
                        is_final: false,
                        is_static: false,
                    };
                    stack.push(ParseFrame::ClassBody(Box::new(state)));
                    return self.start_member_fn(
                        member_start,
                        false,
                        Some((mname, mspan)),
                        false,
                        doc_tok,
                        stack,
                    );
                }
                Some("fn") => {
                    self.lexer.end_at_line_breaks();
                    let next = self.lexer.peek_token();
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
                    self.member_start = Some(member_start);
                    state.pending = ClassMemberPending::Helper {
                        marked_unused: marked_unused.is_some(),
                        is_static: false,
                    };
                    stack.push(ParseFrame::ClassBody(Box::new(state)));
                    return self.start_member_fn(member_start, false, None, false, doc_tok, stack);
                }
                Some("final") => {
                    if let Some(pos) = marked_unused {
                        return Err(self.unused_not_definition(pos));
                    }
                    self.lexer.end_at_line_breaks();
                    let next = self.lexer.peek_token();
                    self.check_static_not_after("final", &next)?;
                    if next.is_word(self.src(), "class") {
                        let member_doc = if self.keep_docs {
                            doc_tok.map(|(d, _)| FlanStringAtom::from(d.text))
                        } else {
                            None
                        };
                        self.this_allowed = true;
                        self.member_start = Some(member_start);
                        state.pending = ClassMemberPending::MemberClass {
                            kw_pos: member_start,
                            member_start,
                            marked_unused: false,
                            is_static: false,
                        };
                        stack.push(ParseFrame::ClassBody(Box::new(state)));
                        return self.start_class(&token, member_doc, stack);
                    } else if next.is_word(self.src(), "public") {
                        let pub_tok = self.lexer.next_token()?;
                        self.lexer.end_at_line_breaks();
                        let after_pub = self.lexer.peek_token();
                        self.check_static_not_after("public", &after_pub)?;
                        if after_pub.is_word(self.src(), "final") {
                            return Err(self.syn_msg(
                                after_pub.pos,
                                "Cannot use `final` after `public`: it comes first, as in `final public`.",
                            ));
                        }
                        let (mname, mspan) = self.parse_member_name()?;
                        self.this_allowed = true;
                        state.pending = ClassMemberPending::Method {
                            is_final: true,
                            is_static: false,
                        };
                        stack.push(ParseFrame::ClassBody(Box::new(state)));
                        return self.start_member_fn(
                            pub_tok.pos,
                            false,
                            Some((mname, mspan)),
                            false,
                            doc_tok,
                            stack,
                        );
                    } else {
                        return Err(self.mismatch(&next, "`public` or `class` after `final`"));
                    }
                }
                Some("class") => {
                    self.lexer.end_at_line_breaks();
                    let next = self.lexer.peek_token();
                    self.check_static_not_after("class", &next)?;
                    let member_doc = if self.keep_docs {
                        doc_tok.map(|(d, _)| FlanStringAtom::from(d.text))
                    } else {
                        None
                    };
                    self.this_allowed = true;
                    self.member_start = Some(member_start);
                    state.pending = ClassMemberPending::MemberClass {
                        kw_pos: member_start,
                        member_start,
                        marked_unused: marked_unused.is_some(),
                        is_static: false,
                    };
                    stack.push(ParseFrame::ClassBody(Box::new(state)));
                    return Ok(Step::Call(Task::Class {
                        first: token,
                        doc: member_doc,
                    }));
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
        let scope = self
            .class_scopes
            .pop()
            .expect("balanced class_scopes stack");
        for assignment in scope.assignments {
            if let Some(member_kind) = self.decl_scopes.get_in_current(&assignment.name) {
                self.check_assignable(
                    &assignment.text,
                    Some(member_kind),
                    assignment.first_pos,
                    assignment.mark_pos,
                )?;
            } else if let Some(around) = self.class_scopes.last_mut()
                && assignment.depth < around.depth
            {
                around.assignments.push(assignment);
            } else {
                self.check_assignable(
                    &assignment.text,
                    assignment.kind,
                    assignment.first_pos,
                    assignment.mark_pos,
                )?;
            }
        }

        self.lexer
            .restore_line_mode(state.saved_line_mode, state.open_brace_pos);
        self.nesting -= 1;
        self.this_allowed = state.outer_this;
        self.in_class = state.outer_in_class;
        self.decl_scopes.pop_scope();
        self.decl_scopes.pop_scope();

        // Drop implicit `let ?x` initializers when a constructor parameter binds `x`.
        if !state.implicit_inits.is_empty()
            && let Some(ref ctor) = state.constructor
        {
            let arg_names: HashSet<&FlanStringAtom> =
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
            self.check_initializer_names(&state.var_inits, ctor, &state.vars);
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

        let static_span = match (state.static_inits.first(), state.static_inits.last()) {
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
        );
        let static_constructor =
            build_static_constructor(state.static_block, state.static_inits, static_span);

        let def = ClassDef {
            name: state.name,
            name_span: state.name_span,
            is_final: state.is_final,
            doc: state.doc,
            unused: false,
            superclass: state.superclass,
            instance_vars: state.vars,
            instance_constructor: Box::new(instance_constructor),
            instance_methods: state.methods,
            final_method_names: state.final_method_names,
            instance_funcs: state.funcs,
            static_vars: state.static_vars,
            static_constructor: Box::new(static_constructor),
            static_methods: state.static_methods,
            static_final_method_names: state.static_final_method_names,
            static_funcs: state.static_funcs,
            span: class_span,
        };
        if def.has_statics() {
            self.has_class_with_statics = true;
        }

        Ok(Step::Done(Ret::Primary(PrimaryResult {
            expr: Expr::Class(Box::new(def)),
            prefix_op: None,
            bare_form: Some((state.first_word, state.first_pos)),
        })))
    }

    fn fresh_name(&self, base: &str) -> FlanStringAtom {
        let mut candidate = FlanStringAtom::from(base);
        let mut i = 2usize;
        while self.ident_names.contains(&candidate) {
            candidate = FlanStringAtom::from(format!("{base} {i}"));
            i += 1;
        }
        candidate
    }

    fn check_initializer_names(
        &mut self,
        inits: &[AssignStmt],
        ctor: &FnDef,
        vars: &[ClassVarDecl],
    ) {
        let init_names: HashSet<&FlanStringAtom> = inits.iter().map(|s| &s.name).collect();
        let ivar_names: HashSet<&FlanStringAtom> = vars
            .iter()
            .filter(|v| !v.member_class)
            .map(|v| &v.name)
            .collect();
        let arg_decls: HashSet<&FlanStringAtom> = ctor
            .params
            .iter()
            .filter_map(|p| p.name.as_ref())
            .filter(|n| !init_names.contains(*n))
            .collect();

        if arg_decls.is_empty() {
            return;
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
                self.note_class_problem(cp, msg);
            }
        }

        let ivar_arg_decls: HashSet<&FlanStringAtom> = arg_decls
            .iter()
            .copied()
            .filter(|n| ivar_names.contains(*n))
            .collect();

        for init in inits {
            let is_member = matches!(init.value, Expr::Class(_));
            let maybe_has_arg_ref = match (init.span.start, init.span.length) {
                (Some(s), Some(l)) => self.any_var_ref_in_cp_range(&arg_decls, s, s + l),
                _ => true,
            };
            if maybe_has_arg_ref
                && let Some((ref_name, ref_span)) =
                    first_free_occurrence_in(&init.value, &arg_decls)
            {
                if !ivar_names.contains(&ref_name) {
                    let shown = reference_text_of(&ref_name);
                    let where_text = if is_member {
                        format!("member class `{}`", reference_text_of(&init.name))
                    } else {
                        "an instance variable's initializer".to_string()
                    };
                    let cp = ref_span.start.or(init.span.start).unwrap_or(0);
                    self.note_class_problem(
                        cp,
                        format!(
                            "Cannot use `{shown}` in {where_text}: the constructor declares an argument of that name."
                        ),
                    );
                } else if !is_member {
                    let shown = reference_text_of(&ref_name);
                    let cp = ref_span.start.or(init.span.start).unwrap_or(0);
                    self.note_class_problem(
                        cp,
                        format!(
                            "Cannot use instance variable `{shown}` in an initializer: only the constructor assigns it."
                        ),
                    );
                }
            }

            if !ivar_arg_decls.is_empty()
                && maybe_has_arg_ref
                && let Expr::Class(ref mcls) = init.value
            {
                let own_name = mcls.own_name();
                let own_static: HashSet<&FlanStringAtom> = mcls
                    .static_vars
                    .iter()
                    .map(|v| &v.name)
                    .chain(mcls.static_funcs.iter().filter_map(|f| f.name.as_ref()))
                    .collect();
                let mut first_problem: Option<(usize, String)> = None;
                let check_fn_guards =
                    |f: &FnDef,
                     skip_own_static: bool,
                     first_problem: &mut Option<(usize, String)>| {
                        for p in &f.params {
                            if let Some(ref g) = p.guard
                                && ivar_arg_decls.contains(&g.name)
                                && g.name != own_name
                                && (!skip_own_static || !own_static.contains(&g.name))
                                && first_problem.is_none()
                            {
                                let cp = g.span.start.or(init.span.start).unwrap_or(0);
                                *first_problem = Some((
                                    cp,
                                    format!(
                                        "Cannot use instance variable `{}` as member class `{}` is made: only the constructor assigns it.",
                                        reference_text_of(&g.name),
                                        reference_text_of(&init.name),
                                    ),
                                ));
                            }
                        }
                        if let Some(ref rg) = f.result_guard {
                            let g = match rg {
                                ResultGuard::Guard(g) | ResultGuard::Optional { guard: g, .. } => {
                                    Some(g)
                                }
                                ResultGuard::Void(_) => None,
                            };
                            if let Some(g) = g
                                && ivar_arg_decls.contains(&g.name)
                                && g.name != own_name
                                && (!skip_own_static || !own_static.contains(&g.name))
                                && first_problem.is_none()
                            {
                                let cp = g.span.start.or(init.span.start).unwrap_or(0);
                                *first_problem = Some((
                                    cp,
                                    format!(
                                        "Cannot use instance variable `{}` as member class `{}` is made: only the constructor assigns it.",
                                        reference_text_of(&g.name),
                                        reference_text_of(&init.name),
                                    ),
                                ));
                            }
                        }
                    };

                check_fn_guards(&mcls.instance_constructor, false, &mut first_problem);
                for m in &mcls.instance_methods {
                    check_fn_guards(m, false, &mut first_problem);
                }
                for f in &mcls.instance_funcs {
                    check_fn_guards(f, false, &mut first_problem);
                }

                // Superclass and static constructor run as the member class is made.
                let mut make_targets: HashSet<&FlanStringAtom> = HashSet::new();
                for &n in &ivar_arg_decls {
                    if n != &own_name && !own_static.contains(n) {
                        make_targets.insert(n);
                    }
                }
                if !make_targets.is_empty() {
                    if first_problem.is_none()
                        && let Some((ref_name, ref_span)) =
                            first_free_occurrence_in(&mcls.superclass, &make_targets)
                    {
                        let cp = ref_span.start.or(init.span.start).unwrap_or(0);
                        first_problem = Some((
                            cp,
                            format!(
                                "Cannot use instance variable `{}` as member class `{}` is made: only the constructor assigns it.",
                                reference_text_of(&ref_name),
                                reference_text_of(&init.name),
                            ),
                        ));
                    }
                    if first_problem.is_none()
                        && let Some((ref_name, ref_span)) =
                            first_free_occurrence_in(&mcls.static_constructor.body, &make_targets)
                    {
                        let cp = ref_span.start.or(init.span.start).unwrap_or(0);
                        first_problem = Some((
                            cp,
                            format!(
                                "Cannot use instance variable `{}` as member class `{}` is made: only the constructor assigns it.",
                                reference_text_of(&ref_name),
                                reference_text_of(&init.name),
                            ),
                        ));
                    }
                    for sv in &mcls.static_vars {
                        if first_problem.is_none()
                            && let Some(ref g) = sv.guard
                            && make_targets.contains(&g.name)
                        {
                            let cp = g.span.start.or(init.span.start).unwrap_or(0);
                            first_problem = Some((
                                cp,
                                format!(
                                    "Cannot use instance variable `{}` as member class `{}` is made: only the constructor assigns it.",
                                    reference_text_of(&g.name),
                                    reference_text_of(&init.name),
                                ),
                            ));
                        }
                    }
                    for sm in &mcls.static_methods {
                        check_fn_guards(sm, true, &mut first_problem);
                    }
                    for sf in &mcls.static_funcs {
                        check_fn_guards(sf, true, &mut first_problem);
                    }
                }
                if let Some((cp, msg)) = first_problem {
                    self.note_class_problem(cp, msg);
                }
            }
        }
    }

    fn build_instance_constructor(
        &mut self,
        construct: Option<FnDef>,
        vars: &[ClassVarDecl],
        var_inits: Vec<AssignStmt>,
        var_span: Option<Span>,
        class_span: &Span,
    ) -> FnDef {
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
                args_span: Span::default(),
                is_synthesized_pass: true,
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
            return FnDef {
                name: None,
                name_span: None,
                params: vec![
                    ParamDecl {
                        name: Some(args_name),
                        name_span: None,
                        kind: ParamKind::Rest,
                        guard: None,
                        doc: None,
                        unused: false,
                        span: Span::default(),
                    },
                    ParamDecl {
                        name: Some(kw_name),
                        name_span: None,
                        kind: ParamKind::KeywordRest,
                        guard: None,
                        doc: None,
                        unused: false,
                        span: Span::default(),
                    },
                ],
                result_guard: None,
                result_opt: true,
                doc: None,
                result_doc: None,
                unused: false,
                binds_own_name: false,
                body: Box::new(full),
                span: class_span.clone(),
            };
        };

        let ivars: HashMap<&FlanStringAtom, &ClassVarDecl> = vars
            .iter()
            .filter(|v| !v.member_class)
            .map(|v| (&v.name, v))
            .collect();
        let init_spans: HashMap<&FlanStringAtom, &Span> =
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
                self.note_class_problem(
                    err_cp,
                    format!(
                        "Cannot bind instance variable `{shown}` to an optional argument: declare it `{kw} {opt_form}`."
                    ),
                );
            } else if param.unused {
                self.note_unused_problem(
                    err_cp,
                    format!(
                        "Cannot mark `{}` unused: it is used.",
                        reference_text_of(pname)
                    ),
                );
            } else if var.mutable
                && let Some(&init_sp) = init_spans.get(pname)
            {
                let cp = init_sp.start.or(ctor_span.start).unwrap_or(0);
                self.note_class_problem(
                    cp,
                    format!(
                        "Cannot assign instance variable `{}` twice.",
                        reference_text_of(pname)
                    ),
                );
            }

            let mut base_buf = FlanStringAtomBuf::new();
            base_buf.push_str("arg ");
            base_buf.push_string(pname);
            let base_str = base_buf.into_atom();
            let mut renamed = base_str.clone();
            let mut suffix = 2usize;
            while self.ident_names.contains(&renamed) {
                let mut cand = FlanStringAtomBuf::new();
                cand.push_string(&base_str);
                cand.push_str(&format!(" {suffix}"));
                renamed = cand.into_atom();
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
        let explicit_super = calls_super(&ctor_body);
        let body = if explicit_super {
            *ctor_body
        } else {
            Expr::Block {
                breaker: None,
                statements: vec![Statement::Expr(Box::new(Expr::SuperConstruct {
                    args: Vec::new(),
                    args_span: Span::default(),
                    is_synthesized_pass: false,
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

        FnDef {
            name: None,
            name_span: None,
            params: new_params,
            result_guard: None,
            result_opt: fn_result_opt,
            doc: ctor.doc.take(),
            result_doc: ctor.result_doc.take(),
            unused: false,
            binds_own_name: false,
            body: Box::new(full),
            span: ctor_span,
        }
    }
}

/// Iterative walk finding the first free variable occurrence in `root` whose
/// name is in `targets` (mirroring `FreeVariables.occurrencesOf`).
fn first_free_occurrence_in(
    root: &Expr,
    targets: &HashSet<&FlanStringAtom>,
) -> Option<(FlanStringAtom, Span)> {
    enum Work<'a> {
        Expr(&'a Expr),
        Stmt(&'a Statement),
        FnDef(&'a FnDef),
        Guard(&'a GuardRef),
        Shadow(FlanStringAtom),
        PushScope,
        PopScope,
    }

    let mut scopes: Vec<HashSet<FlanStringAtom>> = vec![HashSet::new()];
    let mut stack: Vec<Work<'_>> = vec![Work::Expr(root)];

    let is_shadowed = |name: &FlanStringAtom, scopes: &[HashSet<FlanStringAtom>]| {
        scopes.iter().any(|s| s.contains(name))
    };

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
                        .unwrap_or_else(|| FlanStringAtom::from("(anonymous)"));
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
                Expr::GuardCheck { expr, guard, .. } => {
                    stack.push(Work::Guard(&guard.guard));
                    stack.push(Work::Expr(expr));
                }
                other => push_expr_children(other, &mut stack, Work::Expr),
            },
        }
    }

    fn push_class_free_work<'a>(c: &'a ClassDef, stack: &mut Vec<Work<'a>>) {
        stack.push(Work::PopScope);
        for f in c.static_funcs.iter().rev() {
            stack.push(Work::FnDef(f));
        }
        for m in c.static_methods.iter().rev() {
            stack.push(Work::FnDef(m));
        }
        for f in c.instance_funcs.iter().rev() {
            stack.push(Work::FnDef(f));
        }
        for m in c.instance_methods.iter().rev() {
            stack.push(Work::FnDef(m));
        }
        stack.push(Work::FnDef(&c.static_constructor));
        stack.push(Work::FnDef(&c.instance_constructor));
        for v in c.static_vars.iter().rev() {
            if let Some(ref g) = v.guard {
                stack.push(Work::Guard(g));
            }
        }
        for v in c.instance_vars.iter().rev() {
            if let Some(ref g) = v.guard {
                stack.push(Work::Guard(g));
            }
        }
        for f in &c.static_funcs {
            if let Some(ref n) = f.name {
                stack.push(Work::Shadow(n.clone()));
            }
        }
        for v in &c.static_vars {
            stack.push(Work::Shadow(v.name.clone()));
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
        stack.push(Work::Shadow(FlanStringAtom::from("this")));
        stack.push(Work::Shadow(FlanStringAtom::from("super")));
        stack.push(Work::Shadow(FlanStringAtom::from("class")));
        stack.push(Work::PushScope);
        stack.push(Work::Expr(&c.superclass));
    }

    None
}

/// Builds a class's `static_constructor` (`FnDef`), mirroring JS
/// `LanguageParser.#staticConstructorOf`.
fn build_static_constructor(
    static_block: Option<(Expr, Span)>,
    static_inits: Vec<AssignStmt>,
    static_span: Option<Span>,
) -> FnDef {
    let stmts: Vec<Statement> = static_inits
        .into_iter()
        .map(|s| Statement::Assign(Box::new(s)))
        .collect();
    match static_block {
        None => {
            let span = if stmts.is_empty() {
                Span::default()
            } else {
                static_span.unwrap_or_default()
            };
            FnDef {
                name: None,
                name_span: None,
                params: Vec::new(),
                result_guard: None,
                result_opt: true,
                doc: None,
                result_doc: None,
                unused: false,
                binds_own_name: false,
                body: Box::new(Expr::Block {
                    breaker: None,
                    statements: stmts,
                    result: None,
                    span: span.clone(),
                }),
                span,
            }
        }
        Some((block_expr, block_span)) => {
            let expr = Expr::Block {
                breaker: None,
                statements: stmts,
                result: Some(BlockResult {
                    optional: true,
                    expr: Box::new(block_expr),
                    span: block_span.clone(),
                }),
                span: block_span.clone(),
            };
            FnDef {
                name: None,
                name_span: None,
                params: Vec::new(),
                result_guard: None,
                result_opt: true,
                doc: None,
                result_doc: None,
                unused: false,
                binds_own_name: false,
                body: Box::new(expr),
                span: block_span,
            }
        }
    }
}

/// Single-pass top-down rewrite of `class.<name>` and `<C>.<name>` references
/// across an entire parsed program into `Expr::StaticRef` (and helper calls
/// into `Expr::Call` of `Expr::StaticRef`), mirroring JS
/// `LanguageParser.#withStateRefs` and `ClassRefs.stateRefsOf`. Iterative and
/// O(N) even for arbitrarily deeply nested classes.
pub(super) fn rewrite_all_state_refs(
    statements: &mut [Statement],
    result: &mut Option<BlockResult>,
) {
    struct ClassStaticInfo {
        cvars: HashSet<FlanStringAtom>,
        static_funcs: HashSet<FlanStringAtom>,
        static_methods: HashSet<FlanStringAtom>,
    }

    struct TargetBindings {
        stacks: HashMap<FlanStringAtom, Vec<Option<usize>>>,
        undo: Vec<FlanStringAtom>,
    }

    impl TargetBindings {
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
        fn push(&mut self, name: FlanStringAtom, val: Option<usize>) {
            self.stacks.entry(name.clone()).or_default().push(val);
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
        fn get(&self, name: &FlanStringAtom) -> Option<usize> {
            self.stacks
                .get(name)
                .and_then(|s| s.last().copied().flatten())
        }
    }

    let this_name = FlanStringAtom::from("this");
    let class_kw = FlanStringAtom::from("class");
    let super_kw = FlanStringAtom::from("super");

    let mut infos: Vec<ClassStaticInfo> = Vec::new();
    let mut bindings = TargetBindings::new();

    enum MutWork<'a> {
        Expr(&'a mut Expr),
        Stmt(&'a mut Statement),
        FnDef(&'a mut FnDef),
        ClassDef(&'a mut ClassDef),
        CallArg(&'a mut CallArg),
        Restore(usize),
        Shadow(FlanStringAtom),
        Bind(FlanStringAtom, Option<usize>),
    }

    fn push_block_stmts<'a>(stmts: &'a mut [Statement], stack: &mut Vec<MutWork<'a>>) {
        let mut i = stmts.len();
        let mut runs: Vec<(usize, usize)> = Vec::new();
        while i > 0 {
            i -= 1;
            if matches!(stmts[i], Statement::Fn(_) | Statement::Class(_)) {
                let end = i + 1;
                while i > 0 && matches!(stmts[i - 1], Statement::Fn(_) | Statement::Class(_)) {
                    i -= 1;
                }
                runs.push((i, end));
            } else {
                runs.push((i, i + 1));
            }
        }
        let mut rest = stmts;
        for (start, _end) in runs {
            let (head, tail) = rest.split_at_mut(start);
            rest = head;
            let is_run = matches!(tail.first(), Some(Statement::Fn(_) | Statement::Class(_)));
            let run_names: Vec<FlanStringAtom> = if is_run {
                tail.iter()
                    .filter_map(|s| match s {
                        Statement::Fn(f) => f.name.clone(),
                        Statement::Class(c) => c.name.clone(),
                        _ => None,
                    })
                    .collect()
            } else {
                Vec::new()
            };
            for s in tail.iter_mut().rev() {
                stack.push(MutWork::Stmt(s));
            }
            for n in run_names {
                stack.push(MutWork::Shadow(n));
            }
        }
    }

    let mut stack: Vec<MutWork<'_>> = Vec::new();
    if let Some(res) = result {
        stack.push(MutWork::Expr(res.expr.as_mut()));
    }
    push_block_stmts(statements, &mut stack);

    while let Some(item) = stack.pop() {
        match item {
            MutWork::Restore(mark) => bindings.restore(mark),
            MutWork::Shadow(n) => {
                if n == this_name || n == class_kw {
                    bindings.push(class_kw.clone(), None);
                }
                bindings.push(n, None);
            }
            MutWork::Bind(n, val) => bindings.push(n, val),
            MutWork::FnDef(f) => {
                let mark = bindings.mark();
                stack.push(MutWork::Restore(mark));
                for p in &f.params {
                    if let Some(ref n) = p.name {
                        if n == &this_name || n == &class_kw {
                            bindings.push(class_kw.clone(), None);
                        }
                        bindings.push(n.clone(), None);
                    }
                }
                if f.binds_own_name {
                    let own = f
                        .name
                        .clone()
                        .unwrap_or_else(|| FlanStringAtom::from("(anonymous)"));
                    if own == this_name || own == class_kw {
                        bindings.push(class_kw.clone(), None);
                    }
                    bindings.push(own, None);
                }
                stack.push(MutWork::Expr(f.body.as_mut()));
            }
            MutWork::ClassDef(c) => {
                // `superclass` evaluates in the outer scope; the class body
                // enters `c`'s own static-ref scope and shadows outer classes.
                let cid = if c.has_statics() {
                    let id = infos.len();
                    infos.push(ClassStaticInfo {
                        cvars: c.static_vars.iter().map(|v| v.name.clone()).collect(),
                        static_funcs: c
                            .static_funcs
                            .iter()
                            .filter_map(|f| f.name.clone())
                            .collect(),
                        static_methods: c
                            .static_methods
                            .iter()
                            .filter_map(|m| m.name.clone())
                            .collect(),
                    });
                    Some(id)
                } else {
                    None
                };

                let mut member_shadows: Vec<FlanStringAtom> = Vec::new();
                for f in &c.static_funcs {
                    if let Some(ref n) = f.name {
                        member_shadows.push(n.clone());
                    }
                }
                for v in &c.static_vars {
                    member_shadows.push(v.name.clone());
                }
                for f in &c.instance_funcs {
                    if let Some(ref n) = f.name {
                        member_shadows.push(n.clone());
                    }
                }
                for v in &c.instance_vars {
                    member_shadows.push(v.name.clone());
                }
                let own_name = c.own_name();

                let mark = bindings.mark();
                stack.push(MutWork::Restore(mark));
                for f in c.static_funcs.iter_mut().rev() {
                    stack.push(MutWork::FnDef(f));
                }
                for m in c.static_methods.iter_mut().rev() {
                    stack.push(MutWork::FnDef(m));
                }
                stack.push(MutWork::FnDef(c.static_constructor.as_mut()));
                for f in c.instance_funcs.iter_mut().rev() {
                    stack.push(MutWork::FnDef(f));
                }
                for m in c.instance_methods.iter_mut().rev() {
                    stack.push(MutWork::FnDef(m));
                }
                stack.push(MutWork::FnDef(c.instance_constructor.as_mut()));
                // Push in reverse of execution order so that after `superclass`:
                // 1. `own_name` -> `cid` (or `None` if no statics)
                // 2. all members + `this` + `super` -> `None` (which also hides
                //    `own_name` if a member shares `own_name`, matching `name_hidden`)
                // 3. `class` -> `cid` (so `class.<x>` inside `c` always targets `c`).
                stack.push(MutWork::Bind(class_kw.clone(), cid));
                stack.push(MutWork::Bind(super_kw.clone(), None));
                stack.push(MutWork::Bind(this_name.clone(), None));
                for n in member_shadows {
                    stack.push(MutWork::Bind(n, None));
                }
                stack.push(MutWork::Bind(own_name, cid));
                stack.push(MutWork::Expr(c.superclass.as_mut()));
            }
            MutWork::Stmt(stmt) => match stmt {
                Statement::Const(c) => {
                    stack.push(MutWork::Shadow(c.name.clone()));
                    stack.push(MutWork::Expr(&mut c.value));
                }
                Statement::Let(l) => {
                    stack.push(MutWork::Shadow(l.name.clone()));
                    if let Some(ref mut v) = l.value {
                        stack.push(MutWork::Expr(v));
                    }
                }
                Statement::Assign(a) => stack.push(MutWork::Expr(&mut a.value)),
                Statement::Fn(f) => stack.push(MutWork::FnDef(f.as_mut())),
                Statement::Class(c) => stack.push(MutWork::ClassDef(c.as_mut())),
                Statement::Expr(e) => stack.push(MutWork::Expr(e.as_mut())),
            },
            MutWork::CallArg(arg) => match arg {
                CallArg::Positional { expr, .. }
                | CallArg::OptionalPositional { expr, .. }
                | CallArg::Spread { expr, .. }
                | CallArg::KeywordSpread { expr, .. } => stack.push(MutWork::Expr(expr.as_mut())),
                CallArg::Keyword(kw) => {
                    match &mut kw.value {
                        KeywordArgValue::Expr(e) | KeywordArgValue::Optional { expr: e, .. } => {
                            stack.push(MutWork::Expr(e.as_mut()));
                        }
                    }
                    if let RecordKey::Computed(ref mut k) = kw.key {
                        stack.push(MutWork::Expr(k.as_mut()));
                    }
                }
            },
            MutWork::Expr(expr) => {
                // First check if this expression itself should be rewritten to `StaticRef`
                // or `Call(StaticRef, args)`.
                let should_rewrite = match expr {
                    Expr::Get { target, name, .. } => {
                        if let Expr::Var { name: tname, .. } = target.as_ref()
                            && let Some(cid) = bindings.get(tname)
                        {
                            let info = &infos[cid];
                            let mut getter_buf = FlanStringAtomBuf::new();
                            getter_buf.push_str("get ");
                            getter_buf.push_string(name);
                            let getter_name = getter_buf.into_atom();
                            let is_class_meth = info.static_methods.contains(&getter_name)
                                || getter_name
                                    .as_ascii()
                                    .is_some_and(|s| CLASS_METHOD_NAMES.contains(&s));
                            if !is_class_meth
                                && (info.cvars.contains(name) || info.static_funcs.contains(name))
                            {
                                Some(1u8)
                            } else {
                                None
                            }
                        } else {
                            None
                        }
                    }
                    Expr::MethodCall {
                        target, name, args, ..
                    } => {
                        if let Expr::Var { name: tname, .. } = target.as_ref()
                            && let Some(cid) = bindings.get(tname)
                        {
                            let info = &infos[cid];
                            let is_class_meth = info.static_methods.contains(name)
                                || name
                                    .as_ascii()
                                    .is_some_and(|s| CLASS_METHOD_NAMES.contains(&s))
                                || name.starts_with("op ");
                            if is_class_meth {
                                None
                            } else if name.starts_with("get ") && args.is_empty() {
                                let member =
                                    name.slice_code_points(4, name.code_point_len()).to_atom();
                                if info.cvars.contains(&member)
                                    || info.static_funcs.contains(&member)
                                {
                                    Some(2u8)
                                } else {
                                    None
                                }
                            } else if info.static_funcs.contains(name) {
                                Some(3u8)
                            } else {
                                None
                            }
                        } else {
                            None
                        }
                    }
                    Expr::ApplyMessage {
                        target, message, ..
                    } => {
                        if let Expr::Var { name: tname, .. } = target.as_ref()
                            && let Some(cid) = bindings.get(tname)
                            && let Expr::MessageLiteral {
                                name: MessageName::Static { name, .. },
                                args,
                                ..
                            } = message.as_ref()
                        {
                            let info = &infos[cid];
                            let is_class_meth = info.static_methods.contains(name)
                                || name
                                    .as_ascii()
                                    .is_some_and(|s| CLASS_METHOD_NAMES.contains(&s))
                                || name.starts_with("op ");
                            if is_class_meth {
                                None
                            } else if name.starts_with("get ") && args.is_empty() {
                                let member =
                                    name.slice_code_points(4, name.code_point_len()).to_atom();
                                if info.cvars.contains(&member)
                                    || info.static_funcs.contains(&member)
                                {
                                    Some(4u8)
                                } else {
                                    None
                                }
                            } else if info.static_funcs.contains(name) {
                                Some(5u8)
                            } else {
                                None
                            }
                        } else {
                            None
                        }
                    }
                    _ => None,
                };

                if let Some(kind) = should_rewrite {
                    let mut old = std::mem::replace(
                        expr,
                        Expr::Void {
                            span: Span::default(),
                        },
                    );
                    let take_box = |b: &mut Box<Expr>| -> Box<Expr> {
                        Box::new(std::mem::replace(
                            b.as_mut(),
                            Expr::Void {
                                span: Span::default(),
                            },
                        ))
                    };
                    *expr = match (kind, &mut old) {
                        (
                            1,
                            Expr::Get {
                                target, name, span, ..
                            },
                        ) => Expr::StaticRef {
                            target: take_box(target),
                            name: std::mem::take(name),
                            span: span.clone(),
                        },
                        (
                            2,
                            Expr::MethodCall {
                                target, name, span, ..
                            },
                        ) => {
                            let member = name.slice_code_points(4, name.code_point_len()).to_atom();
                            Expr::StaticRef {
                                target: take_box(target),
                                name: member,
                                span: span.clone(),
                            }
                        }
                        (
                            3,
                            Expr::MethodCall {
                                target,
                                name,
                                args,
                                args_span,
                                span,
                                ..
                            },
                        ) => {
                            let target_span = target.span().clone();
                            Expr::Call {
                                target: Box::new(Expr::StaticRef {
                                    target: take_box(target),
                                    name: std::mem::take(name),
                                    span: target_span,
                                }),
                                args: std::mem::take(args),
                                args_span: args_span.clone(),
                                span: span.clone(),
                            }
                        }
                        (
                            4,
                            Expr::ApplyMessage {
                                target,
                                message,
                                span,
                            },
                        ) => {
                            let Expr::MessageLiteral {
                                name: MessageName::Static { name, .. },
                                ..
                            } = message.as_ref()
                            else {
                                unreachable!();
                            };
                            let member = name.slice_code_points(4, name.code_point_len()).to_atom();
                            Expr::StaticRef {
                                target: take_box(target),
                                name: member,
                                span: span.clone(),
                            }
                        }
                        (
                            5,
                            Expr::ApplyMessage {
                                target,
                                message,
                                span,
                            },
                        ) => {
                            let Expr::MessageLiteral {
                                name: MessageName::Static { name, .. },
                                args,
                                args_span,
                                ..
                            } = message.as_mut()
                            else {
                                unreachable!();
                            };
                            let target_span = target.span().clone();
                            Expr::Call {
                                target: Box::new(Expr::StaticRef {
                                    target: take_box(target),
                                    name: std::mem::take(name),
                                    span: target_span,
                                }),
                                args: std::mem::take(args),
                                args_span: args_span.clone(),
                                span: span.clone(),
                            }
                        }
                        _ => unreachable!(),
                    };
                }

                // Now push children of `expr`.
                match expr {
                    Expr::Literal { .. }
                    | Expr::Void { .. }
                    | Expr::Var { .. }
                    | Expr::Super { .. } => {}
                    Expr::StaticRef { target, .. } => stack.push(MutWork::Expr(target.as_mut())),
                    Expr::Array { items, .. } => {
                        for item in items.iter_mut().rev() {
                            match item {
                                ArrayItem::Element { expr: e, .. }
                                | ArrayItem::OptionalElement { expr: e, .. }
                                | ArrayItem::Spread { expr: e, .. } => {
                                    stack.push(MutWork::Expr(e.as_mut()));
                                }
                                ArrayItem::HoleRun { count, .. } => {
                                    stack.push(MutWork::Expr(count.as_mut()));
                                }
                                ArrayItem::Indexed(entry) => {
                                    match &mut entry.value {
                                        ArrayIndexedValue::Expr(e)
                                        | ArrayIndexedValue::Optional { expr: e, .. } => {
                                            stack.push(MutWork::Expr(e.as_mut()));
                                        }
                                        ArrayIndexedValue::Hole(_) => {}
                                    }
                                    stack.push(MutWork::Expr(entry.index.as_mut()));
                                }
                                ArrayItem::LitHoles { .. } => {}
                            }
                        }
                    }
                    Expr::Record { entries, .. } => {
                        for entry in entries.iter_mut().rev() {
                            match entry {
                                RecordEntry::Pair(pair) => {
                                    match &mut pair.value {
                                        RecordValue::Expr(e) | RecordValue::Optional(e) => {
                                            stack.push(MutWork::Expr(e.as_mut()));
                                        }
                                        RecordValue::Delete(_) => {}
                                    }
                                    if let RecordKey::Computed(ref mut k) = pair.key {
                                        stack.push(MutWork::Expr(k.as_mut()));
                                    }
                                }
                                RecordEntry::Spread { expr, .. } => {
                                    stack.push(MutWork::Expr(expr.as_mut()));
                                }
                            }
                        }
                    }
                    Expr::Pickle { tag, payload, .. }
                    | Expr::PairForm {
                        tag,
                        value: payload,
                        ..
                    } => {
                        stack.push(MutWork::Expr(payload.as_mut()));
                        if let PickleTag::Computed(t) = tag {
                            stack.push(MutWork::Expr(t.as_mut()));
                        }
                    }
                    Expr::MessageLiteral { name, args, .. } => {
                        for a in args.iter_mut().rev() {
                            stack.push(MutWork::CallArg(a));
                        }
                        if let MessageName::Computed(n) = name {
                            stack.push(MutWork::Expr(n.as_mut()));
                        }
                    }
                    Expr::Unary { operand, .. } => stack.push(MutWork::Expr(operand.as_mut())),
                    Expr::Binary { left, right, .. } => {
                        stack.push(MutWork::Expr(right.as_mut()));
                        stack.push(MutWork::Expr(left.as_mut()));
                    }
                    Expr::VoidWrangler { operands, .. } => {
                        for op in operands.iter_mut().rev() {
                            stack.push(MutWork::Expr(op));
                        }
                    }
                    Expr::IsPresent { expr: inner, .. } | Expr::GuardCheck { expr: inner, .. } => {
                        stack.push(MutWork::Expr(inner.as_mut()));
                    }
                    Expr::Get { target, .. } => stack.push(MutWork::Expr(target.as_mut())),
                    Expr::MethodCall { target, args, .. } | Expr::Call { target, args, .. } => {
                        for a in args.iter_mut().rev() {
                            stack.push(MutWork::CallArg(a));
                        }
                        stack.push(MutWork::Expr(target.as_mut()));
                    }
                    Expr::Index { target, key, .. } => {
                        stack.push(MutWork::Expr(key.as_mut()));
                        stack.push(MutWork::Expr(target.as_mut()));
                    }
                    Expr::ApplyMessage {
                        target, message, ..
                    } => {
                        stack.push(MutWork::Expr(message.as_mut()));
                        stack.push(MutWork::Expr(target.as_mut()));
                    }
                    Expr::SuperConstruct { args, .. } => {
                        for a in args.iter_mut().rev() {
                            stack.push(MutWork::CallArg(a));
                        }
                    }
                    Expr::Block {
                        breaker,
                        statements,
                        result,
                        ..
                    } => {
                        let mark = bindings.mark();
                        stack.push(MutWork::Restore(mark));
                        if let Some(b) = breaker {
                            if b == &this_name || b == &class_kw {
                                bindings.push(class_kw.clone(), None);
                            }
                            bindings.push(b.clone(), None);
                        }
                        if let Some(res) = result {
                            stack.push(MutWork::Expr(res.expr.as_mut()));
                        }
                        push_block_stmts(statements, &mut stack);
                    }
                    Expr::If {
                        test,
                        then_branch,
                        else_branch,
                        ..
                    } => {
                        if let Some(eb) = else_branch {
                            stack.push(MutWork::Expr(eb.as_mut()));
                        }
                        stack.push(MutWork::Expr(then_branch.as_mut()));
                        stack.push(MutWork::Expr(test.as_mut()));
                    }
                    Expr::Loop { body, .. } => stack.push(MutWork::Expr(body.as_mut())),
                    Expr::Try(t) => {
                        if let Some(ref mut fin) = t.finally_block {
                            stack.push(MutWork::Expr(fin));
                        }
                        if let Some(ref mut h) = t.handler {
                            let hmark = bindings.mark();
                            stack.push(MutWork::Restore(hmark));
                            stack.push(MutWork::Expr(h));
                            if let Some(ref cb) = t.catch_binding {
                                stack.push(MutWork::Shadow(cb.name.clone()));
                            }
                        }
                        stack.push(MutWork::Expr(&mut t.body));
                    }
                    Expr::Throw(t) => {
                        if let Some(ref mut kws) = t.keywords {
                            for kw in kws.iter_mut().rev() {
                                stack.push(MutWork::Expr(&mut kw.value));
                            }
                        }
                        stack.push(MutWork::Expr(&mut t.problem));
                    }
                    Expr::Fn(f) => stack.push(MutWork::FnDef(f.as_mut())),
                    Expr::Class(c) => stack.push(MutWork::ClassDef(c.as_mut())),
                    Expr::Template(tmpl) => {
                        for hole in tmpl.holes.iter_mut().rev() {
                            for kw in hole.keywords.iter_mut().rev() {
                                stack.push(MutWork::CallArg(kw));
                            }
                            stack.push(MutWork::Expr(hole.value.as_mut()));
                        }
                    }
                }
            }
        }
    }
}

/// Returns `true` if `body` contains any `super(...)` call belonging to the
/// enclosing class (i.e., outside nested class bodies), mirroring JS
/// `ClassChecks.callsSuper`.
fn calls_super(body: &Expr) -> bool {
    enum Work<'a> {
        Expr(&'a Expr),
        Stmt(&'a Statement),
        FnDef(&'a FnDef),
        ShadowThis,
        UnshadowThis(usize),
    }

    let this_name = FlanStringAtom::from("this");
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

fn push_call_args_children<'a, T>(
    args: &'a [CallArg],
    stack: &mut Vec<T>,
    mut wrap: impl FnMut(&'a Expr) -> T,
) {
    for arg in args.iter().rev() {
        match arg {
            CallArg::Positional { expr: e, .. }
            | CallArg::OptionalPositional { expr: e, .. }
            | CallArg::Spread { expr: e, .. }
            | CallArg::KeywordSpread { expr: e, .. } => stack.push(wrap(e)),
            CallArg::Keyword(kw) => {
                match &kw.value {
                    KeywordArgValue::Expr(e) | KeywordArgValue::Optional { expr: e, .. } => {
                        stack.push(wrap(e));
                    }
                }
                if let RecordKey::Computed(k) = &kw.key {
                    stack.push(wrap(k));
                }
            }
        }
    }
}

/// Pushes the child expressions of `expr` onto `stack` in reverse order, so that
/// popping visits them left to right. An expression which binds names (a block,
/// `try`, function, or class) gives none, and nor does the guard of a
/// `GuardCheck`, which is a name and no [`Expr`]: a walk which has to do with
/// names sees to all of these first.
fn push_expr_children<'a, T>(
    expr: &'a Expr,
    stack: &mut Vec<T>,
    mut wrap: impl FnMut(&'a Expr) -> T,
) {
    match expr {
        Expr::Literal { .. }
        | Expr::Void { .. }
        | Expr::Super { .. }
        | Expr::Var { .. }
        | Expr::Block { .. }
        | Expr::Try(_)
        | Expr::Fn(_)
        | Expr::Class(_) => {}
        Expr::Array { items, .. } => {
            for it in items.iter().rev() {
                match it {
                    ArrayItem::Element { expr: e, .. }
                    | ArrayItem::OptionalElement { expr: e, .. }
                    | ArrayItem::Spread { expr: e, .. } => {
                        stack.push(wrap(e));
                    }
                    ArrayItem::HoleRun { count: c, .. } => stack.push(wrap(c)),
                    ArrayItem::Indexed(entry) => {
                        match &entry.value {
                            ArrayIndexedValue::Expr(v)
                            | ArrayIndexedValue::Optional { expr: v, .. } => stack.push(wrap(v)),
                            ArrayIndexedValue::Hole(_) => {}
                        }
                        stack.push(wrap(&entry.index));
                    }
                    ArrayItem::LitHoles { .. } => {}
                }
            }
        }
        Expr::Record { entries, .. } => {
            for e in entries.iter().rev() {
                match e {
                    RecordEntry::Pair(pair) => {
                        match &pair.value {
                            RecordValue::Expr(v) | RecordValue::Optional(v) => stack.push(wrap(v)),
                            RecordValue::Delete(_) => {}
                        }
                        if let RecordKey::Computed(k) = &pair.key {
                            stack.push(wrap(k));
                        }
                    }
                    RecordEntry::Spread { expr, .. } => stack.push(wrap(expr)),
                }
            }
        }
        Expr::Pickle { tag, payload, .. }
        | Expr::PairForm {
            tag,
            value: payload,
            ..
        } => {
            stack.push(wrap(payload));
            if let PickleTag::Computed(t) = tag {
                stack.push(wrap(t));
            }
        }
        Expr::MessageLiteral { name, args, .. } => {
            push_call_args_children(args, stack, &mut wrap);
            if let MessageName::Computed(e) = name {
                stack.push(wrap(e));
            }
        }
        Expr::Unary { operand, .. }
        | Expr::IsPresent { expr: operand, .. }
        | Expr::GuardCheck { expr: operand, .. } => {
            stack.push(wrap(operand));
        }
        Expr::Binary { left, right, .. } => {
            stack.push(wrap(right));
            stack.push(wrap(left));
        }
        Expr::VoidWrangler { operands, .. } => {
            for op in operands.iter().rev() {
                stack.push(wrap(op));
            }
        }
        Expr::Get { target, .. } | Expr::StaticRef { target, .. } => stack.push(wrap(target)),
        Expr::MethodCall { target, args, .. } | Expr::Call { target, args, .. } => {
            push_call_args_children(args, stack, &mut wrap);
            stack.push(wrap(target));
        }
        Expr::SuperConstruct { args, .. } => {
            push_call_args_children(args, stack, wrap);
        }
        Expr::ApplyMessage {
            target, message, ..
        } => {
            stack.push(wrap(message));
            stack.push(wrap(target));
        }
        Expr::Index { target, key, .. } => {
            stack.push(wrap(key));
            stack.push(wrap(target));
        }
        Expr::If {
            test,
            then_branch,
            else_branch,
            ..
        } => {
            if let Some(eb) = else_branch {
                stack.push(wrap(eb));
            }
            stack.push(wrap(then_branch));
            stack.push(wrap(test));
        }
        Expr::Loop { body, .. } => {
            stack.push(wrap(body));
        }
        Expr::Throw(t) => {
            if let Some(ref kws) = t.keywords {
                for kw in kws.iter().rev() {
                    stack.push(wrap(&kw.value));
                }
            }
            stack.push(wrap(&t.problem));
        }
        Expr::Template(tmpl) => {
            for hole in tmpl.holes.iter().rev() {
                push_call_args_children(&hole.keywords, stack, &mut wrap);
                stack.push(wrap(&hole.value));
            }
        }
    }
}
