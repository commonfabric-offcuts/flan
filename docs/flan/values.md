Values
======

The **interchange data model** is the set of values that the `flan` library and
the `fvi` tool read, write, and compute with. A value of the model is a
`FabricValue`: a piece of data drawn from a fixed set of types, each of which
has a page of its own, its class's page in the
[reference](../../src/flan-system/skeletons/core/base.flan). The model follows
[one from the Common Fabric `labs` project](#where-the-model-comes-from), and
each type's page names the part of that model it corresponds to. One type,
[`char`](../../src/flan-system/skeletons/core/base/Char.flan), corresponds to
nothing in it.

[FVAL1](../formats/fval1/README.md) is the model's native textual
representation, and each type's page states the type's syntax and output in
terms of FVAL1. The other formats, [FVJ1](../formats/fvj1.md), [JSON and
JSONC](../formats/json.md), and the [`debug` form](../formats/debug.md), map
values onto syntaxes of their own. [Flan](./README.md), the language, extends
FVAL1's syntax so that a program can compute values, and works with values by
calling the [methods](./shared-methods.md) of their classes.

## Where the model comes from

Flan follows the Fabric value model, with its JSON format, FVJ1, and its hash,
FID1, as the Common Fabric [`labs`](https://github.com/commonfabric/labs)
project specified them. This project has [a copy of that
specification](../../archive/README.md), which is its canonical reference for
all three:

* The values:
  [`1-fabric-values.md`](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md).
* FID1:
  [`2-hash-byte-format.md`](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md).
* FVJ1:
  [`3-json-encoding.md`](../../archive/labs/docs/specs/space-model-formal-spec/3-json-encoding.md).

`labs` has replaced that model with another, which Flan doesn't follow. So where
this manual names the data model of `labs`, or its specification, it means the
one in the copy, and not what `labs` has now. The [conformance
fixtures](../../conformance/README.md#the-labsfvj1fixture-area) for FVJ1 and
FID1 still come from `labs`.

## What a value is

* Every value of the model has exactly one [type](#types), and is of its type's
  [class](../../src/flan-system/skeletons/core/base/Class.flan) (`Int` for an
  `int`), which the getter call `.class` yields.
* A value is a tree. An `array`, a `record`, a `pickle`, or a `message`
  contains other values, which may contain values in turn; nothing contains
  itself.
* A value is its content, and nothing else. Two texts with the same content,
  such as `0xff` and `255`, or `{ a: 1, b: 2 }` and `{ b: 2, a: 1 }`, denote the
  same value, and the value keeps no trace of which text it came from. Values
  that are [equal](./comparing.md#equality) have the same
  [hash](../formats/hashing.md).
* Values of different types are never equal: the integer `1` is not the float
  `1.0`, the symbol `@abc` is not the string `"abc"`, and a pickle tagged
  `Bytes@1` is not a `blob`, whatever its payload.

## Identity-bearing objects

A value of the data model is data: two values with the same content are
[equal](./comparing.md#equality), and nothing tells them apart. An
**identity-bearing object** is a value that is not data: it is equal only to
itself. There are two kinds of them:

* An [`iota`](../../src/flan-system/skeletons/core/base/Iota.flan) is an
  identity and nothing more. It has a **sequence number**, an
  [`int`](../../src/flan-system/skeletons/core/base/Int.flan), which
  `.sequence` yields, and it may have a name, which `.name` yields.
* An [`object`](../../src/flan-system/skeletons/core/base/Object.flan) has an
  `iota` of its own, which `.iota` yields, and the object's sequence number is
  that `iota`'s. A
  [function](../../src/flan-system/skeletons/core/base/Function.flan) is an
  object, and so are a
  [stream](../../src/flan-system/skeletons/core/base/OutputStream.flan), a
  [data format](../../src/flan-system/skeletons/core/dataFormats.flan), the
  [intrinsics
  object](../../src/flan-system/skeletons/core/base/Intrinsics.flan), and a
  [class](../../src/flan-system/skeletons/core/base/Class.flan); an object's
  class, which `.class` yields, determines which of them it is.

An `iota`'s sequence number is given out by the
[vat](./vats.md) which makes it, and `iota`s and objects
are ordered by these (see [sequence
numbers](../../src/flan-system/skeletons/core/base/Iota.flan#sequence-numbers)).

```console
$ flan
> intrinsics.iota().sequence < intrinsics.iota().sequence
true
> stdout.iota :<: intrinsics.iota()
true
```

An identity-bearing object is a value like any other in most respects: it
can be an array element, a record value, a pickle's payload, or an
argument, `.class` yields its class, and it takes `.hash()`. It
differs where data is required:

* It cannot be written as [FVAL1](../formats/fval1/README.md),
  [FVJ1](../formats/fvj1.md), or [JSON](../formats/json.md), alone or
  inside another value: each is a [runtime
  error](./errors.md#fval1-encoding-errors). The [`debug`
  form](../formats/debug.md) writes it.
* It has no syntax: a program gets one from the environment or from a call.
* The [`fid1`](../formats/hashing.md#the-fid1-algorithm) hash algorithm
  hashes data, so hashing an identity-bearing object with it, or a value
  with one inside, is a runtime error. The
  [`flan`](../formats/hashing.md#the-flan-algorithm) algorithm hashes
  one, by its sequence number.

## Types

* [`array`](../../src/flan-system/skeletons/core/base/Array.flan): An ordered
  sequence of zero or more elements, each a value of any type. An example:
  `[1, "x", null]`.
* [`blob`](../../src/flan-system/skeletons/core/base/Blob.flan): A sequence of
  zero or more bytes. An example: `#0x[01ab9927 5678]`.
* [`boolean`](../../src/flan-system/skeletons/core/base/Boolean.flan): One of
  the two truth values, `true` and `false`. An example: `true`.
* [`char`](../../src/flan-system/skeletons/core/base/Char.flan): One Unicode
  code point. An example: `#char("a")`.
* [`float`](../../src/flan-system/skeletons/core/base/Float.flan): An IEEE 754
  64-bit floating-point number, the infinities and `nan` included. An example:
  `3.14159`.
* [`hash`](../../src/flan-system/skeletons/core/base/Hash.flan): A cryptographic
  hash or a similar digest: an algorithm tag, and the bytes of the digest. An
  example: `#base64[md5: CY9rzUYh03PK3k6DJie09g]`.
* [`int`](../../src/flan-system/skeletons/core/base/Int.flan): An integer with
  no fixed width. An example: `76543`.
* [`message`](../../src/flan-system/skeletons/core/base/Message.flan): A method
  call with its target taken away: the name of a method, and the arguments to
  call it with. An example: `#.round(2, mode: @half)`.
* [`null`](../../src/flan-system/skeletons/core/base/Null.flan): The one value
  `null`, as in JSON and JavaScript. An example: `null`.
* [`pickle`](../../src/flan-system/skeletons/core/base/Pickle.flan): A
  type-tagged value: a type tag, which names what kind of thing it is, and a
  payload, which is any value. An example: `#MyType@123 { x: 876 }`.
* [`quant`](../../src/flan-system/skeletons/core/base/Quant.flan): A number with
  a unit, which names what the number counts or measures. An example:
  `#quant(durationNsec: 123123456)`.
* [`record`](../../src/flan-system/skeletons/core/base/Record.flan): A
  collection of named properties, each a value of any type. An example:
  `{ key: "value", otherKey: ["other", "value"] }`.
* [`string`](../../src/flan-system/skeletons/core/base/String.flan): A sequence
  of zero or more Unicode code points, each a `char`. An example:
  `"I am stringy!"`.
* [`symbol`](../../src/flan-system/skeletons/core/base/Symbol.flan): A name used
  as a value, which stands for itself rather than for text. An example:
  `@MySymbol`.
* [`undefined`](../../src/flan-system/skeletons/core/base/Undefined.flan): The
  one value `undefined`, as in JavaScript. An example: `undefined`.

Taken together, these cover:

* Everything representable in JSON: `array`, `boolean`, `float`, `null`,
  `record`, and `string`. (JSON's single number type is `float` here; a JSON
  number is never an `int`.)
* Further territory available in JavaScript: `blob`, `int` (arbitrary
  precision; equivalent to JavaScript `bigint`), `symbol`, and `undefined`.
* A general `pickle` type, which is meant to be a catch-all for type-tagged
  data (which isn't mistaken for any other type), a `hash` type for the
  common special case of a tagged digest, a `quant` type for a number
  with a unit, a `message` type for a method call with its target taken
  away, and a `char` type for a single code point, which is neither a text nor a
  number.
* The other kinds of value of the Fabric data model: the temporal quantities,
  each as a `quant` under one of the [standard quant
  units](../../src/flan-system/skeletons/core/base/Quant.flan#overview-and-semantics)
  (`#quant(epochDay: 20000)`), and key pairs and markers of unavailable data,
  each as a pickle under one of the [standard pickle
  tags](./standard-pickle-tags.md) (`#Unavailable@1 { reason: "pending"
  }`).

Other sensible basic types may be added over time (see [future
types](#future-types)).

## Common definitions

### Identifiers

An **identifier** is a non-empty sequence of ASCII letters, digits, and `_`,
of length up to 100, which must start with a letter or `_` (not a digit).

```
identifier ::= (alpha | "_") (alpha | digit | "_")*   (at most 100 characters)
alpha      ::= "a" | ... | "z" | "A" | ... | "Z"
digit      ::= "0" | ... | "9"
```

A `_` is an identifier character on the same terms as a letter: an identifier
may start or end with `_`, have several in a row, or be nothing but `_`. So
`a`, `florp2`, `a_b`, `_x`, `x_`, `a__b`, and `_` are identifiers, while `1a`,
`1_`, and `a-b` are not. The `_` counts toward the length limit like any other
character. A word the value syntax reserves, such as `true`, is an identifier
too, and so is one with `_` added, such as `_true` or `true_`.

An identifier is a token: it cannot contain whitespace or comments.

Identifiers are used for unquoted symbol names, and the components of
[tags](#tags) follow the same rule, so an identifier is also a tag (one with
no prefix and no version) and may be an unquoted record key. For a record key
or a symbol name, a quoted
[`string`](../../src/flan-system/skeletons/core/base/String.flan) is also
accepted, which is how a name that doesn't fit the unquoted syntax (including
the empty string) gets written.

### Minimal whole numbers

A few syntaxes call for a **whole number in minimal form**: a decimal integer,
zero or greater, written with no sign, no `_` spacing, and no leading zeros.

```
wholeNumber  ::= "0" | nonzeroDigit digit*
version      ::= nonzeroDigit digit*          (at most 10 digits)
nonzeroDigit ::= "1" | ... | "9"
```

So `0`, `7`, and `123` are in minimal form, but `007`, `+7`, and `1_000` are
not. Minimal whole numbers are used for unquoted numeric record keys. A
**version**, the <code>@<i>version</i></code> of a tag or of an unquoted symbol,
is a minimal whole number of at least 1: `1` and `12` are versions, but `0` and
`01` are not.

### Tags

A **tag** names a kind of thing: the tag of a
[`pickle`](../../src/flan-system/skeletons/core/base/Pickle.flan) names the
type of its payload, the tag of a
[`hash`](../../src/flan-system/skeletons/core/base/Hash.flan) names the
algorithm that made it, and the unit of a
[`quant`](../../src/flan-system/skeletons/core/base/Quant.flan) is a tag that
names a unit. All are written in the **tag syntax** of the data model's
interchange formats,
<code>(<i>prefix</i>.)&#42;<i>name</i>(@<i>version</i>)?</code>:

```
tag       ::= component ("@" version)?                (at most 10 components)
            | (component ".")+ component "@" version
typeTag   ::= (component ".")* component "@" version  (at most 10 components)
component ::= identifier
```

* Each prefix and the name is a **component**: an
  [identifier](#identifiers), an ASCII letter or `_` followed by ASCII
  letters, digits, and `_`, in any case. The version is a
  [version](#minimal-whole-numbers), a whole number of at least 1 in minimal
  form.
* The version is optional on a tag with no prefix, and required on one with a
  prefix: `fid1`, `sha256`, `my_hash`, `Donut@2`, `_x@1`, and
  `com.example.Digest@2` are tags, while `com.example.Digest` is not.
* A **type tag** is a tag with a version, whatever its prefixes: `Donut@2`,
  `widget@1`, `quote@1`, and `com.example.Widget@2` are type tags, while
  `Widget`, `widget`, and `fid1` are not. A pickle's tag is a type tag; a
  hash's algorithm tag names an algorithm rather than a type, and needs no
  version, nor does a `quant`'s unit.
* A tag is a token: no whitespace or comment anywhere in it, and no empty
  component. So `a .b`, `a. b`, `a..b`, `.a`, `a.`, and `a@1.b` are all syntax
  errors, as are `a.1`, `Abc@0`, and `Abc@01`, in Flan too.
* A tag has **size limits**: at most ten components, the prefixes and the
  name counted together; each component within the length limit of an
  [identifier](#identifiers); and a version of at most ten digits. So
  `a.b.c.d.e.f.g.h.i.j@1` and `Abc@1234567890` are tags, while
  `a.b.c.d.e.f.g.h.i.j.k@1`, `Abc@12345678901`, and a name longer than any
  identifier are not. The same limits bound each unquoted form built from
  components: Flan's broader unquoted tags, unquoted
  [symbols](../../src/flan-system/skeletons/core/base/Symbol.flan) (with a
  version or without), and unquoted [record
  keys](../../src/flan-system/skeletons/core/base/Record.flan).
* Text past a limit is not a tag, and is a syntax error where it is read
  unquoted. Where a quoted form exists, as for a symbol or a record key, such
  text is written quoted. FVAL1 cannot write a pickle, hash, or `quant` whose
  tag is past a limit.
* A tag is never quoted in FVAL1, which reads and writes a pickle only if
  its tag is a type tag, and a hash or a `quant` only if its tag is in the
  tag syntax. [Flan](./README.md) reads broader tags in a program's
  literals, as the
  [`pickle`](../../src/flan-system/skeletons/core/base/Pickle.flan#flan-syntax),
  [`hash`](../../src/flan-system/skeletons/core/base/Hash.flan#flan-syntax),
  and
  [`quant`](../../src/flan-system/skeletons/core/base/Quant.flan#flan-syntax)
  pages describe: any quoted tag, and an unquoted tag with prefixes and no
  version, though not an unquoted pickle tag that is a single identifier with no
  version. FVAL1 cannot write a value with such a tag, and the [`debug`
  form](../formats/debug.md) can.

A tag's text is the string of the
[`symbol`](../../src/flan-system/skeletons/core/base/Symbol.flan) that the
getter call `.tag` yields, and a symbol whose string is a tag is written
unquoted: `@Donut@2`, `@fid1`.

The tag syntax is also the unquoted syntax of a [record
key](../../src/flan-system/skeletons/core/base/Record.flan), along with
minimal whole numbers: `{ Tag@1: 1, com.example.Thing@2: 2, a: 3 }`. The key is
the `symbol` whose string is the tag's text, and its place is a [tag's
place](./errors.md#tokens), so an unquoted key is one token like any
other tag.

### Tags in interchange

The Common Fabric `labs` project's data model defines both syntaxes above, and
sets conventions for the tags that travel between implementations. The
conventions are not syntax: a reader sorts tags by syntax alone, and treats a
tag that departs from a convention like any other.

* Its interchange formats, FVAL1 and [FVJ1](../formats/fvj1.md), carry a
  pickle's tag only if it is a type tag, and a hash's algorithm tag only if
  it is in the tag syntax. Writing a value with any other tag in such a format
  is an error, and so is reading one.
* The name of a type tag starts with a capital letter, as in `Bytes@1` and
  `com.example.Widget@2`. This is convention, not syntax: `widget@1` is a
  type tag like any other. The convention gives a leading `_` no meaning of
  its own: `_Widget@1` and `_widget@1` are type tags like any other, and the
  `_` marks nothing about either.
* A tag with no prefix is reserved for the data model and for
  implementation-specific use. The data model's own specifications define
  types, whose type tags are versioned (`Bytes@1`, `Map@1`), and names
  without a version, which are the hash algorithm tags (`fid1`, `sha256`),
  the [standard quant
  units](../../src/flan-system/skeletons/core/base/Quant.flan#overview-and-semantics)
  (`epochDay`), and FVJ1's names for its own forms (`quote`, `object`, `hole`).
  An implementation-specific name is one an implementation defines for itself,
  as Flan defines the hash algorithm tag `flan`. Anyone else defining a tag
  gives it a prefix.
* A tag with a prefix and no version, such as `com.example.Draft`, is the
  recommended form for an implementation's use of tags outside interchange.
  It is outside the interchange syntax, so it never reaches an interchange
  format.
* The prefix `core.` is recommended to be reserved for the system (the
  language, its runtimes, and the types they define) and not used for an
  application's tags. Some `core.` tags are specified alike for every
  implementation, and some are an implementation's own, for which an
  unversioned tag is the expected form. A `core.` tag with a version is still
  a type tag, and may reach an interchange format. This project's use of the
  prefix is [the `core.`
  namespace](../../src/flan-system/skeletons/core/base/Pickle.flan#the-core-namespace).
* Two of the data model's type tags, the [standard pickle
  tags](./standard-pickle-tags.md) (`KeyPair@1` and `Unavailable@1`),
  name kinds of value that are pickles here, which FVJ1 gives a form of its own.
  Four more, `EpochNsec@1`, `EpochDay@1`, `DurationNsec@1`, and `DurationDay@1`,
  are FVJ1's forms of the [standard quant
  units](../../src/flan-system/skeletons/core/base/Quant.flan#overview-and-semantics).
  To every other format, and to Flan, all six are tags like any other.

## Future types

These types are under consideration but not yet defined. The syntaxes shown are
possibilities, not commitments.

* `set`: an unordered collection of distinct values, possibly written
  `#[item, item]`.
* `map`: an unordered collection of key-value pairs where the keys may be any
  value (unlike `record`, whose keys are symbols), possibly written
  `#{key: value, key: value}`.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md):
  [section
  1](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#1-fabric-value-types),
  the data model's types, which this chapter's types follow; sections
  [2.5.1](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#251-syntax)
  through
  [2.5.3](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#253-interchange-and-implementation-latitude),
  the tag and type tag syntaxes of the interchange formats, their size limits
  included, and the conventions for tags described under [tags in
  interchange](#tags-in-interchange); and [section
  6.7](../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#67-value-equality),
  value equality, with which [equality](./comparing.md#equality) here agrees,
  `nan` equal to itself and `-0.0` not equal to `0.0` among the rest.
* The same project's
  [`2-hash-byte-format.md`](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md),
  [section
  5](../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#5-object-key-sorting):
  object keys in the order of their UTF-8 bytes, which is the code point order
  of a [`record`](../../src/flan-system/skeletons/core/base/Record.flan)'s
  keys in the [order](./comparing.md#order).
