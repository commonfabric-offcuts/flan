//! Streaming iterative Flan parser, based on the JS implementation's
//! `BaseValueParser`, `LanguageValueParser`, `LanguageParser`, `FlanParser`,
//! and `ReservedWords`.
//!
//! All expression, statement, block, `if`, `fn`, call, index, message-literal,
//! and compound-literal parsing runs on an explicit heap frame stack
//! (`Vec<ParseFrame>`) with zero call-stack recursion, so deeply nested inputs
//! cannot stack-overflow even on a 1 MiB debug stack. Compound value literals
//! (`[...]`, `{...}`, `#Tag [...]`, `#Tag {...}`) enforce
//! [`flan_fval1::MAX_DEPTH`] (512) per the manual.

mod args;
mod class;
mod control;
mod expr;
mod func;
mod literal;
mod literal_check;
mod member_order;
mod stmt;

use std::collections::{HashMap, HashSet};
use std::fmt;

use flan_ast::{
    ArrayItem, BlockResult, CallArg, CatchBinding, ClassTextProblem, CompoundOp, Expr, GuardRef,
    ImportBinding, ImportDecl, MessageName, ModuleExportDecl, NamespaceRefUse, NotInProject,
    PairFormKind, ParamDecl, PickleTag, Program, Project, RecordKey, RecordValue, ResultGuard,
    Statement, TemplateHole,
};
use flan_data_model::{MAX_SYMBOL_LENGTH, RuntimeError, Value};
use flan_fval1::internal::word_form_ahead;
use flan_fval1::{SyntaxError, SyntaxLocation};
use flan_util::{FlanString, FlanStringAtom, FlanStringAtomBuf, LineLocator, Span, is_identifier};

use crate::check::{BindingKind, ScopeBindings};
use crate::doc_section::DocSection;
use crate::lexer::{
    DocCommentData, FlanToken, FlanTokenKind, LineModeState, OpenDelimiters, StatementLexer,
    TemplateHoleStart, TemplateState,
};

use args::{ArgListKind, ArgRules, WrongKeywords};
use expr::{expression_ends, is_signed_start};

/// Parsing mode selecting how top-level statements and results are interpreted.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ParseMode {
    /// A program as a file which `flan` runs is: a block without braces.
    Program,
    /// A program in a file other than a project file: as `Program`, except that
    /// it cannot declare a project.
    OtherFile,
    /// A program which `flan` reads from stdin (`flan -`): as `Program`, except
    /// that it cannot declare a project.
    Stdin,
    /// `flan --eval '<src>'`: single expression if one expression with no `;`
    /// and no `=>`, otherwise a block without braces.
    Eval,
    /// A program of one expression (`flanCode.parse(..., form: @expression)`):
    /// parsed as `Eval` is, for the caller to check that it's one expression.
    Expression,
    /// Interactive REPL entry: implicit `x = expr` -> `let x = expr` for
    /// undeclared top-level names, and last expression statement promoted to
    /// an optional result.
    Repl,
    /// A Flan module (`src/flan-system/`): top-level `const`, function, and
    /// class statements may be prefixed with `export`, and top-level `=>` is
    /// disallowed.
    Module,
    /// A top-level program (`flanCode.parse(..., form: @topLevel)` / `fvi`):
    /// imports followed by statements, no top-level `=>` allowed.
    TopLevel,
}

/// Optional settings for [`parse_program_with_options`].
#[derive(Clone, Debug, Default)]
pub struct ParseOptions {
    /// Whether to keep doc comment text (`--debug-ast=docs`).
    pub keep_docs: bool,
    /// Starting line/column origin for syntax errors (from a stream after
    /// earlier reads).
    pub origin: flan_fval1::StreamOrigin,
    /// Name bound immediately inside the program's imports (the `itemName` of
    /// a `@topLevel` program, e.g. `it`), which an `import` may not bind.
    pub bound_inside: Option<FlanStringAtom>,
}

/// Error returned by parsing or static scope checking.
#[derive(Clone, Debug)]
pub enum ParseError {
    /// A Flan syntax or static-check error (`FlanSyntaxError`).
    Syntax(Box<SyntaxError>),
    /// A compile-time runtime error such as `UnboundVariable` or `MutableGuard`.
    Runtime(RuntimeError),
}

impl ParseError {
    /// Formats the error with its source location resolved by `locator`.
    pub fn format_with_source(
        &self,
        locator: Option<&LineLocator<'_>>,
        source_path: Option<&FlanStringAtom>,
    ) -> String {
        match self {
            Self::Syntax(e) => e.to_string(),
            Self::Runtime(e) => flan_fval1::format_runtime_error(e, locator, source_path),
        }
    }

    /// Returns whether this error ends the run (limit exceeded).
    pub fn ends_run(&self) -> bool {
        match self {
            Self::Syntax(e) => e.ends_run,
            Self::Runtime(e) => e.ends_run(),
        }
    }
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Syntax(e) => fmt::Display::fmt(e, f),
            Self::Runtime(e) => f.write_str(&flan_fval1::format_runtime_error(e, None, None)),
        }
    }
}

impl std::error::Error for ParseError {}

impl From<SyntaxError> for ParseError {
    fn from(e: SyntaxError) -> Self {
        Self::Syntax(Box::new(e))
    }
}

/// Returns `true` if `word` is a reserved word (`ReservedWords.has`).
pub(crate) use flan_ast::is_reserved_word;
/// Formats a variable name as Flan source (`VarRef.referenceTextOf`).
pub use flan_ast::{reference_text_of, variable_text_of};

/// Parses `source` in `mode` with the given `prelude` and `prior_bindings`,
/// returning an AST [`Program`].
///
/// `prelude` supplies top-level prelude declarations (`UniversalPrelude`
/// classes, `intrinsics`, and in `--eval`/REPL modes, `CommandLinePrelude`
/// namespaces). `prior_bindings` supplies previously declared bindings in a
/// persistent REPL session. Host grants (`stdout`, `stderr`, etc.) and the
/// automatic REPL `_` binding are NOT included here; they are passed to
/// [`crate::check_core_program`].
pub fn parse_program(
    source: &str,
    path: Option<&FlanStringAtom>,
    mode: ParseMode,
    prelude: &ScopeBindings,
    prior_bindings: &ScopeBindings,
) -> Result<Program, ParseError> {
    parse_program_with_options(
        source,
        path,
        mode,
        prelude,
        prior_bindings,
        ParseOptions::default(),
    )
}

/// Parses `source` in `mode` with `prelude`, `prior_bindings`, and [`ParseOptions`].
pub fn parse_program_with_options(
    source: &str,
    path: Option<&FlanStringAtom>,
    mode: ParseMode,
    prelude: &ScopeBindings,
    prior_bindings: &ScopeBindings,
    options: ParseOptions,
) -> Result<Program, ParseError> {
    let lexer = || StatementLexer::with_origin(source, path, options.origin);
    parse_program_inner(source, lexer, path, mode, prelude, prior_bindings, &options)
}

/// Parses a [`FlanString`], which may have unpaired surrogates, in `mode` with `prelude`,
/// `prior_bindings`, and [`ParseOptions`].
pub fn parse_program_string_with_options(
    source: &FlanString,
    path: Option<&FlanStringAtom>,
    mode: ParseMode,
    prelude: &ScopeBindings,
    prior_bindings: &ScopeBindings,
    options: ParseOptions,
) -> Result<Program, ParseError> {
    if let Some(utf8) = source.to_utf8() {
        return parse_program_with_options(&utf8, path, mode, prelude, prior_bindings, options);
    }
    let raw = source.to_utf8_bytes();
    let lossy = source.to_string_lossy();
    let lexer = || StatementLexer::with_wtf8_and_origin(&raw, &lossy, path, options.origin);
    parse_program_inner(&lossy, lexer, path, mode, prelude, prior_bindings, &options)
}

/// Parses a program, whose text `new_lexer` makes a lexer for: once, or if the name which the
/// parser made for a namespace reference turns out to be another variable's, again, with that and
/// the like to avoid (see [`Parser::taken_names`]). An error of such a parse may only come of the
/// name, so it counts only if the last one has it.
fn parse_program_inner<'a>(
    source: &'a str,
    new_lexer: impl Fn() -> StatementLexer<'a>,
    path: Option<&'a FlanStringAtom>,
    mode: ParseMode,
    prelude: &ScopeBindings,
    prior_bindings: &ScopeBindings,
    options: &ParseOptions,
) -> Result<Program, ParseError> {
    let mut taken = HashSet::new();
    let (parser, mut body) = loop {
        let options = options.clone();
        let mut parser =
            Parser::with_lexer(source, new_lexer(), mode, prelude, prior_bindings, options);
        parser.taken_names.extend(taken);
        let parsed = parser.parse_root();
        match parser.taken_names() {
            Some(names) => taken = names,
            None => break (parser, parsed?),
        }
    };
    if parser.has_class_with_statics {
        class::rewrite_all_state_refs(&mut body.statements, &mut body.result);
    }

    let (is_single_expr, statements, result) = match mode {
        ParseMode::Program
        | ParseMode::OtherFile
        | ParseMode::Stdin
        | ParseMode::Module
        | ParseMode::TopLevel => (false, body.statements, body.result),
        ParseMode::Eval | ParseMode::Expression => {
            if body.result.is_none()
                && !body.separated
                && body.statements.len() == 1
                && matches!(body.statements.first(), Some(Statement::Expr(_)))
            {
                (true, body.statements, None)
            } else {
                (false, body.statements, body.result)
            }
        }
        ParseMode::Repl => {
            if body.result.is_none() && !body.statements.is_empty() {
                if matches!(body.statements.last(), Some(Statement::Expr(_))) {
                    if body.statements.len() == 1 {
                        (true, body.statements, None)
                    } else {
                        let mut stmts = body.statements;
                        let Some(Statement::Expr(ref mut last_expr_slot)) = stmts.pop() else {
                            unreachable!();
                        };
                        let last_expr = std::mem::replace(
                            last_expr_slot,
                            Box::new(Expr::Void {
                                span: Span::default(),
                            }),
                        );
                        let span = last_expr.span().clone();
                        let res = BlockResult {
                            optional: true,
                            expr: last_expr,
                            span,
                        };
                        (false, stmts, Some(res))
                    }
                } else {
                    (false, body.statements, None)
                }
            } else {
                (false, body.statements, body.result)
            }
        }
    };

    let mut class_problems = parser.deferred_order_problems;
    class_problems.sort_by_key(|p| p.start);
    class_problems.extend(parser.deferred_class_problems);

    Ok(Program {
        path: path.cloned(),
        is_single_expr,
        project: parser.project,
        imports: parser.imports,
        module_exports: parser.module_exports,
        exports: parser.exports,
        namespace_refs: parser.outer_namespace_refs,
        statements,
        result,
        doc: if parser.keep_docs {
            parser.file_doc
        } else {
            None
        },
        ident_names: parser.ident_names,
        deferred_class_problems: class_problems,
        deferred_unused_problems: parser.deferred_unused_problems,
    })
}

/// Parses a prelude text containing only `import` statements (`FlanParser.parseImports`).
pub fn parse_imports(
    source: &str,
    path: Option<&FlanStringAtom>,
    universal_prelude: &ScopeBindings,
) -> Result<Vec<ImportDecl>, ParseError> {
    let lexer = StatementLexer::with_origin(source, path, Default::default());
    parse_imports_inner(source, lexer, path, universal_prelude)
}

/// Parses a possibly non-UTF-8 WTF-8 prelude text containing only `import` statements.
pub fn parse_imports_string(
    source: &FlanString,
    path: Option<&FlanStringAtom>,
    universal_prelude: &ScopeBindings,
) -> Result<Vec<ImportDecl>, ParseError> {
    if let Some(utf8) = source.to_utf8() {
        return parse_imports(&utf8, path, universal_prelude);
    }
    let raw = source.to_utf8_bytes();
    let lossy = source.to_string_lossy();
    let lexer = StatementLexer::with_wtf8_and_origin(&raw, &lossy, path, Default::default());
    parse_imports_inner(&lossy, lexer, path, universal_prelude)
}

fn parse_imports_inner<'a>(
    source: &'a str,
    lexer: StatementLexer<'a>,
    path: Option<&'a FlanStringAtom>,
    universal_prelude: &ScopeBindings,
) -> Result<Vec<ImportDecl>, ParseError> {
    let mut parser = Parser::with_lexer(
        source,
        lexer,
        ParseMode::Program,
        universal_prelude,
        &ScopeBindings::new(),
        ParseOptions::default(),
    );
    parser.is_prelude = true;
    let _body = parser.parse_root()?;
    if let Some(path) = path {
        for imp in &mut parser.imports {
            imp.span.path = Some(path.clone());
            for binding in &mut imp.bindings {
                if binding.span.start.is_some() {
                    binding.span.path = Some(path.clone());
                }
            }
        }
    }
    Ok(parser.imports)
}

/// A reference to a binding of a namespace's.
struct NamespaceRef {
    /// Where its text starts.
    start: usize,
    namespace: FlanStringAtom,
    key: FlanStringAtom,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum DeclKind {
    Const,
    Let,
    LetOpt,
    Function,
    Class,
    InstanceVar,
    InstanceVarOpt,
    Argument,
    Catch,
    Import,
    Namespace,
}

impl DeclKind {
    fn from_binding_kind(kind: BindingKind) -> Option<Self> {
        match kind {
            BindingKind::Prelude | BindingKind::Import => Some(Self::Import),
            BindingKind::Namespace => Some(Self::Namespace),
            BindingKind::Const => Some(Self::Const),
            BindingKind::Let { optional: false } => Some(Self::Let),
            BindingKind::Let { optional: true } => Some(Self::LetOpt),
            BindingKind::Function => Some(Self::Function),
            BindingKind::Class => Some(Self::Class),
            BindingKind::Grant => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum BinderKind {
    Declaration,
    Argument,
    RestArgument,
}

/// The rule for what a function's body may give as its result.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ResultKind {
    /// A result guard which is a name: always a value.
    Guard,
    /// A result guard with a `?`: a value or `void`.
    Optional,
    /// A result guard `void`: no value.
    Void,
    /// That it's a class's constructor: no value.
    Constructor,
    /// That it's a class's static block: no value.
    StaticBlock,
}

#[derive(Clone, Copy, Debug)]
struct ReturnContext {
    used: bool,
    result_kind: Option<ResultKind>,
}

struct ParsedBody {
    statements: Vec<Statement>,
    result: Option<BlockResult>,
    separated: bool,
}

struct ParsedExpr {
    expr: Expr,
    bare_form: Option<(&'static str, usize)>,
}

struct ParsedOperand {
    expr: Expr,
    start: usize,
    end: usize,
    operator: Option<String>,
    prefix_op: Option<&'static str>,
    bare_form: Option<(&'static str, usize)>,
    signed: bool,
}

struct GivenPrimary {
    expr: Expr,
    start: usize,
    prefix_op: Option<&'static str>,
    bare_form: Option<(&'static str, usize)>,
    signed: bool,
}

struct PrimaryResult {
    expr: Expr,
    prefix_op: Option<&'static str>,
    bare_form: Option<(&'static str, usize)>,
}

impl PrimaryResult {
    fn plain(expr: Expr) -> Self {
        Self {
            expr,
            prefix_op: None,
            bare_form: None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ValuePosition {
    Element,
    RecordValue,
    HoleCount,
}

impl ValuePosition {
    const fn closer(self) -> &'static str {
        match self {
            Self::RecordValue => "}",
            Self::Element | Self::HoleCount => "]",
        }
    }
}

type KeywordParamDecl = (
    FlanStringAtom,
    Option<FlanStringAtom>,
    Option<FlanToken>,
    usize,
);

enum ArrayEntry {
    LitValue(Value, Span),
    LitHoles(usize, Span),
    Expr(ArrayItem),
}

impl ArrayEntry {
    fn span(&self) -> &Span {
        match self {
            Self::LitValue(_, span) | Self::LitHoles(_, span) => span,
            Self::Expr(item) => item.span(),
        }
    }
}

enum RecEntryVal {
    Lit(Value, Span),
    Computed(RecordValue),
}

enum RecEntry {
    Pair {
        key: RecordKey,
        key_pos: usize,
        key_span: Span,
        val: RecEntryVal,
        val_span: Span,
        span: Span,
    },
    Spread {
        expr: Expr,
        span: Span,
    },
}

enum ValueItem {
    Lit(Value),
    Expr { expr: Expr, parenthesized: bool },
    Optional(Expr),
}

enum Task {
    BlockBody {
        closer: Option<&'static str>,
        result_kind: Option<ResultKind>,
    },
    Expr {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        given: Option<GivenPrimary>,
    },
    Operand {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        given: Option<GivenPrimary>,
    },
    Primary {
        token: FlanToken,
        closer: Option<&'static str>,
        in_list: bool,
        comma_ends: bool,
    },
    Value {
        token: FlanToken,
        position: Option<ValuePosition>,
        parent_depth: usize,
    },
    ArgList {
        closer: &'static str,
    },
    Class {
        first: FlanToken,
        doc: Option<FlanStringAtom>,
        /// Whether it is in a list, where a line break ends it before its `{`.
        in_list: bool,
    },
}

enum Ret {
    Body(ParsedBody),
    Expr(ParsedExpr),
    Operand(ParsedOperand),
    Primary(PrimaryResult),
    Value(ValueItem),
    ArgList(Vec<CallArg>),
}

enum Step {
    Call(Task),
    Done(Ret),
}

enum BlockPending {
    /// The record of a project's declaration.
    Project {
        keyword_pos: usize,
        open_pos: usize,
        saved_line_mode: LineModeState,
    },
    Result {
        arrow_pos: usize,
        opt: bool,
    },
    Decl {
        is_let: bool,
        optional: bool,
        guard: Option<GuardRef>,
        name: FlanStringAtom,
        name_span: Span,
        doc: Option<FlanStringAtom>,
        keyword_pos: usize,
        marked_unused: Option<usize>,
        exported: Option<usize>,
    },
    ReplImplicitLet {
        name: FlanStringAtom,
        name_span: Span,
        first_pos: usize,
        doc_pos: Option<usize>,
        marked_unused: Option<usize>,
    },
    Assign {
        name: FlanStringAtom,
        name_span: Span,
        first_pos: usize,
        op: Option<CompoundOp>,
        optional_span: Option<Span>,
        doc_pos: Option<usize>,
        marked_unused: Option<usize>,
        exported: Option<usize>,
    },
    ExprStmtPrimary {
        first_pos: usize,
        first_was_paren: bool,
        first_is_reserved: bool,
        signed: bool,
        doc_pos: Option<usize>,
        marked_unused: Option<usize>,
        exported: Option<usize>,
    },
    ExprStmtDone {
        first_pos: usize,
        outer_stmt_nesting: Option<usize>,
        doc_pos: Option<usize>,
        marked_unused: Option<usize>,
        exported: Option<usize>,
    },
}

enum IfState {
    Test,
    Then {
        test: Box<Expr>,
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
    Else {
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
}

enum WhileState {
    Cond,
    Body {
        cond: Box<Expr>,
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
}

enum TryState {
    Body {
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
    Handler {
        body: Box<Expr>,
        catch_binding: Option<CatchBinding>,
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
    Finally {
        body: Box<Expr>,
        catch_binding: Option<CatchBinding>,
        handler: Option<Box<Expr>>,
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
}

enum FnBodyState {
    Block {
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
    Arrow {
        arrow_pos: usize,
        result_opt: bool,
    },
}

enum CallKind {
    Call,
    Method {
        name: FlanStringAtom,
        name_span: Span,
    },
}

enum PostfixPending {
    Index,
    SliceEnd {
        method: &'static str,
        start_expr: Box<Expr>,
    },
    CallArgs {
        call_kind: CallKind,
        args_open_pos: usize,
    },
    ApplyMessage {
        star_pos: usize,
    },
}

enum ArgPending {
    Positional {
        arg_start: usize,
    },
    OptionalPositional {
        mark_pos: usize,
    },
    Spread {
        spread_pos: usize,
    },
    KeywordSpread {
        spread_pos: usize,
    },
    KeywordVal {
        key: RecordKey,
        key_span: Span,
        key_start: usize,
        is_opt: bool,
        opt_pos: usize,
    },
    ParenOrComputedKey {
        arg_start: usize,
    },
}

enum MessageLitState {
    ComputedName {
        open_paren_pos: usize,
    },
    Args {
        name: MessageName,
        args_open_pos: usize,
    },
}

enum ArrayState {
    Item {
        item_start: usize,
    },
    Continued {
        item_start: usize,
    },
    HoleCount {
        entry_start: usize,
    },
    Spread {
        spread_pos: usize,
    },
    IndexedVal {
        index: Box<Expr>,
        entry_start: usize,
    },
    IndexedOptVal {
        index: Box<Expr>,
        entry_start: usize,
        mark_pos: usize,
    },
}

enum RecordState {
    ComputedKey {
        key_pos: usize,
        open_paren_pos: usize,
    },
    Val {
        key: RecordKey,
        key_pos: usize,
        key_span: Span,
        val_start: usize,
    },
    Continued {
        key: RecordKey,
        key_pos: usize,
        key_span: Span,
        val_start: usize,
    },
    Spread {
        spread_pos: usize,
    },
}

enum PickleState {
    ComputedTag {
        open_paren_pos: usize,
    },
    BracketPayload {
        tag: PickleTag,
        has_expr: bool,
        payload_pos: usize,
    },
    ParenPayload {
        tag: PickleTag,
        has_expr: bool,
        open_paren_pos: usize,
    },
}

enum PairFormState {
    ComputedTag { open_paren_pos: usize },
    Value { tag: PickleTag },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum OpCluster {
    VoidWrangler,
    Comparison,
    Boolean,
    Arithmetic,
    Bitwise,
    Coercion,
    /// The `::` of a guard check. It is not an operator, but the parser treats
    /// it as one in a cluster by itself, so that it can't be mixed with any
    /// other.
    GuardCheck,
}

#[derive(Clone, Copy)]
struct BinaryOpInfo {
    cluster: OpCluster,
    level: u8,
    conjunct: bool,
}

enum ParseFrame {
    BlockBody {
        closer: Option<&'static str>,
        result_kind: Option<ResultKind>,
        at_top: bool,
        statements: Vec<Statement>,
        separated: bool,
        pending: BlockPending,
    },
    Paren,
    BlockExpr {
        open_pos: usize,
        saved_line_mode: LineModeState,
    },
    NamedBlock {
        kw_pos: usize,
        plain_name: FlanStringAtom,
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
    While {
        in_list: bool,
        kw_pos: usize,
        state: WhileState,
    },
    Try {
        in_list: bool,
        kw_pos: usize,
        state: TryState,
    },
    ThrowBraced {
        kw_pos: usize,
        open_brace_pos: usize,
        saved_line_mode: LineModeState,
    },
    ThrowValue {
        kw_pos: usize,
    },
    NewTarget {
        kw_pos: usize,
        kw_end: usize,
        open_pos: usize,
    },
    NewArgs {
        kw_pos: usize,
        kw_end: usize,
        open_pos: usize,
        target: Box<Expr>,
    },
    EscapeValue {
        kw_pos: usize,
        kw_word: &'static str,
        target_name: FlanStringAtom,
        target_span: Span,
        is_opt: bool,
        opt_pos: usize,
    },
    FnBody {
        in_list: bool,
        kw_pos: usize,
        name: Option<FlanStringAtom>,
        name_span: Option<Span>,
        params: Vec<ParamDecl>,
        result_guard: Option<ResultGuard>,
        binds_own_name: bool,
        doc_text: Option<FlanStringAtom>,
        doc_section: Option<Box<DocSection>>,
        arg_docs: Option<Vec<Option<FlanStringAtom>>>,
        state: FnBodyState,
    },
    ClassExtends {
        in_list: bool,
        kw_pos: usize,
        open_pos: usize,
        first_pos: usize,
        first_word: &'static str,
        is_final: bool,
        name: Option<FlanStringAtom>,
        name_span: Option<Span>,
        doc: Option<FlanStringAtom>,
        saved_line_mode: LineModeState,
    },
    ClassBody(Box<class::ClassBodyState>),
    SuperConstructArgs {
        kw_pos: usize,
        open_pos: usize,
    },
    SuperMethodArgs {
        kw_pos: usize,
        kw_end: usize,
        name: FlanStringAtom,
        name_span: Span,
        open_pos: usize,
    },
    ClassSideApplyMessage {
        kw_pos: usize,
        kw_end: usize,
        star_pos: usize,
    },
    ClassSideMethodArgs {
        kw_pos: usize,
        kw_end: usize,
        name: FlanStringAtom,
        name_span: Span,
        open_pos: usize,
    },
    MessageLiteral {
        hash_pos: usize,
        state: MessageLitState,
    },
    Template {
        start_pos: usize,
        state: TemplateState,
        pieces: Vec<FlanStringAtom>,
        holes: Vec<TemplateHole>,
        current_hole: TemplateHoleStart,
        saved_line_mode: LineModeState,
    },
    ArgList {
        closer: &'static str,
        args: Vec<CallArg>,
        rules: ArgRules,
        pending: ArgPending,
    },
    Prefix {
        ops: Vec<FlanToken>,
    },
    If {
        in_list: bool,
        first_pos: usize,
        kw_pos: usize,
        branches: Vec<(usize, Expr, Expr)>,
        state: IfState,
    },
    ConditionalThen {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        test_start: usize,
        test: Box<Expr>,
    },
    ConditionalElse {
        test_start: usize,
        test: Box<Expr>,
        then_branch: Box<Expr>,
    },
    ValueToPrimary {
        start: usize,
    },
    OperandFromPrimary {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        start: usize,
        signed: bool,
    },
    OperandPostfix {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        start: usize,
        signed: bool,
        node: Expr,
        pending: PostfixPending,
    },
    ExprFirst {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
    },
    ExprVoidWrangler {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        start: usize,
        operands: Vec<Expr>,
    },
    ExprLogical {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        first_op: String,
        operands: Vec<(Expr, usize, usize)>,
        ops: Vec<String>,
    },
    ExprLeveled {
        in_list: bool,
        closer: Option<&'static str>,
        comma_ends: bool,
        first_op: String,
        cluster: OpCluster,
        operands: Vec<(Expr, usize, usize, bool)>,
        ops: Vec<String>,
    },
    MarkedResult {
        in_list: bool,
    },
    MarkedOperand {
        closer: &'static str,
        comma_ends: bool,
    },
    ValueArray {
        depth: usize,
        open_pos: usize,
        items: Vec<ArrayEntry>,
        length: usize,
        has_expr: bool,
        state: ArrayState,
    },
    ValueRecord {
        depth: usize,
        open_pos: usize,
        entries: Vec<RecEntry>,
        has_expr: bool,
        state: RecordState,
    },
    ValuePickle {
        depth: usize,
        open_pos: usize,
        state: PickleState,
    },
    ValuePairForm {
        kind: PairFormKind,
        open_pos: usize,
        open_bracket_pos: usize,
        state: PairFormState,
    },
    ValueChar {
        open_pos: usize,
        open_paren_pos: usize,
    },
    ValueParenEntry,
    ValueExprEntry,
    ValueOptionalEntry,
    ValueBlockEntry {
        open_pos: usize,
        saved_line_mode: LineModeState,
        closer: &'static str,
    },
}

/// Undo-log lexical declaration scope stack with O(1) push, O(1) lookup, and
/// O(scope declarations) pop (avoids scanning every enclosing scope on each
/// identifier reference in deeply nested classes or blocks).
struct DeclScopes {
    depth: usize,
    stacks: HashMap<FlanStringAtom, Vec<(usize, DeclKind)>>,
    undo: Vec<FlanStringAtom>,
    marks: Vec<usize>,
}

impl DeclScopes {
    fn new() -> Self {
        Self {
            depth: 0,
            stacks: HashMap::new(),
            undo: Vec::new(),
            marks: Vec::new(),
        }
    }

    #[inline]
    fn depth(&self) -> usize {
        self.depth
    }

    #[inline]
    fn push_scope(&mut self) {
        self.marks.push(self.undo.len());
        self.depth += 1;
    }

    fn pop_scope(&mut self) {
        let mark = self.marks.pop().expect("balanced declaration scope stack");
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
    fn insert(&mut self, name: FlanStringAtom, kind: DeclKind) {
        let depth = self.depth;
        if let Some(stack) = self.stacks.get_mut(&name)
            && let Some(last) = stack.last_mut()
            && last.0 == depth
        {
            last.1 = kind;
            return;
        }
        self.stacks
            .entry(name.clone())
            .or_default()
            .push((depth, kind));
        self.undo.push(name);
    }

    #[inline]
    fn insert_if_absent_in_current(&mut self, name: FlanStringAtom, kind: DeclKind) {
        if !self.contains_in_current(&name) {
            self.insert(name, kind);
        }
    }

    #[inline]
    fn contains_in_current(&self, name: &FlanStringAtom) -> bool {
        self.stacks
            .get(name)
            .and_then(|s| s.last())
            .is_some_and(|&(d, _)| d == self.depth)
    }

    #[inline]
    fn get_in_current(&self, name: &FlanStringAtom) -> Option<DeclKind> {
        self.stacks
            .get(name)
            .and_then(|s| s.last())
            .and_then(|&(d, k)| (d == self.depth).then_some(k))
    }

    #[inline]
    fn depth_of(&self, name: &FlanStringAtom) -> usize {
        self.stacks
            .get(name)
            .and_then(|s| s.last())
            .map_or(0, |&(d, _)| d)
    }

    #[inline]
    fn contains_any(&self, name: &FlanStringAtom) -> bool {
        self.stacks.contains_key(name)
    }

    #[inline]
    fn get(&self, name: &FlanStringAtom) -> Option<DeclKind> {
        self.stacks
            .get(name)
            .and_then(|s| s.last())
            .map(|&(_, k)| k)
    }
}

struct DeferredAssignment {
    name: FlanStringAtom,
    kind: Option<DeclKind>,
    depth: usize,
    first_pos: usize,
    mark_pos: Option<usize>,
}

struct ClassScope {
    start: usize,
    depth: usize,
    assignments: Vec<DeferredAssignment>,
}

struct Parser<'a> {
    lexer: StatementLexer<'a>,
    /// Precomputed byte-offset -> code-point-offset table for non-ASCII source
    /// texts (`None` when the entire source is ASCII, where byte == cp).
    cp_offsets: Option<Vec<usize>>,
    mode: ParseMode,
    prelude_declared: Vec<(FlanStringAtom, DeclKind)>,
    decl_scopes: DeclScopes,
    /// Code-point offsets where each name appeared as a `Var` or `GuardRef` (a
    /// breaker's in an escape, such as a `break`, and that of `class` in
    /// `class.<name>`, included) or as what is assigned, in ascending order per
    /// name, used by `check_initializer_names` and `check_member_order` to skip
    /// walking nested subtrees that cannot reference what they look for.
    var_ref_positions: HashMap<FlanStringAtom, Vec<usize>>,
    /// Whether any parsed class had static members (gating the single post-parse
    /// `rewrite_all_state_refs` pass).
    has_class_with_statics: bool,
    imports: Vec<ImportDecl>,
    exports: Vec<FlanStringAtom>,
    outer_namespace_refs: Vec<NamespaceRefUse>,
    ns_import_index: HashMap<FlanStringAtom, usize>,
    namespace_ref_names: HashSet<FlanStringAtom>,
    /// The last reference to a namespace's binding, if there is one
    /// (`LanguageParser.#lastNamespaceRef`).
    last_namespace_ref: Option<NamespaceRef>,
    /// The names which the binding of a namespace reference may not have, besides those of
    /// others: those which are declared around the program, and those which
    /// [`Self::taken_names`] gave for an earlier parse of the text.
    taken_names: HashSet<FlanStringAtom>,
    /// Byte position where the last `<ns>.<name>` reference to each namespace
    /// started (`LanguageParser.#namespaceUses`).
    namespace_uses: HashMap<FlanStringAtom, usize>,
    /// Whether the input is a prelude (`parse_imports`), allowing only
    /// `import` statements (`LanguageParser.#isPrelude`).
    is_prelude: bool,
    /// Per-block start byte offset of the current contiguous run of `fn` /
    /// `class` statements (`LanguageParser.#runStart`).
    run_starts: Vec<Option<usize>>,
    /// Active class body scopes, outermost first (`LanguageParser.#classScopes`).
    class_scopes: Vec<ClassScope>,
    /// Parser-detected class rule violations.
    deferred_class_problems: Vec<ClassTextProblem>,
    /// The uses of a class's members before they are in scope, which come
    /// before those in the order of the text (`LanguageParser.#orderProblems`).
    deferred_order_problems: Vec<ClassTextProblem>,
    /// Parser-detected `unused` constructor argument violations
    /// (each `(cp_offset, message)`).
    deferred_unused_problems: Vec<(usize, String)>,
    block_names: Vec<FlanStringAtom>,
    imports_open: bool,
    /// Whether the declaration of a project may come next, if the program is one
    /// which can declare a project.
    project_open: bool,
    /// The modules exported so far.
    module_exports: Vec<ModuleExportDecl>,
    /// The kind of program it is, if that's one which cannot declare a project.
    not_in_project: Option<NotInProject>,
    /// The project declared, with the span of the declaration.
    project: Option<(Project, Span)>,
    /// Whether nothing at the program's top has been read yet (for file doc
    /// comments).
    at_program_start: bool,
    /// Whether to retain doc comment text in AST nodes.
    keep_docs: bool,
    /// File doc comment text when `keep_docs` is enabled.
    file_doc: Option<FlanStringAtom>,
    /// Optional name bound immediately inside the program's imports (`itemName`).
    bound_inside: Option<FlanStringAtom>,
    /// Pending doc comment for a statement-level `fn` starting at `.0`.
    pending_fn_doc: Option<(usize, Box<DocCommentData>, usize)>,
    return_uses: Vec<ReturnContext>,
    nesting: usize,
    statement_nesting: Option<usize>,
    /// Where the latest expression statement begun starts.
    statement_start: Option<usize>,
    /// Where the latest helper function begun in a class's body starts.
    member_start: Option<usize>,
    /// For each braced `throw` whose arguments are being read, outermost first,
    /// the keywords which it does not take.
    wrong_keywords: Vec<WrongKeywords>,
    /// Whether the text being parsed is in a class's body, where `this`, `super`, and a
    /// class-side reference may be written.
    in_class: bool,
    ident_names: HashSet<FlanStringAtom>,
}

impl<'a> Parser<'a> {
    fn with_lexer(
        source: &'a str,
        lexer: StatementLexer<'a>,
        mode: ParseMode,
        prelude: &ScopeBindings,
        prior_bindings: &ScopeBindings,
        options: ParseOptions,
    ) -> Self {
        let cp_offsets = if source.is_ascii() {
            None
        } else {
            let mut tbl = vec![0usize; source.len() + 1];
            let mut cp = 0usize;
            for (b, ch) in source.char_indices() {
                let next_b = b + ch.len_utf8();
                for slot in &mut tbl[b..next_b] {
                    *slot = cp;
                }
                cp += 1;
            }
            tbl[source.len()] = cp;
            Some(tbl)
        };
        let mut prelude_declared = Vec::new();
        let mut seen = HashSet::new();
        for (name, info) in prelude {
            if let Some(dk) = DeclKind::from_binding_kind(info.kind) {
                seen.insert(name.clone());
                prelude_declared.push((name.clone(), dk));
            }
        }
        if mode == ParseMode::Repl {
            for (name, info) in prior_bindings {
                if !seen.contains(name)
                    && let Some(dk) = DeclKind::from_binding_kind(info.kind)
                {
                    seen.insert(name.clone());
                    prelude_declared.push((name.clone(), dk));
                }
            }
        }
        let around = prelude_declared.iter().map(|(name, _)| name);
        let taken_names = around.chain(&options.bound_inside).cloned().collect();
        Self {
            lexer,
            cp_offsets,
            mode,
            prelude_declared,
            decl_scopes: DeclScopes::new(),
            var_ref_positions: HashMap::new(),
            has_class_with_statics: false,
            imports: Vec::new(),
            exports: Vec::new(),
            outer_namespace_refs: Vec::new(),
            ns_import_index: HashMap::new(),
            namespace_ref_names: HashSet::new(),
            last_namespace_ref: None,
            taken_names,
            namespace_uses: HashMap::new(),
            is_prelude: false,
            run_starts: Vec::new(),
            class_scopes: Vec::new(),
            deferred_class_problems: Vec::new(),
            deferred_order_problems: Vec::new(),
            deferred_unused_problems: Vec::new(),
            block_names: Vec::new(),
            imports_open: true,
            project_open: true,
            module_exports: Vec::new(),
            not_in_project: match mode {
                ParseMode::Program => None,
                ParseMode::OtherFile => Some(NotInProject::OtherFile),
                ParseMode::Stdin => Some(NotInProject::Stdin),
                ParseMode::Eval => Some(NotInProject::Eval),
                ParseMode::Expression => Some(NotInProject::Expression),
                ParseMode::Repl => Some(NotInProject::Session),
                ParseMode::Module => Some(NotInProject::Module),
                ParseMode::TopLevel => Some(NotInProject::TopLevel),
            },
            project: None,
            at_program_start: true,
            keep_docs: options.keep_docs,
            file_doc: None,
            bound_inside: options.bound_inside,
            pending_fn_doc: None,
            return_uses: Vec::new(),
            nesting: 0,
            statement_nesting: None,
            statement_start: None,
            member_start: None,
            wrong_keywords: Vec::new(),
            in_class: false,
            ident_names: HashSet::new(),
        }
    }

    #[inline]
    fn src(&self) -> &'a str {
        self.lexer.src()
    }

    #[inline]
    fn byte_to_cp(&self, byte_offset: usize) -> usize {
        match &self.cp_offsets {
            None => byte_offset,
            Some(tbl) => tbl[byte_offset.min(tbl.len() - 1)],
        }
    }

    #[inline]
    fn span_of(&self, start: usize, end: usize) -> Span {
        let s = self.byte_to_cp(start);
        let e = self.byte_to_cp(end);
        Span {
            path: None,
            start: Some(s),
            length: Some(e.saturating_sub(s)),
        }
    }

    #[inline]
    fn span_from(&self, start: usize) -> Span {
        self.span_of(start, self.lexer.last_token_end())
    }

    #[cold]
    fn loc(&self, offset: usize) -> SyntaxLocation {
        self.lexer.location_at(offset)
    }

    /// Returns the location where a span begins.
    #[cold]
    fn loc_of_span(&self, span: &Span) -> SyntaxLocation {
        let start = span.start.unwrap_or(0);
        self.loc(match &self.cp_offsets {
            None => start,
            Some(tbl) => tbl.partition_point(|&cp| cp < start),
        })
    }

    #[cold]
    fn syn(&self, err: SyntaxError) -> ParseError {
        ParseError::Syntax(Box::new(err))
    }

    #[cold]
    fn syn_msg(&self, offset: usize, msg: impl Into<String>) -> ParseError {
        self.syn(SyntaxError::new(msg, self.loc(offset)))
    }

    #[cold]
    fn mismatch(&self, token: &FlanToken, what: &str) -> ParseError {
        match &token.kind {
            FlanTokenKind::Malformed(error) => self.syn((**error).clone()),
            FlanTokenKind::DocComment(_) => self.doc_comment_not_expected(token.pos),
            FlanTokenKind::End => self.syn(SyntaxError::expected(what, self.loc(token.pos))),
            _ => self.syn(SyntaxError::unexpected_token(
                self.lexer.token_bytes(token),
                what,
                self.loc(token.pos),
            )),
        }
    }

    #[cold]
    pub(super) fn doc_comment_not_expected(&self, pos: usize) -> ParseError {
        self.syn_msg(
            pos,
            "Unexpected doc comment; a doc comment documents a file, a `const`, `let`, function, or class statement, or a class's member.",
        )
    }

    pub(super) fn check_doc_attachment(
        &self,
        doc: &DocCommentData,
        pos: usize,
    ) -> Result<(), ParseError> {
        if doc.end_after {
            return Err(self.syn_msg(pos, "A doc comment must be followed by what it documents."));
        }
        if doc.blank_line_after {
            return Err(self.syn_msg(
                pos,
                "Cannot have a blank line between a doc comment and what it documents.",
            ));
        }
        if doc.comment_after {
            return Err(self.syn_msg(
                pos,
                "Cannot have a comment between a doc comment and what it documents.",
            ));
        }
        Ok(())
    }

    pub(super) fn next_after_doc(&mut self, doc_pos: usize) -> Result<FlanToken, ParseError> {
        self.lexer.skip_whitespace()?;
        self.lexer.end_at_line_breaks();
        let next = self.lexer.next_token()?;
        if matches!(next.kind, FlanTokenKind::DocComment(_)) {
            return Err(self.syn_msg(
                doc_pos,
                "A doc comment must be followed by what it documents.",
            ));
        }
        Ok(next)
    }

    fn expect_punct(&mut self, p: &str, what: Option<&str>) -> Result<FlanToken, ParseError> {
        let tok = self.lexer.next_token()?;
        if !tok.is_punct(p) {
            let expected = match what {
                Some(w) => w.to_string(),
                None => format!("`{p}`"),
            };
            return Err(self.mismatch(&tok, &expected));
        }
        Ok(tok)
    }

    fn consume_punct(&mut self, p: &str) -> Result<Option<FlanToken>, ParseError> {
        let peek = self.lexer.peek_token();
        if peek.is_punct(p) {
            Ok(Some(self.lexer.next_token()?))
        } else {
            Ok(None)
        }
    }

    fn after_comma(
        &self,
        comma: &FlanToken,
        after: FlanToken,
        closer: &str,
    ) -> Result<FlanToken, ParseError> {
        if after.is_punct(closer) {
            return Err(self.syn(SyntaxError::trailing_comma(self.loc(comma.pos))));
        }
        Ok(after)
    }

    #[inline]
    fn declaration_of(&self, name: &FlanStringAtom) -> Option<DeclKind> {
        self.decl_scopes.get(name)
    }

    #[inline]
    pub(super) fn record_var_ref(&mut self, name: &FlanStringAtom, byte_pos: usize) {
        let cp = self.byte_to_cp(byte_pos);
        self.var_ref_positions
            .entry(name.clone())
            .or_default()
            .push(cp);
    }

    pub(super) fn any_var_ref_in_cp_range(
        &self,
        names: &HashSet<&FlanStringAtom>,
        start_cp: usize,
        end_cp: usize,
    ) -> bool {
        names
            .iter()
            .any(|name| !self.var_refs_in_cp_range(name, start_cp, end_cp).is_empty())
    }

    /// Gets those of the `var_ref_positions` of a name which are in a range.
    pub(super) fn var_refs_in_cp_range(
        &self,
        name: &FlanStringAtom,
        start_cp: usize,
        end_cp: usize,
    ) -> &[usize] {
        let positions = self.var_ref_positions.get(name).map_or(&[][..], |v| v);
        let from = positions.partition_point(|&p| p < start_cp);
        let to = from + positions[from..].partition_point(|&p| p < end_cp);
        &positions[from..to]
    }

    fn consume_format_prefix(&mut self, token: &FlanToken) -> Result<Option<String>, ParseError> {
        if self.lexer.inner().peek_byte() != Some(b':') {
            return Ok(None);
        }
        let peek = self.lexer.peek_token();
        if !peek.is_punct(":") || peek.pos != token.end {
            return Ok(None);
        }
        self.lexer.next_token()?;
        Ok(Some(format!("{}:", token.text(self.src()))))
    }

    /// Makes the error for a format prefix at the start of an expression.
    fn format_prefix_error(&self, pos: usize, prefix: &str) -> ParseError {
        self.syn_msg(
            pos,
            format!(
                "Cannot use the format prefix `{}` in an expression.",
                flan_util::visible_of(prefix)
            ),
        )
    }

    /// Makes the reference for a name. If the name is a namespace's, a `.<name>` after it is part
    /// of the reference, except in a shorthand, which is only a name.
    fn reference_of(
        &mut self,
        name: FlanStringAtom,
        start: usize,
        is_shorthand: bool,
    ) -> Result<PrimaryResult, ParseError> {
        if self.declaration_of(&name) == Some(DeclKind::Namespace) {
            if is_shorthand || !self.lexer.peek_token().is_punct(".") {
                return Err(self.namespace_as_value(&name, start));
            }
            self.lexer.next_token()?;
            let (key, _) = self.parse_member_name()?;
            return Ok(self.namespace_ref_of(name, key, start));
        }
        self.record_var_ref(&name, start);
        Ok(PrimaryResult::plain(Expr::Var {
            name,
            span: self.span_from(start),
        }))
    }

    /// Makes the error of a namespace's name used as a value.
    fn namespace_as_value(&self, name: &FlanStringAtom, start: usize) -> ParseError {
        let shown = variable_text_of(name);
        let reference = reference_text_of(name);
        self.syn_msg(
            start,
            format!(
                "Cannot use namespace `{shown}` as a value; name one of its bindings, `{reference}.<name>`."
            ),
        )
    }

    /// Makes the reference which `<namespace>.<key>` is: a reference to a binding of the
    /// namespace's import. Each key is bound once, however many references there are to it. The
    /// binding's name is `<namespace>.<key>`, or if that is taken, that and a number
    /// (`<namespace>.<key> 2`), the first which is not (`LanguageParser.#namespaceRefOf`).
    fn namespace_ref_of(
        &mut self,
        namespace: FlanStringAtom,
        key: FlanStringAtom,
        start: usize,
    ) -> PrimaryResult {
        let span = self.span_from(start);
        self.namespace_uses.insert(namespace.clone(), start);

        let own = self.ns_import_index.get(&namespace).copied();
        let found = match own {
            Some(idx) => {
                let mut bindings = self.imports[idx].bindings.iter();
                bindings.find(|b| b.key == key).map(|b| b.name.clone())
            }
            None => {
                let mut refs = self.outer_namespace_refs.iter();
                refs.find(|r| r.namespace == namespace && r.key == key)
                    .map(|r| r.name.clone())
            }
        };
        let name = found.unwrap_or_else(|| {
            let name = self.fresh_namespace_ref_name(&namespace, &key);
            self.namespace_ref_names.insert(name.clone());
            match own {
                Some(idx) => self.imports[idx].bindings.push(ImportBinding {
                    key: key.clone(),
                    name: name.clone(),
                    span: span.clone(),
                }),
                None => self.outer_namespace_refs.push(NamespaceRefUse {
                    namespace: namespace.clone(),
                    key: key.clone(),
                    name: name.clone(),
                    span: span.clone(),
                }),
            }
            name
        });
        self.last_namespace_ref = Some(NamespaceRef {
            start,
            namespace,
            key,
        });

        PrimaryResult::plain(Expr::Var { name, span })
    }

    fn fresh_namespace_ref_name(
        &self,
        namespace: &FlanStringAtom,
        key: &FlanStringAtom,
    ) -> FlanStringAtom {
        let named = |number: Option<usize>| {
            let mut buf = FlanStringAtomBuf::new();
            buf.push_string(namespace);
            buf.push_str(".");
            buf.push_string(key);
            if let Some(number) = number {
                buf.push_str(&format!(" {number}"));
            }
            buf.into_atom()
        };
        let is_free = |name: &FlanStringAtom| {
            !self.taken_names.contains(name) && !self.namespace_ref_names.contains(name)
        };
        let numbers = std::iter::once(None).chain((2..).map(Some));
        numbers.map(named).find(is_free).expect("there is no end")
    }

    /// Gets the names which the binding of a namespace reference may not have, if one has such a
    /// name: then the text, which is parsed by now, or has an error, is to be parsed again, with
    /// these to avoid. Besides those which were known before the parse, they are the names which
    /// the text writes as `#ident(...)`, wherever it does, and those which are made of such a
    /// name: that of a named block's breaker, and of a renamed constructor argument. No other
    /// name could be the same, as an identifier has no `.` in it
    /// (`LanguageParser.takenNamesElseNull`).
    fn taken_names(&self) -> Option<HashSet<FlanStringAtom>> {
        if self.namespace_ref_names.is_empty() {
            return None;
        }
        let made_of = |name: &FlanStringAtom, prefix: &str| {
            let mut buf = FlanStringAtomBuf::new();
            buf.push_str(prefix);
            buf.push_string(name);
            buf.into_atom()
        };
        let prefixes = ["", "break ", "arg "];
        let written: HashSet<_> = self
            .ident_names
            .iter()
            .flat_map(|name| prefixes.map(|prefix| made_of(name, prefix)))
            .collect();
        (!written.is_disjoint(&self.namespace_ref_names))
            .then(|| written.union(&self.taken_names).cloned().collect())
    }

    fn check_not_namespace(
        &self,
        name: &FlanStringAtom,
        name_pos: usize,
        start: Option<usize>,
    ) -> Result<(), ParseError> {
        if let (Some(start), Some(&use_pos)) = (start, self.namespace_uses.get(name))
            && use_pos >= start
        {
            return Err(self.syn_msg(
                name_pos,
                format!(
                    "Cannot declare `{}`: it is used above as a namespace.",
                    variable_text_of(name)
                ),
            ));
        }
        Ok(())
    }

    fn note_class_problem(&mut self, class_start: usize, start: usize, message: String) {
        self.deferred_class_problems.push(ClassTextProblem {
            start,
            misread_class: Some(class_start),
            message,
        });
    }

    fn note_unused_problem(&mut self, cp: usize, message: String) {
        self.deferred_unused_problems.push((cp, message));
    }

    /// Lookahead telling whether `{` (just consumed) begins a block rather than
    /// a record (`LanguageParser._impl_blockAhead`).
    fn block_ahead(&mut self) -> Result<bool, ParseError> {
        let mark = self.lexer.mark();
        let res = (|| -> Result<bool, SyntaxError> {
            let first = self.lexer.next_in_tag_place()?;
            if first.is_punct("}") || first.is_punct("...") || first.is_punct(":") {
                return Ok(false);
            }
            if first.is_punct("(") {
                return Ok(!self.colon_after_parentheses()?);
            }
            match first.kind {
                FlanTokenKind::Word { is_identifier: id } => {
                    let text = first.text(self.src());
                    let is_id = id || is_identifier(text);
                    let is_res = is_reserved_word(text);
                    let next = self.lexer.next_token()?;
                    Ok(!(next.is_punct(":")
                        || (is_id && !is_res && (next.is_punct(",") || next.is_punct("}")))))
                }
                FlanTokenKind::Number(_) | FlanTokenKind::String(_) => {
                    Ok(!self.lexer.next_token()?.is_punct(":"))
                }
                _ => Ok(true),
            }
        })();
        self.lexer.reset(mark);
        match res {
            Ok(b) => Ok(b),
            Err(_) => Ok(true),
        }
    }

    /// Reads past a parenthesized expression whose `(` was just read, and
    /// returns whether a `:` follows its `)`
    /// (`LanguageParser.#colonAfterParentheses`). It is `false` if the text ends
    /// before there is one, as it does at a closer of anything else.
    fn colon_after_parentheses(&mut self) -> Result<bool, SyntaxError> {
        let mut open = OpenDelimiters::with_closer(")");
        while open.is_any_open() {
            match self.lexer.next_past_template()? {
                Some(tok) if tok.kind != FlanTokenKind::End && open.take(&tok) => {}
                _ => return Ok(false),
            }
        }
        Ok(self.lexer.next_token()?.is_punct(":"))
    }

    fn name_from(
        &mut self,
        token: &FlanToken,
        is_declaration: bool,
    ) -> Result<FlanStringAtom, ParseError> {
        if token.is_punct("#") && word_form_ahead(self.lexer.inner(), "ident") {
            return self.parse_ident_form_rest();
        }
        let FlanTokenKind::Word { is_identifier: id } = token.kind else {
            return Err(self.mismatch(token, "an identifier"));
        };
        let text = token.text(self.src());
        if is_reserved_word(text) {
            return Err(if is_declaration {
                self.syn_msg(
                    token.pos,
                    format!("Cannot declare `{text}`: it is a reserved word."),
                )
            } else {
                self.syn_msg(
                    token.pos,
                    format!("Cannot use `{text}` as a name: it is a reserved word."),
                )
            });
        }
        if !id && !is_identifier(text) {
            return Err(self.syn(SyntaxError::not_identifier(text, self.loc(token.pos))));
        }
        Ok(FlanStringAtom::from(text))
    }

    fn parse_ident_form_rest(&mut self) -> Result<FlanStringAtom, ParseError> {
        assert!(
            self.lexer.inner_mut().try_advance("ident".len()),
            "expected `ident` word"
        );
        let open = self.expect_punct("(", None)?;
        let name_tok = self.lexer.next_token()?;
        let FlanTokenKind::String(s) = name_tok.kind else {
            return Err(self.mismatch(&name_tok, "a string"));
        };
        self.expect_punct(")", None)?;
        self.lexer.resume_at_line_breaks(open.pos);
        if s.code_point_len() > MAX_SYMBOL_LENGTH {
            return Err(self.syn(SyntaxError::symbol_too_long(
                MAX_SYMBOL_LENGTH,
                self.loc(name_tok.pos),
            )));
        }
        self.ident_names.insert(s.clone());
        Ok(s)
    }

    fn parse_member_name(&mut self) -> Result<(FlanStringAtom, Span), ParseError> {
        let tok = self.lexer.next_token()?;
        let span = self.span_of(tok.pos, tok.end);
        let name = self.member_name_from_token(&tok)?;
        Ok((name, span))
    }

    fn member_name_from_token(&self, token: &FlanToken) -> Result<FlanStringAtom, ParseError> {
        match &token.kind {
            FlanTokenKind::Word { is_identifier: id } => {
                let text = token.text(self.src());
                if *id || is_identifier(text) {
                    Ok(FlanStringAtom::from(text))
                } else {
                    Err(self.syn(SyntaxError::not_identifier(text, self.loc(token.pos))))
                }
            }
            FlanTokenKind::String(s) => {
                if s.code_point_len() > MAX_SYMBOL_LENGTH {
                    return Err(self.syn(SyntaxError::symbol_too_long(
                        MAX_SYMBOL_LENGTH,
                        self.loc(token.pos),
                    )));
                }
                Ok(s.clone())
            }
            _ => Err(self.mismatch(token, "an identifier or a string")),
        }
    }

    #[cold]
    fn mixed_operators(&self, first: &str, second: &str, pos: usize) -> ParseError {
        self.syn_msg(
            pos,
            format!("Cannot mix `{first}` with `{second}` without parentheses."),
        )
    }

    #[cold]
    fn form_not_operand(&self, word: &str, pos: usize) -> ParseError {
        let article = if word.starts_with(['a', 'e', 'i', 'o', 'u']) {
            "an"
        } else {
            "a"
        };
        self.syn_msg(
            pos,
            format!("Cannot use {article} `{word}` as an operand without parentheses."),
        )
    }

    /// The error for a form which stands bare, not in parentheses, with a token after it which
    /// doesn't end the expression. After an `if`, a `while`, or a `try`, a word which goes on with
    /// an `if` or a `try` is meant to do so, where this one can't be gone on with. Anything else
    /// would make the form an operand.
    #[cold]
    fn error_after_bare_form(&self, form: &str, next: &FlanToken) -> ParseError {
        if matches!(form, "if" | "while" | "try")
            && let FlanTokenKind::Word { .. } = next.kind
        {
            match next.text(self.src()) {
                "else" => return self.misplaced_else(next.pos),
                word @ ("catch" | "finally") => return self.misplaced_catch(word, next.pos),
                _ => {}
            }
        }
        self.form_not_operand(form, next.pos)
    }

    #[cold]
    fn misplaced_else(&self, pos: usize) -> ParseError {
        self.syn_msg(
            pos,
            "Cannot use `else` except after the `}` of an `if`, on the same line.",
        )
    }

    /// The error for a misplaced `catch` or `finally`.
    #[cold]
    fn misplaced_catch(&self, word: &str, pos: usize) -> ParseError {
        self.syn_msg(
            pos,
            format!(
                "Cannot use `{word}` except after the `}}` of a `try`'s block, on the same line."
            ),
        )
    }

    #[cold]
    fn unused_not_definition(&self, pos: usize) -> ParseError {
        self.syn_msg(
            pos,
            "Cannot mark anything unused but a definition: a `const`, `let`, function, or class statement, an argument, a catch name, or a class's variable, helper function, or member class.",
        )
    }

    // -----------------------------------------------------------------------
    // Main iterative trampoline loop
    // -----------------------------------------------------------------------

    fn parse_root(&mut self) -> Result<ParsedBody, ParseError> {
        self.run_tasks().map_err(|e| self.earliest_error(e))
    }

    fn run_tasks(&mut self) -> Result<ParsedBody, ParseError> {
        let mut stack: Vec<ParseFrame> = Vec::new();
        let mut step = self.start_task(
            Task::BlockBody {
                closer: None,
                result_kind: None,
            },
            &mut stack,
        )?;

        loop {
            match step {
                Step::Call(task) => {
                    step = self.start_task(task, &mut stack)?;
                }
                Step::Done(ret) => {
                    let Some(frame) = stack.pop() else {
                        let Ret::Body(body) = ret else {
                            unreachable!("root task always produces ParsedBody");
                        };
                        return Ok(body);
                    };
                    step = self.resume_frame(frame, ret, &mut stack)?;
                }
            }
        }
    }

    fn start_task(&mut self, task: Task, stack: &mut Vec<ParseFrame>) -> Result<Step, ParseError> {
        match task {
            Task::BlockBody {
                closer,
                result_kind,
            } => {
                self.decl_scopes.push_scope();
                self.run_starts.push(None);
                self.nesting += 1;

                let at_top = closer.is_none() && self.decl_scopes.depth() == 1;
                if at_top {
                    for (name, kind) in &self.prelude_declared {
                        self.decl_scopes.insert(name.clone(), *kind);
                    }
                }
                self.advance_block_body(closer, result_kind, at_top, Vec::new(), false, stack)
            }
            Task::Expr {
                in_list,
                closer,
                comma_ends,
                given,
            } => {
                stack.push(ParseFrame::ExprFirst {
                    in_list,
                    closer,
                    comma_ends,
                });
                Ok(Step::Call(Task::Operand {
                    in_list,
                    closer,
                    comma_ends,
                    given,
                }))
            }
            Task::Operand {
                in_list,
                closer,
                comma_ends,
                given,
            } => {
                if in_list {
                    self.lexer.end_at_line_breaks();
                }
                if let Some(g) = given {
                    self.continue_postfix(
                        in_list,
                        closer,
                        comma_ends,
                        g.start,
                        g.signed,
                        g.expr,
                        g.prefix_op,
                        g.bare_form,
                        stack,
                    )
                } else {
                    let tok = self.lexer.next_token()?;
                    let start = tok.pos;
                    let signed = is_signed_start(&tok, self.src());
                    stack.push(ParseFrame::OperandFromPrimary {
                        in_list,
                        closer,
                        comma_ends,
                        start,
                        signed,
                    });
                    Ok(Step::Call(Task::Primary {
                        token: tok,
                        closer,
                        in_list,
                        comma_ends,
                    }))
                }
            }
            Task::Primary {
                token,
                closer,
                in_list,
                comma_ends,
            } => self.start_primary(token, closer, in_list, comma_ends, stack),
            Task::Value {
                token,
                position,
                parent_depth,
            } => self.start_value(token, position, parent_depth, stack),
            Task::ArgList { closer } => {
                let kind = match stack.last() {
                    Some(ParseFrame::ThrowBraced { kw_pos, .. }) => {
                        ArgListKind::Throw { kw_pos: *kw_pos }
                    }
                    Some(ParseFrame::Template { current_hole, .. }) => ArgListKind::Hole {
                        start: current_hole.start,
                    },
                    _ => ArgListKind::Call,
                };
                if self.consume_punct(closer)?.is_some() {
                    self.check_empty_arg_list(kind)?;
                    return Ok(Step::Done(Ret::ArgList(Vec::new())));
                }
                self.start_next_arg(closer, Vec::new(), ArgRules::new(kind), stack)
            }
            Task::Class {
                first,
                doc,
                in_list,
            } => self.start_class(&first, doc, in_list, stack),
        }
    }

    fn resume_frame(
        &mut self,
        frame: ParseFrame,
        ret: Ret,
        stack: &mut Vec<ParseFrame>,
    ) -> Result<Step, ParseError> {
        match frame {
            ParseFrame::BlockBody {
                closer,
                result_kind,
                at_top,
                statements,
                separated,
                pending,
            } => self.resume_block_body(
                closer,
                result_kind,
                at_top,
                statements,
                separated,
                pending,
                ret,
                stack,
            ),

            ParseFrame::Paren => {
                let Ret::Expr(inner) = ret else {
                    unreachable!();
                };
                self.expect_punct(")", None)?;
                Ok(Step::Done(Ret::Primary(PrimaryResult::plain(inner.expr))))
            }

            ParseFrame::BlockExpr {
                open_pos,
                saved_line_mode,
            } => {
                let Ret::Body(body) = ret else {
                    unreachable!();
                };
                self.lexer.restore_line_mode(saved_line_mode, open_pos);
                let span = self.span_from(open_pos);
                Ok(Step::Done(Ret::Primary(PrimaryResult::plain(
                    Expr::Block {
                        breaker: None,
                        statements: body.statements,
                        result: body.result,
                        span,
                    },
                ))))
            }

            ParseFrame::NamedBlock {
                kw_pos,
                plain_name,
                open_brace_pos,
                saved_line_mode,
            } => self.resume_named_block(kw_pos, plain_name, open_brace_pos, saved_line_mode, ret),

            ParseFrame::While {
                in_list,
                kw_pos,
                state,
            } => self.resume_while(in_list, kw_pos, state, ret, stack),

            ParseFrame::Try {
                in_list,
                kw_pos,
                state,
            } => self.resume_try(in_list, kw_pos, state, ret, stack),

            ParseFrame::ThrowBraced {
                kw_pos,
                open_brace_pos,
                saved_line_mode,
            } => self.resume_throw_braced(kw_pos, open_brace_pos, saved_line_mode, ret),

            ParseFrame::ThrowValue { kw_pos } => self.resume_throw_value(kw_pos, ret),

            ParseFrame::NewTarget {
                kw_pos,
                kw_end,
                open_pos,
            } => self.resume_new_target(kw_pos, kw_end, open_pos, ret, stack),

            ParseFrame::NewArgs {
                kw_pos,
                kw_end,
                open_pos,
                target,
            } => self.resume_new_args(kw_pos, kw_end, open_pos, target, ret),

            ParseFrame::EscapeValue {
                kw_pos,
                kw_word,
                target_name,
                target_span,
                is_opt,
                opt_pos,
            } => self.resume_escape_value(
                kw_pos,
                kw_word,
                target_name,
                target_span,
                is_opt,
                opt_pos,
                ret,
            ),

            ParseFrame::FnBody {
                in_list,
                kw_pos,
                name,
                name_span,
                params,
                result_guard,
                binds_own_name,
                doc_text,
                doc_section,
                arg_docs,
                state,
            } => self.resume_fn_body(
                in_list,
                kw_pos,
                name,
                name_span,
                params,
                result_guard,
                binds_own_name,
                doc_text,
                doc_section,
                arg_docs,
                state,
                ret,
            ),

            ParseFrame::ClassExtends {
                in_list,
                kw_pos,
                open_pos,
                first_pos,
                first_word,
                is_final,
                name,
                name_span,
                doc,
                saved_line_mode,
            } => self.resume_class_extends(
                in_list,
                kw_pos,
                open_pos,
                first_pos,
                first_word,
                is_final,
                name,
                name_span,
                doc,
                saved_line_mode,
                ret,
                stack,
            ),

            ParseFrame::ClassBody(state) => self.resume_class_body(*state, ret, stack),

            ParseFrame::SuperConstructArgs { kw_pos, open_pos } => {
                self.resume_super_construct(kw_pos, open_pos, ret)
            }

            ParseFrame::SuperMethodArgs {
                kw_pos,
                kw_end,
                name,
                name_span,
                open_pos,
            } => self.resume_super_method(kw_pos, kw_end, name, name_span, open_pos, ret),

            ParseFrame::ClassSideApplyMessage {
                kw_pos,
                kw_end,
                star_pos,
            } => self.resume_class_side_apply(kw_pos, kw_end, star_pos, ret),

            ParseFrame::ClassSideMethodArgs {
                kw_pos,
                kw_end,
                name,
                name_span,
                open_pos,
            } => self.resume_class_side_method(kw_pos, kw_end, name, name_span, open_pos, ret),

            ParseFrame::MessageLiteral { hash_pos, state } => {
                self.resume_message_literal(hash_pos, state, ret, stack)
            }

            ParseFrame::Template {
                start_pos,
                state,
                pieces,
                holes,
                current_hole,
                saved_line_mode,
            } => self.resume_template(
                start_pos,
                state,
                pieces,
                holes,
                current_hole,
                saved_line_mode,
                ret,
                stack,
            ),

            ParseFrame::ArgList {
                closer,
                args,
                rules,
                pending,
            } => self.resume_arg_list(closer, args, rules, pending, ret, stack),

            ParseFrame::Prefix { ops } => self.resume_prefix(ops, ret),

            ParseFrame::If {
                in_list,
                first_pos,
                kw_pos,
                branches,
                state,
            } => self.resume_if(in_list, first_pos, kw_pos, branches, state, ret, stack),

            ParseFrame::ConditionalThen {
                in_list,
                closer,
                comma_ends,
                test_start,
                test,
            } => self
                .resume_conditional_then(in_list, closer, comma_ends, test_start, test, ret, stack),

            ParseFrame::ConditionalElse {
                test_start,
                test,
                then_branch,
            } => self.resume_conditional_else(test_start, test, then_branch, ret),

            ParseFrame::ValueToPrimary { start } => {
                let Ret::Value(item) = ret else {
                    unreachable!();
                };
                let span = self.span_from(start);
                let expr = match item {
                    ValueItem::Lit(v) => Expr::Literal { value: v, span },
                    ValueItem::Expr { mut expr, .. } => {
                        expr.set_span(span);
                        expr
                    }
                    ValueItem::Optional(_) => {
                        unreachable!("only produced inside compound literals")
                    }
                };
                Ok(Step::Done(Ret::Primary(PrimaryResult::plain(expr))))
            }

            ParseFrame::OperandFromPrimary {
                in_list,
                closer,
                comma_ends,
                start,
                signed,
            } => {
                let Ret::Primary(prim) = ret else {
                    unreachable!();
                };
                self.continue_postfix(
                    in_list,
                    closer,
                    comma_ends,
                    start,
                    signed,
                    prim.expr,
                    prim.prefix_op,
                    prim.bare_form,
                    stack,
                )
            }

            ParseFrame::OperandPostfix {
                in_list,
                closer,
                comma_ends,
                start,
                signed,
                node,
                pending,
            } => self.resume_postfix(
                in_list, closer, comma_ends, start, signed, node, pending, ret, stack,
            ),

            ParseFrame::ExprFirst {
                in_list,
                closer,
                comma_ends,
            } => self.resume_expr_first(in_list, closer, comma_ends, ret, stack),

            ParseFrame::ExprVoidWrangler {
                in_list,
                closer,
                comma_ends,
                start,
                mut operands,
            } => {
                let Ret::Operand(next) = ret else {
                    unreachable!();
                };
                operands.push(next.expr);
                self.step_void_wrangler(
                    in_list,
                    closer,
                    comma_ends,
                    start,
                    operands,
                    next.operator,
                    next.prefix_op,
                    stack,
                )
            }

            ParseFrame::ExprLogical {
                in_list,
                closer,
                comma_ends,
                first_op,
                mut operands,
                ops,
            } => {
                let Ret::Operand(next) = ret else {
                    unreachable!();
                };
                operands.push((next.expr, next.start, next.end));
                self.step_logical(
                    in_list,
                    closer,
                    comma_ends,
                    first_op,
                    operands,
                    ops,
                    next.operator,
                    next.prefix_op,
                    stack,
                )
            }

            ParseFrame::ExprLeveled {
                in_list,
                closer,
                comma_ends,
                first_op,
                cluster,
                mut operands,
                ops,
            } => {
                let Ret::Operand(next) = ret else {
                    unreachable!();
                };
                operands.push((next.expr, next.start, next.end, next.signed));
                self.step_leveled(
                    in_list,
                    closer,
                    comma_ends,
                    first_op,
                    cluster,
                    operands,
                    ops,
                    next.operator,
                    next.prefix_op,
                    stack,
                )
            }

            ParseFrame::MarkedResult { in_list } => {
                let Ret::Operand(operand) = ret else {
                    unreachable!();
                };
                if in_list {
                    self.lexer.end_at_line_breaks();
                }
                let next = self.lexer.peek_token();
                if operand.operator.is_some() || next.is_punct("?") {
                    return Err(self.syn_msg(
                        next.pos,
                        format!(
                            "Cannot use `{}` in an operand marked with `?` without parentheses.",
                            next.text(self.src())
                        ),
                    ));
                }
                Ok(Step::Done(Ret::Expr(ParsedExpr {
                    expr: operand.expr,
                    bare_form: None,
                })))
            }

            ParseFrame::MarkedOperand { closer, comma_ends } => {
                let Ret::Operand(operand) = ret else {
                    unreachable!();
                };
                let next = self.lexer.peek_token();
                if next.is_punct(closer) || (comma_ends && next.is_punct(",")) {
                    return Ok(Step::Done(Ret::Expr(ParsedExpr {
                        expr: operand.expr,
                        bare_form: None,
                    })));
                }
                if operand.operator.is_some() || next.is_punct("?") {
                    return Err(self.syn_msg(
                        next.pos,
                        format!(
                            "Cannot use `{}` in an operand marked with `?` without parentheses.",
                            next.text(self.src())
                        ),
                    ));
                }
                Err(self.mismatch(&next, &expression_ends(closer, comma_ends)))
            }

            ParseFrame::ValueArray {
                depth,
                open_pos,
                items,
                length,
                has_expr,
                state,
            } => {
                self.resume_value_array(depth, open_pos, items, length, has_expr, state, ret, stack)
            }

            ParseFrame::ValueRecord {
                depth,
                open_pos,
                entries,
                has_expr,
                state,
            } => self.resume_value_record(depth, open_pos, entries, has_expr, state, ret, stack),

            ParseFrame::ValuePickle {
                depth,
                open_pos,
                state,
            } => self.resume_value_pickle(depth, open_pos, state, ret, stack),

            ParseFrame::ValuePairForm {
                kind,
                open_pos,
                open_bracket_pos,
                state,
            } => self.resume_value_pair_form(kind, open_pos, open_bracket_pos, state, ret, stack),

            ParseFrame::ValueChar {
                open_pos,
                open_paren_pos,
            } => self.resume_value_char(open_pos, open_paren_pos, ret),

            ParseFrame::ValueParenEntry => {
                let Ret::Expr(pe) = ret else {
                    unreachable!();
                };
                self.expect_punct(")", None)?;
                Ok(Step::Done(Ret::Value(ValueItem::Expr {
                    expr: pe.expr,
                    parenthesized: true,
                })))
            }

            ParseFrame::ValueExprEntry => {
                let Ret::Expr(pe) = ret else {
                    unreachable!();
                };
                Ok(Step::Done(Ret::Value(ValueItem::Expr {
                    expr: pe.expr,
                    parenthesized: false,
                })))
            }

            ParseFrame::ValueOptionalEntry => {
                let Ret::Expr(pe) = ret else {
                    unreachable!();
                };
                Ok(Step::Done(Ret::Value(ValueItem::Optional(pe.expr))))
            }

            ParseFrame::ValueBlockEntry {
                open_pos,
                saved_line_mode,
                closer,
            } => {
                let Ret::Body(body) = ret else {
                    unreachable!();
                };
                self.lexer.restore_line_mode(saved_line_mode, open_pos);
                let block = Expr::Block {
                    breaker: None,
                    statements: body.statements,
                    result: body.result,
                    span: self.span_from(open_pos),
                };
                stack.push(ParseFrame::ValueExprEntry);
                Ok(Step::Call(Task::Expr {
                    in_list: false,
                    closer: Some(closer),
                    comma_ends: true,
                    given: Some(GivenPrimary {
                        expr: block,
                        start: open_pos,
                        prefix_op: None,
                        bare_form: None,
                        signed: false,
                    }),
                }))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use flan_ast::{BinaryOp, CallArg, KeywordArgValue, ParamKind, ResultGuard, UnaryOp};

    use super::*;

    fn parse_eval(src: &str) -> Result<Program, ParseError> {
        parse_program(
            src,
            Some(&"test".into()),
            ParseMode::Eval,
            &ScopeBindings::new(),
            &ScopeBindings::new(),
        )
    }

    #[test]
    fn only_a_program_of_a_file_declares_a_project() {
        let parse = |mode| {
            parse_program(
                "project { suffixes: { \".a\": @flanAst } }\n",
                Some(&"test".into()),
                mode,
                &ScopeBindings::new(),
                &ScopeBindings::new(),
            )
        };

        let program = parse(ParseMode::Program).expect("parses");
        let (project, span) = program.project.expect("has a project");
        let suffix = (FlanStringAtom::from(".a"), flan_ast::ModuleForm::FlanAst);
        assert_eq!(project.suffixes, flan_ast::Suffixes::from([suffix]));
        assert_eq!((span.start, span.length), (Some(0), Some(40)));

        for (mode, kind) in [
            (ParseMode::OtherFile, NotInProject::OtherFile),
            (ParseMode::Stdin, NotInProject::Stdin),
            (ParseMode::Eval, NotInProject::Eval),
            (ParseMode::Expression, NotInProject::Expression),
            (ParseMode::Repl, NotInProject::Session),
            (ParseMode::Module, NotInProject::Module),
            (ParseMode::TopLevel, NotInProject::TopLevel),
        ] {
            let Err(error) = parse(mode) else {
                panic!("{mode:?} takes a project");
            };
            assert_eq!(error.to_string(), format!("test:1:1: {}", kind.message()));
        }
    }

    #[test]
    fn parses_deep_nested_constructs_iteratively_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let parens = format!("{}{}{}", "(".repeat(2048), "1", ")".repeat(2048));
                assert!(parse_eval(&parens).is_ok());

                let computed = format!("{}{}{}", "[(".repeat(256), "1", ")]".repeat(256));
                assert!(parse_eval(&computed).is_ok());

                let blocks = format!("{}{}{}", "{ => ".repeat(1024), "1", " }".repeat(1024));
                assert!(parse_eval(&blocks).is_ok());

                let ifs = format!(
                    "{}{}{}",
                    "if (true) { => ".repeat(1024),
                    "1",
                    " }".repeat(1024)
                );
                assert!(parse_eval(&ifs).is_ok());

                let trys = format!(
                    "{}{}{}",
                    "try { => ".repeat(512),
                    "1",
                    " } finally {}".repeat(512)
                );
                assert!(parse_eval(&trys).is_ok());

                let whiles = format!(
                    "{}{}{}",
                    "while (false) { ".repeat(512),
                    "break",
                    " }".repeat(512)
                );
                assert!(parse_eval(&whiles).is_ok());

                let fns = format!("{}{}{}", "fn () => ".repeat(1024), "1", "");
                assert!(parse_eval(&fns).is_ok());

                let ternaries = format!("{}{}{}", "true ? ".repeat(1024), "1", " : 2".repeat(1024));
                assert!(parse_eval(&ternaries).is_ok());

                let checks = format!("{}{}{}", "(".repeat(2048), "1", " :: x)".repeat(2048));
                assert!(parse_eval(&checks).is_ok());

                let wranglers = format!("x{}", " ?? x".repeat(2048));
                assert!(parse_eval(&wranglers).is_ok());

                let chars = format!("{}n{}", "#char(".repeat(100_000), ")".repeat(100_000));
                assert!(parse_eval(&chars).is_ok());

                let lit_ok = format!("{}{}{}", "[".repeat(512), "1", "]".repeat(512));
                assert!(parse_eval(&lit_ok).is_ok());

                let lit_deep = format!("{}{}{}", "[".repeat(513), "1", "]".repeat(513));
                let err = parse_eval(&lit_deep).unwrap_err();
                assert!(err.ends_run());
                assert!(
                    err.to_string()
                        .contains("Nesting too deep: more than 512 levels."),
                    "unexpected error: {err}"
                );
            })
            .expect("spawn 1 MiB thread");
        handle.join().expect("1 MiB thread parsed cleanly");
    }

    #[test]
    fn matches_js_lexer_and_parser_edge_cases() {
        // Multi-backtick template opener reports full backtick run as token text.
        let e = parse_eval("cons``\n").unwrap_err();
        assert_eq!(
            e.to_string(),
            "test:1:5: Unexpected token ````; expected an expression operator or end of statement."
        );

        // Unterminated doc comment lexed immediately at `---` (inside `[...]` where line mode is off).
        let e = parse_eval("[a.\n---\nhello\n]").unwrap_err();
        assert_eq!(e.to_string(), "test:4:2: Unterminated doc comment.");

        // A guard check mixes with nothing, and nothing but the end of the expression follows it.
        for (src, expected) in [
            (
                "x ?? y :: z",
                "test:1:8: Cannot mix `??` with `::` without parentheses.",
            ),
            (
                "-x :: y",
                "test:1:4: Cannot mix `-` with `::` without parentheses.",
            ),
            (
                "a ? b :: c : d",
                "test:1:7: Cannot mix `?` with `::` without parentheses.",
            ),
            (
                "(x :: y? )",
                "test:1:8: Cannot mix `::` with `?` without parentheses.",
            ),
            (
                "x :: y z",
                "test:1:8: Unexpected token `z`; expected end of statement.",
            ),
            (
                "{ x :: y z }",
                "test:1:10: Unexpected token `z`; expected end of statement or `}`.",
            ),
            (
                "[x :: void]",
                "test:1:7: Cannot use `void` as the guard of an expression.",
            ),
            ("[x :: y", "test:1:8: Expected `,` or `]`."),
        ] {
            assert_eq!(parse_eval(src).unwrap_err().to_string(), expected, "{src}");
        }

        // `*` in call args and method calls.
        let e = parse_eval("f(1, *m)").unwrap_err();
        assert_eq!(
            e.to_string(),
            "test:1:6: Cannot use `*` except as the only argument of a call, as `<target>(*<message>)`."
        );
        let e = parse_eval("x.m(*m)").unwrap_err();
        assert!(
            e.to_string()
                .contains("Cannot apply a message in a method call")
        );

        // An impossible literal is an error at its invalid part.
        for (src, expected) in [
            (
                "#quant((x): (\"x\"))",
                "test:1:14: Quant value must be an `Int` or a `Float`; got a value of class \
                 `String`.",
            ),
            (
                "[(x), {}, ...[(1), {}], ...3]",
                "test:1:28: Cannot convert a value of class `Int` to class `Array`.",
            ),
            (
                "{ ...[{ key: @a, value: (1) }], ...[(1)] }",
                "test:1:36: Cannot convert a value of class `Array` to class `Record`: element 0 \
                 is not a `{ key, value }` record.",
            ),
            (
                "[hole * (4294967295), x]",
                "test:1:23: Array too long: more than 4294967295 elements.",
            ),
            (
                "#.m(x, k: void)",
                "test:1:11: Cannot use an expression which produces `void` as a keyword argument.",
            ),
        ] {
            assert_eq!(parse_eval(src).unwrap_err().to_string(), expected, "{src}");
        }

        // A `#char(...)` form with an invalid literal argument is an error at the argument.
        for (src, expected) in [
            (
                "#char(\"ab\")",
                "test:1:7: A `char` must be one code point; got a `string` of 2 code points.",
            ),
            (
                "#char( (0x110000) )",
                "test:1:9: Code point out of range: `1114112`.",
            ),
            (
                "\"\u{e9}\u{1f600}\"; #char(\"\u{e9}b\")",
                "test:1:13: A `char` must be one code point; got a `string` of 2 code points.",
            ),
            (
                "#char([1])",
                "test:1:7: Char content must be a `Char`, an `Int`, a `String`, or a `Symbol`; got a value \
                 of class `Array`.",
            ),
        ] {
            assert_eq!(parse_eval(src).unwrap_err().to_string(), expected, "{src}");
        }

        // `#0x[...]` uses Flan fallback tokens (`<`, backtick) for unexpected-token errors,
        // and signs after a quoted hash tag are operators whereas signs among digits begin numbers.
        let e = parse_eval("#0x[01<]").unwrap_err();
        assert_eq!(
            e.to_string(),
            "test:1:7: Unexpected token `<`; expected hex digits or `]`."
        );
        let e = parse_eval("#0x[\"x\" -1]").unwrap_err();
        assert_eq!(
            e.to_string(),
            "test:1:9: Unexpected token `-`; expected `:`."
        );
        let e = parse_eval("#base64[\"x\" +1]").unwrap_err();
        assert_eq!(
            e.to_string(),
            "test:1:13: Unexpected token `+`; expected `:`."
        );
        let e = parse_eval("#0x[\"x\": 01 -1]").unwrap_err();
        assert_eq!(
            e.to_string(),
            "test:1:13: Unexpected token `-1`; expected hex digits or `]`."
        );

        // Text which is not a token, and is found in looking ahead, is reported
        // only when it is read. So an error in what is before it is reported
        // first.
        for (text, expected) in [
            ("f(a, foo@T@1e)", "test:1:6: Not an identifier: `foo@T`."),
            ("f(a, foo @1e)", "test:1:11: Invalid symbol: `@1e`."),
            (
                "f(k: 1, foo @1e)",
                "test:1:9: Cannot put a positional argument after a keyword argument.",
            ),
            (
                "throw { #a@1(1), b: throw { #a@1(1), c: @1e",
                "test:1:18: Cannot use `b` in a `throw`: it takes the keyword arguments \
                 `cause` and `stack`, each at most once.",
            ),
        ] {
            assert_eq!(parse_eval(text).unwrap_err().to_string(), expected);
        }
    }

    #[test]
    fn names_wrong_throw_keywords_in_key_order() {
        for (text, names) in [
            ("throw { #a@1(1), zed: 1, bar: 2 }", "`bar` and `zed`"),
            (
                "throw { #a@1(1), ...: x, zed: 1, (x): 1, bar: 2, ...: x }",
                "`bar`, `zed`, `(...):`, and `...:`",
            ),
            (
                "throw { #a@1(1), zed: 1, bar: 2, zed: 3, foo: 4 }",
                "`bar` and `zed`",
            ),
        ] {
            assert_eq!(
                parse_eval(text).unwrap_err().to_string(),
                format!(
                    "test:1:18: Cannot use {names} in a `throw`: it takes the keyword arguments \
                     `cause` and `stack`, each at most once."
                )
            );
        }
    }

    #[test]
    fn clears_tag_place_after_delegated_value_token() {
        let cases: &[(&str, &str)] = &[
            ("#T@1 a.b", "`a`"),
            ("#\"T\"a.b(1)", "`a`"),
            ("#quant(m a.b)", "`a`"),
            ("{ a: 1, \"s\"a.b: 2 }", "`a`"),
            ("#0x[00] a.b", "`a`"),
            ("#base64[AA] a.b", "`a`"),
        ];
        for &(src, expected_tok) in cases {
            let err = parse_eval(src).unwrap_err().to_string();
            assert!(
                err.contains(expected_tok) && !err.contains("`a.b`"),
                "for {src:?}, got unexpected error: {err}"
            );
        }
    }

    #[test]
    fn reads_blob_payload_fallback_tokens_with_statement_lexer() {
        let e1 = parse_eval("#0x[01 -a").unwrap_err().to_string();
        assert_eq!(
            e1,
            "test:1:8: Unexpected token `-`; expected hex digits or `]`."
        );
        let e2 = parse_eval("#0x[1 +=]").unwrap_err().to_string();
        assert_eq!(
            e2,
            "test:1:7: Unexpected token `+=`; expected hex digits or `]`."
        );
        let e3 = parse_eval("#0x[\"x\" /=").unwrap_err().to_string();
        assert_eq!(e3, "test:1:9: Unexpected token `/=`; expected `:`.");
        let e4 = parse_eval("#0x[\"x\" ::").unwrap_err().to_string();
        assert_eq!(e4, "test:1:9: Unexpected token `::`; expected `:`.");
        for (src, expected) in [
            (
                "#0x[\"x\" -1]",
                "test:1:9: Unexpected token `-`; expected `:`.",
            ),
            (
                "#0x[\"x\" +1]",
                "test:1:9: Unexpected token `+`; expected `:`.",
            ),
            (
                "#0x[\"x\" -0x10]",
                "test:1:9: Unexpected token `-`; expected `:`.",
            ),
            (
                "#0x[\"x\" -1e3]",
                "test:1:9: Unexpected token `-`; expected `:`.",
            ),
            (
                "#0x[\"x\" -nan]",
                "test:1:9: Unexpected token `-`; expected `:`.",
            ),
            (
                "#0x[\"x\" -infinity]",
                "test:1:9: Unexpected token `-`; expected `:`.",
            ),
            (
                "#base64[\"x\" -1]",
                "test:1:13: Unexpected token `-`; expected `:`.",
            ),
            (
                "#0x[01 -1]",
                "test:1:8: Unexpected token `-1`; expected hex digits or `]`.",
            ),
            (
                "#0x[\"x\": -1]",
                "test:1:10: Unexpected token `-1`; expected hex digits or `]`.",
            ),
        ] {
            assert_eq!(
                parse_eval(src).unwrap_err().to_string(),
                expected,
                "src={src}"
            );
        }
    }

    #[test]
    fn rejects_underflowed_float_hole_count_as_not_positive_int() {
        let e1 = parse_eval("[hole * 1e-400]").unwrap_err().to_string();
        assert_eq!(e1, "test:1:9: Hole count must be a positive integer.");
        let e2 = parse_eval("[hole * 1e999]").unwrap_err().to_string();
        assert_eq!(e2, "test:1:9: Hole count must be a positive integer.");
    }

    #[test]
    fn reports_reserved_word_in_reference_positions_and_quotes_errors() {
        for (src, expected) in [
            (
                "[unused]",
                "test:1:2: Cannot use `unused` as a name: it is a reserved word.",
            ),
            (
                "(unused)",
                "test:1:2: Cannot use `unused` as a name: it is a reserved word.",
            ),
            (
                "1 + unused",
                "test:1:5: Cannot use `unused` as a name: it is a reserved word.",
            ),
            (
                "1 + export",
                "test:1:5: Cannot use `export` as a name: it is a reserved word.",
            ),
            (
                "{ \"\\e\\u{9b,2028,feff}\\t\\u{d800}\": 1, \"\\e\\u{9b,2028,feff}\\t\\u{d800}\": 2 }",
                "test:1:38: Duplicate key: `\\e\\u{9b,2028,feff}\\t\\u{d800}`.",
            ),
        ] {
            assert_eq!(parse_eval(src).unwrap_err().to_string(), expected);
        }
    }

    #[test]
    fn parses_functions_all_parameter_kinds_and_guards() {
        let src = r#"
            fn f(
                a :: Int,
                - :: String,
                ?b,
                c :: ?Int,
                ?-,
                ...rest :: Array,
                key1: k1 :: Int,
                :k2,
                :?k3,
                "a b": ?k4,
                k5: - :: ?String,
                ...: kw :: Record
            ) :: ?Int {
                return ?a
            }
        "#;
        let prog = parse_eval(src).expect("valid function statement");
        assert!(!prog.is_single_expr);
        assert_eq!(prog.statements.len(), 1);
        let Statement::Fn(def) = &prog.statements[0] else {
            panic!("expected Statement::Fn");
        };
        assert_eq!(
            def.name.as_ref().and_then(FlanStringAtom::as_ascii),
            Some("f")
        );
        assert!(matches!(
            def.result_guard,
            Some(ResultGuard::Optional { .. })
        ));
        assert!(def.result_opt);
        assert_eq!(def.params.len(), 12);
        assert_eq!(def.params[0].kind, ParamKind::Required);
        assert_eq!(
            def.params[0].guard.as_ref().and_then(|g| g.name.as_ascii()),
            Some("Int")
        );
        assert_eq!(def.params[1].name, None);
        assert_eq!(def.params[1].kind, ParamKind::Required);
        assert_eq!(def.params[2].kind, ParamKind::Optional);
        assert_eq!(def.params[3].kind, ParamKind::Optional);
        assert_eq!(def.params[4].name, None);
        assert_eq!(def.params[4].kind, ParamKind::Optional);
        assert_eq!(def.params[5].kind, ParamKind::Rest);
        assert_eq!(
            def.params[6].kind,
            ParamKind::Keyword {
                key: FlanStringAtom::from("key1")
            }
        );
        assert_eq!(
            def.params[7].kind,
            ParamKind::Keyword {
                key: FlanStringAtom::from("k2")
            }
        );
        assert_eq!(
            def.params[8].kind,
            ParamKind::OptionalKeyword {
                key: FlanStringAtom::from("k3")
            }
        );
        assert_eq!(
            def.params[9].kind,
            ParamKind::OptionalKeyword {
                key: FlanStringAtom::from("a b")
            }
        );
        assert_eq!(def.params[10].name, None);
        assert_eq!(
            def.params[10].kind,
            ParamKind::OptionalKeyword {
                key: FlanStringAtom::from("k5")
            }
        );
        assert_eq!(def.params[11].kind, ParamKind::KeywordRest);

        // `return` wraps the body in a `"break return"` block.
        let Expr::Block {
            breaker: Some(ref b),
            ..
        } = *def.body
        else {
            panic!("expected break return wrapper");
        };
        assert_eq!(b.as_ascii(), Some("break return"));
    }

    #[test]
    fn enforces_function_parameter_guard_and_return_syntax_rules() {
        let cases: &[(&str, &str)] = &[
            (
                "fn f(?x, y) => y",
                "Cannot put the required argument `y` after an optional one.",
            ),
            (
                "fn f(k: a, b) => b",
                "Cannot put the positional argument `b` after a keyword argument.",
            ),
            (
                "fn f(k: a, k: b) => a",
                "Cannot declare the keyword argument `k` twice.",
            ),
            ("fn f(x, x) => x", "Cannot declare `x` twice."),
            (
                "fn f(unused -) => 1",
                "Cannot mark the placeholder argument `-` `unused`: it binds nothing.",
            ),
            (
                "fn f(unused k: -) => 1",
                "Cannot mark the placeholder argument `-` `unused`: it binds nothing.",
            ),
            (
                "fn f(?x :: Int) => x",
                "Cannot use `?` before the name of an argument which has a guard: write it before the guard, right after the `::`.",
            ),
            (
                "fn f(...xs :: ?Array) => xs",
                "Cannot use `?` in the guard of a rest argument, which is never `void`.",
            ),
            (
                "fn f(x :: void) => x",
                "Cannot use `void` as an argument guard: write `?` for an optional argument.",
            ),
            (
                "fn f(x :: ?void) => x",
                "Cannot use `void` after `?` in an argument guard: write `?` before the argument's name, and no guard, for an optional argument of any value.",
            ),
            (
                "fn f() :: ?void {}",
                "Cannot use `void` after `?` in a result guard: write `:: void` for a function which has no result.",
            ),
            (
                "fn f() :: void => 1",
                "Cannot give a result in this function.",
            ),
            (
                "fn f() :: void { => 1 }",
                "Cannot give a result in this function.",
            ),
            (
                "fn f() :: void { return 1 }",
                "Cannot return a value from this function.",
            ),
            (
                "fn f() :: void { return ?void }",
                "Cannot return a value from this function.",
            ),
            (
                "fn f() :: Int { return }",
                "Cannot use `return` without a value in this function.",
            ),
            (
                "fn f() :: Int { return ?void }",
                "Cannot use `return` without a value in this function.",
            ),
            (
                "fn f() :: Int { => ?void }",
                "Cannot use `=>` without a value in this function.",
            ),
            (
                "fn f() :: Int => (void)",
                "Cannot use `=>` without a value in this function.",
            ),
            (
                "fn f() :: Int { 1 }",
                "Cannot give a result guard to a function whose body has no result.",
            ),
            ("return 1", "Cannot use `return` outside a function."),
            (
                "const ?x :: Int = 1",
                "Cannot use `?` before the name in a declaration which has a guard: write it before the guard, right after the `::`.",
            ),
            (
                "const x :: void = 1",
                "Cannot use `void` as a declaration guard.",
            ),
            (
                "const x :: ?void = 1",
                "Cannot use `void` after `?` in a declaration guard: write `?` before the declared name, and no guard, for one which may be any value or `void`.",
            ),
            (
                "let x :: Int",
                "Cannot declare `x` without a value: only `let x :: ?Int` may omit it.",
            ),
            ("fn f(x) { x = 1 }", "Cannot assign to argument `x`."),
            ("fn f() { f = 1 }", "Cannot assign to function `f`."),
            (
                "fn f(:-) => 1",
                "Unexpected token `-`; expected an identifier.",
            ),
        ];

        for &(src, expected) in cases {
            let err = parse_eval(src)
                .expect_err(&format!("expected error for: {src}"))
                .to_string();
            assert!(
                err.contains(expected),
                "for {src:?}, expected {expected:?}, got {err:?}"
            );
        }
    }

    #[test]
    fn parses_new_operators_calls_messages_and_compound_assignments() {
        // Unary `~` and binary bitwise precedence (`<<`/`>>` > `&` > `^` > `|`).
        let prog = parse_eval("~1 | 2 ^ 3 & 4 << 1").expect("bitwise");
        let Statement::Expr(e) = &prog.statements[0] else {
            panic!();
        };
        assert!(matches!(
            e.as_ref(),
            Expr::Binary {
                op: BinaryOp::BitOr,
                ..
            }
        ));
        if let Expr::Binary { left, right, .. } = e.as_ref() {
            assert!(matches!(
                left.as_ref(),
                Expr::Unary {
                    op: UnaryOp::BitNot,
                    ..
                }
            ));
            assert!(matches!(
                right.as_ref(),
                Expr::Binary {
                    op: BinaryOp::BitXor,
                    ..
                }
            ));
        }

        // `as`, `instanceof`, `??`, `?`, ternary.
        assert!(parse_eval("x as Int").is_ok());
        assert!(parse_eval("x instanceof Int && y == 1").is_ok());
        assert!(parse_eval("x? == true").is_ok());
        assert!(parse_eval("a ?? b ?? c").is_ok());
        assert!(parse_eval("cond ? a : b").is_ok());
        assert!(parse_eval("a? ? b : c").is_ok());
        assert!(
            parse_eval("a? ?? b")
                .unwrap_err()
                .to_string()
                .contains("Cannot mix `?` with `??` without parentheses.")
        );
        assert!(
            parse_eval("a?.b")
                .unwrap_err()
                .to_string()
                .contains("Cannot use `.` after a `?` test without parentheses.")
        );
        assert!(
            parse_eval("a?[0]")
                .unwrap_err()
                .to_string()
                .contains("Cannot use `[` after a `?` test without parentheses.")
        );

        // Bitwise compound assignments.
        let prog = parse_eval("let x = 1; x &= 3; x |= 4; x ^= 2; x <<= 1; x >>= 1; => x")
            .expect("compound bitwise");
        assert_eq!(prog.statements.len(), 6);

        // Full call args: positional, optional, spread, keyword, shorthand, computed, keyword spread.
        let prog = parse_eval(r#"f(1, ?a, ...xs, k: 2, "a b": ?c, :d, :?e, (k): 3, ...: kw)"#)
            .expect("call args");
        let Statement::Expr(call_expr) = &prog.statements[0] else {
            panic!();
        };
        let Expr::Call { args, .. } = call_expr.as_ref() else {
            panic!("expected Expr::Call");
        };
        assert_eq!(args.len(), 9);
        assert!(matches!(args[0], CallArg::Positional { .. }));
        assert!(matches!(args[1], CallArg::OptionalPositional { .. }));
        assert!(matches!(args[2], CallArg::Spread { .. }));
        assert!(matches!(args[3], CallArg::Keyword(_)));
        assert!(matches!(
            &args[4],
            CallArg::Keyword(kw) if matches!(kw.value, KeywordArgValue::Optional { .. })
        ));
        assert!(matches!(args[5], CallArg::Keyword(_)));
        assert!(matches!(args[6], CallArg::Keyword(_)));
        assert!(matches!(
            &args[7],
            CallArg::Keyword(kw) if matches!(kw.key, RecordKey::Computed(_))
        ));
        assert!(matches!(args[8], CallArg::KeywordSpread { .. }));

        // Positional after keyword & duplicate static keyword errors.
        assert!(
            parse_eval("f(a: 1, 2)")
                .unwrap_err()
                .to_string()
                .contains("Cannot put a positional argument after a keyword argument.")
        );
        assert!(
            parse_eval("f(a: 1, :a)")
                .unwrap_err()
                .to_string()
                .contains("Cannot give the keyword argument `a` twice.")
        );

        // Message literals and message application `(*msg)`.
        let prog = parse_eval("target(*#.foo(1, k: 2))").expect("apply static msg");
        let Statement::Expr(e) = &prog.statements[0] else {
            panic!();
        };
        let Expr::ApplyMessage { message, .. } = e.as_ref() else {
            panic!("expected ApplyMessage");
        };
        assert!(matches!(
            message.as_ref(),
            Expr::MessageLiteral {
                name: MessageName::Static { .. },
                ..
            }
        ));

        let prog = parse_eval("[#.(name)(1, ...xs)]").expect("computed msg in array");
        let Statement::Expr(e) = &prog.statements[0] else {
            panic!();
        };
        assert!(matches!(e.as_ref(), Expr::Array { .. }));

        // Control-flow forms parse cleanly.
        assert!(parse_eval("while (true) { break 1 }").is_ok());
        assert!(parse_eval("block k { break k 1 }").is_ok());
        assert!(parse_eval("try { => 1 } catch (e) { => e } finally { 2 }").is_ok());
        assert!(parse_eval("throw { #a@1(1), cause: ?c, stack: [] }").is_ok());

        // A `final` member class may be marked `unused`, and a `final` method may not.
        for (member, expected) in [
            ("unused final class D {}", true),
            ("unused static final class D {}", true),
            ("unused final public m() => 1", false),
            ("unused static final public m() => 1", false),
        ] {
            let found = parse_eval(&format!("class C {{ {member} }}"));
            assert_eq!(found.is_ok(), expected, "{member}");
        }

        // Import forms parse cleanly.
        let imp_prog = parse_eval("import { Breaker: B, Int } from core:base; B")
            .expect("named import with alias");
        assert!(imp_prog.is_single_expr);
        assert_eq!(imp_prog.imports.len(), 1);
        assert_eq!(imp_prog.imports[0].source.as_ascii(), Some("core:base"));
        assert_eq!(imp_prog.imports[0].bindings.len(), 2);
        assert_eq!(
            imp_prog.imports[0].bindings[0].key.as_ascii(),
            Some("Breaker")
        );
        assert_eq!(imp_prog.imports[0].bindings[0].name.as_ascii(), Some("B"));

        let ns_prog =
            parse_eval("import fmts from core:dataFormats; [fmts.json, fmts.\"fval1\", fmts.json]")
                .expect("namespace import");
        assert!(ns_prog.is_single_expr);
        assert_eq!(ns_prog.imports.len(), 1);
        assert_eq!(
            ns_prog.imports[0]
                .namespace
                .as_ref()
                .and_then(|s| s.as_ascii()),
            Some("fmts")
        );
        assert_eq!(ns_prog.imports[0].bindings.len(), 2);
        assert_eq!(ns_prog.imports[0].bindings[0].key.as_ascii(), Some("json"));
        assert_eq!(ns_prog.imports[0].bindings[1].key.as_ascii(), Some("fval1"));

        let naked =
            parse_eval("import { intrinsics: ns } from core:; ns").expect("naked scheme source");
        assert_eq!(naked.imports[0].source.as_ascii(), Some("core:"));

        let assign_ns = parse_eval("import fmts from core:dataFormats; fmts.json = 1")
            .expect_err("cannot assign namespace ref");
        assert!(
            assign_ns
                .to_string()
                .contains("Cannot assign to import `fmts.json`."),
            "got: {assign_ns}"
        );

        for (namespace, key, shown) in [
            ("fmts", r#""x y""#, r#"fmts."x y""#),
            (r#"#ident("a b")"#, "json", r#""a b".json"#),
            (r#"#ident("if")"#, "if", r#""if".if"#),
            (r#"#ident("\u{d800}")"#, "json", r#""\u{d800}".json"#),
        ] {
            let text = format!("import {namespace} from core:dataFormats; {namespace}.{key} = 1");
            let err = parse_eval(&text).expect_err("cannot assign namespace ref");
            let expected = format!("Cannot assign to import `{shown}`.");
            assert!(err.to_string().contains(&expected), "got: {err}");
        }

        // A name which something else has is made fresh, wherever in the text that is.
        for (text, names) in [
            (r#"a.b; const #ident("a.b") = 1; [#ident("a.b")]"#, "a.b 2"),
            (
                r#"const #ident("a.b") = 1; const #ident("a.b 2") = 1;
                [a.b, a.b, a.c, #ident("a.b"), #ident("a.b 2")]"#,
                "a.b 3, a.c",
            ),
            (r#"[a."b c", a.b]"#, "a.b c, a.b"),
        ] {
            let program = parse_eval(&format!("import a from core:base; {text}")).expect(text);
            let bindings = program.imports[0].bindings.iter();
            let found: Vec<_> = bindings.map(|b| b.name.to_utf8().unwrap()).collect();
            assert_eq!(found.join(", "), names, "{text}");
        }

        let ns_as_val = parse_eval("import fmts from core:dataFormats; fmts")
            .expect_err("cannot use namespace as value");
        assert!(
            ns_as_val
                .to_string()
                .contains("Cannot use namespace `fmts` as a value"),
            "got: {ns_as_val}"
        );

        // Class `extends` and static members parse cleanly.
        assert!(parse_eval("class C extends Object {}").is_ok());
        assert!(parse_eval("class C { unused static const X = 1 }").is_ok());
        assert!(parse_eval("class C { unused class Inner {} }").is_ok());
    }

    #[test]
    fn parses_templates_spreads_indexed_arrays_record_shorthand_and_slices() {
        let slice_prog = parse_eval("a[0..1]").expect("slice parses");
        let Some(Statement::Expr(e)) = slice_prog.statements.first() else {
            panic!("expected expr");
        };
        assert!(matches!(
            e.as_ref(),
            Expr::MethodCall { name, args, .. } if name.as_ascii() == Some("op [..]") && args.len() == 2
        ));

        assert!(parse_eval("a[..1]").is_ok());
        assert!(parse_eval("a[..!1]").is_ok());
        assert!(parse_eval("a[1..]").is_ok());
        assert!(parse_eval("a[1..!]").is_ok());
        assert!(parse_eval("[...xs, 0: 1, (k): ?v, 2: hole]").is_ok());
        assert!(parse_eval("{ ...r, :a, :?b, c: 1 }").is_ok());
        assert!(parse_eval("`hello ${x, minWidth: 3} $quote{y}`").is_ok());
        assert!(parse_eval("```\n  hi ${x}\n  -```").is_ok());
        assert!(parse_eval("```$$\n  $notahole $${x}\n  ```").is_ok());

        let after_idx = parse_eval("[0: 1, 2]").expect_err("element after indexed entry");
        assert!(
            after_idx
                .to_string()
                .contains("Cannot use an element after an indexed entry"),
            "got: {after_idx}"
        );
        let no_val = parse_eval("`${}`").expect_err("hole needs value");
        assert!(
            no_val
                .to_string()
                .contains("A template hole must begin with its value."),
            "got: {no_val}"
        );
    }

    #[test]
    fn parses_non_ascii_single_and_multiline_templates() {
        assert!(parse_eval("`é`").is_ok());
        assert!(parse_eval("`héllo 😀 日本語 ${x} ß`").is_ok());
        assert!(parse_eval("```\n  é 日本語 😀\n  ${x} — café\n  -```").is_ok());
    }

    #[test]
    fn reports_exact_columns_after_non_ascii_and_optional_as_spread() {
        let idx_err = parse_eval("const a = \"😀\"; => [a, [1: 5, true]]")
            .expect_err("element after indexed entry");
        assert_eq!(
            idx_err.to_string(),
            "test:1:30: Cannot use an element after an indexed entry; indexed entries come last in an array literal."
        );

        let hole_spread_err = parse_eval("const a = \"😀\"; => `${...a}`")
            .expect_err("spread as template hole value");
        assert_eq!(
            hole_spread_err.to_string(),
            "test:1:22: Cannot use a spread as a template hole's value."
        );

        let opt_after_idx = parse_eval("[1: 5, ?x]").expect_err("optional after indexed entry");
        assert_eq!(
            opt_after_idx.to_string(),
            "test:1:8: Cannot use a spread after an indexed entry; indexed entries come last in an array literal."
        );
    }

    #[test]
    fn return_breaker_var_ref_span_is_word_only() {
        for (src, expected_call_len) in [
            ("fn (x) { return x }", 8usize),
            ("fn (x) { return ?x }", 9usize),
            ("fn (x) { return }", 6usize),
        ] {
            let prog = parse_eval(src).expect("function parses");
            let Some(Statement::Expr(expr)) = prog.statements.first() else {
                panic!("expected expression statement for {src}");
            };
            let Expr::Fn(func) = expr.as_ref() else {
                panic!("expected function expression for {src}");
            };
            let Expr::Block {
                result: Some(inner),
                ..
            } = func.body.as_ref()
            else {
                panic!("expected outer return-breaker block for {src}");
            };
            let Expr::Block { statements, .. } = inner.expr.as_ref() else {
                panic!("expected inner function body block for {src}");
            };
            let Some(Statement::Expr(ret_expr)) = statements.first() else {
                panic!("expected return statement for {src}");
            };
            let Expr::MethodCall { target, span, .. } = ret_expr.as_ref() else {
                panic!("expected breaker method call for {src}");
            };
            let Expr::Var {
                name,
                span: target_span,
            } = target.as_ref()
            else {
                panic!("expected breaker VarRef for {src}");
            };
            assert_eq!(name.as_ascii(), Some("break return"));
            assert_eq!(target_span.start, Some(9), "target start for {src}");
            assert_eq!(target_span.length, Some(6), "target length for {src}");
            assert_eq!(span.start, Some(9), "call start for {src}");
            assert_eq!(
                span.length,
                Some(expected_call_len),
                "call length for {src}"
            );
        }
    }

    #[test]
    fn parses_signs_in_later_template_holes() {
        assert!(parse_eval("`${1}${-1 as Float}`").is_ok());
        assert!(parse_eval("`${1}${+2 as Float}`").is_ok());

        let prog = parse_eval("`${1}${-1}`").expect("template parses");
        let Some(Statement::Expr(expr)) = prog.statements.first() else {
            panic!("expected expression statement");
        };
        let Expr::Template(tpl) = expr.as_ref() else {
            panic!("expected template expression");
        };
        assert_eq!(tpl.holes.len(), 2);
        assert!(
            matches!(*tpl.holes[1].value, Expr::Literal { .. }),
            "expected signed numeric literal in second hole, got: {:?}",
            tpl.holes[1].value
        );
    }

    #[test]
    fn shorthand_optional_record_entry_span_starts_at_question_mark() {
        let prog = parse_eval("{ : /* c */ ?a }").expect("record parses");
        let Some(Statement::Expr(expr)) = prog.statements.first() else {
            panic!("expected expression statement");
        };
        let Expr::Record { entries, .. } = expr.as_ref() else {
            panic!("expected record expression");
        };
        let Some(flan_ast::RecordEntry::Pair(pair)) = entries.first() else {
            panic!("expected record pair");
        };
        assert_eq!(pair.value_span.start, Some(12));
        assert_eq!(pair.value_span.length, Some(2));
    }

    #[test]
    fn parses_sign_after_block_first_name_and_line_break() {
        assert!(parse_eval("=> { a\n-1 as Float }").is_ok());
        assert!(parse_eval("a ? (if (x) {\n  b\n  -1 as Float\n}) : c").is_ok());

        let prog = parse_eval("{ a\n-1 }").expect("block parses");
        let Some(Statement::Expr(expr)) = prog.statements.first() else {
            panic!("expected expression statement");
        };
        let Expr::Block { statements, .. } = expr.as_ref() else {
            panic!("expected block expression");
        };
        assert_eq!(statements.len(), 2);
        let Statement::Expr(second) = &statements[1] else {
            panic!("expected expression second statement");
        };
        assert!(
            matches!(second.as_ref(), Expr::Literal { .. }),
            "expected signed numeric literal, got: {second:?}"
        );
    }
}
