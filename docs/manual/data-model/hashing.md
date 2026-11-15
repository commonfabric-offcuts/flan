Hashing
=======

Every value has a hash: a [`hash`](./hash.md) value which identifies it by
content. Two values that are equal have the same hash, whatever their source
text looked like, and a hash depends on nothing but the value. Flan defines
two hash algorithms: `fid1`, which hashes every value, and `sha256`, which
hashes a [`blob`](./blob.md) value's content alone.

```
$ fvi 'value.hashUsing(@fid1)' <<<'{ a: 1, b: "two" }'
#0b64[fid1: x8OTdXw2rMDGi3X-QhMaNkdwkJP-EHga3XjJGcznkho]

$ fvi 'value.hash' <<<'{ a: 1, b: "two" }'
#0b64[fid1: x8OTdXw2rMDGi3X-QhMaNkdwkJP-EHga3XjJGcznkho]
```

## Accessors

Two accessors expose hashing, and every type supports both:

* `.hashUsing(<algorithm>)` -- Computes the value's hash with the named
  algorithm, a [method form](../flan/README.md#steps) step whose one argument
  is a [`symbol`](./symbol.md) whose string is the algorithm's name, as in
  `.hashUsing(@fid1)`. The result is a `hash` whose
  tag is that symbol and whose payload is the digest. A name that is not an
  algorithm Flan defines is an error
  (`` Unknown hash algorithm: `<name>`. ``), and so is an argument that is not
  a symbol, a string included.
* `.hash` -- The same, with the **default hash algorithm**, which is `fid1`
  unless whatever evaluates the expression names another (`fvi` takes one from
  its [`--default-hash`](../fvi/README.md#hashing) option, and the library from
  its caller). So a value written down with `.hash` means the same thing
  wherever it is read, as long as the same default is in force.

Both yield an ordinary `hash` value, so `.hash.tag` is the algorithm's
symbol (`@fid1`), `.hash.tag.string` its name, `.hash.blob` the digest, and a
hash can itself be hashed.

An algorithm's name is the string of the symbol that names it and of the tag
of the hashes it makes. The names are case-sensitive: `@fid1` names `fid1`,
and `@FID1` names nothing.

## The `fid1` algorithm

`fid1` ("fabric ID, version 1") is the SHA-256 digest (FIPS 180-4) of a byte
stream which encodes the value unambiguously, and its result is a `hash` tagged
`fid1` with a 32-byte payload. The byte stream is the one the Fabric data model
specifies, in the Common Fabric [`labs`](https://github.com/commonfabric/labs)
project's `docs/specs/space-model-formal-spec/2-hash-byte-format.md` (the "hash
byte format"), which also lists the tag bytes, in its section 2. That document
is the authority on the stream; this section specifies how the data model's
types map onto it, and restates the stream itself so that an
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
* A **string** (format section 4.4) is fed as its UTF-8 bytes, generalized so
  that an [unpaired surrogate](../formats/fval1/README.md#text-encoding) is
  encoded as the three bytes its code unit value would take (the WTF-8
  generalization; a string with no unpaired surrogate encodes exactly as UTF-8).
  When those bytes number 64 or fewer, the string is fed in the **direct form**,
  the tag `24`, the byte count as a length, and the bytes; when they number more
  than 64, in the **hashed form**, the tag `f0` and the 32-byte SHA-256 of the
  bytes, with no length. The two forms have different tags, so they cannot
  collide. Every string the stream carries, including record keys, tags, and
  names, uses this rule, each string on its own.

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
| `hash`         | `29` | `.tag.string` as a string, then `.blob` as a length and the bytes | 4.11 |
| `symbol`       | `2a` | `.string` as a string                                        | 4.6     |
| `array`        | `10` | each element as a complete value, in order, then `00`        | 4.12    |
| `record`       | `11` | each entry as the key as a string and then the value as a complete value, in key order, then `00` | 4.13 |
| `instance`     | `12` | `.tag.string` as a string, then `.payload` as a complete value | 4.14 |
| `instance` tagged `EpochNsec@1` | `27` | the integer payload of `.payload`   | 4.9     |
| `instance` tagged `EpochDay@1` | `28` | the integer payload of `.payload`    | 4.10    |
| `instance` tagged `KeyPair@1` | `2c` | `.payload["algorithm"]` as a string, then `.payload["publicKey"]` and `.payload["privateKey"]` each as a complete `blob` value | 4.17 |
| `instance` tagged `Unavailable@1` | `2d` | `.payload["reason"]` as a string, then `.payload["errorKind"]` and `.payload["errorMessage"]`, each as a string when the payload has it and as the single byte `20` (a `null`) when it does not | 4.18 |
| `instance` tagged `DurationNsec@1` | `2e` | the integer payload of `.payload` | 4.20    |
| `instance` tagged `DurationDay@1` | `2f` | the integer payload of `.payload`  | 4.21    |

The last six rows are the [standard instance
tags](./standard-instance-tags.md), each with a payload the tag takes; see
[FVAL1 forms and the stream](#fval1-forms-and-the-stream) below. An instance
under any other tag is fed by the `instance` row.

Details the table abbreviates:

* **`float`** writes `-0` with its sign bit (`23 80 00 00 00 00 00 00 00`),
  the infinities as their IEEE 754 bits, and every NaN as the one canonical
  quiet NaN, `23 7f f8 00 00 00 00 00 00`.
* **Array holes** (section 4.15) are not values: a run of one or more
  consecutive holes is fed as the byte `01` and the run's length as a length,
  and a run is always as long as it can be. `[1, void, 3]`, `[1, undefined,
  3]`, and `[1, null, 3]` therefore hash differently, with `01 01`, `21`, and
  `20` respectively in the middle.
* **Record keys** are fed in order of their code points (equivalently, of
  their UTF-8 bytes; section 5), with an unpaired surrogate taking its own
  code unit's value. That is not the order of UTF-16 code units: a key
  starting with a supplementary character sorts after every key starting
  with a character of the Basic Multilingual Plane.
* **Tags**, of an instance or a hash, are fed as their text, the string of
  the tag's symbol, never as a `symbol` value: `#Map@1 []` is
  `12 24 05 4d 61 70 40 31 10 00`, with no `2a`.

The format's cycle references (section 4.19) and refusals (section 8) do not
arise: a value in this language is a tree. Every value it can represent has a
`fid1` hash but one: an instance under a standard instance tag whose payload
the tag does not take, which the next section covers.

### FVAL1 forms and the stream

The stream encodes the value, not its text: texts that denote the same value
(`0xff` and `255`, a record's keys in another order) feed the same stream. As a
rule, a value is fed by its type's row of the table above, and so each FVAL1
form by the row of the type of the value it denotes. An instance,
`#<tag>(<payload>)` or `#<tag>` with an array or record payload, is fed as an
instance: `12`, its tag as a string, and its payload as a complete value,
whatever the tag, so that `#Bytes@1(#0x[01])` hashes as an instance, not as a
`blob`.

The exceptions are the six [standard instance
tags](./standard-instance-tags.md), `EpochNsec@1`, `EpochDay@1`,
`DurationNsec@1`, `DurationDay@1`, `KeyPair@1`, and `Unavailable@1`. An
instance under one of them, with a payload the tag takes, is not fed as an
instance (`12`, the tag, the payload) but as the value of that kind the hash
byte format defines, under the tag byte of its row of the table, so that its
hash is the one `labs` gives that value. The stream holds neither the tag's
text nor the payload's own framing:

* `EpochNsec@1`, `EpochDay@1`, `DurationNsec@1`, and `DurationDay@1` take an
  `int` payload, and are fed as `27`, `28`, `2e`, and `2f` respectively,
  followed by the count's integer payload. `#EpochDay@1(42)` is `28 01 2a`,
  where `#Day@1(42)` is `12 24 05 44 61 79 40 31 26 01 2a` and `42` is
  `26 01 2a`.
* `KeyPair@1` takes a record of exactly `algorithm`, a non-empty `string`,
  and `publicKey` and `privateKey`, each a `blob`, and is fed as `2c`, the
  algorithm as a string, and then the public key and the private key, in
  that order, each as a complete `blob` value, with no record tag, keys, or
  end byte. `#KeyPair@1 { algorithm: "A", publicKey: #0x[01], privateKey:
  #0x[02] }` is `2c 24 01 41 25 01 01 25 01 02`.
* `Unavailable@1` takes a record of `reason`, and of `errorKind` and
  `errorMessage` as its [section](./standard-instance-tags.md#unavailable1)
  allows, and is fed as `2d`, the reason as a string, and then the error kind
  and the error message, each as a string when the payload has it and as
  `20` (a `null`) when it does not. A reason other than `"error"` carries
  neither, so its stream always ends `20 20`.

Hashing an instance under one of these tags whose payload the tag does not
take, `#EpochDay@1("x")` or `#Unavailable@1 { reason: "later" }`, is a
runtime error (``Cannot hash an instance tagged `EpochDay@1` with `fid1`:
expected a value of type `int`; got `string`.``), whether it is the value
hashed or anywhere inside it. Writing such an instance as FVJ1 is an error
too, as the [standard instance tags](./standard-instance-tags.md) page
states; in everything else it is an instance like any other.

### Examples

The stream for `"hello"` is `24 05 68 65 6c 6c 6f` (format section 7.6), and
for `42.` is `23 40 45 00 00 00 00 00 00` (section 7.4), so:

```
$ fvi 'value.hashUsing(@fid1)' <<<'"hello"'
#0b64[fid1: 2IxvmWPweRKKD2eL2THcYIqbomz9-khrbwtPSIf7aDg]

$ fvi 'value.hashUsing(@fid1)' <<<'42.'
#0b64[fid1: 3oNNy39dLGS2oBIidY0nagVH6ltJPTq82PUZlHDilws]
```

The stream for `{ a: 1., b: 2. }` (section 7.16) is the record tag, the key
`"a"` and its value, the key `"b"` and its value, and the end byte:

```
11
24 01 61  23 3f f0 00 00 00 00 00 00
24 01 62  23 40 00 00 00 00 00 00 00
00
```

The conformance suite checks the hash of every type (each type's area), of
each standard instance tag (in the `instance` type's area), and of every
entry of the format's own fixture (`conformance/labs/hashFixture/`),
and the reference implementation's unit tests check the byte streams of the
format's section 7 examples.

## The `sha256` algorithm

`sha256` is the SHA-256 digest (FIPS 180-4) of a `blob` value's content,
with nothing added: the raw digest of exactly those bytes, as a `hash` tagged
`sha256` with a 32-byte payload. It is defined for `blob` values only:
hashing a value of any other type with it is an error, never an encoding of
the value first, since such a meaning would just be `fid1` under another
name. (A value that is not a `blob` has a `fid1` hash, which is SHA-256 over
the value's byte stream.) A `hash` tagged `sha256` is a valid value whatever
produced it, `#0b64[sha256: <base64url>]` included.

```
$ fvi 'value.hashUsing(@sha256)' <<<'#0x[616263]'
#0b64[sha256: ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0]

$ fvi 'value.hashUsing(@sha256)' <<<'"abc"'
fvi: stdin: In step `.hashUsing(@sha256)`: Cannot hash a value of type `string` with `sha256`.
```

## Errors

* `` Unknown hash algorithm: `<name>`. `` -- `.hashUsing()` was given a
  symbol whose string names no algorithm.
* `` Cannot hash a value of type `<type>` with `<name>`. `` -- The algorithm
  is not defined for the value's type, as `sha256` is defined only for
  `blob`.
* `` Cannot hash an instance tagged `<tag>` with `fid1`: <problem> `` -- The
  value is, or holds, an instance under a standard instance tag whose payload
  the tag does not take; see [FVAL1 forms and the
  stream](#fval1-forms-and-the-stream). `<problem>` is one of the [payload
  problems](../flan/errors.md#payload-problems).
* The [general method errors](../flan/errors.md#runtime-error-catalog) apply to
  `.hashUsing()`: the wrong argument count or an argument that is not a
  symbol.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/2-hash-byte-format.md`: the byte stream
  `fid1` digests and its tag values, which this page maps the data model's
  types onto; section 6 of `1-fabric-values.md`, the hashing rules; and
  `base/content-hash`, the SHA-256 digest primitive.
* FIPS 180-4: SHA-256, the digest of both algorithms.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: base64url.
* [WTF-8](https://simonsapin.github.io/wtf-8/): the encoding of strings with
  unpaired surrogates in the stream.
* The DWARF standard, section 7.6: unsigned LEB128.
* IEEE 754 binary64: the float payload.
