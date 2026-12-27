Styled output
=============

The text of a value can be **styled**, which is to say colored with ANSI escape
sequences, and **laid out** to a width, in any of the formats which values are
written in: [FVAL1](./fval1/README.md), [FVJ1](./fvj1.md), [JSON and
JSONC](./json.md), and [`debug`](./debug.md). This page specifies what the text
is then, whoever has it written:

* a Flan program, by the `palette` and the `width` of a data format's
  [`write`](../../src/flan-system/skeletons/core/dataFormats.flan#the-style-keyword-arguments);
* `flan` and `fvi`, by the settings which they determine for [a
  terminal](../tools/terminal-output.md), where neither the program nor the
  command line gives them;
* a program which embeds the library, by the classes under "Printing" in [its
  README](../../src/flan-js/flan/README.md#the-public-api).

There are two settings, and either may be given without the other:

* The **palette** is what styles the text. With none, the text has no escape
  sequences.
* The **width** is a number of columns, from 50 through 10000, or it is
  unlimited. At a number of columns, the text is [laid out](#layout) to it.

With no palette, and an unlimited width, the text is the format's own, as the
format's page has it. Both settings are used just as they are given: nothing
here looks at where the text goes, and no color is changed to suit a terminal.
Whoever gives a palette has to choose one which suits the terminal, and
[`core:tty`](../../src/flan-system/core/tty.flan) has what is needed for that.

## Palettes

A palette is a record. Each of its keys is one of the [kinds of
span](#the-kinds-of-span), or `default`, and each member is a [style
record](#style-records), or `null`, which is as if the key were not there. A
palette is whole: a kind which it does not name has the style of `default`, if
it names that, and otherwise none. So an empty record styles nothing. Any other
key is an error, in a palette or in a style record, and is reported [before a
wrong value](../flan/functions.md#unknown-keywords-and-keys).

### Style records

A style record has any of four properties: `bold` and `dim` (each a `boolean`),
`color` (the foreground), and `background`. Each may also be `null`, which is as
if it were not there.

The style of a kind is worked out property by property: each property comes from
the kind's own entry when that gives it, else from the `default` entry, else it
is unset. A span with no property set is written bare. So `default` supplies
whatever the kinds do not give themselves, and `{ default: { background:
"white" }, string: { color: "green" } }` writes strings green on white. An empty
style record, `{}`, gives nothing of its own, so a kind with one takes
everything from `default`. Where `default` is itself empty, or is not there, a
kind with nothing of its own is in the terminal's own colors.

`border` is the one kind which `default` never stands in for: a
[border](#the-border) is drawn only when the palette names `border` itself,
though its properties then come from `default` as any other kind's do.

### Colors

A `color` or a `background` is exactly one color. Its form decides how it is
[written](#how-a-span-is-written):

* A string naming a **standard color**: `black`, `red`, `green`, `yellow`,
  `blue`, `magenta`, `cyan`, or `white`, or the bright one of those, named with
  `bright` in front and the color capitalized, such as `brightGreen`.
* A string <code>xterm<i>N</i></code>, where _N_ is `0` through `255` with no
  leading zeros, such as `xterm28`: the **256-color index** _N_.
* A CSS-style **RGB string**: `#` and exactly six or exactly three hex digits,
  in either case, such as `"#a6e22e"` or `"#fff"`. Three digits stand for six
  with each doubled, so `"#fff"` is `"#ffffff"`.

Colors of different forms may be in one palette, and in one style. A palette for
a terminal, as `core:tty` has them, may give a color [per
depth](../../src/flan-system/core/tty.flan#colors-per-depth), as a record. That
is not a color here: `resolvePalette()` converts such a palette to one which has
the form described on this page.

## The kinds of span

The text is a sequence of spans, each of one kind:

* `punctuation`: A separator: a comma, a colon (that of a hash or quant value
  among them), or the `*` of a <code>hole &#42; <i>N</i></code> hole run; in
  FVJ1 and JSON, a comma or a colon.
* `delimiter`: A bracket or brace (the brackets of a blob or hash value among
  them), or a parenthesis around the payload of a pickle, around the arguments
  of a message, around the unit and the value of a quant, or around the string
  of a char; in FVJ1 and JSON, a bracket or brace.
* `key`: A record key, and a keyword of a message's keyword arguments, each
  quoted or not; in FVJ1 and JSON, an object key.
* `string`: A string, quotes included, that of a char among them. A multi-line
  string is a span for each of its lines which has text: the opening run of
  quotes, each content line after its indentation, and the closing run, with the
  `-` before it if there is one.
* `int`: An `int`, including the count of a <code>hole &#42; <i>N</i></code>
  hole run and the value of a quant.
* `float`: A float, the words `nan`, `infinity`, and `-infinity` among them,
  and including the value of a quant; in FVJ1 and JSON, a JSON number; and in
  FVJ1, a special-number state.
* `boolean`: `true` and `false`, in any format.
* `null`: `null` and `undefined`; in FVJ1 and JSON, `null`.
* `keyword`: A keyword of FVAL: `hole`, alone or in a <code>hole &#42;
  <i>N</i></code> hole run; the `#` and base that begin a blob or hash value,
  `#0x` and `#base64`; the `#quant` that begins a quant value, and the `#char`
  that begins a char; and in the `debug` form, a [label](./debug.md#labels), its
  `#`, its number, and its `=` if it has one, and what stands for a part which
  is [cut short](./debug.md#cutting-large-values-short), such as `... size 500`
  or `... cut at 1000 lines`.
* `type`: A pickle's `#` and tag, a message's `#.` and name (quoted or not), a
  hash algorithm tag, and a quant's unit; in FVJ1, a tag or escape key such as
  `"/Bytes@1"` or `"/hole"`, and a hash's `tag` state.
* `blob`: The hex of a blob, a hash's base64url, as a span for each run of
  digits between the spaces and line breaks the layout puts among them; in
  FVJ1, a base64url state string.
* `symbol`: A symbol, `@` included; in FVJ1, a symbol's state.
* `whitespace`: Internal whitespace: the spaces inside forms and between tokens,
  and newlines, each newline a span of its own.
* `indent`: The leading whitespace of a line in indented output.
* `prefix`: FVJ1's `fvj1:`; and FVAL's `fval1:` and JSONC's `// -*- jsonc -*-`,
  where they are written.

Three more are of the layout, and no value has them:

* `rightMargin`: The spaces from the last character of a line through the width,
  where there is [a right margin](#the-right-margin).
* `border`: The spaces of [the border](#the-border) around the whole text.
* `continuation`: The `\` which ends a piece of a [wrapped](#wrapping) line that
  continues on the next line.

The `debug` form is laid out as FVAL is, so its spans are FVAL's: a tag FVAL1
cannot carry, quoted or not, is a `type` span like any other tag. In its form
for an [identity-bearing object](./debug.md#identity-bearing-objects), the `#`
and the class's name are one `type` span, the parentheses are `delimiter`s, and
what is between them is a `symbol` span, the name of the `iota`, quoted or not,
or an `int`, its sequence number. A state written after it is a `whitespace`
space and then a record.

## How a span is written

A span whose kind has a style is written as one SGR sequence, then its text,
then the reset sequence `ESC [ 0 m`. The SGR sequence is `ESC [`, the parameters
joined by `;`, and `m`. The parameters are the attributes in a fixed order (`1`
for bold, then `2` for dim), then the foreground color, then the background
color, each color by its form:

| Form               | As the foreground | As the background |
|:-------------------|:------------------|:------------------|
| A standard color   | `30` through `37` for the eight normal colors, and `90` through `97` for the bright ones, each in the order of the [list](#colors) | `40` through `47`, and `100` through `107` |
| A 256-color index  | <code>38;5;<i>N</i></code> | <code>48;5;<i>N</i></code> |
| An RGB string      | <code>38;2;<i>R</i>;<i>G</i>;<i>B</i></code>, in decimal | <code>48;2;<i>R</i>;<i>G</i>;<i>B</i></code> |

A span with no style is written as its text alone, and so is a newline, whatever
style `whitespace` has. So every line ends reset, and what is printed does not
change the style of what follows it. Spans are never merged.

```console
$ flan --eval 'import { debug } from core:dataFormats; debug.write(stdout, { a: [1, "x"] }, layout: @compact, palette: { int: { color: "xterm28" }, key: { color: "red" }, string: { background: "brightBlack", color: "#a6e22e" } })' | cat -v
{^[[31ma^[[0m:[^[[38;5;28m1^[[0m,^[[38;2;166;226;46;100m"x"^[[0m]}
```

## Layout

The text is laid out when the width is a number of columns, with a palette or
without one. A right margin and a border are a palette's, so text with no
palette has neither: it is wrapped, and that is all.

A line's columns are its [display
width](../../src/flan-system/skeletons/core/base/String.flan#display-width),
so a wide character takes two, and a grapheme cluster is one unit, which is
never split.

### The right margin

When the palette gives `rightMargin` a background, its own or that of `default`,
each line is padded with spaces from its last character through the width,
written as a span of that kind, so that the text has that background across the
whole line. Otherwise no padding is written at all, but inside a border.

### The border

When the palette names `border`, the text is surrounded by a one-space border at
the width, written as `border` spans in that kind's style, or as bare spaces
when it has none: a line of spaces across the width, then each line of the text
as one border space, the line, padding from its last character through the
second-to-last column, and one border space, then another line of spaces across
the width. The padding inside a border is written as `rightMargin` spans, styled
as that kind is or bare when it has no style. It is always written, since the
right border must land in the last column.

A border has to have a width to be drawn at, so a palette which names `border`
is an error where the width is unlimited.

```console
$ flan --eval 'import { debug } from core:dataFormats; debug.write(stdout, { a: 1 }, width: 50, palette: { border: { background: "white" }, key: { color: "red" } })' | cat -v
^[[47m                                                  ^[[0m
^[[47m ^[[0m{                                               ^[[47m ^[[0m
^[[47m ^[[0m  ^[[31ma^[[0m: 1                                          ^[[47m ^[[0m
^[[47m ^[[0m}                                               ^[[47m ^[[0m
^[[47m                                                  ^[[0m
```

### Wrapping

The text is wrapped here, rather than left to a terminal to wrap, so that a
continued line is marked as one, and the right margin and the border keep their
place. Each line is cut into pieces of at most the **content width**, which is
the width, or the width less two inside a border, and each piece is a line of
its own, padded and bordered like any other.

* **Where a cut falls.** Cuts fall at column boundaries, inside a token if need
  be. A span cut in two is written as two spans in the same style, so no escape
  sequence is ever split, and every line still ends reset. A whitespace span cut
  at the boundary is simply shortened. A two-column cluster which would straddle
  the cut moves whole to the next piece, so a piece may end one column short,
  which any padding then fills.
* **The mark.** Every piece that is continued on the next ends with a `\`,
  written as a `continuation` span. It takes one column, so such a piece holds
  at most one column less of text than the content width, while the last piece
  may fill it.
* **The indentation.** Each piece after the first begins with the cut line's own
  indentation, as many columns of spaces as the line's leading `indent` span
  (none for a compact line), written as an `indent` span. But if fewer than 20
  columns of the content width would remain after that indentation, the piece
  starts at the first column instead.

```console
$ flan
> const digits = "0123456789 0123456789 0123456789 0123456789 0123456789 01234567"
> dataFormats.debug.write(stdout, digits, width: 50)
"0123456789 0123456789 0123456789 0123456789 0123\
456789 01234567"
> dataFormats.debug.write(stdout, { :digits }, width: 50)
{
  digits: "0123456789 0123456789 0123456789 01234\
  56789 0123456789 01234567"
}
```

## The demo renderings

[`style-demo.fval`](./style-demo.fval) holds a value with every kind in it, for
trying a palette. Its renderings in the two [default
palettes](../../src/flan-system/core/tty.flan#the-default-palettes), as FVAL1
with its prefix, with a `default` background added, are made from it when the
site is built:

[`style-demo.fval`, in each default palette](./style-demo.fval)

A smaller companion, [`style-demo-debug.flan`](./style-demo-debug.flan), is a
Flan program whose value holds forms that FVAL1 cannot write: hashes and pickles
whose tags are outside the FVAL1 tag syntaxes. Its renderings are in
[`debug`](./debug.md) form:

[`style-demo-debug.flan`, in each default palette](./style-demo-debug.flan)

To see the two in a terminal, in the directory which has them:

```
flan --eval 'dataFormats.fval1.write(stdout, dataFormats.fval1.readToEnd(stdin), prefixed: true)' < style-demo.fval
flan --eval "$(cat style-demo-debug.flan)"
```

## References

* [ECMA-48](https://ecma-international.org/publications-and-standards/standards/ecma-48/)
  (5th edition, 1991; ISO/IEC 6429), section 8.3.117 (SGR): the SGR sequences
  styled text is made of, the attributes `1` and `2`, the reset `0`, and the
  eight normal colors, `30` through `37` and `40` through `47`.
* ISO/IEC 8613-6 ([ITU-T T.416](https://www.itu.int/rec/T-REC-T.416)), section
  13.1.8: the SGR parameters `38` and `48`, a direct color (`2`) or an indexed
  one (`5`), to which ECMA-48 reserves those two.
* xterm's [`ctlseqs`](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html):
  the bright colors, `90` through `97` and `100` through `107` (aixterm's
  controls); the 256 indexed colors; and the forms <code>38;5;<i>N</i></code>
  and <code>38;2;<i>R</i>;<i>G</i>;<i>B</i></code>, with `;` between the
  parameters and no color space identifier, which it supports as a variation on
  ISO/IEC 8613-6.
* [CSS Color Module Level 4](https://www.w3.org/TR/css-color-4/#hex-notation),
  section 5.2: the `#rgb` and `#rrggbb` forms palettes accept, three digits each
  doubled.
