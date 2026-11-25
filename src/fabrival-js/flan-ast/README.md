@this/flan-ast
==============

Flan's parsed form: the AST. A parsed program or expression is a tree of
nodes which are data and do nothing, each with a `kind` naming what it is and
a static factory, `of()` (or, for an `Access`, one per form). `Program` is a
parsed statement list, each statement an `Expression` or a `const`
declaration (a `VarDef`, with a `name` and the `expression` whose value
the name is bound to). An expression's `primary` is a `VarRef` (a name the
environment must bind, written as an identifier or as `#ident("<name>")`;
its static `referenceTextOf()` gives that written form), a `Literal` (a
value in Flan, which is FVAL1's plus the broad tag forms FVAL1 cannot carry,
with no format prefix), a `Construction` (a compound literal with
expressions, `Part`s, at some of its positions, or with `void` entries, each
a `VoidEntry`, or `Spread` entries), or a parenthesized expression; and what
follows it is a getter call, a method call, a bracket form, or a call (each
an `Access`, whose `form` says which); or the expression is a `void`
wrangler (a `VoidWrangler`), two or more expressions with a `??` between each
and the next. An argument that is anything but a literal is a `Part` of the
`Access`, as an expression in a construction is. `FreeVariables.of()` lists
the names a program or expression refers to, which the environment it is
evaluated in must bind: for a program, those a statement refers to with no
declaration before it, scoping being lexical. `FreeVariables.occurrencesOf()`
gives the first variable node of each, with its span.

Each node is also a value of the data model: a `FabricInstance` tagged
`core.flan.ast.<ClassName>@1` (each class's `TAG`) whose payload is a record
of the node's fields, as the manual's page on Flan AST types specifies, with
an optional `span` (each node's `span` getter), each of whose fields is
optional too, a node without a `path` inheriting the nearest enclosing
node's. The classes add getters over those fields and no `_model_` members,
so a node is equal to, and does just what, a plain instance with its tag and
payload does. No node keeps its source text; its span stands in for it.
`FlanAst.withoutSpans()` gives a node with every span taken out,
`FlanAst.withSpan()` one with another span of its own, and
`FlanAst.withPath()` one whose span names a path, for a node taken out of a
tree it inherited its path from.

`@this/flan-parse` makes these trees, and `@this/flan-exec` evaluates them;
neither of those depends on the other, and this package depends on neither.

## References

* The manual's `docs/manual/flan/README.md`: the expression syntax this
  package represents.
* The manual's `docs/manual/flan/ast.md`: the Flan AST types, as values.
* `docs/development/implementation-notes.md`, "Flan's parsed form and its
  evaluation".
