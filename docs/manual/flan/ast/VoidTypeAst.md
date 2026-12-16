Flan AST types: `VoidTypeAst`
=============================

```ts
type VoidTypeAst = #core.flan.ast.VoidType@1 {}
```

`core.flan.ast.VoidType@1`, whose payload has no fields (but `span`): the
[result type](../functions.md#result-types) `:: void` of a function, method,
or helper function, stating that calls always produce `void`. It stands only
as a [`Function`](./FunctionAst.md)'s `resultType`, never as an expression or
an [`Arg`](./ArgAst.md)'s `type`. Reading a `Function` with a `VoidType`
`resultType` checks that its body gives no result and makes no `return` with a
value; at runtime it adds no check and no cost.
