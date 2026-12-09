Types: `blob`
=============

## Overview and semantics

A `blob` (a/k/a byte array, byte buffer, or byte string) is an ordered sequence
of zero or more bytes, each an integer in the range 0 through 255. Bytes are
addressed by zero-based index. It corresponds to JavaScript's `Uint8Array`, and
to `FabricBytes` in the Common Fabric
[`labs`](https://github.com/commonfabric/labs) project's data model.

Two `blob`s are [equal](README.md#equality) when they have the same bytes in the
same order.

Two `blob`s are [ordered](README.md#order) by the first byte at which they
differ, and a `blob` which is the beginning of another is before it.

The [intra-type comparisons](README.md#the-intra-type-comparisons) compare
any two `blob`s, as they are equal and ordered.

## FVAL1 syntax

```
blob        ::= "#" base "[" byteDigits "]"
base        ::= "0x" | "base64"
byteDigits  ::= hexDigit* | base64Digit*
hexDigit    ::= "0" | ... | "9" | "a" | ... | "f" | "A" | ... | "F"
base64Digit ::= "A" | ... | "Z" | "a" | ... | "z" | "0" | ... | "9" | "-" | "_"
```

A `blob` is written as a `#`, a **base**, and the digits of the bytes in that
base, in brackets: `#0x[01ab]` in hex, and `#base64[AQID]` in base64. A
[`hash`](hash.md) is written in the same form, with its tag and a `:` before
the digits, and these rules for the base and the digits are a hash's too.

* The base is `0x` for hex or `base64` for base64, in lowercase, right after
  the `#` with no whitespace or comment between, as a pickle's tag follows
  its `#`. The hex base is the prefix of a hex [`int`](int.md#fval1-syntax)
  literal; base64, for which number literals have no prefix, has a word
  instead.
* A tag begins with a letter or `_`, so a `#` followed by a digit begins no
  tag, and anything there other than the base `0x` is a syntax error,
  reported as an invalid tag: `#0X[01]` is ``Invalid tag: `0X`.``, and
  `#0b[01]` and `#0o[01]` are errors too.
* The word `base64` begins a base only as itself: any other word after a `#`
  (`#Base64`, `#base64s`, `#base64_x`, and `#base64@1` too) is a pickle's
  tag. `#base64` followed by anything other than a `[` (after any whitespace
  and comments) is a syntax error: `#base64(AQ)` is
  ``Unexpected token `(`; expected `[`.``.
* Whitespace and comments between the base and the `[` are optional, as
  between a pickle's tag and its bracket: `#0x[01]` and `#0x [01]` are
  the same.
* In hex, each byte is two digits, in either case. The digits are taken
  together, so they must be even in number however they are spaced:
  `#0x[1 2]` is the byte `0x12`, and `#0x[123]` is a syntax error.
* In base64, the digits are the URL-safe base64 encoding of the bytes, taken
  together: the alphabet `A`-`Z`, `a`-`z`, `0`-`9`, `-`, and `_` only (the
  standard base64 characters `+` and `/` are syntax errors), with no `=`
  padding, any leftover bits in the final digit zero (`AA` is fine, and `AB`
  is a syntax error), and a count of digits never one more than a multiple
  of four.
* Whitespace and comments may come anywhere among the digits, before the
  first, and after the last; they are for clarity only. Nothing else may
  separate digits: `#0x[12,34]` and `#0x[12_34]` are syntax errors.
* With no digits, the value is the empty `blob`: `#0x[]` and `#base64[]`.
* A `:` after the first run of digits (and any whitespace and comments) makes
  that run a hash's tag, and the value a [`hash`](hash.md#fval1-syntax). A
  `:` anywhere else among the digits is a syntax error.

Examples:

```
#0x[]
#0x[12345678]
#0x [12345678]
#0x[01ab9927 5678]
#0x[01AB9927 5678]
#base64[AauZJ1Z4]
#base64[Aau ZJ1 Z4]
#0x[
  01ab9927 // Some bytes.
  5678
]
```

## Canonical output syntax

* Output is always in hex, whichever base the input used, with alpha hex
  digits in lower case.
* In compact form there is no whitespace: `#0x[01ab99275678]`, and `#0x[]`
  for the empty `blob`.
* In indented form, as in compact form, nothing comes between the
  base and the `[` or just inside the brackets. With 32 bytes or fewer, the
  value is on a single line, with a space every four bytes:
  `#0x[01ab9927 5678]`, and `#0x[]` for the empty `blob`.
* In indented form, with more than 32 bytes:
  * `#0x[` ending the first line.
  * Content lines at one deeper indentation level, with up to 32 bytes per
    line and a space every four bytes.
  * `]` on its own line.

```
$ fvi <<<'#0x[1234 5678 9a]'
#0x[12345678 9a]

$ fvi <<<'#base64[AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCU]'
#0x[
  00010203 04050607 08090a0b 0c0d0e0f 10111213 14151617 18191a1b 1c1d1e1f
  20212223 2425
]

$ fvi --write-format=compact <<<'#0x[01AB 99 27]'
#0x[01ab9927]
```

## Flan syntax

Flan adds nothing to the FVAL1 syntax of a `blob`. Nothing inside its
brackets is a value position: its digits are never a
[part](../flan/expressions.md#expressions), and a `(` among them is a syntax
error. After an expression, `[start..end]` and `[start..!end]` are the
[slice
forms](../flan/expressions.md#getter-calls-method-calls-bracket-forms-and-calls)
(see the methods `op [..]` and `op [..!]` below).

```
$ fvi --no-read --write-format=compact '[#0x[01020304][1..2], #0x[01020304][..!1]]'
[#0x[0203],#0x[01]]
```

## Methods

These are the methods of the [class](../runtime/class.md) `Blob`, which every
value of type `blob` is of; `Blob` is under `Value`. Besides the [universal
methods](README.md#universal-methods), under which its `.type` is `@blob`, a
`blob` has these.

A blob's elements are its bytes, each an `int` from 0 through 255, indexed from
zero. The [search methods](README.md#the-search-methods) (`locate` and the rest)
and the [slices](README.md#slices) are those of the array-like types, whose
overview gives `from:`, the clamping of a slice's ends, and the edge cases. An
item to look for that is not an `int` from 0 to 255, and a sequence that is not
a `blob`, are errors.

### Index operator `x[i]`

```
."op []"(index :: Int) :: Int
```

What the bracket form `[index]` calls: the byte at the given index. An index
that is negative or at or beyond the length is an error, and so is a key that
is not an `int`.

### Optional index operator `x[i] ?? d`

```
."op ?[]"(index :: Int) :: Int | void
```

The byte at the given index, as `[index]` gives it, or, where the index is
negative or at or beyond the length,
[`void`](../flan/evaluation.md#producing-void) rather than an error, so that
`??` gives a default. A key that is not an `int` is still an error. A bracket
form calls it in place of `op []` where it stands in a position which [accepts
`void`](../flan/evaluation.md#producing-void) (as in `it[i] ?? d`); it has no
syntax of its own.

### Coercion operator `x as C`

```
."op as"(class :: Class) :: Array | void
```

What the [coercion operator](../flan/operators.md#the-coercion-operator-as)
`as` calls (<code><i>value</i> as Array</code>), and a
[spread](../flan/operators.md#spreads-and-as) of a blob uses: given the class
`Array`, the blob's bytes, in order, so `#0x[01ff] as Array` is `[1, 255]`.
Given anything else, it produces `void`, which is no answer. (An array of
bytes converts back with `as Blob`; see [`array`](./array.md#methods).)

### Inclusive slice operator `x[i..j]`

```
."op [..]"(start :: Int, end? :: Int) :: Blob
```

What the [slice
form](../flan/expressions.md#getter-calls-method-calls-bracket-forms-and-calls)
`[start..end]` calls: a blob of this one's bytes from index `start` through
`end`, `end` included. With the start alone (written `[start..]`), the slice
runs to the end. The start must be a non-negative `int` and the end an `int`
not less than the start. A slice of the whole value is the value itself.

### Exclusive slice operator `x[i..!j]`

```
."op [..!]"(start :: Int, end? :: Int) :: Blob
```

What the slice form `[start..!end]` calls: as `op [..]`, with `end` not
included.

### `.endsWith()`

```
.endsWith(item :: Int) :: Boolean
```

Whether this blob ends with the given byte.

### `.endsWithSeq()`

```
.endsWithSeq(blob :: Blob) :: Boolean
```

Whether this blob ends with the bytes of the given blob. Every blob ends with
`#0x[]`.

### `.forEach()`

```
.forEach(function :: Function) :: void
```

Calls the function once for each byte, in order, with two arguments: the
index and the byte. It is a call like any other, as with an
[array](array.md#methods)'s `forEach`, and it [produces
`void`](../flan/evaluation.md#producing-void).

### `.keys()`

```
.keys() :: [...Int]
```

An array of this blob's indices, `0` through one less than the length.

### `.length`

```
.length :: Int
```

The length in bytes.

### `.locate()`

```
.locate(item :: Int, from: ?from :: Int) :: Int | void
```

The index of the first occurrence of the given byte, at or after `from:`, or
`void` where there is none.

### `.locateLast()`

```
.locateLast(item :: Int, from: ?from :: Int) :: Int | void
```

The index of the last occurrence of the given byte, at or before `from:`, or
`void` where there is none.

### `.locateSeq()`

```
.locateSeq(blob :: Blob, from: ?from :: Int) :: Int | void
```

The index of the first place the bytes of the given blob occur in this one,
starting at or after `from:`, or `void` where there is none.

### `.locateLastSeq()`

```
.locateLastSeq(blob :: Blob, from: ?from :: Int) :: Int | void
```

The index of the last place the bytes of the given blob occur in this one,
starting at or before `from:`, or `void` where there is none.

### `.map()`

```
.map(function :: Function) :: Blob
```

A blob of the results of calling the function as `forEach` does, each result
in its byte's place. Each result must be an `int` from 0 to 255; `void` and
anything else are errors. Where every result is the byte it was called with,
the result is this blob itself.

### `.size`

```
.size :: Int
```

The length in bytes, the same as `.length`.

### `.startsWith()`

```
.startsWith(item :: Int) :: Boolean
```

Whether this blob starts with the given byte.

### `.startsWithSeq()`

```
.startsWithSeq(blob :: Blob) :: Boolean
```

Whether this blob starts with the bytes of the given blob. Every blob starts
with `#0x[]`.

### Examples

```
$ fvi 'it[1]' <<<'#0x[00ff10]'
255

$ fvi 'it[3] ?? -1' <<<'#0x[00ff10]'
-1

$ fvi 'it.length' <<<'#0x[00ff10]'
3

$ fvi --write-format=compact 'it.keys()' <<<'#0x[00ff10]'
[0,1,2]

$ fvi 'let sum = 0; it.forEach(fn (i, b) { sum = sum + b }); sum' <<<'#0x[00ff10]'
271

$ fvi 'it.map(fn (i, b) => 255 - b)' <<<'#0x[00ff10]'
#0x[ff00ef]

$ fvi --write-format=compact '[it.locate(255), it.locateSeq(#0x[ff10]), it.locate(7) ?? -1]' <<<'#0x[00ff10]'
[1,1,-1]

$ fvi --write-format=compact '[it.startsWith(0), it.endsWithSeq(#0x[10])]' <<<'#0x[00ff10]'
[true,true]
```

## References

* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project
  `docs/specs/space-model-formal-spec/1-fabric-values.md` section 1.4.10:
  `FabricBytes`.
* [RFC 4648](https://www.rfc-editor.org/rfc/rfc4648) section 5: the base64url
  alphabet the `base64` base uses, unpadded.
