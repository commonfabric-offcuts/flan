Data model
==========

The **interchange data model** is the set of values that the `fabrival`
library and the `fvi` tool read, write, and compute with. A value of the model
is a `FabricValue`: a piece of data drawn from a fixed set of types, each of
which has a page of its own in this chapter. The model follows the data model
of the Common Fabric [`labs`](https://github.com/commonfabric/labs) project
(`docs/specs/space-model-formal-spec/1-fabric-values.md`), and each type's page
names the part of that model it corresponds to.

[FVAL1](../formats/fval1/README.md) is the model's native textual
representation, and this chapter states each type's syntax and output in its
terms. The other formats, [FVJ1](../formats/fvj1.md),
[JSON and JSONC](../formats/json.md), and the [`debug`
form](../formats/debug.md), map values onto syntaxes of their own.
[Flan](../flan/README.md), the language, extends FVAL1's syntax so that a
program can compute values, and reaches into values through the accessors
each type's page lists.

Contents:

* The type pages, listed under [Types](#types).
* [Hashing](./hashing.md): `.hash` and `.hashUsing()`, and the hash
  algorithms.

## Values

* Every value has exactly one type, one of those listed below, and the
  accessor `.type` names it.
* A value is a tree. An `array`, a `record`, or an `instance` contains other
  values, which may contain values in turn; nothing contains itself.
* A value is its content, and nothing else. Two texts which spell the same
  content, such as `0xff` and `255`, or `{ a: 1, b: 2 }` and `{ b: 2, a: 1 }`,
  spell the same value, and the value keeps no trace of which spelling it came
  from. Values that are equal have the same [hash](./hashing.md).
* Values of different types are never equal: the integer `1` is not the float
  `1.`, the symbol `@abc` is not the string `"abc"`, and an instance tagged
  `Bytes@1` is not a `bytes` value, whatever its payload.

## Types

* [`array`](array.md) -- `[1, "x", null]`
* [`boolean`](boolean.md) -- `true`
* [`bytes`](bytes.md) -- `[: 0x 01ab9927 5678 :]`
* [`durationDay`](durationDay.md) -- `##durationDay(90)`
* [`durationNsec`](durationNsec.md) -- `##durationNsec(1_500_000_000)`
* [`epochDay`](epochDay.md) -- `##epochDay(20000)`
* [`epochNsec`](epochNsec.md) -- `##epochNsec(1700000000000000000)`
* [`float`](float.md) -- `3.14159`
* [`hash`](hash.md) -- `[: md5: CY9rzUYh03PK3k6DJie09g :]`
* [`instance`](instance.md) -- `#MyType@123 { x: 876 }`
* [`integer`](integer.md) -- `76543`
* [`keyPair`](keyPair.md) -- `##keyPair { algorithm: "Ed25519", ... }`
* [`null`](null.md) -- `null`
* [`record`](record.md) -- `{ key: "value", otherKey: ["other", "value"] }`
* [`regExp`](regExp.md) -- `##regExp { source: "a+b", flags: "i" }`
* [`string`](string.md) -- `"I am stringy!"`
* [`symbol`](symbol.md) -- `@MySymbol`
* [`unavailable`](unavailable.md) -- `##unavailable { reason: "pending" }`
* [`undefined`](undefined.md) -- `undefined`

Taken together, these cover:

* Everything representable in JSON: `array`, `boolean`, `float`, `null`,
  `record`, and `string`. (JSON's single number type is `float` here; a JSON
  number is never an `integer`.)
* Further territory available in JavaScript: `bytes`, `integer` (arbitrary
  precision; equivalent to JavaScript `bigint`), `symbol`, and `undefined`.
* A general `instance` type, which is meant to be a catch-all for type-tagged
  data (which isn't mistaken for any other type), and a `hash` type for the
  common special case of a tagged digest.
* The remaining primitive types of the Fabric data model: the temporal
  quantities `epochNsec`, `epochDay`, `durationNsec`, and `durationDay`, plus
  `keyPair`, `regExp`, and `unavailable`. These have no syntax of their own;
  they are written in the [primitive form](#primitives-and-the-primitive-form)
  described below.

Other sensible basic types may be added over time. See
[Future types](#future-types) below.

Each type's page has the same five sections, in the same order:

* **Overview and semantics**: what a value of the type is, and the part of the
  `labs` data model it corresponds to.
* **FVAL1 syntax**: how a value of the type is written in FVAL1, as productions
  in the FVAL1 chapter's [notation](../formats/fval1/README.md#notation) and the
  rules that go with them. The FVAL1 chapter collects every type's productions
  into one [grammar](../formats/fval1/README.md#grammar).
* **Canonical output syntax**: the one text that FVAL1 writes for a value of
  the type, in each of the
  [output forms](../formats/fval1/README.md#output-forms).
* **Flan syntax**: what [Flan](../flan/README.md) adds to the type's FVAL1
  syntax.
* **Accessors**: the getters and methods the type has, besides the
  [universal accessors](#universal-accessors).

## Common definitions

### Identifiers

An **identifier** is a non-empty sequence of ASCII-alphanumeric characters of
length up to 256, which must start with an alpha (non-numeric) character.

```
identifier ::= alpha (alpha | digit)*        (at most 256 characters)
alpha      ::= "a" | ... | "z" | "A" | ... | "Z"
digit      ::= "0" | ... | "9"
```

An identifier is a token: it cannot contain whitespace or comments.

Identifiers are used for unquoted symbol names, and the components of
[tags](#tags) follow the same rule, so an identifier is also a tag (one with
no prefix and no version) and may be an unquoted record key. For a record key
or a symbol name, a quoted [`string`](string.md) is also accepted, which is
how a name that doesn't fit the unquoted syntax (including the empty string)
gets written.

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
**version**, the `@<version>` of a tag or of an unquoted symbol, is a minimal
whole number of at least 1: `1` and `12` are versions, but `0` and `01` are
not.

### Tags

A **tag** names a kind of thing: the tag of an [`instance`](instance.md)
names the type of its payload, and the tag of a [`hash`](hash.md) names the
algorithm that made it. Both are written in the **tag syntax** of the data
model's interchange formats, `(<prefix>.)*<name>(@<version>)?`:

```
tag       ::= component ("@" version)?                (at most 10 components)
            | (component ".")+ component "@" version
typeTag   ::= (component ".")* component "@" version  (at most 10 components)
component ::= alpha (alpha | digit)*                  (at most 256 characters)
```

* Each prefix and the name is a **component**: an ASCII letter followed by
  ASCII letters and digits, in any case. The version is a
  [version](#minimal-whole-numbers), a whole number of at least 1 in minimal
  form.
* The version is optional on a tag with no prefix, and required on one with a
  prefix: `fid1`, `sha256`, `Donut@2`, and `com.example.Digest@2` are tags,
  while `com.example.Digest` is not.
* A **type tag** is a tag with a version, whatever its prefixes: `Donut@2`,
  `widget@1`, `quote@1`, and `com.example.Widget@2` are type tags, while
  `Widget`, `widget`, and `fid1` are not. An instance's tag is a type tag; a
  hash's algorithm tag names an algorithm rather than a type, and needs no
  version.
* A tag is a token: no whitespace or comment anywhere in it, and no empty
  component. So `a .b`, `a. b`, `a..b`, `.a`, `a.`, and `a@1.b` are all syntax
  errors, as are `a.1`, `Abc@0`, and `Abc@01`, in Flan too.
* A tag has **size limits**: at most ten components, the prefixes and the
  name counted together; each component at most 256 characters, the length
  limit of an [identifier](#identifiers); and a version of at most ten
  digits. So `a.b.c.d.e.f.g.h.i.j@1` and `Abc@1234567890` are tags, while
  `a.b.c.d.e.f.g.h.i.j.k@1`, `Abc@12345678901`, and a name of 257 letters are
  not. The same limits bound each unquoted form built from components: Flan's
  broader unquoted tags, unquoted [symbols](symbol.md) (with a version or
  without), and unquoted [record keys](record.md).
* Text past a limit is outside the syntax, like any other text that does not
  fit it: a syntax error where it is read unquoted, and written quoted where
  a quoted form exists, as for a long symbol or record key. FVAL1 cannot
  write an instance or hash whose tag is past a limit.
* A tag is never quoted in FVAL1, which reads and writes an instance only if
  its tag is a type tag, and a hash only if its tag is in the tag syntax.
  [Flan](../flan/README.md) reads broader tags in a program's literals, as the
  [`instance`](instance.md#flan-syntax) and [`hash`](hash.md#flan-syntax) pages
  describe; FVAL1 cannot write a value with such a tag, and the
  [`debug` form](../formats/debug.md) can.

A tag's text is the string of the [`symbol`](symbol.md) that the accessor
`.tag` yields, and a symbol whose string is a tag is written unquoted:
`@Donut@2`, `@fid1`.

The tag syntax is also the unquoted syntax of a [record key](record.md), along
with minimal whole numbers: `{ Tag@1: 1, com.example.Thing@2: 2, a: 3 }`. The
key is the string the tag spells, and its place is a tag's place, so an
unquoted key is one token like any other tag.

### Tags in interchange

The Common Fabric `labs` project's data model defines both syntaxes above,
and sets conventions for the tags that travel between implementations. The
conventions are not syntax: a reader sorts tags by syntax alone, and treats a
tag that departs from a convention like any other.

* Its interchange formats, FVAL1 and [FVJ1](../formats/fvj1.md), carry an
  instance's tag only if it is a type tag, and a hash's algorithm tag only if
  it is in the tag syntax. Writing a value with any other tag in such a format
  is an error, and so is reading one.
* The name of a type tag starts with a capital letter, as in `Bytes@1` and
  `com.example.Widget@2`. This is convention, not syntax: `widget@1` is a
  type tag like any other.
* A tag with no prefix is reserved for what the data model's own
  specifications define: the types they define, whose type tags are
  versioned (`Bytes@1`, `Map@1`), and the names they give without a version,
  which are the hash algorithm tags (`fid1`, `sha256`) and FVJ1's names for
  its own forms (`quote`, `object`, `hole`). Anyone else defining a tag gives
  it a prefix.
* A tag with a prefix and no version, such as `core.Globals`, is the
  recommended form for an implementation's use of tags outside interchange.
  It is outside the interchange syntax, so it never reaches an interchange
  format.
* Each implementation is recommended to reserve the prefix `core.` for its
  own purposes, where an unversioned tag is the expected form. A `core.` tag
  with a version is still a type tag, and may reach an interchange format.
  This implementation's use of the prefix is
  [the `core.` namespace](instance.md#the-core-namespace).

### Primitives and the primitive form

Every type other than `array`, `record`, and `instance` is a **primitive**: a
value with no elements or properties of its own, whatever its internal
structure. (`hash` and `keyPair` have parts, but no accessor reaches into them
the way `[key]` reaches into a record.)

Any primitive can be written in the **primitive form**, which names the type
explicitly and then gives a payload, in the same shape an
[`instance`](instance.md) takes, with `##` where an instance has `#`:

```
primitiveForm ::= "##" typeName formPayload
formPayload   ::= "(" value ")" | array | record
typeName      ::= "boolean" | "bytes" | "durationDay" | "durationNsec"
                | "epochDay" | "epochNsec" | "float" | "hash" | "integer"
                | "keyPair" | "null" | "regExp" | "string" | "symbol"
                | "unavailable" | "undefined"
```

* `##` is a token of its own, distinct from an instance's `#`: `#epochDay(7)`
  is an instance tagged `epochDay` (which FVAL1 refuses, the tag having no
  version), and `##epochDay(7)` is an `epochDay`.
* The type name immediately follows the `##`, with no whitespace or comment
  between, as an instance's tag follows its `#`: `## epochDay(1)` is a syntax
  error. It is one of the names above, written exactly as shown; any other
  name, including `array`, `record`, and `instance`, is a syntax error. For
  regularity with tags, the name may also be a quoted string
  (`##"epochDay"(1)`), though since every type name fits the unquoted syntax
  there is never a reason to write it so, and output never does.
* The payload is a value whose syntax depends on the type, in parentheses; or,
  when it is an [`array`](array.md) or a [`record`](record.md), written right
  after the name with its own brackets, as an instance's may be:
  `##keyPair { ... }` is `##keyPair({ ... })`. Whitespace and comments
  between the name and the `(`, `[`, or `{` are optional.
* For a type that has its own direct syntax, the payload is simply a value of
  that type, so the primitive form is a long-hand spelling of the same value:
  `##integer(1234)` is `1234`, `##string("x")` is `"x"`, and
  `##bytes([: 0x 01 :])` is `[: 0x 01 :]`. A payload of the wrong type
  (`##integer(1.5)`) is a syntax error. For the types that have no direct
  syntax, each type's page says what its payload looks like.

The primitive form exists for two reasons. First, it is the only spelling of
the primitive types that have no direct syntax. Second, it gives every
primitive a spelling that names its type, which leaves room for alternative
"spellings" of a type's values to be defined later inside the form, without
touching the rest of the syntax.

On output, a type that has a direct syntax is always written in that syntax,
never in the primitive form, and a type that has only the primitive form is
written in it, laid out as an instance is; each type's page gives the
details. In a Flan program, a primitive form's payload is read as an
instance's is, an expression in its parentheses, as the
[Flan](../flan/README.md#expressions) chapter describes.

## Accessors

The accessors are how [Flan](../flan/README.md) reaches into a value: a
getter (`.name`), a method (`.name(arguments)`), or the bracket form
(`[key]`), each a step of an expression. FVAL1 has no accessors. Each type's
page lists the ones its type has, and an accessor the type does not have is a
runtime error. An accessor means the same wherever it applies:

* `[key]` gets an element or property by key or index: a record's by its
  string key, and an array's, a string's, or a byte array's by zero-based
  integer index. A key or index that does not exist is an error, and so is
  one of the wrong type.
* `.length` is the length of a value whose elements have a defined order: an
  array, a string, or a byte array.
* `.size` is the count of elements in a value that has a variable number of
  them, ordered or not: a record, an array, a string, or a byte array.
* `.tag` and `.payload` are the parts of a tagged value, and the types that
  have parts of their own get them through accessors named for the parts, as
  if they had a syntax of their own (`.value`, `.algorithm`, `.source`, and so
  on).

Every accessor yields a value, so a step can always be followed by another.

### Universal accessors

Every type has these three:

* `.type` -- The name of the value's type, as a [`symbol`](symbol.md): one of
  `@array`, `@boolean`, `@bytes`, `@durationDay`, `@durationNsec`,
  `@epochDay`, `@epochNsec`, `@float`, `@hash`, `@instance`, `@integer`,
  `@keyPair`, `@null`, `@record`, `@regExp`, `@string`, `@symbol`,
  `@unavailable`, or `@undefined`. `.type.string` gets the name as a string.
  The type of an instance is `@instance` and not its tag, and the type of a
  primitive written in primitive form is the type named in the form
  (`##epochDay(7).type` is `@epochDay`).
* `.hash` -- The value's hash under the default hash algorithm, as a `hash`
  value.
* `.hashUsing(<algorithm>)` -- The value's hash under the named algorithm, a
  method whose one argument is a `symbol` naming an algorithm
  (`.hashUsing(@fid1)`), yielding a `hash` value whose tag is that symbol.
  Any other name, or an argument of another type (a string included), is an
  error.

The [hashing](./hashing.md) page specifies `.hash` and `.hashUsing()`, the
default algorithm, and how each algorithm hashes each type.

### Accessors by type

| Type           | `[key]` | `.length` | `.size` | Others                |
|----------------|---------|-----------|---------|-----------------------|
| `array`        | yes     | yes       | yes     |                       |
| `boolean`      |         |           |         |                       |
| `bytes`        | yes     | yes       | yes     |                       |
| `durationDay`  |         |           |         | `.value`              |
| `durationNsec` |         |           |         | `.value`              |
| `epochDay`     |         |           |         | `.value`              |
| `epochNsec`    |         |           |         | `.value`              |
| `float`        |         |           |         |                       |
| `hash`         |         |           |         | `.tag`, `.bytes`      |
| `instance`     |         |           |         | `.tag`, `.payload`    |
| `integer`      |         |           |         |                       |
| `keyPair`      |         |           |         | `.algorithm`, `.publicKey`, `.privateKey` |
| `null`         |         |           |         |                       |
| `record`       | yes     |           | yes     |                       |
| `regExp`       |         |           |         | `.source`, `.flags`, `.flavor` |
| `string`       | yes     | yes       | yes     | `.displayWidth`       |
| `symbol`       |         |           |         | `.string`             |
| `unavailable`  |         |           |         | `.reason`, `.errorKind`, `.errorMessage` |
| `undefined`    |         |           |         |                       |

Every type additionally has the universal accessors `.type`, `.hash`, and
`.hashUsing()`.

## Future types

These types are under consideration but not yet defined. The syntaxes shown are
possibilities, not commitments.

* `set`: an unordered collection of distinct values, with a syntax not yet
  chosen (`[: ... :]` being the delimiters of `bytes` and `hash`).
* `map`: an unordered collection of key-value pairs where the keys may be any
  value (unlike `record`, whose keys are strings), possibly written
  `{: key: value, key: value :}`.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md`: section 1, the
  data model's types, which this chapter's types follow; and sections 2.5.1
  through 2.5.3, the tag and type tag syntaxes of the interchange formats and
  the conventions for tags described under
  [tags in interchange](#tags-in-interchange). The tag size limits are this
  project's, and not yet part of that specification.
