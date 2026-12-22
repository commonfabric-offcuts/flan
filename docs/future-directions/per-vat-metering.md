Deterministic per-vat metering
==============================

Bounding what a [vat](../manual/runtime/vats.md) may spend, in steps and in memory,
the same way in every implementation. Today nothing bounds either, beyond
the [limits](../limits.md) on single values: a loop which never ends runs
until the process is stopped, and one which keeps more and more values runs
until the host runs out of memory, ending the whole process, every vat in
it. A wall-clock
timeout would stop the first, but not deterministically: the same vat, on
the same input, could finish or not, as the host's load allows.

The shape is an optional budget given to a vat when it is made:

* **Fuel**: a count of steps, charged at a loop's back-edges, at calls, and
  by the built-in operations whose cost grows with their input.
* **An allocation budget**: an approximate charge for each container,
  string, `blob`, and object made, capping the vat's footprint well before
  the host's.

Spending either ends the vat, with a structured problem, which its
controller sees as it sees any vat's ending (`VatEnded`), and identically
in every implementation.

The reason to consider it early: metering is cheap when it is designed into
an evaluator's loop, or a [bytecode](./bytecode.md), and costly to add to
several implementations afterward.

Decided so far: nothing beyond the direction.

Open: the units of fuel and of allocation, and what each operation costs;
how a budget is given, and whether a vat's children share it; whether the
host can also cancel a vat by the same path; and the problems' names and
payloads.
