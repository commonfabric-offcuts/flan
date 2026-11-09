Types: `hash`
=============

A `hash` is the general form for cryptographic hashes and similar digests. It
pairs an **algorithm tag**, which says what kind of hash it is (`sha256`,
`md5`, and so on), with a **payload**, which is the hash value itself as a
sequence of bytes.

FVAL1 attaches no meaning to a tag as such: a hash with any tag is a value.
The tags of the algorithms that [hashing](../../../hashing.md) defines,
`fid1` and `sha256`, are what it produces; for any other tag, it is up to the
producer and consumer of a value to agree on what it denotes.

## Syntax

```
hash    ::= "[#" tag ":" payload "#]"
tag     ::= (component ".")* component ("@" version)?
version ::= [1-9] [0-9]*
payload ::= ("0x" hexDigit*) | ("base64" base64Digit*) | base64Digit*
```

* The algorithm tag fits the general **tag syntax** of the interchange
  formats, `(<prefix>.)*<name>(@<version>)?`, written unquoted: each prefix
  and the name is an ASCII letter followed by ASCII letters and digits (any
  case), and the version is optional on a tag with no prefix and required on
  one with a prefix (`fid1`, `sha256`, `com.example.digest@2`). An
  [instance tag](instance.md#syntax) is the case of this syntax that always
  has a version, a type tag; an algorithm tag names an algorithm rather than
  a type, and needs none. By convention a tag with no prefix is reserved for
  the algorithms the data model's specifications define (`fid1`, `sha256`),
  so any other algorithm's tag has a prefix, and with it a version. In a
  program (the `fvi` language syntax) the tag may also be an unquoted tag
  with prefixes and no version or an arbitrary double-quoted
  [`string`](string.md). FVAL1 reads and writes a hash only if its tag fits
  the tag syntax, unquoted: as FVAL1 input any other tag is a syntax error
  (``Hash tag `<tag>` is outside the FVAL1 tag syntax.``), and the
  [`debug` form](../../debug.md) writes any.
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
* `[#` is one token wherever it appears, the opener of a hash or a
  [`bytes`](bytes.md) value. So `[#Abc@1(1)]` is read as a hash whose tag
  `Abc@1` lacks its `:` (a syntax error), not as an array holding an
  [`instance`](instance.md); that array is written with whitespace after its
  `[`, `[ #Abc@1(1)]`, which is how the writers write it. The same goes for
  a [primitive form](README.md#primitives-and-the-primitive-form):
  `[##epochDay(7)]` is `[#` and then a stray `#` (a syntax error), and the
  array is `[ ##epochDay(7)]`.

Examples:

```
[# sha256: n4bQgYhMfWWaL-qgxVrQFaO_TxsrC4Is0V1sFbDwCgg #]
[# md5: CY9rzUYh03PK3k6DJie09g #]
[# goodHash7: AAECAwQFBgcI #]
[# goodHash7: base64 AAEC AwQF BgcI #]
[# goodHash7: 0x 00010203 04050607 08 #]
[# com.example.digest@2: AA #]
[#x:AA#]
```

Like every primitive, a `hash` can also be written in the long-hand
[primitive form](README.md#primitives-and-the-primitive-form), which names the
type and then gives the value as its payload:
`##hash([# md5: CY9rzUYh03PK3k6DJie09g #])`. This spelling is never used on
output.

### Output forms

* The algorithm tag is written as it is: FVAL1 writes only tags in the tag
  syntax, none of which needs quoting. (The [`debug` form](../../debug.md)
  quotes a tag that does not fit the unquoted syntax.)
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
  [# a.digest@1: 0x 000102030405060708  #]'
[# goodHash7: AAECAwQFBgcI #]
[# a.digest@1: AAECAwQFBgcI #]

$ fvi --write-format=compact <<<'[# goodHash7: AAECAwQFBgcI #]'
[#goodHash7:AAECAwQFBgcI#]

$ fvi <<<'[# "abc def": AA #]'
fvi: stdin:1:4: Hash tag `"abc def"` is outside the FVAL1 tag syntax.

$ fvi --no-read '[# "abc def": AA #]'
fvi: Cannot write the hash tag `abc def` as FVAL1.
```

## Accessors

These accessors belong to the [`fvi` language](../../../fvi-lang), not to
FVAL1.

* `.type` -- `@hash`.
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../../../hashing.md).
* `.tag` -- Gets the algorithm tag, as a [`symbol`](symbol.md) whose string is
  the algorithm name; `.tag.string` gets that name as a string.
* `.bytes` -- Gets the payload, as a byte array.

```
$ fvi 'value.tag' <<<'[# goodHash7: AAECAwQFBgcI #]'
@goodHash7

$ fvi 'value.tag.string' <<<'[# fid1: AAECAwQFBgcI #]'
"fid1"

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
* The same project's `docs/specs/space-model-formal-spec/1-fabric-values.md`
  sections 1.4.9 and 2.5.1 through 2.5.3: the general tag syntax of an
  algorithm tag in the interchange formats, and the convention reserving a
  tag with no prefix for the algorithms the specifications define.
* FIPS 180-4: SHA-256, the digest of the `sha256` algorithm (see the
  manual's hashing page).
