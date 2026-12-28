Programs
========

A **program** is statements, evaluated in order: a
[top-level program](#top-level-programs), as `fvi` takes on its command
line, or the statements of a [block](./blocks.md#blocks) without its braces, as
`flan`
runs from a file. A statement is an [expression](./expressions.md#expressions),
a
[`const` declaration](./declarations.md#const-declarations), a
[`let` declaration or an
assignment](./declarations.md#let-declarations-and-assignments), or
a [function statement](./functions.md#function-statements); and a program may
begin with
[imports](./imports.md#imports), before its other statements, and before those,
if it is a [project's](./imports.md#projects), with the [declaration of its
project](./imports.md#declaring-a-project), and among the imports, [exports of
modules](./imports.md#exporting-a-module). The expressions
which direct
what is evaluated (blocks, [`if`](./blocks.md#if),
[named blocks](./blocks.md#named-blocks-and-break),
[`while`](./blocks.md#while), and
[functions](./functions.md#functions)) are expressions like any other, which the
pages after this one
describe along with the statements, ahead of the
[expressions](./expressions.md#expressions) in general.

## Top-level programs

A `topLevelProgram` is **statements**, each ended by a line break or by a
`;`; it is what a context that runs a program against values (such as
`fvi`'s command line) accepts, and its statements are evaluated in order.
A statement is an expression, a [`const`
declaration](./declarations.md#const-declarations),
a [`let` declaration or an
assignment](./declarations.md#let-declarations-and-assignments),
or a [function statement](./functions.md#function-statements). An expression
statement
may be marked with a `?` before it, as <code>?<i>operand</i></code>, which puts
the expression in a position that [accepts
`void`](./evaluation.md#producing-void).

Each expression statement's value is **emitted**, as the program's result for
it: `fvi` writes it out. An expression which produces `void` emits nothing. A
top-level program is a function. One argument is the function which it emits its
results with, the emit function. When the program runs against a value (as `fvi`
runs it against each value read), it has another, `it`, which is that value, and
which the program refers to as it does any variable. The program's statements
are the function's body, in which each expression statement is a call of the
emit function (see [desugaring](./desugaring.md#programs-and-imports)). The emit
function's argument name is `emit result`, which no identifier can write, so a
program can refer to it only as `#ident("emit result")`. A program may call it:
`#ident("emit result")(5)` emits `5`, as the statement `5` would. An expression
statement which produces `void` emits nothing.

The **top-level form's prelude** gives a top-level program one name: `exit`, its
vat's [exit
breaker](../../src/flan-system/skeletons/core/base/Breaker.flan#the-exit-breaker),
`intrinsics.exit`. If the program uses `exit` where it has not bound the name
itself, its body begins with `const exit = intrinsics.exit`, which the program
does not write. A program which binds `exit` itself refers to its own from there
on: a declaration's name is in scope only after it, so a use of `exit` before
the program's `const exit` is of the prelude's.

The rest of this section's rules hold for a top-level program and for the
statements of a block alike; they are stated for an expression, and a
declaration ends where its expression does.

Outside every unclosed delimiter (`(`, `[`, or `{`), a line break which is not
inside a comment or a string ends the statement, and stands for a `;`. Nothing
else is
considered: not what comes before the line break, and not what comes after it.
Inside a delimiter, and inside a comment, a line break is whitespace, as it is
everywhere else in Flan, and inside a string it is part of the string's token.
To continue an expression across lines, put it in
parentheses. So:

* A line that begins with `.` does not continue the expression before it,
  which has ended: the `.` is a syntax error, as it is at the start of any
  expression. `(it` and then `.length)` on the next line is one
  expression.
* A line that begins with `[` or `(` begins a new expression (an array
  literal, or a parenthesized expression), not a bracket form, a call, or the
  arguments of a method named on the line before.
* An expression that is incomplete at the line break is a syntax error there,
  as it would be at the end of the text: `it.` at the end of a line has no
  name after its `.`, `#Tag@1` no payload, `it ??` no alternative, and `!`
  no operand.
* A line that begins with `??` does not continue the expression before it,
  which has ended: the `??` is a syntax error, as it is at the start of any
  expression. `(it ??` and then `0)` on the next line is one expression.
* A declaration is incomplete at a line break in the same way: `const n` at
  the end of a line has no `=`, and `const n =` no expression. `const n = (`
  and then `it.length)` on the next line is one declaration.
* Inside a delimiter, which takes in a parenthesized expression, a part, a
  bracket form's key, a method call's or a call's arguments, a form's payload,
  and every array
  and record literal, a line break ends nothing. A parenthesized expression or
  a part holds one expression, never a list of statements.
* A line break inside a `/* ... */` comment is inside the comment, and ends
  nothing. The one that ends a `//` comment is not inside it, and ends the
  expression.
* A line break is FVAL1's [line
  break](../formats/fval1/README.md#tokens-whitespace-and-comments): `\n`,
  `\r`, or `\r\n`.

A `;` ends the statement before it, so that statements can share a line, and
a single `;` may end the sequence. Line breaks between statements (before the
first, after a `;`, and after the line break that ended a statement) are
whitespace, as are blank lines and comments. A `;` must follow a statement
on its line: an empty element (`;;`, a leading `;`, or a `;` that begins a
line after a statement a line break ended, which is `;;` by the rule above)
is a syntax error.

A program may have no statements at all: an empty text, or one of only
comments and line breaks, is a program which does nothing (a top-level
program emits nothing, for each value it runs against, and a
[module](./imports.md#modules) exports nothing). A program of
imports alone has no statements either, and so reads none of the names it
imports, which is the error of an [unused
binding](./declarations.md#unused-bindings).

Write a line break between statements, and `;` only between statements that
share a line.

```console
$ fvi '[1, 2, 3].length
it[@a]
it[@b]
["c"]
(it[@a]
  .class.name)' <<<'{ a: 1, b: 2 }'
3
1
2
[
  "c"
]
@Int
```

## Programs in vats

[`vats.make`](../../src/flan-system/skeletons/core/base/Vats.flan#make) makes a
vat from a program. The names which the program uses free refer to the entries
of the vat's [grant](./grant.md#the-grant). Then `vat.init(...)` initializes the
program, once, and returns the vat's **face**, which is what code outside the
vat then calls. If the program declares a function `main` at its top level,
`init` runs the program's other top-level code, and then calls `main` with the
arguments which `init` was given. The result of `main` is the face, and such a
program has no `=>` result of its own. If the program is a [top-level
program](#top-level-programs), the face is an object which runs the program, and
[writes its results](./vats.md#top-level-programs) to a stream which `init` is
given. Otherwise, `init` runs the program, and the program's result is the face.

```console
$ flan
> const program = dataFormats.flanCode.parse(
|   "let calls = 0; fn main(s) => fn (x) { calls += n; return `${x}${s}${calls}` }"
| )
> const v = vats.make(program, grant: { n: 10 })
> const f = v.init(": ")
> f(@a)
"@a: 10"
> f(@b)
"@b: 20"
```
