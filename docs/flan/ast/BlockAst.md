Flan AST types: `BlockAst`
==========================

```ts
type BlockAst = #core.flan.ast.Block@1 {
  breakerName :: ?Symbol, vars :: ?[...VarDefAst],
  funcs :: ?[...(FunctionAst | ClassAst)],
  statements :: [...(ExpressionAst | VarSetAst)], result :: ?ExpressionAst,
  resultOpt :: ?true
}
```

`core.flan.ast.Block@1`: a [block](../blocks.md#blocks), an expression made of
definitions and statements, evaluated in a scope of its own, which produces
its result's value, or `void` if it has none. The body of a program that
`flan` runs is one, without its braces (see [`Program`](./ProgramAst.md)).

A block states its bindings up front, in sections evaluated before its
statements: first its `vars`, in order, each seeing only those before it;
then its `funcs`, made all together, each closing over the block's scope
with all of the block's names bound, so that each can call any of them,
itself included (`letrec`). Then its statements are evaluated in order, and
then its result, with all of the block's names bound. Making a function from
a `Function` in `funcs` is what evaluating that `Function` would do, but for
its name, which is bound in the block (not only in the function's own
expression).

A block may have a **breaker**, as a [<code>block <i>name</i> { ...
}</code>](../blocks.md#named-blocks-and-break) does: then evaluating it first
makes a new breaker (an [identity-bearing
object](../../../src/flan-system/skeletons/core/base/Breaker.flan)), bound under
the `breakerName` in the block's scope (its definitions, its statements, and its
result). If the breaker's method `break` is called while the block is being
evaluated, the block produces at once what that call gives it, a value or
`void`. Otherwise, the breaker has no effect on what the block produces. A
runtime error in the block is not caught. A block with no breaker makes none.

* `breakerName`: the name the block's breaker is bound to, any name. Not
  present if the block has no breaker. The syntax binds it under the name
  <code>break <i>name</i></code>; the node itself binds whatever name it
  holds.
* `vars`: the declarations, in order. Not present if there are none.
* `funcs`: the function and class statements, in order, each with a `name`.
  Not present if there are none. No name is bound twice among the `VarDef`s,
  `Function`s, and `Class`es. Making a class from a `Class` here is as making
  a function from a `Function`: each closes over the block's scope with all of
  its names bound.
* `statements`: the statements, in order, possibly none.
* `result`: the expression of the block's `=>` statement. Not present if the
  block has none.
* `resultOpt`: `true` where the result may produce `void`, as a result
  written <code>=> ?<i>operand</i></code> may. Only present with a `result`.
  Without it, a result which produces `void` is a runtime error, ``Cannot use
  an expression which produces `void` as the result of this block.``,
  located at the result. If the result is a nested `Block`, which a definition
  after a statement [begins](./from-text.md), the error is located at the nested
  one's result, which is the expression of the `=>` statement in the text.
  `resultOpt` is not about what the block's breaker is given: that need not be a
  value, with or without this.
