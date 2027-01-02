//! Single-source declarative schema for the 27 canonical Flan AST node types
//! (`core.flan.ast.<Name>@1`), matching `docs/flan/ast/` and JS `AstReader.#TYPES`.
//!
//! Both the iterative `CoreAst -> Value` serializer and the iterative
//! `Value -> CoreAst` reader interpret [`AST_SCHEMA`], keeping tag names,
//! field names, field order, optionality, and node categories in lockstep.

/// The 27 canonical Flan AST node kinds.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum NodeKind {
    /// `core.flan.ast.Arg@1`
    Arg,
    /// `core.flan.ast.Block@1`
    Block,
    /// `core.flan.ast.Call@1`
    Call,
    /// `core.flan.ast.ClassVar@1`
    ClassVar,
    /// `core.flan.ast.Class@1`
    Class,
    /// `core.flan.ast.Function@1`
    Function,
    /// `core.flan.ast.GuardCheck@1`
    GuardCheck,
    /// `core.flan.ast.If@1`
    If,
    /// `core.flan.ast.Import@1`
    Import,
    /// `core.flan.ast.Intrinsics@1`
    Intrinsics,
    /// `core.flan.ast.IsVoid@1`
    IsVoid,
    /// `core.flan.ast.Literal@1`
    Literal,
    /// `core.flan.ast.Loop@1`
    Loop,
    /// `core.flan.ast.Message@1`
    Message,
    /// `core.flan.ast.ModuleExport@1`
    ModuleExport,
    /// `core.flan.ast.OptionalGuard@1`
    OptionalGuard,
    /// `core.flan.ast.Program@1`
    Program,
    /// `core.flan.ast.StaticRef@1`
    StaticRef,
    /// `core.flan.ast.Super@1`
    Super,
    /// `core.flan.ast.SuperConstruct@1`
    SuperConstruct,
    /// `core.flan.ast.Throw@1`
    Throw,
    /// `core.flan.ast.Try@1`
    Try,
    /// `core.flan.ast.VarDef@1`
    VarDef,
    /// `core.flan.ast.VarRef@1`
    VarRef,
    /// `core.flan.ast.VarSet@1`
    VarSet,
    /// `core.flan.ast.VoidGuard@1`
    VoidGuard,
    /// `core.flan.ast.VoidWrangler@1`
    VoidWrangler,
}

/// What kind of AST node may stand in a given position (matching JS `AstReader` `Want`).
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum Want {
    /// Any of the 27 node types (at the root alone).
    Any,
    /// Any of the 18 expression node types.
    Expression,
    /// An expression or a `VarSet` (a block's `statements`).
    Statement,
    /// A `VarDef` (a block's `vars`).
    VarDef,
    /// A `VarRef` (an `Arg`'s/`VarDef`'s/`ClassVar`'s `guard`, or `OptionalGuard.guard`).
    VarRef,
    /// A `VarRef`, `OptionalGuard`, or `VoidGuard` (a `Function`'s `resultGuard`).
    ResultGuard,
    /// A `VarRef` or an `OptionalGuard` (a `GuardCheck`'s `guard`).
    CheckGuard,
    /// A `Function` with an `id` (a class's helper function).
    Helper,
    /// A `Function` with a `name` (a class's method).
    Method,
    /// A `Function` with neither (a class's constructor or static constructor).
    UnnamedFunction,
    /// A `Function` or a `Class` with an `id` (a block's `funcs`).
    Definition,
    /// An `Import` (a `Program`'s `imports`).
    Import,
    /// A `ModuleExport` (a `Program`'s `moduleExports`).
    ModuleExport,
    /// A `Program` (the root of a program to run).
    Program,
    /// An `Arg` (a `Function`'s `args`, or a `Try`'s `catchArg`).
    Arg,
    /// A `ClassVar` (a `Class`'s `instanceVars` or `staticVars`).
    ClassVar,
}

/// Representation type of a single field in an AST node's payload record.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub enum FieldType {
    /// A `Symbol` (`@name`, `@kind`, `@key`, etc.).
    Symbol,
    /// A `VarId` (`Block.breakerId`).
    VarId,
    /// A `Symbol` or a `VarId` (`VarRef.id` and `Arg.id`).
    Id,
    /// A `String` (`source`, `doc`, `resultDoc`).
    String,
    /// A `Boolean` flag that is `true` when present and omitted when `false`.
    TrueFlag,
    /// Any Flan data `Value` (`Literal.value`).
    Value,
    /// A single child AST node constrained by [`Want`].
    Child(Want),
    /// An `Array` of child AST nodes constrained by [`Want`].
    /// When `required` is `false`, omitted if empty.
    ChildArray(Want),
    /// An `Array` of `Symbol`s (`Program.exports`, `Class.finalMethodNames`,
    /// `Class.staticFinalMethodNames`), omitted if empty.
    SymbolArray,
    /// The record of a project's declaration (`Program.project`).
    Project,
    /// An `Array` of `{ key: Symbol, id: Symbol }` records (`Import.bindings`).
    ImportBindings,
    /// Flat alternating `[Symbol, Expression, ...]` pairs (`Message.keywords`),
    /// omitted if empty.
    MessageKeywords,
}

/// Schema specification for one field of an AST node (excluding `span`).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct FieldSpec {
    /// Record key name in the serialized pickle payload.
    pub name: &'static str,
    /// Whether the field is always present in the payload record.
    pub required: bool,
    /// Expected field value representation.
    pub field_type: FieldType,
}

/// Schema specification for one of the 27 canonical Flan AST node types.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct NodeSpec {
    /// Enum discriminant.
    pub kind: NodeKind,
    /// Short AST type name (e.g. `"Block"`).
    pub name: &'static str,
    /// Full pickle tag (e.g. `"core.flan.ast.Block@1"`).
    pub tag: &'static str,
    /// Whether this node is one of the 18 expression types.
    pub is_expression: bool,
    /// Whether this node is a valid block statement (an expression or `VarSet`).
    pub is_statement: bool,
    /// Whether this node serializes with payload `null` instead of a record
    /// (`true` for `Intrinsics` alone).
    pub null_payload: bool,
    /// Ordered field specifications (`span` aside), matching `docs/flan/ast/`
    /// and `AstReader.#TYPES`.
    pub fields: &'static [FieldSpec],
}

const fn req(name: &'static str, field_type: FieldType) -> FieldSpec {
    FieldSpec {
        name,
        required: true,
        field_type,
    }
}

const fn opt(name: &'static str, field_type: FieldType) -> FieldSpec {
    FieldSpec {
        name,
        required: false,
        field_type,
    }
}

/// The tag of a `VarId`, which is not a node, but what a node may have as an `id`.
pub const VAR_ID_TAG: &str = "core.flan.ast.VarId@1";

/// The declarative table of all 27 canonical Flan AST node types.
///
/// Field order matches `docs/flan/ast/` and `AstReader.#TYPES` verbatim.
pub const AST_SCHEMA: &[NodeSpec] = &[
    NodeSpec {
        kind: NodeKind::Arg,
        name: "Arg",
        tag: "core.flan.ast.Arg@1",
        is_expression: false,
        is_statement: false,
        null_payload: false,
        fields: &[
            opt("id", FieldType::Id),
            req("kind", FieldType::Symbol),
            opt("key", FieldType::Symbol),
            opt("guard", FieldType::Child(Want::VarRef)),
            opt("doc", FieldType::String),
            opt("unused", FieldType::TrueFlag),
        ],
    },
    NodeSpec {
        kind: NodeKind::Block,
        name: "Block",
        tag: "core.flan.ast.Block@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[
            opt("breakerId", FieldType::VarId),
            opt("vars", FieldType::ChildArray(Want::VarDef)),
            opt("funcs", FieldType::ChildArray(Want::Definition)),
            req("statements", FieldType::ChildArray(Want::Statement)),
            opt("result", FieldType::Child(Want::Expression)),
            opt("resultOpt", FieldType::TrueFlag),
        ],
    },
    NodeSpec {
        kind: NodeKind::Call,
        name: "Call",
        tag: "core.flan.ast.Call@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[
            req("target", FieldType::Child(Want::Expression)),
            req("message", FieldType::Child(Want::Expression)),
        ],
    },
    NodeSpec {
        kind: NodeKind::ClassVar,
        name: "ClassVar",
        tag: "core.flan.ast.ClassVar@1",
        is_expression: false,
        is_statement: false,
        null_payload: false,
        fields: &[
            req("id", FieldType::Symbol),
            opt("guard", FieldType::Child(Want::VarRef)),
            opt("opt", FieldType::TrueFlag),
            opt("mutable", FieldType::TrueFlag),
            opt("memberClass", FieldType::TrueFlag),
            opt("unused", FieldType::TrueFlag),
            opt("doc", FieldType::String),
        ],
    },
    NodeSpec {
        kind: NodeKind::Class,
        name: "Class",
        tag: "core.flan.ast.Class@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[
            opt("id", FieldType::Symbol),
            opt("doc", FieldType::String),
            opt("final", FieldType::TrueFlag),
            req("superclass", FieldType::Child(Want::Expression)),
            opt("instanceVars", FieldType::ChildArray(Want::ClassVar)),
            req(
                "instanceConstructor",
                FieldType::Child(Want::UnnamedFunction),
            ),
            opt("instanceMethods", FieldType::ChildArray(Want::Method)),
            opt("finalMethodNames", FieldType::SymbolArray),
            opt("instanceFuncs", FieldType::ChildArray(Want::Helper)),
            opt("staticVars", FieldType::ChildArray(Want::ClassVar)),
            req("staticConstructor", FieldType::Child(Want::UnnamedFunction)),
            opt("staticMethods", FieldType::ChildArray(Want::Method)),
            opt("staticFinalMethodNames", FieldType::SymbolArray),
            opt("staticFuncs", FieldType::ChildArray(Want::Helper)),
            opt("unused", FieldType::TrueFlag),
        ],
    },
    NodeSpec {
        kind: NodeKind::Function,
        name: "Function",
        tag: "core.flan.ast.Function@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[
            opt("id", FieldType::Symbol),
            opt("name", FieldType::Symbol),
            req("args", FieldType::ChildArray(Want::Arg)),
            opt("resultGuard", FieldType::Child(Want::ResultGuard)),
            req("expr", FieldType::Child(Want::Expression)),
            opt("doc", FieldType::String),
            opt("resultDoc", FieldType::String),
            opt("resultOpt", FieldType::TrueFlag),
            opt("unused", FieldType::TrueFlag),
        ],
    },
    NodeSpec {
        kind: NodeKind::GuardCheck,
        name: "GuardCheck",
        tag: "core.flan.ast.GuardCheck@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[
            req("expr", FieldType::Child(Want::Expression)),
            req("guard", FieldType::Child(Want::CheckGuard)),
        ],
    },
    NodeSpec {
        kind: NodeKind::If,
        name: "If",
        tag: "core.flan.ast.If@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[
            req("test", FieldType::Child(Want::Expression)),
            req("then", FieldType::Child(Want::Expression)),
            opt("else", FieldType::Child(Want::Expression)),
        ],
    },
    NodeSpec {
        kind: NodeKind::Import,
        name: "Import",
        tag: "core.flan.ast.Import@1",
        is_expression: false,
        is_statement: false,
        null_payload: false,
        fields: &[
            req("source", FieldType::String),
            opt("namespace", FieldType::Symbol),
            opt("bindings", FieldType::ImportBindings),
        ],
    },
    NodeSpec {
        kind: NodeKind::Intrinsics,
        name: "Intrinsics",
        tag: "core.flan.ast.Intrinsics@1",
        is_expression: true,
        is_statement: true,
        null_payload: true,
        fields: &[],
    },
    NodeSpec {
        kind: NodeKind::IsVoid,
        name: "IsVoid",
        tag: "core.flan.ast.IsVoid@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[req("expr", FieldType::Child(Want::Expression))],
    },
    NodeSpec {
        kind: NodeKind::Literal,
        name: "Literal",
        tag: "core.flan.ast.Literal@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[req("value", FieldType::Value)],
    },
    NodeSpec {
        kind: NodeKind::Loop,
        name: "Loop",
        tag: "core.flan.ast.Loop@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[req("expr", FieldType::Child(Want::Expression))],
    },
    NodeSpec {
        kind: NodeKind::Message,
        name: "Message",
        tag: "core.flan.ast.Message@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[
            req("name", FieldType::Symbol),
            req("args", FieldType::ChildArray(Want::Expression)),
            opt("keywords", FieldType::MessageKeywords),
        ],
    },
    NodeSpec {
        kind: NodeKind::ModuleExport,
        name: "ModuleExport",
        tag: "core.flan.ast.ModuleExport@1",
        is_expression: false,
        is_statement: false,
        null_payload: false,
        fields: &[req("name", FieldType::Symbol)],
    },
    NodeSpec {
        kind: NodeKind::OptionalGuard,
        name: "OptionalGuard",
        tag: "core.flan.ast.OptionalGuard@1",
        is_expression: false,
        is_statement: false,
        null_payload: false,
        fields: &[req("guard", FieldType::Child(Want::VarRef))],
    },
    NodeSpec {
        kind: NodeKind::Program,
        name: "Program",
        tag: "core.flan.ast.Program@1",
        is_expression: false,
        is_statement: false,
        null_payload: false,
        fields: &[
            opt("project", FieldType::Project),
            opt("imports", FieldType::ChildArray(Want::Import)),
            opt("moduleExports", FieldType::ChildArray(Want::ModuleExport)),
            req("body", FieldType::Child(Want::Expression)),
            opt("exports", FieldType::SymbolArray),
            opt("doc", FieldType::String),
        ],
    },
    NodeSpec {
        kind: NodeKind::StaticRef,
        name: "StaticRef",
        tag: "core.flan.ast.StaticRef@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[
            req("target", FieldType::Child(Want::Expression)),
            req("name", FieldType::Symbol),
        ],
    },
    NodeSpec {
        kind: NodeKind::Super,
        name: "Super",
        tag: "core.flan.ast.Super@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[],
    },
    NodeSpec {
        kind: NodeKind::SuperConstruct,
        name: "SuperConstruct",
        tag: "core.flan.ast.SuperConstruct@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[
            req("args", FieldType::Child(Want::Expression)),
            opt("keywords", FieldType::Child(Want::Expression)),
        ],
    },
    NodeSpec {
        kind: NodeKind::Throw,
        name: "Throw",
        tag: "core.flan.ast.Throw@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[
            req("problem", FieldType::Child(Want::Expression)),
            opt("keywords", FieldType::Child(Want::Expression)),
        ],
    },
    NodeSpec {
        kind: NodeKind::Try,
        name: "Try",
        tag: "core.flan.ast.Try@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[
            req("body", FieldType::Child(Want::Expression)),
            opt("catchArg", FieldType::Child(Want::Arg)),
            opt("handler", FieldType::Child(Want::Expression)),
            opt("finally", FieldType::Child(Want::Expression)),
        ],
    },
    NodeSpec {
        kind: NodeKind::VarDef,
        name: "VarDef",
        tag: "core.flan.ast.VarDef@1",
        is_expression: false,
        is_statement: false,
        null_payload: false,
        fields: &[
            req("id", FieldType::Symbol),
            opt("guard", FieldType::Child(Want::VarRef)),
            req("expr", FieldType::Child(Want::Expression)),
            opt("mutable", FieldType::TrueFlag),
            opt("opt", FieldType::TrueFlag),
            opt("unused", FieldType::TrueFlag),
            opt("doc", FieldType::String),
        ],
    },
    NodeSpec {
        kind: NodeKind::VarRef,
        name: "VarRef",
        tag: "core.flan.ast.VarRef@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[req("id", FieldType::Id)],
    },
    NodeSpec {
        kind: NodeKind::VarSet,
        name: "VarSet",
        tag: "core.flan.ast.VarSet@1",
        is_expression: false,
        is_statement: true,
        null_payload: false,
        fields: &[
            req("id", FieldType::Symbol),
            req("expr", FieldType::Child(Want::Expression)),
            opt("opt", FieldType::TrueFlag),
        ],
    },
    NodeSpec {
        kind: NodeKind::VoidGuard,
        name: "VoidGuard",
        tag: "core.flan.ast.VoidGuard@1",
        is_expression: false,
        is_statement: false,
        null_payload: false,
        fields: &[],
    },
    NodeSpec {
        kind: NodeKind::VoidWrangler,
        name: "VoidWrangler",
        tag: "core.flan.ast.VoidWrangler@1",
        is_expression: true,
        is_statement: true,
        null_payload: false,
        fields: &[req("operands", FieldType::ChildArray(Want::Expression))],
    },
];

impl NodeKind {
    /// Returns the declarative [`NodeSpec`] for this node kind.
    pub const fn spec(self) -> &'static NodeSpec {
        &AST_SCHEMA[self as usize]
    }
}

impl NodeSpec {
    /// Looks up a node specification by short type name (e.g. `"Block"`).
    pub fn by_name(name: &str) -> Option<&'static Self> {
        AST_SCHEMA.iter().find(|s| s.name == name)
    }

    /// Looks up a node specification by full pickle tag (e.g. `"core.flan.ast.Block@1"`).
    pub fn by_tag(tag: &str) -> Option<&'static Self> {
        AST_SCHEMA.iter().find(|s| s.tag == tag)
    }

    /// Returns whether this node type is structurally eligible for `want`.
    /// (Additional checks such as named vs unnamed `Function` are checked on
    /// the node's fields.)
    pub const fn satisfies(&self, want: Want) -> bool {
        match want {
            Want::Any => true,
            Want::Expression => self.is_expression,
            Want::Statement => self.is_statement,
            Want::VarDef => matches!(self.kind, NodeKind::VarDef),
            Want::VarRef => matches!(self.kind, NodeKind::VarRef),
            Want::ResultGuard => matches!(
                self.kind,
                NodeKind::VarRef | NodeKind::OptionalGuard | NodeKind::VoidGuard
            ),
            Want::CheckGuard => matches!(self.kind, NodeKind::VarRef | NodeKind::OptionalGuard),
            Want::Helper | Want::Method | Want::UnnamedFunction => {
                matches!(self.kind, NodeKind::Function)
            }
            Want::Definition => matches!(self.kind, NodeKind::Function | NodeKind::Class),
            Want::Import => matches!(self.kind, NodeKind::Import),
            Want::ModuleExport => matches!(self.kind, NodeKind::ModuleExport),
            Want::Program => matches!(self.kind, NodeKind::Program),
            Want::Arg => matches!(self.kind, NodeKind::Arg),
            Want::ClassVar => matches!(self.kind, NodeKind::ClassVar),
        }
    }
}
