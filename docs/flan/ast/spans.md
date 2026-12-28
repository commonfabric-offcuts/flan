Flan AST types: spans
=====================

Every node may have a field `span`, which says where in its source the text of
the node is. It is a `Span`, a record of up to three fields, each of which
may be left out:

```ts
type Span = { path :: ?String, start :: ?Int, length :: ?Int }
```

* `path`: the source's path as it was used when the source was
  read, or, for a program with no file, the name that its syntax errors give
  it, such as `(program)` (see [the names of
  sources](../errors.md#the-names-of-sources)). As a project runs, it is the
  [name of a module](../imports.md#locations-in-a-project), such as
  `project:parser`.
* `start`: the node's first character, counted in code points from
  the start of the source, starting at `0`.
* `length`: the number of code points the node's text takes.

`start` and `length` are each an `int` from 0 through 2^53 - 1
(`9007199254740991`). Where a span is checked (an AST's, as it is
[read](./from-data.md); the argument of
[`locationOf()`](../../../src/flan-system/skeletons/core/errors.flan#locationof);
a guard's
[`span:`](../../../src/flan-system/skeletons/core/guards.flan#naming)), a count
past that is `` `<field>` too large: more than 9007199254740991. ``, after what
the check puts before its problems (``At `span.start`: `` for an AST), and one
which is negative or not an `int` is that check's error for a field not of its
form.

A span with `start` and `length` locates the node's text exactly; one with
`start` alone, its first character; and one with `path` alone, just its
source. A span with `length` but no `start` has no useful meaning, and is best
not written, though it is not an error.

A node whose span has no `path`, or which has no span, takes its path from
the nearest node enclosing it whose span has one: the path is **inherited**.
So a tree from one source needs the path at its root alone, which is how a
parse gives it. A node's span may also give a `path` where a node around it
does, whether or not the two paths are the same. Inheritance stops at a
[literal](./LiteralAst.md): an AST held as a literal's value is data, not part
of the tree around it, and its spans are its own. Where no node around it gives
one either, a span has no path: a stack's spans leave it out, and a [location
made from it](../errors.md#runtime-errors) begins with `@`. That is so of an AST
which a program makes a vat of. In a program which `flan` is itself [given as an
AST](../../tools/flan.md#running-an-ast), such a span has the program's name as
its path.

The text a span covers is the node's own, from the start of its first token
through the end of its last. A comment is not a token, so no span begins or ends
with one: a span ends at the end of its last token, whatever comes after it
(whitespace, a comment, a line break, or an operator), and covers a comment only
between two of its tokens (all of `1 /* c */ + 2`, and of `1 + 2 // c` only
`1 + 2`). A `Call` covers all of its text: its target and what is applied to it
(`a.b[1]`, not just `[1]`), and for an operator, the operator and its operands
(all of `a == b`, and all of `!a`). A `break`, a `continue`, or a `return` is a
`Call` too, and covers its value, while its target, the reference to the
breaker, covers just the words which say which one it is (`return` of
`return x`, and `break k` of `break k x`). An `Intrinsics` node, which has no
text of its own, has no span. Neither does a call's `Message`, nor, for a call
whose message is made at run time, the message and those parts of it which the
call's text has no stretch of (see [`Call`](./CallAst.md)); a message written
alone, `#.m(...)`, covers its text. An expression in parentheses is its inner
expression's node, whose span is the inner text, without the parentheses; a
`Call` applied to it starts at its `(`, as does a
[`GuardCheck`](./GuardCheckAst.md) of it, which ends with the guard's name. A
[declaration](./VarDefAst.md) starts at the word `const` or `let`, and an
[assignment](./VarSetAst.md) at its variable's name. An [argument
declaration](./ArgAst.md) covers its whole form (`?x`, `x :: ?Int`, `...xs`,
`k: ?v`, `:k`, `...: kws`), and a catch name its name; a class's
[variable](./ClassVarAst.md) covers its declaration (`static let ?n = 0`), as
its initializer's assignment does, and a member class's slot the member class
statement. None of these covers the word `unused` before it, nor does any span
cover a doc comment. The `Call` a pickle literal, a `quant`, a `#hash[...]`, or
a `char` is covers the whole of it, and so does the outermost `Call` an array or
record literal is; each node the literal desugars to covers the stretch of the
literal's text it stands for (see [arrays](./from-text.md#arrays)), and a
record's literal key covers the key.

A span is optional, and so is each of its fields. Parsing gives every node a
span with `start` and `length` (but for a node with no text of its own: an
`Intrinsics` node, a call's message as above, and the call of `array` or
`record` with no arguments that an array or record literal starting with a
spread or a `delete` entry starts from, the call which ends a `while`, and the
arguments a desugaring
makes, such as those of a class's constructor when it has none written),
and gives the root the source's path, if it has one. Two ASTs that differ only
in their spans, or only in where their paths are written, are different values;
to compare the trees alone, compare them with every span taken out.

No node holds its source text. A span stands in for it: a
[runtime error](../errors.md#runtime-errors) carries the span of the
innermost node with one that was being evaluated when it arose, with the path
it inherits, and whoever has the source finds the text there.
