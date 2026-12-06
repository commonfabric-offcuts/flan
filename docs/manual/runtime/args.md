Runtime library: `args`, `argv`, and `env`
==========================================

What the host of an evaluation makes available to it, beside its
capabilities: the arguments handed to the evaluation itself, the raw
arguments of the invocation, and the environment variables. The
[import source](./imports.md#cap) `cap:` holds them, as `args`, `argv`, and
`env`, and a program [imports](../flan/README.md#imports) those it uses.
`fvi` provides all three, in every mode, and the
[`fvi` manual](../fvi/README.md#expressions) states what it puts there; so
does `flan`, for the program it runs (see the
[`flan` command](../flan-cmd/README.md#running)). A program embedding the
library provides its own.

## The values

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

Each is data, written and hashed as any value of its type is.

## Examples

From `fvi`:

```
$ fvi --no-read --write-format=compact 'import { args } from cap:; args' one '[2]'
["one","[2]"]

$ fvi --no-read --arg-format=fval1 --write-format=compact 'import { args } from cap:; args' '"one"' '[2]'
["one",[2]]

$ FOO=bar fvi --no-read 'import { env } from cap:; env[@FOO]'
"bar"

$ fvi --no-read 'import { argv } from cap:; argv[1]'
"--no-read"

$ fvi --no-read --write-format=compact 'import { args, argv, env } from cap:; [args.type, argv.type, env.type]'
[@array,@array,@record]
```
