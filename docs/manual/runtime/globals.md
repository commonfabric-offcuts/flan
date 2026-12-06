Runtime library: `globals`
==========================

`globals` is what the host of an evaluation makes available to it: the
environment variables, the raw arguments of the invocation, and the arguments
handed to the evaluation itself. `fvi` binds exactly one, as the variable
`globals`, in every mode, and the [`fvi` manual](../fvi/README.md#expressions)
states what it puts there; so does `flan`, for the program it runs (see the
[`flan` command](../flan-cmd/README.md#running)). A program embedding the
library builds its own. A program may also
[import](../flan/README.md#imports) its three fields from the
[import source](./imports.md#cap) `cap:`, as `args`, `argv`, and `env`.

## The value

A `globals` is a [runtime value](./README.md#runtime-values): an
[`instance`](../data-model/instance.md) whose tag is `core.Globals`
(in the `core.` namespace the standard execution environment reserves by
convention; with no version, the form for a tag outside interchange, since a
globals is not for interchange) and
whose payload is a record of three fields, in record order:

* `args` -- The arguments handed to the evaluation, as an
  [`array`](../data-model/array.md) of values. Which arguments
  those are, and how each raw argument became a value, is the host's business:
  in `fvi`, they are the command-line arguments after the expression, each
  translated per [`--arg-format`](../fvi/README.md#arguments); in `flan`, the
  arguments after the program, each a `string`.
* `argv` -- The raw arguments of the invocation, as an array of
  [`string`](../data-model/string.md)s: the program as the host
  names it, then every argument exactly as given, options and all, in order.
* `env` -- The environment variables, as a
  [`record`](../data-model/record.md) whose keys are the variables'
  names and whose values are their values, all strings. As with any record,
  the keys are in code point order, whatever order the host keeps them in.

So `.type` is `@instance`, `.tag` is `@core.Globals`, and `.payload` is
that record. Two `globals` are equal when their payloads are equal, as
instances are, and an instance written in a program as
`#core.Globals { ... }` with the same payload is the same value: equal
to it, written the same way in the `debug` form, and with the same hash.

## Methods

Beyond an instance's `.type`, `.tag`, and `.payload`, a `globals` has a
shortcut getter for each payload field:

* `.args` -- The same as `.payload["args"]`.
* `.argv` -- The same as `.payload["argv"]`.
* `.env` -- The same as `.payload["env"]`.

### Output forms

Writing a `globals` as FVAL1 is an error, since its tag `core.Globals`, having
no version, is outside the [type tag syntax](../data-model/README.md#tags); the
[`debug` form](../formats/debug.md) writes it as the instance it is, in either
layout:

```
$ fvi --no-read 'globals'
Cannot write the instance tag `core.Globals` as FVAL1.

$ fvi --no-read --write-format=debug 'globals' one
#core.Globals {
  args: [
    "one"
  ],
  argv: [
    ...,
    "--no-read",
    "--write-format=debug",
    "globals",
    "one"
  ],
  env: {
    ...
  }
}
```

(The second example's `argv[0]` and `env` are elided; they depend on the host.)
Writing it as [JSON](../formats/json.md) is an error, as it is for every
instance, and so is writing it as [FVJ1](../formats/fvj1.md), for its tag, as it
is for FVAL1.

## Examples

From `fvi`:

```
$ fvi --no-read --write-format=compact 'globals.type; globals.tag'
@instance
@core.Globals

$ fvi --no-read --write-format=compact 'globals.args' one '[2]'
["one","[2]"]

$ fvi --no-read --arg-format=fval1 --write-format=compact 'globals.args' '"one"' '[2]'
["one",[2]]

$ FOO=bar fvi --no-read 'globals.env["FOO"]'
"bar"

$ fvi --no-read 'globals.argv[1]'
"--no-read"

$ fvi --no-read 'globals.hash(@fid1).type'
@hash

$ fvi --no-read --write-format=fvj1 'globals'
Cannot write the instance tag `core.Globals` as FVJ1.
```
