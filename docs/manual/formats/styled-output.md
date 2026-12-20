Styled output
=============

## What is colored

The output is a sequence of spans, each of one kind:

* `punctuation`: A separator: a comma, a colon (that of a hash or quant value
  among them), or the `*` of a <code>hole &#42; <i>N</i></code> hole run; in
  FVJ1, a comma or a colon.
* `delimiter`: A bracket or brace (the brackets of a blob, hash, or quant value
  among them), or the parentheses around the payload of a pickle; in FVJ1, a
  bracket or brace.
* `key`: A record key, quoted or not; in FVJ1, an object key.
* `string`: A string, quotes included. Each line of a multi-line string is a
  span of its own, after its indentation.
* `int`: An `int`, including the count of a <code>hole &#42; <i>N</i></code>
  hole run and the value of a quant.
* `float`: A float, including the value of a quant; in FVJ1, a JSON number or a
  special-number state.
* `boolean`: `true` and `false`; in FVJ1, the same.
* `null`: `null` and `undefined`; in FVJ1, `null`.
* `keyword`: A keyword of FVAL: `void`; the `#` and base that begin a blob or
  hash value, `#0x` and `#base64`; and the `#quant` that begins a quant value.
  More will come.
* `type`: A pickle's `#` and tag, a hash algorithm tag, and a quant's unit;
  in FVJ1, a tag or escape key such as `"/Bytes@1"` or `"/hole"`, and a hash's
  `tag` state.
* `blob`: The hex of a blob, a hash's base64url; in FVJ1, a base64url state
  string.
* `symbol`: A symbol, `@` included; in FVJ1, a symbol's state.
* `whitespace`: Internal whitespace: the spaces inside forms and between tokens,
  and newlines, each newline a span of its own.
* `indent`: The leading whitespace of a line in indented output.
* `rightMargin`: The spaces from the last character of a line through the output
  width. No value has these: they are added when the palette gives this kind a
  background, and only then.
* `border`: The spaces of a one-space border around the whole rendering. No
  value has these: they are drawn when the palette names this kind, and only
  then.
* `prefix`: FVJ1's `fvj1:`, and FVAL's `fval1:` when a format writes it.
* `continuation`: The `\` which ends a piece of a wrapped line that goes on on
  the next. No value has these: they are written when output is wrapped, and
  only then.

The [`debug` form](./debug.md) is laid out as FVAL is, so its spans are
FVAL's: a tag FVAL1 cannot carry, quoted or not, is a `type` span like any other
tag.

## How a span is written

A span whose kind the palette styles is written as
one SGR sequence, then its text, then the reset sequence `ESC [ 0 m`. The SGR
sequence is `ESC [`, the parameters joined by `;`, and `m`; the parameters are
the attributes in a fixed order (`1` for bold, then `2` for dim), then the
foreground color, then the background color. A color is written in its own
form: a foreground which is an RGB value as
<code>38;2;<i>R</i>;<i>G</i>;<i>B</i></code> in decimal; one which is a
256-color index as <code>38;5;<i>N</i></code>; and one which is a standard color
as that color's code, `30` through `37` for the eight normal colors and `90`
through `97` for the bright ones. A background is the same with `48` for `38`,
and for a standard color with `40` through `47` and `100` through `107`. In
`fvi`'s results every color is of the form of the depth in force (RGB values at
`rgb`, indices at `xterm256`, standard colors at `ansi16`), since `fvi`
[resolves](../runtime/tty.md#colors) its palette for that depth. A span the palette leaves
unstyled is written as its text alone, and so is a newline, whatever style the
palette gives `whitespace`: a newline is always a `whitespace` span of its own,
so every line of output ends reset. Spans are never merged.

## Style records

A style record has any of four properties: `bold` and `dim` (booleans),
`color` (the foreground), and `background`. A kind's effective style is
resolved property by property: each property comes from the kind's own
entry when that entry gives it, else from the `default` entry, else is
unset; a span whose every property is unset is written bare. So the key
`default` supplies whatever the named kinds do not say for themselves, and
`{ default: { background: "white" }, string: { color: "green" } }` writes
strings green on white. An empty style record, `{}`, gives nothing of its
own, so a kind with one takes everything from `default`; in both palettes
above `default` is itself empty, which means the terminal's own colors for
`punctuation`, `delimiter`, `whitespace`, `indent`, and `rightMargin`, and so
does a record with no `default` at all. `border` is the one kind `default`
never stands in for: a border is drawn only when the palette names `border`
itself, though its properties then resolve through `default` like any
other kind's.

## Layout

The layout rules below apply at an output width which is a number of
columns, to results which are colored and to results which are not. The
right margin and the border come from the palette, so results which are not
colored have neither: they are wrapped, and that is all.

### The right margin

When the results are colored, the palette gives `rightMargin` a background,
and the output width is a number of columns, each line of output is padded
with spaces from its last
character through the output width, written as a span of that kind, so that
the rendering has that background across the whole line. Otherwise no padding
is written at all. A line's columns are its
display width as this implementation measures it: one
column for most characters, two for East Asian wide and fullwidth characters
and for emoji presentation, and none for combining marks and other
non-spacing characters, a grapheme cluster (a base character with its marks,
a flag, an emoji sequence) counting as one unit that is never split. The
measure follows Unicode's East Asian Width and emoji data; terminals vary,
so a cell can still be drawn differently from what the padding assumes.

### The border

When the results are colored and the palette names `border` (an entry of its
own, after any override; a `default` entry alone does not count), the
rendering is
surrounded by a one-space border at the output width, written as `border`
spans in that kind's effective style, or as bare spaces when that style is
empty: a line of spaces across the width, then each line of the rendering
as one border space, the line, padding from its last character through the
second-to-last column, and one border space, then another line of spaces
across the width. The padding inside a border is written as `rightMargin`
spans, styled by that kind's effective style or bare when it is empty; it is
always written, since the right border must land in the last column.
Without `border` in the palette, nothing of this happens.

### Wrapping

Whenever the output width is a number of columns, the results are wrapped at
it, with or without color, rather than left to the terminal to wrap, so that
a continued line is marked as one, and the right margin and the border keep
their place: each line of the rendering is cut into pieces of at most the
content width (the output width, or the width less two inside a border),
and each piece is a line of its own, padded and bordered like any other.
Cuts fall at column boundaries, inside a token if need be; a span cut in two
is written as two spans in the same style, so no escape sequence is ever
split and every line still ends reset, and a whitespace span cut at the
boundary is simply shortened. Every piece that is continued on the next ends
with a `\`, written as a `continuation` span (so the palette styles it
when there is color); it
takes one column, so such a piece holds at most one column less of text than
the content width, while the last piece may fill the width. Each
continuation piece begins with the cut line's own indentation, as many
columns of spaces as the line's leading `indent` span (none for a compact
line), written as an `indent` span; but if fewer than 20 columns of the
content width would remain after that indentation, the piece starts at the
first column instead. The right margin and the border then apply to each
piece as to any line. Columns are display width, as for the right margin,
and a cut never splits a grapheme cluster: a two-column cluster which would
straddle the cut moves whole to the next piece, so a piece may end one
column short, which padding then fills.

```console
$ fvi --write-format=compact --tty='{ width: 50 }' \
    <<<'"0123456789 0123456789 0123456789 0123456789 0123456789 01234567"'
"0123456789 0123456789 0123456789 0123456789 0123\
456789 01234567"
```

