FVAL1
=====

FVAL1 is the native text format of the
[interchange data model](../../flan/values.md): a strict syntactic
representation of `FabricValue`s, for writing values as text and for turning
values back into text. It is what `fvi` reads on its input and writes on its
output by default, and what the `flan` library parses and produces.

FVAL, short for **Fabric Value** syntax, names the family of formats, with
no version in the name; `fval1` is the current version. A file holding FVAL
text takes the suffix `.fval`, and identifies its version by the `fval1:`
prefix rather than by its suffix, so a future `fval2` could share the suffix.

This page specifies the format itself: how a text is laid out, its lexical
structure, its output forms, and its [grammar](#grammar). Each type's syntax and
rules, and the text written for a value of each type, are on that type's page,
the page of its class in the
[reference](../../../src/flan-system/skeletons/core/base.flan), which the page
on [values](../../flan/values.md#types) lists, and the grammar here collects
their productions.

FVAL1 is a syntax for values only. Navigating within a value, computing a
value, and referring to a variable belong to [Flan](../../flan/README.md),
which extends FVAL1.

FVAL1 looks a lot like JSON and JavaScript, and the resemblance is intentional.
The differences are intentional too. This syntax is its own thing, and where it
diverges (for example, `\u{...}` string escapes, `_` spacing in numbers, `hole`
for an array's holes, `#`-tagged pickles, the `#0x[...]` and `#base64[...]`
forms of blobs and hashes, or the `#quant(...)` and `#char(...)` forms of a
`quant` and a `char`), the divergence is by design rather than by accident. The
[differences from JavaScript and
TypeScript](../../flan/differences-from-javascript.md) page collects the main
ones, and Flan's own, with the reason for each.

## Documents

An FVAL1 text is a **document**: a series of values, one after another, or,
where a reader asks for exactly one, a single value. Values in a series need
no delimiting between them beyond whatever is required for the syntax to be
unambiguous: two adjacent numbers need whitespace between them unless the
second begins with a sign, but `[1][2]` is two values, and so is `1-1` (the
values `1` and `-1`). Whitespace and comments between values are allowed and
ignored, just as they are within a value, and a series may be empty.

### Format prefix

A top-level value may be preceded by the format prefix `fval1:`, which names
the syntax and its version the way FVJ1's `fvj1:` does:

* The prefix is a single token, `fval1:` with nothing inside it; whitespace
  and comments may follow it before the value. It is allowed only immediately
  before a top-level value, so in a series of values each value may carry its
  own, and a nested value may not.
* `fval1` is the only prefix recognized. Any other identifier immediately
  followed by `:` at the top level, such as `fval2:` or `fval:`, is a syntax
  error.
* A prefix with no value after it is the same error as any other text with
  no value where one is expected.
* The prefix is not part of the value: output omits it unless asked (see
  [Output forms](#output-forms)).

## Lexical structure

### Text encoding

FVAL1 is defined over Unicode code points: a text is a sequence of code
points, and every rule below, and every location in an error message, is in
those terms. When a text is carried as bytes, the encoding is UTF-8. This
applies to FVAL1, to [FVJ1](../fvj1.md), and to [JSON and JSONC](../json.md)
alike.

* Input bytes must be well-formed UTF-8. An invalid byte sequence is a syntax
  error, located at the start of the sequence; it is never read as a
  replacement character.
* An unpaired surrogate cannot appear in well-formed UTF-8, so the only way to
  write one in a
  [`string`](../../../src/flan-system/skeletons/core/base/String.flan) is in
  a `\u{...}` escape; on output it is always written in one.
* UTF-8 text carries no byte order mark. A leading `U+FEFF` is an ordinary
  character, which begins no token and so is a syntax error (`Unexpected
  character`).
* Output is UTF-8, with no byte order mark, and is always well-formed.

Nothing is specified for text carried in any other encoding, including the
other Unicode encodings; whether and how such text is accepted is up to the
implementation.

### Tokens, whitespace, and comments

The text of a value is a sequence of tokens, optionally separated by whitespace
and comments.

* Whitespace is allowed between any two tokens. The recognized whitespace
  characters are space, newline (`\n`), carriage return (`\r`), and tab
  (`\t`).
* A line break, wherever this manual refers to one (the end of a `//`
  comment, the lines of a multi-line string, the lines of an error
  location), is a newline (`\n`), a carriage return (`\r`), or the pair
  `\r\n`, which counts as one.
* Comments are allowed wherever whitespace is, and are treated as whitespace.
  Two forms are recognized: `// ...` through the end of the line, and
  `/* ... */`, which ends at the first `*/` (that is, block comments do not
  nest). An unterminated `/*` is a syntax error. Comments never appear in
  output.
* A number ends before a `+` or `-` which is not the sign of its exponent:
  a sign is part of a number only at its start (`-1`, `+1.5`) and directly
  after the `e` or `E` of a decimal number's exponent (`1e-5`). So `1+1` is
  the two numbers `1` and `+1`, `1e+5-3` is `1e+5` and `-3`, and `0x1e+5`,
  where the `e` is a hex digit, is `0x1e` and `+5`.
* A float's dot has a digit on each side of it (`0.5`, `5.0`), and a `.`
  which no digit directly follows is not part of a number: `5.` is the
  number `5` and then a `.`, a syntax error, and `.5` is a syntax error.
* Trailing commas (e.g. `[1, 2,]`) are a syntax error, located at the
  comma: `Trailing comma not allowed.`
* Unnecessary leading zeros on decimal-form numbers (e.g. `007` or `00.5`) are
  a syntax error. (This avoids any confusion with octal notation.) Leading
  zeros after a `0x` or `0b` prefix are fine (e.g. `0x00ff`).

Tokens such as numbers, strings, and identifiers are indivisible: no
whitespace or comments may appear inside them. (Whitespace inside a
string is, of course, part of the string, not a separator.)

### Brackets, braces, and parentheses

The delimiters around the parts of a value show what kind of parts they are, in
FVAL1 and in Flan alike:

* **Brackets**, `[` and `]`, are for a sequence of things of one kind, however
  many: an array's elements, and the bytes of a blob or a hash.
* **Braces**, `{` and `}`, are for entries which each have a key: a record's.
* **Parentheses**, `(` and `)`, are for the parts of a thing which each have a
  place of their own: a message's arguments, the one unit and the one number of
  a `quant`, the one code point of a `char`, and a pickle's payload. A payload
  which is an array or a record may go without them, since it has its own
  brackets or braces.

## Output forms

Any value whose tags FVAL1 can carry can be converted back to text. Two output
forms are defined. The output for a given value in a given form is fully
determined, so every implementation produces exactly the same text, and the text
does not depend on how the value was originally written (spacing, comments,
quoting choices, and alternate ways of writing a number are all normalized
away). Each type's page gives the text of its type under the heading "Canonical
output syntax".

* **Compact single-line form** is always output as a single line, and omits
  all spaces other than those in quoted strings.
* **Indented form** represents unstructured values (and "barely
  structured" values, i.e. symbols) the same as compact form. Structured values
  are represented with the opening indicator ending the line it started on,
  followed by each element starting a new line, and finally the closing
  indicator on its own line. Each layer of structure nesting increases the
  indentation by the indentation amount: two spaces, unless the writer is
  given another (`fvi`'s <code>--write-format=fval1:indent=<i>n</i></code>, or
  the `indent` keyword argument of a data format's
  [`write`](../../../src/flan-system/skeletons/core/dataFormats.flan#the-print-keyword-arguments)).
  The amount does not change what the text reads as.

The types fall into three groups by the way the indented form treats
them:

* **Structured** types contain other values or elements: `array`, `record`,
  `pickle`, and `blob`. In indented form these are spread across
  multiple lines, unless empty.
* **Barely structured**: `symbol`, which has a name but no elements, and is
  written identically in both forms.
* **Unstructured** types are everything else, also written identically in both
  forms.

There are refinements to the "structured means multiple lines" rule of the
indented form:

* An empty structured value (`[]`, `{}`, and `#0x[]`) is written the same way
  in both forms.
* A `blob` of 32 or fewer bytes is written on a single line; see
  [`blob`](../../../src/flan-system/skeletons/core/base/Blob.flan#canonical-output-syntax)
  for longer ones.
* A hash, which has internal structure (a tag and a payload), is written on a
  single line when its payload is 48 or fewer characters, in both forms; see
  [`hash`](../../../src/flan-system/skeletons/core/base/Hash.flan#canonical-output-syntax)
  for longer ones.
* A `quant`, which has internal structure too (a unit and a value), is always
  written on a single line, in both forms; see
  [`quant`](../../../src/flan-system/skeletons/core/base/Quant.flan#canonical-output-syntax).
* A `string` with a newline in it, though unstructured, is written across
  lines, as a multi-line string; see
  [`string`](../../../src/flan-system/skeletons/core/base/String.flan#canonical-output-syntax).

Neither form writes the [format prefix](#format-prefix) by default. Either may
be asked to (`fvi --write-format=compact,prefixed` or `--write-format=prefixed`
for the indented form), in which case each value's text is preceded by
`fval1:` with no space in compact form (`fval1:[1,2]`) and by `fval1:` and a
single space in indented form (`fval1: [` and then the indented lines,
or `fval1: 1` for a scalar).

A value with a pickle tag outside the type tag syntax, or a hash tag or a
`quant` unit outside the tag syntax (see
[tags](../../flan/values.md#tags)), has no FVAL1 text: writing it
is an error, and the [`debug` form](../debug.md) writes it.

## Notation

The grammar below, and the syntax sections of the data model's type pages,
use a lightweight BNF:

* `name ::= ...` defines a syntactic form, which other definitions can then
  refer to by name.
* `"text"` is literal text.
* `a b` is `a` followed by `b`.
* `a | b` is either `a` or `b`.
* `a?` is zero or one `a`; `a*` is zero or more; `a+` is one or more.
* Parentheses group.
* `"a" | ... | "z"` is any one character in that range.
* A parenthesized remark in words is a rule stated in words when it ends a
  line, such as `(in any order)`, and otherwise an item stated in words, such
  as `(a line break)`.

Unless a page states otherwise, whitespace and comments may appear between any
two adjacent items in a definition, but never inside an item that the page
describes as a token.

## Grammar

The whole of FVAL1's syntax, collected from the pages that define it. A
production's rules, which the grammar alone does not state (which items are
tokens, where `_` spacing is allowed, and so on), are on the page each group
of productions comes from, listed after the grammar.

```
document      ::= topValue*               (exactly one, where a reader asks)
topValue      ::= "fval1:"? value
value         ::= null | undefined | boolean | int | float | string
                | symbol | blob | hash | quant | char | array
                | record | pickle | message

identifier    ::= (alpha | "_") (alpha | digit | "_")*
                                                (at most 100 characters)
alpha         ::= "a" | ... | "z" | "A" | ... | "Z"
digit         ::= "0" | ... | "9"
wholeNumber   ::= "0" | nonzeroDigit digit*
version       ::= nonzeroDigit digit*           (at most 10 digits)
nonzeroDigit  ::= "1" | ... | "9"
tag           ::= component ("@" version)?      (at most 10 components)
                | (component ".")+ component "@" version
typeTag       ::= (component ".")* component    (at most 10 components)
                  "@" version
component     ::= identifier

null          ::= "null"
undefined     ::= "undefined"
boolean       ::= "true" | "false"

int           ::= sign? (decimal | hex | binary)
decimal       ::= "0" | nonzeroDigit digit*
hex           ::= "0" ("x" | "X") hexDigit+
binary        ::= "0" ("b" | "B") ("0" | "1")+
sign          ::= "+" | "-"

float         ::= sign? finite | sign? "infinity" | "nan"
finite        ::= digits "." digits exponent?
                | digits exponent
exponent      ::= ("e" | "E") sign? digits
digits        ::= digit+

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

symbol        ::= "@" symbolName | "@" string
symbolName    ::= identifier ("." identifier)*  (at most 10 identifiers)
                  ("@" version)?

blob          ::= "#" base "[" byteDigits "]"
hash          ::= "#" base "[" tag ":" byteDigits "]"
base          ::= "0x" | "base64"
byteDigits    ::= hexDigit* | base64Digit*
hexDigit      ::= "0" | ... | "9" | "a" | ... | "f" | "A" | ... | "F"
base64Digit   ::= "A" | ... | "Z" | "a" | ... | "z" | "0" | ... | "9"
                | "-" | "_"

quant         ::= "#" "quant" "(" tag ":" number ")"
number        ::= int | float

char          ::= "#" "char" "(" (string | symbol | int) ")"

array         ::= "[" "]" | "[" element ("," element)* "]"
element       ::= value | hole
hole          ::= "hole" | "hole" "*" int

record        ::= "{" "}" | "{" property ("," property)* "}"
property      ::= recordKey ":" value
recordKey     ::= tag | wholeNumber | string

pickle      ::= "#" typeTag formPayload
formPayload   ::= "(" value ")" | array | record

message       ::= "#." messageName "(" messageArgs? ")"
messageArgs   ::= value ("," value)* ("," keywordValue)*
                | keywordValue ("," keywordValue)*
keywordValue  ::= messageName ":" value
messageName   ::= identifier | string
```

Where each group's productions and rules are defined:

* The document level and the format prefix: [Documents](#documents) above.
* [Identifiers](../../flan/values.md#identifiers), [minimal whole
  numbers](../../flan/values.md#minimal-whole-numbers), and
  [tags](../../flan/values.md#tags): the data model's common
  definitions.
* [`null`](../../../src/flan-system/skeletons/core/base/Null.flan#fval1-syntax),
  [`undefined`](../../../src/flan-system/skeletons/core/base/Undefined.flan#fval1-syntax),
  and
  [`boolean`](../../../src/flan-system/skeletons/core/base/Boolean.flan#fval1-syntax).
* [`int`](../../../src/flan-system/skeletons/core/base/Int.flan#fval1-syntax):
  signs, prefixes, `_` spacing, and leading zeros.
* [`float`](../../../src/flan-system/skeletons/core/base/Float.flan#fval1-syntax):
  the dot, exponents, `_` spacing, and the non-finite values.
* [`string`](../../../src/flan-system/skeletons/core/base/String.flan#fval1-syntax):
  the characters that stand for themselves, what each escape means, and the
  lines, indentation, and quotes of a multi-line string.
* [`symbol`](../../../src/flan-system/skeletons/core/base/Symbol.flan#fval1-syntax):
  where an unquoted name ends.
* [`blob`](../../../src/flan-system/skeletons/core/base/Blob.flan#fval1-syntax):
  bases, digits, and whitespace.
* [`hash`](../../../src/flan-system/skeletons/core/base/Hash.flan#fval1-syntax):
  the tag, its `:`, and telling a hash from a `blob`.
* [`quant`](../../../src/flan-system/skeletons/core/base/Quant.flan#fval1-syntax):
  the word `quant`, the unit, and the one number.
* [`char`](../../../src/flan-system/skeletons/core/base/Char.flan#fval1-syntax):
  the word `char`, and what the string, the symbol, or the number may be.
* [`array`](../../../src/flan-system/skeletons/core/base/Array.flan#fval1-syntax):
  elements and holes.
* [`record`](../../../src/flan-system/skeletons/core/base/Record.flan#fval1-syntax):
  keys, quoting, and duplicates.
* [`pickle`](../../../src/flan-system/skeletons/core/base/Pickle.flan#fval1-syntax):
  the tag and the payload.
* [`message`](../../../src/flan-system/skeletons/core/base/Message.flan#fval1-syntax):
  the `#.`, the name, and the arguments, positional and keyword.

See also:

* [Data model](../../flan/values.md): the types, with each one's
  syntax, output, and methods.
* [FVJ1](../fvj1.md): the JSON-based wire format, and how values map onto it.
* [JSON and JSONC](../json.md): plain JSON, with and without comments, and
  how values map onto it, and what cannot.
* [The `debug` output form](../debug.md): a way to write any value at all,
  including those FVAL1 cannot carry, for a person to read.
* [Flan](../../flan/README.md): the language, and how it extends FVAL1.
* [Errors](../../flan/errors.md): the text of every error, syntax errors
  included.

## References

* [RFC 3629](https://www.rfc-editor.org/rfc/rfc3629.html) and the Unicode Standard,
  [chapter 3](https://www.unicode.org/versions/Unicode18.0.0/core-spec/chapter-3/)
  section 3.9 (Unicode Encoding Forms): UTF-8 and its well-formedness rules,
  which the encoding section requires.
* The Unicode Standard: code points, surrogates, and the character categories
  the syntax refers to.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md):
  the data model whose values FVAL1 writes, and sections
  [2.5.1](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#251-syntax)
  through
  [2.5.3](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#253-interchange-and-implementation-latitude),
  the tag syntaxes it carries.
