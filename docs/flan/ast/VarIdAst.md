Flan AST types: `VarIdAst`
==========================

```ts
type VarIdAst = #core.flan.ast.VarId@1 {
  role :: @breaker | @break | @continue | @return | @this | @class | @emit,
  name :: ?Symbol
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
  * `@this`: what `this` refers to in a class's code: in that of an object, the
    object, and in the [static code](../classes.md#static-members), the class.
  * `@class`: what `class` refers to in a [class-side
    reference](../classes.md#class-side-references),
    <code>class.<i>name</i></code>: the class, in the code of an object of it.
  * `@emit`: the emit function of a [top-level
    program](../programs.md#top-level-programs), which its statements' values
    are given to.
* `name`: for a `@breaker`, the name of the `block`, which may be any name. Not
  present for any other.

A `VarId` stands only in these places:

* As the `breakerId` of a [`Block`](./BlockAst.md), where it is that of a
  breaker.
* As the `id` of the first [`Arg`](./ArgAst.md) of the function which a
  top-level program is, where its `role` is `@emit`.
* As the `id` of a [`VarRef`](./VarRefAst.md) which is an expression.

What `this` and `class` refer to is bound by no such field, but by each
[`Class`](./ClassAst.md) in its code. Where there may be a reference to each is
in [ASTs from data](./from-data.md) and [`Class`](./ClassAst.md).
