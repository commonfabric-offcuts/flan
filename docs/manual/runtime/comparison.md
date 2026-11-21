Runtime library: comparison functions
=====================================

The comparison functions say whether two values are equal, and how two
values are ordered. There are two sets of them, for the two notions of
equality the [data model](../data-model/README.md#equality) defines:

* **The inter-type functions** take any two values at all, of the same type
  or of different types, and every pair has an answer: no pair of values is
  an error to compare. `op :==:` and `op :!=:` say whether two values are
  [equal](../data-model/README.md#equality), and
  [the ordering functions](#the-ordering-functions) `op :<=>:`, `op :<:`,
  `op :<=:`, `op :>:`, and `op :>=:` say how two values stand in the
  [order](../data-model/README.md#order) of all values.
* **The intra-type functions**, `op ==` and `op !=`, say whether two values
  of one type are
  [equal within the type](../data-model/README.md#equality-within-a-type).
  Two values of different types are an error to compare, and so are some
  pairs of one type: two arrays, two records, or two instances; two `quant`s
  of different units; and two hashes of different algorithm tags. Two
  `float`s are compared as IEEE 754 compares them, so `nan` is equal to
  nothing, itself included, and `-0.` is equal to `0.`, and two `quant`s of
  one unit whose values are `float`s, as those `float`s are. Any other two
  values of one type are equal within it exactly when they are equal.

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
not methods.

```
$ fvi --no-read '(1)."op :<:"(2)'
fvi: In method call `."op :<:"(2)`: Cannot call `."op :<:"()` on a value of type `int`.
```

## The intra-type functions

Both are [built-in functions](./README.md#the-standard-global-environment),
and each is what a
[comparison operator](../flan/README.md#comparison-operators) of Flan calls.
Each is bound under a name which is not an identifier, so a program which
refers to the function itself does so with
[`#ident("<name>")`](../flan/README.md#expressions):

* `<a> == <b>`, which is `#ident("op ==")(<a>, <b>)` -- The function
  `op ==`: `true` if the two values, which must be of one type, are equal
  within the type, and `false` if not.
* `<a> != <b>`, which is `#ident("op !=")(<a>, <b>)` -- The function
  `op !=`: `true` if the two values, which must be of one type, are not
  equal within the type, and `false` if they are. It is the opposite of
  `op ==` for every pair which `op ==` compares, and the error `op ==` is
  for every other pair.

```
$ fvi --no-read --write-format=compact '"a" == "a"; 1 == 2; 1 != 2'
true
false
true

$ fvi --no-read --write-format=compact 'const eq = #ident("op =="); const ne = #ident("op !=")
eq("a", "a"); eq(1, 2); ne(1, 2)'
true
false
true
```

### What the intra-type functions do

Each function takes two arguments, each of which must be a value, as the
inter-type functions do, and the result is a
[`boolean`](../data-model/boolean.md). Each looks first at the types of the
two values:

* If the types differ, the call is a
  [runtime error](../flan/errors.md#runtime-error-catalog): ``Cannot compare
  values of different types: `<type>`, `<type>`.``, which names the type of
  the first value and then that of the second. So an `int` cannot be
  compared with a `float`, a string with a symbol, or an
  [object](./object.md) with its own `iota`.
* If the types are the same, the answer of `op ==` is what the method
  `op ==` of the first value yields when given the second, and the answer of
  `op !=` is the opposite of that. (An error from the method is the error of
  either function.)

```
$ fvi --no-read '#ident("op !=")("abc", @abc)'
fvi: In call `("abc", @abc)`: Cannot compare values of different types: `string`, `symbol`.

$ fvi --no-read '#ident("op ==")(iota, iota.iota)'
fvi: In call `(iota, iota.iota)`: Cannot compare values of different types: `object`, `iota`.
```

Two `float`s are compared as IEEE 754 compares them. `op !=` is the opposite
of `op ==` for every pair, so `nan` is unequal to every `float`, itself
included:

```
$ fvi --no-read --write-format=compact 'const ne = #ident("op !=")
ne(nan, nan); ne(nan, 1.); ne(-0., 0.)'
true
true
false
```

Two [`quant`](../data-model/quant.md)s must be of one unit, and are then
compared as their values are by this same function: so two with `float`
values, as those `float`s are, with `nan` equal to nothing and `-0.` equal
to `0.`.

```
$ fvi --no-read --write-format=compact 'const same = #ident("op :==:"); const eq = #ident("op ==")
[same(#quant[m: nan], #quant[m: nan]), eq(#quant[m: nan], #quant[m: nan])]
[same(#quant[m: -0.], #quant[m: 0.]), eq(#quant[m: -0.], #quant[m: 0.])]
[eq(#quant[m: 1], #quant[m: 1]), eq(#quant[m: 1], #quant[m: 2])]'
[true,false]
[false,true]
[true,false]
```

Two `quant`s of different units are a runtime error, ``Cannot compare quants
of different units: `<unit>`, `<unit>`.``, and two of one unit whose values
are an `int` and a `float` are the error of two types, for those values:

```
$ fvi --no-read '#ident("op ==")(#quant[m: 1.], #quant[s: 1.])'
fvi: In call `(#quant[m: 1.], #quant[s: 1.])`: Cannot compare quants of different units: `m`, `s`.

$ fvi --no-read '#ident("op ==")(#quant[m: 1], #quant[m: 1.])'
fvi: In call `(#quant[m: 1], #quant[m: 1.])`: Cannot compare values of different types: `int`, `float`.
```

Two [hashes](../data-model/hash.md) must be of one algorithm tag, and are
then equal exactly when their payloads are. Two of different algorithm tags
are a runtime error:

```
$ fvi --no-read '#ident("op ==")(#0x[01].hash(@sha256), #0x[01].hash(@flan))'
fvi: In call `(#0x[01].hash(@sha256), #0x[01].hash(@flan))`: Cannot compare hashes of different algorithms: `sha256`, `flan`.
```

Two arrays, two records, and two instances are a runtime error, whatever
they hold: those types have no equality within the type. (The inter-type
functions compare them.) In this the intra-type functions are a placeholder
partial implementation: arrays, records, and instances have no comparison
within the type yet.

```
$ fvi --no-read '#ident("op ==")([1, 2], [1, 2])'
fvi: In call `([1, 2], [1, 2])`: Cannot compare values of type `array` within the type.

$ fvi --no-read '#ident("op !=")({ a: 1 }, { a: 2 })'
fvi: In call `({ a: 1 }, { a: 2 })`: Cannot compare values of type `record` within the type.
```

An [identity-bearing object](./README.md#identity-bearing-objects) is equal
only to itself:

```
$ fvi --no-read --write-format=compact 'const eq = #ident("op =="); const mine = iota()
eq(mine, mine); eq(mine, iota()); eq(stdout, stdout); eq(stdout, stderr)'
true
false
true
false
```

### The method `op ==`

Every type has the method `op ==`, one of the
[universal methods](../data-model/README.md#universal-methods). It takes
one argument, which must be of the receiver's type, and yields a `boolean`:
whether the receiver and the argument are
[equal within the type](../data-model/README.md#equality-within-a-type). An
argument of another type, and an argument which the type does not compare
with the receiver, are the runtime errors the functions give.

```
$ fvi --no-read --write-format=compact '"a"."op =="("a"); "a"."op =="("b"); nan."op =="(nan)'
true
false
false

$ fvi --no-read '"a"."op =="(1)'
fvi: In method call `."op =="(1)`: Cannot compare values of different types: `string`, `int`.

$ fvi --no-read '[1]."op =="([2])'
fvi: In method call `."op =="([2])`: Cannot compare values of type `array` within the type.
```

`op !=` is a function and not a method, as `op :!=:` is.

```
$ fvi --no-read '(1)."op !="(2)'
fvi: In method call `."op !="(2)`: Cannot call `."op !="()` on a value of type `int`.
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
instance a level) by the inter-type functions or the methods `op :==:`
and `op :<=>:` is a runtime error, when the comparison gets that far down: `Cannot compare the values:
nesting too deep: more than 512 levels.` A comparison settled before that
(by a difference above that level, say) is not an error. This is one of the
implementation's [limits](../limits.md#nesting-depth).
