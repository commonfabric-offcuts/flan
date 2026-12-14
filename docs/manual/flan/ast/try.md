Flan AST types: `Try`
=====================

```json5
#core.flan.ast.Try@1 {
  body :: Any, catchParam? :: Param, handler? :: Any, finally? :: Any
}
```

`core.flan.ast.Try@1`: a
[`try`](../try-and-throw.md#errors-as-values-try-and-throw),
which evaluates its `body` and produces what it produces; if the body throws
an `Error` and there is a `handler`, which evaluates the handler instead,
with the error bound to `catchParam`'s name, if there is one, and produces what the
handler produces. The `finally` expression, if there is one, is evaluated on
every way out, and what it produces goes nowhere. Breakers pass through.

* `body`: an expression.
* `catchParam`: a [`Param`](./param.md) of kind `@required` with no `doc`,
  the catch name, which the caught error is bound to in the handler, and
  which may be marked `unused` (`catch (unused e)`). Not present for a
  `catch` with no name, or with no `handler`.
* `handler`: an expression. Not present if there is no `catch`.
* `finally`: an expression. Not present if there is no `finally`. A `Try`
  has a `handler`, a `finally`, or both.

The syntax gives a `Block` as each part, but each may be any expression.
