What a program is given
=======================

A program's **global environment** binds no names: a program
[imports](./imports.md#imports) what it uses from the
[import sources](./imports.md), the system's namespaces from `core:`; it
takes its vat's capabilities through the names it uses free, as its vat's
[grant](#the-grant) hands them over; and an evaluating context
binds its own names beside, as `fvi` binds `it`. Every program has the
[universal prelude](./imports.md#the-universal-prelude): imports of the
classes `Any`, `Value`, `Object`, the data types' classes, `Error`, and
`Function`, and of `intrinsics`, which it has without writing them. A
program given on a command line has the
[command-line prelude](./imports.md#the-command-line-prelude) too: imports
of the `core:` namespaces `base`, `dataFormats`, `errors`,
`implementation`, and `tty`. A program
binds names of its own with
[`const` declarations](./declarations.md#const-declarations).

A vat which an evaluating context makes has its **built-in objects**, which its
grant holds, each under its name (beside `args`, `argv`, and `env`; see [the
grant](#the-grant)). One which a program makes, with `vats.make()`,
has only what its maker [grants](./vats.md#the-grant) it. The built-in objects
are:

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
object](../../src/flan-system/skeletons/core/base/Intrinsics.flan), which
each vat has its own of, is what every program has as `intrinsics`.
(`core:intrinsics` holds the standard set, the same in every vat.) The
comparison, arithmetic, and bitwise operators, messages, and the pickle, array,
and record literals with expressions in them call its methods without any name
being looked up (see [Flan AST types](./ast/intrinsics-object.md)), so
a program's binding of the name `intrinsics` does not change what they do. The
vat's own intrinsics hold the vat's [exit
breaker](../../src/flan-system/skeletons/core/base/Breaker.flan#the-exit-breaker),
`intrinsics.exit`, too, which is not in its grant.

The system's namespaces, for general use (what a program reaches for by name, as
opposed to the intrinsics object, which is for the calls that parsing
generates), are the [`core:` import sources](./imports.md#core): `core:base`
holds the built-in
[classes](../../src/flan-system/skeletons/core/base/Class.flan), each by
name; `core:dataFormats` the [data
formats](../../src/flan-system/skeletons/core/dataFormats.flan);
`core:errors` the functions which [render
errors](../../src/flan-system/skeletons/core/errors.flan); `core:guards` the
built-in [guard
constructors](../../src/flan-system/skeletons/core/guards.flan);
`core:implementation` what [the
implementation](../../src/flan-system/skeletons/core/implementation.flan)
says of itself; and `core:tty` the [terminal
palettes](../../src/flan-system/core/tty.flan). Each is a record, the same in
every vat.

```console
$ flan
> stdout.class == base.OutputStream
true
```

## The grant

What a vat is granted is no import source: there is no `cap:`, and no import
reaches a capability. A program gets its [vat's grant](./vats.md#the-grant)
through the names it uses **free**, each bound to the grant's member of that
name. In a vat which a context such as `fvi` or `flan` makes, the grant
holds the vat's [built-in objects](./grant.md), of those
the vat has: `stdin`, `stdout`, `stderr`, `fileSystem`, `terminal`, `vats`, and
`debugger` (`terminal` though it answers as "no terminal" where there is none);
and the run's [`args`, `argv`, and `env`](#args-argv-and-env). So a program of `fvi`'s or
`flan`'s just uses those names. It holds no way to make an `iota`, or the vat's
exit breaker: the intrinsics of the vat the program runs in, which every program
has, hold those
([`intrinsics.iota()`](../../src/flan-system/skeletons/core/base/Intrinsics.flan#iota)
and
[`intrinsics.exit`](../../src/flan-system/skeletons/core/base/Intrinsics.flan#exit)).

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

$ flan
> import { stdout } from cap:
entry1:1:1-27: Cannot import from `cap:`: no such source.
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

## Nothing without an import

A program's global environment binds no names: a program which uses a data
format or a class imports it, except for the names of its preludes: the
[universal prelude](./imports.md#the-universal-prelude) in every program, and the
[command-line prelude](./imports.md#the-command-line-prelude) in a program given on a
command line; and a name its vat grants, which it takes through the names
it uses free ([above](#the-grant)). A name a program uses without
importing, declaring, or being granted it (or having it from a prelude) is
an unbound variable, and for a few names (`core`, `iota`, `exit`, and so
on), the error says what to use instead. Here the program is read from
stdin (`flan -`), so it is a program from a file, and has only the
universal prelude:

```console
$ echo 'dataFormats' | flan -
stdin:1:1-11: Unbound variable: `dataFormats`.

$ echo 'stdout.printStr("granted\n")' | flan -
granted
```

## `args`, `argv`, and `env`

What the host of an evaluation makes available to it, beside its capabilities:
the arguments handed to the evaluation itself, the raw arguments of the
invocation, and the environment variables. The host puts them in the
[grant](#the-grant) of the vat which it makes, as `args`, `argv`,
and `env`, and a program uses those it wants by name. `fvi` provides all three,
in every mode, and the [`fvi` manual](../tools/fvi.md#expressions) states
what it puts there; so does `flan`, for the program it runs (see the [`flan`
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
