Manual
======

Manual for the `fabrival` library and `fvi` CLI tool.

This project's motto, borrowed from the object-capability community, is
**"Death before confusion!"**: when something cannot be done exactly, it is
refused, never approximated. It is why a value is read or written as what it
is or not at all, and why an error is reported rather than guessed around.

Contents:

* [Language](./language): FVAL, the syntax for writing `FabricValue`s, their output
  forms, and the accessor syntax for navigating within them. This is common to
  the library and the CLI tool.
* [Runtime library](./runtime): what an evaluating context provides beyond
  the language, such as `fvi`'s `globals`.
* [`fabrival` library](./fabrival.md)
* [`fvi` CLI tool](./fvi.md)
* [`fvi` terminal output](./fvi-tty.md): color, palettes, width, and wrapping
  when `fvi` writes to a terminal.
* [The `debug` output form](./debug.md): a way to write any value at all, for
  a person to read.
