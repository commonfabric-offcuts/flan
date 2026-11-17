Runtime library: `function`
===========================

A `function` is a value that can be called: `f(1, 2)` calls the function
`f` with two arguments and yields its result (see
[calls](../flan/README.md#getter-calls-method-calls-bracket-forms-and-calls)).
The functions there are today are the built-in ones, which the
[standard global environment](./README.md#the-standard-global-environment)
binds.

## The value

A function is an
[identity-bearing object](./README.md#identity-bearing-objects): it is equal
only to itself. `.type` yields `@function`.

A function takes a fixed number of arguments, and a call with any other
number is a
[runtime error](../flan/errors.md#runtime-error-catalog) naming the function.
What a function accepts as each argument, and what it yields, is the
function's own business, stated where the function is described.

## Methods

* `.iota` -- The function's [`iota`](./iota.md), which is its identity:
  `.iota.sequence` is the function's sequence number.
* `.name` -- The function's name, a [`string`](../data-model/string.md). A
  built-in function's name is the name the standard global environment binds
  it under.
* `(<arguments>)` -- Calls the function with the arguments, and yields its
  result. It takes as many arguments as the function does.

```
$ fvi --no-read --write-format=compact 'iota.type; iota.name; iota.iota.sequence'
@function
"iota"
-1
```

## Output forms

The [`debug` form](../formats/debug.md#identity-bearing-objects) writes a
function as `#function(<name>)`. The interchange formats do not write one
(see [identity-bearing objects](./README.md#identity-bearing-objects)).

```
$ fvi --no-read --write-format=debug:compact '[iota, iota.iota]'
[#function(iota),#iota(-1)]
```
