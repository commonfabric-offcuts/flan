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
  [`int`](../../../src/flan-system/skeletons/core/base/Int.flan) syntaxes (so,
  for example, `0x10` and `1_000` are fine). `hole * 0` and negative counts are
  syntax errors.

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
  `` Argument 1 of `.emptyArray()` must be an `Int`; got a value of class
  `String`. ``
* An element may be a spread entry, `[...it, 1]`, which takes an
  `array` and stands for its elements and its holes, in order, as they are:
  a hole stays a hole, and is neither dropped nor made a value. So
  `[...[1, hole, 2], 3]` is `[1, hole, 2, 3]`, `[...[hole * 3]]` is
  `[hole * 3]`, and holes that come together from either side of a spread
  entry are one run, as adjacent holes always are: `[hole, ...[hole], hole]`
  is `[hole * 3]`. A value of another class is converted to an array by
  [`as`](../flan/operators.md#spreads-and-as) first, the spread's own
  conversion (`intrinsics."infix as"(x, intrinsics.Array)`), so `[..."ab"]` is
  `["a", "b"]`; one which does not convert is that runtime error, located at
  the spread's expression: ``Cannot convert a value of class `Int` to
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
  They are calls of
  [`.with()`](../../../src/flan-system/skeletons/core/base/Array.flan#with) and
  [`.without()`](../../../src/flan-system/skeletons/core/base/Array.flan#without),
  so a computed index of the wrong class, or a negative one, is their runtime
  error.
* An element that is itself an array, a record, or a pickle may hold
  expressions of its own, at any depth: `[[it]]`.
* In an array, `void` is no hole: it is an expression, which produces no
  value, so as an element it is the usual runtime error.
* An array can also be made by a method call: the intrinsics object's
  [`array()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#array-1)
  makes a dense array of its arguments, `intrinsics.array(1, it)`, and its
  [`emptyArray()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#emptyarray)
  an array of holes of a computed length, `intrinsics.emptyArray(n)`.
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
$ flan
> [1 .class.name, hole * [1, 2].length, "x"]
[
  @Int,
  hole * 2,
  "x"
]
> const x = [hole, 1, hole]
> [...x, ...x, hole]
[
  hole,
  1,
  hole * 2,
  1,
  hole * 2
]
> const y = [1, 2, 3]
> [...y, 0: @first, (y.length + 1): @after]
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
which call the methods `op [..]` and `op [..!]` (see
[slices](README.md#slices)). At the start of an expression, `[` always begins an
array literal.

```console
$ flan
> const x = [10, 20, 30]
> x[1..2]
[
  20,
  30
]
> x[1..!2]
[
  20
]
> x[2..]
[
  30
]
> x[..!1]
[
  10
]
> [hole, 1, hole * 2][1..]
[
  1,
  hole * 2
]
```

## Methods

These are the methods of the [class](../runtime/class.md) `Array`, which every
value of type `array` is of; `Array` is under `Value`. Besides the [universal
methods](README.md#universal-methods), an array has the ones which the class's
[reference page](../../../src/flan-system/skeletons/core/base/Array.flan)
specifies.

An array's elements are indexed from zero, and may have holes, which the methods
that visit elements skip. An array has the [visiting
methods](README.md#the-visiting-methods) (`forEach`, `map`, and `filter`), those
which make [changed copies](README.md#changed-copies) (`with`, `without`, and
`overlay`), the [search methods](README.md#the-search-methods) (`locate` and the
rest), and the [slices](README.md#slices), whose rules are in the overview of
the data model. A search compares elements by the data model's equality, so a
value of another type is simply unequal (the `int` `1` is not found looking for
the string `"1"`); a hole matches nothing, and a sequence to look for may not
have holes.

A method which makes an array of this one keeps its holes as holes, but for
`.filter()`, whose result has none. A result longer than an array may be (see
[limits](../limits.md#arrays-and-integers)) is an error.

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  [`1-fabric-values.md`](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md),
  sections
  [1.2](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#12-type-universe)
  and
  [1.5](../../../archive/labs/docs/specs/space-model-formal-spec/1-fabric-values.md#15-plain-containers):
  the plain array, and its holes.
