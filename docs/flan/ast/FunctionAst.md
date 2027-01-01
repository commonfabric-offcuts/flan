Flan AST types: `FunctionAst`
=============================

```ts
type FunctionAst = #core.flan.ast.Function@1 {
  id :: ?Symbol, name :: ?Symbol, args :: [...ArgAst],
  resultGuard :: ?ResultGuardAst, expr :: ExpressionAst, doc :: ?String,
  resultDoc :: ?String, resultOpt :: ?true, unused :: ?true
}
```

`core.flan.ast.Function@1`: a [function](../functions.md#functions) expression,
whose value is a new function (an [identity-bearing
object](../../../src/flan-system/skeletons/core/base/Function.flan), so it takes
the next `iota` sequence number, named after `id` or `name` if there is one)
closing over the environment the node is evaluated in. A call of the function
evaluates `expr` in a scope inside that environment, and produces what `expr`
produces, a value or, with `resultOpt`, `void`. In that scope, each declared
argument is bound by its `kind`. A `required` one is bound to the positional
value passed in its place, and so is an `opt` one, if the call gives a value
there. A `rest` one is bound to an array of the positional values passed after
those. A `keyword` one is bound to the value passed under its `key`, and so is
an `optKeyword` one, if the call gives it. A `VarRef` of an `opt` or an
`optKeyword` one which the call does not give produces `void`. A `keywordRest`
one is bound to a record of the keyword arguments of no `key` among its `args`,
empty if there are none. A placeholder, with no `id`, takes what one of its kind
takes, and binds nothing. The function itself is bound in that scope too, under
its `id`, if it has one. The exceptions are a class's member (see
[`Class`](./ClassAst.md)) and a top-level program's function (see
[`Program`](./ProgramAst.md)), which bind no name of their own. A call with too
few positional arguments, or with too many and no `rest` argument, is a runtime
error, as is one with a keyword argument of no `key` among its `args` (with no
`keywordRest` argument), or without one which a `keyword` argument requires.

* `id`: the function's name, for a function expression or statement with one, or
  a class's helper function.
* `name`: the method's name, for a class's method. No other `Function` has one,
  and one which has it has no `id`.
* `args`: the [argument declarations](./ArgAst.md). The `required` ones come
  first,
  then the `opt` ones, then at most one `rest`, then the keyword ones in any
  order, then at most one `keywordRest`; no two with the same `id` (but
  any number with none, placeholders), and no two with the same `key`.
* `resultGuard`: the [result guard](../functions.md#result-guards), a `VarRef`,
  an [`OptionalGuard`](./OptionalGuardAst.md), or a
  [`VoidGuard`](./VoidGuardAst.md):
  * A `VarRef` names a guard, resolved in the scope around the function (not
    among its own `args` or a function expression's own name). Every normal
    result a call produces is checked once against
    <code><i>Guard</i>.assertAccepts(<i>result</i>)</code> before returning,
    and producing `void` is a runtime error, ``Cannot return `void` from this
    function.`` ([`VoidResult`](../errors.md#voidresult)); both a `void`
    result and a failed check are located at `resultGuard` inside this
    function (or at `expr` if `resultGuard` has no span).
  * An `OptionalGuard` states <code>:: ?<i>name</i></code>: its `guard`, a
    `VarRef`, is resolved, and checks every result which is a value, as a
    `VarRef` `resultGuard` does, and a call may produce `void`.
  * A `VoidGuard` states `:: void`: calls always produce `void`. Its rules are
    enforced when parsing text or reading AST data (`expr` must be a `Block`
    with no `result` -- directly, or inside its `break return` wrapper block
    -- and every unshadowed use of `break return` inside it must be a bare
    `break()` call with no arguments), and `resultOpt: true` is required. It
    adds no runtime check and no extra cost.
* `expr`: the function's body.
* `doc`: the text of a function statement's
  [doc comment](../doc-comments.md#doc-comments) (or a class member's, the
  constructor's included), but for its
  [arguments' and result's section](../doc-comments.md#arguments-and-result).
* `resultDoc`: the text of the `* returns:` of that doc comment's
  [section](../doc-comments.md#arguments-and-result).
* `resultOpt`: `true` where a call may produce `void`, as a function written
  <code>=> ?<i>operand</i></code> may, and as one with a block does (its
  block saying what it produces). Without it, a call whose `expr` produces
  `void` is a runtime error, ``Cannot use an expression which produces `void`
  as the result of this function.``, located at `expr`. Where `expr` is the
  `Block` which a `return` ends (with the `breakerName` `break return`, no
  definitions or statements, and `resultOpt`), this rule is about what the
  `Block`'s result produces, and not about what its breaker is given, which need
  not be a value. Where `resultGuard` is a `VarRef` or an `OptionalGuard`, only
  that determines whether a call may produce `void`.
* `unused`: `true` for a function statement, or a class's helper
  function, marked [unused](../declarations.md#unused-bindings), whose name
  nothing reads; only a `Function` with an `id` may have it.
