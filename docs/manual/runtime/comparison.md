Runtime library: comparisons
============================

The comparisons say whether two values are equal, and how two values are
ordered. Each is a method of the [intrinsics object](./intrinsics.md), and
each is what a [comparison operator](../flan/README.md#comparison-operators)
of Flan calls: the method of each is named `infix ` and then its operator,
so `<a> :==: <b>` is `intrinsics."infix :==:"(<a>, <b>)` (with the
intrinsics object itself, whatever a program binds the name `intrinsics`
to). There are two sets of them, for the two ways of comparing values which
the [data model](../data-model/README.md#equality) defines:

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
  of the data model: they compare two values of one
  [shape](../data-model/README.md#shape), like with like, and two values of
  different shapes are an error to compare. Two values of different types
  are of different shapes, and so are two arrays of different lengths, two
  records of different keys, two instances of different tags, two `quant`s
  of different units, two objects of different classes, and two values with
  such a pair among their parts. `float`s are compared as IEEE 754 compares
  them, so `nan` is equal to nothing, itself included, and is neither
  before nor after anything, and `-0.` is equal to `0.`.

```
$ fvi --no-read --write-format=compact '[nan :==: nan, nan == nan]; [-0. :==: 0., -0. == 0.]; [1. :==: 1.0, 1. == 1.0]'
[true,false]
[false,true]
[true,true]

$ fvi --no-read --write-format=compact '1 :==: 1.; 1 == 1.'
false
program:1:12-18: Cannot compare values of different types: `int`, `float`.
```

## The inter-type equality comparisons

* `<a> :==: <b>`, which is `intrinsics."infix :==:"(<a>, <b>)` -- `true`
  if the two values are equal, and `false` if not.
* `<a> :!=: <b>`, which is `intrinsics."infix :!=:"(<a>, <b>)` -- `false`
  if the two values are equal, and `true` if not. It is the opposite of
  `:==:` for every pair.

```
$ fvi --no-read --write-format=compact '[1, "a"] :==: [1, "a"]; 1 :==: 2; 1 :!=: 2'
true
false
true

$ fvi --no-read --write-format=compact 'intrinsics."infix :==:"([1, "a"], [1, "a"]); intrinsics."infix :!=:"(1, 2)'
true
true
```

### What the inter-type equality comparisons do

Each method takes two arguments, each of which must be a value: a call
with any other number of arguments is a
[runtime error](../flan/errors.md#runtime-error-catalog), and so is an
argument which [produces `void`](../flan/README.md#producing-void). The result
is a [`boolean`](../data-model/boolean.md).

`:==:` looks first at the types of the two values:

* If the types differ, the values are not equal, and that is the answer. So
  an `int` is never equal to a `float` (`1` is not equal to `1.`), a string
  is never equal to a symbol, and an [object](./object.md) is never equal to
  its own `iota`.
* If the types are the same, the answer is what the method `op :==:` of the
  first value yields when given the second.

`:!=:` does the same and yields the opposite answer. No value has a method
`op :!=:`.

```
$ fvi --no-read --write-format=compact '1 :==: 1.; "abc" :==: @abc; null :==: undefined; iota :==: iota.iota'
false
false
false
false
```

The values inside an array, a record, or an instance are compared the same
way: two of different types are not equal, so the values that contain them
are not equal, and that is not an error; two of one type are compared by the
method `op :==:` of the first.

```
$ fvi --no-read --write-format=compact '{ a: [1, 2.] } :==: { a: [1, 2] }; { a: [1, 2.], b: nan } :==: { b: nan, a: [1, 2.0] }'
false
true
```

An [identity-bearing object](./README.md#identity-bearing-objects) is equal
only to itself:

```
$ fvi --no-read --write-format=compact 'const mine = iota()
mine :==: mine; mine :==: iota(); stdout :==: stdout; stdout :==: stderr'
true
false
true
false
```

### The method `op :==:`

Every type has the method `op :==:`, one of the
[universal methods](../data-model/README.md#universal-methods). It takes one
argument, and yields whether the receiver and the argument are
[equal](../data-model/README.md#equality), a `boolean`. An argument of
another type is not equal to the receiver, so the answer for it is `false`.

```
$ fvi --no-read --write-format=compact '[1, 2]."op :==:"([1, 2]); "a"."op :==:"("b"); "a"."op :==:"(1)'
true
false
false
```

## The inter-type ordering comparisons

Each says how its two operands stand in the
[order](../data-model/README.md#order) of all values:

* `<a> :<=>: <b>`, which is `intrinsics."infix :<=>:"(<a>, <b>)` -- The
  **trinary compare**: the symbol `@"<"` if `<a>` is before `<b>`, `@"=="`
  if the two are equal, and `@">"` if `<a>` is after `<b>`.
* `<a> :<: <b>`, which is `intrinsics."infix :<:"(<a>, <b>)` -- `true` if
  `<a>` is before `<b>`, and `false` if not.
* `<a> :<=: <b>`, which is `intrinsics."infix :<=:"(<a>, <b>)` -- `true` if
  `<a>` is before `<b>` or equal to it, and `false` if not.
* `<a> :>: <b>`, which is `intrinsics."infix :>:"(<a>, <b>)` -- `true` if
  `<a>` is after `<b>`, and `false` if not.
* `<a> :>=: <b>`, which is `intrinsics."infix :>=:"(<a>, <b>)` -- `true` if
  `<a>` is after `<b>` or equal to it, and `false` if not.

```
$ fvi --no-read --write-format=compact '1 :<=>: 2; 2 :<=>: 2; 3 :<=>: 2'
@"<"
@"=="
@">"

$ fvi --no-read --write-format=compact '[1 :<: 2, 1 :<=: 2, 1 :>: 2, 1 :>=: 2]; [2 :<: 2, 2 :<=: 2, 2 :>: 2, 2 :>=: 2]'
[true,true,false,false]
[false,true,false,true]
```

The order is total, so the trinary compare has an answer for every two
values, and the answer is `@"=="` exactly when `:==:` says the two are
equal. `nan` is equal to itself and after every other `float`, and `-0.` is
before `0.`:

```
$ fvi --no-read --write-format=compact '[-0. :<=>: 0., 0. :<=>: -0., +infinity :<=>: nan, nan :<=>: nan]'
[@"<",@">",@"<",@"=="]
```

### What the inter-type ordering comparisons do

Each method takes two arguments, each of which must be a value, as the
equality methods do. The result of `:<=>:` is a
[`symbol`](../data-model/symbol.md), and that of each of the others is a
[`boolean`](../data-model/boolean.md). Each looks first at the types of the
two values:

* If the types differ, the two values are in the order of the names of
  their types, and that decides the answer. The names in order: `array`,
  `blob`, `boolean`, `float`, `hash`, `instance`, `int`, `iota`, `null`,
  `object`, `quant`, `record`, `string`, `symbol`, `undefined`. So every
  `float` is before every `int`, whatever the two numbers.
* If the types are the same, the answer is from what the method `op :<=>:`
  of the first value yields when given the second: `:<=>:` yields that
  itself, `:<:` yields `true` for `@"<"`, `:<=:` for `@"<"` and `@"=="`,
  `:>:` for `@">"`, and `:>=:` for `@">"` and `@"=="`.

```
$ fvi --no-read --write-format=compact '[2. :<=>: 1, 1 :<=>: 2., [9] :<=>: "a", "z" :<=>: @a, null :<=>: undefined]
[2. :<: 1, 1 :<: 2., [9] :<: "a", "z" :<: @a, null :<: undefined]'
[@"<",@">",@"<",@"<",@"<"]
[true,false,true,true,true]
```

The [data model](../data-model/README.md#order) states the order within
each type. The values inside an array, a record, an instance, a `quant`, or
a `hash` are ordered the same way as any two values: two of different types
are in the order of their types' names, which is not an error, and two of
one type are ordered by the method `op :<=>:` of the first.

```
$ fvi --no-read --write-format=compact '[[1, 2] :<: [1, 3], [1] :<: [1, 0], [void, 5] :<: [0, 5], [1, "a"] :<: [1, 2]]
[{ a: 1 } :<: { a: 2 }, { a: 9 } :<: { b: 0 }, { a: 1 } :<: { a: 1, b: 0 }]
["abc" :<: "abd", "ab" :<: "abc", #quant[m: 2.] :<: #quant[m: 1]]'
[true,true,true,false]
[true,true,true]
[true,true,true]
```

An [identity-bearing object](./README.md#identity-bearing-objects) is
ordered by sequence number, an object by that of its `iota`. Those made by a
program count up from `0`, and the built-in ones have negative numbers:

```
$ fvi --no-read --write-format=compact 'const one = iota(); const two = iota()
[one :<: two, two :<: one, iota.iota :<: one]'
[true,false,true]
```

### The method `op :<=>:`

Every type has the method `op :<=>:`, the trinary compare, one of the
[universal methods](../data-model/README.md#universal-methods). It takes one
argument, which must be of the receiver's type, and yields how the receiver
and the argument stand in the [order](../data-model/README.md#order), as a
symbol: `@"<"` if the receiver is before the argument, `@"=="` if the two
are equal, and `@">"` if the receiver is after it. It yields `@"=="` exactly
when the receiver's method `op :==:` yields `true` for the same argument.

An argument of another type is a
[runtime error](../flan/errors.md#runtime-error-catalog): ordering values of
two types is what the comparisons do, and the method does not do it over.

```
$ fvi --no-read --write-format=compact '(1)."op :<=>:"(2); "b"."op :<=>:"("a"); nan."op :<=>:"(nan); [1]."op :<=>:"([1, 0])'
@"<"
@">"
@"=="
@"<"

$ fvi --no-read '(1)."op :<=>:"(2.)'
program:1:1-18: Cannot compare values of different types: `int`, `float`.
```

Of the comparisons, values have only the methods `op :==:` and `op :<=>:`,
and `op ==` and `op <=>`: the others are the intrinsics object's alone.

```
$ fvi --no-read '(1)."op :<:"(2)'
program:1:1-15: Cannot call `."op :<:"()` on a value of type `int`.
```

## The intra-type comparisons

* `<a> == <b>`, which is `intrinsics."infix =="(<a>, <b>)` -- `true` if the
  two values, which must be of one shape, are
  [equal by the intra-type comparison](../data-model/README.md#equality-within-a-shape),
  and `false` if not.
* `<a> != <b>`, which is `intrinsics."infix !="(<a>, <b>)` -- The opposite
  of `==` for two values of one shape, and the error `==` is for two of
  different shapes.

The other five say how two values of one shape stand in the
[intra-type order](../data-model/README.md#order-within-a-shape), in which
two values are equal, or one is before the other, or the two are unordered:

* `<a> <=> <b>`, which is `intrinsics."infix <=>"(<a>, <b>)` -- **The
  quaternary compare**: the symbol `@"<"` if `<a>` is before `<b>`, `@"=="`
  if the two are equal, and `@">"` if `<a>` is after `<b>`; and
  [`void`](../flan/README.md#the-void-wrangler) if the two are unordered.
* `<a> < <b>`, which is `intrinsics."infix <"(<a>, <b>)` -- `true` if `<a>`
  is before `<b>`, and `false` if not.
* `<a> <= <b>`, which is `intrinsics."infix <="(<a>, <b>)` -- `true` if
  `<a>` is before `<b>` or the two are equal, and `false` if not.
* `<a> > <b>`, which is `intrinsics."infix >"(<a>, <b>)` -- `true` if `<a>`
  is after `<b>`, and `false` if not.
* `<a> >= <b>`, which is `intrinsics."infix >="(<a>, <b>)` -- `true` if
  `<a>` is after `<b>` or the two are equal, and `false` if not.

The trinary compare `:<=>:` has three answers because the order of all
values is total: of any two values, one is before the other or they are
equal. The quaternary compare has a fourth, because the intra-type order is
partial: a `nan` is neither before, nor equal to, nor after any `float`. So
all four of `<`, `<=`, `>`, and `>=` are `false` for an unordered pair, and
"not before" does not mean "equal or after."

```
$ fvi --no-read --write-format=compact '"a" == "a"; 1 == 2; 1 != 2; [1, 2] == [1, 2]'
true
false
true
true

$ fvi --no-read --write-format=compact '[1 < 2, 1 >= 2, 1 <=> 2, 2 <=> 2, 3 <=> 2]
[nan < 1., nan >= 1., (nan <=> 1.) ?? @unordered]'
[true,false,@"<",@"==",@">"]
[false,false,@unordered]
```

An operator and a `??` together need parentheses, so the quaternary compare
operator with a default for an unordered pair is written
`(<a> <=> <b>) ?? <default>`.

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
values of different types: `<type>`, `<type>`.``, which names the type of
the first value and then that of the second. So an `int` cannot be compared
with a `float`, a string with a symbol, or an [object](./object.md) with
its own `iota`.

```
$ fvi --no-read '"abc" != @abc'
program:1:1-13: Cannot compare values of different types: `string`, `symbol`.

$ fvi --no-read '1 < 1.'
program:1:1-6: Cannot compare values of different types: `int`, `float`.
```

Two values of one type, type by type:

* [`null`](../data-model/null.md), [`undefined`](../data-model/undefined.md),
  [`boolean`](../data-model/boolean.md), [`int`](../data-model/int.md),
  [`string`](../data-model/string.md), [`symbol`](../data-model/symbol.md),
  [`blob`](../data-model/blob.md), [`hash`](../data-model/hash.md), and
  [`iota`](./iota.md) -- As the inter-type comparisons compare them. Any two
  values of one of these types are of one shape: two strings or two `blob`s
  of different lengths, and two hashes of different algorithm tags.
* [`float`](../data-model/float.md) -- As IEEE 754 compares them.
* [`quant`](../data-model/quant.md) -- The two must be of one unit, and are
  compared as their values are by these comparisons: so two with `float`
  values, as those `float`s are. Two of different units are a runtime
  error, ``Cannot compare quants of different units: `<unit>`, `<unit>`.``,
  and two of one unit whose values are an `int` and a `float` are the error
  of two types, for those values.
* [`array`](../data-model/array.md) -- The two must be of one length, and
  are compared index by index. A hole is equal to a hole, and is before any
  element. Two of different lengths are a runtime error: ``Cannot compare
  arrays of different lengths: <length>, <length>.``
* [`record`](../data-model/record.md) -- The two must have the same keys,
  and are compared value by value, in the order of the keys. Two of
  different keys are a runtime error, ``Cannot compare records of different
  keys: only one has `<key>`.``, which names the first key, in the order of
  keys, which only one of the two has.
* [`instance`](../data-model/instance.md) -- The two must be of one tag, and
  are compared as their payloads are. Two of different tags are a runtime
  error: ``Cannot compare instances of different tags: `<tag>`, `<tag>`.``
* [`object`](./object.md) -- The two must be of one
  [class](./object.md#the-value). An object is equal only to itself, and two
  are ordered as their `iota`s are. Two of different classes are a runtime
  error: ``Cannot compare objects of different classes: `<class>`,
  `<class>`.``

The parts of two values are compared by these same comparisons' rule, each
by the method of the part of the first value. So a difference of shape
between two parts is the error it would be for the parts alone, wherever
the parts are; and it is the error whatever else is so of the two values,
an earlier part which already differs included. The message of a
difference found among the parts begins with where in the two values the
parts are, ``At `<path>`: ``, the path being the steps from the values to
the parts, written as Flan writes them: `[<index>]` for an array element,
`[@<key>]` for a record property (the key quoted, `[@"<key>"]`, if it is
not an identifier), and `.payload` for an instance's payload. A difference
between the two values themselves has no such beginning.

```
$ fvi --no-read '[1, 2] == [1, 2, 3]'
program:1:1-19: Cannot compare arrays of different lengths: 2, 3.

$ fvi --no-read '{ a: 1, c: 2 } == { a: 1, b: 2, c: 3 }'
program:1:1-38: Cannot compare records of different keys: only one has `b`.

$ fvi --no-read '[1, "x"] == [2, 5]'
program:1:1-18: At `[1]`: Cannot compare values of different types: `string`, `int`.

$ fvi --no-read '[{ a: [1, 2] }] < [{ a: [1, @b] }]'
program:1:1-34: At `[0][@a][1]`: Cannot compare values of different types: `int`, `symbol`.

$ fvi --no-read '[#T@1{ b: 1 }] == [#T@1{ c: 1 }]'
program:1:1-32: At `[0].payload`: Cannot compare records of different keys: only one has `b`.

$ fvi --no-read '#quant[m: 1.] == #quant[s: 1.]'
program:1:1-30: Cannot compare quants of different units: `m`, `s`.

$ fvi --no-read 'stdout == iota'
program:1:1-14: Cannot compare objects of different classes: `OutputStream`, `Function`.
```

Two values of one shape are equal if every pair of their corresponding parts
is, and are ordered by the first pair which is not equal: so a `nan` makes
two values unordered only where it is in that pair.

```
$ fvi --no-read --write-format=compact '[[1, [2, 3]] == [1, [2, 3]], { a: 1, b: 2 } == { b: 2, a: 1 }, [void, 1] == [void, 1], [void, 1] == [0, 1]]
[[1, 2] < [1, 3], { a: 1, b: 9 } < { a: 2, b: 0 }, [void, 2] < [0, 1], #T@1(2) <=> #T@1(1)]
[[nan] == [nan], [1, nan] < [2, nan], [nan, 1] < [nan, 2], ([nan, 1] <=> [nan, 2]) ?? @unordered]'
[true,true,true,false]
[true,true,true,@">"]
[false,true,false,@unordered]
```

`float`s, and `quant`s whose values are `float`s, beside what the inter-type
comparisons say of them:

```
$ fvi --no-read --write-format=compact '[nan :==: nan, nan == nan, nan != nan]
[-0. :==: 0., -0. == 0.]
[#quant[m: nan] :==: #quant[m: nan], #quant[m: nan] == #quant[m: nan]]
[#quant[m: -0.] :==: #quant[m: 0.], #quant[m: -0.] == #quant[m: 0.]]'
[true,false,true]
[false,true]
[true,false]
[false,true]
```

Two [hashes](../data-model/hash.md) of different algorithm tags are of one
shape: they are unequal, and ordered by their tags.

```
$ fvi --no-read --write-format=compact 'const one = #0x[01].hash(@sha256); const two = #0x[01].hash(@flan)
[one == two, two < one]'
[false,true]
```

An [identity-bearing object](./README.md#identity-bearing-objects) is equal
only to itself, and is ordered by its sequence number:

```
$ fvi --no-read --write-format=compact 'const mine = iota()
mine == mine; mine == iota(); stdout == stdout; stdout == stderr; stderr < stdout'
true
false
true
false
true
```

### The methods `op ==` and `op <=>`

Every type has the methods `op ==` and `op <=>`, two of the
[universal methods](../data-model/README.md#universal-methods). Each takes
one argument, which must be of the receiver's shape. `op ==` yields a
`boolean`, whether the receiver and the argument are equal by the intra-type
comparison; and `op <=>`, the quaternary compare, yields `@"<"`, `@"=="`, or
`@">"`, or `void` if the two are unordered. `op <=>` yields `@"=="`
exactly when `op ==` yields `true`. An argument of another shape is the
runtime error the comparisons give.

```
$ fvi --no-read --write-format=compact '"a"."op =="("a"); "a"."op <=>"("b"); nan."op =="(nan); nan."op <=>"(nan) ?? @unordered'
true
@"<"
false
@unordered

$ fvi --no-read '"a"."op =="(1)'
program:1:1-14: Cannot compare values of different types: `string`, `int`.

$ fvi --no-read '[1]."op <=>"([2, 3])'
program:1:1-20: Cannot compare arrays of different lengths: 1, 2.
```

No value has a method `op !=`, `op <`, `op <=`, `op >`, or `op >=`: those
are the intrinsics object's alone.

```
$ fvi --no-read '(1)."op !="(2)'
program:1:1-14: Cannot call `."op !="()` on a value of type `int`.

$ fvi --no-read '(1)."op <"(2)'
program:1:1-13: Cannot call `."op <"()` on a value of type `int`.
```

## Errors

An operand which produces `void` is a runtime error, as is a direct call
of one of the methods with any number of arguments but two:

```
$ fvi --no-read '1 :!=: iota().name'
program:1:8-18: Cannot use an expression which produces `void` as a method argument.

$ fvi --no-read 'intrinsics."infix :==:"(1)'
program:1:1-26: Method `."infix :==:"()` takes 2 arguments; got 1.

$ fvi --no-read 'intrinsics."infix =="(1)'
program:1:1-24: Method `."infix =="()` takes 2 arguments; got 1.
```

Comparing values nested more than 512 levels (each array, record, and
instance a level) by any of the comparisons or methods is a runtime error,
when the comparison gets that far down: `Cannot compare the values: nesting
too deep: more than 512 levels.` An inter-type comparison which is settled
before that (by a difference above that level, say) is not an error; an
intra-type comparison goes through the whole of both values. This is one of
the implementation's [limits](../limits.md#nesting-depth).

## References

* [IEEE 754-2019](https://standards.ieee.org/ieee/754/6210/), IEEE Standard
  for Floating-Point Arithmetic: how the intra-type comparisons compare
  `float`s, under which a pair may be unordered.
