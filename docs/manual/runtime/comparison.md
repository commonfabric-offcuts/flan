Runtime library: comparison functions
=====================================

The comparison functions say whether two values are
[equal](../data-model/README.md#equality). They take any two values at all,
of the same type or of different types, and every pair has an answer: no
pair of values is an error to compare.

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

## What the functions do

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

## The method `op :==:`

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

## Errors

```
$ fvi --no-read '1 :!=: iota().name'
fvi: In call `:!=: iota().name`: In call argument `iota().name`: Cannot use an expression which produces no value as a call argument.

$ fvi --no-read '#ident("op :==:")(1)'
fvi: In call `(1)`: Function `op :==:` takes 2 arguments; got 1.

$ fvi --no-read '#ident("op :!=:")(1, iota().name)'
fvi: In call `(1, iota().name)`: In call argument `iota().name`: Cannot use an expression which produces no value as a call argument.
```

Comparing values nested more than 512 levels (each array, record, and
instance a level) is a runtime error, from the functions and the method
alike, when the comparison gets that far down: `Cannot compare the values:
nesting too deep: more than 512 levels.` A comparison settled before that
(by a difference above that level, say) is not an error. This is one of the
implementation's [limits](../limits.md#nesting-depth).
