Hashing
=======

Every value has a hash: a
[`hash`](../../src/flan-system/skeletons/core/base/Hash.flan) value which
identifies it by content. Two values that are
[equal](../flan/comparing.md#equality) have the same hash, whatever their source
text looked like, and a hash depends on nothing but the value. Flan defines
three hash algorithms: `fid1`, which hashes every value which the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model has too, and
also a [`char`](#chars); `flan`, which hashes every value; and `sha256`, which
hashes only the content of a
[`blob`](../../src/flan-system/skeletons/core/base/Blob.flan) value.

```console
$ flan
> { a: 1, b: "two" }.hash(@fid1)
#base64[fid1: x8OTdXw2rMDGi3X-QhMaNkdwkJP-EHga3XjJGcznkho]
```

## Methods

One method exposes hashing,
[`.hash()`](../../src/flan-system/skeletons/core/base/Any.flan#hash), and every
value has it: it is one of the [universal
methods](../../src/flan-system/skeletons/core/base/Any.flan). There is no
default algorithm: the method call always names one, as in `.hash(@fid1)`, so a
hash written down with it means the same thing wherever it is read. An
algorithm's name is the string of the symbol that names it and of the tag of the
hashes it makes. The names are case-sensitive: `@fid1` names `fid1`, and `@FID1`
names nothing.

The result is an ordinary `hash` value, so `.hash(@fid1).tag` is the algorithm's
symbol (`@fid1`), `.hash(@fid1).tag.string` its name, `.hash(@fid1).blob` the
digest, and a hash can itself be hashed.

## The `fid1` algorithm

`fid1` ("fabric ID, version 1") is the SHA-256 digest (FIPS 180-4) of a byte
stream which encodes the value unambiguously, and its result is a `hash` tagged
`fid1` with a 32-byte payload. The byte stream is the one the Fabric data model
specifies, in the Common Fabric [`labs`](https://github.com/commonfabric/labs)
project's
[`2-hash-byte-format.md`](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md)
(the "hash byte format"), which also lists the tag bytes, in its [section
2](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#2-type-tag-bytes).
That document is the authority on the stream; this section specifies how the
data model's types map onto it, and restates the stream itself so that an
implementation can be written from this page, with the format's section numbers
for reference. Where the two disagree, the format wins and this page is wrong.

### Stream conventions

* Every value is fed as a **type tag** byte followed by a payload whose
  framing the tag determines. Containers end with the byte `00` (`TAG_END`),
  which no value starts with.
* A **length** is unsigned LEB128: seven bits per byte, low group first, the
  high bit set on every byte but the last. `0` is `00`, `127` is `7f`, `128`
  is `80 01`, and `300` is `ac 02`.
* An **integer payload** is the value in two's complement, big-endian, in the
  fewest bytes that hold it with its sign, preceded by its byte count as a
  length: `0` is `01 00`, `127` is `01 7f`, `128` is `02 00 80`, `-1` is
  `01 ff`, `-128` is `01 80`, and `-129` is `02 ff 7f`.
* A **string** (format [section
  4.4](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#44-string))
  is fed as its UTF-8 bytes, generalized so that an [unpaired
  surrogate](./fval1/README.md#text-encoding) is encoded as the three bytes its
  code unit value would take (the WTF-8 generalization; a string with no
  unpaired surrogate encodes exactly as UTF-8). When those bytes number 64 or
  fewer, the string is fed in the **direct form**, the tag `24`, the byte count
  as a length, and the bytes; when they number more than 64, in the **hashed
  form**, the tag `f0` and the 32-byte SHA-256 of the bytes, with no length. The
  two forms have different tags, so they cannot collide. Every string the stream
  carries, including record keys, tags, and names, uses this rule, each string
  on its own. A string with a [split surrogate
  pair](../../src/flan-system/skeletons/core/base/String.flan#split-surrogate-pairs)
  has no encoding, since the format's strings are UTF-16, in which the two
  halves are the pair, and so any value with one in it has no `fid1` hash.

### Encoding by type

| Value          | Tag  | Payload                                                      | Section |
|----------------|------|--------------------------------------------------------------|---------|
| `null`         | `20` | none                                                         | 4.1     |
| `undefined`    | `21` | none                                                         | 4.7     |
| `boolean`      | `22` | `01` for `true`, `00` for `false`                            | 4.2     |
| `float`        | `23` | the IEEE 754 binary64 bits, big-endian, 8 bytes              | 4.3     |
| `string`       | `24` or `f0` | the string, as above                                 | 4.4     |
| `blob`         | `25` | the byte count as a length, then the bytes                   | 4.8     |
| `int`          | `26` | the integer payload                                          | 4.5     |
| `char`         | `82` | the integer payload of its code point's number               | none; see [`char`s](#chars) |
| `hash`         | `29` | `.tag.string` as a string, then `.blob` as a length and the bytes | 4.11 |
| `symbol`       | `2a` | `.string` as a string                                        | 4.6     |
| `array`        | `10` | each element as a complete value, in order, then `00`        | 4.12    |
| `record`       | `11` | each entry as the key as a string and then the value as a complete value, in key order, then `00` | 4.13 |
| `pickle`       | `12` | `.tag.string` as a string, then `.payload` as a complete value | 4.14 |
| `message`      | `13` | `.name.string` as a string, then `.args` and then `.keywords`, each as a complete value | 4.23 |
| `quant` of unit `epochNsec`, `int` value | `27` | the integer payload of `.value` | 4.9 |
| `quant` of unit `epochDay`, `int` value | `28` | the integer payload of `.value` | 4.10 |
| `quant` of unit `durationNsec`, `int` value | `2e` | the integer payload of `.value` | 4.20 |
| `quant` of unit `durationDay`, `int` value | `2f` | the integer payload of `.value` | 4.21 |
| any other `quant` | `30` | `.unit.string` as a string, then `.value` as a complete value | 4.22 |

The four `quant` rows before the last are the [standard quant
units](../../src/flan-system/skeletons/core/base/Quant.flan#overview-and-semantics),
each with an `int` value, which are fed as the format's values of those kinds;
every other `quant` is fed by the last row, under the tag byte the format
reserves for it (see [other `quant`s](#other-quants) below). A pickle is fed by
the `pickle` row whatever its tag, the [standard pickle
tags](../flan/standard-pickle-tags.md), `KeyPair@1` and `Unavailable@1`, and
FVJ1's tags of the standard quant units included.

Details the table abbreviates:

* **`float`** writes `-0` with its sign bit (`23 80 00 00 00 00 00 00 00`),
  the infinities as their IEEE 754 bits, and every NaN as the one canonical
  quiet NaN, `23 7f f8 00 00 00 00 00 00`.
* **Array holes** ([section
  4.15](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#415-holes-sparse-array-elements))
  are not values: a run of one or more consecutive holes is fed as the byte `01`
  and the run's length as a length, and a run is always as long as it can be.
  `[1, hole, 3]`, `[1, undefined, 3]`, and `[1, null, 3]` therefore hash
  differently, with `01 01`, `21`, and `20` respectively in the middle.
* **Record keys** are fed in order of their code points (equivalently, of their
  UTF-8 bytes; [section
  5](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#5-object-key-sorting)),
  with an unpaired surrogate taking its own code unit's value. That is not the
  order of UTF-16 code units: a key starting with a supplementary character
  sorts after every key starting with a character of the Basic Multilingual
  Plane.
* **Tags**, of a pickle or a hash, and the unit of a `quant`, are fed as
  their text, the string of the tag's symbol, never as a `symbol` value:
  `#Map@1 []` is `12 24 05 4d 61 70 40 31 10 00`, with no `2a`.

The format's cycle references ([section
4.19](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#419-cycles))
and rejected values ([section
8](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#8-rejected-values))
do not arise: a value in this language is a tree.

Apart from a [`char`](#chars), `fid1` hashes only data which `labs` can
represent. So two things are errors. A string or a name with a [split surrogate
pair](../../src/flan-system/skeletons/core/base/String.flan#split-surrogate-pairs),
anywhere in the value, is a runtime error (see [stream
conventions](#stream-conventions)). And an [identity-bearing
object](../flan/values.md#identity-bearing-objects) is not data and has no row
above, so hashing one with `fid1`, or a value with one anywhere inside it, is a
runtime error naming the object's class; [the `flan`
algorithm](#the-flan-algorithm) hashes those.

```console
$ flan
> [1, { a: intrinsics.iota() }].hash(@fid1)
(entry #1):1:1-41: Cannot hash a value of class `Iota` with `fid1`.
```

### FVAL1 forms and the stream

The stream encodes the value, not its text: texts that denote the same value
(`0xff` and `255`, a record's keys in another order) feed the same stream. A
value is fed by its type's row of the table above, and so each FVAL1 form by
the row of the type of the value it denotes. A pickle,
<code>#<i>tag</i>(<i>payload</i>)</code> or <code>#<i>tag</i></code> with an
array or record payload, is fed as a pickle: `12`, its tag as a string, and its
payload as a complete value, whatever the tag, so that `#Bytes@1(#0x[01])`
hashes as a pickle, not as a `blob`, and `#EpochDay@1(42)` as a pickle, not as a
`quant`.

A `quant` under one of the [standard quant
units](../../src/flan-system/skeletons/core/base/Quant.flan#overview-and-semantics)
with an `int` value is fed as the value of that kind the hash byte format
defines: the tag byte of its row of the table, `27`, `28`, `2e`, or `2f`, and
then the value's integer payload, so that its hash is the one `labs` gives that
value. The stream holds neither the unit's text nor the value's own tag:
`#quant(epochDay: 42)` is `28 01 2a`, where `#EpochDay@1(42)` is
`12 24 0a 45 70 6f 63 68 44 61 79 40 31 26 01 2a` and `42` is `26 01 2a`.

```console
$ flan
> #quant(epochDay: 42).hash(@fid1)
#base64[fid1: exhxWDjUGzu2bJbAVVjJH46Cupn6r1D8e5jqBK1S3jE]
```

### Other `quant`s

Every other `quant` (one whose unit is not a standard quant unit, or whose value
is a `float`) is fed under the tag byte `30`, `TAG_QUANT`, which the hash byte
format reserves for a unit and a number ([section
4.22](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#422-unit-and-number-values-reserved),
with the worked examples of [section
7.24](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#724-unit-and-number-values)):
the tag byte, then the unit as a [string](#stream-conventions), exactly as a
hash's algorithm tag is fed (so in the hashed form when its UTF-8 is more than
64 bytes), and then the value as a complete value, exactly as it is fed standing
alone (its own tag byte, `26` or `23`, and its payload, a `float` by the rules
above: every NaN as the one canonical NaN, and `-0.0` with its sign bit). So
`#quant(si.m@1: 1)` is `30 24 06 73 69 2e 6d 40 31 26 01 01`, and
`#quant(epochDay: 7.0)` is
`30 24 08 65 70 6f 63 68 44 61 79 23 40 1c 00 00 00 00 00 00`.

The set of units hashed in a form of their own is fixed: exactly the four
standard quant units, and only with an `int` value. Every other unit, and
every `float` value, is fed under `30`, permanently, even if a later version
of the data model gives another unit a type of its own, so that the hash of a
`quant` never changes.

### Messages

A [`message`](../../src/flan-system/skeletons/core/base/Message.flan) is fed
under the tag byte `13`, `TAG_MESSAGE`, which the hash byte format reserves for
a message ([section
4.23](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#423-messages-reserved),
with the worked examples of [section
7.25](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#725-messages)),
as it reserves `30` for [other `quant`s](#other-quants). The tag byte is
followed by the name as a [string](#stream-conventions), as a pickle's tag is,
and then the positional arguments and the keyword arguments, each as the
complete value it is (an array, with its end byte, and then a record, with its
own), so that the message needs no end byte of its own. So `#.m(1)` is
`13 24 01 6d 10 26 01 01 00 11 00`. An implementation without messages reads a
message's [FVJ1](./fvj1.md) form, `Message@1`, as a value of a type it
does not know, and hashes that as an instance ([section
4.14](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#414-fabricinstance)),
as this one does a pickle, so that its hash is not the message's.

```console
$ flan
> #.m(1).hash(@fid1)
#base64[fid1: Hks9Hrl19LAo6R1orLfwRahpos9a-Rakp8RuhoWm8OU]
```

### `char`s

The hash byte format has nothing for a
[`char`](../../src/flan-system/skeletons/core/base/Char.flan), since the data
model of `labs` has no such type. So a `char` is fed under a tag byte which is
**this project's own**, `82`, and not one of the format's, followed by the
number of its code point as an [integer payload](#stream-conventions):
`#char("a")` is `82 01 61`, and `#char(0x1f389)` is `82 03 01 f3 89`. Half of a
surrogate pair is a number like any other, so every `char` has a hash.

The byte cannot be taken for any which the format uses. Those are from `00`
through `30`, and `f0`, and the format goes on from `30` when it needs more for
values like this one. This project takes its own from `80` up, as the [`flan`
algorithm](#the-flan-algorithm) does the two for what is not data. So the hash
of a `char`, or of a value with one in it, is one which only Flan computes, and
it will change if the format comes to have a `char` of its own, under a byte
which it assigns.

```console
$ flan
> #char("a").hash(@fid1)
#base64[fid1: ASRcOuK1eSj6YpLGQz9T11cBQDRt6jg_uY_zvkxVu2Q]
```

### Examples

The stream for `"hello"` is `24 05 68 65 6c 6c 6f` (format [section
7.6](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#76-hello-string)),
and for `42.0` is `23 40 45 00 00 00 00 00 00` ([section
7.4](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#74-42-number)),
so:

```console
$ flan
> "hello".hash(@fid1)
#base64[fid1: 2IxvmWPweRKKD2eL2THcYIqbomz9-khrbwtPSIf7aDg]
> (42.0).hash(@fid1)
#base64[fid1: 3oNNy39dLGS2oBIidY0nagVH6ltJPTq82PUZlHDilws]
```

The stream for `{ a: 1.0, b: 2.0 }` ([section
7.16](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#716--a-1-b-2--object))
is the record tag, the key `"a"` and its value, the key `"b"` and its value, and
the end byte:

```json5
11
24 01 61  23 3f f0 00 00 00 00 00 00
24 01 62  23 40 00 00 00 00 00 00 00
00
```

The conformance suite checks the hash of every type (each type's area), of each
standard pickle tag (in the `pickle` type's area), of each standard quant unit
and of other `quant`s (in the `quant` type's area), of messages (in the
`message` type's area), and of every entry of the format's own fixture
(`conformance/labs/hashFixture/`), and the JavaScript implementation's unit
tests check the byte streams of the format's [section
7](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#7-illustrative-examples)
examples.

## The `flan` algorithm

`flan` hashes every value Flan has: data, an identity-bearing object, and a
value with identity-bearing objects inside it. Its result is a `hash` tagged
`flan` with a 32-byte payload, the SHA-256 digest (FIPS 180-4) of this byte
stream:

1. The five bytes `66 6c 61 6e 3a`, which are `flan:` in ASCII.
2. The value's stream as [`fid1`](#the-fid1-algorithm) defines it, with
   strings which have a split surrogate pair as well (below), and with two more
   rows in its table of types:

| Type     | Tag byte | Payload                                              |
|:---------|:---------|:-----------------------------------------------------|
| `iota`   | `80`     | the integer payload of `.sequence`                   |
| `object` | `81`     | `.iota` as a complete value (`80` and its payload)   |

A string's bytes are, for every string, the generalized UTF-8 encoding of its
code points, one after another: for each surrogate which is a code point of its
own, the three bytes which its value would take, whatever is beside it. So a
split surrogate pair is six bytes (`"\u{d83d, de00}"` is
`24 06 ed a0 bd ed b8 80`), where the code point which UTF-16 encodes as the
pair is four (`"😀"` is `24 04 f0 9f 98 80`).

Everything else in the stream is `fid1`'s, the hashed form of a string longer
than 64 bytes included, whose inner digest is of the string's bytes alone.
The five bytes come once, before the whole stream, not before each value
inside it.

So the stream of `1` is `66 6c 61 6e 3a 26 01 01`; that of an `iota` with
sequence number `0` is `66 6c 61 6e 3a 80 01 00`; and that of an object whose
`iota` has the sequence number `-1` is `66 6c 61 6e 3a 81 80 01 ff`.

```console
$ flan
> (1).hash(@flan)
#base64[flan: MJqsg5yLqCVil1A8r8w85C8obGG2ZMeAflJkt_LAD2k]
> const a = intrinsics.iota()
> const b = intrinsics.iota()
> a.hash(@flan) == a.hash(@flan)
true
> a.hash(@flan) == b.hash(@flan)
false
> a.hash(@flan) == a.sequence.hash(@flan)
false
```

What follows from the definition:

* **A `flan` hash is never a `fid1` hash.** The tag differs, and so does the
  digest, for every value, data included: the five bytes are there so that a
  `flan` digest relabeled `fid1` matches nothing.
* **The hash of an identity-bearing object is the hash of its sequence number.**
  It means something only within the [vat](../flan/vats.md) the
  object is of, and for as long as that vat runs: another vat, or another run,
  gives the same number, and so the same hash, to an unrelated object.
* **An object and its `iota` hash differently,** as the two are different
  values. Every object is encoded the same way, a function like any other: the
  stream does not state what class an object is of.
* **The algorithm has no version, and no promise across versions.** The stream
  may change from one release to the next: the bytes `80` and `81` are ones the
  hash byte format leaves unassigned, and they change if it assigns them. Every
  implementation of one release computes the same hash of data, and of an
  identity-bearing object, or a value with one inside it, since the object's
  [sequence
  number](../../src/flan-system/skeletons/core/base/Iota.flan#sequence-numbers)
  is specified; which the conformance suite checks. A hash meant to be kept, or
  compared with one made elsewhere, is a `fid1` hash.

## The `sha256` algorithm

`sha256` is the SHA-256 digest (FIPS 180-4) of a `blob` value's content,
with nothing added: the raw digest of exactly those bytes, as a `hash` tagged
`sha256` with a 32-byte payload. It is defined for `blob` values only:
hashing a value of any other type with it is an error, never an encoding of
the value first, since such a meaning would just be `fid1` under another
name. (A value that is not a `blob` has a `fid1` hash, which is SHA-256 over
the value's byte stream.) A `hash` tagged `sha256` is a valid value whatever
produced it, <code>#base64&#91;sha256: <i>base64url</i>&#93;</code> included.

```console
$ flan
> #0x[616263].hash(@sha256)
#base64[sha256: ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0]
> "abc".hash(@sha256)
(entry #2):1:1-19: Cannot hash a value of class `String` with `sha256`.
```

## Errors

* `` Unknown hash algorithm: `<name>`. `` -- `.hash()` was given a
  symbol whose string names no algorithm.
* `` Cannot hash a value of class `<class>` with `<name>`. `` -- The
  algorithm is not defined for the value's class, as `sha256` is defined only for
  `blob`, and `fid1` only for data.
* ``Cannot hash a string with a split surrogate pair with `fid1`.`` -- A string
  in the value has one, or a name does: a symbol, a record key, a tag, a unit, a
  message's name, or a keyword.
* The [general method errors](../flan/errors.md#runtime-error-catalog) apply to
  `.hash()`: the wrong argument count or an argument that is not a
  symbol.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`2-hash-byte-format.md`](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md):
  the byte stream `fid1` digests and its tag values, which this page maps the
  data model's types onto, and [section
  4.23](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#423-messages-reserved),
  the tag byte `TAG_MESSAGE` (`0x13`) this page feeds a message under; [section
  6](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#6-hashing)
  of
  [`1-fabric-values.md`](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  the hashing rules; and `base/content-hash`, the SHA-256 digest primitive.
* [FIPS 180-4](https://csrc.nist.gov/pubs/fips/180-4/upd1/final): SHA-256, the
  digest of all three algorithms.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648.html) section 5: base64url.
* [WTF-8](https://wtf-8.codeberg.page/): the encoding of strings with
  unpaired surrogates in the stream, and, as the encoding on which it is based,
  the generalized UTF-8 of the `flan` stream.
* The [DWARF standard, version 5](https://dwarfstd.org/doc/DWARF5.pdf),
  section 7.6, Variable Length Data: unsigned LEB128.
* [IEEE 754-2019](https://standards.ieee.org/ieee/754/6210/) binary64: the
  float payload.
