Flan AST types: `VarDefAst`
===========================

```ts
type VarDefAst = #core.flan.ast.VarDef@1 {
  name :: Symbol, guard :: ?VarRefAst, expr :: ExpressionAst, mutable :: ?true,
  opt :: ?true, unused :: ?true, doc :: ?String
}
```

`core.flan.ast.VarDef@1`: a declaration, a
[`const`](../declarations.md#const-declarations) or a
[`let`](../declarations.md#let-declarations-and-assignments).

* `name`: the name declared, which may be any string.
* `guard`: the [guard](../guards.md)'s name reference, a `VarRef`,
  resolved in the same scope as `expr` (so it may not use `name` either) and
  referring to an immutable binding. When the declaration runs, `guard` is
  evaluated once just before `expr` is evaluated, and must produce a value (an
  unbound name or a `void` result fails at `guard` before `expr` runs, even
  when `opt` is `true`). After `expr` is evaluated and before `name` is bound,
  the value is checked against
  <code><i>Guard</i>.assertAccepts(<i>value</i>)</code> (skipped when `opt` is
  `true` and `expr` produces `void`), with any failed check located at `guard`
  (or at the `VarDef` if `guard` has no span). When `mutable` is `true`, every
  later [`VarSet`](./VarSetAst.md) to the variable is checked against that
  guard as well.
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
  `void`, as an omitted [optional argument](../functions.md#functions) is
  bound: a reference to it then produces `void`. Without it, an `expr` which
  produces `void` is a runtime error.
* `unused`: `true` for a declaration marked
  [unused](../declarations.md#unused-bindings) (`unused const x = 1`),
  whose name nothing reads.
* `doc`: the text of the declaration's [doc
  comment](../doc-comments.md#doc-comments). An optional declaration is written
  <code>const ?<i>name</i> = <i>expression</i></code> or <code>let ?<i>name</i>
  = <i>expression</i></code> (with a `guard`, <code>const <i>name</i> ::
  ?<i>guard</i> = <i>expression</i></code>), and an [optional
  argument](../expressions.md#expressions) desugars to one, as in [calls whose
  message is made at run
  time](./CallAst.md#calls-whose-message-is-made-at-run-time). A mutable
  optional declaration's variable may hold `void`, and may be given it by an
  optional `VarSet`.
