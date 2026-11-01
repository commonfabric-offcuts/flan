Types: `globals`
================

A `globals` value is what the host of an evaluation makes available to it:
the environment variables, the raw arguments of the invocation, and the
arguments handed to the evaluation itself. It is the one type whose content
is defined by the host rather than by the language: `fvi` binds exactly one,
as the variable `globals`, and the [`fvi` manual](../../fvi.md#expressions)
says what it puts there. A library embedding the language builds its own.

A `globals` is for looking inside of, with its accessors, not for carrying
around. It is the first type with no representation in FVAL: it has no
literal syntax, so the parser never produces one, and no output form, so
every writer refuses it. Death before confusion!

## Syntax

There is none. A `globals` cannot be written as a literal, in the
[primitive form](README.md#primitives-and-the-primitive-form) or otherwise,
and `[: /globals: ... :]` is a syntax error like any other unknown primitive
type name.

### Output forms

There are none. Writing a `globals`, or any value which contains one, is a
[runtime error](../errors.md#runtime-error-catalog) in every format, FVAL's
own forms included:

```
$ fvi --no-read 'globals.args; globals' one two
[
  "one",
  "two"
]
fvi: Cannot write a value of type `globals` as FVAL.
```

As the example shows, the refusal is an error for that result and not for
the whole run: the results before it are written.

## Accessors

* `.type` -- `"globals"`.
* `.env` -- The environment variables, as a [`record`](record.md) whose keys
  are the variables' names and whose values are their values, all
  [`string`](string.md)s. As with any record, the keys are in code point
  order, whatever order the host keeps them in.
* `.argv` -- The raw arguments of the invocation, as an [`array`](array.md)
  of strings: the program as the host names it, then every argument exactly
  as given, options and all, in order.
* `.args` -- The arguments handed to the evaluation, as an array of values.
  Which arguments those are, and how each raw argument became a value, is the
  host's business: in `fvi`, they are the command-line arguments after the
  expression, translated per `--args-format`.

A `globals` has no byte format, so `.hash` and `.hashUsing()`, which every
other type supports, are runtime errors on it (``Cannot hash a value of type
`globals`.``), and on any value containing one.

Two `globals` are equal when their three parts are equal.
