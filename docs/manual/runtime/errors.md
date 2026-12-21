Runtime library: rendering errors
=================================

`core:errors` holds the functions which render the parts of an
[error](./error.md) as text, as a host reports an uncaught one:

* `messageOf(problem :: Pickle | Error) :: String`: a problem's message. For a
  system problem (tagged <code>core.problem.<i>Name</i>@1</code>, one the errors
  catalog has), the catalog's message, from its facts; for any other pickle, and
  for a system problem whose payload lacks a fact, its compact `debug` form, but
  for the characters which are not graphic (see [quoting in
  messages](../flan/errors.md#quoting-in-messages)). Given an `Error`, its
  problem's message.
* `locationOf(span :: Span, text :: ?String) :: ?String`: where a
  span is. With the source text, by lines and columns,
  <code><i>path</i>:<i>line</i>:<i>column</i></code>, then
  <code>-<i>column</i></code> (or <code>-<i>line</i>:<i>column</i></code>) for
  the span's last character if it is longer than one; without it, by code
  points, <code><i>path</i>@<i>start</i>+<i>length</i></code>. The span is a
  [`Span`](../flan/ast/spans.md); the path is left out where there is none,
  and is as it is but for the characters which are not graphic (see [quoting in
  messages](../flan/errors.md#quoting-in-messages)); and with no `start`, the
  location is the path alone, or `void` if there is none either.

```console
$ flan
> import { locationOf, messageOf } from core:errors
> const e = try { => [1][@x] } catch (e) { => e }
> messageOf(e)
"Index must be an `Int`; got a value of class `Symbol`."
> locationOf(e.stack[0][@span])
"entry2@19+7"
> locationOf({ start: 3, length: 3 }, "ab\ncdef")
"2:1-3"
```

An uncaught error is reported, by `fvi` and `flan`, as <code><i>location</i>:
<i>message</i></code>, with these for its stack's first frame and its problem.

Both functions are built in, and have a [reference
page](../../../src/flan-system/skeletons/core/errors.flan).

## The value

`core:errors` is a
[`record`](../../../src/flan-system/skeletons/core/base/Record.flan), the same
in every vat, whose values are [functions](./function.md), built-in objects
shared by every vat: `messageOf` and `locationOf`.

The errors catalog, the one place each system problem's message is worded,
is the [errors page](../flan/errors.md#runtime-errors): each converted
entry there names its problem, <code>core.problem.<i>Name</i>@1</code>, and its
payload's fields. Those are the errors of values and calls; those of arithmetic,
comparison, conversion and coercion, and templates; those of options,
streams and files, the data formats' writing, and hashing; a syntax error a
call raises as the program runs, `NotWellFormed`, whose message is the
syntax error's own, location and all (see [syntax
errors](../flan/errors.md#syntax-errors)); and the errors past the
implementation's limits, which no `catch` catches, but whose problems
`messageOf()` renders all the same (see [errors past the
limits](../flan/errors.md#errors-which-end-the-run)).

## Errors

A wrong argument is a runtime error, located at the argument:

```console
$ flan
> import { messageOf } from core:errors
> messageOf(1)
entry2:1:1-12: Argument 1 of `messageOf()` must be a `Pickle`; got a value of class `Int`.
```
