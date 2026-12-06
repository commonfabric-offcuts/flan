Runtime library: import sources
===============================

A program [imports](../flan/README.md#imports) names from **sources**, each
written `<scheme>:<path>`: `import { json } from core:dataFormats` binds
`json` to what the source `core:dataFormats` binds under that name. What
sources there are, and what each binds, is up to the context which prepares
the program for evaluation; each source is a `record` of its bindings, by
name, and an import is `const <name> = <source>[@<key>]` for each name it
imports, bound around the program's body (in the AST, the imports are the
[`Program`](../flan/ast.md#program) node's). A source, or a name, which the
context does not have is an error when the program is prepared, before
anything is evaluated (see [Errors](#errors)).

There are two schemes:

* **`core:`**, the system's namespaces, which hold only values that are the
  same in every [vat](./README.md#vats), so that they can be shared across
  vats. They convey no authority.
* **`cap:`**, the vat's **capabilities**: what lets a program act on the world
  outside it (print, read, open files, end the run), and anything else of
  the vat's own (its sequence of `iota`s, its arguments). What a context puts
  there is up to it: a context which gives a program fewer capabilities, or
  stand-ins for them (a test's mock of `stdout`, say), does so through
  `cap:`.

## `core:`

The `core:` sources, each a namespace:

| Source             | What it binds |
|:-------------------|:--------------|
| `core:base`        | The built-in [classes](./class.md), each by name: `Base`, `Breaker`, `Class`, `FileSystem`, `Function`, `InputStream`, `Intrinsics`, `OutputStream`, and `Terminal` |
| `core:dataFormats` | The [data formats](./data-formats.md), each by name: `debug`, `flanCode`, `fval1`, `fvj1`, `json`, `jsonc`, and `string` |
| `core:tty`         | [Terminal palettes](./tty.md): `defaultPalettes`, and the functions `modeOf`, `overlayPalette`, and `resolvePalette` |
| `core:intrinsics`  | `intrinsics`: the [intrinsics](./intrinsics.md) the program is prepared with |

The naked scheme, `core:`, binds those namespaces, each under its name
(`base`, `dataFormats`, `tty`, and `intrinsics`), each the record its own
source is, and nothing else. It may later be split up.

```
$ flan --eval 'import { iota, stdout } from cap:
import { Function } from core:base
import { json } from core:dataFormats

json.write(stdout, ["a", true], layout: @compact)
=> iota.class == Function'
["a",true]
true

$ flan --eval 'import { dataFormats, tty } from core:
import { fval1 } from core:dataFormats

=> [dataFormats[@fval1] :==: fval1, tty[@modeOf]("#ffffff")]'
[
  true,
  @light
]
```

The functions of `core:tty` are [built-in objects](./README.md#vats) of
their own, shared by every vat, as the classes are.

## `cap:`

The naked scheme, `cap:`, is the one capability source. In a vat which a
context such as `fvi` or `flan` makes, it binds the vat's
[built-in objects](./README.md#the-global-environment), of those the vat
has: `stdin`, `stdout`, `stderr`, `fileSystem`, `exit`, `iota`, and
`terminal` (`iota` because each vat numbers its `iota`s with its own
sequence, and `terminal` though it answers as "no terminal" where there is
none); and the run's [`args`, `argv`, and `env`](./args.md).

```
$ fvi --no-read --arg-format=fval1 'import { args, iota } from cap:
args
iota.class.name' '[1, 2]'
[
  [
    1,
    2
  ]
]
@Function
```

A program embedding the `flan` library which makes a vat hands it an import
resolution, which says what each source holds: `cap:` is whatever record
the embedder gives (a mock `stdout` which collects what is printed, say, or
none of the capabilities at all), and the vat adds to it what mints
identities from the vat's own sequence, `iota`, and `fileSystem` if the
embedder gives it a way to open files. The same resolution can serve any
number of vats, each with its own `iota`s.

## Which context offers which sources

* **`fvi` and `flan`** programs may import from every `core:` source and from
  `cap:`.
* A **system Flan** module (the implementation's own Flan code) may import
  from the `core:` sources only, never `cap:`: its functions are pure
  functions of their arguments, and need no capabilities.
* A program prepared by a program embedding the library has the `core:`
  sources and whatever sources the embedder gives, such as a vat's `cap:`.

A context may offer more later: sources of more schemes (files, packages).

## Nothing without an import

A program's global environment binds no names: a program which uses
`stdout`, a data format, or a class imports it, except for the names of the
[command-line prelude](#the-command-line-prelude) in a program given on a
command line. A name a program uses without importing or declaring it (or
having it from the prelude) is an unbound variable, and for a name which a
source binds (`stdout`, `iota`, `intrinsics`, and so on), the error says how
to import it. Here the program is read from stdin (`flan -`), so it is a
program from a file, and has no prelude:

```
$ echo 'stdout' | flan -
stdin:1:1-6: Unbound variable: `stdout`; import it with `import { stdout } from cap:`.
```

## The command-line prelude

A program given on a command line, `fvi '<program>'` or
`flan --eval '<program>'`, has the **command-line prelude**: names it uses
without importing them, so that a one-liner stays short. They are:

* every name `cap:` binds: `stdin`, `stdout`, `stderr`, `fileSystem`, `exit`,
  `iota`, `terminal`, `args`, `argv`, and `env` (those of them the context
  has; `fvi` has no `stdin`, say);
* the `core:` namespaces, each under its name, as the naked `core:` binds
  them: `base`, `dataFormats`, `intrinsics`, and `tty`, each the record its
  own source is. A record's properties are read with brackets, so a
  one-liner writes `dataFormats[@json]`, not `json`, and
  `intrinsics[@intrinsics]` for the intrinsics object itself.

```
$ fvi --no-read --write-format=compact '[args.type, iota.class.name, dataFormats.keys().length]'
[@array,@Function,7]

$ flan --eval 'dataFormats[@json].write(stdout, { a: "x" }, layout: @compact)'
{"a":"x"}
```

The prelude is **an environment around the program**, not imports of the
program's own:

* **A program's own names shadow it.** The program's declarations and
  imports bind names in scopes inside the prelude's, so binding a prelude
  name is never "declared twice": `const stdout = 1` makes `stdout` the
  program's, and an `import { stdout } from cap:` is allowed, and changes
  nothing but where the name is bound.
* **It is not in the program's AST.** The AST (`--debug-ast`) holds only
  what the program wrote, its own imports included.

```
$ fvi --no-read --write-format=compact 'const stdout = 1; const iota = @mine; [stdout, iota]'
[1,@mine]
```

A program from a file (`flan <path>`, or `-` for stdin; `fvi --load-from`)
or given as an AST (`flan --eval` with `fval1:` text, or a file of it) has
no prelude: a program written to keep imports what it uses.

## Errors

An import is checked when the program is prepared, before any of it is
evaluated, and an import of a source the context does not have, or of a name
the source does not bind, is an error then, located at the import:

* ``Cannot import from `<source>`: no such source.``
* ``Cannot import `<name>` from `<source>`: it has no `<name>`.``

```
$ flan --eval 'import { stdout } from cap:
stdout.printStr("not printed\n")
import { nope } from core:base'
program:3:1: Cannot use `import` except at the top of a program, before its other statements.

$ flan --eval 'import { stdout } from cap:
import { nope } from core:base
stdout.printStr("not printed\n")'
program:2:1-30: Cannot import `nope` from `core:base`: it has no `nope`.
```

`fvi` and `flan` report them as they report an unbound variable: located in
the program, with the status of a syntax error.
