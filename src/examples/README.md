Examples
========

This directory holds programs which show what [Flan](../../docs/flan/README.md)
can do. Each is run by `flan` as any user's program is, with what any user's
program has: it imports only from `core:` and from modules of its own
[project](../../docs/flan/imports.md#projects), and it is granted what `flan`
grants. Nothing in the implementations depends on any of them.

An example has a directory of its own if it is more than one file. The doc
comment at the top of each file states what it is, and for a program, how to run
it. They are written to the [style guide](../../docs/flan/style.md), as the rest
of the project's Flan is.

* `flan-parser/` -- A parser for Flan, written in Flan, which gives the same AST
  as the built-in one, and the same syntax errors:
  * `project.flan`: The project's program, which parses the files it is given
    with that parser and with the built-in one, and compares the results.
  * `flanParser/`: The parser, as the module `project:flanParser`, whose own file
    is `flanParser/flanParser.flan`. It exports `parse()`, and its doc comment
    lists the modules it is made of. Those are the rest of the directory, and
    are private to it: `tokenizer.flan` and so on, and in `checks/`,
    `bindings.flan` and so on.

```
flan src/examples/flan-parser --pieces \
  src/flan-system/programs/fviMain.flan
```

`scripts/dev-check-flan-parser` runs that program over all of the project's
Flan, and over made-up texts, and CI does the first on each pull request and both
each day (see "Checking the parser written in Flan" in
`docs/development/building.md`). So the parser is kept the same as the built-in
ones.
