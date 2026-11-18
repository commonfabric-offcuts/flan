Types: `string`
===============

## Overview and semantics

A `string` is a sequence of zero or more Unicode code points. Any code point is
allowed, _including unpaired surrogates_, so every JavaScript string is
representable. It corresponds to the JavaScript `string` of the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model.

Strings are measured and indexed by code point, not by UTF-8 byte or UTF-16
code unit.

## FVAL1 syntax

```
string        ::= singleLine | multiLine

singleLine    ::= '"' stringChar* '"'
stringChar    ::= plainChar | escape | continuation
plainChar     ::= (any character but '"', "\", and an ASCII control
                  character; a tab or a line break is allowed)
escape        ::= "\" ("\" | '"' | "n" | "t" | "r" | "e")
                | "\u{" hexDigit+ "}"           (a code point through 10ffff)
continuation  ::= "\" (a line break)

multiLine     ::= quotes (a line break) contentLine* indentation quotes
                                                (both runs the same length)
quotes        ::= '"' '"' '"' '"'*
contentLine   ::= indentation lineChar* "\"? (a line break)
indentation   ::= (" " | (a tab))*
lineChar      ::= '"' | escape
                | (a plainChar other than a line break)
```

A string is a token, in one of two forms. A **single-line string** begins and
ends with one `"`. A **multi-line string** begins and ends with a run of three
or more. Single-quote delimiters are not accepted. `hexDigit` is a hex digit
of either case.

### Single-line strings

Everything between the quotes is content (whitespace included). Each
`stringChar` is one of:

* Any character other than `"`, `\`, and an ASCII control character, which
  stands for itself. This allows arbitrary Unicode content to be written
  directly. The ASCII control characters are `U+0000` through `U+001F` and
  `U+007F` (DEL); of these, only tab and the line-break characters may
  appear raw, and every other one must be written as an escape (below). A
  raw one is a syntax error. A raw [line
  break](../formats/fval1/README.md#tokens-whitespace-and-comments) (`\n`,
  `\r`, or the pair `\r\n`) stands for one newline (`U+000A`), whichever way
  it is written, so a string's content does not depend on the line-ending
  convention of the text it came from.
* One of the backslash escapes `\\` (backslash), `\"` (double quote), `\n`
  (newline), `\t` (tab), `\r` (carriage return), and `\e` (escape,
  `U+001B`).
* The arbitrary Unicode value escape `\u{xxxx}`, where `xxxx` is one or more
  hex digits (either case) for any Unicode code point from `0` through
  `10ffff`, _including unpaired surrogates_ such as `\u{d800}`. The braces are
  required; the JavaScript forms `A` and `\x41` are syntax errors, as is
  an empty `\u{}`.
* An unpaired surrogate can be written _only_ as a `\u{...}` escape: text is
  carried as UTF-8 (see [text
  encoding](../formats/fval1/README.md#text-encoding)), which cannot hold
  one. On output, an unpaired surrogate is always written as that escape.
* `\` followed by a line break, which is ignored entirely (neither the
  backslash nor the line break is part of the string). This allows a long
  string to be continued across lines.

Any other character after a backslash (e.g. `\q`) is a syntax error.

Examples:

```
""
"I am stringy!"
"quote\"inside and back\\slash"
"tab\there, newline\nthere"
"é and 🎉 written directly"
"\u{e9} and \u{1f389} written as escapes"
"a\u{0}b\u{dfff}c"
"one long line, \
continued"
```

### Multi-line strings

A multi-line string opens with a run of three or more quotes, which ends its
line: anything between the run and the line break, whitespace included, is a
syntax error. The lines after that are its **content lines**, up to the first
line whose first characters, after any spaces and tabs, are a run of quotes
of the same length as the opening run. That run closes the string, and what
follows it on its line is read as it is after any other token.

```
"""
The first line.
The second, with "quotes" in it.
"""
```

That is the string `"The first line.\nThe second, with \"quotes\" in it.\n"`.

* **Lines.** Each content line stands for its text and one newline
  (`U+000A`), however its [line
  break](../formats/fval1/README.md#tokens-whitespace-and-comments) is
  written. So the string ends with a newline, and a string with no content
  lines is empty. A `\` at the end of a content line suppresses that line's
  newline: on the last content line, the string then ends without one, and
  on any other, the next line continues it.
* **Indentation.** The spaces and tabs before the closing run are the
  string's indentation, and are not content: every content line begins with
  them, character for character, and stands for what follows them. A
  content line which does not begin with them is a syntax error, unless it
  holds nothing but spaces and tabs, in which case it stands for an empty
  line. Whitespace beyond the indentation is content, at the end of a line
  too.
* **Quotes.** A quote in a content line stands for itself, and so does a run
  of them, of any length. Only a run which begins a line, after any spaces
  and tabs, is compared with the opening run: one of the same length closes
  the string, a shorter one is content, and a longer one is a syntax error.
  So a string whose content has a line beginning with three quotes is
  written with runs of four. `\"` is a quote which begins no run.
* **Escapes.** The escapes are the single-line string's, with the same
  meanings, and the same control characters must be written as escapes. A raw
  tab stands for itself.

Examples:

```
"""
  two spaces begin this line, and none the next \
which a backslash joined to it, and no newline ends the string\
"""

[
  """
    The closing run sets the indentation,
      so this line begins with two spaces.
    """, "the next element"
]

""""
A line may begin with three quotes:
""" like this
""""
```

## Canonical output syntax

A string is written as a single-line string, except where the simple indented
form writes it as a multi-line string (below).

* Characters are output unescaped, except for ASCII control characters
  (`U+0000` through `U+001F`, and `U+007F` DEL), unpaired surrogates, `"`, and
  `\`, which are escaped.
* `\"`, `\\`, `\n`, `\r`, `\t`, and `\e` use those forms. Everything else
  that is escaped uses `\u{...}` with the minimal number of lower case hex
  digits (e.g. `\u{1}`, `\u{7f}`, `\u{d800}`).

```
$ fvi <<<'"\u{41}\u{e9}"'
"Aé"

$ fvi <<<'"\u{0}\u{7F}"'
"\u{0}\u{7f}"
```

The simple indented form writes a string which has a newline in it as a
multi-line string, wherever the string is a value: at the top level, as an
array's element, as a record's value, or as an instance's payload. (A record
key and a symbol's name are always single-line strings, and so is every string
in the compact form.)

* The opening run is where the value starts. Each line of the string is on a
  line of its own, and the closing run is on the line after the last, with
  whatever follows the value (a `,`, say) right after it.
* The content lines and the closing run are indented one level further than
  the line the string starts on, and not at all when the string is the whole
  of what is written. An empty line of the string is written as an empty
  line, with no indentation.
* A string which does not end with a newline has a `\` at the end of its last
  content line.
* The escapes are as above, except that a quote is written as itself. A
  carriage return is written as `\r`, also just before a newline.
* The runs have three quotes, or more where a line of the string begins with
  a run of quotes after any spaces: then one more than the longest such run.

```
$ fvi <<<'{ text: "first\n  second\nlast, with no newline", words: ["x\n", "y"] }'
{
  text: """
    first
      second
    last, with no newline\
    """,
  words: [
    """
      x
      """,
    "y"
  ]
}

$ fvi <<<'"say \"\"\"hi\"\"\"\n\"\"\" begins this line\n"'
""""
say """hi"""
""" begins this line
""""

$ fvi --write-format=compact <<<'["x\n", "y"]'
["x\n","y"]
```

## Flan syntax

A string literal in a program is FVAL1's, in either form, a single token, and
its text is never a value position: a string has no interpolation, and a `(`
inside the quotes is just a character.

Flan uses the string syntax in places of its own, each time with the
string's content as what is meant: a quoted member name after a `.`
(`value."length"` is `value.length`), and a quoted tag of an
[instance](instance.md#flan-syntax) or a [hash](hash.md#flan-syntax).

## Methods

Besides the [universal methods](README.md#universal-methods), under which
a string's `.type` is `@string`, a string has:

* `[index]` -- Gets the code point at the given zero-based index, as a
  single-character string. An index that is negative or at or beyond the length
  is an error, and so is a key that is not an `int`.
* `.length` -- Gets the length in code points (notably, not UTF-8 or UTF-16
  length).
* `.size` -- Also gets the length in code points (the same as `.length`).
* `.displayWidth` -- Gets the display width in columns, as an `int`: the
  number of monospace cells the string occupies when written on one line,
  measured as the `fvi` manual's [terminal output
  page](../fvi/fvi-tty.md#the-right-margin) defines columns (grapheme
  clusters, Unicode East Asian Width and emoji data), so that a wide character
  counts two, a combining mark counts none, and an emoji sequence counts two as
  one cluster. Where `.length` counts code points, `.displayWidth` counts cells:
  `"é"` is `1` whether written as one code point or as `e` plus a combining
  accent. A newline or other control character counts none (the measure is of
  cells, not of lines), except `SUB` (`\u{1a}`), which counts one because
  xterm displays it as an error character. A standard terminal escape
  sequence counts none too, recognized by its general form (ECMA-48's control
  sequences and control strings, and the shorter sequences of `ESC`, any
  intermediate bytes, and a final byte, such as `\e(B` and `\e7`) rather than
  parsed. A terminal never shows a control string's payload, so a control
  string counts none through its end: its terminator (`ESC \`, or `BEL` for
  an operating system command), or else just before the next `ESC`, `CAN`, or
  `SUB`, or else the end of the string. An unterminated title or hyperlink
  sequence thus counts none, payload and all.

```
$ fvi 'value[1]' <<<'"aé🎉"'
"é"

$ fvi 'value.length' <<<'"aé🎉"'
3

$ fvi 'value.displayWidth' <<<'"aé🎉"'
4

$ fvi 'value.displayWidth' <<<'"ab\e]0;title"'
2
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.3: the
  primitive types, `string` among them.
* The Unicode Standard: code points and surrogate code units, which the content
  and escape rules are stated in terms of.
* For `.displayWidth`: the `fvi` terminal output page's references, UAX #11
  (East Asian Width), UTS #51 (Unicode Emoji), UAX #29 (grapheme clusters),
  and `string-width`, the measure's implementation; ECMA-48 (ISO/IEC 6429)
  for the forms of control sequences and control strings; and, for the other
  escape sequences and for where a control string or other escape sequence
  ends, Paul Williams' description of the DEC terminal parser
  ([vt100.net](https://vt100.net/emu/dec_ansi_parser)), xterm's
  [`ctlseqs`](https://invisible-island.net/xterm/ctlseqs/ctlseqs.html) and
  source, and the parsers of Alacritty, WezTerm, and GNOME VTE; xterm's
  source also for `SUB`'s column.
