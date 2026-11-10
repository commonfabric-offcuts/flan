Types: `bytes`
==============

## Overview and semantics

A `bytes` value (a/k/a byte array, byte buffer, or byte string) is an ordered
sequence of zero or more bytes, each an integer in the range 0 through 255.
Bytes are addressed by zero-based index. It corresponds to JavaScript's
`Uint8Array`, and to `FabricBytes` in the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model.

## FVAL1 syntax

```
bytes       ::= "[:" (hexBytes | base64Bytes) ":]"
hexBytes    ::= ("0x" | "0X") hexDigit*
base64Bytes ::= "base64" base64Digit*
hexDigit    ::= "0" | ... | "9" | "a" | ... | "f" | "A" | ... | "F"
base64Digit ::= "A" | ... | "Z" | "a" | ... | "z" | "0" | ... | "9" | "-" | "_"
```

* The content is a **base marker**, `0x` (or `0X`) or `base64`, followed by the
  digits of the bytes in that base: two hex digits per byte, in either case, or
  the URL-safe base64 encoding of the bytes.
* A base marker is a token, and whitespace is required between it and the
  first digit, even when nothing else in the value is spaced: `[:0x 0102:]`
  and `[:base64 AQID:]` are byte arrays, while `[:0x0102:]`, `[:base64AQID:]`,
  `[: 0 x 0102 :]`, and `[: base 64 AQID :]` are syntax errors.
* Whitespace is otherwise allowed anywhere between digits (so `[: 0x 0102
  0304 :]` and `[: base64 AQ ID :]` are fine), and between `[:` and the
  marker and before `:]`. It is for clarity only and is not significant.
* The hex digits, taken together, must be even in number: `[: 0x 123 :]` is a
  syntax error, while `[: 0x 1 2 :]` is the byte `0x12`. Anything other than
  whitespace between digits (`[:0x 12,34:]`, `[:0x 12_34 :]`) is a syntax
  error.
* The base64 digits follow the rules of the [`hash`](hash.md) payload, which
  shares this encoding: the URL-safe alphabet only (`+` and `/` are syntax
  errors), no `=` padding, leftover bits in the final digit zero, and a
  count of digits never one more than a multiple of four.
* With no digits after the marker, the value is the empty byte array:
  `[:0x:]`, `[:base64:]`, and, whitespace being allowed, `[: 0x :]`.

Examples:

```
[:0x:]
[:0x 12345678:]
[: 0x 12345678 :]
[: 0x 01ab9927 5678 :]
[: 0X 01AB9927 5678 :]
[: base64 AauZJ1Z4 :]
[: base64 Aau ZJ1 Z4 :]
```

This syntax shares its `[: ... :]` delimiters with [`hash`](hash.md). There
is no ambiguity: a hash begins with a tag and a colon, and `0x` cannot be a
tag. `base64` can be, so `[: base64: AQID :]` is a hash with the tag `base64`,
while `[: base64 AQID :]` is a byte array; what follows the word decides. The
`:` that begins the closing `:]` is not a tag's colon, so `[: base64 :]` and
`[:base64:]` are the empty byte array.

Like every primitive, a `bytes` can also be written in the long-hand
[primitive form](README.md#primitives-and-the-primitive-form), which names the
type and then gives the value as its payload: `##bytes([: 0x 01ab :])`.

## Canonical output syntax

* An empty byte array is always written as `[:0x:]`, no matter the output
  form.
* Output is always in hex, whichever base the input used, with alpha hex
  digits in lower case. The primitive form is never written.
* In compact form, the only internal space is the one that must follow the
  marker: `[:0x 01ab99275678:]`.
* In simple indented form, with 32 bytes or fewer: on a single line, as
  `[: 0x`, the content with a space every four bytes, and `:]`, all separated
  by single spaces.
* In simple indented form, with more than 32 bytes:
  * `[: 0x` on its own line.
  * Content lines at one deeper indentation level, with up to 32 bytes per
    line and a space every four bytes.
  * `:]` on its own line.

```
$ fvi <<<'[:0x 1234 5678 9a:]'
[: 0x 12345678 9a :]

$ fvi <<<'[: base64 AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCU :]'
[: 0x
  00010203 04050607 08090a0b 0c0d0e0f 10111213 14151617 18191a1b 1c1d1e1f
  20212223 2425
:]

$ fvi --write-format=compact <<<'[: 0x 01AB 99 27 :]'
[:0x 01ab9927:]
```

## Flan syntax

Flan adds one thing: the payload of a `##bytes` primitive form may be an
expression, as for every [primitive form](../flan/README.md#expressions),
which makes it a construction. Its result must be a `bytes` value, and
anything else is a runtime error. Nothing inside a `[: ... :]` byte array is
a value position: its digits are never a part, and a `(` among them is a
syntax error.

```
$ fvi '##bytes(value.bytes)' <<<'[: fid1: AAEC :]'
[: 0x 000102 :]
```

## Accessors

Besides the [universal accessors](README.md#universal-accessors), under which
a byte array's `.type` is `@bytes`, a byte array has:

* `[index]` -- Gets the byte at the given zero-based index, as an integer in
  the range 0 through 255. An index that is negative or at or beyond the length
  is an error, and so is a key that is not an integer.
* `.length` -- Gets the length in bytes.
* `.size` -- Also gets the length in bytes (the same as `.length`).

```
$ fvi 'value[1]' <<<'[: 0x 00ff10 :]'
255

$ fvi 'value.length' <<<'[: 0x 00ff10 :]'
3
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.4.10:
  `FabricBytes`.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: the base64url
  alphabet the `base64` marker uses, unpadded.
