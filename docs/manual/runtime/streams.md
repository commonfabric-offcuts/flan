Runtime library: streams
========================

A stream is an [`object`](./object.md) which a program prints to. There are
two, which the
[standard global environment](./README.md#the-standard-global-environment)
binds: `stdout`, the standard output, and `stderr`, the standard error.

```
$ fvi --no-read 'stdout.printStr("Hello!\n")'
Hello!
```

## The value

A stream is a value of type `object`, and has what every object has. What it
prints goes where the evaluating context says its stream is. In `fvi`,
`stdout` and `stderr` are the standard output and standard error of the
process, whatever [output options](../fvi/README.md#printing) are given. A
program embedding the library gives a vat its streams when it makes the vat;
a stream it gives none for is still bound, and printing to it is a runtime
error.

## Methods

Besides [an object's](./object.md#methods):

* `.printStr(<string>)` -- Prints a [`string`](../data-model/string.md)'s
  content as it is: no quotes, no escapes, and nothing added, so no newline
  but one the string has. The argument must be a string, and one with an
  unpaired surrogate is an error, since text is written as UTF-8.
* `.printValue(<value>)`, `.printValue(<value>, <options>)` -- Prints a value
  in a format, and then a newline. With no options, the format is the
  [`debug` form](../formats/debug.md), indented, which writes every value.
  The options are a record, [below](#the-print-options). A value which the
  format cannot write is the format's runtime error, and none of the value
  is printed.

Neither method produces a value (see
[no value](../flan/README.md#no-value)): a call of one is for what it prints.

```
$ fvi --no-read 'stdout.printValue({ a: [1, "x"] })'
{
  a: [
    1,
    "x"
  ]
}

$ fvi --no-read 'stdout.printValue({ a: [1, "x"] }, { format: @fval1, layout: @compact })'
{a:[1,"x"]}

$ fvi --no-read 'stderr.printStr("to the standard error\n")' 2>&1
to the standard error
```

## The print options

The options of `printValue` are a [`record`](../data-model/record.md) with
any of these keys:

| Key        | Value                                                  | With no such key |
|:-----------|:-------------------------------------------------------|:-----------------|
| `format`   | A symbol: `@fval1`, `@fvj1`, `@json`, `@jsonc`, or `@debug` | `@debug`    |
| `layout`   | A symbol: `@compact` or `@simpleIndented`              | `@simpleIndented` |
| `prefixed` | A boolean: whether to write the format's prefix        | `false`          |

* **`format`** names the format: [FVAL1](../formats/fval1/README.md),
  [FVJ1](../formats/fvj1.md), [JSON](../formats/json.md), JSON with comments,
  or the [`debug` form](../formats/debug.md).
* **`layout`** is `@simpleIndented` for the simple indented layout, a member
  to a line, or `@compact` for the compact one, with no whitespace. FVJ1 has
  one layout, so `layout` with the format `@fvj1` is an error.
* **`prefixed`**, when `true`, writes `fval1:` before an FVAL1 value, and the
  JSONC prefix, `// -*- jsonc -*-`, on a line of its own before a `jsonc`
  value, each time one is printed.
  The formats `@fvj1`, `@json`, and `@debug` have no prefix to choose, and
  `prefixed: true` with one of them is an error (FVJ1 text always begins
  `fvj1:`).

An empty record is the same as no options. The defaults are these, and not
those of `fvi`'s `--write-format` option, which concerns the results `fvi`
writes and not what a program prints.

A key other than these three, a value of the wrong type, or a symbol which
names no format or no layout is a
[runtime error](../flan/errors.md#runtime-error-catalog).

The options say what `--write-format` says, in a record. A word of the
option is the symbol of the same name, with a word that has a hyphen written
in camel case: `simple-indented` is `@simpleIndented`.

| `--write-format=`            | Options                                                |
|:-----------------------------|:-------------------------------------------------------|
| `fval1`                      | `{ format: @fval1 }`                                   |
| `fval1:compact`              | `{ format: @fval1, layout: @compact }`                 |
| `fval1:prefixed`             | `{ format: @fval1, prefixed: true }`                   |
| `fval1:compact,prefixed`     | `{ format: @fval1, layout: @compact, prefixed: true }` |
| `fvj1`                       | `{ format: @fvj1 }`                                    |
| `json`                       | `{ format: @json }`                                    |
| `json:compact`               | `{ format: @json, layout: @compact }`                  |
| `jsonc:compact,prefixed`     | `{ format: @jsonc, layout: @compact, prefixed: true }` |
| `debug`                      | `{ format: @debug }`, or `{}`                          |
| `debug:compact`              | `{ format: @debug, layout: @compact }`                 |

```
$ fvi --no-read 'stdout.printValue([1.5, "x"], { format: @jsonc, layout: @compact, prefixed: true })'
// -*- jsonc -*-
[1.5,"x"]

$ fvi --no-read 'stdout.printValue(1, { format: @fvj1, layout: @compact })'
fvi: In method call `.printValue(1, { format: @fvj1, layout: @compact })`: Cannot use the print option `layout` with the format `fvj1`.
```
