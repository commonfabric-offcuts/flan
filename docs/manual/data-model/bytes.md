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
bytes       ::= "#" base "[" byteDigits "]"
base        ::= "0x" | "0b64"
byteDigits  ::= hexDigit* | base64Digit*
hexDigit    ::= "0" | ... | "9" | "a" | ... | "f" | "A" | ... | "F"
base64Digit ::= "A" | ... | "Z" | "a" | ... | "z" | "0" | ... | "9" | "-" | "_"
```

A byte array is a `#`, a **base**, and the digits of the bytes in that base,
in brackets: `#0x[01ab]` in hex, and `#0b64[AQID]` in base64. A
[`hash`](hash.md) is written in the same form, with its tag and a `:` before
the digits, and these rules for the base and the digits are a hash's too.

* The base is `0x` for hex or `0b64` for base64, in lowercase, right after
  the `#` with no whitespace or comment between, as an instance's tag follows
  its `#`. A tag begins with a letter, so a `#` followed by a digit always
  begins a base, and a base other than these two is a syntax error
  (``Invalid base: `<base>`.``): `#0X[01]`, `#0B64[AQ]`, and `#0b[01]` are
  errors.
* Whitespace and comments between the base and the `[` are optional, as
  between an instance's tag and its bracket: `#0x[01]` and `#0x [01]` are
  the same.
* In hex, each byte is two digits, in either case. The digits are taken
  together, so they must be even in number however they are spaced:
  `#0x[1 2]` is the byte `0x12`, and `#0x[123]` is a syntax error.
* In base64, the digits are the URL-safe base64 encoding of the bytes, taken
  together: the alphabet `A`-`Z`, `a`-`z`, `0`-`9`, `-`, and `_` only (the
  standard base64 characters `+` and `/` are syntax errors), with no `=`
  padding, any leftover bits in the final digit zero (`AA` is fine, and `AB`
  is a syntax error), and a count of digits never one more than a multiple
  of four.
* Whitespace and comments may come anywhere among the digits, before the
  first, and after the last; they are for clarity only. Nothing else may
  separate digits: `#0x[12,34]` and `#0x[12_34]` are syntax errors.
* With no digits, the value is the empty byte array: `#0x[]` and `#0b64[]`.
* A `:` after the first run of digits (and any whitespace and comments) makes
  that run a hash's tag, and the value a [`hash`](hash.md#fval1-syntax). A
  `:` anywhere else among the digits is a syntax error.

Examples:

```
#0x[]
#0x[12345678]
#0x [12345678]
#0x [01ab9927 5678]
#0x [01AB9927 5678]
#0b64 [AauZJ1Z4]
#0b64 [Aau ZJ1 Z4]
#0x [
  01ab9927 // Some bytes.
  5678
]
```

## Canonical output syntax

* Output is always in hex, whichever base the input used, with alpha hex
  digits in lower case.
* In compact form there is no whitespace: `#0x[01ab99275678]`, and `#0x[]`
  for the empty byte array.
* In simple indented form, a space separates the base from the `[`, as it
  separates an instance's tag from its array payload, and none comes just
  inside the brackets. With 32 bytes or fewer, the value is on a single line,
  with a space every four bytes: `#0x [01ab9927 5678]`, and `#0x []` for the
  empty byte array.
* In simple indented form, with more than 32 bytes:
  * `#0x [` ending the first line.
  * Content lines at one deeper indentation level, with up to 32 bytes per
    line and a space every four bytes.
  * `]` on its own line.

```
$ fvi <<<'#0x[1234 5678 9a]'
#0x [12345678 9a]

$ fvi <<<'#0b64 [AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCU]'
#0x [
  00010203 04050607 08090a0b 0c0d0e0f 10111213 14151617 18191a1b 1c1d1e1f
  20212223 2425
]

$ fvi --write-format=compact <<<'#0x [01AB 99 27]'
#0x[01ab9927]
```

## Flan syntax

Flan adds one thing: the payload of a `##bytes` primitive form may be an
expression, as for every [primitive form](../flan/README.md#expressions),
which makes it a construction. Its result must be a `bytes` value, and
anything else is a runtime error. Nothing inside the brackets of a byte array
is a value position: its digits are never a part, and a `(` among them is a
syntax error.

```
$ fvi '##bytes(value.bytes)' <<<'#0b64[fid1:AAEC]'
#0x [000102]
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
$ fvi 'value[1]' <<<'#0x [00ff10]'
255

$ fvi 'value.length' <<<'#0x [00ff10]'
3
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.4.10:
  `FabricBytes`.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: the base64url
  alphabet the `0b64` base uses, unpadded.
