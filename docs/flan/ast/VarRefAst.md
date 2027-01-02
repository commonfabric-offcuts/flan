Flan AST types: `VarRefAst`
===========================

```ts
type VarRefAst = #core.flan.ast.VarRef@1 { id :: IdAst }
```

`core.flan.ast.VarRef@1`: a variable reference, written as a name or as
<code>#ident("<i>name</i>")</code>; or `this`, the `class` of
<code>class.<i>name</i></code>, or <code>breaker <i>name</i></code>; or what a
`break`, a `continue`, or a `return` refers to.

* `id`: the variable's name, which may be any string; or, for a variable which
  the language makes, its [`VarId`](./VarIdAst.md). A `VarRef` which is a guard
  has a name.
