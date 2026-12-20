Runtime library: errors
=======================

An error, in a program, is an object of the class `Error`, which
[`core:base`](./imports.md#core) holds: what a
[`throw`](../flan/try-and-throw.md#errors-as-values-try-and-throw) throws and a
`catch` catches. An error carries three things:

* `problem`: a [pickle](../data-model/pickle.md), what went wrong. It is the
  error's data, and the part a program usually inspects: the system's
  problems are tagged <code>core.problem.<i>Name</i>@1</code>, their payloads
  records of the facts (`core.problem.IndexNotInt@1 { className: @Symbol }`); a
  program's own may be tagged however it likes.
* `stack`: an `array` of frames, the calls which were being evaluated where
  the error was made, from the innermost out, each a record `{ span, name? }`:
  the [span](../flan/ast/spans.md) of what was being evaluated in the frame
  (in the first, where the error arose; in each later one, the call of the
  frame inside it), and the name of the function the frame is a call of, as
  a symbol, absent at the top of the program and for an anonymous function.
  Empty if the error was made with `stack: []`.
* `cause`: the error this one wraps, if it was made with one, else
  [`void`](../flan/evaluation.md#producing-void).

```console
$ flan
> const e = try { => [1][@x] } catch (e) { => e }
> e.problem
#core.problem.IndexNotInt@1 {
  className: @Symbol
}
> e.stack.length
1
> e.cause?
false
```

## The value

An error is an [identity-bearing object](./README.md#identity-bearing-objects):
equal only to itself, and not writable in FVAL1 or the other data formats,
though its `problem` and `stack` are plain data, which are. Throwing an error
again (`throw e`) throws the same object, its stack unchanged. Its class is
`Error`; each error's `iota` is made by the vat it is made in, when it is
made.

## How errors are made

* By [<code>new Error(<i>problem</i>, cause: <i>c</i>, stack:
  <i>s</i>)</code>](../flan/expressions.md#construction-new),
  the class's `op new`: `problem` a pickle, `cause` an `Error`, and `stack`
  an `array` of frames, each a record `{ span, name? }` as above, its span
  holding only the fields a span has (`[]` for none), the keyword arguments
  each optional. It captures the stack at the `new` unless given one, its
  first frame the `new` itself. A wrong argument is a catchable error, as any method's is.
* By a `throw` of a pickle, or the braced <code>throw { <i>problem</i>, cause:
  <i>c</i>, stack: <i>s</i> }</code>, which is the same construction:
  <code>throw <i>pickle</i></code> makes what <code>throw new
  Error(<i>pickle</i>)</code> would, made at the `throw`, and the braced form
  what <code>throw new Error(<i>problem</i>, cause: <i>c</i>, stack:
  <i>s</i>)</code> would, so its stack is captured at the `throw` unless given
  one. An `Error` made with `new` and thrown later keeps the stack of its `new`.
* By the system, for its own errors which a program can catch: the
  errors of values and calls (an index of the wrong class,
  `core.problem.IndexNotInt@1 { className }`, a wrong argument, and so on), and those of arithmetic, comparison,
  conversion and coercion, and templates (division by zero, operands of
  different classes, an `as` that cannot convert, and so on); and those of
  options, streams and files, the data formats' writing, and hashing (a
  value JSON cannot write, a closed stream, a file which cannot be opened,
  and so on); and a syntax error which a call raises as the program runs, as
  a data format's `parse` or `read` does (`core.problem.NotWellFormed@1`;
  the [errors catalog](../flan/errors.md#runtime-errors) names each one's
  problem). Its stack is captured as it leaves the function it arose in, or
  at the `try` it reaches first, so its first frame is where it arose (for a
  syntax error, the call which raised it).
* By its crossing into another [vat](./vats.md#what-crosses): an `Error`
  of one vat is made again in each vat it crosses into, once, of the same
  problem and stack.
* Never for an error past one of the implementation's limits: that ends the
  run, and no `Error` is made of it (see [errors past the
  limits](../flan/errors.md#errors-which-end-the-run)).

Making an error, with its stack, takes time in proportion to how deep the
calls are; throwing one already made does not.

## Methods

Besides those every object has (see [objects](./object.md)), `.class`, which is
`Error`, and `.iota`, an error has these.

### `.problem`

```
.problem :: Pickle
```

The problem.

### `.stack`

```
.stack :: [...Record]
```

The frames. It is made the first time it is read, and is the same value each
time after.

### `.cause`

```
.cause :: Error | void
```

The error this one wraps, or `void`.
