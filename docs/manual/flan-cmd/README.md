Manual: The `flan` command
==========================

`flan` runs a [Flan](../flan/README.md) program, as `node`, `java`, or
`python` run theirs: it reads the program, runs it once with the arguments it
is given, and the program's output is what it prints. Flan itself, the
language, is the same whether `flan` runs it or [`fvi`](../fvi/README.md)
evaluates it against values; this page covers the command.

## Synopsis

```
flan [<option> ...] [--] <program-path> [<arg> ...]
flan [<option> ...] --eval [--] <program> [<arg> ...]
flan --help
flan --version
```

Options:

* `--eval`: take `<program>` as the program's text, in place of a path, and
  print the program's value, if it has one (see [below](#running)).
* `--debug-ast`: write the program's AST instead of running it (see
  [below](#writing-the-ast)).
* `--tty=<record>`: the tty options, as `fvi` takes them (see
  [below](#terminal-output)).

The options come before the program; everything after it is an argument of
the program, even an argument that looks like an option. `--` ends the options
explicitly, for a program path that begins with `-`. `--help` writes a usage
summary, and `--version` the version, to stdout.

## The program

`<program-path>` names the file holding the program, which is read as UTF-8.
A program is a [block](../flan/README.md#blocks) without its braces: its
statements, and optionally a final `=>` statement. With `--eval`, it may
instead be one expression: a single statement which is an expression, with no
`;` and no `=>` (a [function
statement](../flan/README.md#function-statements) is no expression). The path `-` means stdin. With `--eval`, `<program>` is the
program's text itself, and `-` is then just that text.

The program's name, which locations and the AST's spans give, is the path as
given; `stdin` for a program read from stdin, as `fvi` names stdin; and
`program` for one given with `--eval`, as `fvi` names the program it is
given.

## Running

The program runs once, in the
[standard global environment](../runtime/README.md#the-standard-global-environment)
with `globals` bound as well (there is no `it`):

* `globals.args` is the arguments after the program, each a `string`.
* `globals.argv` is the raw arguments, the command as the host names it
  first, then every argument as given, options and all.
* `globals.env` is the environment variables.

The program runs as a block does: its statements in order, their values
discarded, and then its `=>` statement's expression, if it has one, for the
program's value. What the program prints to `stdout` and `stderr` (see
[streams](../runtime/streams.md)) is its output; a program run from a file
prints nothing more. With `--eval`, the program's value, if it has one, is
printed to `stdout` as the program's own `core.dataFormats.debug.write(stdout,
<value>)` would print it with no options: the value of the one expression, or of
the block's `=>` statement. A block with no `=>` statement, or whose result
produces `void`, prints nothing, so `--eval 'a; b'` prints nothing where `--eval
'a; => b'` prints `b`'s value. Whether the program's value may be `void` is for
the program to say: a result or expression marked with a `?` (`=> ?<operand>`,
or `--eval '?<operand>'`) is in a position which [accepts
`void`](../flan/README.md#producing-void), so that `--eval '?{ a: 1 }[@b]'`
prints nothing where `--eval '{ a: 1 }[@b]'` is the error ``No such key: `b`.``

The program reads stdin through `stdin`, an
[input stream](../runtime/streams.md#input-streams), which `flan` binds
always: as bytes, or as values in the formats `fvi` reads, a value per call
of a [data format](../runtime/data-formats.md)'s `read` (or the whole rest
of stdin as one value, with the keyword argument `toEnd: true`, as `fvi`'s
`whole-file` reads stdin), the two kinds of read mixed as the program
likes. For a program given as `-`, stdin has been read to its end
for the program's text, so `stdin` is at its end from the start.

The program opens files through `fileSystem`, the
[file system](../runtime/file-system.md), which `flan` binds always: to read
(`fileSystem.openRead(<path>)`) or to write (`fileSystem.openWrite(<path>)`,
emptying the file first, or adding to it with `{ append: true }`), each
file a stream. A path is relative to the current directory. `flan` closes
the files still open when the program ends, however it ends.

The program ends early with `exit`, the
[exit breaker](../runtime/breaker.md#the-exit-breaker), which `flan` binds
always: `exit.break(<status>)` ends the program at once, wherever it is
called (inside functions, loops, and blocks), and `flan` exits with that
status, an `int` from 0 to 255; `exit.break()` is status 0. What the
program wrote before stays written, its open files are closed, and with
`--eval` no value is printed.

```
$ flan --eval 'stdout.printStr("partial\n"); exit.break(3); stdout.printStr("never\n")'; echo "status $?"
partial
status 3
```

```
$ printf 'abc' | flan --eval 'stdin.readAll().length'
3
$ printf 'core.dataFormats.debug.write(stdout, stdin.readByte() ?? @none)' | flan -
@none
$ printf '[1, 2]\n{ a: 3 }' | flan --eval '[core.dataFormats.fval1.read(stdin)[1], core.dataFormats.fval1.read(stdin)[@a]]'
[
  2,
  3
]
$ printf '{ port: 8080 }\n' | flan --eval 'core.dataFormats.fval1.read(stdin, toEnd: true)[@port]'
8080
```

```
$ flan --eval 'core.dataFormats.debug.write(stdout, [1, 2].length)'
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
$ flan --eval 'core.dataFormats.debug.write(stdout, globals.args, layout: @compact)' a --b
["a","--b"]
```

Before running, `flan` checks that every variable the program uses is bound;
one that is not is an error, located at the variable's first use.

## Errors and exit status

The exit status is `0` when the program runs to its end; `1` when the program
cannot be read or does not parse, uses a variable that is not bound, or fails
as it runs; `2` for a usage error (an unknown or malformed option, or no
program); and whatever the program gives `exit.break(<status>)`, which ends
it early (0 to 255, so a program may use `1` and `2` too, as it likes).

A message with a position to cite begins with it, in the forms the
[errors page](../flan/errors.md#location) gives, and has no `flan:` before it;
only a message with nothing to locate (a usage error, or a file that cannot be
opened, `flan: <path>: Cannot open file: <code>.`) begins with `flan:`. A
program whose read fails partway, as with an I/O error, is reported as
`<path>: Cannot read: <code>.` (`stdin` for `-`). In both, `<code>` is the
host's error code alone, such as `ENOENT` or `EIO`; a host that gives none
leaves it out (`Cannot open file.`). Runtime errors are located at the
extent of the part of the program where they arose:

```
$ flan --eval '[1, 2][5]'
program:1:1-9: Index 5 out of range (length 2).
$ flan --eval 'it'
program:1:1-2: Unbound variable: `it`.
```

Input which `core.dataFormats.fval1.read(stdin)` cannot read is a syntax error located in the
input, as `fvi` locates one, `stdin` and the line and column in stdin as a
whole, whatever the program read before it:

```
$ printf '1\n[2, ]' | flan --eval '[core.dataFormats.fval1.read(stdin), core.dataFormats.fval1.read(stdin)]'
stdin:2:5: Unexpected token `]`; expected a value.
```

## Writing the AST

With `--debug-ast`, `flan` parses the program and writes its AST, the
[Flan AST types](../flan/ast.md) value parsing produces, as one FVAL1 value
in the [simple indented form](../formats/fval1/README.md#output-forms), with
spans (the root's naming the program), and runs nothing. A program that does
not parse is reported as when running it.

```
$ flan --debug-ast --eval 'x'
#core.flan.ast.VarRef@1 {
  name: @x,
  span: {
    length: 1,
    path: "program",
    start: 0
  }
}
```

## Terminal output

`--tty=<record>` takes the same values as `fvi`'s
[`--tty` option](../fvi/fvi-tty.md#the---tty-option): a record, `@<path>` for
a file holding one, or `none`, with the same meanings and errors. It applies
to output the program does not specifically direct: what `flan` writes
itself (the AST that `--debug-ast` writes), and what the program prints to
`stdout` and `stderr` without saying how. A value printed with no `palette`
or no `width` of its own takes them from `flan`'s settings for that stream,
worked out as `fvi` works out its results' (see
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
