Tools
=====

What runs Flan: two commands, and the library which they are built on.

* [`flan`](./flan.md): runs a Flan program, as a script or interactively.
* [`fvi`](./fvi.md): reads values, evaluates Flan against each, and writes the
  results.
* [Terminal output](./terminal-output.md): how both color and lay out what they
  write to a terminal, and their `--tty` option.

## The `flan` library

The `flan` library reads, writes, and hashes the values of the [data
model](../manual/data-model/README.md), and runs [Flan](../flan/README.md)
programs in [vats](../manual/runtime/vats.md). It is a JavaScript package,
`@this/flan`, whose [README](../../src/flan-js/flan/README.md#the-public-api)
lists its public API, grouped by use. Each class documents itself in its source.

A simpler API for programs which embed Flan, with a guide to it here, is a
[direction under consideration](../future-directions/embedding-api.md).
