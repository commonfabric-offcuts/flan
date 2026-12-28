//! Schema-driven, iterative `Value -> CoreAst` reader (`AstReader`), matching
//! the JS reference (`AstReader.js`, `FlanAstErrors.js`, `FreeVariables.js`,
//! `Import.js`, `Program.js`, `UniversalPrelude.js`).
//!
//! Uses an explicit heap-allocated frame stack with zero native recursion,
//! and a two-pass path strategy: the first pass validates and builds the tree
//! without allocating path segments, and only on error does a second pass
//! track exact AST paths to format `At \`<path>\`: ...` diagnostics.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::iter;

use flan_data_model::{FabricArray, FabricInt, FabricPickle, FabricRecord, Value};
use flan_util::{FlanStringAtom, Span, content_of_string, is_identifier, name_text_of_atom};

use crate::core_ast::{
    CoreArg, CoreArgKind, CoreBlock, CoreBlockDef, CoreBlockStmt, CoreCall, CoreCheckGuard,
    CoreClass, CoreClassVar, CoreExpr, CoreFunction, CoreGuardCheck, CoreIf, CoreImport,
    CoreImportBinding, CoreIsVoid, CoreLiteral, CoreLoop, CoreMessage, CoreModuleExport, CoreNode,
    CoreOptionalGuard, CoreProgram, CoreResultGuard, CoreStaticRef, CoreSuper, CoreSuperConstruct,
    CoreThrow, CoreTry, CoreVarDef, CoreVarRef, CoreVarSet, CoreVoidGuard, CoreVoidWrangler,
    NodeKind, NodeSpec, Want, normalize_span,
};
use crate::stand_ins::class_text_of;
use crate::{CLASS_NAME, NotInProject, Project, StandIns, THIS_NAME, reference_text_of};

/// Maximum span `start` or `length` value (`Number.MAX_SAFE_INTEGER` = 2^53 - 1).
const MAX_SAFE_SPAN_INT: u64 = 9_007_199_254_740_991;

/// Source of the universal prelude's built-in classes (`UniversalPrelude.SOURCE`).
pub const UNIVERSAL_PRELUDE_SOURCE: &str = "core:base";

/// Names of the universal prelude's built-in classes in canonical order
/// (`UniversalPrelude.CLASS_NAMES`).
pub const UNIVERSAL_PRELUDE_CLASS_NAMES: &[&str] = &[
    "Any",
    "Value",
    "Object",
    "Array",
    "Blob",
    "Boolean",
    "Char",
    "Float",
    "Hash",
    "Int",
    "Message",
    "Null",
    "Pickle",
    "Quant",
    "Record",
    "String",
    "Symbol",
    "Undefined",
    "Error",
    "Function",
];

/// Returns `true` if `name` is in the universal prelude (one of
/// [`UNIVERSAL_PRELUDE_CLASS_NAMES`] or `"intrinsics"`).
pub fn is_universal_prelude_name(name: &str) -> bool {
    name == "intrinsics" || UNIVERSAL_PRELUDE_CLASS_NAMES.contains(&name)
}

/// Returns the universal prelude import for those names in `used` that are
/// universal prelude classes and not already declared in `declared`, in
/// canonical [`UNIVERSAL_PRELUDE_CLASS_NAMES`] order.
pub fn universal_prelude_imports_of_used(
    used: &[FlanStringAtom],
    declared: &HashSet<FlanStringAtom>,
) -> Vec<CoreImport> {
    let used_set: HashSet<&FlanStringAtom> = used.iter().collect();
    let mut bindings = Vec::new();
    for &cls in UNIVERSAL_PRELUDE_CLASS_NAMES {
        let key = FlanStringAtom::from(cls);
        if used_set.contains(&key) && !declared.contains(&key) {
            bindings.push(CoreImportBinding {
                key: key.clone(),
                name: key,
            });
        }
    }
    if bindings.is_empty() {
        Vec::new()
    } else {
        vec![CoreImport {
            source: FlanStringAtom::from(UNIVERSAL_PRELUDE_SOURCE),
            namespace: None,
            bindings,
            span: None,
        }]
    }
}

/// Returns whether `scheme` is one of a program's own modules, a source of which
/// always has a path: `project`, `module`, or `this`.
pub fn is_module_scheme(scheme: &str) -> bool {
    matches!(scheme, "project" | "module" | "this")
}

/// Returns whether `s` is an import source, `<scheme>:<path>`: the scheme an
/// identifier, and the path identifiers joined by `.`, or empty, but for the
/// schemes which need one (see [`is_module_scheme`]).
pub fn is_import_source(s: &str) -> bool {
    let Some((scheme, path)) = s.split_once(':') else {
        return false;
    };
    is_identifier(scheme)
        && if path.is_empty() {
            !is_module_scheme(scheme)
        } else {
            path.split('.').all(is_identifier)
        }
}

/// One step in a path from an AST root to a node or field.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PathStep {
    /// A static AST field name (e.g., `"body"`, `"statements"`).
    Static(&'static str),
    /// A dynamic field key (e.g., an unexpected record key).
    Field(FlanStringAtom),
    /// A 0-based array element index.
    Index(usize),
}

/// Formats an AST path as cited in `FlanAstError` messages (`FlanAstErrors.pathText`):
/// `"the root"` when empty, `` `<step>...` `` otherwise, or `"(somewhere)"` when `None`.
pub fn format_ast_path(steps: Option<&[PathStep]>) -> String {
    let Some(steps) = steps else {
        return "(somewhere)".to_string();
    };
    if steps.is_empty() {
        return "the root".to_string();
    }
    let mut text = String::new();
    for step in steps {
        match step {
            PathStep::Index(i) => {
                text.push('[');
                text.push_str(&i.to_string());
                text.push(']');
            }
            PathStep::Static(s) => {
                if !text.is_empty() {
                    text.push('.');
                }
                text.push_str(s);
            }
            PathStep::Field(f) => {
                if !text.is_empty() {
                    text.push('.');
                }
                text.push_str(&content_of_string(f));
            }
        }
    }
    format!("`{text}`")
}

/// Error produced when reading or validating a Flan AST from FVAL1 data
/// (`FlanAstError`).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AstError {
    /// Complete diagnostic message beginning with `At ...: `.
    pub message: String,
}

impl AstError {
    /// Builds an [`AstError`] with `At <path>: <detail>`.
    pub fn at_path(steps: Option<&[PathStep]>, detail: impl fmt::Display) -> Self {
        Self {
            message: format!("At {}: {detail}", format_ast_path(steps)),
        }
    }

    /// Builds an [`AstError`] from a preformatted path text and detail.
    pub fn with_path_text(path_text: &str, detail: impl fmt::Display) -> Self {
        Self {
            message: format!("At {path_text}: {detail}"),
        }
    }
}

impl fmt::Display for AstError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for AstError {}

// ---------------------------------------------------------------------------
// Error message helpers matching `FlanAstErrors.js` verbatim
// ---------------------------------------------------------------------------

fn a_type(type_name: &str) -> String {
    let article = if matches!(
        type_name.as_bytes().first().copied(),
        Some(b'A' | b'E' | b'I' | b'O' | b'U')
    ) {
        "an"
    } else {
        "a"
    };
    format!("{article} `{type_name}`")
}

fn err_field_form(path: Option<&[PathStep]>, expected: &str, got: &str) -> AstError {
    AstError::at_path(path, format!("Expected {expected}; got {got}."))
}

fn err_missing_field(path: Option<&[PathStep]>, type_name: &str, field: &str) -> AstError {
    AstError::at_path(
        path,
        format!("Missing field `{field}` of {}.", a_type(type_name)),
    )
}

fn err_unexpected_field(
    path: Option<&[PathStep]>,
    type_name: &str,
    field: &FlanStringAtom,
) -> AstError {
    let where_str = if type_name == "span" {
        "a span".to_string()
    } else {
        a_type(type_name)
    };
    AstError::at_path(
        path,
        format!(
            "Unexpected field `{}` in {where_str}.",
            content_of_string(field)
        ),
    )
}

fn err_not_a_node(path: Option<&[PathStep]>, got: &str) -> AstError {
    AstError::at_path(path, format!("Expected a Flan AST node; got {got}."))
}

fn err_unknown_type(path: Option<&[PathStep]>, tag: &FlanStringAtom) -> AstError {
    AstError::at_path(
        path,
        format!("Unknown Flan AST type `{}`.", content_of_string(tag)),
    )
}

/// Makes the error for a node of a type which may not stand where it is (JS
/// `FlanAstErrors.wrongKind`).
pub fn err_wrong_kind(path: Option<&[PathStep]>, expected: &str, type_name: &str) -> AstError {
    AstError::at_path(
        path,
        format!("Expected {expected}; got {}.", a_type(type_name)),
    )
}

fn err_payload_form(
    path: Option<&[PathStep]>,
    type_name: &str,
    expected: &str,
    got: &str,
) -> AstError {
    AstError::at_path(
        path,
        format!(
            "Expected the payload of {} to be {expected}; got {got}.",
            a_type(type_name)
        ),
    )
}

fn err_declared_twice(path: Option<&[PathStep]>, name: &FlanStringAtom) -> AstError {
    AstError::at_path(
        path,
        format!("Cannot declare `{}` twice.", reference_text_of(name)),
    )
}

// ---------------------------------------------------------------------------
// Public entry points (structural read; whole-tree checks live in `flan-parse`)
// ---------------------------------------------------------------------------

/// Structurally reads any canonical Flan AST node from `value` without
/// running the 5 whole-tree static checks (`LoopBreaks`, `IgnoredResults`,
/// `ClassChecks`, `OwnDeclarationUses`, `UnusedBindings`).
///
/// Use `flan_parse::node_from_value` for the full `FlanAst.fromValue` check.
pub fn read_node_structure(value: &Value) -> Result<CoreNode, AstError> {
    read_with_want(value, Want::Any, true, None)
}

/// Structurally reads a canonical Flan AST expression from `value` without
/// running the 5 whole-tree static checks.
///
/// Use `flan_parse::expr_from_value` for the full `FlanAst.expressionFromValue`
/// check.
pub fn read_expr_structure(value: &Value) -> Result<CoreExpr, AstError> {
    match read_with_want(value, Want::Expression, true, None)? {
        CoreNode::Expr(e) => Ok(e),
        _ => unreachable!("Want::Expression yields CoreNode::Expr"),
    }
}

/// Structurally reads a canonical Flan AST [`CoreProgram`] from `value`
/// without running the 5 whole-tree static checks.
///
/// Use `flan_parse::program_from_value` for the full
/// `FlanAst.programFromValue` check.
pub fn read_program_structure(value: &Value) -> Result<CoreProgram, AstError> {
    program_with_want(value, true, None)
}

/// Structurally reads a canonical Flan AST [`CoreProgram`], as
/// [`read_program_structure`] does, from a copy of a value which has these stand-ins
/// for the objects in it.
pub fn read_program_structure_with_stand_ins(
    value: &Value,
    stand_ins: &StandIns,
) -> Result<CoreProgram, AstError> {
    program_with_want(value, true, Some(stand_ins))
}

/// Reads and validates the structure of a `core.flan.ast.Program@1` AST, as
/// [`read_program_structure`] does, leaving out the `path` of every span.
pub fn read_program_structure_without_paths(value: &Value) -> Result<CoreProgram, AstError> {
    program_with_want(value, false, None)
}

fn program_with_want(
    value: &Value,
    keeps_span_paths: bool,
    stand_ins: Option<&StandIns>,
) -> Result<CoreProgram, AstError> {
    match read_with_want(value, Want::Program, keeps_span_paths, stand_ins)? {
        CoreNode::Program(p) => Ok(*p),
        _ => unreachable!("Want::Program yields CoreNode::Program"),
    }
}

fn read_with_want(
    value: &Value,
    want: Want,
    keeps_span_paths: bool,
    stand_ins: Option<&StandIns>,
) -> Result<CoreNode, AstError> {
    match Reader::new(false, keeps_span_paths, stand_ins).read_root(value, want) {
        Ok(node) => Ok(node),
        Err(_) => {
            let err = Reader::new(true, keeps_span_paths, stand_ins)
                .read_root(value, want)
                .expect_err("second pass reproduces first-pass error");
            Err(err)
        }
    }
}

// ---------------------------------------------------------------------------
// Record lookup helpers (no allocation for ASCII static keys)
// ---------------------------------------------------------------------------

fn rec_get<'a>(rec: &'a FabricRecord, key: &str) -> Option<&'a Value> {
    rec.get(&FlanStringAtom::from(key))
}

fn parse_ast_tag(tag: &str) -> Option<(&str, &str)> {
    // Matches JS `/^core[.]flan[.]ast[.]([^.@]*)@(.*)$/`.
    let rest = tag.strip_prefix("core.flan.ast.")?;
    let at_pos = rest.find('@')?;
    let type_name = &rest[..at_pos];
    let version = &rest[at_pos + 1..];
    if type_name.contains('.') {
        return None;
    }
    if version
        .chars()
        .any(|c| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}'))
    {
        return None;
    }
    Some((type_name, version))
}

// ---------------------------------------------------------------------------
// Iterative state machine
// ---------------------------------------------------------------------------

/// A part of a literal's value: a value, or what a message holds its arguments in.
enum LiteralPart<'a> {
    Value(&'a Value),
    Args(&'a FabricArray),
    Keywords(&'a FabricRecord),
}

/// The parts of a part of a literal's value, each with the step to it.
type LiteralParts<'a> = Box<dyn Iterator<Item = (PathStep, LiteralPart<'a>)> + 'a>;

impl<'a> LiteralPart<'a> {
    fn parts(self) -> LiteralParts<'a> {
        let of_array = |array: &'a FabricArray| -> LiteralParts<'a> {
            let elements = array.elements();
            Box::new(elements.map(|(i, value)| (PathStep::Index(i), Self::Value(value))))
        };
        let of_record = |record: &'a FabricRecord| -> LiteralParts<'a> {
            let entries = record.iter();
            Box::new(entries.map(|(k, value)| (PathStep::Field(k.clone()), Self::Value(value))))
        };
        match self {
            Self::Args(array) | Self::Value(Value::Array(array)) => of_array(array),
            Self::Keywords(record) | Self::Value(Value::Record(record)) => of_record(record),
            Self::Value(Value::Pickle(pickle)) => Box::new(iter::once((
                PathStep::Static("payload"),
                Self::Value(pickle.payload()),
            ))),
            Self::Value(Value::Message(message)) => Box::new(
                [
                    (PathStep::Static("args"), Self::Args(message.args())),
                    (
                        PathStep::Static("keywords"),
                        Self::Keywords(message.keywords()),
                    ),
                ]
                .into_iter(),
            ),
            Self::Value(_) => Box::new(iter::empty()),
        }
    }
}

struct Reader<'s> {
    track_paths: bool,
    /// Whether to keep the `path` of a span.
    keeps_span_paths: bool,
    /// What stands for the objects in the value, if it has any.
    stand_ins: Option<&'s StandIns>,
    path: Vec<PathStep>,
}

enum NextAction<'a> {
    /// Descend into a child AST node value with `want`.
    ReadNode {
        value: &'a Value,
        want: Want,
        /// Number of path steps pushed for this child (popped on return).
        pushed_steps: usize,
    },
    /// Completed a `CoreNode` for the current frame.
    Finished(CoreNode),
}

/// Continuation frame for an in-progress AST node on the explicit stack.
enum Frame<'a> {
    /// Wrapper frame that pops `pushed_steps` from `path` after a child finishes
    /// and delivers the child to the underlying node frame.
    Node {
        pushed_steps: usize,
        state: NodeState<'a>,
    },
}

enum NodeState<'a> {
    Arg {
        rec: &'a FabricRecord,
        span: Option<Span>,
        kind: CoreArgKind,
        name: Option<FlanStringAtom>,
    },
    Block {
        rec: &'a FabricRecord,
        span: Option<Span>,
        breaker_name: Option<FlanStringAtom>,
        phase: BlockPhase<'a>,
        vars: Vec<CoreVarDef>,
        funcs: Vec<CoreBlockDef>,
        statements: Vec<CoreBlockStmt>,
        result: Option<Box<CoreExpr>>,
    },
    Call {
        rec: &'a FabricRecord,
        span: Option<Span>,
        target: Option<CoreExpr>,
    },
    ClassVar {
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: FlanStringAtom,
    },
    Class {
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: Option<FlanStringAtom>,
        phase: ClassPhase<'a>,
        instance_vars: Vec<CoreClassVar>,
        instance_constructor: Option<Box<CoreFunction>>,
        instance_methods: Vec<CoreFunction>,
        instance_funcs: Vec<CoreFunction>,
        static_vars: Vec<CoreClassVar>,
        static_constructor: Option<Box<CoreFunction>>,
        static_methods: Vec<CoreFunction>,
        static_funcs: Vec<CoreFunction>,
        final_method_names: Vec<FlanStringAtom>,
        static_final_method_names: Vec<FlanStringAtom>,
        is_final: bool,
        doc: Option<FlanStringAtom>,
        names: HashSet<FlanStringAtom>,
    },
    Function {
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: Option<FlanStringAtom>,
        phase: FunctionPhase<'a>,
        args: Vec<CoreArg>,
        result_guard: Option<CoreResultGuard>,
    },
    GuardCheck {
        rec: &'a FabricRecord,
        span: Option<Span>,
        expr: Option<CoreExpr>,
    },
    If {
        rec: &'a FabricRecord,
        span: Option<Span>,
        test: Option<CoreExpr>,
        then_branch: Option<CoreExpr>,
    },
    IsVoid {
        span: Option<Span>,
    },
    Loop {
        span: Option<Span>,
    },
    Message {
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: FlanStringAtom,
        phase: MessagePhase<'a>,
        args: Vec<CoreExpr>,
        keywords: Vec<(FlanStringAtom, CoreExpr)>,
        seen_keys: HashSet<FlanStringAtom>,
    },
    OptionalGuard {
        span: Option<Span>,
    },
    Program {
        rec: &'a FabricRecord,
        span: Option<Span>,
        phase: ProgramPhase<'a>,
        imports: Vec<CoreImport>,
        module_exports: Vec<CoreModuleExport>,
        declared_names: HashSet<FlanStringAtom>,
    },
    StaticRef {
        rec: &'a FabricRecord,
        span: Option<Span>,
    },
    SuperConstruct {
        rec: &'a FabricRecord,
        span: Option<Span>,
        args: Option<CoreExpr>,
    },
    Throw {
        rec: &'a FabricRecord,
        span: Option<Span>,
        problem: Option<CoreExpr>,
    },
    Try {
        rec: &'a FabricRecord,
        span: Option<Span>,
        phase: TryPhase,
        body: Option<CoreExpr>,
        catch_arg: Option<CoreArg>,
        handler: Option<CoreExpr>,
        finally_expr: Option<CoreExpr>,
    },
    VarDef {
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: FlanStringAtom,
        phase: VarDefPhase,
        guard: Option<CoreVarRef>,
    },
    VarSet {
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: FlanStringAtom,
    },
    VoidWrangler {
        span: Option<Span>,
        arr: &'a FabricArray,
        next_idx: usize,
        operands: Vec<CoreExpr>,
    },
}

enum BlockPhase<'a> {
    Vars {
        arr: &'a FabricArray,
        next_idx: usize,
    },
    Funcs {
        arr: &'a FabricArray,
        next_idx: usize,
    },
    Statements {
        arr: &'a FabricArray,
        next_idx: usize,
    },
    Result,
}

enum ClassPhase<'a> {
    InstanceVars {
        arr: &'a FabricArray,
        next_idx: usize,
    },
    InstanceConstructor,
    InstanceMethods {
        arr: &'a FabricArray,
        next_idx: usize,
    },
    InstanceFuncs {
        arr: &'a FabricArray,
        next_idx: usize,
    },
    StaticVars {
        arr: &'a FabricArray,
        next_idx: usize,
    },
    StaticConstructor,
    StaticMethods {
        arr: &'a FabricArray,
        next_idx: usize,
    },
    StaticFuncs {
        arr: &'a FabricArray,
        next_idx: usize,
    },
    Superclass,
}

enum FunctionPhase<'a> {
    Args {
        arr: &'a FabricArray,
        next_idx: usize,
    },
    ResultGuard,
    Expr,
}

enum MessagePhase<'a> {
    Args {
        arr: &'a FabricArray,
        next_idx: usize,
    },
    Keywords {
        arr: &'a FabricArray,
        next_pair_idx: usize,
        pending_key: FlanStringAtom,
    },
}

enum ProgramPhase<'a> {
    Imports {
        arr: &'a FabricArray,
        next_idx: usize,
    },
    ModuleExports {
        arr: &'a FabricArray,
        next_idx: usize,
    },
    Body,
}

enum TryPhase {
    Body,
    CatchArg,
    Handler,
    Finally,
}

enum VarDefPhase {
    Guard,
    Expr,
}

impl<'s> Reader<'s> {
    fn new(track_paths: bool, keeps_span_paths: bool, stand_ins: Option<&'s StandIns>) -> Self {
        Self {
            keeps_span_paths,
            track_paths,
            stand_ins,
            path: Vec::new(),
        }
    }

    /// Describes a value for a message (JS `AstReader.#got`).
    fn got_value(&self, value: &Value) -> String {
        match value {
            Value::Boolean(b) => format!("`{b}`"),
            _ => format!(
                "a value of class `{}`",
                class_text_of(value, self.stand_ins)
            ),
        }
    }

    /// Checks that no object is in a literal's value, at any depth (JS
    /// `AstReader.#checkLiteralValue`). None can be if the reader has no stand-ins.
    fn check_literal_value(&mut self, value: &Value) -> Result<(), AstError> {
        let Some(stand_ins) = self.stand_ins else {
            return Ok(());
        };
        self.push_static("value");
        let mut stack = Vec::new();
        let mut next = LiteralPart::Value(value);
        loop {
            if let LiteralPart::Value(value) = next
                && stand_ins.class_name_of(value).is_some()
            {
                return Err(AstError::at_path(
                    self.cur_path(),
                    format!("A `Literal` cannot hold {}.", self.got_value(value)),
                ));
            }
            stack.push(next.parts());
            next = loop {
                let Some(parts) = stack.last_mut() else {
                    return Ok(());
                };
                if let Some((step, part)) = parts.next() {
                    if self.track_paths {
                        self.path.push(step);
                    }
                    break part;
                }
                stack.pop();
                self.pop_steps(1);
            };
        }
    }

    fn cur_path(&self) -> Option<&[PathStep]> {
        if self.track_paths {
            Some(&self.path)
        } else {
            None
        }
    }

    fn push_static(&mut self, field: &'static str) {
        if self.track_paths {
            self.path.push(PathStep::Static(field));
        }
    }

    fn push_field(&mut self, field: FlanStringAtom) {
        if self.track_paths {
            self.path.push(PathStep::Field(field));
        }
    }

    fn push_index(&mut self, idx: usize) {
        if self.track_paths {
            self.path.push(PathStep::Index(idx));
        }
    }

    fn pop_steps(&mut self, n: usize) {
        if self.track_paths {
            let new_len = self.path.len().saturating_sub(n);
            self.path.truncate(new_len);
        }
    }

    fn read_root<'a>(
        &mut self,
        root_value: &'a Value,
        root_want: Want,
    ) -> Result<CoreNode, AstError> {
        let mut stack: Vec<Frame<'a>> = Vec::new();
        let mut current = Some((root_value, root_want));

        loop {
            let mut action = if let Some((val, want)) = current.take() {
                self.begin_node(val, want, &mut stack)?
            } else {
                unreachable!("loop always sets current or returns")
            };

            loop {
                match action {
                    NextAction::ReadNode {
                        value,
                        want,
                        pushed_steps,
                    } => {
                        // Record `pushed_steps` on the top frame so we pop them
                        // when this child finishes.
                        if let Some(Frame::Node {
                            pushed_steps: ps, ..
                        }) = stack.last_mut()
                        {
                            *ps = pushed_steps;
                        }
                        current = Some((value, want));
                        break;
                    }
                    NextAction::Finished(node) => {
                        let Some(Frame::Node {
                            pushed_steps,
                            state,
                        }) = stack.pop()
                        else {
                            return Ok(node);
                        };
                        self.pop_steps(pushed_steps);
                        action = self.resume_frame(state, node, &mut stack)?;
                    }
                }
            }
        }
    }

    // -----------------------------------------------------------------------
    // Scalar / array field readers
    // -----------------------------------------------------------------------

    fn read_symbol_at_cur(&self, value: &Value) -> Result<FlanStringAtom, AstError> {
        match value {
            Value::Symbol(s) => Ok(s.as_atom().clone()),
            _ => Err(err_field_form(
                self.cur_path(),
                "a `symbol`",
                &self.got_value(value),
            )),
        }
    }

    fn read_symbol_field(
        &mut self,
        rec: &FabricRecord,
        field: &'static str,
    ) -> Result<FlanStringAtom, AstError> {
        let v = rec_get(rec, field).expect("checked field present");
        self.push_static(field);
        let res = self.read_symbol_at_cur(v);
        self.pop_steps(1);
        res
    }

    fn read_opt_symbol_field(
        &mut self,
        rec: &FabricRecord,
        field: &'static str,
    ) -> Result<Option<FlanStringAtom>, AstError> {
        match rec_get(rec, field) {
            None => Ok(None),
            Some(v) => {
                self.push_static(field);
                let res = self.read_symbol_at_cur(v);
                self.pop_steps(1);
                res.map(Some)
            }
        }
    }

    fn read_string_field(
        &mut self,
        rec: &FabricRecord,
        field: &'static str,
    ) -> Result<FlanStringAtom, AstError> {
        let v = rec_get(rec, field).expect("checked field present");
        self.push_static(field);
        let res = match v {
            Value::String(s) => Ok(s.to_atom()),
            _ => Err(err_field_form(
                self.cur_path(),
                "a `string`",
                &self.got_value(v),
            )),
        };
        self.pop_steps(1);
        res
    }

    fn read_opt_string_field(
        &mut self,
        rec: &FabricRecord,
        field: &'static str,
    ) -> Result<Option<FlanStringAtom>, AstError> {
        match rec_get(rec, field) {
            None => Ok(None),
            Some(_) => self.read_string_field(rec, field).map(Some),
        }
    }

    fn read_flag_field(
        &mut self,
        rec: &FabricRecord,
        field: &'static str,
    ) -> Result<bool, AstError> {
        let Some(v) = rec_get(rec, field) else {
            return Ok(false);
        };
        self.push_static(field);
        let res = match v {
            Value::Boolean(true) => Ok(true),
            _ => Err(err_field_form(
                self.cur_path(),
                "`true` (or no such field)",
                &self.got_value(v),
            )),
        };
        self.pop_steps(1);
        res
    }

    fn read_unused_flag(&mut self, rec: &FabricRecord, has_name: bool) -> Result<bool, AstError> {
        if !self.read_flag_field(rec, "unused")? {
            return Ok(false);
        }
        if !has_name {
            let v = rec_get(rec, "unused").expect("present");
            self.push_static("unused");
            let err = err_field_form(
                self.cur_path(),
                "no such field (only a name is marked unused)",
                &self.got_value(v),
            );
            self.pop_steps(1);
            return Err(err);
        }
        Ok(true)
    }

    /// Validates an `Array` value has no holes and (if `non_empty`) is non-empty,
    /// assuming the caller has already pushed `field` onto `self.path` (or not).
    fn check_array_at_cur<'a>(
        &mut self,
        value: &'a Value,
        expected: &str,
        non_empty: bool,
    ) -> Result<&'a FabricArray, AstError> {
        let Value::Array(arr) = value else {
            return Err(err_field_form(
                self.cur_path(),
                expected,
                &self.got_value(value),
            ));
        };
        if let Some(hole_idx) = arr.first_hole() {
            self.push_index(hole_idx);
            let err = err_field_form(self.cur_path(), "an element (no hole)", "a hole");
            self.pop_steps(1);
            return Err(err);
        }
        if non_empty && arr.is_empty() {
            return Err(err_field_form(
                self.cur_path(),
                expected,
                "an empty `array`",
            ));
        }
        Ok(arr)
    }

    fn read_span(&mut self, rec: &FabricRecord) -> Result<Option<Span>, AstError> {
        let Some(value) = rec_get(rec, "span") else {
            return Ok(None);
        };
        self.push_static("span");
        let Value::Record(srec) = value else {
            let err = err_field_form(
                self.cur_path(),
                "a span record `{ path?, start?, length? }`",
                &self.got_value(value),
            );
            self.pop_steps(1);
            return Err(err);
        };

        let mut span = Span::default();
        let zero = FabricInt::from(0u64);
        let max_safe = FabricInt::from(MAX_SAFE_SPAN_INT);

        for (field, v) in srec.iter() {
            match field.as_ascii() {
                Some("path") => {
                    self.push_static("path");
                    match v {
                        Value::String(s) => {
                            span.path = self
                                .keeps_span_paths
                                .then(|| s.to_string_lossy().into_owned());
                        }
                        _ => {
                            let err =
                                err_field_form(self.cur_path(), "a `string`", &self.got_value(v));
                            self.pop_steps(2);
                            return Err(err);
                        }
                    }
                    self.pop_steps(1);
                }
                Some(f @ ("start" | "length")) => {
                    let static_f: &'static str = if f == "start" { "start" } else { "length" };
                    self.push_static(static_f);
                    let Value::Int(n) = v else {
                        let err = err_field_form(
                            self.cur_path(),
                            "a non-negative `int`",
                            &self.got_value(v),
                        );
                        self.pop_steps(2);
                        return Err(err);
                    };
                    if n < &zero {
                        let err = err_field_form(
                            self.cur_path(),
                            "a non-negative `int`",
                            &self.got_value(v),
                        );
                        self.pop_steps(2);
                        return Err(err);
                    }
                    if n > &max_safe {
                        let err = AstError::at_path(
                            self.cur_path(),
                            format!("`{f}` too large: more than {MAX_SAFE_SPAN_INT}."),
                        );
                        self.pop_steps(2);
                        return Err(err);
                    }
                    let count =
                        u64::try_from(n.as_bigint()).expect("0..=MAX_SAFE_SPAN_INT") as usize;
                    if f == "start" {
                        span.start = Some(count);
                    } else {
                        span.length = Some(count);
                    }
                    self.pop_steps(1);
                }
                _ => {
                    // Reported at `span`'s path, not `span.<field>`.
                    let err = err_unexpected_field(self.cur_path(), "span", field);
                    self.pop_steps(1);
                    return Err(err);
                }
            }
        }

        self.pop_steps(1);
        Ok(normalize_span(Some(span)))
    }

    fn read_import_bindings(&mut self, value: &Value) -> Result<Vec<CoreImportBinding>, AstError> {
        let expected = "a non-empty `array` of binding records";
        self.push_static("bindings");
        let arr = match self.check_array_at_cur(value, expected, true) {
            Ok(a) => a,
            Err(e) => {
                self.pop_steps(1);
                return Err(e);
            }
        };

        let mut result = Vec::with_capacity(arr.len());
        let mut names = HashSet::new();

        for i in 0..arr.len() {
            let elem = arr.get(i).expect("no holes");
            self.push_index(i);
            let Value::Record(erec) = elem else {
                let err = err_field_form(
                    self.cur_path(),
                    "a binding record `{ key, name }`",
                    &self.got_value(elem),
                );
                self.pop_steps(2);
                return Err(err);
            };
            for (field, fv) in erec.iter() {
                if field.as_ascii() != Some("key") && field.as_ascii() != Some("name") {
                    self.push_field(field.clone());
                    let err = err_field_form(
                        self.cur_path(),
                        "no such field (a binding has `key` and `name`)",
                        &self.got_value(fv),
                    );
                    self.pop_steps(3);
                    return Err(err);
                }
            }
            let Some(key_v) = rec_get(erec, "key") else {
                let err = err_missing_field(self.cur_path(), "binding", "key");
                self.pop_steps(2);
                return Err(err);
            };
            self.push_static("key");
            let key = match self.read_symbol_at_cur(key_v) {
                Ok(s) => s,
                Err(e) => {
                    self.pop_steps(3);
                    return Err(e);
                }
            };
            self.pop_steps(1);

            let Some(name_v) = rec_get(erec, "name") else {
                let err = err_missing_field(self.cur_path(), "binding", "name");
                self.pop_steps(2);
                return Err(err);
            };
            self.push_static("name");
            let name = match self.read_symbol_at_cur(name_v) {
                Ok(s) => s,
                Err(e) => {
                    self.pop_steps(3);
                    return Err(e);
                }
            };
            self.pop_steps(1);

            if !names.insert(name.clone()) {
                let err = err_declared_twice(self.cur_path(), &name);
                self.pop_steps(2);
                return Err(err);
            }
            result.push(CoreImportBinding { key, name });
            self.pop_steps(1);
        }

        self.pop_steps(1);
        Ok(result)
    }

    fn read_final_method_names(
        &mut self,
        rec: &FabricRecord,
        field: &'static str,
        methods: &[CoreFunction],
    ) -> Result<Vec<FlanStringAtom>, AstError> {
        let Some(value) = rec_get(rec, field) else {
            return Ok(Vec::new());
        };
        let method_names: HashSet<&FlanStringAtom> =
            methods.iter().filter_map(|m| m.name.as_ref()).collect();
        let what = "a non-empty `array` of `symbol`s, each the name of one of the class's methods of that side, no name twice (or no such field)";

        self.push_static(field);
        let arr = match self.check_array_at_cur(value, what, true) {
            Ok(a) => a,
            Err(e) => {
                self.pop_steps(1);
                return Err(e);
            }
        };

        let mut names = Vec::with_capacity(arr.len());
        let mut seen = HashSet::new();
        for i in 0..arr.len() {
            let item = arr.get(i).expect("no holes");
            let ok = match item {
                Value::Symbol(s) => {
                    let sw = s.as_atom();
                    method_names.contains(sw) && seen.insert(sw.clone())
                }
                _ => false,
            };
            if !ok {
                self.push_index(i);
                let err = err_field_form(self.cur_path(), what, &self.got_value(item));
                self.pop_steps(2);
                return Err(err);
            }
            if let Value::Symbol(s) = item {
                names.push(s.as_atom().clone());
            }
        }

        self.pop_steps(1);
        Ok(names)
    }

    fn read_project(&mut self, rec: &FabricRecord) -> Result<Option<Project>, AstError> {
        let Some(value) = rec_get(rec, "project") else {
            return Ok(None);
        };
        self.push_static("project");
        let result = match value {
            Value::Record(record) => Project::from_record(record, self.stand_ins)
                .map(Some)
                .map_err(|message| AstError::at_path(self.cur_path(), message)),
            _ => Err(err_field_form(
                self.cur_path(),
                "a `record`",
                &self.got_value(value),
            )),
        };
        self.pop_steps(1);
        result
    }

    fn read_program_exports(
        &mut self,
        rec: &FabricRecord,
        body: &CoreExpr,
    ) -> Result<Vec<FlanStringAtom>, AstError> {
        let Some(value) = rec_get(rec, "exports") else {
            return Ok(Vec::new());
        };
        let expected = "a non-empty `array` of `symbol`s (or no such field)";
        self.push_static("exports");
        let arr = match self.check_array_at_cur(value, expected, false) {
            Ok(a) => a,
            Err(e) => {
                self.pop_steps(1);
                return Err(e);
            }
        };
        if arr.is_empty() {
            // Note: JS `#exports` uses `AstReader.#got(value)` here, not `"an empty `array`"`.
            let err = err_field_form(self.cur_path(), expected, &self.got_value(value));
            self.pop_steps(1);
            return Err(err);
        }

        let mut names = Vec::with_capacity(arr.len());
        for i in 0..arr.len() {
            let elem = arr.get(i).expect("no holes");
            self.push_index(i);
            let sym = match self.read_symbol_at_cur(elem) {
                Ok(s) => s,
                Err(e) => {
                    self.pop_steps(2);
                    return Err(e);
                }
            };
            names.push(sym);
            self.pop_steps(1);
        }

        if let Some((idx, name, problem)) = export_problem_of_core(body, &names) {
            self.push_index(idx);
            let err = AstError::at_path(
                self.cur_path(),
                format!(
                    "Cannot export `{}`: it {problem}.",
                    reference_text_of(&name)
                ),
            );
            self.pop_steps(2);
            return Err(err);
        }
        self.pop_steps(1);

        if has_top_result(body) {
            return Err(AstError::at_path(
                self.cur_path(),
                "A `Program` with `exports` has no result at its top level.",
            ));
        }

        Ok(names)
    }

    // -----------------------------------------------------------------------
    // Begin reading a node (tag, want, payload, fields, span, first child)
    // -----------------------------------------------------------------------

    fn check_want(
        &self,
        want: Want,
        spec: &'static NodeSpec,
        pickle: &FabricPickle,
    ) -> Result<(), AstError> {
        let kind = spec.kind;
        let type_name = spec.name;
        match want {
            Want::Any => Ok(()),
            Want::Expression => {
                if !spec.is_expression {
                    return Err(err_wrong_kind(self.cur_path(), "an expression", type_name));
                }
                Ok(())
            }
            Want::Statement => {
                if !spec.is_statement {
                    return Err(err_wrong_kind(
                        self.cur_path(),
                        "an expression or a `VarSet`",
                        type_name,
                    ));
                }
                Ok(())
            }
            Want::VarDef => {
                if kind != NodeKind::VarDef {
                    return Err(err_wrong_kind(self.cur_path(), "a `VarDef`", type_name));
                }
                Ok(())
            }
            Want::VarRef => {
                if kind != NodeKind::VarRef {
                    return Err(err_wrong_kind(self.cur_path(), "a `VarRef`", type_name));
                }
                Ok(())
            }
            Want::ResultGuard => {
                if !matches!(
                    kind,
                    NodeKind::VarRef | NodeKind::OptionalGuard | NodeKind::VoidGuard
                ) {
                    return Err(err_wrong_kind(
                        self.cur_path(),
                        "a `VarRef`, an `OptionalGuard`, or a `VoidGuard`",
                        type_name,
                    ));
                }
                Ok(())
            }
            Want::CheckGuard => {
                if !matches!(kind, NodeKind::VarRef | NodeKind::OptionalGuard) {
                    return Err(err_wrong_kind(
                        self.cur_path(),
                        "a `VarRef` or an `OptionalGuard`",
                        type_name,
                    ));
                }
                Ok(())
            }
            Want::Arg => {
                if kind != NodeKind::Arg {
                    return Err(err_wrong_kind(self.cur_path(), "an `Arg`", type_name));
                }
                Ok(())
            }
            Want::ClassVar => {
                if kind != NodeKind::ClassVar {
                    return Err(err_wrong_kind(self.cur_path(), "a `ClassVar`", type_name));
                }
                Ok(())
            }
            Want::Import => {
                if kind != NodeKind::Import {
                    return Err(err_wrong_kind(self.cur_path(), "an `Import`", type_name));
                }
                Ok(())
            }
            Want::ModuleExport => {
                if kind != NodeKind::ModuleExport {
                    return Err(err_wrong_kind(
                        self.cur_path(),
                        "a `ModuleExport`",
                        type_name,
                    ));
                }
                Ok(())
            }
            Want::Program => {
                if kind != NodeKind::Program {
                    return Err(err_wrong_kind(self.cur_path(), "a `Program`", type_name));
                }
                Ok(())
            }
            Want::UnnamedFunction => {
                if kind != NodeKind::Function {
                    return Err(err_wrong_kind(self.cur_path(), "a `Function`", type_name));
                }
                if let Value::Record(rec) = pickle.payload()
                    && let Some(name_v) = rec_get(rec, "name")
                {
                    // Exact JS formatting: `${FlanAstErrors.pathText(path)}.name`
                    let path_text = format!("{}.name", format_ast_path(self.cur_path()));
                    return Err(AstError::with_path_text(
                        &path_text,
                        format!(
                            "Expected no `name` (a constructor has none); got {}.",
                            self.got_value(name_v)
                        ),
                    ));
                }
                Ok(())
            }
            Want::Definition => {
                if kind == NodeKind::Class {
                    if let Value::Record(rec) = pickle.payload()
                        && rec_get(rec, "name").is_none()
                    {
                        return Err(AstError::at_path(
                            self.cur_path(),
                            "Expected a `Class` with a `name`; got one without.",
                        ));
                    }
                    return Ok(());
                }
                self.check_want(Want::NamedFunction, spec, pickle)
            }
            Want::NamedFunction => {
                if kind != NodeKind::Function {
                    return Err(err_wrong_kind(
                        self.cur_path(),
                        "a `Function` with a `name`",
                        type_name,
                    ));
                }
                if let Value::Record(rec) = pickle.payload()
                    && rec_get(rec, "name").is_none()
                {
                    return Err(AstError::at_path(
                        self.cur_path(),
                        "Expected a `Function` with a `name`; got one without.",
                    ));
                }
                Ok(())
            }
        }
    }

    fn begin_node<'a>(
        &mut self,
        value: &'a Value,
        want: Want,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        let Value::Pickle(pickle) = value else {
            return Err(err_not_a_node(self.cur_path(), &self.got_value(value)));
        };

        let tag = pickle.tag();
        // A tag with an unpaired surrogate is that of no type, but may still be in the
        // AST's namespace.
        let tag_text = tag.to_string_lossy();
        let Some((type_name, version)) = parse_ast_tag(&tag_text) else {
            return Err(err_not_a_node(
                self.cur_path(),
                &format!("a pickle tagged `{}`", content_of_string(tag)),
            ));
        };

        let spec = if version == "1" {
            NodeSpec::by_name(type_name)
        } else {
            None
        };
        let Some(spec) = spec else {
            return Err(err_unknown_type(self.cur_path(), tag));
        };

        self.check_want(want, spec, pickle)?;

        let payload = pickle.payload();
        if spec.null_payload {
            if !matches!(payload, Value::Null) {
                return Err(err_payload_form(
                    self.cur_path(),
                    spec.name,
                    "`null`",
                    &self.got_value(payload),
                ));
            }
            return Ok(NextAction::Finished(CoreNode::Expr(CoreExpr::Intrinsics)));
        }

        let Value::Record(rec) = payload else {
            return Err(err_payload_form(
                self.cur_path(),
                spec.name,
                "a `record`",
                &self.got_value(payload),
            ));
        };

        // Check unexpected fields in record key order.
        for key in rec.keys() {
            if key.as_ascii() != Some("span")
                && !spec.fields.iter().any(|f| key.as_ascii() == Some(f.name))
            {
                return Err(err_unexpected_field(self.cur_path(), spec.name, key));
            }
        }

        // Check missing required fields in schema order.
        for f in spec.fields {
            if f.required && rec_get(rec, f.name).is_none() {
                return Err(err_missing_field(self.cur_path(), spec.name, f.name));
            }
        }

        let span = self.read_span(rec)?;

        match spec.kind {
            NodeKind::Intrinsics => unreachable!("handled above"),
            NodeKind::Super => Ok(NextAction::Finished(CoreNode::Expr(CoreExpr::Super(
                Box::new(CoreSuper { span }),
            )))),
            NodeKind::VoidGuard => Ok(NextAction::Finished(CoreNode::VoidGuard(Box::new(
                CoreVoidGuard { span },
            )))),
            NodeKind::Literal => {
                let val = rec_get(rec, "value").expect("required").clone();
                self.check_literal_value(&val)?;
                Ok(NextAction::Finished(CoreNode::Expr(CoreExpr::Literal(
                    Box::new(CoreLiteral { value: val, span }),
                ))))
            }
            NodeKind::VarRef => {
                let name = self.read_symbol_field(rec, "name")?;
                Ok(NextAction::Finished(CoreNode::Expr(CoreExpr::VarRef(
                    Box::new(CoreVarRef { name, span }),
                ))))
            }
            NodeKind::Import => {
                let source_val = rec_get(rec, "source").expect("required");
                let source = match source_val {
                    Value::String(s) => Ok(s.to_atom()),
                    _ => Err((
                        "a `string` source, `<scheme>:<path>`",
                        self.got_value(source_val),
                    )),
                };
                let source = match source.and_then(|s| {
                    if s.as_ascii().is_some_and(is_import_source) {
                        Ok(s)
                    } else {
                        Err((
                            "an import source, `<scheme>:<path>`",
                            format!("`{}`", content_of_string(&s)),
                        ))
                    }
                }) {
                    Ok(source) => source,
                    Err((expected, got)) => {
                        self.push_static("source");
                        let err = err_field_form(self.cur_path(), expected, &got);
                        self.pop_steps(1);
                        return Err(err);
                    }
                };
                let namespace = self.read_opt_symbol_field(rec, "namespace")?;
                let raw_bindings = rec_get(rec, "bindings");
                if namespace.is_none() && raw_bindings.is_none() {
                    return Err(err_missing_field(self.cur_path(), "Import", "bindings"));
                }
                let bindings = match raw_bindings {
                    None => Vec::new(),
                    Some(b) => self.read_import_bindings(b)?,
                };
                Ok(NextAction::Finished(CoreNode::Import(Box::new(
                    CoreImport {
                        source,
                        namespace,
                        bindings,
                        span,
                    },
                ))))
            }
            NodeKind::ModuleExport => {
                let name = self.read_opt_symbol_field(rec, "name")?.expect("required");
                if !name.as_ascii().is_some_and(is_identifier) {
                    self.push_static("name");
                    let err = err_field_form(
                        self.cur_path(),
                        "a module's name, an identifier",
                        &format!("`@{}`", name_text_of_atom(&name)),
                    );
                    self.pop_steps(1);
                    return Err(err);
                }
                Ok(NextAction::Finished(CoreNode::ModuleExport(Box::new(
                    CoreModuleExport { name, span },
                ))))
            }
            NodeKind::Arg => {
                let kind_val = rec_get(rec, "kind").expect("required");
                let kind = match kind_val {
                    Value::Symbol(s) => s.as_atom().as_ascii().and_then(CoreArgKind::parse),
                    _ => None,
                };
                let Some(kind) = kind else {
                    self.push_static("kind");
                    let err = err_field_form(
                        self.cur_path(),
                        "one of `@required`, `@opt`, `@rest`, `@keyword`, `@optKeyword`, and `@keywordRest`",
                        &self.got_value(kind_val),
                    );
                    self.pop_steps(1);
                    return Err(err);
                };
                let is_kw = matches!(kind, CoreArgKind::Keyword | CoreArgKind::OptKeyword);
                if is_kw && rec_get(rec, "key").is_none() {
                    return Err(err_missing_field(self.cur_path(), "Arg", "key"));
                }
                if !is_kw && let Some(kv) = rec_get(rec, "key") {
                    self.push_static("key");
                    let err = err_field_form(
                        self.cur_path(),
                        "no `key` (only a keyword argument has one)",
                        &self.got_value(kv),
                    );
                    self.pop_steps(1);
                    return Err(err);
                }
                let name = self.read_opt_symbol_field(rec, "name")?;
                if let Some(guard_val) = rec_get(rec, "guard") {
                    self.push_static("guard");
                    stack.push(Frame::Node {
                        pushed_steps: 1,
                        state: NodeState::Arg {
                            rec,
                            span,
                            kind,
                            name,
                        },
                    });
                    return Ok(NextAction::ReadNode {
                        value: guard_val,
                        want: Want::VarRef,
                        pushed_steps: 1,
                    });
                }
                self.finish_arg(rec, span, kind, name, None)
            }
            NodeKind::ClassVar => {
                let name = self.read_symbol_field(rec, "name")?;
                if let Some(guard_val) = rec_get(rec, "guard") {
                    self.push_static("guard");
                    stack.push(Frame::Node {
                        pushed_steps: 1,
                        state: NodeState::ClassVar { rec, span, name },
                    });
                    return Ok(NextAction::ReadNode {
                        value: guard_val,
                        want: Want::VarRef,
                        pushed_steps: 1,
                    });
                }
                self.finish_class_var(rec, span, name, None)
            }
            NodeKind::OptionalGuard => {
                let guard_val = rec_get(rec, "guard").expect("required");
                self.push_static("guard");
                stack.push(Frame::Node {
                    pushed_steps: 1,
                    state: NodeState::OptionalGuard { span },
                });
                Ok(NextAction::ReadNode {
                    value: guard_val,
                    want: Want::VarRef,
                    pushed_steps: 1,
                })
            }
            NodeKind::GuardCheck => {
                let expr_val = rec_get(rec, "expr").expect("required");
                self.push_static("expr");
                stack.push(Frame::Node {
                    pushed_steps: 1,
                    state: NodeState::GuardCheck {
                        rec,
                        span,
                        expr: None,
                    },
                });
                Ok(NextAction::ReadNode {
                    value: expr_val,
                    want: Want::Expression,
                    pushed_steps: 1,
                })
            }
            NodeKind::IsVoid => {
                let expr_val = rec_get(rec, "expr").expect("required");
                self.push_static("expr");
                stack.push(Frame::Node {
                    pushed_steps: 1,
                    state: NodeState::IsVoid { span },
                });
                Ok(NextAction::ReadNode {
                    value: expr_val,
                    want: Want::Expression,
                    pushed_steps: 1,
                })
            }
            NodeKind::Loop => {
                let expr_val = rec_get(rec, "expr").expect("required");
                self.push_static("expr");
                stack.push(Frame::Node {
                    pushed_steps: 1,
                    state: NodeState::Loop { span },
                });
                Ok(NextAction::ReadNode {
                    value: expr_val,
                    want: Want::Expression,
                    pushed_steps: 1,
                })
            }
            NodeKind::Call => {
                let target_val = rec_get(rec, "target").expect("required");
                self.push_static("target");
                stack.push(Frame::Node {
                    pushed_steps: 1,
                    state: NodeState::Call {
                        rec,
                        span,
                        target: None,
                    },
                });
                Ok(NextAction::ReadNode {
                    value: target_val,
                    want: Want::Expression,
                    pushed_steps: 1,
                })
            }
            NodeKind::StaticRef => {
                let target_val = rec_get(rec, "target").expect("required");
                self.push_static("target");
                stack.push(Frame::Node {
                    pushed_steps: 1,
                    state: NodeState::StaticRef { rec, span },
                });
                Ok(NextAction::ReadNode {
                    value: target_val,
                    want: Want::Expression,
                    pushed_steps: 1,
                })
            }
            NodeKind::If => {
                let test_val = rec_get(rec, "test").expect("required");
                self.push_static("test");
                stack.push(Frame::Node {
                    pushed_steps: 1,
                    state: NodeState::If {
                        rec,
                        span,
                        test: None,
                        then_branch: None,
                    },
                });
                Ok(NextAction::ReadNode {
                    value: test_val,
                    want: Want::Expression,
                    pushed_steps: 1,
                })
            }
            NodeKind::SuperConstruct => {
                let args_val = rec_get(rec, "args").expect("required");
                self.push_static("args");
                stack.push(Frame::Node {
                    pushed_steps: 1,
                    state: NodeState::SuperConstruct {
                        rec,
                        span,
                        args: None,
                    },
                });
                Ok(NextAction::ReadNode {
                    value: args_val,
                    want: Want::Expression,
                    pushed_steps: 1,
                })
            }
            NodeKind::Throw => {
                let prob_val = rec_get(rec, "problem").expect("required");
                self.push_static("problem");
                stack.push(Frame::Node {
                    pushed_steps: 1,
                    state: NodeState::Throw {
                        rec,
                        span,
                        problem: None,
                    },
                });
                Ok(NextAction::ReadNode {
                    value: prob_val,
                    want: Want::Expression,
                    pushed_steps: 1,
                })
            }
            NodeKind::Try => {
                let body_val = rec_get(rec, "body").expect("required");
                self.push_static("body");
                stack.push(Frame::Node {
                    pushed_steps: 1,
                    state: NodeState::Try {
                        rec,
                        span,
                        phase: TryPhase::Body,
                        body: None,
                        catch_arg: None,
                        handler: None,
                        finally_expr: None,
                    },
                });
                Ok(NextAction::ReadNode {
                    value: body_val,
                    want: Want::Expression,
                    pushed_steps: 1,
                })
            }
            NodeKind::VarDef => {
                let name = self.read_symbol_field(rec, "name")?;
                if let Some(guard_val) = rec_get(rec, "guard") {
                    self.push_static("guard");
                    stack.push(Frame::Node {
                        pushed_steps: 1,
                        state: NodeState::VarDef {
                            rec,
                            span,
                            name,
                            phase: VarDefPhase::Guard,
                            guard: None,
                        },
                    });
                    return Ok(NextAction::ReadNode {
                        value: guard_val,
                        want: Want::VarRef,
                        pushed_steps: 1,
                    });
                }
                let expr_val = rec_get(rec, "expr").expect("required");
                self.push_static("expr");
                stack.push(Frame::Node {
                    pushed_steps: 1,
                    state: NodeState::VarDef {
                        rec,
                        span,
                        name,
                        phase: VarDefPhase::Expr,
                        guard: None,
                    },
                });
                Ok(NextAction::ReadNode {
                    value: expr_val,
                    want: Want::Expression,
                    pushed_steps: 1,
                })
            }
            NodeKind::VarSet => {
                let name = self.read_symbol_field(rec, "name")?;
                let expr_val = rec_get(rec, "expr").expect("required");
                self.push_static("expr");
                stack.push(Frame::Node {
                    pushed_steps: 1,
                    state: NodeState::VarSet { rec, span, name },
                });
                Ok(NextAction::ReadNode {
                    value: expr_val,
                    want: Want::Expression,
                    pushed_steps: 1,
                })
            }
            NodeKind::VoidWrangler => {
                let ops_val = rec_get(rec, "operands").expect("required");
                self.push_static("operands");
                let arr = match self.check_array_at_cur(ops_val, "an `array` of expressions", false)
                {
                    Ok(a) => a,
                    Err(e) => {
                        self.pop_steps(1);
                        return Err(e);
                    }
                };
                if arr.is_empty() {
                    let err = AstError::at_path(
                        self.cur_path(),
                        "Expected at least two operands; got 0.",
                    );
                    self.pop_steps(1);
                    return Err(err);
                }
                let first = arr.get(0).expect("non-empty, no holes");
                self.push_index(0);
                stack.push(Frame::Node {
                    pushed_steps: 2,
                    state: NodeState::VoidWrangler {
                        span,
                        arr,
                        next_idx: 1,
                        operands: Vec::with_capacity(arr.len()),
                    },
                });
                Ok(NextAction::ReadNode {
                    value: first,
                    want: Want::Expression,
                    pushed_steps: 2,
                })
            }
            NodeKind::Message => {
                let name = self.read_symbol_field(rec, "name")?;
                let args_val = rec_get(rec, "args").expect("required");
                self.push_static("args");
                let arr =
                    match self.check_array_at_cur(args_val, "an `array` of expressions", false) {
                        Ok(a) => a,
                        Err(e) => {
                            self.pop_steps(1);
                            return Err(e);
                        }
                    };
                if !arr.is_empty() {
                    let first = arr.get(0).expect("no holes");
                    self.push_index(0);
                    stack.push(Frame::Node {
                        pushed_steps: 2,
                        state: NodeState::Message {
                            rec,
                            span,
                            name,
                            phase: MessagePhase::Args { arr, next_idx: 1 },
                            args: Vec::with_capacity(arr.len()),
                            keywords: Vec::new(),
                            seen_keys: HashSet::new(),
                        },
                    });
                    return Ok(NextAction::ReadNode {
                        value: first,
                        want: Want::Expression,
                        pushed_steps: 2,
                    });
                }
                self.pop_steps(1);
                self.advance_message_keywords(rec, span, name, Vec::new(), stack)
            }
            NodeKind::Function => {
                let name = self.read_opt_symbol_field(rec, "name")?;
                let args_val = rec_get(rec, "args").expect("required");
                self.push_static("args");
                let arr = match self.check_array_at_cur(args_val, "an `array` of `Arg`s", false) {
                    Ok(a) => a,
                    Err(e) => {
                        self.pop_steps(1);
                        return Err(e);
                    }
                };
                if !arr.is_empty() {
                    let first = arr.get(0).expect("no holes");
                    self.push_index(0);
                    stack.push(Frame::Node {
                        pushed_steps: 2,
                        state: NodeState::Function {
                            rec,
                            span,
                            name,
                            phase: FunctionPhase::Args { arr, next_idx: 1 },
                            args: Vec::with_capacity(arr.len()),
                            result_guard: None,
                        },
                    });
                    return Ok(NextAction::ReadNode {
                        value: first,
                        want: Want::Arg,
                        pushed_steps: 2,
                    });
                }
                self.pop_steps(1);
                self.advance_function_after_args(rec, span, name, Vec::new(), stack)
            }
            NodeKind::Block => {
                let breaker_name = self.read_opt_symbol_field(rec, "breakerName")?;
                if let Some(vars_val) = rec_get(rec, "vars") {
                    self.push_static("vars");
                    let arr = match self.check_array_at_cur(
                        vars_val,
                        "a non-empty `array` of `VarDef`s (or no such field)",
                        true,
                    ) {
                        Ok(a) => a,
                        Err(e) => {
                            self.pop_steps(1);
                            return Err(e);
                        }
                    };
                    let first = arr.get(0).expect("non-empty, no holes");
                    self.push_index(0);
                    stack.push(Frame::Node {
                        pushed_steps: 2,
                        state: NodeState::Block {
                            rec,
                            span,
                            breaker_name,
                            phase: BlockPhase::Vars { arr, next_idx: 1 },
                            vars: Vec::with_capacity(arr.len()),
                            funcs: Vec::new(),
                            statements: Vec::new(),
                            result: None,
                        },
                    });
                    return Ok(NextAction::ReadNode {
                        value: first,
                        want: Want::VarDef,
                        pushed_steps: 2,
                    });
                }
                self.advance_block_funcs(rec, span, breaker_name, Vec::new(), stack)
            }
            NodeKind::Class => {
                let name = self.read_opt_symbol_field(rec, "name")?;
                if let Some(iv_val) = rec_get(rec, "instanceVars") {
                    self.push_static("instanceVars");
                    let arr = match self.check_array_at_cur(
                        iv_val,
                        "a non-empty `array` of `ClassVar`s (the instance variables)",
                        true,
                    ) {
                        Ok(a) => a,
                        Err(e) => {
                            self.pop_steps(1);
                            return Err(e);
                        }
                    };
                    let first = arr.get(0).expect("non-empty, no holes");
                    self.push_index(0);
                    stack.push(Frame::Node {
                        pushed_steps: 2,
                        state: NodeState::Class {
                            rec,
                            span,
                            name,
                            phase: ClassPhase::InstanceVars { arr, next_idx: 1 },
                            instance_vars: Vec::with_capacity(arr.len()),
                            instance_constructor: None,
                            instance_methods: Vec::new(),
                            instance_funcs: Vec::new(),
                            static_vars: Vec::new(),
                            static_constructor: None,
                            static_methods: Vec::new(),
                            static_funcs: Vec::new(),
                            final_method_names: Vec::new(),
                            static_final_method_names: Vec::new(),
                            is_final: false,
                            doc: None,
                            names: HashSet::new(),
                        },
                    });
                    return Ok(NextAction::ReadNode {
                        value: first,
                        want: Want::ClassVar,
                        pushed_steps: 2,
                    });
                }
                self.advance_class_instance_ctor(rec, span, name, Vec::new(), stack)
            }
            NodeKind::Program => {
                self.read_project(rec)?;
                if let Some(imp_val) = rec_get(rec, "imports") {
                    self.push_static("imports");
                    let arr = match self.check_array_at_cur(
                        imp_val,
                        "a non-empty `array` of `Import`s (or no such field)",
                        true,
                    ) {
                        Ok(a) => a,
                        Err(e) => {
                            self.pop_steps(1);
                            return Err(e);
                        }
                    };
                    let first = arr.get(0).expect("non-empty, no holes");
                    self.push_index(0);
                    stack.push(Frame::Node {
                        pushed_steps: 2,
                        state: NodeState::Program {
                            rec,
                            span,
                            phase: ProgramPhase::Imports { arr, next_idx: 1 },
                            imports: Vec::with_capacity(arr.len()),
                            module_exports: Vec::new(),
                            declared_names: HashSet::new(),
                        },
                    });
                    return Ok(NextAction::ReadNode {
                        value: first,
                        want: Want::Import,
                        pushed_steps: 2,
                    });
                }
                self.advance_program_module_exports(rec, span, Vec::new(), HashSet::new(), stack)
            }
        }
    }

    // -----------------------------------------------------------------------
    // Resume continuation frame when a child node completes
    // -----------------------------------------------------------------------

    fn resume_frame<'a>(
        &mut self,
        state: NodeState<'a>,
        child: CoreNode,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        match state {
            NodeState::Arg {
                rec,
                span,
                kind,
                name,
            } => {
                let CoreNode::Expr(e) = child else {
                    unreachable!("Want::VarRef")
                };
                let g = e.into_var_ref().expect("Want::VarRef");
                self.finish_arg(rec, span, kind, name, Some(g))
            }
            NodeState::ClassVar { rec, span, name } => {
                let CoreNode::Expr(e) = child else {
                    unreachable!("Want::VarRef")
                };
                let g = e.into_var_ref().expect("Want::VarRef");
                self.finish_class_var(rec, span, name, Some(g))
            }
            NodeState::OptionalGuard { span } => {
                let CoreNode::Expr(e) = child else {
                    unreachable!("Want::VarRef")
                };
                let g = e.into_var_ref().expect("Want::VarRef");
                Ok(NextAction::Finished(CoreNode::OptionalGuard(Box::new(
                    CoreOptionalGuard { guard: g, span },
                ))))
            }
            NodeState::GuardCheck {
                rec,
                span,
                expr: None,
            } => {
                let CoreNode::Expr(e) = child else {
                    unreachable!("Want::Expression")
                };
                let guard_val = rec_get(rec, "guard").expect("required");
                self.push_static("guard");
                stack.push(Frame::Node {
                    pushed_steps: 1,
                    state: NodeState::GuardCheck {
                        rec,
                        span,
                        expr: Some(e),
                    },
                });
                Ok(NextAction::ReadNode {
                    value: guard_val,
                    want: Want::CheckGuard,
                    pushed_steps: 1,
                })
            }
            NodeState::GuardCheck {
                span,
                expr: Some(expr),
                ..
            } => {
                let guard = match child {
                    CoreNode::Expr(e) => {
                        CoreCheckGuard::VarRef(e.into_var_ref().expect("Want::CheckGuard"))
                    }
                    CoreNode::OptionalGuard(og) => CoreCheckGuard::OptionalGuard(*og),
                    _ => unreachable!("Want::CheckGuard"),
                };
                Ok(NextAction::Finished(CoreNode::Expr(CoreExpr::GuardCheck(
                    Box::new(CoreGuardCheck {
                        expr: Box::new(expr),
                        guard,
                        span,
                    }),
                ))))
            }
            node_state @ (NodeState::IsVoid { .. } | NodeState::Loop { .. }) => {
                let CoreNode::Expr(e) = child else {
                    unreachable!("Want::Expression")
                };
                match node_state {
                    NodeState::IsVoid { span } => Ok(NextAction::Finished(CoreNode::Expr(
                        CoreExpr::IsVoid(Box::new(CoreIsVoid {
                            expr: Box::new(e),
                            span,
                        })),
                    ))),
                    NodeState::Loop { span } => Ok(NextAction::Finished(CoreNode::Expr(
                        CoreExpr::Loop(Box::new(CoreLoop {
                            expr: Box::new(e),
                            span,
                        })),
                    ))),
                    _ => unreachable!(),
                }
            }
            NodeState::Call { rec, span, target } => {
                let CoreNode::Expr(e) = child else {
                    unreachable!("Want::Expression")
                };
                match target {
                    None => {
                        let msg_val = rec_get(rec, "message").expect("required");
                        self.push_static("message");
                        stack.push(Frame::Node {
                            pushed_steps: 1,
                            state: NodeState::Call {
                                rec,
                                span,
                                target: Some(e),
                            },
                        });
                        Ok(NextAction::ReadNode {
                            value: msg_val,
                            want: Want::Expression,
                            pushed_steps: 1,
                        })
                    }
                    Some(t) => Ok(NextAction::Finished(CoreNode::Expr(CoreExpr::Call(
                        Box::new(CoreCall {
                            target: Box::new(t),
                            message: Box::new(e),
                            span,
                        }),
                    )))),
                }
            }
            NodeState::StaticRef { rec, span } => {
                let CoreNode::Expr(target) = child else {
                    unreachable!("Want::Expression")
                };
                let name = self.read_symbol_field(rec, "name")?;
                Ok(NextAction::Finished(CoreNode::Expr(CoreExpr::StaticRef(
                    Box::new(CoreStaticRef {
                        target: Box::new(target),
                        name,
                        span,
                    }),
                ))))
            }
            NodeState::If {
                rec,
                span,
                test,
                then_branch,
            } => {
                let CoreNode::Expr(e) = child else {
                    unreachable!("Want::Expression")
                };
                match (test, then_branch) {
                    (None, None) => {
                        let then_val = rec_get(rec, "then").expect("required");
                        self.push_static("then");
                        stack.push(Frame::Node {
                            pushed_steps: 1,
                            state: NodeState::If {
                                rec,
                                span,
                                test: Some(e),
                                then_branch: None,
                            },
                        });
                        Ok(NextAction::ReadNode {
                            value: then_val,
                            want: Want::Expression,
                            pushed_steps: 1,
                        })
                    }
                    (Some(test), None) => {
                        if let Some(else_val) = rec_get(rec, "else") {
                            self.push_static("else");
                            stack.push(Frame::Node {
                                pushed_steps: 1,
                                state: NodeState::If {
                                    rec,
                                    span,
                                    test: Some(test),
                                    then_branch: Some(e),
                                },
                            });
                            return Ok(NextAction::ReadNode {
                                value: else_val,
                                want: Want::Expression,
                                pushed_steps: 1,
                            });
                        }
                        Ok(NextAction::Finished(CoreNode::Expr(CoreExpr::If(
                            Box::new(CoreIf {
                                test: Box::new(test),
                                then_branch: Box::new(e),
                                else_branch: None,
                                span,
                            }),
                        ))))
                    }
                    (Some(test), Some(then_b)) => Ok(NextAction::Finished(CoreNode::Expr(
                        CoreExpr::If(Box::new(CoreIf {
                            test: Box::new(test),
                            then_branch: Box::new(then_b),
                            else_branch: Some(Box::new(e)),
                            span,
                        })),
                    ))),
                    (None, Some(_)) => unreachable!(),
                }
            }
            NodeState::SuperConstruct { rec, span, args } => {
                let CoreNode::Expr(e) = child else {
                    unreachable!("Want::Expression")
                };
                match args {
                    None => {
                        if let Some(kw_val) = rec_get(rec, "keywords") {
                            self.push_static("keywords");
                            stack.push(Frame::Node {
                                pushed_steps: 1,
                                state: NodeState::SuperConstruct {
                                    rec,
                                    span,
                                    args: Some(e),
                                },
                            });
                            return Ok(NextAction::ReadNode {
                                value: kw_val,
                                want: Want::Expression,
                                pushed_steps: 1,
                            });
                        }
                        Ok(NextAction::Finished(CoreNode::Expr(
                            CoreExpr::SuperConstruct(Box::new(CoreSuperConstruct {
                                args: Box::new(e),
                                keywords: None,
                                span,
                            })),
                        )))
                    }
                    Some(a) => Ok(NextAction::Finished(CoreNode::Expr(
                        CoreExpr::SuperConstruct(Box::new(CoreSuperConstruct {
                            args: Box::new(a),
                            keywords: Some(Box::new(e)),
                            span,
                        })),
                    ))),
                }
            }
            NodeState::Throw { rec, span, problem } => {
                let CoreNode::Expr(e) = child else {
                    unreachable!("Want::Expression")
                };
                match problem {
                    None => {
                        if let Some(kw_val) = rec_get(rec, "keywords") {
                            self.push_static("keywords");
                            stack.push(Frame::Node {
                                pushed_steps: 1,
                                state: NodeState::Throw {
                                    rec,
                                    span,
                                    problem: Some(e),
                                },
                            });
                            return Ok(NextAction::ReadNode {
                                value: kw_val,
                                want: Want::Expression,
                                pushed_steps: 1,
                            });
                        }
                        Ok(NextAction::Finished(CoreNode::Expr(CoreExpr::Throw(
                            Box::new(CoreThrow {
                                problem: Box::new(e),
                                keywords: None,
                                span,
                            }),
                        ))))
                    }
                    Some(p) => Ok(NextAction::Finished(CoreNode::Expr(CoreExpr::Throw(
                        Box::new(CoreThrow {
                            problem: Box::new(p),
                            keywords: Some(Box::new(e)),
                            span,
                        }),
                    )))),
                }
            }
            NodeState::Try {
                rec,
                span,
                phase,
                mut body,
                mut catch_arg,
                mut handler,
                mut finally_expr,
            } => {
                match phase {
                    TryPhase::Body => {
                        let CoreNode::Expr(e) = child else {
                            unreachable!("Want::Expression")
                        };
                        body = Some(e);
                        if let Some(ca_val) = rec_get(rec, "catchArg") {
                            self.push_static("catchArg");
                            stack.push(Frame::Node {
                                pushed_steps: 1,
                                state: NodeState::Try {
                                    rec,
                                    span,
                                    phase: TryPhase::CatchArg,
                                    body,
                                    catch_arg,
                                    handler,
                                    finally_expr,
                                },
                            });
                            return Ok(NextAction::ReadNode {
                                value: ca_val,
                                want: Want::Arg,
                                pushed_steps: 1,
                            });
                        }
                    }
                    TryPhase::CatchArg => {
                        let CoreNode::Arg(a) = child else {
                            unreachable!("Want::Arg")
                        };
                        catch_arg = Some(*a);
                    }
                    TryPhase::Handler => {
                        let CoreNode::Expr(e) = child else {
                            unreachable!("Want::Expression")
                        };
                        handler = Some(e);
                    }
                    TryPhase::Finally => {
                        let CoreNode::Expr(e) = child else {
                            unreachable!("Want::Expression")
                        };
                        finally_expr = Some(e);
                        return self.finish_try(
                            rec,
                            span,
                            body.unwrap(),
                            catch_arg,
                            handler,
                            finally_expr,
                        );
                    }
                }
                if handler.is_none()
                    && !matches!(phase, TryPhase::Handler)
                    && let Some(h_val) = rec_get(rec, "handler")
                {
                    self.push_static("handler");
                    stack.push(Frame::Node {
                        pushed_steps: 1,
                        state: NodeState::Try {
                            rec,
                            span,
                            phase: TryPhase::Handler,
                            body,
                            catch_arg,
                            handler,
                            finally_expr,
                        },
                    });
                    return Ok(NextAction::ReadNode {
                        value: h_val,
                        want: Want::Expression,
                        pushed_steps: 1,
                    });
                }
                if let Some(f_val) = rec_get(rec, "finally") {
                    self.push_static("finally");
                    stack.push(Frame::Node {
                        pushed_steps: 1,
                        state: NodeState::Try {
                            rec,
                            span,
                            phase: TryPhase::Finally,
                            body,
                            catch_arg,
                            handler,
                            finally_expr,
                        },
                    });
                    return Ok(NextAction::ReadNode {
                        value: f_val,
                        want: Want::Expression,
                        pushed_steps: 1,
                    });
                }
                self.finish_try(rec, span, body.unwrap(), catch_arg, handler, finally_expr)
            }
            NodeState::VarDef {
                rec,
                span,
                name,
                phase,
                guard,
            } => match phase {
                VarDefPhase::Guard => {
                    let CoreNode::Expr(e) = child else {
                        unreachable!("Want::VarRef")
                    };
                    let g = e.into_var_ref().expect("Want::VarRef");
                    let expr_val = rec_get(rec, "expr").expect("required");
                    self.push_static("expr");
                    stack.push(Frame::Node {
                        pushed_steps: 1,
                        state: NodeState::VarDef {
                            rec,
                            span,
                            name,
                            phase: VarDefPhase::Expr,
                            guard: Some(g),
                        },
                    });
                    Ok(NextAction::ReadNode {
                        value: expr_val,
                        want: Want::Expression,
                        pushed_steps: 1,
                    })
                }
                VarDefPhase::Expr => {
                    let CoreNode::Expr(expr) = child else {
                        unreachable!("Want::Expression")
                    };
                    let mutable = self.read_flag_field(rec, "mutable")?;
                    let opt = self.read_flag_field(rec, "opt")?;
                    let doc = self.read_opt_string_field(rec, "doc")?;
                    let unused = self.read_unused_flag(rec, true)?;
                    Ok(NextAction::Finished(CoreNode::VarDef(Box::new(
                        CoreVarDef {
                            name,
                            guard,
                            expr: Box::new(expr),
                            mutable,
                            opt,
                            unused,
                            doc,
                            span,
                        },
                    ))))
                }
            },
            NodeState::VarSet { rec, span, name } => {
                let CoreNode::Expr(expr) = child else {
                    unreachable!("Want::Expression")
                };
                let opt = self.read_flag_field(rec, "opt")?;
                Ok(NextAction::Finished(CoreNode::VarSet(Box::new(
                    CoreVarSet {
                        name,
                        expr: Box::new(expr),
                        opt,
                        span,
                    },
                ))))
            }
            NodeState::VoidWrangler {
                span,
                arr,
                next_idx,
                mut operands,
            } => {
                let CoreNode::Expr(e) = child else {
                    unreachable!("Want::Expression")
                };
                operands.push(e);
                if next_idx < arr.len() {
                    let next_v = arr.get(next_idx).expect("no holes");
                    self.push_static("operands");
                    self.push_index(next_idx);
                    stack.push(Frame::Node {
                        pushed_steps: 2,
                        state: NodeState::VoidWrangler {
                            span,
                            arr,
                            next_idx: next_idx + 1,
                            operands,
                        },
                    });
                    return Ok(NextAction::ReadNode {
                        value: next_v,
                        want: Want::Expression,
                        pushed_steps: 2,
                    });
                }
                if operands.len() < 2 {
                    self.push_static("operands");
                    let err = AstError::at_path(
                        self.cur_path(),
                        format!("Expected at least two operands; got {}.", operands.len()),
                    );
                    self.pop_steps(1);
                    return Err(err);
                }
                Ok(NextAction::Finished(CoreNode::Expr(
                    CoreExpr::VoidWrangler(Box::new(CoreVoidWrangler { operands, span })),
                )))
            }
            NodeState::Message {
                rec,
                span,
                name,
                phase,
                mut args,
                mut keywords,
                seen_keys,
            } => {
                let CoreNode::Expr(e) = child else {
                    unreachable!("Want::Expression")
                };
                match phase {
                    MessagePhase::Args { arr, next_idx } => {
                        args.push(e);
                        if next_idx < arr.len() {
                            let next_v = arr.get(next_idx).expect("no holes");
                            self.push_static("args");
                            self.push_index(next_idx);
                            stack.push(Frame::Node {
                                pushed_steps: 2,
                                state: NodeState::Message {
                                    rec,
                                    span,
                                    name,
                                    phase: MessagePhase::Args {
                                        arr,
                                        next_idx: next_idx + 1,
                                    },
                                    args,
                                    keywords,
                                    seen_keys,
                                },
                            });
                            return Ok(NextAction::ReadNode {
                                value: next_v,
                                want: Want::Expression,
                                pushed_steps: 2,
                            });
                        }
                        self.advance_message_keywords(rec, span, name, args, stack)
                    }
                    MessagePhase::Keywords {
                        arr,
                        next_pair_idx,
                        pending_key,
                    } => {
                        keywords.push((pending_key, e));
                        self.step_message_keywords(
                            rec,
                            span,
                            name,
                            args,
                            keywords,
                            seen_keys,
                            arr,
                            next_pair_idx,
                            stack,
                        )
                    }
                }
            }
            NodeState::Function {
                rec,
                span,
                name,
                phase,
                mut args,
                mut result_guard,
            } => match phase {
                FunctionPhase::Args { arr, next_idx } => {
                    let CoreNode::Arg(a) = child else {
                        unreachable!("Want::Arg")
                    };
                    args.push(*a);
                    if next_idx < arr.len() {
                        let next_v = arr.get(next_idx).expect("no holes");
                        self.push_static("args");
                        self.push_index(next_idx);
                        stack.push(Frame::Node {
                            pushed_steps: 2,
                            state: NodeState::Function {
                                rec,
                                span,
                                name,
                                phase: FunctionPhase::Args {
                                    arr,
                                    next_idx: next_idx + 1,
                                },
                                args,
                                result_guard,
                            },
                        });
                        return Ok(NextAction::ReadNode {
                            value: next_v,
                            want: Want::Arg,
                            pushed_steps: 2,
                        });
                    }
                    self.validate_function_args(&args)?;
                    self.advance_function_after_args(rec, span, name, args, stack)
                }
                FunctionPhase::ResultGuard => {
                    let rg = match child {
                        CoreNode::Expr(e) => {
                            CoreResultGuard::VarRef(e.into_var_ref().expect("Want::ResultGuard"))
                        }
                        CoreNode::OptionalGuard(og) => CoreResultGuard::OptionalGuard(*og),
                        CoreNode::VoidGuard(vg) => CoreResultGuard::VoidGuard(*vg),
                        _ => unreachable!("Want::ResultGuard"),
                    };
                    result_guard = Some(rg);
                    let expr_val = rec_get(rec, "expr").expect("required");
                    self.push_static("expr");
                    stack.push(Frame::Node {
                        pushed_steps: 1,
                        state: NodeState::Function {
                            rec,
                            span,
                            name,
                            phase: FunctionPhase::Expr,
                            args,
                            result_guard,
                        },
                    });
                    Ok(NextAction::ReadNode {
                        value: expr_val,
                        want: Want::Expression,
                        pushed_steps: 1,
                    })
                }
                FunctionPhase::Expr => {
                    let CoreNode::Expr(body) = child else {
                        unreachable!("Want::Expression")
                    };
                    let is_void_guard = matches!(result_guard, Some(CoreResultGuard::VoidGuard(_)));
                    if is_void_guard {
                        self.push_static("expr");
                        let res = check_void_function(&body, self.cur_path());
                        self.pop_steps(1);
                        res?;
                    }
                    let doc = self.read_opt_string_field(rec, "doc")?;
                    let result_opt = self.read_flag_field(rec, "resultOpt")?;
                    if is_void_guard && !result_opt {
                        return Err(err_missing_field(self.cur_path(), "Function", "resultOpt"));
                    }
                    let result_doc = self.read_opt_string_field(rec, "resultDoc")?;
                    let unused = self.read_unused_flag(rec, name.is_some())?;
                    Ok(NextAction::Finished(CoreNode::Expr(CoreExpr::Function(
                        Box::new(CoreFunction {
                            name,
                            args,
                            result_guard,
                            expr: Box::new(body),
                            doc,
                            result_doc,
                            result_opt,
                            unused,
                            span,
                        }),
                    ))))
                }
            },
            NodeState::Block {
                rec,
                span,
                breaker_name,
                phase,
                mut vars,
                mut funcs,
                mut statements,
                mut result,
            } => match phase {
                BlockPhase::Vars { arr, next_idx } => {
                    let CoreNode::VarDef(v) = child else {
                        unreachable!("Want::VarDef")
                    };
                    vars.push(*v);
                    if next_idx < arr.len() {
                        let next_v = arr.get(next_idx).expect("no holes");
                        self.push_static("vars");
                        self.push_index(next_idx);
                        stack.push(Frame::Node {
                            pushed_steps: 2,
                            state: NodeState::Block {
                                rec,
                                span,
                                breaker_name,
                                phase: BlockPhase::Vars {
                                    arr,
                                    next_idx: next_idx + 1,
                                },
                                vars,
                                funcs,
                                statements,
                                result,
                            },
                        });
                        return Ok(NextAction::ReadNode {
                            value: next_v,
                            want: Want::VarDef,
                            pushed_steps: 2,
                        });
                    }
                    self.advance_block_funcs(rec, span, breaker_name, vars, stack)
                }
                BlockPhase::Funcs { arr, next_idx } => {
                    let def = match child {
                        CoreNode::Expr(e) if matches!(e, CoreExpr::Function(_)) => {
                            CoreBlockDef::Function(e.into_function().expect("Function"))
                        }
                        CoreNode::Expr(e) if matches!(e, CoreExpr::Class(_)) => {
                            CoreBlockDef::Class(e.into_class().expect("Class"))
                        }
                        _ => unreachable!("Want::Definition"),
                    };
                    funcs.push(def);
                    if next_idx < arr.len() {
                        let next_v = arr.get(next_idx).expect("no holes");
                        self.push_static("funcs");
                        self.push_index(next_idx);
                        stack.push(Frame::Node {
                            pushed_steps: 2,
                            state: NodeState::Block {
                                rec,
                                span,
                                breaker_name,
                                phase: BlockPhase::Funcs {
                                    arr,
                                    next_idx: next_idx + 1,
                                },
                                vars,
                                funcs,
                                statements,
                                result,
                            },
                        });
                        return Ok(NextAction::ReadNode {
                            value: next_v,
                            want: Want::Definition,
                            pushed_steps: 2,
                        });
                    }
                    self.advance_block_statements(rec, span, breaker_name, vars, funcs, stack)
                }
                BlockPhase::Statements { arr, next_idx } => {
                    let stmt = match child {
                        CoreNode::Expr(e) => CoreBlockStmt::Expr(Box::new(e)),
                        CoreNode::VarSet(vs) => CoreBlockStmt::VarSet(vs),
                        _ => unreachable!("Want::Statement"),
                    };
                    statements.push(stmt);
                    if next_idx < arr.len() {
                        let next_v = arr.get(next_idx).expect("no holes");
                        self.push_static("statements");
                        self.push_index(next_idx);
                        stack.push(Frame::Node {
                            pushed_steps: 2,
                            state: NodeState::Block {
                                rec,
                                span,
                                breaker_name,
                                phase: BlockPhase::Statements {
                                    arr,
                                    next_idx: next_idx + 1,
                                },
                                vars,
                                funcs,
                                statements,
                                result,
                            },
                        });
                        return Ok(NextAction::ReadNode {
                            value: next_v,
                            want: Want::Statement,
                            pushed_steps: 2,
                        });
                    }
                    self.advance_block_result(
                        rec,
                        span,
                        breaker_name,
                        vars,
                        funcs,
                        statements,
                        stack,
                    )
                }
                BlockPhase::Result => {
                    let CoreNode::Expr(e) = child else {
                        unreachable!("Want::Expression")
                    };
                    result = Some(Box::new(e));
                    self.finish_block(rec, span, breaker_name, vars, funcs, statements, result)
                }
            },
            NodeState::Class {
                rec,
                span,
                name,
                phase,
                mut instance_vars,
                mut instance_constructor,
                mut instance_methods,
                mut instance_funcs,
                mut static_vars,
                mut static_constructor,
                mut static_methods,
                mut static_funcs,
                final_method_names,
                static_final_method_names,
                is_final,
                doc,
                mut names,
            } => match phase {
                ClassPhase::InstanceVars { arr, next_idx } => {
                    let CoreNode::ClassVar(cv) = child else {
                        unreachable!("Want::ClassVar")
                    };
                    instance_vars.push(*cv);
                    if next_idx < arr.len() {
                        let next_v = arr.get(next_idx).expect("no holes");
                        self.push_static("instanceVars");
                        self.push_index(next_idx);
                        stack.push(Frame::Node {
                            pushed_steps: 2,
                            state: NodeState::Class {
                                rec,
                                span,
                                name,
                                phase: ClassPhase::InstanceVars {
                                    arr,
                                    next_idx: next_idx + 1,
                                },
                                instance_vars,
                                instance_constructor,
                                instance_methods,
                                instance_funcs,
                                static_vars,
                                static_constructor,
                                static_methods,
                                static_funcs,
                                final_method_names,
                                static_final_method_names,
                                is_final,
                                doc,
                                names,
                            },
                        });
                        return Ok(NextAction::ReadNode {
                            value: next_v,
                            want: Want::ClassVar,
                            pushed_steps: 2,
                        });
                    }
                    self.advance_class_instance_ctor(rec, span, name, instance_vars, stack)
                }
                ClassPhase::InstanceConstructor => {
                    let CoreNode::Expr(e) = child else {
                        unreachable!("Want::UnnamedFunction")
                    };
                    let ctor = e.into_function().expect("Want::UnnamedFunction");
                    if ctor.result_guard.is_some() {
                        let raw_rg = match rec_get(rec, "instanceConstructor") {
                            Some(Value::Pickle(p)) => match p.payload() {
                                Value::Record(cr) => rec_get(cr, "resultGuard"),
                                _ => None,
                            },
                            _ => None,
                        }
                        .expect("ctor had resultGuard");
                        self.push_static("instanceConstructor");
                        self.push_static("resultGuard");
                        let err = err_field_form(
                            self.cur_path(),
                            "no such field (a constructor has no result guard)",
                            &self.got_value(raw_rg),
                        );
                        self.pop_steps(2);
                        return Err(err);
                    }
                    instance_constructor = Some(ctor);
                    self.advance_class_instance_methods(
                        rec,
                        span,
                        name,
                        instance_vars,
                        instance_constructor,
                        stack,
                    )
                }
                ClassPhase::InstanceMethods { arr, next_idx } => {
                    let CoreNode::Expr(e) = child else {
                        unreachable!("Want::NamedFunction")
                    };
                    let m = e.into_function().expect("Want::NamedFunction");
                    instance_methods.push(*m);
                    if next_idx < arr.len() {
                        let next_v = arr.get(next_idx).expect("no holes");
                        self.push_static("instanceMethods");
                        self.push_index(next_idx);
                        stack.push(Frame::Node {
                            pushed_steps: 2,
                            state: NodeState::Class {
                                rec,
                                span,
                                name,
                                phase: ClassPhase::InstanceMethods {
                                    arr,
                                    next_idx: next_idx + 1,
                                },
                                instance_vars,
                                instance_constructor,
                                instance_methods,
                                instance_funcs,
                                static_vars,
                                static_constructor,
                                static_methods,
                                static_funcs,
                                final_method_names,
                                static_final_method_names,
                                is_final,
                                doc,
                                names,
                            },
                        });
                        return Ok(NextAction::ReadNode {
                            value: next_v,
                            want: Want::NamedFunction,
                            pushed_steps: 2,
                        });
                    }
                    self.advance_class_instance_funcs(
                        rec,
                        span,
                        name,
                        instance_vars,
                        instance_constructor,
                        instance_methods,
                        stack,
                    )
                }
                ClassPhase::InstanceFuncs { arr, next_idx } => {
                    let CoreNode::Expr(e) = child else {
                        unreachable!("Want::NamedFunction")
                    };
                    let f = e.into_function().expect("Want::NamedFunction");
                    instance_funcs.push(*f);
                    if next_idx < arr.len() {
                        let next_v = arr.get(next_idx).expect("no holes");
                        self.push_static("instanceFuncs");
                        self.push_index(next_idx);
                        stack.push(Frame::Node {
                            pushed_steps: 2,
                            state: NodeState::Class {
                                rec,
                                span,
                                name,
                                phase: ClassPhase::InstanceFuncs {
                                    arr,
                                    next_idx: next_idx + 1,
                                },
                                instance_vars,
                                instance_constructor,
                                instance_methods,
                                instance_funcs,
                                static_vars,
                                static_constructor,
                                static_methods,
                                static_funcs,
                                final_method_names,
                                static_final_method_names,
                                is_final,
                                doc,
                                names,
                            },
                        });
                        return Ok(NextAction::ReadNode {
                            value: next_v,
                            want: Want::NamedFunction,
                            pushed_steps: 2,
                        });
                    }
                    self.advance_class_after_instance_funcs(
                        rec,
                        span,
                        name,
                        instance_vars,
                        instance_constructor,
                        instance_methods,
                        instance_funcs,
                        stack,
                    )
                }
                ClassPhase::StaticVars { arr, next_idx } => {
                    let CoreNode::ClassVar(cv) = child else {
                        unreachable!("Want::ClassVar")
                    };
                    static_vars.push(*cv);
                    if next_idx < arr.len() {
                        let next_v = arr.get(next_idx).expect("no holes");
                        self.push_static("staticVars");
                        self.push_index(next_idx);
                        stack.push(Frame::Node {
                            pushed_steps: 2,
                            state: NodeState::Class {
                                rec,
                                span,
                                name,
                                phase: ClassPhase::StaticVars {
                                    arr,
                                    next_idx: next_idx + 1,
                                },
                                instance_vars,
                                instance_constructor,
                                instance_methods,
                                instance_funcs,
                                static_vars,
                                static_constructor,
                                static_methods,
                                static_funcs,
                                final_method_names,
                                static_final_method_names,
                                is_final,
                                doc,
                                names,
                            },
                        });
                        return Ok(NextAction::ReadNode {
                            value: next_v,
                            want: Want::ClassVar,
                            pushed_steps: 2,
                        });
                    }
                    self.advance_class_static_ctor(
                        rec,
                        span,
                        name,
                        instance_vars,
                        instance_constructor,
                        instance_methods,
                        instance_funcs,
                        static_vars,
                        names,
                        stack,
                    )
                }
                ClassPhase::StaticConstructor => {
                    let CoreNode::Expr(e) = child else {
                        unreachable!("Want::UnnamedFunction")
                    };
                    let sctor = e.into_function().expect("Want::UnnamedFunction");
                    let raw_sctor_rec = match rec_get(rec, "staticConstructor") {
                        Some(Value::Pickle(p)) => match p.payload() {
                            Value::Record(sr) => Some(sr),
                            _ => None,
                        },
                        _ => None,
                    }
                    .expect("staticConstructor is record");
                    if !sctor.args.is_empty() {
                        let raw_args = rec_get(raw_sctor_rec, "args").expect("args present");
                        self.push_static("staticConstructor");
                        self.push_static("args");
                        let err = err_field_form(
                            self.cur_path(),
                            "an empty `array` (a static constructor has no arguments)",
                            &self.got_value(raw_args),
                        );
                        self.pop_steps(2);
                        return Err(err);
                    }
                    if sctor.result_guard.is_some() {
                        let raw_rg = rec_get(raw_sctor_rec, "resultGuard").expect("rg present");
                        self.push_static("staticConstructor");
                        self.push_static("resultGuard");
                        let err = err_field_form(
                            self.cur_path(),
                            "no such field (a static constructor has no result guard)",
                            &self.got_value(raw_rg),
                        );
                        self.pop_steps(2);
                        return Err(err);
                    }
                    static_constructor = Some(sctor);
                    self.advance_class_static_methods(
                        rec,
                        span,
                        name,
                        instance_vars,
                        instance_constructor,
                        instance_methods,
                        instance_funcs,
                        static_vars,
                        static_constructor,
                        names,
                        stack,
                    )
                }
                ClassPhase::StaticMethods { arr, next_idx } => {
                    let CoreNode::Expr(e) = child else {
                        unreachable!("Want::NamedFunction")
                    };
                    let m = e.into_function().expect("Want::NamedFunction");
                    static_methods.push(*m);
                    if next_idx < arr.len() {
                        let next_v = arr.get(next_idx).expect("no holes");
                        self.push_static("staticMethods");
                        self.push_index(next_idx);
                        stack.push(Frame::Node {
                            pushed_steps: 2,
                            state: NodeState::Class {
                                rec,
                                span,
                                name,
                                phase: ClassPhase::StaticMethods {
                                    arr,
                                    next_idx: next_idx + 1,
                                },
                                instance_vars,
                                instance_constructor,
                                instance_methods,
                                instance_funcs,
                                static_vars,
                                static_constructor,
                                static_methods,
                                static_funcs,
                                final_method_names,
                                static_final_method_names,
                                is_final,
                                doc,
                                names,
                            },
                        });
                        return Ok(NextAction::ReadNode {
                            value: next_v,
                            want: Want::NamedFunction,
                            pushed_steps: 2,
                        });
                    }
                    self.advance_class_static_funcs(
                        rec,
                        span,
                        name,
                        instance_vars,
                        instance_constructor,
                        instance_methods,
                        instance_funcs,
                        static_vars,
                        static_constructor,
                        static_methods,
                        names,
                        stack,
                    )
                }
                ClassPhase::StaticFuncs { arr, next_idx } => {
                    let CoreNode::Expr(e) = child else {
                        unreachable!("Want::NamedFunction")
                    };
                    let f = e.into_function().expect("Want::NamedFunction");
                    static_funcs.push(*f);
                    if next_idx < arr.len() {
                        let next_v = arr.get(next_idx).expect("no holes");
                        self.push_static("staticFuncs");
                        self.push_index(next_idx);
                        stack.push(Frame::Node {
                            pushed_steps: 2,
                            state: NodeState::Class {
                                rec,
                                span,
                                name,
                                phase: ClassPhase::StaticFuncs {
                                    arr,
                                    next_idx: next_idx + 1,
                                },
                                instance_vars,
                                instance_constructor,
                                instance_methods,
                                instance_funcs,
                                static_vars,
                                static_constructor,
                                static_methods,
                                static_funcs,
                                final_method_names,
                                static_final_method_names,
                                is_final,
                                doc,
                                names,
                            },
                        });
                        return Ok(NextAction::ReadNode {
                            value: next_v,
                            want: Want::NamedFunction,
                            pushed_steps: 2,
                        });
                    }
                    self.advance_class_after_static_funcs(
                        rec,
                        span,
                        name,
                        instance_vars,
                        instance_constructor,
                        instance_methods,
                        instance_funcs,
                        static_vars,
                        static_constructor,
                        static_methods,
                        static_funcs,
                        &mut names,
                        stack,
                    )
                }
                ClassPhase::Superclass => {
                    let CoreNode::Expr(superclass) = child else {
                        unreachable!("Want::Expression")
                    };
                    let unused = self.read_unused_flag(rec, name.is_some())?;
                    Ok(NextAction::Finished(CoreNode::Expr(CoreExpr::Class(
                        Box::new(CoreClass {
                            name,
                            doc,
                            is_final,
                            superclass: Box::new(superclass),
                            instance_vars,
                            instance_constructor: instance_constructor.unwrap(),
                            instance_methods,
                            final_method_names,
                            instance_funcs,
                            static_vars,
                            static_constructor: static_constructor.unwrap(),
                            static_methods,
                            static_final_method_names,
                            static_funcs,
                            unused,
                            span,
                        }),
                    ))))
                }
            },
            NodeState::Program {
                rec,
                span,
                phase,
                mut imports,
                mut module_exports,
                mut declared_names,
            } => match phase {
                ProgramPhase::Imports { arr, next_idx } => {
                    let CoreNode::Import(imp) = child else {
                        unreachable!("Want::Import")
                    };
                    let imp_idx = imports.len();
                    if let Some(ref ns) = imp.namespace
                        && !declared_names.insert(ns.clone())
                    {
                        self.push_static("imports");
                        self.push_index(imp_idx);
                        let err = err_declared_twice(self.cur_path(), ns);
                        self.pop_steps(2);
                        return Err(err);
                    }
                    for b in &imp.bindings {
                        if !declared_names.insert(b.name.clone()) {
                            self.push_static("imports");
                            self.push_index(imp_idx);
                            let err = err_declared_twice(self.cur_path(), &b.name);
                            self.pop_steps(2);
                            return Err(err);
                        }
                    }
                    imports.push(*imp);
                    if next_idx < arr.len() {
                        let next_v = arr.get(next_idx).expect("no holes");
                        self.push_static("imports");
                        self.push_index(next_idx);
                        stack.push(Frame::Node {
                            pushed_steps: 2,
                            state: NodeState::Program {
                                rec,
                                span,
                                phase: ProgramPhase::Imports {
                                    arr,
                                    next_idx: next_idx + 1,
                                },
                                imports,
                                module_exports,
                                declared_names,
                            },
                        });
                        return Ok(NextAction::ReadNode {
                            value: next_v,
                            want: Want::Import,
                            pushed_steps: 2,
                        });
                    }
                    self.advance_program_module_exports(rec, span, imports, declared_names, stack)
                }
                ProgramPhase::ModuleExports { arr, next_idx } => {
                    let CoreNode::ModuleExport(export) = child else {
                        unreachable!("Want::ModuleExport")
                    };
                    module_exports.push(*export);
                    if next_idx < arr.len() {
                        return Ok(self.next_module_export(
                            arr,
                            next_idx,
                            NodeState::Program {
                                rec,
                                span,
                                phase: ProgramPhase::ModuleExports {
                                    arr,
                                    next_idx: next_idx + 1,
                                },
                                imports,
                                module_exports,
                                declared_names,
                            },
                            stack,
                        ));
                    }
                    let mut names = HashSet::new();
                    for (i, export) in module_exports.iter().enumerate() {
                        if !names.insert(&export.name) {
                            self.push_static("moduleExports");
                            self.push_index(i);
                            let shown = content_of_string(&export.name);
                            let err = AstError::at_path(
                                self.cur_path(),
                                format!("Cannot export the module `{shown}` twice."),
                            );
                            self.pop_steps(2);
                            return Err(err);
                        }
                    }
                    self.advance_program_body(
                        rec,
                        span,
                        imports,
                        module_exports,
                        declared_names,
                        stack,
                    )
                }
                ProgramPhase::Body => {
                    let CoreNode::Expr(body) = child else {
                        unreachable!("Want::Expression")
                    };
                    self.finish_program(rec, span, imports, module_exports, declared_names, body)
                }
            },
        }
    }

    // -----------------------------------------------------------------------
    // Per-node helper transitions
    // -----------------------------------------------------------------------

    fn finish_arg<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        kind: CoreArgKind,
        name: Option<FlanStringAtom>,
        guard: Option<CoreVarRef>,
    ) -> Result<NextAction<'a>, AstError> {
        if name.is_none()
            && let Some(doc_v) = rec_get(rec, "doc")
        {
            self.push_static("doc");
            let err = err_field_form(
                self.cur_path(),
                "no such field (only a named `Arg` has a doc comment)",
                &self.got_value(doc_v),
            );
            self.pop_steps(1);
            return Err(err);
        }
        let is_kw = matches!(kind, CoreArgKind::Keyword | CoreArgKind::OptKeyword);
        let key = if is_kw {
            Some(self.read_symbol_field(rec, "key")?)
        } else {
            None
        };
        let doc = self.read_opt_string_field(rec, "doc")?;
        let unused = self.read_unused_flag(rec, name.is_some())?;
        Ok(NextAction::Finished(CoreNode::Arg(Box::new(CoreArg {
            name,
            kind,
            key,
            guard,
            doc,
            unused,
            span,
        }))))
    }

    fn finish_class_var<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: FlanStringAtom,
        guard: Option<CoreVarRef>,
    ) -> Result<NextAction<'a>, AstError> {
        let opt = self.read_flag_field(rec, "opt")?;
        let mutable = self.read_flag_field(rec, "mutable")?;
        let member_class = self.read_flag_field(rec, "memberClass")?;
        if member_class && (opt || mutable) {
            let mc_v = rec_get(rec, "memberClass").expect("present");
            self.push_static("memberClass");
            let err = err_field_form(
                self.cur_path(),
                "no such field with `opt` or `mutable` (a member class's slot is neither)",
                &self.got_value(mc_v),
            );
            self.pop_steps(1);
            return Err(err);
        }
        if guard.is_some() && member_class {
            let g_v = rec_get(rec, "guard").expect("present");
            self.push_static("guard");
            let err = err_field_form(
                self.cur_path(),
                "no such field (a member class's slot has no guard)",
                &self.got_value(g_v),
            );
            self.pop_steps(1);
            return Err(err);
        }
        let unused = self.read_flag_field(rec, "unused")?;
        let doc = self.read_opt_string_field(rec, "doc")?;
        Ok(NextAction::Finished(CoreNode::ClassVar(Box::new(
            CoreClassVar {
                name,
                guard,
                opt,
                mutable,
                member_class,
                unused,
                doc,
                span,
            },
        ))))
    }

    fn finish_try<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        body: CoreExpr,
        catch_arg: Option<CoreArg>,
        handler: Option<CoreExpr>,
        finally_expr: Option<CoreExpr>,
    ) -> Result<NextAction<'a>, AstError> {
        if let Some(ref ca) = catch_arg {
            if ca.guard.is_some() {
                let raw_g = match rec_get(rec, "catchArg") {
                    Some(Value::Pickle(p)) => match p.payload() {
                        Value::Record(cr) => rec_get(cr, "guard"),
                        _ => None,
                    },
                    _ => None,
                }
                .expect("catchArg had guard");
                self.push_static("catchArg");
                self.push_static("guard");
                let err = err_field_form(
                    self.cur_path(),
                    "no such field (a `catchArg` has no guard)",
                    &self.got_value(raw_g),
                );
                self.pop_steps(2);
                return Err(err);
            }
            if ca.kind != CoreArgKind::Required || ca.name.is_none() || ca.doc.is_some() {
                let mut got = format!("one of kind `@{}`", ca.kind.as_str());
                if ca.name.is_none() {
                    got.push_str(" with no `name`");
                }
                if ca.doc.is_some() {
                    got.push_str(" with a `doc`");
                }
                self.push_static("catchArg");
                let err = err_field_form(
                    self.cur_path(),
                    "an `Arg` of kind `@required` with a `name` and no `doc`",
                    &got,
                );
                self.pop_steps(1);
                return Err(err);
            }
        }
        if handler.is_none() && (finally_expr.is_none() || catch_arg.is_some()) {
            return Err(err_missing_field(self.cur_path(), "Try", "handler"));
        }
        Ok(NextAction::Finished(CoreNode::Expr(CoreExpr::Try(
            Box::new(CoreTry {
                body: Box::new(body),
                catch_arg,
                handler: handler.map(Box::new),
                finally_expr: finally_expr.map(Box::new),
                span,
            }),
        ))))
    }

    fn advance_message_keywords<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: FlanStringAtom,
        args: Vec<CoreExpr>,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        let Some(kw_val) = rec_get(rec, "keywords") else {
            return Ok(NextAction::Finished(CoreNode::Expr(CoreExpr::Message(
                Box::new(CoreMessage {
                    name,
                    args,
                    keywords: Vec::new(),
                    span,
                }),
            ))));
        };
        self.push_static("keywords");
        let arr = match self.check_array_at_cur(kw_val, "an `array` of keyword pairs", false) {
            Ok(a) => a,
            Err(e) => {
                self.pop_steps(1);
                return Err(e);
            }
        };
        if arr.is_empty() || !arr.len().is_multiple_of(2) {
            let err = AstError::at_path(
                self.cur_path(),
                format!(
                    "Expected keyword pairs (an even number of elements); got {}.",
                    arr.len()
                ),
            );
            self.pop_steps(1);
            return Err(err);
        }
        self.pop_steps(1);
        self.step_message_keywords(
            rec,
            span,
            name,
            args,
            Vec::with_capacity(arr.len() / 2),
            HashSet::new(),
            arr,
            0,
            stack,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn step_message_keywords<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: FlanStringAtom,
        args: Vec<CoreExpr>,
        keywords: Vec<(FlanStringAtom, CoreExpr)>,
        mut seen_keys: HashSet<FlanStringAtom>,
        arr: &'a FabricArray,
        pair_idx: usize,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        if pair_idx >= arr.len() {
            return Ok(NextAction::Finished(CoreNode::Expr(CoreExpr::Message(
                Box::new(CoreMessage {
                    name,
                    args,
                    keywords,
                    span,
                }),
            ))));
        }
        let key_v = arr.get(pair_idx).expect("no holes");
        self.push_static("keywords");
        self.push_index(pair_idx);
        let key = match self.read_symbol_at_cur(key_v) {
            Ok(k) => k,
            Err(e) => {
                self.pop_steps(2);
                return Err(e);
            }
        };
        if !seen_keys.insert(key.clone()) {
            let err = AstError::at_path(
                self.cur_path(),
                format!(
                    "Cannot give the keyword argument `{}` twice.",
                    content_of_string(&key)
                ),
            );
            self.pop_steps(2);
            return Err(err);
        }
        self.pop_steps(1);
        let val_v = arr.get(pair_idx + 1).expect("even length, no holes");
        self.push_index(pair_idx + 1);
        stack.push(Frame::Node {
            pushed_steps: 2,
            state: NodeState::Message {
                rec,
                span,
                name,
                phase: MessagePhase::Keywords {
                    arr,
                    next_pair_idx: pair_idx + 2,
                    pending_key: key,
                },
                args,
                keywords,
                seen_keys,
            },
        });
        Ok(NextAction::ReadNode {
            value: val_v,
            want: Want::Expression,
            pushed_steps: 2,
        })
    }

    fn validate_function_args(&mut self, args: &[CoreArg]) -> Result<(), AstError> {
        let kind_rank = |k: CoreArgKind| -> u8 {
            match k {
                CoreArgKind::Required => 0,
                CoreArgKind::Opt => 1,
                CoreArgKind::Rest => 2,
                CoreArgKind::Keyword | CoreArgKind::OptKeyword => 3,
                CoreArgKind::KeywordRest => 4,
            }
        };
        let is_one_only =
            |k: CoreArgKind| -> bool { matches!(k, CoreArgKind::Rest | CoreArgKind::KeywordRest) };

        let mut names = HashSet::new();
        let mut keys = HashSet::new();
        let mut prev_kind: Option<CoreArgKind> = None;

        for (i, arg) in args.iter().enumerate() {
            if let Some(pk) = prev_kind {
                let rank = kind_rank(arg.kind);
                let prev_rank = kind_rank(pk);
                if rank < prev_rank || (rank == prev_rank && is_one_only(arg.kind)) {
                    self.push_static("args");
                    self.push_index(i);
                    let err = AstError::at_path(
                        self.cur_path(),
                        format!(
                            "Cannot put an argument of kind `@{}` after one of kind `@{}`.",
                            arg.kind.as_str(),
                            pk.as_str()
                        ),
                    );
                    self.pop_steps(2);
                    return Err(err);
                }
            }
            if let Some(ref n) = arg.name
                && !names.insert(n.clone())
            {
                self.push_static("args");
                self.push_index(i);
                let err = err_declared_twice(self.cur_path(), n);
                self.pop_steps(2);
                return Err(err);
            }
            if let Some(ref k) = arg.key
                && !keys.insert(k.clone())
            {
                self.push_static("args");
                self.push_index(i);
                let err = AstError::at_path(
                    self.cur_path(),
                    format!(
                        "Cannot declare the keyword argument `{}` twice.",
                        content_of_string(k)
                    ),
                );
                self.pop_steps(2);
                return Err(err);
            }
            prev_kind = Some(arg.kind);
        }
        Ok(())
    }

    fn advance_function_after_args<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: Option<FlanStringAtom>,
        args: Vec<CoreArg>,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        if let Some(rg_val) = rec_get(rec, "resultGuard") {
            self.push_static("resultGuard");
            stack.push(Frame::Node {
                pushed_steps: 1,
                state: NodeState::Function {
                    rec,
                    span,
                    name,
                    phase: FunctionPhase::ResultGuard,
                    args,
                    result_guard: None,
                },
            });
            return Ok(NextAction::ReadNode {
                value: rg_val,
                want: Want::ResultGuard,
                pushed_steps: 1,
            });
        }
        let expr_val = rec_get(rec, "expr").expect("required");
        self.push_static("expr");
        stack.push(Frame::Node {
            pushed_steps: 1,
            state: NodeState::Function {
                rec,
                span,
                name,
                phase: FunctionPhase::Expr,
                args,
                result_guard: None,
            },
        });
        Ok(NextAction::ReadNode {
            value: expr_val,
            want: Want::Expression,
            pushed_steps: 1,
        })
    }

    fn advance_block_funcs<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        breaker_name: Option<FlanStringAtom>,
        vars: Vec<CoreVarDef>,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        if let Some(funcs_val) = rec_get(rec, "funcs") {
            self.push_static("funcs");
            let arr = match self.check_array_at_cur(
                funcs_val,
                "a non-empty `array` of named `Function`s and `Class`es (or no such field)",
                true,
            ) {
                Ok(a) => a,
                Err(e) => {
                    self.pop_steps(1);
                    return Err(e);
                }
            };
            let first = arr.get(0).expect("non-empty, no holes");
            self.push_index(0);
            stack.push(Frame::Node {
                pushed_steps: 2,
                state: NodeState::Block {
                    rec,
                    span,
                    breaker_name,
                    phase: BlockPhase::Funcs { arr, next_idx: 1 },
                    vars,
                    funcs: Vec::with_capacity(arr.len()),
                    statements: Vec::new(),
                    result: None,
                },
            });
            return Ok(NextAction::ReadNode {
                value: first,
                want: Want::Definition,
                pushed_steps: 2,
            });
        }
        self.advance_block_statements(rec, span, breaker_name, vars, Vec::new(), stack)
    }

    fn advance_block_statements<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        breaker_name: Option<FlanStringAtom>,
        vars: Vec<CoreVarDef>,
        funcs: Vec<CoreBlockDef>,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        let mut names = HashSet::new();
        for (i, v) in vars.iter().enumerate() {
            if !names.insert(&v.name) {
                self.push_static("vars");
                self.push_index(i);
                let err = err_declared_twice(self.cur_path(), &v.name);
                self.pop_steps(2);
                return Err(err);
            }
        }
        for (i, f) in funcs.iter().enumerate() {
            let fname = f.name().expect("definition is named");
            if !names.insert(fname) {
                self.push_static("funcs");
                self.push_index(i);
                let err = err_declared_twice(self.cur_path(), fname);
                self.pop_steps(2);
                return Err(err);
            }
        }

        let stmts_val = rec_get(rec, "statements").expect("required");
        self.push_static("statements");
        let arr = match self.check_array_at_cur(
            stmts_val,
            "an `array` of expressions and `VarSet`s",
            false,
        ) {
            Ok(a) => a,
            Err(e) => {
                self.pop_steps(1);
                return Err(e);
            }
        };
        if !arr.is_empty() {
            let first = arr.get(0).expect("no holes");
            self.push_index(0);
            stack.push(Frame::Node {
                pushed_steps: 2,
                state: NodeState::Block {
                    rec,
                    span,
                    breaker_name,
                    phase: BlockPhase::Statements { arr, next_idx: 1 },
                    vars,
                    funcs,
                    statements: Vec::with_capacity(arr.len()),
                    result: None,
                },
            });
            return Ok(NextAction::ReadNode {
                value: first,
                want: Want::Statement,
                pushed_steps: 2,
            });
        }
        self.pop_steps(1);
        self.advance_block_result(rec, span, breaker_name, vars, funcs, Vec::new(), stack)
    }

    #[allow(clippy::too_many_arguments)]
    fn advance_block_result<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        breaker_name: Option<FlanStringAtom>,
        vars: Vec<CoreVarDef>,
        funcs: Vec<CoreBlockDef>,
        statements: Vec<CoreBlockStmt>,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        if let Some(res_val) = rec_get(rec, "result") {
            self.push_static("result");
            stack.push(Frame::Node {
                pushed_steps: 1,
                state: NodeState::Block {
                    rec,
                    span,
                    breaker_name,
                    phase: BlockPhase::Result,
                    vars,
                    funcs,
                    statements,
                    result: None,
                },
            });
            return Ok(NextAction::ReadNode {
                value: res_val,
                want: Want::Expression,
                pushed_steps: 1,
            });
        }
        self.finish_block(rec, span, breaker_name, vars, funcs, statements, None)
    }

    #[allow(clippy::too_many_arguments)]
    fn finish_block<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        breaker_name: Option<FlanStringAtom>,
        vars: Vec<CoreVarDef>,
        funcs: Vec<CoreBlockDef>,
        statements: Vec<CoreBlockStmt>,
        result: Option<Box<CoreExpr>>,
    ) -> Result<NextAction<'a>, AstError> {
        let result_opt = self.read_flag_field(rec, "resultOpt")?;
        if result_opt && result.is_none() {
            self.push_static("resultOpt");
            let err = err_field_form(
                self.cur_path(),
                "absent, in a block with no result",
                "`true`",
            );
            self.pop_steps(1);
            return Err(err);
        }
        Ok(NextAction::Finished(CoreNode::Expr(CoreExpr::Block(
            Box::new(CoreBlock {
                breaker_name,
                vars,
                funcs,
                statements,
                result,
                result_opt,
                span,
            }),
        ))))
    }

    // -----------------------------------------------------------------------
    // Class transitions (preserving exact JS `AstReader.#build('Class')` order)
    // -----------------------------------------------------------------------

    fn advance_class_instance_ctor<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: Option<FlanStringAtom>,
        instance_vars: Vec<CoreClassVar>,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        let ctor_val = rec_get(rec, "instanceConstructor").expect("required");
        self.push_static("instanceConstructor");
        stack.push(Frame::Node {
            pushed_steps: 1,
            state: NodeState::Class {
                rec,
                span,
                name,
                phase: ClassPhase::InstanceConstructor,
                instance_vars,
                instance_constructor: None,
                instance_methods: Vec::new(),
                instance_funcs: Vec::new(),
                static_vars: Vec::new(),
                static_constructor: None,
                static_methods: Vec::new(),
                static_funcs: Vec::new(),
                final_method_names: Vec::new(),
                static_final_method_names: Vec::new(),
                is_final: false,
                doc: None,
                names: HashSet::new(),
            },
        });
        Ok(NextAction::ReadNode {
            value: ctor_val,
            want: Want::UnnamedFunction,
            pushed_steps: 1,
        })
    }

    fn advance_class_instance_methods<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: Option<FlanStringAtom>,
        instance_vars: Vec<CoreClassVar>,
        instance_constructor: Option<Box<CoreFunction>>,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        if let Some(m_val) = rec_get(rec, "instanceMethods") {
            self.push_static("instanceMethods");
            let arr = match self.check_array_at_cur(
                m_val,
                "a non-empty `array` of named `Function`s (or no such field)",
                true,
            ) {
                Ok(a) => a,
                Err(e) => {
                    self.pop_steps(1);
                    return Err(e);
                }
            };
            let first = arr.get(0).expect("non-empty, no holes");
            self.push_index(0);
            stack.push(Frame::Node {
                pushed_steps: 2,
                state: NodeState::Class {
                    rec,
                    span,
                    name,
                    phase: ClassPhase::InstanceMethods { arr, next_idx: 1 },
                    instance_vars,
                    instance_constructor,
                    instance_methods: Vec::with_capacity(arr.len()),
                    instance_funcs: Vec::new(),
                    static_vars: Vec::new(),
                    static_constructor: None,
                    static_methods: Vec::new(),
                    static_funcs: Vec::new(),
                    final_method_names: Vec::new(),
                    static_final_method_names: Vec::new(),
                    is_final: false,
                    doc: None,
                    names: HashSet::new(),
                },
            });
            return Ok(NextAction::ReadNode {
                value: first,
                want: Want::NamedFunction,
                pushed_steps: 2,
            });
        }
        self.advance_class_instance_funcs(
            rec,
            span,
            name,
            instance_vars,
            instance_constructor,
            Vec::new(),
            stack,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn advance_class_instance_funcs<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: Option<FlanStringAtom>,
        instance_vars: Vec<CoreClassVar>,
        instance_constructor: Option<Box<CoreFunction>>,
        instance_methods: Vec<CoreFunction>,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        if let Some(f_val) = rec_get(rec, "instanceFuncs") {
            self.push_static("instanceFuncs");
            let arr = match self.check_array_at_cur(
                f_val,
                "a non-empty `array` of named `Function`s (or no such field)",
                true,
            ) {
                Ok(a) => a,
                Err(e) => {
                    self.pop_steps(1);
                    return Err(e);
                }
            };
            let first = arr.get(0).expect("non-empty, no holes");
            self.push_index(0);
            stack.push(Frame::Node {
                pushed_steps: 2,
                state: NodeState::Class {
                    rec,
                    span,
                    name,
                    phase: ClassPhase::InstanceFuncs { arr, next_idx: 1 },
                    instance_vars,
                    instance_constructor,
                    instance_methods,
                    instance_funcs: Vec::with_capacity(arr.len()),
                    static_vars: Vec::new(),
                    static_constructor: None,
                    static_methods: Vec::new(),
                    static_funcs: Vec::new(),
                    final_method_names: Vec::new(),
                    static_final_method_names: Vec::new(),
                    is_final: false,
                    doc: None,
                    names: HashSet::new(),
                },
            });
            return Ok(NextAction::ReadNode {
                value: first,
                want: Want::NamedFunction,
                pushed_steps: 2,
            });
        }
        self.advance_class_after_instance_funcs(
            rec,
            span,
            name,
            instance_vars,
            instance_constructor,
            instance_methods,
            Vec::new(),
            stack,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn advance_class_after_instance_funcs<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: Option<FlanStringAtom>,
        instance_vars: Vec<CoreClassVar>,
        instance_constructor: Option<Box<CoreFunction>>,
        instance_methods: Vec<CoreFunction>,
        instance_funcs: Vec<CoreFunction>,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        let mut names = HashSet::new();
        for (i, v) in instance_vars.iter().enumerate() {
            if !names.insert(v.name.clone()) {
                self.push_static("instanceVars");
                self.push_index(i);
                let err = err_declared_twice(self.cur_path(), &v.name);
                self.pop_steps(2);
                return Err(err);
            }
        }
        for (i, f) in instance_funcs.iter().enumerate() {
            let fname = f.name.as_ref().expect("named function");
            if !names.insert(fname.clone()) {
                self.push_static("instanceFuncs");
                self.push_index(i);
                let err = err_declared_twice(self.cur_path(), fname);
                self.pop_steps(2);
                return Err(err);
            }
        }

        if let Some(sv_val) = rec_get(rec, "staticVars") {
            self.push_static("staticVars");
            let arr = match self.check_array_at_cur(
                sv_val,
                "a non-empty `array` of `ClassVar`s (the static variables)",
                true,
            ) {
                Ok(a) => a,
                Err(e) => {
                    self.pop_steps(1);
                    return Err(e);
                }
            };
            let first = arr.get(0).expect("non-empty, no holes");
            self.push_index(0);
            stack.push(Frame::Node {
                pushed_steps: 2,
                state: NodeState::Class {
                    rec,
                    span,
                    name,
                    phase: ClassPhase::StaticVars { arr, next_idx: 1 },
                    instance_vars,
                    instance_constructor,
                    instance_methods,
                    instance_funcs,
                    static_vars: Vec::with_capacity(arr.len()),
                    static_constructor: None,
                    static_methods: Vec::new(),
                    static_funcs: Vec::new(),
                    final_method_names: Vec::new(),
                    static_final_method_names: Vec::new(),
                    is_final: false,
                    doc: None,
                    names,
                },
            });
            return Ok(NextAction::ReadNode {
                value: first,
                want: Want::ClassVar,
                pushed_steps: 2,
            });
        }
        self.advance_class_static_ctor(
            rec,
            span,
            name,
            instance_vars,
            instance_constructor,
            instance_methods,
            instance_funcs,
            Vec::new(),
            names,
            stack,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn advance_class_static_ctor<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: Option<FlanStringAtom>,
        instance_vars: Vec<CoreClassVar>,
        instance_constructor: Option<Box<CoreFunction>>,
        instance_methods: Vec<CoreFunction>,
        instance_funcs: Vec<CoreFunction>,
        static_vars: Vec<CoreClassVar>,
        names: HashSet<FlanStringAtom>,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        let sctor_val = rec_get(rec, "staticConstructor").expect("required");
        self.push_static("staticConstructor");
        stack.push(Frame::Node {
            pushed_steps: 1,
            state: NodeState::Class {
                rec,
                span,
                name,
                phase: ClassPhase::StaticConstructor,
                instance_vars,
                instance_constructor,
                instance_methods,
                instance_funcs,
                static_vars,
                static_constructor: None,
                static_methods: Vec::new(),
                static_funcs: Vec::new(),
                final_method_names: Vec::new(),
                static_final_method_names: Vec::new(),
                is_final: false,
                doc: None,
                names,
            },
        });
        Ok(NextAction::ReadNode {
            value: sctor_val,
            want: Want::UnnamedFunction,
            pushed_steps: 1,
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn advance_class_static_methods<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: Option<FlanStringAtom>,
        instance_vars: Vec<CoreClassVar>,
        instance_constructor: Option<Box<CoreFunction>>,
        instance_methods: Vec<CoreFunction>,
        instance_funcs: Vec<CoreFunction>,
        static_vars: Vec<CoreClassVar>,
        static_constructor: Option<Box<CoreFunction>>,
        names: HashSet<FlanStringAtom>,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        if let Some(sm_val) = rec_get(rec, "staticMethods") {
            self.push_static("staticMethods");
            let arr = match self.check_array_at_cur(
                sm_val,
                "a non-empty `array` of named `Function`s (or no such field)",
                true,
            ) {
                Ok(a) => a,
                Err(e) => {
                    self.pop_steps(1);
                    return Err(e);
                }
            };
            let first = arr.get(0).expect("non-empty, no holes");
            self.push_index(0);
            stack.push(Frame::Node {
                pushed_steps: 2,
                state: NodeState::Class {
                    rec,
                    span,
                    name,
                    phase: ClassPhase::StaticMethods { arr, next_idx: 1 },
                    instance_vars,
                    instance_constructor,
                    instance_methods,
                    instance_funcs,
                    static_vars,
                    static_constructor,
                    static_methods: Vec::with_capacity(arr.len()),
                    static_funcs: Vec::new(),
                    final_method_names: Vec::new(),
                    static_final_method_names: Vec::new(),
                    is_final: false,
                    doc: None,
                    names,
                },
            });
            return Ok(NextAction::ReadNode {
                value: first,
                want: Want::NamedFunction,
                pushed_steps: 2,
            });
        }
        self.advance_class_static_funcs(
            rec,
            span,
            name,
            instance_vars,
            instance_constructor,
            instance_methods,
            instance_funcs,
            static_vars,
            static_constructor,
            Vec::new(),
            names,
            stack,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn advance_class_static_funcs<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: Option<FlanStringAtom>,
        instance_vars: Vec<CoreClassVar>,
        instance_constructor: Option<Box<CoreFunction>>,
        instance_methods: Vec<CoreFunction>,
        instance_funcs: Vec<CoreFunction>,
        static_vars: Vec<CoreClassVar>,
        static_constructor: Option<Box<CoreFunction>>,
        static_methods: Vec<CoreFunction>,
        mut names: HashSet<FlanStringAtom>,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        if let Some(sf_val) = rec_get(rec, "staticFuncs") {
            self.push_static("staticFuncs");
            let arr = match self.check_array_at_cur(
                sf_val,
                "a non-empty `array` of named `Function`s (or no such field)",
                true,
            ) {
                Ok(a) => a,
                Err(e) => {
                    self.pop_steps(1);
                    return Err(e);
                }
            };
            let first = arr.get(0).expect("non-empty, no holes");
            self.push_index(0);
            stack.push(Frame::Node {
                pushed_steps: 2,
                state: NodeState::Class {
                    rec,
                    span,
                    name,
                    phase: ClassPhase::StaticFuncs { arr, next_idx: 1 },
                    instance_vars,
                    instance_constructor,
                    instance_methods,
                    instance_funcs,
                    static_vars,
                    static_constructor,
                    static_methods,
                    static_funcs: Vec::with_capacity(arr.len()),
                    final_method_names: Vec::new(),
                    static_final_method_names: Vec::new(),
                    is_final: false,
                    doc: None,
                    names,
                },
            });
            return Ok(NextAction::ReadNode {
                value: first,
                want: Want::NamedFunction,
                pushed_steps: 2,
            });
        }
        self.advance_class_after_static_funcs(
            rec,
            span,
            name,
            instance_vars,
            instance_constructor,
            instance_methods,
            instance_funcs,
            static_vars,
            static_constructor,
            static_methods,
            Vec::new(),
            &mut names,
            stack,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn advance_class_after_static_funcs<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        name: Option<FlanStringAtom>,
        instance_vars: Vec<CoreClassVar>,
        instance_constructor: Option<Box<CoreFunction>>,
        instance_methods: Vec<CoreFunction>,
        instance_funcs: Vec<CoreFunction>,
        static_vars: Vec<CoreClassVar>,
        static_constructor: Option<Box<CoreFunction>>,
        static_methods: Vec<CoreFunction>,
        static_funcs: Vec<CoreFunction>,
        names: &mut HashSet<FlanStringAtom>,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        let final_method_names =
            self.read_final_method_names(rec, "finalMethodNames", &instance_methods)?;
        let static_final_method_names =
            self.read_final_method_names(rec, "staticFinalMethodNames", &static_methods)?;

        for (i, v) in static_vars.iter().enumerate() {
            if !names.insert(v.name.clone()) {
                self.push_static("staticVars");
                self.push_index(i);
                let err = err_declared_twice(self.cur_path(), &v.name);
                self.pop_steps(2);
                return Err(err);
            }
        }
        for (i, f) in static_funcs.iter().enumerate() {
            let fname = f.name.as_ref().expect("named function");
            if !names.insert(fname.clone()) {
                self.push_static("staticFuncs");
                self.push_index(i);
                let err = err_declared_twice(self.cur_path(), fname);
                self.pop_steps(2);
                return Err(err);
            }
        }

        let is_final = self.read_flag_field(rec, "final")?;
        let doc = self.read_opt_string_field(rec, "doc")?;
        let sup_val = rec_get(rec, "superclass").expect("required");
        self.push_static("superclass");
        stack.push(Frame::Node {
            pushed_steps: 1,
            state: NodeState::Class {
                rec,
                span,
                name,
                phase: ClassPhase::Superclass,
                instance_vars,
                instance_constructor,
                instance_methods,
                instance_funcs,
                static_vars,
                static_constructor,
                static_methods,
                static_funcs,
                final_method_names,
                static_final_method_names,
                is_final,
                doc,
                names: HashSet::new(),
            },
        });
        Ok(NextAction::ReadNode {
            value: sup_val,
            want: Want::Expression,
            pushed_steps: 1,
        })
    }

    // -----------------------------------------------------------------------
    // Program transitions
    // -----------------------------------------------------------------------

    fn advance_program_module_exports<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        imports: Vec<CoreImport>,
        declared_names: HashSet<FlanStringAtom>,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        let Some(value) = rec_get(rec, "moduleExports") else {
            return self.advance_program_body(
                rec,
                span,
                imports,
                Vec::new(),
                declared_names,
                stack,
            );
        };
        self.push_static("moduleExports");
        let arr = self.check_array_at_cur(
            value,
            "a non-empty `array` of `ModuleExport`s (or no such field)",
            true,
        );
        self.pop_steps(1);
        let arr = arr?;
        Ok(self.next_module_export(
            arr,
            0,
            NodeState::Program {
                rec,
                span,
                phase: ProgramPhase::ModuleExports { arr, next_idx: 1 },
                imports,
                module_exports: Vec::with_capacity(arr.len()),
                declared_names,
            },
            stack,
        ))
    }

    /// Goes on to read one of a `Program`'s `moduleExports`, with what is then to
    /// be done.
    fn next_module_export<'a>(
        &mut self,
        arr: &'a FabricArray,
        idx: usize,
        state: NodeState<'a>,
        stack: &mut Vec<Frame<'a>>,
    ) -> NextAction<'a> {
        self.push_static("moduleExports");
        self.push_index(idx);
        stack.push(Frame::Node {
            pushed_steps: 2,
            state,
        });
        NextAction::ReadNode {
            value: arr.get(idx).expect("no holes"),
            want: Want::ModuleExport,
            pushed_steps: 2,
        }
    }

    fn advance_program_body<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        imports: Vec<CoreImport>,
        module_exports: Vec<CoreModuleExport>,
        declared_names: HashSet<FlanStringAtom>,
        stack: &mut Vec<Frame<'a>>,
    ) -> Result<NextAction<'a>, AstError> {
        let body_val = rec_get(rec, "body").expect("required");
        self.push_static("body");
        stack.push(Frame::Node {
            pushed_steps: 1,
            state: NodeState::Program {
                rec,
                span,
                phase: ProgramPhase::Body,
                imports,
                module_exports,
                declared_names,
            },
        });
        Ok(NextAction::ReadNode {
            value: body_val,
            want: Want::Expression,
            pushed_steps: 1,
        })
    }

    fn finish_program<'a>(
        &mut self,
        rec: &'a FabricRecord,
        span: Option<Span>,
        imports: Vec<CoreImport>,
        module_exports: Vec<CoreModuleExport>,
        declared_names: HashSet<FlanStringAtom>,
        body: CoreExpr,
    ) -> Result<NextAction<'a>, AstError> {
        let (free, uses_super) = free_vars_of_core_expr(&body);
        let namespaces: HashSet<&FlanStringAtom> = imports
            .iter()
            .filter_map(|imp| imp.namespace.as_ref())
            .collect();

        if !namespaces.is_empty()
            && let Some(used) = free.iter().find(|n| namespaces.contains(n))
        {
            self.push_static("body");
            let shown = reference_text_of(used);
            let err = AstError::at_path(
                self.cur_path(),
                format!(
                    "Cannot use namespace `{shown}` as a value; name one of its bindings, `{shown}.<name>`."
                ),
            );
            self.pop_steps(1);
            return Err(err);
        }

        if free.iter().any(|n| n.as_ascii() == Some(CLASS_NAME)) {
            self.push_static("body");
            let err = AstError::at_path(
                self.cur_path(),
                "Cannot use `class.<name>` outside a class's body.",
            );
            self.pop_steps(1);
            return Err(err);
        }

        if uses_super {
            self.push_static("body");
            let err = AstError::at_path(
                self.cur_path(),
                "Cannot use `super` outside a class's body.",
            );
            self.pop_steps(1);
            return Err(err);
        }

        for top_name in top_names_of_core_expr(&body) {
            if declared_names.contains(top_name)
                || top_name.as_ascii().is_some_and(is_universal_prelude_name)
            {
                self.push_static("body");
                let err = err_declared_twice(self.cur_path(), top_name);
                self.pop_steps(1);
                return Err(err);
            }
        }

        let mut all_imports = universal_prelude_imports_of_used(&free, &declared_names);
        all_imports.extend(imports);

        let exports = self.read_program_exports(rec, &body)?;
        let project = self.read_project(rec)?;
        if project.is_some() && !exports.is_empty() {
            self.push_static("project");
            let err = AstError::at_path(self.cur_path(), NotInProject::Module.message());
            self.pop_steps(1);
            return Err(err);
        }
        let doc = self.read_opt_string_field(rec, "doc")?;

        Ok(NextAction::Finished(CoreNode::Program(Box::new(
            CoreProgram {
                project,
                imports: all_imports,
                module_exports,
                body: Box::new(body),
                exports,
                doc,
                span,
                deferred_class_problems: Vec::new(),
                deferred_unused_problems: Vec::new(),
            },
        ))))
    }
}

// ---------------------------------------------------------------------------
// Iterative helpers: `top_names_of_core_expr`, `export_problem_of_core`,
// `has_top_result`, `check_void_function`, `free_vars_of_core_expr`
// ---------------------------------------------------------------------------

fn top_names_of_core_expr(body: &CoreExpr) -> Vec<&FlanStringAtom> {
    let mut result = Vec::new();
    let block_expr = match body {
        CoreExpr::Function(f)
            if f.args
                .first()
                .and_then(|a| a.name.as_ref())
                .and_then(FlanStringAtom::as_ascii)
                == Some("emit result") =>
        {
            for a in &f.args {
                if let Some(ref n) = a.name {
                    result.push(n);
                }
            }
            f.expr.as_ref()
        }
        other => other,
    };
    if let CoreExpr::Block(b) = block_expr {
        for v in &b.vars {
            result.push(&v.name);
        }
        for f in &b.funcs {
            if let Some(n) = f.name() {
                result.push(n);
            }
        }
    }
    result
}

enum TopDef<'a> {
    Var(&'a CoreVarDef),
    Func(&'a CoreBlockDef),
}

impl<'a> TopDef<'a> {
    fn name(&self) -> &'a FlanStringAtom {
        match self {
            Self::Var(v) => &v.name,
            Self::Func(f) => f.name().expect("block def is named"),
        }
    }
}

fn top_level_definitions(block: &CoreBlock) -> Vec<TopDef<'_>> {
    let mut defs = Vec::new();
    let mut cur = block;
    loop {
        for v in &cur.vars {
            defs.push(TopDef::Var(v));
        }
        for f in &cur.funcs {
            defs.push(TopDef::Func(f));
        }
        match cur.nested_top_level_block() {
            Some(next) => cur = next,
            None => break,
        }
    }
    defs
}

fn export_problem_of_core(
    body: &CoreExpr,
    exports: &[FlanStringAtom],
) -> Option<(usize, FlanStringAtom, &'static str)> {
    if exports.is_empty() {
        return None;
    }
    let defs = match body {
        CoreExpr::Block(b) => top_level_definitions(b),
        _ => Vec::new(),
    };
    let mut seen = HashSet::new();
    for (index, name) in exports.iter().enumerate() {
        let found = defs.iter().find(|d| d.name() == name);
        let problem = if seen.contains(name) {
            Some("is exported twice")
        } else if found.is_none() {
            Some("is not defined at the program's top level")
        } else if matches!(found, Some(TopDef::Var(v)) if v.mutable) {
            Some("is a `let`, which cannot be exported")
        } else if matches!(found, Some(TopDef::Var(v)) if v.opt) {
            Some("is an optional declaration, which cannot be exported")
        } else {
            None
        };
        if let Some(p) = problem {
            return Some((index, name.clone(), p));
        }
        seen.insert(name);
    }
    None
}

/// Returns whether a program's body has a result at its top level, or is not a
/// block at all (JS `Program.hasTopResult`).
pub fn has_top_result(body: &CoreExpr) -> bool {
    let CoreExpr::Block(b) = body else {
        return true;
    };
    has_top_result_block(b)
}

fn has_top_result_block(mut cur: &CoreBlock) -> bool {
    while let Some(next) = cur.nested_top_level_block() {
        cur = next;
    }
    cur.result.is_some()
}

/// Iterative check for a `Function` whose `resultGuard` is `VoidGuard`
/// (`AstReader.#checkVoidFunction`).
fn check_void_function(body: &CoreExpr, base_path: Option<&[PathStep]>) -> Result<(), AstError> {
    let CoreExpr::Block(b) = body else {
        return Err(AstError::at_path(
            base_path,
            "Cannot give a result in this function.",
        ));
    };

    let return_breaker = FlanStringAtom::from("break return");

    match b.breaker_name.as_ref() {
        None => {
            if b.result.is_some() {
                let mut p = base_path.map(|s| s.to_vec());
                if let Some(ref mut v) = p {
                    v.push(PathStep::Static("result"));
                }
                return Err(AstError::at_path(
                    p.as_deref(),
                    "Cannot give a result in this function.",
                ));
            }
            return Ok(());
        }
        Some(bn) if bn != &return_breaker => {
            return Err(AstError::at_path(
                base_path,
                "Cannot give a result in this function.",
            ));
        }
        Some(_) => {}
    }

    if let Some(ref res) = b.result {
        let mut rp = base_path.map(|s| s.to_vec());
        if let Some(ref mut v) = rp {
            v.push(PathStep::Static("result"));
        }
        match res.as_ref() {
            CoreExpr::Block(inner_b) if inner_b.breaker_name.is_none() => {
                if inner_b.result.is_some() {
                    if let Some(ref mut v) = rp {
                        v.push(PathStep::Static("result"));
                    }
                    return Err(AstError::at_path(
                        rp.as_deref(),
                        "Cannot give a result in this function.",
                    ));
                }
            }
            _ => {
                return Err(AstError::at_path(
                    rp.as_deref(),
                    "Cannot give a result in this function.",
                ));
            }
        }
    }

    // Check whether `break return` is shadowed by `b.vars` or `b.funcs` itself.
    let shadowed_at_root = b.vars.iter().any(|v| v.name == return_breaker)
        || b.funcs.iter().any(|f| f.name() == Some(&return_breaker));
    if shadowed_at_root {
        return Ok(());
    }

    // Iterative walk over `b`'s parts (matching `AstReader.#checkVoidFunction`
    // + `AstWalk.firstOf`), tracking `return_breaker` shadowing depth and path.
    enum Work<'a> {
        Expr(&'a CoreExpr),
        Func(&'a CoreFunction, bool), // (fn, binds_own_name)
        Class(&'a CoreClass),
        Stmt(&'a CoreBlockStmt),
        VarRef(&'a CoreVarRef),
        ResultGuard(&'a CoreResultGuard),
        PushShadow,
        PopShadow,
        PushStep(PathStep),
        PopSteps(usize),
    }

    let track = base_path.is_some();
    let mut cur_path: Vec<PathStep> = base_path.map(|s| s.to_vec()).unwrap_or_default();
    let mut shadow_depth: usize = 0;
    let mut stack: Vec<Work<'_>> = Vec::new();

    fn push_child_steps<'a>(
        track: bool,
        stack: &mut Vec<Work<'a>>,
        steps: &[PathStep],
        work: Work<'a>,
    ) {
        if track && !steps.is_empty() {
            stack.push(Work::PopSteps(steps.len()));
            stack.push(work);
            for s in steps.iter().rev() {
                stack.push(Work::PushStep(s.clone()));
            }
        } else {
            stack.push(work);
        }
    }

    // Push `b`'s parts in reverse so we visit in exact JS order:
    // vars[i].guard, vars[i].expr, funcs[i], statements[i], result.
    if let Some(ref res) = b.result {
        push_child_steps(
            track,
            &mut stack,
            &[PathStep::Static("result")],
            Work::Expr(res),
        );
    }
    for (i, st) in b.statements.iter().enumerate().rev() {
        push_child_steps(
            track,
            &mut stack,
            &[PathStep::Static("statements"), PathStep::Index(i)],
            Work::Stmt(st),
        );
    }
    for (i, f) in b.funcs.iter().enumerate().rev() {
        let w = match f {
            CoreBlockDef::Function(fn_node) => Work::Func(fn_node, true),
            CoreBlockDef::Class(cls) => Work::Class(cls),
        };
        push_child_steps(
            track,
            &mut stack,
            &[PathStep::Static("funcs"), PathStep::Index(i)],
            w,
        );
    }
    for (i, v) in b.vars.iter().enumerate().rev() {
        push_child_steps(
            track,
            &mut stack,
            &[
                PathStep::Static("vars"),
                PathStep::Index(i),
                PathStep::Static("expr"),
            ],
            Work::Expr(&v.expr),
        );
        if let Some(ref g) = v.guard {
            push_child_steps(
                track,
                &mut stack,
                &[
                    PathStep::Static("vars"),
                    PathStep::Index(i),
                    PathStep::Static("guard"),
                ],
                Work::VarRef(g),
            );
        }
    }

    while let Some(item) = stack.pop() {
        match item {
            Work::PushShadow => shadow_depth += 1,
            Work::PopShadow => shadow_depth -= 1,
            Work::PushStep(s) => cur_path.push(s),
            Work::PopSteps(n) => {
                let nl = cur_path.len().saturating_sub(n);
                cur_path.truncate(nl);
            }
            Work::VarRef(vr) => {
                if shadow_depth == 0 && vr.name == return_breaker {
                    return Err(AstError::at_path(
                        track.then_some(cur_path.as_slice()),
                        "Cannot return a value from this function.",
                    ));
                }
            }
            Work::ResultGuard(rg) => match rg {
                CoreResultGuard::VarRef(v) => stack.push(Work::VarRef(v)),
                CoreResultGuard::OptionalGuard(og) => {
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("guard")],
                        Work::VarRef(&og.guard),
                    );
                }
                CoreResultGuard::VoidGuard(_) => {}
            },
            Work::Stmt(st) => match st {
                CoreBlockStmt::Expr(e) => stack.push(Work::Expr(e)),
                CoreBlockStmt::VarSet(vs) => {
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("expr")],
                        Work::Expr(&vs.expr),
                    );
                }
            },
            Work::Func(f, binds_own) => {
                let shadows_rb = f
                    .args
                    .iter()
                    .any(|a| a.name.as_ref() == Some(&return_breaker))
                    || (binds_own && f.name.as_ref() == Some(&return_breaker));
                if shadows_rb {
                    stack.push(Work::PopShadow);
                }
                push_child_steps(
                    track,
                    &mut stack,
                    &[PathStep::Static("expr")],
                    Work::Expr(&f.expr),
                );
                if shadows_rb {
                    stack.push(Work::PushShadow);
                }
                if let Some(ref rg) = f.result_guard {
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("resultGuard")],
                        Work::ResultGuard(rg),
                    );
                }
                for (i, a) in f.args.iter().enumerate().rev() {
                    if let Some(ref g) = a.guard {
                        push_child_steps(
                            track,
                            &mut stack,
                            &[
                                PathStep::Static("args"),
                                PathStep::Index(i),
                                PathStep::Static("guard"),
                            ],
                            Work::VarRef(g),
                        );
                    }
                }
            }
            Work::Class(c) => {
                let shadows_rb = c.name.as_ref() == Some(&return_breaker)
                    || c.instance_vars.iter().any(|v| v.name == return_breaker)
                    || c.instance_funcs
                        .iter()
                        .any(|f| f.name.as_ref() == Some(&return_breaker))
                    || c.static_vars.iter().any(|v| v.name == return_breaker)
                    || c.static_funcs
                        .iter()
                        .any(|f| f.name.as_ref() == Some(&return_breaker));
                if shadows_rb {
                    stack.push(Work::PopShadow);
                }
                if c.has_statics() {
                    for (i, f) in c.static_funcs.iter().enumerate().rev() {
                        push_child_steps(
                            track,
                            &mut stack,
                            &[PathStep::Static("staticFuncs"), PathStep::Index(i)],
                            Work::Func(f, false),
                        );
                    }
                    for (i, m) in c.static_methods.iter().enumerate().rev() {
                        push_child_steps(
                            track,
                            &mut stack,
                            &[PathStep::Static("staticMethods"), PathStep::Index(i)],
                            Work::Func(m, false),
                        );
                    }
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("staticConstructor")],
                        Work::Func(&c.static_constructor, false),
                    );
                    for (i, v) in c.static_vars.iter().enumerate().rev() {
                        if let Some(ref g) = v.guard {
                            push_child_steps(
                                track,
                                &mut stack,
                                &[
                                    PathStep::Static("staticVars"),
                                    PathStep::Index(i),
                                    PathStep::Static("guard"),
                                ],
                                Work::VarRef(g),
                            );
                        }
                    }
                }
                for (i, f) in c.instance_funcs.iter().enumerate().rev() {
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("instanceFuncs"), PathStep::Index(i)],
                        Work::Func(f, false),
                    );
                }
                for (i, m) in c.instance_methods.iter().enumerate().rev() {
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("instanceMethods"), PathStep::Index(i)],
                        Work::Func(m, false),
                    );
                }
                push_child_steps(
                    track,
                    &mut stack,
                    &[PathStep::Static("instanceConstructor")],
                    Work::Func(&c.instance_constructor, false),
                );
                for (i, v) in c.instance_vars.iter().enumerate().rev() {
                    if let Some(ref g) = v.guard {
                        push_child_steps(
                            track,
                            &mut stack,
                            &[
                                PathStep::Static("instanceVars"),
                                PathStep::Index(i),
                                PathStep::Static("guard"),
                            ],
                            Work::VarRef(g),
                        );
                    }
                }
                if shadows_rb {
                    stack.push(Work::PushShadow);
                }
                push_child_steps(
                    track,
                    &mut stack,
                    &[PathStep::Static("superclass")],
                    Work::Expr(&c.superclass),
                );
            }
            Work::Expr(expr) => match expr {
                CoreExpr::Call(c) => {
                    if shadow_depth == 0
                        && matches!(c.target.as_ref(), CoreExpr::VarRef(vr) if vr.name == return_breaker)
                    {
                        let is_bare_return = matches!(
                            c.message.as_ref(),
                            CoreExpr::Message(m)
                                if m.name.as_ascii() == Some("break")
                                    && m.args.is_empty()
                                    && m.keywords.is_empty()
                        );
                        if is_bare_return {
                            continue;
                        }
                        return Err(AstError::at_path(
                            track.then_some(cur_path.as_slice()),
                            "Cannot return a value from this function.",
                        ));
                    }
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("message")],
                        Work::Expr(&c.message),
                    );
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("target")],
                        Work::Expr(&c.target),
                    );
                }
                CoreExpr::VarRef(vr) => {
                    if shadow_depth == 0 && vr.name == return_breaker {
                        return Err(AstError::at_path(
                            track.then_some(cur_path.as_slice()),
                            "Cannot return a value from this function.",
                        ));
                    }
                }
                CoreExpr::Literal(_) | CoreExpr::Intrinsics | CoreExpr::Super(_) => {}
                CoreExpr::Message(m) => {
                    for (i, (_, v)) in m.keywords.iter().enumerate().rev() {
                        push_child_steps(
                            track,
                            &mut stack,
                            &[PathStep::Static("keywords"), PathStep::Index(i * 2 + 1)],
                            Work::Expr(v),
                        );
                    }
                    for (i, a) in m.args.iter().enumerate().rev() {
                        push_child_steps(
                            track,
                            &mut stack,
                            &[PathStep::Static("args"), PathStep::Index(i)],
                            Work::Expr(a),
                        );
                    }
                }
                CoreExpr::Block(blk) => {
                    let shadows_rb = blk.breaker_name.as_ref() == Some(&return_breaker)
                        || blk.vars.iter().any(|v| v.name == return_breaker)
                        || blk.funcs.iter().any(|f| f.name() == Some(&return_breaker));
                    if shadows_rb {
                        stack.push(Work::PopShadow);
                    }
                    if let Some(ref res) = blk.result {
                        push_child_steps(
                            track,
                            &mut stack,
                            &[PathStep::Static("result")],
                            Work::Expr(res),
                        );
                    }
                    for (i, st) in blk.statements.iter().enumerate().rev() {
                        push_child_steps(
                            track,
                            &mut stack,
                            &[PathStep::Static("statements"), PathStep::Index(i)],
                            Work::Stmt(st),
                        );
                    }
                    for (i, f) in blk.funcs.iter().enumerate().rev() {
                        let w = match f {
                            CoreBlockDef::Function(fn_node) => Work::Func(fn_node, true),
                            CoreBlockDef::Class(cls) => Work::Class(cls),
                        };
                        push_child_steps(
                            track,
                            &mut stack,
                            &[PathStep::Static("funcs"), PathStep::Index(i)],
                            w,
                        );
                    }
                    for (i, v) in blk.vars.iter().enumerate().rev() {
                        push_child_steps(
                            track,
                            &mut stack,
                            &[
                                PathStep::Static("vars"),
                                PathStep::Index(i),
                                PathStep::Static("expr"),
                            ],
                            Work::Expr(&v.expr),
                        );
                        if let Some(ref g) = v.guard {
                            push_child_steps(
                                track,
                                &mut stack,
                                &[
                                    PathStep::Static("vars"),
                                    PathStep::Index(i),
                                    PathStep::Static("guard"),
                                ],
                                Work::VarRef(g),
                            );
                        }
                    }
                    if shadows_rb {
                        stack.push(Work::PushShadow);
                    }
                }
                CoreExpr::If(i) => {
                    if let Some(ref eb) = i.else_branch {
                        push_child_steps(
                            track,
                            &mut stack,
                            &[PathStep::Static("else")],
                            Work::Expr(eb),
                        );
                    }
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("then")],
                        Work::Expr(&i.then_branch),
                    );
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("test")],
                        Work::Expr(&i.test),
                    );
                }
                CoreExpr::Loop(l) => {
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("expr")],
                        Work::Expr(&l.expr),
                    );
                }
                CoreExpr::IsVoid(iv) => {
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("expr")],
                        Work::Expr(&iv.expr),
                    );
                }
                CoreExpr::GuardCheck(gc) => {
                    let steps = [PathStep::Static("guard"), PathStep::Static("guard")];
                    let used = if gc.guard.optional().is_some() { 2 } else { 1 };
                    push_child_steps(
                        track,
                        &mut stack,
                        &steps[..used],
                        Work::VarRef(gc.guard.var_ref()),
                    );
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("expr")],
                        Work::Expr(&gc.expr),
                    );
                }
                CoreExpr::StaticRef(sr) => {
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("target")],
                        Work::Expr(&sr.target),
                    );
                }
                CoreExpr::SuperConstruct(sc) => {
                    if let Some(ref kw) = sc.keywords {
                        push_child_steps(
                            track,
                            &mut stack,
                            &[PathStep::Static("keywords")],
                            Work::Expr(kw),
                        );
                    }
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("args")],
                        Work::Expr(&sc.args),
                    );
                }
                CoreExpr::Throw(t) => {
                    if let Some(ref kw) = t.keywords {
                        push_child_steps(
                            track,
                            &mut stack,
                            &[PathStep::Static("keywords")],
                            Work::Expr(kw),
                        );
                    }
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("problem")],
                        Work::Expr(&t.problem),
                    );
                }
                CoreExpr::Try(t) => {
                    if let Some(ref fin) = t.finally_expr {
                        push_child_steps(
                            track,
                            &mut stack,
                            &[PathStep::Static("finally")],
                            Work::Expr(fin),
                        );
                    }
                    if let Some(ref h) = t.handler {
                        let shadows_rb = t.catch_arg.as_ref().and_then(|a| a.name.as_ref())
                            == Some(&return_breaker);
                        if shadows_rb {
                            stack.push(Work::PopShadow);
                        }
                        push_child_steps(
                            track,
                            &mut stack,
                            &[PathStep::Static("handler")],
                            Work::Expr(h),
                        );
                        if shadows_rb {
                            stack.push(Work::PushShadow);
                        }
                    }
                    push_child_steps(
                        track,
                        &mut stack,
                        &[PathStep::Static("body")],
                        Work::Expr(&t.body),
                    );
                }
                CoreExpr::VoidWrangler(vw) => {
                    for (i, op) in vw.operands.iter().enumerate().rev() {
                        push_child_steps(
                            track,
                            &mut stack,
                            &[PathStep::Static("operands"), PathStep::Index(i)],
                            Work::Expr(op),
                        );
                    }
                }
                CoreExpr::Function(f) => stack.push(Work::Func(f, true)),
                CoreExpr::Class(c) => stack.push(Work::Class(c)),
            },
        }
    }

    Ok(())
}

/// Iteratively computes the free variables of `root` in order of first
/// appearance, and whether it uses `super` outside the code of every class in
/// it, matching JS `FreeVariables.usesOf(node)`.
pub fn free_vars_of_core_expr(root: &CoreExpr) -> (Vec<FlanStringAtom>, bool) {
    enum Work<'a> {
        Expr(&'a CoreExpr),
        Func(&'a CoreFunction, bool), // (fn, binds_own_name)
        Class(&'a CoreClass),
        Stmt(&'a CoreBlockStmt),
        VarName(FlanStringAtom),
        Bind(FlanStringAtom),
        Unbind(FlanStringAtom),
        EnterClass,
        LeaveClass,
    }

    let mut class_depth: usize = 0;
    let mut uses_super = false;
    let mut bound: HashMap<FlanStringAtom, usize> = HashMap::new();
    let mut seen: HashSet<FlanStringAtom> = HashSet::new();
    let mut out: Vec<FlanStringAtom> = Vec::new();
    let mut stack: Vec<Work<'_>> = vec![Work::Expr(root)];

    let mut record = |name: FlanStringAtom, bound: &HashMap<FlanStringAtom, usize>| {
        if bound.get(&name).copied().unwrap_or(0) == 0 && seen.insert(name.clone()) {
            out.push(name);
        }
    };

    while let Some(item) = stack.pop() {
        match item {
            Work::Bind(n) => {
                *bound.entry(n).or_insert(0) += 1;
            }
            Work::Unbind(n) => {
                if let Some(c) = bound.get_mut(&n) {
                    *c -= 1;
                    if *c == 0 {
                        bound.remove(&n);
                    }
                }
            }
            Work::EnterClass => class_depth += 1,
            Work::LeaveClass => class_depth -= 1,
            Work::VarName(n) => record(n, &bound),
            Work::Stmt(st) => match st {
                CoreBlockStmt::Expr(e) => stack.push(Work::Expr(e)),
                CoreBlockStmt::VarSet(vs) => {
                    // JS `FreeVariables`: `this.#add(node.expr)`, then `node.name`.
                    stack.push(Work::VarName(vs.name.clone()));
                    stack.push(Work::Expr(&vs.expr));
                }
            },
            Work::Func(f, binds_own) => {
                let mut f_bound: Vec<FlanStringAtom> =
                    f.args.iter().filter_map(|a| a.name.clone()).collect();
                if binds_own {
                    f_bound.push(
                        f.name
                            .clone()
                            .unwrap_or_else(|| FlanStringAtom::from("(anonymous)")),
                    );
                }
                for n in &f_bound {
                    stack.push(Work::Unbind(n.clone()));
                }
                stack.push(Work::Expr(&f.expr));
                for n in f_bound.into_iter().rev() {
                    stack.push(Work::Bind(n));
                }
                // Guards resolve in outer scope before `f_bound`.
                if let Some(rg) = f.result_guard_ref() {
                    stack.push(Work::VarName(rg.name.clone()));
                }
                for a in f.args.iter().rev() {
                    if let Some(ref g) = a.guard {
                        stack.push(Work::VarName(g.name.clone()));
                    }
                }
            }
            Work::Class(c) => {
                let mut c_bound: Vec<FlanStringAtom> = vec![
                    FlanStringAtom::from(THIS_NAME),
                    FlanStringAtom::from(CLASS_NAME),
                    c.own_name(),
                ];
                for v in &c.instance_vars {
                    c_bound.push(v.name.clone());
                }
                for f in &c.instance_funcs {
                    if let Some(ref n) = f.name {
                        c_bound.push(n.clone());
                    }
                }
                for v in &c.static_vars {
                    c_bound.push(v.name.clone());
                }
                for f in &c.static_funcs {
                    if let Some(ref n) = f.name {
                        c_bound.push(n.clone());
                    }
                }
                stack.push(Work::LeaveClass);
                for n in &c_bound {
                    stack.push(Work::Unbind(n.clone()));
                }
                // Reverse of JS `FreeVariables` order:
                // instanceVars guards, staticVars guards, instanceConstructor,
                // staticConstructor, instanceMethods, instanceFuncs,
                // staticMethods, staticFuncs.
                for f in c.static_funcs.iter().rev() {
                    stack.push(Work::Func(f, false));
                }
                for m in c.static_methods.iter().rev() {
                    stack.push(Work::Func(m, false));
                }
                for f in c.instance_funcs.iter().rev() {
                    stack.push(Work::Func(f, false));
                }
                for m in c.instance_methods.iter().rev() {
                    stack.push(Work::Func(m, false));
                }
                stack.push(Work::Func(&c.static_constructor, false));
                stack.push(Work::Func(&c.instance_constructor, false));
                for v in c.static_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        stack.push(Work::VarName(g.name.clone()));
                    }
                }
                for v in c.instance_vars.iter().rev() {
                    if let Some(ref g) = v.guard {
                        stack.push(Work::VarName(g.name.clone()));
                    }
                }
                for n in c_bound.into_iter().rev() {
                    stack.push(Work::Bind(n));
                }
                stack.push(Work::EnterClass);
                // Superclass resolves in outer scope.
                stack.push(Work::Expr(&c.superclass));
            }
            Work::Expr(expr) => match expr {
                CoreExpr::Literal(_) | CoreExpr::Intrinsics => {}
                CoreExpr::VarRef(vr) => record(vr.name.clone(), &bound),
                CoreExpr::Call(c) => {
                    stack.push(Work::Expr(&c.message));
                    stack.push(Work::Expr(&c.target));
                }
                CoreExpr::Message(m) => {
                    for (_, v) in m.keywords.iter().rev() {
                        stack.push(Work::Expr(v));
                    }
                    for a in m.args.iter().rev() {
                        stack.push(Work::Expr(a));
                    }
                }
                CoreExpr::VoidWrangler(vw) => {
                    for op in vw.operands.iter().rev() {
                        stack.push(Work::Expr(op));
                    }
                }
                CoreExpr::Block(b) => {
                    if let Some(ref bn) = b.breaker_name {
                        stack.push(Work::Unbind(bn.clone()));
                    }
                    for f in &b.funcs {
                        if let Some(n) = f.name() {
                            stack.push(Work::Unbind(n.clone()));
                        }
                    }
                    for v in &b.vars {
                        stack.push(Work::Unbind(v.name.clone()));
                    }
                    if let Some(ref res) = b.result {
                        stack.push(Work::Expr(res));
                    }
                    for st in b.statements.iter().rev() {
                        stack.push(Work::Stmt(st));
                    }
                    for f in b.funcs.iter().rev() {
                        match f {
                            CoreBlockDef::Function(fn_node) => {
                                stack.push(Work::Func(fn_node, true))
                            }
                            CoreBlockDef::Class(cls) => stack.push(Work::Class(cls)),
                        }
                    }
                    for f in b.funcs.iter().rev() {
                        if let Some(n) = f.name() {
                            stack.push(Work::Bind(n.clone()));
                        }
                    }
                    // Each `v` binds its name AFTER its own guard and expr.
                    for v in b.vars.iter().rev() {
                        stack.push(Work::Bind(v.name.clone()));
                        stack.push(Work::Expr(&v.expr));
                        if let Some(ref g) = v.guard {
                            stack.push(Work::VarName(g.name.clone()));
                        }
                    }
                    if let Some(ref bn) = b.breaker_name {
                        stack.push(Work::Bind(bn.clone()));
                    }
                }
                CoreExpr::If(i) => {
                    if let Some(ref eb) = i.else_branch {
                        stack.push(Work::Expr(eb));
                    }
                    stack.push(Work::Expr(&i.then_branch));
                    stack.push(Work::Expr(&i.test));
                }
                CoreExpr::Loop(l) => stack.push(Work::Expr(&l.expr)),
                CoreExpr::IsVoid(iv) => stack.push(Work::Expr(&iv.expr)),
                CoreExpr::GuardCheck(gc) => {
                    stack.push(Work::VarName(gc.guard.var_ref().name.clone()));
                    stack.push(Work::Expr(&gc.expr));
                }
                CoreExpr::StaticRef(sr) => stack.push(Work::Expr(&sr.target)),
                CoreExpr::Super(_) => uses_super |= class_depth == 0,
                CoreExpr::SuperConstruct(sc) => {
                    if let Some(ref kw) = sc.keywords {
                        stack.push(Work::Expr(kw));
                    }
                    stack.push(Work::Expr(&sc.args));
                    uses_super |= class_depth == 0;
                }
                CoreExpr::Throw(t) => {
                    if let Some(ref kw) = t.keywords {
                        stack.push(Work::Expr(kw));
                    }
                    stack.push(Work::Expr(&t.problem));
                }
                CoreExpr::Try(t) => {
                    if let Some(ref fin) = t.finally_expr {
                        stack.push(Work::Expr(fin));
                    }
                    if let Some(ref h) = t.handler {
                        if let Some(cn) = t.catch_arg.as_ref().and_then(|a| a.name.clone()) {
                            stack.push(Work::Unbind(cn.clone()));
                            stack.push(Work::Expr(h));
                            stack.push(Work::Bind(cn));
                        } else {
                            stack.push(Work::Expr(h));
                        }
                    }
                    stack.push(Work::Expr(&t.body));
                }
                CoreExpr::Function(f) => stack.push(Work::Func(f, true)),
                CoreExpr::Class(c) => stack.push(Work::Class(c)),
            },
        }
    }

    (out, uses_super)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core_ast::{core_expr_to_value, core_program_to_value};

    #[test]
    fn round_trips_deep_ast_iteratively_on_1mib_stack() {
        let handle = std::thread::Builder::new()
            .stack_size(1024 * 1024)
            .spawn(|| {
                let mut expr = CoreExpr::Literal(Box::new(CoreLiteral {
                    value: Value::int(1i64),
                    span: Some(Span {
                        path: None,
                        start: Some(0),
                        length: Some(1),
                    }),
                }));
                for _ in 0..8_000 {
                    expr = CoreExpr::Call(Box::new(CoreCall {
                        target: Box::new(expr),
                        message: Box::new(CoreExpr::Message(Box::new(CoreMessage {
                            name: "op !".into(),
                            args: Vec::new(),
                            keywords: Vec::new(),
                            span: None,
                        }))),
                        span: None,
                    }));
                }
                let prog = CoreProgram {
                    project: None,
                    imports: Vec::new(),
                    module_exports: Vec::new(),
                    body: Box::new(expr),
                    exports: Vec::new(),
                    doc: None,
                    span: Some(Span {
                        path: Some("deep.flan".to_string()),
                        start: Some(0),
                        length: Some(1),
                    }),
                    deferred_class_problems: Vec::new(),
                    deferred_unused_problems: Vec::new(),
                };
                let val = core_program_to_value(&prog).expect("serialize");
                let back = read_program_structure(&val).expect("read back");
                let val2 = core_program_to_value(&back).expect("re-serialize");
                assert!(matches!(val, Value::Pickle(_)));
                assert!(matches!(val2, Value::Pickle(_)));
                let mut cur = back.body.as_ref();
                let mut depth = 0usize;
                while let CoreExpr::Call(c) = cur {
                    depth += 1;
                    cur = c.target.as_ref();
                }
                assert_eq!(depth, 8_000);
                assert!(matches!(cur, CoreExpr::Literal(_)));
                drop(val);
                drop(val2);
                drop(back);
                drop(prog);
            })
            .expect("spawn 1 MiB stack thread");
        handle.join().expect("1 MiB stack thread succeeded");
    }

    #[test]
    fn validates_import_sources() {
        assert!(is_import_source("core:"));
        assert!(is_import_source("core:base"));
        assert!(is_import_source("a_1:_b2"));
        assert!(!is_import_source("core"));
        assert!(!is_import_source(":base"));
        assert!(!is_import_source("1core:base"));
        assert!(!is_import_source("core:1base"));
        assert!(!is_import_source("core:a:b"));
        assert!(is_import_source("core:a.b"));
        assert!(is_import_source("project:parser.tokenizer"));
        assert!(is_import_source("this:if._c.class"));
        for wrong in [
            "core:a.",
            "core:.a",
            "core:a..b",
            "core:a.1",
            "a.b:c",
            "project:a$b",
            "a$:b",
        ] {
            assert!(!is_import_source(wrong), "{wrong}");
        }
        assert!(!is_import_source("project:"));
        assert!(!is_import_source("this:"));
    }

    #[test]
    fn rejects_non_node_and_wrong_kind() {
        let err = read_program_structure(&Value::int(42i64)).unwrap_err();
        assert_eq!(
            err.message,
            "At the root: Expected a Flan AST node; got a value of class `Int`."
        );

        let lit = CoreExpr::literal(Value::int(1i64), None);
        let lit_val = core_expr_to_value(&lit).unwrap();
        let err = read_program_structure(&lit_val).unwrap_err();
        assert_eq!(
            err.message,
            "At the root: Expected a `Program`; got a `Literal`."
        );
    }
}
