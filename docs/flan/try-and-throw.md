Errors as values: `try` and `throw`
===================================

A program may catch an error and carry on, and raise one of its own. An error is
an object of the class `Error` (in
[`core:base`](../../src/flan-system/skeletons/core/base/Error.flan)), carrying
three things: its **problem**, a
[pickle](../../src/flan-system/skeletons/core/base/Pickle.flan) saying what went
wrong (the error's data: the system's problems are tagged
<code>core.problem.<i>Name</i>@1</code>, and a program's own may be tagged
however it likes); its **stack**, the frames which were being evaluated where
the error was made; and its **cause**, the error it wraps, if any.

<pre>
try { <i>body</i> } catch (<i>name</i>) { <i>handler</i> } finally { <i>block</i> }
try { <i>body</i> } catch { <i>handler</i> }
throw <i>error-or-problem</i>
throw { <i>problem</i>, cause: <i>error</i>, stack: <i>frames</i> }
</pre>

* **`try` is an expression.** It evaluates its body and produces what the
  body produces, value or `void`. If the body throws an `Error`, and there is
  a `catch`, the handler is evaluated instead, with the error bound to the
  name in parentheses (which may be left out, `catch { ... }`), and the `try`
  produces what the handler produces. The name is in scope in the handler
  only, and is bound once, as a function's argument is: an assignment to it
  is a syntax error. A `try` passes `void` through, as an `if` does, and a `=>`
  in its body or handler whose value is not used is an error, as in an `if`'s
  blocks.
* **`finally`** is evaluated on every way out of the `try`: when the body
  (or the handler) finishes, when it throws, and when a breaker (`return`,
  `break`, `continue`, or a named block's) leaves through it. It is not
  evaluated where the run ends within the `try`, as below. Its value is never
  used, so a `=>` in it is always an error. A `try` has a `catch`, a `finally`,
  or both.
* **Breakers pass through.** A `catch` catches errors only: `return`,
  `break`, `continue`, and a named block's breaker go through a
  `try` uncaught (its `finally`, if any, running on the way).
* **An error past a limit ends the run.** A value or text past one of the
  implementation's [limits](../limits.md) (an `int` too large, text or an array
  too long, values nested too deep to compare or write, text nested too deep to
  read) is outside what is promised, so the run ends at once: no `catch` catches
  it, and no `finally` runs on its way out, since once the run is ending, as
  little of the program as possible runs. The limits themselves are values a
  program can read: `core:implementation`'s
  [`limits`](../../src/flan-system/skeletons/core/implementation.flan).
* **A use of an object before it is ready ends the run** the same way: a
  call of a method of an object of a user-defined class before `new` has
  returned it, or of a static method of a user-defined class before its
  static initialization is complete (see
  [readiness](./initialization.md#readiness)).
* **A use of a class's variable before it is assigned ends the run** the same
  way: a read or an assignment of it by code of a member class which runs while
  the object, or the class, is still being made (see [uses before
  assignment](./initialization.md#uses-before-assignment)).
* **A failure of the engine ends the run** the same way: running out of stack,
  say (see [`EngineFailure`](./errors.md#enginefailure)).
* **`exit` ends the run** the same way, though it is not an error: no `catch`
  and no `finally` runs (see [the exit
  breaker](../../src/flan-system/skeletons/core/base/Breaker.flan#the-exit-breaker)).
* **`throw x`** throws: an `Error` again as it is (the same error, its stack
  unchanged); and a pickle as the problem of a new `Error`, whose stack is
  captured at the `throw`. Anything else is a runtime error which
  [ends the run](./errors.md#errors-which-end-the-run), as is a braced
  form's `cause` or `stack` of the wrong class.
* **<code>throw { <i>problem</i>, ... }</code>**, the braced form (after
  `throw`, a `{` always begins it), makes a new `Error` from a problem, which
  must be a pickle, and the keyword arguments `cause` (an `Error`) and `stack`
  (an `array` of frames, `[]` for none, in place of the stack captured at the
  `throw`), each optional, in either order, in any form a call's keyword
  arguments take but a computed keyword or a spread (`:cause`,
  `cause: ?c`). They are evaluated in the order
  written, the problem first. A `cause` or a `stack` does not belong in a
  problem; these are where they go.
* **Both are construction**, the same as
  [<code>new Error(<i>problem</i>, cause: <i>c</i>, stack:
  <i>s</i>)</code>](./expressions.md#construction-new):
  <code>throw <i>pickle</i></code> makes what <code>throw new
  Error(<i>pickle</i>)</code> would, and the braced form what <code>throw new
  Error(<i>problem</i>, <i>keyword arguments</i>)</code> would, each made at the
  `throw` (a `throw` is its own node, which makes the `Error` itself, rather
  than a call of `op new`). An error made with `new` may be kept or passed, and
  thrown later, with the stack of its `new`.
* **A `throw` produces no value**, as `return` does not: it is an escape,
  and it may stand wherever one may.

```console
$ flan
> try { => [1][@x] } catch (e) { => e.problem }
#core.problem.IndexNotInt@1 {
  className: @Symbol
}
> const error = try { throw #my.Oops@1 { x: 1 } } catch (e) { => e }
> error.problem
#my.Oops@1 {
  x: 1
}
> error.cause ?? @none
@none
```

**The stack** is captured when an error is made, as [V8 does
it](https://v8.dev/docs/stack-trace-api) for JavaScript. It is an array of the
frames from the innermost out, each a record `{ span, name?, builtIn? }`. The
`span` is that of what was being evaluated in the frame: in the first frame,
where the error arose, and in each later one, the call of the frame inside it.
It is an empty record for a call with no [span](./ast/spans.md), as in an AST
built without them. The `name` is that of the function or method which the frame
is a call of, as a symbol. It is absent at the top of the program, for an
anonymous function, and for a class's own code (below). The field `builtIn` is
`true` for a frame of [what is built in](#frames-of-what-is-built-in), and
absent for any other. What runs once the error has arisen, such as a `finally`
on its way out, changes none of it. Making an error, with its stack, takes time
in proportion to the depth of the calls; throwing an error already made does
not.

```console
$ flan
> fn f() { throw #a@1(1) }
> try { => f() } catch (e) { => e.stack }
[
  {
    name: @f,
    span: {
      length: 13,
      path: "(entry #1)",
      start: 9
    }
  },
  {
    span: {
      length: 3,
      path: "(entry #2)",
      start: 9
    }
  }
]
```

**What has a frame**: each call of a function or method written in Flan, and
these parts of a class, whatever code is in them (none of which has a name):

* A constructor, in which the initializers of its class's instance variables
  run too. Its call is the `new`; for a superclass's constructor, it is the
  `super(...)` which runs it, or, if the constructor which runs it has none
  written, the whole of that constructor.
* The initializers of a class with no `constructor`, as though they were one's
  whole body. The passing on of the arguments to the superclass has no frame,
  there being no code for it: the superclass's constructor is called where this
  class's would have been, by the `new`, say.
* The initializers of a class's static variables, with its static block. Their
  call is the class's definition (for the ones of a superclass, run on the
  class's part, too).

* A call of a built-in function or method (see
  [below](#frames-of-what-is-built-in)).

The outermost frame is the top of the program, and nothing else has one, such as
a block.

```console
$ flan
> class Base { constructor(x) { throw #a@1(x) } }
> class Derived extends Base { constructor() { super(1) } }
> const e = try { => new Derived() } catch (e) { => e }
> import { locationOf } from core:errors
> e.stack.map(fn (-, frame) => locationOf(frame[@span]))
[
  "(entry #1)@30+13",
  "(entry #2)@45+8",
  "(entry #3)@19+13"
]
```

**An uncaught error** is reported as any runtime error is (see
[Errors](./evaluation.md#errors)): at the span of the first frame of its stack
which is not built in (without a location if there is none), with its problem's
message, which is the errors catalog's for a system problem and the compact
`debug` form of any other pickle.
[`core:errors`](../../src/flan-system/skeletons/core/errors.flan) has the
functions which give these for an error, `messageOf()` and `locationOf()`.

```console
$ flan
> throw #my.Oops@1 { x: 1 }
(entry #1):1:1-25: #my.Oops@1{x:1}
```

**What a `catch` catches:** a `catch` catches every `Error` a `throw`
throws, and of the system's own errors those converted to problems so far: the
errors of values and calls, such as an index of the wrong class
(`core.problem.IndexNotInt@1 { className }`), a method or getter a value lacks, a wrong argument or count of arguments, and `void`
where a value is needed; and the errors of arithmetic, comparison, conversion
and coercion, and templates, such as division by zero
(`core.problem.DivisionByZero@1 {}`) and operands of different classes; and
the errors of options, streams and files, the data formats' writing, and
hashing, such as a value JSON cannot write
(`core.problem.ClassNotWritable@1 { formatName, className }`); and a syntax
error which a call raises as the program runs, as a data format's `parse` or
`read` does (`core.problem.NotWellFormed@1 { formatName?, message, path?,
line?, column? }`) (the [errors catalog](./errors.md#runtime-errors) names
each one's problem).
The errors past the implementation's limits, and the use of an object
before it is ready, pass through every `try`, by design (above), and so do a program's own syntax errors, which arise before
it runs.

## Frames of what is built in

Each call which a program makes of a built-in method or function has a frame,
with these fields:

* `builtIn`: `true`.
* `name`: the name which it is called by. For a method, that is what a class
  would define it as: `@with`, `@"get length"`, `@"op []"`, or `@"op new"` for a
  constructor. For a function, it is the function's own, such as `@messageOf`.
* `span`: the import source which declares it, as a `path`, such as `{ path:
  "core:base" }`. A function written in Flan, as those of
  [`core:options`](../../src/flan-system/core/options.flan) are, has the whole
  span, and so do the other functions of its module which it calls, each of
  which has a frame of its own.

The names of a module's own functions, and the positions in it, change as the
module does: they are for a person to read, and a program should not depend on
them.

```console
$ flan
> const e = try { => [1, 2].map(fn add(-, x) => x + "s") } catch (e) { => e }
> e.stack.map(fn (-, frame) => [frame[@name] ?? "none", frame[@builtIn]?])
[
  [
    @"infix +",
    true
  ],
  [
    @add,
    false
  ],
  [
    @map,
    true
  ],
  [
    "none",
    false
  ]
]
> import { locationOf } from core:errors
> locationOf(e)
"(entry #1)@46+7"
```

As that shows, the frame is in one of two places:

* **First**, for an error which the built-in itself finds, such as a wrong
  argument, a value which it can't convert, or text which it can't parse. The
  next frame has the span of the call.
* **After the frame of what the built-in calls,** and before the one of the code
  which called the built-in, for an error in what the built-in calls. So `map`
  calls the function which it is given, `+` calls an object's method `op +`,
  `as` calls its `op as`, a [template](./templates.md) calls its `map`, and a
  [guard](./guards.md) which was made of another one calls that one's `accepts`.
  An error in how it makes that call, such as a function which takes another
  count of arguments, is one which the built-in itself finds.

A form which is defined as a call of a method has the frame of that call. An
operator is a call of a method of the [intrinsics
object](./ast/intrinsics-object.md), such as `"infix +"`. A template is a call
of its `interpolate`, and an array or record literal with an expression in it is
one or more calls. What a built-in does without the program's code, such as an
operator's use of an `Int`'s own method, has no frame.

An error in the call itself arises in the caller's frame, before there is one
for what is called. That is so of:

* An argument or a receiver which produces `void`, or arguments which have a
  hole.
* A method or getter which the receiver does not have, or a call of what can't
  be called.
* A wrong count of arguments, or a keyword which is unknown or missing, whatever
  is called.
* An argument which its [guard](./functions.md#argument-guards) does not accept.

Neither a `throw` nor a `new` of an `Error` has a frame of its own: the first
frame of the stack has the span of the `throw` or the `new`.

## Errors

The syntax errors of `try` and `throw`, each with where it is located. See
[syntax errors](./errors.md#syntax-errors) for how syntax errors are reported.

* ``Cannot use `<word>` except after the `}` of a `try`'s block, on the
  same line.`` -- The word `catch` or `finally` (_word_) where an expression
  should begin: in particular, one which begins a line after the `}` of a
  [`try`](#errors-as-values-try-and-throw)'s block, since the line break ended
  the `try` there. Or one directly after the `}` of a `try`, an
  [`if`](./blocks.md#if), or a [`while`](./blocks.md#while) which it cannot go
  on with, such as a second `catch`, or a `catch` after the `finally`. Located at
  the word. Anywhere else in an expression, as in `1 catch { 2 }`, the word is an
  unexpected token.
* ``A `try` must be followed by a `catch`, a `finally`, or both.`` -- A
  `try` whose block has neither after it. Located at the `try`.
* ``Cannot use a `try` as an operand without parentheses.``; ``Cannot use a
  `throw` as an operand without parentheses.`` -- As for [an
  `if`](./blocks.md#errors).
* ``A `throw` must be followed by what it throws.`` -- A `throw` followed by
  what ends it. Located at the `throw`. (In a `throw void`, the `void` is a
  [syntax error](./evaluation.md#producing-void). A problem which is any other
  expression which produces `void` is a runtime error.)
* ``A braced `throw` must begin with its problem.`` -- A braced
  [`throw`](#errors-as-values-try-and-throw), `throw { ... }`,
  which is empty, or whose first item is a keyword argument, a spread, or a
  `?`-marked value. Located at the `throw`.
* ``A braced `throw` holds one problem, then any keyword arguments.`` -- A
  braced `throw` with a second item which is not a keyword argument.
  Located at the `throw`.
* ``Cannot use `<key>` in a `throw`: it takes the keyword arguments `cause`
  and `stack`, each at most once.`` -- A braced `throw`'s keyword argument
  other than `cause` and `stack`, a keyword spread (_key_ `...:`), or a
  computed keyword (_key_ `(...):`). The message names every such keyword
  argument of the `throw`, each once: the keywords, in the order of a
  record's keys, and after them `(...):` and then `...:`, which have no key.
  So `throw { #a@1(1), foo: 1, ...: {}, bar: 2 }` is ``Cannot use `bar`,
  `foo`, and `...:` in a `throw`: ...`` Located at the first of them as
  written, the `foo` there. Where another syntax error comes after the first
  of them, the message names those before it. (One given twice is the general
  ``Cannot give the keyword argument `<key>` twice.``)
