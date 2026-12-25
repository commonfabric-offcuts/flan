Replaying a vat
===============

Running a [vat](../flan/vats.md) again from a record of its input, to
bring it to a state which it was in before, without repeating any effect it had
on the world.

Two things about a vat make this possible. Everything which reaches it from
outside, and every effect it has there, goes through a capability it was
[granted](../flan/grant.md#the-grant), or is a call into it. And
what it does between those depends on nothing else, and is the same in every
implementation which complies, of the release which the vat ran on (see
[determinism](../flan/vats.md#determinism)). So a log of what
crosses the vat's boundary, each call in and out and each result, is enough to
run the vat again on that release, by the implementation which made the log or
by any other which complies: each call out gets its result from the log, and the
world is not touched. The log is a plain sequence: a vat [takes no
call](../flan/vats.md#runs-are-synchronous) while it is waiting on one of its own,
so between a call out and its result there is nothing.

It is of interest for:

* **Going on after a crash.** An error which [ends the
  run](../flan/errors.md#errors-which-end-the-run) ends the vat, because nothing
  after it can be relied on. A replay up to just before the failure gives a new
  vat whose state is sound. An [interactive
  session](../tools/flan.md#interactive-session) could go on from that
  after an entry which failed, with nothing left of the entry.
* **Debugging backwards in time**: going to any earlier point of a run, as often
  as need be, and looking around.
* **Testing**: a recorded run is a test of the program, with no need of the
  files, streams, or terminal which the run used.

The idea of a vat which outlives its failures is in E, where a persistent vat
has one incarnation after another. If one is stuck, it can be killed, and the
vat "can roll back to its last checkpoint, be reincarnated, and proceed from
there" ([_Event Loop
Concurrency_](http://www.erights.org/elib/concurrency/event-loop.html)).

Decided so far: a log names the release which the vat ran on, and a replay is of
that release, since another may specify other behavior. And a vat and the
children run entirely inside it are replayed as one. Such a child is not
separate from its parent: it is part of what its parent runs (see
[determinism](../flan/vats.md#determinism)). It [ends when its parent
does](../../src/flan-system/skeletons/core/base/Vat.flan#ending), and likewise,
restoring the parent restores the child. So what passes between them is not
input, and the log has only what crosses the boundary around them all. What a
vat learns of a child which the system runs for it, or of a vat on the other
side of a link between vats, is input, and so is in the log.

Open:

* How a replayed vat goes back to the world where the log ends: it needs real
  capabilities again, in the state which the log left them in, such as a file
  open at the right place.
* What becomes of the references which others hold to the old vat's objects.
  Objects which a replay makes in the same order could have the same
  [`iota`](../../src/flan-system/skeletons/core/base/Iota.flan#sequence-numbers)s,
  by which to find the new one for each.
* What else a run depends on: how deep the stack may go differs by host and by
  implementation, so a replay may meet an engine failure where the run it
  replays did not, or the other way round; and a person may interrupt a run at
  any moment. [Deterministic metering](./per-vat-metering.md) bears on the
  first.
* How a replay on another implementation gives the vat what
  [`core:implementation`](../../src/flan-system/skeletons/core/implementation.flan)
  held in the run it replays, which the vat imports rather than being granted.
* Whether a replay must start from the beginning, which takes longer the longer
  the vat has run, or can start from a saved state.
* What the log holds and how it is written, given that every value has a
  canonical form, and who may read it, since it holds all that the vat was told.
