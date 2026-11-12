Types: `array`
==============

## Overview and semantics

An `array` is an ordered sequence of zero or more elements, each of which can be
a value of any type. Elements are addressed by zero-based index.

An array can also contain **holes**: positions that have an index but no value,
like the holes in a sparse JavaScript array. A hole is not a value (there is no
"hole" type), and reading one is an error. Holes count toward an array's
`.length` but not toward its `.size`.

An array corresponds to the plain array of the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model
(`FabricArray`), holes included.

## FVAL1 syntax

```
array   ::= "[" "]" | "[" element ("," element)* "]"
element ::= value | hole
hole    ::= "void" | "void" "*" integer
```

* Square bracket-surrounded, with comma-separated elements. A trailing comma
  is a syntax error.
* Every element position must be specified, either as a value or as a hole.
  Consecutive commas (as in `[1,,2]`) are not a way to write a hole; they are a
  syntax error.
* `void` by itself is a single hole. `void * <N>` is a run of `<N>` holes,
  where `<N>` is a positive integer in any of the accepted
  [`integer`](integer.md) syntaxes (so, for example, `0x10` and `1_000` are
  fine). `void * 0` and negative counts are syntax errors.

Examples:

```
[]
[1, "x", null]
[[1, 2], { a: 3 }]
[void, void, 1]
[void * 3, "after"]
```

## Canonical output syntax

* An empty array is always written as `[]`, no matter the output form.
* In compact form, elements are comma-separated with no spaces:
  `[1,"x",null]`.
* In simple indented form, `[` ends its line, each element starts a new line
  at one deeper indentation level and is followed by a comma unless it is the
  last element, and `]` is on its own line.
* Holes are written as `void` for a single hole and `void * <N>` for a run
  of two or more, with `<N>` in plain decimal. In compact form there are no
  internal spaces: `void*<N>`. Adjacent holes on input are merged into a single
  run on output, however they were written (so `[void, void * 2]` is written
  as `[void*3]` in compact form).

```
$ fvi <<<'["x", "y"]'
[
  "x",
  "y"
]

$ fvi --write-format=compact <<<'[10, 20]'
[10,20]

$ fvi <<<'[void * 1, 2, void * 0x2, void]'
[
  void,
  2,
  void * 3
]
```

## Flan syntax

Flan adds [parts](../flan/README.md#expressions), parenthesized expressions,
at two positions of the FVAL1 syntax, which make the array a construction:

```
element ::= value | hole | part
hole    ::= "void" | "void" "*" (integer | part)
```

* An element may be a part, `[1, (value)]`, which takes a value of any type.
* The count of a hole run may be a part, `[void * (n)]`, which takes an
  `integer` of at least 1, as a literal count must be; there is no maximum.
  Any other result is a runtime error: ``In hole count `(0)`: Hole count must
  be a positive integer.``
* An element that is itself an array, a record, an instance, or a hash may
  have parts of its own, at any depth: `[[(value)]]`.
* Outside an array, `void` has one other use in Flan: a record's
  [`void` entry](record.md#flan-syntax).

```
$ fvi --no-read --write-format=compact '[(1), void * ([1, 2].length), "x"]'
[1,void*2,"x"]
```

## Accessors

Besides the [universal accessors](README.md#universal-accessors), under which
an array's `.type` is `@array`, an array has:

* `[index]` -- Gets the element at the given zero-based index. An index that is
  negative, at or beyond the length, or at a hole is an error, and so is a key
  that is not an integer.
* `.length` -- Gets the length, which includes holes.
* `.size` -- Gets the count of elements, which _does not_ include holes.

```
$ fvi 'value[2]' <<<'["a", "b", "c", "d"]'
"c"

$ fvi 'value.length' <<<'[void, void, 1]'
3

$ fvi 'value.size' <<<'[void, void, 1]'
1
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` sections 1.2 and
  1.5: the plain array, and its holes.
