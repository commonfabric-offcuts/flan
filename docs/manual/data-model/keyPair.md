Types: `keyPair`
================

## Overview and semantics

A `keyPair` is an asymmetric cryptographic key pair: the name of the algorithm
it belongs to, plus the raw bytes of its public key and its private key. It
corresponds to `FabricKeyPair` in the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model, in that
type's "material" state (one which actually holds the key bytes; a pair that
holds only opaque key handles has no text form).

The data model attaches no meaning to the algorithm name and does not
validate the key bytes against it. The intended convention is the Web Crypto
normalized spelling, such as `Ed25519` or `RSA-PSS`.

## FVAL1 syntax

A `keyPair` has no direct syntax of its own. It is written in the
[primitive form](README.md#primitives-and-the-primitive-form), with a record
payload of exactly three properties:

```
keyPair        ::= "##" "keyPair" (keyPairPayload | "(" keyPairPayload ")")
keyPairPayload ::= "{" "algorithm" ":" string ","
                       "publicKey" ":" bytes ","
                       "privateKey" ":" bytes "}"       (in any order)
```

* `algorithm` is a non-empty [`string`](string.md).
* `publicKey` and `privateKey` are each a [`bytes`](bytes.md) value, the raw
  key material.
* The three properties may be written in any order (it is an ordinary record
  payload), but all three are required, and no other properties are allowed.
  A missing or extra property, or a property of the wrong type, is a syntax
  error.

Example:

```
##keyPair {
  algorithm: "Ed25519",
  publicKey: [: 0x d75a9801 82b10ab7 d54bfed3 c964073a 0ee172f3 daa62325 af021a68 f707511a :],
  privateKey: [: 0x 9d61b19d effd5a60 ba844af4 92ec2cc4 4449c569 7b326919 703bac03 1cae7f60 :]
}
```

## Canonical output syntax

Always the primitive form, laid out as an instance with a record payload. The
payload is written as a record, so its properties come out sorted by key
(`algorithm`, `privateKey`, `publicKey`), and the bytes come out in the
[`bytes`](bytes.md) type's own output form: in simple indented form, a key of
32 bytes or fewer stays on one line.

```
$ fvi <<<'##keyPair { algorithm: "Ed25519", publicKey: [: 0x d75a9801 82b10ab7 :], privateKey: [: 0x 9d61b19d effd5a60 :] }'
##keyPair {
  algorithm: "Ed25519",
  privateKey: [: 0x 9d61b19d effd5a60 :],
  publicKey: [: 0x d75a9801 82b10ab7 :]
}

$ fvi --write-format=compact <<<'##keyPair { algorithm: "Ed25519", publicKey: [: 0x d75a9801 82b10ab7 :], privateKey: [: 0x 9d61b19d effd5a60 :] }'
##keyPair{algorithm:"Ed25519",privateKey:[:0x 9d61b19deffd5a60:],publicKey:[:0x d75a980182b10ab7:]}
```

## Flan syntax

Flan reads the payload as it reads every
[primitive form](../flan/README.md#expressions)'s, which makes the form a
construction when it has parts:

* The record payload written directly is a literal with value positions of
  its own, so each property's value may be a part:
  `##keyPair { algorithm: "Ed25519", publicKey: (pub), privateKey: (priv) }`.
* The parentheses of the payload hold an expression, whose result is the
  whole record: `##keyPair(value["pair"])`.

A construction is checked against the type when it is evaluated, with the
rules of the FVAL1 syntax above, and a payload the type does not take is a
runtime error with the same text as the syntax error.

```
$ fvi '##keyPair { algorithm: "Ed25519", publicKey: (value[0]), privateKey: (value[1]) }' <<<'[[: 0x 01 :], [: 0x 02 :]]'
##keyPair {
  algorithm: "Ed25519",
  privateKey: [: 0x 02 :],
  publicKey: [: 0x 01 :]
}
```

## Accessors

Besides the [universal accessors](README.md#universal-accessors), under which
its `.type` is `@keyPair`, a `keyPair` has:

* `.algorithm` -- Gets the algorithm name, as a string.
* `.publicKey` -- Gets the public key, as a byte array.
* `.privateKey` -- Gets the private key, as a byte array.

```
$ fvi 'value.algorithm' <<<'##keyPair { algorithm: "Ed25519", publicKey: [: 0x 01 :], privateKey: [: 0x 02 :] }'
"Ed25519"

$ fvi 'value.publicKey.length' <<<'##keyPair { algorithm: "Ed25519", publicKey: [: 0x 01 :], privateKey: [: 0x 02 :] }'
1
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.4.11:
  `FabricKeyPair`.
* The W3C Web Cryptography API: the normalized algorithm names the
  `algorithm` property conventionally uses.
