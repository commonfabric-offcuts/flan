Doc comments
============

A **doc comment** documents what it is attached to: a file, or a
declaration (at a file's top level or in any block); a function's doc
comment documents its arguments and result too, in a section at its end
(see [arguments and result](#arguments-and-result)). Unlike a comment, it is
part of the syntax: where one may stand, and what it documents, are checked
when the program is parsed, and its text can be kept in the program's
[AST](./ast/README.md) (below).

```scala
---
Sums of small numbers.
---

---
The sum of two numbers.

* args:
  * a: The first number.
  * b: The second number.
* returns: The sum.
---
fn add(a :: Int, b :: Int) :: Int => a + b
```

* **Delimiting.** A doc comment is laid out as a
  [multi-line
  string](../../src/flan-system/skeletons/core/base/String.flan#multi-line-strings)
  is, with dashes in place of the quotes: it opens with a run of three or more
  `-`, which ends its line, and its **content lines** run up to the first line
  whose first characters, after any spaces and tabs, are a run of dashes of the
  same length, which closes it. What follows the closing run on its line is read
  as it is after any other token.
* **Content.** The content lines follow a multi-line string's rules for
  indentation: the spaces and tabs before the closing run are the doc
  comment's indentation, which every content line must begin with (but for
  one of nothing but spaces and tabs, an empty line), and which is not
  content. A run of dashes beginning a content line closes the doc comment
  if it is the opening run's length, is content if it is shorter, and is a
  syntax error if it is longer; so a doc comment whose text has a line of
  three dashes is written with runs of four. Unlike a string's, a doc
  comment's text is raw: there are no escapes, a `\` stands for itself, and
  a control character other than a tab is a syntax error. The text is that of
  each content line, followed by a newline. It is meant to be Markdown, but the
  only part of its form which is checked is that of a function's section of
  [arguments and result](#arguments-and-result).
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
  * In a class's body, before an instance or static variable, the
    constructor, a method or static method, or a helper or static helper
    function (before its `static`; not before a static block).

  A doc comment anywhere else is a syntax error, and so is one with a blank
  line or a comment between it and what it documents, or with nothing after
  it to document. A `---` anywhere is a doc comment's opening, never three
  minus signs: so one which does not end its line, as within an expression,
  is a syntax error, and a minus applied to a negated operand is written
  with a space, `- --1`. For a program given on a command line (`fvi`'s, or
  `flan --eval`'s), the file is the program's text.
* **No directives.** A doc comment has no `@`-directives, as a JSDoc comment
  does: a function's arguments and result are documented in a Markdown list
  at its end instead (see [arguments and result](#arguments-and-result)).

A doc comment's text is not part of the program's meaning, and is left out
of its AST unless the parse is asked to keep it (the `docs` option of the
library's parse, and [`flan --debug-ast=docs`](../tools/flan.md)): then it is
the `doc` of a node. That is the [`Program`](./ast/ProgramAst.md), for the
file's; the [`VarDef`](./ast/VarDefAst.md) of a declaration; the
[`Function`](./ast/FunctionAst.md) of a function statement; or the
[`Class`](./ast/ClassAst.md) of a class statement. In a class, it is the
[`ClassVar`](./ast/ClassVarAst.md) of an instance or static variable, or the
`Function` of a constructor, a method, a static method, a helper function, or a
static helper function. A function's `doc` leaves out the
[section](#arguments-and-result) of arguments and result: the text of its
`* returns:` is the function's `resultDoc`, and the text of each entry of its
`* args:` is the `doc` of that argument's [`Arg`](./ast/ArgAst.md).

```console
$ flan
> const a = 1
| ---
| Doc.
| ---
|
| const b = 2
(entry #1):2:1: Cannot have a blank line between a doc comment and what it documents.
> 1 --- 2
(entry #2):1:6: Expected a line break after the opening dashes of a doc comment.
```

## Arguments and result

The doc comment of a function statement, or of a class's constructor,
method, static method, helper function, or static helper function, may end
with a **section** documenting the function's arguments and its result, in
the form of a Markdown list:

```scala
---
The line for an error in reading the input, by its problem.

* args:
  * problem: The problem: a pickle, `core.problem.<name>@1`.
  * source: The name of the input source (`(stdin)`, a file's path, or
    `(value #<n>)`).
* returns: The formatted message.
---
unused fn inputErrorLine(problem :: Pickle, source :: String) :: String => (
  `${source}: ${problem.tag}`)
```

* **Where.** The section begins at the doc comment's first line which
  begins (after the doc comment's indentation) with `* args:` or
  `* returns:`, but for one in a fenced code block (from a line of three or
  more backticks or tildes, after up to three spaces, to a line of as many
  or more of the same), and runs to the doc comment's end: each line after
  it, but for a blank line, is a line of the section. It has at most one
  `* args:` and at most one `* returns:`, in that order, and either may be
  left out. Its lines are indented with spaces, never tabs.
* **`* args:`** has nothing after it on its line. Each line after it which
  begins with two spaces and `* ` is an **entry**, `* <name>: <text>`, with
  the name right after the `* ` and the `:` right after the name, which
  documents the argument it names, and each line indented by four spaces or
  more after an entry goes on with the entry's text, which may have a list
  of its own (indented by four spaces more). There is an entry for
  each argument which binds a name, in the order of the argument list, and
  for no other: none for a
  [placeholder](./functions.md#placeholder-arguments) (`-`), which binds
  nothing. An entry names its argument by the name it binds, as a reference
  to it is written: `x` for `x`, `?x`, `...x`, `k: x`, `...: x`, and
  `x :: Int` alike. A function with no argument which binds a name has no
  `* args:`.
* **`* returns: <text>`** documents the function's result, and each line
  indented by two spaces or more after it goes on with its text. A function
  which the parse can tell always produces
  [`void`](./evaluation.md#producing-void) has no `* returns:`: a
  constructor, a function whose [result guard](./functions.md#result-guards)
  is `:: void`, one whose body is a block with no `=>` result and no
  `return` (but for one which plainly throws, the same exception as for a
  [named result guard](./functions.md#named-result-guards)), and one whose
  body is `void` (`=> void`). Where the parse cannot tell, as for a body with
  a `return`, it may have one, as a function written `=> throw ...` may; and a
  function with an [optional result
  guard](./functions.md#optional-result-guards), which is declared to give a
  value or `void`, may have one whatever its body is.

The section is checked when the program is parsed, whether or not the doc
comments' text is kept, in the text's order with the rest of the function:
its form first, then its `* args:` against the argument list, as soon as
that is read, and its `* returns:` as soon as what the function produces is
known (for a constructor, after its argument list; for a function with the
result guard `:: void`, after that; otherwise after its body). A `const` or
`let` declaration's doc comment, even of one whose value is a function, and
a class's, have no section: a line of theirs which begins with `* args:` is
text.

Kept in the AST, the text of an entry, its lines without their indentation
and without the spaces and tabs at their ends, each followed by a newline,
is the `doc` of its argument's [`Arg`](./ast/ArgAst.md); the text of
`* returns:`, the same way, is the function's `resultDoc`; and the doc
comment's text before the section, without the blank lines which end it, is
the function's `doc` (none, if the doc comment has nothing before its
section).

```console
$ flan
> ---
| Adds.
|
| * args:
|   * a: The first.
|   * c: The second.
| ---
| fn add(a :: Int, b :: Int) :: Int => a + b
(entry #1):6:5: Expected the argument `b` in `* args:`; got `c`.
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
  `let`, function, or class statement, or a class's member.`` -- A doc
  comment where none may be: within an expression, an argument list
  included; before an import, a `=>` statement, an expression statement, or
  an assignment; before a class's static block; or, at the top of a program
  or in a block, before anything but a declaration, a function statement, or
  a class statement, unless it is first in the program with a blank line
  after it (the file's). Located at the doc comment.
* `Cannot have a blank line between a doc comment and what it documents.`
  -- A doc comment followed by a blank line, but for the file's, first in a
  program. Located at the doc comment.
* `Cannot have a comment between a doc comment and what it documents.` --
  A doc comment with a comment between it and what follows it. Located at
  the doc comment.
* `A doc comment must be followed by what it documents.` -- A doc comment
  followed by nothing it can document: the end of the text, or another doc
  comment. Located at the doc comment.

The syntax errors of a doc comment's
[section of arguments and result](#arguments-and-result), each located in
the doc comment, at the place named:

* ``Unexpected text after a doc comment's `* args:` or `* returns:`
  section, which ends the doc comment.`` -- A line after the section's
  start which is not indented at all, and is neither `* args:` nor
  `* returns:`. Located at the line's start.
* ``Cannot indent a line of a doc comment's `* args:` or `* returns:`
  section with a tab; indent it with spaces.`` -- A line of the section
  whose indentation, where it says what the line is, has a tab. Located at
  the tab.
* ``Unexpected `* args:`; a doc comment has at most one, before any
  `* returns:`.`` -- A second `* args:`, or one after `* returns:`. Located
  at `args`.
* ``Unexpected `* returns:`; a doc comment has at most one.`` -- A second
  `* returns:`. Located at `returns`.
* ``Expected a line break after `* args:`; each argument's entry goes on a
  line of its own after it.`` -- Text after `* args:` on its line. Located at
  the text.
* ``Expected an entry of `* args:`, `* <name>: <text>` indented by two
  spaces.`` -- An indented line right after `* args:` which is not an entry.
  Located after the line's spaces.
* ``Expected an entry of `* args:`, `* <name>: <text>` indented by two
  spaces, or a line of an entry's text, indented by four.`` -- The same,
  after an entry, but for a line indented by four spaces or more. Located
  after the line's spaces.
* ``A line of the text of `* returns:` must be indented by at least two
  spaces.`` -- A line after `* returns:` indented by one space. Located at
  the line's start.
* ``Expected text after `* returns:`.``, and ``Expected text after
  `<name>:` in `* args:`.`` -- `* returns:`, or an entry, with nothing after
  it on its line. Located at the line's end.
* ``Expected the argument `<name>` in `* args:`; got `<written>`.`` -- An
  entry which names another argument than the one in its place, the next
  argument which binds a name; _written_ is the name the entry gives, with
  the `?`, `...`, `:`, or `...:` written before it, if any (up to a `:`, a
  space, or a tab, or a whole `#ident("...")`). Where the message can say
  more of the mistake, it takes one of four other forms: ``Expected the
  argument `<name>` in `* args:`, by its name alone; got `<written>`.``, for
  an entry which writes the argument with its `?`, `...`, or shorthand
  keyword argument's `:`; ``Expected the argument `<name>` in `* args:`, by
  the name it binds, not its keyword; got `<written>`.``, for one which
  writes a keyword argument's keyword; and ``Expected the argument `<name>`
  in `* args:`; got `<written>`, which comes after it.`` or ``Expected the
  argument `<name>` in `* args:`; got `<written>`, which has an entry
  already.``, for one which names an argument whose place is later, or one
  which has an entry before it. Located at the entry's name.
* ``The entry of `<name>` in `* args:` must be written `* <name>: <text>`,
  with the name right after the `* ` and the `:` right after the name.`` --
  An entry which names the argument in its place, but with a space or tab
  before the name, or with none or one between the name and its `:`, or with
  no `:`. Located at the entry's `*`.
* ``Unexpected entry `<written>` in `* args:`; the function's last argument
  is `<name>`.`` -- An entry after one for every argument which binds a
  name. Located at the entry's name.
* ``A doc comment's `* args:` must list every argument; it has no entry for
  `<name>`.`` -- `* args:` with fewer entries than the function has
  arguments which bind a name. Located at `args`.
* ``Cannot use `* args:` in the doc comment of a function with no argument
  which binds a name.`` -- `* args:` in the doc comment of a function with
  no arguments, or only placeholders. Located at `args`.
* ``Cannot use `* returns:` in the doc comment of <what>, which always
  produces `void`.`` -- `* returns:` in the doc comment of a function which
  the parse can tell always produces `void`, and which has no [optional result
  guard](./functions.md#optional-result-guards), where _what_ is `a
  constructor`, ``a function whose result guard is `:: void` ``, `a function
  whose body has no result` (one which would also be an error with a [named
  result guard](./functions.md#named-result-guards)), or ``a function whose
  body is `void` ``. Located at `returns`.
