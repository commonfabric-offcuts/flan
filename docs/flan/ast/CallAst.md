Flan AST types: `CallAst`
=========================

```ts
type CallAst = #core.flan.ast.Call@1 {
  target :: ExpressionAst, message :: ExpressionAst
}
```

`core.flan.ast.Call@1`: a call of a method of a value, which applies a
[`message`](../../../src/flan-system/skeletons/core/base/Message.flan) to the
value: the method the message names is called, with the message's arguments.

* `target`: the expression whose value's method is called.
* `message`: the expression whose value is the message: a
  [`Message`](./MessageAst.md) node, for a call whose shape is known as
  written, or any other expression.

The target is evaluated, then the message; then the method the message names
is looked up on the target's value and called with the message's arguments,
the keywords checked against those the method takes. A message which is not a
`message` is a runtime error, located at `message`: ``Message to apply must be
a `Message`; got a value of class `<class>`.`` [Applying a
message](../../../src/flan-system/skeletons/core/base/Message.flan#applying-a-message),
<code><i>target</i>(&#42;<i>message</i>)</code>, is a `Call` with the message's
own node as its `message`.

## Calls whose shape is known as written

Each [form](../expressions.md#getter-calls-method-calls-bracket-forms-and-calls)
which applies to a value is a `Call` whose `message` is a `Message` node with no
span of its own. That node has the name of the method which the form is defined
as calling, and the form's arguments. The call evaluates the arguments as it
calls the method, and does not need to make a message. An argument which
produces `void` is the error of a call's argument. The names and arguments are:

| Form            | `name`             | `args`              |
|:----------------|:-------------------|:--------------------|
| `t.x`           | `@"get x"`         | none                |
| `t[k]`          | `@"op []"`         | `k`                 |
| `t[a..b]`, `t[a..!b]` | `@"op [..]"`, `@"op [..!]"` | `a`, `b` |
| `t[a..]`, `t[a..!]` | `@"op [..]"`, `@"op [..!]"` | `a`           |
| `t[..b]`, `t[..!b]` | `@"op [..]"`, `@"op [..!]"` | `0`, `b`      |
| `t(a, b)`       | `@"op ()"`         | `a`, `b`            |
| `new t(a, b)`   | `@"op new"`        | `a`, `b`            |
| `t.m(a, b)`     | `@m`               | `a`, `b`            |
| `!t`, `~t`      | `@"op !"`, `@"op ~"` | none              |
| `+t`, `-t`      | `@"op +"`, `@"op -"` | none              |

`f(1, k: x, :y)` is `f` with the `message` `Message { name: @"op ()", args:
[Literal 1], keywords: [@k, VarRef x, @y, VarRef y] }`. The application of a
message written out, `t(*#.m(a))`, is the same `Call` as `t.m(a)`.

A [comparison operator](../operators.md#comparison-operators), `a == b` for
instance, an [arithmetic operator](../operators.md#arithmetic-operators),
`a + b`, a [bitwise operator](../operators.md#bitwise-operators), `a & b`, the
[coercion operator](../operators.md#the-coercion-operator-as), `x as T`, or the
[instance-test operator](../operators.md#the-instance-test-operator-instanceof),
`x instanceof C`, is the call of the [intrinsics
object](./intrinsics-object.md)'s method for the operator: a `Call` whose
`target` is an `Intrinsics` node, whose message's `name` is `@"infix "` and then
the operator (`@"infix =="`), and whose message's `args` are the two operands. A
pickle literal with an expression in it, `#Tag@1(e)` or `#(t) [e]`, is likewise
the call of the intrinsics object's method `pickleFrom`: a `Call` whose `target`
is an `Intrinsics` node, whose message's `name` is `@pickleFrom`, and whose
message's `args` are the tag and the payload. A `quant` and a `#hash[...]` with
an expression in them are such calls too, of `quantFrom` and `hashFrom`, whose
`args` are the unit and the value, or the tag and the `blob`. A `char` with an
expression in it, `#char(e)`, is the call of `@"infix as"`, as `e as Char` is,
but with the class from the intrinsics object: `intrinsics."infix as"(e,
intrinsics.Char)`. An array or record literal with an expression in it is calls
too, as in [arrays](./from-text.md#arrays). A chain of forms nests: in `t.a[1]`,
the `Call` of `@"op []"` has as its `target` the `Call` of `@"get a"`.

## Calls whose message is made as they run

The shape of some method calls and calls is decided only at run time. Those are
the ones with an [argument spread](../expressions.md#expressions) or an optional
argument among their positional arguments, or with an optional or computed
[keyword argument](../functions.md#keyword-arguments) (`k: ?e`, `:?k`, `(k): e`)
or a keyword spread (`...: e`). Each is a `Call` whose `message` is a call of
the intrinsics object's method
[`.message()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#message).
That call is a `Call` whose `target` is an `Intrinsics` node, and whose message
is a `Message` node with the name `message`. The first of its `args` is a
`Literal` of the name which the form is defined as calling (as above). None of
these nodes has a span of its own. The other `args` are the positional
arguments' expression, and, if the call has keyword arguments, the keyword
arguments' expression. The positional arguments' expression is the spread's
conversion, `intrinsics."infix as"(e, intrinsics.Array)` (see
[Arrays](./from-text.md#arrays)), if the arguments are just one spread, `...e`,
and otherwise the node an [array literal](./from-text.md#arrays) of the same
items is, with the argument list's span, from its `(` through its `)`:

| Form                | name        | positional arguments                    |
|:--------------------|:------------|:-----------------------------------------|
| `f(...xs)`          | `@"op ()"`  | `xs`                                     |
| `t.m(...xs)`        | `@m`        | `xs`                                     |
| `t.m(a, ...xs, 2)`  | `@m`        | `[].concat(intrinsics.array(a), xs, [2])` |
| `t.m(1, b, ...xs)`  | `@m`        | `[].concat(intrinsics.array(1, b), xs)`  |

As an item, an [optional argument](../expressions.md#expressions), `?` and an
operand, is the spread of an array which has the operand's value, or which is
empty. That array is the result of a `Block`. The `Block` binds the operand's
value with an optional [`VarDef`](./VarDefAst.md) of the name `opt value` (or,
if the text writes that name as `#ident("opt value")`, `opt value 2`, and so
on). Its result is an `If` on an `IsVoid` of that name, which produces an empty
array or an array of the value. So `f(a, ?b)` has the positional arguments
`[].concat(intrinsics.array(a), Block { statements: [VarDef { name:
@"opt value", expr: b, opt: true }], result: If { test: IsVoid {
expr: VarRef @"opt value" }, then: [], else: intrinsics.array(VarRef
@"opt value") } })`, each node of the `Block` with the span of `?b`.
The operand is evaluated once. An optional array element is the same
spread (see [Arrays](./from-text.md#arrays)).

The keyword arguments' expression, if the call has keyword arguments, is the
node a [record literal](./from-text.md#records) of the same entries is (an
optional keyword argument being an optional entry, a computed keyword
argument, `(k): e`, an entry of a computed key, and a keyword spread,
`...: e`, a spread), with the argument list's span. A call with keyword
arguments and no positional ones has the `Literal` empty array as its
positional arguments. So `f(1, k: x, j: ?y)` has the positional arguments
`Literal [1]` and the keyword arguments
`{}.overlay(intrinsics.record(@k, x), {}.with(@j, ?y))`, as `{ k: x, j: ?y }`
is, and `f(...: r, k: x)` has the keyword arguments of `{ ...r, k: x }`.

Such a call does just what making its message, and then applying it, does. So
its errors are those of the method `message`. Positional arguments which are not
an `array`, or have a hole, are a runtime error (``Arguments must be an `Array`;
got a value of class `<class>`.``, ``Arguments must not have holes; index
<index> is a hole.``), located at the positional arguments' expression. Keyword
arguments which are not a `record` are one too (``Keyword arguments must be a
`Record`; got a value of class `<class>`.``), located at the keyword arguments'
expression. An empty record of keyword arguments is the same as none. For a
function, a message of the name `op ()` calls it with the spread arguments:
`f(...xs)` calls `f` with the elements of `xs`.
