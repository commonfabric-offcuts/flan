Data model
==========

The **interchange data model** is the set of values that the `flan` library and
the `fvi` tool read, write, and compute with. A value of the model is a
`FabricValue`: a piece of data drawn from a fixed set of types, each of which
has a page of its own, its class's page in the
[reference](../../../src/flan-system/skeletons/core/base.flan). The model
follows the data model of the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project
([`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md)),
and each type's page names the part of that model it corresponds to.

[FVAL1](../../formats/fval1/README.md) is the model's native textual
representation, and each type's page states its syntax and output in its terms.
The other formats, [FVJ1](../../formats/fvj1.md), [JSON and
JSONC](../../formats/json.md), and the [`debug` form](../../formats/debug.md),
map values onto syntaxes of their own. [Flan](../../flan/README.md), the
language, extends FVAL1's syntax so that a program can compute values, and
reaches into values through the [methods](#methods) of their classes.

Contents:

* The type pages, listed under [Types](#types).
* [Standard pickle tags](../../flan/standard-pickle-tags.md): the two tags of
  the `labs` data model whose pickles FVJ1 gives forms of its own.
* [Hashing](../../formats/hashing.md): `.hash()` and the hash algorithms.

## Values

* Every value has exactly one type, one of those listed below, and is of its
  type's [class](../../../src/flan-system/skeletons/core/base/Class.flan) (`Int`
  for an `int`), which the getter call `.class` yields.
* A value is a tree. An `array`, a `record`, a `pickle`, or a `message`
  contains other values, which may contain values in turn; nothing contains
  itself.
* A value is its content, and nothing else. Two texts with the same content,
  such as `0xff` and `255`, or `{ a: 1, b: 2 }` and `{ b: 2, a: 1 }`, denote the
  same value, and the value keeps no trace of which text it came from. Values
  that are [equal](#equality) have the same [hash](../../formats/hashing.md).
* Values of different types are never equal: the integer `1` is not the float
  `1.0`, the symbol `@abc` is not the string `"abc"`, and a pickle tagged
  `Bytes@1` is not a `blob`, whatever its payload.

## Equality

Two values are **equal** when they are of the same type and have the same
content. Any two values can be compared, and the answer is never an error.
What "the same content" means for each type:

* [`array`](../../../src/flan-system/skeletons/core/base/Array.flan) -- The same
  length, and at each index either both have a hole, or both have an element and
  the two elements are equal. A hole is equal to no element, `undefined` and
  `null` included.
* [`blob`](../../../src/flan-system/skeletons/core/base/Blob.flan) -- The same
  bytes, in the same order.
* [`boolean`](../../../src/flan-system/skeletons/core/base/Boolean.flan) -- The
  same truth value.
* [`float`](../../../src/flan-system/skeletons/core/base/Float.flan) -- The same
  number, where `nan` is equal to `nan`, and `-0.0` is not equal to `0.0`. (IEEE
  754's own comparison says the opposite of both.) Two floats are equal exactly
  when FVAL1 writes them the same.
* [`hash`](../../../src/flan-system/skeletons/core/base/Hash.flan) -- Equal
  algorithm tags, and equal payloads.
* [`int`](../../../src/flan-system/skeletons/core/base/Int.flan) -- The same
  integer.
* [`message`](../../../src/flan-system/skeletons/core/base/Message.flan) --
  Equal names, equal positional arguments, and equal keyword arguments.
* [`null`](../../../src/flan-system/skeletons/core/base/Null.flan) and
  [`undefined`](../../../src/flan-system/skeletons/core/base/Undefined.flan) --
  Each type's one value is equal to itself.
* [`pickle`](../../../src/flan-system/skeletons/core/base/Pickle.flan) -- Equal
  tags, and equal payloads.
* [`quant`](../../../src/flan-system/skeletons/core/base/Quant.flan) -- Equal
  units, and equal values. The values are equal as an `int` or a `float` is, so
  a `quant` with an `int` value is not equal to one with a `float` value.
* [`record`](../../../src/flan-system/skeletons/core/base/Record.flan) -- The
  same keys, and under each key, equal values. Properties have no order, so the
  order they were written in has no bearing.
* [`string`](../../../src/flan-system/skeletons/core/base/String.flan) -- The
  same code points, in the same order. Nothing is normalized: a letter with an
  accent is not equal to the same letter followed by a combining accent. An
  unpaired surrogate is a code point like any other.
* [`symbol`](../../../src/flan-system/skeletons/core/base/Symbol.flan) -- The
  same string.

A value's parts (an array's elements, a record's values, a pickle's tag and
payload, a message's name and arguments, a `quant`'s unit and value, a `hash`'s
tag and payload) are compared by this same definition, each with the part at its
position in the other value: two parts of different types are not equal, and for
two of one type, the answer is that of the first one's own method
[`op :==:`](../../../src/flan-system/skeletons/core/base/Any.flan#data-model-equality-operators-x--y-and-x--y),
given the second. So where two values have parts of different types at a
position, those are not equal, and neither are the values that contain them.

A comparison goes through values nested up to 512 levels, each array, record,
pickle, and message a level, and a message's arguments another. Past that, a
comparison which gets that far down is a runtime error: `Cannot compare the
values: nesting too deep: more than 512 levels.` See
[limits](../../limits.md#nesting-depth), and [comparisons past the
limit](../../limits.md#comparisons-past-the-limit) for which comparisons get
that far.

The types of the [runtime library](../runtime/README.md) which are not data,
[`iota`](../../../src/flan-system/skeletons/core/base/Iota.flan) and
[`object`](../../../src/flan-system/skeletons/core/base/Object.flan), are
[identity-bearing](../runtime/README.md#identity-bearing-objects): a value of
either is equal only to itself.

In Flan, the [comparisons](../runtime/comparison.md) `:==:` and `:!=:` say
whether two values are equal, and so does the universal method
[`op :==:`](../../../src/flan-system/skeletons/core/base/Any.flan#data-model-equality-operators-x--y-and-x--y).

## Order

All values are in one **order**: of any two values, either they are
[equal](#equality), or one is **before** the other, which is then **after**
it. Any two values can be compared, and the answer is never an error. The
order is total: if one value is before a second and that is before a third,
the first is before the third; and two values are equal exactly when neither
is before the other.

Two values of different types are in the order of the names of their
[classes](../../../src/flan-system/skeletons/core/base/Class.flan), whatever the
values: `Array`, `Blob`, `Boolean`, `Float`, `Hash`, `Int`, `Iota`, `Message`,
`Null`, `Pickle`, `Quant`, `Record`, `String`, `Symbol`, `Undefined`; and every
[object](../../../src/flan-system/skeletons/core/base/Object.flan) is after all
of them. So every `float` is before every `int`, every string before every
symbol, and every object after `undefined`.

Two values of one type are in the order the type defines:

* [`array`](../../../src/flan-system/skeletons/core/base/Array.flan) -- By the
  first index at which the two differ: a hole is before any element, and two
  elements are in their own order. An array which is the beginning of another is
  before it.
* [`blob`](../../../src/flan-system/skeletons/core/base/Blob.flan) -- By the
  first byte at which the two differ, the lesser byte first. A `blob` which is
  the beginning of another is before it.
* [`boolean`](../../../src/flan-system/skeletons/core/base/Boolean.flan) --
  `false` is before `true`.
* [`float`](../../../src/flan-system/skeletons/core/base/Float.flan) -- By
  number, from `-infinity` up to `+infinity`, with `-0.0` before `0.0`, and with
  `nan` after every other `float`.
* [`hash`](../../../src/flan-system/skeletons/core/base/Hash.flan) -- By
  algorithm tag, and for two of one tag, by payload.
* [`int`](../../../src/flan-system/skeletons/core/base/Int.flan) -- By number.
* [`message`](../../../src/flan-system/skeletons/core/base/Message.flan) -- By
  name, then by positional arguments, and then by keyword arguments, each as its
  type orders them.
* [`null`](../../../src/flan-system/skeletons/core/base/Null.flan) and
  [`undefined`](../../../src/flan-system/skeletons/core/base/Undefined.flan) --
  Each type has one value, which is equal to itself.
* [`pickle`](../../../src/flan-system/skeletons/core/base/Pickle.flan) -- By
  tag, and for two of one tag, by payload.
* [`quant`](../../../src/flan-system/skeletons/core/base/Quant.flan) -- By unit,
  and for two of one unit, by value. The values are in the order of any two
  values, so of two `quant`s of one unit, one with a `float` value is before one
  with an `int` value.
* [`record`](../../../src/flan-system/skeletons/core/base/Record.flan) -- By the
  first property at which the two differ, taking each record's properties in the
  order of their keys (as symbols are ordered, by name): if the two keys differ,
  the record with the key which is before the other's is before the other, and
  if the keys are the same, the two values are in their own order. A record
  whose properties are the first ones of another is before it.
* [`string`](../../../src/flan-system/skeletons/core/base/String.flan) -- By the
  first code point at which the two differ, the lesser code point first, an
  unpaired surrogate being a code point like any other. A string which is the
  beginning of another is before it.
* [`symbol`](../../../src/flan-system/skeletons/core/base/Symbol.flan) -- As the
  two symbols' strings are. This is the order a record's keys are in.

A value's parts are compared by this same definition, each with the part at its
position in the other value: two parts of different types are in the order of
their types, as above, and for two of one type, the answer is that of the first
one's own method
[`op :<=>:`](../../../src/flan-system/skeletons/core/base/Any.flan#trinary-compare-operators-x--y-x--y-and-the-like),
given the second.

The types of the [runtime library](../runtime/README.md) which are not data are
ordered by identity. Two
[`iota`](../../../src/flan-system/skeletons/core/base/Iota.flan)s are in the
order of their sequence numbers. Two
[objects](../../../src/flan-system/skeletons/core/base/Object.flan), whatever
their classes, are in the order of the names of their classes; two of classes of
one name, in the order of their classes' sequence numbers (a class's name is not
unique: two classes of one name may be made in different scopes, or by one class
statement evaluated twice); and two of one class, in the order of their own
sequence numbers, their `iota`s'.

The limit on nesting which [equality](#equality) has applies to the order
too: values nested more than 512 levels are a runtime error to compare, if
the comparison gets that far down.

In Flan, the [comparisons](../runtime/comparison.md) `:<=>:` (the trinary
compare), `:<:`, `:<=:`, `:>:`, and `:>=:` say how two values are ordered, and
so does the universal method
[`op :<=>:`](../../../src/flan-system/skeletons/core/base/Any.flan#trinary-compare-operators-x--y-x--y-and-the-like)
for two values of one type.

A method or comparison which says where one value stands against another,
in this order or in the [intra-type](#the-intra-type-comparisons) one,
returns one of three symbols, `@"<"` (before), `@"=="` (equal), or `@">"`
(after):

```ts
type Ordering = @"<" | @"==" | @">"
```

## The intra-type comparisons

There is a second way to compare two values, for equality and for order,
which is defined only for two values of one type: the **intra-type
comparisons**. They compare like with like, and comparing two values of
different types is an error and not an answer. ([Equality](#equality) and
the [order](#order) above are the comparisons for any two values.)

For two values of one type, the intra-type comparisons are the comparisons for
any two values, parts and all, but for two types, `float` and `quant`. So they
differ from those comparisons only at the top: what is compared must be of one
type, and two `float`s or two `quant`s are compared their own way. The parts of
an [`array`](../../../src/flan-system/skeletons/core/base/Array.flan), a
[`record`](../../../src/flan-system/skeletons/core/base/Record.flan), a
[`pickle`](../../../src/flan-system/skeletons/core/base/Pickle.flan), or a
[`message`](../../../src/flan-system/skeletons/core/base/Message.flan) are
compared as [equality](#equality) and the [order](#order) compare them, a
`float` among them included, so that two arrays of different lengths, two
records of different keys, and two pickles of different tags are compared, not
an error: `[1, 2]` is not equal to `[1, 2, 3]`, and is before it. Two
[`object`](../../../src/flan-system/skeletons/core/base/Object.flan)s are of one
type whatever their classes, and are compared by identity, and ordered by class
and sequence number, as [the order](#order) has them.

The two types compared their own way:

* [`float`](../../../src/flan-system/skeletons/core/base/Float.flan) -- As IEEE
  754 compares them: `nan` is equal to no `float`, itself included, and `-0.0`
  is equal to `0.0`; and by number, with `nan` **unordered** with every `float`,
  itself included: neither before, equal to, nor after it.
* [`quant`](../../../src/flan-system/skeletons/core/base/Quant.flan) -- The two
  must be of one unit: two of different units are an error to compare. Two of
  one unit are compared as their values are by the intra-type comparisons: so
  two with `float` values as those `float`s are, and two whose values are an
  `int` and a `float` are an error, of two types.

So the intra-type order is partial only because of `float`s and `quant`s
with `float` values: a `nan` or a `quant` whose value is `nan` is not equal
to itself, and "not before" does not mean "equal or after" for them. Inside
an array, a record, a pickle, or a message, a `nan` is compared as equality and the
order compare it: `[nan]` is equal to `[nan]`, and `[-0.0]` is before `[0.0]`,
by these comparisons as by those.

The limit on nesting which [equality](#equality) has applies to the
intra-type comparisons too, in the same way: values nested more than 512
levels are a runtime error to compare, if the comparison gets that far
down.

In Flan, the [comparison
operators](../../flan/operators.md#comparison-operators)
`==`, `!=`, `<`, `<=`, `>`, `>=`, and `<=>` (the quaternary compare), which call
the [intrinsics object](../../../src/flan-system/skeletons/core/base/Intrinsics.flan)'s [comparison
methods](../runtime/comparison.md), are the intra-type comparisons, and so are
the universal methods
[`op ==`](../../../src/flan-system/skeletons/core/base/Any.flan#intra-type-equality-operators-x--y-and-x--y)
and
[`op <=>`](../../../src/flan-system/skeletons/core/base/Any.flan#quaternary-compare-operators-x--y-x--y-and-the-like).

## Types

* [`array`](../../../src/flan-system/skeletons/core/base/Array.flan) --
  `[1, "x", null]`
* [`blob`](../../../src/flan-system/skeletons/core/base/Blob.flan) --
  `#0x[01ab9927 5678]`
* [`boolean`](../../../src/flan-system/skeletons/core/base/Boolean.flan) --
  `true`
* [`float`](../../../src/flan-system/skeletons/core/base/Float.flan) --
  `3.14159`
* [`hash`](../../../src/flan-system/skeletons/core/base/Hash.flan) --
  `#base64[md5: CY9rzUYh03PK3k6DJie09g]`
* [`int`](../../../src/flan-system/skeletons/core/base/Int.flan) -- `76543`
* [`message`](../../../src/flan-system/skeletons/core/base/Message.flan) --
  `#.round(2, mode: @half)`
* [`null`](../../../src/flan-system/skeletons/core/base/Null.flan) -- `null`
* [`pickle`](../../../src/flan-system/skeletons/core/base/Pickle.flan) --
  `#MyType@123 { x: 876 }`
* [`quant`](../../../src/flan-system/skeletons/core/base/Quant.flan) --
  `#quant[durationNsec: 123123456]`
* [`record`](../../../src/flan-system/skeletons/core/base/Record.flan) --
  `{ key: "value", otherKey: ["other", "value"] }`
* [`string`](../../../src/flan-system/skeletons/core/base/String.flan) --
  `"I am stringy!"`
* [`symbol`](../../../src/flan-system/skeletons/core/base/Symbol.flan) --
  `@MySymbol`
* [`undefined`](../../../src/flan-system/skeletons/core/base/Undefined.flan) --
  `undefined`

Taken together, these cover:

* Everything representable in JSON: `array`, `boolean`, `float`, `null`,
  `record`, and `string`. (JSON's single number type is `float` here; a JSON
  number is never an `int`.)
* Further territory available in JavaScript: `blob`, `int` (arbitrary
  precision; equivalent to JavaScript `bigint`), `symbol`, and `undefined`.
* A general `pickle` type, which is meant to be a catch-all for type-tagged
  data (which isn't mistaken for any other type), a `hash` type for the
  common special case of a tagged digest, a `quant` type for a number
  with a unit, and a `message` type for a method call with its target taken
  away.
* The other kinds of value of the Fabric data model: the temporal quantities,
  each as a `quant` under one of the [standard quant
  units](../../../src/flan-system/skeletons/core/base/Quant.flan#overview-and-semantics)
  (`#quant[epochDay: 20000]`), and key pairs and markers of unavailable data,
  each as a pickle under one of the [standard pickle
  tags](../../flan/standard-pickle-tags.md) (`#Unavailable@1 { reason: "pending"
  }`).

Other sensible basic types may be added over time. See
[Future types](#future-types) below.

Each type's page has these sections, in this order, after a list of them:

* **Overview and semantics**: what a value of the type is, and the part of the
  `labs` data model it corresponds to.
* **FVAL1 syntax**: how a value of the type is written in FVAL1, as productions
  in the FVAL1 chapter's [notation](../../formats/fval1/README.md#notation) and
  the rules that go with them. The FVAL1 chapter collects every type's
  productions into one [grammar](../../formats/fval1/README.md#grammar).
* **Canonical output syntax**: the one text that FVAL1 writes for a value of
  the type, in each of the
  [output forms](../../formats/fval1/README.md#output-forms).
* **Flan syntax**: what [Flan](../../flan/README.md) adds to the type's FVAL1
  syntax.
* A topic of the type's own, if it has one, such as the display width of a
  [`string`](../../../src/flan-system/skeletons/core/base/String.flan#display-width).
* **What the methods share**: the type's class, and the rules which its methods
  share.
* The summary of the class's methods, and an entry for each.
* **References**: what the page draws on, the part of the `labs` data model's
  specification among them.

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
[`string`](../../../src/flan-system/skeletons/core/base/String.flan) is also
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
[`pickle`](../../../src/flan-system/skeletons/core/base/Pickle.flan) names the
type of its payload, the tag of a
[`hash`](../../../src/flan-system/skeletons/core/base/Hash.flan) names the
algorithm that made it, and the unit of a
[`quant`](../../../src/flan-system/skeletons/core/base/Quant.flan) is a tag that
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
  [symbols](../../../src/flan-system/skeletons/core/base/Symbol.flan) (with a
  version or without), and unquoted [record
  keys](../../../src/flan-system/skeletons/core/base/Record.flan).
* Text past a limit is outside the syntax, like any other text that does not
  fit it: a syntax error where it is read unquoted, and written quoted where
  a quoted form exists, as for a long symbol or record key. FVAL1 cannot
  write a pickle, hash, or `quant` whose tag is past a limit.
* A tag is never quoted in FVAL1, which reads and writes a pickle only if
  its tag is a type tag, and a hash or a `quant` only if its tag is in the
  tag syntax. [Flan](../../flan/README.md) reads broader tags in a program's
  literals, as the
  [`pickle`](../../../src/flan-system/skeletons/core/base/Pickle.flan#flan-syntax),
  [`hash`](../../../src/flan-system/skeletons/core/base/Hash.flan#flan-syntax),
  and
  [`quant`](../../../src/flan-system/skeletons/core/base/Quant.flan#flan-syntax)
  pages describe: any quoted tag, and an unquoted tag with prefixes and no
  version, though not an unquoted pickle tag that is a single identifier with no
  version. FVAL1 cannot write a value with such a tag, and the [`debug`
  form](../../formats/debug.md) can.

A tag's text is the string of the
[`symbol`](../../../src/flan-system/skeletons/core/base/Symbol.flan) that the
getter call `.tag` yields, and a symbol whose string is a tag is written
unquoted: `@Donut@2`, `@fid1`.

The tag syntax is also the unquoted syntax of a [record
key](../../../src/flan-system/skeletons/core/base/Record.flan), along with
minimal whole numbers: `{ Tag@1: 1, com.example.Thing@2: 2, a: 3 }`. The key is
the tag's text, as a string, and its place is a [tag's
place](../../flan/errors.md#tokens), so an unquoted key is one token like any
other tag.

### Tags in interchange

The Common Fabric `labs` project's data model defines both syntaxes above,
and sets conventions for the tags that travel between implementations. The conventions are not syntax: a reader sorts tags by syntax
alone, and treats a tag that departs from a convention like any other.

* Its interchange formats, FVAL1 and [FVJ1](../../formats/fvj1.md), carry a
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
  units](../../../src/flan-system/skeletons/core/base/Quant.flan#overview-and-semantics)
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
  a type tag, and may reach an interchange format.
  This implementation's use of the prefix is
  [the `core.`
  namespace](../../../src/flan-system/skeletons/core/base/Pickle.flan#the-core-namespace).
* Two of the data model's type tags, the [standard pickle
  tags](../../flan/standard-pickle-tags.md) (`KeyPair@1` and `Unavailable@1`),
  name kinds of value that are pickles here, which FVJ1 gives a form of its own.
  Four more, `EpochNsec@1`, `EpochDay@1`, `DurationNsec@1`, and `DurationDay@1`,
  are FVJ1's forms of the [standard quant
  units](../../../src/flan-system/skeletons/core/base/Quant.flan#overview-and-semantics).
  To every other format, and to Flan, all six are tags like any other.

## Methods

[Flan](../../flan/README.md) works with a value by calling a **method** of the
value's [class](../../../src/flan-system/skeletons/core/base/Class.flan),
written after an expression and applying to its value: a method call
(`.name(arguments)`), or one of the forms that stand for one, a getter call
(`.name`), the bracket form (`[key]`), or a call (`(arguments)`); written before
it, a prefix operator (`!a`, `~a`, `+a`, `-a`), which stands for one too; or
written between two values, an arithmetic or bitwise operator (`a + b`, `a &
b`), which calls the first operand's method with the second, or a comparison
operator, which calls the comparison methods below. FVAL1 has none of them.
Everything a value responds to is a method, and the form says which: a getter
call `.name` calls the method `get name`, the bracket form the method `op []`, a
call the method `op ()`, a prefix operator the method `op`, one space, and the
operator (`!a` calls `op !`), and an arithmetic or bitwise operator the first
operand's method of the same name (`a + b` calls `op +`), as Flan's
[desugaring](../../flan/desugaring.md) states.

The class of each type has a page in the
[reference](../../../src/flan-system/skeletons/core/base.flan), with an entry
for each of its methods. A method the class does not have is a runtime error. An
entry gives the method's signature in the manual's type notation. That of an
operator or a bracket form is headed by its name in words, and has the method's
own name in its signature, as in `."op []"(index :: Int)`.

### Methods several types share

A method means the same wherever it applies. The class's page in the
[reference](../../../src/flan-system/skeletons/core/base.flan) specifies what it
does for one type, and this section has the rules which the types share.

Most of these methods yield a value, so that one can be followed by another. A
lookup, which is `op []` or one of the `locate` methods, may [produce
`void`](../../flan/evaluation.md#producing-void), and takes `??` or `?` first.
`.forEach()` always produces `void`.

The **array-like types** are arrays, strings, and `blob`s, each indexed by
`int`, from zero (a string by code point). They share the methods that read or
visit elements: the index operator, `.length`, `.size`, `.keys()`,
`.forEach()`, `.map()`, the [search methods](#the-search-methods), and
[slices](#slices). A record has the index operator, by key, and `.size`,
`.keys()`, `.forEach()`, and `.map()`. The methods that make a [changed
copy](#changed-copies), and `.filter()`, are records' and arrays' only.

* **Lookup.** The bracket form `[key]` calls `op []`, with a record's key, a
  `symbol` (or a `string` naming it), or an array-like value's index, an `int`.
  Where there is nothing at the key or index, it produces `void`, so that
  `it[k] ?? d` gives a default. A key of the wrong class is an error.
* **`.length` and `.size`.** The `.length` is of a value whose elements have a
  defined order, an array, a string, or a `blob`. The `.size` is the count of
  elements in a value that has a variable number of them, ordered or not, and so
  a record has one too. The two differ only for an array with holes, which
  count toward its `.length` alone.

The types that have parts, rather than elements, get them through getters named
for the parts: a pickle's `.tag` and `.payload`, a `hash`'s `.tag` and `.blob`,
a `quant`'s `.unit` and `.value`, a message's `.name`, `.args`, and `.keywords`,
and a `symbol`'s `.string`.

### The visiting methods

`.forEach()`, `.map()`, and `.filter()` call a function once for each element of
an array-like value, or for each property of a record. `.filter()` is records'
and arrays' only. They share these rules:

* **What is visited, in what order.** They visit a record's properties in the
  order of their keys' names, and an array-like value's elements in the order of
  their indices, an array's holes being skipped. `.keys()` gives those same keys
  or indices, in that order. The value is immutable, so nothing that the
  function does can change what is visited.
* **The arguments.** The function is called with two, first the key or index,
  and then the value there, which is what `[key]` gives for it.
* **The call.** The function may be any
  [callable](../../../src/flan-system/skeletons/core/base/Function.flan#callables),
  and its call is like any other. So it must take two arguments, and an escape
  from it passes through the method, as a [`break` of a named
  `block`](../../flan/blocks.md#named-blocks-and-break) around the method call
  does, which is how to stop early. The calls are made one after another, so
  they do not deepen the [recursion](../../limits.md#recursion-depth) as nested
  calls do.
* **The result.** `.forEach()` does not use the function's results, and produces
  `void`. `.map()` makes a value of the same type of them, each in its key's or
  index's place. `.filter()` keeps the entries for which the function yields
  `true`, and the function must yield a `boolean`.
* **A result of `void`.** For `.map()`, its meaning is the type's: a record
  leaves the key out, an array has a hole there, and for a string or a `blob` it
  is an error. For `.filter()`, it is an error.
* **No change.** Where every result of `.map()` is the element it was called
  with (for an array or a record, the [same
  value](../../limits.md#the-same-value), and for a string or a `blob`, an equal
  one), or `.filter()` leaves nothing out (and there are no holes), the result
  is the value itself.

### Changed copies

A value never changes, so a record or an array has methods which make a changed
copy: `.with()` sets the value at a key or index, `.without()` takes away what
is there, and `.overlay()` lays the properties or elements of others over the
value's own. They share these rules:

* Each takes any number of arguments, none included, and applies them in order,
  so that a later one wins.
* `.with()` takes its arguments in pairs, a key or index and its value. Exactly
  one argument is a key or index with no value, which sets nothing. Any other
  odd number of them is an error. An optional entry of a literal, as in
  `{ ...r, a: ?v }` or `[...xs, 0: ?v]`, is a call of `.with()` with just that
  entry, so where `v` produces `void`, it sets nothing.
* An array keeps its other elements at their indices. `.without()` leaves a hole
  where an element was. `.with()` and `.without()` lengthen an array, with
  holes, to reach an index at or beyond its length, and the result of
  `.overlay()` is as long as the longest of the arrays.
* **No change.** Where a call changes nothing, its result is the value itself,
  or for `.overlay()` one of the others, not a copy, in the cases which each
  method's entry in the reference states. `.with()`, and arrays' `.overlay()`,
  find whether a call changes anything by comparing each element or value which
  it sets with the one there, by the data model's [equality](#equality), so that
  on values nested past the limit on nesting, such a call may be a comparison's
  error ([comparisons past the
  limit](../../limits.md#comparisons-past-the-limit) has the order in which it
  compares them).

### The search methods

The search methods, on the array-like types (arrays, strings, and `blob`s), are
named for where a search starts and what it looks for:

* `.locate(item)` and `.locateLast(item)` look for one element, from the start
  or from the end.
* `.locateSeq(seq)` and `.locateLastSeq(seq)` look for a run of elements, which
  is a value of the same type.
* `.startsWith(item)`, `.endsWith(item)`, `.startsWithSeq(seq)`, and
  `.endsWithSeq(seq)` ask the like at either end, yielding a `boolean`.

They share these rules:

* **An item** is an element as `[index]` gives it: any value for an array, a
  one-code-point string for a string, an `int` from 0 to 255 for a `blob`.
  Anything else is an error for the last two.
* **What is found.** The `locate` methods yield the index where the element or
  run starts, or `void` where there is none (unlike JavaScript's `-1`), so that
  `??` gives a default and `?` makes a test: `s.locateSeq(t)?` is whether `s`
  holds `t`.
* **What matches.** Elements are compared by the data model's
  [equality](#equality), which is never an error, values of different types
  being simply unequal. A hole matches nothing, so a run is never found across
  one, and a run to look for may not have one.
* **Where a search starts.** Each `locate` method takes the keyword argument
  `from:`, an `int`. A forward one (`locate`, `locateSeq`) finds the first match
  starting at or after it, and a backward one (`locateLast`, `locateLastSeq`)
  the last match starting at or before it. `from` may not be negative (an
  error), and one past the length is the length. Without it, the forward search
  starts at `0` and the backward one at the length.
* **An empty run** occurs at every index from `0` through the length, so it is
  found at `from` (or `0` forward, or the length backward), and every value
  starts and ends with it.

### Slices

The [slice
forms](../../flan/expressions.md#getter-calls-method-calls-bracket-forms-and-calls),
on the array-like types, `[start..end]` and `[start..!end]`, call the methods
`op [..]` and `op [..!]`. Each makes a value of the receiver's type, of its
elements (code points, bytes) from index `start` through `end`, with `end`
itself included by `op [..]` and not by `op [..!]`.

* With the start alone (`[start..]`), a slice runs to the end. With no start
  (`[..end]`), it starts at `0`.
* The start must be a non-negative `int`, and the end an `int` not less than the
  start. Each is an error otherwise.
* Both ends are clamped to the length. An end past the last index takes the rest
  of the value, and a start at or past the length takes nothing, so that the
  result is empty.
* An array's holes are taken as its elements are, each staying a hole.
* A slice of the whole value is the value itself.

### Universal methods

Every value has the methods of the
[class](../../../src/flan-system/skeletons/core/base/Class.flan) `Any`, which
every other class is under. The class's [reference
page](../../../src/flan-system/skeletons/core/base/Any.flan) specifies them:

* [`.class`](../../../src/flan-system/skeletons/core/base/Any.flan#class) and
  [`.hash()`](../../../src/flan-system/skeletons/core/base/Any.flan#hash), which
  give the value's class and its [hash](../../formats/hashing.md).
* Four which compare it with another value:
  [`op :==:`](../../../src/flan-system/skeletons/core/base/Any.flan#data-model-equality-operators-x--y-and-x--y)
  and
  [`op :<=>:`](../../../src/flan-system/skeletons/core/base/Any.flan#trinary-compare-operators-x--y-x--y-and-the-like),
  by the data model's [equality](#equality) and [order](#order), and
  [`op ==`](../../../src/flan-system/skeletons/core/base/Any.flan#intra-type-equality-operators-x--y-and-x--y)
  and
  [`op <=>`](../../../src/flan-system/skeletons/core/base/Any.flan#quaternary-compare-operators-x--y-x--y-and-the-like),
  by the [intra-type comparisons](#the-intra-type-comparisons).
* [`op as`](../../../src/flan-system/skeletons/core/base/Any.flan#coercion-operator-x-as-c),
  the value's side of the [coercion
  operator](../../flan/operators.md#the-coercion-operator-as) `as`.

A class's own page has an entry for one of these only if the class defines it
anew, as some do `op as`.

The methods `op ==` and `op <=>` of an array, a record, a pickle, or a message
compare each pair of parts as the methods `op :==:` and `op :<=>:` do. Those of
a `quant` compare its value by the value's own method of the same name.

### Methods of each type

The reference specifies the methods of each type on the page of its class, and
every value has the universal methods too:
[`Array`](../../../src/flan-system/skeletons/core/base/Array.flan),
[`Blob`](../../../src/flan-system/skeletons/core/base/Blob.flan),
[`Boolean`](../../../src/flan-system/skeletons/core/base/Boolean.flan),
[`Float`](../../../src/flan-system/skeletons/core/base/Float.flan),
[`Hash`](../../../src/flan-system/skeletons/core/base/Hash.flan),
[`Int`](../../../src/flan-system/skeletons/core/base/Int.flan),
[`Message`](../../../src/flan-system/skeletons/core/base/Message.flan),
[`Null`](../../../src/flan-system/skeletons/core/base/Null.flan),
[`Pickle`](../../../src/flan-system/skeletons/core/base/Pickle.flan),
[`Quant`](../../../src/flan-system/skeletons/core/base/Quant.flan),
[`Record`](../../../src/flan-system/skeletons/core/base/Record.flan),
[`String`](../../../src/flan-system/skeletons/core/base/String.flan),
[`Symbol`](../../../src/flan-system/skeletons/core/base/Symbol.flan), and
[`Undefined`](../../../src/flan-system/skeletons/core/base/Undefined.flan).
Where the methods of a type share rules of their own, its page here has them,
under "Methods". The classes of the [runtime](../runtime/README.md)'s objects
have pages in the reference too.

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
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md):
  [section
  1](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#1-fabric-value-types),
  the data model's types, which this chapter's types follow; sections
  [2.5.1](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#251-syntax)
  through
  [2.5.3](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#253-interchange-and-implementation-latitude),
  the tag and type tag syntaxes of the interchange formats, their size limits
  included, and the conventions for tags described under [tags in
  interchange](#tags-in-interchange); and [section
  6.7](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#67-value-equality),
  value equality, with which [equality](#equality) here agrees, `nan` equal to
  itself and `-0.0` not equal to `0.0` among the rest.
* The same project's
  [`2-hash-byte-format.md`](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md),
  [section
  5](../../../archive/labs/docs/specs/space-model-formal-spec/2-hash-byte-format.md#5-object-key-sorting):
  object keys in the order of their UTF-8 bytes, which is the code point order
  of a [`record`](../../../src/flan-system/skeletons/core/base/Record.flan)'s
  keys in the [order](#order).
