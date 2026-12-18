Runtime library: guards
=======================

`core:guards` holds the built-in constructors that make
[guards](./class.md#methods) -- objects of the class `Guard` (in `core:base`,
under `Object`, final, and not constructable with `new`) that implement the
guard protocol (`.accepts()` and `.assertAccepts()`) alongside classes and
user-defined guard objects. A guard after `::` is a bare name, so a constructed
guard is bound with `const` and then named in an
[argument guard](../flan/functions.md#argument-guards),
[result guard](../flan/functions.md#result-guards), or
[declaration guard](../flan/declarations.md#guards).

## Constructors

* `exact(value :: Any) :: Guard`: a guard that accepts only values equal to
  `value` by [data-model equality](../data-model/README.md#equality) (`:==:`).
  Its `.name` is the compact `debug` form of `value` for scalar values whose
  compact form is at most 40 characters (such as `@light`, `true`, `1`, `-0.0`,
  `nan`, or `"ok"`), `(exact <className>)` for a class (such as `(exact Int)`),
  and `(exact <ClassName>)` for compounds, other objects, `iota`s, and scalars
  whose compact form exceeds 40 characters.
* `union(...members :: [...Any]) :: Any`: a guard that accepts a value if any
  member accepts it, tested left to right. Takes at least one argument, each of
  which must be a guard (a class, a `Guard`, a `Forwarder`, or an object whose
  class defines both `.accepts()` and `.assertAccepts()`). Nested built-in
  unions are flattened, duplicate members are removed by identity (and exact
  guards by `:==:` of their values, keeping the first occurrence), and either a
  single remaining member or an argument union guard whose members already
  match the flattened, deduplicated result in order is returned directly
  (`union(Int)` and `union(Int, Int)` return `Int`; `union(u1)`, `union(u1,
  u1)`, `union(u1, Int, String)`, and `union(Int, u1)` all return `u1`). Its
  `.name` joins its members' names with ` | ` (such as `Int | String`).
* `oneOf(...values :: [...Any]) :: Guard`: a union of exact guards for one or
  more values, deduplicated by `:==:` (keeping the first). One unique value
  gives an exact guard; two or more give a union of exact guards (with `.name`
  such as `@light | @dark`), which flattens when passed to `union()`.
* `arrayOf(element :: Any) :: Guard`: a guard that accepts an
  [`array`](../data-model/array.md) with no holes whose elements are all
  accepted by `element`, tested in index order. `element` must be a guard. Its
  `.name` is <code>[...<i>name</i>]</code>, or
  <code>[...(<i>name</i>)]</code> when `element`'s name contains a top-level
  ` | ` (such as `[...(Int | String)]`).
* `from(predicate :: Callable, name: ?name :: Symbol | String) :: Guard`: a
  guard that wraps a [callable](./function.md#callables) returning a `Boolean`.
  `.accepts(item)` calls `predicate(item)` and requires a `Boolean` result (a
  non-`Boolean` or `void` result is a runtime error,
  [`GivenFunctionResult`](../flan/errors.md#givenfunctionresult)); any error
  `predicate` throws propagates unchanged. When `name:` is given, it sets the
  guard's `.name` (and its `iota`'s name); otherwise the function's own name is
  used if `predicate` is a named `Function`, or `(guard)` for an anonymous
  function or any other callable.

```console
$ fvi --no-read --write-format=compact 'import guards from core:guards
const Mode = guards.oneOf(@light, @dark)
const IntOrStr = guards.union(Int, String)
const Ints = guards.arrayOf(Int)
const Pos = guards.from(fn (n) => (n instanceof Int) && (n > 0), name: @Positive)
fn show(m :: Mode, v :: IntOrStr, xs :: Ints, n :: Pos) :: IntOrStr => [m, v, xs, n].length
[Mode.name, IntOrStr.name, Ints.name, Pos.name]
show(@light, "ok", [1, 2], 3)
[Ints.accepts([1, hole, 2]), Mode.accepts(@auto), Pos.accepts(-1)]'
[@"@light | @dark",@"Int | String",@"[...Int]",@Positive]
4
[false,false,false]
```

## The `Guard` class

Every guard made by `core:guards` (other than a single non-`Guard` member
unwrapped by `union()`) is an instance of `Guard`, a final built-in class in
`core:base` under `Object` that cannot be constructed with `new`. Each call to
a constructor allocates a fresh object with the vat's next `iota` sequence
number, except `union()` when it returns a single remaining member or an
argument union guard whose members already match the flattened, deduplicated
result in order (so `union(u1)`, `union(u1, u1)`, `union(u1, Int, String)`, and
`union(Int, u1)` all return `u1`, whereas two separate calls to
`guards.union(Int, String)` produce two distinct objects).

Besides [an object's](./object.md#methods), a `Guard` has:

* `.name :: Symbol` -- The guard's display name, used in
  [`NotAccepted`](../flan/errors.md#notaccepted) messages.
* `.accepts(item :: Any) :: Boolean` -- Whether this guard accepts `item`.
* `.assertAccepts(item :: Any) :: void` -- Produces `void` if this guard
  accepts `item`, and otherwise throws
  [`NotAccepted`](../flan/errors.md#notaccepted) (``The value must be accepted
  by `<guard>`; got <value>.``), with _guard_ this guard's `.name`, just as a
  [class](./class.md#methods) does.

```console
$ fvi --no-read --write-format=compact 'import { Guard } from core:base
import { exact, union } from core:guards
const g = union(Int, exact(@none))
[g instanceof Guard, g instanceof Object, g.accepts(1), g.accepts(@none), g.accepts("x")]
try { => g.assertAccepts("x") } catch (e) { => [e.problem, errors.messageOf(e)] }'
[true,true,true,true,false]
[#core.problem.NotAccepted@1{className:@String,guard:@"Int | @none"},"The value must be accepted by `Int | @none`; got a value of class `String`."]
```

## The value

`core:guards` is a [`record`](../data-model/record.md), the same in every vat,
whose values are [functions](./function.md), built-in objects shared by every
vat: `exact` (sequence number `-84`), `union` (`-85`), `oneOf` (`-86`),
`arrayOf` (`-87`), and `from` (`-88`).

## Errors

A non-guard argument to `union()` or `arrayOf()`, a non-callable predicate or
wrong `name:` keyword to `from()`, a predicate returning a non-`Boolean`, or a
custom guard whose `.accepts()` returns a non-`Boolean` is a runtime error:

```console
$ flan --eval 'import { union } from core:guards; union(Int, 42)'
program:1:36-49: Argument 2 of `union()` must be a guard; got a value of class `Int`.

$ flan --eval 'import { from } from core:guards; const g = from(fn (-) => 1); g.accepts(0)'
program:1:64-75: The result of the function given to `from()` must be a `Boolean`; got a value of class `Int`.
```
