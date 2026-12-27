Cheaper loops over values
=========================

Making Flan code that steps through values, keeping its state in
variables and compounds, cost less. Such code pays for what a native loop
does not: binding variables in environments, a `while` and often a `try`
per step, a call per step, and copying a compound each time it grows or
shrinks, since `.append` and a slice each make a new value.

The reason is a measured cost. When `fvi`'s per-value loop is written in Flan,
as a state machine run as a vat's top-level program, the `fvi-*/stream`
benchmarks (many small values, one per line) take about five times as long as
with a native loop, almost all of it in the state machine's Flan code. The
direction is to make *code like this* cheaper, for the benefit of all such code,
rather than to write such loops natively.

Decided so far: nothing beyond the direction. The candidates are:

* Value representations that let appending and slicing share storage
  rather than copy, such as ropes and overlay trees.
* Loop constructs which iterate over a compound directly, rather than by
  index or by taking it apart.
* New fundamental types, such as generators.

The `fvi-*/stream` benchmarks are the measuring stick.

Open: which of these, in what order, and how each keeps the data model's
rules (immutability, equality, and ordering) while sharing storage.
