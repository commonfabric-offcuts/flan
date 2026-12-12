Types: `array`
==============

## Overview and semantics

An `array` is an ordered sequence of zero or more elements, each of which can be
a value of any type. Elements are addressed by zero-based index.

An array can also contain **holes**: positions that have an index but no value,
like the holes in a sparse JavaScript array. A hole is not a value (there is no
"hole" type), and reading one is an error. Holes count toward an array's
`.length` but not toward its `.size`.

Two arrays are [equal](README.md#equality) when they have the same length, with
holes at the same indices and equal elements at the others. A hole is equal to
no element.

Two arrays are [ordered](README.md#order) by the first index at which they
differ: a hole is before any element, two elements are in their own order,
and an array which is the beginning of another is before it.

The [intra-type comparisons](README.md#the-intra-type-comparisons) compare
two arrays as equality and the order do, elements and all: two arrays of
different lengths are not equal, and the shorter of two of which one is the
beginning of the other is before it.

An array corresponds to the plain array of the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model
(`FabricArray`), holes included.

## FVAL1 syntax

```
array   ::= "[" "]" | "[" element ("," element)* "]"
element ::= value | hole
hole    ::= "hole" | "hole" "*" int
```

* Square bracket-surrounded, with comma-separated elements. A trailing comma
  is a syntax error.
* Every element position must be specified, either as a value or as a hole.
  Consecutive commas (as in `[1,,2]`) are not a way to write a hole; they are a
  syntax error.
* `hole` by itself is a single hole. <code>hole &#42; <i>N</i></code> is a run
  of _N_ holes, where _N_ is a positive integer in any of the accepted
  [`int`](int.md) syntaxes (so, for example, `0x10` and `1_000` are
  fine). `hole * 0` and negative counts are syntax errors.

Examples:

```json5
[]
[1, "x", null]
[[1, 2], { a: 3 }]
[hole, hole, 1]
[hole * 3, "after"]
```

## Canonical output syntax

* An empty array is always written as `[]`, no matter the output form.
* In compact form, elements are comma-separated with no spaces:
  `[1,"x",null]`.
* In indented form, `[` ends its line, each element starts a new line
  at one deeper indentation level and is followed by a comma unless it is the
  last element, and `]` is on its own line.
* Holes are written as `hole` for a single hole and <code>hole &#42;
  <i>N</i></code> for a run of two or more, with _N_ in plain decimal. In
  compact form there are no internal spaces: <code>hole&#42;<i>N</i></code>.
  Adjacent holes on input are merged into a single run on output, however they
  were written (so `[hole, hole * 2]` is written as `[hole*3]` in compact form).

```console
$ fvi <<<'["x", "y"]'
[
  "x",
  "y"
]

$ fvi --write-format=compact <<<'[10, 20]'
[10,20]

$ fvi <<<'[hole * 1, 2, hole * 0x2, hole]'
[
  hole,
  2,
  hole * 3
]
```

## Flan syntax

In Flan, an element and the count of a hole run are
[value positions](../flan/expressions.md#expressions), each holding an
expression, and an element may also be a
[spread entry](../flan/expressions.md#expressions) or an
[optional element](../flan/expressions.md#expressions); and the literal may end
with [indexed entries](../flan/expressions.md#expressions):

```
array   ::= "[" "]" | "[" element ("," element)* ("," indexed)* "]"
          | "[" indexed ("," indexed)* "]"
element ::= expression | hole | spread | "?" operand
hole    ::= "hole" | "hole" "*" expression
spread  ::= "..." expression
indexed ::= (int | part) ":" (expression | "hole" | "?" operand)
```

* An element may be any expression, `[1, it, it.length]`, which takes
  a value of any type.
* The count of a hole run may be any expression, `[hole * n]`, which takes an
  `int` of at least 0 (a literal count must be at least 1), up to the most an
  array holds. Any other result is a runtime error, that of the intrinsics
  object's `emptyArray()` (see below):
  `` Argument 1 of `.emptyArray()` must be a value of type `int`; got
  `string`. ``
* An element may be a spread entry, `[...it, 1]`, which takes an
  `array` and stands for its elements and its holes, in order, as they are:
  a hole stays a hole, and is neither dropped nor made a value. So
  `[...[1, hole, 2], 3]` is `[1, hole, 2, 3]`, `[...[hole * 3]]` is
  `[hole * 3]`, and holes that come together from either side of a spread
  entry are one run, as adjacent holes always are: `[hole, ...[hole], hole]`
  is `[hole * 3]`. A value of another type is converted to an array by
  [`as`](../flan/operators.md#spreads-and-as) first, the spread's own
  conversion (`intrinsics."infix as"(x, intrinsics.Array)`), so `[..."ab"]` is
  `["a", "b"]`; one which does not convert is that runtime error, located at
  the spread's expression: ``Cannot convert a value of type `int` to
  class `Array`.``
* An element may be an optional element, `[1, ?x]`, which is the element
  where its operand produces a value, and no element at all, not a hole,
  where it produces `void`: `[1, ?void, 2]` is `[1, 2]`.
* The literal may end with indexed entries, each an index (an `int`
  literal, not negative, or an expression in parentheses) and the value to
  set there, after everything else: `[...xs, 0: @first, (n): @last]`. An
  index at or beyond the length lengthens the array with holes; the later of
  two entries of the same index wins; <code><i>index</i>: hole</code> puts a
  hole at the index; and an entry with an optional value `(i): ?x` whose
  operand produces `void` is omitted, as an optional entry of a record is.
  They are calls of `.with()` and `.without()` (see below), so a computed
  index of the wrong type, or a negative one, is their runtime error.
* An element that is itself an array, a record, or a pickle may hold
  expressions of its own, at any depth: `[[it]]`.
* In an array, `void` is no hole: it is an expression, which produces no
  value, so as an element it is the usual runtime error.
* An array can also be made by a method call: the
  [intrinsics object](../runtime/intrinsics.md#methods)'s `array()` makes a
  dense array of its arguments, `intrinsics.array(1, it)`, and its
  `emptyArray()` an array of holes of a computed length,
  `intrinsics.emptyArray(n)`.
* An array literal with an expression in it means exactly a chain of those
  calls, left to right: each stretch of literal items is an array of them,
  each stretch of other elements is added by `.append()` (or, first, makes a
  call of `intrinsics.array()`), and the spreads' operands and the hole runs
  counted by an expression (calls of `intrinsics.emptyArray()`) between them
  are added by `.concat()`; and then the indexed entries are set by
  `.with()` (a stretch of them with values) and `.without()` (a stretch of
  them with `void`), an optional value being a call of `.with()` of its own.
  So `[1, it, ...xs, hole * n, it]` is
  `[1].append(it).concat(xs, intrinsics.emptyArray(n)).append(it)`, and its
  runtime errors are those methods', located at the element, spread operand,
  or count at fault. [Flan AST types](../flan/ast/from-text.md#arrays) gives the
  details.

```console
$ flan --eval '[1 .type, hole * [1, 2].length, "x"]'
[
  @int,
  hole * 2,
  "x"
]

$ flan --eval 'const x = [hole, 1, hole]; => [...x, ...x, hole]'
[
  hole,
  1,
  hole * 2,
  1,
  hole * 2
]

$ flan --eval 'const x = [1, 2, 3]; => [...x, 0: @first, (x.length + 1): @after]'
[
  @first,
  2,
  3,
  hole,
  @after
]
```

After an expression, `[start..end]` and `[start..!end]` are the
[slice
forms](../flan/expressions.md#getter-calls-method-calls-bracket-forms-and-calls)
(see the methods `op [..]` and `op [..!]` below); at the start of an
expression, `[` always begins an array literal.

```console
$ fvi --write-format=compact '[it[1..2], it[1..!2], it[2..], it[..!1], [hole, 1, hole * 2][1..]]' <<<'[10, 20, 30]'
[[20,30],[20],[30],[10],[1,hole*2]]
```

## Methods

These are the methods of the [class](../runtime/class.md) `Array`, which every
value of type `array` is of; `Array` is under `Value`. Besides the [universal
methods](README.md#universal-methods), under which an array's `.type` is
`@array`, an array has these.

An array's elements are indexed from zero, and may have holes. The methods that
visit elements skip holes, and call a function as `.forEach()` does. The [search
methods](README.md#the-search-methods) (`locate` and the rest) and the
[slices](README.md#slices) are those of the array-like types, whose overview
gives `from:`, the clamping of a slice's ends, and the edge cases. A search
compares elements by the data model's equality, so a value of another type is
simply unequal (the `int` `1` is not found looking for the string `"1"`); a hole
matches nothing, and a sequence to look for may not have holes. A result longer
than an array may be (see [limits](../limits.md)) is an error.

### Index operator `x[i]`

```
."op []"(index :: Int) :: Any
```

What the bracket form `[index]` calls: the element at the given index. An
index that is negative, at or beyond the length, or at a hole is an error, and
so is a key that is not an `int`.

### Optional index operator `x[i] ?? d`

```
."op ?[]"(index :: Int) :: Any | void
```

The element at the given index, as `[index]` gives it, or, where there is none
(the index is negative, at or beyond the length, or at a hole),
[`void`](../flan/evaluation.md#producing-void) rather than an error, so that
`??` gives a default. A key that is not an `int` is still an error. A bracket
form calls it in place of `op []` where it stands in a position which [accepts
`void`](../flan/evaluation.md#producing-void) (as in `it[i] ?? d`); it has no
syntax of its own.

### Coercion operator `x as C`

```
."op as"(class :: Class) :: String | Blob | Record | void
```

What the [coercion operator](../flan/operators.md#the-coercion-operator-as)
`as` calls (<code><i>value</i> as String</code>, <code><i>value</i> as
Blob</code>, <code><i>value</i> as Record</code>): given the class `String`,
the elements, every one a one-code-point `string`, joined (`["a", "😀"] as
String` is `"a😀"`); given the class `Blob`, the elements, every one an `int`
from 0 through 255, as bytes; given the class `Record`, a record of the
elements' properties, every element a record of exactly the two properties
`key`, a `symbol`, and `value`, no two with the same key (`[{ key: @a, value:
1 }] as Record` is `{ a: 1 }`). The conversions are exact: an element which
does not fit, a hole included, is a runtime error saying which and why
(``Cannot convert an `array` to `blob`: element 1 is not an `int` from 0 to
255.``). Given anything else, it produces `void`, which is no answer. A
[record spread](../flan/operators.md#spreads-and-as) of an array uses `as
Record`: `{ ...pairs }`. (The reverses are `string`'s, `blob`'s, and
`record`'s `as Array`.)

### Inclusive slice operator `x[i..j]`

```
."op [..]"(start :: Int, end? :: Int) :: Array
```

What the [slice
form](../flan/expressions.md#getter-calls-method-calls-bracket-forms-and-calls)
`[start..end]` calls: an array of this one's elements and holes (a hole stays
a hole, renumbered from `0`) from index `start` through `end`, `end` included.
With the start alone (written `[start..]`), the slice runs to the end. The
start must be a non-negative `int` and the end an `int` not less than the
start. A slice of the whole value is the value itself.

### Exclusive slice operator `x[i..!j]`

```
."op [..!]"(start :: Int, end? :: Int) :: Array
```

What the slice form `[start..!end]` calls: as `op [..]`, with `end` not
included.

### `.append()`

```
.append(...items :: [...Any]) :: Array
```

An array of this one's elements and holes followed by each argument, in
order, as an element. It takes any number of arguments, none included; an
array argument is one element, not flattened.

### `.concat()`

```
.concat(...arrays :: [...Array]) :: Array
```

An array of this one's elements and holes followed by those of each argument,
in order. It takes any number of arguments, none included (it converts
nothing: a spread's conversion is the syntax's, before the call); a hole stays
a hole, and an array within one is an element, not flattened.

### `.endsWith()`

```
.endsWith(item :: Any) :: Boolean
```

Whether this array ends with an element equal to the given value.

### `.endsWithSeq()`

```
.endsWithSeq(array :: Array) :: Boolean
```

Whether this array ends with the elements of the given array. Every array
ends with `[]`.

### `.filter()`

```
.filter(function :: Function) :: Array
```

An array of the elements for which the function yields `true`, in order and
with no holes, so that indices are renumbered. The function must yield a
`boolean`; anything else, `void` included, is an error. Where nothing is left
out and there are no holes, the result is this array itself.

### `.forEach()`

```
.forEach(function :: Function) :: void
```

Calls the function once for each element, in order of index, with two
arguments: the index (an `int`) and the element. It is a call like any other:
the function must take two arguments, an escape from it (`break`, `return`,
and the like) passes through, and calls made one after another do not deepen
the [recursion](../limits.md) the way nested calls do. It [produces
`void`](../flan/evaluation.md#producing-void). (An array is immutable, so
nothing the function does can change what is visited.)

### `.keys()`

```
.keys() :: [...Int]
```

An array of the indices of this one's elements, in order.

### `.length`

```
.length :: Int
```

The length, which includes holes.

### `.locate()`

```
.locate(item :: Any, from: ?from :: Int) :: Int | void
```

The index of the first element equal to the given value, at or after `from:`,
or `void` where there is none.

### `.locateLast()`

```
.locateLast(item :: Any, from: ?from :: Int) :: Int | void
```

The index of the last element equal to the given value, at or before `from:`,
or `void` where there is none.

### `.locateSeq()`

```
.locateSeq(array :: Array, from: ?from :: Int) :: Int | void
```

The index of the first place the elements of the given array occur in this
one, in order and with no hole among them, starting at or after `from:`, or
`void` where there is none.

### `.locateLastSeq()`

```
.locateLastSeq(array :: Array, from: ?from :: Int) :: Int | void
```

The index of the last place the elements of the given array occur in this
one, in order and with no hole among them, starting at or before `from:`, or
`void` where there is none.

### `.map()`

```
.map(function :: Function) :: Array
```

An array of the results of calling the function, each result at its
element's index. Holes stay holes, and a result of `void` makes a hole. (A
function's result is `void` only by an explicit `?`, as in `=> ?d[k]`; see
[producing `void`](../flan/evaluation.md#producing-void).) Where every result
is the element it was called with, the result is this array itself.

### `.overlay()`

```
.overlay(...arrays :: [...Array]) :: Array
```

An array of this one's elements and holes with each argument's elements laid
over them at their own indices, in order, so that a later array's element
wins over an earlier one's at the same index; an argument's holes lay
nothing. The result is as long as the longest of this array and the
arguments. It takes any number of arguments, none included.

### `.size`

```
.size :: Int
```

The count of elements, which _does not_ include holes.

### `.startsWith()`

```
.startsWith(item :: Any) :: Boolean
```

Whether this array starts with an element equal to the given value.

### `.startsWithSeq()`

```
.startsWithSeq(array :: Array) :: Boolean
```

Whether this array starts with the elements of the given array. Every array
starts with `[]`.

### `.with()`

```
.with(...pairs :: [...Any]) :: Array
```

An array of this one's elements and holes with the given elements set at
their indices. The arguments are pairs, an index (an `int`, not negative) and
its element, any number of them, none included; a later pair wins over an
earlier one of the same index. An index at or beyond the length lengthens the
result, with holes before it. Exactly one argument, an index alone, is that
index paired with no element, which sets nothing: the result is this array
(the index must still be an `int`, not negative), as for a record's
`.with()`. Any other odd number of arguments is an error, as is a negative
index. (An indexed entry of an array literal with an optional value,
`i: ?v`, is a call of `.with(i, ?v)`, so where `v` produces `void` it is
`.with(i)`.) (Unlike
JavaScript's `Array.prototype.with()`, which takes one pair and fails past
the end.)

### `.without()`

```
.without(...indices :: [...Int]) :: Array
```

An array of this one's elements and holes with a hole at each given index
(each not negative). An index at or beyond the length lengthens the result to
include it, with holes. It takes any number of arguments, none included.

### Examples

```console
$ flan --eval '["a", "b", "c", "d"][2]'
"c"

$ flan --eval 'const x = ["a", hole]; => [x[0] ?? @none, x[1] ?? @hole, x[5] ?? @none]'
[
  "a",
  @hole,
  @none
]

$ flan --eval '[hole, hole, 1].length'
3

$ flan --eval '[hole, hole, 1].size'
1

$ flan --eval '[hole, 1].append(2, [3])'
[
  hole,
  1,
  2,
  [
    3
  ]
]

$ flan --eval '[1, 2].concat([3, 4], intrinsics.emptyArray(2), [5, 6])'
[
  1,
  2,
  3,
  4,
  hole * 2,
  5,
  6
]

$ flan --eval '[hole, 1, hole].concat([hole * 2, [2]])'
[
  hole,
  1,
  hole * 3,
  [
    2
  ]
]

$ flan --eval '[1, 2, 3].with(1, @a, 5, @b)'
[
  1,
  @a,
  3,
  hole * 2,
  @b
]

$ flan --eval '[1, 2, 3].without(0, 4)'
[
  hole,
  2,
  3,
  hole * 2
]

$ flan --eval '[1, hole, 3].overlay([hole, 9], [hole * 3, 4])'
[
  1,
  9,
  3,
  4
]

$ flan --eval '[@a, hole * 2, @b].keys()'
[
  0,
  3
]
```

```console
$ flan --eval 'let sum = 0; [10, hole, 30].forEach(fn (i, v) { sum = sum + v }); => sum'
40
```

```console
$ flan --eval '[1, hole, 3].map(fn (i, v) => v * 2)'
[
  2,
  hole,
  6
]

$ flan --eval '[1, 2, 3, 4].map(fn (i, v) => ?(((v % 2) == 0) ? v : (void)))'
[
  hole,
  2,
  hole,
  4
]
```

```console
$ flan --eval '[1, hole, 2, 3, 4].filter(fn (i, v) => (v % 2) == 0)'
[
  2,
  4
]
```

```console
$ flan --eval '[[1, "1", 2, "1"].locate("1"), [1, "1", 2, "1"].locateLast("1")]'
[
  1,
  3
]

$ flan --eval '[[1, 2, hole, 1, 2].locateSeq([1, 2], from: 1), [1, hole, 2].locateSeq([1, 2]) ?? @none]'
[
  3,
  @none
]

$ flan --eval '[[@a, @b].startsWith(@a), [@a, @b].endsWithSeq([@a, @b]), [].endsWith(@a)]'
[
  true,
  true,
  false
]
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` sections 1.2 and
  1.5: the plain array, and its holes.
