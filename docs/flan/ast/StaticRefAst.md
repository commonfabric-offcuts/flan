Flan AST types: `StaticRefAst`
==============================

```ts
type StaticRefAst = #core.flan.ast.StaticRef@1 {
  target :: VarRefAst, name :: Symbol
}
```

`core.flan.ast.StaticRef@1`: a read of a class's private static state in its
own code, as the parser writes `class.<name>` or `C.<name>` where it reaches
that state rather than a method of the class object: the value of the static
variable, or the static helper function, `name`, of the part (see
[`Class`](./ClassAst.md)) of the class `target` evaluates to: the part of the class
`this` is, in that class's static code; the part of the class of the object
`this` is, in its instance code; and the class's own, in the code of a class
inside it (where `this` is that class's). It stands only in the code of the
class it refers to; which class that is follows the scope (a class inside it
which declares the same name refers to itself).

* `target`: the reference which `class` is, a `VarRef` whose `id` is the
  [`VarId`](./VarIdAst.md) of the `role` `@class`, or one to the class's name.
* `name`: the static variable's or static helper function's name.
