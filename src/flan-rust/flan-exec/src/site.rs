//! Places in compiled code, where calls are made and errors arise.

use flan_util::Span;

use crate::compile::{
    AssignGuardMode, ClassCodeId, CodeUnit, CompiledStmt, ExprId, FuncCodeId, MemberGuardMode,
    StmtId,
};
use crate::source::span_or;

/// A place where a call is made, or where an error is if one arises, in the code of a
/// call frame: the one which makes the call.
///
/// It names what's there, so that it costs nothing to pass along and to keep as a call
/// runs. The span is looked up, and gets the path of the code's source, only when an
/// error needs it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Site {
    /// No place: the call comes from outside the vat which the callee runs in.
    Nowhere,
    /// The place of the call which made the frame. It's where a constructor constructs
    /// its superclass's part when its class's text has no place for that.
    OwnCall,
    /// An expression.
    Expr(ExprId),
    /// A statement: where it checks a guard, if it's one which does.
    Stmt(StmtId),
    /// Where a function checks its result's guard.
    Result(FuncCodeId),
    /// A class, which is where its static constructor is called.
    Class(ClassCodeId),
    /// The constructor of a class.
    Ctor(ClassCodeId),
}

impl CodeUnit {
    /// Returns the span at `site`, as it was compiled: without the path of the source.
    /// It's empty if the code has none there.
    pub(crate) fn span_at(&self, site: Site) -> &Span {
        static NONE: Span = Span {
            path: None,
            start: None,
            length: None,
        };

        match site {
            Site::Nowhere => &NONE,
            Site::OwnCall => unreachable!("the call of a frame is in its caller's code"),
            Site::Expr(id) => self.exprs[id.0 as usize].span(),
            Site::Stmt(id) => self.stmts[id.0 as usize].check_span(),
            Site::Result(id) => {
                let func = &self.funcs[id.0 as usize];
                let result = func.result_guard.as_ref().expect("guarded result");
                span_or(&result.guard.span, &func.body_span)
            }
            Site::Class(id) => &self.classes[id.0 as usize].span,
            Site::Ctor(id) => &self.classes[id.0 as usize].ctor_span,
        }
    }
}

impl CompiledStmt {
    /// Returns the span of the statement itself.
    pub(crate) fn span(&self) -> &Span {
        match self {
            Self::Const { stmt_span, .. } | Self::Let { stmt_span, .. } => stmt_span,
            Self::Assign { span, .. } | Self::DefRun { span, .. } => span,
            Self::Placeholder
            | Self::FuncsRun { .. }
            | Self::MemberGuard { .. }
            | Self::Expr(_) => unreachable!("statement with no span of its own"),
        }
    }

    /// Returns the span where the statement checks a guard, or its own if there's none
    /// for that.
    fn check_span(&self) -> &Span {
        match self {
            Self::Const { guard: Some(g), .. } | Self::Let { guard: Some(g), .. } => {
                span_or(&g.span, self.span())
            }
            Self::Assign {
                guard_mode:
                    AssignGuardMode::CheckedConstInit { check_span, .. }
                    | AssignGuardMode::InitGuardedCell { check_span, .. }
                    | AssignGuardMode::SlotChecked { check_span, .. },
                ..
            } => span_or(check_span, self.span()),
            Self::MemberGuard {
                mode:
                    MemberGuardMode::CheckCell { check_span, .. }
                    | MemberGuardMode::InitCell {
                        check_span: Some(check_span),
                        ..
                    },
                ..
            } => check_span,
            _ => self.span(),
        }
    }
}
