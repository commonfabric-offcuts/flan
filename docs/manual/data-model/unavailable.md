Types: `unavailable`
====================

## Overview and semantics

An `unavailable` value stands in for data that is not available, and records
why.
It corresponds to `FabricUnavailable` in the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model. It is a
marker rather than an error: a system can carry one where a value is
expected, and consumers can distinguish "not yet" from "never" from "broken".

The reason is one of three:

* `pending`: the data has not arrived yet.
* `syncing`: the data exists but is being brought up to date.
* `error`: the data could not be produced. This reason, and only this reason,
  carries an error kind, and optionally a message.

The error kinds are `general`, `schemaMismatch`, `invalidInput`, `network`,
`decode`, `compile`, `provider`, and `sync`.

## FVAL1 syntax

An `unavailable` has no direct syntax of its own. It is written in the
[primitive form](README.md#primitives-and-the-primitive-form), with a record
payload:

```
unavailable        ::= "##" "unavailable"
                       (unavailablePayload | "(" unavailablePayload ")")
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
##unavailable { reason: "pending" }
##unavailable { reason: "syncing" }
##unavailable { reason: "error", errorKind: "network" }
##unavailable { reason: "error", errorKind: "decode", errorMessage: "Bad byte at offset 12." }
```

## Canonical output syntax

Always the primitive form, laid out as an instance with a record payload,
with exactly the properties that were given (an absent message stays absent;
it is never written as `null` or an empty string), sorted by key: no spaces in
compact form, and the properties one level in, one per line, in simple
indented form.

```
$ fvi <<<'##unavailable { reason: "error", errorKind: "network" }'
##unavailable {
  errorKind: "network",
  reason: "error"
}

$ fvi --write-format=compact <<<'##unavailable { reason: "error", errorKind: "network" }'
##unavailable{errorKind:"network",reason:"error"}
```

## Flan syntax

Flan reads the payload as it reads every
[primitive form](../flan/README.md#expressions)'s, which makes the form a
construction when it has parts:

* The record payload written directly is a literal with value positions of
  its own, so each property's value may be a part:
  `##unavailable { reason: (r) }`.
* The parentheses of the payload hold an expression, whose result is the
  whole record: `##unavailable(value)`.

A construction is checked against the type when it is evaluated, with the
rules of the FVAL1 syntax above, and a payload the type does not take is a
runtime error with the same text as the syntax error.

```
$ fvi '##unavailable(value)' <<<'{ reason: "syncing" }'
##unavailable {
  reason: "syncing"
}

$ fvi '##unavailable { reason: (value) }' <<<'"bogus"'
fvi: stdin: Bad payload for `unavailable`: Unknown unavailable reason: `bogus`.
```

## Accessors

Besides the [universal accessors](README.md#universal-accessors), under which
its `.type` is `@unavailable`, an `unavailable` has:

* `.reason` -- Gets the reason, as a string.
* `.errorKind` -- Gets the error kind, as a string. An error on a value whose
  reason is not `"error"`, since such a value has no kind.
* `.errorMessage` -- Gets the error message, as a string. An error on a value
  that carries no message.

```
$ fvi 'value.reason' <<<'##unavailable { reason: "pending" }'
"pending"

$ fvi 'value.errorKind' <<<'##unavailable { reason: "error", errorKind: "network" }'
"network"

$ fvi 'value.errorMessage' <<<'##unavailable { reason: "error", errorKind: "network" }'
fvi: stdin: In step `.errorMessage`: Cannot get `.errorMessage` of an `unavailable` that carries no message.
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.4.12:
  `FabricUnavailable`.
