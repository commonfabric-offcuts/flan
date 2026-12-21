Runtime library: `args`, `argv`, and `env`
==========================================

What the host of an evaluation makes available to it, beside its
capabilities: the arguments handed to the evaluation itself, the raw
arguments of the invocation, and the environment variables. A vat's
[grant](./imports.md#the-grant) holds them, as `args`, `argv`, and `env`,
and a program uses those it wants by name.
`fvi` provides all three, in every mode, and the
[`fvi` manual](../fvi/README.md#expressions) states what it puts there; so
does `flan`, for the program it runs (see the
[`flan` command](../flan-cmd/README.md#running)). A program embedding the
library provides its own.

## The values

* `args :: [...Any]` -- The arguments handed to the evaluation, as an
  [`array`](../../../src/flan-system/skeletons/core/base/Array.flan) of values.
  Which arguments those are, and how each raw argument became a value, is the
  host's business: in `fvi`, they are the command-line arguments after the
  expression, each translated per [`--arg-format`](../fvi/README.md#arguments);
  in `flan`, the arguments after the program, each a `string`.
* `argv :: [...String]` -- The raw arguments of the invocation, as an array of
  [`string`](../../../src/flan-system/skeletons/core/base/String.flan)s: the
  program as the host names it, then every argument exactly as given, options
  and all, in order.
* `env :: Record` -- The environment variables, as a
  [`record`](../../../src/flan-system/skeletons/core/base/Record.flan) whose
  keys are the variables' names and whose values are their values, all strings.
  As with any record, the keys are in code point order, whatever order the host
  keeps them in.

Each is data, written and hashed as any value of its type is.

## Examples

From `flan`, and, for arguments read as FVAL1, from `fvi`:

```console
$ flan --eval 'args' one '[2]'
[
  "one",
  "[2]"
]

$ fvi --no-read --arg-format=fval1 --write-format=compact 'args' '"one"' '[2]'
["one",[2]]

$ FOO=bar flan --eval 'env[@FOO]'
"bar"

$ flan --eval 'argv[1]'
"--eval"

$ flan
> args.class.name
@Array
> argv.class.name
@Array
> env.class.name
@Record
```
