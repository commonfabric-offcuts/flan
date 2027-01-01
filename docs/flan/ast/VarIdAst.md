Flan AST types: `VarIdAst`
==========================

```ts
type VarIdAst = #core.flan.ast.VarId@1 {
  role :: @breaker | @break | @continue | @return, name :: ?Symbol
}
```

`core.flan.ast.VarId@1`: the `id` of a variable which the language makes. It is
not a node, and has no span.

A program names its own variables, each of which has its name, a `symbol`, as
its `id`. A `VarId` is never the same `id` as one of those, so no program can
declare the variable, or hide it, and a program's text refers to it only by the
form of the language which is for that.

* `role`: what the variable is for:
  * `@breaker`: the breaker of a [`block`](../blocks.md#named-blocks-and-break),
    which <code>break <i>name</i></code> and <code>breaker <i>name</i></code>
    refer to.
  * `@break` and `@continue`: the breakers of the two `Block`s which a
    [`while`](../blocks.md#while) is made of.
  * `@return`: the breaker of the `Block` around the body of a
    [function](../functions.md#functions) which uses `return`.
* `name`: for a `@breaker`, the name of the `block`, which may be any name. Not
  present for any other.

A `VarId` stands only as the `breakerId` of a [`Block`](./BlockAst.md) and as
the `id` of a [`VarRef`](./VarRefAst.md) which is an expression. What may refer
to each is in [ASTs from data](./from-data.md).
