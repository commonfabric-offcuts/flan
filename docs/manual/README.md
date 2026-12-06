Manual
======

Manual for the `flan` library and the `fvi` and `flan` CLI tools.

"Flan" is short for "Flannel", a nod to the fabric theme that runs through
the system. It is also the name of a tasty treat loved by @danfuzz, which is
not entirely a coincidence.

This project's motto, borrowed from the object-capability community, is
**"Death before confusion!"**: when something cannot be done exactly, the
outcome is an error, never an approximation. It is why a value is read or
written as what it is or not at all, and why an error is reported rather than
guessed around.

Contents:

* [Data model](./data-model/README.md): the types of `FabricValue`s, each
  with its FVAL1 syntax, canonical output, Flan syntax, and methods.
  * [Hashing](./data-model/hashing.md): `.hash()` and the hash
    algorithms.
* Formats, the syntaxes in which values are read and written:
  * [FVAL1](./formats/fval1/README.md): the native text format of the data
    model, its lexical structure, its output forms, and its grammar.
  * [FVJ1](./formats/fvj1.md): the JSON-based wire format, and how values map
    onto it.
  * [JSON and JSONC](./formats/json.md): plain JSON, with and without
    comments, and how values map onto it.
  * [The `debug` output form](./formats/debug.md): a way to write any value at
    all, for a person to read.
* [Flan](./flan/README.md): the language, its programs and expressions,
  and how it extends FVAL1.
  * [Errors](./flan/errors.md): every syntax error and runtime error, of
    the formats and Flan alike, and the exact text of each.
  * [Flan AST types](./flan/ast.md): what parsing a program produces, as
    values of the data model.
  * [Code style](./flan/style.md): how to lay out and name Flan code.
* [Runtime library](./runtime/README.md): what an evaluating context provides
  beyond Flan itself, such as the import sources `core:` and `cap:`.
* [`fvi` CLI tool](./fvi/README.md)
  * [Terminal output](./fvi/fvi-tty.md): color, palettes, width, and
    wrapping when `fvi` writes to a terminal.
* [`flan` command](./flan-cmd/README.md): running a Flan program, as a
  script.
* [`flan` library](./library.md)
* [Limits](./limits.md): the limits of the data model and formats, and
  those of this implementation, collected in one place.
