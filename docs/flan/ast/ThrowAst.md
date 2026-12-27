Flan AST types: `ThrowAst`
==========================

```ts
type ThrowAst = #core.flan.ast.Throw@1 {
  problem :: ExpressionAst, keywords :: ?ExpressionAst
}
```

`core.flan.ast.Throw@1`: a
[`throw`](../try-and-throw.md#errors-as-values-try-and-throw),
which evaluates its `problem`, then its `keywords`, if any, and throws an
error, never producing a value. With no `keywords`, an `Error` is thrown as
it is, and a pickle as the problem of a new `Error`, its stack captured at
the `throw`; with them (the braced form), the problem must be a pickle, and
the record's `cause` (an `Error`) and `stack` (an `array`) give the new
`Error`'s, any other key being a runtime error.

* `problem`: the problem, or the error to throw again.
* `keywords`: the expression which produces the `record` of the keyword
  arguments, as a call's keyword arguments' expression does, its message made at
  run time, and with the same error for a value which is not a `record` (see
  [`Call`](./CallAst.md#calls-whose-message-is-made-at-run-time)). Not present
  for <code>throw <i>x</i></code>; present, and an empty record for none, for
  the braced form.
