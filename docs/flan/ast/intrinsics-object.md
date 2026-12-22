Flan AST types: the intrinsics object
=====================================

The comparison, arithmetic, bitwise, coercion, and instance-test operators,
templates, spreads, messages, and the pickle, array, and record literals with an
expression in them, parse to calls of the methods of the [intrinsics
object](../../../src/flan-system/skeletons/core/base/Intrinsics.flan), whose `target` is an `Intrinsics`
node. That node stands for the intrinsics object itself: it is evaluated to it
without any lookup, so what an environment binds, the name `intrinsics`
included, has no bearing on what those forms do. Which intrinsics object it is
is an option of evaluation, which whatever prepares the program gives (the
standard set, for `fvi` and `flan`), bound once when the program is prepared.
The methods the forms call are the AST's **intrinsics**:

* `infix :==:`, `infix :!=:`: the [inter-type equality
  comparisons](../../manual/runtime/comparison.md#the-inter-type-equality-comparisons).
* `infix :<:`, `infix :<=:`, `infix :>:`, `infix :>=:`, `infix :<=>:`: the
  [inter-type ordering
  comparisons](../../manual/runtime/comparison.md#the-inter-type-ordering-comparisons).
* `infix ==`, `infix !=`, `infix <`, `infix <=`, `infix >`, `infix >=`,
  `infix <=>`: the [intra-type
  comparisons](../../manual/runtime/comparison.md#the-intra-type-comparisons).
* `infix +`, `infix -`, `infix *`, `infix /`, `infix %`, `infix **`: the
  [arithmetic operators](../operators.md#arithmetic-operators)' methods.
* `infix <<`, `infix >>`, `infix &`, `infix ^`, `infix |`: the
  [bitwise operators](../operators.md#bitwise-operators)' methods.
* `infix as`: the
  [coercion operator](../operators.md#the-coercion-operator-as)'s method.
* `infix instanceof`: the
  [instance-test
  operator](../operators.md#the-instance-test-operator-instanceof)'s
  method.
* `get Array`, `get Record`: the classes `Array` and `Record`, for the
  spreads' conversions (see [Arrays](./from-text.md#arrays) and [Records](./from-text.md#records)).
* `pickle`: the method
  [`.pickle()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#pickle).
* `message`: the method
  [`.message()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#message).
* `interpolate`: the method
  [`.interpolate()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#interpolate),
  which renders a [template](../templates.md#templates).
* `array`, `emptyArray`, `record`: the methods
  [`.array()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#array-1),
  [`.emptyArray()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#emptyarray),
  and
  [`.record()`](../../../src/flan-system/skeletons/core/base/Intrinsics.flan#record-1).

An array literal also calls arrays' own methods `append`, `concat`, `with`,
and `without`, and
a record literal records' own methods `with`, `without`, and `overlay`,
which are methods of the value they are called on, not intrinsics.

The other operators and the access forms parse to calls of the methods of
the values they apply to (`op !`, `op []`, `op [..]`, `op [..!]`,
`op ()`, <code>get <i>name</i></code>, and so on), which the data
model's types define.
