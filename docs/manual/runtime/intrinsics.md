Runtime library: `intrinsics`
=============================

The **intrinsics object** is the [object](./object.md) whose methods the
forms of Flan which are not calls of a value's own methods are defined as:
each [comparison operator](../flan/README.md#comparison-operators) is a call
of one of its methods, and so is each
[instance literal](../data-model/instance.md#flan-syntax) with an expression
in it. It is a
[built-in object](./README.md#the-standard-global-environment), bound as
`intrinsics` in the standard global environment, so a program can call its
methods directly too.

## The value

The intrinsics object is an `object` of class `intrinsics`: `.type` yields
`@object` and `.class` yields `@intrinsics`. Like every object it has an
`iota` (named `intrinsics`, with a negative sequence number, as a built-in
object's is), is [equal](../data-model/README.md#equality) only to itself,
and has the [universal methods](../data-model/README.md#universal-methods).

```
$ fvi --no-read --write-format=compact '[intrinsics.type, intrinsics.class, intrinsics.iota.name, intrinsics :==: intrinsics]'
[@object,@intrinsics,"intrinsics",true]
```

## Methods

Each takes two arguments, each of which must be a value; a call with any
other number of arguments is a
[runtime error](../flan/errors.md#runtime-error-catalog).

* `."infix :==:"()`, `."infix :!=:"()` -- The
  [inter-type equality comparisons](./comparison.md#the-inter-type-equality-comparisons),
  which `:==:` and `:!=:` call.
* `."infix :<=>:"()`, `."infix :<:"()`, `."infix :<=:"()`, `."infix :>:"()`,
  `."infix :>=:"()` -- The
  [ordering comparisons](./comparison.md#the-ordering-comparisons), which
  `:<=>:`, `:<:`, `:<=:`, `:>:`, and `:>=:` call.
* `."infix =="()`, `."infix !="()`, `."infix <=>"()`, `."infix <"()`,
  `."infix <="()`, `."infix >"()`, `."infix >="()` -- The
  [intra-type comparisons](./comparison.md#the-intra-type-comparisons),
  which `==`, `!=`, `<=>`, `<`, `<=`, `>`, and `>=` call.
* `.newInstance()` -- [Makes an instance](../data-model/instance.md#the-method-newinstance)
  from a tag and a payload, which an instance literal with an expression in
  it calls.

The comparison methods are named for their operators with `infix ` before
them, not `op `, because every value, this object included, already has
methods named `op :==:`, `op ==`, `op :<=>:`, and `op <=>`, each of one
argument: the receiver's own comparison with another value.

```
$ fvi --no-read --write-format=compact 'intrinsics."infix :<:"(1, 2); intrinsics."infix =="("a", "a"); intrinsics.newInstance(@Pair@1, [1, 2])'
true
true
#Pair@1[1,2]

$ fvi --no-read 'intrinsics."infix =="(1)'
program:1:1-24: Method `."infix =="()` takes 2 arguments; got 1.
```

## The operators call it directly

An operator, or an instance literal with an expression in it, calls the
intrinsics object's method without looking up any variable, so what a
program binds the name `intrinsics` to (or any other name) has no bearing
on what the operator does. In a program's
[AST](../flan/ast.md#intrinsics), the target of such a call is an
`Intrinsics` node, which stands for the object itself.

```
$ fvi --no-read --write-format=compact 'const intrinsics = 5; [intrinsics, 1 :<: 2, 1 == 1]'
[5,true,true]
```
