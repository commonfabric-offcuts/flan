Templates
=========

A **template** is a string with **holes** in it, each holding an
expression whose value is rendered as text there. A template is written in
backticks, `` `n is ${n}` ``, as [JavaScript's template
literals](https://tc39.es/ecma262/2026/#sec-template-literals) are, and is an
expression whose value is a `string`. To the syntax, its text is **raw**: the
one special character is `$`, which begins a hole, or escapes a `$` or a
backtick (see [escaping](#escaping)), and a `\` and a `"` stand for themselves.
The standard interpolator, which makes a template's value (see
[desugaring](./desugaring.md#templates)), then **cooks** the text between the
holes by a string's backslash escapes, so that `\n` in a template is a newline,
as in a string.

A **single-line template** is between single backticks, on one line, and
holds a backtick only as `` $` `` (a backtick alone would close it), and no
line break. Two backticks alone are the empty template. A **multi-line template** opens
with a run of three or more backticks, which ends its line, and its lines
are laid out as a
[multi-line
string](../../src/flan-system/skeletons/core/base/String.flan#multi-line-strings)'s
are: they run through the closing line, the first which begins, after its spaces
and tabs, with a run of backticks as long as the opening run, or a `-` and such
a run; that line's spaces and tabs are the indentation, which every content line
begins with and which is not content (a line of nothing but spaces and tabs
being an empty line); each content line stands for its text and a newline,
however its line break is written; and a `-` before the closing run takes the
last line's newline off. A line which begins with a shorter run of backticks is
content, and one which begins with a longer run is a syntax error; `` $` `` is a
backtick which begins no run, as `\"` is a quote which begins none in a
multi-line string. As in a multi-line string, a `\` at the end of a line takes
off its newline, so that the next line continues it; a `-` before the closing
run, after a last line which ends so, is a syntax error, there being no newline
to take off.

```console
$ flan
> const n = 5
> `n is ${n},\tand "this" is $`code$``
"n is 5,\tand \"this\" is `code`"
```

````scala
const greeting = ```
  Hello, ${name}!
    This line begins with two spaces.
  -```
````

* **Holes.** A hole is `$`, then `{`, an expression, and `}`: `${a.b + 1}`. Its
  value is rendered: a `string` as its content, a
  [`char`](../../src/flan-system/skeletons/core/base/Char.flan#in-a-template) as
  the string of just it, and any other value as the [`debug`
  format](../formats/debug.md) writes it, compact. A hole's expression may span
  lines, a line break there being whitespace, as inside parentheses; and its
  line, in a multi-line template, counts for indentation as if the hole's
  contents were not there, so its continuation lines need no indentation. The
  text after a hole continues its line. A hole may hold a template, so templates
  nest.
* **Keywords.** After its expression, a hole may take keyword arguments, in
  every form a call's take (see [keyword
  arguments](./functions.md#keyword-arguments)):
  `k: v`, `:name`, `k: ?v`, and `...: record`. Every hole takes `minWidth`
  and `maxWidth`, each a non-negative `int`, which count columns of
  [display
  width](../../src/flan-system/skeletons/core/base/String.flan#display-width)
  and apply after the value is rendered: `maxWidth` cuts the text to that
  width at a boundary of its grapheme clusters, leaving out a cluster of two
  columns which would go past it, and then `minWidth` pads it with spaces on
  the right. A
  `maxWidth` less than the `minWidth` is an error, and so is a keyword the
  hole does not take, which is reported [before a wrong
  value](./functions.md#unknown-keywords-and-keys). Every hole takes `array` too, which renders an
  array's elements one by one (see [rendering an
  array](#rendering-an-array)).
* **Directives.** A hole may be named, <code>&#36;<i>name</i>{...}</code>, the
  name an identifier directly after the `$`, for how its value is rendered:

  * `quote` renders a `string`, or a `char` as the string of just it, as an
    FVAL1 string literal, quotes and escapes included; a value of another class
    is an error.
  * `fval1`, `fvj1`, `json`, `jsonc`, and `debug`, the names of the [data
    formats](../../src/flan-system/skeletons/core/dataFormats.flan), render
    the value as that format's `write` writes it, compact unless the hole
    gives a `layout`, or an `indent` or `maxLines`, which asks for the
    indented layout. Such a hole takes that `write`'s keyword arguments,
    `layout`, `indent`, `prefixed`, `palette`, and `width`, and for `debug`,
    `maxDepth`, `maxItems`, `maxLength`, `maxText`, and `maxLines` (but
    `incrementalWrites`, which means nothing for text made whole), with the
    same meanings and errors: `$fval1{x, layout: @indented}`, or `$fval1{x,
    indent: 4}`. A value the format cannot write is that format's error.

  A hole without a name renders a `string` as its content, where
  `$debug{...}` renders it quoted. Any other name is an error, and names
  are case-sensitive. The widths apply after the directive renders.
* **`void`.** A hole whose expression produces `void` is a runtime error, that
  of a method argument which does, unless the hole allows it with a `?` before
  its value, as an [optional argument](./expressions.md#expressions) does:
  `${?x}` renders as nothing where `x` produces `void`, before its widths apply.
  As for an optional argument, the `?` takes one `operand`.
* **Escaping.** `$` escapes a `$` (`$$`) and a backtick (`` $` ``), and
  the standard interpolator cooks a string's backslash escapes; see
  [escaping](#escaping).
* **Declared hole marker.** For text with many `$` in it, a multi-line
  template may declare its own hole marker: a run of two or more `$`
  directly after the opening backticks, on the opener line, ` ```$$ `.
  With a marker of N `$`, the last N `$` of a run of them, directly before
  a `{` (or before an identifier and then a `{`), begin a hole, and
  directly before a backtick, are with it a literal backtick; any before
  them are literal, every other `$` is literal, and `$$` is not special.
  So in a template opened with ` ```$$ `, `$${x}` is a hole, `$$${x}` is
  a `$` and then a hole, ``$$` `` is a backtick, and `${x}`, `$5`, and `$$`
  are literal. A marker of one `$` is a syntax error (it is the default
  already). A template in a hole has its own marker, or the default.
  A single-line template has no opener line, and so no declared marker.
* **Where.** A template is an `operand`, like a literal, and is taken
  wherever an expression is; it is not a string literal, and so is not a
  record key, a symbol's string, a quoted name after a `.`, or the name in
  `#ident(...)`. A part takes one as it takes any expression:
  ``{ (`k${n}`): 1 }``.

A template's text is its literal pieces, with each hole's rendering between the
pieces on either side of it; joining them changes no code point of any (see
[split surrogate
pairs](../../src/flan-system/skeletons/core/base/String.flan#split-surrogate-pairs)).
An error about a hole is located at the whole template, and says which hole it
is, counting from 1, where nothing else in the message does. The call a template
is, with each hole's value among its arguments, is on
[desugaring](./desugaring.md#templates).

```console
$ flan
> `[${"ab", minWidth: 4}]`
"[ab  ]"
> `[${"abcdef", maxWidth: 3}]`
"[abc]"
> `[${[1, 2]}]`
"[[1,2]]"
> `[${?{}[@k]}]`
"[]"
> `$$${1} $5 $${x}`
"$1 $5 ${x}"
> `a ${void} b`
(entry #6):1:6-9: Cannot use an expression which produces `void` as a method argument.
> `a ${1, minWidth: 5, maxWidth: 2} b`
(entry #7):1:1-36: Template hole 1: keyword argument `maxWidth` must not be less than `minWidth` (`5`); got `2`.

$ flan
> `$quote{"a\"b"}`
"\"a\\\"b\""
> `$fval1{[1, "x"]}`
"[1,\"x\"]"
> `$json{{ a: [1.5] }}`
"{\"a\":[1.5]}"
> `$debug{"s"} ${"s"}`
"\"s\" s"
> `$fval1{{ a: [1] }, layout: @indented}`
"""
{
  a: [
    1
  ]
}
-"""
> `$quote{5}`
(entry #6):1:1-11: Template hole 1: directive `quote` needs a `String` or a `Char`; got a value of class `Int`.
> `$nope{5}`
(entry #7):1:1-10: Template hole 1: unknown directive `nope`.
```

````scala
const price = ```$$
  ${name} costs $5; the total is $$${total}.
  -```
````

## Escaping

`$` is the syntax's escape character. A `$` begins a hole only directly
before a `{`, or before an identifier and then a `{` (a directive's hole).
`$$` is a literal `$`, and `` $` `` a literal backtick; any other `$` is
literal too: `` `$5` `` is `"$5"`, and `` `$${x}` `` is `"${x}"`. A `$`
directly before the closing backtick escapes it, so a template which ends
with a `$` ends with `$$`: `` `a$$` `` is `"a$"`. (A template with a
[declared hole marker](#templates) escapes a backtick with its marker.)

Then the standard interpolator cooks the text between the holes by a
[string](../../src/flan-system/skeletons/core/base/String.flan#single-line-strings)'s
backslash escapes, `\\`, `\"`, `\n`, `\t`, `\r`, `\e`, and `\u{...}`, with the
same meanings, and, in a multi-line template, a `\` at a line's end (see above).
Any other character after a `\` is a syntax error, as in a string, a `$` and a
backtick included (`` `\${x}` `` is one, and so is `` `\` ``): a backslash
escapes nothing the syntax reads.

```console
$ flan
> `$$5 and $`tick$``
"$5 and `tick`"
> `tab\there, \u{e9}, \\`
"tab\there, é, \\"
> `a\nb`
"""
a
b
-"""
> `cost: \$5`
(entry #4):1:8: Invalid escape: `\$`.
```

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
* `map`: a
  [callable](../../src/flan-system/skeletons/core/base/Function.flan#callables),
  called for each element, with its index and the element, as an array's
  [`map`](../../src/flan-system/skeletons/core/base/Array.flan#map) calls one;
  what it gives is rendered in the element's place, by the hole's directive. It
  must give a value: `void` is an error.

Each is a `string` but `map`, and each is optional but `sep`. [Any other
key](./functions.md#unknown-keywords-and-keys) is an error. They are
values of the hole's expression, not template text, so a string literal
gives each, with a string's escapes and none of a template's: `sep: "\n"`
is a newline, and a `$` or a backtick in one is itself. The widths
apply to the whole rendering, delimiters included, as to any hole's. The
hole's value must be an `array` with no holes; a hole which takes `void`
(`${?x, array: ...}`) renders as nothing where it gets none, as any does.

```console
$ flan
> const names = ["ann", "bo", "cy"]
> const list = { lastSep: ", and ", pairSep: " and ", sep: ", " }
> `${names, array: list}`
"ann, bo, and cy"
> `${names[0..1], array: list}`
"ann and bo"
> `$quote{names, array: { close: "]", open: "[", sep: " | " }}`
"[\"ann\" | \"bo\" | \"cy\"]"
> `${[], array: { close: ":]", empty: "[:]", open: "[:", sep: ", " }}`
"[:]"
> `${names, array: { map: fn (i, n) => `${i + 1}.${n}`, sep: " " }}`
"1.ann 2.bo 3.cy"
> `${names, array: { sep: ", " }, maxWidth: 7}`
"ann, bo"
> `${[1, hole, 3], array: { sep: "," }}`
(entry #9):1:1-38: Template hole 1: keyword `array` needs an `array` with no holes; index 1 is a hole.
> `${[1], array: { lastSep: "," }}`
(entry #10):1:1-33: Cannot use keyword argument `array`: it has no `sep`.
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
  [template](#templates)'s text, which takes them only as escapes. Located
  at the character.
* <code>Invalid escape: &#96;\\<i>c</i>&#96;.</code>, ``Expected `{` after
  `\u`.``, ``Invalid `\u{...}` escape.``, and <code>Code point out of range:
  &#96;\\u{<i>hex</i>}&#96;.</code> -- A backslash in a template's text which
  is not one of a string's escapes, which the standard interpolator could not
  [cook](#escaping), with a string's messages. Located at the backslash.
* ``Cannot use `-` to end a multi-line template whose last line ends with
  `\`.`` -- As for a multi-line string. Located at the `-`.
* <code>Cannot begin a line of a multi-line template with <i>count</i>
  backticks; the template opens with <i>opening</i>.</code>, ``Cannot use `-` to
  end a multi-line template with no lines.``, and `Cannot begin a line of a
  multi-line template without the indentation of its closing backticks.` -- The
  errors of a [multi-line string](./errors.md#something-present-but-wrong), for
  a multi-line template, located likewise (with
  ``with `-` and <count> backticks`` where a `-` is directly before the run).
* ``A declared hole marker must be two or more `$`.`` -- A multi-line
  [template](#templates)'s opening backticks followed by a
  single `$`. Located at the `$`.
* ``Cannot use a spread as a template hole's value.`` -- A template's hole
  whose value is a spread. Located at the `...`.
