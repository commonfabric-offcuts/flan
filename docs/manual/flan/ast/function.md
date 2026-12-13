Flan AST types: `Function`
==========================

```json5
#core.flan.ast.Function@1 {
  name? :: Symbol,
  params :: [...{
    name :: Symbol, kind :: Symbol, key? :: Symbol, doc? :: String,
    unused? :: true
  }],
  expr :: Any, doc? :: String, resultOpt? :: true, unused? :: true
}
```

`core.flan.ast.Function@1`: a [function](../functions.md#functions) expression,
whose value is a new function (an
[identity-bearing object](../../runtime/function.md), so it takes the next
`iota` sequence number, named after `name` if there is one) closing over the
environment the node is evaluated in. A call of the function evaluates
`expr` in a scope inside that environment, in which each parameter is bound
(a `required` one to the positional argument in its place; an `opt`
one to the positional argument in its place if the call gives one, and
otherwise to `void`, so that a `VarRef` of it produces `void`; a `rest` one
to an array of the positional arguments after those; a `keyword` one to
the keyword argument of its `key`; an `optKeyword` one to that if
the call gives it, and otherwise to `void`; and a `keywordRest` one to a
record of the keyword arguments of no `key` among the parameters, empty if
there are none), and so is the function itself, under its `name`, or
`(anonymous)` if it has none (but for a class's member, see
[`Class`](./class.md), and for a top-level program's function, see
[`Program`](./program.md), which bind no name of their own); it produces what
`expr` produces, a value or, with `resultOpt`, `void`. A call with too few positional arguments, or with too many and
no `rest` parameter, is a runtime error, as is one with a keyword argument
of no `key` among the parameters (with no `keywordRest` parameter), or
without one which a `keyword` parameter takes.

* `name`: the function's name.
* `params`: the parameters, each with `name`, the name the parameter binds;
  `kind`, `@required`, `@opt`, `@rest`, `@keyword`, `@optKeyword`, or
  `@keywordRest`; for `@keyword` and `@optKeyword` only, `key`, the keyword;
  optionally, `doc`, the text of the parameter's
  [doc comment](../doc-comments.md#doc-comments); and `unused`, `true`,
  for a parameter marked [unused](../declarations.md#unused-bindings). The
  `required` ones come first, then the `opt` ones, then at most one `rest`,
  then the keyword ones in any order, then at most one `keywordRest`; no
  two with the same `name`, and no two with the same `key`.
* `expr`: an expression.
* `doc`: the text of a function statement's
  [doc comment](../doc-comments.md#doc-comments).
* `resultOpt`: `true` where a call may produce `void`, as a function written
  <code>=> ?<i>operand</i></code> may, and as one with a block does (its
  block saying what it produces). Without it, a call whose `expr` produces
  `void` is a runtime error, ``Cannot use an expression which produces `void`
  as the result of this function.``, located at `expr`.
* `unused`: `true` for a function statement, or a class's helper
  function, marked [unused](../declarations.md#unused-bindings), whose name
  nothing reads; only a `Function` with a `name` may have it.
