Runtime library: rendering errors
=================================

`core:errors` holds the functions which render the parts of an
[error](./error.md) as text, as a host reports an uncaught one:

* `messageOf(problem :: Pickle | Error) :: String`: a problem's message. For a
  system problem (tagged <code>core.problem.<i>Name</i>@1</code>, one the errors
  catalog has), the catalog's message, from its facts; for any other pickle, and
  for a system problem whose payload lacks a fact, its compact `debug` form.
  Given an `Error`, its problem's message.
* `locationOf(span :: Record, text? :: String) :: String | void`: where a
  span is. With the source text, by lines and columns,
  <code><i>path</i>:<i>line</i>:<i>column</i></code>, then
  <code>-<i>column</i></code> (or <code>-<i>line</i>:<i>column</i></code>) for
  the span's last character if it is longer than one; without it, by code
  points, <code><i>path</i>@<i>start</i>+<i>length</i></code>. The span is a
  record of a `string` `path` and `int`s `start` and `length`, any of which may
  be absent; the path is left out where there is none, and with no `start`, the
  location is the path alone, or `void` if there is none either.

```console
$ fvi --no-read --write-format=compact 'import { locationOf, messageOf } from core:errors
const e = try { => [1][@x] } catch (e) { => e }
[messageOf(e), locationOf(e.stack[0][@span]), locationOf({ start: 3, length: 3 }, "ab\ncdef")]'
["Index must be an `int`; got a value of type `symbol`.","program@69+7","2:1-3"]
```

An uncaught error is reported, by `fvi` and `flan`, as <code><i>location</i>:
<i>message</i></code>, with these for its stack's first frame and its problem.

## The value

`core:errors` is a [`record`](../data-model/record.md), the same in every
vat, whose values are [functions](./function.md), built-in objects shared by
every vat: `messageOf` (sequence number `-23`) and `locationOf` (`-24`).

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
$ flan --eval 'import { messageOf } from core:errors; messageOf(1)'
program:1:40-51: Argument 1 of `messageOf()` must be a value of type `pickle`; got `int`.
```
