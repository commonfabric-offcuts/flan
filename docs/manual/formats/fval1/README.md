FVAL1
=====

FVAL1 is the native text syntax for `FabricValue`s: a strict syntactic
representation of the data model, for writing values as text and for turning
values back into text. It is what `fvi` reads on its input and writes on its
output by default, and what the `fabrival` library parses and produces.

FVAL, short for **Fabric Value** syntax, names the family of formats, with
no version in the name; `fval1` is the current version. A file holding FVAL
text takes the suffix `.fval`, and identifies its version by the `fval1:`
prefix rather than by its suffix, so a future `fval2` could share the suffix.

A `FabricValue` is a piece of data drawn from a fixed set of
[datatypes](./datatypes). That set covers everything representable in JSON, a
handful of additional types that cover further territory available in
JavaScript (such as `undefined`, symbols, byte arrays, and arbitrary-precision
integers), and a general-purpose "instance" type for type-tagged data.

FVAL1 is a syntax for values only. The output forms (compact and simple
indented) are both FVAL1. Navigating within a value, computing a value, and
referring to a variable belong to the [`fvi` language](../../fvi-lang), which
extends FVAL1.

FVAL1 looks a lot like JSON and JavaScript, and the resemblance is
intentional. The differences are intentional too. This syntax is its own
thing, and where it diverges (for example, `\u{...}` string escapes, `_`
spacing in numbers, `void` array holes, `#`-tagged instances, `##` primitive
forms, or the `[# ... #]` delimiters), the divergence is by design rather than
by accident.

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
  write one in a [`string`](./datatypes/string.md) is a `\u{...}` escape;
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

## Output forms

Any value can be converted back to text. Two output forms are defined. The
output for a given value in a given form is fully determined, so every
implementation produces exactly the same text, and the text does not depend on
how the value was originally written (spacing, comments, quoting choices, and
alternate number spellings are all normalized away).

* **Compact single-line form** is always output as a single line, and omits
  all spaces other than those in quoted strings.
* **Simple indented form** represents unstructured values (and "barely
  structured" values, i.e. symbols) the same as compact form. Structured values
  are represented with the opening indicator ending the line it started on,
  followed by each element starting a new line, and finally the closing
  indicator on its own line. Each layer of structure nesting increases the
  indentation by the defined indentation amount (which is fixed at two spaces,
  as of this writing).

There are two refinements to the "structured means multiple lines" rule of the
simple indented form:

* An empty structured value (`[]`, `{}`, and `[#0x#]`) is written the same way
  in both forms.
* A hash of 48 or fewer payload characters is written on a single line, in
  both forms; see [`hash`](./datatypes/hash.md) for longer ones.

Neither form writes the [format prefix](#format-prefix) by default. Either may
be asked to (`fvi --write-format=compact,prefixed` or `--write-format=prefixed`
for the simple indented form), in which case each value's text is preceded by
`fval1:` with no space in compact form (`fval1:[1,2]`) and by `fval1:` and a
single space in simple indented form (`fval1: [` and then the indented lines,
or `fval1: 1` for a scalar).

Each [datatype](./datatypes) page spells out the output of its type in detail,
including the rules for which of several possible spellings is the one used.

## Notation

The syntax sections of the datatype pages use a lightweight BNF:

* `name ::= ...` defines a syntactic form, which other definitions can then
  refer to by name.
* `"text"` is literal text.
* `a b` is `a` followed by `b`.
* `a | b` is either `a` or `b`.
* `a?` is zero or one `a`; `a*` is zero or more; `a+` is one or more.
* Parentheses group.
* `value` refers to the syntax of any value of any type.

Unless a page says otherwise, whitespace and comments may appear between any two
adjacent items in a definition, but never inside an item that the page
describes as a token.

Contents:

* [Datatypes](./datatypes): the syntax and output of each type.

See also:

* [FVJ1](../fvj1.md): the JSON-based wire format, and how values map onto it.
* [JSON and JSONC](../json.md): plain JSON, with and without comments, and
  how values map onto it, and what cannot.
* [The `debug` output form](../debug.md): a way to write any value at all,
  including those FVAL1 refuses, for a person to read.
* [The `fvi` language](../../fvi-lang): expressions, and how the language
  extends FVAL1.
* [Hashing](../../hashing.md): `.hash` and `.hashUsing()`, and the `fid1`
  algorithm.
* [Errors](../../errors.md): the text of every error, syntax errors
  included.

## References

* [RFC 3629](https://www.rfc-editor.org/rfc/rfc3629) and the Unicode Standard,
  section 3.9: UTF-8 and its well-formedness rules, which the encoding section
  requires.
* The Unicode Standard: code points, surrogates, and the character categories
  the syntax refers to.
