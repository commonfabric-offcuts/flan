Flan AST types: `VoidGuardAst`
==============================

```ts
type VoidGuardAst = #core.flan.ast.VoidGuard@1 {}
```

`core.flan.ast.VoidGuard@1`, whose payload has no fields (but `span`): the
[result guard](../functions.md#result-guards) `:: void` of a function, method,
or helper function, stating that calls always produce `void`. It stands only
as a [`Function`](./FunctionAst.md)'s `resultGuard`, never as an expression or
an [`Arg`](./ArgAst.md)'s `guard`. Reading a `Function` with a `VoidGuard`
`resultGuard` checks that its body gives no result and makes no `return` with a
value; at runtime it adds no check and no cost.
