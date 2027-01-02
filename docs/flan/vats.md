Vats
====

A **vat** is where a program runs: one thread of control, and the
[identity-bearing objects](./values.md#identity-bearing-objects) made in it.
Evaluation in a vat is deterministic, and the same in every implementation of a
release: nothing in a vat varies but its input (see
[determinism](#determinism)). So the objects which a program makes, and their
[sequence
numbers](../../src/flan-system/skeletons/core/base/Iota.flan#sequence-numbers),
are the same in every run and in every implementation.

One run of `fvi` is one vat, however many values it reads. A program embedding
the library makes a vat (`Vat`) and evaluates in environments made from the
vat's global environment. A program granted [`vats`](#making-a-vat) makes vats
of its own, each running another program.

An object means something only in its own vat. Nothing about an object shows
which vat it is of: two vats give the same sequence numbers to unrelated
objects. Whatever runs the vats has to tell them apart, and to identify one
durably.

## Making a vat

`vats` is the capability to make vats: to run another program in a vat of its
own, with its own identities and only the capabilities it is granted, and to
call it. It is an object of the class
[`Vats`](../../src/flan-system/skeletons/core/base/Vats.flan), and a program has
it where the evaluating context grants it: [`flan`](../tools/flan.md) does, and
`fvi` does not. A program which is not granted it cannot make vats.

A vat made this way has one program, and one [**grant**](./grant.md#the-grant),
which is fixed when the vat is made. The grant is what the vat is given: a record
of capabilities and data, to whose entries the program's free names are bound. The
program is usually given then too (or else [later](#giving-a-vat-its-code)). It is
given as its AST, which
[`.parse()`](../../src/flan-system/skeletons/core/base/FlanCodeFormat.flan#parse)
of `dataFormats.flanCode` makes of its text, or by [its path](#vats-of-files). Making the vat, with
<code>vats.make(<i>program</i>, grant: <i>grant</i>)</code> (see
[`.make()`](../../src/flan-system/skeletons/core/base/Vats.flan#make)), runs
none of the program's code. The vat is then initialized, once, with
[`vat.init(...)`](../../src/flan-system/skeletons/core/base/Vat.flan#init). That
runs the program's initialization, and returns the vat's **face**, which is what
code outside the vat then calls.

The grant crosses into the vat, and the face out of it, as values cross between
vats ([below](#what-crosses)): an object (a function included) as a forwarder,
whose calls run in the vat; data as it is. The state a program keeps between
calls lives in its face's closure, inside the vat.

The program which makes a vat has it as an object of the class
[`Vat`](../../src/flan-system/skeletons/core/base/Vat.flan), and is its
**controller**: it can end the vat, find out why it ended, and reach the vats
which it made.

```console
$ flan
> const program = dataFormats.flanCode.parse(
|   "let n = 0\nfn main() => fn (k) { n += k; return n }"
| )
> const v = vats.make(program)
> const add = v.init()
> add(1)
1
> add(2)
3
> add(10)
13
```

## Initialization and the face

What `init` does, and which arguments it takes, depends on the program's kind:

* For a program which declares a function `main` at its top level, `init` runs
  its other top-level code, and then calls `main` with the arguments which
  `init` was given, positional and keyword. The result of `main` is the face.
  Such a program has no `=>` result of its own.
* For a top-level program (one parsed with `form: @topLevel`, as `fvi` runs
  one), the face is an object which runs it and writes its results, as the
  keyword arguments of `init` specify: see [below](#top-level-programs).
* Any other program is run by `init`, which takes no arguments, and its result
  is the face.

The arguments cross into the vat as values cross between vats
([below](#what-crosses)). For a program without `main`, arguments which `init`
does not take, or one which it lacks, are an error of the call of `init`,
located there, with the message which any method's call has. Like any error of
an initialization, it ends the vat, though none of the program has run.

```console
$ flan
> const v = vats.make(dataFormats.flanCode.parse("=> 21 * 2"))
> v.init()
42
> const w = vats.make(dataFormats.flanCode.parse("=> 21 * 2"))
> w.init(1)
(entry #4):1:1-9: Method `.init()` takes 0 arguments; got 1.
> w.endReason
#core.problem.VatInitFailed@1 {}
```

A program is made into the form a vat runs by
[desugaring](./desugaring.md): its body becomes a function, the
**init function**, which `vat.init(...)` calls, and which gives the face.

### Top-level programs

A top-level program is a sequence of statements, each of whose values is a
result, run against a value (bound under the name `itemName:` gives, when
the program is parsed) or against none. In a vat, it writes its own results.
Its `init` takes these keyword arguments, and nothing else:

* `resultFile` -- The [output
  stream](../../src/flan-system/skeletons/core/base/OutputStream.flan) the
  results are written to.
* `format` -- The [data
  format](../../src/flan-system/skeletons/core/dataFormats.flan) they are
  written in, such as
  [`debugger.format`](../../src/flan-system/skeletons/core/base/DebuggerFormat.flan),
  which shows objects' state.
* `print` (optional) -- A record of the keyword arguments of the writing,
  such as `layout`; none if it is left out.

These are only for the writing, and the program cannot reach them. If it uses
one of their names free, that is the grant's entry, as for any other name. The
face is an object with one method, [`.run()`](#run).

The emit function, `emit`, writes a result from anywhere,
such as a nested function or a loop, at once: the results and what the
program writes itself come out in the order they are made. An error which a
statement raises and does not catch ends the run. The results written before it
stay written. The caller of `run` can catch the error, as it can any error of a
vat's, and the vat can be run again. An error in writing a result has no
location in the program's text.

The emit function, the face, and the face's class are made by the program's
[desugaring](./desugaring.md#programs-and-imports), and are the vat's
own, though they take none of the numbers of its sequence (see [sequence
numbers](../../src/flan-system/skeletons/core/base/Iota.flan#the-systems-own)).
Nor do the arguments of `init`, which the program cannot reach.
[`fvi`](../tools/fvi.md#expressions) runs its program this way, in a vat of
its own, granted the capabilities its page lists, and initialized with its
result file and the format `--write-format` names.

#### `.run()`

```
.run(item :: ?Any) :: void
```

Runs the program against `item`, which is given exactly when the program runs
against a value, writing each result as it is made, with
<code><i>format</i>.write(<i>resultFile</i>, <i>value</i>, ...:
<i>print</i>)</code>. A statement which produces `void` writes nothing. Each run
is the whole program again.

#### Examples

```console
$ flan
> const program = dataFormats.flanCode.parse(
|   "it + 1; void; it * 10",
|   form: @topLevel,
|   itemName: @it
| )
> const v = vats.make(program)
> const face = v.init(format: dataFormats.fval1, resultFile: stdout)
> face.run(5)
6
50
> face.run(7)
8
70
```

## Giving a vat its code

A vat can also be made with no program, by <code>vats.make(grant:
<i>grant</i>)</code>. It then has to be given one before `vat.init(...)`. The
vat's [`.loader`](../../src/flan-system/skeletons/core/base/Vat.flan#loader) does
that. It is an object of the class
[`Loader`](../../src/flan-system/skeletons/core/base/Loader.flan), whose page
specifies it. A program given this way can have
[modules](./imports.md#projects) of its own, as the program of a project can, and
these are given one by one, each as its AST. So the texts can come from anywhere,
and they never have to be held all at once.

Each thing which is given returns what is needed next, or `void` once nothing is.
What is needed is either what there is of a name (`@kind`), or the module of the
name (`@module`):

```console
$ flan
> const main = "import { twice } from module:math; => twice(21)"
> const math = "export fn twice(x) => x * 2"
> const vat = vats.make()
> vat.loader.addProgram(dataFormats.flanCode.parse(main))
{
  name: "math",
  what: @kind
}
> vat.loader.addName("math", @file)
{
  name: "math",
  what: @module
}
> vat.loader.addModule(
|   "math",
|   dataFormats.flanCode.parse(math, form: @module)
| )
> vat.init()
42
```

A program does the same in a loop, until nothing is needed:

```scala
let ?need = loader.addProgram(program)

while (need?) {
  const name = need[@name]

  need = ?((need[@what] == @kind)
    ? loader.addName(name, @file)
    : loader.addModule(name, moduleOf(name)))
}
```

Here, no module has others in it. Where one can, as in the files of a project (for
which [`vats.make()`](#vats-of-files) has such a loop), the loop looks for each name
instead, and finds a file, a directory, or neither, which it says by the loader's
`.fail()`. An error of anything in the loop, such as a syntax error in
a module's text, leaves the vat in the middle of the addition. A program which is to
use the vat after that [ends the addition
first](../../src/flan-system/skeletons/core/base/Loader.flan#an-addition).

The names of the modules, what is private, the order in which they are loaded, and
the errors of the code are as for [any project](./imports.md#projects). The
errors are those of the call which adds the code, for its caller to catch, and the
vat lives on: the code can be given again. The modules are evaluated by
`vat.init(...)`, before the program, in the vat. They are granted nothing.

### Vats of files

For a program which is in a file, or a project which is in a directory,
<code>vats.make(<i>path</i>, fileSystem: <i>files</i>)</code> does all of that. It
gives the vat the code which [`flan`](../tools/flan.md) would run for the same path,
by the same rules, and what it says of a mistake there is what `flan` prints:

```scala
const files = fileSystem.subDirectory("tools/gen").readOnly()
const vat   = vats.make("tools/gen", fileSystem: files, grant: { :stdout })

vat.init()
```

Only the file system which it's given is used to find and read the files. Here,
that's one which reaches nothing but the one directory. And the vat has just what the
grant has, so the code in the directory can do no more than print. See [vats of
files](../../src/flan-system/skeletons/core/base/Vats.flan#vats-of-files) in the
reference.

### Adding code to a running vat

A module can be added after the vat is initialized too. The loader's
[`.exportsOf()`](../../src/flan-system/skeletons/core/base/Loader.flan#exportsof)
then gives what it exports, evaluating the module first if that isn't done. The
loader can also be passed to another vat, or to the vat which it's for. So a
program which is given its own vat's loader can take in code as it runs:

```console
$ flan
> const program = dataFormats.flanCode.parse("""
|   import { flanCode } from core:dataFormats
|
|   fn main(loader) => fn (name, text) {
|     loader.addModule(
|       name, flanCode.parse(text, form: @module), scope: @public)
|     return loader.exportsOf(name)[@run]()
|   }
| """)
> const vat = vats.make(program)
> const runModule = vat.init(vat.loader)
> runModule("hello", "export fn run() => `Hello!`")
"Hello!"
> runModule("twice", """
|   import { run: hello } from module:hello
|   export fn run() => [hello(), hello()]
| """)
[
  "Hello!",
  "Hello!"
]
```

In the vat itself, what a module exports is the vat's own, so its program can call
it as it does its own functions, and give it what it was granted. For any other
vat, `.exportsOf()` is a call into the vat.

A module which nothing exports is private, and `.exportsOf()` doesn't give what that
has unless it's asked to by an option. Here, `scope: @public` says that the module is
[public](../../src/flan-system/skeletons/core/base/Loader.flan#public-modules), as if
the program had exported it. So any module can import it, too, by `project:hello`,
say.

## What crosses

Values cross between vats in both directions: a vat's grant, the arguments of
its `init`, and its face, and the arguments of a call of a forwarder and its
result. An object or `iota` of one vat is never one of another's; what stands
for it there is the receiving vat's own:

* **Data** crosses as it is. A value which holds an object or `iota` (as
  an array's element, a record's value, a pickle's payload, or a message's
  argument, at any depth) crosses as a copy, in which each of those crosses
  as follows.
* **An [`Error`](../../src/flan-system/skeletons/core/base/Error.flan)** is
  made again in the receiving vat: an `Error` of that vat, of the same problem
  and stack, which cross as data does, with its cause made again too. So an
  error from another vat is an `Error` like any other, which `instanceof Error`
  and `catch` take as one, and which may be the `cause` of a new one.
* **A built-in capability object** is made again in the receiving vat: an object
  of the same class, bound to the same thing outside the vats. A stream (the
  standard streams `stdin`, `stdout`, and `stderr` included, as well as one a
  file system opened) is another stream of the same underlying input or output;
  a `fileSystem` or `vats` is the vat's own where it has one (else another, over
  the same host facility, so that the streams the one opens are the receiving
  vat's objects, and the vats the other makes are that vat's children). A file
  system which is [limited](../../src/flan-system/skeletons/core/base/FileSystem.flan#limited-file-systems)
  or read-only crosses with its limits, and counts as a facility of its own. So
  it never becomes the vat's own full one, nor does a full one become the vat's
  own limited one; a
  terminal object is another reaching the same terminal; and a `debugger`'s
  `format` is the `format` of its `debugger` made again. A vat's
  [`Loader`](../../src/flan-system/skeletons/core/base/Loader.flan) is another for
  that same vat, whichever vat it is in. An output stream made
  again writes through the same output in order with the original, with the same
  `.isTerminal` and `.columns` getters. An input stream made again (a plain
  `InputStream`; a
  [`RewindableInputStream`](../../src/flan-system/skeletons/core/base/RewindableInputStream.flan)
  crosses as a forwarder instead) shares its source, its buffered bytes, and its
  position with the original, so reads interleaved across vats take from the one
  stream in order. Either kind of stream made again is closed with its original:
  closing either one (or the evaluating context closing it, or ending the vat
  which opened the file) closes both, and a later read or write through the
  other is the error of a closed stream.
* **A built-in every vat shares** (a built-in class, a [data
  format](../../src/flan-system/skeletons/core/dataFormats.flan) of
  `core:dataFormats`, a built-in function of `core:tty`, `core:errors`, or
  `core:guards`) crosses as itself: it is the same in every vat already. (A
  function of a `core:` source which is [written in
  Flan](./imports.md#sources-written-in-flan) is each vat's own.) The intrinsics
  object is not one: each vat has its own, whose `iota()` makes that vat's
  `iota`s, so it crosses as any other object does.
* **Any other object**, such as a function, an object of a class a program
  defines, a
  [`RewindableInputStream`](../../src/flan-system/skeletons/core/base/RewindableInputStream.flan),
  a
  [`StreamMark`](../../src/flan-system/skeletons/core/base/StreamMark.flan),
  a
  [`FormatReader`](../../src/flan-system/skeletons/core/base/FormatReader.flan),
  or a breaker (an exit breaker among them), crosses as a **forwarder**: an
  object of the receiving vat, of the class
  [`Forwarder`](../../src/flan-system/skeletons/core/base/Forwarder.flan),
  whose `iota` is a fresh one of that vat's own, named as the object's is. The
  methods which every object has (`iota`, `class`, `==`, and the rest) are the
  forwarder's own, except for `op as`, which an object may define. A call of any
  other method is a **cross-vat call**, and so is a call of the forwarder, and
  an operator's call of one of its methods (`f + 1`, `f as C`, `x as f`, and
  `x instanceof f`). Such a call calls the object's method in the object's own
  vat, synchronously. Its arguments cross into that vat, and its result crosses
  back, as this section states. An `iota` the method makes is of the object's
  vat. So a forwarder for a function is a
  [callable](../../src/flan-system/skeletons/core/base/Function.flan#callables)
  like the function, which a built-in method that calls what it is given (`[1,
  2].map(f)`) calls across the vats in the same way.
* **Any other `iota`** crosses as a stand-in: an `iota` of the receiving
  vat's own, named as the original is.

One object (or `iota`) crossing into a vat twice is the same there both
times (the one forwarder, stand-in, or object made again), so `==` holds;
one crossing back into its own vat is itself again; and one passed on to a
third vat stands there for the original, not for what stood for it in the
second. Within a vat, no two `iota`s have the same number.

```console
$ flan
> fn vatOf(text, ?grant) => vats.make(
|   dataFormats.flanCode.parse(text),
|   grant: ?grant
| )
> const twice = vatOf("=> fn twice(x :: Int) :: Int => x * 2").init()
> vatOf("=> `${f(20)}, ${f.class.name}`", { f: twice }).init()
"40, @Forwarder"
```

An error which a cross-vat call raises is made again in the calling vat (see
[below](#errors)). If the error ends the object's vat, the call raises
`VatEnded`, and so does every later call into that vat. While a vat waits on a
cross-vat call, it [takes none itself](#runs-are-synchronous). An exit breaker
passed to another vat is a forwarder there, and a `break` through the forwarder
ends the vat whose `exit` it is. So a vat which passes its own `exit` lets the
receiver end it, once it is not waiting.

## Errors

A program which a vat cannot be made of is an [error of
`.make()`](../../src/flan-system/skeletons/core/base/Vats.flan#errors-of-make),
and code which a vat cannot be given, an [error of its
loader](../../src/flan-system/skeletons/core/base/Loader.flan#errors), which
leaves the vat as it was but for what was finished. Once the vat has its code:

* An error which the vat's program raises and does not catch ends the call: it
  crosses into the calling vat as an `Error` does ([above](#what-crosses)),
  made again there, and the calling program can catch it. Its stack is the
  vat's, with no frame of the calling program's. The vat lives on, unless the
  call was `init`: a vat whose initialization did not complete ends, with the
  problem `VatInitFailed`.
* A call through a forwarder which fails before any of the vat's code runs
  (with a wrong argument, say, or of a method which the object lacks) is an
  error of the calling vat's, just as the same call of an object of its own is:
  located at the call, with the calling program's stack. So is an error which a
  built-in object of the vat finds by itself, such as that of a `break` whose
  block has finished, with the frame of the built-in first. The `VatEnded` of a
  call through a forwarder which that vat has, for an object of a vat which has
  ended, is one of these.
* A call in which the vat printed to `stdout` may raise `IoFailed` in the calling
  vat once the vat's code for it has finished, as what was printed is written out
  then (see [writes which fail among
  vats](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail-among-vats)).
* A call into a vat which is waiting on a call of its own is such an error of
  the calling vat's too, [`VatBlocked`](./errors.md#vatblocked) (see
  [below](#runs-are-synchronous)). If the vat has ended as it waited, the error
  is `VatEnded`.
* The vat itself **ends** when its program calls `exit`, raises an error
  which [ends the run](./errors.md#errors-which-end-the-run) (one past
  the implementation's limits, say), or has a failure of the engine (such as
  running out of stack). The call raises a catchable `VatEnded` error in the
  calling vat, and so does every later call: <code>The vat has ended:
  <i>reason</i></code>, whose `cause` is an `Error` of the problem which
  ended it (`Exited { status }` for `exit`,
  [`EngineFailure`](./errors.md#enginefailure) for a failure of the
  engine). For an error which ended it, the cause has that error's stack, as
  an error made again in the calling vat does, so that the controller can say
  where in the vat's program the error arose; for any other ending, its stack
  is empty.
* Its controller can end it, with
  [`.end()`](../../src/flan-system/skeletons/core/base/Vat.flan#end) (the
  problem `EndedByController`).
* In an [interactive session](../tools/flan.md#checkpoints), and there alone,
  `Ctrl-C` ends a vat which it stops in the middle of a call (the problem
  [`EndedByInterrupt`](./errors.md#endedbyinterrupt)).

An error which no code in its own vat can catch can be caught in the vat which
called it. The first vat ends, and the call raises `VatEnded`.

A vat may end while it waits on a call into another, if its controller runs in
the meantime, and ends it, or ends itself. Once a vat has ended, none of its
code runs again, nor any code of the vats which it made, at any depth, which end
with it: no `catch`, no `finally`, and nothing which would follow the call that
the code was in the middle of. So the nearest caller which has not itself ended
observes the ending: its call raises `VatEnded`. The code which called `.end()`
goes on, if its own vat has not ended. If the vat of that code's caller has
ended, its result is not used.

The page of [`Vat`](../../src/flan-system/skeletons/core/base/Vat.flan#ending)
describes a vat which has ended.

The caller whose call raises `VatEnded` need not be the vat's maker, which learns
of the ending only if it looks, or if it gave the vat a
[supervisor](#supervisors).

## Runs are synchronous

`vat.init(...)` and a call through a forwarder run the vat's program to the
call's end before they return, in the same thread of control as their caller.
Later, [calls between vats are to be
asynchronous](../future-directions/asynchronous-vat-calls.md), and a synchronous
run is the first step there. It stands for a send whose sender then waits for
its result, and does nothing else until it has it.

So a vat which is waiting on a call which it made into another takes no call. A
call into it, from any vat, is the error [`VatBlocked`](./errors.md#vatblocked)
in the calling vat. None of the waiting vat's code runs, and nothing in it
changes. A call of one of a forwarder's [own methods](#what-crosses) is not a
call into the vat. The vat in which `flan` runs a program, or a session's
entries, is like any other here. A host is not a vat, and is never blocked.

```console
$ flan
> const program = dataFormats.flanCode.parse("=> fn (f) => f(20)")
> const call = vats.make(program).init()
> fn twice(x) => x * 2
> call(twice)
(text)@13+5: Cannot call into a vat which is waiting on a call of its own.
> twice(20)
40
```

In effect, a vat can use an object of another only while that one is not waiting
on it, directly or by way of others. So what one vat gives another to use, such
as a function which stands for a capability, a class, or a guard, is best in a
vat of its own, which has nothing to wait on:

```console
$ flan
> fn vatOf(text, ?grant) => vats.make(
|   dataFormats.flanCode.parse(text),
|   grant: ?grant
| )
> const say = vatOf(
|   "=> fn (text) { stdout.printStr(`[child] ${text}\\n`) }",
|   { :stdout }
| ).init()
> vatOf("say(\"hello\")", { :say }).init()
[child] hello
```

## Supervisors

A vat can be made with a **supervisor**, which is told of what becomes of the
vat: <code>vats.make(<i>program</i>, supervisor: <i>object</i>)</code>. Any
[`Object`](../../src/flan-system/skeletons/core/base/Object.flan) can be one
which has the methods of the **supervisor protocol**:

* [`.unhandledError()`](#unhandlederror) is told of an error which no call
  raises. A supervisor has to have it: `vats.make()` looks for it, and is the
  error [`ObjectLacksMethod`](./errors.md#objectlacksmethod) without it.
* [`.vatEnded()`](#vatended) is told that the vat has ended. A supervisor may
  leave it out.

One object may be the supervisor of several vats. Erlang, Node.js, and E have
precedents for this (see the [references](#references)).

```console
$ flan
> class Log {
|   let ended = []
|   public unhandledError(error, -) { throw error }
|   public vatEnded(-, reason) { ended = [...ended, reason] }
|   public "get ended"() :: Array => ended
| }
> const log = new Log()
> const v = vats.make(
|   dataFormats.flanCode.parse("=> fn () => intrinsics.exit.break(3)"),
|   supervisor: log
| )
> const f = v.init()
> f()
(entry #5):1:1-3: The vat has ended: The vat's program called `exit` with status 3.
> log.ended
[
  #core.problem.Exited@1 {
    status: 3
  }
]
```

### When a supervisor is told

Nobody waits for what comes of telling a supervisor. So the system doesn't call
the method in the middle of what happened. It sends a **message**, which waits
until both of these are so:

* The supervisor's own vat is not in the middle of a call.
* Control returns, from a call between vats or from `.end()`, to a vat **above**
  the supervisor's: the one which made it, or that one's maker, and so on.

Then the message is delivered: the method is called, before the vat to which
control has returned goes on. It takes no call meanwhile, as if it had made this
one.

* **Messages are delivered one at a time, oldest first** of those which can be.
  What the handling of one sends waits until that is done.
* **When the supervisor is told** depends on which vat it is of:
  * One in a vat of its own, which the maker made for it, is told before the
    maker's own call returns. The maker takes [no
    call](#runs-are-synchronous) then, but that vat does.
  * One which is an object of the maker's own is told once the maker's outermost
    call is done. For a program which `flan` runs, that is as the program ends,
    before the value of `--eval` is printed. In an [interactive
    session](../tools/flan.md#interactive-session), it is as each entry ends,
    and what the supervisor does is part of the entry.
* **If a vat which isn't above the supervisor's** made the call in which the vat
  ended, the message waits until control is out of that vat too. So a supervisor
  never runs while a vat which might mean it harm has most of the stack in use.
* **Once the program has ended** by `exit` or an error, nothing more is
  delivered, as its vats have ended with it. The tool which runs it reports the
  errors which were waiting.

```console
$ flan
> const program = dataFormats.flanCode.parse("""
|   class Log {
|     public unhandledError(error, -) { throw error }
|     public vatEnded(-, -) { stdout.printStr("told\\n") }
|   }
|   => new Log()
|   """)
> const log = vats.make(program, grant: { :stdout }).init()
> const f = vats.make(
|   dataFormats.flanCode.parse("=> fn () => intrinsics.exit.break(3)"),
|   supervisor: log
| ).init()
> try { f() } catch { stdout.printStr("caught\n") }
told
caught
```

Two limits keep a mistake from going on for ever, or from filling memory. If the
handling of one message sends another, and the handling of that one sends
another, there are at most 10 such steps. And at most 1,000 messages wait for
one vat. Past either, a supervisor isn't told of an ending, and an error [goes
up](#unhandled-errors).

For the supervisor's vat, a message is a call like any other, so a
[replay](#determinism) has it at its place among the rest.

### Unhandled errors

An **unhandled error** is one which no call raises, so that no code can catch
it. There are three kinds:

* **A file which the host couldn't close,** [as a vat
  ended](../../src/flan-system/skeletons/core/base/OutputStream.flan#closes-which-fail),
  if it ended by itself or for an error, or if `.end()` had raised the error of
  another file. The supervisor of that vat is told of it. If a vat ends with
  others beneath it, that's the supervisor of the one above the rest, and no
  other.
* **An error which a supervisor's method raises.** It **goes up**: if the vat
  which gave that supervisor has one itself, that one is told of it.
* **A failure to write what a supervisor's method printed,** if that is found
  only [once the method is
  done](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail-among-vats).
  It goes up in the same way.

Wherever a vat has no supervisor, or has one which can't be told any more, as
where that one's own vat has ended, the error goes further up, to the supervisor
of the vat which made this one. If there is none all the way up, the tool which
runs the program [reports
it](../../src/flan-system/skeletons/core/base/OutputStream.flan#closes-which-fail),
and the exit status is `1`.

```console
$ flan --eval '
class Careless {
  public unhandledError(error, -) { throw error }
  public vatEnded(-, -) { throw #my.Mistake@1 {} }
}
const v = vats.make(
  dataFormats.flanCode.parse("=> fn () => intrinsics.exit.break(3)"),
  supervisor: new Careless()
)
try { v.init()() } catch {}
=> "done"'; echo "status $?"
"done"
(program):4:27-48: #my.Mistake@1{}
status 1
```

### `.unhandledError()`

```
.unhandledError(error :: Error, vat :: Vat) :: void
```

Is called for an [unhandled error](#unhandled-errors) of the vat's, or of one
beneath it which no supervisor there handled. `error` is the `Error`, as one
[crosses](#what-crosses), and `vat` the maker's `Vat`, as for
[`.vatEnded()`](#vatended).

* **If the method returns,** the error is handled, and goes no further. What it
  returns is not used.
* **If it raises an error,** that goes up. So to pass the error on, throw it. If
  what it raises is another error, which doesn't have the first as its `cause`
  or as a cause of that, then the first goes up too, before it.
* **If it ends its own vat,** or a `Ctrl-C` stops it, the error which it was told
  of goes up.

### `.vatEnded()`

```
.vatEnded(vat :: Vat, reason :: Pickle) :: void
```

Is called once the vat has ended, whoever was told of it by a `VatEnded`, but
not if its controller ended it, by `.end()` or by ending itself. `vat` is the
maker's `Vat`, and `reason` its
[`.endReason`](../../src/flan-system/skeletons/core/base/Vat.flan#endreason). A
supervisor in another vat can compare `vat` with a `Vat` which it was given
before. Calling it is a call into the maker's vat, and so is an error
[while that waits](#runs-are-synchronous). What the method returns is not used.
An error which it raises is an [unhandled error](#unhandled-errors), unless that
ends the supervisor's vat.

## Determinism

The code running in a vat never observes a divergence from the behavior which
this manual and the [reference](../../src/flan-system/) specify. What they
specify is the behavior of one **release** of the runtime, as code in the vat
observes it: the release which
[`core:implementation`](../../src/flan-system/skeletons/core/implementation.flan)
names, as its `build`'s `version`. Given the same input, every implementation of
a release which complies behaves as they specify, and nothing which the code can
see differs from one such implementation to another, or from one run to another.
So two implementations of a release can evaluate a vat in step, and a vat can be
[replayed](../future-directions/replaying-a-vat.md) on any implementation
which complies, of the release which the vat ran on. This is about a single vat:
what can happen in it, and what it can observe. It makes no claim that a network
of vats is replayable together.

New releases come over time, and a release may change the behavior which is
specified, as by providing a newer [version of
Unicode](../../src/flan-system/skeletons/core/implementation.flan#the-unicode-version),
so that one program, given the same input, can behave differently under two
releases, as each specifies. So evaluation in step and replay both need one
release throughout. Every implementation which evaluates a vat in step must be
of the same release, and a replay must be of the release of the run which it
replays.

What comes into a vat from outside it is its **input**, which may differ from
one run, and from one implementation, to another. That is not a divergence, and
a replay gives a vat its input again, from a log. The input is:

* `args`, `argv`, and `env`, as the host makes them (see [`args`, `argv`, and
  `env`](./grant.md#args-argv-and-env)).
* What the vat's capabilities give it: which of them its grant holds, and what
  each call of one returns or raises. That covers the bytes read from `stdin` or
  from a file, as the values `fvi` reads are; whether a file opens, what is at a
  path (as `fileSystem.stat()` tells), and the host's error code (`code`) where
  either fails; whether an output stream is a terminal, and its `.columns`; and
  whether there is a terminal, and how it answers a query, if it does in the
  time allowed.
* The program's text, and the names which its host gives the program and its
  streams, as spans' `path`s hold them (`(program)`, a file's path,
  `(stdin)`).
* What
  [`core:implementation`](../../src/flan-system/skeletons/core/implementation.flan)
  holds: the build's name and version, and the figures of the implementation's
  own limits.
* In an [interactive session](../tools/flan.md#interactive-session), each
  entry, as it is typed.

An implementation which complies departs from the specification in one way
alone: by failing. An **engine failure** is a failure of what runs the
program, not of the program: the engine running out of stack, or failing
otherwise, which is the problem
[`EngineFailure`](./errors.md#enginefailure), or running out of memory, which
ends the process. An error past one of the implementation's own limits (its
bound on strings, say; see [limits](../limits.md)) is a failure of the same
kind. Each is outside the specification by definition: where one implementation
fails, another need not. But the vat in which a failure happens never observes
that divergence, since no code in a vat can catch such a failure. It ends the
run at once (or, in a vat which a program made, that vat), and no `catch` or
`finally` in the vat runs on its way out (see [errors which end the
run](./errors.md#errors-which-end-the-run)). Without that rule, a program could
catch the failure and go on, and its behavior could depend on one
implementation's limits.

A child which a vat makes may be run entirely inside its maker, or run by the
system for it. What a vat observes of another vat's failure is one of three
things:

* A child run entirely inside its maker fails because of how its maker runs
  it. With the maker's engine working to the specification, the child's
  failure follows from that deterministically, and the maker may observe it as
  it observes any other result of code which it chooses to run.
* Where running such a child makes the maker itself fail, as by its own stack
  overflowing, the failure is the maker's, which it cannot catch, and the child
  goes with it.
* A child which the system runs for its maker, or a vat on the other side of a
  link between vats, fails apart from the vat which observes it, and what that
  vat learns of the failure is input. It may infer from it something of the
  engine which ran the other vat, such as its limits, which does not affect its
  own replay.

These are gaps in the specification, which it has yet to close:

* After a read fails, how much of the input it took is not specified, and so
  neither is what a later read of the stream gives (see [mixing
  reads](../../src/flan-system/skeletons/core/base/RewindableInputStream.flan#mixing-reads)).
* `flan` and `fvi` write the standard output in batches. How large a batch grows
  before it is written out is not specified, nor [which reads ask for more
  input](../../src/flan-system/skeletons/core/base/InputStream.flan#reading-ahead),
  before which it is written out too. So neither is which of a vat's
  calls finds a failure in writing what the vat printed, which its code can
  catch, though it is always that vat which finds it, or [the one which called
  it](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail-among-vats).
* Past one of an implementation's [FVJ1
  guarantees](../formats/fvj1.md#implementation-guarantees), nothing is
  promised of what becomes of a value.
* Of a few kinds of value, it is not specified whether two are the [same
  value](./comparing.md#the-same-value): what one literal gives each
  time it is evaluated, the keyword arguments of messages which have none, the
  records which `intrinsics.record()` makes of no arguments, and a value which
  crosses into another vat, and what it is there. A [comparison past the
  limit](./comparing.md#comparisons-past-the-limit) on depth of such values is
  an error, which ends the run, unless they are the same value. So whether the
  code after it runs is not specified either.

An interactive session departs from all of this on purpose: after a failure
which ends the run, it goes on in the same vat, which may keep traces of the
entry which failed (see [checkpoints](../tools/flan.md#checkpoints)).

## References

* The E language's [vat](http://www.erights.org/elib/concurrency/vat.html)
  (erights.org, "The Vat"): the name and the notion, a single thread of
  control together with the objects it hosts, each object hosted by exactly
  one vat. What is sent to a vat of E's waits in a queue, and is delivered one
  at a time, each to its end, as what a [supervisor](#supervisors) is told is.
* Erlang's [supervisors](https://www.erlang.org/doc/system/sup_princ.html): the
  name, and that where one gives up, the one above it acts. And its
  [monitors](https://www.erlang.org/doc/system/ref_man_processes.html#monitors),
  by which a process is told, in a message, that another has ended, and why. A
  supervisor of Erlang's starts its processes, and restarts them, where one of
  Flan's is only told.
* Node.js's
  [`unhandledRejection`](https://nodejs.org/api/process.html#event-unhandledrejection)
  event: a handler which is given the error of a rejected promise which no code
  has handled, and the promise.
