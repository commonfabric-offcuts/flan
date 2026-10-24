Datatypes
=========

This section covers each of the different datatypes that are recognized as
`FabricValue`s.

Types:

* [`array`](array.md) -- `[1, "x", null]`
* [`boolean`](boolean.md) -- `true`
* [`bytes`](bytes.md) -- `(: 0x 01ab9927 5678 :)`
* [`float`](float.md) -- `3.14159`
* [`hash`](hash.md) -- `(# md5: CY9rzUYh03PK3k6DJie09g #)`
* [`instance`](instance.md) -- `(: MyType@123: { x: 876 } :)`
* [`integer`](integer.md) -- `76543`
* [`null`](null.md) -- `null`
* [`record`](record.md) -- `{ key: "value", otherKey: ["other", "value"] }`
* [`string`](string.md) -- `"I am stringy!"`
* [`symbol`](symbol.md) -- `@MySymbol`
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

Identifiers are used for unquoted record keys, unquoted symbol names, unquoted
instance type tags, and unquoted hash algorithm tags. In every one of those
positions, a quoted [`string`](string.md) is also accepted, which is how a name
that doesn't fit the identifier syntax (including the empty string) gets
written.

### Minimal whole numbers

A few syntaxes call for a **whole number in minimal form**: a decimal integer,
zero or greater, written with no sign, no `_` spacing, and no leading zeros.

```
wholeNumber ::= "0" | nonzeroDigit digit*
nonzeroDigit ::= "1" | ... | "9"
```

So `0`, `7`, and `123` are in minimal form, but `007`, `+7`, and `1_000` are
not. Minimal whole numbers are used for instance versions and for unquoted
numeric record keys.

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
written on a single line.

### Empty structured values

An empty array, an empty record, and an empty byte array are written as `[]`,
`{}`, and `(:0x:)` respectively, no matter the output form.

### Future types

These types are under consideration but not yet defined. The syntaxes shown are
possibilities, not commitments.

* `set`: an unordered collection of distinct values, possibly written
  `[: value, value :]`.
* `map`: an unordered collection of key-value pairs where the keys may be any
  value (unlike `record`, whose keys are strings), possibly written
  `{: key: value, key: value :}`.

## Accessors

The [accessors](../accessors.md) page covers the general syntax and semantics.
This section defines what each accessor name means, wherever it applies.

### `.type`

Every value supports `.type`, which yields the name of the value's type as a
string: one of `"array"`, `"boolean"`, `"bytes"`, `"float"`, `"hash"`,
`"instance"`, `"integer"`, `"null"`, `"record"`, `"string"`, `"symbol"`, or
`"undefined"`. Notably, the type of an instance is `"instance"` and not its tag.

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
* `.tag` -- Gets the type tag of an instance, or the algorithm tag of a hash.

### Summary by type

| Type        | `[key]` | `.length` | `.size` | Others                |
|-------------|---------|-----------|---------|-----------------------|
| `array`     | yes     | yes       | yes     |                       |
| `boolean`   |         |           |         |                       |
| `bytes`     | yes     | yes       | yes     |                       |
| `float`     |         |           |         |                       |
| `hash`      |         |           |         | `.tag`, `.bytes`      |
| `instance`  |         |           |         | `.tag`, `.payload`    |
| `integer`   |         |           |         |                       |
| `null`      |         |           |         |                       |
| `record`    | yes     |           | yes     |                       |
| `string`    | yes     | yes       | yes     |                       |
| `symbol`    |         |           |         | `.string`             |
| `undefined` |         |           |         |                       |

Every type additionally supports `.type`.
