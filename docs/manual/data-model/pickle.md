Types: `pickle`
=================

## Overview and semantics

A `pickle` is the general form for type-tagged values. It pairs a **type
tag**, which names what kind of thing the value is, with a **payload**, which
is any value at all. It is meant to be a catch-all for data that has a type
beyond the built-in ones, in a way which can't be mistaken for any other type.

The name says what a pickle is for: pickled, that is preserved, state. A
pickle is inert data, the counterpart to a live [object](../runtime/object.md)
or a component of one. In [errors as
values](../flan/try-and-throw.md#errors-as-values-try-and-throw),
for example, an error is a live object, and the problem it carries, its data
component, is a pickle. That is the intended use, not a rule: a pickle takes
any tag and any payload, and a program may use one however it likes.

The word means something else in Python, whose `pickle` module makes a pickle
of an object as the bytes it serializes to. A Flan pickle is a value, not an
encoding of one; its [FVAL1](../formats/fval1/README.md) text is what Python
would call the pickle.

A pickle corresponds to `FabricInstance` in the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model, as that
model carries one between implementations: as a tag and the payload that
encodes its state.

The data model attaches no meaning to any particular tag or to the shape of
the payload. It is up to the producer and consumer of a value to agree on
those. The version that every type tag carries is a convention for evolving
such agreements over time: the [tag syntax](README.md#tags) requires it, but
gives no version a meaning. A pickle tagged `Bytes@1` is a pickle, not a
[`blob`](blob.md) value, whatever its payload, and a pickle's `.type` is
`@pickle`, never its tag.

Two pickles are [equal](README.md#equality) when their tags are equal and
their payloads are equal.

Two pickles are [ordered](README.md#order) by tag, and two of one tag by
payload.

The [intra-type comparisons](README.md#the-intra-type-comparisons) compare
two pickles as equality and the order do, payloads and all: two pickles
of different tags are not equal, and are ordered by tag.

Two tags of the `labs` data model, the [standard pickle
tags](standard-pickle-tags.md) `KeyPair@1` and `Unavailable@1`, name kinds
of value for which FVJ1 has forms of its own. A pickle under one of them is
a pickle like any other, and only FVJ1 treats its tag specially, as that
page states. FVJ1's tags of the temporal values (`EpochNsec@1`, `EpochDay@1`,
`DurationNsec@1`, and `DurationDay@1`) are its forms of a
[`quant`](quant.md): a pickle under one of them is a pickle like any
other, which FVJ1 has no form for.

### The `core.` namespace

By convention, a tag whose first component is `core` is reserved for the
system: the language, its runtimes, and the types they define, as opposed to
anything an application defines (see [tags in
interchange](README.md#tags-in-interchange)). Some `core.` tags are specified
alike for every implementation, and some are an implementation's own. Those
specified alike include the [Flan AST types](../flan/ast/README.md), in the
`core.flan.ast` namespace, whose tags have versions. The other `core.` tags in
use here are the standard execution environment's: the values a runtime
provides to an evaluation, which the manual's [runtime library](../runtime)
section describes. Such values are
for a running evaluation, not for interchange, and their tags
(`core.DataFormat`) have a prefix and no version, the form expected of such a
tag. That puts them outside the interchange syntax, so FVAL1 neither reads
nor writes them, by the type tag syntax alone; the
[`debug` form](../formats/debug.md) shows them. A `core.` tag with a version
(`core.Anything@1`) is a type tag like any other, which FVAL1 reads and
writes, and which another implementation reads as a type it does not define.
The bare name `core` (with no `.`) has no special meaning.

## FVAL1 syntax

```
pickle    ::= "#" typeTag formPayload
formPayload ::= "(" value ")" | array | record
```

A pickle is a `#`, the tag, and the payload. The payload is a value in
parentheses, <code>#Tag@1(<i>payload</i>)</code>, which works for any payload;
or, when it is an [`array`](array.md) or a [`record`](record.md), the array or
record itself, written right after the tag with its own brackets: `#Tag@1 [1,
2]` and `#Tag@1 { x: 1 }` are the same values as `#Tag@1([1, 2])` and
`#Tag@1({ x: 1 })`.

* The tag is a [type tag](README.md#tags),
  <code>(<i>prefix</i>.)&#42;<i>name</i>@<i>version</i></code>, written
  unquoted: `Donut@2`, `widget@1`, and `com.example.Widget@2`. FVAL1 reads a
  pickle only if its tag is a type tag: any other tag, quoted or not, is a
  syntax error (``Cannot use the pickle tag `<tag>` in FVAL1: it is not a valid
  type tag.``).
* The tag immediately follows the `#`, with no whitespace or comment
  between, as a symbol's name follows its `@`: `# Abc@1(1)` is a syntax
  error.
* Whitespace and comments between the tag and the `(`, `[`, or `{` are
  optional: `#Abc@1[1]` and `#Abc@1 [1]` are the same.
* The payload can be any value. Both the tag and the payload are required:
  `#Abc@1` and `#Abc@1()` are syntax errors. A payload other than an array
  or a record takes the parentheses: `#Abc@1 1` and `#Abc@1 #0x[01]` are
  syntax errors, where `#Abc@1(1)` and `#Abc@1(#0x[01])` are not.
* A `#` followed by a digit begins a [`blob`](blob.md) or
  [`hash`](hash.md) value in hex (`#0x[01]`), since a tag begins with a
  letter or `_`, and one followed by a `.` (but for `..`) begins a
  [`message`](message.md) (`#.size()`). Two words right after a `#` begin
  forms of their own, never a pickle: `base64` begins a `blob` or `hash`
  value in base64 (`#base64[AQID]`), and `quant` a [`quant`](quant.md) value
  (`#quant[epochDay: 7]`).

Examples:

```json5
#MyType@123 { x: 876 }
#Zoop@1(@boop)
#Tag@5(123)
#SomeOtherTag@23 [true, false, "yes!"]
#com.example.Widget@2 { size: 3 }
[#Zoop@1(@boop), #Zoop@1(@beep)]
```

```console
$ fvi <<<'#"Odd Tag"(1)'
stdin:1:2: Cannot use the pickle tag `"Odd Tag"` in FVAL1: it is not a valid type tag.

$ fvi <<<'#widget(1)'
stdin:1:2: Cannot use the pickle tag `widget` in FVAL1: it is not a valid type tag.
```

## Canonical output syntax

* The type tag is written as it is. FVAL1 writes a pickle only if its tag
  is a type tag, none of which needs quoting; writing any other is an error
  (``Cannot write the pickle tag `<tag>` as FVAL1.``), and the
  [`debug` form](../formats/debug.md) writes it, quoted where the unquoted
  syntax does not fit.
* The `#` and the tag are written together, followed by the payload: an
  array or a record (empty or not) with its own brackets, and any other value
  in parentheses.
* In compact form, there are no spaces outside the payload: `#Zoop@1(@boop)`,
  `#Bag@1[1,2]`, `#Bag@1[]`.
* In indented form, a payload in parentheses follows the tag directly,
  with no space inside the parentheses; an array or record payload follows
  the tag and a single space. Either way the payload is written at the
  pickle's own level, so its lines break as they would with no pickle
  around it: `#Bag@1 [`, then the elements one level in, then `]` on a line
  of its own; and `#Bag@1 []` when it is empty.

```console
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

$ fvi --write-format=compact <<<'[#Zoop@1(@boop), #Bag@1 [#Zoop@1(1)]]'
[#Zoop@1(@boop),#Bag@1[#Zoop@1(1)]]

$ fvi --no-read '#"Odd Tag"(1)'
Cannot write the pickle tag `Odd Tag` as FVAL1.
```

## Flan syntax

Flan extends the FVAL1 syntax of a pickle in its tag and its payload:

```
pickle    ::= "#" (tag   | part) formPayload
formPayload ::= "(" expression ")" | array | record
tag         ::= (component ".")+ component ("@" version)?
              | component "@" version
              | string
```

* The tag may be outside the type tag syntax, for values that are not for
  interchange: an unquoted tag with prefixes and no version
  (`core.DataFormat`, `a.b`), or an arbitrary double-quoted
  [`string`](string.md), whose content is the tag (including the empty
  string, and a string whose content is a type tag, which is then just that
  tag). Such a pickle is a value like any other, but FVAL1 cannot write
  it. The rules of the unquoted [tag syntax](README.md#tags) still apply:
  `a..b` and `Abc@0` are syntax errors in Flan too.
* An unquoted tag of a single component needs a version, as in FVAL1: a `#`
  followed by an identifier other than `base64` and `quant` (which begin
  forms of their own), such as `#widget(1)`, `#_x(1)`, or `#widget` alone, is
  a syntax error, whatever follows it
  (``The pickle tag `widget` must be quoted: write `#"widget"`.``). Such a
  tag is written quoted: `#"widget"(1)`.
* The tag may be a [part](../flan/expressions.md#expressions), a parenthesized
  expression, followed by the payload in either form: `#(t)(1)` or
  `#(t) [1]`. The parentheses are required, since a word there is the tag
  itself. It takes a [`symbol`](symbol.md), whose string is the tag, and
  any symbol will do: whether the tag is a type tag matters only when the
  value is written in a format that requires one.
* The parentheses of the payload hold an expression, so `#Tag@1(it.length)`
  is made each time it is evaluated, except that an expression which is a
  literal by itself is just that value: `#Tag@1(1)` is a value, as in FVAL1.
  An array or record payload written directly is a literal with value
  positions of its own, each holding an expression: `#Tag@1 [it]`,
  `#Tag@1 { size: it.length }`.
* A pickle with an expression in it (in its tag or its payload) is a call
  of the [intrinsics object](../runtime/intrinsics.md)'s
  [method `pickle`](#the-method-pickle) with its tag and its
  payload: `#Tag@1(it.length)` means
  `intrinsics.pickle(@Tag@1, it.length)`, and `#(t) [1, it]` means
  `intrinsics.pickle(t, [1, it])`, but with the intrinsics object
  itself, whatever a program binds the name `intrinsics` to. So its tag is
  evaluated before its payload, and a runtime error in either is located as
  a call's: at the whole pickle.
* A getter call or a bracket form written after a pickle applies to the
  pickle, whichever form its payload takes: `#Bag@1 [1, 2].payload[0]` is `1`, and
  `#Bag@1 [1, 2][0]` is an error, since a pickle has no bracket form.

### The method `pickle`

`pickle` is a method of the
[intrinsics object](../runtime/intrinsics.md), of two arguments, a tag and a
payload, which makes the pickle with that tag and that payload. The tag must be a [`symbol`](symbol.md), any symbol, whose
string is the pickle's tag; the payload may be any value. A tag of another
type is the runtime error
`` Pickle tag must be a `Symbol`; got a value of class `<class>`. ``

```console
$ flan --eval 'intrinsics.pickle(@Tag@1, [1, 2])'
#Tag@1 [
  1,
  2
]
```

Examples, which only a program can write:

```scala
#"widget"(1)
#core.DataFormat { name: @json }
#"not an identifier" [1, 2, 3]
#""(null)
#(it.tag)(it.payload)
```

```console
$ flan --eval 'const x = [7, 8]; => #Pair@1 { first: x[0], size: x.size }'
#Pair@1 {
  first: 7,
  size: 2
}

$ fvi --no-read --write-format=debug:compact '[#"widget"(1), #"Odd Tag" [1], #(@Tag@1)([1, 2].length)]'
[#"widget"(1),#"Odd Tag"[1],#Tag@1(2)]

$ flan --eval '#widget(1)'
program:1:2: The pickle tag `widget` must be quoted: write `#"widget"`.
```

## Methods

These are the methods of the [class](../runtime/class.md) `Pickle`, which
every pickle is of, whatever its tag; `Pickle` is under `Value`. Besides the
[universal methods](README.md#universal-methods), under which a pickle's
`.type` is `@pickle` (and notably not its tag), a pickle has these. A pickle
has no `.length`, `.size`, or bracket form of its own; use `.payload` and
then access the resulting value.

### `.tag`

```
.tag :: Symbol
```

The type tag, a [`symbol`](symbol.md) whose string is the whole tag, the
version included. `.tag.string` gets the tag as a string.

### `.payload`

```
.payload :: Any
```

The payload.

### Examples

```console
$ flan --eval '#Donut@2 { filled: false, coated: true }.tag'
@Donut@2

$ flan --eval '#"widget"(1).tag'
@widget

$ flan --eval '#Donut@2 { filled: false, coated: true }.tag.string'
"Donut@2"

$ flan --eval '#Donut@2 { filled: false, coated: true }.payload[@filled]'
false
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` sections 1.4.6 and
  2.4: `FabricInstance` (its name for a pickle), and the type tag and state
  a pickle is encoded as; and sections 2.5.1 through 2.5.3: the type tag
  syntax of the data model's
  interchange formats, which FVAL1 uses as it is, and the conventions for tags
  described under [tags in interchange](README.md#tags-in-interchange).
