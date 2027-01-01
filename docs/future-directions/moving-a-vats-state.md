Moving a vat's state to another release
=======================================

Letting a [vat](../flan/vats.md) which has run for long go on under a newer
release of the runtime, with what it has in it.

Everything else in this manual about a vat's life is about one release. What the
manual specifies is the behavior of [one release](../flan/vats.md#determinism),
and [replaying a vat](./replaying-a-vat.md) is to be of the release on which the
vat ran. A vat's objects aren't data: they can't be written in any format, and
they cross into another vat only as forwarders to the vat which they are in. So
the only way for a vat to take a new release is to be made again, from nothing.
That doesn't matter to a program which runs and ends. It would to a vat which is
to live for months, as one holding a person's data might.

It would be built late, if at all. The reason to understand it early is that it
bears on what a release may change, and on what a long-lived program has to be
written to do.

There are three ways it could go:

* **The vat gives its state as data.** The old vat's face has a method which
  returns its state, and the new vat is made from that, by an argument of its
  `main`. A program can do this today, with no help from the system:

  ```scala
  class Counter {
    let n

    constructor(from :: Int) { n = from }

    public next() :: Int {
      n += 1
      return n
    }

    public state() :: Record => { :n }
  }

  fn main(state: state :: ?Record) => new Counter(state? ? state[@n] : 0)
  ```

  Each program has to be written for it, and has to define how each version of
  its state is read by the next. What the system could add is a convention for
  the names, and [a test for pure data](./pure-data.md).
* **A replay which may diverge.** The new release runs the vat again from its
  log. Where its behavior differs from what the log has, something has to decide
  whether to go on. The program needs no code for this, but the log has to be
  kept for the vat's whole life.
* **An upgrade in place.** The system keeps the state and gives the program new
  code, with a function of the program's which converts the one to fit the
  other. Erlang's
  [`code_change`](https://www.erlang.org/doc/apps/stdlib/gen_server.html#c:code_change/3) is
  such a function, for the state of a server process. A vat's state would be
  harder to convert, since functions and objects of classes are in it, each with
  code of its own.

Decided so far: nothing, except that replaying a vat, as the page on it has it,
is of the release of the run which it replays.

Open:

* Which of these it is to be, and whether the first is enough.
* What becomes of the references which others hold to the old vat's objects, as
  for a [replay](./replaying-a-vat.md).
* What becomes of the vat's capabilities, such as a file which it has open, and
  of the vats which it made.
* Whether an
  [`iota`](../../src/flan-system/skeletons/core/base/Iota.flan#sequence-numbers)
  has to keep its number, since order and the `flan` hash depend on it.
* Whether a new release should state which changes of behavior a vat might have
  come to rely on, for whoever moves one.
* Whether going back to an older release is to work too.
