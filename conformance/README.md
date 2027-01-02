Conformance
===========

This directory holds the conformance suite: cases which any
implementation of `fvi` must pass, and, for one which has a `flan`, its `flan`
too. The format of a case file and the harness
that runs one are specified here, and nowhere else; every tool that reads or
writes case files follows this document.

Every case is for every implementation. Nothing marks a case or a command as one
implementation's own, and a run skips a command only where the implementation
has no `flan` to run (see [the harness](#the-harness)), where what the
implementation runs on can't do what the command needs (see [what a command
needs of its host](#what-a-command-needs-of-its-host)), or, in the [in-process
run](#the-in-process-run), where the command is not of the shape that run reads.
So a case checks only what the manual requires of every implementation. The
manual leaves some things to each implementation, such as the figures of
`core:implementation` which are an implementation's own (see the manual's
[limits](../docs/limits.md)). A case checks at most what kind of value such a
thing is, and an implementation's own tests check the rest.

## Layout

The top level groups the areas by what their cases are mostly about:

* `fval1/` holds the areas for FVAL1, the strict interchange syntax for
  values: the syntax-level areas directly (`comments/`, `nesting/`,
  `syntax/`, `whitespace/`), and one area per datatype under `fval1/types/`
  (`types/array/`, `types/string/`, and so on), each of which also exercises
  the methods that apply to its type.
  Every input here is FVAL1 or an error in it; nothing of Flan beyond FVAL1
  appears, not even as an error case.
* `fvj1/` holds the project's own areas for the FVJ1 encoding (`fvj1/core/`,
  `fvj1/encodingErrors/`, `fvj1/standardPickleTags/`, the states of the
  standard pickle tags, `fvj1/quant/`, the states of the standard quant
  units, and `fvj1/message/`, the state of `Message@1`).
* `json/` holds the areas for JSON and JSONC (`json/core/`, `json/jsonc/`).
* `debug/` holds the areas for the `debug` output form: values that are an error
  to write as FVAL1, by their tags (`debug/tags/`, whose values come from
  programs, since FVAL1 cannot express them), the data formats (`debug/runtime/`),
  identity-bearing objects (`debug/identity/`), how it cuts large values short
  (`debug/cutting/`), and its agreement with FVAL1 for everything else
  (`debug/core/`).
* `flan/` holds the areas for Flan: the language itself, such as the
  method calls in general (`flan/method/`), calls (`flan/call/`),
  identity-bearing objects (`flan/identity/`), every value's class and the
  class tree (`flan/classes/`), how `as` and `instanceof` are combined with each
  other and with other operators (`flan/coercion/coercion-cluster`), the
  streams and their printing (`flan/streams/`), terminal palettes, `core:tty`
  (`flan/coreTty/`), the system Flan modules' functions
  (`flan/systemFlan/`), `core:options`' parsing of a command's arguments
  (`flan/coreOptions/`), expressions which produce `void`
  (`flan/producesVoid/`), the `void` wrangler (`flan/voidWrangler/`), top-level
  programs and their line breaks (`flan/topLevel/`), doc comments
  (`flan/docComments/`), `const` declarations
  (`flan/declarations/`), blocks (`flan/blocks/`), `if` (`flan/if/`),
  named `break` (`flan/namedBreak/`), `while` (`flan/while/`), keyword
  arguments (`flan/keywords/`), messages (`flan/messages/`), the presence
  test `x?` (`flan/isVoid/`), guard checks within an expression
  (`flan/guardCheck/`), bracket forms and the `void` they produce
  (`flan/voidBracket/`),
  the `flan` hash algorithm (`flan/hashFlan/`), and computed values
  (`flan/computedValues/`), and the syntax that is nearly FVAL1 but not FVAL1,
  such as quoted and unversioned tags (`flan/pickleTags/`, `flan/hashTags/`,
  `flan/quantUnits/`)
  and expression text (`flan/expressionInput/`). Such a text appears both as a
  program, evaluated successfully, and as FVAL1 input, a syntax error.
* `cli/` holds the areas for the commands as programs. For `fvi`: read modes and
  sources, loading the program from a file (`cli/loadFrom/`), encoding errors,
  usage errors, source names in errors, `--help` and `--version`, output through
  a pipe, and writes which fail, as when the reader of a pipe has gone
  (`cli/output/`), results written to a file (`cli/outputFiles/`), each
  result written whole or as it is made (`cli/incrementalWrites/`), the
  program's `stdin` and `fileSystem` (`cli/grants/`), and the
  terminal as a device (`cli/tty/`: the `--tty` option, so color at each depth
  and mode, palettes, width, the right margin, the border, and wrapping, with
  color and without). For `flan`, `cli/flan/`: running a program from a file,
  stdin, or `--eval`, its errors, writes which fail, `--check`, and
  `--debug-ast`; and `cli/session/`: its interactive session, at a terminal.
* `labs/` holds everything imported from the Common Fabric
  [`labs`](https://github.com/commonfabric/labs) project: the generated areas
  `labs/fvj1Fixture/` and `labs/hashFixture/`, beside the fixture copies
  `fvj1-fixture.json` and `hash-fixture.json` and the record of their import,
  `provenance.json`.

The grouping is organizational only: every case states for itself how its
input is read, and the tooling finds cases by their area and name wherever they
sit.

Within a group, the cases are separated into directories named for the general
area being tested. The name of a case there is
<code><i>area</i>/<i>area</i>-<i>what</i></code>, after its groups
(`flan/vats/vats-driver`). Its _case file_ states what the case's commands are
and what they must produce, and is the only kind of file whose name ends with
`.case.txt`. The files which the commands read are given in the case file
itself, or are files of their own, next to it. A case has one of two forms:

* A case with no files of its own is a single file, the case file, which is
  named for the case: <code><i>area</i>/<i>area</i>-<i>what</i>.case.txt</code>.
* A case with files of its own is a directory, its _case directory_, which is
  named for the case, and holds those files and the case file, always named
  `main.case.txt`:
  <code><i>area</i>/<i>area</i>-<i>what</i>/main.case.txt</code>.

```
fval1/types/int/                      an area
fval1/types/int/int-methods.case.txt  a case, which is a single file

flan/vats/                            an area
flan/vats/vats-driver/                a case, which is a directory
flan/vats/vats-driver/main.case.txt   its case file
flan/vats/vats-driver/driver.flan     a file its commands read
flan/vats/vats-driver/user.flan       another
```

Nothing else about a case depends on its form. A case directory with nothing in
it but a case file is accepted, so that a runner need not check for one, though
this suite has none (see "Where a case's files go", below).

The area is a lowerCamel identifier (an ASCII lowercase letter, and then ASCII
letters and digits), its directory holds no other area, and the name of each of
its cases repeats it. _what_ is one or more ASCII letters, digits, and `-`s. So
the name of a case always has a `-` in it, and the name of an area never does.

Every case file is in the one format below, and begins with a header comment
stating what the case demonstrates. _what_ names that too. Five names recur:
`round-trips` (canonical text is stable in both output forms), `conversions`
(non-canonical input and the canonical output it produces), `rejects` (texts
that are syntax errors: each command reading one expects the error on stderr and
a nonzero exit status), `refusals` (values that read fine and that are an error
to write, with the error on stderr and a nonzero exit status), and `methods`
(methods evaluated against values of the area, successes and runtime errors
together, one file per value). Where an area tests something else, the name
states what: `comments-parsing`, `method-calls`, `series-reading`, `tty-fvj1`,
and so on. The generated areas under `labs/` are the exception: their cases are
numbered in fixture order, and each case file's header names the fixture entry
it came from.

Every file here is a case file, is in a case directory, or is one of the others
kept here on purpose: a `README.md`, in any directory but a case directory, and
the three files under `labs/` named above. Any other file is an error. So is a
case directory with no `main.case.txt`, and so is a case in both forms at once.
Every run of the suite (the runner and the in-process run, below) then fails
before running a case, with a message naming the file:

```
fval1/types/array/notes.txt: Not where a file of a case may be: expected <area>/<area>-<what>.case.txt or <area>/<area>-<what>/main.case.txt for a case file, or <area>/<area>-<what>/<name> for another file of the case, with <area> a lowerCamel directory holding no other area.
```

Two things are ignored, since people leave them there without meaning to: a file
named `.DS_Store`, in any directory, which the macOS Finder makes; and an empty
directory, which Git does not record. Anything which is neither a directory nor
a regular file, such as a symbolic link, is an error.

## Case files

A case file is UTF-8 text, a sequence of sections, in any order, except that a
file section must come before any command whose expected output refers to it
(<code>-- &lt; <i>name</i></code>, below). Lines beginning with `#` are
comments, and blank lines are ignored, wherever file content, command content,
or expected output are not being parsed; inside those, every line is content,
`#` lines and blank lines included. By convention a comment block (the file's
header, or a remark introducing a section) is bracketed by a line holding just
`#` before and after its text:

```
#
# Methods on `array` values.
#
```

The Flan of a case, in its command lines and its `.flan` files, follows the
manual's [style guide](../docs/flan/style.md), as the
[Flan coding guidelines](../docs/development/coding-guidelines/flan.md) state. A
longer program in a `.flan` file need not follow it in everything, but it is
spaced and wrapped as real code is: a blank line between its parts, lines of at
most 80 columns, and a long text which it compares with written as a multi-line
string or template. A few short lines which read well need no spacing out.

A case which departs from the guide on purpose, because the departure is what it
tests, says so in a comment beginning `Style departure:`, in the file's header
when it applies to the whole file, and otherwise just above the command:

```
#
# Style departure: the comparisons in this section are not parenthesized,
# since precedence is what they show.
#
```

### File sections and their names

<pre>
<i>name</i>:
&lt;content lines>
--
</pre>

A file section names a file which the commands may read, and gives its
content: the lines between the header and the terminator, each followed by a
newline. A terminator of `-- no-newline` instead leaves the last line without
one, for a file which does not end with a newline. The content is exactly
those bytes, as UTF-8.

A name is of ASCII letters and digits, `.`, `_`, and `-`, begins with a letter
or a digit, and may not be `stderr`, nor end with a case file's `.case.txt`, in
whatever case its letters are. No two files of a case may have the same
name, or names which differ only by case, since some file systems take those for
the same name.

A terminator is a line which is exactly `--`, `-- no-newline`, or
<code>-- &lt; <i>name</i></code>, with those single spaces and nothing after.
Any other line in a block is content, whatever it begins with: `---`, `-- x`,
and `--` with a space after it are all content. The last form of terminator is
for expected output (below), and is an error in a file section.

The suffix of a file's name states what the file holds, whether it is a file
section or is in the case directory:

* `.fval`: FVAL1 text.
* `.fval1`: a Flan AST, as FVAL1 text.
* `.flan`: a Flan top-level program, as for `--load-from`, or a program as
  `flan` runs one, or a module of one. Such a file may also be fed as FVAL1
  input, to show that the same text is not FVAL1.
* `.fvj1`: FVJ1 text.
* `.json` and `.jsonc`: JSON and JSONC.
* `.txt`: anything else, such as the bytes of a `values` section.

<pre>
<i>name</i>: values
<i>values</i>
--
</pre>

A `values` section gives its content as a sequence of values in the value
syntax, each a `blob` or a `string`. The content is all of them concatenated, a
`blob` as its bytes, and a `string` as its UTF-8 encoding. This is how a case
states input which is not text, such as a byte-order mark or an invalid UTF-8
sequence, in FVAL1's own syntax. The harness decodes these sections with its own
parser of FVAL1, so a few trivial `values` cases come early in
the suite, as a preflight of that parser.

### The other files in a case directory

Every file in a case directory, other than the case file itself, is a file of
the case: its name is the file's name, and its content is the file's bytes,
exactly. The commands read it as they do a file section, and nothing in the case
file has to declare it. So the command in `flan/vats/vats-driver/main.case.txt`
runs `driver.flan`, which is next to it, and that program opens `user.flan`.

These files meet the following requirements, and one which does not is an error,
as a malformed case file is:

* The directory has no subdirectory, and no `README.md`: there is nothing in it
  but the case.
* Each file's name is one that a file section may have, and ends with one of the
  suffixes above. It may not be the name of a file section of the case file too,
  or differ from one only by case.
* Each file is valid UTF-8. Bytes which are not valid UTF-8 are given by a
  `values` section.
* Each file's text is one which an editor leaves as it is when it saves the
  file, and which it shows in full. So a text is given by a file section instead
  if it:
  * is empty;
  * does not end with a newline;
  * begins or ends with a blank line;
  * has whitespace at the end of a line;
  * has a tab, or any control character but a newline (a carriage return is
    one); or
  * begins with a byte-order mark.

```
fvj1/core/core-depth/one.fvj1: Cannot be a file of its own: it does not end with a newline. It must be a file section of the case file.
```

Unlike a file section, a file of its own may have a line which reads as a
terminator, such as `--`.

#### Where a case's files go

This is a convention of this suite, for whoever writes a case. It is not part of
the format, and a runner does not check it. The files which a case's commands
read are files of their own in its case directory, except for:

* a `values` section;
* a text which may not be a file of its own, by the list above; and
* the files of the cases in the generated areas, under `labs/`.

A case in which each of the others is a single line may keep them all in the
case file, where a table of short inputs is easier to read beside the commands
which use them. The choice is made for a case and not for each file, so that the
two texts of a round trip stay together.

A case is a directory only if it has files of its own by this rule. Any other
case is a single file.

### Commands

<!-- examples: skip: case-file syntax, not a terminal session -->
```console
$ <command line>
<expected output lines>
--
```

A command section gives a shell command line, which the harness runs as
described below, and what it must produce. A case file with no command is an
error. The expected output is the lines
between the `$` line and the terminator, each followed by a newline, to be
compared bytewise with the command's stdout; `-- no-newline` leaves the last
line without one, and an empty block (the terminator right after the `$`
line) expects no output at all. A terminator of <code>-- &lt; <i>name</i></code>
instead expects exactly the content of the case's file of that name, which is
either a file section, which must come earlier in the case file, or another file
in the case directory; that is how a canonical round trip is stated.

A command line that ends in a backslash continues on the next line, as it
does in the shell: the lines are handed to the shell exactly as written, and
the shell joins them, dropping each backslash and line break (except inside
single quotes). A continuation line belongs to the command whatever it looks
like, and the expected output begins after the last of them. The case files
here keep command lines within 80 columns this way:

<!-- examples: skip: case-file syntax, not a terminal session -->
```console
$ fvi --read-format=fvj1 --write-format=compact \
  'it.hash(@fid1); it.hash(@fid1).tag' < value.fvj1
```

This joining is the harness's and the shell's, not Flan's: it leaves no line
break in the command's arguments, so it never ends an expression of a program
the way a line break in Flan text does (see "Top-level programs" in the
manual's [Flan](../docs/flan/programs.md#top-level-programs) page). A
program written one expression per line is a `.flan` file, given with
`--load-from`. A program too long for about two lines of a command line is in a
`.flan` file too, unless giving it on the command line is the point of the case,
or it is one of a table of programs which are alike. Where a case shows the
value of a `flan` program, the command is <code>flan --eval "$(cat
<i>name</i>)"</code>, since <code>flan <i>name</i></code> does not write it.

When the command line ends in `| quote`, the expected output and the command's
stdout are each read as one string value in FVAL1 and compared by content, so an
expectation may be written as a single-line or a multi-line string, and may
write an escape either way. (An expectation taken from a file
with <code>-- &lt; <i>name</i></code> is compared bytewise even then.) Stderr
and the exit status are checked as for any other command.

The expected output may be followed by

```
stderr:
<expected stderr lines>
--
```

which states what the command must write on stderr, with the same
terminators and the same bytewise comparison; without it, stderr must be
empty. Last may come a line <code>exit <i>status</i></code>, the exit status the
command must end with, as a decimal integer with no leading zero; without it,
the status must be 0. Each of these follows the one before it directly, in that
order, with no blank line or comment between them. Outside a block, a `stderr:`
line or an `exit` line anywhere else is an error.

Directly before the `$` line may come a line <code>requires <i>need</i>
...</code>, with what the command needs of its host: see
[below](#what-a-command-needs-of-its-host).

Here is a case file exercising every form. (If `indented.fval` were a file of
its own in a case directory, the case file would have no section for it, and
would otherwise be the same.)

```
value.fval:
{ a: [1, "x"] }
--

indented.fval:
{
  a: [
    1,
    "x"
  ]
}
--

reject.fval:
[1
-- no-newline

bom.txt: values
#0x [efbbbf] "1"
--

$ fvi --write-format=compact < value.fval
{a:[1,"x"]}
--

$ fvi 'it["a"][1]' < value.fval
"x"
--

$ fvi < value.fval
-- < indented.fval

$ fvi --read-format=fval1:whole-file < reject.fval
--
stderr:
(stdin):1:3: Expected `,` or `]`.
--
exit 1

$ fvi --tty='{ color: @ansi16 }' --write-format=compact 'it["a"]' < value.fval \
  | quote
"""
[\e[31m1\e[0m,\e[32m"x"\e[0m]
"""
--

requires readOnlyStdoutErrors
$ fvi --read-value=1 it 1< /dev/null
--
stderr:
Cannot write to `stdout`: EBADF.
--
exit 1
```

### What a command needs of its host

An implementation runs on a host, such as an operating system or a WASM runtime,
and a host may be unable to do something which a command relies on. Such a
command names it on its `requires` line, as one or more of these, separated by
spaces:

* `nonUtf8Args`: a host which gives a program arguments and environment
  variables which aren't UTF-8.
* `readOnlyStdoutErrors`: a host which reports an error for a write to a
  standard output which is open only to read.

Any other name is an error, and so is one given twice. A command with no such
line is for every host.

A run on a host which lacks something skips each command which needs it, which
is neither a pass nor a failure, and says how many it skipped for what. Whoever
starts the run says what its host lacks (see `scripts/dev-conformance`). Of the
hosts which we run on, only `wasmtime` lacks any of these, and it lacks both.

So that a need doesn't outlast its reason, a run does run the commands which it
skips, and fails if one passes: then either the host has gained what it lacked,
or the command doesn't need it.

A need is a fact about the command, and of the host alone:

* It isn't for what an implementation hasn't done yet, or does wrong. That is a
  failure, and stays one until the implementation does it.
* A name says what the command needs, and not which host or implementation lacks
  it.
* A command which a run on such a host doesn't reach, such as one of `flan`
  where there's none, has no line for it, as nothing would show whether it's
  right.

## The harness

A real shell runs each command line, so that a case can give any command line
the tool's manual allows, written as a user would write it. The contract,
which the runner for every implementation
(`src/tester/conformance/run-cli.js`) implements and a runner in another
language must implement alike:

* Each case gets a fresh temporary directory as the working directory, holding
  its files by name, both the file sections and a copy of each other file in its
  case directory, if it has one, so that `< value.fval` and
  `--read-from=value.fval` find them.
  The case file itself is not copied. The commands never run in the case
  directory, since some write files. The commands of a case may run at the same
  time, in any order, so no command may write a file which another one reads or
  writes. A case of the area
  `flan/systemFlan/` also gets a copy of the system Flan modules there
  (`src/flan-system/`, the same for every implementation), as
  `flan-system/`, so that it can run a module's functions through `flan`.
* The command line runs as `bash -c`, with `set -o pipefail` in effect, so
  that a pipeline such as `fvi ... | quote` reports `fvi`'s failure rather
  than `quote`'s success.
* `fvi`, `flan`, `quote`, and `session` are found through `PATH`, which begins
  with a
  directory the harness makes, holding `fvi`, a wrapper which runs the
  implementation under test; `flan`, a wrapper which runs that
  implementation's `flan`, if it has one (a run of an implementation without
  one skips the commands which run `flan`, and says how many); `session`, which
  runs a command at a terminal (see "Interactive sessions", below); and `quote`,
  a wrapper for exactly
  `fvi --read-format=string:whole-file it`: `quote` writes its whole stdin as
  one string value, which is how a case pins colored or otherwise unprintable
  output in FVAL1's own string form (`\e` for an escape
  character).
* The command line's environment holds only `PATH` (the harness's
  directory, then the runner's own) and `HOME` (the working directory). So the
  developer's terminal never affects the suite: a case that needs `TERM` or
  `COLORTERM` sets it on its own command line, as `TERM=xterm-256color fvi ...`.
  A program's `env` has a few more, which vary from one run or host to another,
  so that no case depends on them: `bash` gives what it runs `PWD`, `SHLVL`, and
  `_`, as it always does, and on macOS, in the JS implementation, the process
  has `__CF_USER_TEXT_ENCODING` too (see [`args`, `argv`, and
  `env`](../docs/flan/grant.md#from-the-command-line)).
* The command line runs in a session of its own (`setsid()`), so with no
  controlling terminal, and with stdin empty. So wherever the suite is run from,
  a program's `terminal` is never present (`terminal.isPresent` is `false`),
  except in what `session` runs.
* Stdout and stderr are compared bytewise with the expectations (stdout as
  a string value after `| quote`, as described above), and the status with
  the `exit` line (0 when there is none). A case is identified in a report
  by its file and the line of its `$`.

### Interactive sessions

`flan` starts an [interactive session](../docs/tools/flan.md#interactive-session)
only at a terminal. `session` gives it one:

<pre>
session <i>command</i> [<i>argument</i> ...] -- <i>step</i> ...
</pre>

It runs the command at a pseudo-terminal of its own, 80 columns by 24 rows, does
the steps, and waits for the command to end. Then it writes what the terminal
shows, from the first prompt on, and exits with the command's status, or, if a
signal ended the command, with 128 plus the signal's number, as a shell does.

<!-- examples: skip: case-file syntax, not a terminal session -->
```console
$ session flan --tty=none -- 13 Left 2 Enter '_ + 1' Enter Ctrl-D
> 123
123
> _ + 1
124
>
--
```

Each step is one argument:

* The name of a key presses it: `Enter`, `Opt-Enter`, `Backspace`, `Delete`,
  `Left`, `Right`, `Up`, `Down`, `Home`, `End`, <code>Ctrl-<i>X</i></code>, or
  <code>Opt-<i>X</i></code>, with _X_ an uppercase ASCII letter.
* The name of a signal, such as `SIGTERM`, sends it to the command. It must come
  at a new prompt, or after a step of one of the next two kinds.
* <code>Line:<i>text</i></code> waits until a line which the entry has written,
  and ended, is exactly the text.
* <code>At:<i>text</i></code> waits until the cursor is at the end of a line which
  is exactly the text, its prompt included.
* Anything else is typed as it is. (A text which is one of the above is typed in
  two steps.)

After `Enter`, `Ctrl-C`, or a signal, the next step waits for a new prompt, `> `
with nothing after it, unless it is a `Line:`. Nothing else is waited for, and
nothing ever waits for a length of time, which would fail now and then on a slow
machine. So a case has to state what else it depends on:

* Before a `Ctrl-C` in an entry which is running, the entry writes a line, and a
  `Line:` waits for it. Otherwise, the `Ctrl-C` could come before the entry
  runs.
* The session draws what is typed some time after it is typed. That matters only
  to a key after which what is already drawn stays as it is (`Ctrl-L`, or with
  `TERM=dumb`, `Ctrl-C`). So an `At:` comes before such a key, and after a
  `Ctrl-L`.
* The steps end the session.

What the terminal shows is only its text, as someone would read it: the rows,
including those which have scrolled off or been cleared, without color, and
without the spaces at the end of each row. So a case does not depend on how an
implementation draws. `session` handles only the few control sequences which the
sessions here write, and only ASCII characters.

In any of these cases, `session` writes what went wrong to stderr, and exits
with status 125: a step waits for what does not come within 50 seconds in all;
the command ends before the steps do; the command writes what `session` cannot
show; or the command leaves the terminal in another mode than it found it in.

`TERM` is `xterm-256color` unless the command line sets it. A case gives `flan`
the option `--tty=none`, since the session otherwise asks the terminal for its
background color, and nothing answers. It avoids typing `Ctrl-D` with
`TERM=dumb`, which some systems' terminals echo and others' do not.

### The in-process run

The JS implementation's unit tests also run the suite in-process, in Node
and in a browser, where no shell can be forked
(`src/flan-js/flan/test/conformance.test.js`). That run recognizes
command lines of exactly this shape, and no other:

<pre>
[<i>NAME</i>=<i>value</i> ...] fvi|flan [<i>argument</i> ...] [&lt; <i>name</i>] [| quote]
</pre>

with arguments plain words or quoted the shell's way (`'...'` literal; `"..."`
with `\"`, `\\`, `\$`, and ``\` `` as escapes; a backslash escaping the next
character outside quotes; a backslash and line break joining a continued command
dropped, as the shell drops them). The program which `flan`'s `--eval` takes may
also be given as <code>"$(cat <i>name</i> ...)"</code>, with each _name_ one of
the case's files: it is the texts of those files, one after another, without the
newlines at the end. Nothing of the shell beyond that is read: no other
expansion, no other command or pipe, no other redirect. That run passes a
recognized command to the library's own `Fvi.run()` (or `FlanCmd.run()`), the
same code the CLI runs, with the case's files as its inputs. A file which a
command writes is held in memory until the command ends, so a program can read
back what it wrote; a case which shows a file's contents with a `cat` after the
command is checked only through the shell. It skips a command outside that
shape, which is checked only through the shell; the tools which generate case
files write only recognized commands, so that run covers the whole generated
suite.

## Running

`scripts/dev-conformance` runs every case here against the built implementations
(see `docs/development/building.md`), through the runner above;
<code>--only=<i>text</i></code> restricts it to the cases whose case file's path
contains the text (so <code>/<i>area</i>-<i>what</i>.</code> selects one case
which is a single file, and <code>/<i>area</i>-<i>what</i>/</code> one which is
a directory), <code>--only-file=<i>path</i></code> selects the case files or
single commands listed one per line in _path_ (an exact case file path or
<code><i>path</i>:<i>line</i></code> for the command starting at that 1-based
`$` line, ignoring `#` comments and blank lines), `--flan-only` runs only `flan`
commands (by default against the JS and native Rust implementations, or the
chosen `--js`, `--rust`, `--sea`, or `--flan` implementations), `--shell-only`
restricts the run to the command lines that the in-process run skips, and
<code>--timeout=<i>seconds</i></code> sets the per-command timeout before the
command's process group is killed and the case fails as timed out (default `60`;
`0` disables the timeout; positive values must round to at least `1` ms and fit
in a 32-bit signed millisecond timer, i.e., `0.0005` to `2147483.647` seconds).

### Updating expectations

`scripts/dev-conformance --update`, with exactly one implementation option,
runs every command through that implementation and then rewrites each case
file in place so that its expectations state what was observed: each command's
expected output, `stderr:` block (present only when something was written to
stderr), and `exit` line (present only for a nonzero status) are replaced,
and nothing else in the file is touched. With an option which leaves out some of
a file's commands (`--flan-only`, `--shell-only`, or a line in `--only-file`),
the expectations of those stay as they are. So do those of a command which needs
what the host lacks. An update writes no file but case
files: the other files of a case stay as they are. Two expectations are not
rewritten: one taken from one of the case's files
(<code>-- &lt; <i>name</i></code>) stays as the reference when the output
still matches that file, and is kept as written and reported when it does not,
since a reference states intent; and one that cannot be written in this format
(output that is not UTF-8 text, or a line that would read as a terminator) is
kept and reported. So is the expectation of a command which timed out or did
not exit normally. An update which keeps any expectation exits with status 1,
as a run with a failing case does, so that an update which exits 0 and changes
nothing is a run in which every case passed. A `| quote` command's expectation
is written from the string the command printed: as a single-line string if the
string has no newline and fits in 80 columns, and otherwise as a multi-line
string with its closing run unindented, one line of the string per line,
and a `-` before the closing run if the string does not end with a newline.
A run of code points which take a `\u{...}` escape is written as one escape,
as FVAL1's indented layout writes it (`\u{1, 1f}`). A line of the string too
long for 80 columns is split, each piece but the last ending with the `\` that
suppresses the line break; a split falls between escapes, never inside one,
except that a run's escape which does not fit is ended between two of its
code points and continued as an escape of its own on the next line. A line
that would read as a terminator has its first `-` written as `\u{2d}`.
The review of an update is `git diff`: this is for a code change that
warrants new expectations, not for making a failing case pass without
thought.

## The `labs/fvj1Fixture` area

The cases under `labs/fvj1Fixture/` are generated from the `labs` project's
FVJ1 conformance fixture, a copy of which is kept as `labs/fvj1-fixture.json`,
by `src/tester/conformance/import-fvj1-fixture.js`. Edit the fixture (in
`labs`) and import it again, rather than editing the copy or the generated
files: `scripts/dev-sync-labs-fixtures` copies both fixtures from a committed
state of the `labs` checkout, writes `labs/provenance.json`
(the `labs` commit, and each copy's path within `labs`, SHA-256, and case
count: the record of exactly what was imported), and regenerates both
generated areas. The project's own FVJ1 cases are under `fvj1/core/`.

The fixture states each entry as a text to decode and either the probes that
describe the decoded value (each a path and what is found there) or, as
`refused`, the fact that decoding the text is an error; `fvj1-conformance.md`
and `value-probes.md` beside the fixture in `labs` define that notation. The
converter writes:

* One case per probed entry, <code>fvj1Fixture-<i>N</i></code>, a single file,
  numbered in the fixture's order among those entries, with the entry's text as
  a `value.fvj1` section, then one command per probe, each reading the file as
  FVJ1:
  * A fragment at a path becomes a command writing the accessed node as FVJ1
    (`--write-format=fvj1`) and expecting the fragment's text exactly: the
    second of the two ways `value-probes.md` allows a fragment to be checked
    (encode the node and compare texts), which relies on the FVJ1 unit tests
    under `src/flan-js/codec-fvj1/test/` validating the writer apart from
    these cases, by pinning the canonical text of every type.
  * `{"array": n}` becomes `.class.name.string` expecting `"Array"` and
    `.length` expecting `n`; `{"record": n}` becomes `.class.name.string`
    expecting `"Record"` and `.size` expecting `n`; these are written
    compact.
  * `{"holes": k}` at index `i` becomes
    <code><i>array</i>&#91;<i>i</i>&#93; ?? @hole</code> and
    <code><i>array</i>&#91;<i>i + k - 1</i>&#93; ?? @hole</code>, where
    _array_ is the expression for the array, such as `it[2]`, each expecting
    `@hole` (a bracket form gives `void` for a hole), written compact, and the
    array gets `.size` expecting its length minus its holes.
  * `{"pickle": "T"}` and `{"unknown": "T"}` both become
    `.class.name.string` expecting `"Pickle"` and `.tag.string` expecting
    `"T"`, since a pickle of a `labs` type and an unknown tag are the same
    thing here.
    The fields the fixture probes under a pickle map onto the pickle's
    payload: a `Link@1`'s `payload` is the payload; an unknown tag's `state`
    is the payload; a `Problematic@1`'s `tag`, `state`, and `error`, a
    `KeyPair@1`'s `algorithm`, `publicKey`, and `privateKey`, and an
    `Unavailable@1`'s `reason`, `errorKind`, and `message` are the payload's
    keys; an `Error@1`'s `type`, `message`, `stack`, and `cause`
    are the payload's keys, its `extras` are the payload's remaining keys (so
    an `extras` record form becomes a `.size` check of the whole payload,
    counted from the wire), and its `name` is probed only where the wire
    writes a name, since the fixture states the error's name even where the
    wire holds `null`.
  * A path step that is a number becomes `[n]`; a string, or the fixture's
    `{"utf16": [...]}` form for a key holding a lone surrogate, becomes
    `["..."]` as a value-syntax string literal.
  * Last, the re-encode step: a command writing the value as FVJ1 and
    expecting the entry's `canonical` text where it has one and its `text`
    otherwise.
* The case `fvj1Fixture-rejects`: for each `refused` entry, a
  <code>reject-<i>N</i>.fvj1</code> section holding the text without a trailing
  newline, and a command reading it as one FVJ1 value, expecting the stderr
  which the JavaScript implementation writes at generation time and exit 1.

Where the fixture notes a divergence of the `labs` implementation from the
format, the entry's own fields are the format's outcome and are what is written.
An entry with `requires` applies only to a reader that meets it
(`value-probes.md`, "Requirements"): the converter skips one that names a size
past the guarantee the manual's [FVJ1
page](../docs/formats/fvj1.md#implementation-guarantees) states for that
measure, which the converter reads from `fvi` itself
(`implementation.limits[@fvj1]`). Also skipped, and listed by the converter:
entries with `patches` or `reencode`, which describe a symbol with no registry
key, a value this language does not have; and a `refused` entry that `fvi` reads without an error, if its
top-level tag is a `labs` pickle type, an unknown tag here. Also skipped, and
listed as `AHEAD-OF-SPEC` with its reason: an entry on the converter's
ahead-of-spec allowance, a list of `refused` entries, by name, that `fvi`
deliberately reads without an error, because it implements a rule before the
`labs` specification does. The list is empty while the two agree, and an entry
is removed once the specification has the rule; an entry on it that the fixture
does not have or does not mark `refused`, or that `fvi` reports an error for
after all, is a finding. Any other `refused` entry that `fvi` reads without an
error is a finding, and the converter exits with status 1. The re-encode step is
likewise checked at generation time: where the JavaScript implementation writes
a different text and the top-level tag is a `labs` pickle type (whose state the
format normalizes, writing `null` for an `Error@1` name the text omits), the
re-encode command is left out with a note; any other difference is a finding.

## The `labs/hashFixture` area

The cases under `labs/hashFixture/` are generated from the `labs` project's
hash conformance fixture, a copy of which is kept as `labs/hash-fixture.json`,
by `src/tester/conformance/import-hash-fixture.js`. Regenerate them rather than
editing them, as for `labs/fvj1Fixture/` (that section states how). The fixture
states, per entry, an FVJ1 text and its `fid1` hash (the byte stream, the
digest, and the string form); the converter writes one case per entry,
<code>hashFixture-<i>N</i></code>, numbered in the fixture's order among the
entries written, with the text as a `value.fvj1` section and a command reading
it as FVJ1 and evaluating `it.hash(@fid1)`, expecting the entry's hash in
compact form, `#base64[fid1:...]`. The JavaScript implementation's unit tests
(`src/flan-js/flan/test/`) check the byte streams themselves, reading
the same fixture copy.

Skipped, and listed by the converter: entries with `patches` (a symbol with no
registry key, which this language does not have), an entry that relies on a
standard tag being unregistered in the fixture's decoder (a pickle tagged
`Bytes@1`, which this project's FVJ1 reader always reads as `blob`; the
value-syntax form of that case is in the `pickle` area instead), and an entry
whose text is an error here by design (a value nested past this project's stated
guarantee for depth). An entry marked as a divergence of the `labs`
implementation keeps its own `hash`, the format's outcome; an `equals` note
needs nothing, since the two entries carry the same hash.
