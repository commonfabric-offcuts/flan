Flan AST types: `TryAst`
========================

```ts
type TryAst = #core.flan.ast.Try@1 {
  body :: ExpressionAst, catchArg :: ?ArgAst, handler :: ?ExpressionAst,
  finally :: ?ExpressionAst
}
```

`core.flan.ast.Try@1`: a
[`try`](../try-and-throw.md#errors-as-values-try-and-throw), which evaluates its
`body` and produces what that produces. If the body throws an `Error` and there
is a `handler`, the `Try` then evaluates the handler, with the error bound to
`catchArg`'s name, if there is one, and produces what the handler produces. The
`finally` expression, if there is one, is evaluated on every way out, and what
it produces is not used. Breakers pass through.

* `body`: the body.
* `catchArg`: the catch name, an [argument declaration](./ArgAst.md) of kind
  `@required` with a `name` (no placeholder), no `doc`, and no `guard`, which
  the caught error is bound to in the handler, and which may be marked `unused`
  (`catch (unused e)`). Not present for a
  `catch` with no name, or with no `handler`.
* `handler`: the handler. Not present if there is no `catch`.
* `finally`: the `finally` expression. Not present if there is no
  `finally`. A `Try` has a `handler`, a `finally`, or both.

The syntax gives a `Block` as each part, but each may be any expression.
