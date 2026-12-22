Comparing values
================

## Equality

Two values are **equal** when they are of the same type and have the same
content. Any two values can be compared, and the answer is never an error.
What "the same content" means for each type:

* [`array`](../../src/flan-system/skeletons/core/base/Array.flan) -- The same
  length, and at each index either both have a hole, or both have an element and
  the two elements are equal. A hole is equal to no element, `undefined` and
  `null` included.
* [`blob`](../../src/flan-system/skeletons/core/base/Blob.flan) -- The same
  bytes, in the same order.
* [`boolean`](../../src/flan-system/skeletons/core/base/Boolean.flan) -- The
  same truth value.
* [`float`](../../src/flan-system/skeletons/core/base/Float.flan) -- The same
  number, where `nan` is equal to `nan`, and `-0.0` is not equal to `0.0`. (IEEE
  754's own comparison says the opposite of both.) Two floats are equal exactly
  when FVAL1 writes them the same.
* [`hash`](../../src/flan-system/skeletons/core/base/Hash.flan) -- Equal
  algorithm tags, and equal payloads.
* [`int`](../../src/flan-system/skeletons/core/base/Int.flan) -- The same
  integer.
* [`message`](../../src/flan-system/skeletons/core/base/Message.flan) --
  Equal names, equal positional arguments, and equal keyword arguments.
* [`null`](../../src/flan-system/skeletons/core/base/Null.flan) and
  [`undefined`](../../src/flan-system/skeletons/core/base/Undefined.flan) --
  Each type's one value is equal to itself.
* [`pickle`](../../src/flan-system/skeletons/core/base/Pickle.flan) -- Equal
  tags, and equal payloads.
* [`quant`](../../src/flan-system/skeletons/core/base/Quant.flan) -- Equal
  units, and equal values. The values are equal as an `int` or a `float` is, so
  a `quant` with an `int` value is not equal to one with a `float` value.
* [`record`](../../src/flan-system/skeletons/core/base/Record.flan) -- The
  same keys, and under each key, equal values. Properties have no order, so the
  order they were written in has no bearing.
* [`string`](../../src/flan-system/skeletons/core/base/String.flan) -- The
  same code points, in the same order. Nothing is normalized: a letter with an
  accent is not equal to the same letter followed by a combining accent. An
  unpaired surrogate is a code point like any other.
* [`symbol`](../../src/flan-system/skeletons/core/base/Symbol.flan) -- The
  same string.

A value's parts (an array's elements, a record's values, a pickle's tag and
payload, a message's name and arguments, a `quant`'s unit and value, a `hash`'s
tag and payload) are compared by this same definition, each with the part at its
position in the other value: two parts of different types are not equal, and for
two of one type, the answer is that of the first one's own method [`op
:==:`](../../src/flan-system/skeletons/core/base/Any.flan#data-model-equality-operators-x--y-and-x--y),
given the second. So where two values have parts of different types at a
position, those are not equal, and neither are the values that contain them.

A comparison goes through values nested up to 512 levels, each array, record,
pickle, and message a level, and a message's arguments another. Past that, a
comparison which gets that far down is a runtime error: `Cannot compare the
values: nesting too deep: more than 512 levels.` See
[limits](../limits.md#nesting-depth), and [comparisons past the
limit](#comparisons-past-the-limit) for which comparisons get
that far.

The types of the [runtime library](../manual/runtime/README.md) which are not
data, [`iota`](../../src/flan-system/skeletons/core/base/Iota.flan) and
[`object`](../../src/flan-system/skeletons/core/base/Object.flan), are
[identity-bearing](./values.md#identity-bearing-objects): a value of either is
equal only to itself.

In Flan, the [comparisons](../manual/runtime/comparison.md) `:==:` and `:!=:`
say whether two values are equal, and so does the universal method [`op
:==:`](../../src/flan-system/skeletons/core/base/Any.flan#data-model-equality-operators-x--y-and-x--y).

## Order

All values are in one **order**: of any two values, either they are
[equal](#equality), or one is **before** the other, which is then **after**
it. Any two values can be compared, and the answer is never an error. The
order is total: if one value is before a second and that is before a third,
the first is before the third; and two values are equal exactly when neither
is before the other.

Two values of different types are in the order of the names of their
[classes](../../src/flan-system/skeletons/core/base/Class.flan), whatever the
values: `Array`, `Blob`, `Boolean`, `Float`, `Hash`, `Int`, `Iota`, `Message`,
`Null`, `Pickle`, `Quant`, `Record`, `String`, `Symbol`, `Undefined`; and every
[object](../../src/flan-system/skeletons/core/base/Object.flan) is after all
of them. So every `float` is before every `int`, every string before every
symbol, and every object after `undefined`.

Two values of one type are in the order the type defines:

* [`array`](../../src/flan-system/skeletons/core/base/Array.flan) -- By the
  first index at which the two differ: a hole is before any element, and two
  elements are in their own order. An array which is the beginning of another is
  before it.
* [`blob`](../../src/flan-system/skeletons/core/base/Blob.flan) -- By the
  first byte at which the two differ, the lesser byte first. A `blob` which is
  the beginning of another is before it.
* [`boolean`](../../src/flan-system/skeletons/core/base/Boolean.flan) --
  `false` is before `true`.
* [`float`](../../src/flan-system/skeletons/core/base/Float.flan) -- By
  number, from `-infinity` up to `+infinity`, with `-0.0` before `0.0`, and with
  `nan` after every other `float`.
* [`hash`](../../src/flan-system/skeletons/core/base/Hash.flan) -- By
  algorithm tag, and for two of one tag, by payload.
* [`int`](../../src/flan-system/skeletons/core/base/Int.flan) -- By number.
* [`message`](../../src/flan-system/skeletons/core/base/Message.flan) -- By
  name, then by positional arguments, and then by keyword arguments, each as its
  type orders them.
* [`null`](../../src/flan-system/skeletons/core/base/Null.flan) and
  [`undefined`](../../src/flan-system/skeletons/core/base/Undefined.flan) --
  Each type has one value, which is equal to itself.
* [`pickle`](../../src/flan-system/skeletons/core/base/Pickle.flan) -- By
  tag, and for two of one tag, by payload.
* [`quant`](../../src/flan-system/skeletons/core/base/Quant.flan) -- By unit,
  and for two of one unit, by value. The values are in the order of any two
  values, so of two `quant`s of one unit, one with a `float` value is before one
  with an `int` value.
* [`record`](../../src/flan-system/skeletons/core/base/Record.flan) -- By the
  first property at which the two differ, taking each record's properties in the
  order of their keys (as symbols are ordered, by name): if the two keys differ,
  the record with the key which is before the other's is before the other, and
  if the keys are the same, the two values are in their own order. A record
  whose properties are the first ones of another is before it.
* [`string`](../../src/flan-system/skeletons/core/base/String.flan) -- By the
  first code point at which the two differ, the lesser code point first, an
  unpaired surrogate being a code point like any other. A string which is the
  beginning of another is before it.
* [`symbol`](../../src/flan-system/skeletons/core/base/Symbol.flan) -- As the
  two symbols' strings are. This is the order a record's keys are in.

A value's parts are compared by this same definition, each with the part at its
position in the other value: two parts of different types are in the order of
their types, as above, and for two of one type, the answer is that of the first
one's own method [`op
:<=>:`](../../src/flan-system/skeletons/core/base/Any.flan#trinary-compare-operators-x--y-x--y-and-the-like),
given the second.

The types of the [runtime library](../manual/runtime/README.md) which are not
data are ordered by identity. Two
[`iota`](../../src/flan-system/skeletons/core/base/Iota.flan)s are in the order
of their sequence numbers. Two
[objects](../../src/flan-system/skeletons/core/base/Object.flan), whatever their
classes, are in the order of the names of their classes; two of classes of one
name, in the order of their classes' sequence numbers (a class's name is not
unique: two classes of one name may be made in different scopes, or by one class
statement evaluated twice); and two of one class, in the order of their own
sequence numbers, their `iota`s'.

The limit on nesting which [equality](#equality) has applies to the order
too: values nested more than 512 levels are a runtime error to compare, if
the comparison gets that far down.

In Flan, the [comparisons](../manual/runtime/comparison.md) `:<=>:` (the trinary
compare), `:<:`, `:<=:`, `:>:`, and `:>=:` say how two values are ordered, and
so does the universal method [`op
:<=>:`](../../src/flan-system/skeletons/core/base/Any.flan#trinary-compare-operators-x--y-x--y-and-the-like)
for two values of one type.

A method or comparison which says where one value stands against another,
in this order or in the [intra-type](#the-intra-type-comparisons) one,
returns one of three symbols, `@"<"` (before), `@"=="` (equal), or `@">"`
(after):

```ts
type Ordering = @"<" | @"==" | @">"
```

## The intra-type comparisons

There is a second way to compare two values, for equality and for order,
which is defined only for two values of one type: the **intra-type
comparisons**. They compare like with like, and comparing two values of
different types is an error and not an answer. ([Equality](#equality) and
the [order](#order) above are the comparisons for any two values.)

For two values of one type, the intra-type comparisons are the comparisons for
any two values, parts and all, but for two types, `float` and `quant`. So they
differ from those comparisons only at the top: what is compared must be of one
type, and two `float`s or two `quant`s are compared their own way. The parts of
an [`array`](../../src/flan-system/skeletons/core/base/Array.flan), a
[`record`](../../src/flan-system/skeletons/core/base/Record.flan), a
[`pickle`](../../src/flan-system/skeletons/core/base/Pickle.flan), or a
[`message`](../../src/flan-system/skeletons/core/base/Message.flan) are
compared as [equality](#equality) and the [order](#order) compare them, a
`float` among them included, so that two arrays of different lengths, two
records of different keys, and two pickles of different tags are compared, not
an error: `[1, 2]` is not equal to `[1, 2, 3]`, and is before it. Two
[`object`](../../src/flan-system/skeletons/core/base/Object.flan)s are of one
type whatever their classes, and are compared by identity, and ordered by class
and sequence number, as [the order](#order) has them.

The two types compared their own way:

* [`float`](../../src/flan-system/skeletons/core/base/Float.flan) -- As IEEE
  754 compares them: `nan` is equal to no `float`, itself included, and `-0.0`
  is equal to `0.0`; and by number, with `nan` **unordered** with every `float`,
  itself included: neither before, equal to, nor after it.
* [`quant`](../../src/flan-system/skeletons/core/base/Quant.flan) -- The two
  must be of one unit: two of different units are an error to compare. Two of
  one unit are compared as their values are by the intra-type comparisons: so
  two with `float` values as those `float`s are, and two whose values are an
  `int` and a `float` are an error, of two types.

So the intra-type order is partial only because of `float`s and `quant`s with
`float` values: a `nan` or a `quant` whose value is `nan` is not equal to
itself, and "not before" does not mean "equal or after" for them. Inside an
array, a record, a pickle, or a message, a `nan` is compared as equality and the
order compare it: `[nan]` is equal to `[nan]`, and `[-0.0]` is before `[0.0]`,
by these comparisons as by those.

The limit on nesting which [equality](#equality) has applies to the
intra-type comparisons too, in the same way: values nested more than 512
levels are a runtime error to compare, if the comparison gets that far
down.

In Flan, the [comparison
operators](./operators.md#comparison-operators) `==`, `!=`, `<`, `<=`,
`>`, `>=`, and `<=>` (the quaternary compare), which call the [intrinsics
object](../../src/flan-system/skeletons/core/base/Intrinsics.flan)'s
[comparison methods](../manual/runtime/comparison.md), are the intra-type comparisons,
and so are the universal methods
[`op ==`](../../src/flan-system/skeletons/core/base/Any.flan#intra-type-equality-operators-x--y-and-x--y)
and
[`op <=>`](../../src/flan-system/skeletons/core/base/Any.flan#quaternary-compare-operators-x--y-x--y-and-the-like).

## Comparisons past the limit

A comparison of values nested past the limit on comparing (see [comparing
values](../limits.md#nesting-depth)) goes only as deep as it must. It takes the two values'
parts in a fixed order, a pair at a time, compares each pair before it takes
the next, and stops as soon as the answer is settled; it is an error only where
it must look into a pair at the level past the limit. So whether such a
comparison is an error depends on that order, and on which parts are the [same
value](#the-same-value).

At each pair of values which a comparison reaches, the two it is given and then
each pair of their parts which it takes, it first settles what it can without
looking into them:

* Two values of different types are not equal, and are in the order of their
  types (see [the order](#order)).
* Two arrays, records, pickles, or messages which are the same value are equal.
* Two arrays, records, pickles, or messages at the level past the limit are the
  error.

Otherwise it looks into them. Equality (`:==:`, `:!=:`, the method `op :==:`,
`equals()`, and the methods which compare by equality) takes their parts in
this order, the first value being the left operand or the method's receiver,
and the first difference settles the answer:

* **Arrays.** The lengths, and then the sizes. Then each element of the first
  array, in order of index, its holes passed over: where the second array has a
  hole at that index, the two differ, and otherwise its element there is
  compared with the first's.
* **Records.** The sizes. Then the properties of the two, in step, in key
  order: each pair's keys, and then, where those are the same, their values.
* **Pickles.** The tags, and then the payloads.
* **Messages.** The names, then the positional arguments, an array each, and
  then the keyword arguments, a record each.

The order (`:<=>:`, `:<:`, `:<=:`, `:>:`, `:>=:`, the method `op :<=>:`, and
`compare()`) takes them in this order, and the first difference settles the
answer:

* **Arrays.** Index by index, from `0`, as far as the shorter one goes: where
  both have holes, nothing; where one has a hole, it is before; and where both
  have elements, the two are compared. Then the lengths.
* **Records.** The properties of the two, in step, in key order, each pair's
  keys and then, where those are the same, their values, until one record has
  no more. Then the sizes.
* **Pickles** and **messages.** As for equality.

The intra-type comparisons (`==`, `!=`, `<=>`, `<`, `<=`, `>`, `>=`, and the
methods `op ==` and `op <=>`) are an error for two values of different types,
and for two `quant`s of different units, before they compare anything. Two
arrays, records, pickles, or messages are compared as equality compares them,
by `==` and `!=`, or as the order does, by the others: in the same order, and
each pair of their parts by that comparison (see [the intra-type
comparisons](#the-intra-type-comparisons)).

The methods which compare values by equality compare one pair after another,
each as `:==:` does with the value's own element, or its value at a key, first,
and stop where the answer is settled:

* **The search methods of an array.** `.locate()` compares the elements from
  `from` on, in order of index, until one is equal to the item, and
  `.locateLast()` compares every element from `0` up to `from`, in order.
  `.locateSeq()` and `.locateLastSeq()` do the same with each index where the
  run could start, comparing the run's elements with those from there, in
  order, until one differs. `.startsWith()` and `.endsWith()` compare one
  element, and `.startsWithSeq()` and `.endsWithSeq()` the run's elements, in
  order, until one differs.
* **[Changed copies](./shared-methods.md#changed-copies).** `.with()`,
  and arrays' `.overlay()`, compare each value which they set with the one
  there, in the order in which the arguments first set its key or index, until
  one differs or has nothing there to compare with. They compare nothing where
  an array's length changes, nor does `.overlay()` where only one of the arrays
  has elements.

So equality and the order can differ in where they stop, and equality can stop
in another place where the two arrays are the other way round. Here `x` and
`y` are equal, and each is nested 512 levels, so that inside another array,
comparing them reaches the level past the limit:

```console
$ flan
> fn nest(n) { let v = 1; let i = 0; while (i < n) { v = [v]; i += 1 }; => v }
> const x = nest(512)
> const y = nest(512)
> [1, y, hole] :==: [hole, x, 1]
false
> [hole, x, 1] :<=>: [1, y, hole]
@"<"
> [x] :==: [x]
true
> [hole, x, 1] :==: [1, y, hole]
entry7:1:1-30: Cannot compare the values: nesting too deep: more than 512 levels.
Note: Checkpoint restored from before this entry.
```

### The same value

Values have no identity in the data model, and nothing else a program does
tells two equal values apart. But a comparison takes a value compared with the
same value as equal without looking into it, so which values are the same
value decides whether some comparisons past the limit are errors. A value is
the same value as another where it is the one value passed on, and not one made
again:

* What a variable, a constant, or an argument holds, each time it is read, and
  a value as it is passed on: as an argument, as the result of a function or a
  block, or by an operator such as `??`, whose result is one of its operands.
* A part of an array, a record, a pickle, or a message (an element, the value
  of a property, a payload, a message's positional and keyword arguments), as
  the index operator or a getter gives it, which is the value that was put
  there.
* An error's
  [`.problem`](../../src/flan-system/skeletons/core/base/Error.flan#problem),
  [`.stack`](../../src/flan-system/skeletons/core/base/Error.flan#stack), and
  [`.cause`](../../src/flan-system/skeletons/core/base/Error.flan#cause), each
  time it is read, which is the one the error was made with, where a program
  gave it one (to `new`, or in a `throw`).
* What a literal or a method puts into an array, a record, a pickle, or a
  message which it makes, which is held as it is: `[x]` holds `x` itself, and
  `a.append(x)` holds `a`'s elements and `x`.
* The result of a method or an operator whose entry in the reference says that
  it is the value itself, or one of its arguments, as a slice of a whole array
  is, and `x as Array` of an array `x`.

Otherwise, an array, a record, a pickle, or a message which a literal, a
method of a type of the data model or of the intrinsics object, or a data
format's reader makes is a new value, not the same as any other, but for these,
of which it is not promised whether they are the same value or not:

* What one literal gives each time it is evaluated, and likewise one message
  whose arguments are all literals.
* The keyword arguments of messages which have none.
* The records which `intrinsics.record()` makes of no arguments.
* A value which crosses into another vat, and what it is there.

A comparison of such values past the limit may be an error or not. Of the
other types, whose values a comparison never looks into, nothing is promised
but what the first list states: which values are the same matters there only
to `.map()`, whose result is the value itself where each result is the element
it was called with (see [the visiting
methods](./shared-methods.md#the-visiting-methods)).
