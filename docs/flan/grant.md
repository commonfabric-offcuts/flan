What a program is given
=======================

A program's **global environment** binds no names: a program
[imports](./imports.md#imports) what it uses from the [import
sources](./imports.md), the system's namespaces from `core:`; it takes its vat's
capabilities through the names it uses free, as its vat's [grant](#the-grant)
hands them over; and an evaluating context binds its own names beside, as `fvi`
binds `it`. Every program has the [universal
prelude](./imports.md#the-universal-prelude): imports of the classes `Any`,
`Value`, `Object`, the data types' classes, `Error`, and `Function`, and of
`intrinsics`, which it has without writing them. A program given on a command
line has the [command-line prelude](./imports.md#the-command-line-prelude) too:
imports of the `core:` namespaces `base`, `dataFormats`, `errors`,
`implementation`, and `tty`. A program binds names of its own with [`const`
declarations](./declarations.md#const-declarations).

A name which a program uses without importing, declaring, or being granted it
(or having it from a prelude) is an unbound variable, and for a few names
(`core`, `iota`, `exit`, and so on), the error says what to use instead. Here
the program is read from stdin (`flan -`), so it is a program from a file, and
has only the universal prelude:

```console
$ echo 'dataFormats' | flan -
(stdin):1:1-11: Unbound variable: `dataFormats`.

$ echo 'stdout.printStr("granted\n")' | flan -
granted
```

## The grant

What a vat is **granted** is fixed when the vat is made: capabilities, which let
a program act on the world outside its vat (print, read, open files), and data.
A program takes it through the names it uses **free**, those it neither declares
nor imports, in `main` and its other functions as in its top-level code. Each is
bound to the grant's entry of that name, as a constant declared around the whole
program is, so what the program declares hides an entry of the same name.

* A free name which the grant has no entry for is an [unbound
  variable](./errors.md#unboundvariable), an error of `vats.make()`,
  whatever kind of program it is.
* The grant is a record, and anything else is an error of `vats.make()`. One
  which is left out is the same as an empty one.
* An entry's key may be any string, since [any string may be a
  name](./expressions.md#expressions). One which no free name of the
  program has is no harm, and the program cannot reach its value.

No grant is reachable any other way: what a vat is granted is no import source,
there is no `cap:`, and no import reaches a capability. A vat's exit breaker is
not granted, and neither is a way to make an `iota`: every vat has its own of
both, in its intrinsics,
[`intrinsics.exit`](../../src/flan-system/skeletons/core/base/Intrinsics.flan#exit),
which ends that vat, and
[`intrinsics.iota()`](../../src/flan-system/skeletons/core/base/Intrinsics.flan#iota).

```console
$ flan
> import { stdout } from cap:
(entry #1):1:1-27: Cannot import from `cap:`: no such source.
```

Here two vats are each granted what their programs use:

```console
$ flan
> const program = dataFormats.flanCode.parse("=> config[@n] * 2")
> vats.make(program, grant: { config: { n: 21 }, other: 1 }).init()
42
> vats.make(program, grant: { n: 21 })
(entry #3):1:1-36: Unbound variable: `config`.
> const withMain = dataFormats.flanCode.parse("fn main(x) => x * factor")
> vats.make(withMain, grant: { factor: 10 }).init(5)
50
```

## Which vat is granted what

* In a vat which a context such as `fvi` or `flan` makes, the grant holds the
  vat's [built-in objects](#the-built-in-objects), of those the vat has, and the
  run's [`args`, `argv`, and `env`](#args-argv-and-env). So a program of `fvi`'s
  or `flan`'s just uses those names.
* In a vat which a program makes, with
  [`vats.make()`](../../src/flan-system/skeletons/core/base/Vats.flan#make), it
  holds what the maker gives, and nothing else. All of its entries, the ones the
  program does not use included, [cross into the vat](./vats.md#what-crosses) as
  the vat is made, which runs no code of the maker's. The vat can call an object
  of the maker's own only [while the maker is not
  waiting](./vats.md#runs-are-synchronous) on it, so one which stands for a
  capability is best in a third vat.

```console
$ fvi --no-read --arg-format=fval1 'args
stdout.class.name' '[1, 2]'
[
  [
    1,
    2
  ]
]
@OutputStream
```

A program embedding the `flan` library which makes a vat hands it an import
resolution, which says what each source holds, the host facilities it grants,
and any data or custom grant entries, and must: a vat has no default, so it can
resolve only what it is handed. Each vat made with a resolution constructs its
own built-in capability objects (`stdout`, `stderr`, `stdin`, `fileSystem`,
`terminal`, `vats`, and `debugger`) from those facilities, alongside any data or
mock entries in the resolution's grant, so the same resolution can serve any
number of vats, each with its own objects and `iota`s.

Authority this way, only from what a program is handed, is the
object-capability model's (see the Flan chapter's
[references](./README.md#references)).

## The built-in objects

A vat which an evaluating context makes has its **built-in objects**, which its
grant holds, each under its name:

| Name         | What it is |
|:-------------|:-----------|
| `stdout`     | An output stream: [the standard output](../../src/flan-system/skeletons/core/base/OutputStream.flan), where the context has one |
| `stderr`     | An output stream: [the standard error](../../src/flan-system/skeletons/core/base/OutputStream.flan), where the context has one |
| `stdin`      | An input stream: [the standard input](../../src/flan-system/skeletons/core/base/InputStream.flan), where the context has one |
| `fileSystem` | An object: [the file system](../../src/flan-system/skeletons/core/base/FileSystem.flan), where the context gives one |
| `terminal`   | An object: [the terminal](../../src/flan-system/skeletons/core/base/Terminal.flan), always (answering as "no terminal" where the context gives none) |
| `vats`       | An object: [the capability to make vats](./vats.md), where the context grants it |
| `debugger`   | An object: [the capability which shows objects' state](../../src/flan-system/skeletons/core/base/Debugger.flan), where the context grants it |

The [intrinsics
object](../../src/flan-system/skeletons/core/base/Intrinsics.flan), which each
vat has its own of, is what every program has as `intrinsics`.
(`core:intrinsics` holds the standard set, the same in every vat.) The
comparison, arithmetic, and bitwise operators, messages, and the pickle, array,
and record literals with expressions in them call its methods without any name
being looked up (see [Flan AST types](./ast/intrinsics-object.md)), so a
program's binding of the name `intrinsics` does not change what they do. The
vat's own intrinsics hold the vat's [exit
breaker](../../src/flan-system/skeletons/core/base/Breaker.flan#the-exit-breaker),
`intrinsics.exit`, too, which is not in its grant.

## `args`, `argv`, and `env`

What the host of an evaluation makes available to it, beside its capabilities,
is data: the arguments handed to the evaluation itself, the raw arguments of the
invocation, and the environment variables. The host puts them in the
[grant](#the-grant) of the vat which it makes, as `args`, `argv`, and `env`, and
a program uses those it wants by name. `fvi` provides all three, in every mode,
and the [`fvi` manual](../tools/fvi.md#expressions) states what it puts there;
so does `flan`, for the program it runs (see the [`flan`
command](../tools/flan.md#running)). A program embedding the library provides
its own.

### The values

* `args :: [...Any]` -- The arguments handed to the evaluation, as an
  [`array`](../../src/flan-system/skeletons/core/base/Array.flan) of values.
  Which arguments those are, and how each raw argument became a value, is the
  host's business: in `fvi`, they are the command-line arguments after the
  expression, each translated per
  [`--arg-format`](../tools/fvi.md#arguments); in `flan`, the arguments after
  the program, each a `string`.
* `argv :: [...String]` -- The raw arguments of the invocation, as an array of
  [`string`](../../src/flan-system/skeletons/core/base/String.flan)s: the
  program as the host names it, then every argument exactly as given, options
  and all, in order.
* `env :: Record` -- The environment variables, as a
  [`record`](../../src/flan-system/skeletons/core/base/Record.flan) whose
  keys are the variables' names and whose values are their values, all strings.
  As with any record, the keys are in code point order, whatever order the host
  keeps them in.

Each is data, written and hashed as any value of its type is.

### From the command line

`fvi` and `flan` make these from the command-line arguments and the environment
variables of the process, which are bytes:

* Each argument, and each variable's name and value, is decoded as UTF-8. Bytes
  which are not well-formed UTF-8 are no error there, unlike in text read from
  a file or stdin: each maximal subpart of an ill-formed sequence becomes one
  `U+FFFD` (the replacement character), as the Unicode Standard recommends (see
  the [references](#references)). So the byte `ff`, which begins no character,
  is one `U+FFFD`, and so is `e2 82`, a character's encoding cut short; `c0 80`,
  an overlong form, and `ed a0 80`, which would encode a surrogate, are one for
  each of their bytes.
* What `fvi` and `flan` read from their arguments, they read from that text: an
  option and its value, a program, an argument which `fvi`'s
  [`--arg-format`](../tools/fvi.md#arguments) parses, and a path, which then
  names the file whose name is that text in UTF-8 (so a file whose name is not
  well-formed UTF-8 cannot be named).
* A variable whose name is not well-formed UTF-8, or is longer than a record key
  may be (1,024 code points, the limit of a
  [`symbol`](../../src/flan-system/skeletons/core/base/Symbol.flan#overview-and-semantics)),
  is left out of `env`, as if it were not there. Nothing is reported.
* On macOS, the process's environment has the variable
  `__CF_USER_TEXT_ENCODING` in it even where `fvi` or `flan` is started with
  none (as by `env -i`), and so `env` has it too: the system's CoreFoundation
  library, with which Node, this implementation's engine, is linked, adds it to
  the environment as the process starts.

```console
$ fvi --no-read --write-format=compact 'args' $'\xff' $'a\xe2\x82b' $'\xed\xa0\x80'
["�","a�b","���"]

$ FOO=$'p\xffq' flan --eval 'env[@FOO]'
"p�q"
```

### Examples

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

## References

* The Unicode Standard,
  [chapter 3](https://www.unicode.org/versions/latest/core-spec/chapter-3/)
  section 3.9 (Unicode Encoding Forms), "U+FFFD Substitution of Maximal
  Subparts": the maximal subpart of an ill-formed subsequence (definition D93b),
  and the practice of replacing each with one `U+FFFD`, by which `fvi` and
  `flan` decode their arguments and environment.
