Runtime library: `globals`
==========================

`globals` is what the host of an evaluation makes available to it: the
environment variables, the raw arguments of the invocation, and the arguments
handed to the evaluation itself. `fvi` binds exactly one, as the variable
`globals`, in every mode, and the [`fvi` manual](../fvi.md#expressions) says
what it puts there. A program embedding the library builds its own.

## The value

A `globals` is a [runtime value](./README.md#runtime-values): an
[`instance`](../language/datatypes/instance.md) whose tag is the placeholder
`Globals@1` (see the section on the reserved namespace, which is not yet
designated) and whose payload is a record of three fields, in record order:

* `args` -- The arguments handed to the evaluation, as an
  [`array`](../language/datatypes/array.md) of values. Which arguments those
  are, and how each raw argument became a value, is the host's business: in
  `fvi`, they are the command-line arguments after the expression, each
  translated per [`--arg-format`](../fvi.md#arguments).
* `argv` -- The raw arguments of the invocation, as an array of
  [`string`](../language/datatypes/string.md)s: the program as the host names
  it, then every argument exactly as given, options and all, in order.
* `env` -- The environment variables, as a
  [`record`](../language/datatypes/record.md) whose keys are the variables'
  names and whose values are their values, all strings. As with any record,
  the keys are in code point order, whatever order the host keeps them in.

So `.type` is `"instance"`, `.tag` is `"Globals@1"`, and `.payload` is that
record. Two `globals` are equal when their payloads are equal, as instances
are; an ordinary instance written as `[: Globals@1: { ... } :]` with the same
payload compares equal too, but is not a runtime value, and is written and
hashed like any other instance.

## Accessors

Beyond an instance's `.type`, `.tag`, and `.payload`, a `globals` has a
shortcut accessor for each payload field:

* `.args` -- The same as `.payload["args"]`.
* `.argv` -- The same as `.payload["argv"]`.
* `.env` -- The same as `.payload["env"]`.

As a runtime value, a `globals` cannot be written in any format or hashed:
see [Runtime values](./README.md#runtime-values).

## Examples

From `fvi`:

```
$ fvi --no-read --write-format=compact 'globals.type; globals.tag'
"instance"
"Globals@1"

$ fvi --no-read --write-format=compact 'globals.args' one '[2]'
["one","[2]"]

$ fvi --no-read --arg-format=fval1 --write-format=compact 'globals.args' '"one"' '[2]'
["one",[2]]

$ FOO=bar fvi --no-read 'globals.env["FOO"]'
"bar"

$ fvi --no-read 'globals.argv[1]'
"--no-read"

$ fvi --no-read 'globals.args; globals' one
[
  "one"
]
fvi: Cannot write the runtime value `globals` as FVAL.
```

As the last example shows, the refusal is an error for that result and not
for the whole run: the results before it are written.
