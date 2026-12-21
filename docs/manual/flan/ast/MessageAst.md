Flan AST types: `MessageAst`
============================

```ts
type MessageAst = #core.flan.ast.Message@1 {
  name :: Symbol, args :: [...ExpressionAst],
  keywords :: ?[...(Symbol | ExpressionAst)]
}
```

`core.flan.ast.Message@1`: a
[`message`](../../../../src/flan-system/skeletons/core/base/Message.flan) whose
shape is known as written, which evaluates to the message of its name and its
arguments' values.

* `name`: the method's name.
* `args`: the positional arguments, in order.
* `keywords`: the keyword arguments as pairs, in the order written: each
  keyword, a `symbol`, followed by its expression, as
  [`.with()`](../../../../src/flan-system/skeletons/core/base/Record.flan#with)
  takes its arguments. An even number of elements, with no keyword twice. Not
  present if the message has none.

Each of `args` is evaluated, then each expression of `keywords`, in order. An
argument whose expression produces `void` is a runtime error, located at the
expression. As the `message` of a [`Call`](./CallAst.md), it is what every form
which applies to a value has, and the call evaluates its arguments as it
calls the method, with no message made.

A message written in the text, `#.name(arguments)`, is a `Message` with the
span of all of its text, from its `#` through its `)`, if its name is written
as a `memberName` and its arguments are plain, as a call's must be for its
shape to be known as written (see [`Call`](./CallAst.md)); and any other is the
call of the intrinsics object's method `message`, as a call's message made as
it runs is. A `Message` is never a `Literal`, even of literal arguments: `#.m(1,
k: x)` is `Message { name: @m, args: [Literal 1], keywords: [@k, VarRef x] }`.
