Flan AST types: `GuardCheckAst`
===============================

```ts
type GuardCheckAst = #core.flan.ast.GuardCheck@1 {
  expr  :: ExpressionAst,
  guard :: CheckGuardAst
}
```

`core.flan.ast.GuardCheck@1`: a [guard check](../guards.md#guard-checks),
<code><i>expr</i> :: <i>guard</i></code>, which evaluates `expr`, then `guard`,
and produces the value of `expr` if the guard accepts it, by
<code><i>Guard</i>.assertAccepts(<i>value</i>)</code>. An error from that is
located at the `GuardCheck`.

* `expr`: the expression whose value is checked.
* `guard`: the guard, a `VarRef` or an
  [`OptionalGuard`](./OptionalGuardAst.md):
  * With a `VarRef`, an `expr` which produces `void` is a runtime error, located
    at `expr`.
  * With an `OptionalGuard`, which states <code>:: ?<i>name</i></code>, an `expr`
    which produces `void` is not checked, and the `GuardCheck` produces `void`.
