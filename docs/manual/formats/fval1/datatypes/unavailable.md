Types: `unavailable`
====================

An `unavailable` value stands in for data that is not available, and says why.
It corresponds to `FabricUnavailable` in the Fabric data model. It is a marker
rather than an error: a system can carry one where a value is expected, and
consumers can distinguish "not yet" from "never" from "broken".

The reason is one of three:

* `pending`: the data has not arrived yet.
* `syncing`: the data exists but is being brought up to date.
* `error`: the data could not be produced. This reason, and only this reason,
  carries an error kind, and optionally a message.

The error kinds are `general`, `schemaMismatch`, `invalidInput`, `network`,
`decode`, `compile`, `provider`, and `sync`.

## Syntax

An `unavailable` has no direct syntax of its own. It is written in the
[primitive form](README.md#primitives-and-the-primitive-form), with a record
payload:

```
unavailable ::= "[:" "/unavailable" ":" unavailablePayload ":]"
unavailablePayload ::= "{" "reason" ":" string "}"
                     | "{" "reason" ":" string "," "errorKind" ":" string
                       ("," "errorMessage" ":" string)? "}"      (in any order)
```

* `reason` is one of the strings `"pending"`, `"syncing"`, or `"error"`.
* `errorKind` is one of the error kind strings above. It is required when the
  reason is `"error"` and not allowed otherwise.
* `errorMessage` is any string. It is allowed only when the reason is
  `"error"`, and is optional then.
* Any other property, any property of the wrong type, any reason or kind
  outside the lists above, or a kind or message paired with a reason other
  than `"error"`, is a syntax error.

Examples:

```
[: /unavailable: { reason: "pending" } :]
[: /unavailable: { reason: "syncing" } :]
[: /unavailable: { reason: "error", errorKind: "network" } :]
[: /unavailable: { reason: "error", errorKind: "decode", errorMessage: "Bad byte at offset 12." } :]
```

### Output forms

Always the primitive form, with exactly the properties that were given (an
absent message stays absent; it is never written as `null` or an empty
string), sorted by key. In compact form:
`[:/unavailable:{errorKind:"network",reason:"error"}:]`. In simple indented
form:

```
$ fvi <<<'[: /unavailable: { reason: "error", errorKind: "network" } :]'
[:
  /unavailable: {
    errorKind: "network",
    reason: "error"
  }
:]
```

## Accessors

These accessors belong to the [`fvi` language](../../../fvi-lang), not to
FVAL1.

* `.type` -- `"unavailable"`.
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../../../hashing.md).
* `.reason` -- Gets the reason, as a string.
* `.errorKind` -- Gets the error kind, as a string. An error on a value whose
  reason is not `"error"`, since such a value has no kind.
* `.errorMessage` -- Gets the error message, as a string. An error on a value
  that carries no message.

```
$ fvi 'value.reason' <<<'[: /unavailable: { reason: "pending" } :]'
"pending"

$ fvi 'value.errorKind' <<<'[: /unavailable: { reason: "error", errorKind: "network" } :]'
"network"

$ fvi 'value.errorMessage' <<<'[: /unavailable: { reason: "error", errorKind: "network" } :]'
<error>
```
