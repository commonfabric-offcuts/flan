Runtime library: comparisons
============================

The comparisons say whether two values are equal, and how two values are
ordered. Each is a method of the [intrinsics object](./intrinsics.md), and
each is what a [comparison operator](../flan/operators.md#comparison-operators)
of Flan calls: the method of each is named `infix ` and then its operator,
so <code><i>a</i> :==: <i>b</i></code> is <code>intrinsics."infix
:==:"(<i>a</i>, <i>b</i>)</code> (with the intrinsics object itself, whatever a
program binds the name `intrinsics` to). There are two sets of them, for the two
ways of comparing values which the [data
model](../data-model/README.md#equality) defines:

* **The inter-type comparisons** take any two values at all, of the same
  type or of different types, and every pair has an answer: no pair of
  values is an error to compare. `:==:` and `:!=:` say whether two values
  are [equal](../data-model/README.md#equality), and
  [the inter-type ordering comparisons](#the-inter-type-ordering-comparisons)
  `:<=>:`, `:<:`, `:<=:`, `:>:`, and `:>=:` say how two values stand in the
  [order](../data-model/README.md#order) of all values.
* **The intra-type comparisons**, `==`, `!=`, `<`, `<=`, `>`, `>=`, and
  `<=>`, are the
  [intra-type comparisons](../data-model/README.md#the-intra-type-comparisons)
  of the data model: they compare two values of one type, like with like,
  and two values of different types are an error to compare. Past that,
  they are the inter-type comparisons, parts and all, but for two types:
  `float`s are compared as IEEE 754 compares them, so `nan` is equal to
  nothing, itself included, and is neither before nor after anything, and
  `-0.0` is equal to `0.0`; and two `quant`s must be of one unit, and are
  compared as their values are.

```console
$ flan --eval '[[nan :==: nan, nan == nan], [-0.0 :==: 0.0, -0.0 == 0.0], [1.0 :==: 1.0, 1.0 == 1.0]]'
[
  [
    true,
    false
  ],
  [
    false,
    true
  ],
  [
    true,
    true
  ]
]

$ fvi --no-read --write-format=compact '1 :==: 1.0; 1 == 1.0'
false
program:1:13-20: Cannot compare a value of class `Int` with one of class `Float`.
```

## The inter-type equality comparisons

* `intrinsics."infix :==:"(a :: Any, b :: Any) :: Boolean` -- What
  <code><i>a</i> :==: <i>b</i></code> calls: `true` if the two values are equal,
  and `false` if not.
* `intrinsics."infix :!=:"(a :: Any, b :: Any) :: Boolean` -- What
  <code><i>a</i> :!=: <i>b</i></code> calls: `false` if the two values are
  equal, and `true` if not. It is the opposite of `:==:` for every pair.

```console
$ flan --eval '[[1, "a"] :==: [1, "a"], 1 :==: 2, 1 :!=: 2]'
[
  true,
  false,
  true
]

$ flan --eval '[intrinsics."infix :==:"([1, "a"], [1, "a"]), intrinsics."infix :!=:"(1, 2)]'
[
  true,
  true
]
```

### What the inter-type equality comparisons do

Each method takes two arguments, each of which must be a value: a call
with any other number of arguments is a
[runtime error](../flan/errors.md#runtime-error-catalog), and so is an
argument which [produces `void`](../flan/evaluation.md#producing-void). The
result
is a [`boolean`](../data-model/boolean.md).

`:==:` looks first at the types of the two values:

* If the types differ, the values are not equal, and that is the answer. So
  an `int` is never equal to a `float` (`1` is not equal to `1.0`), a string
  is never equal to a symbol, and an [object](./object.md) is never equal to
  its own `iota`.
* If the types are the same, the answer is what the method `op :==:` of the
  first value yields when given the second.

`:!=:` does the same and yields the opposite answer. No value has a method
`op :!=:`.

```console
$ flan --eval '[1 :==: 1.0, "abc" :==: @abc, null :==: undefined, stdout :==: stdout.iota]'
[
  false,
  false,
  false,
  false
]
```

The values inside an array, a record, a pickle, or a message are compared
the same way: two of different types are not equal, so the values that
contain them are not equal, and that is not an error; two of one type are
compared by the method `op :==:` of the first.

```console
$ flan --eval '[{ a: [1, 2.0] } :==: { a: [1, 2] }, { a: [1, 2.0], b: nan } :==: { b: nan, a: [1, 2.0] }]'
[
  false,
  true
]
```

An [identity-bearing object](./README.md#identity-bearing-objects) is equal
only to itself:

```console
$ flan --eval 'const mine = intrinsics.iota()
=> [
  mine :==: mine,
  mine :==: intrinsics.iota(),
  stdout :==: stdout,
  stdout :==: stderr
]'
[
  true,
  false,
  true,
  false
]
```

### The method `op :==:`

Every value has the method `op :==:`, one of the
[universal methods](../data-model/README.md#universal-methods). It takes one
argument, and yields whether the receiver and the argument are
[equal](../data-model/README.md#equality), a `boolean`. An argument of
another type is not equal to the receiver, so the answer for it is `false`.

```console
$ flan --eval '[[1, 2]."op :==:"([1, 2]), "a"."op :==:"("b"), "a"."op :==:"(1)]'
[
  true,
  false,
  false
]
```

## The inter-type ordering comparisons

Each says how its two operands stand in the
[order](../data-model/README.md#order) of all values:

* `intrinsics."infix :<=>:"(a :: Any, b :: Any) :: Ordering` -- What
  <code><i>a</i> :&lt;=>: <i>b</i></code> calls: the **trinary compare**: the
  symbol `@"<"` if _a_ is before _b_, `@"=="` if the two are equal, and `@">"`
  if _a_ is after _b_.
* `intrinsics."infix :<:"(a :: Any, b :: Any) :: Boolean` -- What <code><i>a</i>
  :&lt;: <i>b</i></code> calls: `true` if _a_ is before _b_, and `false` if not.
* `intrinsics."infix :<=:"(a :: Any, b :: Any) :: Boolean` -- What
  <code><i>a</i> :&lt;=: <i>b</i></code> calls: `true` if _a_ is before _b_ or
  equal to it, and `false` if not.
* `intrinsics."infix :>:"(a :: Any, b :: Any) :: Boolean` -- What <code><i>a</i>
  :>: <i>b</i></code> calls: `true` if _a_ is after _b_, and `false` if not.
* `intrinsics."infix :>=:"(a :: Any, b :: Any) :: Boolean` -- What
  <code><i>a</i> :>=: <i>b</i></code> calls: `true` if _a_ is after _b_ or equal
  to it, and `false` if not.

```console
$ flan --eval '[1 :<=>: 2, 2 :<=>: 2, 3 :<=>: 2]'
[
  @"<",
  @"==",
  @">"
]

$ flan --eval '[[1 :<: 2, 1 :<=: 2, 1 :>: 2, 1 :>=: 2], [2 :<: 2, 2 :<=: 2, 2 :>: 2, 2 :>=: 2]]'
[
  [
    true,
    true,
    false,
    false
  ],
  [
    false,
    true,
    false,
    true
  ]
]
```

The order is total, so the trinary compare has an answer for every two
values, and the answer is `@"=="` exactly when `:==:` says the two are
equal. `nan` is equal to itself and after every other `float`, and `-0.0` is
before `0.0`:

```console
$ flan --eval '[-0.0 :<=>: 0.0, 0.0 :<=>: -0.0, +infinity :<=>: nan, nan :<=>: nan]'
[
  @"<",
  @">",
  @"<",
  @"=="
]
```

### What the inter-type ordering comparisons do

Each method takes two arguments, each of which must be a value, as the
equality methods do. The result of `:<=>:` is a
[`symbol`](../data-model/symbol.md), and that of each of the others is a
[`boolean`](../data-model/boolean.md). Each looks first at the types of the
two values:

* If the types differ, the two values are in the
  [order](../data-model/README.md#order) of their types, and that decides
  the answer: by the names of their classes, with every object after all
  the rest. So every `float` is before every `int`, whatever the two
  numbers, and every object is after `undefined`.
* If the types are the same, the answer is from what the method `op :<=>:`
  of the first value yields when given the second: `:<=>:` yields that
  itself, `:<:` yields `true` for `@"<"`, `:<=:` for `@"<"` and `@"=="`,
  `:>:` for `@">"`, and `:>=:` for `@">"` and `@"=="`.

```console
$ flan --eval '[
  [2.0 :<=>: 1, 1 :<=>: 2.0, [9] :<=>: "a", "z" :<=>: @a, null :<=>: undefined],
  [2.0 :<: 1, 1 :<: 2.0, [9] :<: "a", "z" :<: @a, null :<: undefined]
]'
[
  [
    @"<",
    @">",
    @"<",
    @"<",
    @"<"
  ],
  [
    true,
    false,
    true,
    true,
    true
  ]
]
```

The [data model](../data-model/README.md#order) states the order within
each type. The values inside an array, a record, a pickle, a message, a
`quant`, or a `hash` are ordered the same way as any two values: two of different types
are in the order of their types, which is not an error, and two of one type
are ordered by the method `op :<=>:` of the first.

```console
$ flan --eval '[
  [[1, 2] :<: [1, 3], [1] :<: [1, 0], [hole, 5] :<: [0, 5], [1, "a"] :<: [1, 2]],
  [{ a: 1 } :<: { a: 2 }, { a: 9 } :<: { b: 0 }, { a: 1 } :<: { a: 1, b: 0 }],
  ["abc" :<: "abd", "ab" :<: "abc", #quant[m: 2.0] :<: #quant[m: 1]]
]'
[
  [
    true,
    true,
    true,
    false
  ],
  [
    true,
    true,
    true
  ],
  [
    true,
    true,
    true
  ]
]
```

An `iota` is ordered by its sequence number: those a program makes in the
order it makes them, and built-in objects' before them (see [sequence
numbers](./iota.md#sequence-numbers)). An object is
ordered by its class first (by the class's name, and then by the class's
sequence number), and then by its own sequence number (see [the
order](../data-model/README.md#order)), so a function a program makes is
before `stdout`, of the class `OutputStream`, though `stdout` is made
first:

```console
$ fvi --no-read --write-format=compact 'const one = intrinsics.iota()
const two = intrinsics.iota()
const f = fn () => 1
[one :<: two, two :<: one, stdout.iota :<: one, f :<: stdout, stdout.iota :<: f.iota]'
[true,false,true,true,true]
```

### The method `op :<=>:`

Every value has the method `op :<=>:`, the trinary compare, one of the
[universal methods](../data-model/README.md#universal-methods). It takes one
argument, which must be of the receiver's type, and yields how the receiver
and the argument stand in the [order](../data-model/README.md#order), as a
symbol: `@"<"` if the receiver is before the argument, `@"=="` if the two
are equal, and `@">"` if the receiver is after it. It yields `@"=="` exactly
when the receiver's method `op :==:` yields `true` for the same argument.

An argument of another type is a
[runtime error](../flan/errors.md#runtime-error-catalog): ordering values of
two types is what the comparisons do, and the method does not do it over.

```console
$ flan --eval '[(1)."op :<=>:"(2), "b"."op :<=>:"("a"), nan."op :<=>:"(nan), [1]."op :<=>:"([1, 0])]'
[
  @"<",
  @">",
  @"==",
  @"<"
]

$ flan --eval '(1)."op :<=>:"(2.0)'
program:1:1-19: Cannot compare a value of class `Int` with one of class `Float`.
```

Of the comparisons, values have only the methods `op :==:` and `op :<=>:`,
and `op ==` and `op <=>`: the others are the intrinsics object's alone.

```console
$ flan --eval '(1)."op :<:"(2)'
program:1:1-15: Cannot call `."op :<:"()` on a value of class `Int`.
```

## The intra-type comparisons

* `intrinsics."infix =="(a :: Any, b :: Any) :: Boolean` -- What
  <code><i>a</i> == <i>b</i></code> calls: `true` if the two values, which must
  be of one type, are [equal by the intra-type
  comparison](../data-model/README.md#the-intra-type-comparisons), and `false`
  if not.
* `intrinsics."infix !="(a :: Any, b :: Any) :: Boolean` -- What <code><i>a</i>
  != <i>b</i></code> calls: the opposite of `==` for two values which can be
  compared, and the error `==` is for two which cannot.

The other five say how two values of one type stand in the
[intra-type order](../data-model/README.md#the-intra-type-comparisons), in
which two values are equal, or one is before the other, or the two are
unordered:

* `intrinsics."infix <=>"(a :: Any, b :: Any) :: Ordering | void` -- What
  <code><i>a</i> &lt;=> <i>b</i></code> calls: **the quaternary compare**: the
  symbol `@"<"` if _a_ is before _b_, `@"=="` if the two are equal, and `@">"`
  if _a_ is after _b_; and [`void`](../flan/operators.md#the-void-wrangler) if
  the two are unordered.
* `intrinsics."infix <"(a :: Any, b :: Any) :: Boolean` -- What <code><i>a</i>
  &lt; <i>b</i></code> calls: `true` if _a_ is before _b_, and `false` if not.
* `intrinsics."infix <="(a :: Any, b :: Any) :: Boolean` -- What <code><i>a</i>
  &lt;= <i>b</i></code> calls: `true` if _a_ is before _b_ or the two are equal,
  and `false` if not.
* `intrinsics."infix >"(a :: Any, b :: Any) :: Boolean` -- What <code><i>a</i> >
  <i>b</i></code> calls: `true` if _a_ is after _b_, and `false` if not.
* `intrinsics."infix >="(a :: Any, b :: Any) :: Boolean` -- What <code><i>a</i>
  >= <i>b</i></code> calls: `true` if _a_ is after _b_ or the two are equal, and
  `false` if not.

The trinary compare `:<=>:` has three answers because the order of all
values is total: of any two values, one is before the other or they are
equal. The quaternary compare has a fourth, because the intra-type order is
partial: a `nan` is neither before, nor equal to, nor after any `float`,
and likewise a `quant` whose value is `nan` with any `quant` of its unit.
Those are the only unordered pairs. So all four of `<`, `<=`, `>`, and `>=`
are `false` for an unordered pair, and "not before" does not mean "equal or
after."

```console
$ flan --eval '["a" == "a", 1 == 2, 1 != 2, [1, 2] == [1, 2]]'
[
  true,
  false,
  true,
  true
]

$ flan --eval '[
  [1 < 2, 1 >= 2, 1 <=> 2, 2 <=> 2, 3 <=> 2],
  [nan < 1.0, nan >= 1.0, (nan <=> 1.0) ?? @unordered]
]'
[
  [
    true,
    false,
    @"<",
    @"==",
    @">"
  ],
  [
    false,
    false,
    @unordered
  ]
]
```

An operator and a `??` together need parentheses, so the quaternary compare
operator with a default for an unordered pair is written
<code>(<i>a</i> &lt;=> <i>b</i>) ?? <i>default</i></code>.

### What the intra-type comparisons do

Each method takes two arguments, each of which must be a value, as the
inter-type methods do. The answer of `==` is what the method `op ==` of the
first value yields when given the second, and the answer of `!=` is the
opposite of that. The answer of `<=>` is what the method `op <=>` of the
first value yields when given the second, and the other four answer from
that method too: `<` is `true` for `@"<"`; `<=` for `@"<"` or `@"=="`; `>`
for `@">"`; `>=` for `@">"` or `@"=="`; and each is `false` otherwise, `void`
included. An error from the method is the error of the comparison.

Two values of different types are a
[runtime error](../flan/errors.md#runtime-error-catalog): ``Cannot compare
a value of class `<class>` with one of class `<class>`.``, which names the
class of the first value and then that of the second. So an `int` cannot be compared
with a `float`, a string with a symbol, or an [object](./object.md) with
its own `iota`.

```console
$ flan --eval '"abc" != @abc'
program:1:1-13: Cannot compare a value of class `String` with one of class `Symbol`.

$ flan --eval '1 < 1.0'
program:1:1-7: Cannot compare a value of class `Int` with one of class `Float`.
```

Two values of one type, type by type:

* [`float`](../data-model/float.md) -- As IEEE 754 compares them.
* [`quant`](../data-model/quant.md) -- The two must be of one unit, and are
  compared as their values are by these comparisons: so two with `float`
  values, as those `float`s are. Two of different units are a runtime
  error, ``Cannot compare quants of different units: `<unit>`, `<unit>`.``,
  and two of one unit whose values are an `int` and a `float` are the error
  of two types, for those values.
* Every other type -- As the inter-type comparisons compare them, parts and
  all. So two arrays of different lengths, two records of different keys,
  and two pickles of different tags are compared, and are not equal;
  their parts are compared as `:==:` and `:<=>:` compare them, a `float`
  among them included; and two [objects](./object.md) are compared by
  identity, and ordered by class and sequence number, whatever their
  [classes](./object.md#the-value).

```console
$ flan --eval '[
  [[1, 2] == [1, 2, 3], [1, 2] == [], [] == [], [1, "x"] == [2, 5]],
  [[1] < [1, 0], { a: 9 } < { b: 0 }, #T@1(9) < #U@1(0), [1, "x"] < [2, 5]],
  [[nan] == [nan], [-0.0] == [0.0], [-0.0] < [0.0], ([nan, 1] <=> [nan, 2]) ?? @unordered]
]'
[
  [
    false,
    false,
    true,
    false
  ],
  [
    true,
    true,
    true,
    true
  ],
  [
    true,
    false,
    true,
    @"<"
  ]
]

$ flan --eval '[
  [[1, [2, 3]] == [1, [2, 3]], { a: 1, b: 2 } == { b: 2, a: 1 }, [hole, 1] == [hole, 1], [hole, 1] == [0, 1]],
  [[1, 2] < [1, 3], { a: 1, b: 9 } < { a: 2, b: 0 }, [hole, 2] < [0, 1], #T@1(2) <=> #T@1(1)]
]'
[
  [
    true,
    true,
    true,
    false
  ],
  [
    true,
    true,
    true,
    @">"
  ]
]

$ flan --eval '#quant[m: 1.0] == #quant[s: 1.0]'
program:1:1-32: Cannot compare quants of different units: `m`, `s`.

$ flan --eval '#quant[m: 1] == #quant[m: 1.0]'
program:1:1-30: Cannot compare a value of class `Int` with one of class `Float`.

$ flan --eval '[1] == { a: 1 }'
program:1:1-15: Cannot compare a value of class `Array` with one of class `Record`.
```

`float`s, and `quant`s whose values are `float`s, beside what the inter-type
comparisons say of them:

```console
$ flan --eval '[
  [nan :==: nan, nan == nan, nan != nan],
  [-0.0 :==: 0.0, -0.0 == 0.0],
  [#quant[m: nan] :==: #quant[m: nan], #quant[m: nan] == #quant[m: nan]],
  [#quant[m: -0.0] :==: #quant[m: 0.0], #quant[m: -0.0] == #quant[m: 0.0]]
]'
[
  [
    true,
    false,
    true
  ],
  [
    false,
    true
  ],
  [
    true,
    false
  ],
  [
    false,
    true
  ]
]
```

Two [hashes](../data-model/hash.md) of different algorithm tags are
unequal, and ordered by their tags.

```console
$ fvi --no-read --write-format=compact 'const one = #0x[01].hash(@sha256)
const two = #0x[01].hash(@flan)
[one == two, two < one]'
[false,true]
```

An [identity-bearing object](./README.md#identity-bearing-objects) is equal
only to itself, and is ordered as the inter-type comparisons order it,
whatever its class:

```console
$ flan --eval 'const mine = intrinsics.iota()
const f1 = fn () => 1
const f2 = fn () => 1
=> [
  mine == mine,
  mine == intrinsics.iota(),
  stdout == stdout,
  stdout == stderr,
  f1 < f2,
  stdin < stdout,
  stdout == stdin
]'
[
  true,
  false,
  true,
  false,
  true,
  true,
  false
]
```

### The methods `op ==` and `op <=>`

Every value has the methods `op ==` and `op <=>`, two of the
[universal methods](../data-model/README.md#universal-methods). Each takes
one argument, which must be of the receiver's type (and of its unit, for a
`quant`). `op ==` yields a
`boolean`, whether the receiver and the argument are equal by the intra-type
comparison; and `op <=>`, the quaternary compare, yields `@"<"`, `@"=="`, or
`@">"`, or `void` if the two are unordered. `op <=>` yields `@"=="`
exactly when `op ==` yields `true`. An argument of another type is the
runtime error the comparisons give.

```console
$ flan --eval '["a"."op =="("a"), "a"."op <=>"("b"), nan."op =="(nan), nan."op <=>"(nan) ?? @unordered]'
[
  true,
  @"<",
  false,
  @unordered
]

$ flan --eval '"a"."op =="(1)'
program:1:1-14: Cannot compare a value of class `String` with one of class `Int`.

$ flan --eval '[1]."op <=>"({ a: 1 })'
program:1:1-22: Cannot compare a value of class `Array` with one of class `Record`.
```

No value has a method `op !=`, `op <`, `op <=`, `op >`, or `op >=`: those
are the intrinsics object's alone.

```console
$ flan --eval '(1)."op !="(2)'
program:1:1-14: Cannot call `."op !="()` on a value of class `Int`.

$ flan --eval '(1)."op <"(2)'
program:1:1-13: Cannot call `."op <"()` on a value of class `Int`.
```

## Errors

An operand which produces `void` is a runtime error, as is a direct call
of one of the methods with any number of arguments but two:

```console
$ flan --eval '1 :!=: intrinsics.iota().name'
program:1:8-29: Cannot use an expression which produces `void` as a method argument.

$ flan --eval 'intrinsics."infix :==:"(1)'
program:1:1-26: Method `."infix :==:"()` takes 2 arguments; got 1.

$ flan --eval 'intrinsics."infix =="(1)'
program:1:1-24: Method `."infix =="()` takes 2 arguments; got 1.
```

Comparing values nested more than 512 levels (each array, record, pickle,
and message a level, and a message's arguments another) by any of the comparisons or methods is a runtime error,
when the comparison gets that far down: `Cannot compare the values: nesting
too deep: more than 512 levels.` A comparison which is settled before that
(by a difference above that level, say), or of a value with itself, is not
an error, intra-type or inter-type. This is one of the implementation's
[limits](../limits.md#nesting-depth).

## References

* [IEEE 754-2019](https://standards.ieee.org/ieee/754/6210/), IEEE Standard
  for Floating-Point Arithmetic: how the intra-type comparisons compare
  `float`s, under which a pair may be unordered.
