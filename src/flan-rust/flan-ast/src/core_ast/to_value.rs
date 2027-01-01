//! Schema-driven iterative `CoreAst -> Value` serializer.
//!
//! Walks [`super::schema::AST_SCHEMA`] using an explicit heap stack so
//! arbitrarily deep ASTs serialize without native call-stack recursion.

use std::collections::BTreeMap;

use flan_data_model::{FabricArray, FabricRecord, RuntimeError, Value};
use flan_util::{FlanStringAtom, Span};

use crate::{Id, Project, VarId};

use super::schema::{FieldSpec, FieldType, NodeKind, NodeSpec, VAR_ID_TAG};
use super::{
    CoreArg, CoreBlock, CoreBlockDef, CoreBlockStmt, CoreCall, CoreCheckGuard, CoreClass,
    CoreClassVar, CoreExpr, CoreFunction, CoreGuardCheck, CoreIf, CoreImport, CoreImportBinding,
    CoreIsVoid, CoreLiteral, CoreLoop, CoreMessage, CoreModuleExport, CoreNode, CoreOptionalGuard,
    CoreProgram, CoreResultGuard, CoreStaticRef, CoreSuper, CoreSuperConstruct, CoreThrow, CoreTry,
    CoreVarDef, CoreVarRef, CoreVarSet, CoreVoidGuard, CoreVoidWrangler,
};

/// Borrowed reference to any of the 27 canonical AST nodes.
#[derive(Clone, Copy)]
enum NodeRef<'a> {
    Program(&'a CoreProgram),
    Import(&'a CoreImport),
    ModuleExport(&'a CoreModuleExport),
    Arg(&'a CoreArg),
    ClassVar(&'a CoreClassVar),
    VarDef(&'a CoreVarDef),
    VarSet(&'a CoreVarSet),
    OptionalGuard(&'a CoreOptionalGuard),
    VoidGuard(&'a CoreVoidGuard),
    Literal(&'a CoreLiteral),
    VarRef(&'a CoreVarRef),
    Call(&'a CoreCall),
    Message(&'a CoreMessage),
    VoidWrangler(&'a CoreVoidWrangler),
    Intrinsics,
    Block(&'a CoreBlock),
    If(&'a CoreIf),
    Loop(&'a CoreLoop),
    Function(&'a CoreFunction),
    Class(&'a CoreClass),
    IsVoid(&'a CoreIsVoid),
    GuardCheck(&'a CoreGuardCheck),
    Try(&'a CoreTry),
    Throw(&'a CoreThrow),
    Super(&'a CoreSuper),
    SuperConstruct(&'a CoreSuperConstruct),
    StaticRef(&'a CoreStaticRef),
}

impl<'a> NodeRef<'a> {
    fn from_expr(expr: &'a CoreExpr) -> Self {
        match expr {
            CoreExpr::Literal(n) => Self::Literal(n),
            CoreExpr::VarRef(n) => Self::VarRef(n),
            CoreExpr::Call(n) => Self::Call(n),
            CoreExpr::Message(n) => Self::Message(n),
            CoreExpr::VoidWrangler(n) => Self::VoidWrangler(n),
            CoreExpr::Intrinsics => Self::Intrinsics,
            CoreExpr::Block(n) => Self::Block(n),
            CoreExpr::If(n) => Self::If(n),
            CoreExpr::Loop(n) => Self::Loop(n),
            CoreExpr::Function(n) => Self::Function(n),
            CoreExpr::Class(n) => Self::Class(n),
            CoreExpr::IsVoid(n) => Self::IsVoid(n),
            CoreExpr::GuardCheck(n) => Self::GuardCheck(n),
            CoreExpr::Try(n) => Self::Try(n),
            CoreExpr::Throw(n) => Self::Throw(n),
            CoreExpr::Super(n) => Self::Super(n),
            CoreExpr::SuperConstruct(n) => Self::SuperConstruct(n),
            CoreExpr::StaticRef(n) => Self::StaticRef(n),
        }
    }

    fn from_node(node: &'a CoreNode) -> Self {
        match node {
            CoreNode::Program(n) => Self::Program(n),
            CoreNode::Import(n) => Self::Import(n),
            CoreNode::ModuleExport(n) => Self::ModuleExport(n),
            CoreNode::Arg(n) => Self::Arg(n),
            CoreNode::ClassVar(n) => Self::ClassVar(n),
            CoreNode::VarDef(n) => Self::VarDef(n),
            CoreNode::VarSet(n) => Self::VarSet(n),
            CoreNode::OptionalGuard(n) => Self::OptionalGuard(n),
            CoreNode::VoidGuard(n) => Self::VoidGuard(n),
            CoreNode::Expr(e) => Self::from_expr(e),
        }
    }

    fn from_result_guard(rg: &'a CoreResultGuard) -> Self {
        match rg {
            CoreResultGuard::VarRef(v) => Self::VarRef(v),
            CoreResultGuard::OptionalGuard(o) => Self::OptionalGuard(o),
            CoreResultGuard::VoidGuard(v) => Self::VoidGuard(v),
        }
    }

    fn from_check_guard(cg: &'a CoreCheckGuard) -> Self {
        match cg {
            CoreCheckGuard::VarRef(v) => Self::VarRef(v),
            CoreCheckGuard::OptionalGuard(o) => Self::OptionalGuard(o),
        }
    }

    fn from_block_def(def: &'a CoreBlockDef) -> Self {
        match def {
            CoreBlockDef::Function(f) => Self::Function(f),
            CoreBlockDef::Class(c) => Self::Class(c),
        }
    }

    fn from_block_stmt(stmt: &'a CoreBlockStmt) -> Self {
        match stmt {
            CoreBlockStmt::Expr(e) => Self::from_expr(e),
            CoreBlockStmt::VarSet(vs) => Self::VarSet(vs),
        }
    }

    const fn kind(self) -> NodeKind {
        match self {
            Self::Program(_) => NodeKind::Program,
            Self::Import(_) => NodeKind::Import,
            Self::ModuleExport(_) => NodeKind::ModuleExport,
            Self::Arg(_) => NodeKind::Arg,
            Self::ClassVar(_) => NodeKind::ClassVar,
            Self::VarDef(_) => NodeKind::VarDef,
            Self::VarSet(_) => NodeKind::VarSet,
            Self::OptionalGuard(_) => NodeKind::OptionalGuard,
            Self::VoidGuard(_) => NodeKind::VoidGuard,
            Self::Literal(_) => NodeKind::Literal,
            Self::VarRef(_) => NodeKind::VarRef,
            Self::Call(_) => NodeKind::Call,
            Self::Message(_) => NodeKind::Message,
            Self::VoidWrangler(_) => NodeKind::VoidWrangler,
            Self::Intrinsics => NodeKind::Intrinsics,
            Self::Block(_) => NodeKind::Block,
            Self::If(_) => NodeKind::If,
            Self::Loop(_) => NodeKind::Loop,
            Self::Function(_) => NodeKind::Function,
            Self::Class(_) => NodeKind::Class,
            Self::IsVoid(_) => NodeKind::IsVoid,
            Self::GuardCheck(_) => NodeKind::GuardCheck,
            Self::Try(_) => NodeKind::Try,
            Self::Throw(_) => NodeKind::Throw,
            Self::Super(_) => NodeKind::Super,
            Self::SuperConstruct(_) => NodeKind::SuperConstruct,
            Self::StaticRef(_) => NodeKind::StaticRef,
        }
    }

    fn span(self) -> Option<&'a Span> {
        let sp = match self {
            Self::Program(n) => n.span.as_ref(),
            Self::Import(n) => n.span.as_ref(),
            Self::ModuleExport(n) => n.span.as_ref(),
            Self::Arg(n) => n.span.as_ref(),
            Self::ClassVar(n) => n.span.as_ref(),
            Self::VarDef(n) => n.span.as_ref(),
            Self::VarSet(n) => n.span.as_ref(),
            Self::OptionalGuard(n) => n.span.as_ref(),
            Self::VoidGuard(n) => n.span.as_ref(),
            Self::Literal(n) => n.span.as_ref(),
            Self::VarRef(n) => n.span.as_ref(),
            Self::Call(n) => n.span.as_ref(),
            Self::Message(n) => n.span.as_ref(),
            Self::VoidWrangler(n) => n.span.as_ref(),
            Self::Intrinsics => None,
            Self::Block(n) => n.span.as_ref(),
            Self::If(n) => n.span.as_ref(),
            Self::Loop(n) => n.span.as_ref(),
            Self::Function(n) => n.span.as_ref(),
            Self::Class(n) => n.span.as_ref(),
            Self::IsVoid(n) => n.span.as_ref(),
            Self::GuardCheck(n) => n.span.as_ref(),
            Self::Try(n) => n.span.as_ref(),
            Self::Throw(n) => n.span.as_ref(),
            Self::Super(n) => n.span.as_ref(),
            Self::SuperConstruct(n) => n.span.as_ref(),
            Self::StaticRef(n) => n.span.as_ref(),
        };
        sp.filter(|s| s.path.is_some() || s.start.is_some() || s.length.is_some())
    }
}

/// Extracted view of one schema field of a [`NodeRef`].
enum FieldValue<'a> {
    Absent,
    Symbol(FlanStringAtom),
    VarId(&'a VarId),
    String(&'a FlanStringAtom),
    True,
    Value(&'a Value),
    Child(NodeRef<'a>),
    ChildArray(Vec<NodeRef<'a>>),
    SymbolArray(&'a [FlanStringAtom]),
    Project(&'a Project),
    ImportBindings(&'a [CoreImportBinding]),
    MessageKeywords(&'a [(FlanStringAtom, CoreExpr)]),
}

/// Gives the value of a field which has an id.
fn id_field(id: &Id) -> FieldValue<'_> {
    match id {
        Id::Name(name) => FieldValue::Symbol(name.clone()),
        Id::Var(id) => FieldValue::VarId(id),
    }
}

fn read_field<'a>(node: NodeRef<'a>, field: &FieldSpec) -> FieldValue<'a> {
    match (node, field.name) {
        // Arg
        (NodeRef::Arg(n), "id") => n.id.as_ref().map_or(FieldValue::Absent, id_field),
        (NodeRef::Arg(n), "kind") => FieldValue::Symbol(FlanStringAtom::from(n.kind.as_str())),
        (NodeRef::Arg(n), "key") => opt_sym(n.key.as_ref()),
        (NodeRef::Arg(n), "guard") => opt_child(n.guard.as_ref().map(NodeRef::VarRef)),
        (NodeRef::Arg(n), "doc") => opt_str(n.doc.as_ref()),
        (NodeRef::Arg(n), "unused") => flag(n.unused),

        // Block
        (NodeRef::Block(n), "breakerId") => match &n.breaker_id {
            Some(id) => FieldValue::VarId(id),
            None => FieldValue::Absent,
        },
        (NodeRef::Block(n), "vars") => opt_children(n.vars.iter().map(NodeRef::VarDef).collect()),
        (NodeRef::Block(n), "funcs") => {
            opt_children(n.funcs.iter().map(NodeRef::from_block_def).collect())
        }
        (NodeRef::Block(n), "statements") => {
            FieldValue::ChildArray(n.statements.iter().map(NodeRef::from_block_stmt).collect())
        }
        (NodeRef::Block(n), "result") => opt_child(n.result.as_deref().map(NodeRef::from_expr)),
        (NodeRef::Block(n), "resultOpt") => flag(n.result_opt),

        // Call
        (NodeRef::Call(n), "target") => FieldValue::Child(NodeRef::from_expr(&n.target)),
        (NodeRef::Call(n), "message") => FieldValue::Child(NodeRef::from_expr(&n.message)),

        // ClassVar
        (NodeRef::ClassVar(n), "id") => FieldValue::Symbol(n.id.clone()),
        (NodeRef::ClassVar(n), "guard") => opt_child(n.guard.as_ref().map(NodeRef::VarRef)),
        (NodeRef::ClassVar(n), "opt") => flag(n.opt),
        (NodeRef::ClassVar(n), "mutable") => flag(n.mutable),
        (NodeRef::ClassVar(n), "memberClass") => flag(n.member_class),
        (NodeRef::ClassVar(n), "unused") => flag(n.unused),
        (NodeRef::ClassVar(n), "doc") => opt_str(n.doc.as_ref()),

        // Class
        (NodeRef::Class(n), "id") => opt_sym(n.id.as_ref()),
        (NodeRef::Class(n), "doc") => opt_str(n.doc.as_ref()),
        (NodeRef::Class(n), "final") => flag(n.is_final),
        (NodeRef::Class(n), "superclass") => FieldValue::Child(NodeRef::from_expr(&n.superclass)),
        (NodeRef::Class(n), "instanceVars") => {
            opt_children(n.instance_vars.iter().map(NodeRef::ClassVar).collect())
        }
        (NodeRef::Class(n), "instanceConstructor") => {
            FieldValue::Child(NodeRef::Function(&n.instance_constructor))
        }
        (NodeRef::Class(n), "instanceMethods") => {
            opt_children(n.instance_methods.iter().map(NodeRef::Function).collect())
        }
        (NodeRef::Class(n), "finalMethodNames") => opt_sym_array(&n.final_method_names),
        (NodeRef::Class(n), "instanceFuncs") => {
            opt_children(n.instance_funcs.iter().map(NodeRef::Function).collect())
        }
        (NodeRef::Class(n), "staticVars") => {
            opt_children(n.static_vars.iter().map(NodeRef::ClassVar).collect())
        }
        (NodeRef::Class(n), "staticConstructor") => {
            FieldValue::Child(NodeRef::Function(&n.static_constructor))
        }
        (NodeRef::Class(n), "staticMethods") => {
            opt_children(n.static_methods.iter().map(NodeRef::Function).collect())
        }
        (NodeRef::Class(n), "staticFinalMethodNames") => {
            opt_sym_array(&n.static_final_method_names)
        }
        (NodeRef::Class(n), "staticFuncs") => {
            opt_children(n.static_funcs.iter().map(NodeRef::Function).collect())
        }
        (NodeRef::Class(n), "unused") => flag(n.unused),

        // Function
        (NodeRef::Function(n), "id") => opt_sym(n.id.as_ref()),
        (NodeRef::Function(n), "name") => opt_sym(n.name.as_ref()),
        (NodeRef::Function(n), "args") => {
            FieldValue::ChildArray(n.args.iter().map(NodeRef::Arg).collect())
        }
        (NodeRef::Function(n), "resultGuard") => {
            opt_child(n.result_guard.as_ref().map(NodeRef::from_result_guard))
        }
        (NodeRef::Function(n), "expr") => FieldValue::Child(NodeRef::from_expr(&n.expr)),
        (NodeRef::Function(n), "doc") => opt_str(n.doc.as_ref()),
        (NodeRef::Function(n), "resultDoc") => opt_str(n.result_doc.as_ref()),
        (NodeRef::Function(n), "resultOpt") => flag(n.result_opt),
        (NodeRef::Function(n), "unused") => flag(n.unused),

        // If
        (NodeRef::If(n), "test") => FieldValue::Child(NodeRef::from_expr(&n.test)),
        (NodeRef::If(n), "then") => FieldValue::Child(NodeRef::from_expr(&n.then_branch)),
        (NodeRef::If(n), "else") => opt_child(n.else_branch.as_deref().map(NodeRef::from_expr)),

        // GuardCheck
        (NodeRef::GuardCheck(n), "expr") => FieldValue::Child(NodeRef::from_expr(&n.expr)),
        (NodeRef::GuardCheck(n), "guard") => FieldValue::Child(NodeRef::from_check_guard(&n.guard)),

        // Import
        (NodeRef::Import(n), "source") => FieldValue::String(&n.source),
        (NodeRef::Import(n), "namespace") => opt_sym(n.namespace.as_ref()),
        (NodeRef::Import(n), "bindings") => {
            if n.bindings.is_empty() {
                FieldValue::Absent
            } else {
                FieldValue::ImportBindings(&n.bindings)
            }
        }

        // IsVoid
        (NodeRef::IsVoid(n), "expr") => FieldValue::Child(NodeRef::from_expr(&n.expr)),

        // Literal
        (NodeRef::Literal(n), "value") => FieldValue::Value(&n.value),

        // Loop
        (NodeRef::Loop(n), "expr") => FieldValue::Child(NodeRef::from_expr(&n.expr)),

        // Message
        (NodeRef::Message(n), "name") => FieldValue::Symbol(n.name.clone()),
        (NodeRef::Message(n), "args") => {
            FieldValue::ChildArray(n.args.iter().map(NodeRef::from_expr).collect())
        }
        (NodeRef::Message(n), "keywords") => {
            if n.keywords.is_empty() {
                FieldValue::Absent
            } else {
                FieldValue::MessageKeywords(&n.keywords)
            }
        }

        // ModuleExport
        (NodeRef::ModuleExport(n), "name") => FieldValue::Symbol(n.name.clone()),

        // OptionalGuard
        (NodeRef::OptionalGuard(n), "guard") => FieldValue::Child(NodeRef::VarRef(&n.guard)),

        // Program
        (NodeRef::Program(n), "project") => match &n.project {
            Some(project) => FieldValue::Project(project),
            None => FieldValue::Absent,
        },
        (NodeRef::Program(n), "imports") => {
            opt_children(n.imports.iter().map(NodeRef::Import).collect())
        }
        (NodeRef::Program(n), "moduleExports") => {
            opt_children(n.module_exports.iter().map(NodeRef::ModuleExport).collect())
        }
        (NodeRef::Program(n), "body") => FieldValue::Child(NodeRef::from_expr(&n.body)),
        (NodeRef::Program(n), "exports") => opt_sym_array(&n.exports),
        (NodeRef::Program(n), "doc") => opt_str(n.doc.as_ref()),

        // StaticRef
        (NodeRef::StaticRef(n), "target") => FieldValue::Child(NodeRef::from_expr(&n.target)),
        (NodeRef::StaticRef(n), "name") => FieldValue::Symbol(n.name.clone()),

        // SuperConstruct
        (NodeRef::SuperConstruct(n), "args") => FieldValue::Child(NodeRef::from_expr(&n.args)),
        (NodeRef::SuperConstruct(n), "keywords") => {
            opt_child(n.keywords.as_deref().map(NodeRef::from_expr))
        }

        // Throw
        (NodeRef::Throw(n), "problem") => FieldValue::Child(NodeRef::from_expr(&n.problem)),
        (NodeRef::Throw(n), "keywords") => opt_child(n.keywords.as_deref().map(NodeRef::from_expr)),

        // Try
        (NodeRef::Try(n), "body") => FieldValue::Child(NodeRef::from_expr(&n.body)),
        (NodeRef::Try(n), "catchArg") => opt_child(n.catch_arg.as_ref().map(NodeRef::Arg)),
        (NodeRef::Try(n), "handler") => opt_child(n.handler.as_deref().map(NodeRef::from_expr)),
        (NodeRef::Try(n), "finally") => {
            opt_child(n.finally_expr.as_deref().map(NodeRef::from_expr))
        }

        // VarDef
        (NodeRef::VarDef(n), "id") => FieldValue::Symbol(n.id.clone()),
        (NodeRef::VarDef(n), "guard") => opt_child(n.guard.as_ref().map(NodeRef::VarRef)),
        (NodeRef::VarDef(n), "expr") => FieldValue::Child(NodeRef::from_expr(&n.expr)),
        (NodeRef::VarDef(n), "mutable") => flag(n.mutable),
        (NodeRef::VarDef(n), "opt") => flag(n.opt),
        (NodeRef::VarDef(n), "unused") => flag(n.unused),
        (NodeRef::VarDef(n), "doc") => opt_str(n.doc.as_ref()),

        // VarRef
        (NodeRef::VarRef(n), "id") => id_field(&n.id),

        // VarSet
        (NodeRef::VarSet(n), "id") => FieldValue::Symbol(n.id.clone()),
        (NodeRef::VarSet(n), "expr") => FieldValue::Child(NodeRef::from_expr(&n.expr)),
        (NodeRef::VarSet(n), "opt") => flag(n.opt),

        // VoidWrangler
        (NodeRef::VoidWrangler(n), "operands") => {
            FieldValue::ChildArray(n.operands.iter().map(NodeRef::from_expr).collect())
        }

        _ => unreachable!(
            "schema field `{}` not handled for {:?}",
            field.name,
            node.kind()
        ),
    }
}

/// Makes the value of a `VarId`.
fn var_id_value(id: &VarId) -> Result<Value, RuntimeError> {
    let mut fields = BTreeMap::new();
    fields.insert(FlanStringAtom::from("role"), Value::symbol(id.role())?);
    if let Some(name) = id.name() {
        fields.insert(FlanStringAtom::from("name"), Value::symbol(name.clone())?);
    }
    Value::pickle(VAR_ID_TAG, Value::Record(FabricRecord::from_map(fields)?))
}

fn opt_sym<'a>(s: Option<&FlanStringAtom>) -> FieldValue<'a> {
    match s {
        Some(v) => FieldValue::Symbol(v.clone()),
        None => FieldValue::Absent,
    }
}

fn opt_str<'a>(s: Option<&'a FlanStringAtom>) -> FieldValue<'a> {
    match s {
        Some(v) => FieldValue::String(v),
        None => FieldValue::Absent,
    }
}

const fn flag<'a>(b: bool) -> FieldValue<'a> {
    if b {
        FieldValue::True
    } else {
        FieldValue::Absent
    }
}

fn opt_child<'a>(c: Option<NodeRef<'a>>) -> FieldValue<'a> {
    match c {
        Some(n) => FieldValue::Child(n),
        None => FieldValue::Absent,
    }
}

fn opt_children<'a>(v: Vec<NodeRef<'a>>) -> FieldValue<'a> {
    if v.is_empty() {
        FieldValue::Absent
    } else {
        FieldValue::ChildArray(v)
    }
}

fn opt_sym_array<'a>(v: &'a [FlanStringAtom]) -> FieldValue<'a> {
    if v.is_empty() {
        FieldValue::Absent
    } else {
        FieldValue::SymbolArray(v)
    }
}

fn span_to_value(span: Option<&Span>) -> Result<Option<Value>, RuntimeError> {
    let Some(span) = span else {
        return Ok(None);
    };
    let mut map = BTreeMap::new();
    if let Some(length) = span.length {
        map.insert(FlanStringAtom::from("length"), Value::int(length as u64));
    }
    if let Some(path) = &span.path {
        map.insert(FlanStringAtom::from("path"), Value::string(path.clone()));
    }
    if let Some(start) = span.start {
        map.insert(FlanStringAtom::from("start"), Value::int(start as u64));
    }
    if map.is_empty() {
        Ok(None)
    } else {
        Ok(Some(Value::Record(FabricRecord::from_map(map)?)))
    }
}

/// Continuation frame for iterative schema-driven serialization.
enum Frame<'a> {
    Node {
        node: NodeRef<'a>,
        spec: &'static NodeSpec,
        field_idx: usize,
        record: BTreeMap<FlanStringAtom, Value>,
    },
    ChildField {
        key: &'static str,
    },
    ChildArray {
        key: &'static str,
        remaining: Vec<NodeRef<'a>>,
        next_idx: usize,
        built: Vec<Value>,
    },
    MessageKeywords {
        key: &'static str,
        pairs: &'a [(FlanStringAtom, CoreExpr)],
        next_idx: usize,
        built: Vec<Value>,
    },
}

fn serialize_ref(root: NodeRef<'_>) -> Result<Value, RuntimeError> {
    let mut stack: Vec<Frame<'_>> = Vec::new();
    let mut current: Option<NodeRef<'_>> = Some(root);
    let mut result: Option<Value> = None;

    loop {
        if let Some(node) = current.take() {
            let spec = node.kind().spec();
            if spec.null_payload {
                result = Some(Value::pickle(spec.tag, Value::Null)?);
                continue;
            }
            stack.push(Frame::Node {
                node,
                spec,
                field_idx: 0,
                record: BTreeMap::new(),
            });
            continue;
        }

        if let Some(val) = result.take() {
            let Some(frame) = stack.last_mut() else {
                return Ok(val);
            };
            match frame {
                Frame::ChildField { key } => {
                    let key = *key;
                    stack.pop();
                    let Some(Frame::Node { record, .. }) = stack.last_mut() else {
                        unreachable!("ChildField always sits above Node");
                    };
                    record.insert(FlanStringAtom::from(key), val);
                }
                Frame::ChildArray {
                    key,
                    remaining,
                    next_idx,
                    built,
                } => {
                    built.push(val);
                    if *next_idx < remaining.len() {
                        let next_node = remaining[*next_idx];
                        *next_idx += 1;
                        current = Some(next_node);
                    } else {
                        let key = *key;
                        let built = std::mem::take(built);
                        stack.pop();
                        let Some(Frame::Node { record, .. }) = stack.last_mut() else {
                            unreachable!("ChildArray always sits above Node");
                        };
                        let arr = Value::Array(FabricArray::from_values(built)?);
                        record.insert(FlanStringAtom::from(key), arr);
                    }
                }
                Frame::MessageKeywords {
                    key,
                    pairs,
                    next_idx,
                    built,
                } => {
                    built.push(val);
                    if *next_idx < pairs.len() {
                        let (ref kw_name, ref kw_expr) = pairs[*next_idx];
                        *next_idx += 1;
                        built.push(Value::symbol(kw_name.clone())?);
                        current = Some(NodeRef::from_expr(kw_expr));
                    } else {
                        let key = *key;
                        let built = std::mem::take(built);
                        stack.pop();
                        let Some(Frame::Node { record, .. }) = stack.last_mut() else {
                            unreachable!("MessageKeywords always sits above Node");
                        };
                        let arr = Value::Array(FabricArray::from_values(built)?);
                        record.insert(FlanStringAtom::from(key), arr);
                    }
                }
                Frame::Node { .. } => {
                    unreachable!("value returned directly to Node frame");
                }
            }
            continue;
        }

        let Some(Frame::Node {
            node,
            spec,
            field_idx,
            record,
        }) = stack.last_mut()
        else {
            unreachable!("active frame must be Node when no value/node is pending");
        };

        if *field_idx < spec.fields.len() {
            let field = &spec.fields[*field_idx];
            *field_idx += 1;
            let fv = read_field(*node, field);
            debug_assert!(
                !matches!(fv, FieldValue::Absent) || !field.required,
                "required field `{}` of `{}` was absent",
                field.name,
                spec.name
            );
            match fv {
                FieldValue::Absent => {}
                FieldValue::Symbol(s) => {
                    debug_assert!(matches!(
                        field.field_type,
                        FieldType::Symbol | FieldType::Id
                    ));
                    record.insert(FlanStringAtom::from(field.name), Value::symbol(s)?);
                }
                FieldValue::VarId(id) => {
                    debug_assert!(matches!(field.field_type, FieldType::VarId | FieldType::Id));
                    record.insert(FlanStringAtom::from(field.name), var_id_value(id)?);
                }
                FieldValue::String(s) => {
                    debug_assert_eq!(field.field_type, FieldType::String);
                    record.insert(FlanStringAtom::from(field.name), Value::string(s.clone()));
                }
                FieldValue::True => {
                    debug_assert_eq!(field.field_type, FieldType::TrueFlag);
                    record.insert(FlanStringAtom::from(field.name), Value::Boolean(true));
                }
                FieldValue::Value(v) => {
                    debug_assert_eq!(field.field_type, FieldType::Value);
                    record.insert(FlanStringAtom::from(field.name), v.clone());
                }
                FieldValue::Child(child) => {
                    debug_assert!(matches!(field.field_type, FieldType::Child(_)));
                    stack.push(Frame::ChildField { key: field.name });
                    current = Some(child);
                }
                FieldValue::ChildArray(children) => {
                    debug_assert!(matches!(field.field_type, FieldType::ChildArray(_)));
                    if children.is_empty() {
                        record.insert(
                            FlanStringAtom::from(field.name),
                            Value::Array(FabricArray::empty()),
                        );
                    } else {
                        let first = children[0];
                        let cap = children.len();
                        stack.push(Frame::ChildArray {
                            key: field.name,
                            remaining: children,
                            next_idx: 1,
                            built: Vec::with_capacity(cap),
                        });
                        current = Some(first);
                    }
                }
                FieldValue::Project(project) => {
                    debug_assert_eq!(field.field_type, FieldType::Project);
                    record.insert(
                        FlanStringAtom::from(field.name),
                        Value::Record(project.to_record()),
                    );
                }
                FieldValue::SymbolArray(syms) => {
                    debug_assert_eq!(field.field_type, FieldType::SymbolArray);
                    let mut vals = Vec::with_capacity(syms.len());
                    for s in syms {
                        vals.push(Value::symbol(s.clone())?);
                    }
                    record.insert(
                        FlanStringAtom::from(field.name),
                        Value::Array(FabricArray::from_values(vals)?),
                    );
                }
                FieldValue::ImportBindings(bindings) => {
                    debug_assert_eq!(field.field_type, FieldType::ImportBindings);
                    let mut vals = Vec::with_capacity(bindings.len());
                    for b in bindings {
                        let mut bmap = BTreeMap::new();
                        bmap.insert(FlanStringAtom::from("key"), Value::symbol(b.key.clone())?);
                        bmap.insert(FlanStringAtom::from("id"), Value::symbol(b.id.clone())?);
                        vals.push(Value::Record(FabricRecord::from_map(bmap)?));
                    }
                    record.insert(
                        FlanStringAtom::from(field.name),
                        Value::Array(FabricArray::from_values(vals)?),
                    );
                }
                FieldValue::MessageKeywords(pairs) => {
                    debug_assert_eq!(field.field_type, FieldType::MessageKeywords);
                    let mut built = Vec::with_capacity(pairs.len() * 2);
                    built.push(Value::symbol(pairs[0].0.clone())?);
                    let first_expr = NodeRef::from_expr(&pairs[0].1);
                    stack.push(Frame::MessageKeywords {
                        key: field.name,
                        pairs,
                        next_idx: 1,
                        built,
                    });
                    current = Some(first_expr);
                }
            }
            continue;
        }

        // All schema fields processed; attach optional `span` and seal the pickle.
        let Some(Frame::Node {
            node,
            spec,
            mut record,
            ..
        }) = stack.pop()
        else {
            unreachable!();
        };
        if let Some(sp_val) = span_to_value(node.span())? {
            record.insert(FlanStringAtom::from("span"), sp_val);
        }
        let payload = Value::Record(FabricRecord::from_map(record)?);
        result = Some(Value::pickle(spec.tag, payload)?);
    }
}

/// Serializes a canonical [`CoreProgram`] to its `core.flan.ast.Program@1` data [`Value`].
pub fn core_program_to_value(program: &CoreProgram) -> Result<Value, RuntimeError> {
    serialize_ref(NodeRef::Program(program))
}

/// Serializes a canonical [`CoreExpr`] to its `core.flan.ast.*@1` data [`Value`].
pub fn core_expr_to_value(expr: &CoreExpr) -> Result<Value, RuntimeError> {
    serialize_ref(NodeRef::from_expr(expr))
}

/// Serializes any canonical [`CoreNode`] to its `core.flan.ast.*@1` data [`Value`].
pub fn core_node_to_value(node: &CoreNode) -> Result<Value, RuntimeError> {
    serialize_ref(NodeRef::from_node(node))
}
