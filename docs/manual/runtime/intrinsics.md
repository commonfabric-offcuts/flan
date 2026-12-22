Runtime library: `intrinsics`
=============================

The **intrinsics object** is the
[object](../../../src/flan-system/skeletons/core/base/Object.flan) whose methods
the forms of Flan which are not calls of a value's own methods are defined as:
each [comparison](../../flan/operators.md#comparison-operators),
[arithmetic](../../flan/operators.md#arithmetic-operators), and [bitwise
operator](../../flan/operators.md#bitwise-operators), and the [coercion
operator](../../flan/operators.md#the-coercion-operator-as) `as`, is a call of
one of its methods, and so is each
[template](../../flan/templates.md#templates), each [pickle
literal](../../../src/flan-system/skeletons/core/base/Pickle.flan#flan-syntax)
with an expression in it, each
[message](../../../src/flan-system/skeletons/core/base/Message.flan#flan-syntax),
and each array and record literal with an expression, a spread, or a `delete`
entry in it begins with a call of its methods that make arrays and records. It
also has getters for some of the built-in classes; the method
[`.iota()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#iota),
which makes an `iota`; and the getter
[`.exit`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#exit),
the vat's exit breaker. It is a [built-in
object](./README.md#the-global-environment), which every program has as
`intrinsics` without importing it (see below); apart from `iota` and `exit`, it
is the system's object for the calls that parsing generates, not for general
use. What is for general use is in the [`core:` sources](./imports.md#core).

The intrinsics are an **option of evaluation**: whatever prepares a program for
evaluation gives them, and every form above calls the ones it gives, bound when
the program is prepared, never looked up by name. A vat which `fvi` or `flan`
makes has the **standard set**, the one this page describes; a program embedding
the `flan` library may prepare with another, derived from the standard set with
some methods replaced. Each vat has its own intrinsics object, made with the vat
from the set it is given: the same methods, with an `iota` that makes the vat's
own `iota`s, and an `exit` that is the vat's own exit breaker. A program gets
the ones it is prepared with as the value `intrinsics`, which the [universal
prelude](./imports.md#the-universal-prelude) binds for every program, directly,
with no import. The [import source](./imports.md) `core:intrinsics` holds the
standard set itself, as `intrinsics`, the same in every vat, which the `core:`
sources' own code is evaluated with. It is of no vat, so it has no `iota` to
make, and no `exit`: a call of either is the error for a method or a getter
which the object lacks. Its [reference
page](../../../src/flan-system/skeletons/core/intrinsics.flan) has an example.

## The value

The intrinsics object is an `object` of class `Intrinsics`, which `.class`
yields. Like every object it has an `iota` (named `intrinsics`, minted before
anything a program makes), is
[equal](../data-model/README.md#equality) only to itself, and has the
[universal methods](../data-model/README.md#universal-methods). Since each
vat has its own, an intrinsics object passed from one vat to another
[crosses](./vats.md#what-crosses) as any other object does, as a
forwarder.

```console
$ flan
> intrinsics instanceof Object
true
> intrinsics.class.name
@Intrinsics
> intrinsics.iota.name
"intrinsics"
> intrinsics :==: intrinsics
true
```

## Methods

Besides [an object's](../../../src/flan-system/skeletons/core/base/Object.flan),
the intrinsics object has the methods of the class `Intrinsics`, which its
[reference page](../../../src/flan-system/skeletons/core/base/Intrinsics.flan)
specifies:

* One for each binary operator of these sorts: comparison, arithmetic, bitwise,
  coercion, and instance-test. The [comparisons' page](./comparison.md) has what
  the comparison methods do.
* What the other forms call:
  [`.interpolate()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#interpolate),
  [`.pickle()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#pickle),
  [`.message()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#message),
  [`.array()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#array-1),
  [`.emptyArray()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#emptyarray),
  and
  [`.record()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#record-1).
* A getter for each of some built-in classes, by the class's name, for the forms
  that parsing generates. A program reaches the classes through
  [`core:base`](./imports.md#core) instead.
* [`.iota()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#iota)
  and
  [`.exit`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#exit).

Each argument of a method must be a value. A call with a number of arguments
which the method does not take is a [runtime
error](../../flan/errors.md#runtime-error-catalog).

```console
$ flan
> intrinsics."infix =="("a", "a")
true
> intrinsics."infix =="(1)
entry2:1:1-24: Method `."infix =="()` takes 2 arguments; got 1.
```

The operators' methods are named for them with `infix ` before them, not `op `,
because every value, this object included, already has methods named `op :==:`,
`op ==`, `op :<=>:`, and `op <=>`, each of one argument: the receiver's own
comparison with another value. (The method of an
[arithmetic](../../flan/operators.md#arithmetic-operators) or a
[bitwise](../../flan/operators.md#bitwise-operators) operator calls the
operand's method named with `op `.)

## The operators call it directly

An operator, a template, a spread, or a pickle, array, or record literal
with an expression in it, calls the intrinsics object's method without
looking up any variable, so what a program binds the name `intrinsics` to
in an inner scope (or any other name) has no bearing on what the operator
does. (At a program's top, `intrinsics` is the prelude's, and may not be
declared again.) In a program's
[AST](../../flan/ast/IntrinsicsAst.md), the target of such a call is an
`Intrinsics` node, which stands for the object itself.

```console
$ flan
> fn f(intrinsics) => `${intrinsics}, ${1 :<: 2}, ${1 == 1}`
> f(5)
"5, true, true"
```

## References

* ECMA-262 (ECMAScript), section 6.1.7.4,
  [Well-Known Intrinsic Objects](https://tc39.es/ecma262/#sec-well-known-intrinsic-objects):
  the term, for the built-in objects that the specification's own algorithms
  refer to explicitly.
