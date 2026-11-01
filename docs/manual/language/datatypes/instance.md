Types: `instance`
=================

An `instance` is the general form for type-tagged values. It pairs a **type
tag**, which names what kind of thing the value is, with a **payload**, which
is any value at all. It is meant to be a catch-all for data that has a type
beyond the built-in ones, in a way which can't be mistaken for any other type.

The language attaches no meaning to any particular tag or to the shape of the
payload. It is up to the producer and consumer of a value to agree on those.
The optional version in a tag is just a convention for evolving such
agreements over time.

## Syntax

```
instance ::= "[:" tag ":" value ":]"
tag      ::= identifier ("@" wholeNumber)? | string
```

* The unquoted type tag syntax is an [identifier](README.md#identifiers)
  followed optionally by an `@` and a whole number version in
  [minimal form](README.md#minimal-whole-numbers) (so no leading zeros:
  `Abc@01` is a syntax error). An unquoted tag is a token.
* The tag can be an arbitrary double-quoted [`string`](string.md) (including
  the empty string) if it doesn't fit the unquoted syntax.
* The payload can be any value. Both the tag and the payload are required:
  `[: Abc :]` and `[: Abc: :]` are syntax errors.

Examples:

```
[: MyType@123: { x: 876 } :]
[: Zoop: @boop :]
[: "not an identifier": [1, 2, 3] :]
[: "": null :]
```

The `[: ... :]` delimiters are shared with the
[primitive form](README.md#primitives-and-the-primitive-form), `[: /<type>:
<payload> :]`: a `/` right after the `[:` makes it a primitive form, and an
instance tag never begins with `/` unquoted, so `[: /epochDay: 7 :]` is an
`epochDay` while `[: "/epochDay": 7 :]` is an instance. (A byte array is
written in the `[# ... #]` form, as [`bytes`](bytes.md) describes.)

### Output forms

* The type tag is only quoted if necessary (that is, if it does not fit the
  unquoted syntax).
* In compact form, there are no spaces outside the payload: `[:Zoop:@boop:]`.
* In simple indented form, `[:` is on its own line, the tag and its colon start
  the next line at one deeper indentation level, followed by a space and the
  payload (which continues in indented form at that level), and `:]` is on its
  own line.

```
$ fvi <<<'[: Donut@2: { filled: false, coated: true } :]'
[:
  Donut@2: {
    coated: true,
    filled: false
  }
:]

$ fvi <<<'[: Zoop: @boop :]'
[:
  Zoop: @boop
:]

$ fvi --write-format=compact <<<'[: Zoop: @boop :]'
[:Zoop:@boop:]
```

## Accessors

* `.type` -- `"instance"` (and notably not the tag).
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../hashing.md).
* `.tag` -- Gets the type tag, as a string. The version, if any, is included
  in the string.
* `.payload` -- Gets the payload.

```
$ fvi 'value.tag' <<<'[: Donut@2: { filled: false, coated: true } :]'
"Donut@2"

$ fvi 'value.payload["filled"]' <<<'[: Donut@2: { filled: false, coated: true } :]'
false
```

An instance has no `.length`, `.size`, or bracket access of its own; use
`.payload` and then access the resulting value.
