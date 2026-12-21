Development
===========

Various development documentation.

* [Building](./building.md): setup, building, linting, testing, conformance,
  and benchmarking.
* [Coding guidelines](./coding-guidelines/README.md), with the guidelines for
  [JavaScript](./coding-guidelines/javascript.md),
  [Rust](./coding-guidelines/rust.md), and
  [Flan](./coding-guidelines/flan.md), and the
  [agent guidance](./coding-guidelines/agent-guidance.md) for AI coding agents.
* [Determinism shortfalls](./determinism-shortfalls.md): what the
  implementations do which falls short of the manual's determinism.
* [Documentation guidelines](./documentation-guidelines.md).
* [Implementation notes](./implementation-notes.md).
* [Package dependencies](./packages.md): a diagram of how the JavaScript
  packages depend on one another.

## Quick start

From a fresh clone to a running Flan, on macOS or Linux. The commands of the
first two steps are run from the top of the clone. [Building](./building.md)
covers everything else: the other builds, the tests, and the options.

### Build `flan` and `fvi`

Have these on the machine first: Node 26 or later, with its `npm`, and Python 3
(see [Prerequisites](./building.md#prerequisites)). Then:

```
scripts/dev-install-deps --sea
scripts/dev-build --sea
export PATH="$PWD/out/node-sea:$PATH"
```

The build makes two [standalone binaries](./building.md#standalone-binary),
`out/node-sea/flan` and `out/node-sea/fvi`. The last line puts them on the
`PATH` of the current shell only.

### Install the editor extension

The extension is for [Zed](https://zed.dev/), and highlights Flan (`.flan`) and
FVAL1 (`.fval`) files. Building it needs `git` and a C compiler too (on macOS,
`xcode-select --install` installs both):

```
scripts/dev-install-deps --editors
src/editors/zed/prepare-dev-extension.sh
```

Then, in Zed:

1. Open the Command Palette (`Cmd+Shift+P` on macOS, `Ctrl+Shift+P` on Linux),
   and run `zed: install dev extension`.
2. Select the clone's `out/zed-flan` directory.

The [extension's README](../../src/editors/zed/README.md) has the details.

### Try it

With no arguments, `flan` starts an interactive session, which prints the value
of each entry. `/help` lists its keys, and `/exit` leaves it.

```console
$ flan
> 2 ** 100
1267650600228229401496703205376
> const order = { flavor: "caramel", count: 3 }
> { ...order, count: 12 }
{
  count: 12,
  flavor: "caramel"
}
> fn label(box :: Record) :: String => `${box[@count]} ${box[@flavor]} flans`
> label(order)
"3 caramel flans"
> order[@count] + "1"
entry6:1:1-19: Cannot add a value of class `Int` and one of class `String`.
```

Given the path of a program, `flan` runs it, with the rest of the command line
as its `args`. Here, the first command writes the program's file, which an
editor would do as well:

```console
$ printf '%s\n' '// Greets each person named on the command line.

const names = (args.length == 0) ? ["world"] : args

names.forEach(fn (-, name) {
  stdout.printStr(`Hello, ${name}!\n`)
})' > hello.flan
$ flan hello.flan
Hello, world!
$ flan hello.flan Ana Ben
Hello, Ana!
Hello, Ben!
```

From here, the [manual](../manual/README.md) covers the language and its
library, and its [`flan` page](../manual/flan-cmd/README.md) the command.
