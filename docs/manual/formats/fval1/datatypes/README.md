Datatypes
=========

This section covers each of the different datatypes that are recognized as
`FabricValue`s.

Types:

* [`array`](array.md) -- `[1, "x", null]`
* [`boolean`](boolean.md) -- `true`
* [`bytes`](bytes.md) -- `[# 0x 01ab9927 5678 #]`
* [`durationDay`](durationDay.md) -- `##durationDay(90)`
* [`durationNsec`](durationNsec.md) -- `##durationNsec(1_500_000_000)`
* [`epochDay`](epochDay.md) -- `##epochDay(20000)`
* [`epochNsec`](epochNsec.md) -- `##epochNsec(1700000000000000000)`
* [`float`](float.md) -- `3.14159`
* [`hash`](hash.md) -- `[# md5: CY9rzUYh03PK3k6DJie09g #]`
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

* Everything representable in JSON: `array`, `boolean`, `float`, `integer`,
  `null`, `record`, and `string`. (JSON's single number type splits into
  `integer` and `float` here.)
* Further territory available in JavaScript: `bytes`, `symbol`, `undefined`,
  and arbitrary-precision `integer`.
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

Identifiers are used for unquoted record keys and unquoted symbol names, and
the components of instance type tags and hash algorithm tags follow the same
rule (see [the type tag syntax](instance.md#syntax)). For a record key or a
symbol name, a quoted [`string`](string.md) is also accepted, which is how a
name that doesn't fit the identifier syntax (including the empty string) gets
written. A tag is never quoted in FVAL1, which reads and writes only instance
tags in the type tag syntax and hash tags in the tag syntax; a program's
literals (the `fvi` language syntax) also accept a quoted tag.

### Minimal whole numbers

A few syntaxes call for a **whole number in minimal form**: a decimal integer,
zero or greater, written with no sign, no `_` spacing, and no leading zeros.

```
wholeNumber ::= "0" | nonzeroDigit digit*
version ::= nonzeroDigit digit*
nonzeroDigit ::= "1" | ... | "9"
```

So `0`, `7`, and `123` are in minimal form, but `007`, `+7`, and `1_000` are
not. Minimal whole numbers are used for unquoted numeric record keys. A
**version**, the `@<version>` of a tag or of an unquoted symbol, is a minimal
whole number of at least 1: `1` and `12` are versions, but `0` and `01` are
not.

### Primitives and the primitive form

Every type other than `array`, `record`, and `instance` is a **primitive**: a
value with no elements or properties of its own, whatever its internal
structure. (`hash` and `keyPair` have parts, but no accessor reaches into them
the way `[key]` reaches into a record.)

Any primitive can be written in the **primitive form**, which names the type
explicitly and then gives a payload, in the same shape an
[`instance`](instance.md) takes, with `##` where an instance has `#`:

```
primitiveForm ::= "##" typeName ("(" payload ")" | array | record)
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
* `payload` is a value whose syntax depends on the type, in parentheses; or,
  when it is an [`array`](array.md) or a [`record`](record.md), written right
  after the name with its own brackets, as an instance's may be:
  `##keyPair { ... }` is `##keyPair({ ... })`. Whitespace and comments
  between the name and the `(`, `[`, or `{` are optional.
* For a type that has its own direct syntax, the payload is simply a value of
  that type, so the primitive form is a long-hand spelling of the same value:
  `##integer(1234)` is `1234`, `##string("x")` is `"x"`, and
  `##bytes([# 0x 01 #])` is `[# 0x 01 #]`. A payload of the wrong type
  (`##integer(1.5)`) is a syntax error. For the types that have no direct
  syntax, each type's page says what its payload looks like.
* As with an instance, `[#` is always one token, so an array whose first
  element is a primitive form needs whitespace after its `[`:
  `[ ##epochDay(7)]`, never `[##epochDay(7)]` (see [`hash`](hash.md)).
* In a program, a primitive form's payload is read exactly as an instance's
  is: its parentheses hold an expression, and an array or record payload
  takes parts, as the [`fvi` language](../../../fvi-lang/README.md) page
  describes (`##epochDay(value["day"])`). The type name never does.

The primitive form exists for two reasons. First, it is the only spelling of
the primitive types that have no direct syntax. Second, it gives every
primitive a spelling that names its type, which leaves room for alternative
"spellings" of a type's values to be defined later inside the form, without
touching the rest of the syntax.

On output, a type that has a direct syntax is always written in that syntax,
never in the primitive form. A type that has only the primitive form is written
in it, laid out as an instance is: the same in both forms when the payload
is unstructured, `##epochNsec(123)`; and, when the payload is a record, with
no spaces in compact form (`##regExp{flags:"i",flavor:"es2025",source:"a+b"}`)
and spread across lines in simple indented form, the record's properties one
level in:

```
##regExp {
  flags: "i",
  flavor: "es2025",
  source: "a+b"
}
```

### Structured and unstructured values

The [output forms](../README.md#output-forms) treat types differently depending
on whether they have internal structure:

* **Structured** types contain other values or elements: `array`, `record`,
  `instance`, and `bytes`. In simple indented form these are spread across
  multiple lines, unless empty.
* **Barely structured**: `symbol`, which has a name but no elements, and is
  written identically in both forms.
* **Unstructured** types are everything else, also written identically in both
  forms.

`hash` has internal structure (a tag and a payload) but is nonetheless always
written on a single line. A primitive-form value with a record payload
(`keyPair`, `regExp`, `unavailable`) is written on multiple lines, with the
payload spread out inside.

### Empty structured values

An empty array, an empty record, and an empty byte array are written as `[]`,
`{}`, and `[#0x#]` respectively, no matter the output form.

### Future types

These types are under consideration but not yet defined. The syntaxes shown are
possibilities, not commitments.

* `set`: an unordered collection of distinct values, possibly written
  `[: value, value :]`.
* `map`: an unordered collection of key-value pairs where the keys may be any
  value (unlike `record`, whose keys are strings), possibly written
  `{: key: value, key: value :}`.

## Accessors

Accessors belong to the [`fvi` language](../../../fvi-lang), not to FVAL1;
that page covers the general syntax and semantics of expressions. This
section defines what each accessor name means, wherever it applies.

### `.type`

Every value supports `.type`, which yields the name of the value's type as a
[`symbol`](symbol.md): one of `@array`, `@boolean`, `@bytes`, `@durationDay`,
`@durationNsec`, `@epochDay`, `@epochNsec`, `@float`, `@hash`, `@instance`,
`@integer`, `@keyPair`, `@null`, `@record`, `@regExp`, `@string`, `@symbol`,
`@unavailable`, or `@undefined`. `.type.string` gets the name as a string.
Notably, the type of an instance is `@instance` and not its tag, and the type
of a primitive written in primitive form is the type named in the form
(`##epochDay(7).type` is `@epochDay`).

### `.hash`

Every value supports `.hash`, which yields the value's hash under the default
hash algorithm, as a `hash` value. The [hashing](../../../hashing.md) page
specifies it, along with `.hashUsing()` below.

### Baseline definitions

The remaining accessors are supported by some types but not others. Each
datatype page says which ones apply to that type; the meaning of each is the
same wherever it does apply.

* `[key]` or `[index]` -- Gets the value based on a record key, array index,
  string index, or byte array index. Record keys are strings; indices are
  zero-based integers. Non-existent keys and indices (including negative
  indices, array holes, and a key or index of the wrong type) are errors.
* `.bytes` -- Gets the payload of a hash (as a byte array).
* `.length` -- Gets the length of an array, string, or byte array. `.length` is
  generally applicable to value types that have a defined order of elements.
* `.payload` -- Gets the payload of an instance.
* `.size` -- Gets the size (value count) of a record, array, string, or byte
  array. `.size` is generally applicable to value types that have a variable
  number of elements within them, whether or not ordered.
* `.string` -- Gets the "key string" of a symbol.
* `.tag` -- Gets the type tag of an instance, or the algorithm tag of a hash,
  as a `symbol` whose string is the tag's text.

The types that exist only in primitive form each have accessors for their own
parts, exactly as if they had a syntax of their own:

* `.value` -- Gets the single encapsulated value of a primitive that wraps
  just one thing: the integer count of an `epochNsec`, `epochDay`,
  `durationNsec`, or `durationDay`.
* `.algorithm`, `.publicKey`, `.privateKey` -- Get the parts of a `keyPair`: a
  string and two byte arrays.
* `.source`, `.flags`, `.flavor` -- Get the parts of a `regExp`, each a string.
* `.reason`, `.errorKind`, `.errorMessage` -- Get the parts of an
  `unavailable`, each a string. `.errorKind` and `.errorMessage` are errors on
  a value that does not carry them.

### Methods

A method is applied with the [method form](../../../fvi-lang/README.md#steps),
`.name(arguments)`. The `fvi` language defines one method, which every type
supports:

* `.hashUsing(<algorithm>)` -- Computes the value's hash with the named
  algorithm, yielding a `hash` value whose tag is `<algorithm>`.
  `<algorithm>` is a `symbol` whose string names one of the algorithms the
  [hashing](../../../hashing.md) page defines (`.hashUsing(@fid1)`); any other
  name, or an argument of another type (a string included), is an error. That
  page also specifies how each algorithm hashes each type.

### Summary by type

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
| `string`       | yes     | yes       | yes     |                       |
| `symbol`       |         |           |         | `.string`             |
| `unavailable`  |         |           |         | `.reason`, `.errorKind`, `.errorMessage` |
| `undefined`    |         |           |         |                       |

Every type additionally supports `.type` and the method `.hashUsing()`.
