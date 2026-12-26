Comparing values
================

Two values can be compared for equality, and for which of the two is before the
other. This page specifies the result of each comparison, for every type of
value, and which operator and which method gives it. How the operators are
written, and how they are combined with others, is on the page on
[operators](./operators.md#comparison-operators).

## The two ways to compare

* **The inter-type comparisons** compare any two values, of the same type or
  not, and a difference in type is never an error. They compare by
  [equality](#equality) and by [the order](#order) of all values. Their
  operators are written between two colons.
* **The intra-type comparisons** compare two values of the same type, and are an
  error for two of different types. For two values of one type they are the
  inter-type comparisons, except in two cases: `float`s are compared as IEEE 754
  compares them, and `quant`s must be of one unit, and are compared as their
  values are. [The intra-type comparisons](#the-intra-type-comparisons), below,
  has the rules.

Each question has an operator of each kind, and each operator gets its result by
calling one method of its first operand (see [what an operator
does](#what-an-operator-does)):

| Question | Inter-type | Its method | Intra-type | Its method |
|----------|------------|------------|------------|------------|
| Are `a` and `b` equal? | `a :==: b` | `op :==:` | `a == b` | `op ==` |
| Are they not equal? | `a :!=: b` | `op :==:` | `a != b` | `op ==` |
| Is `a` before `b`? | `a :<: b` | `op :<=>:` | `a < b` | `op <=>` |
| Is `a` before `b`, or equal to it? | `a :<=: b` | `op :<=>:` | `a <= b` | `op <=>` |
| Is `a` after `b`? | `a :>: b` | `op :<=>:` | `a > b` | `op <=>` |
| Is `a` after `b`, or equal to it? | `a :>=: b` | `op :<=>:` | `a >= b` | `op <=>` |
| How do the two stand? | `a :<=>: b` | `op :<=>:` | `a <=> b` | `op <=>` |

The last two, `:<=>:` and `<=>`, are the **trinary compare** and the
**quaternary compare**, named for how many results each can have (see [what an
operator does](#what-an-operator-does)).

The two kinds differ only at the top, in how the two values themselves are
compared. **The parts of a value are compared by the inter-type comparisons,
whichever kind is asked:** an array's elements, a record's values, a pickle's
payload, and a message's arguments. So `nan` is not equal to itself by `==`, and
`[nan]` is, and two arrays with elements of different types are not an error.
The one part of which this is not so is the value of a `quant` which is itself
one of the two values compared (see [the intra-type
comparisons](#the-intra-type-comparisons)).

```console
$ flan
> 1 :==: 1.0
false
> 1 == 1.0
(entry #2):1:1-8: Cannot compare a value of class `Int` with one of class `Float`.
> nan :==: nan
true
> nan == nan
false
> [nan] == [nan]
true
> [1] == [1.0]
false
```

## Equality

Two values are **equal** when they are of the same type and have the same
content. So an `int` is never equal to a `float`, nor a string to a symbol. What
"the same content" means for each type:

* [`array`](../../src/flan-system/skeletons/core/base/Array.flan) -- The same
  length, and at each index either both have a hole, or both have an element and
  the two elements are equal. A hole is equal to no element, `undefined` and
  `null` included.
* [`blob`](../../src/flan-system/skeletons/core/base/Blob.flan) -- The same
  bytes, in the same order.
* [`boolean`](../../src/flan-system/skeletons/core/base/Boolean.flan) -- The
  same truth value.
* [`char`](../../src/flan-system/skeletons/core/base/Char.flan) -- The same code
  point. A `char` is not equal to the `string` of just that code point, nor to
  the `int` which is its number.
* [`float`](../../src/flan-system/skeletons/core/base/Float.flan) -- The same
  number, where `nan` is equal to `nan`, and `-0.0` is not equal to `0.0`. (IEEE
  754's own comparison is the opposite in both cases.) Two floats are equal
  exactly when FVAL1 writes them the same.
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

The parts of a value (an array's elements, a record's values, a pickle's tag and
payload, a message's name and arguments, a `quant`'s unit and value, a `hash`'s
tag and payload) are compared by this same definition, each with the part at its
position in the other value. So where two values have parts of different types
at a position, the two are not equal.

An [identity-bearing object](./values.md#identity-bearing-objects), an
[`iota`](../../src/flan-system/skeletons/core/base/Iota.flan) or an
[`object`](../../src/flan-system/skeletons/core/base/Object.flan), is equal only
to itself. An object is not equal to its own `iota`, which is of another type.

```console
$ flan
> { a: [1, 2.0], b: nan } :==: { b: nan, a: [1, 2.0] }
true
> { a: [1, 2.0] } :==: { a: [1, 2] }
false
> [hole] :==: [undefined]
false
> -0.0 :==: 0.0
false
> const mine = intrinsics.iota()
> mine :==: mine
true
> mine :==: intrinsics.iota()
false
> stdout :==: stdout.iota
false
```

## Order

All values are in one **order**: of any two values, either they are
[equal](#equality), or one is **before** the other, which is then **after** it.
The order is total: if one value is before a second and that is before a third,
the first is before the third; and two values are equal exactly when neither is
before the other.

A comparison which says where one value stands against another returns one of
three symbols, `@"<"` (before), `@"=="` (equal), or `@">"` (after):

```ts
type Ordering = @"<" | @"==" | @">"
```

Two values of different types are in the order of the names of their
[classes](../../src/flan-system/skeletons/core/base/Class.flan), whatever the
values: `Array`, `Blob`, `Boolean`, `Char`, `Float`, `Hash`, `Int`, `Iota`,
`Message`, `Null`, `Pickle`, `Quant`, `Record`, `String`, `Symbol`, `Undefined`;
and every [object](../../src/flan-system/skeletons/core/base/Object.flan) is
after all of them. So every `float` is before every `int`, every string before
every symbol, and every object after `undefined`.

Two values of one type are in the order which the type defines:

* [`array`](../../src/flan-system/skeletons/core/base/Array.flan) -- By the
  first index at which the two differ: a hole is before any element, and two
  elements are in their own order. An array which is the beginning of another is
  before it.
* [`blob`](../../src/flan-system/skeletons/core/base/Blob.flan) -- By the
  first byte at which the two differ, the lesser byte first. A `blob` which is
  the beginning of another is before it.
* [`boolean`](../../src/flan-system/skeletons/core/base/Boolean.flan) --
  `false` is before `true`.
* [`char`](../../src/flan-system/skeletons/core/base/Char.flan) -- By the number
  of the code point.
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

The parts of a value are ordered by this same definition, each with the part at
its position in the other value: two of different types are in the order of
their types, as above.

```console
$ flan
> 2.0 :<=>: 1
@"<"
> null :<=>: undefined
@"<"
> -0.0 :<=>: 0.0
@"<"
> +infinity :<=>: nan
@"<"
> [1] :<: [1, 0]
true
> [hole, 5] :<: [0, 5]
true
> [1, "a"] :<: [1, 2]
false
> { a: 9 } :<: { b: 0 }
true
> { a: 1 } :<: { a: 1, b: 0 }
true
> #quant(m: 2.0) :<: #quant(m: 1)
true
```

[Identity-bearing objects](./values.md#identity-bearing-objects) are ordered by
identity. Two [`iota`](../../src/flan-system/skeletons/core/base/Iota.flan)s are
in the order of their [sequence
numbers](../../src/flan-system/skeletons/core/base/Iota.flan#sequence-numbers),
so that of two which a program makes, the one made first is before the other,
and those of the built-in objects are before both. Two
[objects](../../src/flan-system/skeletons/core/base/Object.flan) are ordered by
the first of these in which they differ:

* The names of their classes, as strings are ordered. So a function which a
  program makes is before `stdout`, of the class `OutputStream`, though `stdout`
  is made first.
* The sequence numbers of their classes. A class's name is not unique: two
  classes of one name may be made in different scopes, or by one class statement
  evaluated twice.
* Their own sequence numbers, which are their `iota`s'.

```console
$ flan
> const one = intrinsics.iota()
> const two = intrinsics.iota()
> one :<: two
true
> const f = fn () => 1
> f :<: stdout
true
> stdout.iota :<: f.iota
true
```

## The intra-type comparisons

An intra-type comparison first checks that the two values are of one type, and,
if they are `quant`s, of one unit. It is an error if they are not.

After the check, the two values and all of their parts are compared by
[equality](#equality) and [the order](#order), except for two types:

* [`float`](../../src/flan-system/skeletons/core/base/Float.flan) -- As IEEE 754
  compares them: by number, where `-0.0` is equal to `0.0`, and `nan` is
  **unordered** with every `float`, itself included: neither before it, nor
  equal to it, nor after it.
* [`quant`](../../src/flan-system/skeletons/core/base/Quant.flan) -- By their
  values, with the intra-type comparisons. So two with `float` values are
  compared as those `float`s are, and it is an error if one has an `int` value
  and the other a `float` value.

So two arrays of different lengths, two records of different keys, and two
pickles of different tags are compared, and are not an error. Two
[objects](../../src/flan-system/skeletons/core/base/Object.flan) are of one type
whatever their classes, and are compared too. And a `float` or a `quant` which
is a part of an array, a record, a pickle, or a message is compared by equality
and the order, and not as above.

The only unordered pairs are those of two `float`s, and of two `quant`s of one
unit whose values are both `float`s, where at least one of the two `float`s is
`nan`. All four of `<`, `<=`, `>`, and `>=` are `false` for one, so for `float`s
"not before" does not mean "equal or after".

```console
$ flan
> -0.0 == 0.0
true
> nan < 1.0
false
> nan >= 1.0
false
> #quant(m: nan) == #quant(m: nan)
false
> #quant(m: nan) <=> #quant(m: 1)
(entry #5):1:1-31: Cannot compare a value of class `Float` with one of class `Int`.
> [-0.0] == [0.0]
false
> [-0.0] < [0.0]
true
> [#quant(m: nan)] == [#quant(m: nan)]
true
> [1, 2] == [1, 2, 3]
false
> #T@1(9) < #U@1(0)
true
> stdin < stdout
true
```

## What an operator does

Each operator calls the method of the [intrinsics
object](../../src/flan-system/skeletons/core/base/Intrinsics.flan) which is
named `infix ` and then the operator: `a :==: b` is
`intrinsics."infix :==:"(a, b)`, as
[desugaring](./desugaring.md#binary-operators-and-the-intrinsics-object) states,
whatever a program binds the name `intrinsics` to. That method calls one of the
first value's own, the one in the [table above](#the-two-ways-to-compare), with
the second value, and makes its result from what that returns:

| Operator | Its result |
|----------|------------|
| `:==:`, `==` | What the method returns, a `boolean`. |
| `:!=:`, `!=` | The opposite of what the method returns. |
| `:<=>:` | What the method returns: `@"<"`, `@"=="`, or `@">"`. |
| `<=>` | What the method returns: one of the same three, or `void` if the two are unordered. |
| `:<:`, `<` | Whether the method returns `@"<"`. |
| `:<=:`, `<=` | Whether it returns `@"<"` or `@"=="`. |
| `:>:`, `>` | Whether it returns `@">"`. |
| `:>=:`, `>=` | Whether it returns `@">"` or `@"=="`. |

An inter-type operator looks at the types of the two values first. If they
differ, it calls no method: the two values are not [equal](#equality), and are
in [the order](#order) of their types.

An intra-type operator has no such step. If the two values cannot be compared,
the method throws the error.

So for an unordered pair, `<=>` [produces
`void`](./evaluation.md#producing-void), and a default for one is written
`(a <=> b) ?? @unordered`, with the parentheses.

```console
$ flan
> 1 <=> 2
@"<"
> 2 :<=>: 2
@"=="
> (nan <=> 1.0) ?? @unordered
@unordered
> 1 :<=: 2
true
> nan != nan
true
```

### The methods

Every value has the four methods,
[`op :==:`](../../src/flan-system/skeletons/core/base/Any.flan#data-model-equality-operators-x--y-and-x--y),
[`op :<=>:`](../../src/flan-system/skeletons/core/base/Any.flan#trinary-compare-operators-x--y-x--y-and-the-like),
[`op ==`](../../src/flan-system/skeletons/core/base/Any.flan#intra-type-equality-operators-x--y-and-x--y),
and
[`op <=>`](../../src/flan-system/skeletons/core/base/Any.flan#quaternary-compare-operators-x--y-x--y-and-the-like),
and no class which a program defines can define one of its own. There is no
method for any other of the operators.

A program may call one itself. Given a value of another type, `op :==:` returns
`false`, and the other three are an error. So a call differs from the operator
of the same name only for `op :<=>:`, since it is the operator, and not the
method, which orders two values of different types.

```console
$ flan
> "a"."op :==:"(1)
false
> "a" :<=>: 1
@">"
> "a"."op :<=>:"(1)
(entry #3):1:1-17: Cannot compare a value of class `String` with one of class `Int`.
> (1)."op !="(2)
(entry #4):1:1-14: Cannot call `."op !="()` on a value of class `Int`.
```

## Errors

A comparison is a [runtime error](./errors.md#runtime-error-catalog) in these
cases:

* Two values of different types, by an intra-type operator or by the method
  `op ==`, `op <=>`, or `op :<=>:`: ``Cannot compare a value of class `<class>`
  with one of class `<class>`.`` The first value's class is named first. Two
  `quant`s of one unit, one of whose values is an `int` and the other's a
  `float`, are this error too, for those values, by an intra-type comparison.
* Two `quant`s of different units, by an intra-type operator or its method:
  ``Cannot compare quants of different units: `<unit>`, `<unit>`.``
* An operand which [produces `void`](./evaluation.md#producing-void), by any
  operator: ``Cannot use an expression which produces `void` as a method
  argument.``
* Two values nested more than 512 levels, by any operator or method, where the
  comparison gets that far down: `Cannot compare the values: nesting too deep:
  more than 512 levels.` See [comparisons past the
  limit](#comparisons-past-the-limit).

```console
$ flan
> "abc" != @abc
(entry #1):1:1-13: Cannot compare a value of class `String` with one of class `Symbol`.
> #quant(m: 1.0) == #quant(s: 1.0)
(entry #2):1:1-32: Cannot compare quants of different units: `m`, `s`.
> #quant(m: 1) == #quant(m: 1.0)
(entry #3):1:1-30: Cannot compare a value of class `Int` with one of class `Float`.
> 1 :!=: intrinsics.iota().name
(entry #4):1:8-29: Cannot use an expression which produces `void` as a method argument.
```

## Comparisons past the limit

The [limit on nesting](../limits.md#nesting-depth) for a comparison is 512
levels. Each array, record, pickle, and message is a level, an empty one too,
and the outermost is the first; a message's positional arguments and its keyword
arguments, an array and a record, are each at the level after the message's own.
A comparison of values nested deeper goes only as deep as it must. It takes the
two values' parts in a fixed order, a pair at a time, compares each pair before
it takes the next, and stops as soon as the answer is settled; it is an error
only where it must look into a pair at the level past the limit. So whether such
a comparison is an error depends on that order, and on which parts are the [same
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

* **Arrays.** The lengths, and then the sizes, which are the numbers of
  elements, holes not counted. Then each element of the first array, in order of
  index, its holes passed over: where the second array has a hole at that index,
  the two differ, and otherwise its element there is compared with the first's.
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
and for two `quant`s of different units, before they compare anything. Past
that, for two arrays, records, pickles, or messages, `==`, `!=`, and the method
`op ==` do just what `:==:` does, and the others just what `:<=>:` does, each
part included.

The methods which compare values by equality compare one pair after another, and
stop as soon as the result is known. They compare each pair as `:==:` does, with
the receiver's own element, or its value at a key, as the left operand:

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
in a different place if its two operands are swapped. Here `x` and `y` are
equal, and each is nested 512 levels, so that inside another array, comparing
them reaches the level past the limit:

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
(entry #7):1:1-30: Cannot compare the values: nesting too deep: more than 512 levels.
Note: Checkpoint restored from before this entry.
```

### The same value

Values have no identity in the data model, and nothing else a program does
tells two equal values apart. But when both of the values which a comparison is
given are the **same value**, it takes them as equal without looking into them.
So whether some comparisons past the limit are errors depends on which values
are the same value. Two are the same value if one is the other passed on, and
not made again:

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

Otherwise, an array, a record, a pickle, or a message is a new value, not the
same as any other, if it is made by a literal, by a method of a type of the data
model or of the intrinsics object, or by a data format's reader. These are the
exceptions, and it is not promised whether they are the same value or not:

* What one literal gives each time it is evaluated, and likewise one message
  whose arguments are all literals.
* The keyword arguments of messages which have none.
* The records which `intrinsics.record()` makes of no arguments.
* A value which crosses into another vat, and what it is there.

A comparison of such values past the limit may be an error or not. A comparison
never looks into a value of any other type, so for those types, nothing is
promised but what the first list states. Which of their values are the same
matters only to `.map()`, whose result is the value itself where each result is
the element it was called with (see [the visiting
methods](./shared-methods.md#the-visiting-methods)).

## References

* [IEEE 754-2019](https://standards.ieee.org/ieee/754/6210/), IEEE Standard for
  Floating-Point Arithmetic: how the intra-type comparisons compare `float`s,
  under which a pair may be unordered.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project's
  data model, whose equality this one agrees with (see [the references for
  values](./values.md#references)).
