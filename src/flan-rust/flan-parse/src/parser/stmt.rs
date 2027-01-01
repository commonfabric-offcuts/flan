//! Statement, block-body, declaration, assignment, guard-name, and `return`
//! parsing for [`Parser`].

use flan_ast::{
    AssignStmt, BlockResult, CallArg, CompoundOp, ConstDecl, Expr, GuardRef, ImportBinding,
    ImportDecl, LetDecl, ModuleExportDecl, NotInProject, Project, RecordEntry, RecordKey,
    Statement, core_ast::is_module_scheme,
};
use flan_data_model::Value;
use flan_util::{FlanStringAtom, Span, is_identifier, name_text_of_atom};

use crate::lexer::{FlanToken, FlanTokenKind, LineModeState};

use super::expr::{is_assignment_operator, is_binary_operator, is_signed_start};
use super::{
    BinderKind, BlockPending, DeclKind, DeferredAssignment, ParseError, ParseFrame, ParseMode,
    ParsedBody, Parser, PrimaryResult, ResultKind, Ret, Step, Task, ValueItem, is_reserved_word,
    reference_text_of,
};

impl<'a> Parser<'a> {
    pub(super) fn finish_block_scope(
        &mut self,
        statements: Vec<Statement>,
        result: Option<BlockResult>,
        separated: bool,
    ) -> ParsedBody {
        self.nesting -= 1;
        self.run_starts.pop();
        self.decl_scopes.pop_scope();
        ParsedBody {
            statements,
            result,
            separated,
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn resume_block_body(
        &mut self,
        closer: Option<&'static str>,
        result_kind: Option<ResultKind>,
        at_top: bool,
        mut statements: Vec<Statement>,
        mut separated: bool,
        pending: BlockPending,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        match pending {
            BlockPending::Project {
                keyword_pos,
                open_pos,
                saved_line_mode,
            } => {
                let Ret::Value(item) = ret else {
                    unreachable!();
                };
                self.finish_project(keyword_pos, open_pos, saved_line_mode, item)?;
                self.advance_block_body(closer, result_kind, at_top, statements, separated, stack)
            }
            BlockPending::Result { arrow_pos, opt } => {
                let Ret::Expr(res_pe) = ret else {
                    unreachable!();
                };
                self.check_result_value(result_kind, &res_pe.expr, arrow_pos)?;
                let res_span = self.span_from(arrow_pos);
                let result = Some(BlockResult {
                    optional: opt,
                    expr: Box::new(res_pe.expr),
                    span: res_span,
                });

                if self.consume_punct(";")?.is_some() {
                    separated = true;
                }
                self.lexer.skip_whitespace()?;
                let after = self.lexer.next_token()?;
                let ended = match closer {
                    None => after.kind == FlanTokenKind::End,
                    Some(c) => after.is_punct(c),
                };
                if ended {
                    return Ok(Step::Done(Ret::Body(
                        self.finish_block_scope(statements, result, separated),
                    )));
                }
                if after.kind == FlanTokenKind::End {
                    let c = closer.expect("non-None closer when End did not end block");
                    return Err(self.mismatch(&after, &format!("`{c}`")));
                }
                Err(self.syn_msg(
                    after.pos,
                    "Cannot use a `=>` statement except as the last of a block.",
                ))
            }
            BlockPending::Decl {
                is_let,
                optional,
                guard,
                name,
                name_span,
                doc,
                keyword_pos,
                marked_unused,
                exported,
            } => {
                let Ret::Expr(init_pe) = ret else {
                    unreachable!();
                };
                if let Some(exp_pos) = exported {
                    if is_let {
                        return Err(self.syn_msg(
                            exp_pos,
                            "Cannot export a `let`: an import binds a `const`.",
                        ));
                    } else if optional {
                        return Err(self.syn_msg(
                            exp_pos,
                            "Cannot export an optional declaration: an export must have a value.",
                        ));
                    }
                    self.exports.push(name.clone());
                }
                let span = self.span_from(keyword_pos);
                let decl_kind = if is_let {
                    if optional {
                        DeclKind::LetOpt
                    } else {
                        DeclKind::Let
                    }
                } else {
                    DeclKind::Const
                };
                self.decl_scopes.insert(name.clone(), decl_kind);
                let unused = marked_unused.is_some();
                let stmt = if is_let {
                    Statement::Let(Box::new(LetDecl {
                        name,
                        name_span,
                        optional,
                        guard,
                        doc,
                        unused,
                        value: Some(init_pe.expr),
                        span,
                    }))
                } else {
                    Statement::Const(Box::new(ConstDecl {
                        name,
                        name_span,
                        optional,
                        guard,
                        doc,
                        unused,
                        value: init_pe.expr,
                        span,
                    }))
                };
                statements.push(stmt);
                if let Some(slot) = self.run_starts.last_mut() {
                    *slot = None;
                }
                if self.consume_punct(";")?.is_some() {
                    separated = true;
                }
                self.advance_block_body(closer, result_kind, at_top, statements, separated, stack)
            }
            BlockPending::ReplImplicitLet {
                name,
                name_span,
                first_pos,
                doc_pos,
                marked_unused,
            } => {
                let Ret::Expr(init_pe) = ret else {
                    unreachable!();
                };
                if let Some(pos) = doc_pos {
                    return Err(self.doc_comment_not_expected(pos));
                }
                let span = self.span_from(first_pos);
                self.decl_scopes.insert(name.clone(), DeclKind::Let);
                statements.push(Statement::Let(Box::new(LetDecl {
                    name,
                    name_span,
                    optional: false,
                    guard: None,
                    doc: None,
                    unused: marked_unused.is_some(),
                    value: Some(init_pe.expr),
                    span,
                })));
                if let Some(slot) = self.run_starts.last_mut() {
                    *slot = None;
                }
                if self.consume_punct(";")?.is_some() {
                    separated = true;
                }
                self.advance_block_body(closer, result_kind, at_top, statements, separated, stack)
            }
            BlockPending::Assign {
                name,
                name_span,
                first_pos,
                op,
                optional_span,
                doc_pos,
                marked_unused,
                exported,
            } => {
                let Ret::Expr(rhs_pe) = ret else {
                    unreachable!();
                };
                if let Some(pos) = doc_pos {
                    return Err(self.doc_comment_not_expected(pos));
                }
                if let Some(mark_pos) = marked_unused {
                    return Err(self.unused_not_definition(mark_pos));
                }
                if let Some(exp_pos) = exported {
                    return Err(self.syn_msg(
                        exp_pos,
                        "Cannot export anything but a `const`, a function statement, or a class statement.",
                    ));
                }
                let span = self.span_from(first_pos);
                statements.push(Statement::Assign(Box::new(AssignStmt {
                    name,
                    name_span,
                    optional_span,
                    op,
                    value: rhs_pe.expr,
                    span,
                })));
                if let Some(slot) = self.run_starts.last_mut() {
                    *slot = None;
                }
                if self.consume_punct(";")?.is_some() {
                    separated = true;
                }
                self.advance_block_body(closer, result_kind, at_top, statements, separated, stack)
            }
            BlockPending::ExprStmtPrimary {
                first_pos,
                first_was_paren,
                first_is_reserved,
                signed,
                doc_pos,
                marked_unused,
                exported,
            } => {
                let Ret::Primary(primary) = ret else {
                    unreachable!();
                };
                if let Expr::Var {
                    ref name,
                    span: ref name_span,
                } = primary.expr
                    && !first_was_paren
                    && is_assignment_operator(&self.lexer.peek_token())
                {
                    return self.start_assignment(
                        name.clone(),
                        name_span.clone(),
                        first_pos,
                        first_is_reserved,
                        doc_pos,
                        marked_unused,
                        exported,
                        closer,
                        result_kind,
                        at_top,
                        statements,
                        separated,
                        stack,
                    );
                }

                let outer_stmt_nesting = self.statement_nesting;
                self.statement_nesting = Some(self.nesting);
                stack.push(ParseFrame::BlockBody {
                    closer,
                    result_kind,
                    at_top,
                    statements,
                    separated,
                    pending: BlockPending::ExprStmtDone {
                        first_pos,
                        outer_stmt_nesting,
                        doc_pos,
                        marked_unused,
                        exported,
                    },
                });
                let given = super::GivenPrimary {
                    expr: primary.expr,
                    start: first_pos,
                    prefix_op: primary.prefix_op,
                    bare_form: primary.bare_form,
                    signed,
                };
                Ok(Step::Call(Task::Expr {
                    in_list: true,
                    closer,
                    comma_ends: false,
                    given: Some(given),
                }))
            }
            BlockPending::ExprStmtDone {
                first_pos,
                outer_stmt_nesting,
                doc_pos,
                marked_unused,
                exported,
            } => {
                let Ret::Expr(mut pe) = ret else {
                    unreachable!();
                };
                self.statement_nesting = outer_stmt_nesting;
                // A bare named `fn` statement defines its name in this block;
                // adjacent function statements form a mutually-recursive run.
                if pe.bare_form.is_some()
                    && let Expr::Fn(ref mut def_slot) = pe.expr
                    && def_slot.name.is_some()
                {
                    let mut def = std::mem::replace(
                        def_slot,
                        Box::new(flan_ast::FnDef {
                            name: None,
                            name_span: None,
                            params: Vec::new(),
                            result_guard: None,
                            result_opt: false,
                            doc: None,
                            result_doc: None,
                            unused: false,
                            binds_own_name: true,
                            body: Box::new(Expr::Void {
                                span: Span::default(),
                            }),
                            span: Span::default(),
                        }),
                    );
                    let fn_name = def.name.as_ref().expect("checked Some").clone();
                    // That the name is not declared already was checked when it
                    // was read (see `start_fn()`).
                    self.decl_scopes.insert(fn_name.clone(), DeclKind::Function);
                    def.unused = marked_unused.is_some();
                    if exported.is_some() {
                        self.exports.push(fn_name);
                    }
                    statements.push(Statement::Fn(def));
                    if let Some(slot) = self.run_starts.last_mut() {
                        slot.get_or_insert(first_pos);
                    }
                } else if pe.bare_form.is_some()
                    && let Expr::Class(ref mut def_slot) = pe.expr
                    && def_slot.name.is_some()
                {
                    let mut def = std::mem::replace(
                        def_slot,
                        Box::new(flan_ast::ClassDef {
                            name: None,
                            name_span: None,
                            is_final: false,
                            doc: None,
                            unused: false,
                            superclass: Box::new(Expr::Void {
                                span: Span::default(),
                            }),
                            instance_vars: Vec::new(),
                            instance_constructor: Box::new(flan_ast::FnDef {
                                name: None,
                                name_span: None,
                                params: Vec::new(),
                                result_guard: None,
                                result_opt: true,
                                doc: None,
                                result_doc: None,
                                unused: false,
                                binds_own_name: false,
                                body: Box::new(Expr::Void {
                                    span: Span::default(),
                                }),
                                span: Span::default(),
                            }),
                            instance_methods: Vec::new(),
                            final_method_names: Vec::new(),
                            instance_funcs: Vec::new(),
                            static_vars: Vec::new(),
                            static_constructor: Box::new(flan_ast::FnDef {
                                name: None,
                                name_span: None,
                                params: Vec::new(),
                                result_guard: None,
                                result_opt: true,
                                doc: None,
                                result_doc: None,
                                unused: false,
                                binds_own_name: false,
                                body: Box::new(Expr::Void {
                                    span: Span::default(),
                                }),
                                span: Span::default(),
                            }),
                            static_methods: Vec::new(),
                            static_final_method_names: Vec::new(),
                            static_funcs: Vec::new(),
                            span: Span::default(),
                        }),
                    );
                    // That the name is not declared already was checked when it
                    // was read (see `start_class()`).
                    let cls_name = def.name.as_ref().expect("checked Some").clone();
                    self.decl_scopes.insert(cls_name.clone(), DeclKind::Class);
                    def.unused = marked_unused.is_some();
                    if exported.is_some() {
                        self.exports.push(cls_name);
                    }
                    statements.push(Statement::Class(def));
                    if let Some(slot) = self.run_starts.last_mut() {
                        slot.get_or_insert(first_pos);
                    }
                } else {
                    if let Some(pos) = doc_pos {
                        return Err(self.doc_comment_not_expected(pos));
                    }
                    if let Some(mark_pos) = marked_unused {
                        return Err(self.unused_not_definition(mark_pos));
                    }
                    if let Some(exp_pos) = exported {
                        return Err(self.syn_msg(
                            exp_pos,
                            "Cannot export anything but a `const`, a function statement, or a class statement.",
                        ));
                    }
                    statements.push(Statement::Expr(Box::new(pe.expr)));
                    if let Some(slot) = self.run_starts.last_mut() {
                        *slot = None;
                    }
                }
                if self.consume_punct(";")?.is_some() {
                    separated = true;
                }
                self.advance_block_body(closer, result_kind, at_top, statements, separated, stack)
            }
        }
    }

    pub(super) fn advance_block_body(
        &mut self,
        closer: Option<&'static str>,
        result_kind: Option<ResultKind>,
        at_top: bool,
        mut statements: Vec<Statement>,
        mut separated: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        loop {
            self.lexer.skip_whitespace()?;
            let next = self.lexer.peek_token();
            if let Some(c) = closer
                && next.is_punct(c)
            {
                self.lexer.next_token()?;
                return Ok(Step::Done(Ret::Body(
                    self.finish_block_scope(statements, None, separated),
                )));
            }
            if next.kind == FlanTokenKind::End {
                if let Some(c) = closer {
                    return Err(self.mismatch(&next, &format!("`{c}`")));
                }
                return Ok(Step::Done(Ret::Body(
                    self.finish_block_scope(statements, None, separated),
                )));
            }

            self.lexer.end_at_line_breaks();
            let mut first = self.lexer.next_token()?;
            let mut doc_tok = None;

            if let FlanTokenKind::DocComment(doc) = first.kind {
                let doc_pos = first.pos;
                if at_top && self.at_program_start && doc.blank_line_after && !doc.end_after {
                    self.at_program_start = false;
                    if self.keep_docs {
                        self.file_doc = Some(doc.text);
                    }
                    continue;
                }
                self.check_doc_attachment(&doc, doc_pos)?;
                first = self.next_after_doc(doc_pos)?;
                let is_top_level_stmt = at_top && self.mode == ParseMode::TopLevel;
                if first.is_word(self.src(), "import")
                    || self.is_project_start(&first)
                    || self.is_module_export_start(&first)
                    || (!is_top_level_stmt && (first.is_punct("=>") || first.is_punct("?")))
                {
                    return Err(self.doc_comment_not_expected(doc_pos));
                }
                doc_tok = Some((doc, doc_pos));
            }

            if at_top {
                self.at_program_start = false;
            }

            if self.is_project_start(&first) {
                if !(at_top && self.project_open)
                    || self.is_prelude
                    || self.not_in_project.is_some()
                    || self.project.is_some()
                {
                    return Err(self.project_not_allowed(first.pos, at_top));
                }
                let open = self.expect_punct("{", None)?;
                let saved_line_mode = self.lexer.save_line_mode();
                stack.push(ParseFrame::BlockBody {
                    closer,
                    result_kind,
                    at_top,
                    statements,
                    separated,
                    pending: BlockPending::Project {
                        keyword_pos: first.pos,
                        open_pos: open.pos,
                        saved_line_mode,
                    },
                });
                return Ok(Step::Call(Task::Value {
                    token: open,
                    position: None,
                    parent_depth: 0,
                }));
            } else if at_top {
                self.project_open = false;
            }

            if first.is_word(self.src(), "import") {
                if at_top && self.imports_open {
                    let decl = self.parse_import_rest(&first)?;
                    self.imports.push(decl);
                    self.consume_punct(";")?;
                    continue;
                }
                return Err(self.syn_msg(
                    first.pos,
                    "Cannot use `import` except at the top of a program, before its other statements.",
                ));
            } else if self.is_module_export_start(&first) {
                let export = self.parse_module_export_rest(&first, at_top)?;
                self.module_exports.push(export);
                self.consume_punct(";")?;
                continue;
            } else if at_top {
                if self.is_prelude {
                    return Err(self.syn_msg(first.pos, "A prelude has import statements only."));
                }
                self.imports_open = false;
            }

            let exported = if first.is_word(self.src(), "export") {
                if !(at_top && self.mode == ParseMode::Module) {
                    return Err(self.syn_msg(
                        first.pos,
                        // An entry of a session is not a program, so its text
                        // is not taken for a module's.
                        if at_top && !matches!(self.mode, ParseMode::Module | ParseMode::Repl) {
                            "Cannot use `export` in a program; this text is a module's, to be imported by a program."
                        } else {
                            "Cannot use `export` except at the top level of a module."
                        },
                    ));
                }
                let exp_pos = first.pos;
                first = self.lexer.next_token()?;
                Some(exp_pos)
            } else {
                None
            };

            let marked_unused = if first.is_word(self.src(), "unused") {
                let mark_pos = first.pos;
                first = self.lexer.next_token()?;
                Some(mark_pos)
            } else {
                None
            };

            if first.is_punct("=>") {
                if at_top && self.mode == ParseMode::TopLevel {
                    return Err(
                        self.syn_msg(first.pos, "Cannot use a `=>` statement outside a block.")
                    );
                }
                if let Some(mark_pos) = marked_unused {
                    return Err(self.unused_not_definition(mark_pos));
                }
                if at_top && self.mode == ParseMode::Module {
                    return Err(self.syn_msg(
                        first.pos,
                        "Cannot use a `=>` statement at a module's top level: a module gives what it exports.",
                    ));
                }
                let refusal = match result_kind {
                    Some(ResultKind::Void) => Some("Cannot give a result in this function."),
                    Some(ResultKind::Constructor) => {
                        Some("Cannot use a `=>` statement in a constructor: it gives no value.")
                    }
                    Some(ResultKind::StaticBlock) => {
                        Some("Cannot use a `=>` statement in a static block: it gives no value.")
                    }
                    Some(ResultKind::Guard | ResultKind::Optional) | None => None,
                };
                if let Some(msg) = refusal {
                    return Err(self.syn_msg(first.pos, msg));
                }
                self.lexer.end_at_line_breaks();
                self.lexer.skip_to_token()?;
                let opt = self.consume_punct("?")?.is_some();
                stack.push(ParseFrame::BlockBody {
                    closer,
                    result_kind,
                    at_top,
                    statements,
                    separated,
                    pending: BlockPending::Result {
                        arrow_pos: first.pos,
                        opt,
                    },
                });
                if opt {
                    self.skip_to_operand(true)?;
                    stack.push(ParseFrame::MarkedResult { in_list: true });
                    return Ok(Step::Call(Task::Operand {
                        in_list: true,
                        closer,
                        comma_ends: false,
                        given: None,
                    }));
                }
                return Ok(Step::Call(Task::Expr {
                    in_list: true,
                    closer,
                    comma_ends: false,
                    given: None,
                }));
            }

            if first.is_word(self.src(), "const") || first.is_word(self.src(), "let") {
                let is_let = first.text(self.src()) == "let";
                self.lexer.end_at_line_breaks();

                let name_mark = self.consume_punct("?")?;
                let name_tok = self.lexer.next_token()?;
                let name = self.name_from(&name_tok, true)?;
                self.check_not_block_name(&name, name_tok.pos)?;
                let name_span = self.span_of(name_tok.pos, name_tok.end);

                if self.decl_scopes.contains_in_current(&name) {
                    return Err(self.syn_msg(
                        name_tok.pos,
                        format!("Cannot declare `{}` twice.", reference_text_of(&name)),
                    ));
                }

                self.lexer.end_at_line_breaks();
                let (guard, optional) =
                    self.parse_binding_guard(name_mark.as_ref(), BinderKind::Declaration)?;
                self.lexer.end_at_line_breaks();

                if is_let && !self.lexer.peek_token().is_punct("=") {
                    if !optional {
                        let shown = reference_text_of(&name);
                        let opt_form = match &guard {
                            None => format!("let ?{shown}"),
                            Some(g) => {
                                format!("let {shown} :: ?{}", reference_text_of(&g.name))
                            }
                        };
                        return Err(self.syn_msg(
                            name_tok.pos,
                            format!(
                                "Cannot declare `{shown}` without a value: only `{opt_form}` may omit it."
                            ),
                        ));
                    }
                    let span = self.span_from(first.pos);
                    let after = self.lexer.peek_token();
                    if after.kind != FlanTokenKind::End
                        && !after.is_punct(";")
                        && !closer.is_some_and(|c| after.is_punct(c))
                    {
                        let expected = match closer {
                            None => "end of statement".to_string(),
                            Some(c) => format!("end of statement or `{c}`"),
                        };
                        return Err(self.mismatch(&after, &expected));
                    }
                    if let Some(exp_pos) = exported {
                        return Err(self.syn_msg(
                            exp_pos,
                            "Cannot export a `let`: an import binds a `const`.",
                        ));
                    }
                    let decl_doc = if self.keep_docs {
                        doc_tok.map(|(d, _)| d.text)
                    } else {
                        None
                    };
                    self.decl_scopes.insert(name.clone(), DeclKind::LetOpt);
                    statements.push(Statement::Let(Box::new(LetDecl {
                        name,
                        name_span,
                        optional: true,
                        guard,
                        doc: decl_doc,
                        unused: marked_unused.is_some(),
                        value: None,
                        span,
                    })));
                    if let Some(slot) = self.run_starts.last_mut() {
                        *slot = None;
                    }
                    if self.consume_punct(";")?.is_some() {
                        separated = true;
                    }
                    continue;
                }

                let decl_doc = if self.keep_docs {
                    doc_tok.map(|(d, _)| d.text)
                } else {
                    None
                };
                self.expect_punct("=", None)?;
                self.lexer.end_at_line_breaks();
                self.lexer.skip_to_token()?;

                stack.push(ParseFrame::BlockBody {
                    closer,
                    result_kind,
                    at_top,
                    statements,
                    separated,
                    pending: BlockPending::Decl {
                        is_let,
                        optional,
                        guard,
                        name,
                        name_span,
                        doc: decl_doc,
                        keyword_pos: first.pos,
                        marked_unused,
                        exported,
                    },
                });
                return Ok(Step::Call(Task::Expr {
                    in_list: true,
                    closer,
                    comma_ends: false,
                    given: None,
                }));
            }

            // Expression statement (or assignment / function / class statement).
            let signed = is_signed_start(&first, self.src());
            let first_pos = first.pos;
            let first_was_paren = first.is_punct("(");
            let first_is_reserved = matches!(first.kind, FlanTokenKind::Word { .. })
                && is_reserved_word(first.text(self.src()));
            let doc_pos = doc_tok.as_ref().map(|&(_, p)| p);
            let is_class_start = first.is_word(self.src(), "final")
                || (first.is_word(self.src(), "class") && !self.class_side_ahead());
            let class_doc = if is_class_start && self.keep_docs {
                doc_tok.take().map(|(d, _)| d.text)
            } else {
                None
            };
            if first.is_word(self.src(), "fn")
                && let Some((doc, dpos)) = doc_tok
            {
                self.pending_fn_doc = Some((first_pos, doc, dpos));
            }
            self.statement_start = Some(first_pos);
            stack.push(ParseFrame::BlockBody {
                closer,
                result_kind,
                at_top,
                statements,
                separated,
                pending: BlockPending::ExprStmtPrimary {
                    first_pos,
                    first_was_paren,
                    first_is_reserved,
                    signed,
                    doc_pos,
                    marked_unused,
                    exported,
                },
            });
            if is_class_start {
                return Ok(Step::Call(Task::Class {
                    first,
                    doc: class_doc,
                    in_list: true,
                }));
            }
            return Ok(Step::Call(Task::Primary {
                token: first,
                closer,
                in_list: true,
                comma_ends: false,
            }));
        }
    }

    pub(super) fn check_assignable(
        &self,
        shown: &str,
        kind: Option<DeclKind>,
        first_pos: usize,
        mark_pos: Option<usize>,
    ) -> Result<(), ParseError> {
        if !matches!(
            kind,
            Some(
                DeclKind::Let | DeclKind::LetOpt | DeclKind::InstanceVar | DeclKind::InstanceVarOpt
            )
        ) {
            let msg = match kind {
                None => format!("Cannot assign to undeclared variable `{shown}`."),
                Some(DeclKind::Const) => format!("Cannot assign to `const {shown}`."),
                Some(DeclKind::Function) => format!("Cannot assign to function `{shown}`."),
                Some(DeclKind::Class) => format!("Cannot assign to class `{shown}`."),
                Some(DeclKind::Argument) => format!("Cannot assign to argument `{shown}`."),
                Some(DeclKind::Catch) => format!("Cannot assign to catch name `{shown}`."),
                Some(DeclKind::Import | DeclKind::Namespace) => {
                    format!("Cannot assign to import `{shown}`.")
                }
                Some(
                    DeclKind::Let
                    | DeclKind::LetOpt
                    | DeclKind::InstanceVar
                    | DeclKind::InstanceVarOpt,
                ) => unreachable!(),
            };
            return Err(self.syn_msg(first_pos, msg));
        }
        if let Some(q_pos) = mark_pos
            && !matches!(kind, Some(DeclKind::LetOpt | DeclKind::InstanceVarOpt))
        {
            return Err(self.syn_msg(
                q_pos,
                format!(
                    "Cannot assign with `?` to `{shown}`: it is declared without `?`, so it may not hold `void`."
                ),
            ));
        }
        Ok(())
    }

    /// Formats a name which a reference like `<namespace>.<key>` has made, as an error which
    /// can only mean a name shows it: each part as it is, if a program can write it so
    /// there, and otherwise as a string literal (`LanguageParser.#namespaceRefTextOf`).
    fn namespace_ref_text_of(&self, name: &FlanStringAtom) -> String {
        let outer = self.outer_namespace_refs.iter();
        let outer = outer.map(|r| (&r.namespace, &r.key, &r.name));
        let own = self.imports.iter().filter_map(|import| {
            let namespace = import.namespace.as_ref()?;
            Some(
                import
                    .bindings
                    .iter()
                    .map(move |b| (namespace, &b.key, &b.name)),
            )
        });
        let (namespace, key, _) = outer
            .chain(own.flatten())
            .find(|(_, _, whole)| *whole == name)
            .expect("it's the name of a reference");
        let shown = match namespace.as_ascii() {
            Some(word) if is_reserved_word(word) => format!("\"{word}\""),
            _ => name_text_of_atom(namespace),
        };
        format!("{shown}.{}", name_text_of_atom(key))
    }

    #[allow(clippy::too_many_arguments)]
    fn start_assignment(
        &mut self,
        name: FlanStringAtom,
        name_span: Span,
        first_pos: usize,
        first_is_reserved: bool,
        doc_pos: Option<usize>,
        marked_unused: Option<usize>,
        exported: Option<usize>,
        closer: Option<&'static str>,
        result_kind: Option<ResultKind>,
        at_top: bool,
        statements: Vec<Statement>,
        separated: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let is_ns_ref = self.namespace_refs.contains(&name) && self.declaration_of(&name).is_none();
        let kind = if is_ns_ref {
            Some(DeclKind::Import)
        } else {
            self.declaration_of(&name)
        };
        let depth = if is_ns_ref {
            0
        } else {
            self.decl_scopes.depth_of(&name)
        };
        let waits = !is_ns_ref
            && self.class_scopes.last().is_some_and(|cs| depth < cs.depth)
            && !first_is_reserved;
        let peek = self.lexer.peek_token();

        // At a REPL entry's top level, plain `x = expr` on an undeclared name
        // declares `x` as a `let`.
        if self.mode == ParseMode::Repl
            && self.decl_scopes.depth() == 1
            && kind.is_none()
            && peek.is_punct("=")
        {
            self.check_not_block_name(&name, first_pos)?;
            self.lexer.next_token()?; // consume `=`
            self.lexer.end_at_line_breaks();
            self.lexer.skip_to_token()?;
            stack.push(ParseFrame::BlockBody {
                closer,
                result_kind,
                at_top,
                statements,
                separated,
                pending: BlockPending::ReplImplicitLet {
                    name,
                    name_span,
                    first_pos,
                    doc_pos,
                    marked_unused,
                },
            });
            return Ok(Step::Call(Task::Expr {
                in_list: true,
                closer,
                comma_ends: false,
                given: None,
            }));
        }

        let shown = if is_ns_ref {
            self.namespace_ref_text_of(&name)
        } else {
            reference_text_of(&name)
        };
        if !waits {
            self.check_assignable(&shown, kind, first_pos, None)?;
        }

        let op_tok = self.lexer.next_token()?;
        let op_str = match op_tok.kind {
            FlanTokenKind::Punct(s) => s,
            _ => unreachable!(),
        };

        self.lexer.end_at_line_breaks();
        self.lexer.skip_to_token()?;

        let mark = if op_str == "=" {
            self.consume_punct("?")?
        } else {
            None
        };

        if waits {
            self.class_scopes
                .last_mut()
                .expect("waits requires active class scope")
                .assignments
                .push(DeferredAssignment {
                    name: name.clone(),
                    text: shown,
                    kind,
                    depth,
                    first_pos,
                    mark_pos: mark.as_ref().map(|t| t.pos),
                });
        } else if let Some(ref q_tok) = mark {
            self.check_assignable(&shown, kind, first_pos, Some(q_tok.pos))?;
        }

        if op_str != "=" {
            let compound = match op_str {
                "+=" => CompoundOp::Add,
                "-=" => CompoundOp::Sub,
                "*=" => CompoundOp::Mul,
                "/=" => CompoundOp::Div,
                "%=" => CompoundOp::Rem,
                "**=" => CompoundOp::Pow,
                "&=" => CompoundOp::BitAnd,
                "|=" => CompoundOp::BitOr,
                "^=" => CompoundOp::BitXor,
                "<<=" => CompoundOp::Shl,
                ">>=" => CompoundOp::Shr,
                _ => unreachable!(),
            };
            stack.push(ParseFrame::BlockBody {
                closer,
                result_kind,
                at_top,
                statements,
                separated,
                pending: BlockPending::Assign {
                    name,
                    name_span,
                    first_pos,
                    op: Some(compound),
                    optional_span: None,
                    doc_pos,
                    marked_unused,
                    exported,
                },
            });
            return Ok(Step::Call(Task::Expr {
                in_list: true,
                closer,
                comma_ends: false,
                given: None,
            }));
        }

        if let Some(q_tok) = mark {
            let q_span = self.span_of(q_tok.pos, q_tok.end);
            stack.push(ParseFrame::BlockBody {
                closer,
                result_kind,
                at_top,
                statements,
                separated,
                pending: BlockPending::Assign {
                    name,
                    name_span,
                    first_pos,
                    op: None,
                    optional_span: Some(q_span),
                    doc_pos,
                    marked_unused,
                    exported,
                },
            });
            self.skip_to_operand(true)?;
            stack.push(ParseFrame::MarkedResult { in_list: true });
            return Ok(Step::Call(Task::Operand {
                in_list: true,
                closer,
                comma_ends: false,
                given: None,
            }));
        }

        stack.push(ParseFrame::BlockBody {
            closer,
            result_kind,
            at_top,
            statements,
            separated,
            pending: BlockPending::Assign {
                name,
                name_span,
                first_pos,
                op: None,
                optional_span: None,
                doc_pos,
                marked_unused,
                exported,
            },
        });
        Ok(Step::Call(Task::Expr {
            in_list: true,
            closer,
            comma_ends: false,
            given: None,
        }))
    }

    pub(super) fn parse_binding_guard(
        &mut self,
        name_mark: Option<&FlanToken>,
        binder: BinderKind,
    ) -> Result<(Option<GuardRef>, bool), ParseError> {
        if self.consume_punct("::")?.is_none() {
            return Ok((None, name_mark.is_some()));
        }
        let is_decl = binder == BinderKind::Declaration;
        if let Some(nm) = name_mark {
            let msg = if is_decl {
                "Cannot use `?` before the name in a declaration which has a guard: write it before the guard, right after the `::`."
            } else {
                "Cannot use `?` before the name of an argument which has a guard: write it before the guard, right after the `::`."
            };
            return Err(self.syn_msg(nm.pos, msg));
        }
        if is_decl {
            self.lexer.end_at_line_breaks();
        }
        let mark = self.consume_punct("?")?;
        if mark.is_some() && is_decl {
            self.lexer.end_at_line_breaks();
        }
        let next = self.lexer.peek_token();
        if let Some(m) = &mark
            && binder == BinderKind::RestArgument
        {
            return Err(self.syn_msg(
                m.pos,
                "Cannot use `?` in the guard of a rest argument, which is never `void`.",
            ));
        }
        if next.is_word(self.src(), "void") {
            let msg = match (is_decl, mark.is_some()) {
                (true, true) => {
                    "Cannot use `void` after `?` in a declaration guard: write `?` before the declared name, and no guard, for one which may be any value or `void`."
                }
                (true, false) => "Cannot use `void` as a declaration guard.",
                (false, true) => {
                    "Cannot use `void` after `?` in an argument guard: write `?` before the argument's name, and no guard, for an optional argument of any value."
                }
                (false, false) => {
                    "Cannot use `void` as an argument guard: write `?` for an optional argument."
                }
            };
            return Err(self.syn_msg(next.pos, msg));
        }
        let guard = self.parse_guard_name()?;
        Ok((Some(guard), mark.is_some()))
    }

    pub(super) fn parse_guard_name(&mut self) -> Result<GuardRef, ParseError> {
        let tok = self.lexer.next_token()?;
        let name = self.name_from(&tok, false)?;
        if self.declaration_of(&name) == Some(DeclKind::Namespace)
            && !self.lexer.peek_token().is_punct(".")
        {
            let ns = reference_text_of(&name);
            return Err(self.syn_msg(
                tok.pos,
                format!(
                    "Cannot use namespace `{ns}` as a value; name one of its bindings, `{ns}.<name>`."
                ),
            ));
        }
        self.record_var_ref(&name, tok.pos);
        Ok(GuardRef {
            name,
            span: self.span_from(tok.pos),
        })
    }

    fn parse_import_rest(&mut self, keyword: &FlanToken) -> Result<ImportDecl, ParseError> {
        if !self.lexer.peek_token().is_punct("{") {
            return self.parse_namespace_import_rest(keyword);
        }

        let open = self.expect_punct("{", None)?;
        let saved_line_mode = self.lexer.save_line_mode();
        let mut bindings: Vec<ImportBinding> = Vec::new();
        let mut declared: Vec<FlanStringAtom> = Vec::new();

        loop {
            let key_tok = self.lexer.next_token()?;
            let mut name_tok = key_tok.clone();
            let mut key: Option<FlanStringAtom> = None;

            if matches!(
                key_tok.kind,
                FlanTokenKind::Word { .. } | FlanTokenKind::String(_)
            ) && self.lexer.peek_token().is_punct(":")
            {
                key = Some(self.member_name_from_token(&key_tok)?);
                self.lexer.next_token()?;
                name_tok = self.lexer.next_token()?;
            }

            let name = self.name_from(&name_tok, true)?;
            let key = key.unwrap_or_else(|| name.clone());

            if self.decl_scopes.contains_in_current(&name)
                || self.bound_inside.as_ref() == Some(&name)
                || declared.contains(&name)
            {
                return Err(self.syn_msg(
                    name_tok.pos,
                    format!("Cannot declare `{}` twice.", reference_text_of(&name)),
                ));
            }

            bindings.push(ImportBinding {
                key,
                name: name.clone(),
                span: self.span_of(name_tok.pos, name_tok.end),
            });
            declared.push(name);

            let after = self.lexer.next_token()?;
            if after.is_punct("}") {
                break;
            }
            if !after.is_punct(",") {
                return Err(self.mismatch(&after, "`,` or `}`"));
            }

            self.lexer.skip_whitespace()?;
            let peek = self.lexer.peek_token();
            self.after_comma(&after, peek, "}")?;
        }

        self.lexer.restore_line_mode(saved_line_mode, open.pos);

        let from = self.lexer.next_token()?;
        if !from.is_word(self.src(), "from") {
            return Err(self.mismatch(&from, "`from`"));
        }

        let source = self.parse_import_source()?;
        let end = self.lexer.peek_token();
        if end.kind != FlanTokenKind::End && !end.is_punct(";") {
            return Err(self.mismatch(&end, "end of statement"));
        }

        for name in declared {
            self.decl_scopes.insert(name, DeclKind::Import);
        }

        Ok(ImportDecl {
            namespace: None,
            source,
            bindings,
            span: self.span_from(keyword.pos),
        })
    }

    fn parse_namespace_import_rest(
        &mut self,
        keyword: &FlanToken,
    ) -> Result<ImportDecl, ParseError> {
        let name_tok = self.lexer.next_token()?;
        let name = self.name_from(&name_tok, true)?;

        if self.decl_scopes.contains_in_current(&name) || self.bound_inside.as_ref() == Some(&name)
        {
            return Err(self.syn_msg(
                name_tok.pos,
                format!("Cannot declare `{}` twice.", reference_text_of(&name)),
            ));
        }

        let from = self.lexer.next_token()?;
        if !from.is_word(self.src(), "from") {
            return Err(self.mismatch(&from, "`from`"));
        }

        let source = self.parse_import_source()?;
        let end = self.lexer.peek_token();
        if end.kind != FlanTokenKind::End && !end.is_punct(";") {
            return Err(self.mismatch(&end, "end of statement"));
        }

        self.decl_scopes.insert(name.clone(), DeclKind::Namespace);
        let idx = self.imports.len();
        self.ns_import_index.insert(name.clone(), idx);

        Ok(ImportDecl {
            namespace: Some(name),
            source,
            bindings: Vec::new(),
            span: self.span_from(keyword.pos),
        })
    }

    /// Finishes the declaration of a project, whose record has been read: checks
    /// the record, and that what follows it ends the statement.
    fn finish_project(
        &mut self,
        keyword_pos: usize,
        open_pos: usize,
        saved_line_mode: LineModeState,
        item: ValueItem,
    ) -> Result<(), ParseError> {
        let (value, key_problem) = match item {
            ValueItem::Lit(value) => (Some(value), None),
            ValueItem::Expr { expr, .. } => match expr.literal_value() {
                // The wrong keys come first, if the text shows what every key
                // is.
                None => (
                    None,
                    literal_keys(&expr).and_then(|keys| Project::key_problem(keys.iter())),
                ),
                value => (value, None),
            },
            ValueItem::Optional(_) => (None, None),
        };
        let Some(Value::Record(record)) = value else {
            return Err(self.syn_msg(
                open_pos,
                key_problem.unwrap_or_else(|| {
                    "A project's record must be a literal, with nothing in it to evaluate."
                        .to_string()
                }),
            ));
        };
        let project = Project::from_record(&record, None)
            .map_err(|message| self.syn_msg(open_pos, message))?;

        self.lexer.restore_line_mode(saved_line_mode, open_pos);

        let end = self.lexer.peek_token();
        if end.kind != FlanTokenKind::End && !end.is_punct(";") {
            return Err(self.mismatch(&end, "end of statement"));
        }

        self.project = Some((project, self.span_from(keyword_pos)));
        self.consume_punct(";")?;
        Ok(())
    }

    /// Tells whether a token, just read, begins the declaration of a project,
    /// whether or not one may be there: the word `project`, with a `{` after it.
    /// Without that, it is a reserved word where a variable is meant.
    pub(super) fn is_project_start(&mut self, token: &FlanToken) -> bool {
        token.is_word(self.src(), "project") && self.lexer.peek_token().is_punct("{")
    }

    /// Tells whether a token, just read, begins the export of a module, whether or
    /// not one may be there: the word `export`, with the word `module` after it.
    fn is_module_export_start(&mut self, token: &FlanToken) -> bool {
        token.is_word(self.src(), "export") && self.lexer.peek_token().is_word(self.src(), "module")
    }

    /// Parses the export of a module, after its `export`: the word `module`, and the
    /// module's name, an identifier, which may be a reserved word, as a part of an
    /// import's source may. It must come among the program's imports, in a program
    /// which can export a module.
    fn parse_module_export_rest(
        &mut self,
        keyword: &FlanToken,
        at_top: bool,
    ) -> Result<ModuleExportDecl, ParseError> {
        let refusal = self
            .not_in_project
            .and_then(NotInProject::module_export_message);
        if at_top && self.is_prelude {
            return Err(self.syn_msg(keyword.pos, "A prelude has import statements only."));
        } else if at_top && let Some(message) = refusal {
            return Err(self.syn_msg(keyword.pos, message));
        } else if !(at_top && self.imports_open) {
            return Err(self.syn_msg(
                keyword.pos,
                "Cannot use `export module` except at the top of a program, among its imports.",
            ));
        }

        self.lexer.next_token()?;
        let name_tok = self.lexer.next_token()?;
        let name = match name_tok.kind {
            FlanTokenKind::Word { is_identifier: id }
                if id || is_identifier(name_tok.text(self.src())) =>
            {
                FlanStringAtom::from(name_tok.text(self.src()))
            }
            _ => return Err(self.mismatch(&name_tok, "a module's name")),
        };

        let end = self.lexer.peek_token();
        if end.is_punct(".") {
            return Err(self.syn_msg(
                end.pos,
                "Cannot use `.` in the name of an exported module; a module exports only the modules directly in it.",
            ));
        } else if end.kind != FlanTokenKind::End && !end.is_punct(";") {
            return Err(self.mismatch(&end, "end of statement"));
        } else if self.module_exports.iter().any(|e| e.name == name) {
            let shown = name_tok.text(self.src());
            return Err(self.syn_msg(
                name_tok.pos,
                format!("Cannot export the module `{shown}` twice."),
            ));
        }

        Ok(ModuleExportDecl {
            name,
            span: self.span_from(keyword.pos),
        })
    }

    /// Makes the error for a `project` where the declaration of a project may
    /// not be.
    pub(super) fn project_not_allowed(&self, pos: usize, at_top: bool) -> ParseError {
        if at_top && self.is_prelude {
            self.syn_msg(pos, "A prelude has import statements only.")
        } else if at_top && let Some(kind) = self.not_in_project {
            self.syn_msg(pos, kind.message())
        } else if at_top && self.project.is_some() {
            self.syn_msg(pos, "Cannot declare a project twice.")
        } else {
            self.syn_msg(
                pos,
                "Cannot use `project` except at the top of a program, before its imports.",
            )
        }
    }

    fn parse_import_source(&mut self) -> Result<FlanStringAtom, ParseError> {
        let what = "an import source, `<scheme>:<path>`";
        let scheme = self.lexer.next_token()?;
        let scheme_ok = match scheme.kind {
            FlanTokenKind::Word { is_identifier: id } => {
                id || is_identifier(scheme.text(self.src()))
            }
            _ => false,
        };
        if !scheme_ok {
            return Err(self.mismatch(&scheme, what));
        }

        let colon = self.lexer.peek_token();
        if !colon.is_punct(":") || colon.pos != scheme.end {
            return Err(self.mismatch(&colon, "`:` right after the scheme"));
        }
        self.lexer.next_token()?;

        let path = self.lexer.peek_token();
        if !matches!(path.kind, FlanTokenKind::Word { .. }) || path.pos != colon.end {
            let scheme_text = scheme.text(self.src());
            if is_module_scheme(scheme_text) {
                return Err(self.syn_msg(
                    scheme.pos,
                    format!("Expected a module's name right after `{scheme_text}:`."),
                ));
            }
            return Ok(FlanStringAtom::from(format!(
                "{}:",
                scheme.text(self.src())
            )));
        }
        let path_ok = match path.kind {
            FlanTokenKind::Word { is_identifier: id } => id || is_identifier(path.text(self.src())),
            _ => false,
        };
        if !path_ok {
            return Err(self.mismatch(&path, what));
        }
        self.lexer.next_token()?;

        let mut end = path.end;
        loop {
            let dot = self.lexer.peek_token();
            if dot.is_punct("/") && dot.pos == end {
                return Err(self.syn_msg(
                    dot.pos,
                    "Cannot use `/` in a module's name; its parts are joined by `.`.",
                ));
            }
            if !dot.is_punct(".") || dot.pos != end {
                return Ok(FlanStringAtom::from(&self.src()[scheme.pos..end]));
            }
            self.lexer.next_token()?;

            let part = self.lexer.peek_token();
            let is_name = match part.kind {
                FlanTokenKind::Word { is_identifier: id } => {
                    id || is_identifier(part.text(self.src()))
                }
                _ => false,
            };
            if !is_name || part.pos != dot.end {
                return Err(self.mismatch(&part, "an identifier right after the `.`"));
            }
            self.lexer.next_token()?;
            end = part.end;
        }
    }

    /// Checks that the next token, where an escaping form takes no value, begins one, if it's
    /// malformed: a string which does not end does, say. A comment or a doc comment which does not
    /// end does not, nor does a character which begins no token. The error is then the token's own.
    #[cold]
    pub(super) fn check_value_begun(&self, next: &FlanToken) -> Result<(), ParseError> {
        let FlanTokenKind::Malformed(error) = &next.kind else {
            return Ok(());
        };
        let rest = &self.src()[next.pos..];
        let begins = !rest.starts_with("---")
            && rest.starts_with(|c: char| {
                c.is_ascii_digit() || matches!(c, '"' | '`' | '@' | '+' | '-')
            });
        if begins {
            Ok(())
        } else {
            Err(self.syn((**error).clone()))
        }
    }

    pub(super) fn start_return(
        &mut self,
        kw_pos: usize,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        let Some(ctx) = self.return_uses.last_mut() else {
            return Err(self.syn_msg(kw_pos, "Cannot use `return` outside a function."));
        };
        ctx.used = true;
        let result_kind = ctx.result_kind;

        if in_list {
            self.lexer.end_at_line_breaks();
        }
        let next = self.lexer.peek_token();
        let marked = next.is_punct("?");
        let has_value = marked || !ends_escape_form(&next, self.src());

        if !has_value && result_kind == Some(ResultKind::Guard) {
            return Err(self.bare_return_with_guard(kw_pos));
        }

        let refusal = match result_kind {
            Some(ResultKind::Void) => Some("Cannot return a value from this function."),
            Some(ResultKind::Constructor) => Some("Cannot return a value from a constructor."),
            Some(ResultKind::StaticBlock) => Some("Cannot return a value from a static block."),
            Some(ResultKind::Guard | ResultKind::Optional) | None => None,
        };
        if has_value && let Some(msg) = refusal {
            self.check_value_begun(&next)?;
            return Err(self.syn_msg(kw_pos, msg));
        }
        if next.is_punct("=>") {
            return Err(self.syn_msg(
                next.pos,
                "Cannot use a `=>` after `return`: write `return <value>`.",
            ));
        }

        let target_span = self.span_from(kw_pos);
        self.start_escape_value(
            kw_pos,
            "return",
            FlanStringAtom::from("break return"),
            target_span,
            "return",
            in_list,
            closer,
            comma_ends,
            stack,
        )
    }

    /// A `return` with no value, or with `void` for one, in a function whose result guard requires
    /// a value.
    fn bare_return_with_guard(&self, kw_pos: usize) -> ParseError {
        self.syn_msg(
            kw_pos,
            "Cannot use `return` without a value in this function.",
        )
    }

    /// Checks a function's `=>` result, of its body or at the top of its body block, by the
    /// function's result guard: the result can't be `void` if the guard requires a value.
    pub(super) fn check_result_value(
        &self,
        result_kind: Option<ResultKind>,
        result: &Expr,
        arrow_pos: usize,
    ) -> Result<(), ParseError> {
        if result_kind == Some(ResultKind::Guard) && matches!(result, Expr::Void { .. }) {
            return Err(self.syn_msg(
                arrow_pos,
                "Cannot use `=>` without a value in this function.",
            ));
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn start_escape_value(
        &mut self,
        kw_pos: usize,
        kw_word: &'static str,
        target_name: FlanStringAtom,
        target_span: Span,
        form_text: &str,
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        self.record_var_ref(&target_name, kw_pos);
        if in_list {
            self.lexer.end_at_line_breaks();
        }
        let next = self.lexer.peek_token();
        if next.is_punct("=>") {
            return Err(self.syn_msg(
                next.pos,
                format!("Cannot use a `=>` after `{form_text}`: write `{form_text} <value>`."),
            ));
        }
        let marked = next.is_punct("?");
        if !marked && ends_escape_form(&next, self.src()) {
            let span = self.span_from(kw_pos);
            let call = Expr::MethodCall {
                target: Box::new(Expr::Var {
                    name: target_name,
                    span: target_span,
                }),
                name: FlanStringAtom::from("break"),
                name_span: Span::default(),
                args: Vec::new(),
                args_span: span.clone(),
                span,
            };
            return Ok(Step::Done(Ret::Primary(PrimaryResult {
                expr: call,
                prefix_op: None,
                bare_form: Some((kw_word, kw_pos)),
            })));
        }

        self.nesting += 1;
        if marked {
            let q = self.lexer.next_token()?;
            stack.push(ParseFrame::EscapeValue {
                kw_pos,
                kw_word,
                target_name,
                target_span,
                is_opt: true,
                opt_pos: q.pos,
            });
            self.skip_to_operand(in_list)?;
            stack.push(ParseFrame::MarkedResult { in_list });
            return Ok(Step::Call(Task::Operand {
                in_list,
                closer,
                comma_ends,
                given: None,
            }));
        }

        stack.push(ParseFrame::EscapeValue {
            kw_pos,
            kw_word,
            target_name,
            target_span,
            is_opt: false,
            opt_pos: 0,
        });
        Ok(Step::Call(Task::Expr {
            in_list,
            closer,
            comma_ends,
            given: None,
        }))
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn resume_escape_value(
        &mut self,
        kw_pos: usize,
        kw_word: &'static str,
        target_name: FlanStringAtom,
        target_span: Span,
        is_opt: bool,
        opt_pos: usize,
        ret: Ret,
    ) -> Result<Step, ParseError> {
        let Ret::Expr(val_pe) = ret else {
            unreachable!();
        };
        self.nesting -= 1;
        if kw_word == "return"
            && let Some(ctx) = self.return_uses.last()
            && ctx.result_kind == Some(ResultKind::Guard)
            && matches!(val_pe.expr, Expr::Void { .. })
        {
            return Err(self.bare_return_with_guard(kw_pos));
        }
        let arg = if is_opt {
            CallArg::OptionalPositional {
                expr: Box::new(val_pe.expr),
                span: self.span_from(opt_pos),
            }
        } else {
            let span = val_pe.expr.span().clone();
            CallArg::Positional {
                expr: Box::new(val_pe.expr),
                span,
            }
        };
        let span = self.span_from(kw_pos);
        let call = Expr::MethodCall {
            target: Box::new(Expr::Var {
                name: target_name,
                span: target_span,
            }),
            name: FlanStringAtom::from("break"),
            name_span: Span::default(),
            args: vec![arg],
            args_span: span.clone(),
            span,
        };
        Ok(Step::Done(Ret::Primary(PrimaryResult {
            expr: call,
            prefix_op: None,
            bare_form: Some((kw_word, kw_pos)),
        })))
    }
}

/// Gets the keys of a record literal, in the order of the text, or `None` if the
/// text doesn't show what they all are: if there is a spread, or a key which
/// isn't a literal symbol.
fn literal_keys(record: &Expr) -> Option<Vec<FlanStringAtom>> {
    let Expr::Record { entries, .. } = record else {
        return None;
    };
    entries
        .iter()
        .map(|entry| match entry {
            RecordEntry::Pair(pair) => match &pair.key {
                RecordKey::Static(key) => Some(key.clone()),
                RecordKey::Computed(key) => match key.literal_value()? {
                    Value::Symbol(key) => Some(key.into_atom()),
                    _ => None,
                },
            },
            RecordEntry::Spread { .. } => None,
        })
        .collect()
}

pub(super) fn ends_escape_form(token: &FlanToken, src: &str) -> bool {
    matches!(
        token.kind,
        FlanTokenKind::End | FlanTokenKind::Punct(";" | "}" | ")" | "]" | "," | ":" | ".")
    ) || (is_binary_operator(token, src)
        && !matches!(token.kind, FlanTokenKind::Punct("!" | "~" | "+" | "-")))
}
