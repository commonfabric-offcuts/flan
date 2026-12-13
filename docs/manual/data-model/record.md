Types: `record`
===============

## Overview and semantics

A `record` is an ad-hoc collection of named properties, each a value of any
type. It is a "plain object" in JavaScript terms, or an object in JSON terms,
and corresponds to the plain object of the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model
(`FabricPlainObject`).

Property keys are [`symbol`](symbol.md)s, and a record has at most one
property per key. Since a symbol is identified by its name, which may be any
string of up to 1024 code points (a symbol's limit), a key is equally well
given by its name: the key `@a` and the key named `"a"` are the same key.
Every format writes a key as its name, and reads a key from a name, so a
record's text is unaffected by this. Properties have no inherent order. (On
output they are sorted by key name, so that the text of a record is fully
determined.)

Two records are [equal](README.md#equality) when they have the same keys, and
equal values under each key.

Two records are [ordered](README.md#order) by the first property at which
they differ, taking each one's properties in the order of their keys' names:
by the two keys' names if those differ, and otherwise by the two values. A record whose
properties are the first ones of another is before it.

The [intra-type comparisons](README.md#the-intra-type-comparisons) compare
two records as equality and the order do, values and all: two records of
different keys are not equal, and are ordered as above.

## FVAL1 syntax

```
record    ::= "{" "}" | "{" property ("," property)* "}"
property  ::= recordKey ":" value
recordKey ::= tag | wholeNumber | string
```

* Curly brace-surrounded, with comma-separated properties. A trailing comma is
  a syntax error, as is a property with no value (`{a}` or `{a:}`).
* A key may be unquoted if it is in the [tag syntax](README.md#tags) _or_ is
  a whole number in [minimal form](README.md#minimal-whole-numbers) (so
  `{01: 1}` is a syntax error). The tag syntax covers an
  [identifier](README.md#identifiers) (`a`, `florp`, `a_b`, `_`), a name with
  a version
  (`Tag@1`), and a prefixed name with a version (`com.example.Thing@2`); a
  prefixed name with no version is not a tag, so `{ a.b: 1 }` is a syntax
  error. An unquoted key is one token, as a tag always is: `{ a .b@1: 1 }` is
  a syntax error too.
* A key, written quoted or not, is the symbol of that name: `{ 10: "x" }`
  has the single key `@"10"`, `{ Tag@1: 1 }` the single key `@Tag@1`, and
  `{ "a b": 1 }` the single key `@"a b"`. A quoted key looks like a
  [`string`](string.md) but is a symbol all the same. The words the value
  syntax reserves are keys like any other identifier: `{ true: 1 }` has the
  key `@true`.
* Quoted [`string`](string.md) syntax for keys can be used to write any key
  name, including ones with spaces or other characters outside the unquoted
  syntax, and the empty name.
* A key may appear only once, however it is written: `{ a: 1, a: 2 }` and
  `{ 10: 1, "10": 2 }` are syntax errors, as a duplicate key is in
  [FVJ1](../formats/fvj1.md) and [JSON](../formats/json.md) text.

Examples:

```json5
{}
{ a: 914, b: 226 }
{ key: "value", otherKey: ["other", "value"] }
{ "x y": true, "": false, 10: "ten" }
{ Tag@1: 1, com.example.Thing@2: 2, "a.b": 3 }
```

## Canonical output syntax

* An empty record is always written as `{}`, no matter the output form.
* Keys are always sorted by their names, in Unicode code point order.
* A key is written as its name: unquoted if the name fits either unquoted
  syntax (the tag syntax or a minimal whole number), and quoted otherwise. A key that was quoted on
  input but didn't need to be is unquoted on output, so a key read from
  [JSON](../formats/json.md) or [FVJ1](../formats/fvj1.md) as `"x@1"` is
  written `x@1`.
* In compact form, there are no spaces: `{a:[1,2],b:undefined}`.
* In indented form, `{` ends its line, each property starts a new line
  at one deeper indentation level as `key: value` (with a single space after
  the colon) and is followed by a comma unless it is the last property, and `}`
  is on its own line.

```console
$ fvi <<<'{ b: 226, a: 914 }'
{
  a: 914,
  b: 226
}

$ fvi --write-format=compact <<<'{ "a": [1, 2], "b": undefined }'
{a:[1,2],b:undefined}

$ fvi --write-format=compact <<<'{ "x y": 1, 10: 2, Zed: 3, abc: 4 }'
{10:2,Zed:3,abc:4,"x y":1}

$ fvi --write-format=compact <<<'{ "Tag@1": 1, "a.b@1": 2, "a.b": 3 }'
{Tag@1:1,"a.b":3,a.b@1:2}
```

## Flan syntax

In Flan, a property's value is a [value
position](../flan/expressions.md#expressions), holding an expression, and its
key
is a key position, holding a literal key or a part; a value may also be
`delete`, or optional, an entry may be a shorthand for a variable of the
key's name, and an entry may be a
[spread entry](../flan/expressions.md#expressions):

```
property ::= (recordKey | part) ":" (expression | "delete" | "?" operand)
           | ":" "?"? name
           | spread
spread   ::= "..." expression
```

* A literal key is FVAL1's, in any of its forms: `{ Tag@1: v }`. A word there
  is the key itself, `{ value: 1 }` having the key `@value`, so a key
  computed by an expression is written in parentheses.
* A key may be a part, `{ (k): 1 }`, which takes a `symbol`, the key itself,
  or, for familiarity, a `string`, whose content names the key: `{ (@a): 1 }`
  and `{ ("a"): 1 }` are both `{ a: 1 }`. Nothing else is converted to a key:
  `{ (1): 1 }` is a runtime error (``Argument 1 of `.record()` must be a
  value of type `symbol` or `string`; got `int`.``, as the literal is a call
  of `record`; see below), not `{ 1: 1 }`.
* A value may be any expression, `{ n: it.length, first: it[0] }`,
  which takes a value of any type.
* A value may be the reserved word `delete`, `{ a: delete }`, a **`delete`
  entry**, which removes the property with that key, if there is one, from what
  the entries before it built. Its key may be of any form, a part included:
  `{ (k): delete }`. `delete` is part of the record's syntax, as `hole` is in an
  array, and is not an expression: it is a syntax error anywhere else
  (``Unexpected word: `delete`.``), and so is `{ a: delete ?? 1 }`. The
  [expression `void`](../flan/evaluation.md#producing-void) is an ordinary
  expression there, so `{ a: void }` is the runtime error for a record value
  which produces none, and `{ a: ?void }` adds nothing. The `delete` entry is
  Flan's alone: in FVAL1, a record either has a property or does not, and
  neither `delete` nor `void` is a value there.
* A value may be `?` and one operand, `{ a: ?x }`, an
  [**optional entry**](../flan/expressions.md#expressions): the property where
  the operand produces a value, and no entry at all where it produces
  `void`, which removes nothing (unlike a `delete` entry): `{ a: 1, a: ?void
  }` is `{ a: 1 }`.
* An entry may be a **shorthand entry**, <code>:<i>name</i></code> or
  <code>:?<i>name</i></code>, for <code><i>name</i>: <i>name</i></code> and
  <code><i>name</i>: ?<i>name</i></code>, a variable as the entry of its own
  name, as a [keyword argument's
  shorthand](../flan/functions.md#keyword-arguments) is: `{ :a, :?b, c: 1 }`.
  The name is a [`name`](../flan/grammar.md#productions) (an identifier
  which is not a reserved word, or `#ident(...)`), and is the key:
  `{ :#ident("a b") }` is `{ "a b": #ident("a b") }`. A name alone,
  `{ a }`, is not an entry; that form is reserved, and is a syntax error
  (``A record entry needs a `:`; write `:a` for `a: a`.``).
* An entry may be a spread entry, `{ ...it, a: 1 }`, which takes a
  `record` and stands for its properties, each a property at the spread
  entry's place. A value of another type is converted to a record by
  [`as`](../flan/operators.md#spreads-and-as) first, the spread's own
  conversion (`intrinsics."infix as"(x, intrinsics.Record)`), so a spread of an array
  of `{ key, value }` pairs places their properties; one which does not
  convert (a pickle with a record payload included) is that runtime
  error: ``Cannot convert a value of type `int` to class `Record`.``
* A record built this way may name a key more than once, by a literal key, a
  part, or a spread entry, and its entries apply in order, so the last one
  for a key wins: a property sets it, a `delete` entry removes it, if it is
  there, and a spread entry sets each of its record's properties.
  `{ (k): 1, a: 2 }` is `{ a: 2 }` when `k` is `@a` or `"a"`, and so is
  `{ a: k, a: 2 }`; `{ a: 1, a: delete }` is `{}`, `{ a: delete, a: 1 }` is
  `{ a: 1 }`, and `{ a: 1, b: 2, (k): delete }` is `{ b: 2 }` when `k` is
  `"a"`. With `r` bound to `{ a: 1, b: 2 }`: `{ a: 3, ...r }` is `r`, and
  `{ ...r, a: 3 }` is `{ a: 3, b: 2 }`; `{ ...r, a: delete }` is `r` without
  `a`, `{ b: 2 }`, and `{ a: delete, ...r }` is `r`. A record never holds
  `void`, so a spread entry never removes a property. A record literal which
  is a value, not a computed value, is different: a repeated key in one is a
  syntax error, as in FVAL1.
* The result is an ordinary record, the same as one written without the
  `delete` entries: `{ a: delete }` is `{}`. No output form writes a
  `delete` entry.
* Such a literal means a chain of method calls, left to right: of the
  [intrinsics object](../runtime/intrinsics.md)'s method `record`, and of
  records' methods `with` (for entries with a computed key or value, and,
  one call of its own each, optional entries), `without` (for `delete`
  entries), and `overlay` (for spread entries, and stretches of literal
  entries after the first piece). So
  `{ a: 1, b: (x), ...r, c: delete }` is
  `{ a: 1 }.with(@b, x).overlay(r).without(@c)`, and `{ (k): v }` is
  `intrinsics.record(k, v)`. Its errors are those methods' own, located at
  the argument; see [arrays and records](../flan/ast/from-text.md#records) on the
  page on Flan AST types.

```console
$ flan --eval 'const x = [10, 20]; => { first: x[0], n: x.length }'
{
  first: 10,
  n: 2
}

$ flan --eval '{ a: [1][0], a: 2 }'
{
  a: 2
}

$ flan --eval '{ a: 1, b: 2, a: delete }'
{
  b: 2
}

$ flan --eval '{ a: delete, a: 1 }'
{
  a: 1
}

$ flan --eval '{ a: 1, b: 2, ("b"): delete }'
{
  a: 1
}

$ fvi --write-format=compact '{ ...it, a: delete }; { a: 3, ...it }' <<<'{ a: 1, b: 2 }'
{b:2}
{a:1,b:2}
```

## Methods

These are the methods of the [class](../runtime/class.md) `Record`, which
every value of type `record` is of; `Record` is under `Value`. Besides the
[universal methods](README.md#universal-methods), under which a record's
`.type` is `@record`, a record has these.

Properties are always accessed with bracket syntax (`["key"]`), not dot
syntax (not `.key`). The dot syntax is reserved for the methods of the type,
so `it.size` is the count of properties even if the record happens to have a
property named `size`; that property is `it[@size]`. A key is a `symbol` or,
for familiarity, a `string` naming it: `it[@x]` and `it["x"]` are the same
property. A record has no `.length`, since its properties are unordered. The
methods which visit properties do so in the order of the keys' names
(Unicode code point order, the order in which records are written). The
intrinsics object's [`record()`](../runtime/intrinsics.md) makes a record from
pairs as `.with()` does, starting from an empty record.

### Index operator `x[k]`

```
."op []"(key :: Symbol | String) :: Any | void
```

What the bracket form `["key"]` calls: the value of the property with the
given key, or, where the key isn't present, it [produces `void`](../flan/evaluation.md#producing-void), so that `??` gives a
default (`it[k] ?? d`). Nothing else names a key, so an `int` in the brackets
is an error: `it[10]` on a record is not the same as `it["10"]` (or
`it[@"10"]`), but an error.

### Coercion operator `x as C`

```
."op as"(class :: Class) :: Array | void
```

What the [coercion operator](../flan/operators.md#the-coercion-operator-as)
`as` calls (<code><i>value</i> as Array</code>), and an [array
spread](../flan/operators.md#spreads-and-as) of a record uses: given the class
`Array`, the record's properties, in key order, each a record <code>{ key:
<i>symbol</i>, value: <i>value</i> }</code>, so `{ b: 2, a: 1 } as Array` is
`[{ key: @a, value: 1 }, { key: @b, value: 2 }]`. Given anything else, it
produces `void`, which is no answer. (Such an array converts back with `as
Record`; see [`array`](./array.md#methods).)

### `.filter()`

```
.filter(function :: Function) :: Record
```

A record of the properties for which the function, called as `forEach` calls
it, yields `true`, each with its key. The function must yield a `boolean`;
anything else, `void` included, is an error. Where nothing is left out, the
result is this record itself.

### `.forEach()`

```
.forEach(function :: Function) :: void
```

Calls the function once for each property, in key order, with two arguments:
the key (a `symbol`) and the value. It is a call like any other: the function
must take two arguments, an escape from it (`break`, `return`, and the like)
passes through, and calls made one after another do not deepen the
[recursion](../limits.md) the way nested calls do. It [produces
`void`](../flan/evaluation.md#producing-void). (A record is immutable, so
nothing the function does can change what is visited.)

### `.keys()`

```
.keys() :: [...Symbol]
```

An array of this record's keys, in key order, as `.forEach()` visits them.

### `.map()`

```
.map(function :: Function) :: Record
```

A record of the results of calling the function as `forEach` does, each
result the value of its property's key. A result of `void` leaves the key
out. (A function's result is `void` only by an explicit `?`, as in
`=> ?d[k]`; see [producing `void`](../flan/evaluation.md#producing-void).)
Where every result is the value it was called with, the result is this
record itself.

### `.overlay()`

```
.overlay(...records :: [...Record]) :: Record
```

A record of this one's properties with each argument's laid over them, in
order, so that a later record's property wins over an earlier one's of the
same key. It takes any number of arguments, none included (it converts
nothing: a record spread's conversion is the syntax's, before the call).

### `.size`

```
.size :: Int
```

The count of properties.

### `.with()`

```
.with(...pairs :: [...Any]) :: Record
```

A record of this one's properties with the given ones laid over them. The
arguments are pairs, a key (a `symbol`, or a `string` naming the key) and its
value, any number of them, none included; a later pair wins over an earlier
one of the same key. Exactly one argument, a key alone, is that key paired
with no value, which lays nothing: the result is this record (the key must
still be a `symbol` or a `string`). Any other odd number of arguments is an
error. (An optional entry of a record literal, `k: ?v`, is a call of
`.with(@k, ?v)`, so where `v` produces `void` it is `.with(@k)`.)

### `.without()`

```
.without(...keys :: [...(Symbol | String)]) :: Record
```

A record of this one's properties but those of the given keys. It takes any
number of arguments, none included; a key the record lacks is no matter.

### Examples

```console
$ flan --eval '{ x: 10.2, y: 56.7 }[@x]'
10.2

$ flan --eval '{ x: 10.2, y: 56.7 }.size'
2

$ flan --eval '{ 10: "ten" }["10"]'
"ten"

$ flan --eval '{ x: 10.2, y: 56.7 }[@x]'
10.2

$ flan --eval '{ x: 10.2, y: 56.7 }[@z] ?? 0'
0
```

```console
$ flan --eval '{ a: 1 }.with(@b, 2, "a", 3)'
{
  a: 3,
  b: 2
}

$ flan --eval '{ a: 1 }.with(@a)'
{
  a: 1
}

$ flan --eval '{ a: 1, b: 2, c: 3 }.without(@a, "c")'
{
  b: 2
}

$ flan --eval '{ a: 1, b: 2 }.overlay({ b: 3 }, { c: 4 })'
{
  a: 1,
  b: 3,
  c: 4
}

$ flan --eval '{ zip: 3, apple: 1 }.keys()'
[
  @apple,
  @zip
]
```

```console
$ flan --eval 'let total = 0; { a: 1, b: 2, c: 3 }.forEach(fn (unused k, v) { total = total + v }); => total'
6
```

```console
$ flan --eval '{ a: 1, b: 2 }.map(fn (unused k, v) => v * 10)'
{
  a: 10,
  b: 20
}

$ fvi --no-read --write-format=compact 'const keep = { a: 1, c: 3 }; { a: 10, b: 20, c: 30 }.map(fn (k, unused v) => ?keep[k])'
{a:1,c:3}
```

```console
$ flan --eval '{ a: 1, b: 20, c: 3 }.filter(fn (unused k, v) => v < 10)'
{
  a: 1,
  c: 3
}
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` sections 1.2 and
  1.5: the plain object. There, a key is a string; here, it is the symbol
  of that name. The two correspond one for one, by name, so the difference
  is in description only: every format, and every hash, is the same.
