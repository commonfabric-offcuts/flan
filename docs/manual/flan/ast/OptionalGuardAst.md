Flan AST types: `OptionalGuardAst`
==================================

```ts
type OptionalGuardAst = #core.flan.ast.OptionalGuard@1 { guard :: VarRefAst }
```

`core.flan.ast.OptionalGuard@1`: the
[optional result guard](../functions.md#optional-result-guards)
<code>:: ?<i>name</i></code> of a function, method, or helper function, stating
that a call gives a value which the guard accepts, or produces `void`. It stands
only as a [`Function`](./FunctionAst.md)'s `resultGuard`, never as an
expression. An [`Arg`](./ArgAst.md), a [`VarDef`](./VarDefAst.md), or a
[`ClassVar`](./ClassVarAst.md) states in a field of its own that it may be
`void`, its `kind` or its `opt`, and its `guard` is the `VarRef` alone.

* `guard`: the guard, a reference to it by name, as a `VarRef` which is itself
  the `resultGuard` is. It is never a [`VoidGuard`](./VoidGuardAst.md).
