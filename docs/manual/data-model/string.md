Types: `string`
===============

## Overview and semantics

A `string` is a sequence of zero or more Unicode code points. Any code point is
allowed, _including unpaired surrogates_, so every JavaScript string is
representable. It corresponds to the JavaScript `string` of the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model.

Strings are measured and indexed by code point, not by UTF-8 byte or UTF-16
code unit.

Two strings are [equal](README.md#equality) when they have the same code points
in the same order, with nothing normalized.

Two strings are [ordered](README.md#order) by the first code point at which
they differ, and a string which is the beginning of another is before it.

The [intra-type comparisons](README.md#the-intra-type-comparisons) compare
any two strings, as they are equal and ordered.

## FVAL1 syntax

```
string        ::= singleLine | multiLine

singleLine    ::= '"' stringChar* '"'
stringChar    ::= plainChar | escape
plainChar     ::= (any character but '"', "\", and an ASCII control
                  character; a tab is allowed)
escape        ::= "\" ("\" | '"' | "n" | "t" | "r" | "e")
                | "\u{" codePoint (" "* "," " "* codePoint)* "}"
codePoint     ::= hexDigit+                     (a code point through 10ffff)

multiLine     ::= quotes (a line break) contentLine* indentation "-"? quotes
                                                (both runs the same length)
quotes        ::= '"' '"' '"' '"'*
contentLine   ::= indentation lineChar* "\"? (a line break)
indentation   ::= (" " | (a tab))*
lineChar      ::= '"' | plainChar | escape
```

A string is a token, in one of two forms. A **single-line string** begins and
ends with one `"`, on one line. A **multi-line string** begins and ends with a
run of three or more, and has a line of the text for each line of the string.
Single-quote delimiters are not accepted. `hexDigit` is a hex digit of either
case.

### Single-line strings

Everything between the quotes is content (whitespace included), and the
closing quote is on the line of the opening one: a [line
break](../formats/fval1/README.md#tokens-whitespace-and-comments) before it is
a syntax error, with a `\` before the line break or without. Each
`stringChar` is one of:

* Any character other than `"`, `\`, and an ASCII control character, which
  stands for itself. This allows arbitrary Unicode content to be written
  directly. The ASCII control characters are `U+0000` through `U+001F` and
  `U+007F` (DEL); of these, only tab may appear raw, and every other one
  must be written as an escape (below). A raw one is a syntax error.
* One of the backslash escapes `\\` (backslash), `\"` (double quote), `\n`
  (newline), `\t` (tab), `\r` (carriage return), and `\e` (escape,
  `U+001B`).
* The arbitrary Unicode value escape `\u{xxxx}`, where `xxxx` is one or more
  hex digits (either case) for any Unicode code point from `0` through
  `10ffff`, _including unpaired surrogates_ such as `\u{d800}`. The braces are
  required; the JavaScript forms `\u0041` and `\x41` are syntax errors, as is
  an empty `\u{}`.
* One `\u{...}` escape may hold several code points in a row, separated by
  commas: `\u{1b, 5b}` stands for what `\u{1b}\u{5b}` does. Any number of
  spaces (and no other whitespace) may come before and after each comma, and
  none directly inside the braces. Each code point is as in a single escape,
  and none may be empty, so `\u{ 1b}`, `\u{1b }`, `\u{1b,}`, and `\u{1b,,5b}`
  are syntax errors.
* An unpaired surrogate can be written _only_ in a `\u{...}` escape: text is
  carried as UTF-8 (see [text
  encoding](../formats/fval1/README.md#text-encoding)), which cannot hold
  one. On output, an unpaired surrogate is always written in such an escape.

Any other character after a backslash (e.g. `\q`) is a syntax error.

Examples:

```json5
""
"I am stringy!"
"quote\"inside and back\\slash"
"tab\there, newline\nthere"
"é and 🎉 written directly"
"\u{e9} and \u{1f389} written as escapes"
"\u{e9, 20, 1f389} written as one escape"
"a\u{0}b\u{dfff}c"
```

### Multi-line strings

A multi-line string opens with a run of three or more quotes, which ends its
line: anything between the run and the line break, whitespace included, is a
syntax error. The lines after that are its **content lines**, up to the first
line whose first characters, after any spaces and tabs, are a run of quotes
of the same length as the opening run, or a `-` and such a run directly
after it. That run closes the string, and what follows it on its line is read
as it is after any other token.

```json5
"""
The first line.
The second, with "quotes" in it.
"""
```

That is the string `"The first line.\nThe second, with \"quotes\" in it.\n"`.

* **Lines.** Each content line stands for its text and one newline
  (`U+000A`), however its line break is written (`\n`, `\r`, or the pair
  `\r\n`), so a string's content does not depend on the line-ending
  convention of the text it came from. So the string ends with a newline,
  and a string with no content lines is empty. A `\` at the end of a content
  line suppresses that line's newline: on the last content line, the string
  then ends without one, and on any other, the next line continues it.
* **No final newline.** A `-` directly before the closing run takes off the
  last content line's newline, so that the string ends without one. A `-`
  with no newline to take off is a syntax error: after a last content line
  which ends with `\`, and where there are no content lines at all.
* **Indentation.** The spaces and tabs before the closing run, or before the
  `-` in front of it, are the string's indentation, and are not content:
  every content line begins with them, character for character, and stands
  for what follows them. A content line which does not begin with them is a
  syntax error, unless it holds nothing but spaces and tabs, in which case
  it stands for an empty line. Whitespace beyond the indentation is content,
  at the end of a line too.
* **Quotes.** A quote in a content line stands for itself, and so does a run
  of them, of any length. Only a run which begins a line, after any spaces
  and tabs and then a `-` if there is one, is compared with the opening run:
  one of the same length closes the string, a shorter one is content (and so
  is a `-` before it), and a longer one is a syntax error. So a string whose
  content has a line beginning with three quotes, or with `-` and three
  quotes, is written with runs of four. `\"` is a quote which begins no run.
* **Escapes.** The escapes are the single-line string's, with the same
  meanings, and the same control characters must be written as escapes. A raw
  tab stands for itself.

Examples:

```json5
"""
  two spaces begin this line, and none the next \
which a backslash joined to it, and no newline ends the string
-"""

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

""""
A line may begin with a dash and three quotes:
-""" like this
and the string ends here, with no newline
-""""

{
  a: """
    The dash is at the indentation,
    under the first character of each line.
    -""", b: 1
}
```

Each of these is a syntax error:

```console
$ fvi <<<$'"""\n-"""'
stdin:2:1: Cannot use `-` to end a multi-line string with no lines.

$ fvi <<<$'"""\none line\\\n-"""'
stdin:3:1: Cannot use `-` to end a multi-line string whose last line ends with `\`.

$ fvi <<<$'"""\none line\n-""""'
stdin:3:1: Cannot begin a line of a multi-line string with `-` and 4 quotes; the string opens with 3.
```

## Canonical output syntax

A string is written as a single-line string, except where the indented
form writes it as a multi-line string (below).

* Characters are output unescaped, except for ASCII control characters
  (`U+0000` through `U+001F`, and `U+007F` DEL), unpaired surrogates, `"`, and
  `\`, which are escaped.
* `\"`, `\\`, `\n`, `\r`, `\t`, and `\e` use those forms. Everything else
  that is escaped is written in a `\u{...}` escape, with the minimal number of
  lower case hex digits (e.g. `\u{1}`, `\u{7f}`, `\u{d800}`), and one escape
  holds each run of such characters in a row. Its code points are separated
  by `,` in the compact form and by `, ` in the indented form
  (`\u{0,7f}`, `\u{0, 7f}`). Any other character ends a run, a `\t` or a
  raw C1 control as much as a letter.

```console
$ fvi <<<'"\u{41}\u{e9}"'
"Aé"

$ fvi <<<'"\u{0}\u{7F}\u{9}\u{1}"'
"\u{0, 7f}\t\u{1}"

$ fvi --write-format=compact <<<'"\u{0}\u{7F}\u{9}\u{1}"'
"\u{0,7f}\t\u{1}"
```

The indented form writes a string which has a newline in it as a
multi-line string, wherever the string is a value: at the top level, as an
array's element, as a record's value, or as a pickle's payload. (A record
key and a symbol's name are always single-line strings, and so is every string
in the compact form.)

* The opening run is where the value starts. Each line of the string is on a
  line of its own, and the closing run is on the line after the last, with
  whatever follows the value (a `,`, say) right after it.
* The content lines and the closing run are indented one level further than
  the line the string starts on, and not at all when the string is the whole
  of what is written. An empty line of the string is written as an empty
  line, with no indentation.
* A string which does not end with a newline has a `-` directly before its
  closing run. A `\` is never written at the end of a content line.
* The escapes are as above, except that a quote is written as itself. A
  carriage return is written as `\r`, also just before a newline.
* The runs have three quotes, or more where a line of the string begins with
  a run of quotes, after any spaces and then a `-` if there is one: then one
  more than the longest such run.

```console
$ fvi <<<'{ text: "first\n  second\nlast, with no newline", words: ["x\n", "y"] }'
{
  text: """
    first
      second
    last, with no newline
    -""",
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
inside the quotes is just a character. Flan's interpolation is the
[template](../flan/templates.md#templates), written in backticks, whose text is
raw and whose holes hold expressions (`` `n is ${n}` ``): an expression whose
value is a `string`, not a literal, and not written where a string literal
is required. No format writes a `string` as a template.

Flan uses the string syntax in places of its own, each time with the
string's content as what is meant: a quoted member name after a `.`
(`it."length"` is `it.length`), and a quoted tag of a
[pickle](pickle.md#flan-syntax) or a [hash](hash.md#flan-syntax).

After an expression, `[start..end]` and `[start..!end]` are the
[slice
forms](../flan/expressions.md#getter-calls-method-calls-bracket-forms-and-calls),
which slice a string by code points (see the methods `op [..]` and
`op [..!]` below).

```console
$ flan --eval '["abcdef"[1..3], "abcdef"[..!2], "a\u{1f600}b"[1..]]'
[
  "bcd",
  "ab",
  "😀b"
]
```

## Methods

These are the methods of the [class](../runtime/class.md) `String`, which
every value of type `string` is of; `String` is under `Value`. Besides the
[universal methods](README.md#universal-methods), under which a string's
`.type` is `@string`, a string has these.

A string's elements are its code points, each given as a one-code-point string
(a lone surrogate counting as one), and indexed from zero counting code points,
so that a method never splits a surrogate pair. The [search
methods](README.md#the-search-methods) (`locate` and the rest) and the
[slices](README.md#slices) are those of the array-like types, whose overview
gives `from:`, the clamping of a slice's ends, and the edge cases. The search
methods compare code points, so a search never matches part of a surrogate pair:
half of a pair is not found in a string holding the whole pair, though an
unpaired surrogate is found where it stands alone. An item to look for that is
not a one-code-point string, and a sequence that is not a `string`, are errors.

### Index operator `x[i]`

```
."op []"(index :: Int) :: String
```

What the bracket form `[index]` calls: the code point at the given index. An
index that is negative or at or beyond the length is an error, and so is a key
that is not an `int`.

### Optional index operator `x[i] ?? d`

```
."op ?[]"(index :: Int) :: String | void
```

The code point at the given index, as `[index]` gives it, or, where the index
is negative or at or beyond the length,
[`void`](../flan/evaluation.md#producing-void) rather than an error, so that
`??` gives a default. A key that is not an `int` is still an error. A bracket
form calls it in place of `op []` where it stands in a position which [accepts
`void`](../flan/evaluation.md#producing-void) (as in `it[i] ?? d`); it has no
syntax of its own.

### Coercion operator `x as C`

```
."op as"(class :: Class) :: Array | void
```

What the [coercion operator](../flan/operators.md#the-coercion-operator-as)
`as` calls (<code><i>value</i> as Array</code>), and a
[spread](../flan/operators.md#spreads-and-as) of a string uses: given the
class `Array`, the string's code points, in order, so `"a😀b" as Array` is
`["a", "😀", "b"]` and `[..."ab", "c"]` is `["a", "b", "c"]`. Given anything
else, it produces `void`, which is no answer. (An array of one-code-point
strings converts back with `as String`; see [`array`](./array.md#methods).)

### Inclusive slice operator `x[i..j]`

```
."op [..]"(start :: Int, end? :: Int) :: String
```

What the [slice
form](../flan/expressions.md#getter-calls-method-calls-bracket-forms-and-calls)
`[start..end]` calls: a string of this one's code points from index `start`
through `end`, `end` included. With the start alone (written `[start..]`), the
slice runs to the end. The start must be a non-negative `int` and the end an
`int` not less than the start. A slice of the whole value is the value itself.

### Exclusive slice operator `x[i..!j]`

```
."op [..!]"(start :: Int, end? :: Int) :: String
```

What the slice form `[start..!end]` calls: as `op [..]`, with `end` not
included.

### `.displayWidth`

```
.displayWidth :: Int
```

The display width in columns: the number of monospace cells the string
occupies when written on one line, measured as the `fvi` manual's [terminal
output page](../fvi/fvi-tty.md#the-right-margin) defines columns (grapheme
clusters, Unicode East Asian Width and emoji data), so that a wide character
counts two, a combining mark counts none, and an emoji sequence counts two as
one cluster. Where `.length` counts code points, `.displayWidth` counts cells:
`"é"` is `1` whether written as one code point or as `e` plus a combining
accent. A newline or other control character counts none (the measure is of
cells, not of lines), except `SUB` (`\u{1a}`), which counts one because xterm
displays it as an error character. A standard terminal escape sequence counts
none too, recognized by its general form (ECMA-48's control sequences and
control strings, and the shorter sequences of `ESC`, any intermediate bytes,
and a final byte, such as `\e(B` and `\e7`) rather than parsed. A terminal
never shows a control string's payload, so a control string counts none
through its end: its terminator (`ESC \`, or `BEL` for an operating system
command), or else just before the next `ESC`, `CAN`, or `SUB`, or else the
end of the string. An unterminated title or hyperlink sequence thus counts
none, payload and all.

### `.endsWith()`

```
.endsWith(item :: String) :: Boolean
```

Whether this string ends with the given code point.

### `.endsWithSeq()`

```
.endsWithSeq(string :: String) :: Boolean
```

Whether this string ends with the given string. Every string ends with `""`.

### `.forEach()`

```
.forEach(function :: Function) :: void
```

Calls the function once for each code point, in order, with two arguments:
the index and the code point. It is a call like any other, as with an
[array](array.md#methods)'s `forEach`, and it [produces
`void`](../flan/evaluation.md#producing-void).

### `.keys()`

```
.keys() :: [...Int]
```

An array of this string's indices, `0` through one less than the length.

### `.length`

```
.length :: Int
```

The length in code points (notably, not the UTF-8 or UTF-16 length).

### `.locate()`

```
.locate(item :: String, from: ?from :: Int) :: Int | void
```

The index of the first occurrence of the given code point, at or after
`from:`, or `void` where there is none.

### `.locateLast()`

```
.locateLast(item :: String, from: ?from :: Int) :: Int | void
```

The index of the last occurrence of the given code point, at or before
`from:`, or `void` where there is none.

### `.locateSeq()`

```
.locateSeq(string :: String, from: ?from :: Int) :: Int | void
```

The index of the first place the given string occurs in this one, starting
at or after `from:`, or `void` where there is none, so that `??` gives a
default and `?` makes a test (`s.locateSeq(t)?` is whether `s` holds `t`).

### `.locateLastSeq()`

```
.locateLastSeq(string :: String, from: ?from :: Int) :: Int | void
```

The index of the last place the given string occurs in this one, starting at
or before `from:`, or `void` where there is none.

### `.map()`

```
.map(function :: Function) :: String
```

A string of the results of calling the function as `forEach` does, each
result in its code point's place. Each result must be a string of one code
point; `void` and anything else are errors. Where every result is the code
point it was called with, the result is this string itself.

### `.size`

```
.size :: Int
```

The length in code points, the same as `.length`.

### `.split()`

```
.split(separator :: String) :: [...String]
```

An array of the pieces of this string between the occurrences of
`separator`, as JavaScript's `split()` makes it: empty pieces are kept
(`"a,,b"` gives `"a"`, `""`, and `"b"`; a leading or trailing separator gives
an empty first or last piece), and a string with no occurrence gives itself,
alone. As with the search methods, an occurrence counts only whole code
points. An empty separator splits this string into its code points, so `""`
gives an empty array. There is no limit argument.

### `.startsWith()`

```
.startsWith(item :: String) :: Boolean
```

Whether this string starts with the given code point.

### `.startsWithSeq()`

```
.startsWithSeq(string :: String) :: Boolean
```

Whether this string starts with the given string. Every string starts with
`""`.

### Examples

```console
$ flan --eval '"aé🎉"[1]'
"é"

$ flan --eval '"aé🎉"[3] ?? ""'
""

$ flan --eval '"aé🎉".length'
3

$ flan --eval '"aé🎉".displayWidth'
4

$ flan --eval '"ab\e]0;title".displayWidth'
2

$ flan --eval 'const x = "🎉bab"; => [x.locate("b"), x.locateLast("b"), x.locateSeq("ab")]'
[
  1,
  3,
  2
]

$ flan --eval '"abc".locateSeq("z") ?? -1'
-1

$ flan --eval 'const x = "abc"; => [x.locateSeq("bc")?, x.locateSeq("z")?]'
[
  true,
  false
]

$ flan --eval 'const x = "abab"; => [x.locate("a", from: 1), x.locateLast("a", from: 2)]'
[
  2,
  2
]

$ flan --eval 'const x = "abc"; => [x.startsWith("a"), x.startsWithSeq("ab"), x.endsWithSeq("ab")]'
[
  true,
  true,
  false
]

$ flan --eval '"aé🎉".keys()'
[
  0,
  1,
  2
]

$ fvi --write-format=compact 'let n = 0; it.forEach(fn (i, c) { if (c == "l") { n = n + 1 } }); n' <<<'"hello"'
2

$ flan --eval '"hello".map(fn (i, c) => (c == "l") ? "L" : c)'
"heLLo"

$ flan --eval '"a,,b,".split(",")'
[
  "a",
  "",
  "b",
  ""
]

$ flan --eval '"aé🎉".split("")'
[
  "a",
  "é",
  "🎉"
]

$ flan --eval '["abc".split("x"), "".split(","), "".split("")]'
[
  [
    "abc"
  ],
  [
    ""
  ],
  []
]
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
* Swift's multiline string literals (_The Swift Programming Language_, Swift
  6.4, "Strings and Characters",
  [source](https://github.com/swiftlang/swift-book/blob/main/TSPL.docc/LanguageGuide/StringsAndCharacters.md);
  and
  [SE-0168](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0168-multi-line-string-literals.md)):
  the design multi-line strings are based on, with the indentation of the
  closing line taken off every content line and a `\` at the end of a line
  suppressing its newline. Swift's string ends without the last line's
  newline; here it ends with it unless a `-` precedes the closing run. And
  Swift's opens with exactly three quotes, where here it opens with three or
  more.
