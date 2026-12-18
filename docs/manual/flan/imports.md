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
entry](../data-model/record.md#flan-syntax) (`{ :json }`), and a [keyword
argument](./functions.md#keyword-arguments), passed (`f(:json)`) or declared
(`fn f(:json)`). And a name alone in a record, `{ json }`, is a
syntax error.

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
prepares the program (see [import sources](../runtime/imports.md)): `fvi`
and `flan` offer the system's namespaces, `core:base`, `core:dataFormats`,
`core:errors`, `core:guards`, `core:implementation`, `core:options`,
`core:tty`, `core:intrinsics`, and `core:` itself, which convey no authority.
A program's capabilities (`stdout`, `stdin`, `fileSystem`, and the like) are no
source: it takes them, as its vat [grants](../runtime/imports.md#the-grant)
them, through the names it uses free. An import of a source the
context does not offer, or of a name its source does not bind, is an error
when the program is prepared, before any of it is evaluated. Every program
has the
[universal prelude](../runtime/imports.md#the-universal-prelude): imports
it has without writing them, the first of its imports, of the classes
`Any`, `Value`, `Object`, the data types' classes (`Int`, `String`, and so
on), `Error`, and `Function`, and of `intrinsics`. A program given on a
command line (`fvi '...'`, `flan --eval '...'`) has the
[command-line prelude](../runtime/imports.md#the-command-line-prelude) too:
imports of the namespaces `base`, `dataFormats`, `errors`,
`implementation`, and `tty`. A prelude's
names are declared as any import's are.

```console
$ flan --eval 'import { json } from core:dataFormats
json.write(stdout, { a: [1.5] }, layout: @compact)'
{"a":[1.5]}

$ flan --eval 'import formats from core:dataFormats
formats.json.write(stdout, { a: [1.5] }, layout: @compact)'
{"a":[1.5]}

$ flan --eval 'import formats from core:dataFormats; => formats'
program:1:42: Cannot use namespace `formats` as a value; name one of its bindings, `formats.<name>`.

$ flan --eval 'import { Function: F } from core:base; [errors.messageOf.class == F]'
[
  true
]

$ flan --eval 'import { json } from core:dataFormats; json = 1'
program:1:40: Cannot bind import `json`.
```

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
