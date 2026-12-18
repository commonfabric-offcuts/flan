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

Every constructor accepts optional keyword arguments
`name: ?name :: Symbol | String` and `span: ?span :: Span` to identify the
guard (see [naming](#naming) below):

* `exact(value :: Any, name: ?name :: Symbol | String, span: ?span :: Span) :: Guard`:
  a guard that accepts only values equal to `value` by
  [data-model equality](../data-model/README.md#equality) (`:==:`).
* `union(...members :: [...Any], name: ?name :: Symbol | String, span: ?span :: Span) :: Any`:
  a guard that accepts a value if any member accepts it, tested left to right.
  Takes at least one argument, each of which must be a guard (a class, a
  `Guard`, a `Forwarder`, or an object whose class defines both `.accepts()`
  and `.assertAccepts()`). Nested built-in unions are flattened and duplicate
  members are removed by identity (and exact guards by `:==:` of their values,
  keeping the first occurrence). When neither `name:` nor a locatable `span:`
  is given, either a single remaining member or an argument union guard whose
  members already match the flattened, deduplicated result in order is returned
  directly (`union(Int)` and `union(Int, Int)` return `Int`; `union(u1)`,
  `union(u1, u1)`, `union(u1, Int, String)`, and `union(Int, u1)` all return
  `u1`). When `name:` or a locatable `span:` is given, `union()` constructs a
  new `Guard` carrying that name or span even for a single remaining member or
  matching input union.
* `oneOf(...values :: [...Any], name: ?name :: Symbol | String, span: ?span :: Span) :: Guard`:
  a union of exact guards for one or more values, deduplicated by `:==:`
  (keeping the first). One unique value gives an exact guard; two or more give
  a union of exact guards, which flattens when passed to `union()`.
* `arrayOf(element :: Any, name: ?name :: Symbol | String, span: ?span :: Span) :: Guard`:
  a guard that accepts an [`array`](../data-model/array.md) with no holes whose
  elements are all accepted by `element`, tested in index order. `element` must
  be a guard.
* `from(predicate :: Callable, name: ?name :: Symbol | String, span: ?span :: Span) :: Guard`:
  a guard that wraps a [callable](./function.md#callables) returning a
  `Boolean`. `.accepts(item)` calls `predicate(item)` and requires a `Boolean`
  result (a non-`Boolean` or `void` result is a runtime error,
  [`GivenFunctionResult`](../flan/errors.md#givenfunctionresult)); any error
  `predicate` throws propagates unchanged.

## Naming

Built-in guards are named by where they are made or by a name the program
gives, never synthesized from values or member guards. Every constructor takes:

* `name: ?name :: Symbol | String` -- an explicit name for the guard.
* `span: ?span :: Span` -- a [`Span`](../flan/ast/spans.md) record
  (`{ path? :: String, start? :: Int, length? :: Int }`, with `start` and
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
$ fvi --no-read --write-format=compact 'import guards from core:guards
const Mode = guards.oneOf(@light, @dark, name: @Mode)
const IntOrStr = guards.union(Int, String, span: { path: "app.flan", start: 10, length: 12 })
const Ints = guards.arrayOf(Int)
const Pos = guards.from(fn (n) => (n instanceof Int) && (n > 0), name: @Positive)
fn show(m :: Mode, v :: IntOrStr, xs :: Ints, n :: Pos) :: IntOrStr => [m, v, xs, n].length
[Mode.name, IntOrStr.name, Ints.name, Pos.name]
show(@light, "ok", [1, 2], 3)
[Ints.accepts([1, hole, 2]), Mode.accepts(@auto), Pos.accepts(-1)]'
[@Mode,@"app.flan@10+12",@"(array guard)",@Positive]
4
[false,false,false]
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

Besides [an object's](./object.md#methods), a `Guard` has:

* `.name :: Symbol` -- The guard's display name (from `name:`, `span:`, a named
  predicate function, or the neutral kind name).
* `.accepts(item :: Any) :: Boolean` -- Whether this guard accepts `item`.
* `.assertAccepts(item :: Any) :: void` -- Produces `void` if this guard
  accepts `item`, and otherwise throws
  [`NotAccepted`](../flan/errors.md#notaccepted): ``The value must be accepted
  by `<guardName>`; got <value>.`` when named (or using a neutral kind name), or
  ``The value must be accepted by the guard made at `<span>`; got <value>.``
  when identified by `span:`.

```console
$ fvi --no-read --write-format=compact 'import { Guard } from core:base
import { exact, union } from core:guards
const IntOrNone = union(Int, exact(@none), name: @IntOrNone)
const Sited = union(Int, exact(@none), span: { path: "app.flan", start: 4, length: 9 })
[IntOrNone instanceof Guard, IntOrNone instanceof Object, IntOrNone.accepts(1), IntOrNone.accepts(@none), IntOrNone.accepts("x")]
try { => IntOrNone.assertAccepts("x") } catch (e) { => [e.problem, errors.messageOf(e)] }
try { => Sited.assertAccepts("x") } catch (e) { => [e.problem, errors.messageOf(e)] }'
[true,true,true,true,false]
[#core.problem.NotAccepted@1{className:@String,guardName:@IntOrNone},"The value must be accepted by `IntOrNone`; got a value of class `String`."]
[#core.problem.NotAccepted@1{className:@String,span:{length:9,path:"app.flan",start:4}},"The value must be accepted by the guard made at `app.flan@4+9`; got a value of class `String`."]
```

## The value

`core:guards` is a [`record`](../data-model/record.md), the same in every vat,
whose values are [functions](./function.md), built-in objects shared by every
vat: `exact` (sequence number `-84`), `union` (`-85`), `oneOf` (`-86`),
`arrayOf` (`-87`), and `from` (`-88`).

## Errors

A non-guard argument to `union()` or `arrayOf()`, a non-callable predicate to
`from()`, an invalid `name:` or `span:` keyword to any constructor, a predicate
returning a non-`Boolean`, or a custom guard whose `.accepts()` returns a
non-`Boolean` is a runtime error:

```console
$ flan --eval 'import { union } from core:guards; union(Int, 42)'
program:1:36-49: Argument 2 of `union()` must be a guard; got a value of class `Int`.

$ flan --eval 'import { exact } from core:guards; exact(1, span: { start: -1 })'
program:1:36-64: Keyword argument `span` must be a span record: `start` must be an `int`, not negative.

$ flan --eval 'import { from } from core:guards; const G = from(fn (-) => 1); G.accepts(0)'
program:1:64-75: The result of the function given to `from()` must be a `Boolean`; got a value of class `Int`.
```
