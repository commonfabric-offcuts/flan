Flan AST types: `SuperAst`
==========================

```ts
type SuperAst = #core.flan.ast.Super@1 {}
```

`core.flan.ast.Super@1`, whose payload has no fields (but `span`): the
target of a call of a superclass's method, `super.<name>` or
`super.<name>(<args>)`: the object (or, in static code, the class) whose
code it is, seen through its class's superclass, so that a `Call` on it
calls the superclass's method its message names with `this` unchanged. It
stands only as the `target` of a `Call`, in a class's code (see
[`Class`](./ClassAst.md)).
