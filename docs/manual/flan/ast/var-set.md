Flan AST types: `VarSet`
========================

```json5
#core.flan.ast.VarSet@1 { name :: Symbol, expr :: Any, opt? :: true }
```

`core.flan.ast.VarSet@1`: an
[assignment](../declarations.md#let-declarations-and-assignments). It is not an
expression: it stands only as a statement of a block, and has no value.

* `name`: the name of the variable assigned, which may be any
  string. It must be bound, where the assignment is evaluated, to the
  variable a mutable `VarDef` makes: a name bound otherwise, or not at all,
  is a [runtime error](../errors.md#runtime-errors). (The parser makes no
  such assignment.)
* `expr`: an expression, whose value the variable is given.
* `opt`: `true` for an **optional**
  assignment, <code><i>name</i> = ?<i>operand</i></code>, where `expr` may
  produce `void`, which the variable is then given; the variable must be one
  declared optional. Without it, an `expr` which produces `void` is a runtime
  error.

A compound assignment, <code><i>name</i> <i>op</i>= <i>expr</i></code>, is a
`VarSet` whose `expr` is the operator's `Call` (as for the operator anywhere),
with a `VarRef` of the name as its first argument and the expression as its
second.
