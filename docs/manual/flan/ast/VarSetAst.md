Flan AST types: `VarSetAst`
===========================

```ts
type VarSetAst = #core.flan.ast.VarSet@1 {
  name :: Symbol, expr :: ExpressionAst, opt :: ?true
}
```

`core.flan.ast.VarSet@1`: an
[assignment](../declarations.md#let-declarations-and-assignments), which has
no value.

* `name`: the name of the variable assigned, which may be any
  string. It must be bound, where the assignment is evaluated, to the
  variable a mutable `VarDef` makes: a name bound otherwise, or not at all,
  is a [runtime error](../errors.md#runtime-errors). (The parser makes no
  such assignment.)
* `expr`: the expression whose value the variable is given.
* `opt`: `true` for an **optional**
  assignment, <code><i>name</i> = ?<i>operand</i></code>, where `expr` may
  produce `void`, which the variable is then given; the variable must be one
  declared optional. Without it, an `expr` which produces `void` is a runtime
  error.

If the target variable's [`VarDef`](./VarDefAst.md) carries a `guard`, every
non-`void` value produced by `expr` is checked with
<code><i>Guard</i>.assertAccepts(<i>value</i>)</code> before the variable is
updated (skipping `void` when both the variable and the `VarSet` are optional;
the other combinations keep their existing `void` errors).
A failed check throws what `assertAccepts` throws, located at the `VarSet`,
leaving the variable's previous value unchanged.

A compound assignment, <code><i>name</i> <i>op</i>= <i>expr</i></code>, is a
`VarSet` whose `expr` is the operator's `Call` (as for the operator anywhere),
with a `VarRef` of the name as its first argument and the expression as its
second.
