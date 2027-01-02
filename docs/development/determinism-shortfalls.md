Determinism Shortfalls
======================

The manual's [determinism](../flan/vats.md#determinism) is the
goal: code in a vat never observes a divergence from the specified behavior, so
that several implementations can evaluate a vat in step, and any of them can
replay one. This page lists where the implementations here fall short of that.
Each entry is something which code in a vat can observe, and which differs, or
could differ, from one implementation or host to another. The entry states why,
and what it would take to close the shortfall. It is removed when the shortfall
is closed, and an entry is added when a new shortfall is found.

Each entry names the implementations which it is about: the JS, `src/flan-js`,
and the Rust, `src/flan-rust`. One which names neither is about what the manual
leaves open, for any implementation.

## A child's stack overflow

The JS's vats, which `vats.make()` makes, run in their maker's thread, on the
one native stack which its calls are on: a call into a vat runs to its end
before it returns, and a vat ends when its maker does. A child's stack overflows
where that shared stack runs out. The engine determines that point, and the
specification does not fix it. Even so, the JS reports the overflow as the
child's failure, which ends only the child and which the maker can catch: the
call throws `VatEnded`, whose cause, like the vat's `.endReason`, is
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

The Rust counts calls, so there the depth of calls which a child can reach is
fixed: 512 in the child, and 4,096 in all the vats together. But how deep an
expression can nest, or how long a chain of operators can be, depends on how
much of the stack is left, and the maker's calls have used some of it. Measured
with `flan`, with the maker finding the longest chain of `+` which a child gets
through, that is about 251,000 operands from the maker's top level, and 240,000
from 500 calls deep in it.

This is to be closed by giving each vat a stack of its own, once [calls between
vats are asynchronous](../future-directions/asynchronous-vat-calls.md). How deep
the maker's calls are then makes no difference to a child. By the cases of [what
a vat observes of another's failure](../flan/vats.md#determinism), a child which
the system ran for its maker would not have this shortfall: its failure would be
input to the maker. A child which was still run entirely inside its maker would
have to fail at a point which the specification fixes, such as a depth of calls
which the implementation counts, or else make the maker itself fail, which the
maker cannot catch.

## `core:implementation`

`core:implementation` holds the build's name and version and the figures of the
implementation's own limits, which differ from one implementation to another by
design. It is input, not a divergence: it describes the implementation, as
`env` describes the host, and none of the behavior which the manual specifies
turns on it. A replay on another implementation gives the vat the record of the
run it replays.

What falls short is how a vat gets the record: it imports the record, rather
than being granted it, so a log of what crosses the vat's boundary does not hold
the record (an open question of [replaying a
vat](../future-directions/replaying-a-vat.md)). To close that, a replay would
have to give the vat the logged record, in place of the one of the
implementation which runs the replay.

## Reads after a failed read

After a read fails with `MarkLimitExceeded`, or with a syntax error
(`NotWellFormed`, which a `catch` catches) unless it reads the input
[whole](../../src/flan-system/skeletons/core/dataFormats.flan#reading-the-input-whole),
how much of the input it took is not specified, and so neither is what a later
read of the stream gives (see [mixing
reads](../../src/flan-system/skeletons/core/base/RewindableInputStream.flan#mixing-reads)).
Code observes it by catching the error and reading again. Nor is it specified
which error a read gives where the input has a syntax error and the stream's
source then fails. To close it, the manual has to state how much of the input a
failed read takes, and which error comes first.

## Which of several errors in a program

A program with more than one syntax error is reported with one. The manual states
which it is where an error is found as the text is read (see [which error is
reported](../flan/errors.md#which-error-is-reported)). But some rules are checked
of a whole program, once it has no other syntax error, such as those of unused
names and most of those of a class. Where a program breaks several of these, the
manual leaves open which is reported. Code observes it by catching what
`flanCode.parse()` throws, whose message and location are of that one.

The JS and the Rust make the checks in the same order, and generated programs
which break several of the rules have had the same one reported by both. To
close it, the manual has to state that order, or a rule which doesn't depend on
an order, such as that the error located first is reported.

## When a reader releases its marks

A format's reader of a stream of another vat marks the stream as it reads, so as
to rewind to the end of the value, and releases each mark once it cannot need
it. The manual does not state when that is, and an object of a class which has
the methods of a `RewindableInputStream` observes it, by the order of the calls
of its `readSome()` and `mark()` and of its marks' `release()`. The JS and the
Rust differ after the `#` of some forms, where the stream gives a few bytes at a
time. When they read `#.a()` a byte at a time, the JS releases its first mark
after the third read, and the Rust after the second. The reads themselves are
the same. To close it, the manual has to state when a reader marks a stream, and
when it releases each mark.

## Writes in batches

`flan` and `fvi` hold back the text written to `stdout` and write it out in
batches: before a read which asks the host for more input, before anything else
is written to either standard stream, before a call into a vat in which
something was printed returns, and at the end of the run, as [writes which
fail](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail)
states; and otherwise, as the manual leaves to the implementation, once it
reaches a size. That is 65,536 bytes of UTF-8 in both the JS (the limit of the
`OutputBuffer` which each tool makes with its `OUTPUT_BUFFER_SIZE`, `FlanCmd`'s
and `Fvi`'s) and the Rust (`STDOUT_BATCH_LIMIT`, in `flan-host`). A write which
fails, other than by finding the reader gone, is `IoFailed`, which a
`catch` catches, at the call which wrote out what was held, so code observes
when that is. With `stdout` open only to read, a loop of one-character prints
catches the failure at the 65,536th print in both, after 65,535 have returned,
if the character is ASCII. If it is `é`, it is the 32,768th, and if it is
outside the Basic Multilingual Plane, the 16,384th. An implementation which
wrote out each print at once would catch the failure at the first. And where the
prints come to less than that, and no read or write to `stderr` follows them,
the program catches nothing: the failure is found as the run ends, and reported
with no location, with status 1.

A value which is written as it is made (with `incrementalWrites: true`, or as
`fvi` writes one with `--incremental-writes=on`) is printed as more than one
text, and so the same goes for where one ends and the next begins. In both, each
but the last is as many characters as fit in 65,536 bytes of UTF-8
(`TextBatcher`, in `@this/output`, and `IncrementalTextSink`, in `flan-exec`).

Which read asks the host for more, and so can find the failure, depends on how
the input arrives, and can differ from one run to the next. That is so of a read
of any kind: of bytes from a plain stream, or of a value or a line through a
`RewindableInputStream`. Both the JS (`InputStreamState`, in `@this/std-core`)
and the Rust (`InputStreamState`, in `flan-exec`) ask for 65,536 bytes at a time,
and a pipe gives what it has. If six lines come at once, a program which prints
something after reading each of them finds no failure at any read, and if there's
a pause after the third, it finds one at the fourth.

Only the vat which printed the text observes this, or the one which called it,
and not another whose reads or prints have the text written out. What is printed
in a call into a vat is written out by the time the call returns, as the manual
specifies, so a call which prints less than the size above always fails at its
end.

A write which finds the reader gone (the host's `EPIPE`) is not a shortfall: it
ends the run at once, quietly, with status 141, so no code sees which call
found it.

There are two ways to close it. The manual could fix when held-back output is
written out, such as at each call, or at a size which it states. Or a failure in
writing it out could be found where no code can observe which call found it: it
could end the run, for example, as it does when the reader is gone.

## The same value

The manual leaves it open whether some values are the [same
value](../flan/comparing.md#the-same-value):

* What one literal gives each time it is evaluated, and one message whose
  arguments are all literals, are the same in both the JS and the Rust. In the
  JS, the parser reads a literal with no expression in it into its value once,
  `MessageExec` makes such a message once, and each evaluation gives that value.
* The keyword arguments of messages which have none, where a program writes none
  or `intrinsics.message()` is given none, are the same in both, since
  `FabricMessage` gives each such message one empty record. In the JS, the FVAL1
  reader (`fval1`'s `parse`, `readToEnd`, and reader, and `fvi`'s input) gives
  each message which it reads with none one empty record of its own,
  `BaseValueParser`'s, so that the keyword arguments of
  `intrinsics.message(@m, [])` and of `fval1.parse("#.m()")` are not the same
  value. In the Rust, they are. A message whose keyword arguments are only a
  spread (`#.m(...: {})`) has a new empty record in both, and so does each
  message which the FVJ1 reader of the JS makes.
* The records which `intrinsics.record()` makes of no arguments are the same in
  the JS, where `FabricIntrinsics` gives one empty record each time, and not in
  the Rust, which makes a new one each time.
* A value which crosses into another vat, with no identity-bearing object in it,
  crosses as itself in both.

Code observes this by a [comparison past the
limit](../flan/comparing.md#comparisons-past-the-limit) on depth, which is equal
for the same value without looking into it. With `nest(n, v)` putting `v` in `n`
arrays, one inside another, the comparison
`[nest(511, intrinsics.record())] :==: [nest(511, intrinsics.record())]` is
`true` in the JS, and ends the run with `ComparedTooDeep` in the Rust. With `f`
a function which returns a literal of 512 levels, `[f()] :==: [f()]` is `true`
in both, where an implementation which made the value again for each evaluation
would end the run; and so is `[x] :==: [echo(x)]`, with `x` 512 levels deep and
`echo` a child vat's function which returns its argument. To close it, the
manual has to state, for each of these, whether the values are the same.

## Past an implementation's limits

Past each of its own limits, which the page on [limits](../limits.md) lists for
each implementation, the JS and the Rust end the run, or the vat, with no code
in it able to catch that, as the manual requires. In the JS, those are the
stack, with `EngineFailure`; the heap, by the end of the process (status `134`);
its bound on strings, with `TextTooLong`, `WrittenTooLong`, `Token too long`,
and `Payload too long`; and the most properties a record holds, 2^24, the most a
V8 `Map` holds, with `EngineFailure` of the kind `@other`, whose message is the
engine's (`RangeError: Map maximum size exceeded`). The Rust has the same errors
for its stack and for its own bound on strings, and has no bound on a record's
properties. None is a shortfall in itself. But past an FVJ1 guarantee both
handle the value, while the manual promises nothing of what an implementation
does there (see [implementation
guarantees](../formats/fvj1.md#implementation-guarantees)), so one which refused
it with an error which a `catch` could catch would diverge.

The Rust parses with a stack in memory, and evaluates on one of 256 MiB, so it
evaluates inputs such as 10,000 nested parentheses and 100,000-term operator
chains, where the JS's engine fails.

To close it, the FVJ1 page has to state that past a guarantee, either the value
is handled or the run ends.

## The interactive session

After an entry which a failure of the engine, an error which ends the run, or
`Ctrl-C` stopped, a session restores a checkpoint and goes on in the same vat,
which keeps the count of `iota`s, the positions of streams, and the state of
child vats as the entry left them. The exception is a child which was in the
middle of a call: it ends (see [checkpoints](../tools/flan.md#checkpoints)). So
a later entry can see how far the failed one got. In the JS, after an entry
whose recursion, making an `iota` a call, ran out of stack at about 680 calls,
the next `iota` is `#Iota(690)`. In the Rust, which always stops at 512 calls,
it is `#Iota(522)`. The session departs from the manual's determinism here by
design, and this is not to be closed. Starting a new session avoids it.

The JS and the Rust also differ in one thing there: a `let` which the failed
entry itself declared, and which lives on in a function that a child vat kept.
The JS puts it back to its first value, and the Rust leaves it as the entry left
it. Later calls of the function show the difference. The manual states what
happens to the variables which were there before the entry, but not to these. To
close it, the manual has to state that too, and one implementation has to
change: the JS, for example, could leave them as they are.

## Checked, and not a shortfall

* **Arithmetic on `float`s.** `**` is correctly rounded in both the JS
  (`FloatPow`) and the Rust (`float_pow`, in `flan-util`). An implementation
  which took a power from its host's `pow` (C's `pow()`, Rust's `f64::powf`)
  could differ from that in the last place. The functions of the engine which
  the JS uses on the way are exact ones (`Math.sqrt`, which IEEE 754 rounds
  correctly, `Math.abs`, `Math.round`, and the like), but for `Math.log2`, which
  estimates the size of an `int` power, only to bound it. The Rust uses no other
  math of the host's.
* **Time.** Nothing a program calls reads a clock. The one deadline is the
  terminal query's, whose answer, or the lack of one, is input.
* **Case and locale.** Only ASCII letters ever have their case changed, in a
  message or elsewhere (see [quoting in
  messages](../flan/errors.md#quoting-in-messages)), and nothing
  compares or formats by locale.
* **Unicode data.** Which characters a message shows as escapes, and a string's
  display width, depend on the release's [version of
  Unicode](../../src/flan-system/skeletons/core/implementation.flan#the-unicode-version),
  and on nothing of the host's. The JS has the data in `@this/unicode`, made
  from Unicode's files in `src/vendor/unicode/`. The Rust takes it from crates,
  which a test checks against the same files. The escapes of FVAL1 and JSON are
  of the general categories `Cc` and `Cs`, which no version of Unicode changes.
* **Order.** A record's keys are in code point order, `env`'s included, and no
  value is unordered.
