Types: `hash`
=============

A `hash` is the general form for cryptographic hashes and similar digests. It
pairs an **algorithm tag**, which says what kind of hash it is (`sha256`,
`md5`, and so on), with a **payload**, which is the hash value itself as a
sequence of bytes.

The language attaches no meaning to any particular tag. It is up to the
producer and consumer of a value to agree on what `sha256` (or anything else)
denotes.

## Syntax

```
hash    ::= "[#" tag ":" payload "#]"
tag     ::= identifier | string
payload ::= ("0x" hexDigit*) | ("base64" base64Digit*) | base64Digit*
```

* The algorithm tag can be unquoted if it is a valid
  [identifier](README.md#identifiers); otherwise it must be double-quoted as a
  [`string`](string.md) (including the empty string, though that is not
  expected to be useful in practice).
* The payload is the hash's bytes as digits in a base, optionally introduced
  by a **base marker**, `0x` for hex or `base64` for URL-safe base64, exactly
  as in a [`bytes`](bytes.md) value; with no marker, the digits are base64.
  A marker is a token which must be followed by whitespace (`[#fid1:0x
  0102#]`, never `[#fid1:0x0102#]`); whitespace is otherwise allowed anywhere
  between digits.
* Base64 digits use the alphabet `A`-`Z`, `a`-`z`, `0`-`9`, `-`, and `_`. The
  standard base64 characters `+` and `/` are syntax errors, as is `=`
  padding. The digits must be canonical: any leftover bits in the final digit
  must be zero (e.g. `AB` is a syntax error, whereas `AA` is fine), and a
  count of digits that is 1 more than a multiple of 4 can never be valid.
* The payload must be non-empty: at least one byte, so at least two base64
  digits or two hex digits.

Examples:

```
[# sha256: n4bQgYhMfWWaL-qgxVrQFaO_TxsrC4Is0V1sFbDwCgg #]
[# md5: CY9rzUYh03PK3k6DJie09g #]
[# goodHash7: AAECAwQFBgcI #]
[# goodHash7: base64 AAEC AwQF BgcI #]
[# goodHash7: 0x 00010203 04050607 08 #]
[# "sha-512/256": AA #]
[#x:AA#]
```

Like every primitive, a `hash` can also be written in the long-hand
[primitive form](README.md#primitives-and-the-primitive-form), which names the
type and then gives the value as its payload:
`[: /hash: [# md5: CY9rzUYh03PK3k6DJie09g #] :]`. This spelling is never used on
output.

### Output forms

* The algorithm tag is only quoted if necessary (that is, if it is not an
  identifier).
* The payload is always base64 with no marker, whichever base it was written
  in.
* In compact form there are no spaces: `[#tag:payload#]`.
* In simple indented form, with a payload of 48 characters or fewer: on a
  single line, a single space separating the parts, as in `[# tag: payload #]`.
* In simple indented form, with a payload of more than 48 characters:
  * `[# tag:` on its own line.
  * Payload lines at one deeper indentation level, with up to 48 characters
    per line.
  * `#]` on its own line.

```
$ fvi <<<$'
  [# goodHash7: AAECAwQFBgcI #]
  [# "abc def": 0x 000102030405060708  #]'
[# goodHash7: AAECAwQFBgcI #]
[# "abc def": AAECAwQFBgcI #]

$ fvi --write-format=compact <<<'[# "goodHash7": AAECAwQFBgcI #]'
[#goodHash7:AAECAwQFBgcI#]
```

## Accessors

* `.type` -- `"hash"`.
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../hashing.md).
* `.tag` -- Gets the algorithm tag, as a string.
* `.bytes` -- Gets the payload, as a byte array.

```
$ fvi 'value.tag' <<<'[# goodHash7: AAECAwQFBgcI #]'
"goodHash7"

$ fvi 'value.bytes' <<<'[# goodHash7: AAECAwQFBgcI #]'
[# 0x
  00010203 04050607 08
#]

$ fvi 'value.bytes.length' <<<'[# goodHash7: AAECAwQFBgcI #]'
9
```

A hash has no `.length`, `.size`, `.payload`, or bracket access; use `.bytes`
and then access the resulting byte array.

## References

* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: the base64url
  payload form.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/2-hash-byte-format.md`: the `fid1`
  algorithm (see the manual's hashing page).
