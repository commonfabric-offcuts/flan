Runtime library: command-line options
=====================================

`core:options` parses a command's arguments against a description of its
options, as `fvi` and `flan` parse theirs: the POSIX utility syntax, with
GNU long options, each option's value attached to it. It holds one
function:

* <code>parse(<i>description</i>, <i>args</i>)</code>: the options and the
  positional arguments of _args_, an array of strings, by _description_ (see
  [below](#the-description)); and if they are not as described, an error
  (see [problems](#problems)).

```console
$ flan
> import { parse } from core:options
> const description = {
|   options: {
|     count:   { long: "count", short: "n", takes: "a number" },
|     verbose: { long: "verbose", repeat: @all, short: "v" }
|   }
| }
> parse(description, ["-vv", "--count=3", "file.txt", "-x"])
{
  args: [
    "file.txt",
    "-x"
  ],
  options: {
    count: "3",
    verbose: 2
  }
}
```

Its [reference page](../../../src/flan-system/core/options.flan) is made from
its source. It is written in Flan, as [system
Flan](../../../src/flan-system/README.md), the same for every implementation,
and it is pure: what it gives depends only on its arguments. A program imports
it from its [import source](./imports.md#sources-written-in-flan),
`core:options`, which each vat makes its own of.

## The arguments

The arguments are read in order, as options until the options end, and the
rest are the **positional arguments**:

* <code>--<i>name</i></code> is the long option _name_, and
  <code>--<i>name</i>=<i>value</i></code> the same with a value, everything
  after the first `=` (which may be empty, or hold `=`s of its own).
* <code>-<i>x</i></code> is the short option _x_, a single character. Short
  options which take no value may share one word, `-abc` being `-a -b -c`; one
  which takes a value takes the rest of the word as it, `-ofile` being `-o`
  with the value `file`, so it ends the word.
* `--` ends the options, and is not an argument itself; so does any word
  which is not an option word, which is the first positional argument:
  a word not beginning with `-`, or `-` alone (by custom, stdin). Every word
  after it is positional, even one which looks like an option.

A value is only ever attached to its option, in its word: `--out file` is the
option `--out` with no value, then the positional argument `file` (or, for
an option which needs a value, an error). There are no abbreviations of long
names: `--verb` is not `--verbose`. Any other word beginning with `-` is an
option word, and an unknown option if the description has no such option, a
negative number included: `-1` is the short option `1`. A positional
argument beginning with `-` follows a `--`.

### Options which stop the parsing

An option whose description has `stops: true`, as `--help` and `--version`
usually do, ends the parsing where it is reached, in order: the options
before it are read as ever (and a problem among them is thrown), and
nothing after it is read, not even the rest of its own word, if it is in a
cluster of short options. The words after it are the result's `args`, as
they are, and the [conflicts](#the-description) are not checked. After the
first positional argument, or after `--`, it is an argument like any
other. This is the common rule among option parsers (`flan`'s, and GNU's
utilities' and Go's `flag` package's, for instance): `--help` works
whatever follows it, and a mistake before it is still reported.

```console
$ flan
> import { parse } from core:options
> const description = {
|   options: {
|     help:    { long: "help", short: "h", stops: true },
|     out:     { long: "out", short: "o", takes: "a path" },
|     version: { long: "version", stops: true }
|   }
| }
> parse(description, ["-ofile", "--help", "--bogus"])
{
  args: [
    "--bogus"
  ],
  options: {
    help: true,
    out: "file"
  }
}
> parse(description, ["--version", "--help"])
{
  args: [
    "--help"
  ],
  options: {
    version: true
  }
}
> parse(description, ["file", "--help"])
{
  args: [
    "file",
    "--help"
  ],
  options: {}
}
```

## The description

A description is a record:

* `options`: a record of the options, each its own description (below), by
  its **key**, a symbol, which the [result](#the-result) gives it by. Required.
* `conflicts`: an array of pairs of keys, `[@a, @b]`, each pair two options
  which may not both be given. Optional; `[]` by default.

An option's description is a record:

| Key | What it is |
|:----|:-----------|
| `long` | Its long name, a `string`: a name for <code>--<i>name</i></code>, neither empty, nor beginning with `-`, nor holding `=`. |
| `short` | Its short name, a one-character `string` for <code>-<i>x</i></code>, neither `-` nor `=`. |
| `takes` | What it takes, if it takes a value: a `string` naming the value as a message reads it (`"a path"`, in ``` `--out` needs a path.```). An option with no `takes` is a **flag**, which takes none. |
| `optional` | `true` if its value may be left off, the option then given with no value. Only with `takes`; `false` by default. |
| `empty` | `true` if an empty value (`--name=`) is a value: otherwise, it is no value. Only with `takes`; `false` by default. |
| `choices` | The values it takes, a non-empty array of `string`s: any other is an error. Only with `takes`; any value by default. |
| `repeat` | What it means for it to be given more than once: `@error` (the default), an error; `@last`, the last value counts; or `@all`, every one counts. |
| `stops` | `true` if it ends the parsing where it is reached (see [options which stop the parsing](#options-which-stop-the-parsing)); `false` by default. |

It has a `long`, a `short`, or both, and no other keys, and no two options
have the same `long` or the same `short`. A description which is not as
described here, or arguments which are not an array of strings, are a
[wrong argument](../../flan/errors.md#argnotwellformed) to `parse()`, an error
of the program rather than of its user:

```console
$ flan
> import { parse } from core:options
> parse({ options: { all: { short: "all" } } }, [])
entry2:1:1-49: Argument 1 of `parse()` must be an options description: Option `all`'s `short` is not one character.
```

## The result

`parse()` gives a record of:

* `options`: a record of the options given, each by its key, with:
  * for a flag, `true`, or with `repeat: @all`, how many times it was given;
  * for an option which takes a value, its value, a `string` (with
    `repeat: @all`, an array of its values, in order), or `true` if it was
    given with no value, as `optional` allows.

  An option not given is absent: a program gives its default with `??`
  (`options[@count] ?? "1"`).
* `args`: the positional arguments, an array of strings, in order; or,
  where an option [stopped the parsing](#options-which-stop-the-parsing),
  the words after it.

```console
$ flan
> import { parse } from core:options
> const description = {
|   options: {
|     debug: { long: "debug", optional: true, takes: "a topic" },
|     input: { long: "input", repeat: @all, short: "i", takes: "a path" },
|     quiet: { long: "quiet", repeat: @last, short: "q" }
|   }
| }
> parse(description, ["-qia", "--input=b", "--debug", "-q", "--", "-z"])
{
  args: [
    "-z"
  ],
  options: {
    debug: true,
    input: [
      "a",
      "b"
    ],
    quiet: true
  }
}
```

## Problems

Arguments which are not as described are an error of the command's user, thrown
as an [`Error`](../../../src/flan-system/skeletons/core/base/Error.flan) with
one of these problems, of the system's (in the [errors
catalog](../../flan/errors.md#runtime-error-catalog)), whose messages are the
ones `fvi` and `flan` print for the same mistakes. The first is thrown as the
arguments are read, in order; once every argument has been read (unless an
option [stopped the parsing](#options-which-stop-the-parsing)), the conflicts
are checked, in the order the description gives them. The error is located at
the call of `parse()`, as a built-in function's is. An option is named in a
problem as the argument spells it, `--out` or `-o`, but in a conflict, where it
is named by its long name if it has one.

| Problem | Message | When |
|:--------|:--------|:-----|
| `CommandOptionUnknown { arg }` | ``Unknown option: --bogus=1`` | A word naming no option: _arg_ is the word, value and all; in a cluster of short options, the unknown one, `-x`. |
| `CommandOptionNeedsValue { option, needs }` | `` `--out` needs a path.`` | No value, or an empty one which it does not take; _needs_ is its `takes`. |
| `CommandOptionTakesNoValue { option, choices? }` | `` `--quiet` takes no value.`` | A value, given to a flag. |
| | `` `--debug` takes no value, or `docs`.`` | A value not among the `choices` of an option whose value is `optional`. |
| `CommandOptionNotAChoice { option, value, choices }` | `` `--mode` takes `on`, `off`, or `auto`.`` | A value not among the `choices` of an option which needs one. |
| `CommandOptionRepeated { option }` | ``Cannot repeat `--out`.`` | An option given again, with `repeat: @error`. |
| `CommandOptionsConflict { option1, option2 }` | ``Cannot combine `--out` with `--append`.`` | Both options of a pair in `conflicts`, named in the pair's order. |

A program reports the message as it likes; `fvi` and `flan` begin it with
their names, and end with a line pointing to `--help`. `parse()` checks
only what the description says: a value's form (a number, say), and
anything which depends on more than one option's value, are the program's
to check after it.

```console
$ flan
> import { parse } from core:options
> const description = {
|   conflicts: [[@out, @append]],
|   options:   {
|     append: { long: "append", takes: "a path" },
|     out:    { long: "out", short: "o", takes: "a path" }
|   }
| }
> parse(description, ["--out"])
entry3:1:1-29: `--out` needs a path.
> parse(description, ["-oa", "--append=b"])
entry4:1:1-41: Cannot combine `--out` with `--append`.
> try { => parse(description, ["--out"]) } catch (e) { => e.problem }
#core.problem.CommandOptionNeedsValue@1 {
  needs: "a path",
  option: "--out"
}
```

## The value

`core:options` is a
[`record`](../../../src/flan-system/skeletons/core/base/Record.flan), made in
each vat whose programs import it, the first time one does, of that vat's own
[functions](../../../src/flan-system/skeletons/core/base/Function.flan): `parse`, in two vats, is two functions, which give
the same results.
