Types: `hash`
=============

## Overview and semantics

A `hash` is the general form for cryptographic hashes and similar digests. It
pairs an **algorithm tag**, which says what kind of hash it is (`sha256`,
`md5`, and so on), with a **payload**, which is the hash value itself as a
sequence of zero or more bytes. It corresponds to `FabricHash` in the Common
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
hash ::= "#" base "[" tag ":" byteDigits "]"
```

A hash is written in the form of a [`bytes`](bytes.md) value, with its
algorithm tag and a `:` before the digits of its payload:
`#0b64[fid1:AQID]` in base64, and `#0x[fid1:010203]` in hex. The base and
the digits follow the rules of a byte array (see
[`bytes`](bytes.md#fval1-syntax)), and the payload may be empty:
`#0b64[fid1:]` is a hash of no bytes.

* The algorithm tag is in the [tag syntax](README.md#tags), written unquoted
  (`fid1`, `sha256`, `com.example.digest@2`). FVAL1 reads a hash only if its
  tag is in the tag syntax: any other tag, quoted or not, is a syntax error
  (``Hash tag `<tag>` is outside the FVAL1 tag syntax.``), as for an
  [`instance`](instance.md).
* Whitespace and comments may come between the `[` and the tag, and between
  the tag and the `:`, as between a [`record`](record.md)'s key and its `:`:
  `#0b64[fid1:AQID]` and `#0b64 [ fid1 : AQID ]` are the same.
* What comes first inside the brackets tells a hash from a byte array: a
  quoted tag, or a run of characters that a `:` follows (after any
  whitespace and comments), is a tag. Hex and base64 digits can also be the
  characters of a tag, so it is the `:` that decides: `#0b64[abcd:AQ]` is a
  hash tagged `abcd`, while `#0b64[abcd AQ]` is the byte array whose base64
  digits are `abcdAQ`. A hash written without its `:` is read as a byte
  array, or refused if its tag is not digits in the base (`#0x[fid1 0102]`
  is ``Invalid hex digits: `fid1`.``).

Examples:

```
#0b64 [sha256: n4bQgYhMfWWaL-qgxVrQFaO_TxsrC4Is0V1sFbDwCgg]
#0b64 [md5: CY9rzUYh03PK3k6DJie09g]
#0b64 [goodHash7: AAECAwQFBgcI]
#0b64 [goodHash7: AAEC AwQF BgcI]
#0x [goodHash7: 00010203 04050607 08]
#0b64 [com.example.digest@2: AA]
#0b64[x:AA]
#0b64[fid1:]
```

```
$ fvi <<<'#0b64 ["abc def": AA]'
fvi: stdin:1:8: Hash tag `"abc def"` is outside the FVAL1 tag syntax.
```

## Canonical output syntax

* The algorithm tag is written as it is. FVAL1 writes a hash only if its tag
  is in the tag syntax, none of which needs quoting; writing any other is an
  error (``Cannot write the hash tag `<tag>` as FVAL1.``), and the
  [`debug` form](../formats/debug.md) writes it, quoted where the unquoted
  syntax does not fit.
* The payload is always base64, whichever base it was written in, so the
  base is always `0b64`.
* In compact form there is no whitespace: `#0b64[tag:payload]`, and
  `#0b64[tag:]` for a hash of no bytes.
* In simple indented form, a space separates the base from the `[`, as for a
  [`bytes`](bytes.md#canonical-output-syntax) value, and the `:` from the
  payload, as a record's `:` from its value. With a payload of 48 characters
  or fewer, the value is on a single line: `#0b64 [tag: payload]`, and
  `#0b64 [tag:]` for a hash of no bytes.
* In simple indented form, with a payload of more than 48 characters:
  * `#0b64 [tag:` ending the first line.
  * Payload lines at one deeper indentation level, with up to 48 characters
    per line.
  * `]` on its own line.

```
$ fvi <<<$'
  #0b64 [goodHash7: AAECAwQFBgcI]
  #0x [a.digest@1: 000102030405060708]
  #0x [fid1:]'
#0b64 [goodHash7: AAECAwQFBgcI]
#0b64 [a.digest@1: AAECAwQFBgcI]
#0b64 [fid1:]

$ fvi --write-format=compact <<<'#0b64 [goodHash7: AAECAwQFBgcI]'
#0b64[goodHash7:AAECAwQFBgcI]

$ fvi --no-read '#0b64 ["abc def": AA]'
fvi: Cannot write the hash tag `abc def` as FVAL1.
```

## Flan syntax

Flan extends the FVAL1 syntax of a hash in its tag:

```
hash ::= "#" base "[" (tag | part) ":" byteDigits "]"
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
  in a format that requires it. A part of another type is a runtime error.
* The payload is digits, as in FVAL1: nothing among them is a value
  position, and a `(` there is a syntax error. Flan has no form that makes a
  hash from bytes computed by an expression.
* The payload of a `##hash` primitive form may be an expression, as for every
  [primitive form](../flan/README.md#expressions), whose result must be a
  `hash`.

```
$ fvi --no-read --write-format=compact '#0x [(@sha256): 0102]'
#0b64[sha256:AQI]

$ fvi --no-read --write-format=debug '#0b64 [com.example.digest: AA]'
#0b64 [com.example.digest: AA]
```

## Accessors

Besides the [universal accessors](README.md#universal-accessors), under which
a hash's `.type` is `@hash`, a hash has:

* `.tag` -- Gets the algorithm tag, as a [`symbol`](symbol.md) whose string is
  the algorithm name; `.tag.string` gets that name as a string.
* `.bytes` -- Gets the payload, as a byte array.

```
$ fvi 'value.tag' <<<'#0b64 [goodHash7: AAECAwQFBgcI]'
@goodHash7

$ fvi 'value.tag.string' <<<'#0b64 [fid1: AAECAwQFBgcI]'
"fid1"

$ fvi 'value.bytes' <<<'#0b64 [goodHash7: AAECAwQFBgcI]'
#0x [00010203 04050607 08]

$ fvi 'value.bytes.length' <<<'#0b64 [goodHash7: AAECAwQFBgcI]'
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
