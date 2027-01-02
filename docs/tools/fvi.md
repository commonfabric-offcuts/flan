The `fvi` command
=================

`fvi` ("Fabric Value Inspector") is a command-line tool for reading, rewriting,
and inspecting `FabricValue` data. It is notionally like `jq` but for
`FabricValue`, though its language is its own:
[Flan](../flan/README.md).

In a single run, `fvi`:

1. Reads one or more values, from stdin or from the command line.
2. Optionally evaluates a [Flan](../flan/README.md) program, a statement
   sequence, against each value.
3. Writes each result to stdout (or to a file) in one of the defined
   [output forms](../formats/fval1/README.md#output-forms).

Values and their syntax are covered by the pages on [values](../flan/values.md)
and [FVAL1](../formats/fval1), and programs by the [Flan](../flan) chapter;
this page covers how the tool is driven from a shell. To run a Flan program
once, as a script, rather than against values, see the [`flan`
command](./flan.md).

## Synopsis

<pre>
fvi [<i>option</i> ...] [--] [<i>statements</i> [<i>arg</i> ...]]
fvi [<i>option</i> ...] --load-from=<i>path</i> [<i>option</i> ...] [--] [<i>arg</i> ...]
fvi --help
fvi --version
</pre>

Input:

* <code>--read-format=<i>format</i>&#91;:<i>variants</i>&#93;</code>: How the
  input is written, and how it is read. The formats are `fval1` (the default;
  FVAL, the value syntax, at its current version), `fvj1` (the FVJ1 encoding),
  `json` and `jsonc` (JSON, without and with comments), `string` (the input as
  text, each item one string value), and `flan-code` (the whole input as a Flan
  program, whose AST is the value). The variants, comma-separated, are `multi`
  (the default: a series of items) or `whole-file` (the whole input as exactly
  one item, as `flan-code` always reads it), and for `string` with `multi` one
  of `newline-separated` (the default), `newline-terminated`, `null-separated`,
  and `null-terminated`, saying how the text splits into strings. A variant
  never stands alone here: a format is always named. See [Input](#input).
* <code>--read-from=<i>path</i></code>: Read from this file instead of stdin;
  `-` means stdin. May be repeated, but only with the `multi` variant (whether
  explicit or implied). Cannot be combined with `--no-read`.
* <code>--read-value=<i>value</i></code>: Take a value from the command line
  instead of reading any input. May be repeated. Cannot be combined with
  `--read-from`, `--no-read`, or any `--read-format` variant (the variants
  describe input, and this reads none).
* `--no-read`: Read no input at all; the program is run once, with `it` not
  bound. `--read-format` is still accepted alongside
  `--no-read`.
* <code>--arg-format=<i>format</i></code>: How each argument after the
  expression becomes a value of [`args`](../flan/grant.md#args-argv-and-env):
  `string` (the default; each argument is one string, as given), `fval1`,
  `fvj1`, `json`, or `jsonc` (each argument is parsed as exactly one value of
  that format), or `flan-code` (each argument is parsed as a program, whose AST
  is the value). Takes no variants. See [Arguments](#arguments).

Evaluation:

* <code>--load-from=<i>path</i></code>: Load the program from this file instead
  of taking it from the command line; every non-option argument is then an
  argument for the statements. Not `-`: stdin is for values. Satisfies
  `--no-read`'s need for an expression. See
  [Loading the program from a file](#loading-the-program-from-a-file).

Output:

* <code>--write-format=<i>format</i>&#91;:<i>variants</i>&#93;</code>: How
  results are written. The formats are `fval1` (the default), `fvj1`, `json`,
  `jsonc`, and `debug`; the variants, comma-separated, are `indented` (the
  default for every format but `fvj1`), `compact`, `prefixed`, `full`, and
  <code>indent=<i>n</i></code>, the spaces per level of the indented form.
  Variants alone mean `fval1:` and those variants, so `compact` is
  `fval1:compact`. See [Output](#output).
* <code>--write-to=<i>path</i></code>: Write the results to this file instead of
  stdout, emptying it first; `-` means stdout, and is the default. Cannot be
  repeated, or combined with `--append-to`. See [Writing to a
  file](#writing-to-a-file).
* <code>--append-to=<i>path</i></code>: Append the results to this file instead
  of stdout, keeping what it holds; `-` means stdout. Cannot be repeated, or
  combined with `--write-to`.
* <code>--incremental-writes=<i>mode</i></code>: Whether each result's text is
  written as it is made, and not made whole first: `on`, `off`, or `auto` (the
  default: `on` when the output is treated as a terminal, `off` otherwise). See
  [Incremental writing](#incremental-writing).

Terminal output (see [terminal output](#terminal-output)):

* <code>--tty=<i>record</i></code>: The tty options, as a record, or
  <code>@<i>path</i></code>, a file holding one, or `none` to treat the output
  as not a terminal (no color and no layout). The record's keys, all
  optional, are `color` (when to color, and at what depth), `colorMode`
  (which default palette), `paletteOverrides` (changes to that palette), and
  `width` (the output width that results are laid out to). See
  [the `--tty` option](./terminal-output.md#the---tty-option).

The first non-option argument is a top-level program (statements, each an
expression, a declaration, or an assignment, one per line or separated by
`;`) to evaluate against each value, unless `--load-from` names a file
holding it. Passing no expression is the same as passing `it`; an empty
one is a program with no statements, which emits nothing.

The options come before the program, and are read as
[`core:options`](../../src/flan-system/core/options.flan) reads a command line:
each value is attached to its option (`--write-to=out.txt`), and every argument
which begins with `-` is an option word until the options end, at `--` or at the
first argument which is not one (`-` alone included). If `--read-format`,
`--arg-format`, `--write-format`, `--incremental-writes`, or `--no-read` is
given more than once, the last one counts. A program which begins with `-`
follows `--`:

```console
$ fvi --no-read -- '-1 + 3'
2

$ fvi --no-read '-1 + 3'
fvi: Unknown option: -1
Try `fvi --help`.
```

## Input

### Reading a series of values (the default)

By default, `fvi` reads stdin as a series of values (`--read-format=fval1`,
or spelled out, `--read-format=fval1:multi`). Values in the series need no
delimiting between them beyond whatever is required for the syntax to be
unambiguous: two adjacent numbers need whitespace between them, but `[1][2]`
is two values. Whitespace and comments between values are allowed and
ignored, just as they are within a value.

Input bytes, from stdin or a file, are decoded as UTF-8 (see [Text
encoding](../formats/fval1/README.md#text-encoding)), as they are read; an
invalid byte sequence is a syntax error, located where it occurs, after
the values before it.

Zero values is fine: there is no output, and the run succeeds.

The series is read from stdin unless one or more
<code>--read-from=<i>path</i></code> options are given; see below.

Input is read incrementally, and each value is processed as soon as it has
been read. Where only what follows a value can show that it is over, as for a
number, that takes one character after it too (so a value that ends a line is
processed once that line has arrived). Results are [written in
batches](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail),
and every result is written before `fvi` asks the host for more input: a value in
a stream is written before the rest of the input arrives, and an input of any
length is read in memory bounded by its longest value. Processing stops at the
first value that cannot be parsed or (if an expression is given) evaluated, with
an error after any output already produced for the values before it.

```console
$ fvi <<<$'true\nfalse'
true
false

$ fvi --write-format=compact <<<$'[10, 20]\n[30]'
[10,20]
[30]

$ fvi <<<'[1][2]'
[
  1
]
[
  2
]

$ fvi <<<''
$ echo $?
0
```

### The read format and its variants

<code>--read-format=<i>format</i>&#91;:<i>variants</i>&#93;</code> specifies how
the input is written and how it is read:

* _format_ is `fval1` (the default), `fvj1`, `json`, `jsonc`, `string`, or
  `flan-code`. The first four are the value formats, each described in its own
  section below; `string` reads the input as text, each item becoming one
  `string` value; and `flan-code` reads the input as a Flan program, as [Flan
  code](#reading-flan-code). Each is the [data
  format](../../src/flan-system/skeletons/core/dataFormats.flan) of the same
  name, which a program reads with (`flan-code` is `flanCode`).
* _variants_ is a comma-separated list. `multi` (the default) reads a series
  of items, and `whole-file` reads the whole input as exactly one; the two are
  mutually exclusive. For `string` with `multi`, one of `newline-separated` (the
  default), `newline-terminated`, `null-separated`, and `null-terminated`
  specifies how the text splits into strings; those four are mutually exclusive,
  belong to `string` only, and do not go with `whole-file`. `flan-code` reads a
  whole program, so it is always `whole-file`, and `multi` with it is a usage
  error.
* A variant never stands alone: a format is always named, so `whole-file` is a
  usage error and `fval1:whole-file` is the way to write it. (This differs from
  `--write-format`, where a variant alone means `fval1:` and the variant.)

An unknown format or variant, an empty or repeated variant, or a combination
excluded above is a usage error.

### Reading from files

<code>--read-from=<i>path</i></code> names a file to read from instead of stdin.
A _path_ of `-` means stdin.

With the `multi` variant, the option may be repeated. The files are read in
the order given, each as its own series of items (a value, or a string, cannot
straddle the boundary between two files), and `-` can be mixed freely with
file names. A file named twice is opened, and read, twice.

<!-- examples: skip: reads files the page does not provide -->
```console
$ fvi --read-from=first.txt --read-from=second.txt
...

$ fvi --write-format=compact --read-from=header.txt --read-from=- < body.txt
...
```

Combining `--read-from` with `--read-value` or `--no-read` is an error. A file
that cannot be opened is an error at the point it is reached, after any output
already produced for earlier files, reported as
<code>fvi: <i>path</i>: Cannot open file: <i>code</i>.</code> (see
[Errors and exit status](#errors-and-exit-status)).

Stdin is read once: when `fvi` has read it to its end, as a source, it closes
it, so a second `-` is an error when it is reached, after any output already
produced for the sources before it, reported as a read of a [closed
stream](../../src/flan-system/skeletons/core/base/InputStream.flan) is:
``(stdin): Cannot read from `stdin`: it is closed.`` The program's `stdin` is
the same stdin, and is closed with it (see [Expressions](#expressions)).

```console
$ printf 'a\n' | fvi --read-format=string --write-format=compact --read-from=- --read-from=-
"a"
""
(stdin): Cannot read from `stdin`: it is closed.
```

### Reading exactly one value

The `whole-file` variant (`--read-format=fval1:whole-file`, or the same with
any other value format) indicates that the input is expected to be exactly
one value. Zero values and more than one value are both errors. The input is
stdin by default, or the one file named by <code>--read-from=<i>path</i></code>;
with this variant the option may not be repeated.

<!-- examples: skip: reads files the page does not provide -->
```console
$ fvi --read-format=fval1:whole-file --read-from=config.txt 'it[@port]'
8080
```

```console
$ fvi --read-format=fval1:whole-file <<<'@florp'
@florp
```

This is the variant to use when a caller needs to be sure it is looking at a
single value, for instance when `fvi` is used as a validator or inside a test
harness.

### Reading strings

`--read-format=string` reads the input not as values but as text, decoded as
UTF-8 under the usual rules, and makes `string` values of it: with
`whole-file`, the whole input (of one source; the source rules are those of
any `whole-file` read) becomes the content of a single string, which is then
the one value to process. This is how arbitrary text, such as the output of
another program, is turned into a string in FVAL:

```console
$ printf 'hello\nworld' | fvi --read-format=string:whole-file
"""
hello
world
-"""

$ fvi --tty='{ color: @ansi16 }' --write-format=compact <<<'[1]' | fvi \
  --read-format=string:whole-file
"""
[\e[34m1\e[0m]
"""
```

With `multi` (the default), the text splits into a series of strings, at
newlines or at null characters, as the splitting variant specifies. A newline is
`\n`, `\r`, or `\r\n`, each one newline; a null is the byte `0x00`.

* `newline-separated` (the default) and `null-separated`: the strings are
  what lie between the separators, which are not part of any string. An empty
  input is one empty string, `a\nb` is two strings, and `a\nb\n` is three,
  the last empty. The strings are processed as the input arrives.
* `newline-terminated` and `null-terminated`: each string ends with its
  terminator and includes it, exactly as read: `x\ny\rz\r\n` is the three
  strings `"x\n"`, `"y\r"`, and `"z\r\n"`. So the strings, one after another,
  are the input. An empty input gives no strings at all, `a\nb\n` gives two, and
  text after the last terminator is a final string, which has none: `a\nb` is
  `"a\n"` and `"b"`. The strings are processed as the input arrives.

Each `--read-from` source splits on its own; a string never straddles files.
`--read-value` with `string` takes each `--read-value` as one whole string (and,
as always, takes no variants).

```console
$ printf 'a\nb\n' | fvi --read-format=string --write-format=compact
"a"
"b"
""

$ printf 'a\nb\n' | fvi --read-format=string:newline-terminated --write-format=compact
"a\n"
"b\n"

$ printf 'x\ny\rz\r\n' | fvi --read-format=string:newline-terminated --write-format=compact
"x\n"
"y\r"
"z\r\n"
```

<!-- examples: skip: reads the host's files -->
```console
$ find . -name '*.txt' -print0 | fvi --read-format=string:null-terminated
...
```

### Reading Flan code

`--read-format=flan-code` reads the whole input (of one source, as
`whole-file` reads) as the text of a Flan program, a block without its
braces as a [`flan` program file](./flan.md) is, and makes its
[AST](../flan/ast/README.md) the one value to process: the `Program` node the
text parses to (its imports, its body, a `Block`, and, if the text [declares
one](../flan/imports.md#declaring-a-project), its `project`), with spans whose
`path` is the source's name. A program which is not well-formed is a syntax
error in the input, located there.

```console
$ printf 'const x = 1
=> x' | fvi --read-format=flan-code 'it.tag'
@core.flan.ast.Program@1

$ printf 'x y' | fvi --read-format=flan-code
(stdin):1:3: Unexpected token `y`; expected an expression operator or end of statement.

$ fvi --read-format=flan-code:multi < /dev/null
fvi: `flan-code` does not take the `multi` variant (it reads a whole program).
Try `fvi --help`.
```

### Values from the command line

Instead of reading stdin, values can be given with
<code>--read-value=<i>value</i></code>. The option may be specified more than
once, and the values are fed to the system in the order given. stdin is not
read. Each value is read in the `--read-format` format (as a whole string, for
`string`), but since nothing is read, the option's variants, which describe
input, cannot be given with it.

```console
$ fvi --read-value='123'
123

$ fvi --read-value='"blorp"' --read-value='"bloop"'
"blorp"
"bloop"
```

`--read-value` cannot be combined with `--read-from` or `--no-read`.

### Arguments

Every command-line argument after the expression argument (with `--load-from`,
every argument from the first non-option on), options included, is an
argument for the expression rather than for `fvi`, and the expression sees
them as [`args`](../flan/grant.md#args-argv-and-env), which it is granted (see
[Expressions](#expressions) below): an array with one value per argument, in
order. With no expression argument (and no `--load-from`) there are no
arguments.
<code>--arg-format=<i>format</i></code> specifies how each raw argument becomes
a value: with `string`, the default, each is one `string` value, exactly as
given; with `fval1`, `fvj1`, `json`, or `jsonc`, each is parsed as exactly one
value of that format (for `fval1`, the `fval1:` prefix is allowed, as when
reading one value); and with `flan-code`, each is parsed as a program, whose AST
is the value, as [Flan code](#reading-flan-code) is read.
An argument that does not parse is a usage error naming the argument's position,
found before any input is read, and located in the argument's text:
``(argument #2):1:1: Unexpected word: `x`.`` The option takes no variants, since
an argument is a whole item, and is accepted with no arguments to describe.

```console
$ fvi --no-read --write-format=compact 'args' one '[2]'
["one","[2]"]

$ fvi --no-read --arg-format=fval1 --write-format=compact 'args' one '[2]'
(argument #1):1:1: Unexpected word: `one`.

$ fvi --no-read --arg-format=fval1 --write-format=compact 'args' '"one"' '[2]'
["one",[2]]

$ fvi 'it[args[0]]' port <<<'{ host: "localhost", port: 8080 }'
8080
```

Since everything after the expression is an argument, an option meant for
`fvi` has to come before the expression; `--` ends the options, so an
expression beginning with `--` goes after it, and so do arguments that look
like options.

### Reading nothing

`--no-read` reads no input at all: stdin is not opened, and the statement
sequence is evaluated exactly once, with its results written as usual. Since nothing is
read, the environment does not bind `it`: every expression must start from a
literal or from what the program imports (see the [Flan](../flan/README.md)
page), and an expression argument (or `--load-from`) is required. An expression
that mentions `it` (the usage error states the reason: ``Unbound variable: `it`
(there is no input with `--no-read`).``) or any other variable, a missing
expression, `--read-from`, and `--read-value` are each a usage error.
`--read-format` is accepted alongside `--no-read`, though it has nothing to
describe yet: it names the default format for whatever reading may later be done
from an expression. This is the option for computing something from values
written on the command line:

```console
$ fvi --no-read '[1, 2, 3].length'
3

$ fvi --no-read --write-format=compact '"漢字".displayWidth
{ a: [1, 2] }[@a]'
4
[1,2]
```

A runtime error in this mode is reported without a source name, since there
is none: <code><i>program</i>:<i>line</i>:<i>column</i>-<i>endColumn</i>:
<i>message</i></code>.

### Reading FVJ1

`--read-format=fvj1` reads the input as the [FVJ1 encoding](../formats/fvj1.md)
instead of FVAL, with either `multi` or `whole-file`. With `multi` the input
is a series of `fvj1:` texts, with JSON whitespace allowed between them.

```console
$ fvi --read-format=fvj1 <<<'fvj1:{"/Donut@2":{"coated":true,"filled":false}}'
#Donut@2 {
  coated: true,
  filled: false
}

$ fvi --read-format=fvj1 --write-format=compact <<<'fvj1:[1,{"/hole":2},{"/BigInt@1":"AQ"}]'
[1.0,hole*2,1]
```

A syntax error in FVJ1 input is reported the same way as any other, with its
line and column.

### Reading JSON and JSONC

`--read-format=json` reads the input as plain [JSON](../formats/json.md), and
`--read-format=jsonc` as JSON with `//` and `/* */` comments, with either
`multi` or `whole-file`. With `multi` the input is a series of JSON texts, with
whitespace (and comments, for JSONC) allowed between. Every JSON number is a
float; nothing JSON cannot carry is invented.

```console
$ fvi --read-format=json <<<'{"a": [1, 2.5], "b": null}'
{
  a: [
    1.0,
    2.5
  ],
  b: null
}

$ fvi --read-format=jsonc --write-format=compact <<<'[1, /* two */ 2] // done'
[1.0,2.0]
```

## Expressions

The first non-option command-line argument is a top-level program, its
statements one per line or separated by `;` (see [top-level
programs](../flan/programs.md#top-level-programs)), to run against each value
that was read; the arguments after it are the program's [arguments](#arguments).
(With `--load-from`, the program comes from a file instead; see
[below](#loading-the-program-from-a-file).) The program is written in
[Flan](../flan/README.md): its literals are FVAL1's, plus the tags FVAL1
cannot carry, so a program can make a value that no FVAL1 input can. Each
expression statement emits its result, which `fvi` writes as it is
produced (an expression which produces `void` emits nothing), and a
[declaration](../flan/declarations.md#const-declarations) or an
[assignment](../flan/declarations.md#let-declarations-and-assignments) emits
nothing. The program is a function of the value read, its argument `it`,
and runs afresh for each value read, so a declaration is
evaluated once per value and nothing it binds (a `let`'s variable
included) carries over to the next. A top-level program has no result of
its own, so a `=>` statement, which ends a
[block](../flan/blocks.md#blocks), is a syntax error in it.
Expressions are evaluated in an environment of variable bindings. The
[global environment](../flan/grant.md) binds
none; the program's argument is `it`, the value that was read (not bound
with `--no-read`, where the program has no such argument; see
[Reading nothing](#reading-nothing)). One run of `fvi` runs the program
in one [vat](../flan/vats.md), whatever it reads.

That vat is the program's own, made from it as a
[top-level program](../flan/vats.md#top-level-programs) (as
`flanCode.parse(text, form: @topLevel, itemName: @it)` makes one, `itemName`
left out with `--no-read`), and granted the capabilities listed below. `fvi`
calls the vat's `init` once, before reading any input, with its result file, the
format `--write-format` names, and that option's keyword arguments (as
`resultFile`, `format`, and `print`, which the program does not see), which
gives the vat's face; then, for each value read, it calls
the face's `run` with the value, and the program writes each result
itself, as it is made. With `--no-read`, `fvi` calls `run` once, with
nothing. So the results, and what the program writes directly (to
`stdout`, say), come out in the order they are made, the emit function's
(`emit`) included. The exit status and the text and
location of an error are as for a program run directly: an error which
the program raises and does not catch ends that run, reaching `fvi` from
its call of `run`, and its `exit.break(...)` ends its vat; either way, `fvi`
ends with the status which that gives.

Every program has the [universal
prelude](../flan/imports.md#the-universal-prelude): imports of the
classes `Any`, `Value`, `Object`, the data types' classes, `Error`, and
`Function`, so that `it as Float` needs no import. A program given on the
command line (not loaded with `--load-from`) has the [command-line
prelude](../flan/imports.md#the-command-line-prelude) too: imports it
has without writing them, of the namespaces `base`, `dataFormats`, `errors`,
`implementation`, and `tty` (so `dataFormats.json`). A prelude's imports are the
first of the program's, and their names are declared as any import's are, so the
program may not declare them again. A program loaded with `--load-from` has only
the universal prelude. Either way, as a top-level program, it has the names of
the [top-level form's prelude](../flan/programs.md#top-level-programs) which it
uses without binding them: `emit`, which writes a result, and `exit`, its vat's
[exit
breaker](../../src/flan-system/skeletons/core/base/Breaker.flan#exit-in-a-top-level-program).

The program [imports](../flan/imports.md#imports), before its other statements,
what else it uses, from every [import source](../flan/imports.md) `fvi` offers,
the `core:` ones; and it uses by name what its vat
[grants](../flan/grant.md#the-grant) it, the vat's capabilities (the streams
`stdin`, `stdout`, and `stderr`, the [file
system](../../src/flan-system/skeletons/core/base/FileSystem.flan) `fileSystem`,
the [terminal object](../../src/flan-system/skeletons/core/base/Terminal.flan)
`terminal`, which reaches the controlling terminal, and
[`debugger`](../../src/flan-system/skeletons/core/base/Debugger.flan)) and the
run's [`args`, `argv`, and `env`](../flan/grant.md#args-argv-and-env): `env` is
a record of the environment variables, `argv` an array of the raw command-line
arguments (the program as the host names it, then every argument exactly as
given), and `args` the arguments after the expression, translated per
`--arg-format`. An import of a source or a name which is not there is a usage
error, located at the import and found before any input is read, as an unbound
variable is.

The program reads stdin through `stdin`, an [input
stream](../../src/flan-system/skeletons/core/base/InputStream.flan), as a
program run by [`flan`](./flan.md) does. Where `fvi` reads its input from stdin
too, the two share it: `fvi` reads it through the same `stdin`, with the methods
of [`core:dataFormats`](../../src/flan-system/skeletons/core/dataFormats.flan),
as a program would, and each read, the program's or `fvi`'s, takes bytes the
other has not, so a program which reads `stdin` while `fvi` reads values from it
takes some of the input which `fvi` would have read. Which bytes each gets is
not specified. Once `fvi` has read stdin to its end, it
[closes](#reading-from-files) it, for the program too: a read of `stdin` after
that, as in a run against the one value of a `whole-file` read, is the error
``Cannot read from `stdin`: it is closed.``, and so is a read by `fvi` of a
`stdin` which the program has closed. `fvi` [writes out what output it has held
back](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail)
whenever the program might wait for input, so that a prompt comes out first. The
program opens files through `fileSystem`, the [file
system](../../src/flan-system/skeletons/core/base/FileSystem.flan), as a program
run by `flan` does, and `fvi` closes the files still open when the program ends,
however it ends. If it can't close one, it [reports
that](../../src/flan-system/skeletons/core/base/OutputStream.flan#closes-which-fail).

A variable in the program which is not `it`, and which no declaration before
it in the list declares (nor import binds, the prelude's included, if the
program has it), is a usage error, ``(program):<line>:<column>-<endColumn>:
Unbound variable: `<name>`.``, naming the first such variable in the order
written (and, for a few names, what to do instead; see the [error
catalog](../flan/errors.md#runtime-error-catalog)), located where it first
appears, and found before any input is read. (A declaration may give a name
which is bound already, `it` included, for the statements after it.) Passing no
expression argument is the same as just passing `it`, which is why the examples
above simply echo their input back in canonical form. Flan itself (variables,
literals, getter calls, method calls, bracket forms, and calls, and what each
yields) is specified in the [Flan](../flan/README.md) page, and the methods of
each type's class in the
[reference](../../src/flan-system/skeletons/core/base.flan).

For each value read, every expression of the list is evaluated in order and
each result is written, so the output is grouped by value. That holds for an
expression which starts from a literal and not from `it` (see the expressions
page): `[1, 2].length` yields `2` once per value read, and nothing at all when
the input holds no values.

```console
$ fvi 'it.class.name; it.length' <<<'[1, 2] "abc"'
@Array
2
@String
3
```

An argument of `--` marks the end of options: whatever follows it is taken as
the expression and then its arguments, even if it begins with `-`. So a
program which begins with `-` follows `--` (see the
[synopsis](#synopsis)); one which begins otherwise, such as `(-42).class`,
needs none.

An expression that fails on a value (a key of the wrong class, a `void` where a
value is required, a getter the value's class doesn't have) is an error for that
value, and processing stops there: with a list, the results of the statements
before it in the list are written, and nothing after. A program that does not parse, in any
of its statements, is a usage error, found before any input is read.

```console
$ fvi 'it[0] + 1' <<<$'[1]\n[2]\n[]\n[4]'
2
3
(stdin): (program):1:1-5: Cannot use an expression which produces `void` as a method argument.
```

### Loading the program from a file

<code>--load-from=<i>path</i></code> names a file to load the program from, in
place of the statements argument: no argument is taken as the statements, and
every non-option argument is one of [`args`](#arguments), the first
of them included. The file is read as UTF-8, and its text is a Flan
top-level program exactly as an expression argument would be, with comments and
line breaks as Flan allows; with `--no-read`, it satisfies the need for an
expression. It combines with `--read-value`, `--read-from`, and
`--arg-format` as an expression argument does. So, though it is in a file, it
cannot [declare a project](../flan/imports.md#declaring-a-project), which only
the program of a [project](../flan/imports.md#projects) can. A program file
takes the suffix `.flan` by convention; `fvi` does not check it.

<!-- examples: skip: reads files the page does not provide -->
```console
$ cat prog.flan
// The class of each value, then the arguments.
it.class.name
args

$ fvi --write-format=compact --load-from=prog.flan a --b <<<'[1, 2]'
@Array
["a","--b"]
```

Stdin is for values, so `--load-from=-` is a usage error, as are the option
without a path, the option repeated, and a file that cannot be opened:
<code>fvi: --load-from: <i>path</i>: Cannot open file: <i>code</i>.</code> A
program that does not parse, or whose text is not UTF-8, is the usage error a
program on the command line which does not parse would give
(<code>(program):<i>line</i>:<i>column</i>: <i>message</i></code>), located in the
file instead: <code><i>path</i>:<i>line</i>:<i>column</i>:
<i>message</i></code>.

## Output

Each result is written to the output (stdout, unless `--write-to` or
`--append-to` names a file; see [below](#writing-to-a-file)) in the selected
output form, followed by a newline. The output is canonical: it does not depend
on how the input was written, so `fvi` with no expression works as a
pretty-printer or a normalizer. An expression which
[produces `void`](../flan/evaluation.md#producing-void) has no result, and
nothing is written for it: no line, in any form. So `fvi 'it[@name]'` writes
the `name` of each value which has one, and nothing for the others, a
[bracket form](../flan/expressions.md) producing `void` for a missing key.

The form is selected with
<code>--write-format=<i>format</i>&#91;:<i>variants</i>&#93;</code>:

* _format_ is `fval1` (FVAL, the default), `fvj1`, `json`, `jsonc`, or
  [`debug`](../formats/debug.md).
* _variants_ is a comma-separated list drawn from `indented`, `compact`,
  `prefixed`, `full`, and <code>indent=<i>n</i></code>. The first two are
  mutually exclusive, and `indented` is what a format without variants gets.
  `prefixed` precedes each FVAL value with `fval1:`, and each `jsonc` value with
  the JSONC prefix, on a line of its own; neither `json` nor `debug` takes it,
  and `fvj1` (which always carries its own prefix) takes no variants at all.
  `full` is for `debug` alone, and has it write each value in full, however
  large (see [below](#debug)). <code>indent=<i>n</i></code> is the number of
  spaces per level of the indented form, an integer from 1 through 16, written
  in decimal digits with no leading zero (2 when not given); it goes with
  `indented`, and is an error with `compact`. It is the one variant with a value,
  written after an `=`.
* A list of variants with no format means `fval1:` and that list: `compact`
  is `fval1:compact`, and `compact,prefixed` is `fval1:compact,prefixed`.

An unknown format or variant, an empty or repeated variant, both indentation
variants, `indent` with `compact`, an `indent` out of range, not a
decimal integer, or with a leading zero, a variant with a value it does not take (or without the one
it takes), variants on `fvj1`, `prefixed` on `json` or `debug`, or `full` on
anything but `debug` is a usage error. A comma in place of the colon after a
format name is one too, and the message gives the form with the colon: the
message for `--write-format=fvj1,indented` suggests `fvj1:indented`.

A result FVAL1 cannot write, a value with a pickle tag outside the [type tag
syntax](../flan/values.md#tags) (such as `com.example.Draft`, which
has no version) or a hash tag outside the [tag
syntax](../flan/values.md#tags), or an [identity-bearing
object](../flan/values.md#identity-bearing-objects), is a runtime
error, reported like an access error and stopping the run;
`--write-format=debug` writes it.

### Indented form (the default)

Also selectable with `--write-format=indented` (that is,
`fval1:indented`). Unstructured values
take one line, except that a string with a newline in it is written as a
[multi-line
string](../../src/flan-system/skeletons/core/base/String.flan#canonical-output-syntax);
structured values are spread across lines with two-space indentation, or the
<code>indent=<i>n</i></code> variant's number of spaces.

```console
$ fvi <<<'undefined'
undefined

$ fvi <<<'#0x[1234 5678]'
#0x[12345678]

$ fvi <<<$'
  #base64[goodHash7: AAECAwQFBgcI]
  #0x[a.digest@1: 000102030405060708]'
#base64[goodHash7: AAECAwQFBgcI]
#base64[a.digest@1: AAECAwQFBgcI]

$ fvi <<<'["x", "y"]'
[
  "x",
  "y"
]

$ fvi <<<'{ a: 914, b: 226 }'
{
  a: 914,
  b: 226
}

$ fvi <<<'#Donut@2 { filled: false, coated: true }'
#Donut@2 {
  coated: true,
  filled: false
}

$ fvi --write-format=indent=4 <<<'{ a: [1, 2] }'
{
    a: [
        1,
        2
    ]
}

$ fvi --write-format=json:indent=1 <<<'{ a: [1.0, "x"] }'
{
 "a": [
  1,
  "x"
 ]
}
```

### Compact single-line form

`--write-format=compact` selects compact single-line form: one line per
result, with no spaces other than those inside quoted strings.

```console
$ fvi --write-format=compact <<<$'[10, 20]\n[30]'
[10,20]
[30]

$ fvi --write-format=compact <<<'{ "a": [1, 2], "b": undefined }'
{a:[1,2],b:undefined}

$ fvi --write-format=compact <<<'#Zoop@1(@boop)'
#Zoop@1(@boop)

$ fvi --write-format=compact,prefixed <<<'fval1: [1, 2]'
fval1:[1,2]
```

Compact form is the right choice when the output is going to be consumed by
another program line by line, or compared textually.

### `debug`

`--write-format=debug` writes each result in the [`debug`
form](../formats/debug.md), which can write any value: FVAL1 for every value
FVAL1 can write, and otherwise the same layout with the tags FVAL1 cannot carry
written anyway. It takes `indented` (the default) and `compact`, but not
`prefixed`. A large value is [cut
short](../formats/debug.md#cutting-large-values-short), unless the variant
`full` is given, which turns each of its limits off.
It writes with
[`debugger.format`](../../src/flan-system/skeletons/core/base/DebuggerFormat.flan),
in the program's own vat, so that an object of a [class a program
defines](../flan/classes.md#output-forms) is written with its instance
variables, `#P(12) {x:1}`; what a program writes with `core:dataFormats`'
`debug` never shows them.

```console
$ fvi --no-read --write-format=debug:compact '#"Odd Tag"(#base64["x-y": AA])'
#"Odd Tag"(#base64["x-y":AA])

$ fvi --no-read --write-format=debug 'import { json } from core:dataFormats; json'
#ValueFormat(json)
```

### FVJ1

`--write-format=fvj1` writes each result in the [FVJ1
encoding](../formats/fvj1.md), one text per line. This is the canonical FVJ1
form: `fvj1:` and compact JSON with keys in code point order.

```console
$ fvi --write-format=fvj1 <<<'#Donut@2 { filled: false, coated: true }'
fvj1:{"/Donut@2":{"coated":true,"filled":false}}

$ fvi --write-format=fvj1 <<<'[1, 2.0, #0x[01], undefined]'
fvj1:[{"/BigInt@1":"AQ"},2,{"/Bytes@1":"AQ"},{"/Undefined@1":null}]
```

A pickle whose tag FVJ1 cannot carry is a runtime error, reported like an
access error and stopping the run.

### JSON

`--write-format=json` writes each result as plain
[JSON](../formats/json.md), in an indented form like FVAL1's,
and `json:compact` in a compact form with no whitespace at all;
`--write-format=jsonc` writes exactly the same text, and `jsonc:prefixed`
writes the JSONC prefix, the comment `// -*- jsonc -*-`, on a line of its own
before each result, as `fval1:prefixed` writes `fval1:` before each. A result JSON has no form for, an `int` included, is a
runtime error, reported like an access error and stopping the run: death
before confusion.

```console
$ fvi --write-format=json <<<'{ a: 1.0, b: [true, "x"] }'
{
  "a": 1,
  "b": [
    true,
    "x"
  ]
}

$ fvi --write-format=json <<<'{ a: 1 }'
(stdin): Cannot write a value of class `Int` as JSON.
```

### Writing to a file

<code>--write-to=<i>path</i></code> writes the results to a file instead of
stdout, and <code>--append-to=<i>path</i></code> appends them to one. A _path_
of `-` means stdout, for either option, and stdout is the output when neither is
given; a file named `-` is given as `./-`. Whichever names it, the file is the
output. So [incremental writing](#incremental-writing) and [terminal
output](#terminal-output) (color, the width, the background query) depend on
whether the output is a terminal, and not on whether stdout is. `--help`,
`--version`, and every message are not results, and go to stdout and stderr as
always.

The file is opened once, after every other check of the command line and
before any input is read, and created if it does not exist: `--write-to`
empties it first, as the shell's `>` does, and `--append-to` keeps what it
holds and writes after it, as `>>` does, without looking at it (so a result
appended to a file that does not end with a newline starts on that file's
last line). A file that cannot be opened is a usage error, reported before any
input is read, as <code>fvi: --write-to: <i>path</i>: Cannot open file:
<i>code</i>.</code> (or `--append-to`). There is no check that the output is not
also an input: with `--write-to`, such an input is emptied before it is read.

If the run fails, the file holds what was written before the failure; it is
not removed, and nothing is written to a temporary file first. Making a
text whole before writing it is per result, not per file (see below). The output
is [written in
batches](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail),
as stdout is, and is written out when stdout would be.

Each option may be given once, and the two cannot be combined: either is a
usage error, ``fvi: Cannot repeat `--write-to`.`` or ``fvi: Cannot combine
`--write-to` with `--append-to`.``

```console
$ fvi --write-format=compact --write-to=out.txt --read-value='[1, 2]'
$ fvi --write-format=compact --append-to=out.txt --read-value='"x"'
$ cat out.txt
[1,2]
"x"
```

### Incremental writing

<code>--incremental-writes=<i>mode</i></code> specifies how each result's text
is written:

* `on`: Incremental: the result's text is written as it is made.
* `off`: Whole: the result's whole text, with its newline, is made, and then
  written in a single write.
* `auto`: `on` when the output is treated as a terminal, and `off` otherwise.
  Default.

`auto` depends on [whether the output is treated as a
terminal](./terminal-output.md#whether-the-output-is-a-terminal), as the
detection of color and of the width does. The output (stdout, or the file
`--write-to` or `--append-to` names) is treated as a terminal when it is one,
unless `--tty=none` says to treat it as not one. It does not look at stderr, at
stdout when it is not the output, or at the write format, so `debug` output to a
file is written whole, and FVAL1 output to a terminal incrementally, even with
`--write-to=/dev/tty` and stdout redirected. Any other _mode_, or none, is a
usage error.

Either way, the results are written one at a time, in order, each followed by
a newline, and the text written for a result is the same, byte for byte. With
`on`, a result's text goes out in batches as it is made, so that the start
of a large result is written before its end has been made. Text which is styled
or laid out (as it is at a terminal, by default) is made a line at a time, since
a line is [wrapped](../formats/styled-output.md#wrapping) as a whole: each line
goes out when it is complete. With `off`, a result's text goes out in one write,
never split into several, so that each result is a unit as far as the operating
system allows. (POSIX keeps a write to a pipe from being mixed with what others
write there only up to `PIPE_BUF` bytes, and a reader may still get it in
several pieces.) It is each result that is made whole, not the run: the results
before one that cannot be written stay written under either setting.

The two settings differ when a result cannot be written: when it nests too deep,
has a tag the format cannot carry, has no form in JSON, or has text too long for
a string (see below). With `off`, none of its text is written. With `on`, the
text made before the point of failure is written. Where the text is styled or
laid out, that is the lines completed before the failure, since it is made a
line at a time: the line in progress is not written, so a compact result, which
is one line, writes none of its text. Nothing else marks the text as partial:
`fvi` writes that text, and then the error message on stderr, which starts on [a
line of its own](./terminal-output.md#an-error-messages-line) at a terminal, and
exits with status `1`. All of that text is written to the output before anything
is written to stderr. To an output that is not treated as a terminal, the
partial text ends where it ends. So with `on`, a value nested one level too deep
is written as the openers of its first 512 levels, and a JSON array with an
`int` in it as its text before the `int`:

```console
$ fvi --incremental-writes=on --write-format=json:compact --read-value='[1.5, 2]' 2>&1
[1.5,(value #1): Cannot write a value of class `Int` as JSON.

$ fvi --incremental-writes=off --write-format=json:compact --read-value='[1.5, 2]' 2>&1
(value #1): Cannot write a value of class `Int` as JSON.
```

With `on`, `fvi` never holds a result's whole text, so the text of a result
has no limit on its length: a value whose text would be longer than a string
can be (see [sizes](../limits.md#sizes)) is written, where with `off` it is an
error. A single piece of the text, such as the quoted text of one string, is
still bounded as a string is.

Making a result's text whole first helps only with errors in making that text,
and not in writing it: a write that fails partway, as when the reader of a pipe
goes away or a disk fills up, can leave part of a result written under either
setting.

### Printing

A program prints with the
[streams](../../src/flan-system/skeletons/core/base/OutputStream.flan) `stdout`
and `stderr`, which are the standard output and the standard error of the
process, whatever the output options are: with `--write-to` or `--append-to`,
the results go to the file and what is printed to `stdout` still goes to the
standard output. A program which closes one of them [closes
it](../../src/flan-system/skeletons/core/base/OutputStream.flan#closing-a-standard-stream)
for `fvi` too: for the results, if they go to the standard output, or for
`fvi`'s messages.

What is printed and the results come out in the order they are produced, under
either `--incremental-writes` setting: text printed while an expression is
evaluated is written before that expression's result, and everything printed or
written before an error is written before its message. A value printed with a
data format's `write` is written whole, or as it is made, as the
[`incrementalWrites`](../../src/flan-system/skeletons/core/dataFormats.flan#the-print-keyword-arguments)
keyword argument of that call says, wherever it is printed to;
`--incremental-writes` is about the results, and has no part in it.

A value which a program prints to `stdout` or `stderr` takes `fvi`'s settings
for that stream where the program does not say how: one printed with no
[`palette` or no
`width`](../../src/flan-system/skeletons/core/dataFormats.flan#the-style-keyword-arguments)
of its own is colored and laid out as the `--tty` option and where the stream
goes decide (see [terminal output](./terminal-output.md#what-it-applies-to)),
whatever the results are, and wherever they go. A string which it prints is
plain, unless the program gives it a
[style](../../src/flan-system/skeletons/core/base/OutputStream.flan#the-style-of-a-printed-string).
The results themselves are printed as [below](#terminal-output).

```console
$ fvi --write-format=compact 'import { debug } from core:dataFormats; stdout.printStr("before\n"); it; debug.write(stdout, it.length)' <<<'[1, 2]'
before
[1,2]
2
```

### Terminal output

`fvi`'s results, and what its program prints, are colored and laid out to suit
where they go, by the `--tty` option. The page on [terminal
output](./terminal-output.md) specifies that for `fvi` and `flan` together.
What is `fvi`'s alone:

* **The output is where the results go:** stdout, or the file which `--write-to`
  or `--append-to` names. How the results are printed depends on whether that
  output is a terminal, and not on whether stdout is. So results written with
  `--write-to=/dev/tty` are laid out and colored for the terminal with stdout
  redirected, and those written to an ordinary file are plain, though stdout is
  a terminal.
* **It is decided once,** as the output is opened, before any input is read:
  whether the output is treated as a terminal, its width, and its palette, the
  terminal asked for its background where that is needed. That is so however
  many results there turn out to be, none included.
* **The results are printed as a data format's `write` prints.** From its write
  format, its `--tty` option, its `--incremental-writes` option, and what it
  detects, `fvi` determines a format, and the keyword arguments for that
  format's
  [`write`](../../src/flan-system/skeletons/core/dataFormats.flan#the-print-keyword-arguments):
  a layout, a prefix or none, a width or none, whether the text is written as it
  is made, and a palette or none. So a program which calls that format's `write`
  with the same keyword arguments writes exactly what `fvi` writes for a result.

## Help and version

`--help` prints a usage summary and `--version` prints the tool's version, each
to stdout (whatever `--write-to` or `--append-to` names, which is not opened).
Either one does nothing else: no input is read, no expression is evaluated, and
the exit status is zero. Each acts where it is among the options, as
[`core:options`](../../src/flan-system/core/options.flan#options-which-stop-the-parsing)
reads them: a mistake before it is reported, and nothing after it is read, so
the first of the two acts; after the program, `--help` is the program's
argument.

```console
$ fvi --bogus --help
fvi: Unknown option: --bogus
Try `fvi --help`.

$ fvi --no-read --write-format=compact 'args' --help
["--help"]
```

<!-- examples: skip: the version varies -->
```console
$ fvi --version
fvi <version>
```

## Errors and exit status

`fvi` reports every error on stderr, and its exit status indicates what kind
it was:

* `0`: Success: every value was read and every result written.
* `1`: A value error: something about the input, or about evaluating the
  program against a value.
* `2`: A usage error: something about the command line. One whose message
  cannot be written is `1`, as for any write which fails.
* `141`: A write found that the reader of stdout or stderr had gone away, which
  ends the run at once, quietly, whatever status it was to end with (see [writes
  which
  fail](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail)).

The program itself may end the run early, with any status from 0 to 255, by
calling <code>exit.break(<i>status</i>)</code> (or `exit.break()`, for 0; `exit`
is `intrinsics.exit`, the [exit
breaker](../../src/flan-system/skeletons/core/base/Breaker.flan#the-exit-breaker)).
The run ends at once, running no `finally`: the results written before stay
written, and nothing more is read. Since the program chooses the status, `1` and
`2` from it mean whatever the program means by them, as the program likes; no
message is written for it.

```console
$ printf '1 2 3 4' | fvi 'it == 3 ? exit.break(5) : it'; echo "status $?"
1
2
status 5
```

A value error (status `1`) is any of:

* A `--read-from` file cannot be opened or read, `-` is given again after
  stdin has been read and closed, or an input is not valid UTF-8.
* A value cannot be parsed. With `multi`, the default, this includes anything
  left over on stdin that is not a value.
* The `whole-file` variant was given and the input held zero values or more
  than one.
* The program cannot be evaluated against a value, which includes a failure
  of the engine in evaluating it, such as running out of stack.
* A result cannot be written in the write format: a value with a tag FVAL1
  cannot carry, a value JSON has no form for, or a pickle whose tag FVJ1
  cannot carry.
* A write to stdout, to stderr, or to the file `--write-to` or `--append-to`
  names fails where the output goes, as when a disk fills up, other than by
  finding the reader of stdout or stderr gone (status `141`).
* One of those, or a file which the program opened, can't be closed as the run
  ends (see [closes which
  fail](../../src/flan-system/skeletons/core/base/OutputStream.flan#closes-which-fail)).
  The status is `1` even if the program gave another, or there is a usage error.

A usage error (status `2`) is any of:

* An option that takes a value is given without one, or with an empty one
  (`--write-to=`), reported as ``fvi: `--<option>` needs <what>.``, what it
  needs being what its usage line calls its value (``fvi: `--write-to` needs a
  path.``). `--read-value` takes text to read, so an empty value is read,
  and is the syntax error of an empty text (or, with `--read-format=string`,
  the empty string). `--tty`'s empty value is not a record, so it is this
  error: ``fvi: `--tty` needs a record.``
* An option is unrecognized, malformed, or combined with an incompatible
  option (such as `--read-value` with `--read-from`, with `--no-read`, or with a
  `--read-format` variant; a repeated `--read-from` with `whole-file`; or
  `--read-from` with `--no-read`),
  `--read-format` or `--write-format` is malformed (an unknown format or
  variant, a variant alone on `--read-format`, an empty or repeated variant,
  `indented` with `compact`, `multi` with `whole-file`, two splitting
  variants, a splitting variant on anything but `string` with `multi`,
  variants on `fvj1`, `prefixed` on `json` or `debug`, or `full` on anything
  but `debug`), or
  `--incremental-writes` has a malformed value, or `--tty` is repeated or is
  not [as that option takes it](./terminal-output.md#the---tty-option), or
  `--arg-format` names an unknown format or has variants.
* `--load-from` has no path, is repeated, names stdin (`-`), or names a file
  that cannot be opened.
* `--write-to` or `--append-to` has no path, is repeated, is combined with the
  other, or names a file that cannot be opened.
* Neither an expression argument nor `--load-from` is given with
  `--no-read`.
* An argument after the expression does not parse in the `--arg-format`
  format.
* The expression mentions a variable it neither imports nor declares, other
  than `it`, or `it` with `--no-read`, where no value is read.
* The expression imports from a source which is not there, or a name which its
  source does not have.
* The expression cannot be parsed. The expression is part of the command
  line (or named by it, with `--load-from`), so a malformed one is a usage
  error even though the message is a language-level syntax error.

In every case, any output already produced for earlier values stays produced;
`fvi` does not buffer results in order to withhold them on a later error. With
`--incremental-writes=on`, so does the text of a result that fails partway; see
[incremental writing](#incremental-writing). A
usage error is reported before any input is read, so it produces no output,
and is reported as two lines on stderr:

<pre>
fvi: <i>message</i>
Try `fvi --help`.
</pre>

A file that cannot be opened is reported as
<code>fvi: <i>path</i>: Cannot open file: <i>code</i>.</code>, where _code_ is
the host's error code alone, such as `ENOENT` (or <code>fvi: <i>path</i>: Cannot
open file.</code> if the host gives none); a file an option names, as that
option's usage error (<code>fvi: --write-to: <i>path</i>: Cannot open file:
<i>code</i>.</code>). An input whose read fails partway, as with an I/O error,
is reported at the input, as <code><i>source</i>: Cannot read:
<i>code</i>.</code> (a value error), where _code_ is the host's error code
alone, such as `EIO`; a file an option names, as that option's usage error
(<code>fvi: --load-from: <i>path</i>: Cannot read: <i>code</i>.</code>). One
which can't be closed once it is read is reported likewise, as <code>Cannot
close: <i>code</i>.</code>

A value error is reported even if results from before it can't be written, to
stdout or to the file of `--write-to`. The failure of that
[write](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail)
is then reported on a line of its own, after the error.

Four of the usage errors above have a location: an argument that does not parse,
a variable `fvi` does not bind, an import of what is not there, and an
expression that cannot be parsed. Each is reported as one line on stderr, which
begins with that location, with no `fvi:` and no pointer to `--help`:

<pre>
(argument #<i>N</i>):<i>line</i>:<i>column</i>: <i>message</i>      (an argument that does not
                                                 parse)
(argument #<i>N</i>): <i>message</i>                  (one which the engine fails
                                                 in parsing)
<i>program</i>:<i>line</i>:<i>column</i>: <i>message</i>            (a syntax error in the
                                                 expression)
<i>program</i>:<i>line</i>:<i>column</i>-<i>endColumn</i>: <i>message</i> (an unbound variable,
                                                 or an import of what
                                                 is not there)
</pre>

where an unbound variable is located by its extent at its first appearance, and
an import by the extent of its statement.

A message begins with `fvi:` only if it has no location. One which has a
location begins with that instead. So a language-level error (a value in the
input that does not parse, an expression that cannot be evaluated, or a result
that cannot be written) is reported as one line on stderr:

<pre>
<i>source</i>:<i>line</i>:<i>column</i>: <i>message</i>                        (a syntax error in
                                                            the input)
<i>source</i>: <i>program</i>:<i>line</i>:<i>column</i>-<i>endColumn</i>: <i>message</i> (a runtime error)
<i>source</i>: <i>message</i>                                        (one with no line
                                                            and column)
</pre>

_source_ names the input: `(stdin)`, the path given to `--read-from`, or
<code>(value #<i>N</i>)</code> for the N-th `--read-value` option (see [the
names of sources](../flan/errors.md#the-names-of-sources)); with `--no-read`
there is no source, and the runtime-error form has no
<code><i>source</i>:</code> part. _program_ is `(program)`, or the path given to
`--load-from`, and the lines and columns locate the extent of the part of the
program's text where the error arose, from its first character through its last;
a part which crosses lines ends <code>-<i>endLine</i>:<i>endColumn</i></code>,
and a part of one character is located by its start alone,
<code><i>line</i>:<i>column</i></code> (see the [errors
page](../flan/errors.md#runtime-errors)). The rest is the error's message, which
the manual's [errors page](../flan/errors.md) specifies exactly, so every
implementation of `fvi` reports the same text. A failure of the engine in
parsing the program, an argument, or the input, in evaluating the program, or in
writing a result, has no line and column, and is reported with the message of
the problem [`EngineFailure`](../flan/errors.md#enginefailure), whose entry
states what is promised of it: for running out of stack, as a program whose
recursion is too deep does, both the JavaScript and the Rust implementation
report <code><i>source</i>: The engine failed: the stack overflowed.</code>. In
parsing an argument, <code>(argument #<i>N</i>)</code> is in place of _source_;
in parsing the program, there is nothing in its place; and for both, the exit
status is a usage error's. A program that does not parse is reported with a
usage error's exit status, but located rather than begun with `fvi:`, and with
no second line:
<code>(program):<i>line</i>:<i>column</i>: <i>message</i></code>, the same
_message_ the errors page specifies; for a program loaded with `--load-from`,
the location is <code><i>path</i>:<i>line</i>:<i>column</i></code>. An
argument's value that does not parse (`--arg-format`) is reported the same way,
located in the argument
(<code>(argument #<i>N</i>):<i>line</i>:<i>column</i>: <i>message</i></code>).

## Typical shell usage

Pretty-print a value held in a file, or normalize it to its canonical text:

<!-- examples: skip: reads files the page does not provide -->
```console
$ fvi < some-value.txt
$ fvi --write-format=compact < some-value.txt > some-value.compact.txt
```

Pull one field out of a value:

<!-- examples: skip: reads files the page does not provide -->
```console
$ fvi 'it[@config][@port]' < service.txt
8080
```

Validate that a file holds exactly one well-formed value, caring only about
the exit status:

<!-- examples: skip: reads files the page does not provide -->
```console
$ if fvi --read-format=fval1:whole-file < candidate.txt > /dev/null; then
    echo valid
  fi
```

Check a value written inline, without a here-string:

```console
$ fvi --read-value='{ a: 1, b: [2, 3] }' 'it[@b].length'
2
```

## Implementations

This project has two implementations of `fvi`, which are required to behave
identically. One conformance suite (see `conformance/README.md`) has the cases
for both, and each change to the project is checked by running all of it against
the JavaScript and against the native Rust binary.

* `src/flan-js`: pure JavaScript, run with Node.
* `src/flan-rust`: a native Rust binary, and a WASM build (`fvi.wasm`,
  targeting `wasip2`) runnable via `wasmtime`, which the same suite can be run
  against.

A third, `src/flan-js-wasm`, has no code yet. It is to be JavaScript bindings to
the Rust WASM library, run with Node.

See the `README.md` in each of those directories, and
`docs/development/building.md` for how to build them.

`fvi` itself is written in Flan, as a system program which an implementation runs
in a vat of its own: `src/flan-system/programs/fviMain.flan`, the same for every
implementation. Each implementation provides what that program needs of its
host, which is specified in `src/flan-system/README.md`.

## References

* Node's [single-executable
  applications](https://nodejs.org/api/single-executable-applications.html): the
  standalone binary.
* The Common Fabric [`labs`](https://github.com/commonfabric/labs) project: the
  FVJ1 format (`--read-format=fvj1`, `--write-format=fvj1`) and the `fid1` and
  `sha256` hash algorithms, through the manual's pages on them.
* [RFC 8259](https://www.rfc-editor.org/rfc/rfc8259.html): JSON
  (`--read-format=json`, `--write-format=json`, and the `jsonc` variants),
  through the manual's [JSON page](../formats/json.md).
* POSIX.1-2024 (IEEE Std 1003.1-2024), Base Definitions,
  [12.2 Utility Syntax
  Guidelines](https://pubs.opengroup.org/onlinepubs/9799919799/basedefs/V1_chap12.html):
  Guideline 10, `--` as the end of the options, and Guideline 13, `-` as
  stdin (or stdout, for `--write-to` and `--append-to`).
* The GNU C Library manual's [Program Argument Syntax
  Conventions](https://sourceware.org/glibc/manual/latest/html_node/Argument-Syntax.html):
  long options, and `--name=value` for an option's argument, the only form
  `fvi`'s options take.
* The GNU Coding Standards'
  [Standards for Command Line
  Interfaces](https://www.gnu.org/prep/standards/html_node/Command_002dLine-Interfaces.html):
  `--help` and `--version`.
