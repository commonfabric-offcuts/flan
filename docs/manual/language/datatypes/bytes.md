Types: `bytes`
==============

A `bytes` value (a/k/a byte array, byte buffer, or byte string) is an ordered
sequence of zero or more bytes, each an integer in the range 0 through 255.
Bytes are addressed by zero-based index. It corresponds to JavaScript's
`Uint8Array`.

## Syntax

```
bytes    ::= "(:" "0x" byte* ":)"
byte     ::= hexDigit hexDigit
hexDigit ::= "0" | ... | "9" | "a" | ... | "f" | "A" | ... | "F"
```

* The content is a sequence of zero or more two-hex-digit bytes, in order.
  Lower and upper case are both accepted.
* Each `byte` is a token: both hex digits of a byte must be adjacent. An odd
  number of hex digits (`(:0x123:)`) is a syntax error, as is anything other
  than whitespace between bytes (`(:0x12,34:)` and `(:0x 12_34 :)` are both
  syntax errors).
* Whitespace is allowed at byte boundaries, including between `(:` and `0x`
  and before `:)`. It is for clarity only and is not significant.
* `0x` is a token: `(: 0 x ... :)` is not a byte array.

Examples:

```
(:0x:)
(:0x12345678:)
(: 0x 01ab9927 5678 :)
(: 0X 01AB9927 5678 :)
```

Note that this syntax shares its `(: ... :)` delimiters with
[`instance`](instance.md). There is no ambiguity, because `0x` starts with a
digit and so can never be an instance's unquoted type tag.

Like every primitive, a `bytes` can also be written in the long-hand
[primitive form](README.md#primitives-and-the-primitive-form), which names the
type and then gives the value as its payload: `(= bytes: (: 0x 01ab :) =)`. This
spelling is never used on output.

### Output forms

* An empty byte array is always represented as `(:0x:)`, no matter the output
  form.
* Alpha hex digits are always lower case.
* In compact form, there are no internal spaces: `(:0x01ab99275678:)`.
* In simple indented form, with 16 bytes or fewer: on a single line, as
  `(: 0x`, the content with a space every four bytes, and `:)`, all separated
  by single spaces.
* In simple indented form, with more than 16 bytes:
  * `(: 0x` on its own line.
  * Content lines at one deeper indentation level, with up to 16 bytes per
    line and a space every four bytes.
  * `:)` on its own line.

```
$ fvi <<<'(:0x 1234 5678 9a:)'
(: 0x 12345678 9a :)

$ fvi <<<'(: 0x 000102030405060708090a0b0c0d0e0f 10111213 :)'
(: 0x
  00010203 04050607 08090a0b 0c0d0e0f
  10111213
:)

$ fvi --write-format=compact <<<'(: 0x 01AB 99 27 :)'
(:0x01ab9927:)
```

## Accessors

* `.type` -- `"bytes"`.
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../hashing.md).
* `[index]` -- Gets the byte at the given zero-based index, as an integer in
  the range 0 through 255. An index that is negative or at or beyond the length
  is an error.
* `.length` -- Gets the length in bytes.
* `.size` -- Also gets the length in bytes (the same as `.length`).

```
$ fvi 'value[1]' <<<'(: 0x 00ff10 :)'
255

$ fvi 'value.length' <<<'(: 0x 00ff10 :)'
3
```
