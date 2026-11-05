Types: `array`
==============

An `array` is an ordered sequence of zero or more elements, each of which can be
a value of any type. Elements are addressed by zero-based index.

An array can also contain **holes**: positions that have an index but no value,
like the holes in a sparse JavaScript array. A hole is not a value (there is no
"hole" type), and reading one is an error. Holes count toward an array's
`.length` but not toward its `.size`.

## Syntax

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

### Output forms

* An empty array is always represented as `[]`, no matter the output form.
* In compact form, elements are comma-separated with no spaces:
  `[1,"x",null]`.
* In simple indented form, `[` ends its line, each element starts a new line
  at one deeper indentation level and is followed by a comma unless it is the
  last element, and `]` is on its own line.
* Holes are represented as `void` for a single hole and `void * <N>` for a run
  of two or more, with `<N>` in plain decimal. In compact form there are no
  internal spaces: `void*<N>`. Adjacent holes on input are merged into a single
  run on output, however they were written (so `[void, void * 2]` is output as
  `[void*3]` in compact form).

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

## Accessors

These accessors belong to the [`fvi` language](../../../fvi-lang), not to
FVAL1.

* `.type` -- `"array"`.
* `.hash` -- The value's hash under the default algorithm; see
  [hashing](../../../hashing.md).
* `[index]` -- Gets the element at the given zero-based index. An index that is
  negative, at or beyond the length, or at a hole is an error.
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
