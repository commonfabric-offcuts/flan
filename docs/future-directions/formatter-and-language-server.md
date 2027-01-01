A formatter and a language server
=================================

Two tools for writing Flan, each built on the [parser written in
Flan](../../src/examples/README.md): one which lays out a program by the [style
guide](../flan/style.md), and one which gives an editor what it needs of a
program as it is typed.

Today the style guide is applied by hand, and nothing checks it. An editor has
the syntax from the Tree-sitter grammars in `src/editors/`, which highlight a
program and don't find what its names refer to. Its errors are found by running
[`flan --check`](../tools/flan.md#checking-a-program), which writes lines of
text for a person to read.

The reason to build them on that parser, and in Flan, is that they would then be
written once, and be the same whichever implementation runs them. They would
also be large real programs in Flan, which are the best test of it. A language
server needs nothing which a program lacks: it reads and writes JSON on `stdin`
and `stdout`, as the [Language Server
Protocol](https://microsoft.github.io/language-server-protocol/) has it, and
reads the project's files. So it could be granted just those, with a [file
system which can only
read](../../src/flan-system/skeletons/core/base/FileSystem.flan#limited-file-systems).

Each needs something which the parser doesn't give:

* **The formatter needs what an AST leaves out.** The AST is the program's
  [desugared](../flan/desugaring.md) form. It has no comments but doc comments,
  no blank lines or parentheses, and not which of two ways of writing a thing
  was used. So the parser would have to give another tree too, of the text as it
  is written, or the formatter would work from the tokens.
* **The language server needs something for a program with errors,** which is
  what a program is for most of the time that it's being typed. The parser stops
  at the first error, and `--check` finds others by leaving parts of the text
  out.
* **The language server needs answers soon after each key.** With the JavaScript
  implementation, on one machine, a run which parsed the 647 lines of
  `fviMain.flan` with the parser in Flan, and again with the built-in one, took
  about 1.3 s, where a run of an empty program took about 0.2 s. It could parse
  only what changed, or run on something faster, such as a
  [bytecode](./bytecode.md).

Decided so far: nothing.

Open:

* Whether the formatter has options. With none, all Flan looks alike, and there
  is nothing to discuss.
* What of the style guide it can apply. Where a line is broken can be a rule.
  Which of two forms reads better can't.
* Whether `flan` has the two as options, as `flan --check` is, or they are
  programs of their own.
* Whether `flan --check` should be able to give its problems as data, each with
  its span, so that an editor or another tool needn't read them out of lines of
  text. That would be of use without either tool.
* Which comes first. A formatter is smaller, and the tree which it needs would
  serve the other.
