Manual: `fvi` CLI tool
======================

`fvi` ("Fabric Value Inspector") is a command-line tool for reading, rewriting,
and inspecting `FabricValue` data. It is notionally like `jq` but for
`FabricValue`, though the expression syntax is its own and is (as of this
writing) intentionally minimal.

In a single run, `fvi`:

1. Reads one or more values, from stdin or from the command line.
2. Optionally evaluates an [accessor expression](./language/accessors.md)
   against each value.
3. Writes each result to stdout in one of the defined
   [output forms](./language/README.md#output-forms).

The syntax of values and expressions is covered by the [language
manual](./language); this page covers how the tool is driven from a shell.

## Synopsis

```
fvi [<option> ...] [--] [<expressions>]
fvi --help
fvi --version
```

* `--read-format=favl`: Read values written in FAVL, the value literal syntax.
  The default.
* `--read-format=fvj1`: Read values in the FVJ1 encoding.
* `--write-format=simple-indented`: Write in simple indented form. The default.
* `--write-format=compact`: Write in compact single-line form.
* `--write-format=compact:prefixed`, `--write-format=simple-indented:prefixed`:
  The same two forms, each value preceded by the FAVL format prefix `favl1:`
  (and, in simple indented form, a space).
* `--write-format=fvj1`: Write in the FVJ1 encoding.
* `--read=value-stream`: Read a series of values. The default.
* `--read=one-value`: Read exactly one value from stdin.
* `--read=one-literal-string`: Read the whole input as one string value.
* `--read-from=<path>`: Read from this file instead of stdin. `-` means stdin.
  May be repeated, but only in value-stream mode.
* `--value=<value>`: Take a value from the command line instead of reading any
  input. May be repeated.
* `--default-hash=<name>`: The hash algorithm `.hash` uses. Only `fid1` is
  defined, and it is the default.
* `--tty-color=<mode>`: Whether to color output: `off`, `on`, or `auto` (the
  default), optionally with a depth as in `on:rgb`. See [Color](#color).
* `--tty-color-mode=<mode>`: Which default palette to color with: `light`,
  `dark`, or `auto` (the default: ask the terminal). See [Color](#color).
* `--tty-color-palette=<record>`: Override the colors, kind by kind, with a
  record in FAVL, either one palette or one per color mode as
  `{ light: ..., dark: ... }`. See [Color](#color).
* `--tty-width=<columns>`: The output width, for a palette which colors the
  right margin. Default: the terminal's width when stdout is a terminal, else
  80. See [Color](#color).
* `--`: End of options; what follows is the expression even if it starts with
  `-`.
* `--help`: Print a usage summary and exit.
* `--version`: Print the version and exit.

`--value` is mutually exclusive with `--read` and `--read-from`. `--read-from`
may be repeated only in value-stream mode (whether explicit or implied).

The single optional non-option argument is an expression list (one or more
expressions separated by `;`) to evaluate against each value. Passing no
expression is the same as passing `value`.

## Input

### Reading a series of values (the default)

By default, `fvi` reads stdin as a series of values (`--read=value-stream`).
Values in the series need no delimiting between them beyond whatever is
required for the syntax to be unambiguous: two adjacent numbers need whitespace
between them, but `[1][2]` is two values. Whitespace and comments between
values are allowed and ignored, just as they are within a value.

Input bytes, from stdin or a file, are decoded as UTF-8 (see [Text
encoding](./language/README.md#text-encoding)); an invalid byte sequence is a
syntax error, located where it occurs.

Zero values is fine: there is no output, and the run succeeds.

The series is read from stdin unless one or more `--read-from=<path>` options
are given; see below.

Input is read incrementally, and each value is processed, and its result
written, as soon as it has been read: a value in a stream is written before
the rest of the input arrives, and an input of any length is read in bounded
memory. Processing stops at the first value that cannot be parsed or (if an
expression is given) evaluated, with an error after any output already
produced for the values before it.

```
$ fvi <<<$'true\nfalse'
true
false

$ fvi --write-format=compact <<<$'[10, 20]\n[30]'
[10,20]
[30]

$ fvi <<<'[1][2]'
[
  1
]
[
  2
]

$ fvi <<<''
$ echo $?
0
```

### Reading from files

`--read-from=<path>` names a file to read from instead of stdin. A `<path>` of
`-` means stdin.

In value-stream mode, the option may be repeated. The files are read in the
order given, each as its own series of values (a value cannot straddle the
boundary between two files), and `-` can be mixed freely with file names.

```
$ fvi --read-from=first.txt --read-from=second.txt
...

$ fvi --write-format=compact --read-from=header.txt --read-from=- < body.txt
...
```

Combining `--read-from` with `--value` is an error. A file that cannot be
opened is an error at the point it is reached, after any output already
produced for earlier files, reported as `fvi: <path>: Cannot open file.`

### Reading exactly one value

`--read=one-value` indicates that the input is expected to be exactly one
value. Zero values and more than one value are both errors. The input is stdin
by default, or the one file named by `--read-from=<path>`; in this mode the
option may not be repeated.

```
$ fvi --read=one-value --read-from=config.txt 'value["port"]'
8080
```

```
$ fvi --read=one-value <<<'@florp'
@florp
```

This is the mode to use when a caller needs to be sure it is looking at a
single value, for instance when `fvi` is used as a validator or inside a test
harness.

### Reading the input as one string

`--read=one-literal-string` reads its one source (stdin by default, or the one
file named by `--read-from=<path>`; the source rules are those of
`--read=one-value`) not as values but as text: the whole input, decoded as
UTF-8 under the usual rules, becomes the content of a single `string` value,
which is then the one value to process. `--read-format` does not apply to this
mode. This is how arbitrary text, such as the output of another program, is
turned into a string in FAVL:

```
$ printf 'hello\nworld' | fvi --read=one-literal-string
"hello\nworld"

$ fvi --tty-color=on:ansi16 --write-format=compact <<<'[1]' | fvi --read=one-literal-string
"[\e[31m1\e[0m]\n"
```

### Values from the command line

Instead of reading stdin, values can be given with `--value=<value>`. The option
may be specified more than once, and the values are fed to the system in the
order given. stdin is not read.

```
$ fvi --value='123'
123

$ fvi --value='"blorp"' --value='"bloop"'
"blorp"
"bloop"
```

`--value` cannot be combined with `--read` or `--read-from`.

### Reading FVJ1

`--read-format=fvj1` reads the input as the [FVJ1 encoding](./language/fvj1.md)
instead of FAVL, in either read mode. In value-stream mode the
input is a series of `fvj1:` texts, with JSON whitespace allowed between them.

```
$ fvi --read-format=fvj1 <<<'fvj1:{"/Donut@2":{"coated":true,"filled":false}}'
(:
  Donut@2: {
    coated: true,
    filled: false
  }
:)

$ fvi --read-format=fvj1 --write-format=compact <<<'fvj1:[1,{"/hole":2},{"/BigInt@1":"AQ"}]'
[1.,void*2,1]
```

A syntax error in FVJ1 input is reported the same way as any other, with its
line and column.

## Expressions

A single (non-option) command-line argument is an expression list, one or more
accessor expressions separated by `;` (a single `;` is allowed at the end), to
evaluate against each value that was read. Within an expression, `value`
denotes the value that was read. Passing no argument is the same as just
passing `value`, which is why the examples above simply echo their input back
in canonical form.

For each value read, every expression of the list is evaluated in order and
each result is written, so the output is grouped by value:

```
$ fvi 'value.type; value.length' <<<'[1, 2] "abc"'
"array"
2
"string"
3
```

An argument of `--` marks the end of options: whatever follows it is taken as
the expression, even if it begins with `-`. (No expression currently needs
this, since every expression begins with `value`, but it behaves as a shell
user would expect.)

The expression syntax is described in the [accessors](./language/accessors.md)
page of the language manual, and each [datatype](./language/datatypes) page
lists the accessors that apply to that type. A step may also be a method call
such as `value.hashUsing("fid1")`, with its arguments written as values.

```
$ fvi 'value' <<<'"stuff"'
"stuff"

$ fvi 'value[2]' <<<'["a", "b", "c", "d"]'
"c"

$ fvi 'value.length' <<<'["a", "b", "c", "d"]'
4

$ fvi 'value["x"]' <<<'{ x: 10.2, y: 56.7 }'
10.2

$ fvi 'value[1]["x"][2]' <<<'[null, { x: [0, 10, 20] }]'
20

$ fvi 'value.tag' <<<'(: Donut@2: { filled: false, coated: true } :)'
"Donut@2"

$ fvi 'value.payload["filled"]' <<<'(: Donut@2: { filled: false, coated: true } :)'
false

$ fvi 'value.type' <<<'(: Donut@2: { filled: false, coated: true } :)'
"instance"
```

An expression that fails on a value (a missing key, an index out of range, a
getter the value doesn't support) is an error for that value, and processing
stops there: with a list, the results of the expressions before it in the list
are written, and nothing after. An expression list that does not parse, in any
of its expressions, is a usage error, found before any input is read.

### Hashing

The `.hash` accessor uses the default hash algorithm, `fid1` unless
`--default-hash=<name>` names another; see the
[hashing](./language/hashing.md) page. The option exists so that a future
algorithm can be chosen. Today the only name accepted is `fid1`, and any
other is a usage error. `.hashUsing("fid1")` names its algorithm outright.

```
$ fvi 'value.hash' <<<'"hello"'
(# fid1: 2IxvmWPweRKKD2eL2THcYIqbomz9-khrbwtPSIf7aDg #)

$ fvi --default-hash=fid1 'value.hash' <<<'"hello"'
(# fid1: 2IxvmWPweRKKD2eL2THcYIqbomz9-khrbwtPSIf7aDg #)

$ fvi 'value.hashUsing("fid1")' <<<'"hello"'
(# fid1: 2IxvmWPweRKKD2eL2THcYIqbomz9-khrbwtPSIf7aDg #)
```

```
$ fvi 'value[0]' <<<$'[1]\n[2]\n[]\n[4]'
1
2
<error>
```

## Output

Each result is written to stdout in the selected output form, followed by a
newline. The output is canonical: it does not depend on how the input was
spelled, so `fvi` with no expression works as a pretty-printer or a normalizer.

### Simple indented form (the default)

Also selectable with `--write-format=simple-indented`. Unstructured values
take one line; structured values are spread across lines with two-space
indentation.

```
$ fvi <<<'undefined'
undefined

$ fvi <<<'(#0x 1234 5678#)'
(# 0x 12345678 #)

$ fvi <<<$'
  (# goodHash7: AAECAwQFBgcI #)
  (# "abc def": 0x 000102030405060708 #)'
(# goodHash7: AAECAwQFBgcI #)
(# "abc def": AAECAwQFBgcI #)

$ fvi <<<'["x", "y"]'
[
  "x",
  "y"
]

$ fvi <<<'{ a: 914, b: 226 }'
{
  a: 914,
  b: 226
}

$ fvi <<<'(: Donut@2: { filled: false, coated: true } :)'
(:
  Donut@2: {
    coated: true,
    filled: false
  }
:)
```

### Compact single-line form

`--write-format=compact` selects compact single-line form: one line per
result, with no spaces other than those inside quoted strings.

```
$ fvi --write-format=compact <<<$'[10, 20]\n[30]'
[10,20]
[30]

$ fvi --write-format=compact <<<'{ "a": [1, 2], "b": undefined }'
{a:[1,2],b:undefined}

$ fvi --write-format=compact <<<'(: Zoop: @boop :)'
(:Zoop:@boop:)

$ fvi --write-format=compact:prefixed <<<'favl1: [1, 2]'
favl1:[1,2]
```

Compact form is the right choice when the output is going to be consumed by
another program line by line, or compared textually.

### FVJ1

`--write-format=fvj1` writes each result in the [FVJ1
encoding](./language/fvj1.md), one text per line. This is the canonical FVJ1
form: `fvj1:` and compact JSON with keys in code point order.

```
$ fvi --write-format=fvj1 <<<'(: Donut@2: { filled: false, coated: true } :)'
fvj1:{"/Donut@2":{"coated":true,"filled":false}}

$ fvi --write-format=fvj1 <<<'[1, 2., (# 0x 01 #), undefined]'
fvj1:[{"/BigInt@1":"AQ"},2,{"/Bytes@1":"AQ"},{"/Undefined@1":null}]
```

An instance whose tag FVJ1 cannot carry is a runtime error, reported like an
access error and stopping the run.

### Color

Output to stdout, in any write format, may be colored with ANSI escape
sequences. The options about the terminal as a device share the prefix
`--tty-`: `--tty-color`, `--tty-color-mode`, `--tty-color-palette`, and
`--tty-width`. `--tty-color=<mode>` says when to color, and at what depth:

| `<mode>`         | Meaning                                                   |
|------------------|-----------------------------------------------------------|
| `off`            | Never.                                                    |
| `on`             | Always, even when stdout is not a terminal.               |
| `auto`           | When stdout is a terminal, `TERM` is not `dumb`, and      |
|                  | `NO_COLOR` is unset or empty. The default.                |
| `on:<depth>`     | As `on`, at the given depth.                              |
| `auto:<depth>`   | As `auto`, at the given depth.                            |

A depth is `ansi16` (the sixteen standard colors), `xterm256` (the 256-color
palette xterm defined), or `rgb` (24-bit color). When the mode gives none, the
depth is detected: `rgb` when `COLORTERM` is `truecolor` or `24bit`, `xterm256`
when `TERM` contains `256color`, and `ansi16` otherwise. No other environment
variable is consulted, and nothing in the environment defines the colors
themselves. Diagnostics on stderr are never colored. A malformed `<mode>` is a
usage error.

```
$ fvi --tty-color=on:ansi16 --write-format=compact <<<'{ a: [1, "x", true] }' | cat -v
{^[[1;34ma^[[0m:[^[[31m1^[[0m,^[[32m"x"^[[0m,^[[31mtrue^[[0m]}
```

**What is colored.** The output is a sequence of spans, each of one kind:

| Kind          | Text                                                         |
|---------------|--------------------------------------------------------------|
| `punctuation` | A separator: a comma, a colon, or the `*` of a `void * <N>`  |
|               | hole run; in FVJ1, a comma or a colon.                       |
| `delimiter`   | A bracket or brace, or a delimiter of the primitive,         |
|               | instance, or hash forms (`(=`, `=)`, `(:`, `:)`, `(#`, `#)`);|
|               | in FVJ1, a bracket or brace.                                 |
| `key`         | A record key, quoted or not; in FVJ1, an object key.         |
| `string`      | A string, quotes included.                                   |
| `integer`     | An integer, including the count of a `void * <N>` hole run.  |
| `float`       | A float; in FVJ1, a JSON number or a special-number state.   |
| `boolean`     | `true` and `false`; in FVJ1, the same.                       |
| `null`        | `null` and `undefined`; in FVJ1, `null`.                     |
| `keyword`     | A keyword of FAVL: `void`, and the base markers              |
|               | `0x` and `base64`. More will come.                           |
| `type`        | A primitive form's type name, an instance tag, and a hash    |
|               | algorithm tag; in FVJ1, a tag or escape key such as          |
|               | `"/Bytes@1"` or `"/hole"`, and a hash's `tag` state.         |
| `bytes`       | The hex of a bytes value, a hash's base64url; in FVJ1, a     |
|               | base64url state string.                                      |
| `symbol`      | A symbol, `@` included; in FVJ1, a symbol's state.           |
| `whitespace`  | Internal whitespace: the spaces inside forms and between     |
|               | tokens, and newlines, each newline a span of its own.        |
| `indent`      | The leading whitespace of a line in indented output.         |
| `rightMargin` | The spaces from the last character of a line through the     |
|               | output width. No value has these: they are added when the    |
|               | palette gives this kind a background, and only then.         |
| `border`      | The spaces of a one-space border around the whole rendering. |
|               | No value has these: they are drawn when the palette names    |
|               | this kind, and only then.                                    |
| `prefix`      | FVJ1's `fvj1:`, and FAVL's `favl1:` when a format writes it. |
| `continuation`| The `\\` which ends a piece of a wrapped line that goes on   |
|               | on the next. No value has these: they are written when       |
|               | output is wrapped, and only then.                            |

The manual's own `style-demo.favl`, beside this page, holds a value
with every kind in it, for trying a palette: `fvi --read-from=<that file>`.
These are its renderings in the two default palettes, made from that file by
`scripts/dev-render-docs` in `simple-indented:prefixed` form, with a `default`
background added:

| <img src="images/style-demo-light.png" width="100%" alt="The default light palette"> | <img src="images/style-demo-dark.png" width="100%" alt="The default dark palette"> |
|:--:|:--:|
| The default light palette. | The default dark palette. |

**How a span is written.** A span whose kind the palette styles is written as
one SGR sequence, then its text, then the reset sequence `ESC [ 0 m`. The SGR
sequence is `ESC [`, the parameters joined by `;`, and `m`; the parameters are
the attributes in a fixed order (`1` for bold, then `2` for dim), then the
foreground color, then the background color. A foreground is, at depth `rgb`,
`38;2;<R>;<G>;<B>` in decimal; at `xterm256`, `38;5;<N>`; at `ansi16`, the
color's code, `30` through `37` for the eight normal colors and `90` through
`97` for the bright ones. A background is the same with `48` for `38`, and at
`ansi16` with `40` through `47` and `100` through `107`. A span the palette
leaves unstyled is written as its text alone, and so is a newline, whatever the
palette says: a newline is always a `whitespace` span of its own, so every line
of output ends reset. Spans are never merged.

**The right margin.** When the palette gives `rightMargin` a background, each
line of output is padded with spaces from its last character through the
output width, written as a span of that kind, so that the rendering has that
background across the whole line. Otherwise no padding is written at all.
The width is `--tty-width`,
else the terminal's column count when stdout is a terminal, else 80. A
line's columns are its display width as this implementation measures it: one
column for most characters, two for East Asian wide and fullwidth characters
and for emoji presentation, and none for combining marks and other
non-spacing characters, a grapheme cluster (a base character with its marks,
a flag, an emoji sequence) counting as one unit that is never split. The
measure follows Unicode's East Asian Width and emoji data; terminals vary,
so a cell can still be drawn differently from what the padding assumes.

**The border.** When the palette names `border` (an entry of its own, after
any override; a `default` entry alone does not count), the rendering is
surrounded by a one-space border at the output width, written as `border`
spans in that kind's effective style, or as bare spaces when that style is
empty: a line of spaces across the width, then each line of the rendering
as one border space, the line, padding from its last character through the
second-to-last column, and one border space, then another line of spaces
across the width. The padding inside a border is written as `rightMargin`
spans, styled by that kind's effective style or bare when it is empty; it is
always written, since the right border must land in the last column.
Without `border` in the palette, nothing of this happens.

**Wrapping.** Whenever output is colored, `fvi` wraps it itself rather than
leaving that to the terminal, so that the right margin and the border keep
their place: each line of the rendering is cut into pieces of at most the
content width (the output width, or the width less two inside a border),
and each piece is a line of its own, padded and bordered like any other.
Cuts fall at column boundaries, inside a token if need be; a span cut in two
is written as two spans in the same style, so no escape sequence is ever
split and every line still ends reset, and a whitespace span cut at the
boundary is simply shortened. Every piece that is continued on the next ends
with a `\\`, written as a `continuation` span (so the palette styles it); it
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
column short, which padding then fills. Plain (uncolored) output is never
wrapped.

**The color mode and the default palettes.** There are two default
palettes, one for each color mode: `light`, for a light terminal background,
and `dark`, for a dark one. `--tty-color-mode=<mode>` picks one; `auto`, the
default, detects it: when stdout is a terminal, `fvi` asks the controlling
terminal (`/dev/tty`) for its background color with the xterm query `ESC ]
11 ; ? BEL` and waits up to 100 milliseconds for the reply, `ESC ] 11 ;
rgb:<R>/<G>/<B>` terminated by `BEL` or by `ESC \`, each component one to
four hex digits of which the first two (a single digit doubled) are its
8-bit value; the mode is `light` when the color's luma, `0.299 R + 0.587 G +
0.114 B`, is at least 128, and `dark` otherwise. With no reply, or when
stdout is not a terminal, the mode is `light`. The exchange is silent: the
terminal is put in raw mode for it and restored after, and no failure is
reported. A `<mode>` other than those three is a usage error.

These records, in FAVL, are the two palettes; `--tty-color-palette`
reads the same form. The `light` palette:

```
{
  default:      {},
  key:          { bold: true, color: "blue" },
  string:       { color: "green" },
  integer:      { color: "red" },
  float:        { color: "red" },
  boolean:      { color: "red" },
  null:         { color: "red" },
  keyword:      { bold: true, dim: true },
  type:         { bold: true, color: "blue" },
  bytes:        { color: "magenta" },
  symbol:       { color: "green" },
  prefix:       { bold: true, dim: true },
  continuation: { dim: true, color: "yellow" }
}
```

The `dark` palette:

```
{
  default:      {},
  key:          { bold: true, color: "brightBlue" },
  string:       { color: "green" },
  integer:      { color: "brightRed" },
  float:        { color: "brightRed" },
  boolean:      { color: "brightRed" },
  null:         { color: "brightRed" },
  keyword:      { bold: true, dim: true },
  type:         { bold: true, color: "brightBlue" },
  bytes:        { color: "magenta" },
  symbol:       { color: "green" },
  prefix:       { bold: true, dim: true },
  continuation: { dim: true, color: "yellow" }
}
```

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

**`--tty-color-palette=<record>`** overrides the default palettes. The
record is either a palette record, which overrides the palette of whichever
mode is in effect, or a per-mode record, `{ light: <palette>, dark:
<palette> }`, which overrides each mode's palette with the one under its key
and leaves a mode with no key unchanged; a non-empty record whose keys are
all among `light` and `dark` is a per-mode record, any other record is a
palette, and a record mixing a mode key with other keys is an error. A
palette record overrides kind by kind and property by property: each key is
a kind or `default`, each member a style record, and for each entry given,
each property it gives replaces the palette entry's, each it leaves out is
kept, and each it gives as `null` is removed (so that resolution falls
through to `default`, or leaves it unset). A kind not mentioned keeps the
palette's entry. So `{ string: { background: "white" } }` keeps strings green
and adds the background, and `{ key: { color: null } }` leaves keys bold in
the terminal's own color. A `color` or `background` is one of:

* A string naming a standard color: `black`, `red`, `green`, `yellow`, `blue`,
  `magenta`, `cyan`, or `white`, or the bright one of those, named with
  `bright` in front and the color capitalized, such as `brightGreen`.
* An integer `0` through `255`: a 256-color index.
* A CSS-style RGB string: `#` and exactly six or exactly three hex digits, in
  either case, such as `"#a6e22e"` or `"#fff"`; three digits stand for six
  with each doubled, so `"#fff"` is `"#ffffff"`.
* A record giving the color per depth, with any of the keys `ansi16` (a name),
  `xterm256` (an index), and `rgb` (an RGB string).

At a depth the color gives outright, that is the color written. A depth it does
not give is derived from the most precise one it does (`rgb`, else `xterm256`,
else `ansi16`): upward, a name or an index is its xterm value, the sixteen names
being indices `0` through `15` and the rest the 6x6x6 cube (levels 0, 95, 135,
175, 215, 255) and the grayscale ramp (8 through 238 in steps of 10); downward,
an RGB value goes to the nearest of the 240 cube and ramp colors for `xterm256`,
and anything goes to the nearest of the sixteen xterm values for `ansi16`,
nearest meaning the least Euclidean distance in RGB, with the lowest index
winning a tie. Derivation downward is lossy, and at `ansi16` coarse: two light
grays such as `#eee` and `#ccc` both become `white` there, though they are
distinct at `xterm256` and `rgb`. The sixteen standard colors, with their xterm
values, are:

```
black    0 000000   brightBlack    8 7f7f7f
red      1 cd0000   brightRed      9 ff0000
green    2 00cd00   brightGreen   10 00ff00
yellow   3 cdcd00   brightYellow  11 ffff00
blue     4 0000ee   brightBlue    12 5c5cff
magenta  5 cd00cd   brightMagenta 13 ff00ff
cyan     6 00cdcd   brightCyan    14 00ffff
white    7 e5e5e5   brightWhite   15 ffffff
```

A `<record>` that does not parse, is not a record, names an unknown kind or
style key, or gives a malformed color is a usage error.

```
$ fvi --tty-color=on:ansi16 --write-format=compact <<<'{ a: "x" }' \
    --tty-color-palette='{ string: { color: "red" }, key: { bold: null, color: null } }' | cat -v
{a:^[[31m"x"^[[0m}
```

## Help and version

`--help` prints a usage summary and `--version` prints the tool's version, each
to stdout. Either one does nothing else: no input is read, no expression is
evaluated, and the exit status is zero.

```
$ fvi --version
fvi <version>
```

## Errors and exit status

`fvi` reports every error on stderr, and its exit status says what kind it
was:

| Status | Meaning                                                           |
|--------|-------------------------------------------------------------------|
| `0`    | Success: every value was read and every result written.           |
| `1`    | A value error: something about the input, or about evaluating the |
|        | expression against a value.                                       |
| `2`    | A usage error: something about the command line.                  |

A value error (status `1`) is any of:

* A `--read-from` file cannot be opened or read, or an input is not valid
  UTF-8.
* A value cannot be parsed. In the default series mode, this includes anything
  left over on stdin that is not a value.
* `--read=one-value` was given and the input held zero values or more than
  one.
* The expression cannot be evaluated against a value.

A usage error (status `2`) is any of:

* An option is unrecognized, malformed, or combined with an incompatible
  option (such as `--read` with `--value`, or a repeated `--read-from` with
  `--read=one-value`), `--default-hash` names an unknown algorithm,
  `--write-format` names no format (`fvj1:prefixed`, say, since FVJ1 always
  carries its prefix), or `--tty-color`, `--tty-color-mode`,
  `--tty-color-palette`, or `--tty-width` has a malformed value.
* More than one non-option argument is given.
* The expression cannot be parsed. The expression is part of the command
  line, so a malformed one is a usage error even though the message is a
  language-level syntax error.

In every case, any output already produced for earlier values stays produced;
`fvi` does not buffer results in order to withhold them on a later error. A
usage error is reported before any input is read, so it produces no output,
and is reported as two lines on stderr:

```
fvi: <message>
Try `fvi --help`.
```

A file that cannot be opened is reported as `fvi: <path>: Cannot open file.`

A language-level error in the input (a value that does not parse, or an
expression that cannot be evaluated) is reported as one line on stderr:

```
fvi: <source>:<line>:<column>: <message>     (a syntax error)
fvi: <source>: In step `<step>`: <message>   (a runtime error)
```

`<source>` names the input: `stdin`, the path given to `--read-from`, or
`--value #<N>` for the N-th `--value` option. The rest is the error's message,
which the language manual's [errors page](./language/errors.md) specifies
exactly, so every implementation of `fvi` reports the same text. An expression
that does not parse is reported as a usage error, `fvi: Invalid expression:
<line>:<column>: <message>`, with the same `<message>` the errors page
specifies.

## Typical shell usage

Pretty-print a value held in a file, or normalize it to a canonical spelling:

```
$ fvi < some-value.txt
$ fvi --write-format=compact < some-value.txt > some-value.compact.txt
```

Pull one field out of a value:

```
$ fvi 'value["config"]["port"]' < service.txt
8080
```

Validate that a file holds exactly one well-formed value, caring only about
the exit status:

```
$ if fvi --read=one-value < candidate.txt > /dev/null; then
    echo valid
  fi
```

Check a value written inline, without a here-string:

```
$ fvi --value='{ a: 1, b: [2, 3] }' 'value["b"].length'
2
```

## Implementations

`fvi` is delivered by every implementation tree in this project, and all of
them are required to behave identically; the conformance suite (see
`conformance/README.md`) checks each of them against the same cases.

* `src/fabrival-js`: pure JavaScript, run with Node.
* `src/fabrival-rust`: a native Rust binary, and a WASM build (`fvi.wasm`,
  targeting `wasip2`) runnable via `wasmtime`.
* `src/fabrival-js-wasm`: JavaScript bindings to the Rust WASM library, run with
  Node.

See the `README.md` in each of those directories, and
`docs/development/building.md` for how to build them.

## References

* ECMA-48 (ISO/IEC 6429): the SGR sequences colored output is made of.
* ISO/IEC 8613-6 (ITU-T T.416): the `38;2`/`48;2` direct-color and `38;5`/`48;5`
  indexed-color parameters.
* xterm's `ctlseqs` document: the 256-color extension (depth `xterm256`) and OSC
  11, the background-color query of `--tty-color-mode=auto`.
* [no-color.org](https://no-color.org/): the `NO_COLOR` convention.
* CSS Color: the `#rgb` and `#rrggbb` spellings palettes accept.
* ITU-R BT.601: the luma coefficients that judge a background light or dark.
* Unicode [UAX #11](https://www.unicode.org/reports/tr11/) (East Asian Width),
  [UTS #51](https://www.unicode.org/reports/tr51/) (Unicode Emoji), and
  [UAX #29](https://www.unicode.org/reports/tr29/) (grapheme clusters), through
  [`string-width`](https://github.com/sindresorhus/string-width) (MIT) and
  `Intl.Segmenter`: the display width that padding, the border, and wrapping
  count by.
* Node's [single-executable
  applications](https://nodejs.org/api/single-executable-applications.html): the
  standalone binary.
* [`labs`](https://github.com/commonfabric/labs): the FVJ1 format
  (`--read-format=fvj1`, `--write-format=fvj1`) and the `fid1` hash algorithm,
  through the language manual's pages on them.
