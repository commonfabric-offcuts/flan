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
* [Future directions](./future-directions.md): directions under
  consideration, not commitments.

## References

Flan, and the runtime around it, draws on the E language and the
object-capability model it embodies:

* The [E language](http://www.erights.org/), a language for secure
  distributed computing: the [vat](./runtime/README.md#vats), a single
  thread of control together with the objects it hosts; named exits, which
  Flan's [named blocks and `break`](./flan/blocks.md#named-blocks-and-break)
  follow (both cited where they are described); and broken references,
  each carrying a *problem* which says why it broke, which Flan's [errors
  as values](./flan/errors.md#errors-as-values) echo.
* The object-capability model, as set out in Mark S. Miller's PhD thesis,
  [_Robust Composition: Towards a Unified Approach to Access Control and
  Concurrency
  Control_](https://papers.agoric.com/papers/robust-composition/abstract)
  (Johns Hopkins University, 2006), which also presents E: authority comes
  only from the capabilities a program is given, so a program can act on the
  world only through what it imports from [`cap:`](./runtime/imports.md#cap),
  and a vat can resolve only the imports it is handed.
* The motto above, "Death before confusion!", comes from the same
  community.

Flan's classes draw on one other language:

* CoffeeScript, whose class constructors may assign a parameter straight
  to an instance variable (`constructor: (@x, @y) ->`): the precedent for
  the parameters of a Flan class's
  [constructor](./flan/classes.md#the-constructor) named like its instance
  variables, which are those variables.
