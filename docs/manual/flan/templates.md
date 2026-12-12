Templates
=========

A **template** is a string with **holes** in it, each holding an
expression whose value is rendered as text there. A template is written in
backticks, `` `n is ${n}` ``, and is an expression whose value is a
`string`. Its text is **raw**: there are no backslash escapes, and a `\` or
a `"` stands for itself. The one special character is `$`, which begins a
hole.

A **single-line template** is between single backticks, on one line, and
cannot hold a backtick (which would close it) or a line break. Two
backticks alone are the empty template. A **multi-line template** opens
with a run of three or more backticks, which ends its line, and its lines
are laid out as a
[multi-line string](../data-model/string.md#multi-line-strings)'s are: they
run through the closing line, the first which begins, after its spaces and
tabs, with a run of backticks as long as the opening run, or a `-` and such
a run; that line's spaces and tabs are the indentation, which every content
line begins with and which is not content (a line of nothing but spaces and
tabs being an empty line); each content line stands for its text and a
newline, however its line break is written; and a `-` before the closing
run takes the last line's newline off. A line which begins with a shorter
run of backticks is content, and one which begins with a longer run is a
syntax error. Unlike a multi-line string's, a template's line has no
escape: a `\` at the end of a line is content.

```
$ fvi --no-read --write-format=compact 'const n = 5; `n is ${n}, raw is \n and "this"`'
"n is 5, raw is \\n and \"this\""
```

````
const greeting = ```
  Hello, ${name}!
    This line begins with two spaces.
  -```
````

* **Holes.** A hole is `$`, then `{`, an expression, and `}`:
  `${a.b + 1}`. Its value is rendered: a `string` as its content, and any
  other value as the [`debug` format](../formats/debug.md) writes it,
  compact. A hole's expression may span lines, a line break there being
  whitespace, as inside parentheses; and its line, in a multi-line
  template, counts for indentation as if the hole's contents were not
  there, so its continuation lines need no indentation. The text after a
  hole continues its line. A hole may hold a template, so templates nest.
* **Keywords.** After its expression, a hole may take keyword arguments, in
  every form a call's take (see [keyword
  arguments](./functions.md#keyword-arguments)):
  `k: v`, `:name`, `k: ?v`, and `...: record`. Every hole takes `minWidth`
  and `maxWidth`, each a non-negative `int`, which count display columns
  (a wide character is two, a combining mark none) and apply after the
  value is rendered: `maxWidth` cuts the text to that width at a boundary
  of its grapheme clusters, leaving out a wide character which would go
  past it, and then `minWidth` pads it with spaces on the right. A
  `maxWidth` less than the `minWidth` is an error, and so is a keyword the
  hole does not take. Every hole takes `array` too, which renders an
  array's elements one by one (see [rendering an
  array](#rendering-an-array)).
* **Directives.** A hole may be named, <code>&#36;<i>name</i>{...}</code>, the
  name an identifier directly after the `$`, for how its value is rendered:

  * `quote` renders a `string` as an FVAL1 string literal, quotes and
    escapes included; a value of another type is an error.
  * `fval1`, `fvj1`, `json`, `jsonc`, and `debug`, the names of the
    [data formats](../runtime/data-formats.md), render the value as that
    format's `write` writes it, compact unless the hole gives a `layout`,
    or an `indent`, which asks for the indented layout. Such a hole takes
    that `write`'s keyword arguments, `layout`, `indent`, `prefixed`,
    `palette`, and `width` (but `incrementalWrites`, which means nothing for
    text made whole), with the same meanings and errors:
    `$fval1{x, layout: @indented}`, or `$fval1{x, indent: 4}`. A value the
    format cannot write is that format's error.

  A hole without a name renders a `string` as its content, where
  `$debug{...}` renders it quoted. Any other name is an error, and names
  are case-sensitive. The widths apply after the directive renders.
* **`void`.** A hole whose expression produces `void` is the usual error for
  an expression which produces `void` as a method argument, unless the hole
  asks for it, with `?` before its value, as an
  [optional argument](./expressions.md#expressions) does: `${?x}` renders as
  nothing
  where `x` produces `void`, before its widths apply. As for an optional
  argument, the `?` takes one `operand`.
* **Escaping.** A `$` begins a hole only directly before a `{`, or before
  an identifier and then a `{` (a directive's hole). `$$` is a literal `$`,
  and any other `$` is literal too: `` `$5` `` is `"$5"`, and `` `$${x}` ``
  is `"${x}"`.
* **Declared hole marker.** For text with many `$` in it, a multi-line
  template may declare its own hole marker: a run of two or more `$`
  directly after the opening backticks, on the opener line, ` ```$$ `.
  With a marker of N `$`, the last N `$` of a run of them, directly before
  a `{` (or before an identifier and then a `{`), begin a hole, and any
  before them are literal; every other `$` is literal, and `$$` is not
  special. So in a template opened with ` ```$$ `, `$${x}` is a hole,
  `$$${x}` is a `$` and then a hole, and `${x}`, `$5`, and `$$` are
  literal. A marker of one `$` is a syntax error (it is the default
  already). A template in a hole has its own marker, or the default.
  A single-line template has no opener line, and so no declared marker.
* **Where.** A template is an `operand`, like a literal, and is taken
  wherever an expression is; it is not a string literal, and so is not a
  record key, a symbol's string, a quoted name after a `.`, or the name in
  `#ident(...)`. A part takes one as it takes any expression:
  ``{ (`k${n}`): 1 }``.

A template's text is its literal pieces, with each hole's rendering between the
pieces on either side of it; an error about a hole is located at it. The call a
template is, with each hole's value among its arguments, is on
[desugaring](./desugaring.md#templates).

```
$ flan --eval '`[${"ab", minWidth: 4}] [${"abcdef", maxWidth: 3}] [${[1, 2]}] [${?{}[@k]}]`'
"[ab  ] [abc] [[1,2]] []"

$ flan --eval '`$$${1} $5 $${x}`'
"$1 $5 ${x}"

$ flan --eval '`a ${void} b`'
program:1:6-9: Cannot use an expression which produces `void` as a method argument.

$ flan --eval '`a ${1, minWidth: 5, maxWidth: 2} b`'
program:1:4-33: Keyword argument `maxWidth` must not be less than `minWidth` (`5`); got `2`.

$ flan --eval '`$quote{"a\"b"} $fval1{[1, "x"]} $json{{ a: [1.5] }} $debug{"s"} ${"s"}`'
"\"a\\\"b\" [1,\"x\"] {\"a\":[1.5]} \"s\" s"

$ fvi --no-read --write-format=compact '`$fval1{{ a: [1] }, layout: @indented}`'
"{\n  a: [\n    1\n  ]\n}"

$ flan --eval '`$quote{5}`'
program:1:2-10: Template directive `quote` needs a `string`; got a value of type `int`.

$ flan --eval '`$nope{5}`'
program:1:2-9: Unknown template directive: `nope`.
```

````
const price = ```$$
  ${name} costs $5; the total is $$${total}.
  -```
````

## Rendering an array

A hole with the keyword `array` renders an `array` element by element: each
element is rendered as the hole renders a value (by its directive, with its
keywords), and the renderings are joined, so that `$quote{names, array: {
sep: ", " }}` quotes each name. `array`'s value is a record of:

* `sep`: the separator between two elements, a `string`. Required.
* `lastSep`: the separator between the last two elements, where there are
  three or more. By default, `sep`.
* `pairSep`: the separator between the two elements, where there are
  exactly two. By default, `lastSep`, and failing that, `sep`.
* `open` and `close`: what goes before the first element and after the
  last. By default, nothing.
* `empty`: the whole rendering of an empty array, delimiters and all. By
  default, `open` and `close` together.
* `map`: a [function](../runtime/function.md), called for each element,
  with its index and the element, as an array's
  [`map`](../data-model/array.md#map) calls one; what it gives is rendered
  in the element's place, by the hole's directive. It must give a value:
  `void` is an error.

Each is a `string` but `map`, and each is optional but `sep`. The widths
apply to the whole rendering, delimiters included, as to any hole's. The
hole's value must be an `array` with no holes; a hole which takes `void`
(`${?x, array: ...}`) renders as nothing where it gets none, as any does.

```
$ flan --eval 'const names = ["ann", "bo", "cy"]
const list = { lastSep: ", and ", pairSep: " and ", sep: ", " }
=> [
  `${names, array: list}`,
  `${names[0..1], array: list}`,
  `$quote{names, array: { close: "]", open: "[", sep: " | " }}`,
  `${[], array: { close: ":]", empty: "[:]", open: "[:", sep: ", " }}`,
  `${names, array: { map: fn (i, n) => `${i + 1}.${n}`, sep: " " }}`,
  `${names, array: { sep: ", " }, maxWidth: 7}`
]'
[
  "ann, bo, and cy",
  "ann and bo",
  "[\"ann\" | \"bo\" | \"cy\"]",
  "[:]",
  "1.ann 2.bo 3.cy",
  "ann, bo"
]

$ flan --eval '`${[1].with(2, 3), array: { sep: "," }}`'
program:1:2-39: Template keyword `array` needs an `array` with no holes; index 1 is a hole.

$ flan --eval '`${[1], array: { lastSep: "," }}`'
program:1:2-32: Keyword argument `array` must be a record of how to render an array: It has no `sep`.
```

## Errors

The syntax errors of templates, each with where it is located. See [syntax
errors](./errors.md#syntax-errors) for how syntax errors are reported.

* `A template hole must begin with its value.` -- A template's hole with
  nothing in it, or whose first argument is a keyword argument. Located at
  the hole's `$`.
* `A template hole holds one value, then any keyword arguments.` -- A
  template's hole with a second argument which is not a keyword argument.
  Located at the hole's `$`.
* ``Control character `\u{<hex>}` cannot appear in a template.`` -- The same
  control characters as in a string, raw in a
  [template](#templates)'s text, which has no escapes. Located
  at the character.
* <code>Cannot begin a line of a multi-line template with <i>count</i>
  backticks; the template opens with <i>opening</i>.</code>, ``Cannot use `-` to
  end a multi-line template with no lines.``, and `Cannot begin a line of a
  multi-line template without the indentation of its closing backticks.` -- The
  multi-line string's errors above, for a multi-line template, located
  likewise (with ``with `-` and <count> backticks`` where a `-` is directly
  before the run).
* ``A declared hole marker must be two or more `$`.`` -- A multi-line
  [template](#templates)'s opening backticks followed by a
  single `$`. Located at the `$`.
* ``Cannot use a spread as a template hole's value.`` -- A template's hole
  whose value is a spread. Located at the `...`.
