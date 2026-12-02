Runtime library: functions
==========================

A function is an [`object`](./object.md) that can be called: `f(1, 2)` calls
the function `f` with two arguments (see
[calls](../flan/README.md#getter-calls-method-calls-bracket-forms-and-calls)).
There are two sorts: the built-in function `iota`, which the
[standard global environment](./README.md#the-standard-global-environment)
binds, and the functions a program makes, with a
[function expression](../flan/README.md#functions), each one new when the
expression is evaluated, with an `iota` of its own named after the
function if it has a name.

## The value

A function is a value of type `object`, and has what every object has. Its
[class](./class.md), which `.class` yields, is `core.Function`. It is
a function by having the method `op ()`, which is what a call calls: an
object without that method cannot be called, and calling one is a
[runtime error](../flan/errors.md#runtime-error-catalog).

A function takes a fixed number of arguments; or, if it has optional
parameters, a range of numbers of them, from the count of its required
parameters through that plus the count of its optional ones; or, if it has a
rest parameter, at least the count of its required ones. A call with any
other number is a runtime error naming the function (or not, for a function
with no name). What a function accepts as
each argument, and what it yields, is the function's own business, stated
where the function is described. A call may produce
[no value](../flan/README.md#no-value).

## Methods

Besides [an object's](./object.md#methods):

* `(<arguments>)` -- Calls the function with the arguments, and yields its
  result. It takes as many arguments as the function does.
* `.apply(<array>)` -- Calls the function with the elements of the array as
  the arguments, in order, and yields its result, or produces no value where
  the call produces none: `f.apply([1, 2])` is the call `f(1, 2)`. The
  function checks the count, as for any call. The argument must be an array,
  and it may not have a hole, since a hole is no argument; either is a
  [runtime error](../flan/errors.md#runtime-error-catalog).

```
$ fvi --no-read --write-format=compact 'iota.type; iota.iota.name; iota.iota.sequence < 0'
@object
"iota"
true
```

```
$ fvi --no-read --write-format=debug:compact 'iota.apply([])'
#iota(0)
```
