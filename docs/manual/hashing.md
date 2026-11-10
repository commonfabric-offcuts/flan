Hashing
=======

Every value has a hash: a [`hash`](./formats/fval1/datatypes/hash.md) value
which identifies it by content. Two values that are equal have the same hash,
whatever their source text looked like, and a hash depends on nothing but the
value. The language defines two hash algorithms: `fid1`, which hashes every
value, and `sha256`, which hashes a
[`bytes`](./formats/fval1/datatypes/bytes.md) value's content alone.

```
$ fvi 'value.hashUsing(@fid1)' <<<'{ a: 1, b: "two" }'
[: fid1: x8OTdXw2rMDGi3X-QhMaNkdwkJP-EHga3XjJGcznkho :]

$ fvi 'value.hash' <<<'{ a: 1, b: "two" }'
[: fid1: x8OTdXw2rMDGi3X-QhMaNkdwkJP-EHga3XjJGcznkho :]
```

## Accessors

Two accessors expose hashing, and every type supports both:

* `.hashUsing(<algorithm>)` -- Computes the value's hash with the named
  algorithm, a [method form](./fvi-lang/README.md#steps) step whose one argument
  is a [`symbol`](./formats/fval1/datatypes/symbol.md) whose string is the
  algorithm's name, as in `.hashUsing(@fid1)`. The result is a `hash` whose
  tag is that symbol and whose payload is the digest. A name that is not an
  algorithm the language defines is an error
  (`` Unknown hash algorithm: `<name>`. ``), and so is an argument that is not
  a symbol, a string included.
* `.hash` -- The same, with the **default hash algorithm**, which is `fid1`
  unless whatever evaluates the expression names another (`fvi` takes one
  from its [`--default-hash`](./fvi/README.md#hashing) option, and the library from
  its caller). So a value written down with `.hash` means the same thing
  wherever it is read, as long as the same default is in force.

Both yield an ordinary `hash` value, so `.hash.tag` is the algorithm's
symbol (`@fid1`), `.hash.tag.string` its name, `.hash.bytes` the digest, and a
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
is the authority on the stream; this section specifies how this language's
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
  that an [unpaired surrogate](./formats/fval1/README.md#text-encoding) is
  encoded as the three bytes its code unit value would take (the WTF-8
  generalization; a string with no unpaired surrogate encodes exactly as UTF-8).
  When those bytes number 64 or fewer, the string is fed in the **direct form**,
  the tag `24`, the byte count as a length, and the bytes; when they number more
  than 64, in the **hashed form**, the tag `f0` and the 32-byte SHA-256 of the
  bytes, with no length. The two forms have different tags, so they cannot
  collide. Every string the stream carries, including record keys, tags, and
  names, uses this rule, each string on its own.

### Encoding by type

| Type           | Tag  | Payload                                                      | Section |
|----------------|------|--------------------------------------------------------------|---------|
| `null`         | `20` | none                                                         | 4.1     |
| `undefined`    | `21` | none                                                         | 4.7     |
| `boolean`      | `22` | `01` for `true`, `00` for `false`                            | 4.2     |
| `float`        | `23` | the IEEE 754 binary64 bits, big-endian, 8 bytes              | 4.3     |
| `string`       | `24` or `f0` | the string, as above                                 | 4.4     |
| `bytes`        | `25` | the byte count as a length, then the bytes                   | 4.8     |
| `integer`      | `26` | the integer payload                                          | 4.5     |
| `epochNsec`    | `27` | the integer payload of `.value`                              | 4.9     |
| `epochDay`     | `28` | the integer payload of `.value`                              | 4.10    |
| `hash`         | `29` | `.tag.string` as a string, then `.bytes` as a length and the bytes | 4.11 |
| `symbol`       | `2a` | `.string` as a string                                        | 4.6     |
| `regExp`       | `2b` | `.source`, `.flags`, and `.flavor`, each as a string         | 4.16    |
| `keyPair`      | `2c` | `.algorithm` as a string, then `.publicKey` and `.privateKey` each as a complete `bytes` value | 4.17 |
| `unavailable`  | `2d` | `.reason` as a string, then the error kind and the error message, each as a string when the value carries it and as the single byte `20` (a `null`) when it does not | 4.18 |
| `durationNsec` | `2e` | the integer payload of `.value`                              | 4.20    |
| `durationDay`  | `2f` | the integer payload of `.value`                              | 4.21    |
| `array`        | `10` | each element as a complete value, in order, then `00`        | 4.12    |
| `record`       | `11` | each entry as the key as a string and then the value as a complete value, in key order, then `00` | 4.13 |
| `instance`     | `12` | `.tag.string` as a string, then `.payload` as a complete value | 4.14 |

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
* **Instances** are all fed the same way, whatever their tag; the language
  attaches no meaning to a tag, so none of the format's dedicated encodings
  applies through an instance. An instance tagged `Bytes@1` hashes as an
  instance, not as a `bytes`.
* **Tags**, of an instance or a hash, are fed as their text, the string of
  the tag's symbol, never as a `symbol` value: `#Map@1 []` is
  `12 24 05 4d 61 70 40 31 10 00`, with no `2a`.
* **`unavailable`** carries an error kind and message only with reason
  `error`, so a transient reason is always the reason followed by `20 20`.

The format's cycle references (section 4.19) and refusals (section 8) do not
arise: a value in this language is a tree, and every value it can represent
has a `fid1` hash.

### Examples

The stream for `"hello"` is `24 05 68 65 6c 6c 6f` (format section 7.6), and
for `42.` is `23 40 45 00 00 00 00 00 00` (section 7.4), so:

```
$ fvi 'value.hashUsing(@fid1)' <<<'"hello"'
[: fid1: 2IxvmWPweRKKD2eL2THcYIqbomz9-khrbwtPSIf7aDg :]

$ fvi 'value.hashUsing(@fid1)' <<<'42.'
[: fid1: 3oNNy39dLGS2oBIidY0nagVH6ltJPTq82PUZlHDilws :]
```

The stream for `{ a: 1., b: 2. }` (section 7.16) is the record tag, the key
`"a"` and its value, the key `"b"` and its value, and the end byte:

```
11
24 01 61  23 3f f0 00 00 00 00 00 00
24 01 62  23 40 00 00 00 00 00 00 00
00
```

The conformance suite checks the hash of every type (each type's area) and
every entry of the format's own fixture (`conformance/labs/hashFixture/`),
and the reference implementation's unit tests check the byte streams of the
format's section 7 examples.

## The `sha256` algorithm

`sha256` is the SHA-256 digest (FIPS 180-4) of a `bytes` value's content,
with nothing added: the raw digest of exactly those bytes, as a `hash` tagged
`sha256` with a 32-byte payload. It is defined for `bytes` values only:
hashing a value of any other type with it is an error, never an encoding of
the value first, since such a meaning would just be `fid1` under another
name. (A value that is not a `bytes` has a `fid1` hash, which is SHA-256 over
the value's byte stream.) A `hash` tagged `sha256` is a valid value whatever
produced it, `[: sha256: <base64url> :]` included.

```
$ fvi 'value.hashUsing(@sha256)' <<<'[: 0x 616263 :]'
[: sha256: ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0 :]

$ fvi 'value.hashUsing(@sha256)' <<<'"abc"'
fvi: stdin: In step `.hashUsing(@sha256)`: Cannot hash a value of type `string` with `sha256`.
```

## Errors

* `` Unknown hash algorithm: `<name>`. `` -- `.hashUsing()` was given a
  symbol whose string names no algorithm.
* `` Cannot hash a value of type `<type>` with `<name>`. `` -- The algorithm
  is not defined for the value's type, as `sha256` is defined only for
  `bytes`.
* The [general method errors](./errors.md#runtime-error-catalog) apply to
  `.hashUsing()`: the wrong argument count or an argument that is not a
  symbol.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/2-hash-byte-format.md`: the byte stream
  `fid1` digests and its tag values, which this page maps this language's types
  onto; section 6 of `1-fabric-values.md`, the hashing rules; and
  `base/content-hash`, the SHA-256 digest primitive.
* FIPS 180-4: SHA-256, the digest of both algorithms.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: base64url.
* [WTF-8](https://simonsapin.github.io/wtf-8/): the encoding of strings with
  unpaired surrogates in the stream.
* The DWARF standard, section 7.6: unsigned LEB128.
* IEEE 754 binary64: the float payload.
