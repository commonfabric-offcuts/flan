Runtime library: functions
==========================

A function is an [`object`](./object.md) that can be called: `f(1, 2)` calls
the function `f` with two arguments (see
[calls](../flan/README.md#getter-calls-method-calls-bracket-forms-and-calls)).
The functions there are today are the built-in ones, which the
[standard global environment](./README.md#the-standard-global-environment)
binds.

## The value

A function is a value of type `object`, and has what every object has. It is
a function by having the method `op ()`, which is what a call calls: an
object without that method cannot be called, and calling one is a
[runtime error](../flan/errors.md#runtime-error-catalog).

A function takes a fixed number of arguments, and a call with any other
number is a runtime error naming the function. What a function accepts as
each argument, and what it yields, is the function's own business, stated
where the function is described. A call may produce
[no value](../flan/README.md#no-value).

## Methods

Besides [an object's](./object.md#methods):

* `.name` -- The function's name, a [`string`](../data-model/string.md). A
  built-in function's name is the name the standard global environment binds
  it under.
* `(<arguments>)` -- Calls the function with the arguments, and yields its
  result. It takes as many arguments as the function does.

```
$ fvi --no-read --write-format=compact 'iota.type; iota.name; iota.iota.sequence'
@object
"iota"
-1
```
