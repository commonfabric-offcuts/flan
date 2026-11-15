Standard instance tags
======================

Six of the type tags that the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model defines
name kinds of value that have no type of their own in this data model:
`EpochNsec@1`, `EpochDay@1`, `DurationNsec@1`, `DurationDay@1`, `KeyPair@1`,
and `Unavailable@1`. These are the **standard instance tags**. A value under
one of them is an [`instance`](instance.md) like any other: its `.type` is
`@instance`, its parts are its `.tag` and its `.payload`, FVAL1 reads and
writes it as it does every instance, and it is equal to an instance with the
same tag and an equal payload, and to nothing else. Flan gives such an
instance no accessors of its own: `value.payload` is a count, and
`value.payload["reason"]` the reason of an `Unavailable@1`.

```
$ fvi --write-format=compact 'value.type; value.tag; value.payload' <<<'#EpochDay@1(20000)'
@instance
@EpochDay@1
20000
```

The tags are standard where the `labs` data model gives each kind a form or a
rule of its own, and nowhere else. [FVJ1](../formats/fvj1.md) reads and
writes an instance under any of the six as the state that the wire format
defines for its tag, and reading a state it does not define for the tag is a
syntax error.
[`fid1`](./hashing.md#the-fid1-algorithm) hashes an instance under one of the
four counts in the stream form that the hash byte format defines for its tag
(see [FVAL1 forms and the stream](./hashing.md#fval1-forms-and-the-stream)),
and an instance under `KeyPair@1` or `Unavailable@1` as any instance, which is
the hash `labs` gives those values. Where a tag is standard, the payload must
have the one shape that the tag's section below gives. FVAL1 and Flan do not
check it: `#EpochDay@1("x")` is an instance with a `string` payload, which
FVAL1 reads and writes as it is. Writing an instance whose payload its tag
does not take as FVJ1 is a [runtime
error](../flan/errors.md#fvj1-encoding-errors), and so is hashing such an
instance under one of the four counts with `fid1`, each naming the tag and
what is wrong with the payload.

```
$ fvi --write-format=compact <<<'#EpochDay@1("x")'
#EpochDay@1("x")

$ fvi --write-format=fvj1 <<<'#EpochDay@1("x")'
fvi: stdin: Cannot write an instance tagged `EpochDay@1` as FVJ1: expected a value of type `int`; got `string`.

$ fvi 'value.hash' <<<'#EpochDay@1("x")'
fvi: stdin: In step `.hash`: Cannot hash an instance tagged `EpochDay@1` with `fid1`: expected a value of type `int`; got `string`.
```

Only these six tags are standard instance tags: another version
(`EpochDay@2`) or the same name under a prefix (`x.EpochDay@1`) is a tag like
any other.

| Tag              | Stands for                          | Payload  | Standard in     |
|------------------|-------------------------------------|----------|-----------------|
| `EpochNsec@1`    | an instant, in nanoseconds          | `int`    | FVJ1 and `fid1` |
| `EpochDay@1`     | a day                               | `int`    | FVJ1 and `fid1` |
| `DurationNsec@1` | a span of time, in nanoseconds      | `int`    | FVJ1 and `fid1` |
| `DurationDay@1`  | a span of whole days                | `int`    | FVJ1 and `fid1` |
| `KeyPair@1`      | an asymmetric key pair              | `record` | FVJ1            |
| `Unavailable@1`  | data that is not available, and why | `record` | FVJ1            |

## The counts

`EpochNsec@1`, `EpochDay@1`, `DurationNsec@1`, and `DurationDay@1` each take
an [`int`](int.md) payload, the count, of any size and either sign. The FVJ1
state of each is the count's integer state, as `BigInt@1`'s is, and its hash
is the tag's byte and then the count as an integer payload.

```
$ fvi --write-format=fvj1 <<<'[#EpochNsec@1(1700000000000000000), #DurationDay@1(-1)]'
fvj1:[{"/EpochNsec@1":"F5ec_jYqAAA"},{"/DurationDay@1":"_w"}]
```

### `EpochNsec@1`

An instant in time, as the count of nanoseconds since the POSIX Epoch
(1970-01-01T00:00:00Z), negative for instants before it: `FabricEpochNsec` in
`labs` (`1-fabric-values.md` section 1.4.7), and what a JavaScript
`Temporal.Instant` also counts. A JavaScript `Date` has only millisecond
precision; converting one multiplies by a million.

```
#EpochNsec@1(1700000000000000000)
#EpochNsec@1(-1)
```

### `EpochDay@1`

A calendar day, as the count of days since the POSIX Epoch (1970-01-01),
negative for days before it, with no calendar or time zone attached:
`FabricEpochDay` in `labs` (section 1.4.8). Day 20000 is 2024-10-04.

```
#EpochDay@1(20000)
```

### `DurationNsec@1`

A span of time, as a count of nanoseconds, negative for a span running
backwards: the difference between two instants, `FabricDurationNsec` in
`labs` (section 1.4.13).

```
#DurationNsec@1(1500000000)
```

### `DurationDay@1`

A span of whole days, as a count of days, negative for a span running
backwards: the difference between two days, `FabricDurationDay` in `labs`
(section 1.4.14).

```
#DurationDay@1(90)
```

## `KeyPair@1`

An asymmetric cryptographic key pair, as the name of its algorithm and the
raw bytes of its public and private keys: `FabricKeyPair` in `labs` (section
1.4.11), in the state that holds the key bytes. Nothing attaches a meaning to
the algorithm name or checks the key bytes against it; the convention is the
Web Crypto normalized spelling, such as `Ed25519` or `RSA-PSS`.

The payload is a [`record`](record.md) of exactly three properties:
`algorithm`, a non-empty [`string`](string.md), and `publicKey` and
`privateKey`, each a [`blob`](blob.md).

```
#KeyPair@1 {
  algorithm: "Ed25519",
  privateKey: #0x[9d61b19d effd5a60],
  publicKey: #0x[d75a9801 82b10ab7]
}
```

Its FVJ1 state is the payload, written as any instance's is, so that each key
is a `Bytes@1` of its own. FVJ1 checks the payload, on reading and on
writing; nothing else does.

```
$ fvi --write-format=fvj1 <<<'#KeyPair@1 { algorithm: "Ed25519", publicKey: #0x[0102], privateKey: #0x[03] }'
fvj1:{"/KeyPair@1":{"algorithm":"Ed25519","privateKey":{"/Bytes@1":"Aw"},"publicKey":{"/Bytes@1":"AQI"}}}
```

## `Unavailable@1`

A marker standing in for data that is not available, saying why:
`FabricUnavailable` in `labs` (section 1.4.12). A system can carry one where
a value is expected, so that a consumer can tell "not yet" from "never" from
"broken".

The payload is a [`record`](record.md) of [`string`](string.md)s:

* `reason`, which is always present, is one of:
  * `"pending"`: the data has not arrived yet.
  * `"syncing"`: the data exists but is being brought up to date.
  * `"error"`: the data could not be produced.
* `errorKind` is present exactly when the reason is `"error"`, and is one of
  `"general"`, `"schemaMismatch"`, `"invalidInput"`, `"network"`, `"decode"`,
  `"compile"`, `"provider"`, and `"sync"`.
* `message`, any string, may be present when the reason is `"error"`, and
  not otherwise.

No other property is allowed.

```
#Unavailable@1 { reason: "pending" }
#Unavailable@1 { reason: "error", errorKind: "network" }
#Unavailable@1 { reason: "error", errorKind: "decode", message: "Bad byte at offset 12." }
```

Its FVJ1 state is the payload, written as any instance's is. FVJ1 checks the
payload, on reading and on writing; nothing else does.

```
$ fvi --write-format=fvj1 <<<'#Unavailable@1 { reason: "error", errorKind: "network" }'
fvj1:{"/Unavailable@1":{"errorKind":"network","reason":"error"}}

$ fvi --read-format=fvj1 'value.payload["reason"]' <<<'fvj1:{"/Unavailable@1":{"reason":"syncing"}}'
"syncing"
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md`, sections 1.4.7
  (`FabricEpochNsec`), 1.4.8 (`FabricEpochDay`), 1.4.11 (`FabricKeyPair`),
  1.4.12 (`FabricUnavailable`), 1.4.13 (`FabricDurationNsec`), and 1.4.14
  (`FabricDurationDay`): the kinds of value the six tags stand for;
  `3-json-encoding.md` section 3: the FVJ1 state of each, and the states a
  reader takes; and `2-hash-byte-format.md` sections 4.9, 4.10, 4.20, and
  4.21: the hash stream of each count, and sections 4.17 and 4.18:
  `KeyPair@1` and `Unavailable@1` hashed as instances.
* The W3C Web Cryptography API: the normalized algorithm names that a
  `KeyPair@1`'s `algorithm` conventionally uses.
