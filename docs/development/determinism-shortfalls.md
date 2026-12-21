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
  with `vats.make()`. There the exit breaker is `0`, `intrinsics` `1`, and the
  init function `2`; the grant crosses in, in the order of its keys, as `3`
  (`debugger`) through `10` (`terminal`), `stdout` being `9`; the top-level
  program's desugaring makes four functions (`11` through `14`), the class
  `VatFace` and its metaclass (`15`, `16`), the face (`17`), and the face's
  `run` (`18`). So the program's first `iota` is `19`.
* A `core:` source written in Flan is evaluated in the vat when a program first
  imports it, and what it makes takes the vat's next numbers: importing
  `core:options` takes fourteen, so that in `flan` the program's first `iota`
  is `24` rather than `10`.
* Objects which no program can reach take numbers too: an object of a class
  takes one more for each of the class's methods and helper functions, a
  function made for the object, and a class one more for each static method.
* A breaker takes a number only where its block uses `breaker k`, as the
  manual allows.

Closing it takes a rule in the manual for every number which code can see,
which each implementation then follows: the objects a vat has before its
program runs, in order (as `flan`'s are now, whatever the host); the order in
which what crosses into a vat is numbered; which objects take numbers, so that
none which no program reaches does; and numbers for the shared built-ins and
for what a `core:` source makes, by a stated rule or outside the vat's own
sequence, so that they depend neither on the order in which an implementation
loads its code nor on which sources a program imports. Conformance cases then
pin the numbers.

## What a vat sees of the vats it made

An engine failure, or an error past one of the implementation's own limits, in
a vat which a program made ends that vat, and its maker sees it end: `VatEnded`,
and the vat's `.endReason`, carry the problem which ended it, as
`EngineFailure { kind, message? }`, whose `message` is the engine's own text, or
`TextTooLong { max }`, whose `max` is this implementation's bound on strings. So
a program can make a vat to find where its implementation's stack runs out. The
same goes for a comparison past the limit on depth, which ends the run or not
by which values are the same value, which the manual leaves open in places (see
[the same value](../manual/limits.md#the-same-value)).

Closing it is a design question: for example, a failure of the engine in a vat
could end every vat from the one which a host made down, as a replay treats
them as one, or what the maker sees could be the same in every implementation,
as input which a replay's log holds.

## Unicode data

Two things which code can observe depend on the Unicode data which an
implementation carries:

* Which characters a message [quotes as
  escapes](../manual/flan/errors.md#quoting-in-messages), which code reads
  with `errors.messageOf()` of an error it catches. `MessageText`
  tests them with a regular expression of `\p{C}`, `\p{Zl}`, `\p{Zp}`, and
  `\p{Zs}`, whose categories are the engine's.
* A string's [display
  width](../../src/flan-system/skeletons/core/base/String.flan#display-width),
  and so a template hole's `minWidth` and `maxWidth`, and a layout to a width.
  `TextWidth` takes grapheme clusters from `Intl.Segmenter` (the engine's ICU,
  with the host's default locale), and `string-width` (version 8.3.0) tests
  the engine's `\p{RGI_Emoji}`, `\p{Extended_Pictographic}`,
  `\p{Default_Ignorable_Code_Point}`, and other properties, and takes East
  Asian width from the tables of `get-east-asian-width` (version 1.7.0).

So the results depend on the Node which runs the JS, and its ICU. The
standalone binary's Node, 26.13.1, has ICU 78.3, of Unicode 17.0, and Node
26.15.0 has ICU 79.1, of Unicode 18.0: the two differ on whether 13,007 code
points are graphic, so that the same program's message reads ``Unexpected
character: `՘`.`` under one and ``Unexpected character: `\u{558}`.`` under the
other. An implementation which takes its data from tables of its own differs
wherever their version does: a table of general categories of Unicode 16.0
differs from Node's of Unicode 18.0 on 17,810 code points.

The escapes of FVAL1 and JSON (`StringEscapes`, `JsonText`) test only `\p{Cc}`
and `\p{Cs}`, which no version of Unicode changes.

Closing it takes one version of the Unicode data, which every implementation
carries, rather than its host's. That means shipping tables, which the project
prefers not to check in as generated files, so how is a design question.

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

## Past the implementation's limits

Past each of its own limits, the JS ends the run, or the vat, with no code in
it able to catch that, as the manual requires: the stack, with `EngineFailure`;
the heap, by the end of the process (status `134`); and its bound on strings,
with `TextTooLong`, `WrittenTooLong`, `Token too long`, and `Payload too long`.
None is a shortfall in itself. But two bounds of the engine are reached by
paths which [limits](../manual/limits.md#limits-of-this-implementation) does
not list, each ending the run with `EngineFailure` of the kind `@other`, whose
message is the engine's: `x as String` of an array, which does not check the
bound on strings (`RangeError: Invalid string length`); and a record, which
holds at most 2^24 properties, the most a V8 `Map` holds (`RangeError: Map
maximum size exceeded`). And past an FVJ1 guarantee the JS handles the value,
while the manual promises nothing of what an implementation does there (see
[implementation
guarantees](../manual/formats/fvj1.md#implementation-guarantees)), so one
which refused it with an error which a `catch` could catch would diverge.

Closing it takes the two paths to check the bounds, or `limits.md` to list
them, and the FVJ1 page to state that past a guarantee a value is handled or
the run ends.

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
  `int` power, only to bound it.
* **Time.** Nothing a program calls reads a clock. The one deadline is the
  terminal query's, whose answer, or none, is input.
* **Case and locale.** The changes of case are of ASCII alone, and nothing
  compares or formats by locale.
* **Order.** A record's keys are in code point order, `env`'s included, and no
  value is unordered.
* **Writes to `stdout` and `stderr`.** A write which fails ends the run, which
  no code in it can catch: with `EngineFailure`, for one to a file descriptor
  which is not open for writing, and quietly, for one whose reader has gone
  (`EPIPE`). That `flan` and `fvi` write them in batches decides
  at which call a failure is found, which no code sees, as the run ends.
