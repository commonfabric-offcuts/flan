Types: `hash`
=============

## Overview and semantics

A `hash` is the general form for cryptographic hashes and similar digests. It
pairs an **algorithm tag**, which says what kind of hash it is (`sha256`,
`md5`, and so on), with a **payload**, which is the hash value itself as a
non-empty sequence of bytes. It corresponds to `FabricHash` in the Common
Fabric [`labs`](https://github.com/commonfabric/labs) project's data model.

The data model attaches no meaning to a tag as such: a hash with any tag is a
value. The tags of the algorithms that [hashing](./hashing.md) defines,
`fid1` and `sha256`, are what it produces; for any other tag, it is up to the
producer and consumer of a value to agree on what it denotes. By convention a
tag with no prefix is reserved for the algorithms the data model's
specifications define (`fid1`, `sha256`), so any other algorithm's tag has a
prefix, and with it a version (see [tags in
interchange](README.md#tags-in-interchange)).

## FVAL1 syntax

```
hash        ::= "[:" tag ":" hashPayload ":]"
hashPayload ::= hexBytes | base64Bytes | base64Digit*
```

* The algorithm tag is in the [tag syntax](README.md#tags), written unquoted
  (`fid1`, `sha256`, `com.example.digest@2`), and immediately followed by the
  `:`. FVAL1 reads a hash only if its tag is in the tag syntax: any other tag
  is a syntax error (``Hash tag `<tag>` is outside the FVAL1 tag syntax.``).
* The payload is the hash's bytes as digits in a base, optionally introduced
  by a **base marker**, `0x` for hex or `base64` for URL-safe base64, exactly
  as in a [`bytes`](bytes.md) value; with no marker, the digits are base64.
  A marker is a token which must be followed by whitespace (`[:fid1:0x
  0102:]`, never `[:fid1:0x0102:]`); whitespace is otherwise allowed anywhere
  between digits.
* Base64 digits use the alphabet `A`-`Z`, `a`-`z`, `0`-`9`, `-`, and `_`. The
  standard base64 characters `+` and `/` are syntax errors, as is `=`
  padding. The digits must be canonical: any leftover bits in the final digit
  must be zero (e.g. `AB` is a syntax error, whereas `AA` is fine), and a
  count of digits that is 1 more than a multiple of 4 can never be valid.
* The payload must be non-empty: at least one byte, so at least two base64
  digits or two hex digits.
* The delimiters `[:` and `:]` are each one token, the same ones a
  [`bytes`](bytes.md) value uses, so nothing may come between their two
  characters.

Examples:

```
[: sha256: n4bQgYhMfWWaL-qgxVrQFaO_TxsrC4Is0V1sFbDwCgg :]
[: md5: CY9rzUYh03PK3k6DJie09g :]
[: goodHash7: AAECAwQFBgcI :]
[: goodHash7: base64 AAEC AwQF BgcI :]
[: goodHash7: 0x 00010203 04050607 08 :]
[: com.example.digest@2: AA :]
[:x:AA:]
```

```
$ fvi <<<'[: "abc def": AA :]'
fvi: stdin:1:4: Hash tag `"abc def"` is outside the FVAL1 tag syntax.
```

Like every primitive, a `hash` can also be written in the long-hand
[primitive form](README.md#primitives-and-the-primitive-form), which names the
type and then gives the value as its payload:
`##hash([: md5: CY9rzUYh03PK3k6DJie09g :])`.

## Canonical output syntax

* The algorithm tag is written as it is. FVAL1 writes a hash only if its tag
  is in the tag syntax, none of which needs quoting; writing any other is an
  error (``Cannot write the hash tag `<tag>` as FVAL1.``), and the
  [`debug` form](../formats/debug.md) writes it, quoted where the unquoted
  syntax does not fit.
* The payload is always base64 with no marker, whichever base it was written
  in. The primitive form is never written.
* In compact form there are no spaces: `[:tag:payload:]`.
* In simple indented form, with a payload of 48 characters or fewer: on a
  single line, a single space separating the parts, as in `[: tag: payload :]`.
* In simple indented form, with a payload of more than 48 characters:
  * `[: tag:` on its own line.
  * Payload lines at one deeper indentation level, with up to 48 characters
    per line.
  * `:]` on its own line.

```
$ fvi <<<$'
  [: goodHash7: AAECAwQFBgcI :]
  [: a.digest@1: 0x 000102030405060708  :]'
[: goodHash7: AAECAwQFBgcI :]
[: a.digest@1: AAECAwQFBgcI :]

$ fvi --write-format=compact <<<'[: goodHash7: AAECAwQFBgcI :]'
[:goodHash7:AAECAwQFBgcI:]

$ fvi --no-read '[: "abc def": AA :]'
fvi: Cannot write the hash tag `abc def` as FVAL1.
```

## Flan syntax

Flan extends the FVAL1 syntax of a hash in its tag and its payload:

```
hash ::= "[:" (tag | part) ":" (hashPayload | part) ":]"
tag  ::= (component ".")* component ("@" version)? | string
```

* The tag may be outside the tag syntax: an unquoted tag with prefixes and
  no version (`com.example.digest`), or an arbitrary double-quoted
  [`string`](string.md) (`"abc def"`, `""`), whose content is the tag. Such a
  hash is a value like any other, but FVAL1 cannot write it.
* The tag may be a [part](../flan/README.md#expressions), a parenthesized
  expression, which makes the hash a construction. It takes a
  [`symbol`](symbol.md), whose string is the tag, and any symbol will do:
  whether the tag fits the tag syntax matters only when the value is written
  in a format that requires it.
* The payload may be a part, which takes a `bytes` value that is not empty;
  its length is not otherwise checked. The payload as a whole is the
  position, so `[: fid1: (b) :]` is a construction, but `[: fid1: 0x (b) :]`
  is a syntax error.
* The payload of a `##hash` primitive form may be an expression, as for every
  [primitive form](../flan/README.md#expressions), whose result must be a
  `hash`.

A part of the wrong type is a runtime error, as is an empty payload (``In
hash payload `([: 0x :])`: Hash payload must be non-empty.``).

```
$ fvi --no-read --write-format=compact '[: (@sha256): ([: 0x 0102 :]) :]'
[:sha256:AQI:]

$ fvi --no-read --write-format=debug '[: com.example.digest: AA :]'
[: com.example.digest: AA :]
```

## Accessors

Besides the [universal accessors](README.md#universal-accessors), under which
a hash's `.type` is `@hash`, a hash has:

* `.tag` -- Gets the algorithm tag, as a [`symbol`](symbol.md) whose string is
  the algorithm name; `.tag.string` gets that name as a string.
* `.bytes` -- Gets the payload, as a byte array.

```
$ fvi 'value.tag' <<<'[: goodHash7: AAECAwQFBgcI :]'
@goodHash7

$ fvi 'value.tag.string' <<<'[: fid1: AAECAwQFBgcI :]'
"fid1"

$ fvi 'value.bytes' <<<'[: goodHash7: AAECAwQFBgcI :]'
[: 0x 00010203 04050607 08 :]

$ fvi 'value.bytes.length' <<<'[: goodHash7: AAECAwQFBgcI :]'
9
```

A hash has no `.length`, `.size`, `.payload`, or bracket access; use `.bytes`
and then access the resulting byte array.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.4.9:
  `FabricHash`; and sections 2.5.1 through 2.5.3: the general tag syntax of
  an algorithm tag in the interchange formats, and the convention reserving a
  tag with no prefix for the algorithms the specifications define.
* The same project's `docs/specs/space-model-formal-spec/2-hash-byte-format.md`:
  the `fid1` algorithm (see the [hashing](./hashing.md) page).
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: the base64url
  payload form.
* FIPS 180-4: SHA-256, the digest of the `sha256` algorithm (see the
  [hashing](./hashing.md) page).
