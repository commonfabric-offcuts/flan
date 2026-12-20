Runtime library: guards
=======================

`core:guards` holds the built-in constructors that make
[guards](../flan/guards.md) -- objects of the class `Guard` (in `core:base`,
under `Object`, final, and not constructable with `new`) that implement the
guard protocol (`.accepts()` and `.assertAccepts()`) alongside classes and
user-defined guard objects. A guard after `::` is a bare name, so a constructed
guard is bound with `const` and then named in an
[argument guard](../flan/functions.md#argument-guards),
[result guard](../flan/functions.md#result-guards), or
[declaration guard](../flan/guards.md#where-a-guard-is-written).

## Constructors

Every constructor accepts optional keyword arguments `name: name :: ?Symbol |
String` and `span: span :: ?Span` to identify the guard (see [naming](#naming)
below):

* `exact(value :: Any, name: name :: ?Symbol | String, span: span :: ?Span) ::
  Guard`: a guard that accepts only values equal to `value` by [data-model
  equality](../data-model/README.md#equality) (`:==:`).
* `union(...members :: [...Any], name: name :: ?Symbol | String, span: span ::
  ?Span) :: Any`: a guard that accepts a value if any member accepts it, tested
  left to right. Takes at least one argument, each of which must be a guard (a
  class, a `Guard`, a `Forwarder`, or an object whose class defines both
  `.accepts()` and `.assertAccepts()`). Nested built-in unions are flattened and
  duplicate members are removed by identity (and exact guards by `:==:` of their
  values, keeping the first occurrence). When neither `name:` nor a locatable
  `span:` is given, either a single remaining member or an argument union guard
  whose members already match the flattened, deduplicated result in order is
  returned directly (`union(Int)` and `union(Int, Int)` return `Int`;
  `union(u1)`, `union(u1, u1)`, `union(u1, Int, String)`, and `union(Int, u1)`
  all return `u1`). When `name:` or a locatable `span:` is given, `union()`
  constructs a new `Guard` carrying that name or span even for a single
  remaining member or matching input union.
* `oneOf(...values :: [...Any], name: name :: ?Symbol | String, span: span ::
  ?Span) :: Guard`: a union of exact guards for one or more values, deduplicated
  by `:==:` (keeping the first). One unique value gives an exact guard; two or
  more give a union of exact guards, which flattens when passed to `union()`.
* `arrayOf(element :: Any, name: name :: ?Symbol | String, span: span :: ?Span)
  :: Guard`: a guard that accepts an [`array`](../data-model/array.md) with no
  holes whose elements are all accepted by `element`, tested in index order.
  `element` must be a guard.
* `from(predicate :: Callable, name: name :: ?Symbol | String, span: span ::
  ?Span) :: Guard`: a guard that wraps a [callable](./function.md#callables)
  returning a `Boolean`. `.accepts(item)` calls `predicate(item)` and requires a
  `Boolean` result (a non-`Boolean` or `void` result is a runtime error,
  [`GivenFunctionResult`](../flan/errors.md#givenfunctionresult)); any error
  `predicate` throws propagates unchanged.

The constructors are built in, and have a [reference
page](../../reference/core/guards.md).

## Naming

Built-in guards are named by where they are made or by a name the program
gives, never synthesized from values or member guards. Every constructor takes:

* `name: name :: ?Symbol | String` -- an explicit name for the guard.
* `span: span :: ?Span` -- a [`Span`](../flan/ast/spans.md) record
  (`{ path :: ?String, start :: ?Int, length :: ?Int }`, with `start` and
  `length` non-negative `int`s and no other keys) naming where the guard was
  made. `span:` exists for code that constructs guards and for guard syntax,
  whose parser will pass each annotation's span to the constructors it desugars
  to.

A guard's `.name` (and its `iota`'s name and [`NotAccepted`](../flan/errors.md#notaccepted)
errors) are chosen in order:

1. `name:`, if given (`iota` takes that name; `NotAccepted` carries
   `{ guardName, className }`).
2. `span:`, if given and it has a location (`path` or `start`), formatted in
   the without-text [location form](./errors.md) (`<path>@<start>+<length>`,
   `<path>@<start>`, `@<start>+<length>`, or `<path>`): `.name` and `iota.name`
   take that location, and `NotAccepted` carries `{ span, className }` and
   reports ``The value must be accepted by the guard made at `<span>`; got
   <value>.`` A span with no location (such as `{}` or `{ length: 3 }`) is
   valid and falls through to the next rule.
3. For `from()` alone, the function's own name if `predicate` is a named
   `Function` (`iota` takes that name; `NotAccepted` carries
   `{ guardName, className }`).
4. Otherwise, a neutral name by kind: `(exact guard)` (from `exact()` and
   single-value `oneOf()`), `(union guard)` (from `union()` and multi-value
   `oneOf()`), `(array guard)` (from `arrayOf()`), or `(predicate guard)` (from
   `from()` with an anonymous function or other callable). Its `iota` has no
   name, and `NotAccepted` carries `{ guardName, className }`.

Uniqueness of guard names is a guideline, not a guarantee: code that makes
multiple guards at one site (such as a loop or a helper function) can pass
`name:` or `span:` to make them distinguishable in error messages.

```console
$ flan
> import guards from core:guards
> const Mode = guards.oneOf(@light, @dark, name: @Mode)
> Mode.name
@Mode
> Mode.accepts(@auto)
false
> const site = { path: "app.flan", start: 10, length: 12 }
> const IntOrStr = guards.union(Int, String, span: site)
> IntOrStr.name
@"app.flan@10+12"
> const Ints = guards.arrayOf(Int)
> Ints.name
@"(array guard)"
> Ints.accepts([1, hole, 2])
false
> const Pos = guards.from(
|   fn (n) => (n instanceof Int) && (n > 0),
|   name: @Positive
| )
> Pos.name
@Positive
> Pos.accepts(-1)
false
> fn show(m :: Mode, v :: IntOrStr, xs :: Ints, n :: Pos) :: IntOrStr => (
|   `${m}, ${v}, ${xs}, ${n}`
| )
> show(@light, "ok", [1, 2], 3)
"@light, ok, [1,2], 3"
```

## The `Guard` class

Every guard made by `core:guards` (other than a single non-`Guard` member
unwrapped by `union()`) is an instance of `Guard`, a final built-in class in
`core:base` under `Object` that cannot be constructed with `new`. Each call to
a constructor allocates a fresh object with the vat's next `iota` sequence
number, except `union()` when it has neither `name:` nor a locatable `span:`
and returns a single remaining member or an argument union guard whose members
already match the flattened, deduplicated result in order (so `union(u1)`,
`union(u1, u1)`, `union(u1, Int, String)`, and `union(Int, u1)` all return
`u1`, whereas two separate calls to `guards.union(Int, String)` produce two
distinct objects).

Besides [an object's](./object.md#methods), a `Guard` has these.

### `.name`

```
.name :: Symbol
```

The guard's display name (from `name:`, `span:`, a named predicate function, or
the neutral kind name).

### `.accepts()`

```
.accepts(item :: Any) :: Boolean
```

Whether this guard accepts `item`.

### `.assertAccepts()`

```
.assertAccepts(item :: Any) :: void
```

Produces `void` if this guard accepts `item`, and otherwise throws
[`NotAccepted`](../flan/errors.md#notaccepted): ``The value must be accepted by
`<guardName>`; got <value>.`` when named (or using a neutral kind name), or
``The value must be accepted by the guard made at `<span>`; got <value>.`` when
identified by `span:`.

### Examples

```console
$ flan
> import { exact, union } from core:guards
> const IntOrNone = union(Int, exact(@none), name: @IntOrNone)
> IntOrNone instanceof base.Guard
true
> IntOrNone instanceof Object
true
> IntOrNone.accepts(1)
true
> IntOrNone.accepts(@none)
true
> IntOrNone.accepts("x")
false
> IntOrNone.assertAccepts("x")
entry8:1:1-28: The value must be accepted by `IntOrNone`; got a value of class `String`.
> try { => IntOrNone.assertAccepts("x") } catch (e) { => e.problem }
#core.problem.NotAccepted@1 {
  className: @String,
  guardName: @IntOrNone
}
> const span = { path: "app.flan", start: 4, length: 9 }
> const Sited = union(Int, exact(@none), :span)
> Sited.assertAccepts("x")
entry12:1:1-24: The value must be accepted by the guard made at `app.flan@4+9`; got a value of class `String`.
> try { => Sited.assertAccepts("x") } catch (e) { => e.problem }
#core.problem.NotAccepted@1 {
  className: @String,
  span: {
    length: 9,
    path: "app.flan",
    start: 4
  }
}
```

## The value

`core:guards` is a [`record`](../data-model/record.md), the same in every vat,
whose values are [functions](./function.md), built-in objects shared by every
vat: `exact`, `union`, `oneOf`, `arrayOf`, and `from`.

## Errors

A non-guard argument to `union()` or `arrayOf()`, a non-callable predicate to
`from()`, an invalid `name:` or `span:` keyword to any constructor, a predicate
returning a non-`Boolean`, or a custom guard whose `.accepts()` returns a
non-`Boolean` is a runtime error:

```console
$ flan
> import { exact, from, union } from core:guards
> union(Int, 42)
entry2:1:1-14: Argument 2 of `union()` must be a guard; got a value of class `Int`.
> exact(1, span: { start: -1 })
entry3:1:1-29: Keyword argument `span` must be a span record: `start` must be an `int`, not negative.
> from(fn (-) => 1).accepts(0)
entry4:1:1-28: The result of the function given to `from()` must be a `Boolean`; got a value of class `Int`.
```
