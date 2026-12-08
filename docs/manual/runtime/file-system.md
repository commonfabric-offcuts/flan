Runtime library: the file system
================================

The file system is the [`object`](./object.md) through which a program opens
files, by path, to read from or to write to: each file it opens is a
[stream](./streams.md). It is a capability the evaluating context hands a
program, as it hands it `stdin` and `stdout`: [`cap:`](./imports.md#cap)
holds it as `fileSystem` where the context gives one, and a program which is
not given one cannot open files. In [`flan`](../flan-cmd/README.md),
`fileSystem` opens the files of the process's file system; `fvi` does not
give one. A program embedding the library gives a vat its file system, if
any, as a way to open files when it makes the vat.

## The value

The file system is a value of type `object`, and has what every object has.
Its [class](./class.md), which `.class` yields, is `FileSystem`.

## Methods

Besides [an object's](./object.md#methods):

* <code>.openRead(<i>path</i>)</code> -- Opens the file at a path to read, as an
  [input stream](./streams.md#input-streams).
* <code>.openWrite(<i>path</i>)</code>, <code>.openWrite(<i>path</i>, append:
  <i>boolean</i>)</code> -- Opens the file at a path to write, as an [output
  stream](./streams.md): emptying it first, or, with the [keyword
  argument](../flan/functions.md#keyword-arguments)
  `append: true`, adding to its end. A file which is not there is created.
  `append`, which may be left out (as `false`), must be a `boolean`;
  another type, or another keyword, is a
  [runtime error](../flan/errors.md#runtime-error-catalog).

A path is a `string`, which the evaluating context resolves, as relative to
the current directory for `flan`; nothing in it is expanded, and `-` is a
file of that name, not the standard input or output. Each stream opened is a
new object, which takes the next `iota` sequence number of its
[vat](./README.md#vats), and whose `iota` has the path as its name, which
messages name the stream by. A file which cannot be opened is a runtime
error, located at the call: <code>Cannot open file: <i>code</i>.</code>, with
the code the host gives for why, such as `ENOENT` for a file which is not there.

A stream opened to write is never a terminal, so what is printed to it is
styled or laid out only as the program's keyword arguments say; and its
`.isTerminal` is `false`, and its `.columns` is `void`. A stream opened to
read is never a terminal either: its `.isTerminal` is `false`. Close a
stream with its `.close()`; the evaluating context closes the ones still
open when the program ends.

```
$ flan --eval 'import { fval1, string } from core:dataFormats

const out = fileSystem.openWrite("notes.txt")
out.printStr("one\n")
fval1.write(out, [1, 2], layout: @compact)
out.close()
=> string.read(fileSystem.openRead("notes.txt"), toEnd: true)'
"""
one
[1,2]
"""
```
