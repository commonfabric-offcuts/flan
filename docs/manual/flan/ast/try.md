Flan AST types: `Try`
=====================

```json5
#core.flan.ast.Try@1 {
  body :: Any, catchName? :: Symbol, catchUnused? :: true, handler? :: Any,
  finally? :: Any
}
```

`core.flan.ast.Try@1`: a
[`try`](../try-and-throw.md#errors-as-values-try-and-throw),
which evaluates its `body` and produces what it produces; if the body throws
an `Error` and there is a `handler`, which evaluates the handler instead,
with the error bound to `catchName`, if there is one, and produces what the
handler produces. The `finally` expression, if there is one, is evaluated on
every way out, and what it produces goes nowhere. Breakers pass through.

* `body`: an expression.
* `catchName`: the name the caught error is bound to in the
  handler. Not present for a `catch` with no name, or with no `handler`.
* `catchUnused`: `true` for a catch name marked
  [unused](../declarations.md#unused-bindings) (`catch (unused e)`), which
  nothing reads. Only with a `catchName`.
* `handler`: an expression. Not present if there is no `catch`.
* `finally`: an expression. Not present if there is no `finally`. A `Try`
  has a `handler`, a `finally`, or both.

The syntax gives a `Block` as each part, but each may be any expression.
