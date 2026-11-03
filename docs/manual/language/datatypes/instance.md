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
tag      ::= identifier ("." identifier)* ("@" wholeNumber)? | string
```

* The unquoted type tag syntax is one or more
  [identifiers](README.md#identifiers) joined by `.`, followed optionally by
  an `@` and a whole number version in
  [minimal form](README.md#minimal-whole-numbers) (so no leading zeros:
  `Abc@01` is a syntax error). The segments make the tag **hierarchical**,
  as `core.Globals` or `com.example.Widget@2` is; each segment is an
  identifier in its own right (any case), and the version, if any, comes
  only after the last. An unquoted tag is a token: no whitespace anywhere in
  it, as with `@` on a symbol and `/` on a primitive form, and no empty
  segment. So `a .b`, `a. b`, `a..b`, `.a`, `a.`, and `a@1.b` are all syntax
  errors, as is `a.1`.
* The tag can be an arbitrary double-quoted [`string`](string.md) (including
  the empty string) if it doesn't fit the unquoted syntax.
* The payload can be any value. Both the tag and the payload are required:
  `[: Abc :]` and `[: Abc: :]` are syntax errors.

Examples:

```
[: MyType@123: { x: 876 } :]
[: Zoop: @boop :]
[: com.example.Widget@2: { size: 3 } :]
[: "not an identifier": [1, 2, 3] :]
[: "": null :]
```

### The `core.` namespace

By convention, a tag whose first segment is `core` (`core.Globals`,
`core.Anything@1`) is reserved for the standard execution environment: the
values a runtime provides to an evaluation, which the manual's
[runtime library](../../runtime) section describes. Such values are for a
running evaluation, not for interchange. This is a convention, not a rule the
syntax enforces: the parser accepts a `core.` tag like any other, an
interchange document is not prevented from using one, and the bare tag `core`
(with no `.`) is an ordinary tag with no special meaning.

The `[: ... :]` delimiters are shared with the
[primitive form](README.md#primitives-and-the-primitive-form), `[: /<type>:
<payload> :]`: a `/` right after the `[:` makes it a primitive form, and an
instance tag never begins with `/` unquoted, so `[: /epochDay: 7 :]` is an
`epochDay` while `[: "/epochDay": 7 :]` is an instance. (A byte array is
written in the `[# ... #]` form, as [`bytes`](bytes.md) describes.)

### Tags in interchange

The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
data model, whose values this language writes, sets conventions for the tags
that travel between implementations. None of them is a rule of this
language's syntax:

* Its wire formats, [FVJ1](../fvj1.md) among them, carry only tags of the form
  `(<prefix>.)*<Name>@<Version>`: `lowerCamel` prefixes, an `UpperCamel`
  name, and a version of at least 1, as `sys.beep.Boop@1` is. Writing an
  instance with any other tag in such a format is an error.
* A tag with no prefix is reserved for the types the data model's own
  specifications define, such as `Bytes@1`; anyone else defining a type gives
  its tag a prefix.
* A tag with no version is the recommended form for use outside interchange,
  and each implementation is recommended to reserve the prefix `core.` for its
  own purposes. The `core.` namespace above follows both.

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

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 2.5: the
  type-tag syntax of the data model's wire formats, and the conventions for
  tags described under [tags in interchange](#tags-in-interchange).
