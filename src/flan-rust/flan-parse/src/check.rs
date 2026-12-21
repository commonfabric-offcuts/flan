//! Static lexical-scope, binding, and unused-variable checker run after
//! parsing and before evaluation.

use std::collections::HashMap;

use flan_ast::{ArrayItem, CallArg, Expr, PickleTag, Program, RecordKey, RecordValue, Statement};
use flan_data_model::{Problem, RuntimeError};
use flan_fval1::{SyntaxError, SyntaxLocation};
use flan_util::{Span, Wtf8String, position_of};

use crate::parser::{ParseError, ParseMode};

/// Kind of binding in a lexical scope.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BindingKind {
    /// Universal prelude import or `intrinsics` (top-level; cannot be
    /// redeclared at top level or assigned).
    Prelude,
    /// Host grant (such as `stdout`, `stderr`, `args`, `argv`, `env`; bound
    /// outside the program so it may be read free or shadowed, never
    /// assigned).
    Grant,
    /// Immutable `const` declaration.
    Const,
    /// Mutable `let` variable (with whether `?` allows `void`).
    Let {
        /// Whether declared with `?`.
        optional: bool,
    },
}

/// Metadata for a single binding in scope.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct BindingInfo {
    /// Whether the binding is prelude, grant, `const`, or `let`.
    pub kind: BindingKind,
}

/// Snapshot of known outer bindings (prelude, grants, or persistent REPL
/// session bindings).
pub type ScopeBindings = HashMap<Wtf8String, BindingInfo>;

struct TrackedBinding {
    name: Wtf8String,
    span: Span,
    marked_unused: bool,
    used: bool,
}

struct ScopeFrame {
    bindings: HashMap<Wtf8String, (BindingInfo, Option<usize>)>,
}

/// Validates lexical scoping and unused bindings of `program`.
///
/// Enforces:
/// * No duplicate declarations within the same scope (including top-level
///   re-declaration of universal prelude names or existing REPL bindings).
/// * No reference to a name inside its own `const`/`let` initializer.
/// * Every variable reference resolves to a binding in scope.
/// * Every assignment targets a `let` variable in scope, and `x = ?y` targets
///   an optional `let ?x` variable.
/// * Unused-binding checks (every local `const`/`let` must be read unless
///   marked `unused`, and `unused`-marked bindings must not be read; top-level
///   bindings are exempt from unused checks in [`ParseMode::Repl`]).
pub fn check_program(
    program: &Program,
    source: &str,
    path: Option<&str>,
    mode: ParseMode,
    prelude: &ScopeBindings,
    grants: &ScopeBindings,
    top_level: &ScopeBindings,
) -> Result<(), ParseError> {
    // Scope 0: host grants (may be shadowed at top level).
    let grant_frame = ScopeFrame {
        bindings: grants
            .iter()
            .map(|(k, &v)| (k.clone(), (v, None)))
            .collect(),
    };
    // Scope 1: universal prelude + prior top-level bindings (cannot be
    // redeclared at top level).
    let mut top_map: HashMap<Wtf8String, (BindingInfo, Option<usize>)> = prelude
        .iter()
        .map(|(k, &v)| (k.clone(), (v, None)))
        .collect();
    for (k, &v) in top_level {
        top_map.insert(k.clone(), (v, None));
    }
    let top_frame = ScopeFrame { bindings: top_map };

    let mut checker = ScopeChecker {
        source,
        path,
        mode,
        scopes: vec![grant_frame, top_frame],
        tracked: Vec::new(),
        forbidden_name: None,
    };

    for stmt in &program.statements {
        checker.check_stmt(stmt, true)?;
    }
    if let Some(res) = &program.result {
        checker.check_expr(&res.expr)?;
    }

    checker.check_tracked_unused()?;
    Ok(())
}

struct ScopeChecker<'a> {
    source: &'a str,
    path: Option<&'a str>,
    mode: ParseMode,
    /// Scope stack: 0 = grants, 1 = top-level (prelude + program/REPL), 2+ = blocks.
    scopes: Vec<ScopeFrame>,
    /// Bindings tracked for unused/marked-unused diagnostics in declaration order.
    tracked: Vec<TrackedBinding>,
    /// Name currently being declared in an initializer.
    forbidden_name: Option<Wtf8String>,
}

impl ScopeChecker<'_> {
    #[cold]
    fn syn_err_at(&self, span: &Span, msg: impl Into<String>) -> ParseError {
        let offset = span.start.unwrap_or(0);
        let pos = position_of(self.source, offset);
        let loc = SyntaxLocation {
            path: self.path.map(str::to_string),
            line: Some(pos.line),
            column: Some(pos.column),
        };
        ParseError::Syntax(Box::new(SyntaxError::new(msg, loc)))
    }

    fn lookup(&self, name: &Wtf8String) -> Option<(BindingInfo, Option<usize>)> {
        for scope in self.scopes.iter().rev() {
            if let Some(&entry) = scope.bindings.get(name) {
                return Some(entry);
            }
        }
        None
    }

    fn mark_read(&mut self, name: &Wtf8String) -> bool {
        if let Some((_, tracked_idx)) = self.lookup(name) {
            if let Some(idx) = tracked_idx {
                self.tracked[idx].used = true;
            }
            true
        } else {
            false
        }
    }

    fn check_tracked_unused(&self) -> Result<(), ParseError> {
        for b in &self.tracked {
            if !b.marked_unused && !b.used {
                return Err(self.syn_err_at(
                    &b.span,
                    format!(
                        "Unused variable `{}`: use it, or mark it `unused`.",
                        b.name.to_string_lossy()
                    ),
                ));
            }
            if b.marked_unused && b.used {
                return Err(self.syn_err_at(
                    &b.span,
                    format!(
                        "Cannot mark `{}` unused: it is used.",
                        b.name.to_string_lossy()
                    ),
                ));
            }
        }
        Ok(())
    }

    fn check_stmt(&mut self, stmt: &Statement, is_top_level: bool) -> Result<(), ParseError> {
        match stmt {
            Statement::Const {
                name,
                name_span,
                unused,
                value,
                span,
                ..
            } => {
                if self
                    .scopes
                    .last()
                    .is_some_and(|s| s.bindings.contains_key(name))
                {
                    return Err(self.syn_err_at(
                        name_span,
                        format!("Cannot declare `{}` twice.", name.to_string_lossy()),
                    ));
                }
                let prev = self.forbidden_name.replace(name.clone());
                let res = self.check_expr(value);
                self.forbidden_name = prev;
                res?;

                let track_idx = if is_top_level && self.mode == ParseMode::Repl && !unused {
                    None
                } else {
                    let idx = self.tracked.len();
                    self.tracked.push(TrackedBinding {
                        name: name.clone(),
                        span: span.clone(),
                        marked_unused: *unused,
                        used: false,
                    });
                    Some(idx)
                };
                if let Some(scope) = self.scopes.last_mut() {
                    scope.bindings.insert(
                        name.clone(),
                        (
                            BindingInfo {
                                kind: BindingKind::Const,
                            },
                            track_idx,
                        ),
                    );
                }
                Ok(())
            }
            Statement::Let {
                name,
                name_span,
                optional,
                unused,
                value,
                span,
            } => {
                if self
                    .scopes
                    .last()
                    .is_some_and(|s| s.bindings.contains_key(name))
                {
                    return Err(self.syn_err_at(
                        name_span,
                        format!("Cannot declare `{}` twice.", name.to_string_lossy()),
                    ));
                }
                if let Some(init) = value {
                    let prev = self.forbidden_name.replace(name.clone());
                    let res = self.check_expr(init);
                    self.forbidden_name = prev;
                    res?;
                }

                let track_idx = if is_top_level && self.mode == ParseMode::Repl && !unused {
                    None
                } else {
                    let idx = self.tracked.len();
                    self.tracked.push(TrackedBinding {
                        name: name.clone(),
                        span: span.clone(),
                        marked_unused: *unused,
                        used: false,
                    });
                    Some(idx)
                };
                if let Some(scope) = self.scopes.last_mut() {
                    scope.bindings.insert(
                        name.clone(),
                        (
                            BindingInfo {
                                kind: BindingKind::Let {
                                    optional: *optional,
                                },
                            },
                            track_idx,
                        ),
                    );
                }
                Ok(())
            }
            Statement::Assign {
                name,
                name_span,
                optional_span,
                op,
                value,
                ..
            } => {
                if self.forbidden_name.as_ref() == Some(name) {
                    return Err(self.syn_err_at(
                        name_span,
                        format!(
                            "Cannot use `{}` in its own declaration.",
                            name.to_string_lossy()
                        ),
                    ));
                }
                let name_text = name.to_string_lossy().into_owned();
                match self.lookup(name) {
                    None
                    | Some((
                        BindingInfo {
                            kind: BindingKind::Grant,
                        },
                        _,
                    )) => {
                        return Err(self.syn_err_at(
                            name_span,
                            format!("Cannot assign to undeclared variable `{name_text}`."),
                        ));
                    }
                    Some((
                        BindingInfo {
                            kind: BindingKind::Const,
                        },
                        _,
                    )) => {
                        return Err(
                            self.syn_err_at(name_span, format!("Cannot bind `const {name_text}`."))
                        );
                    }
                    Some((
                        BindingInfo {
                            kind: BindingKind::Prelude,
                        },
                        _,
                    )) => {
                        let subject = if name_text == "intrinsics" {
                            "`intrinsics`".to_string()
                        } else {
                            format!("`import {name_text}`")
                        };
                        return Err(self.syn_err_at(name_span, format!("Cannot bind {subject}.")));
                    }
                    Some((
                        BindingInfo {
                            kind: BindingKind::Let { optional: let_opt },
                        },
                        tracked_idx,
                    )) => {
                        if let Some(q_span) = optional_span
                            && !let_opt
                        {
                            return Err(self.syn_err_at(
                                q_span,
                                format!(
                                    "Cannot assign with `?` to `{name_text}`: it is declared without `?`, so it may not hold `void`."
                                ),
                            ));
                        }
                        // Compound assignment (`x += 1`) reads `x`; plain `x = 1` does not.
                        if op.is_some()
                            && let Some(idx) = tracked_idx
                        {
                            self.tracked[idx].used = true;
                        }
                    }
                }
                self.check_expr(value)
            }
            Statement::Expr(expr) => self.check_expr(expr),
        }
    }

    fn check_expr(&mut self, expr: &Expr) -> Result<(), ParseError> {
        match expr {
            Expr::Literal { .. } | Expr::Void { .. } => Ok(()),
            Expr::Var { name, span } => {
                if self.forbidden_name.as_ref() == Some(name) {
                    return Err(self.syn_err_at(
                        span,
                        format!(
                            "Cannot use `{}` in its own declaration.",
                            name.to_string_lossy()
                        ),
                    ));
                }
                if !self.mark_read(name) {
                    return Err(ParseError::Runtime(
                        RuntimeError::new(Problem::UnboundVariable {
                            reference: name.clone(),
                        })
                        .with_span(span.clone()),
                    ));
                }
                Ok(())
            }
            Expr::Array { items, .. } => {
                for item in items {
                    match item {
                        ArrayItem::Element(e) | ArrayItem::OptionalElement(e) => {
                            self.check_expr(e)?;
                        }
                        ArrayItem::Hole { count: Some(c), .. } => self.check_expr(c)?,
                        ArrayItem::Hole { count: None, .. } => {}
                    }
                }
                Ok(())
            }
            Expr::Record { entries, .. } => {
                for entry in entries {
                    if let RecordKey::Computed(k) = &entry.key {
                        self.check_expr(k)?;
                    }
                    match &entry.value {
                        RecordValue::Expr(v) | RecordValue::Optional(v) => self.check_expr(v)?,
                        RecordValue::Delete(_) => {}
                    }
                }
                Ok(())
            }
            Expr::Pickle { tag, payload, .. } => {
                if let PickleTag::Computed(t) = tag {
                    self.check_expr(t)?;
                }
                self.check_expr(payload)
            }
            Expr::Unary { operand, .. } => self.check_expr(operand),
            Expr::Binary { left, right, .. } => {
                self.check_expr(left)?;
                self.check_expr(right)
            }
            Expr::Get { target, .. } => self.check_expr(target),
            Expr::MethodCall { target, args, .. } => {
                self.check_expr(target)?;
                for arg in args {
                    match arg {
                        CallArg::Positional(e) | CallArg::OptionalPositional(e) => {
                            self.check_expr(e)?;
                        }
                    }
                }
                Ok(())
            }
            Expr::Index { target, key, .. } => {
                self.check_expr(target)?;
                self.check_expr(key)
            }
            Expr::Call { target, args, .. } => {
                self.check_expr(target)?;
                for arg in args {
                    match arg {
                        CallArg::Positional(e) | CallArg::OptionalPositional(e) => {
                            self.check_expr(e)?;
                        }
                    }
                }
                Ok(())
            }
            Expr::Block {
                statements, result, ..
            } => {
                let saved_forbidden = self.forbidden_name.take();
                self.scopes.push(ScopeFrame {
                    bindings: HashMap::new(),
                });
                let res = (|| {
                    for s in statements {
                        self.check_stmt(s, false)?;
                    }
                    if let Some(r) = result {
                        self.check_expr(&r.expr)?;
                    }
                    Ok(())
                })();
                self.scopes.pop();
                self.forbidden_name = saved_forbidden;
                res
            }
            Expr::If {
                test,
                then_branch,
                else_branch,
                ..
            } => {
                self.check_expr(test)?;
                self.check_expr(then_branch)?;
                if let Some(eb) = else_branch {
                    self.check_expr(eb)?;
                }
                Ok(())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use flan_util::Wtf8String;

    use super::{BindingInfo, BindingKind, check_program};
    use crate::parser::{ParseMode, parse_program};

    #[test]
    fn enforces_lexical_scope_and_unused_rules() {
        let mut prelude = HashMap::new();
        prelude.insert(
            Wtf8String::from("Int"),
            BindingInfo {
                kind: BindingKind::Prelude,
            },
        );
        let mut grants = HashMap::new();
        grants.insert(
            Wtf8String::from("stdout"),
            BindingInfo {
                kind: BindingKind::Grant,
            },
        );
        let empty = HashMap::new();

        // Unbound variable fails before evaluation.
        let p = parse_program("x; const x = 1", Some("t"), ParseMode::Eval).unwrap();
        let err = check_program(
            &p,
            "x; const x = 1",
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &grants,
            &empty,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Unbound variable: `x`"));

        // Self-reference in declaration fails even if outer `x` exists.
        let src = "const x = 1; => { const x = x + 1; => x }";
        let p = parse_program(src, Some("t"), ParseMode::Eval).unwrap();
        let err = check_program(
            &p,
            src,
            Some("t"),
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

        // Duplicate declaration fails, including redeclaring universal prelude.
        let src = "const x = 1; const x = 2; => x";
        let p = parse_program(src, Some("t"), ParseMode::Eval).unwrap();
        let err = check_program(
            &p,
            src,
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &grants,
            &empty,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Cannot declare `x` twice"));

        let src = "const Int = 1; => Int";
        let p = parse_program(src, Some("t"), ParseMode::Eval).unwrap();
        let err = check_program(
            &p,
            src,
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &grants,
            &empty,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Cannot declare `Int` twice"));

        // Assigning to `const` or undeclared / grant fails.
        let src = "const c = 1; c = 2; => c";
        let p = parse_program(src, Some("t"), ParseMode::Eval).unwrap();
        let err = check_program(
            &p,
            src,
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &grants,
            &empty,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Cannot bind `const c`"));

        let src = "stdout = 1";
        let p = parse_program(src, Some("t"), ParseMode::Eval).unwrap();
        let err = check_program(
            &p,
            src,
            Some("t"),
            ParseMode::Eval,
            &prelude,
            &grants,
            &empty,
        )
        .unwrap_err();
        assert!(
            err.to_string()
                .contains("Cannot assign to undeclared variable `stdout`")
        );

        // Unused variable fails in Eval mode, succeeds with `unused` or in Repl mode.
        let src = "const a = 1; => 2";
        let p = parse_program(src, Some("t"), ParseMode::Eval).unwrap();
        let err = check_program(
            &p,
            src,
            Some("t"),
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

        let src = "unused const a = 1; => 2";
        let p = parse_program(src, Some("t"), ParseMode::Eval).unwrap();
        assert!(
            check_program(
                &p,
                src,
                Some("t"),
                ParseMode::Eval,
                &prelude,
                &grants,
                &empty
            )
            .is_ok()
        );

        let src = "unused const a = 1; => a";
        let p = parse_program(src, Some("t"), ParseMode::Eval).unwrap();
        let err = check_program(
            &p,
            src,
            Some("t"),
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

        let src = "const a = 1";
        let p = parse_program(src, Some("t"), ParseMode::Repl).unwrap();
        assert!(
            check_program(
                &p,
                src,
                Some("t"),
                ParseMode::Repl,
                &prelude,
                &grants,
                &empty
            )
            .is_ok()
        );

        // Valid `let` assignment and block shadowing succeed.
        let src = "let x = 1; x += 2; => { const x = 10; => x } + x";
        let p = parse_program(src, Some("t"), ParseMode::Eval).unwrap();
        assert!(
            check_program(
                &p,
                src,
                Some("t"),
                ParseMode::Eval,
                &prelude,
                &grants,
                &empty
            )
            .is_ok()
        );
    }
}
