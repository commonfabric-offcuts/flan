Manual
======

Manual for the `flan` library and the `fvi` and `flan` CLI tools.

This project's motto, from the object-capability community, is **"Death
before confusion!"**: a computation that can no longer be sure of its own
state stops, rather than carrying on and acting on that uncertainty.
Stopping is a failure that can be seen and recovered from, from outside: by
the caller, or by another vat. Carrying on confused can quietly corrupt
everything it touches afterward.

Contents:

* [Data model](./data-model/README.md): the types of `FabricValue`s and what
  they share, with a link to each type's page, which has its FVAL1 syntax,
  canonical output, Flan syntax, and methods.
  * [Hashing](../formats/hashing.md): `.hash()` and the hash
    algorithms.
* Formats, the syntaxes in which values are read and written:
  * [FVAL1](../formats/fval1/README.md): the native text format of the data
    model, its lexical structure, its output forms, and its grammar.
  * [FVJ1](../formats/fvj1.md): the JSON-based wire format, and how values map
    onto it.
  * [JSON and JSONC](../formats/json.md): plain JSON, with and without
    comments, and how values map onto it.
  * [The `debug` output form](../formats/debug.md): a way to write any value at
    all, for a person to read.
  * [Styled output](../formats/styled-output.md): text in any of the formats,
    colored with ANSI escape sequences, and laid out to a width.
* [Flan](../flan/README.md): the language, its programs and expressions,
  and how it extends FVAL1.
  * [Errors](../flan/errors.md): every syntax error and runtime error, of
    the formats and Flan alike, and the exact text of each.
  * [Flan AST types](../flan/ast/README.md): what parsing a program produces, as
    values of the data model.
  * [Code style](../flan/style.md): how to lay out and name Flan code.
  * [Differences from JavaScript and
    TypeScript](../flan/differences-from-javascript.md): where Flan and FVAL1
    depart from those languages on purpose, and why.
* [Runtime library](./runtime/README.md): what an evaluating context provides
  beyond Flan itself, such as the `core:` import sources, and what a vat is
  granted.
* [`fvi` CLI tool](../tools/fvi.md)
* [`flan` command](../tools/flan.md): running a Flan program, as a script or
  interactively.
* [Terminal output](../tools/terminal-output.md): how `fvi` and `flan` color and
  lay out what they write to a terminal, and their `--tty` option.
* [`flan` library](../tools/README.md)
* [Limits](../limits.md): the limits of the data model and formats, of the
  language, and of this implementation, collected in one place.
* [Future directions](../future-directions/README.md): directions under
  consideration, not commitments.

## References

Flan takes design direction and inspiration from a number of languages,
among them CoffeeScript, Erlang, Haskell, Java, JavaScript, Perl, Python,
Scheme, Smalltalk, Swift, and TypeScript.

More than an inspiration, the [E language](http://www.erights.org/) and the
object-capability model it embodies, as set out in Mark S. Miller's PhD
thesis, [_Robust Composition: Towards a Unified Approach to Access Control
and Concurrency
Control_](https://papers.agoric.com/papers/robust-composition/abstract)
(Johns Hopkins University, 2006), are the foundation of Flan and the
runtime around it. The motto above comes from the same community.
