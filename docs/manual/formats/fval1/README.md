FVAL1
=====

FVAL1 is the native text format of the
[interchange data model](../../data-model/README.md): a strict syntactic
representation of `FabricValue`s, for writing values as text and for turning
values back into text. It is what `fvi` reads on its input and writes on its
output by default, and what the `fabrival` library parses and produces.

FVAL, short for **Fabric Value** syntax, names the family of formats, with
no version in the name; `fval1` is the current version. A file holding FVAL
text takes the suffix `.fval`, and identifies its version by the `fval1:`
prefix rather than by its suffix, so a future `fval2` could share the suffix.

This page specifies the format itself: how a text is laid out, its lexical
structure, its output forms, and its [grammar](#grammar). Each type's syntax
and rules, and the text written for a value of each type, are on that type's
page in the [data model](../../data-model/README.md) chapter, and the grammar
here collects their productions.

FVAL1 is a syntax for values only. Navigating within a value, computing a
value, and referring to a variable belong to [Flan](../../flan/README.md),
which extends FVAL1.

FVAL1 looks a lot like JSON and JavaScript, and the resemblance is
intentional. The differences are intentional too. This syntax is its own
thing, and where it diverges (for example, `\u{...}` string escapes, `_`
spacing in numbers, `void` array holes, `#`-tagged instances, `##` primitive
forms, or the `[: ... :]` delimiters), the divergence is by design rather than
by accident.

## Documents

An FVAL1 text is a **document**: a series of values, one after another, or,
where a reader asks for exactly one, a single value. Values in a series need
no delimiting between them beyond whatever is required for the syntax to be
unambiguous: two adjacent numbers need whitespace between them, but `[1][2]`
is two values. Whitespace and comments between values are allowed and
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
  write one in a [`string`](../../data-model/string.md) is a `\u{...}` escape;
  on output it is always written as that escape.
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
* A line break, wherever this manual speaks of one (the end of a `//`
  comment, a string continuation, the lines of an error location), is a
  newline (`\n`), a carriage return (`\r`), or the pair `\r\n`, which
  counts as one.
* Comments are allowed wherever whitespace is, and are treated as whitespace.
  Two forms are recognized: `// ...` through the end of the line, and
  `/* ... */`, which ends at the first `*/` (that is, block comments do not
  nest). An unterminated `/*` is a syntax error. Comments never appear in
  output.
* Trailing commas (e.g. `[1, 2,]`) are a syntax error.
* Unnecessary leading zeros on decimal-form numbers (e.g. `007` or `00.5`) are
  a syntax error. (This avoids any confusion with octal notation.) Leading
  zeros after a `0x` or `0b` prefix are fine (e.g. `0x00ff`).

Tokens such as numbers, quoted strings, and identifiers are indivisible: no
whitespace or comments may appear inside them. (Whitespace inside a quoted
string is, of course, part of the string, not a separator.)

## Output forms

Any value whose tags FVAL1 can carry can be converted back to text. Two output
forms are defined. The output for a given value in a given form is fully
determined, so every implementation produces exactly the same text, and the
text does not depend on how the value was originally written (spacing,
comments, quoting choices, and alternate number spellings are all normalized
away). Each type's page gives the text of its type under the heading
"Canonical output syntax".

* **Compact single-line form** is always output as a single line, and omits
  all spaces other than those in quoted strings and the one that must follow
  the marker of a byte array.
* **Simple indented form** represents unstructured values (and "barely
  structured" values, i.e. symbols) the same as compact form. Structured values
  are represented with the opening indicator ending the line it started on,
  followed by each element starting a new line, and finally the closing
  indicator on its own line. Each layer of structure nesting increases the
  indentation by the defined indentation amount (which is fixed at two spaces,
  as of this writing).

The types fall into three groups by the way the simple indented form treats
them:

* **Structured** types contain other values or elements: `array`, `record`,
  `instance`, and `bytes`. In simple indented form these are spread across
  multiple lines, unless empty. A primitive-form value with a record payload
  (`keyPair`, `regExp`, `unavailable`) is laid out as an instance is, with
  the payload spread out inside.
* **Barely structured**: `symbol`, which has a name but no elements, and is
  written identically in both forms.
* **Unstructured** types are everything else, also written identically in both
  forms.

There are refinements to the "structured means multiple lines" rule of the
simple indented form:

* An empty structured value (`[]`, `{}`, and `[:0x:]`) is written the same way
  in both forms.
* A byte array of 32 or fewer bytes is written on a single line; see
  [`bytes`](../../data-model/bytes.md#canonical-output-syntax) for longer ones.
* A hash, which has internal structure (a tag and a payload), is written on a
  single line when its payload is 48 or fewer characters, in both forms; see
  [`hash`](../../data-model/hash.md#canonical-output-syntax) for longer ones.

Neither form writes the [format prefix](#format-prefix) by default. Either may
be asked to (`fvi --write-format=compact,prefixed` or `--write-format=prefixed`
for the simple indented form), in which case each value's text is preceded by
`fval1:` with no space in compact form (`fval1:[1,2]`) and by `fval1:` and a
single space in simple indented form (`fval1: [` and then the indented lines,
or `fval1: 1` for a scalar).

A value with an instance tag outside the type tag syntax, or a hash tag
outside the tag syntax (see [tags](../../data-model/README.md#tags)), has no
FVAL1 text: writing it is an error, and the [`debug` form](../debug.md)
writes it.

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
* A parenthesized remark at the end of a line, such as `(in any order)`, is a
  rule stated in words.

Unless a page says otherwise, whitespace and comments may appear between any
two adjacent items in a definition, but never inside an item that the page
describes as a token.

## Grammar

The whole of FVAL1's syntax, collected from the pages that define it. A
production's rules, which the grammar alone does not state (which items are
tokens, where `_` spacing is allowed, which payloads a primitive form takes,
and so on), are on the page each group of productions comes from, listed
after the grammar.

```
document      ::= topValue*               (exactly one, where a reader asks)
topValue      ::= "fval1:"? value
value         ::= null | undefined | boolean | integer | float | string
                | symbol | bytes | hash | array | record | instance
                | primitiveForm

identifier    ::= alpha (alpha | digit)*        (at most 256 characters)
alpha         ::= "a" | ... | "z" | "A" | ... | "Z"
digit         ::= "0" | ... | "9"
wholeNumber   ::= "0" | nonzeroDigit digit*
version       ::= nonzeroDigit digit*           (at most 10 digits)
nonzeroDigit  ::= "1" | ... | "9"
tag           ::= component ("@" version)?      (at most 10 components)
                | (component ".")+ component "@" version
typeTag       ::= (component ".")* component    (at most 10 components)
                  "@" version
component     ::= alpha (alpha | digit)*        (at most 256 characters)
primitiveForm ::= "##" typeName formPayload
formPayload   ::= "(" value ")" | array | record
typeName      ::= "boolean" | "bytes" | "durationDay" | "durationNsec"
                | "epochDay" | "epochNsec" | "float" | "hash" | "integer"
                | "keyPair" | "null" | "regExp" | "string" | "symbol"
                | "unavailable" | "undefined"

null          ::= "null"
undefined     ::= "undefined"
boolean       ::= "true" | "false"

integer       ::= sign? (decimal | hex | binary)
decimal       ::= "0" | nonzeroDigit digit*
hex           ::= "0" ("x" | "X") hexDigit+
binary        ::= "0" ("b" | "B") ("0" | "1")+
sign          ::= "+" | "-"

float         ::= sign? finite | sign? "infinity" | "nan"
finite        ::= digits "." digits? exponent?
                | "." digits exponent?
                | digits exponent
exponent      ::= ("e" | "E") sign? digits
digits        ::= digit+

string        ::= '"' stringChar* '"'

symbol        ::= "@" symbolName | "@" string
symbolName    ::= identifier ("." identifier)*  (at most 10 identifiers)
                  ("@" version)?

bytes         ::= "[:" (hexBytes | base64Bytes) ":]"
hexBytes      ::= ("0x" | "0X") hexDigit*
base64Bytes   ::= "base64" base64Digit*
hexDigit      ::= "0" | ... | "9" | "a" | ... | "f" | "A" | ... | "F"
base64Digit   ::= "A" | ... | "Z" | "a" | ... | "z" | "0" | ... | "9"
                | "-" | "_"

hash          ::= "[:" tag ":" hashPayload ":]"
hashPayload   ::= hexBytes | base64Bytes | base64Digit*

array         ::= "[" "]" | "[" element ("," element)* "]"
element       ::= value | hole
hole          ::= "void" | "void" "*" integer

record        ::= "{" "}" | "{" property ("," property)* "}"
property      ::= recordKey ":" value
recordKey     ::= tag | wholeNumber | string

instance      ::= "#" typeTag formPayload

epochNsec     ::= "##" "epochNsec" "(" integer ")"
epochDay      ::= "##" "epochDay" "(" integer ")"
durationNsec  ::= "##" "durationNsec" "(" integer ")"
durationDay   ::= "##" "durationDay" "(" integer ")"
keyPair       ::= "##" "keyPair" (keyPairPayload | "(" keyPairPayload ")")
keyPairPayload ::= "{" "algorithm" ":" string ","
                       "publicKey" ":" bytes ","
                       "privateKey" ":" bytes "}"       (in any order)
regExp        ::= "##" "regExp" (regExpPayload | "(" regExpPayload ")")
regExpPayload ::= "{" "source" ":" string ","
                      "flags" ":" string ","
                      "flavor" ":" string "}"           (in any order)
unavailable   ::= "##" "unavailable"
                  (unavailablePayload | "(" unavailablePayload ")")
unavailablePayload ::= "{" "reason" ":" string "}"
                     | "{" "reason" ":" string "," "errorKind" ":" string
                       ("," "errorMessage" ":" string)? "}"   (in any order)
```

The last group, from `epochNsec` on, is the primitive form as it is for each
type that has no direct syntax; `value` reaches each of them through
`primitiveForm`. Every other type may also be written in the primitive form,
with a payload of its own type.

Where each group's productions and rules are defined:

* The document level and the format prefix: [Documents](#documents) above.
* [Identifiers](../../data-model/README.md#identifiers),
  [minimal whole numbers](../../data-model/README.md#minimal-whole-numbers),
  [tags](../../data-model/README.md#tags), and [the primitive
  form](../../data-model/README.md#primitives-and-the-primitive-form): the
  data model's common definitions.
* [`null`](../../data-model/null.md#fval1-syntax),
  [`undefined`](../../data-model/undefined.md#fval1-syntax), and
  [`boolean`](../../data-model/boolean.md#fval1-syntax).
* [`integer`](../../data-model/integer.md#fval1-syntax): signs, prefixes,
  `_` spacing, and leading zeros.
* [`float`](../../data-model/float.md#fval1-syntax): the dot, exponents, `_`
  spacing, and the non-finite values.
* [`string`](../../data-model/string.md#fval1-syntax): the characters a
  `stringChar` may be, escapes, and continuations.
* [`symbol`](../../data-model/symbol.md#fval1-syntax): where an unquoted
  name ends.
* [`bytes`](../../data-model/bytes.md#fval1-syntax): base markers, digits,
  and whitespace.
* [`hash`](../../data-model/hash.md#fval1-syntax): the tag and the payload.
* [`array`](../../data-model/array.md#fval1-syntax): elements and holes.
* [`record`](../../data-model/record.md#fval1-syntax): keys, quoting, and
  duplicates.
* [`instance`](../../data-model/instance.md#fval1-syntax): the tag and the
  payload.
* [`epochNsec`](../../data-model/epochNsec.md#fval1-syntax),
  [`epochDay`](../../data-model/epochDay.md#fval1-syntax),
  [`durationNsec`](../../data-model/durationNsec.md#fval1-syntax),
  [`durationDay`](../../data-model/durationDay.md#fval1-syntax),
  [`keyPair`](../../data-model/keyPair.md#fval1-syntax),
  [`regExp`](../../data-model/regExp.md#fval1-syntax), and
  [`unavailable`](../../data-model/unavailable.md#fval1-syntax): each type's
  payload.

See also:

* [Data model](../../data-model/README.md): the types, with each one's
  syntax, output, and accessors.
* [FVJ1](../fvj1.md): the JSON-based wire format, and how values map onto it.
* [JSON and JSONC](../json.md): plain JSON, with and without comments, and
  how values map onto it, and what cannot.
* [The `debug` output form](../debug.md): a way to write any value at all,
  including those FVAL1 refuses, for a person to read.
* [Flan](../../flan/README.md): the language, and how it extends FVAL1.
* [Errors](../../flan/errors.md): the text of every error, syntax errors
  included.

## References

* [RFC 3629](https://www.rfc-editor.org/rfc/rfc3629) and the Unicode Standard,
  section 3.9: UTF-8 and its well-formedness rules, which the encoding section
  requires.
* The Unicode Standard: code points, surrogates, and the character categories
  the syntax refers to.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md`: the data model
  whose values FVAL1 writes, and sections 2.5.1 through 2.5.3, the tag
  syntaxes it carries.
