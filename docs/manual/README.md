Manual
======

Manual for the `fabrival` library and `fvi` CLI tool.

This project's motto, borrowed from the object-capability community, is
**"Death before confusion!"**: when something cannot be done exactly, it is
refused, never approximated. It is why a value is read or written as what it
is or not at all, and why an error is reported rather than guessed around.

Contents:

* Formats, the syntaxes in which values are read and written:
  * [FVAL1](./formats/fval1): the native syntax for `FabricValue`s, its
    lexical structure, and its output forms.
  * [Datatypes](./formats/fval1/datatypes): each type's FVAL1 syntax and
    output, and the accessors that apply to it.
  * [FVJ1](./formats/fvj1.md): the JSON-based wire format, and how values map
    onto it.
  * [JSON and JSONC](./formats/json.md): plain JSON, with and without
    comments, and how values map onto it.
  * [The `debug` output form](./formats/debug.md): a way to write any value at
    all, for a person to read.
* [Flan](./flan): the expression language, and how it extends FVAL1.
  * [Errors](./flan/errors.md): every syntax error and runtime error, and
    the exact text of each.
* [Runtime library](./runtime): what an evaluating context provides beyond
  Flan itself, such as `fvi`'s `globals`.
* [Hashing](./hashing.md): `.hash` and `.hashUsing()`, and the hash
  algorithms.
* [`fvi` CLI tool](./fvi/README.md)
  * [Terminal output](./fvi/fvi-tty.md): color, palettes, width, and
    wrapping when `fvi` writes to a terminal.
* [`fabrival` library](./fabrival.md)
