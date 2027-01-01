Methods which types share
=========================

[Flan](./README.md) works with a value by calling the **methods** of its
[class](../../src/flan-system/skeletons/core/base/Class.flan), as
[expressions](./expressions.md#getter-calls-method-calls-bracket-forms-and-calls)
and [operators](./operators.md) do.

A method means the same wherever it applies. The class's page in the
[reference](../../src/flan-system/skeletons/core/base.flan) specifies what it
does for one type, and this page has the rules which the types share. Those
which every value has are on the page of
[`Any`](../../src/flan-system/skeletons/core/base/Any.flan).

Most of these methods yield a value, so that one can be followed by another. A
lookup, which is `op []` or one of the `locate` methods, may [produce
`void`](./evaluation.md#producing-void), so a program uses `??` or `?` on it
first. `.forEach()` always produces `void`.

The **array-like types** are arrays, strings, and `blob`s, each indexed by
`int`, from zero (a string by code point). They share the methods that read or
visit elements, or join them: the index operator, `.length`, `.size`, `.keys()`,
`.forEach()`, `.map()`, the [search methods](#the-search-methods), the [joining
methods](#the-joining-methods), and [slices](#slices). A record has the index
operator, by key, and `.size`, `.keys()`, `.forEach()`, and `.map()`. The
methods that make a [changed copy](#changed-copies), and `.filter()`, are
records' and arrays' only.

* **Lookup.** The bracket form `[key]` calls `op []`, with a record's key, a
  `symbol` (or a `string` naming it), or an array-like value's index, an `int`.
  Where there is nothing at the key or index, it produces `void`, so that
  `it[k] ?? d` gives a default. A key of the wrong class is an error.
* **`.length` and `.size`.** The `.length` is of a value whose elements have a
  defined order, an array, a string, or a `blob`. The `.size` is the count of
  elements in a value that has a variable number of them, ordered or not, and so
  a record has one too. The two differ only for an array with holes, which count
  toward its `.length` and not its `.size`.

The types that have parts, rather than elements, get them through getters named
for the parts: a pickle's `.tag` and `.payload`, a `hash`'s `.tag` and `.blob`,
a `quant`'s `.unit` and `.value`, a message's `.name`, `.args`, and `.keywords`,
and a `symbol`'s `.string`.

## The visiting methods

`.forEach()`, `.map()`, and `.filter()` call a function once for each element of
an array-like value, or for each property of a record. `.filter()` is records'
and arrays' only. They share these rules:

* **What is visited, in what order.** They visit a record's properties in the
  order of their keys' names, and an array-like value's elements in the order of
  their indices, an array's holes being skipped. `.keys()` gives those same keys
  or indices, in that order. The value is immutable, so nothing that the
  function does can change what is visited.
* **The arguments.** The function is called with two, first the key or index,
  and then the value there, which is what `[key]` gives for it.
* **The call.** The function may be any
  [callable](../../src/flan-system/skeletons/core/base/Function.flan#callables),
  and its call is like any other. So it must take two arguments, and an escape
  from it passes through the method, as a [`break` of a named
  `block`](./blocks.md#named-blocks-and-break) around the method call
  does, which is how to stop early. The calls are made one after another, so
  they do not deepen the [recursion](../limits.md#recursion-depth) as nested
  calls do.
* **The result.** `.forEach()` does not use the function's results, and produces
  `void`. `.map()` makes a value of the same type of them, each in its key's or
  index's place. `.filter()` keeps the entries for which the function yields
  `true`, and the function must yield a `boolean`.
* **A result of `void`.** For `.map()`, its meaning is the type's: a record
  leaves the key out, an array has a hole there, and for a string or a `blob` it
  is an error. For `.filter()`, it is an error.
* **No change.** Where every result of `.map()` is the element it was called
  with (for an array or a record, the [same
  value](./comparing.md#the-same-value), and for a string or a `blob`, an equal
  one), or `.filter()` leaves nothing out (and there are no holes), the result
  is the value itself.

## Changed copies

A value never changes, so a record or an array has methods which make a changed
copy: `.with()` sets the value at a key or index, `.without()` takes away what
is there, and `.overlay()` lays the properties or elements of others over the
value's own. They share these rules:

* Each takes any number of arguments, none included, and applies them in order,
  so that a later one wins.
* `.with()` takes its arguments in pairs, a key or index and its value. Exactly
  one argument is a key or index with no value, which sets nothing. Any other
  odd number of them is an error. An optional entry of a literal, as in
  `{ ...r, a: ?v }` or `[...xs, 0: ?v]`, is a call of `.with()` with just that
  entry, on an empty record or on the array so far, so where `v` produces
  `void`, it sets nothing.
* An array keeps its other elements at their indices. `.without()` leaves a hole
  where an element was. `.with()` and `.without()` lengthen an array, with
  holes, to reach an index at or beyond its length, and the result of
  `.overlay()` is as long as the longest of the arrays.
* **No change.** Where a call changes nothing, its result is the value itself,
  or for `.overlay()` one of the others, not a copy, in the cases which each
  method's entry in the reference states. `.with()`, and arrays' `.overlay()`,
  find whether a call changes anything by comparing each element or value which
  it sets with the one there, by the data model's
  [equality](./comparing.md#equality). So on values nested past the limit on
  nesting, a comparison may make such a call an error ([comparisons past the
  limit](./comparing.md#comparisons-past-the-limit) has the order in which the
  call compares them).

## The search methods

The search methods, on the array-like types (arrays, strings, and `blob`s), are
named for where a search starts and what it looks for:

* `.locate(item)` and `.locateLast(item)` look for one element, from the start
  or from the end.
* `.locateSeq(seq)` and `.locateLastSeq(seq)` look for a run of elements, which
  is a value of the same type.
* `.startsWith(item)`, `.endsWith(item)`, `.startsWithSeq(seq)`, and
  `.endsWithSeq(seq)` test for the same at the start or the end, and return a
  `boolean`.

They share these rules:

* **An item** is an element as `[index]` gives it: any value for an array, a
  `char` for a string, an `int` from 0 to 255 for a `blob`.
  Anything else is an error for the last two.
* **What is found.** The `locate` methods yield the index where the element or
  run starts, or `void` where there is none (unlike JavaScript's `-1`), so that
  `??` gives a default and `?` makes a test: `s.locateSeq(t)?` is whether `s`
  holds `t`.
* **What matches.** Elements are compared by the data model's
  [equality](./comparing.md#equality), which is never an error, values of
  different types being simply unequal. A hole matches nothing, so a run is
  never found across one, and a run to look for may not have one.
* **Where a search starts.** Each `locate` method takes the keyword argument
  `from:`, an `int`. A forward one (`locate`, `locateSeq`) finds the first match
  starting at or after it, and a backward one (`locateLast`, `locateLastSeq`)
  the last match starting at or before it. `from` may not be negative (an
  error), and one past the length is the length. Without it, the forward search
  starts at `0` and the backward one at the length.
* **An empty run** occurs at every index from `0` through the length, so it is
  found at `from` (or `0` forward, or the length backward), and every value
  starts and ends with it.

## The joining methods

`.append(...items)` and `.concat(...others)`, on the array-like types, make a
value of the receiver's type, of its elements and then more. They share these
rules:

* Each takes any number of arguments, none included, and joins them on in order.
* `.append()` adds each argument as one element. An item is as for the [search
  methods](#the-search-methods): any value for an array, so that an array is
  itself an element, a `char` for a string, and an `int` from 0
  to 255 for a `blob`. Anything else is an error for the last two.
* `.concat()` adds the elements of each argument, which is a value of the
  receiver's type. Anything else is an error: nothing is converted. An array's
  holes are taken as its elements are, each staying a hole.
* A result longer than a value of its type may be is an error (see
  [limits](../limits.md#arrays-blobs-and-integers) for arrays and `blob`s, and
  the bound on strings of the [JavaScript](../limits.md#sizes) and of the
  [Rust](../limits.md#the-length-of-a-string) implementation).

So what `.append()` takes is always an element, and what `.concat()` takes is
always made of elements, whichever the type. That is what lets one function work
on any of the array-like types, without knowing which it has:

```console
$ flan
> fn reversed(xs) {
|   let result = xs[..!0]
|   let i = xs.length
|   while (i > 0) {
|     i -= 1
|     result = result.append(xs[i])
|   }
|   return result
| }
> reversed("abc")
"cba"
> reversed(#0x[0102ff])
#0x[ff0201]
> fn rotated(xs, n) => xs[n..].concat(xs[..!n])
> rotated("abc", 1)
"bca"
> rotated([1, [2, 3]], 1)
[
  [
    2,
    3
  ],
  1
]
```

## Slices

The [slice
forms](./expressions.md#getter-calls-method-calls-bracket-forms-and-calls),
on the array-like types, `[start..end]` and `[start..!end]`, call the methods
`op [..]` and `op [..!]`. Each makes a value of the receiver's type, of its
elements (code points, bytes) from index `start` through `end`, with `end`
itself included by `op [..]` and not by `op [..!]`.

* With the start alone (`[start..]`), a slice runs to the end. With no start
  (`[..end]`), it starts at `0`.
* The start must be a non-negative `int`, and the end an `int` not less than the
  start. Each is an error otherwise.
* Both ends are clamped to the length. An end past the last index takes the rest
  of the value, and a start at or past the length takes nothing, so that the
  result is empty.
* An array's holes are taken as its elements are, each staying a hole.
* A slice of the whole value is the value itself.
