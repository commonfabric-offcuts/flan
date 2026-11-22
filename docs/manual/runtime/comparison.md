Runtime library: comparison functions
=====================================

The comparison functions say whether two values are equal, and how two
values are ordered. There are two sets of them, for the two ways of
comparing values which the [data model](../data-model/README.md#equality)
defines:

* **The inter-type functions** take any two values at all, of the same type
  or of different types, and every pair has an answer: no pair of values is
  an error to compare. `op :==:` and `op :!=:` say whether two values are
  [equal](../data-model/README.md#equality), and
  [the ordering functions](#the-ordering-functions) `op :<=>:`, `op :<:`,
  `op :<=:`, `op :>:`, and `op :>=:` say how two values stand in the
  [order](../data-model/README.md#order) of all values.
* **The intra-type functions**, `op ==`, `op !=`, `op <`, `op <=`, `op >`,
  `op >=`, and `op <=>`, are the
  [intra-type comparisons](../data-model/README.md#the-intra-type-comparisons):
  they compare two values of one
  [shape](../data-model/README.md#shape), like with like, and two values of
  different shapes are an error to compare. Two values of different types
  are of different shapes, and so are two arrays of different lengths, two
  records of different keys, two instances of different tags, two `quant`s
  of different units, two objects of different classes, and two values with
  such a pair among their parts. `float`s are compared as IEEE 754 compares
  them, so `nan` is equal to nothing, itself included, and is neither
  before nor after anything, and `-0.` is equal to `0.`.

```
$ fvi --no-read --write-format=compact 'const same = #ident("op :==:"); const eq = #ident("op ==")
[same(nan, nan), eq(nan, nan)]; [same(-0., 0.), eq(-0., 0.)]; [same(1., 1.0), eq(1., 1.0)]'
[true,false]
[false,true]
[true,true]

$ fvi --no-read --write-format=compact 'const same = #ident("op :==:"); const eq = #ident("op ==")
same(1, 1.); eq(1, 1.)'
false
fvi: In call `(1, 1.)`: Cannot compare values of different types: `int`, `float`.
```

## The inter-type equality functions

Both are [built-in functions](./README.md#the-standard-global-environment),
and each is what a
[comparison operator](../flan/README.md#comparison-operators) of Flan calls.
Each is bound under a name which is not an identifier, so a program which
refers to the function itself does so with
[`#ident("<name>")`](../flan/README.md#expressions):

* `<a> :==: <b>`, which is `#ident("op :==:")(<a>, <b>)` -- The function
  `op :==:`: `true` if the two values are equal, and `false` if not.
* `<a> :!=: <b>`, which is `#ident("op :!=:")(<a>, <b>)` -- The function
  `op :!=:`: `false` if the two values are equal, and `true` if not. It is
  the opposite of `op :==:` for every pair.

```
$ fvi --no-read --write-format=compact '[1, "a"] :==: [1, "a"]; 1 :==: 2; 1 :!=: 2'
true
false
true

$ fvi --no-read --write-format=compact '#ident("op :==:")([1, "a"], [1, "a"]); #ident("op :==:")(1, 2); #ident("op :!=:")(1, 2)'
true
false
true
```

A [`const` declaration](../flan/README.md#const-declarations) gives one a
name which is an identifier:

```
$ fvi --no-read --write-format=compact 'const eq = #ident("op :==:")
eq("a", "a"); eq(nan, nan); eq(-0., 0.)'
true
true
false
```

### What the inter-type equality functions do

Each function takes two arguments, each of which must be a value: a call
with any other number of arguments is a
[runtime error](../flan/errors.md#runtime-error-catalog), and so is an
argument which [produces no value](../flan/README.md#no-value). The result
is a [`boolean`](../data-model/boolean.md).

`op :==:` looks first at the types of the two values:

* If the types differ, the values are not equal, and that is the answer. So
  an `int` is never equal to a `float` (`1` is not equal to `1.`), a string
  is never equal to a symbol, and an [object](./object.md) is never equal to
  its own `iota`.
* If the types are the same, the answer is what the method `op :==:` of the
  first value yields when given the second.

`op :!=:` does the same and yields the opposite answer. There is no method
`op :!=:`.

```
$ fvi --no-read --write-format=compact 'const eq = #ident("op :==:")
eq(1, 1.); eq("abc", @abc); eq(null, undefined); eq(iota, iota.iota)'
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
$ fvi --no-read --write-format=compact 'const eq = #ident("op :==:")
eq({ a: [1, 2.] }, { a: [1, 2] }); eq({ a: [1, 2.], b: nan }, { b: nan, a: [1, 2.0] })'
false
true
```

An [identity-bearing object](./README.md#identity-bearing-objects) is equal
only to itself:

```
$ fvi --no-read --write-format=compact 'const eq = #ident("op :==:"); const mine = iota()
eq(mine, mine); eq(mine, iota()); eq(stdout, stdout); eq(stdout, stderr)'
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

## The ordering functions

The five are [built-in functions](./README.md#the-standard-global-environment),
and each is what a
[comparison operator](../flan/README.md#comparison-operators) of Flan calls.
Each is bound under a name which is not an identifier, so a program which
refers to the function itself does so with
[`#ident("<name>")`](../flan/README.md#expressions). Each says how its two
arguments stand in the [order](../data-model/README.md#order) of all values:

* `#ident("op :<=>:")(<a>, <b>)` -- The function `op :<=>:`, the **trinary
  compare**: the symbol `@"<"` if `<a>` is before `<b>`, `@"=="` if the two
  are equal, and `@">"` if `<a>` is after `<b>`.
* `#ident("op :<:")(<a>, <b>)` -- The function `op :<:`: `true` if `<a>` is
  before `<b>`, and `false` if not.
* `#ident("op :<=:")(<a>, <b>)` -- The function `op :<=:`: `true` if `<a>` is
  before `<b>` or equal to it, and `false` if not.
* `#ident("op :>:")(<a>, <b>)` -- The function `op :>:`: `true` if `<a>` is
  after `<b>`, and `false` if not.
* `#ident("op :>=:")(<a>, <b>)` -- The function `op :>=:`: `true` if `<a>` is
  after `<b>` or equal to it, and `false` if not.

```
$ fvi --no-read --write-format=compact 'const cmp = #ident("op :<=>:")
cmp(1, 2); cmp(2, 2); cmp(3, 2)'
@"<"
@"=="
@">"

$ fvi --no-read --write-format=compact 'const lt = #ident("op :<:"); const le = #ident("op :<=:")
const gt = #ident("op :>:"); const ge = #ident("op :>=:")
[lt(1, 2), le(1, 2), gt(1, 2), ge(1, 2)]; [lt(2, 2), le(2, 2), gt(2, 2), ge(2, 2)]'
[true,true,false,false]
[false,true,false,true]
```

The order is total, so the trinary compare has an answer for every two
values, and the answer is `@"=="` exactly when `op :==:` says the two are
equal. `nan` is equal to itself and after every other `float`, and `-0.` is
before `0.`:

```
$ fvi --no-read --write-format=compact 'const cmp = #ident("op :<=>:")
[cmp(-0., 0.), cmp(0., -0.), cmp(+infinity, nan), cmp(nan, nan)]'
[@"<",@">",@"<",@"=="]
```

### What the ordering functions do

Each function takes two arguments, each of which must be a value, as the
equality functions do. The result of `op :<=>:` is a
[`symbol`](../data-model/symbol.md), and that of each of the others is a
[`boolean`](../data-model/boolean.md). Each looks first at the types of the
two values:

* If the types differ, the two values are in the order of the names of
  their types, and that decides the answer. The names in order: `array`,
  `blob`, `boolean`, `float`, `hash`, `instance`, `int`, `iota`, `null`,
  `object`, `quant`, `record`, `string`, `symbol`, `undefined`. So every
  `float` is before every `int`, whatever the two numbers.
* If the types are the same, the answer is from what the method `op :<=>:`
  of the first value yields when given the second: `op :<=>:` yields that
  itself, `op :<:` yields `true` for `@"<"`, `op :<=:` for `@"<"` and
  `@"=="`, `op :>:` for `@">"`, and `op :>=:` for `@">"` and `@"=="`.

```
$ fvi --no-read --write-format=compact 'const cmp = #ident("op :<=>:"); const lt = #ident("op :<:")
[cmp(2., 1), cmp(1, 2.), cmp([9], "a"), cmp("z", @a), cmp(null, undefined)]
[lt(2., 1), lt(1, 2.), lt([9], "a"), lt("z", @a), lt(null, undefined)]'
[@"<",@">",@"<",@"<",@"<"]
[true,false,true,true,true]
```

The [data model](../data-model/README.md#order) states the order within
each type. The values inside an array, a record, an instance, a `quant`, or
a `hash` are ordered the same way as any two values: two of different types
are in the order of their types' names, which is not an error, and two of
one type are ordered by the method `op :<=>:` of the first.

```
$ fvi --no-read --write-format=compact 'const lt = #ident("op :<:")
[lt([1, 2], [1, 3]), lt([1], [1, 0]), lt([void, 5], [0, 5]), lt([1, "a"], [1, 2])]
[lt({ a: 1 }, { a: 2 }), lt({ a: 9 }, { b: 0 }), lt({ a: 1 }, { a: 1, b: 0 })]
[lt("abc", "abd"), lt("ab", "abc"), lt(#quant[m: 2.], #quant[m: 1])]'
[true,true,true,false]
[true,true,true]
[true,true,true]
```

An [identity-bearing object](./README.md#identity-bearing-objects) is
ordered by sequence number, an object by that of its `iota`. Those made by a
program count up, and the built-in ones count down from `-1`:

```
$ fvi --no-read --write-format=compact 'const lt = #ident("op :<:"); const one = iota(); const two = iota()
[lt(one, two), lt(two, one), lt(stderr, stdout), lt(stdout, iota)]'
[true,false,true,true]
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
two types is what the functions do, and the method does not do it over.

```
$ fvi --no-read --write-format=compact '(1)."op :<=>:"(2); "b"."op :<=>:"("a"); nan."op :<=>:"(nan); [1]."op :<=>:"([1, 0])'
@"<"
@">"
@"=="
@"<"

$ fvi --no-read '(1)."op :<=>:"(2.)'
fvi: In method call `."op :<=>:"(2.)`: Cannot compare values of different types: `int`, `float`.
```

`op :==:` and `op :<=>:` are the only methods of the inter-type functions:
`op :!=:`, `op :<:`, `op :<=:`, `op :>:`, and `op :>=:` are functions and
not methods, and so are `op !=`, `op <`, `op <=`, `op >`, and `op >=`: the
methods are `op :==:` and `op :<=>:`, and `op ==` and `op <=>`.

```
$ fvi --no-read '(1)."op :<:"(2)'
fvi: In method call `."op :<:"(2)`: Cannot call `."op :<:"()` on a value of type `int`.
```

## The intra-type functions

All seven are
[built-in functions](./README.md#the-standard-global-environment). Each is
bound under a name which is not an identifier, so a program refers to one
with [`#ident("<name>")`](../flan/README.md#expressions). Each is what a
[comparison operator](../flan/README.md#comparison-operators) of Flan calls:

* `<a> == <b>`, which is `#ident("op ==")(<a>, <b>)` -- The function
  `op ==`: `true` if the two values, which must be of one shape, are
  [equal by the intra-type comparison](../data-model/README.md#equality-within-a-shape),
  and `false` if not.
* `<a> != <b>`, which is `#ident("op !=")(<a>, <b>)` -- The function
  `op !=`: the opposite of `op ==` for two values of one shape, and the
  error `op ==` is for two of different shapes.

The other five say how two values of one shape stand in the
[intra-type order](../data-model/README.md#order-within-a-shape), in which
two values are equal, or one is before the other, or the two are unordered:

* `<a> <=> <b>`, which is `#ident("op <=>")(<a>, <b>)` -- The function
  `op <=>`, **the quaternary compare**: the symbol `@"<"` if `<a>` is before
  `<b>`, `@"=="` if the two are equal, and `@">"` if `<a>` is after `<b>`;
  and [no value](../flan/README.md#the-void-wrangler) if the two are
  unordered.
* `<a> < <b>`, which is `#ident("op <")(<a>, <b>)` -- The function `op <`:
  `true` if `<a>` is before `<b>`, and `false` if not.
* `<a> <= <b>`, which is `#ident("op <=")(<a>, <b>)` -- The function
  `op <=`: `true` if `<a>` is before `<b>` or the two are equal, and `false`
  if not.
* `<a> > <b>`, which is `#ident("op >")(<a>, <b>)` -- The function `op >`:
  `true` if `<a>` is after `<b>`, and `false` if not.
* `<a> >= <b>`, which is `#ident("op >=")(<a>, <b>)` -- The function
  `op >=`: `true` if `<a>` is after `<b>` or the two are equal, and `false`
  if not.

The trinary compare `op :<=>:` has three answers because the order of all
values is total: of any two values, one is before the other or they are
equal. The quaternary compare has a fourth, because the intra-type order is
partial: a `nan` is neither before, nor equal to, nor after any `float`. So
all four of `op <`, `op <=`, `op >`, and `op >=` are `false` for an
unordered pair, and "not before" does not mean "equal or after."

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

$ fvi --no-read --write-format=compact 'const lt = #ident("op <"); const ge = #ident("op >="); const cmp = #ident("op <=>")
[lt(1, 2), ge(1, 2), cmp(1, 2), cmp(2, 2), cmp(3, 2)]
[lt(nan, 1.), ge(nan, 1.), cmp(nan, 1.) ?? @unordered]'
[true,false,@"<",@"==",@">"]
[false,false,@unordered]
```

An operator and a `??` together need parentheses, so the quaternary compare
operator with a default for an unordered pair is written
`(<a> <=> <b>) ?? <default>`.

### What the intra-type functions do

Each function takes two arguments, each of which must be a value, as the
inter-type functions do. The answer of `op ==` is what the method `op ==`
of the first value yields when given the second, and the answer of `op !=`
is the opposite of that. The answer of `op <=>` is what the method `op <=>`
of the first value yields when given the second, and the other four answer
from that method too: `op <` is `true` for `@"<"`; `op <=` for `@"<"` or
`@"=="`; `op >` for `@">"`; `op >=` for `@">"` or `@"=="`; and each is
`false` otherwise, no value included. An error from the method is the error
of the function.

Two values of different types are a
[runtime error](../flan/errors.md#runtime-error-catalog): ``Cannot compare
values of different types: `<type>`, `<type>`.``, which names the type of
the first value and then that of the second. So an `int` cannot be compared
with a `float`, a string with a symbol, or an [object](./object.md) with
its own `iota`.

```
$ fvi --no-read '#ident("op !=")("abc", @abc)'
fvi: In call `("abc", @abc)`: Cannot compare values of different types: `string`, `symbol`.

$ fvi --no-read '#ident("op <")(1, 1.)'
fvi: In call `(1, 1.)`: Cannot compare values of different types: `int`, `float`.
```

Two values of one type, type by type:

* [`null`](../data-model/null.md), [`undefined`](../data-model/undefined.md),
  [`boolean`](../data-model/boolean.md), [`int`](../data-model/int.md),
  [`string`](../data-model/string.md), [`symbol`](../data-model/symbol.md),
  [`blob`](../data-model/blob.md), [`hash`](../data-model/hash.md), and
  [`iota`](./iota.md) -- As the inter-type functions compare them. Any two
  values of one of these types are of one shape: two strings or two `blob`s
  of different lengths, and two hashes of different algorithm tags.
* [`float`](../data-model/float.md) -- As IEEE 754 compares them.
* [`quant`](../data-model/quant.md) -- The two must be of one unit, and are
  compared as their values are by these functions: so two with `float`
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

The parts of two values are compared by these same functions' rule, each by
the method of the part of the first value. So a difference of shape between
two parts is the error it would be for the parts alone, wherever the parts
are; and it is the error whatever else is so of the two values, an earlier
part which already differs included.

```
$ fvi --no-read '[1, 2] == [1, 2, 3]'
fvi: In call `== [1, 2, 3]`: Cannot compare arrays of different lengths: 2, 3.

$ fvi --no-read '{ a: 1, c: 2 } == { a: 1, b: 2, c: 3 }'
fvi: In call `== { a: 1, b: 2, c: 3 }`: Cannot compare records of different keys: only one has `b`.

$ fvi --no-read '[1, "x"] == [2, 5]'
fvi: In call `== [2, 5]`: Cannot compare values of different types: `string`, `int`.

$ fvi --no-read '#ident("op ==")(#quant[m: 1.], #quant[s: 1.])'
fvi: In call `(#quant[m: 1.], #quant[s: 1.])`: Cannot compare quants of different units: `m`, `s`.

$ fvi --no-read 'stdout == iota'
fvi: In call `== iota`: Cannot compare objects of different classes: `stream`, `function`.
```

Two values of one shape are equal if every pair of their corresponding parts
is, and are ordered by the first pair which is not equal: so a `nan` makes
two values unordered only where it is in that pair.

```
$ fvi --no-read --write-format=compact 'const lt = #ident("op <"); const cmp = #ident("op <=>")
[[1, [2, 3]] == [1, [2, 3]], { a: 1, b: 2 } == { b: 2, a: 1 }, [void, 1] == [void, 1], [void, 1] == [0, 1]]
[lt([1, 2], [1, 3]), lt({ a: 1, b: 9 }, { a: 2, b: 0 }), lt([void, 2], [0, 1]), cmp(#T@1(2), #T@1(1))]
[[nan] == [nan], lt([1, nan], [2, nan]), lt([nan, 1], [nan, 2]), cmp([nan, 1], [nan, 2]) ?? @unordered]'
[true,true,true,false]
[true,true,true,@">"]
[false,true,false,@unordered]
```

`float`s, and `quant`s whose values are `float`s, beside what the inter-type
functions say of them:

```
$ fvi --no-read --write-format=compact 'const same = #ident("op :==:"); const eq = #ident("op ==")
[same(nan, nan), eq(nan, nan), nan != nan]
[same(-0., 0.), eq(-0., 0.)]
[same(#quant[m: nan], #quant[m: nan]), eq(#quant[m: nan], #quant[m: nan])]
[same(#quant[m: -0.], #quant[m: 0.]), eq(#quant[m: -0.], #quant[m: 0.])]'
[true,false,true]
[false,true]
[true,false]
[false,true]
```

Two [hashes](../data-model/hash.md) of different algorithm tags are of one
shape: they are unequal, and ordered by their tags.

```
$ fvi --no-read --write-format=compact 'const one = #0x[01].hash(@sha256); const two = #0x[01].hash(@flan)
[one == two, #ident("op <")(two, one)]'
[false,true]
```

An [identity-bearing object](./README.md#identity-bearing-objects) is equal
only to itself, and is ordered by its sequence number:

```
$ fvi --no-read --write-format=compact 'const eq = #ident("op =="); const mine = iota()
eq(mine, mine); eq(mine, iota()); eq(stdout, stdout); eq(stdout, stderr); #ident("op <")(stderr, stdout)'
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
`@">"`, or no value if the two are unordered. `op <=>` yields `@"=="`
exactly when `op ==` yields `true`. An argument of another shape is the
runtime error the functions give.

```
$ fvi --no-read --write-format=compact '"a"."op =="("a"); "a"."op <=>"("b"); nan."op =="(nan); nan."op <=>"(nan) ?? @unordered'
true
@"<"
false
@unordered

$ fvi --no-read '"a"."op =="(1)'
fvi: In method call `."op =="(1)`: Cannot compare values of different types: `string`, `int`.

$ fvi --no-read '[1]."op <=>"([2, 3])'
fvi: In method call `."op <=>"([2, 3])`: Cannot compare arrays of different lengths: 1, 2.
```

`op !=`, `op <`, `op <=`, `op >`, and `op >=` are functions and not methods.

```
$ fvi --no-read '(1)."op !="(2)'
fvi: In method call `."op !="(2)`: Cannot call `."op !="()` on a value of type `int`.

$ fvi --no-read '(1)."op <"(2)'
fvi: In method call `."op <"(2)`: Cannot call `."op <"()` on a value of type `int`.
```

## Errors

```
$ fvi --no-read '1 :!=: iota().name'
fvi: In call `:!=: iota().name`: In call argument `iota().name`: Cannot use an expression which produces no value as a call argument.

$ fvi --no-read '#ident("op :==:")(1)'
fvi: In call `(1)`: Function `op :==:` takes 2 arguments; got 1.

$ fvi --no-read '#ident("op :!=:")(1, iota().name)'
fvi: In call `(1, iota().name)`: In call argument `iota().name`: Cannot use an expression which produces no value as a call argument.
```

The intra-type functions report the argument count and an argument which
produces no value the same way:

```
$ fvi --no-read '#ident("op ==")(1)'
fvi: In call `(1)`: Function `op ==` takes 2 arguments; got 1.
```

Comparing values nested more than 512 levels (each array, record, and
instance a level) by any of the comparison functions or methods is a
runtime error, when the comparison gets that far down: `Cannot compare the
values: nesting too deep: more than 512 levels.` A comparison by the
inter-type functions which is settled before that (by a difference above
that level, say) is not an error; one by the intra-type functions goes
through the whole of both values. This is one of the
implementation's [limits](../limits.md#nesting-depth).
