Types: `instance`
=================

An `instance` is the general form for type-tagged values. It pairs a **type
tag**, which names what kind of thing the value is, with a **payload**, which
is any value at all. It is meant to be a catch-all for data that has a type
beyond the built-in ones, in a way which can't be mistaken for any other type.

FVAL1 attaches no meaning to any particular tag or to the shape of the
payload. It is up to the producer and consumer of a value to agree on those.
The optional version in a tag is just a convention for evolving such
agreements over time.

## Syntax

```
instance  ::= "[:" tag ":" value ":]"
tag       ::= (component ".")* component ("@" wholeNumber)?
component ::= alpha (alpha | digit)*
```

* A **tag** fits the **tag syntax**, `(<prefix>.)*<name>(@<version>)?`, which
  instance tags and [hash](hash.md) algorithm tags share: each prefix and the
  name is an ASCII letter followed by ASCII letters and digits (any case),
  and the version is a whole number of at least 1 in
  [minimal form](README.md#minimal-whole-numbers). The version is optional on
  a tag with no prefix (`Widget`, `widget`, `Donut@2`) and required on one
  with a prefix (`com.example.Widget@2`). A capital letter starting the name
  is a convention for instance tags, not part of the syntax. This is the
  syntax of the [interchange formats](#tags-in-interchange): FVAL1 reads and
  writes an instance only if its tag fits it, written unquoted.
* The `fvi` language syntax, in which a program's literals are written (see [the
  `fvi` language](../../../fvi-lang/README.md)), also reads tags outside the tag
  syntax, for values that are not for interchange: an unquoted tag with prefixes
  and no version (`core.Globals`), or with a version of `0`, and an arbitrary
  double-quoted [`string`](string.md) (including the empty string, and a string
  whose content fits the tag syntax, which is then just that tag). Such an
  instance is a value like any other, but FVAL1 has no spelling for it: as FVAL1
  input any such tag, quoted or not, is a syntax error (``Instance tag `<tag>`
  is outside the FVAL1 tag syntax.``), writing the value in FVAL1 is an error,
  and the [`debug` form](../../debug.md) writes it, quoting the tag where the
  unquoted syntax does not fit.
* An unquoted tag is a token: no whitespace anywhere in it, as with `@` on a
  symbol and `/` on a primitive form, and no empty component. So `a .b`,
  `a. b`, `a..b`, `.a`, `a.`, and `a@1.b` are all syntax errors, as are
  `a.1` and `Abc@01`.
* The payload can be any value. Both the tag and the payload are required:
  `[: Abc :]` and `[: Abc: :]` are syntax errors.

Examples:

```
[: MyType@123: { x: 876 } :]
[: Zoop: @boop :]
[: com.example.Widget@2: { size: 3 } :]
```

and, in a program but not in FVAL1:

```
[: core.Globals: { args: [], argv: [], env: {} } :]
[: "not an identifier": [1, 2, 3] :]
[: "": null :]
```

### The `core.` namespace

By convention, a tag whose first component is `core` (`core.Globals`,
`core.Anything@1`) is reserved for the standard execution environment: the
values a runtime provides to an evaluation, which the manual's
[runtime library](../../../runtime) section describes. Such values are for a
running evaluation, not for interchange, and their tags have no version, so
FVAL1 neither reads nor writes them, by the tag syntax alone; the
[`debug` form](../../debug.md) shows them. The bare tag `core` (with no `.`)
is an ordinary tag with no special meaning.

The `[: ... :]` delimiters are shared with the
[primitive form](README.md#primitives-and-the-primitive-form), `[: /<type>:
<payload> :]`: a `/` right after the `[:` makes it a primitive form, and an
instance tag never begins with `/` unquoted, so `[: /epochDay: 7 :]` is an
`epochDay`, while in a program `[: "/epochDay": 7 :]` is an instance. (A byte
array is written in the `[# ... #]` form, as [`bytes`](bytes.md) describes.)

### Tags in interchange

The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
data model, whose values FVAL1 writes, sets conventions for the tags
that travel between implementations:

* Its wire formats, FVAL1 and [FVJ1](../../fvj1.md), carry only tags in the tag
  syntax above. Writing an instance with any other tag in such a format is an
  error, and so is reading one.
* A tag with no prefix is reserved for the types and names the data model's
  own specifications define, such as `Bytes@1`, the hash algorithms (`fid1`,
  `sha256`), and FVJ1's special forms (`quote`, `object`, `hole`); anyone
  else defining a type gives its tag a prefix.
* A tag with no version (and so no prefix) is the recommended form for use
  outside interchange, and each implementation is recommended to reserve the
  prefix `core.` for its own purposes. The `core.` namespace above follows
  both.

### Output forms

* The type tag is written as it is: FVAL1 writes only tags in the tag syntax,
  none of which needs quoting. (The [`debug` form](../../debug.md) quotes a
  tag that does not fit the unquoted syntax.)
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

$ fvi <<<'[: "Odd Tag": 1 :]'
fvi: stdin:1:4: Instance tag `"Odd Tag"` is outside the FVAL1 tag syntax.

$ fvi --no-read '[: "Odd Tag": 1 :]'
fvi: Cannot write the instance tag `Odd Tag` as FVAL1.
```

## Accessors

These accessors belong to the [`fvi` language](../../../fvi-lang), not to
FVAL1.

* `.type` -- `@instance` (and notably not the tag).
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../../../hashing.md).
* `.tag` -- Gets the type tag, as a [`symbol`](symbol.md) whose string is the
  whole tag, the version included if there is one. `.tag.string` gets the tag
  as a string.
* `.payload` -- Gets the payload.

```
$ fvi 'value.tag' <<<'[: Donut@2: { filled: false, coated: true } :]'
@Donut@2

$ fvi 'value.tag' <<<'[: Donut: { filled: false, coated: true } :]'
@Donut

$ fvi 'value.tag.string' <<<'[: Donut@2: { filled: false, coated: true } :]'
"Donut@2"

$ fvi 'value.payload["filled"]' <<<'[: Donut@2: { filled: false, coated: true } :]'
false
```

An instance has no `.length`, `.size`, or bracket access of its own; use
`.payload` and then access the resulting value.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 2.5: the
  type-tag syntax of the data model's wire formats, on which the tag syntax
  here is based (it admits any case in each component, and a tag with no
  prefix needs no version), and the conventions for tags described under
  [tags in interchange](#tags-in-interchange).
