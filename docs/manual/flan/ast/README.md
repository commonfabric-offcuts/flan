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
they are, in their [spans](#spans).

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
a value as a program's AST ([below](./from-data.md)).

## Spans

Every node may have a field `span`, which says where in its source the text of
the node is. It is a record of up to three fields, each of which may be left
out:

```
{ path? :: String, start? :: Int, length? :: Int }
```

* `path`: the source's path as it was used when the source was
  read, or, for a program with no file, the name that its syntax errors give
  it (for `fvi`, `program`).
* `start`: the node's first character, counted in code points from
  the start of the source, starting at `0`.
* `length`: the number of code points the node's text takes.

A span with `start` and `length` locates the node's text exactly; one with
`start` alone, its first character; and one with `path` alone, just its
source. A span with `length` but no `start` says nothing useful and is best not
written, though nothing rejects it.

A node whose span has no `path`, or which has no span, takes its path from
the nearest node enclosing it whose span has one: the path is **inherited**.
So a tree from one source needs the path at its root alone, which is how a
parse gives it. A node's span may also give a `path` which another one
encloses, the same or not; nothing requires that a path be written only where
it differs from the inherited one. Inheritance stops at a [literal](./literal.md):
an AST held as a literal's value is data, not part of the tree around it, and
its spans are its own.

The text a span covers is the node's own, from its first token through its
last, with no whitespace before or after it. A `Call` covers all of its text:
its target and what is applied to it (`a.b[1]`, not just `[1]`), and for an
operator, the operator and its operands (all of `a == b`, and all of `!a`).
An `Intrinsics` node, which has no text of its own, has no span, and nor has
a call's `Message`, nor the message of a call whose message is made as it
runs and the parts of that message which the call's text has no stretch of
(see [`Call`](./call.md)); a message written alone, `#.m(...)`, covers its
text. An
expression in parentheses is its inner expression's node, whose span is the
inner text, without the parentheses; a `Call` applied to it starts at its
`(`. A [declaration](./var-def.md) starts at the word `const` or `let`, and an
[assignment](./var-set.md) at its variable's name. The `Call` a
pickle literal is covers the whole pickle, and so does the outermost
`Call` an array or record literal is; each node the literal desugars to
covers the stretch of the literal's text it stands for (see
[below](./from-text.md#arrays)), and a record's literal key covers the key.

A span is optional, and so is each of its fields. Parsing gives every node a
span with `start` and `length` (but for a node with no text of its own: an
`Intrinsics` node, a call's message as above, and the call of `array` or
`record` with no arguments that an array or record literal starting with a
spread or a `delete` entry starts from),
and gives the root the source's path, if it has one. Two ASTs that differ only
in their spans, or only in where their paths are written, are different values;
to compare the trees alone, compare them with every span taken out.

No node holds its source text. A span stands in for it: a
[runtime error](../errors.md#runtime-errors) carries the span of the
innermost node with one that was being evaluated when it arose, with the path
it inherits, and whoever has the source finds the text there.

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
which stands only in a block; an `Import`, which stands only in a `Program`; and a `Program`, which
stands only at the root of a tree.

The types, each on a page of its own:

* [`Block`](./block.md)
* [`Call`](./call.md)
* [`Class`](./class.md)
* [`Function`](./function.md)
* [`If`](./if.md)
* [`Import`](./import.md)
* [`Intrinsics`](./intrinsics.md)
* [`IsVoid`](./is-void.md)
* [`Literal`](./literal.md)
* [`Loop`](./loop.md)
* [`Message`](./message.md)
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

* [ASTs from data](./from-data.md): reading a value as a program's AST.
* [From text to nodes](./from-text.md): the nodes each form of the grammar
  parses to.
* [The intrinsics object](./intrinsics-object.md): what an `Intrinsics`
  node stands for.
* [Example](./example.md): a program and its AST.
