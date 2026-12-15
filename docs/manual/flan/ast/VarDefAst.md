Flan AST types: `VarDefAst`
===========================

```ts
type VarDefAst = #core.flan.ast.VarDef@1 {
  name :: Symbol, expr :: ExpressionAst, mutable? :: true, opt? :: true,
  unused? :: true, doc? :: String
}
```

`core.flan.ast.VarDef@1`: a declaration, a
[`const`](../declarations.md#const-declarations) or a
[`let`](../declarations.md#let-declarations-and-assignments).

* `name`: the name declared, which may be any string.
* `expr`: the expression whose value the name is bound to, which may not
  use `name`, as a declaration's text
  [may not](../declarations.md#const-declarations): a `VarRef` or a `VarSet`
  of it there, which no binding inside `expr` hides, is an
  [AST error](../errors.md#flan-ast-errors).
* `mutable`: `true` for a **mutable**
  declaration, a `let`, which binds the name to a new variable holding the
  value, each time it is evaluated: a [`VarSet`](./VarSetAst.md) may later give
  the variable another value, which every reference to the name in its
  scope then produces, a function's included. Without it (a `const`), the
  binding never changes.
* `opt`: `true` for an **optional**
  declaration, where `expr` may produce `void`, which binds the name to
  `void`, as an omitted [optional parameter](../functions.md#functions) is
  bound: a reference to it then produces `void`. Without it, an `expr` which
  produces `void` is a runtime error.
* `unused`: `true` for a declaration marked
  [unused](../declarations.md#unused-bindings) (`unused const x = 1`),
  whose name nothing reads.
* `doc`: the text of the declaration's
  [doc comment](../doc-comments.md#doc-comments). An optional declaration is
  written
  <code>const ?<i>name</i> = <i>expression</i></code> or <code>let ?<i>name</i>
  = <i>expression</i></code>, and an [optional
  argument](../expressions.md#expressions) desugars to one, as in [calls whose message is made as they run](./CallAst.md#calls-whose-message-is-made-as-they-run). A
  mutable optional declaration's variable may hold `void`, and may be given it
  by an optional `VarSet`.
