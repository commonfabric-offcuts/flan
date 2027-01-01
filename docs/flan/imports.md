Imports
=======

An **import** binds names to what a **source** binds them to, or imports a
source as a **namespace**:

<pre>
import { <i>name</i>, <i>key</i>: <i>name</i>, ... } from <i>scheme</i>:<i>path</i>
import <i>namespace</i> from <i>scheme</i>:<i>path</i>
</pre>

Each _name_ alone binds that name to the source's binding of it; each
<code><i>key</i>: <i>name</i></code> binds _name_ to the source's binding of
_key_, renaming it, as destructuring writes it. There is at least one, separated
by commas, with no comma after the last. Each name is a
[`name`](./grammar.md#productions), as everywhere a name is declared: an
identifier which is not a reserved word, or `#ident(...)`. Each key is a
`memberName`, an identifier or a string literal; with no key, the key is the
name's text. An import binds its names as a `const` would: once, from the
statement after it on, for the rest of the program, functions included, so
an assignment to one is a syntax error. No name may be bound twice: by two
imports, or by an import and a declaration of the program's top; nor, in a
top-level program which runs against a value, may an import bind that
value's name (`fvi`'s `it`), which would hide it. (In the [AST](./ast/ProgramAst.md), the
imports are the program's `Program` node's, around its body.)

An import's braces are a list of the bindings it declares, not a record:
a name alone there is the short form, `import { json } from
core:dataFormats`, and `{ :json }` is a syntax error. Elsewhere, where a
variable is passed or bound under a key of its own name, the short form is
`:json` instead: a [record's shorthand
entry](../../src/flan-system/skeletons/core/base/Record.flan#flan-syntax)
(`{ :json }`), and a [keyword argument](./functions.md#keyword-arguments),
passed (`f(:json)`) or declared (`fn f(:json)`). And a name alone in a record,
`{ json }`, is a syntax error.

Imports come only at the **top of a program** (a [top-level
program](./programs.md#top-level-programs), or the statements of a block without
its braces, as `flan` runs them), before any other statement but the
[declaration of a project](#declaring-a-project), each ended as a
statement is, by a `;` or a line break. An import anywhere else (after another
statement, inside a block or a function, or in text which is a lone expression)
is a syntax error. So every import is known before anything is evaluated,
written where a reader sees it, with no hoisting. `import` is a [reserved
word](./grammar.md#reserved-words), and every statement that begins with it is
an import: it names no variable, and anywhere an operand is wanted it is the
misplaced-import error above.

A source is <code><i>scheme</i>:<i>path</i></code>: the scheme, an identifier; a
`:`; and the path, which is identifiers joined by `.` (`base`, or
`parser.tokenizer`), or nothing at all for the scheme's root (`core:`). Any of
the identifiers may be a reserved word. They are all written with nothing
between them, so that a source with no path ends at its `:`: `import base from
core:` at the end of a line is a whole import, and the next line a statement of
its own. The schemes `project:`, `module:`, and `this:`, which are for [a
program's own modules](#the-names-of-modules), have no root, so a source of any
of them has a path.

Which [sources](#sources) there are, and what each binds, is up to the context
which prepares the program. An import of a source the context does not offer, or
of a name its source does not bind, is an error when the program is prepared,
before any of it is evaluated (see [errors](#errors-of-what-is-imported)). Every
program has the [universal prelude](#the-universal-prelude) too, and one given
on a command line also has the [command-line
prelude](#the-command-line-prelude). A prelude is a set of imports which a
program has without writing them. They come before the program's own imports,
and their names are declared as any import's are.

```console
$ flan
> import { json } from core:dataFormats
> json.write(stdout, { a: [1.5] }, layout: @compact)
{"a":[1.5]}
> import { Function: F } from core:base
> errors.messageOf.class == F
true
> json = 1
(entry #5):1:1: Cannot assign to import `json`.
```

## Sources

A source is a `record` of its bindings, by name, and an import is <code>const
<i>name</i> = <i>source</i>&#91;@<i>key</i>&#93;</code> for each name it
imports, bound around the program's body.

There are five schemes:

* **`core:`**, the system's namespaces, which convey no authority. A source's
  members are built in, or written in Flan, or some of each. Those which are
  built in are the same in every [vat](./vats.md), so that they can be shared
  across vats. Those written in Flan are in a module of the system's, and each
  vat makes its own of them.
* **`sys:`**, the implementation's internal modules, which only its own
  Flan imports: no user program can.
* **`project:`**, **`module:`**, and **`this:`**, the modules of a program's own
  [project](#projects): the [public ones](#exporting-a-module), by a module's
  whole name; those of the module which the importing file is in; and those of
  its directory. Like `core:`, they convey no authority.

A vat's **capabilities**, what lets a program act on the world outside it
(print, read, open files), and anything else of the vat's own (its arguments),
are not in any source. They are the vat's [grant](./grant.md#the-grant), and a
program has them only if it is given them.

### `core:`

The `core:` sources, each a namespace:

| Source             | What it binds |
|:-------------------|:--------------|
| `core:base`        | The built-in [classes](../../src/flan-system/skeletons/core/base/Class.flan), each by name: `Any`, `Value`, `Object`; the data types' classes (`Array`, `Blob`, `Boolean`, `Char`, `Float`, `Hash`, `Int`, `Message`, `Null`, `Pickle`, `Quant`, `Record`, `String`, `Symbol`, `Undefined`); and `Breaker`, `Class`, `DataFormat`, `DebugFormat`, `Debugger`, `DebuggerFormat`, `Error`, `FileSystem`, `FlanCodeFormat`, `FormatReader`, `Forwarder`, `Function`, `Guard`, `InputStream`, `Intrinsics`, `Iota`, `Loader`, `OutputStream`, `RewindableInputStream`, `StreamMark`, `StringFormat`, `Terminal`, `ValueFormat`, `Vat`, and `Vats` |
| `core:dataFormats` | The [data formats](../../src/flan-system/skeletons/core/dataFormats.flan), each by name: `debug`, `flanCode`, `fval1`, `fvj1`, `json`, `jsonc`, and `string` |
| `core:errors`      | [Rendering errors](../../src/flan-system/skeletons/core/errors.flan): the functions `locationOf` and `messageOf` |
| `core:guards`      | [Guards](../../src/flan-system/skeletons/core/guards.flan): the guard constructors `arrayOf`, `exact`, `from`, `oneOf`, and `union` |
| `core:implementation` | [The implementation](../../src/flan-system/skeletons/core/implementation.flan): `build` (its `name` and `version`) and `limits` |
| `core:options`     | [Command-line options](../../src/flan-system/core/options.flan): the function `parse` (written in Flan) |
| `core:tty`         | [Terminal palettes](../../src/flan-system/core/tty.flan): `defaultPalettes`, and the functions `modeOf`, `overlayPalette`, and `resolvePalette` (the last two written in Flan) |
| `core:intrinsics`  | `intrinsics`: the standard set of [intrinsics](../../src/flan-system/skeletons/core/base/Intrinsics.flan), of no vat (a program's own `intrinsics`, which the [universal prelude](#the-universal-prelude) binds, are its vat's) |

The [reference](../../src/flan-system/), made from the doc comments of the
system's Flan, has a page for each source.

The naked scheme, `core:`, binds those namespaces, each under its name
(`base`, `dataFormats`, `errors`, `guards`, `implementation`, `options`, `tty`,
and `intrinsics`), each the record its own source is, and nothing else. It may
later be split up.

```console
$ flan
> import { json } from core:dataFormats
> json.write(stdout, ["a", true], layout: @compact)
["a",true]
> stdout.class == base.OutputStream
true
> import { dataFormats: d, tty: t } from core:
> d[@json] :==: json
true
> t[@modeOf]("#ffffff")
@light
```

(An interactive session has the [command-line
prelude](#the-command-line-prelude), whose namespace imports include `base`;
`stdout` is from its [grant](./grant.md#the-grant). The second import binds the
records under other names.)

The built-in functions of `core:errors`, `core:guards`, and `core:tty`
(`locationOf`, `messageOf`, `arrayOf`, `exact`, `from`, `oneOf`, `union`, and
`modeOf`) are [built-in objects](./vats.md#what-crosses) of their own, shared by
every vat, as the classes and the data formats are; `core:tty`'s functions
written in Flan are each vat's own (see below).

### Sources written in Flan

A `core:` source's members may be written in Flan, as `core:options`' are, and
`core:tty`'s `resolvePalette` and `overlayPalette`: a module of the system's
([system Flan](../../src/flan-system/README.md), the same for every
implementation) whose exports are the source's members, or join its built-in
ones, if it has any, under names of their own. Such a member is not a built-in
object. Each vat makes its own of the module, so the module's functions are
objects of the vat which calls them. The vat makes the module the first time
that one of its programs imports the source, or imports the source's name from
the naked `core:` (`import { options } from core:`, or a namespace import of
`core:` with a reference to `options`), or the first time that it makes another
module which imports what this one exports (see [Modules](#modules)). A vat
which never imports the members never makes them. Their [sequence
numbers](../../src/flan-system/skeletons/core/base/Iota.flan#the-systems-own)
are as a built-in member's are, though, and making them changes no others. They
are pure all the same, as every `core:` member is: a module imports only from
the `core:` sources and the implementation's internal modules ([`sys:`](#sys)),
and is granted nothing, so its functions are functions of their arguments,
conveying no authority. Flan is evaluated only in a vat, so only a vat has such
members: an import resolution which a host makes, to hand to a vat, holds only
the built-in members, and the vat adds the rest (see [Which context offers which
sources](#which-context-offers-which-sources)).

```console
$ flan
> import { parse } from core:options
> const description = { options: { all: { long: "all", short: "a" } } }
> parse(description, ["-a", "x"])
{
  args: [
    "x"
  ],
  options: {
    all: true
  }
}
> import { nope } from core:options
(entry #4):1:1-33: Cannot import `nope` from `core:options`: it has no `nope`.
```

### `sys:`

The `sys:` sources are the implementation's **internal modules**, written in
Flan ([system Flan](../../src/flan-system/README.md)). Each
<code>sys:<i>module</i></code> is a record of what the module exports, and each
vat makes its own of the module. Only the implementation's own Flan can import
from them: the programs which the implementation runs in vats of system Flan,
such as `fvi`'s, and, in any vat, the system's modules, those of `core:` sources
included. In any vat but one of system Flan, no program has such a source, so no
user program can import from one.

```console
$ flan
> import { parse } from sys:options
(entry #1):1:1-33: Cannot import from `sys:options`: no such source.
```

### Which context offers which sources

* **`fvi` and `flan`** programs may import from every `core:` source.
* A **system Flan** module (the implementation's own Flan code, a `sys:`
  source or a `core:` one's module) may import from every `core:` and
  `sys:` source, in any vat (see [Modules](#modules)), and is granted
  nothing: its functions are pure functions of their arguments, and need no
  capabilities. A **system program** (one the implementation runs in a vat
  of its own) may import from every `core:` and `sys:` source.
* The program of a [project](#projects), which `flan` runs from the project's
  file, may import from the project's modules too, and so may those modules,
  which import from `core:` as it does. That goes for a project which a [vat is
  made of](./vats.md#vats-of-files), too. So may a program which a vat is [given by
  its loader](./vats.md#giving-a-vat-its-code), with modules which are given the
  same way. No other program has these: one in a file of any other name, one given
  with `--eval` or from stdin, one in a session, one which `fvi` runs, or one
  which is given to `vats.make()` as an AST.
* A program which a program embedding the library runs, in a vat, has the
  `core:` sources and whatever sources the embedder gives. (The resolution
  the embedder makes, to hand the vat, has the built-in `core:` members
  alone: the vat adds those written in Flan.)

## Namespace imports

A **namespace import** declares its _namespace_, a `name`, as an import
declares a name, and from then on
<code><i>namespace</i>.<i>name</i></code> is a reference to the source's binding
of _name_ (an identifier, or a string literal for any other name): the same as a
name imported by itself would be, found when the program is prepared. The `.` is
part of the reference, not a property or a method call, so
`formats.json.write(...)` calls the method `write` of the source's `json`. The
namespace's name is written only before a `.` and a name; anywhere else it is
not a value, and is a syntax error. A declaration of the same name in a scope
inside the program's (a function's argument, say) hides the namespace there, as
it would any import. But a namespace may not be used in code where a declaration
further down is in scope: a function or class statement may not declare a name
which a function or class before it in its
[run](./functions.md#function-statements) uses as a namespace, nor may a class's
member (a variable, a helper function, or a member class) declare one which the
class's body does above. (What each reference is made of is on
[desugaring](./desugaring.md#programs-and-imports).)

```console
$ flan
> import formats from core:dataFormats
> formats.json.write(stdout, [1.5], layout: @compact)
[1.5]
> formats
(entry #3):1:1: Cannot use namespace `formats` as a value; name one of its bindings, `formats.<name>`.
```

## Modules

A **module** is Flan text which gives a source its members: its imports, as
any program's, and then statements, among which a `const` declaration, a
function statement, or a class statement at the top level (not inside a
block or a function) may be written with `export` first. What a module
exports is those, each by its name, once its statements have run:

```scala
import { tty } from core:

const LIGHT = @light

---
Whether a color is light.

* args:
  * color: The color, an RGB value, as `modeOf()` takes it.
* returns: Whether it is.
---
export fn isLight(color :: String) :: Boolean => tty.modeOf(color) == LIGHT
```

* A module is a program, but one which has no result: it gives what it
  exports, so a `=>` statement at its top level is a syntax error (inside a
  block or a function, a `=>` is as anywhere).
* Only a `const`, a function, or a class is exported, never a `let`: an
  import binds a `const`, which a later assignment could not reach. What a
  module does not export (`LIGHT`, above) is its own.
* An export always has a value, so an [optional
  declaration](./declarations.md#const-declarations) (`const ?x = y`, or `const
  x :: ?Int = y`) is not exported, whether or not it has one.
* A name is exported where it is defined, once: there is no list of
  exports, no renaming, and no exporting of what the module imports. (An
  [`export module`](#exporting-a-module) is another thing: it exports a module,
  and not a name.)
* An import of a module, by name or as a namespace, binds what it exports,
  each vat making its own of the module, as for any source written in Flan
  (above).
* A module imports as a program does, and may import from another module:
  the vat makes the other first, if it has not yet, and makes each once,
  however many import it. Modules may not import from each other in a cycle
  (`core:a` importing from `core:b`, which imports from `core:a`): such a
  module fails to load. For a program's own, that is an
  [error](#errors-of-a-projects-modules) at the import which makes the cycle. A
  module which imports from itself is a cycle too, but for one of the system's:
  that gets its source's built-in members alone, not what it exports itself.

A module is one of the system's ([system
Flan](../../src/flan-system/README.md)), the text of a `core:` or `sys:` source,
or one of a program's own [project](#projects). Nothing in a text states that it
is a module: it is parsed as one when it is imported. A program's text is not a
module: `export` in it, anywhere, is a syntax error, but for a project file's
[`export module`](#exporting-a-module). `export` is a reserved word. A tool
which works on modules can parse the text of one with
[`flanCode.parse()`](../../src/flan-system/skeletons/core/base/FlanCodeFormat.flan#parse),
of the form `@module`.

The syntax errors of a module's text, each located at its `export` (or
`=>`):

* ``Cannot use `export` in a program; this text is a module's, to be imported by
  a program.`` -- An `export` at the top level of a program which is not a
  module.
* ``Cannot use `export` except at the top level of a module.`` -- An `export`
  inside a block or a function, in a program or a module, or in an entry of an
  [interactive session](../tools/flan.md#interactive-session).
* ``Cannot export a `let`: an import binds a `const`.``
* `Cannot export an optional declaration: an export must have a value.` -- An
  `export` before an [optional
  declaration](./declarations.md#const-declarations) of a `const`.
* ``Cannot export anything but a `const`, a function statement, or a class
  statement.`` -- An `export` before an expression, or an anonymous
  function.
* ``Cannot use a `=>` statement at a module's top level: a module gives what
  it exports.``

```console
$ flan
> export const a = 1
(entry #1):1:1: Cannot use `export` except at the top level of a module.

$ flan --eval 'export const a = 1'
(program):1:1: Cannot use `export` in a program; this text is a module's, to be imported by a program.
```

## Projects

A **project** is a program and [modules](#modules) of its own, in a directory.
The directory has a file `project.flan`, the **project file**, which is the
program, and the files and directories of the modules are beside it. The program
and the modules import from the modules by their names:

```
greetings/
  project.flan       the project file
  phrases.flan       the module `phrases`
  greeter/
    greeter.flan     the module `greeter`
    names.flan       the module `greeter.names`, private to `greeter`
```

```scala
export module greeter

import { Greeter } from project:greeter
import { hello } from module:phrases
```

`project:` is for a module which is public, as `greeter` is, since the project
file exports it. `phrases` is private to the project, so it is imported by
`module:`, which reaches what is private too, in the module or the project which
the importing file is in. (See [the names of modules](#the-names-of-modules).)

What makes a program that of a project is the name of its file, `project.flan`,
or `project.fval1` for one given as its [AST](../tools/flan.md#running-an-ast).
[`flan`](../tools/flan.md#the-program) can be given that file or its directory.
Any other program has no modules of its own, whether it is in a file with
another name or isn't in a file at all. Nothing looks for a project file: not in
the current directory, nor above the program's.

A program which a [vat](./vats.md) runs can have modules too. `vats.make()` takes the
path of a project, and [makes a vat](./vats.md#vats-of-files) of what `flan` would
run for that. A program and its modules can also be given to a vat by [its
loader](./vats.md#giving-a-vat-its-code), and then need not be in files. The rules
here on names, exports, and loading are the same for those. What is said of files is
only for a project which is given by its path.

### The names of modules

A module's name is identifiers joined by `.`. Each part of it is the name of a
file or a directory, the first of them in the project's directory, and each
other one in the directory which the part before it names. The name has no
suffix, no `/`, and no `..`. The module `foo` is one of these:

* **A file,** `foo.flan`, or one with any other of the project's
  [suffixes](#declaring-a-project).
* **A directory,** `foo/`, in which there is a file `foo.flan`, likewise. The
  module's text is in that file. Any other module in the directory has a name
  which begins with `foo.`, as `foo.bar` does.

These rules hold for each part of a name:

* A directory which has no file of its own name is not a module. It is only a
  part of the names of the modules in it.
* What is in a directory that isn't a module can never be public. Only a module
  can [export](#exporting-a-module) what is directly in it.
* There is only one thing of a name. It is an error if there are two files, with
  different suffixes, or a file next to a directory, whatever is in that.
* A directory with a project file of its own is that of **another project,**
  whichever of the two files it is. None of it is in this one, so an import from
  it is an error.
* A module has just one name. In the directory `foo/` of the module `foo`, the
  file `foo.flan` is that module, and is not `foo.foo`.
* The project file is not a module, and so nothing imports from it. Its name
  would be `project`, which no module at the top of a project can have.

There are three ways to write a module's name in a source. Each begins from
another place, and reaches other modules:

* <code>project:<i>name</i></code> begins from the project's directory. _name_
  is the module's **whole name**, and is the same whatever imports it. It
  reaches only what is **public**: a module which the project file
  [exports](#exporting-a-module), or one which such a module exports, and so on.
  That is so for every file, one in the same module included.
* <code>module:<i>name</i></code> begins from the directory of the **module
  which the importing file is in**. That is the nearest directory around the
  file which has a file of its own name, and that file counts as being in it.
  If no directory has one, it begins from the project's directory. It reaches
  everything in that module, public or not.
* <code>this:<i>name</i></code> begins from the **directory which the importing
  file is in**, whether or not that is a module. It reaches everything there,
  public or not.

By `module:` and `this:`, a name can go on through a directory that isn't a
module, and reach everything in that too. If it goes on through another module,
it reaches only what that exports, as it would by `project:`. There is no way to
begin from further up.

Within the module which a file is in, use `this:` for what is beside the file,
and `module:` for the rest. For a file that isn't in a module, the same goes for
the project. Use `project:` for anything else.

For example, a project has these files, and exports `parser`, and `parser`
exports `tokenizer`:

```
project.flan
log.flan
parser/
  parser.flan
  tokenizer.flan
  checks/
    names.flan
    numbers.flan
```

* `parser/checks/numbers.flan` can import from `project:parser.tokenizer`,
  `module:tokenizer`, `module:checks.names`, and `this:names`. It can't import
  from `project:parser.checks.names`, which is private, though it is in the same
  module. Nor can it import `log`, which is private to the project.
* `project.flan` can import from `project:parser`, `project:parser.tokenizer`,
  and `module:log`. The last two are `this:parser.tokenizer` and `this:log` too.
  It can't import from anything in `parser/checks/`.

A module is known by its whole name, however it is imported. So there is one of
it in the vat. An `Import` in an [AST](./ast/ImportAst.md) has the source as it
is written.

How the names map to paths is with [the files of a
project](../tools/flan.md#the-files-of-a-project).

### Locations in a project

What names a file of a project in a location depends on when the location is
made:

* **Before the program runs,** it is the path of the file, as
  [`flan` makes it](../tools/flan.md#the-files-of-a-project). So an
  [error](#errors-of-a-projects-modules) which is found as the modules are
  loaded begins with, say, `greetings/greeter/names.flan:3:5: `.
* **As the program runs,** it is the module's whole name,
  `project:greeter.names`, in a report of an error, in a stack, and in the
  `path` of a [span](./ast/spans.md). A module has that name whether or not it
  is public. For the project file, it is `project:project`, which is not the
  name of any module.

So nothing which a program can see of itself depends on where the project is, on
how `flan` was given it, or on which suffixes its files have, but for
[`argv`](./grant.md#args-argv-and-env), which has the project's path as it was
given. The AST which `flan --debug-ast` writes has the path of the project file,
as nothing runs.

### Exporting a module

In a project, a module is **private** to the module which it is directly in, or
to the project, unless that exports it:

<pre>
export module <i>name</i>
</pre>

* It is in the file of a module which is a directory, or in the project file,
  and exports a module directly in that directory. That may be a file or a
  directory itself. It makes the module public to whatever can import the one
  which exports it, and for the project file, that is every file of the project.
* _name_ is an identifier, which may be a reserved word, as in a source. It is
  the last part of the module's whole name. There is no `.`: what `foo` has in
  it is for `foo` to export.
* It comes at the top of the program, among the imports, in any order with them,
  and is ended as they are. A module can't be exported twice. `module` is a
  [reserved word](./grammar.md#reserved-words).
* It does not bind a name in the file, and is not one of the names which an
  `import { ... }` of the exporting module, or a namespace, has.
* It is an error if there is no such module, whether or not anything imports it,
  and in a module which is a single file. A directory that isn't a module can't
  be exported either.
* A module which is added to a vat by [its
  loader](./vats.md#adding-code-to-a-running-vat) can also be [given as
  public](../../src/flan-system/skeletons/core/base/Loader.flan#public-modules), as
  if there were such a line for it.
* A program which isn't a project's can't have one, just as it can't have the
  [declaration of a project](#declaring-a-project). Its text can be parsed
  anywhere, in the same way.

### Declaring a project

The program of a project may begin with a declaration, which states what the
project has other than by default:

<pre>
project { suffixes: <i>record</i> }
</pre>

* The declaration is the first statement of the program, after the [doc
  comment](./doc-comments.md#doc-comments) of the file, if it has one. There is
  at most one, and it is ended as a statement is. `project` is a [reserved
  word](./grammar.md#reserved-words).
* Its [record](../../src/flan-system/skeletons/core/base/Record.flan) is a
  literal, each part of which is a literal too, so nothing is evaluated to find
  out what the project is. It has this key, and no other:
  * `suffixes`: a record, not empty, whose keys are the suffixes which the files
    of the project's modules may have, each a `.` with something after it, and
    no `/`. The value of each is how a file with that suffix is read:
    `@flanCode` for the text of a module, or `@flanAst` for a module's
    [AST](#modules-as-asts).
* A project whose program has no declaration has the suffixes `{ ".flan":
  @flanCode }`. The suffixes are only those of the modules' files, and not of
  the project file.
* Only the program of a project can have a declaration, whether the file has the
  program's text or its [AST](./ast/ProgramAst.md). In any other program, it is
  an error: one in a file of any other name; one given with `--eval`, or read
  from stdin; an entry of an [interactive
  session](../tools/flan.md#interactive-session); a [top-level
  program](./programs.md#top-level-programs), as `fvi` runs one, even from a
  file; and one which is given as an AST to
  [`vats.make()`](../../src/flan-system/skeletons/core/base/Vats.flan#make). A
  program which is given to a vat by [its
  loader](../../src/flan-system/skeletons/core/base/Loader.flan#addprogram) is a
  project's.
* The text of a program with a declaration can be parsed anywhere, to its AST,
  as long as it is not run: by [`flanCode`'s
  `parse()`](../../src/flan-system/skeletons/core/base/FlanCodeFormat.flan),
  with the form `@program`, and its `readToEnd()`, and by `fvi`'s
  [`--read-format=flan-code`](../tools/fvi.md#reading-flan-code).
* A module can't have a declaration.

```console
$ flan
> project { suffixes: { ".flan": @flanCode } }
(entry #1):1:1: Cannot declare a project in an interactive session: only the program in a `project.flan` or a `project.fval1` can declare one.
> import { parse } from project:parser.tokenizer
(entry #2):1:1-46: Cannot import from `project:parser.tokenizer`: no such source.
```

### Modules as ASTs

The file of a module may hold its [AST](./ast/README.md), as [FVAL1
text](../formats/fval1/README.md), if the project's `suffixes` have one for
that:

```scala
project { suffixes: { ".flan": @flanCode, ".fval1": @flanAst } }
```

The AST is one such as [`flanCode`'s
`parse()`](../../src/flan-system/skeletons/core/base/FlanCodeFormat.flan) gives,
with the form `@module`. It is checked as the text of a module is, and its
errors are those of [any AST from data](./errors.md#flan-ast-errors). So it is a
[`Program`](./ast/ProgramAst.md) whose body is a `Block` with no result at its
top level, and it has no `project`. It need not have `exports`.

A location in it has the path or the name [of the
module](#locations-in-a-project), whatever `path` its spans have, and the same
goes for the AST of the project file. As there is no text to count lines in, the
location which a report begins with is by position, as it is in any program
given as an AST: `project:parser.tokenizer@51+19`. The program itself can't tell
the AST of a module or of the project file from the text which it was made of:
stacks, spans, and messages are the same.

A long module may have no AST which can be written as a file. FVAL1 text nests
to [512 levels](../limits.md#nesting-depth) at most, and a `const` after a
function statement is in a [`Block`](./ast/BlockAst.md) of its own, inside the
one which has the function. Each such block is a few levels more, so that a
module with 130 pairs of a `const` and a function has an AST which can be
written, and one with 170 does not, though the text of either is a module like
any other.

### How modules are loaded

Every module which the program imports from, and every one which those do, is
found, parsed, and checked before anything is evaluated. The first problem is
reported, and then nothing runs. (With
[`--check`](../tools/flan.md#checking-a-program), `flan` goes on to report the
others.) In the program, and in each module, these are checked in this order:

1. Its own text: its syntax, and the other [syntax
   errors](./errors.md#syntax-errors), or for an AST, the [errors of
   one](./errors.md#flan-ast-errors).
2. A name which nothing binds.
3. The modules which it exports. Each has to be there, which is all that is
   looked for.
4. Its imports from modules, in the order of the text. Each module is checked
   whole, with what it imports, before the next import.
5. The names which it imports, from every source. Each source has to be there,
   and to have the name.
6. Its [guards](./guards.md#where-a-guard-is-written), none of which may be a
   `let`.

A module which is only on the way to another, by the public name of that, is
read for what it exports. It is checked as far as the first three of these, when
it is first needed, and is not evaluated unless something imports from it.

Then each module is evaluated once, after those which it imports from, and the
program after them all. They are evaluated in the program's vat, so the objects
which a module makes are the vat's, numbered as the program's own are. But a
module is **granted nothing**. It can name only what it imports or defines, so a
program which has a capability gives it to a module's function as an argument.

<!-- examples: skip: reads files the page does not provide -->
```console
$ ls greet
greeting.flan
project.flan

$ cat greet/project.flan
import { Greeter } from module:greeting
new Greeter(stdout).greet("world")

$ cat greet/greeting.flan
export class Greeter {
  const out
  constructor(out) {}
  public greet(name) { out.printStr(`Hello, ${name}!\n`) }
}

$ flan greet
Hello, world!
```

## The universal prelude

Every program, however it is given (on a command line, from a file, or as an
AST), has the **universal prelude**: the bases of the class tree, the classes of
the data types, and `Error` and `Function`, by their names, so that a program
converts and tests values (`x as Float`, `x instanceof Record`) and makes errors
(`new Error(p)`) with no import; and the [intrinsics
object](../../src/flan-system/skeletons/core/base/Intrinsics.flan), as
`intrinsics`, which in a vat is the vat's own, so that a program makes an `iota`
with
[`intrinsics.iota()`](../../src/flan-system/skeletons/core/base/Intrinsics.flan#iota).
For the classes, it is as if the program began with:

```scala
import { Any, Value, Object, Array, Blob, Boolean, Char, Float, Hash, Int,
  Message, Null, Pickle, Quant, Record, String, Symbol, Undefined, Error,
  Function } from core:base
```

much as a Java program has the classes of
[`java.lang`](https://docs.oracle.com/javase/specs/jls/se21/html/jls-7.html#jls-7.3)
without importing them. The other classes (`OutputStream`, `Class`, `Iota`, and
the rest) a program imports from `core:base`, or names through a namespace
(`base.OutputStream` in a one-liner). `intrinsics` is bound beside the classes,
with no import: no `core:` source holds a vat's own intrinsics
(`core:intrinsics` holds the standard set, the same in every vat).

```console
$ flan
> 1 as Float
1.0
> [1] instanceof Array
true
> "a".class == String
true
```

The universal prelude's imports are imports of the program's, as the
command-line prelude's are (below): the first of its imports, declared as
an import's names are, and immutable. A program may not declare one again
at its top, or import one again: that is the usual error, with nothing
renamed (a scope inside the program's, such as a function's, may bind one,
as it may any import's name). The program's AST has those the program
refers to. A program given as an AST may have them there or not: reading it
supplies those its body refers to and its own imports do not declare, as a
parse of its text would have written them; and a declaration of one at its
top is the same error as in text.

```console
$ flan
> const String = 1
(entry #1):1:7: Cannot declare `String` twice.
```

## The command-line prelude

A program given on a command line, <code>fvi '<i>program</i>'</code> or
<code>flan --eval '<i>program</i>'</code>, or entered in an [interactive `flan`
session](../tools/flan.md#interactive-session), has the **command-line prelude**
too, after the universal prelude's: imports it has without writing them, so that
a one-liner stays short. They are the namespace imports `base`, `dataFormats`,
`errors`, `implementation`, and `tty`, of `core:base`, `core:dataFormats`,
`core:errors`, `core:implementation`, and `core:tty`: so a one-liner writes
`dataFormats.json` and `errors.messageOf(e)`, and not `json`, unless it imports
that name itself. (What its vat grants, `stdout` and the rest, a program uses
free, from a command line or a file alike: see [the
grant](./grant.md#the-grant).)

```console
$ flan
> args.class.name
@Array
> stdout.class.name
@OutputStream
> base.Intrinsics.name
@Intrinsics
> dataFormats.json.write(stdout, { a: "x" }, layout: @compact)
{"a":"x"}
```

The prelude's imports are **imports of the program's**, the first of them,
before those it writes:

* **Their names are declared as an import's are.** The program may not
  declare one again, or import one again (by name, or renamed from
  something else); a scope inside the program's, such as a function's, may
  bind one, as it may any import's name.
* **They are in the program's AST,** with no span (the program does not
  write them): those of them the program refers to, which are the ones it
  has. An import of a name the program never refers to would bind nothing
  it sees, so the AST (`--debug-ast`) leaves it out.

```console
$ flan
> const dataFormats = 1
(entry #1):1:7: Cannot declare `dataFormats` twice.
> fn f(dataFormats) => dataFormats + 1
> f(1)
2
```

A program from a file (<code>flan <i>path</i></code>, or `-` for stdin; `fvi
--load-from`) or given as an AST (`flan --eval` with `fval1:` text, or a file of
it) has no command-line prelude, only the universal one. Such a program has to
import whatever else it uses.

## Errors

The syntax errors of imports, each with where it is located. See [syntax
errors](./errors.md#syntax-errors) for how syntax errors are reported.

* ``Cannot use namespace `<name>` as a value; name one of its bindings,
  `<name>.<name>`.`` -- The name of a
  [namespace import](#namespace-imports) anywhere but before a `.` and the
  name of one of its source's bindings: alone, as a keyword argument's or a
  record entry's shorthand, or as an assignment's name. Located at the name.
* ``Cannot declare `<name>`: it is used above as a namespace.`` -- A function or
  class statement, or a class's member, whose name is that of a [namespace
  import](#namespace-imports) which code above it, where the declared name is in
  scope, refers to a binding of. Located at the declaration's name.
* ``Cannot use `import` except at the top of a program, before its other
  statements.`` -- An [import](#imports) after another statement
  of a program, inside a block or a function, or in text which is not a
  program (a lone expression). Located at the `import`.
* ``Expected a module's name right after `<scheme>:`.`` -- An import from
  `project:`, `module:`, or `this:` with no path. Located at the source.
* ``Cannot use `/` in a module's name; its parts are joined by `.`.`` -- A `/`
  directly after the path of a source, of any scheme. Located at the `/`.
* `A prelude has import statements only.` -- Any other statement in the text of a
  prelude which a program gives, as the `prelude` of [`flanCode`'s
  `parse`](../../src/flan-system/skeletons/core/base/FlanCodeFormat.flan).
  Located at the start of the first such statement, in the prelude's text, whose
  path is `(prelude)`.

The syntax errors of the [export of a module](#exporting-a-module):

* ``Cannot use `export module` except at the top of a program, among its
  imports.`` -- One after another statement, or inside a block or a function.
  Located at the `export`.
* <code>Cannot export a module in <i>where</i>: only the program in a
  &#96;project.flan&#96; or a &#96;project.fval1&#96;, or a module, can export
  one.</code> -- One in a program other than a project file. _where_ is as for a
  declaration (below), but for `a module`. Located at the `export`.
* ``Cannot use `.` in the name of an exported module; a module exports only the
  modules directly in it.`` -- Located at the `.`.
* ``Cannot export the module `<name>` twice.`` -- Located at the second one's
  name.

The syntax errors of the [declaration of a project](#declaring-a-project):

* ``Cannot use `project` except at the top of a program, before its imports.``
  -- A `project` with a `{` after it, after another statement, inside a block or
  a function, or where an operand is wanted. Located at the `project`. With no
  `{` after it in the same statement, it is a [reserved
  word](./grammar.md#reserved-words) where a name is wanted, wherever it is,
  with [that error](./expressions.md#errors): ``Cannot use `project` as a name:
  it is a reserved word.``
* `Cannot declare a project twice.` -- Located at the second `project`.
* <code>Cannot declare a project in <i>where</i>: only the program in a
  &#96;project.flan&#96; or a &#96;project.fval1&#96; can declare one.</code> --
  A declaration in a program which cannot have one, whether it is the first of
  the program's statements or a later one (`1; project { suffixes: ... }`).
  Located at the `project`. _where_ is `a file with this name`, ``a program
  given with `--eval` ``, `a program read from stdin`, `an interactive session`,
  `a top-level program`, ``a program of the form `@expression` `` (as
  `flanCode.parse()` calls it), `a module`, or `a program which a vat is made
  of` (which is not a syntax error, but one of an
  [AST](./errors.md#flan-ast-errors)).
* `A project's record must be a literal, with nothing in it to evaluate.` --
  Any part of the record is not a literal. This and the rest are located at the
  record.
* ``Unknown key in a project's record: `<key>`.``, or ``Unknown keys in a
  project's record: `<key>` and `<key>`.`` -- Every key other than
  `suffixes`. As with [any such
  record](./functions.md#unknown-keywords-and-keys), this comes before an error
  in a value, so a value need not be a literal; but if a key is not a literal,
  or there is a spread, that is the error.
* ``A project's record must have `suffixes`; without the declaration, the one
  suffix is `.flan`.``
* ``A project's `suffixes` must be a `Record`; got a value of class
  `<class>`.``
* ``A project's `suffixes` must not be empty; without the declaration, the one
  suffix is `.flan`.``
* ``Each suffix of a project must be a `.` with something after it, and no `/`;
  got `"<key>"`.`` -- The first key of the `suffixes` which is not a suffix. As
  with any record, its keys are in [their own
  order](../../src/flan-system/skeletons/core/base/Record.flan), and not that of
  the text.
* ``The suffix `"<suffix>"` of a project must be `@flanCode` or `@flanAst`; got
  `@<symbol>`.``, or ``got a value of class `<class>`.`` for anything but a
  `symbol`. -- The first which is neither, once every key is a suffix. `@fval1`
  is reserved, for a file which holds an FVAL1 literal. For it, the message ends
  with ``; `@fval1` is not supported yet.``

```console
$ flan --eval 'project { suffixes: { ".x": @flanCode } }; 1'
(program):1:1: Cannot declare a project in a program given with `--eval`: only the program in a `project.flan` or a `project.fval1` can declare one.
```

### Errors of a project's modules

These are found as a program's modules are [loaded](#how-modules-are-loaded).
Where `flan` loads them, no program can catch them, but where another does so by [a
vat's loader](./vats.md#giving-a-vat-its-code), it can. (From [`vats.make()` of a
path](./vats.md#vats-of-files), each is the cause of the error.) Their problems are
[`ImportNoModule`](./errors.md#importnomodule),
[`ExportNoModule`](./errors.md#exportnomodule), and
[`NotGrantedToModule`](./errors.md#notgrantedtomodule). Each is located at the
import, in the program or the module which has it, but for the last one. _source_
is as the import writes it, and where that is by `module:` or `this:`, the
module's whole name is after it, in parentheses. _module_ is a whole name, with
its scheme. Each _path_ is [as `flan` makes
it](../tools/flan.md#the-files-of-a-project).

The first of these is for a program other than a project file:

* ``Cannot import from `<source>`: only the program in a `project.flan` or a
  `project.fval1` has modules.`` -- An import from `project:`, `module:`, or
  `this:` in a program which `flan` runs from a file of any other name. (In a
  program that isn't in a file, the error is that there is no such source.)

These are found for the first part of the name which has such a problem, from
the left:

* ``Cannot import from `<source>`: that is the project file, and not a
  module.``, or for a longer name, `` `project:project` is the project file, and
  not a module.``
* ``Cannot import from `<source>`: that would be a second name for the module
  `<module>`.``, or for a longer name, `` `<module>` would be a second name for
  the module `<module>`.`` -- The name is that of the file which has the text of
  a module which is a directory.
* ``Cannot import from `<source>`: there is no `<path>` or directory
  `<path>/`.``, with more of the first _path_ for more than one suffix, as in
  ``there is no `<path>`, `<path>`, or directory `<path>/`.``
* ``Cannot import from `<source>`: there is more than one file for one name:
  `<path>` and `<path>`.`` -- There are files of several of the project's
  suffixes.
* ``Cannot import from `<source>`: there are both a file and a directory for one
  name: `<path>` and `<path>/`.``
* ``Cannot import from `<source>`: `<path>/` is the directory of another
  project, as it has a `<name>`.`` -- _name_ is `project.flan` or
  `project.fval1`.
* <code>Cannot import from &#96;<i>source</i>&#96;: &#96;<i>path</i>&#96;:
  <i>message</i></code> -- It can't be told whether there is a file, or the
  module's file is there, and cannot be read. _message_ is the one for a
  program's file, such as `Cannot open file: EACCES.` (The code is `EILSEQ` for
  a suffix with an unpaired surrogate, and `EINVAL` for one with a NUL, since no
  file can have such a path.)
* ``Cannot import from `<source>`: `<module>` does not export the module
  `<name>`.``, or for a module at the top, ``the project file does not export
  the module `<name>`.`` -- The module is private to one which the importing
  file is not in, or is imported by `project:`.
* ``Cannot import from `<source>`: `<module>` is not a module, so what is in it
  is private to `<module>`.``, or ``private to the project.`` -- The same, for
  what is in a directory that isn't a module.
* ``Cannot import from `<source>`: `<module>` is the file `<path>`, with no
  modules in it.`` -- A part of the name before the last is that of a file.
* ``Cannot import from `<source>`: there is no `<path>`, so the directory
  `<path>/` is not a module.`` -- The directory has no file of its own name. For
  more than one suffix, there is a _path_ for each.

If the file can import a private module after all, the message ends with how:
``; from here, use `module:<name>`.`` It does not if the module is the file's
own, or is being loaded because it imports from the file, by way of others or
not, as that import could only make a cycle. Nor does it if that depends on what
a module on the way exports, and nothing else has needed that module to be read.

These are found once the module is:

* ``Cannot import from `<source>`: that makes a cycle of imports, in which
  `<module>` imports `<module>`, which imports `<module>`.`` -- The import is of
  a module which imports, by way of others or not, from the one which has it.
  Each module is by its whole name, and the first and the last are the same.
* ``Unbound variable: `<name>`; a module is granted nothing.`` -- A module uses
  the name of something which the program is granted. Located at the name. (For
  any other name which nothing binds, the message is the [usual
  one](./errors.md#runtime-errors).)

An [`export module`](#exporting-a-module) of what can't be exported has the
error <code>Cannot export the module &#96;<i>module</i>&#96;: <i>why</i></code>,
located at it. _why_ is as in the messages above for an import of the module:
that it isn't there, for example, or that the exporting one is a file, with no
modules in it.

An import of a name which a module does not export has the error for any source,
[below](#errors-of-what-is-imported), and a module whose text is not well-formed
has the syntax error, located in the module. One whose AST is not has the [error
of the AST](./errors.md#flan-ast-errors), after the path of the module's file
(``p/a.fval1: At `project`: Cannot declare a project in a module: ...``). Two of
those are only for a module, or for what has `exports`:

* ``At `body`: Expected a module's `body` to be a `Block`; got a `<type>`.``
* `At the root: A module has no result at its top level.`, or for an AST with
  `exports`, which is an error wherever it is read, ``At the root: A `Program`
  with `exports` has no result at its top level.``

### Errors of what is imported

An import is checked when the program is prepared, before any of it is
evaluated, and an import of a source the context does not have, or of a name
the source does not bind, is an error then, located at the import (or, for
a namespace import, at the reference which names it):

* ``Cannot import from `<source>`: no such source.``
* ``Cannot import `<name>` from `<source>`: it has no `<name>`.``
* ``Cannot import `<namespace>.<name>`: `<source>` has no `<name>`.``

```console
$ flan --eval 'stdout.printStr("not printed\n")
import { nope } from core:base'
(program):2:1: Cannot use `import` except at the top of a program, before its other statements.

$ flan --eval 'import { nope } from core:base
stdout.printStr("not printed\n")
=> nope'
(program):1:1-30: Cannot import `nope` from `core:base`: it has no `nope`.

$ flan --eval 'stdout.printStr("not printed\n")
=> dataFormats.yaml'
(program):2:4-19: Cannot import `dataFormats.yaml`: `core:dataFormats` has no `yaml`.
```

`fvi` and `flan` report them as they report an unbound variable: located in
the program, with the status of a syntax error.
