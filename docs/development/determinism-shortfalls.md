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
* The Rust implementation (`src/flan-rust`) numbers its built-ins differently
  from the JS: `intrinsics` is `0`, `stdout` `1`, `stderr` `2`, so a
  program's first `iota` is `3` (where the JS's is `10`); its shared built-in
  classes agree with the JS on 14 of 16 checked, differing on `Message` (`-35`
  in Rust vs `-37` in JS) and `Function` (`-41` vs `-39`).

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

The Rust implementation (`src/flan-rust`) takes its Unicode data from crates
pinned in `Cargo.lock` (Unicode 18.0, matching Node 26.15.0, and so differing
from the standalone JS build's Node 26.13.1, Unicode 17.0, until aligned).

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
* **Case and locale.** The changes of case are of ASCII alone, and nothing
  compares or formats by locale.
* **Order.** A record's keys are in code point order, `env`'s included, and no
  value is unordered.
* **Writes to `stdout` and `stderr`.** A write which fails ends the run, which
  no code in it can catch: with `EngineFailure`, for one to a file descriptor
  which is not open for writing, and quietly, for one whose reader has gone
  (`EPIPE`). That `flan` and `fvi` write them in batches decides
  at which call a failure is found, which no code sees, as the run ends.
