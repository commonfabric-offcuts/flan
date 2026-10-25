Types: `keyPair`
================

A `keyPair` is an asymmetric cryptographic key pair: the name of the algorithm
it belongs to, plus the raw bytes of its public key and its private key. It
corresponds to `FabricKeyPair` in the Fabric data model, in that type's
"material" state (one which actually holds the key bytes; a pair that holds
only opaque key handles has no text form).

The language attaches no meaning to the algorithm name and does not validate
the key bytes against it. The intended convention is the Web Crypto normalized
spelling, such as `Ed25519` or `RSA-PSS`.

## Syntax

A `keyPair` has no direct syntax of its own. It is written in the
[primitive form](README.md#primitives-and-the-primitive-form), with a record
payload of exactly three properties:

```
keyPair ::= "(=" "keyPair" ":" keyPairPayload "=)"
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

Example, with abbreviated key material:

```
(= keyPair: {
  algorithm: "Ed25519",
  publicKey: (: 0x d75a9801 82b10ab7 d54bfed3 c964073a 0ee172f3 daa62325 af021a68 f707511a :),
  privateKey: (: 0x 9d61b19d effd5a60 ba844af4 92ec2cc4 4449c569 7b326919 703bac03 1cae7f60 :)
} =)
```

### Output forms

Always the primitive form. The payload is written as a record, so its
properties come out sorted by key (`algorithm`, `privateKey`, `publicKey`) and
the bytes come out in the bytes type's own output form. In compact form:

```
(=keyPair:{algorithm:"Ed25519",privateKey:(:0x9d61...:),publicKey:(:0xd75a...:)}=)
```

In simple indented form the value spreads across lines like an instance:

```
(=
  keyPair: {
    algorithm: "Ed25519",
    privateKey: (: 0x
      9d61b19d effd5a60 ba844af4 92ec2cc4 4449c569 7b326919 703bac03 1cae7f60
    :),
    publicKey: (: 0x
      d75a9801 82b10ab7 d54bfed3 c964073a 0ee172f3 daa62325 af021a68 f707511a
    :)
  }
=)
```

## Accessors

* `.type` -- `"keyPair"`.
* `.algorithm` -- Gets the algorithm name, as a string.
* `.publicKey` -- Gets the public key, as a byte array.
* `.privateKey` -- Gets the private key, as a byte array.

There is no `.payload`, `.size`, or bracket access: the payload record is a
spelling of the value, not a part of it.

```
$ fvi 'value.algorithm' <<<'(= keyPair: { algorithm: "Ed25519", publicKey: (: 0x 01 :), privateKey: (: 0x 02 :) } =)'
"Ed25519"

$ fvi 'value.publicKey.length' <<<'(= keyPair: { algorithm: "Ed25519", publicKey: (: 0x 01 :), privateKey: (: 0x 02 :) } =)'
1
```
