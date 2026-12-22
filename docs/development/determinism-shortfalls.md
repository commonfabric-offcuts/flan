Determinism Shortfalls
======================

The manual's [determinism](../manual/runtime/README.md#determinism) is the
goal: code in a vat never observes a divergence from the specified behavior, so
that implementations can evaluate a vat in step, and replay one, on any of
them. This page lists what the implementations here do which falls short of
that: each thing which code in a vat can observe, and which differs, or could
differ, from one implementation or host to another; why; and what closing it
takes. An entry goes when its shortfall is closed, and one is added when a new
one is found.

The entries are of the JS implementation, `src/flan-js`, unless they say
otherwise. A statement about another implementation is about any which takes
the same approach.

## Iota sequence numbers

Code observes an `iota`'s number through `.sequence`, the `debug` form
(`#Iota(10)`, `#Function(12)`, `#Point(7)`), a template's hole, which renders a
value in that form, `debugger.inspect()`, the order of `iota`s and objects, and
a `flan` hash, which hashes an identity-bearing object by its number. The
manual leaves the numbers to the implementation (see [sequence
numbers](../manual/runtime/iota.md#sequence-numbers)), and the JS's follow from
how it is built:

* The shared built-ins (classes, metaclasses, the `core:` functions, the data
  formats, `core:intrinsics`, and the shared guards) take numbers from `-1`
  down in the order the JS modules load: `Any` is `-1`, `Float` `-15`, `Int`
  `-19`, `dataFormats.fval1` `-94`.
* A vat which a host makes, as `flan` and its interactive session do, numbers
  its built-in objects from `0`, those granted in the order of
  `BuiltIns.NAMES`, then its exit breaker, then its intrinsics object: in
  `flan`, `stdout` is `0`, `debugger.format` `7`, `intrinsics.exit` `8`, and
  `intrinsics` `9`, so a program's first `iota` is `10`.
* `fvi` runs its program in a vat which its system program, `fviMain`, makes
  with `vats.make()`. There the exit breaker is `0` and `intrinsics` `1`; the
  grant crosses in, in the order of its keys, as `2` (`debugger`) through `8`
  (`terminal`), `stdout` being `7`; the init function is `9`, and the result
  file, which crosses in as the vat is initialized, `10`; the top-level
  program's desugaring makes two functions (`11` and `12`), the class `VatFace`
  and its metaclass (`13`, `14`), the face (`15`), and the face's `run` (`16`).
  So the program's first `iota` is `17`.
* A `core:` source written in Flan is evaluated in the vat when a program first
  imports it, and what it makes takes the vat's next numbers: importing
  `core:options` takes fourteen, so that in `flan` the program's first `iota`
  is `24` rather than `10`.
* Objects which no program can reach take numbers too: an object of a class
  takes one more for each of the class's methods and helper functions, a
  function made for the object, and a class one more for each static method.
* A breaker takes a number only where its block uses `breaker k`, as the
  manual allows.
* The Rust implementation (`src/flan-rust`) numbers its built-ins differently
  from the JS: `intrinsics` is `0`, `stdout` `1`, `stderr` `2`, and
  `intrinsics.exit` `3`, so a program's first `iota` is `4` (where the JS's is
  `10`); its shared built-in classes agree with the JS on 14 of 16 checked,
  differing on `Message` (`-35` in Rust vs `-37` in JS) and `Function` (`-41`
  vs `-39`).

Closing it takes a rule in the manual for every number which code can see,
which each implementation then follows: the objects a vat has before its
program runs, in order (as `flan`'s are now, whatever the host); the order in
which what crosses into a vat is numbered; which objects take numbers, so that
none which no program reaches does; and numbers for the shared built-ins and
for what a `core:` source makes, by a stated rule or outside the vat's own
sequence, so that they depend neither on the order in which an implementation
loads its code nor on which sources a program imports. Conformance cases then
pin the numbers.

## A child's stack overflow

The JS's vats, which `vats.make()` makes, run in their maker's thread, on the
one native stack which its calls are on: a call into a vat runs to its end
before it returns, and a vat ends when its maker does. A child's stack
overflow comes where that shared stack runs out, which is the engine's, not
something which the specification fixes. Yet the JS reports it as the child's
failure, ending the child alone, and the maker catches it: the call raises
`VatEnded`, whose cause, like the vat's `.endReason`, is
`EngineFailure { kind: @stackOverflow }`, and the maker goes on. The same goes
for an error past one of the implementation's own limits in a child, such as
`TextTooLong`, past its bound on strings. (An error past a limit of the
language is fixed by the specification, and running out of memory ends the
process, maker and child alike.)

How deep a child's recursion reaches before that depends on how deep its maker's
calls are, and on the engine's state. Measured with `flan` on Node 26.15.0, a
child whose function recurses `n` deep, with the maker finding the most `n`
which does not overflow, reaches 1,250 calls the first time from the maker's
top level, about 2,000 from there once the engine has compiled the code, 1,693
from 300 calls deep in the maker, and 1,393 from 600.

By the cases of [what a vat observes of another's
failure](../manual/runtime/README.md#determinism), a child which the system ran
for its maker would not have this shortfall: its failure would be input to the
maker. A child run entirely inside its maker would have to fail where the
specification fixes, as at a depth of calls which the implementation counts, or
else make the maker itself fail, which the maker cannot catch.

## Unicode data

Two things which code can observe depend on the data of the version of Unicode
which the release provides, 18.0 (see [the Unicode
version](../manual/runtime/implementation.md#the-unicode-version)):

* Which characters a message [quotes as
  escapes](../manual/flan/errors.md#quoting-in-messages), which code reads
  with `errors.messageOf()` of an error it catches. `MessageText`
  tests them with a regular expression of `\p{C}`, `\p{Zl}`, `\p{Zp}`, and
  `\p{Zs}`, whose categories are the engine's.
* A string's [display
  width](../../src/flan-system/skeletons/core/base/String.flan#display-width),
  and so a template hole's `minWidth` and `maxWidth`, and a layout to a width.
  `TextWidth` takes grapheme clusters from `Intl.Segmenter` (the engine's ICU,
  with the host's default locale), and `string-width` (version 8.3.0), which
  makes an `Intl.Segmenter` of its own, with the host's default locale too,
  tests the engine's `\p{RGI_Emoji}`, `\p{Extended_Pictographic}`,
  `\p{Default_Ignorable_Code_Point}`, and other properties, and takes East
  Asian width from the tables of `get-east-asian-width` (version 1.7.0), which
  are of Unicode 18.0.

So, but for East Asian width, the results follow the Unicode version of the Node
which runs the JS, by its ICU, which need not be the release's. The standalone
binary's Node, 26.13.1, has ICU 78.3, of Unicode 17.0, and Node 26.15.0 has ICU
79.1, of Unicode 18.0: the two differ on whether 13,007 code points are graphic,
so that the same program's message reads ``Unexpected character: `\u{558}`.``
under the first and, as the release specifies, ``Unexpected character: `՘`.``
under the second. An implementation which takes its data from tables of its own
diverges wherever their version is not the release's: a table of general
categories of Unicode 16.0 differs from Node's of Unicode 18.0 on 17,810 code
points.

The Rust implementation (`src/flan-rust`) takes its Unicode data from crates
pinned in `Cargo.lock` (Unicode 18.0, matching Node 26.15.0, and so differing
from the standalone JS build's Node 26.13.1, Unicode 17.0, until aligned).

The escapes of FVAL1 and JSON (`StringEscapes`, `JsonText`) test only `\p{Cc}`
and `\p{Cs}`, which no version of Unicode changes.

Two places take whitespace by ECMAScript's `String.prototype.trim()` and its
kin, whose white space includes every code point of the engine's `\p{Zs}`, and
so follow the Unicode version of the Node which runs the JS too, in principle:
`SourceText`'s `spanOf()` trims a span to its text, which code sees in an AST's
spans; and `FlanRepl`'s `evaluate()` trims an entry to tell whether it is blank
or a command. This is theoretical today: `\p{Zs}` has had the same 17 code
points since Unicode 6.3, and Node 26.13.1 and 26.15.0 agree on the 25 code
points which `trim()` takes. Testing for a set of code points written out would
close it.

Closing it takes the implementation carrying its own Unicode data, of the
release's version, rather than taking its host's. That means shipping tables,
which the project prefers not to check in as generated files, so how is a
design question.

## `core:implementation`

`core:implementation` holds the build's name and version and the figures of the
implementation's own limits, which differ from one implementation to another by
design. It is input, not a divergence: it describes the implementation, as
`env` describes the host, and none of the behavior which the manual specifies
turns on it. A replay on another implementation gives the vat the record of the
run it replays.

What falls short is the record's way in: a vat imports it, rather than being
granted it, so a log of what crosses a vat's boundary does not hold it (an
open question of [replaying a
vat](../manual/future-directions/replaying-a-vat.md)). Closing that takes a
replay to give the vat the logged record in place of its own.

## Reads after a failed read

After a read fails with a syntax error (`NotWellFormed`, which a `catch`
catches) or with `MarkLimitExceeded`, how much of the input it took is not
specified, and so neither is what a later read of the stream gives (see
[mixing reads](../manual/runtime/streams.md#mixing-reads)). Code observes it
by catching the error and reading again. Nor is it specified which error a
read gives where the input has a syntax error and the stream's source then
fails. Closing it takes the manual to state what a failed read takes, and
which error comes first.

## Writes in batches

`flan` and `fvi` hold back the text written to `stdout` and write it out in
batches: before each read, before anything else is written to either standard
stream, and at the end of the run, as [writes which
fail](../manual/runtime/streams.md#writes-which-fail) states; and otherwise, as
the manual leaves to the implementation, once it reaches 65,536 UTF-16 code
units, the limit of the `OutputBuffer` which each tool makes with its
`OUTPUT_BUFFER_SIZE` (`FlanCmd`'s and `Fvi`'s). A write which fails, other than
by finding the reader gone, is `StreamWriteFailed`, which a `catch` catches, at
the call which wrote out what was held, so code observes when that is: with
`stdout` open only to read, a loop of one-character prints catches the failure
at the 65,536th print, after 65,535 have returned (or at the 32,768th, of a
character outside the Basic Multilingual Plane, which is two code units), where
an implementation which wrote out each print at once would catch it at the
first. And where the prints come to less than that, and no read or write to
`stderr` follows them, the program catches nothing: the failure is found as the
run ends, and reported with no location, with status 1.

A write which finds the reader gone (the host's `EPIPE`) is no shortfall: it
ends the run at once, quietly, with status 141, so no code sees which call
found it.

Closing it takes the manual to fix when held-back output is written out, as at
each call or at a size which it states; or else a failure in writing it out to
be found where no code can observe which call found it, as by ending the run,
as a reader's going away does.

## The same value

The manual leaves it open whether some values are the [same
value](../manual/limits.md#the-same-value), and the JS makes each the same:

* What one literal gives each time it is evaluated, and one message whose
  arguments are all literals: the parser reads a literal with no expression in
  it into its value once, `MessageExec` makes such a message once, and each
  evaluation gives that value.
* The keyword arguments of messages which have none, where a program writes
  none or `intrinsics.message()` is given none: `FabricMessage` gives each such
  message one empty record. The FVAL1 reader (`fval1`'s `parse`, `readToEnd`,
  and reader, and `fvi`'s input) gives each message which it reads with none one
  empty record of its own, `BaseValueParser`'s, so that the keyword arguments of
  `intrinsics.message(@m, [])` and of `fval1.parse("#.m()")` are not the same
  value; and the FVJ1 reader, and a message whose keyword arguments are only a
  spread (`#.m(...: {})`), make a new empty record for each message.
* The records which `intrinsics.record()` makes of no arguments:
  `FabricIntrinsics` gives one empty record each time.
* A value which crosses into another vat, with no identity-bearing object in
  it: it crosses as itself.

Code observes this by a [comparison past the
limit](../manual/limits.md#comparisons-past-the-limit) on depth, which is
equal for the same value without looking into it: with `f` a function which
returns a literal of 512 levels, `[f()] :==: [f()]` is `true` in the JS,
where an implementation which made the value again for each evaluation would
end the run with `ComparedTooDeep`; and the same goes for
`[nest(511, intrinsics.record())] :==: [nest(511, intrinsics.record())]`, with
`nest(n, v)` putting `v` in `n` arrays, one inside another, and for
`[x] :==: [echo(x)]`, with `x` 512 levels deep and `echo` a child vat's
function which returns its argument. Closing it takes the manual to state, of
each, whether the values are the same.

## Past the implementation's limits

Past each of its own limits, which
[limits](../manual/limits.md#limits-of-this-implementation) lists, the JS ends
the run, or the vat, with no code in it able to catch that, as the manual
requires: the stack, with `EngineFailure`; the heap, by the end of the process
(status `134`); its bound on strings, with `TextTooLong`, `WrittenTooLong`,
`Token too long`, and `Payload too long`; and the most properties a record
holds, 2^24, the most a V8 `Map` holds, with `EngineFailure` of the kind
`@other`, whose message is the engine's (`RangeError: Map maximum size
exceeded`). None is a shortfall in itself. But past an FVJ1 guarantee the JS
handles the value, while the manual promises nothing of what an implementation
does there (see [implementation
guarantees](../manual/formats/fvj1.md#implementation-guarantees)), so one
which refused it with an error which a `catch` could catch would diverge.

The Rust implementation (`src/flan-rust`) uses explicit heap stacks for parsing
and evaluation rather than the host call stack, so it evaluates inputs such as
10,000 nested parentheses and 100,000-term operator chains where the JS's
engine fails.

Closing it takes the FVJ1 page to state that past a guarantee a value is
handled or the run ends.

## The interactive session

After an entry which a failure of the engine, an error which ends the run, or
`Ctrl-C` stopped, a session restores a checkpoint and goes on in the same vat,
which keeps the count of `iota`s, the positions of streams, and the state of
child vats as the entry left them (see
[checkpoints](../manual/flan-cmd/README.md#checkpoints)). So a later entry can
see how far the failed one got: after an entry whose recursion, making an
`iota` a call, ran out of stack at about 680 calls, the next `iota` is
`#Iota(690)`. This is the session's departure, by design, and not to be closed
but by starting a new session.

## Checked, and not a shortfall

* **Arithmetic on `float`s.** `**` is correctly rounded (`FloatPow`), and the
  engine's functions on its path are exact ones (`Math.sqrt`, which IEEE 754
  rounds correctly, `Math.abs`, `Math.round`, and the like). An implementation
  which takes a power from its host's `pow` (C's `pow()`, Rust's `f64::powf`)
  can differ from it in the last place. `Math.log2` estimates the size of an
  `int` power, only to bound it. The Rust implementation (`flan-util`'s
  `float_pow`) computes `**` with the same correct rounding and uses no other
  host math.
* **Time.** Nothing a program calls reads a clock. The one deadline is the
  terminal query's, whose answer, or none, is input.
* **Case and locale.** The changes of case are of ASCII letters alone, a
  message's among them (see [quoting in
  messages](../manual/flan/errors.md#quoting-in-messages)), and nothing
  compares or formats by locale.
* **Order.** A record's keys are in code point order, `env`'s included, and no
  value is unordered.
