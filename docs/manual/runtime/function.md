Runtime library: functions
==========================

A function is an [`object`](./object.md) that can be called: `f(1, 2)` calls
the function `f` with two arguments (see
[calls](../flan/expressions.md#getter-calls-method-calls-bracket-forms-and-calls)).
There are two sorts: the built-in functions, those of [`core:tty`](./tty.md),
[`core:errors`](./errors.md), and [`core:guards`](./guards.md); and the
functions a program makes, with a [function
expression](../flan/functions.md#functions), each one new when the expression
is evaluated, with an `iota` of its own named after the function if it has a
name.

## The value

A function is an [object](./object.md) of the [class](./class.md)
`Function`, which `.class` yields, and has what every object has. It is a
function by having the method `op ()`, which is what a call calls: an
object without that method cannot be called, and calling one is a
[runtime error](../flan/errors.md#runtime-error-catalog).

A function takes a fixed number of arguments; or, if it declares optional
arguments, a range of numbers of them, from the count of its required
arguments through that plus the count of its optional ones; or, if it declares
a rest argument, at least the count of its required ones. A call with any
other number is a runtime error naming the function (or not, for a function
with no name). A function may also declare
[keyword arguments](../flan/functions.md#keyword-arguments), required or
optional, and a keyword rest argument, which takes the keyword arguments
passed whose keywords the function does not declare, as a record; a call
passing a keyword argument the function does not declare (with no keyword
rest argument), or leaving out a required keyword argument, is a runtime
error too. What a function accepts as
each argument, and what it yields, is the function's own business, stated
where the function is described. A call may produce
[`void`](../flan/evaluation.md#producing-void).

## Methods

Besides [an object's](./object.md#methods):

* `.name :: Symbol` -- The function's name: the name its `fn` gives, the
  name of a built-in function (`@messageOf`), or `@"(anonymous)"` for a function
  with no name.
* `."op ()"(...arguments :: [...Any]) :: Any` -- What a call
  (<code><i>function</i>(<i>arguments</i>)</code>) calls: calls the function
  with the arguments, and yields its result. It takes as many arguments as the
  function does, and the keyword arguments it does. As with any call, the
  arguments may include spreads (`f(...xs)` calls `f` with the elements of
  `xs`), [`?`-marked arguments](../flan/evaluation.md#producing-void), and
  [keyword arguments](../flan/functions.md#keyword-arguments) (`f(1, k: 2)`),
  keyword spreads included (`f(1, ...: opts)`).

```console
$ flan --eval '[errors.messageOf.class.name, errors.messageOf.iota.name, errors.messageOf.iota :<: intrinsics.iota()]'
[
  @Function,
  "messageOf",
  true
]
```

```console
$ fvi --no-read --write-format=debug:compact '(fn (a, b) => [a, b])(...[1, 2])'
[1,2]
```

## Callables

A **callable** is a value which can be called: one which has the method
`op ()`. A function is one; so is an object of a class which defines
`op ()`, or a class with a static `op ()` (see
[getters and operators](../flan/classes.md#getters-and-operators)); and so is
a [forwarder](./vats.md#what-crosses), whose call is a cross-vat call, as
its other methods' are. No value of a data type is one.

A built-in method which takes something to call (an array's
[`map`](../data-model/array.md#map), say) takes any callable, and calls it
as a call does, by its method `op ()`: so a forwarder for a function of
another vat serves as well as the function itself. Its argument's type is
written `Callable`, which names this description, not a class. An argument
which is not a callable is the error a call of it raises,
[`NotCallable`](../flan/errors.md#notcallable), or
[`ObjectLacksMethod`](../flan/errors.md#objectlacksmethod) for an object,
located at the argument, before anything is called.

```console
$ flan --eval 'class Scaler {
  const factor
  constructor(factor :: Int) {}
  public "op ()"(-, x :: Int) :: Int => x * factor
}

=> [1, 2].map(new Scaler(10))'
[
  10,
  20
]

$ flan --eval '[].forEach(5)'
program:1:12: Cannot call a value of class `Int`.
```
