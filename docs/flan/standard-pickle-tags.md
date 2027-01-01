Standard pickle tags
======================

Two of the type tags that the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model defines name
kinds of value that have no type of their own in this data model: `KeyPair@1`
and `Unavailable@1`. These are the **standard pickle tags**. A value under one
of them is a [`pickle`](../../src/flan-system/skeletons/core/base/Pickle.flan)
like any other: its class is `Pickle`, its parts are its `.tag` and its
`.payload`, FVAL1 reads and writes it as it does every pickle, and it is equal
to a pickle with the same tag and an equal payload, and to nothing else. Flan
gives such a pickle no methods of its own: `x.payload[@reason]` is the reason of
an `Unavailable@1`. It [hashes](../formats/hashing.md) as any pickle does, which
is the hash `labs` gives the value.

```console
$ flan
> const x = #Unavailable@1 { reason: "pending" }
> x.class.name
@Pickle
> x.tag
@Unavailable@1
> x.payload[@reason]
"pending"
```

The tags are standard in [FVJ1](../formats/fvj1.md), and nowhere else: FVJ1
reads and writes a pickle under either as the state that the wire format
defines for its tag, and reading a state it does not define for the tag is a
syntax error. Where a tag is standard, the payload must have the one shape
that the tag's section below gives. FVAL1 and Flan do not check it:
`#KeyPair@1(1)` is a pickle with an `int` payload, which FVAL1 reads and
writes as it is. Writing such a pickle as FVJ1 is a [runtime
error](./errors.md#fvj1-encoding-errors) if its payload does not have that
shape. The message names the tag, and states what is wrong with the payload.

```console
$ fvi --write-format=compact <<<'#KeyPair@1(1)'
#KeyPair@1(1)

$ fvi --write-format=fvj1 <<<'#KeyPair@1(1)'
(stdin): Cannot write a pickle tagged `KeyPair@1` as FVJ1: expected a `Record`; got a value of class `Int`.
```

Only these two tags are standard pickle tags: another version
(`KeyPair@2`) or the same name under a prefix (`x.KeyPair@1`) is a tag like
any other. The temporal values of the `labs` data model, which FVJ1 writes
under the tags `EpochNsec@1`, `EpochDay@1`, `DurationNsec@1`, and
`DurationDay@1`, are not pickles here but
[`quant`](../../src/flan-system/skeletons/core/base/Quant.flan)s, under the
[standard quant
units](../../src/flan-system/skeletons/core/base/Quant.flan#overview-and-semantics);
to FVAL1 and Flan, those four are tags like any other.

| Tag              | Stands for                          | Payload  |
|------------------|-------------------------------------|----------|
| `KeyPair@1`      | an asymmetric key pair              | `record` |
| `Unavailable@1`  | data that is not available, and why | `record` |

## `KeyPair@1`

An asymmetric cryptographic key pair, as the name of its algorithm and the raw
bytes of its public and private keys: `FabricKeyPair` in `labs` ([section
1.4.11](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#1411-fabrickeypair)),
in the state that holds the key bytes. Nothing attaches a meaning to the
algorithm name or checks the key bytes against it; the convention is the Web
Crypto normalized spelling, such as `Ed25519` or `RSA-PSS`.

The payload is a
[`record`](../../src/flan-system/skeletons/core/base/Record.flan) of exactly
three properties: `algorithm`, a non-empty
[`string`](../../src/flan-system/skeletons/core/base/String.flan), and
`publicKey` and `privateKey`, each a
[`blob`](../../src/flan-system/skeletons/core/base/Blob.flan).

```json5
#KeyPair@1 {
  algorithm: "Ed25519",
  privateKey: #0x[9d61b19d effd5a60],
  publicKey: #0x[d75a9801 82b10ab7]
}
```

Its FVJ1 state is the payload, written as any pickle's is, so that each key
is a `Bytes@1` of its own. FVJ1 checks the payload, on reading and on
writing; nothing else does.

```console
$ fvi --write-format=fvj1 <<<'#KeyPair@1 { algorithm: "Ed25519", publicKey: #0x[0102], privateKey: #0x[03] }'
fvj1:{"/KeyPair@1":{"algorithm":"Ed25519","privateKey":{"/Bytes@1":"Aw"},"publicKey":{"/Bytes@1":"AQI"}}}
```

## `Unavailable@1`

A marker standing in for data that is not available, stating why:
`FabricUnavailable` in `labs` ([section
1.4.12](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#1412-fabricunavailable)).
A system can carry one where a value is expected, so that a consumer can tell
"not yet" from "never" from "broken".

The payload is a
[`record`](../../src/flan-system/skeletons/core/base/Record.flan) of
[`string`](../../src/flan-system/skeletons/core/base/String.flan)s:

```json5
{ reason :: "pending" | "syncing" | "error", errorKind :: ?String,
  message :: ?String }
```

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

```json5
#Unavailable@1 { reason: "pending" }
#Unavailable@1 { reason: "error", errorKind: "network" }
#Unavailable@1 { reason: "error", errorKind: "decode", message: "Bad byte at offset 12." }
```

Its FVJ1 state is the payload, written as any pickle's is. FVJ1 checks the
payload, on reading and on writing; nothing else does.

```console
$ fvi --write-format=fvj1 <<<'#Unavailable@1 { reason: "error", errorKind: "network" }'
fvj1:{"/Unavailable@1":{"errorKind":"network","reason":"error"}}

$ fvi --read-format=fvj1 'it.payload[@reason]' <<<'fvj1:{"/Unavailable@1":{"reason":"syncing"}}'
"syncing"
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  sections
  [1.4.11](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#1411-fabrickeypair)
  (`FabricKeyPair`) and
  [1.4.12](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#1412-fabricunavailable)
  (`FabricUnavailable`): the kinds of value the two tags stand for;
  [`3-json-encoding.md`](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md),
  [section
  3](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#3-standard-type-encodings):
  the FVJ1 state of each, and the states a reader takes; and
  [`2-hash-byte-format.md`](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md),
  sections
  [4.17](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#417-fabrickeypair)
  and
  [4.18](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#418-fabricunavailable):
  `KeyPair@1` and `Unavailable@1` hashed as pickles.
* The W3C [Web Cryptography API Level
  2](https://www.w3.org/TR/2026/WD-webcrypto-2-20261221/) (Working Draft, 21
  December 2026), section 18.4, [Algorithm
  Normalization](https://www.w3.org/TR/2026/WD-webcrypto-2-20261221/#algorithm-normalization):
  the normalized algorithm names that a `KeyPair@1`'s `algorithm`
  conventionally uses, `Ed25519` and `RSA-PSS` among them.
