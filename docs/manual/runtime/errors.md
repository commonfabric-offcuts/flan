Runtime library: rendering errors
=================================

`core:errors` holds the functions which render the parts of an
[error](../../../src/flan-system/skeletons/core/base/Error.flan) as text, as a
host reports an uncaught one:

* `messageOf(problem :: Pickle | Error) :: String`: a problem's message. For a
  system problem (tagged <code>core.problem.<i>Name</i>@1</code>, one the errors
  catalog has), the catalog's message, from its facts; for any other pickle, and
  for a system problem whose facts the catalog cannot make its message from
  (see [a problem's facts](#a-problems-facts)), its compact `debug` form, but
  for the characters which are not graphic (see [quoting in
  messages](../../flan/errors.md#quoting-in-messages)). Given an `Error`, its
  problem's message.
* `locationOf(span :: Span, text :: ?String) :: ?String`: where a
  span is. With the source text, by lines and columns,
  <code><i>path</i>:<i>line</i>:<i>column</i></code>, then
  <code>-<i>column</i></code> (or <code>-<i>line</i>:<i>column</i></code>) for
  the span's last character if it is longer than one; without it, by code
  points, <code><i>path</i>@<i>start</i>+<i>length</i></code>. The span is a
  [`Span`](../../flan/ast/spans.md); the path is left out where there is none,
  and is as it is but for the characters which are not graphic (see [quoting in
  messages](../../flan/errors.md#quoting-in-messages)); and with no `start`, the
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
in every vat, whose values are
[functions](../../../src/flan-system/skeletons/core/base/Function.flan),
built-in objects shared by every vat: `messageOf` and `locationOf`.

The errors catalog, the one place each system problem's message is worded,
is the [errors page](../../flan/errors.md#runtime-errors): each converted
entry there names its problem, <code>core.problem.<i>Name</i>@1</code>, and its
payload's fields. Those are the errors of values and calls; those of arithmetic,
comparison, conversion and coercion, and templates; those of options,
streams and files, the data formats' writing, and hashing; a syntax error a
call raises as the program runs, `NotWellFormed`, whose message is the
syntax error's own, location and all (see [syntax
errors](../../flan/errors.md#syntax-errors)); and the errors past the
implementation's limits, which no `catch` catches, but whose problems
`messageOf()` renders all the same (see [errors past the
limits](../../flan/errors.md#errors-which-end-the-run)).

## A problem's facts

`messageOf()` makes a system problem's message from its facts: the fields of its
payload which the catalog's entry for the problem names, each of the type the
entry gives it. It gives the problem's compact `debug` form instead when:

* the payload is not a `record`, or lacks a field which the entry does not mark
  as one which may be absent;
* a field is not of its type;
* a field is an `array` with nothing in it, which the message would join into a
  phrase, or is an empty `string` or `symbol` which the message shows as it is,
  outside backticks (a phrase, such as what an argument must be, or a word the
  message reads as it is), so that the message would have a gap there; or
* the payload lacks a field which may be absent but which the form of the
  message that the other fields choose shows: a method's `name`, which only a
  function may lack, and a syntax error's `column`, given its `line`.

An empty `string` or `symbol` which the message quotes in backticks is shown as
``` `` ```, as a message quotes the empty string. A field which the entry does
not name is passed over. A span, the type of such a field as `UnboundVariable`'s
`span`, is a `record` read as a [`Span`](../../flan/ast/spans.md) is, field by
field: a `path` which is not a `string`, and a `start` or a `length` which is
not an `int` in its range, is left out (where a check of a span gives an
error), and the rest is kept.

```console
$ flan
> import { messageOf } from core:errors
> messageOf(#core.problem.HashAlgorithmUnknown@1 { algorithm: @"" })
"Unknown hash algorithm: ``."
> messageOf(#core.problem.ReadFailed@1 { why: "" })
"#core.problem.ReadFailed@1{why:\"\"}"
> messageOf(#core.problem.ArgCount@1 { callee: @method, min: 1, actual: 2 })
"#core.problem.ArgCount@1{actual:2,callee:@method,min:1}"
> messageOf(#core.problem.NotAccepted@1 { className: @A, span: { path: "p", start: -1 } })
"The value must be accepted by the guard made at `p`; got a value of class `A`."
```

## Errors

A wrong argument is a runtime error, located at the call, as a built-in
function's error is (see [runtime errors](../../flan/errors.md#runtime-errors)):

```console
$ flan
> import { messageOf } from core:errors
> messageOf(1)
entry2:1:1-12: Argument 1 of `messageOf()` must be a `Pickle`; got a value of class `Int`.
```
