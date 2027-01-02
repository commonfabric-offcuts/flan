Flan AST types
==============

Parsing a Flan program or expression produces an **abstract syntax tree**
(AST): a tree of nodes, each of which says what one piece of the text is, and
holds the nodes of the pieces inside it. Every node is a value of the
[data model](../values.md): a
[`pickle`](../../../src/flan-system/skeletons/core/base/Pickle.flan) whose
tag names the node's type and whose payload is a `record` of the node's fields,
each field's name a key (a `symbol`, as every record key is). A node does
nothing; it is data, and it is the same data whichever implementation parsed the
text. Each implementation evaluates a program by turning its AST into whatever
form of its own suits evaluation.

An AST is the program's **desugared** form: a minimal set of node types which
says what the program means, not how it was written. Every form which applies
to a value (a getter call, a method call, a bracket form, a call, and a
prefix, comparison, arithmetic, bitwise, or coercion operator) is the one
`Call` node
it is defined as; `&&`, `||`, and `?:` are `If`s; and parentheses leave no
node at all. Two texts which mean the same, such as `a.x` and
`a."get x"()`, parse to the same nodes; what tells them apart is only where
they are, in their [spans](./spans.md).

Being values, nodes are equal by the data model's rules, can be written in any
format that carries their tags, and read back as the same values. A program gets
the AST of Flan text as a value by reading the text with the [data
format](../../../src/flan-system/skeletons/core/base/FlanCodeFormat.flan#reading-flan-code)
`flanCode`, as `fvi` does with `--read-format=flan-code`.

## Tags

The tag of each type is <code>core.flan.ast.<i>name</i>@1</code>, in the
[`core.`
namespace](../../../src/flan-system/skeletons/core/base/Pickle.flan#the-core-namespace),
which is the system's. The `@1` is the version of the type's definition on this
page. These are type tags like any other, so
[FVAL1](../../formats/fval1/README.md) and [FVJ1](../../formats/fvj1.md) carry
them; nothing reads a node specially because of its tag, apart from the
evaluation of a parsed program, and the reading of a value as a program's AST
([ASTs from data](./from-data.md)).

## Spans

Every node may have a `span`, saying where its text is in its source: see
[spans](./spans.md).

## Types

Each type's page starts with its **shape**, a declaration,
<code>type <i>Name</i> = <i>shape</i></code>, which names the type and writes
the node as a pickle literal with each field given its type, as `field :: Type`,
`field :: ?Type` for a field which may be left out,
<code>[...<i>Type</i>]</code> for an array of <i>Type</i>s, `X | Y` for either
type, and `Any` for any value. The `type` declarations and compound type forms
(`|`, `[...Type]`, field types) are the documentation's notation, not Flan
syntax (in Flan itself, `::` appears on [function
arguments](../functions.md#argument-guards) and
[`const`](../declarations.md#const-declarations) and
[`let`](../declarations.md#let-declarations-and-assignments) declarations with a
single guard name, which may have a [`?`](../guards.md#guards-which-allow-void)
before it, [within an expression](../guards.md#guard-checks) with the same, and
on [function results](../functions.md#result-guards) with the same or `void`;
the documentation keeps `type Name = ...` and the word "type"
here for programmer familiarity and precedent with TypeScript). A type's name is
its tag's name followed by `Ast`, and a node of it is called by its tag's name:
a node of the type `IfAst` is an `If`. Each type's payload has exactly the
fields its shape lists, and `span` if the node has one, which the shapes leave
out: `span :: ?Span` (see [spans](./spans.md)).

These unions name the types of what may stand in the same places:

```ts
type ExpressionAst =
  BlockAst | CallAst | ClassAst | FunctionAst | GuardCheckAst | IfAst
  | IntrinsicsAst | IsVoidAst | LiteralAst | LoopAst | MessageAst | ThrowAst
  | TryAst | VarRefAst | VoidWranglerAst | ClassCodeExpressionAst

type ClassCodeExpressionAst = StaticRefAst | SuperAst | SuperConstructAst

type CheckGuardAst = VarRefAst | OptionalGuardAst

type ResultGuardAst = CheckGuardAst | VoidGuardAst

type IdAst = Symbol | VarIdAst
```

An **expression**, an `ExpressionAst`, is a node which evaluates to a value
(or, for some, to `void`, and for a `Throw`, to nothing). A `Class` where an
expression stands is a class expression, and among a block's `funcs` a class
statement. A `ClassCodeExpressionAst` stands only in a class's code, where
the rules of [classes](../classes.md) let it (see [`Class`](./ClassAst.md)): a
`Super` only as the `target` of a `Call`, and a `SuperConstruct` only as a
statement of an `instanceConstructor`. A `CheckGuardAst` stands as a
[`GuardCheck`](./GuardCheckAst.md)'s `guard`, and a `ResultGuardAst` as a
[`Function`](./FunctionAst.md)'s `resultGuard` (and an
[`OptionalGuard`](./OptionalGuardAst.md) or a [`VoidGuard`](./VoidGuardAst.md)
nowhere else). Each of the other types stands only where a shape names it, and a
`Program`, which none names, only at the root of a tree.

Each node which binds something, and each which refers to or assigns a variable,
says which by an **id**. An id, an `IdAst`, is a `symbol` for a variable which
the program names, which is its name, and a [`VarId`](./VarIdAst.md) for one
which the language makes, such as what `this` refers to. A reference is to the
nearest binding around it which has the same id. Only a `VarRef` and an `Arg`
may have either; any other node which has an `id` has a name there. What is not
a variable, as a class's method is not, has a `name` instead, where it has one.

The types, each on a page of its own:

* [`ArgAst`](./ArgAst.md)
* [`BlockAst`](./BlockAst.md)
* [`CallAst`](./CallAst.md)
* [`ClassAst`](./ClassAst.md)
* [`ClassVarAst`](./ClassVarAst.md)
* [`FunctionAst`](./FunctionAst.md)
* [`GuardCheckAst`](./GuardCheckAst.md)
* [`IfAst`](./IfAst.md)
* [`ImportAst`](./ImportAst.md)
* [`IntrinsicsAst`](./IntrinsicsAst.md)
* [`IsVoidAst`](./IsVoidAst.md)
* [`LiteralAst`](./LiteralAst.md)
* [`LoopAst`](./LoopAst.md)
* [`MessageAst`](./MessageAst.md)
* [`ModuleExportAst`](./ModuleExportAst.md)
* [`OptionalGuardAst`](./OptionalGuardAst.md)
* [`ProgramAst`](./ProgramAst.md)
* [`StaticRefAst`](./StaticRefAst.md)
* [`SuperAst`](./SuperAst.md)
* [`SuperConstructAst`](./SuperConstructAst.md)
* [`ThrowAst`](./ThrowAst.md)
* [`TryAst`](./TryAst.md)
* [`VarDefAst`](./VarDefAst.md)
* [`VarIdAst`](./VarIdAst.md)
* [`VarRefAst`](./VarRefAst.md)
* [`VarSetAst`](./VarSetAst.md)
* [`VoidGuardAst`](./VoidGuardAst.md)
* [`VoidWranglerAst`](./VoidWranglerAst.md)

## More

The other pages about ASTs:

* [Spans](./spans.md): where a node's text is in its source.
* [ASTs from data](./from-data.md): reading a value as a program's AST.
* [From text to nodes](./from-text.md): the nodes each form of the grammar
  parses to.
* [The intrinsics object](./intrinsics-object.md): what an `Intrinsics`
  node stands for.
* [Example](./example.md): a program and its AST.
