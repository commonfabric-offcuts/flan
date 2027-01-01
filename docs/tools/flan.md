The `flan` command
==================

`flan` runs a [Flan](../flan/README.md) program, as `node`, `java`, or
`python` run theirs: given a program, it reads and runs it once with its
arguments, and the program's output is what it prints; given no program at a
terminal, it starts an [interactive session](#interactive-session). Flan
itself, the language, is the same whether `flan` runs it or
[`fvi`](./fvi.md) evaluates it against values; this page covers the
command.

## Synopsis

<pre>
flan [<i>option</i> ...]
flan [<i>option</i> ...] [--] <i>program-path</i> [<i>arg</i> ...]
flan [<i>option</i> ...] --eval [--] <i>program</i> [<i>arg</i> ...]
flan [<i>option</i> ...] --check [--] <i>program-path</i>
flan --help
flan --version
</pre>

Options:

* `--eval`: take _program_ as the program's text, in place of a path, and
  print the program's value, if it has one (see [below](#running)).
* `--check`: load the program and all of its modules, and report everything
  found to be wrong with them, instead of running it (see
  [below](#checking-a-program)).
* `--debug-ast`, `--debug-ast=docs`: write the program's AST instead of
  running it, with `=docs` keeping its doc comments' text (see
  [below](#writing-the-ast)).
* <code>--tty=<i>record</i></code>: the tty options, a record,
  <code>@<i>path</i></code> for a file holding one, or `none` (see
  [below](#terminal-output)).

The options come before the program; everything after it is an argument of
the program, even an argument that looks like an option. `--` ends the options
explicitly, for a program path that begins with `-`. `--help` writes a usage
summary, and `--version` the version, to stdout.

## The program

_program-path_ names the file holding the program, which is read as UTF-8, all
of it before any is parsed. A program is a [block](../flan/blocks.md#blocks)
without its braces: its statements, and optionally a final `=>` statement. With
`--eval`, it may instead be one expression, after any
[imports](../flan/imports.md#imports): a single statement which is an
expression, with no `;` and no `=>` (a [function
statement](../flan/functions.md#function-statements) is not an expression). The
path `-` means stdin. With `--eval`, _program_ is the program's text itself, and
`-` is then just that text.

A program in a file `project.flan` or `project.fval1`, and only such a one, is
that of a [project](../flan/imports.md#projects), and can import from modules of
its own, in [other files](#the-files-of-a-project) there. If _program-path_ is
that of a directory, with or without a `/` after it, `flan` runs the project in
it: the program is the one project file in the directory. It is an error if
there is none, or if there are both. No other name is looked for, and nothing is
looked for anywhere else. A project file which is given by its own path is the
one which runs, whatever is beside it, the other one included.

```console
$ flan /
flan: /: Cannot run a directory with no `project.flan` or `project.fval1`.
```

The program's name, which locations and the AST's spans give, is the path as
given, and for a directory, that with a `/` after it and then the name of the
project file, such as `greetings/project.flan`; `(stdin)` for a program read
from stdin, as `fvi` names stdin; and `(program)` for one given with `--eval`,
as `fvi` names the program it is given (see [the names of
sources](../flan/errors.md#the-names-of-sources)). As the program of a project
runs, its locations have the name `project:project` instead (see [locations in a
project](../flan/imports.md#locations-in-a-project)).

A program may also be given as its AST (see [below](#running-an-ast)): text
which begins with the [FVAL1](../formats/fval1/README.md) format prefix
`fval1:`, after nothing but space, tab, newline, or carriage return (FVAL1's
[whitespace](../formats/fval1/README.md#tokens-whitespace-and-comments)
characters, which are Flan's too), is read as one FVAL1 value, the program's
AST, rather than parsed as Flan. No Flan program can begin with a format
prefix, so the two never clash. A comment does not count as whitespace here,
though FVAL1 and Flan take one as whitespace elsewhere: text with a comment
before the prefix, `//` or `/* */`, is read as Flan, where the prefix is a
syntax error (``Cannot use the format prefix `fval1:` in an expression.``).

### The files of a project

The directory of a [project](../flan/imports.md#projects) is that of its project
file. The path of a module is that directory's, as it is in the path of the
program, then the module's [name](../flan/imports.md#the-names-of-modules) with
a `/` in place of each `.`, and then one of the project's
[suffixes](../flan/imports.md#declaring-a-project), which is `.flan` if it does
not declare any. For a module which is a directory, the last part of the name
comes once more before the suffix. So where `flan` is given `tools/gen`, or
`tools/gen/project.flan`, the module `project:parser.tokenizer` is one of these:

* `tools/gen/parser/tokenizer.flan`
* `tools/gen/parser/tokenizer/tokenizer.flan`

For each part of the name, from the left, `flan` looks for a file with each of
the suffixes, and for a directory. There has to be just one of all these. In a
directory, it looks for a project file, which there may not be, and then for the
module's own file, in the same way. The file of a module on the way to another,
such as `tools/gen/parser/parser.flan` here, is read if the import depends on
what that module [exports](../flan/imports.md#exporting-a-module). `flan` looks
for each module which is exported, too, and does not read it for that. It looks
only at what a name in an import or an export leads to, so it does not report
anything wrong elsewhere, such as a file next to a directory of its name.

A file which is there counts even if it can't be opened. `flan` checks nothing
else about the file system, such as whether the case of a name is that of the
file's, or whether there is a symbolic link on the way. A link to a directory is
a directory, and one which leads to nothing is not there. A module's file is
read as UTF-8, and has the module's text or its AST, as its suffix says. The
suffix of the project file does not say how that is read, which is [as it is for
any program](#running-an-ast).

`--debug-ast` parses only the program, and loads none of its modules.

## Running

Every program has the [universal
prelude](../flan/imports.md#the-universal-prelude): imports of the
classes `Any`, `Value`, `Object`, the data types' classes, `Error`, and
`Function`, so that `x as Float` needs no import, and of `intrinsics`. A program
given with `--eval` (as text, not an AST) has the [command-line
prelude](../flan/imports.md#the-command-line-prelude) too: imports it
has without writing them, of the namespaces `base`, `dataFormats`, `errors`,
`implementation`, and `tty` (so `dataFormats.json`). A prelude's imports are the
first of the program's, and their names are declared as any import's are. A
program from a file (or `-`, stdin), or given as an AST, has only the universal
prelude.

The program runs once, binding only what it
[imports](../flan/imports.md#imports) from the [import
sources](../flan/imports.md) `flan` offers, the `core:` ones, the
prelude's imports included, and the modules of its
[project](#the-files-of-a-project), and what its vat
[grants](../flan/grant.md#the-grant) it, which it uses by name (the
[global environment](../flan/grant.md) binds
nothing, and there is no `it`): the vat's capabilities (its streams,
`fileSystem`, `terminal`, `vats`, and
[`debugger`](../../src/flan-system/skeletons/core/base/Debugger.flan)) and the
run's [`args`, `argv`, and `env`](../flan/grant.md#args-argv-and-env):

* `args` is the arguments after the program, each a `string`.
* `argv` is the raw arguments, the command as the host names it first, then
  every argument as given, options and all.
* `env` is the environment variables.

The program runs as a block does: its statements in order, their values
discarded, and then its `=>` statement's expression, if it has one, for the
program's value. What the program prints to `stdout` and `stderr` (see
[streams](../../src/flan-system/skeletons/core/base/OutputStream.flan)) is its
output; a program run from a file prints nothing more. A program which closes
one of them [closes
it](../../src/flan-system/skeletons/core/base/OutputStream.flan#closing-a-standard-stream)
for `flan` too. With `--eval`, the program's value, if it has one, is printed to
`stdout` as the program's own <code>debugger.inspectTo(<i>value</i>,
stdout)</code> would print it with no options (see
[`debugger`](../../src/flan-system/skeletons/core/base/Debugger.flan)): an
object of a [class the program defines](../flan/classes.md#output-forms) is
printed with its instance variables (`#P(2) { x: 1 }`). It is the value of the
one expression, or of the block's `=>` statement. A block with no `=>`
statement, or whose result [produces
`void`](../flan/evaluation.md#producing-void) (as one marked `=> ?` may), prints
nothing, so `--eval 'a; b'` prints nothing where `--eval 'a; => b'` prints `b`'s
value, and `--eval '{ a: 1 }[@b]'` prints nothing.

The program reads stdin through `stdin`, an [input
stream](../../src/flan-system/skeletons/core/base/InputStream.flan), which
`flan` binds always: as bytes, or as values in the formats `fvi` reads, either
the whole rest of stdin as one value with a [data
format](../../src/flan-system/skeletons/core/dataFormats.flan)'s `readToEnd` (as
`fvi`'s `whole-file` reads stdin), or a value at a time through a format's
`reader` over a `RewindableInputStream`, the two kinds of read mixed as the
program likes. For a program given as `-`, `flan` reads stdin to its end for the
program's text and then closes it, so `stdin` is
[closed](../../src/flan-system/skeletons/core/base/InputStream.flan) from the
start: a read of it is the error ``Cannot read from `stdin`: it is closed.``,
not the end of the input. `flan` writes the program's output in batches, and
before each read of `stdin`, or of a file the program opens, writes out what it
has held back, so that a prompt the program writes comes out before the program
waits for input. It does that before the return of a call into a vat, too, [if
anything was printed in
it](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail-among-vats).

The program opens files through `fileSystem`, the [file
system](../../src/flan-system/skeletons/core/base/FileSystem.flan), which `flan`
binds always: to read (<code>fileSystem.openRead(<i>path</i>)</code>) or to
write (<code>fileSystem.openWrite(<i>path</i>)</code>, emptying the file first,
or adding to it with `append: true`), each file a stream. It also tells what is
at a path (<code>fileSystem.stat(<i>path</i>)</code>), and it can make a file
system which is [limited to a
directory](../../src/flan-system/skeletons/core/base/FileSystem.flan#limited-file-systems),
or which is read-only. A path is relative to the current directory. `flan`
closes the files still open when the program ends, however it ends. If it can't
close one, it [reports
that](../../src/flan-system/skeletons/core/base/OutputStream.flan#closes-which-fail).

The program makes vats through `vats`, the [capability to make
vats](../flan/vats.md), which `flan` binds always: each runs another
program in a vat of its own, with only the capabilities it is granted.
`flan` ends the vats the program made when the program ends, however it
ends, as the vats a vat made end with it (see
[ending](../../src/flan-system/skeletons/core/base/Vat.flan#ending)).

The program reaches the controlling terminal through `terminal`, the [terminal
object](../../src/flan-system/skeletons/core/base/Terminal.flan): whether there
is one (`terminal.isPresent`), and its background color
(`terminal.queryBackground()`).

The program ends early with `intrinsics.exit`, its vat's [exit
breaker](../../src/flan-system/skeletons/core/base/Breaker.flan#the-exit-breaker):
<code>intrinsics.exit.break(<i>status</i>)</code> ends the program at once,
wherever it is called (inside functions, loops, and blocks), running no
`finally`, and `flan` exits with that status, an `int` from 0 to 255;
`intrinsics.exit.break()` is status 0. What the program wrote before stays
written, its open files are closed, and with `--eval` no value is printed. (A
`flan` program is a plain program, so the bare name `exit` is not bound in it.)

```console
$ flan --eval 'stdout.printStr("partial\n"); intrinsics.exit.break(3); stdout.printStr("never\n")'; echo "status $?"
partial
status 3
```

```console
$ printf 'abc' | flan --eval 'stdin.readAll().length'
3
$ printf 'import { debug } from core:dataFormats\ndebug.write(stdout, stdin.readByte() ?? @none)\n' | flan -
(stdin):2:21-36: Cannot read from `stdin`: it is closed.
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

## Checking a program

With `--check`, `flan` does everything that it does before a program runs, and
then stops: it reads the program, and finds, parses, and checks [all of its
modules](../flan/imports.md#how-modules-are-loaded). It evaluates nothing. If
nothing is wrong, it prints nothing, and exits with status 0. That is exactly
when a run would begin to evaluate the program or its modules.

If anything is wrong, `flan` writes a report of each problem to stderr, and
exits with status 1. A run stops at the first problem. `--check` goes on past
each one, so that more than one can be fixed at a time. They are in the order in
which a run looks for them, so the first is the one which a run reports. Each of
the others is what a run would write if that were the only problem. (That is
nearly always so, but not always, of a syntax error which is not [the first in
its file](#more-than-one-syntax-error).)

```console
$ printf 'const a = 1\nconst b = first(second)\nb.c(first)\n' > wrong.flan
$ flan wrong.flan
wrong.flan:1:1: Unused variable `a`: use it, or mark it `unused`.
$ flan --check wrong.flan
wrong.flan:1:1: Unused variable `a`: use it, or mark it `unused`.
wrong.flan:2:11-15: Unbound variable: `first`.
wrong.flan:2:17-22: Unbound variable: `second`.
```

A mistake is reported once, and what follows from it is not. In particular:

* A name which nothing binds is reported at its first use in each file. A use
  which is already reported, as one in the name's own declaration is, does not
  count.
* A module which cannot be read or parsed is reported just for that, however
  many files import from it. Whether it exports what they import can't be told,
  so nothing is reported about that.
* A module which is exported, and is not there, is reported at the [`export
  module`](../flan/imports.md#exporting-a-module), and not at the imports from
  it which `flan` looks at after that. An import from it can be looked at before
  the file with the `export module` is read, and is then reported too.
* Any other import from a module which is not there, or which the importing file
  can't name, is reported wherever it is. But if a directory is reported because
  it has no file of its own name, then nothing more is reported of the imports
  by `module:` in it, since it can't be told where those begin. If the system
  can't tell what is in a directory, only one import from it is reported.
* Where two of the checks of a file's text find something wrong at the same
  place, only the first is reported.

Some problems keep others from being found until they are fixed:

* If a file has a syntax error, nothing is reported of it but [syntax
  errors](#more-than-one-syntax-error), unless the error is one of those which
  are looked for once the whole file has been parsed: an [unreachable
  statement](../flan/blocks.md#unreachable-statements), a `break` or a
  `continue` with no loop, a result which cannot be used, a `void` where a value
  is required (other than in an array, a record, a spread, or a `quant`), a name
  used in its own declaration, a binding which is not used, or a broken rule of
  a [class](../flan/classes.md) (other than a second `constructor`). So in a
  file where a name is declared twice, for example, a name which nothing binds
  is not reported.
* A file which has an [AST](#running-an-ast) has one report for what is wrong
  with it as an AST.
* Of the rules about which variables a class's
  [constructor](../flan/classes.md#the-constructor) assigns and uses, just the
  first which it breaks is reported. The same goes for the class's [static
  block](../flan/classes.md#static-block).
* If the declarations of a class's instance variables do not go with the
  arguments of its constructor, as when an initializer uses the name of one, the
  other rules of that class are not checked.
* A [guard](../flan/guards.md#where-a-guard-is-written) which is a `let` is not
  reported if it is inside a class which breaks a rule, since the guard might be
  meant for one of the class's members.

Only what the program would load is checked. In a
[project](#the-files-of-a-project), that is the project file, the modules which
it imports from, those which they import from, and so on. A file which no import
leads to is not looked at, so nothing which is wrong with it is reported. A
module's file does not state which project it is in, so to check a module, check
a program which imports from it.

`--check` needs a program in a file, or in the directory of a project. It is a
usage error with `--eval`, with `--debug-ast`, and for a program read from
stdin. Any arguments after the program are ignored.

### More than one syntax error

What comes after a syntax error in a file may be meant in more than one way, so
`flan` can only judge what is a mistake of its own there, and what only follows
from the error. It passes over the part of the file which has the error, and
goes on after that. The part is a line, with the lines after it which are
indented more and the closing bracket after those: most often a statement, a
class's member, or an element of an array.

```console
$ printf 'const sizes = [1, 2 3]

fn half(n) {
  retrun n / 2
}

stdout.printStr(`${half(sizes[0]}\\n`)
' > typos.flan
$ flan typos.flan
typos.flan:1:21: Unexpected token `3`; expected `,` or `]`.
$ flan --check typos.flan
typos.flan:1:21: Unexpected token `3`; expected `,` or `]`.
typos.flan:4:10: Unexpected token `n`; expected an expression operator, end of statement, or `}`.
typos.flan:7:33: Unexpected token `}`; expected `,` or `)`.
```

It goes by how the file is indented, and checks that against the brackets. The
language does not use indentation, but it shows what was meant where a bracket
is missing. Where it can't tell, it reports less:

* Of a part which is passed over, only the first syntax error is reported.
* Each of a run of lines with errors is reported, but an error on the first line
  after such a part is not if it most likely follows from what is before it:
  * It is at the start of the line, as where the line before has no comma at its
    end. (One where a member of a class would start is reported.)
  * It is a comma after something which is in no list.
  * The error before it was at the end of a line, and this may be the rest of
    that line.
* If the brackets of a part do not match, what is around it is passed over, too.
  If the brackets and the indentation disagree before the error, as where a
  bracket is missing, that is the whole of the outermost statement.
* After the first error, those which depend on what is around them are not
  reported, as for a bracket which matches none, or a `return` outside of a
  function; and neither is one at the end of the file.
* If a string, a template, or a comment never ends which can be more than a line
  long, or if the file is not indented as its brackets go, only the first error
  is reported.
* At most 10 are reported for a file, and nothing more is looked for after 10
  which are not.

So once those which are reported are fixed, there may be others. And now and
then, one which is reported only follows from another.

## Interactive session

Running `flan` with no program argument when stdin is a terminal starts an
interactive session in one vat, printing a one-line banner and prompting with
`> `. `--tty` applies to the session. `--eval`, `--debug-ast`, and `--check`
require a program, so with any of those and no program, `flan` starts no
session: that is a usage error, whether or not stdin is a terminal, and so is
giving no program at all when stdin is not a terminal (see [errors and exit
status](#errors-and-exit-status)).

```
flan 0.3.0 (Opt-Enter for a new line, /exit to exit)
> const z = 10; z + 5
15
> _ * 2
30
```

### Keys and editing

An entry is typed at the prompt, and each further line of it begins with `| `.
These keys edit it:

* `Enter`: evaluate the entry, wherever in it the cursor is.
* `Opt-Enter` (or `Shift-Enter` in terminals that send CSI u or xterm
  `modifyOtherKeys`): add a new line to the entry without evaluating it, so
  multi-line definitions and expressions can be edited before running. Rex
  handles `Opt-Enter` out of the box; macOS Terminal.app requires enabling
  "Use Option as Meta Key" in its profile settings, and iTerm2 requires
  configuring Option as `Esc+`.
* `Left` / `Right`, or `Ctrl-B` / `Ctrl-F`: move over a character, or from one
  line to the next.
* `Opt-Left` / `Opt-Right`, `Ctrl-Left` / `Ctrl-Right`, or `Opt-B` / `Opt-F`:
  move to the start of a word, or to the end of one.
* `Home` / `End`, or `Ctrl-A` / `Ctrl-E`: move to the start or the end of the
  line.
* `Up` / `Down`, or `Ctrl-P` / `Ctrl-N`: move to the line above or below, at the
  same column or as near it as the line has. From the first line, `Up` goes back
  to the entry before, and from the last one, `Down` goes to the entry after,
  the last of which is the one that was being typed. At either end, they do
  nothing.
* `Backspace` (or `Ctrl-H`) / `Delete`: delete the character before the cursor,
  or after it, or the line break there.
* `Opt-Backspace` or `Ctrl-W`: delete back to the start of a word.
* `Ctrl-U` / `Ctrl-K`: delete back to the start of the line, or on to the end of
  it.
* `Ctrl-L`: clear the screen, but for the entry.
* Bracketed paste: pasting multi-line text keeps it as one editable entry until
  `Enter`. What is pasted is kept as it is, but that each line break in it is a
  newline.
* `Ctrl-C`: at the prompt, clears the current entry, or exits with status 0
  when pressed twice on an empty line; while an entry is running, interrupts
  evaluation, restores the pre-entry checkpoint, prints `Interrupted.` and
  `Note: Checkpoint restored from before this entry.`, and returns to the
  prompt; while a result is being printed, stops printing, prints
  `Interrupted while printing.`, and keeps the completed entry's bindings and
  `_` (without restoring a checkpoint). This is where stdout is a terminal.
  Where it is not, as in `flan > results.txt`, `Ctrl-C` ends the session, at any
  point, as it ends other programs: by the signal `SIGINT`, which a shell shows
  as the status `130`. All of this applies only to an interactive session. A
  program which `flan` runs is ended by that signal wherever its stdout goes,
  with no `catch` or `finally` run.
* `Ctrl-D`: on an empty entry, exits the session with status 0. In an entry
  with anything in it, a line break or a space included, it deletes the
  character after the cursor, as Delete does, or does nothing with the cursor
  at the end of the entry. What a `Ctrl-D` does which is typed while an entry
  runs, and which the entry does not read, depends on the system. On macOS, it
  is a `Ctrl-D` at the next prompt. On Linux, it does nothing, since the
  terminal, which is in line mode then, does not deliver it to the prompt.
* `Ctrl-Z`: stops `flan`, as it does other programs, with the terminal as it was
  before the session. Once the shell starts `flan` again (with `fg`, say), the
  session goes on with the entry as it was.
* `/help` and `/exit`: an entry whose whole trimmed text is a single line of
  `/` followed by a command name (letters, digits, and `-`, starting with a
  letter) is handled as a session command rather than Flan code. `/help` prints
  a key and command summary, `/exit` exits the session with status 0, and any
  other command name reports an unknown-command error pointing to `/help`.
  Commands go into entry history, do not use up an `entry` number, and do not
  change `_`. Anything else (such as `/exit/`, `/exit/g`, `/ exit`, a
  multi-line entry containing `/exit`, or any line starting with `.`) is passed
  to Flan as it is.

Any other key does nothing, `Tab` and `Escape` among them. A character, for these
keys, is a grapheme cluster, as for [display
width](../../src/flan-system/skeletons/core/base/String.flan#display-width),
so that an emoji made of several code points is one. A word is a run of ASCII
letters and digits, `_`, and characters outside ASCII.

The entry is shown as it is, each character in it as wide as its display width,
and a line which is wider than the terminal goes on in the next row. A tab is
shown as spaces, through the next column whose number is a multiple of 8, and any
other control character as `^` and a character, as in `^[` for `U+001B`. An entry
of more rows than the terminal has shows those around the cursor, and is shown
whole once it is sent.

The session trims an entry before it looks at it: it takes off both ends the
characters which ECMAScript's `String.prototype.trim()` does, its white space
and line terminators, which are tab, line feed, vertical tab, form feed,
carriage return, space, `U+00A0`, `U+1680`, `U+2000` through `U+200A`,
`U+2028`, `U+2029`, `U+202F`, `U+205F`, `U+3000`, and `U+FEFF`, and no other
(not `U+0085`, say). An entry which trimming leaves empty runs nothing, and does
not use up an `entry` number; one whose trimmed text is a command, as above, is
that command; and any other is passed to Flan as it was typed, untrimmed.

The session keeps the entries sent with `Enter`, for `Up` and `Down`, each as it
was typed:

* It does not keep an entry which trimming leaves empty, or one the same as the
  entry kept just before it.
* It keeps the latest 1,000 at most, and at most 1 MiB (1,048,576 bytes) of them
  in all, counting the text of each in UTF-8. Past either bound, the oldest go
  first.
* An entry longer than 1 MiB by itself is not kept, and none is dropped for it.

These entries are lost when the session ends.

Where the environment variable `TERM` is exactly `dumb`, which says that the
terminal can only print, the session writes no escape sequences for editing, and
leaves the terminal in line mode: the terminal echoes and edits what is typed,
and `Enter` sends the line. There, an entry is one line, with `Opt-Enter` the
same as `Enter`; there is no history; and of the keys above, only `Enter`,
`Ctrl-C`, and `Ctrl-D` are the session's. It does not see a line before it is
sent, so `Ctrl-C` at the prompt always counts as one on an empty line. Values are
still colored if [`--tty`](#terminal-output) says so outright.

### Printing, errors, and leaving

Each entry whose value is not `void` prints that value to `stdout` as
<code>debugger.inspectTo(<i>value</i>, stdout)</code> does (the `debug` form
with objects' state), styled per `--tty`; a `void` entry prints nothing. The
automatic binding `_` starts as `void` and updates to each non-`void` entry
value (leaving `_` unchanged after a `void` entry) until an entry declares `_`.
During evaluation, `stdin` reads live from the terminal in cooked mode. Reading
a line with
`dataFormats.string.reader(new base.RewindableInputStream(stdin)).read()` does
not lose the next line: cooked mode delivers one line per OS read and
`RewindableInputStream` calls `readSome()`, so a single-line read consumes only
that line and leaves any later line for the prompt or a later entry. If more
than one value sits on the same line (such as `1 2` read through
`dataFormats.fval1.reader`), the unread remainder of that line stays buffered in
that `RewindableInputStream`; reuse one wrapper and reader across entries if you
want subsequent reads to consume it.

What is typed before a prompt is shown appears at that prompt, as in a shell.
That is so even if the terminal is
[asked](../../src/flan-system/skeletons/core/base/Terminal.flan#asking-the-terminal)
for its background color in the meantime, as the session asks when it starts,
and as an entry may with `terminal.queryBackground()`. The input which the
asking reads is kept for stdin, which the session reads at its prompt. So any of
it which an entry does not read from `stdin` appears at the next prompt.

A reply which the terminal sends after the asking has stopped waiting for it is
left on the terminal's input (see [asking the
terminal](../../src/flan-system/skeletons/core/base/Terminal.flan#asking-the-terminal)),
and the session drops it at the prompt. Each such reply is removed whole from
what the prompt reads, wherever it is, so that what is typed before and after it
reaches the entry as it was typed. A reply is either of the two which the asking
waits for, `ESC ] 11 ;` through the `BEL` or `ESC \` which ends it, or
`ESC [ ?`, digits and `;`, and then `c`. A reply inside a bracketed paste is
pasted text, and is not dropped. These may not be dropped either, and are then
read as typed:

* A reply longer than 64 characters.
* A reply which comes in pieces too far apart. Once as much of it as `ESC ] 11 ;`
  or `ESC [ ?` has come, which no key sends, the session waits 1 second for each
  further piece. Before that, it waits only 25 milliseconds.
* The rest of a reply whose start came while the asking still waited.

A reply which comes while an entry runs, when the terminal is in line mode, is
echoed by the terminal, and a read of `stdin` in the entry may read it; one
which the entry does not read reaches the next prompt, which drops it.

Syntax errors, unbound-variable errors, and ordinary runtime errors are written
to `stderr` without ending the session. Entries are named `(entry #1)`, `(entry
#2)`, and so on, and runtime errors inside functions defined by earlier entries
locate back to the entry that defined them. When an entry raises an ordinary
runtime error (one a `try` block could catch), it unwinds normally: mutations to
earlier `let` variables, opened files, created child vats, and I/O that ran
before the error remain, while the failing entry's new top-level declarations
and imports are not committed.

```console
$ flan
> let total = 0
> fn add(n) { total += 1; total += n }
> add(4)
> total
5
> add("x")
(entry #2):1:25-34: Cannot add a value of class `Int` and one of class `String`.
> total
6
> _ * 2
12
```

An entry may leave its output in the middle of a line, as
`stdout.printStr("partial")` does. The session notes, for each entry, whether
the last text the entry has written, to `stdout` or to `stderr` (the session's
own output included), ends with something other than a newline (`U+000A`); a
write of no text changes nothing. If that text does not end with a newline, the
session writes one to `stderr` before anything which it writes there itself, so
that an error's message, or a note such as `Interrupted.`, begins a line. If it
still does not when the entry is done, the session writes a newline to `stdout`
before the next prompt, if `stdout` is a terminal. An entry's value is printed
where the entry's output left off, with no newline before it.

```console
$ flan
> stdout.printStr("partial"); [1][@x]
partial
(entry #1):1:29-35: Index must be an `Int`; got a value of class `Symbol`.
> stdout.printStr("partial")
partial
> stdout.printStr("partial "); 1
partial 1
```

Before each entry runs, the session takes a checkpoint. If an error which [ends
the run](../flan/errors.md#errors-which-end-the-run) or an engine failure (such
as a stack overflow) stops the entry, or `Ctrl-C` interrupts its evaluation, the
session restores the checkpoint and writes
`Note: Checkpoint restored from before this entry.` to `stderr`. An ordinary
runtime error does not restore it, nor does `Ctrl-C` while a result is being
printed (`Interrupted while printing.`). [Checkpoints](#checkpoints) covers what
is restored, and what is not.

Leaving the session via `Ctrl-D`, double `Ctrl-C`, or `/exit` closes open
files, ends child vats, restores terminal modes, and exits with status 0.
Calling <code>intrinsics.exit.break(<i>status</i>)</code> does the same and
exits with _status_. Nothing typed after what ends the session is evaluated:
what the session has read of it by then is dropped, and the rest is left for
whatever reads the terminal next.

A session reads its entries from `stdin`, and writes to `stdout` and `stderr`,
so with one of them closed it cannot go on. Just before each prompt, if the
program has closed any of them, the session leaves in the same way, but with
status 1. If `stderr` is open, it first writes a message there which names what
is closed, such as one of these:

<pre>
Exiting: Flan's interactive mode requires all of `stdin`, `stdout`, and `stderr` to be open. `stdout` is now closed.
Exiting: Flan's interactive mode requires all of `stdin`, `stdout`, and `stderr` to be open. `stdin` and `stdout` are now closed.
</pre>

* It does not matter what closed the stream: a function which closes what it
  reads, given `stdin`, or a child vat which was granted the stream, does.
* It does not matter how the entry ended. A failure or `Ctrl-C` reopens nothing.
  An entry which calls `intrinsics.exit.break()` ends the session itself, with
  the status it gives.
* Within the entry, a closed stream is as it is
  [in a
  program](../../src/flan-system/skeletons/core/base/OutputStream.flan#closing-a-standard-stream):
  after `stdout.close()`, printing the entry's value is the error ``Cannot write
  to `stdout`: it is closed.``, and after `stderr.close()`, no message is
  written.
* The end of the input is not a closing. If an entry's read of `stdin` ends at a
  `Ctrl-D`, the session goes on.

Terminal modes are also restored on `SIGTERM`, `SIGHUP`, and unexpected crashes,
and on a `SIGINT` which arrives while the session asks the terminal for its
background color, as it starts. Each of these signals then ends `flan`, as it
does other programs. On macOS, the terminal a session leaves behind can also
have its `PENDIN` flag set, depending on timing, as where input was typed ahead;
the shell's next read of the terminal clears it.

### Checkpoints

**A restored checkpoint is a convenience, not a guarantee.** Anywhere else in
Flan, an error which ends the run ends its vat, because nothing after such an
error can be relied on: "death before confusion". An interactive session departs
from that. It restores what it can, and goes on **in the same vat**, whose state
may then be one which no program could have brought it to. When it matters that
the state is sound, start a new session.

Restored to what it was before the entry:

* The session's names: those which the entry declared or imported are gone.
* Every `let` variable which the entry assigned, with or without a guard: at the
  top level, captured by a function, or of an object or a class.

Closed or ended, if the entry opened or made it:

* Files, and child vats.

Ended, because it was in the middle of a call when `Ctrl-C` stopped the entry:

* A child vat, whichever entry made it, and the vats beneath it. Its code was cut
  off, and it has no checkpoint of its own. Its `.endReason` is
  [`EndedByInterrupt`](../flan/errors.md#endedbyinterrupt). A child which was not
  in the middle of a call is not ended.

Closed, because a read of it was in progress when the entry stopped:

* A `RewindableInputStream` or a `FormatReader`. A later read of it is the error
  [`StreamReadStopped`](../flan/errors.md#streamreadstopped). Plain streams,
  `stdin` among them, stay open, so a new one can be made over the same input.

Left as the entry left it:

* What was written to `stdout`, `stderr`, or a file.
* What was read: the position of a stream, and the marks on it.
* A stream which the entry closed. If it is `stdin`, `stdout`, or `stderr`, the
  [session ends](#printing-errors-and-leaving).
* The state of a child vat which an earlier entry made, and which goes on.
* The vat's count of the `iota`s it has made, which the numbers in a printed
  object (`#P(12)`) come from.

### Departures from a Flan program

An interactive session follows Flan's usual parsing and evaluation rules with
these explicit departures:

* **Undeclared top-level assignment**: At an entry's top level, a plain
  assignment <code><i>name</i> = <i>expr</i></code> to an undeclared name is
  parsed as <code>let <i>name</i> = <i>expr</i></code>. Forms invalid with
  `let` in front (`+=`, `= ?`, or inside a block or function) remain syntax
  errors.
* **Last expression as the entry's value**: When an entry has no `=>` and its
  last top-level statement is an expression (not a declaration, assignment,
  function statement, or class statement), that expression's value is the
  entry's value whether or not a `;` follows, and if it produces `void` the
  entry produces `void` rather than raising an error. Explicit `=>` works as in
  a program (`=>` rejects `void`; `=> ?` allows `void`). This applies only at
  the entry's top level, not inside blocks or functions.
* **Automatic `_` binding**: `_` starts bound to `void` and updates to each
  non-`void` entry value until an entry declares `_`.
* **Unused top-level definitions and imports**: Unmarked top-level definitions
  (`const`, `let`, `fn`, `class`) and top-level imports need not be used in the
  entry that introduces them. Definitions marked `unused`, and all bindings
  inside functions, classes, and nested blocks, follow the usual rule.
* **Command-line prelude and persistent imports**: Every entry has the
  [command-line prelude](../flan/imports.md#the-command-line-prelude)
  in addition to the universal prelude (as with `flan --eval`, unlike a program
  from a file or `flan -`), and written named and namespace imports persist to
  later entries.
* **Entry-by-entry scope**: Each entry is parsed, checked for unbound
  variables, and evaluated on its own against earlier entries' committed
  bindings. A name must be declared in an earlier entry or in the same entry
  (mutually recursive `fn` or `class` statements must appear in one run of one
  entry), never in a later entry, even inside a function body.
* **Declarations across entries**: Top-level `const`, `let`, `fn`, `class`, and
  `import` declarations persist to later entries and cannot be declared again
  in a later entry, matching a program's top level. A granted name (`stdout`,
  `args`, and the rest) may be hidden by declaring it (including via
  <code><i>name</i> = <i>expr</i></code>), after which it follows the same
  rule.
* **Ordinary runtime errors**: Syntax errors, unbound variables, and ordinary
  runtime errors return to the prompt without ending the session; assignments
  and other side effects that ran before an ordinary runtime error remain,
  while the entry's new top-level declarations and imports are not committed.
* **Going on after a failure which ends the run**: An error which ends the run,
  an engine failure, or `Ctrl-C` neither ends the vat nor exits. The session
  goes on in the same vat from a [checkpoint](#checkpoints), which restores its
  variables but not everything.
* **Automatic value printing, unbuffered output, empty `args`, no AST input,
  and slash commands**: Each non-`void` entry value is printed automatically
  (as with `--eval`); `stdout` writes flush immediately rather than in batches;
  `args` is always `[]`; entries are always parsed as Flan text (never as
  `fval1:` ASTs); and a slash command (`/exit`, `/help`, or any single trimmed
  line of `/` followed by a command name) is handled by the session and is
  never a Flan program.

## Errors and exit status

The exit status is `0` when the program runs to its end (or an interactive
session ends normally); `1` when the program cannot be read or does not parse
(or, given as an AST, is not one), has a [module](#the-files-of-a-project) which
does not load, uses a variable that is not bound, or fails at run time, a write
of its output which fails included, when [`--check`](#checking-a-program) finds
anything wrong, or when an interactive session [ends because a standard stream
is closed](#printing-errors-and-leaving); `2` for a usage error (an unknown or
malformed option, options which cannot be combined, or no program where one is
required), or `1` if its message cannot be written, as for any write which
fails; `141` when a write finds that the reader of stdout or stderr has gone
away, which ends the run at once, whatever status it was to end with (see
[writes which
fail](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail));
and whatever the program or session gives
<code>intrinsics.exit.break(<i>status</i>)</code>, which ends it early (0 to
255, so a program may use `1` and `2` too, as it likes). Other than where a
reader has gone away, the status is `1` if a file, or stdout or stderr, can't be
closed, and no call of the program's found that (see [closes which
fail](../../src/flan-system/skeletons/core/base/OutputStream.flan#closes-which-fail)),
or if there is another [error which nothing
handled](../flan/vats.md#unhandled-errors).

A signal which `flan` was started with ignored stays ignored, as is the
convention on Unix: so `nohup flan` runs on after a `SIGHUP`, and a run which a
shell script started with `&` runs on after a `Ctrl-C` meant for the script.
This depends on what an implementation runs on: one which cannot find out that a
signal was ignored gives it its usual effect. The JavaScript implementation,
`src/flan-js`, cannot, since Node gives a signal, such as `SIGINT`, `SIGTERM`,
`SIGHUP`, or `SIGQUIT`, its default action as it starts. In an [interactive
session](#keys-and-editing) whose stdout is a terminal, `Ctrl-C` does the same
either way.

A usage error is reported before anything is run, writes nothing to stdout,
and is two lines on stderr:

<pre>
flan: <i>message</i>
Try `flan --help`.
</pre>

With no program, the message names what requires one, and is the same whether
or not stdin is a terminal: ``flan: `--eval` needs a program.`` with `--eval`
(and with `--debug-ast` too), ``flan: `--debug-ast` needs a program.`` with
`--debug-ast` alone, ``flan: `--check` needs a program.`` with `--check`, and
with none of them, where stdin is not a terminal,
``flan: Missing program path (use `flan -` to read a program from stdin).``

```console
$ flan --debug-ast
flan: `--debug-ast` needs a program.
Try `flan --help`.
$ flan < /dev/null
flan: Missing program path (use `flan -` to read a program from stdin).
Try `flan --help`.
```

A message which has a location begins with it, in the forms the [errors
page](../flan/errors.md#location) gives, and has no `flan:` before it. Only a
message which has none (a usage error, or a file that cannot be opened,
<code>flan: <i>path</i>: Cannot open file: <i>code</i>.</code>, or a directory
which has [no one project file](#the-program)) begins with `flan:`. A program
whose read fails partway, as with an I/O error, is reported as
<code><i>path</i>: Cannot read: <i>code</i>.</code> (`(stdin)` for `-`), and one
which can't be closed once it is read, as <code><i>path</i>: Cannot close:
<i>code</i>.</code>, and is not run. In all of them, _code_ is the host's error
code alone, such as `ENOENT` or `EIO`; a host that gives none leaves it out
(`Cannot open file.`). Runtime errors are located at the extent of the part of
the program where they arose:

```console
$ flan --eval '[1, 2][@x]'
(program):1:1-10: Index must be an `Int`; got a value of class `Symbol`.
$ flan --eval 'it'
(program):1:1-2: Unbound variable: `it`.
```

An error which ends the program is reported even if output which the program
wrote before it can't be written. The failure of that
[write](../../src/flan-system/skeletons/core/base/OutputStream.flan#writes-which-fail)
is then reported on a line of its own, after the error.

A failure of the engine in parsing the program, in running it, or in writing its
value (with `--eval`) or its AST (with `--debug-ast`), such as running out of
stack, has no location, and is reported as its message alone, as `fvi` reports
one with `--no-read` (the problem
[`EngineFailure`](../flan/errors.md#enginefailure)):

```console
$ flan --eval '(fn f(n) => f(n + 1))(0)'
The engine failed: the stack overflowed.
```

Input which a reader cannot read is a syntax error located in the
input, as `fvi` locates one, `(stdin)` and the line and column from where the
rewindable stream started:

```console
$ printf '1\n[2, ]' | flan --eval 'import { RewindableInputStream } from core:base; import { fval1 } from core:dataFormats; const r = fval1.reader(new RewindableInputStream(stdin)); => [r.read(), r.read()]'
(stdin):2:3: Trailing comma not allowed.
```

## Running an AST

A program given as its AST (text which begins `fval1:` after whitespace alone,
no comment, as [above](#the-program), from a file, stdin, or `--eval`) is read
as one FVAL1 value, which must be a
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
(program): At the root: Expected a `Program`; got a `Literal`.
```

The AST's spans point into the source it was parsed from, which `flan` does
not have, so a runtime error, and an unbound variable, is located by the
span itself, as
[<code><i>path</i>@<i>start</i>+<i>length</i></code>](../flan/errors.md#runtime-errors),
the path being the source's as the AST names it. A span with a `start` or a
`length` for which the AST gives no path, there or in a node around it, has the
program's name as its path as the program runs, in a stack too:

```console
$ printf '=> [1][@x]' | fvi --read-format=flan-code --write-format=fval1:prefixed 'it' | flan -
(stdin)@3+7: Index must be an `Int`; got a value of class `Symbol`.
$ flan --eval 'fval1: #core.flan.ast.Program@1 { body: #core.flan.ast.VarRef@1 { id: @x, span: { start: 3, length: 1 } } }'
(program)@3+1: Unbound variable: `x`.
```

For the program of a project, whatever the AST has, the path is as for one given
as text: that of the project file, or as it runs, `project:project`.

## Writing the AST

With `--debug-ast`, `flan` parses the program and writes its AST, the
[Flan AST types](../flan/ast/README.md) value parsing produces (a
[`Program`](../flan/ast/ProgramAst.md)), as one FVAL1 value in the
[indented form](../formats/fval1/README.md#output-forms), with spans (the
root's naming the program), and runs nothing. A program that does not parse
is reported as when running it, and so, with nothing written, is an AST nested
too deep to write as FVAL1 (see [nesting depth](../limits.md#nesting-depth)):
an AST nests several levels for each level of its program's source. The AST
leaves out the text of the program's
[doc comments](../flan/doc-comments.md#doc-comments), unless the option is
`--debug-ast=docs`, which keeps each one's text as the `doc` of what it
documents. The AST of a program [given as one](#running-an-ast) is written as it
was given, whether or not its spans have a path.

```console
$ flan --debug-ast --eval 'x'
#core.flan.ast.Program@1 {
  body: #core.flan.ast.VarRef@1 {
    id: @x,
    span: {
      length: 1,
      start: 0
    }
  },
  span: {
    length: 1,
    path: "(program)",
    start: 0
  }
}
```

## Terminal output

What `flan` prints is colored and laid out to suit where it goes, by the `--tty`
option. That option takes the same values as `fvi`'s, with the same meanings and
errors, and the page on [terminal output](./terminal-output.md) specifies it
for both. In `flan`, it applies to what the program prints to `stdout` and
`stderr` without saying how, to the value which `--eval` prints, to each value
which an [interactive session](#interactive-session) prints, and to the AST
which [`--debug-ast`](#writing-the-ast) writes. `flan`'s own messages, with
[`--check`](#checking-a-program) too, are plain.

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
* ECMA-262, 17th edition (ECMAScript 2026), section 22.1.3.32,
  [`String.prototype.trim()`](https://tc39.es/ecma262/2026/#sec-string.prototype.trim),
  with section 12.2, [White
  Space](https://tc39.es/ecma262/2026/#sec-white-space), and section 12.3, [Line
  Terminators](https://tc39.es/ecma262/2026/#sec-line-terminators): the
  characters which the interactive session trims off an entry.
