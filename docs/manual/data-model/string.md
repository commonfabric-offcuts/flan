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
string       ::= '"' stringChar* '"'
stringChar   ::= plainChar | escape | continuation
plainChar    ::= (any character but '"', "\", and an ASCII control
                 character; a tab or a line break is allowed)
escape       ::= "\" ("\" | '"' | "n" | "t" | "r" | "e")
               | "\u{" hexDigit+ "}"           (a code point through 10ffff)
continuation ::= "\" (a line break)
```

A string is a token: it is always double-quote-delimited, and everything between
the quotes is content (whitespace included). Single-quote delimiters are not
accepted.

Each `stringChar` is one of the following; `hexDigit` is a hex digit of either
case.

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
  required; the JavaScript forms `\u0041` and `\x41` are syntax errors, as is
  an empty `\u{}`.
* An unpaired surrogate can be written _only_ as a `\u{...}` escape: text is
  carried as UTF-8 (see [text
  encoding](../formats/fval1/README.md#text-encoding)), which cannot hold
  one. On output, an unpaired surrogate is always written as that escape.
* `\` followed by a line break (`\n`, `\r`, or `\r\n` as one, as
  [line breaks](../formats/fval1/README.md#tokens-whitespace-and-comments)
  are defined throughout), which is ignored entirely (neither the backslash
  nor the line break is part of the string). This allows a long string to be
  continued across lines.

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

## Canonical output syntax

A string is written the same way in every output form.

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

## Flan syntax

A string literal in a program is FVAL1's, a single token, and its text is
never a value position: a string has no interpolation, and a `(` inside the
quotes is just a character.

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
