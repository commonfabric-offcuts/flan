Flan AST types
==============

Parsing a Flan program or expression produces an **abstract syntax tree**
(AST): a tree of nodes, each of which says what one piece of the text is, and
holds the nodes of the pieces inside it. Every node is a value of the
[data model](../../data-model/README.md): a
[`pickle`](../../data-model/pickle.md) whose tag names the node's type and
whose payload is a `record` of the node's fields, each field's name a key (a
`symbol`, as every record key is). A node does nothing; it is
data, and it is the same data whichever implementation parsed the text. Each
implementation evaluates a program by turning its AST into whatever form of
its own suits evaluation.

An AST is the program's **desugared** form: a minimal set of node types which
says what the program means, not how it was written. Every form which applies
to a value (a getter call, a method call, a bracket form, a call, and a
prefix, comparison, arithmetic, bitwise, or coercion operator) is the one
`Call` node
it is defined as; `&&`, `||`, and `?:` are `If`s; and parentheses leave no
node at all. Two texts which mean the same, such as `a.x` and
`a."get x"()`, parse to the same nodes; what tells them apart is only where
they are, in their [spans](./spans.md).

Being values, nodes are equal by the data model's rules, can be written in
any format that carries their tags, and read back as the same values. A
program gets the AST of Flan text as a value by reading the text with the
[data format](../../runtime/data-formats.md#reading-flan-code) `flanCode`, as
`fvi` does with `--read-format=flan-code`.

## Tags

The tag of each type is <code>core.flan.ast.<i>name</i>@1</code>, in the
[`core.` namespace](../../data-model/pickle.md#the-core-namespace), which is
the system's. The `@1` is the version of the type's definition on this page.
These are type tags like any other, so [FVAL1](../../formats/fval1/README.md) and
[FVJ1](../../formats/fvj1.md) carry them; nothing reads a node specially because
of its tag, apart from the evaluation of a parsed program, and the reading of
a value as a program's AST ([ASTs from data](./from-data.md)).

## Spans

Every node may have a `span`, saying where its text is in its source: see
[spans](./spans.md).

## Types

Each type's payload has exactly the fields listed, and `span` if the node has
one. Each type's entry starts with its **shape**: the node written as a pickle
literal with each field given its type, as `field :: Type`, `?` after the name
of a field which may be left out, and <code>[...<i>Type</i>]</code> for an
array of <i>Type</i>s.
`Any` in a shape stands for a node (and, in a `Literal`, for any value); which
nodes a field may hold is in the field's description. The `span` field, which
every node may have, is left out of the shapes. An **expression** is a
`Block`, a `Call`, a `Function`, an `If`, an `Intrinsics`, an `IsVoid`, a
`Literal`, a `Loop`, a `Message`, a `Throw`, a `Try`, a `VarRef`, or a
`VoidWrangler`: a node
which evaluates to a value (or, for some, to `void`, and for a `Throw`, to
nothing). A `Class` is one too where an expression stands, and is a class
statement among a block's `funcs`. A `StaticRef`, a `Super`, and a
`SuperConstruct` are expressions too,
which stand only in a class's code, where the rules of
[classes](../classes.md) let them (see [`Class`](./class.md): a `Super` only as the
`target` of a `Call`, and a `SuperConstruct` only as a statement
of an `instanceConstructor`). The others are a `VarDef` and a `VarSet`, each of
which stands only in a block; a `Param`, which stands only among a
`Function`'s `params` and as a `Try`'s `catchParam`; a `ClassVar`, which
stands only among a `Class`'s `instanceVars` and `staticVars`; an `Import`,
which stands only in a `Program`; and a `Program`, which stands only at the
root of a tree.

The types, each on a page of its own:

* [`Block`](./block.md)
* [`Call`](./call.md)
* [`Class`](./class.md)
* [`ClassVar`](./class-var.md)
* [`Function`](./function.md)
* [`If`](./if.md)
* [`Import`](./import.md)
* [`Intrinsics`](./intrinsics.md)
* [`IsVoid`](./is-void.md)
* [`Literal`](./literal.md)
* [`Loop`](./loop.md)
* [`Message`](./message.md)
* [`Param`](./param.md)
* [`Program`](./program.md)
* [`StaticRef`](./static-ref.md)
* [`Super`](./super.md)
* [`SuperConstruct`](./super-construct.md)
* [`Throw`](./throw.md)
* [`Try`](./try.md)
* [`VarDef`](./var-def.md)
* [`VarRef`](./var-ref.md)
* [`VarSet`](./var-set.md)
* [`VoidWrangler`](./void-wrangler.md)

## More

The other pages about ASTs:

* [Spans](./spans.md): where a node's text is in its source.
* [ASTs from data](./from-data.md): reading a value as a program's AST.
* [From text to nodes](./from-text.md): the nodes each form of the grammar
  parses to.
* [The intrinsics object](./intrinsics-object.md): what an `Intrinsics`
  node stands for.
* [Example](./example.md): a program and its AST.
