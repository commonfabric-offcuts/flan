Manual: The `flan` command
==========================

`flan` runs a [Flan](../flan/README.md) program, as `node`, `java`, or
`python` run theirs: it reads the program, runs it once with the arguments it
is given, and the program's output is what it prints. Flan itself, the
language, is the same whether `flan` runs it or [`fvi`](../fvi/README.md)
evaluates it against values; this page covers the command.

## Synopsis

<pre>
flan [<i>option</i> ...] [--] <i>program-path</i> [<i>arg</i> ...]
flan [<i>option</i> ...] --eval [--] <i>program</i> [<i>arg</i> ...]
flan --help
flan --version
</pre>

Options:

* `--eval`: take _program_ as the program's text, in place of a path, and
  print the program's value, if it has one (see [below](#running)).
* `--debug-ast`, `--debug-ast=docs`: write the program's AST instead of
  running it, with `=docs` keeping its doc comments' text (see
  [below](#writing-the-ast)).
* <code>--tty=<i>record</i></code>: the tty options, as `fvi` takes them (see
  [below](#terminal-output)).

The options come before the program; everything after it is an argument of
the program, even an argument that looks like an option. `--` ends the options
explicitly, for a program path that begins with `-`. `--help` writes a usage
summary, and `--version` the version, to stdout.

## The program

_program-path_ names the file holding the program, which is read as UTF-8.
A program is a [block](../flan/blocks.md#blocks) without its braces: its
statements, and optionally a final `=>` statement. With `--eval`, it may
instead be one expression: a single statement which is an expression, with no
`;` and no `=>` (a [function
statement](../flan/functions.md#function-statements) is no expression). The path
`-` means stdin. With `--eval`, _program_ is the
program's text itself, and `-` is then just that text.

The program's name, which locations and the AST's spans give, is the path as
given; `stdin` for a program read from stdin, as `fvi` names stdin; and
`program` for one given with `--eval`, as `fvi` names the program it is
given.

A program may also be given as its AST (see [below](#running-an-ast)): text
which begins with the [FVAL1](../formats/fval1/README.md) format prefix
`fval1:`, after any whitespace, is read as one FVAL1 value, the program's
AST, rather than parsed as Flan. No Flan program can begin with a format
prefix, so the two never clash.

## Running

Every program has the
[universal prelude](../runtime/imports.md#the-universal-prelude): imports
of the classes `Any`, `Value`, `Object`, the data types' classes, `Error`,
and `Function`, so that `x as Float` needs no import, and of `intrinsics`.
A program given with `--eval` (as text, not an AST) has the
[command-line prelude](../runtime/imports.md#the-command-line-prelude) too:
imports it has without writing them, of the namespaces `base`,
`dataFormats`, `errors`, `implementation`, and `tty` (so
`dataFormats.json`). A prelude's imports
are the first of the program's, and their names are declared as any
import's are. A program from a file (or `-`, stdin), or given as an AST,
has only the universal prelude.

The program runs once, binding only what it
[imports](../flan/imports.md#imports) from the
[import sources](../runtime/imports.md) `flan` offers, the `core:` ones,
the prelude's imports included, and what its vat
[grants](../runtime/imports.md#the-grant) it, which it uses by name (the
[global environment](../runtime/README.md#the-global-environment) binds
nothing, and there is no `it`): the vat's capabilities (its streams,
`fileSystem`, `terminal`, `vats`, and
[`debugger`](../runtime/debugger.md)) and the run's
[`args`, `argv`, and `env`](../runtime/args.md):

* `args` is the arguments after the program, each a `string`.
* `argv` is the raw arguments, the command as the host names it first, then
  every argument as given, options and all.
* `env` is the environment variables.

The program runs as a block does: its statements in order, their values
discarded, and then its `=>` statement's expression, if it has one, for the
program's value. What the program prints to `stdout` and `stderr` (see
[streams](../runtime/streams.md)) is its output; a program run from a file
prints nothing more. With `--eval`, the program's value, if it has one, is
printed to `stdout` as the program's own <code>debugger.inspectTo(<i>value</i>,
stdout)</code> would print it with no options (see
[`debugger`](../runtime/debugger.md)): an object of a [class the program
defines](../flan/classes.md#output-forms) is printed with its instance
variables (`#P(2) { x: 1 }`). It is the value of the one expression, or
of the block's `=>` statement. A block with no `=>` statement, or whose result
[produces `void`](../flan/evaluation.md#producing-void) (as one marked `=> ?`
may), prints nothing, so `--eval 'a; b'` prints nothing where `--eval 'a; =>
b'` prints `b`'s value, and `--eval '{ a: 1 }[@b]'` prints nothing.

The program reads stdin through `stdin`, an
[input stream](../runtime/streams.md#input-streams), which `flan` binds
always: as bytes, or as values in the formats `fvi` reads, either the whole
rest of stdin as one value with a
[data format](../runtime/data-formats.md)'s `readToEnd` (as `fvi`'s
`whole-file` reads stdin), or a value at a time through a format's `reader`
over a `RewindableInputStream`, the two kinds of read mixed as the program
likes. For a program given as `-`, `flan` reads stdin to its end for the
program's text and then closes it, so `stdin` is
[closed](../runtime/streams.md#input-streams) from the start: a read of it is
the error ``Cannot read from `stdin`: it is closed.``, not the end of the
input. `flan` writes the program's output in batches, and before each read
of `stdin`, or of a file the program opens, writes out what it has held
back, so that a prompt the program writes comes out before the program
waits for input.

The program opens files through `fileSystem`, the
[file system](../runtime/file-system.md), which `flan` binds always: to read
(<code>fileSystem.openRead(<i>path</i>)</code>) or to write
(<code>fileSystem.openWrite(<i>path</i>)</code>, emptying the file first, or
adding to it with `append: true`), each file a stream. A path is relative to
the current directory. `flan` closes the files still open when the program ends,
however it ends.

The program makes vats through `vats`, the [capability to make
vats](../runtime/vats.md), which `flan` binds always: each runs another
program in a vat of its own, with only the capabilities it is granted.
`flan` ends the vats the program made when the program ends, however it
ends, as the vats a vat made end with it (see
[ending](../runtime/vats.md#ending)).

The program reaches the controlling terminal through `terminal`, the
[terminal object](../runtime/terminal.md): whether there is one
(`terminal.isPresent`), and its background color
(`terminal.queryBackground()`).

The program ends early with `intrinsics.exit`, its vat's
[exit breaker](../runtime/breaker.md#the-exit-breaker):
<code>intrinsics.exit.break(<i>status</i>)</code> ends the program at once,
wherever it is called (inside functions, loops, and blocks), and `flan`
exits with that status, an `int` from 0 to 255; `intrinsics.exit.break()`
is status 0. What the program wrote before stays written, its open files
are closed, and with `--eval` no value is printed. (A `flan` program is a
plain program, so the bare name `exit` is not bound in it.)

```console
$ flan --eval 'stdout.printStr("partial\n"); intrinsics.exit.break(3); stdout.printStr("never\n")'; echo "status $?"
partial
status 3
```

```console
$ printf 'abc' | flan --eval 'stdin.readAll().length'
3
$ printf 'import { debug } from core:dataFormats\ndebug.write(stdout, stdin.readByte() ?? @none)\n' | flan -
stdin:2:21-36: Cannot read from `stdin`: it is closed.
$ printf '[1, 2]\n{ a: 3 }' | flan --eval 'import { RewindableInputStream } from core:base; import { fval1 } from core:dataFormats; const r = fval1.reader(new RewindableInputStream(stdin)); => [r.read()[1], r.read()[@a]]'
[
  2,
  3
]
$ printf '{ port: 8080 }\n' | flan --eval 'import { fval1 } from core:dataFormats; fval1.readToEnd(stdin)[@port]'
8080
```

```console
$ flan --eval 'import { debug } from core:dataFormats; debug.write(stdout, [1, 2].length)'
2
$ flan --eval '[1, 2].length'
2
$ flan --eval 'const n = [1, 2, 3].length; => [n, n]'
[
  3,
  3
]
$ flan --eval 'const n = [1, 2, 3].length; [n, n]'
$ flan --eval '{ const n = 2; => n }'
2
$ flan --eval 'import { debug } from core:dataFormats; debug.write(stdout, args, layout: @compact)' a --b
["a","--b"]
```

Before running, `flan` checks that every variable the program uses is bound;
one that is not is an error, located at the variable's first use.

## Errors and exit status

The exit status is `0` when the program runs to its end; `1` when the program
cannot be read or does not parse (or, given as an AST, is not one), uses a
variable that is not bound, or fails
as it runs; `2` for a usage error (an unknown or malformed option, or no
program); and whatever the program gives
<code>intrinsics.exit.break(<i>status</i>)</code>,
which ends it early (0 to 255, so a program may use `1` and `2` too, as it
likes).

A message with a position to cite begins with it, in the forms the
[errors page](../flan/errors.md#location) gives, and has no `flan:` before it;
only a message with nothing to locate (a usage error, or a file that cannot be
opened, <code>flan: <i>path</i>: Cannot open file: <i>code</i>.</code>) begins
with `flan:`. A program whose read fails partway, as with an I/O error, is
reported as <code><i>path</i>: Cannot read: <i>code</i>.</code> (`stdin` for
`-`). In both, _code_ is the host's error code alone, such as `ENOENT` or `EIO`;
a host that gives none leaves it out (`Cannot open file.`). Runtime errors are
located at the extent of the part of the program where they arose:

```console
$ flan --eval '[1, 2][@x]'
program:1:1-10: Index must be an `Int`; got a value of class `Symbol`.
$ flan --eval 'it'
program:1:1-2: Unbound variable: `it`.
```

A failure of the engine in running the program, such as running out of
stack, has no location, and is reported as its message alone, as `fvi`
reports one with `--no-read` (the problem
[`EngineFailure`](../flan/errors.md#enginefailure)):

```console
$ flan --eval '(fn f(n) => f(n + 1))(0)'
The engine failed: the stack overflowed.
```

Input which a reader cannot read is a syntax error located in the
input, as `fvi` locates one, `stdin` and the line and column from where the
rewindable stream started:

```console
$ printf '1\n[2, ]' | flan --eval 'import { RewindableInputStream } from core:base; import { fval1 } from core:dataFormats; const r = fval1.reader(new RewindableInputStream(stdin)); => [r.read(), r.read()]'
stdin:2:3: Trailing comma not allowed.
```

## Running an AST

A program given as its AST (text which begins `fval1:`, from a file, stdin,
or `--eval`) is read as one FVAL1 value, which must be a
[Flan AST](../flan/ast/from-data.md) whose root is a
[`Program`](../flan/ast/ProgramAst.md), as a parse's is, and then runs as the
program it was parsed from would,
`--debug-ast` included. So a program can be parsed once, by any
implementation, and run by another: `fvi` writes a program's AST with
`--read-format=flan-code`, and `flan` runs it.

```console
$ printf 'import { debug } from core:dataFormats\nfn sq(x) => x * x\ndebug.write(stdout, sq(7))\n' | fvi --read-format=flan-code --write-format=fval1:prefixed 'it' | flan -
49
```

Text which is not valid FVAL1 is a syntax error, located in it as any FVAL1
text's is. A value which is not a Flan AST, or whose root is not a
`Program` (a bare `Block` or expression included), is an
[AST error](../flan/errors.md#flan-ast-errors), reported as <code><i>path</i>:
<i>message</i></code>, the path being the program's name:

```console
$ flan --eval 'fval1: #core.flan.ast.Literal@1 { value: 1 }'
program: At the root: Expected a `Program`; got a `Literal`.
```

The AST's spans point into the source it was parsed from, which `flan` does
not have, so a runtime error, and an unbound variable, is located by the
span itself, as
[<code><i>path</i>@<i>start</i>+<i>length</i></code>](../flan/errors.md#runtime-errors),
the path being the source's as the AST names it (or else the program's name):

```console
$ printf '=> [1][@x]' | fvi --read-format=flan-code --write-format=fval1:prefixed 'it' | flan -
stdin@3+7: Index must be an `Int`; got a value of class `Symbol`.
```

## Writing the AST

With `--debug-ast`, `flan` parses the program and writes its AST, the
[Flan AST types](../flan/ast/README.md) value parsing produces (a
[`Program`](../flan/ast/ProgramAst.md)), as one FVAL1 value in the
[indented form](../formats/fval1/README.md#output-forms), with spans (the
root's naming the program), and runs nothing. A program that does not parse
is reported as when running it. The AST leaves out the text of the program's
[doc comments](../flan/doc-comments.md#doc-comments), unless the option is
`--debug-ast=docs`, which keeps each one's text as the `doc` of what it
documents.

```console
$ flan --debug-ast --eval 'x'
#core.flan.ast.Program@1 {
  body: #core.flan.ast.VarRef@1 {
    name: @x,
    span: {
      length: 1,
      start: 0
    }
  },
  span: {
    length: 1,
    path: "program",
    start: 0
  }
}
```

## Terminal output

<code>--tty=<i>record</i></code> takes the same values as `fvi`'s
[`--tty` option](../fvi/fvi-tty.md#the---tty-option): a record,
<code>@<i>path</i></code> for a file holding one, or `none`, with the same
meanings and errors. It applies to output the program does not specifically
direct: what `flan` writes itself (the AST that `--debug-ast` writes), and what
the program prints to `stdout` and `stderr` without saying how. A value printed
with no `palette` or no `width` of its own takes them from `flan`'s settings for
that stream, worked out as `fvi` works out its results' (see
[the style keyword arguments](../runtime/data-formats.md#the-style-keyword-arguments)): detection,
under `--tty`'s `@auto`, goes by each stream separately, so one can be a
terminal and the other not, while a `--tty` which sets a value sets it for
both. What the program gives itself is used as given, and `printStr` is
styled only as the program says.

## References

* POSIX.1-2024 (IEEE Std 1003.1-2024), Base Definitions,
  [12.2 Utility Syntax
  Guidelines](https://pubs.opengroup.org/onlinepubs/9799919799/basedefs/V1_chap12.html):
  Guideline 10, `--` as the end of the options, and Guideline 13, `-` as
  stdin.
* The GNU C Library manual's [Program Argument Syntax
  Conventions](https://sourceware.org/glibc/manual/latest/html_node/Argument-Syntax.html):
  long options, and `--name=value` for an option's argument, as `--tty`
  takes one.
* The GNU Coding Standards'
  [Standards for Command Line
  Interfaces](https://www.gnu.org/prep/standards/html_node/Command_002dLine-Interfaces.html):
  `--help` and `--version`.
