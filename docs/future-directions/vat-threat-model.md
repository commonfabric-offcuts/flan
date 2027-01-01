A threat model for vats
=======================

Stating what a [vat](../flan/vats.md) is promised when the code in another vat
means it harm, and for each promise, whether each implementation keeps it.

A vat is how a program runs code which it doesn't trust: the code can use only
what it was [granted](../flan/grant.md#the-grant). The manual states what
[crosses](../flan/vats.md#what-crosses) between vats, and what becomes of
[errors](../flan/vats.md#errors). It doesn't state which of that holds against
code written to break it. So whoever grants something can't tell what they rely
on, and where a promise isn't kept, nothing states whether that is a defect.
This matters most once programs run code by others, such as libraries from
outside the project. The [shortfalls in
determinism](../development/determinism-shortfalls.md) have a list of this kind.

The code which means harm could be in a vat which the program made, in one which
called it, or in one which holds an object of the same third vat. A vat's
controller is another matter: it has all power over the vat, so there is nothing
to promise.

These hold today in both implementations, as far as their tests show:

* **No capability but by a grant or a call.** An object crosses as a
  [`Forwarder`](../../src/flan-system/skeletons/core/base/Forwarder.flan),
  through which its methods can be called, and nothing of its state can be
  reached. A limited file system crosses with its limits.
* **No call into a vat which waits.** It is an
  [error](../flan/vats.md#runs-are-synchronous), so what a vat calls can't call
  it back and find its state half changed.
* **No end of the maker by the end of a child.** If a child runs out of stack,
  or goes past a limit, only the child ends, and its maker can catch the
  `VatEnded`. The JavaScript implementation runs every vat on the engine's one
  stack, and ends the child whose call ran out of it. The Rust one counts the
  calls, up to 512 in a vat and 4,096 in all. In both, a value or an error of
  any depth can cross, and vats made by one another to any depth can end,
  without using more of the stack.
* **No stack frames of the caller's.** An error raised in a vat has only that
  vat's frames.
* **A supervisor is told.** A hostile vat can't end a
  [supervisor](../flan/vats.md#supervisors) by making what it's told of happen
  deep in a recursion, since it's told only once control is with a vat above it.
  But a vat which never returns keeps it from being told. Of what there is to
  tell, at most 1,000 messages wait for one vat. An error past that goes to a
  supervisor further up, and at last to the tool, whose list has no limit.

These don't hold today in either:

* **Time.** A call into a vat which loops forever never returns.
* **Memory.** A vat which uses up the host's memory ends the whole process, and
  every vat in it. [Metering](./per-vat-metering.md) is about both.
* **Values which end the vat that uses them.** A value of any size can cross.
  But to compare or write one of more than 512 levels, or to make a string past
  the implementation's [bound](../limits.md), is an error which [ends the
  run](../flan/errors.md#errors-which-end-the-run). So a child which returns
  such a value ends its maker, if the maker then compares it. So does a text of
  too many levels, if a vat parses it. A program can guard against this only by
  having another child do that work.
* **A third vat.** A vat which holds an object of another vat can call it when
  most of the stack is in use. The other vat then runs out, and it is the one
  which ends, for everyone who uses it. In the JavaScript implementation, a
  recursion before the call is enough. In the Rust one, it takes a chain of
  several vats.
* **What a vat can learn.** By how deep its own calls can go, a child can tell
  something of how much of the stack its maker is using.

The last two come of the vats sharing one stack. Each is to have a stack of its
own once [calls between vats are asynchronous](./asynchronous-vat-calls.md), and
both gaps then close.

Decided so far: those two gaps are left to that change.

Open:

* Which kinds of harm are to be promised against: taking a capability or a
  secret only, or also ending a vat and keeping it from its work.
* Whether an implementation has to keep each promise to comply, and so whether
  the conformance suite has a case for each.
* How a vat is to use a value from one which it doesn't trust: a limit on what
  crosses, a way to ask how large or how deep a value is, as with [a test for
  pure data](./pure-data.md), or errors which a `catch` can catch.
* Whether measuring time is in scope. No vat has a clock now, but a grant could
  give it one.
