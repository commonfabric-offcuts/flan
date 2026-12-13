Flan AST types: `Apply`
=======================

```json5
#core.flan.ast.Apply@1 {
  target :: Any, name :: Symbol, args :: Any, keywords? :: Any
}
```

`core.flan.ast.Apply@1`: a call of a method of a value, with its positional
arguments given as one array, and its keyword arguments, if any, as one
record.

* `target`: an expression, whose value's method is called.
* `name`: the method's name.
* `args`: an expression, whose value is the positional arguments: an
  `array` with no holes, whose elements are the arguments, in order.
* `keywords`: an expression, whose value is the keyword
  arguments: a `record`, each of whose keys is a keyword, with its value.

A method call or a call whose shape is decided only as it runs is an
`Apply`: one with an [argument spread](../expressions.md#expressions) or an
optional argument among its positional arguments, or with an optional or
computed [keyword argument](../functions.md#keyword-arguments) (`k: ?e`,
`:?k`, `(k): e`); its
`name` is the one its form is defined as calling (as for a [`Call`](./call.md)).
A call whose shape is known as written, plain keyword arguments included,
is a `Call`. Its `args` is the spread's conversion,
`intrinsics."infix as"(e, intrinsics.Array)` (see [Arrays](./from-text.md#arrays)), if the
arguments are just one spread, `...e`, and otherwise the node an
[array literal](./from-text.md#arrays) of the same items is, with the argument list's span,
from its `(` through its `)`:

| Form                | `name`      | `args`                                   |
|:--------------------|:------------|:-----------------------------------------|
| `f(...xs)`          | `@"op ()"`  | `xs`                                     |
| `t.m(...xs)`        | `@m`        | `xs`                                     |
| `t.m(a, ...xs, 2)`  | `@m`        | `intrinsics.array(a).concat(xs, [2])`    |
| `t.m(1, ...xs, b)`  | `@m`        | `[1].concat(xs).append(b)`               |

An [optional argument](../expressions.md#expressions), `?` and an operand, is,
as an item, the spread of an array of the operand's value, or of no
elements, which is a `Block` that binds the operand's value with an
optional [`VarDef`](./var-def.md) of the name `opt value` (or, if the text
writes that name as `#ident("opt value")`, `opt value 2`, and so on, as for
the names made up in [from text to nodes](./from-text.md)) and produces, by an `If` on an `IsVoid` of it, an
empty array or an array of it. So `f(a, ?b)` is `f` with `args`
`intrinsics.array(a).concat(Block { statements: [VarDef { name:
@"opt value", expr: b, opt: true }], result: If { test: IsVoid {
expr: VarRef @"opt value" }, then: [], else: intrinsics.array(VarRef
@"opt value") } })`, each node of the `Block` with the span of `?b`.
The operand is evaluated once. An optional array element is the same
spread (see [Arrays](./from-text.md#arrays)).

An `Apply`'s keyword arguments, if the call has any, are its `keywords`,
the node a [record literal](./from-text.md#records) of the same entries is (an optional
keyword argument being an optional entry, a computed keyword argument, `(k):
e`, an entry of a computed key, and a keyword spread, `...: e`, a spread),
with the argument list's span. A
call with keyword arguments and no positional ones has an `args` of the
`Literal` empty array. So `f(1, k: x, j: ?y)` is `f` with `args` `Literal
[1]` and `keywords` `intrinsics.record(@k, x)` with `with(@j, ?y)` applied,
as `{ k: x, j: ?y }` is, and `f(...: r, k: x)` has the `keywords` of
`{ ...r, k: x }`.

The target is evaluated, then `args`, then `keywords`, then the method is
looked up and its argument count checked against the array's length, as
for a `Call`, and the keywords checked against those it takes. An `args`
whose value is not an `array`, or has a hole, is a runtime error, located
at `args`, as is a `keywords` whose value is not a `record`, located at
`keywords`, and an error about one of the arguments which the method
reports. An empty `keywords` record is as none. For a function, `Apply`
with `name` `@"op ()"` is a call with spread arguments: `f(...xs)` calls
`f` with the elements of `xs`.
