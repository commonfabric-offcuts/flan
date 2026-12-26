Flan AST types: `OptionalGuardAst`
==================================

```ts
type OptionalGuardAst = #core.flan.ast.OptionalGuard@1 { guard :: VarRefAst }
```

`core.flan.ast.OptionalGuard@1`: a guard <code>:: ?<i>name</i></code> on the
[result](../functions.md#optional-result-guards) of a function, method, or
helper function, or in a [guard check](../guards.md#guard-checks), stating that
a call, or the expression checked, gives a value which the guard accepts, or
produces `void`. It stands only as a [`Function`](./FunctionAst.md)'s
`resultGuard` or a [`GuardCheck`](./GuardCheckAst.md)'s `guard`, never as an
expression. An [`Arg`](./ArgAst.md), a [`VarDef`](./VarDefAst.md), or a
[`ClassVar`](./ClassVarAst.md) states in a field of its own that it may be
`void`, its `kind` or its `opt`, and its `guard` is the `VarRef` alone.

* `guard`: the guard, a reference to it by name, as a `VarRef` which is itself
  the `resultGuard`, or a `GuardCheck`'s `guard`, is. It is never a
  [`VoidGuard`](./VoidGuardAst.md).
