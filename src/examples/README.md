Examples
========

This directory holds programs which show what [Flan](../../docs/flan/README.md)
can do. Each is run by `flan` as any user's program is, with what any user's
program has: it imports only from `core:`, and it is granted what `flan` grants.
Nothing in the implementations depends on any of them.

An example has a directory of its own if it is more than one file. The doc
comment at the top of each file says what it is, and how to run it. They are
written to the [style guide](../../docs/flan/style.md), as the rest of the
project's Flan is.

* `flan-parser/` -- A parser for Flan, written in Flan, which gives the same AST
  as the built-in one:
  * `flanParser.flan`: The parser. It does not parse imports, classes, or a
    top-level program yet, and says so where it meets one.
  * `compareParsers.flan`: A comparison of what it gives for the files it is
    given with what the built-in parser does.

```
flan src/examples/flan-parser/compareParsers.flan --pieces \
  src/flan-system/programs/fviMain.flan
```
