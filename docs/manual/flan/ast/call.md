Flan AST types: `Call`
======================

```json5
#core.flan.ast.Call@1 {
  target :: Any, name :: Symbol, args :: [...Any], keywords? :: [...Any]
}
```

`core.flan.ast.Call@1`: a call of a method of a value.

* `target`: an expression, whose value's method is called.
* `name`: the method's name.
* `args`: the positional arguments, in order, each an expression.
* `keywords`: the keyword arguments as pairs, in the order written: each
  keyword, a `symbol`, followed by its expression,
  as [`.with()`](../../data-model/record.md#methods) takes its arguments. An
  even number of elements, with no keyword twice. Not present if the call
  has none.

The target is evaluated, then each of `args`, then each expression of
`keywords`, in order; then the method is looked up and called, with the
keywords checked against those it takes. A keyword argument whose
expression produces `void` is a runtime error, located at the expression.

`f(1, k: x, :y)` is `f` with `args` `[Literal 1]` and `keywords` `[@k,
VarRef x, @y, VarRef y]`. A call or method call whose shape is decided only
as it runs, with an argument spread, an optional argument, an optional
keyword argument, a computed keyword argument, or a keyword spread, is an
[`Apply`](./apply.md) instead.

Each [form](../expressions.md#getter-calls-method-calls-bracket-forms-and-calls)
which applies to a value is a `Call`, with the name it is defined as calling:

| Form            | `name`             | `args`              |
|:----------------|:-------------------|:--------------------|
| `t.x`           | `@"get x"`         | none                |
| `t[k]`          | `@"op []"`, or `@"op ?[]"` where `void` is accepted | `k` |
| `t[a..b]`, `t[a..!b]` | `@"op [..]"`, `@"op [..!]"` | `a`, `b` |
| `t[a..]`, `t[a..!]` | `@"op [..]"`, `@"op [..!]"` | `a`           |
| `t[..b]`, `t[..!b]` | `@"op [..]"`, `@"op [..!]"` | `0`, `b`      |
| `t(a, b)`       | `@"op ()"`         | `a`, `b`            |
| `new t(a, b)`   | `@"op new"`        | `a`, `b`            |
| `t.m(a, b)`     | `@m`               | `a`, `b`            |
| `!t`, `~t`      | `@"op !"`, `@"op ~"` | none              |
| `+t`, `-t`      | `@"op +"`, `@"op -"` | none              |

A [comparison operator](../operators.md#comparison-operators), `a == b` for
pickle, an [arithmetic operator](../operators.md#arithmetic-operators), `a + b`,
a [bitwise operator](../operators.md#bitwise-operators), `a & b`, the [coercion
operator](../operators.md#the-coercion-operator-as), `x as T`, or the
[instance-test operator](../operators.md#the-instance-test-operator-instanceof),
`x instanceof C`, is the call of the [intrinsics
object](./intrinsics-object.md)'s method for the operator: a `Call` whose
`target` is an `Intrinsics` node, whose `name` is `@"infix "` and then the
operator (`@"infix =="`), and whose `args` are the two operands. A pickle
literal with an expression in it, `#Tag@1(e)` or `#(t) [e]`, is likewise the
call of the intrinsics object's method `pickle`: a `Call` whose `target` is an
`Intrinsics` node, whose `name` is `@pickle`, and whose `args` are the tag and
the payload. An array or record literal with an expression in it is calls too,
as in [arrays](./from-text.md#arrays). A chain of forms nests: in `t.a[1]`, the `Call` of
`@"op []"` has as its `target` the `Call` of `@"get a"`.
