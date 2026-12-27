Examples
========

This directory holds programs which show what [Flan](../../docs/flan/README.md)
can do. Each is run by `flan` as any user's program is, with what any user's
program has: it imports only from `core:`, and it is granted what `flan` grants.
Nothing in the implementations depends on any of them.

An example has a directory of its own if it is more than one file. The doc
comment at the top of each file states what it is, and how to run it. They are
written to the [style guide](../../docs/flan/style.md), as the rest of the
project's Flan is.

* `flan-parser/` -- A parser for Flan, written in Flan, which gives the same AST
  as the built-in one, and the same syntax errors:
  * `flanParser.flan`: The parser.
  * `compareParsers.flan`: A program which parses the files it is given with
    that parser and with the built-in one, and compares the results.

```
flan src/examples/flan-parser/compareParsers.flan --pieces \
  src/flan-system/programs/fviMain.flan
```
