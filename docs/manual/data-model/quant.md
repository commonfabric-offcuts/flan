Types: `quant`
==============

## Overview and semantics

A `quant` ("quantity") is a number with a unit. It pairs a **unit**, which
names what is being counted or measured (`durationNsec`, `epochDay`, and so
on), with a **value**, which is the number itself, an
[`int`](../../../src/flan-system/skeletons/core/base/Int.flan) or a
[`float`](../../../src/flan-system/skeletons/core/base/Float.flan). Any `float`
will do, `nan`, the infinities, and `-0.0` included.

The data model attaches no meaning to a unit as such: a `quant` with any unit
is a value, and nothing in the language does arithmetic on one, converts it
to another unit, or checks its value against its unit. It is up to the
producer and consumer of a value to agree on what a unit denotes, as for a
hash's algorithm tag: a unit is tied to a real-world unit only by that
agreement.

Four units are the **standard quant units**, one for each kind of value of
the Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
data model that counts time, which a `quant` here holds with an `int` value:

| Unit           | Stands for                                         | `labs`               |
|----------------|----------------------------------------------------|----------------------|
| `epochNsec`    | an instant, in nanoseconds since the POSIX Epoch   | `FabricEpochNsec`    |
| `epochDay`     | a calendar day, in days since the POSIX Epoch      | `FabricEpochDay`     |
| `durationNsec` | a span of time, in nanoseconds                     | `FabricDurationNsec` |
| `durationDay`  | a span of whole days                               | `FabricDurationDay`  |

* `epochNsec` counts from 1970-01-01T00:00:00Z, negative for instants before
  it, as a JavaScript `Temporal.Instant` also counts. A JavaScript `Date` has
  only millisecond precision; converting one multiplies by a million.
* `epochDay` counts from 1970-01-01, negative for days before it, with no
  calendar or time zone attached. Day 20000 is 2024-10-04.
* `durationNsec` is the difference between two instants, and `durationDay`
  the difference between two days, each negative for a span running
  backwards.

[FVJ1](../formats/fvj1.md) writes a `quant` under one of these units with an
`int` value as the `labs` value of that kind (`{"/EpochDay@1":...}`), and
reads that form as such a `quant`; FVJ1 has no form for any other `quant`.
The [`fid1`](./hashing.md#the-fid1-algorithm) hash of such a `quant` is the
hash `labs` gives the value. Only these four units, exactly as written here,
are standard: another case (`EpochDay`), a version (`epochDay@1`), or a prefix
is a unit like any other.

```console
$ fvi --write-format=fvj1 <<<'[#quant[epochNsec: 1700000000000000000], #quant[durationDay: -1]]'
fvj1:[{"/EpochNsec@1":"F5ec_jYqAAA"},{"/DurationDay@1":"_w"}]

$ fvi --write-format=fvj1 <<<'#quant[epochDay: 7.0]'
stdin: Cannot write a `quant` with the unit `epochDay` as FVJ1: expected an `Int`; got a value of class `Float`.
```

Two `quant`s are [equal](README.md#equality) when their units are equal and
their values are equal, by the rules for those types: a `quant` with an `int`
value is never equal to one with a `float` value, so `#quant[epochDay: 7]` and
`#quant[epochDay: 7.0]` are different values, as `7` and `7.0` are; and the
values `nan` are equal to each other, and `-0.0` is not equal to `0.0`, as for any
`float`. A `quant` is not equal to a value of any other type, the pickle
`#EpochDay@1(7)` included. A `quant` contains no other value: like a
[`hash`](hash.md), it is no level of [nesting](../limits.md#nesting-depth).

The [intra-type comparisons](README.md#the-intra-type-comparisons) compare
two `quant`s of one unit as they compare the two values, and a `quant` is the
one type with parts which they compare otherwise than the inter-type
comparisons do. For `int` values that is as the values are equal and
ordered. For `float` values it is as IEEE 754 compares them:
`#quant[m: nan]` is equal to no `quant`, itself included, and unordered with
every one of its unit, and `#quant[m: -0.0]` is equal to `#quant[m: 0.0]`.
Comparing two `quant`s whose units differ that way is an error, and so is
comparing two of one unit of which one has an `int` value and the other a
`float`.

Two `quant`s are [ordered](README.md#order) by unit, and two of one unit by
value: of those, one with a `float` value is before one with an `int` value,
as any `float` is before any `int`.

## FVAL1 syntax

```
quant  ::= "#" "quant" "[" tag ":" number "]"
number ::= int | float
```

A `quant` is written as a `#`, the word `quant`, and the unit and the value in
brackets, separated by a `:`: `#quant[durationNsec: 123123456]`.

* The word `quant` is in lowercase, and immediately follows the `#`, with no
  whitespace or comment between, as a pickle's tag follows its `#`.
  `#quant` followed by anything other than a `[` (after any whitespace and
  comments) is a syntax error: `#quant(1)` is
  ``Unexpected token `(`; expected `[`.``. Any other word after a `#`
  (`#Quant`, `#quants`, `#quant_`) is a pickle's tag, except `base64`, which
  begins a
  [`blob`](../../../src/flan-system/skeletons/core/base/Blob.flan#fval1-syntax)
  or [`hash`](hash.md) value in base64.
* The unit is in the [tag syntax](README.md#tags), written unquoted
  (`epochDay`, `si.meter@1`, `com.example.Furlong@2`), as a hash's algorithm tag
  is. FVAL1 reads a `quant` only if its unit is in the tag syntax: any other
  unit, quoted or not, is a syntax error
  (``Cannot use the quant unit `<unit>` in FVAL1: it is not a valid tag.``).
* The value is exactly one number literal, an
  [`int`](../../../src/flan-system/skeletons/core/base/Int.flan#fval1-syntax) or
  a
  [`float`](../../../src/flan-system/skeletons/core/base/Float.flan#fval1-syntax),
  in any of the forms those types have: `0x2a`, `-1_000`, `0.5`, `-0.0`, `nan`,
  and `-infinity` are all values. A `quant` with no value, or with more than
  one, is a syntax error, and so is one whose value is not a number
  (`#quant[si.meter@1: "1"]`).
* Whitespace and comments may come between the `quant` and the `[`, and
  anywhere among the brackets, the unit, the `:`, and the value, but not
  inside the unit or the number, each of which is a token:
  `#quant[epochDay:7]` and `#quant [ epochDay : 7 ]` are the same.

Examples:

```json5
#quant[durationNsec: 123123456]
#quant[epochDay: 20000]
#quant[epochNsec: -1]
#quant[si.meter@1: 1.5]
#quant[com.example.Furlong@2: 3]
#quant [ si.meter@1 : nan ]
```

The units `si.meter@1` and `com.example.Furlong@2`, like every unit in this
manual other than the four [standard quant units](#overview-and-semantics), are
made up for the examples: nothing defines them. They have a prefix because a
unit with no prefix is [reserved](README.md#tags-in-interchange) for the
data model and for implementation-specific use.

```console
$ fvi <<<'#quant(1)'
stdin:1:7: Unexpected token `(`; expected `[`.

$ fvi <<<'#quant["a b": 1]'
stdin:1:8: Cannot use the quant unit `"a b"` in FVAL1: it is not a valid tag.
```

## Canonical output syntax

* A `quant` is written on one line in both forms. The unit is written as it
  is, and the value as its type writes it.
* FVAL1 writes a `quant` only if its unit is in the tag syntax, none of which
  needs quoting; writing any other is an error
  (``Cannot write the quant unit `<unit>` as FVAL1.``), and the
  [`debug` form](../formats/debug.md) writes it, quoted where the unquoted
  syntax does not fit.
* In compact form there is no whitespace: `#quant[epochDay:7]`.
* In indented form, nothing comes between the `quant` and the `[`, and
  a space separates the `:` from the value, as a record's `:` from its value:
  `#quant[epochDay: 7]`.

```console
$ fvi <<<'#quant [ durationNsec : 0x10 ]'
#quant[durationNsec: 16]

$ fvi --write-format=compact <<<'[#quant[epochDay: 7], #quant[si.meter@1: -1_000.5]]'
[#quant[epochDay:7],#quant[si.meter@1:-1000.5]]
```

## Flan syntax

Flan extends the FVAL1 syntax of a `quant` in its unit, as it does a hash's
tag:

```
quant ::= "#" "quant" "[" tag ":" number "]"
tag   ::= (component ".")* component ("@" version)? | string
```

* The unit may be outside the tag syntax: an unquoted unit with prefixes and
  no version (`com.example.furlong`), or an arbitrary double-quoted
  [`string`](../../../src/flan-system/skeletons/core/base/String.flan)
  (`"abc def"`, `""`), whose content is the unit. Such a `quant` is a value like
  any other, but FVAL1 cannot write it.
* Nothing in a `quant` is a value position: neither the unit nor the value
  may be a [part](../flan/expressions.md#expressions), and a `(` in either place
  is
  a syntax error. The value is a number literal, a single token, so
  `#quant[si.meter@1: -5]` is the number `-5`, not an operation on `5`. Flan has no form
  that makes a `quant` from a unit or a number computed by an expression.

```console
$ flan
> #quant["abc def": -5]
#quant["abc def": -5]
> #quant[si.meter@1: (1)]
entry2:1:20: Unexpected token `(`; expected a number.
```

## Methods

These are the methods of the [class](../runtime/class.md) `Quant`, which every
value of type `quant` is of; `Quant` is under `Value`. Besides the [universal
methods](README.md#universal-methods), a `quant` has the getters `.unit` and
`.value`, which the class's [reference
page](../../../src/flan-system/skeletons/core/base/Quant.flan) specifies. A
`quant` has no `.length`, `.size`, `.tag`, `.payload`, or bracket form.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  sections
  [1.4.7](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#147-fabricepochnsec)
  (`FabricEpochNsec`),
  [1.4.8](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#148-fabricepochday)
  (`FabricEpochDay`),
  [1.4.13](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#1413-fabricdurationnsec)
  (`FabricDurationNsec`), and
  [1.4.14](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#1414-fabricdurationday)
  (`FabricDurationDay`): the kinds of value the standard quant units stand for,
  and [section
  1.2](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#12-type-universe):
  the reserved kinds of value, a unit-and-number value among them;
  [`3-json-encoding.md`](../../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md),
  [section
  3](../../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md#3-standard-type-encodings):
  the FVJ1 state of each standard quant unit's kind; and
  [`2-hash-byte-format.md`](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md),
  sections
  [4.9](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#49-fabricepochnsec),
  [4.10](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#410-fabricepochday),
  [4.20](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#420-fabricdurationnsec),
  and
  [4.21](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#421-fabricdurationday):
  the hash stream of each, and [section
  4.22](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#422-unit-and-number-values-reserved):
  the tag byte `TAG_QUANT` (`0x30`) and the stream of every other `quant`, with
  [section
  7.24](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#724-unit-and-number-values)'s
  worked examples.
* POSIX (IEEE Std 1003.1-2024), Base Definitions, [section
  3.125](https://pubs.opengroup.org/onlinepubs/9799919799/basedefs/V1_chap03.html),
  Epoch: 1970-01-01T00:00:00Z, the instant `epochNsec` and `epochDay` count
  from.
* TC39's Temporal (finished for ECMAScript 2027),
  [`Temporal.Instant`](https://tc39.es/proposal-temporal/docs/instant.html):
  nanoseconds from that epoch, ignoring leap seconds, as `epochNsec` counts.
