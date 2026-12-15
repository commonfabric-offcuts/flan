Doc comments
============

A **doc comment** documents what it is attached to: a file, a declaration
(at a file's top level or in any block), or a function's parameter. Unlike a
comment, it is part of the
syntax: where one may stand, and what it documents, are checked when the
program is parsed, and its text can be kept in the program's
[AST](./ast/README.md) (below).

```scala
---
Sums of small numbers.
---

---
The sum of two numbers.
---
fn add(
  ---
  The first number.
  ---
  a,
  ---
  The second number.
  ---
  b
) => a + b
```

* **Delimiting.** A doc comment is laid out as a
  [multi-line string](../data-model/string.md#multi-line-strings) is, with
  dashes in place of the quotes: it opens with a run of three or more `-`,
  which ends its line, and its **content lines** run up to the first line
  whose first characters, after any spaces and tabs, are a run of dashes of
  the same length, which closes it. What follows the closing run on its line
  is read as it is after any other token.
* **Content.** The content lines follow a multi-line string's rules for
  indentation: the spaces and tabs before the closing run are the doc
  comment's indentation, which every content line must begin with (but for
  one of nothing but spaces and tabs, an empty line), and which is not
  content. A run of dashes beginning a content line closes the doc comment
  if it is the opening run's length, is content if it is shorter, and is a
  syntax error if it is longer; so a doc comment whose text has a line of
  three dashes is written with runs of four. Unlike a string's, a doc
  comment's text is raw: there are no escapes, a `\` stands for itself, and
  a control character other than a tab is a syntax error. The text is each
  content line's, each followed by a newline. It is Markdown, in spirit: no
  flavor of it is checked.
* **Attachment.** A doc comment documents what directly follows it, with no
  blank line between them, and nothing else but whitespace (not a comment).
  It may stand:
  * At the top of a file, before anything else, with a blank line after
    it: the file's doc comment, documenting the whole program.
  * Before a `const` or `let` declaration, a
    [function statement](./functions.md#function-statements), or a
    [class statement](./classes.md): one at the top of a program, or one in
    any block (a function's body, a `while`'s, an `if`'s, and the rest),
    whether or not a tool reads its doc comment there, since a doc comment
    is read in the source too.
  * In a class's body, before an instance or static variable, a method or
    static method, or a helper or static helper function (before its
    `static`; not before the constructor or a static block).
  * Before a parameter of a function, in its parameter list, but a
    [placeholder](./functions.md#placeholder-parameters) (`-`), which binds
    nothing to document.

  A doc comment anywhere else is a syntax error, and so is one with a blank
  line or a comment between it and what it documents, or with nothing after
  it to document. A `---` anywhere is a doc comment's opening, never three
  minus signs: so one which does not end its line, as within an expression,
  is a syntax error, and a minus applied to a negated operand is written
  with a space, `- --1`. The file of a program given on a command line
  (`fvi`'s, or `flan --eval`'s) is its text.
* **No directives.** A doc comment has no `@`-directives, as a JSDoc comment
  does; its text is all prose.

A doc comment's text is not part of the program's meaning, and is left out
of its AST unless the parse is asked to keep it (the `docs` option of the
library's parse, and [`flan --debug-ast=docs`](../flan-cmd/README.md)):
then it is the `doc` of the [`Program`](./ast/ProgramAst.md) (the file's), of
the [`VarDef`](./ast/VarDefAst.md) or [`Function`](./ast/FunctionAst.md) a
declaration or function statement is, of the [`Class`](./ast/ClassAst.md) a
class statement is, of a class's instance or static variable's
[`ClassVar`](./ast/ClassVarAst.md) or its method's, static method's, helper
function's, or static helper function's `Function`, and of the parameter's
[`Param`](./ast/ParamAst.md).

```console
$ printf 'const a = 1\n---\nDoc.\n---\n\nconst b = 2\n' | flan -
stdin:2:1: Cannot have a blank line between a doc comment and what it documents.

$ flan --eval '1 --- 2'
program:1:6: Expected a line break after the opening dashes of a doc comment.
```

## Errors

The syntax errors of doc comments, each with where it is located. See [syntax
errors](./errors.md#syntax-errors) for how syntax errors are reported.

* `Unterminated doc comment.` -- A [doc comment](#doc-comments)
  with no line which begins with its closing run of dashes. Located at the
  end of the text.
* <code>Cannot begin a line of a doc comment with <i>count</i> dashes; the doc
  comment opens with <i>opening</i>.</code> -- A line of a doc comment begins,
  after any spaces and tabs, with a longer run of dashes than the doc comment
  opens with. Located at the run.
* `A line of a doc comment must match the indentation of its closing
  dashes.` -- A line of a doc comment which holds more than spaces and tabs
  does not begin with the indentation of the closing run. Located at the
  start of the line.
* ``Cannot have control character `\u{<hex>}` in a doc comment.`` -- A
  control character other than a tab in a doc comment, which has no
  escapes. Located at the character.
* ``Unexpected doc comment; a doc comment documents a file, a `const`,
  `let`, function, or class statement, a class's member, or a function's
  parameter.`` -- A doc comment where none may be: within an expression;
  before an import, a `=>` statement, an expression statement, or an
  assignment; before a class's constructor; or, at the top
  of a program or in a block, before anything but a declaration, a function
  statement, or a class statement, unless it is first in the program with
  a blank line after it (the file's). Located at the doc comment.
* `Cannot have a blank line between a doc comment and what it documents.`
  -- A doc comment followed by a blank line, but for the file's, first in a
  program. Located at the doc comment.
* `Cannot have a comment between a doc comment and what it documents.` --
  A doc comment with a comment between it and what follows it. Located at
  the doc comment.
* `A doc comment must be followed by what it documents.` -- A doc comment
  followed by nothing it can document: the end of the text, a `)` closing a
  parameter list, or another doc comment. Located at the doc comment.
