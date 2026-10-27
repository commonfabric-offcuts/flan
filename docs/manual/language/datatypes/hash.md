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
hash      ::= "(#" tag ":" payload "#)"
tag       ::= identifier | string
payload   ::= base64url | bytes
base64url ::= base64Char+
```

* The algorithm tag can be unquoted if it is a valid
  [identifier](README.md#identifiers); otherwise it must be double-quoted as a
  [`string`](string.md) (including the empty string, though that is not
  expected to be useful in practice).
* The payload is taken to be base64url-encoded if unmarked, or hex bytes if
  written as a [`bytes`](bytes.md) literal (including its `(: 0x ... :)`
  delimiters).
* An unmarked payload is a token, using the base64url alphabet `A`-`Z`,
  `a`-`z`, `0`-`9`, `-`, and `_`. The standard base64 characters `+` and `/`
  are syntax errors, as is `=` padding.
* The payload must be non-empty: at least one byte, so at least two base64url
  characters.
* Base64url payloads must be canonical: any leftover bits in the final
  character must be zero (e.g. `AB` is a syntax error, whereas `AA` is fine).
  A length that is 1 more than a multiple of 4 can never be valid.

Examples:

```
(# sha256: n4bQgYhMfWWaL-qgxVrQFaO_TxsrC4Is0V1sFbDwCgg #)
(# md5: CY9rzUYh03PK3k6DJie09g #)
(# goodHash7: AAECAwQFBgcI #)
(# goodHash7: (: 0x 00010203 04050607 08 :) #)
(# "sha-512/256": AA #)
(#x:AA#)
```

Like every primitive, a `hash` can also be written in the long-hand
[primitive form](README.md#primitives-and-the-primitive-form), which names the
type and then gives the value as its payload:
`(= hash: (# md5: CY9rzUYh03PK3k6DJie09g #) =)`. This spelling is never used on
output.

### Output forms

* Always a single line, no matter the output form. This is the one type with
  internal structure that is never spread across lines in simple indented form.
* The algorithm tag is only quoted if necessary (that is, if it is not an
  identifier).
* The payload is always base64url, whether it was written that way or as a
  bytes literal.
* In simple indented form, a single space separates the parts, as in
  `(# tag: payload #)`. In compact form there are no spaces: `(#tag:payload#)`.

```
$ fvi <<<$'
  (# goodHash7: AAECAwQFBgcI #)
  (# "abc def": (: 0x000102030405060708 :) #)'
(# goodHash7: AAECAwQFBgcI #)
(# "abc def": AAECAwQFBgcI #)

$ fvi --write-format=compact <<<'(# "goodHash7": AAECAwQFBgcI #)'
(#goodHash7:AAECAwQFBgcI#)
```

## Accessors

* `.type` -- `"hash"`.
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../hashing.md).
* `.tag` -- Gets the algorithm tag, as a string.
* `.bytes` -- Gets the payload, as a byte array.

```
$ fvi 'value.tag' <<<'(# goodHash7: AAECAwQFBgcI #)'
"goodHash7"

$ fvi 'value.bytes' <<<'(# goodHash7: AAECAwQFBgcI #)'
(: 0x
  00010203 04050607 08
:)

$ fvi 'value.bytes.length' <<<'(# goodHash7: AAECAwQFBgcI #)'
9
```

A hash has no `.length`, `.size`, `.payload`, or bracket access; use `.bytes`
and then access the resulting byte array.
