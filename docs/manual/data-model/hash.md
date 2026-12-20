Types: `hash`
=============

## Overview and semantics

A `hash` is the general form for cryptographic hashes and similar digests. It
pairs an **algorithm tag**, which names what kind of hash it is (`sha256`,
`md5`, and so on), with a **payload**, which is the hash value itself as a
sequence of zero or more bytes. It corresponds to `FabricHash` in the Common
Fabric [`labs`](https://github.com/commonfabric/labs) project's data model.

The data model attaches no meaning to a tag as such: a hash with any tag is a
value. The tags of the algorithms that [hashing](./hashing.md) defines,
`fid1`, `flan`, and `sha256`, are what it produces; for any other tag, it is
up to the producer and consumer of a value to agree on what it denotes. By
convention a tag with no prefix is reserved for the data model and for
implementation-specific use: the algorithms the data model's specifications
define (`fid1`, `sha256`) and the one Flan defines (`flan`). So any other
algorithm's tag has a prefix, and with it a version (see [tags in
interchange](README.md#tags-in-interchange)).

Two hashes are [equal](README.md#equality) when their algorithm tags are equal
and their payloads are equal.

The [intra-type comparisons](README.md#the-intra-type-comparisons) compare
any two hashes, as they are equal and ordered. So two hashes of different
algorithm tags are not equal, and comparing them is no error.

Two hashes are [ordered](README.md#order) by algorithm tag, and two of one
tag by payload.

## FVAL1 syntax

```
hash ::= "#" base "[" tag ":" byteDigits "]"
```

A hash is written in the form of a
[`blob`](../../../src/flan-system/skeletons/core/base/Blob.flan), with its
algorithm tag and a `:` before the digits of its payload: `#base64[fid1:AQID]`
in base64, and `#0x[fid1:010203]` in hex. The base and the digits follow the
rules of a
[`blob`](../../../src/flan-system/skeletons/core/base/Blob.flan#fval1-syntax),
and the payload may be empty: `#base64[fid1:]` is a hash of no bytes.

* The algorithm tag is in the [tag syntax](README.md#tags), written unquoted
  (`fid1`, `sha256`, `com.example.digest@2`). FVAL1 reads a hash only if its
  tag is in the tag syntax: any other tag, quoted or not, is a syntax error
  (``Cannot use the hash tag `<tag>` in FVAL1: it is not a valid tag.``), as
  for a [`pickle`](pickle.md).
* Whitespace and comments may come between the `[` and the tag, and between
  the tag and the `:`, as between a
  [`record`](../../../src/flan-system/skeletons/core/base/Record.flan)'s key and
  its `:`: `#base64[fid1:AQID]` and `#base64 [ fid1 : AQID ]` are the same.
* What comes first inside the brackets tells a hash from a `blob`: a quoted
  tag, or a run of characters that a `:` follows (after any whitespace and
  comments), is a tag. Hex and base64 digits can also be the characters of a
  tag, so it is the `:` that decides: `#base64[abcd:AQ]` is a hash tagged
  `abcd`, while `#base64[abcd AQ]` is the `blob` whose base64 digits are
  `abcdAQ`. A hash written without its `:` is read as a `blob`, or is a
  syntax error if its tag is not digits in the base (`#0x[fid1 0102]` is
  ``Invalid hex digits: `fid1`.``).

Examples:

```json5
#base64[sha256: n4bQgYhMfWWaL-qgxVrQFaO_TxsrC4Is0V1sFbDwCgg]
#base64[md5: CY9rzUYh03PK3k6DJie09g]
#base64[goodHash7: AAECAwQFBgcI]
#base64[goodHash7: AAEC AwQF BgcI]
#0x[goodHash7: 00010203 04050607 08]
#base64[com.example.digest@2: AA]
#base64[x:AA]
#base64[fid1:]
```

```console
$ fvi <<<'#base64["abc def": AA]'
stdin:1:9: Cannot use the hash tag `"abc def"` in FVAL1: it is not a valid tag.
```

## Canonical output syntax

* The algorithm tag is written as it is. FVAL1 writes a hash only if its tag
  is in the tag syntax, none of which needs quoting; writing any other is an
  error (``Cannot write the hash tag `<tag>` as FVAL1.``), and the
  [`debug` form](../formats/debug.md) writes it, quoted where the unquoted
  syntax does not fit.
* The payload is always base64, whichever base it was written in, so the
  base is always `base64`.
* In compact form there is no whitespace: `#base64[tag:payload]`, and
  `#base64[tag:]` for a hash of no bytes.
* In indented form, nothing comes between the base and the `[`, as
  for a
  [`blob`](../../../src/flan-system/skeletons/core/base/Blob.flan#canonical-output-syntax),
  and a space separates the `:` from the payload, as a record's `:` from its
  value. With a payload of 48 characters or fewer, the value is on a single
  line: `#base64[tag: payload]`, and `#base64[tag:]` for a hash of no bytes.
* In indented form, with a payload of more than 48 characters:
  * `#base64[tag:` ending the first line.
  * Payload lines at one deeper indentation level, with up to 48 characters
    per line.
  * `]` on its own line.

```console
$ fvi <<<$'
  #base64[goodHash7: AAECAwQFBgcI]
  #0x[a.digest@1: 000102030405060708]
  #0x[fid1:]'
#base64[goodHash7: AAECAwQFBgcI]
#base64[a.digest@1: AAECAwQFBgcI]
#base64[fid1:]

$ fvi --write-format=compact <<<'#base64[goodHash7: AAECAwQFBgcI]'
#base64[goodHash7:AAECAwQFBgcI]

$ fvi --no-read '#base64["abc def": AA]'
Cannot write the hash tag `abc def` as FVAL1.
```

## Flan syntax

Flan extends the FVAL1 syntax of a hash in its tag:

```
hash ::= "#" base "[" tag ":" byteDigits "]"
tag  ::= (component ".")* component ("@" version)? | string
```

* The tag may be outside the tag syntax: an unquoted tag with prefixes and
  no version (`com.example.digest`), or an arbitrary double-quoted
  [`string`](../../../src/flan-system/skeletons/core/base/String.flan)
  (`"abc def"`, `""`), whose content is the tag. Such a hash is a value like any
  other, but FVAL1 cannot write it.
* Nothing in a hash literal is a value position: neither the tag nor the
  digits may be a [part](../flan/expressions.md#expressions), and a `(` in
  either
  place is a syntax error. Flan has no form that makes a hash from a tag or
  bytes computed by an expression.

```console
$ flan
> #base64[com.example.digest: AA]
#base64[com.example.digest: AA]
> #0x[(@sha256): 0102]
entry2:1:5: Unexpected token `(`; expected hex digits, a tag, or `]`.
```

## Methods

These are the methods of the [class](../runtime/class.md) `Hash`, which every
value of type `hash` is of; `Hash` is under `Value`. Besides the [universal
methods](README.md#universal-methods), a hash has the getters `.tag` and
`.blob`, which the class's [reference
page](../../../src/flan-system/skeletons/core/base/Hash.flan) specifies. A hash
has no `.length`, `.size`, `.payload`, or bracket form; use `.blob` and then
access the resulting `blob`.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  [section
  1.4.9](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#149-fabrichash):
  `FabricHash`; and sections
  [2.5.1](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#251-syntax)
  through
  [2.5.3](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#253-interchange-and-implementation-latitude):
  the general tag syntax of an algorithm tag in the interchange formats, and the
  convention reserving a tag with no prefix for the algorithms the
  specifications define.
* The same project's
  [`2-hash-byte-format.md`](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md):
  the `fid1` algorithm (see the [hashing](./hashing.md) page).
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: the base64url
  payload form.
* [FIPS 180-4](https://csrc.nist.gov/pubs/fips/180-4/upd1/final): SHA-256,
  the digest of the `sha256` algorithm (see the
  [hashing](./hashing.md) page).
