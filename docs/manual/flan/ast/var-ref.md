Flan AST types: `VarRefAst`
===========================

```ts
type VarRefAst = #core.flan.ast.VarRef@1 { name :: Symbol }
```

`core.flan.ast.VarRef@1`: a variable reference, written as a name or as
<code>#ident("<i>name</i>")</code>.

* `name`: the name referred to, which may be any string.
