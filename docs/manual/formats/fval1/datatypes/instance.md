Types: `instance`
=================

An `instance` is the general form for type-tagged values. It pairs a **type
tag**, which names what kind of thing the value is, with a **payload**, which
is any value at all. It is meant to be a catch-all for data that has a type
beyond the built-in ones, in a way which can't be mistaken for any other type.

FVAL1 attaches no meaning to any particular tag or to the shape of the
payload. It is up to the producer and consumer of a value to agree on those.
The version that every tag carries is a convention for evolving such
agreements over time: FVAL1 requires it, but gives no version a meaning.

## Syntax

```
instance  ::= "#" tag ("(" value ")" | array | record)
tag       ::= (component ".")* component "@" version
component ::= alpha (alpha | digit)*
version   ::= [1-9] [0-9]*
```

An instance is a `#`, the tag, and the payload. The payload is a value in
parentheses, `#Tag@1(<payload>)`, which works for any payload; or, when it is
an [`array`](array.md) or a [`record`](record.md), the array or record itself,
written right after the tag with its own brackets: `#Tag@1 [1, 2]` and
`#Tag@1 { x: 1 }` are the same values as `#Tag@1([1, 2])` and
`#Tag@1({ x: 1 })`.
In a program, the parentheses hold an expression instead of a value
(`#Tag@1(value.length)`), as the [`fvi` language](../../../fvi-lang/README.md)
describes; a value written there means the same as in FVAL1.

* A **tag** fits the **type tag syntax**, `(<prefix>.)*<name>@<version>`:
  each prefix and the name is an ASCII letter followed by ASCII letters and
  digits (any case), and the version is a whole number of at least 1 in
  [minimal form](README.md#minimal-whole-numbers). A type tag always has a
  version, whatever its prefixes: `Donut@2`, `widget@1`, `quote@1`, and
  `com.example.Widget@2` are type tags, while `Widget`, `widget`, and `fid1`
  are not. This is the syntax of the
  [interchange formats](#tags-in-interchange) for the type of a value: FVAL1
  reads and writes an instance only if its tag is a type tag, written
  unquoted.
* A type tag is a case of the general **tag syntax**,
  `(<prefix>.)*<name>(@<version>)?`, in which the version is optional on a tag
  with no prefix and required on one with a prefix. That is the syntax of
  [hash](hash.md) algorithm tags (`fid1`, `sha256`, `com.example.Sha@2`),
  which name an algorithm rather than a type.
* The `fvi` language syntax, in which a program's literals are written (see [the
  `fvi` language](../../../fvi-lang/README.md)), also reads tags outside the
  type tag syntax, for values that are not for interchange: an unquoted tag with
  no version, with prefixes or without (`widget`, `core.Globals`), and an
  arbitrary double-quoted [`string`](string.md)
  (including the empty string, and a string whose content is a type tag, which
  is then just that tag). Such an instance is a value like any other, but FVAL1
  has no spelling for it: as FVAL1 input any such tag, quoted or not, is a
  syntax error (``Instance tag `<tag>` is outside the FVAL1 type tag
  syntax.``), writing the value in FVAL1 is an error, and the
  [`debug` form](../../debug.md) writes it, quoting the tag where the unquoted
  syntax does not fit.
* The tag immediately follows the `#`, with no whitespace or comment
  between, as a symbol's name follows its `@`: `# Abc@1(1)` is a syntax
  error.
* An unquoted tag is a token: no whitespace anywhere in it, as with `@` on a
  symbol and `/` on a primitive form, and no empty component. So `a .b`,
  `a. b`, `a..b`, `.a`, `a.`, and `a@1.b` are all syntax errors, as are
  `a.1`, `Abc@0`, and `Abc@01`, in the `fvi` language too.
* Whitespace and comments between the tag and the `(`, `[`, or `{` are
  optional: `#Abc@1[1]` and `#Abc@1 [1]` are the same.
* The payload can be any value. Both the tag and the payload are required:
  `#Abc@1` and `#Abc@1()` are syntax errors. A payload other than an array
  or a record takes the parentheses: `#Abc@1 1` and `#Abc@1 [# 0x 01 #]` are
  syntax errors, where `#Abc@1(1)` and `#Abc@1([# 0x 01 #])` are not.
* `[#` is always one token, the opener of a [`bytes`](bytes.md) or
  [`hash`](hash.md) form, wherever it appears. So an array whose first
  element is an instance needs whitespace (or a comment) between its `[` and
  the instance's `#`: `[ #Abc@1(1)]` is an array, and `[#Abc@1(1)]` is a
  syntax error.

Examples:

```
#MyType@123 { x: 876 }
#Zoop@1(@boop)
#Tag@5(123)
#SomeOtherTag@23 [true, false, "yes!"]
#com.example.Widget@2 { size: 3 }
[ #Zoop@1(@boop), #Zoop@1(@beep)]
```

and, in a program but not in FVAL1:

```
#widget(1)
#core.Globals { args: [], argv: [], env: {} }
#"not an identifier" [1, 2, 3]
#""(null)
```

### The `core.` namespace

By convention, a tag whose first component is `core` is reserved for each
implementation's own purposes, which here are the standard execution
environment: the values a runtime provides to an evaluation, which the
manual's [runtime library](../../../runtime) section describes. Such values
are for a running evaluation, not for interchange, and their tags
(`core.Globals`) have a prefix and no version, the form expected of such a
tag. That puts them outside the interchange syntax, so FVAL1 neither reads
nor writes them, by the type tag syntax alone; the
[`debug` form](../../debug.md) shows them. A `core.` tag with a version
(`core.Anything@1`) is a type tag like any other, which FVAL1 reads and
writes, and which another implementation reads as a type it does not know.
The bare name `core` (with no `.`) has no special meaning.

The [primitive form](README.md#primitives-and-the-primitive-form),
`##<type>(<payload>)`, takes the same shape as an instance, with `##` in
place of `#` and a primitive type name in place of the tag. The two markers
are different tokens: `##epochDay(7)` is an `epochDay`, while `#epochDay(7)`
is an instance tagged `epochDay` (which only a program can write, since the
tag has no version). (A byte array is written in the `[# ... #]` form, as
[`bytes`](bytes.md) describes.)

### Tags in interchange

The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
data model, whose values FVAL1 writes, defines both syntaxes above, and sets
conventions for the tags that travel between implementations. The
conventions are not syntax: a reader sorts tags by syntax alone, and treats a
tag that departs from a convention like any other.

* Its interchange formats, FVAL1 and [FVJ1](../../fvj1.md), carry an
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

The `core.` namespace above follows these.

### Output forms

* The type tag is written as it is: FVAL1 writes only type tags, none of which
  needs quoting. (The [`debug` form](../../debug.md) quotes a
  tag that does not fit the unquoted syntax.)
* The `#` and the tag are written together, followed by the payload: an
  array or a record (empty or not) with its own brackets, and any other value
  in parentheses.
* In compact form, there are no spaces outside the payload: `#Zoop@1(@boop)`,
  `#Bag@1[1,2]`, `#Bag@1[]`.
* In simple indented form, a payload in parentheses follows the tag directly,
  with no space inside the parentheses; an array or record payload follows
  the tag and a single space. Either way the payload is written at the
  instance's own level, so its lines break as they would with no instance
  around it: `#Bag@1 [`, then the elements one level in, then `]` on a line
  of its own; and `#Bag@1 []` when it is empty.
* Wherever an instance is the first element of an array, there is a space
  between the array's `[` and the instance's `#`, in both forms, so that the
  text does not begin a `[#` form: `[ #Zoop@1(@boop),#Bag@1[ #Zoop@1(1)]]`.
  (In simple indented form a non-empty array's `[` ends its line anyway.)

```
$ fvi <<<'#Donut@2 { filled: false, coated: true }'
#Donut@2 {
  coated: true,
  filled: false
}

$ fvi <<<'#Bag@1 [1, 2]'
#Bag@1 [
  1,
  2
]

$ fvi <<<'#Zoop@1(@boop)'
#Zoop@1(@boop)

$ fvi --write-format=compact <<<'[ #Zoop@1(@boop), #Bag@1 [ #Zoop@1(1)]]'
[ #Zoop@1(@boop),#Bag@1[ #Zoop@1(1)]]

$ fvi <<<'[#Zoop@1(@boop)]'
fvi: stdin:1:9: Unexpected token `(`; expected `:`.

$ fvi <<<'#"Odd Tag"(1)'
fvi: stdin:1:2: Instance tag `"Odd Tag"` is outside the FVAL1 type tag syntax.

$ fvi <<<'#widget(1)'
fvi: stdin:1:2: Instance tag `widget` is outside the FVAL1 type tag syntax.

$ fvi --no-read '#"Odd Tag"(1)'
fvi: Cannot write the instance tag `Odd Tag` as FVAL1.
```

## Accessors

These accessors belong to the [`fvi` language](../../../fvi-lang), not to
FVAL1.

* `.type` -- `@instance` (and notably not the tag).
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../../../hashing.md).
* `.tag` -- Gets the type tag, as a [`symbol`](symbol.md) whose string is the
  whole tag, the version included. `.tag.string` gets the tag as a string.
* `.payload` -- Gets the payload.

```
$ fvi 'value.tag' <<<'#Donut@2 { filled: false, coated: true }'
@Donut@2

$ fvi --no-read '#widget(1).tag'
@widget

$ fvi 'value.tag.string' <<<'#Donut@2 { filled: false, coated: true }'
"Donut@2"

$ fvi 'value.payload["filled"]' <<<'#Donut@2 { filled: false, coated: true }'
false
```

An instance has no `.length`, `.size`, or bracket access of its own; use
`.payload` and then access the resulting value.

In a program, a step written after an instance applies to the instance,
whichever form its payload takes: `#Bag@1 [1, 2].payload[0]` is `1`, and
`#Bag@1 [1, 2][0]` is an error, as above.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` sections 2.5.1
  through 2.5.3: the tag and type tag syntaxes of the data model's
  interchange formats, which FVAL1 uses as they are, and the conventions for
  tags described under [tags in interchange](#tags-in-interchange).
