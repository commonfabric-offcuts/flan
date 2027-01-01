@this/flan-ast
==============

Flan's parsed form: the AST, the program's desugared form. A parsed program
or expression is a tree of nodes which are data and do nothing, each with a
`kind` naming what it is and a static factory, `of()`. A declaration is a
`VarDef`, with an `id` and the `expr` whose value the id is bound to,
`mutable` for a `let`, whose variable an assignment may change, and `opt`
for one which may bind it to `void`, which an optional argument desugars
to; an assignment is a `VarSet`, with the `id` of a `let`'s variable, the
`expr` whose value it is given, and `opt` for one which may give it `void`.
A parsed program is a `Program`, the root of its tree: its `imports`
(`Import`s, each binding names to what a source binds,
<code><i>scheme</i>:<i>path</i></code>), around its `body`, an expression: a
`Block` (a program `flan` runs), or a lone expression (`flan --eval`'s), or, for
a top-level program (`fvi`'s), a `Function` of the function it emits its results
with (whose id is `VarId.EMIT`) and, if it runs against a value, that value. One
may have a `project` too, the declaration of its project (a `Project`), and
`moduleExports` (`ModuleExport`s, each naming a module which it exports). A
`Program` is not an expression. An expression is a `Class`, a `StaticRef`, a
`Super`, a `SuperConstruct`, a `Throw`, a `Try` (each has a page in the manual),
or one of:

* `Block`: definitions and statements in a scope of their own: its `vars`
  (`VarDef`s, each seeing those before it), then its `funcs` (`Function`s
  with an `id`, bound together, `letrec`), then its statements (expressions
  and `VarSet`s), an optional `result` (the expression of a final `=>`
  statement), and an optional `breakerId`, a `VarId` bound to a new breaker
  for the block, whose `break` ends the block early.
* `VarRef`: an `id` the environment must bind, written as an identifier or as
  <code>#ident("<i>name</i>")</code>; its static `referenceTextOf()` gives that
  written form, as a message shows it (see `@this/text-syntax`'s
  `MessageText`).
* `Literal`: a value in Flan, which is FVAL1's plus the broad tag forms
  FVAL1 cannot carry, with no format prefix.
* `Call`: the application of the value of `message`, a message, to the
  value of `target`, a call of the method the message names with its
  arguments. Every getter call, method call, bracket form, and call, every
  prefix operator, and every comparison, arithmetic, bitwise, and coercion
  (`as`) operator is one, whose message is a `Message`; and so are computed
  pickle, array, and record literals, which desugar to calls of the
  intrinsics object's methods and of arrays' `concat`, `with`, and `without`
  and records' `overlay`, `with`, and `without`, and messages made at run time,
  which are calls of the intrinsics object's method `message`. The target of a
  call of the intrinsics object is an `Intrinsics`. `Call.of()` makes one whose
  message is a `Message`, `Call.applyOf()` one whose message is made at run time
  (every method call or call with an argument spread, an optional argument, an
  optional or computed keyword argument, or a keyword spread among its arguments
  is one), and `Call.ofMessage()` one of any message.
* `Message`: a message whose shape is known as written: the method `name`,
  with `args`, and its plain keyword arguments, if any, as `keywords` (pairs
  of a keyword and its expression, in the order written).
* `VoidWrangler`: two or more expressions with a `??` between each and the
  next.
* `If`: a test and one or two branches, of which the test chooses one to
  evaluate; `&&`, `||`, and `?:` are `If`s too.
* `Loop`: an expression evaluated forever, which only a breaker's `break`
  ends; a `while` is one, between two blocks with breakers.
* `Function`: argument declarations (positional and keyword) and an expression,
  whose
  value is a new function closing over the environment.
* `GuardCheck`: what an expression produces, once a guard has accepted it, as
  `x :: Int` states within an expression.
* `IsVoid`: whether an expression produces `void`; the presence test `x?`
  is a call of `op !` on one.
* `Intrinsics`: the intrinsics object itself, which a runtime evaluates
  without looking any name up.

`FlanAst.isExpression()` tells whether a node is an expression. Parentheses
leave no node. `FreeVariables.of()` lists
the names a program or expression refers to, which the environment it is
evaluated in must bind: for a program, those a statement refers to with no
declaration before it, scoping being lexical. `FreeVariables.occurrencesOf()`
gives the first variable node of each, with its span.

Each node is also a value of the data model: a `FabricPickle` tagged
<code>core.flan.ast.<i>ClassName</i>@1</code> (each class's `TAG`) whose payload
is a record of the node's fields, as the manual's page on Flan AST types
specifies, with an optional `span` (each node's `span` getter), each of whose
fields is optional too, a node without a `path` inheriting the nearest enclosing
node's. The classes add getters over those fields and no `_model_` members,
so a node is equal to, and does just what, a plain pickle with its tag and
payload does. No node keeps its source text; its span stands in for it.
`FlanAst.withoutSpans()` gives a node with every span taken out,
`FlanAst.withSpan()` one with another span of its own, and
`FlanAst.withPath()` one whose span names a path, for a node taken out of a
tree it inherited its path from.

`FlanAst.fromValue()` reads any value as a tree of these nodes: it checks the
value against the types (each node's tag and fields, their forms, and the rules
which concern more than one field) and rebuilds it as typed nodes equal to it,
so that an AST written in a format and read back runs as the parse it came from.
`FlanAst.expressionFromValue()` does the same, requiring an expression at
the root, and `FlanAst.programFromValue()` requiring a `Program`. The first problem is a `FlanAstError` (from `@this/error`)
whose message states where in the tree it is; its factories are here, in the
private `FlanAstErrors`, beside the code which finds the problems.

`@this/flan-parse` makes these trees, and `@this/flan-exec` evaluates them;
this package depends on neither of those.

## References

* The manual's `docs/flan/README.md`: the syntax of the programs and
  expressions this package represents.
* The manual's `docs/flan/ast/README.md`: the Flan AST types, as values.
* `docs/development/implementation-notes.md`, "Flan's parsed form and its
  evaluation".
