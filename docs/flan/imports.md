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

A **namespace import** declares its _namespace_, a `name`, as an import
declares a name, and from then on
<code><i>namespace</i>.<i>name</i></code> is a reference to the source's binding
of _name_ (an identifier, or a string literal for any other name): the same as a
name imported by itself would be, found when the program is prepared. The `.` is
part of the reference, not a property or a method call, so
`formats.json.write(...)` calls the method `write` of the source's `json`. The
namespace's name is written only before a `.` and a name; anywhere else it is no
value, and a syntax error. A declaration of the same name in a scope inside the
program's (a function's argument, say) hides the namespace there, as it would
any import. (What each reference is made of is on
[desugaring](./desugaring.md#programs-and-imports).)

Imports come only at the **top of a program** (a
[top-level program](./programs.md#top-level-programs), or the statements of a
block
without its braces, as `flan` runs them), before any other statement, each
ended as a statement is, by a `;` or a line break. An import anywhere else
(after another statement, inside a block or a function, or in text which is
a lone expression) is a syntax error. So every import is known before
anything is evaluated, written where a reader sees it, with no hoisting.
`import` is a [reserved word](./grammar.md#reserved-words), and every
statement that begins with it is an import: it names no variable, and
anywhere an operand is wanted it is the misplaced-import error above.

A source is <code><i>scheme</i>:<i>path</i></code>: the scheme, an identifier; a
`:`; and the path, an identifier, or nothing at all for the scheme's root
(`core:`). The three are written with nothing between them, so that a
source with no path ends at its `:`: `import base from core:` at the end of
a line is a whole import, and the next line a statement of its own.

Which sources there are, and what each binds, is up to the context which
prepares the program (see [import sources](./imports.md)): `fvi`
and `flan` offer the system's namespaces, `core:base`, `core:dataFormats`,
`core:errors`, `core:guards`, `core:implementation`, `core:options`, `core:tty`,
`core:intrinsics`, and `core:` itself, which convey no authority. A program's
capabilities (`stdout`, `stdin`, `fileSystem`, and the like) are no source: it
takes them, as its vat [grants](./grant.md#the-grant) them,
through the names it uses free. An import of a source the context does not
offer, or of a name its source does not bind, is an error when the program is
prepared, before any of it is evaluated. Every program has the [universal
prelude](#the-universal-prelude): imports it has
without writing them, the first of its imports, of the classes `Any`, `Value`,
`Object`, the data types' classes (`Int`, `String`, and so on), `Error`, and
`Function`, and of `intrinsics`. A program given on a command line (`fvi '...'`,
`flan --eval '...'`) has the [command-line
prelude](#the-command-line-prelude) too: imports of
the namespaces `base`, `dataFormats`, `errors`, `implementation`, and `tty`. A
prelude's names are declared as any import's are.

```console
$ flan
> import { json } from core:dataFormats
> json.write(stdout, { a: [1.5] }, layout: @compact)
{"a":[1.5]}
> import formats from core:dataFormats
> formats.json.write(stdout, { a: [1.5] }, layout: @compact)
{"a":[1.5]}
> formats
entry5:1:1: Cannot use namespace `formats` as a value; name one of its bindings, `formats.<name>`.
> import { Function: F } from core:base
> errors.messageOf.class == F
true
> json = 1
entry8:1:1: Cannot bind import `json`.
```

## Sources

A program [imports](#imports) names from **sources**, each
written <code><i>scheme</i>:<i>path</i></code>: `import { json } from
core:dataFormats` binds `json` to what the source `core:dataFormats` binds under
that name, and the namespace import `import formats from core:dataFormats` makes
`formats.json` a reference to the same binding (see
[Namespace imports](#namespace-imports)). What sources there are, and what
each binds, is up to the context which prepares the program for evaluation;
each source is a `record` of its bindings, by name, and an import is
<code>const <i>name</i> = <i>source</i>&#91;@<i>key</i>&#93;</code> for each
name it imports, bound around the program's body (in the AST, the imports are
the [`Program`](./ast/ProgramAst.md) node's). A source, or a name,
which the context does not have is an error when the program is prepared, before
anything is evaluated (see [Errors](#errors-of-what-is-imported)).

There are two schemes:

* **`core:`**, the system's namespaces, which convey no authority. A
  source's members are built in, the same in every [vat](./vats.md)
  so that they can be shared across vats; or written in Flan, a module of
  the system's, which each vat makes its own of; or some of each.
* **`sys:`**, the implementation's internal modules, which only its own
  Flan imports: no user program can.

A vat's **capabilities**, what lets a program act on the world outside it
(print, read, open files), and anything else of the vat's own (its
arguments), are no source: they are the vat's [grant](./grant.md#the-grant), which a
program gets only as it is handed it.

## `core:`

The `core:` sources, each a namespace:

| Source             | What it binds |
|:-------------------|:--------------|
| `core:base`        | The built-in [classes](../../src/flan-system/skeletons/core/base/Class.flan), each by name: `Any`, `Value`, `Object`; the data types' classes (`Array`, `Blob`, `Boolean`, `Float`, `Hash`, `Int`, `Message`, `Null`, `Pickle`, `Quant`, `Record`, `String`, `Symbol`, `Undefined`); and `Breaker`, `Class`, `DataFormat`, `DebugFormat`, `Debugger`, `DebuggerFormat`, `Error`, `FileSystem`, `FlanCodeFormat`, `FormatReader`, `Forwarder`, `Function`, `Guard`, `InputStream`, `Intrinsics`, `Iota`, `OutputStream`, `RewindableInputStream`, `StreamMark`, `StringFormat`, `Terminal`, `ValueFormat`, `Vat`, and `Vats` |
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

(An interactive session has the
[command-line prelude](#the-command-line-prelude), whose namespace imports
include `base`; `stdout` is from its [grant](./grant.md#the-grant). The second import
binds the records under other names.)

## Namespace imports

A **namespace import**, <code>import <i>namespace</i> from <i>source</i></code>,
imports a source as a namespace: <code><i>namespace</i>.<i>name</i></code> is
then a reference to the source's binding of _name_, as if the program had
imported that name by itself, found when the program is prepared, as an import's
names are. The namespace's name is written only that way, before a `.` and a
name: alone, it is no value, and an error, as is a reference to a name the
source does not bind. A nearer declaration of the name hides the namespace, as
it would any name.

```console
$ flan
> import formats from core:dataFormats
> formats.json.write(stdout, [1.5], layout: @compact)
[1.5]
> formats
entry3:1:1: Cannot use namespace `formats` as a value; name one of its bindings, `formats.<name>`.
```

A `.` after a namespace's name is part of the reference, so it is neither a
record's property nor a method call: `formats.json.write(...)` calls the
method `write` of the binding `formats.json`.

The built-in functions of `core:errors`, `core:guards`, and `core:tty`
(`locationOf`, `messageOf`, `arrayOf`, `exact`, `from`, `oneOf`, `union`, and
`modeOf`) are [built-in objects](./vats.md) of their own, shared by every
vat, as the classes and the data formats are; `core:tty`'s functions written in
Flan are each vat's own (see below).

### Sources written in Flan

A `core:` source's members may be written in Flan, as `core:options`' are, and
`core:tty`'s `resolvePalette` and `overlayPalette`: a module of the system's
([system Flan](../../src/flan-system/README.md), the same for every
implementation) whose exports are the source's members, or join its built-in
ones, if it has any, under names of their own. Such a member is no built-in
object: each vat makes its own of the module, the first time one of its programs
imports the source, or imports the source's name from the naked `core:` (`import
{ options } from core:`, or a namespace import of `core:` with a reference to
`options`), or the first time another module which imports what it exports is
made (see [Modules](#modules)), so that the module's functions are objects of
the vat which calls them, and a vat which never imports them never makes them.
Their [sequence
numbers](../../src/flan-system/skeletons/core/base/Iota.flan#the-systems-own)
are as a built-in member's are, though, and making them changes no others. They
are pure all the same, as every `core:` member is: a module imports only from
the `core:` sources and the implementation's internal modules ([`sys:`](#sys)),
and is granted nothing, so its functions are functions of their arguments,
conveying no authority. Flan is evaluated only in a vat, so it is a vat which
has such a member: an import resolution a host makes, to hand to a vat, holds
the built-in members alone, and the vat adds the rest (see [Which context offers
which sources](#which-context-offers-which-sources)).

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
entry4:1:1-33: Cannot import `nope` from `core:options`: it has no `nope`.
```

### Modules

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
* A name is exported where it is defined, once: there is no list of
  exports, no renaming, and no exporting of what the module imports.
* An import of a module, by name or as a namespace, binds what it exports,
  each vat making its own of the module, as for any source written in Flan
  (above).
* A module imports as a program does, and may import from another module:
  the vat makes the other first, if it has not yet, and makes each once,
  however many import it. A module importing its own source gets the
  source's built-in members alone, not what it exports itself. Modules may
  not import from each other in a cycle (`core:a` importing from `core:b`,
  which imports from `core:a`): such a module fails to load.

The modules so far are the system's ([system
Flan](../../src/flan-system/README.md)), each the text of a `core:` or
`sys:` source. A program's text is not a module: `export` in it, anywhere,
is a syntax error. (Modules a program writes itself, in files, are to come.)
`export` is a reserved word.

The syntax errors of a module's text, each located at its `export` (or
`=>`):

* ``Cannot use `export` except at the top level of a module.`` -- An
  `export` in a program which is not a module, or inside a block or a
  function.
* ``Cannot export a `let`: an import binds a `const`.``
* ``Cannot export anything but a `const`, a function statement, or a class
  statement.`` -- An `export` before an expression, or an anonymous
  function.
* ``Cannot use a `=>` statement at a module's top level: a module gives what
  it exports.``

```console
$ flan
> export const a = 1
entry1:1:1: Cannot use `export` except at the top level of a module.
```

## `sys:`

The `sys:` sources are the implementation's **internal modules**, written
in Flan ([system Flan](../../src/flan-system/README.md)), each
<code>sys:<i>module</i></code> a record of what the module exports: the
implementation's own code, which its own Flan imports, as a vat makes its
own of each: the programs it runs in vats of system Flan, such as `fvi`'s,
and the system's modules, those of `core:` sources too, in any vat. No user
program imports from `sys:`: in a vat of any kind but system Flan's, no
program has such a source.

```console
$ flan
> import { parse } from sys:options
entry1:1:1-33: Cannot import from `sys:options`: no such source.
```

## Which context offers which sources

* **`fvi` and `flan`** programs may import from every `core:` source.
* A **system Flan** module (the implementation's own Flan code, a `sys:`
  source or a `core:` one's module) may import from every `core:` and
  `sys:` source, in any vat (see [Modules](#modules)), and is granted
  nothing: its functions are pure functions of their arguments, and need no
  capabilities. A **system program** (one the implementation runs in a vat
  of its own) may import from every `core:` and `sys:` source.
* A program which a program embedding the library runs, in a vat, has the
  `core:` sources and whatever sources the embedder gives. (The resolution
  the embedder makes, to hand the vat, has the built-in `core:` members
  alone: the vat adds those written in Flan.)

A context may offer more later: sources of more schemes (files, packages).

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
import { Any, Value, Object, Array, Blob, Boolean, Float, Hash, Int,
  Message, Null, Pickle, Quant, Record, String, Symbol, Undefined, Error,
  Function } from core:base
```

much as a Java program has the classes of `java.lang` without importing
them. The other classes (`OutputStream`, `Class`, `Iota`, and the rest) a
program imports from `core:base`, or names through a namespace
(`base.OutputStream` in a one-liner). `intrinsics` is bound beside the
classes, with no import: no `core:` source holds a vat's own intrinsics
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
entry1:1:7: Cannot declare `String` twice.
```

## The command-line prelude

A program given on a command line, <code>fvi '<i>program</i>'</code> or
<code>flan --eval '<i>program</i>'</code>, or entered in an
[interactive `flan` session](../tools/flan.md#interactive-session), has
the **command-line prelude** too,
after the universal prelude's: imports it has without writing them, so that a
one-liner stays short. They are the namespace imports `base`, `dataFormats`,
`errors`, `implementation`, and `tty`, of `core:base`, `core:dataFormats`,
`core:errors`, `core:implementation`, and `core:tty`: so a one-liner writes
`dataFormats.json` and `errors.messageOf(e)`, and not `json`, which it
imports if it wants it so. (What its vat grants, `stdout` and the rest, a
program uses free, from a command line or a file alike: see
[the grant](./grant.md#the-grant).)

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
entry1:1:7: Cannot declare `dataFormats` twice.
> fn f(dataFormats) => dataFormats + 1
> f(1)
2
```

A program from a file (<code>flan <i>path</i></code>, or `-` for stdin; `fvi
--load-from`) or given as an AST (`flan --eval` with `fval1:` text, or a file of
it) has no command-line prelude, only the universal one: a program written to
keep imports what else it uses.

## Errors

The syntax errors of imports, each with where it is located. See [syntax
errors](./errors.md#syntax-errors) for how syntax errors are reported.

* ``Cannot use namespace `<name>` as a value; name one of its bindings,
  `<name>.<name>`.`` -- The name of a
  [namespace import](#imports) anywhere but before a `.` and the
  name of one of its source's bindings: alone, as a keyword argument's or a
  record entry's shorthand, or as an assignment's name. Located at the name.
* ``Cannot use `import` except at the top of a program, before its other
  statements.`` -- An [import](#imports) after another statement
  of a program, inside a block or a function, or in text which is not a
  program (a lone expression). Located at the `import`.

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
program:2:1: Cannot use `import` except at the top of a program, before its other statements.

$ flan --eval 'import { nope } from core:base
stdout.printStr("not printed\n")
=> nope'
program:1:1-30: Cannot import `nope` from `core:base`: it has no `nope`.

$ flan --eval 'stdout.printStr("not printed\n")
=> dataFormats.yaml'
program:2:4-19: Cannot import `dataFormats.yaml`: `core:dataFormats` has no `yaml`.
```

`fvi` and `flan` report them as they report an unbound variable: located in
the program, with the status of a syntax error.
