Runtime library: `intrinsics`
=============================

The **intrinsics object** is the [object](./object.md) whose methods the
forms of Flan which are not calls of a value's own methods are defined as:
each [comparison](../flan/operators.md#comparison-operators),
[arithmetic](../flan/operators.md#arithmetic-operators), and
[bitwise operator](../flan/operators.md#bitwise-operators), and the
[coercion operator](../flan/operators.md#the-coercion-operator-as) `as`, is a
call of one of its methods, and so is each
[template](../flan/templates.md#templates), each
[pickle literal](../data-model/pickle.md#flan-syntax) with an expression
in it, each [message](../data-model/message.md#flan-syntax), and each array
and record literal with an expression, a spread, or
a `delete` entry in it begins with a call of its methods that make arrays and
records. It also has getters for the built-in classes; the method
[`iota`](#iota), which makes an `iota`; and the getter
[`exit`](#exit), the vat's exit breaker. It is a
[built-in object](./README.md#the-global-environment), which every program
has as `intrinsics` without importing it (see below); apart from `iota` and
`exit`, it is the system's object for the calls that parsing generates, not
for general use. What is for general use is in the
[`core:` sources](./imports.md#core).

The intrinsics are an **option of evaluation**: whatever prepares a
program for evaluation gives them, and every form above calls the ones it
gives, bound when the program is prepared, never looked up by name. A vat
which `fvi` or `flan` makes has the **standard set**, the one this page
describes; a program embedding the `flan` library may prepare with another,
derived from the standard set with some methods replaced. Each vat has its
own intrinsics object, made with the vat from the set it is given: the same
methods, with an `iota` that makes the vat's own `iota`s, and an `exit`
that is the vat's own exit breaker. A program gets
the ones it is prepared with as the value `intrinsics`, which the
[universal prelude](./imports.md#the-universal-prelude) binds for every
program, directly, with no import. The [import source](./imports.md)
`core:intrinsics` holds the standard set itself, as `intrinsics`, the same
in every vat, which has no `iota()` to make.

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

Each comparison, arithmetic, bitwise, and coercion method, and `pickle`,
takes two arguments, `emptyArray`
takes one, `iota` takes none, `array` takes any number, `interpolate` takes
one or more, and `record` takes any even number;
each argument must be a value. A call with another number of arguments is a
[runtime error](../flan/errors.md#runtime-error-catalog).

The comparison and arithmetic methods are named for their operators with
`infix ` before them, not `op `, because every value, this object included,
already has methods named `op :==:`, `op ==`, `op :<=>:`, and `op <=>`, each of
one argument: the receiver's own comparison with another value. (The method of
an [arithmetic](../flan/operators.md#arithmetic-operators) or a
[bitwise](../flan/operators.md#bitwise-operators) operator calls the operand's
method named with `op `.)

### Data-model equality operators `x :==: y` and `x :!=: y`

```
."infix :==:"(a :: Any, b :: Any) :: Boolean
."infix :!=:"(a :: Any, b :: Any) :: Boolean
```

The [inter-type equality
comparisons](./comparison.md#the-inter-type-equality-comparisons), which `:==:`
and `:!=:` call.

### Trinary compare operators `x :<=>: y`, `x :<: y`, and the like

```
."infix :<=>:"(a :: Any, b :: Any) :: Ordering
."infix :<:"(a :: Any, b :: Any) :: Boolean
."infix :<=:"(a :: Any, b :: Any) :: Boolean
."infix :>:"(a :: Any, b :: Any) :: Boolean
."infix :>=:"(a :: Any, b :: Any) :: Boolean
```

The [inter-type ordering
comparisons](./comparison.md#the-inter-type-ordering-comparisons), which
`:<=>:`, `:<:`, `:<=:`, `:>:`, and `:>=:` call.

### Intra-type equality operators `x == y` and `x != y`

```
."infix =="(a :: Any, b :: Any) :: Boolean
."infix !="(a :: Any, b :: Any) :: Boolean
```

The [intra-type comparisons](./comparison.md#the-intra-type-comparisons) of
equality, which `==` and `!=` call.

### Quaternary compare operators `x <=> y`, `x < y`, and the like

```
."infix <=>"(a :: Any, b :: Any) :: Ordering | void
."infix <"(a :: Any, b :: Any) :: Boolean
."infix <="(a :: Any, b :: Any) :: Boolean
."infix >"(a :: Any, b :: Any) :: Boolean
."infix >="(a :: Any, b :: Any) :: Boolean
```

The [intra-type comparisons](./comparison.md#the-intra-type-comparisons) of
order, which `<=>`, `<`, `<=`, `>`, and `>=` call.

### Plus operator `x + y`

```
."infix +"(a :: Any, b :: Any) :: Any
```

What the arithmetic operator `+` calls: the result of calling the first
argument's method `op +` with the second.

### Minus operator `x - y`

```
."infix -"(a :: Any, b :: Any) :: Any
```

What the arithmetic operator `-` calls: the result of calling the first
argument's method `op -` with the second, so `intrinsics."infix -"(9, 4)` is
`5`.

### Multiplication operator `x * y`

```
."infix *"(a :: Any, b :: Any) :: Any
```

What the arithmetic operator `*` calls: the result of calling the first
argument's method `op *` with the second.

### Division operator `x / y`

```
."infix /"(a :: Any, b :: Any) :: Any
```

What the arithmetic operator `/` calls: the result of calling the first
argument's method `op /` with the second.

### Remainder operator `x % y`

```
."infix %"(a :: Any, b :: Any) :: Any
```

What the arithmetic operator `%` calls: the result of calling the first
argument's method `op %` with the second.

### Exponentiation operator `x ** y`

```
."infix **"(a :: Any, b :: Any) :: Any
```

What the arithmetic operator `**` calls: the result of calling the first
argument's method `op **` with the second.

### Left shift operator `x << y`

```
."infix <<"(a :: Any, b :: Any) :: Any
```

What the bitwise operator `<<` calls: the result of calling the first argument's
method `op <<` with the second.

### Right shift operator `x >> y`

```
."infix >>"(a :: Any, b :: Any) :: Any
```

What the bitwise operator `>>` calls: the result of calling the first argument's
method `op >>` with the second.

### Bitwise and operator `x & y`

```
."infix &"(a :: Any, b :: Any) :: Any
```

What the bitwise operator `&` calls: the result of calling the first argument's
method `op &` with the second, so `intrinsics."infix &"(6, 3)` is `2`.

### Bitwise exclusive or operator `x ^ y`

```
."infix ^"(a :: Any, b :: Any) :: Any
```

What the bitwise operator `^` calls: the result of calling the first argument's
method `op ^` with the second.

### Bitwise or operator `x | y`

```
."infix |"(a :: Any, b :: Any) :: Any
```

What the bitwise operator `|` calls: the result of calling the first argument's
method `op |` with the second.

### Coercion operator `x as C`

```
."infix as"(value :: Any, class :: Class | Forwarder) :: Any
```

What the [coercion operator](../flan/operators.md#the-coercion-operator-as) `as`
calls: its first argument converted to its second, a class (a data type's class
standing for its type). A value which is already an instance of the class (of it
or a class under it) is itself; otherwise the value's method `op as` is called
with the class, and then the class's method `op as from` with the value, each of
which every value or class has. Each side answers with the converted value, or
`void` for no answer, so a side without the conversion leaves it to the other;
with no answer from either, or an answer not an instance of the class, it is a
runtime error, as is a second argument which is neither a class nor a forwarder
(for a class of another vat). So `intrinsics."infix as"(4.0, Int)` is `4`.

### Instance-test operator `x instanceof C`

```
."infix instanceof"(value :: Any, class :: Any) :: Boolean
```

What the [instance-test
operator](../flan/operators.md#the-instance-test-operator-instanceof)
`instanceof` calls: whether its first argument is an instance of its second, a
class, as the second's method `op instanceof from` says, given the first. A
second argument which does not answer that method is a runtime error. So
`intrinsics."infix instanceof"(1, Value)` is `true`.

### `.interpolate()`

```
.interpolate(pieces :: [...String], ...holes :: [...Record]) :: String
```

The text of a [template](../flan/templates.md#templates), which a template
calls: its first argument is an array of the template's literal pieces, each a
`string`, and the rest are its holes, one fewer than the pieces, each a record
of the hole's `value` (none for a `${?x}` hole whose `x` produced `void`), its
directive's `name`, a `symbol` (none for no directive), and its `keywords`, a
record (none for none), and of no other key. Each hole is rendered as the
template's section states, and the result is the pieces with each hole's
rendering between the two around it: `intrinsics.interpolate(["a", "b"], {
value: 1 })` is `"a1b"`. A hole which cannot be rendered, or arguments of
another shape, are a runtime error, about the argument at fault.

### `.pickle()`

```
.pickle(tag :: Symbol, payload :: Any) :: Pickle
```

[Makes a pickle](../data-model/pickle.md#the-method-pickle) from a tag and a
payload, which a pickle literal with an expression in it calls.

### `.message()`

```
.message(name :: Symbol, args :: Array, keywords? :: Record) :: Message
```

[Makes a message](../data-model/message.md#the-method-message) from a name,
positional arguments, and keyword arguments (the empty record if left out),
which a message calls.

### `.array()`

```
.array(...items :: [...Any]) :: Array
```

Makes a dense [array](../data-model/array.md) of its arguments, in order:
`intrinsics.array(1, "a")` is `[1, "a"]`, and `intrinsics.array()` is `[]`. An
[argument spread](../flan/expressions.md#expressions) stands for its elements,
as in any call.

### `.emptyArray()`

```
.emptyArray(length :: Int) :: Array
```

Makes an [array](../data-model/array.md) of the given length, from `0` through
the [longest an array may be](../limits.md#sizes), every element of which is a
hole: `intrinsics.emptyArray(3)` is `[hole * 3]`. A length of another class, a
negative one, or one past the limit is a [runtime
error](../flan/errors.md#runtime-error-catalog).

### `.record()`

```
.record(...pairs :: [...Any]) :: Record
```

Makes a [record](../data-model/record.md) from pairs of a key (a `symbol`, or a
`string` naming the key) and its value, a later pair winning over an earlier one
of the same key: `intrinsics.record(@a, 1)` is `{ a: 1 }`, and
`intrinsics.record()` is `{}`. It is the record method
[`.with()`](../data-model/record.md#with) of an empty record.

### `.Any`, `.Array`, and the like

```
.Any :: Class
.Array :: Class
.Breaker :: Class
.Class :: Class
.FileSystem :: Class
.Function :: Class
.InputStream :: Class
.Intrinsics :: Class
.OutputStream :: Class
.Record :: Class
.Terminal :: Class
```

The [classes](./class.md) of those names, for the forms that parsing generates
(the spreads convert with `.Array` and `.Record`). A program reaches them
through [`core:base`](./imports.md#core) instead (`Function` and so on).

### `.iota()`

```
.iota() :: Iota
```

Makes a new [`iota`](./iota.md#making-one), with the next sequence number of the
vat these intrinsics are of. The standard set itself, which no vat has (a
[`core:` source](./imports.md#core)'s own code is evaluated with it), has no
`iota` to make, and a call of it there is the error for a method the object
lacks.

### `.exit`

```
.exit :: Breaker
```

The vat's [exit breaker](./breaker.md#the-exit-breaker), whose `break` ends the
vat's run. The standard set itself, which no vat has, has none, and the getter
there is the error for a getter the object lacks.

### Examples

```console
$ flan
> intrinsics."infix :<:"(1, 2)
true
> intrinsics."infix =="("a", "a")
true
> intrinsics."infix =="(1)
entry3:1:1-24: Method `."infix =="()` takes 2 arguments; got 1.
> intrinsics.pickle(@Count@1, 3)
#Count@1(3)
> intrinsics.array(1, ...[2, 3])
[
  1,
  2,
  3
]
> intrinsics.emptyArray(2)
[
  hole * 2
]
> intrinsics.emptyArray(-1)
entry7:1:23-24: Argument 1 of `.emptyArray()` must not be negative; got `-1`.
> intrinsics.record(@a, 1, "b", 2, @a, 3)
{
  a: 3,
  b: 2
}
> const x = { keywords: { minWidth: 3 }, value: "x" }
> intrinsics.interpolate(["a", "b", "c"], { value: 1 }, x)
"a1bx  c"
```

## The operators call it directly

An operator, a template, a spread, or a pickle, array, or record literal
with an expression in it, calls the intrinsics object's method without
looking up any variable, so what a program binds the name `intrinsics` to
in an inner scope (or any other name) has no bearing on what the operator
does. (At a program's top, `intrinsics` is the prelude's, and may not be
declared again.) In a program's
[AST](../flan/ast/IntrinsicsAst.md), the target of such a call is an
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
